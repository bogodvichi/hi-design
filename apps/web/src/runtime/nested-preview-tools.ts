import { buildPreviewSelectionBridge } from '@open-design/preview-comments/selection';
import { PREVIEW_COMMENT_PAGE_ID_PATTERN, previewCommentRevisionDigest } from '@open-design/contracts';
import { buildManualEditBridge, buildManualEditBridgeStyle, buildManualEditKeyboardGuard } from '../edit-mode/bridge';
import type { findHtmlInjectionPoints } from './html-injection-points';
import { nestedScriptArgument, nestedSrcdocInstallerSource } from './nested-srcdoc';
import { srcdocUrlShim } from './srcdoc-url';

// Serialized into the sandbox. Read only HTML served by this task's preview
// route and keep the authored src for portal navigation and message routing.
function watchProjectFrames(
  findPoints: typeof findHtmlInjectionPoints,
  frames: Set<HTMLIFrameElement>,
  frameIdPattern: RegExp,
  projectBase: string,
  revision: typeof previewCommentRevisionDigest,
  projectWrites: WeakSet<HTMLIFrameElement>,
) {
  // Portal scripts can replace fetch with their own mock API during startup.
  const readFile = window.fetch?.bind(window);
  const sources = new WeakMap<HTMLIFrameElement, URL>();

  function generatedFrameId(frame: HTMLIFrameElement, html = '') {
    return 'od_frame_' + revision(frame.getAttribute('src') || html).replace(':', '_');
  }

  function installContent(frame: HTMLIFrameElement, html: string) {
    if (!frame.id) frame.id = generatedFrameId(frame, html);
    frame.srcdoc = html;
  }

  function resolveChild(path: string) {
    const base = document.querySelector<HTMLBaseElement>('base[href]');
    const injected = base?.hasAttribute('data-od-project-preview-base');
    const href = base && injected ? base.href : projectBase;
    if (!href || !URL.canParse(href, document.baseURI)) return;
    const root = new URL(href, document.baseURI);
    // Inline srcdoc inherits the containing document's directory, which may
    // be several levels below the task entry point.
    const relativeBase = injected ? '' : base?.getAttribute('href') ?? document.baseURI;
    if (!URL.canParse(relativeBase, root)) return;
    const directory = new URL(relativeBase, root);
    if (!URL.canParse(path, directory)) return;
    const projectRoute = /^(\/api\/projects\/[^/]+\/)(raw|preview\/[\w-]{8,128}|git-context\/raw)\//;
    const scope = projectRoute.exec(root.pathname);
    const child = new URL(path, directory);
    if (child.protocol !== root.protocol || child.host !== root.host || !/\.html?$/i.test(child.pathname)) return;
    // Isolated application shells serve the same task under a lease prefix.
    const lease = resourceBase.dataset.odProjectRoot;
    if (lease) return child.href.startsWith(lease) ? child : undefined;
    const target = projectRoute.exec(child.pathname);
    if (!scope || !target || scope[1] !== target[1]) return;
    // Team asset rewriting turns both src and data-src into raw URLs. Read
    // those same-task files through the parent's current preview grant.
    if (scope[2]?.startsWith('preview/') && target[2] === 'raw') {
      child.pathname = scope[0] + child.pathname.slice(target[0].length);
    } else if (scope[2] !== target[2] && !(scope[2] === 'raw' && target[2]?.startsWith('preview/'))) {
      return;
    }
    return child;
  }

  async function prepare(frame: HTMLIFrameElement, reload = false) {
    if (!frame.isConnected) return;
    const src = frame.getAttribute('src');
    if (!reload && sources.has(frame)) return;
    if (sources.delete(frame)) {
      frames.delete(frame);
      frame.removeAttribute('data-od-nested-preview-frame');
      frame.removeAttribute('srcdoc');
    }
    if (frame.id && !frameIdPattern.test(frame.id)) return;
    const sandbox = frame.getAttribute('sandbox');
    if (sandbox !== null && !sandbox.split(/\s+/).includes('allow-scripts')) return;
    // Parser-created srcdoc (including innerHTML) bypasses the property setter.
    if (frame.hasAttribute('srcdoc')) {
      if (!frames.has(frame) && frame.srcdoc.trim()) installContent(frame, frame.srcdoc);
      return;
    }
    if (!src || !readFile) return;
    const child = resolveChild(src);
    if (!child) return;
    // Supersede the native navigation before the child's scripts can run twice.
    sources.set(frame, child);
    // Bypass srcdoc transforms for the placeholder, including saved edit overrides.
    frame.setAttributeNS(null, 'srcdoc', '');
    try {
      const response = await readFile(child.href, { redirect: 'error' });
      if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) return;
      const html = await response.text();
      if (!frame.isConnected || frame.getAttribute('src') !== src || sources.get(frame) !== child || frame.srcdoc) return;
      const { headOpen, doctypeEnd } = findPoints(html);
      const offset = Math.max(0, headOpen, doctypeEnd);
      const childBase = document.createElement('base');
      childBase.href = child.href;
      if (resourceBase.dataset.odProjectRoot) childBase.dataset.odProjectRoot = resourceBase.dataset.odProjectRoot;
      childBase.setAttribute('data-od-project-preview-base', '');
      childBase.setAttribute('data-od-comment-revision', revision(html));
      projectWrites.add(frame);
      try {
        installContent(frame, html.slice(0, offset) + childBase.outerHTML + html.slice(offset));
      } finally {
        projectWrites.delete(frame);
      }
    } catch {
      // Unreadable files fall back to the native navigation below.
    } finally {
      if (sources.get(frame) === child && !frame.srcdoc) {
        sources.delete(frame);
        frame.removeAttribute('srcdoc');
      }
    }
  }

  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes' && record.target instanceof HTMLIFrameElement) {
        if (record.attributeName === 'src') void prepare(record.target, true);
        else if (record.target.hasAttribute('srcdoc') && !sources.has(record.target)) void prepare(record.target);
      }
      for (const node of record.addedNodes) {
        if (node instanceof HTMLIFrameElement) void prepare(node);
        else if (node instanceof Element && node.childElementCount) {
          node.querySelectorAll<HTMLIFrameElement>('iframe[src], iframe[srcdoc]').forEach(frame => void prepare(frame));
        }
      }
    }
  }).observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ['src', 'srcdoc'] });
  // An authored <base> takes precedence in the DOM. Keep the project's
  // transport base available for normalizing resolved file identities.
  const resourceBase = document.createElement('base');
  resourceBase.href = projectBase;
  const leaseRoot = /^(https?:\/\/[^/]+\/_od\/[\w-]{8,128}\/)/.exec(resourceBase.href)?.[1];
  if (leaseRoot) resourceBase.dataset.odProjectRoot = leaseRoot;
  return { sources, generatedFrameId, resolveChild, resourceBase };
}

// Serialized only in the srcDoc carrier for built applications. Keep the portal's
// native document, query, history and JS state when switching tool modes.
function watchApplicationFrames(
  attach: (frame: HTMLIFrameElement, child: Window & typeof globalThis) => void,
) {
  const installed = new WeakMap<HTMLIFrameElement, Document>();
  function check(frame: HTMLIFrameElement) {
    const doc = frame.contentDocument;
    if (!frame.isConnected || !doc?.body || frame.hasAttribute('srcdoc') || frame.hasAttribute('sandbox')
      || doc.location.origin !== location.origin || !['/', location.pathname].includes(doc.location.pathname)
      || installed.get(frame) === doc) return;
    installed.set(frame, doc);
    attach(frame, doc.defaultView!);
  }
  document.addEventListener('load', event => {
    if (event.target instanceof HTMLIFrameElement) check(event.target);
  }, true);
  document.querySelectorAll('iframe').forEach(check);
  return (frame: HTMLIFrameElement) => Boolean(frame.contentDocument && installed.get(frame) === frame.contentDocument);
}

export function buildNestedPreviewTools(comment: boolean, edit: boolean, projectBase = '', nativeApplier?: string) {
  const selection = comment ? buildPreviewSelectionBridge(PREVIEW_COMMENT_PAGE_ID_PATTERN, { nestedPreview: true }) : null;
  const childHead = (projectBase ? srcdocUrlShim : '') + (selection?.style ?? '')
    + (edit ? buildManualEditKeyboardGuard() + buildManualEditBridgeStyle() : '');
  const childTools = (selection?.script ?? '') + (edit ? buildManualEditBridge(false, true) : '');
  const native = nativeApplier !== undefined;
  const code = `(function(){
    const __name = fn => fn;
    ${nestedSrcdocInstallerSource()}
    // Reuse this installer at each level without recursively embedding copies
    // in the generated source. Bound recursion for cyclic project pages.
    const installer = document.currentScript?.cloneNode(true);
    const depth = Number(installer?.dataset.depth || 0);
    if (installer) installer.dataset.depth = String(depth + 1);
    let childHead;
    const childStyle = ${nestedScriptArgument(childHead)};
    const inlineSources = new WeakMap();
    const projectWrites = new WeakSet();
    const beforeStyles = new WeakMap();
    const styledFrames = new WeakSet();
    window.__odBeforeFrameStyles = (frame, html) => beforeStyles.set(frame, inlineRevision(html));
    const generations = new WeakMap();
    const inlineRevision = ${previewCommentRevisionDigest.toString()};
    const childTools = ${nestedScriptArgument(childTools)};
    let nativeFrame = () => false;
    const frames = new Set();
    const readyFrames = new WeakSet();
    const modes = new Map();
    const childTargets = new WeakMap();
    const childHiddenCommentIds = new WeakMap();
    const childPinSessions = new WeakMap();
    const childPinPoints = new WeakMap();
    let watchedAnchors = null;
    let pinGroups = new Map();
    let pinPositionFrame = null;
    let nextProjectionRequest = 0;
    const frameIdPattern = /^[a-zA-Z_][a-zA-Z0-9_-]{0,100}$/;
    function frameId(frame) {
      return frameIdPattern.test(frame.id) ? frame.id : '';
    }
    function frameFor(id) {
      const matching = [...frames].filter(frame => frame.id === id && frame.isConnected);
      return matching.length === 1 ? matching[0] : null;
    }
    let activeFocus;
    function post(frame, message) {
      if (message.type === 'od:comment-focus') {
        activeFocus = { frame, generation:generations.get(frame), requestId:message.requestId,
          reveal:!message.readOnly && (!message.mountedOnly || message.reuseNavigation) };
      }
      if (frame.isConnected) frame.contentWindow?.postMessage(message, '*');
    }
    function visible(frame) {
      return frame.isConnected && frame.getClientRects().length && getComputedStyle(frame).visibility === 'visible';
    }
    // Only the selected frame owns the inspector. A replacement with the same
    // DOM id is a new browsing context and must not inherit pending commands.
    let editSelection = null;
    const finishingText = new WeakMap();
    const selectionObserver = new MutationObserver(() => {
      if (!editSelection) return;
      const { frame, frameId } = editSelection;
      if (frameFor(frameId) !== frame || !visible(frame) || !(frame.hasAttribute('srcdoc') || nativeFrame(frame))) {
        stopSelection(true);
      }
    });
    function stopSelection(notify) {
      selectionObserver.disconnect();
      const previous = editSelection;
      editSelection = null;
      if (!previous || !notify) return;
      finishingText.set(previous.frame, previous.id);
      post(previous.frame, {type:'od-edit-selected-target', id:null});
      window.parent.postMessage({type:'od-edit-selection-lost', id:previous.id}, '*');
    }
    function syncFrame(frame) {
      modes.forEach(message => post(frame, message));
      sendWatchedAnchors(frame);
    }
    function register(frame) {
      if (editSelection?.frame === frame) stopSelection(true);
      frame.setAttribute('data-od-nested-preview-frame', '');
      frames.add(frame);
      readyFrames.delete(frame);
      childTargets.delete(frame);
      childHiddenCommentIds.delete(frame);
      childPinSessions.delete(frame);
      childPinPoints.delete(frame);
    }
    if (!${native}) install(function(frame, html, points) {
      if (!html.trim()) return html;
      if (!frame.id && frame.isConnected) frame.id = 'od_frame_' + inlineRevision(html).replace(':', '_');
      if (!frameId(frame)) return html;
      if (frames.has(frame) && html.includes('data-od-nested-preview-ready')) return html;
      register(frame);
      if (!frame.dataset.odNestedPreviewWatching) {
        frame.dataset.odNestedPreviewWatching = 'true';
        frame.addEventListener('load', () => {
          if (frame.hasAttribute('srcdoc') && !readyFrames.has(frame)) syncFrame(frame);
        });
      }
      // The child must see the uninstrumented revision without changing its base URL.
      const raw = beforeStyles.get(frame);
      beforeStyles.delete(frame);
      const revision = projectWrites.has(frame) ? null : raw || inlineRevision(html);
      if (raw && revision) styledFrames.add(frame);
      else styledFrames.delete(frame);
      if (revision) inlineSources.set(frame, revision);
      else inlineSources.delete(frame);
      const tools = ${comment} && revision
        ? childTools.replace('>', ' data-od-comment-revision="' + revision + '">') : childTools;
      const generation = (generations.get(frame) || 0) + 1;
      generations.set(frame, generation);
      const ready = '<scr' + 'ipt data-od-nested-preview-ready>parent.postMessage({type:"od:nested-preview-ready",generation:' + generation + '},"*")</scr' + 'ipt>';
      html = points.bodyEnd < 0
        ? html + tools + ready
        : html.slice(0, points.bodyEnd) + tools + ready + html.slice(points.bodyEnd);
      // Leaf documents never need another serialized copy of the installer.
      childHead ??= childStyle + (depth < 7 ? installer?.outerHTML ?? '' : '');
      if (points.headOpen >= 0) {
        return html.slice(0, points.headOpen) + childHead + html.slice(points.headOpen);
      }
      return points.doctypeEnd >= 0
        ? html.slice(0, points.doctypeEnd) + childHead + html.slice(points.doctypeEnd)
        : childHead + html;
    });
    const project = ${native} ? {sources:new WeakMap(),resolveChild:()=>null} : (${watchProjectFrames.toString()})(findHtmlInjectionPoints, frames, frameIdPattern,
      ${nestedScriptArgument(projectBase)}, inlineRevision, projectWrites);
    function translate(frame, rect) {
      if (!rect) return rect;
      const bounds = frame.getBoundingClientRect();
      const sx = frame.offsetWidth ? bounds.width / frame.offsetWidth : 1;
      const sy = frame.offsetHeight ? bounds.height / frame.offsetHeight : 1;
      return {
        ...rect,
        x: bounds.x + (frame.clientLeft + rect.x) * sx,
        y: bounds.y + (frame.clientTop + rect.y) * sy,
        ...(Number.isFinite(rect.width) ? { width: rect.width * sx } : {}),
        ...(Number.isFinite(rect.height) ? { height: rect.height * sy } : {}),
      };
    }
    function scopedEdit(frame, id) {
      return typeof id === 'string' && /^runtime:(?:body |iframe#)/.test(id)
        ? 'runtime:iframe#' + frame.id + ' > ' + id.slice(8) : null;
    }
    function pageKey(frame) {
      const inline = inlineSources.get(frame);
      if (inline && (frame.hasAttribute('srcdoc') || nativeFrame(frame))) return window.__odInlineFrameKey?.(frame.id, inline);
      const url = project.sources.get(frame);
      return url && window.__odCommentFrameKey?.(url.href, project.resourceBase);
    }
    // A new prepare() supersedes this load even when it requests the same URL.
    window.__odPendingFrameLoads = function() {
      const loads = new Map();
      for (const frame of document.querySelectorAll('iframe[src]:not([data-od-nested-preview-frame])')) {
        const source = project.sources.get(frame);
        if (source && visible(frame)) loads.set(frame, () => project.sources.get(frame) === source && visible(frame));
      }
      return loads;
    };
    window.__odNestedFramePages = function(omit) {
      if (!frames.size) return;
      return Array.from(document.querySelectorAll('iframe[data-od-nested-preview-frame]'))
        .filter(frame => !omit?.has(frame) && visible(frame) && !!pageKey(frame)).map(frame => [frame.id, pageKey(frame)]);
    };
    window.__odFrameLoading = function(id, sourcePage) {
      // A recorded click can originate in a sibling whose fetch is still
      // pending, before the installer has registered its document.
      const candidates = sourcePage
        ? [...document.querySelectorAll('iframe')].filter(frame => visible(frame) && pageKey(frame) === sourcePage)
        : [document.getElementById(id)];
      const frame = candidates.length === 1 && candidates[0];
      return frame && visible(frame) && !!pageKey(frame) && (!frames.has(frame) || !readyFrames.has(frame));
    };
    window.__odReplayFrameClick = function(step) {
      const pages = window.__odNestedFramePages();
      if (pages?.length !== 1 || pages[0][1] !== step.fromFrame.page) return false;
      const frame = frameFor(pages[0][0]);
      if (!frame || !readyFrames.has(frame)) return false;
      post(frame, { type:'od:comment-replay-frame-click', step });
      return true;
    };
    function scopedComment(frame, data) {
      const key = pageKey(frame);
      const prefix = 'nested-frame:' + frame.id + (key ? '@' + key : '') + '|';
      return { ...data,
        elementId: data.elementId ? prefix + data.elementId : data.elementId,
        selector: data.selector ? prefix + data.selector : data.selector,
        position: translate(frame, data.position),
        hoverPoint: translate(frame, data.hoverPoint),
      };
    }
    window.__odNestedCommentTargets = function(){
      return [...frames].flatMap(frame => visible(frame) && frameFor(frame.id) === frame
        ? (childTargets.get(frame) || []).map(target => scopedComment(frame, target)) : []);
    };
    window.__odNestedHiddenCommentIds = function(){
      return (watchedAnchors?.comments || []).filter(comment => {
        if (!comment.elementId?.startsWith('nested-frame:')) return false;
        const local = localComment(commentScope(comment));
        return !local || !visible(local.frame) || (childHiddenCommentIds.get(local.frame) || []).includes(comment.id);
      }).map(comment => comment.id);
    };
    function commentScope(data) {
      const scope = /^nested-frame:([a-zA-Z_][a-zA-Z0-9_-]{0,100})(?:@([a-f0-9]{16}))?\\|/.exec(data.elementId || '');
      if (!scope) return null;
      const prefix = scope[0];
      return { frameId:scope[1], pageKey:scope[2], payload: { ...data, elementId: data.elementId.slice(prefix.length),
        selector: data.selector?.startsWith(prefix) ? data.selector.slice(prefix.length) : '',
        // The snapshot rectangle is in the outer viewport. Only the content point belongs to the child document.
        documentPoint: (data.contentPoint ?? data.point)?.documentPoint } };
    }
    function localComment(scope) {
      const frame = scope && frameFor(scope.frameId);
      if (!frame) return null;
      const payload = { ...scope.payload };
      if (scope.pageKey && pageKey(frame) !== scope.pageKey) {
        // A typography edit changes the enclosing file. Only project a
        // static hit if the pre-style child still proves the entire key.
        const route = payload.position?.replay;
        const raw = inlineSources.get(frame);
        if (!styledFrames.has(frame) || !raw || route?.steps.length || route?.child?.steps.length
          || route?.child?.sourceRevision !== raw || route.child.child
          || window.__odInlineFrameKey?.(frame.id, raw, route.sourceRevision) !== scope.pageKey) return null;
        payload.readOnly = true;
      }
      if (payload.position?.replay?.target?.tag === 'iframe') {
        payload.frameTransition = payload.staged && !payload.mountedOnly && !payload.readOnly
          && payload.position.replay.steps.at(-1)?.fromFrame != null;
        if (payload.mountedOnly) {
          payload.reuseNavigation = Boolean(payload.reuseNavigation && !payload.readOnly && scope.pageKey
            && window.__odCanResumeFrame?.(frame, payload.position.replay));
          // An explicit focus on the original child may scroll to a verified
          // point. A passive probe or a parked preview must never move it.
          const route = payload.position.replay;
          const revealPoint = !payload.staged && scope.pageKey && !route.steps.length
            && route.child?.kind === 'point' && !route.child.steps.length;
          payload.readOnly = payload.readOnly || !payload.reuseNavigation && !revealPoint;
        }
        payload.position = { ...payload.position, replay:payload.position.replay.child };
        payload.frameLocated = Boolean(scope.pageKey && !payload.position.replay && !payload.position.artifactAnchor);
      }
      return { frame, payload };
    }
    // Older comments identify the child by its own landmark. Only restore a
    // declared destination when this navigation uniquely describes the viewer.
    function restoreFramePage(frame, scope) {
      const current = pageKey(frame);
      if (!current || scope.pageKey === current) return false;
      const landmark = !scope.payload.elementId.startsWith('nested-frame:') && scope.payload.position?.homePoint?.view?.landmark;
      if (!scope.pageKey && !landmark) return false;
      const pages = [];
      for (const control of document.querySelectorAll('nav [data-src], [role="navigation"] [data-src]')) {
        const url = project.resolveChild(control.dataset.src);
        if (url) pages.push({ control, key:window.__odCommentFrameKey(url.href, project.resourceBase), title:control.textContent.trim() });
      }
      const active = pages.filter(p => p.key === current && p.control.getAttribute('aria-current') === 'page');
      if (active.length !== 1 || frame.title && active[0].title !== frame.title) return false;
      if ([...frames].some(other => other !== frame && visible(other) && pageKey(other) === current)) return false;
      const nav = active[0].control.closest('nav, [role="navigation"]');
      const matches = pages.filter(p => nav.contains(p.control) && (scope.pageKey ? p.key === scope.pageKey : p.title === landmark));
      if (matches.length !== 1 || matches[0].key === current) return false;
      const page = matches[0];
      active[0].control.removeAttribute('aria-current');
      page.control.setAttribute('aria-current', 'page');
      if (frame.title) frame.title = page.title;
      frame.src = page.control.dataset.src;
      return true;
    }
    function sendPins(frame) {
      const pinSession = childPinSessions.get(frame);
      if (!pinSession) return;
      const id = frameId(frame);
      const group = frameFor(id) === frame ? pinGroups.get(id) : null;
      post(frame, { type:'od:comment-pin-layer', pinSession,
        projectionRequest:group?.request ?? 0, markers:group?.markers ?? [] });
    }
    window.__odScheduleNestedPinPositions = function() {
      if (!pinGroups.size || pinPositionFrame !== null) return;
      pinPositionFrame = requestAnimationFrame(() => {
        pinPositionFrame = null;
        window.__odPositionCommentPins?.();
      });
    };
    window.__odNestedCommentPinPoint = function(marker) {
      const frame = frameFor(marker.nestedFrameId);
      const projection = frame && childPinPoints.get(frame);
      if (!projection || projection.request !== pinGroups.get(marker.nestedFrameId)?.request || !visible(frame)) return null;
      const point = projection.points.get(marker.id);
      if (!point) return null;
      const projected = translate(frame, point);
      // Test the anchor against the frame's current clip. The avatar can extend outside that clip.
      return document.elementsFromPoint(projected.x, projected.y).includes(frame) ? projected : null;
    };
    window.__odRouteNestedCommentPins = function(markers) {
      const rootMarkers = [];
      const childMarkers = new Map();
      for (const marker of markers) {
        if (!marker.elementId?.startsWith('nested-frame:')) {
          rootMarkers.push(marker);
          continue;
        }
        const local = commentScope(marker);
        if (!local) continue;
        const { id, elementId, selector, point, documentPoint, pageId, pagePoint, elementPoint, mx, my } = local.payload;
        const markersForFrame = childMarkers.get(local.frameId) ?? [];
        markersForFrame.push({ id, elementId, selector, point, documentPoint, pageId, pagePoint, elementPoint, mx, my,
          x:documentPoint?.x, y:documentPoint?.y });
        childMarkers.set(local.frameId, markersForFrame);
        rootMarkers.push({ ...marker, nestedPin:true, nestedFrameId:local.frameId, point:undefined });
      }
      const groups = new Map();
      for (const [id, markers] of childMarkers) {
        const signature = JSON.stringify(markers);
        const prior = pinGroups.get(id);
        groups.set(id, prior?.signature === signature ? prior : { markers, signature, request:++nextProjectionRequest });
      }
      pinGroups = groups;
      frames.forEach(sendPins);
      return rootMarkers;
    };
    function sendWatchedAnchors(frame, only) {
      if (!watchedAnchors) return;
      const comments = (watchedAnchors.comments || []).flatMap(comment => {
        if (only && comment.id !== only) return [];
        const local = localComment(commentScope(comment));
        return local?.frame === frame ? [local.payload] : [];
      });
      post(frame, { ...watchedAnchors, comments });
    }
    // An exact table dialog owns its browsing context. Keep the portal and
    // its navigation in place, and park inactive children outside its selectors.
    const dialogs = new Map();
    let parking, switching, lastDialogRequest;
    window.__odFrameSource = frame => project.sources.get(frame);
    function swapDialog(current, next) {
      const parent = current.parentElement;
      if (next.isConnected) parent.moveBefore(next, current);
      else parent.insertBefore(next, current);
      parking.moveBefore(current, null);
      frames.delete(current);
      frames.add(next);
    }
    function finishDialog(exact) {
      const request = switching;
      if (!request) return;
      lastDialogRequest = request.scope.payload.requestId;
      switching = null;
      if (!request.next) return;
      const { frame, next, prior } = request;
      if (exact) {
        dialogs.get(prior)?.remove();
        dialogs.set(prior, frame);
        sendWatchedAnchors(next);
        if (dialogs.size > 3) {
          const oldest = dialogs.keys().next().value;
          dialogs.get(oldest).remove();
          dialogs.delete(oldest);
        }
      } else if (next.isConnected && next.parentElement && frame.parentNode === parking) {
        swapDialog(next, frame);
        next.remove();
        syncFrame(frame);
      }
    }
    function switchDialog(frame, prior) {
      const { scope } = switching;
      const data = scope.payload;
      const plan = data.position.replay;
      const source = project.sources.get(frame);
      if (!source || !frame.parentElement?.moveBefore || !ShadowRoot.prototype.moveBefore || frame.name || !frame.srcdoc
        || !visible(frame) || !window.__odCanResumeFrame?.(frame, plan)) return false;
      if (!parking) {
        const host = document.createElement('div');
        host.hidden = true;
        document.body.append(host);
        parking = host.attachShadow({ mode:'closed' });
      }
      const key = data.position.anchorId;
      const retained = dialogs.get(key);
      dialogs.delete(key);
      const cached = retained && retained.parentNode === parking && project.sources.get(retained) === source;
      if (retained && !cached) retained.remove();
      const next = cached ? retained : frame.cloneNode(false);
      // cloneNode copies the instrumented srcdoc verbatim. Its own
      // WindowProxy must acknowledge the generation embedded in that copy.
      if (!cached) generations.set(next, generations.get(frame));
      project.sources.set(next, source);
      switching.next = next;
      switching.prior = prior;
      swapDialog(frame, next);
      if (!window.__odCanResumeFrame(next, plan)) return false;
      // A parked document may have rerendered. Only a fresh child may open
      // the saved row, and both paths must verify the actual hit.
      const local = localComment(scope);
      if (!local) return false;
      const payload = { ...local.payload, reuseNavigation:false, mountedOnly:!!cached,
        readOnly:!!cached, staged:!cached, homeOnly:true, resumeDialog:!cached };
      if (cached) {
        modes.forEach(message => post(next, message));
        post(next, payload);
      } else switching.open = payload;
      return true;
    }
    // Deliver as soon as both navigation and the destination listener are ready.
    let pending;
    function clearPending() {
      if (pending?.timer) clearTimeout(pending.timer);
      pending = null;
    }
    function failPending(scope) {
      if (pending !== scope) return;
      clearPending();
      window.parent.postMessage({ type:'od:comment-focus-result', requestId:scope.payload.requestId,
        hidden:true, anchorUnavailable:true }, '*');
    }
    function waitForChild(scope, frame) {
      pending = scope;
      scope.restored = true;
      scope.frame = frame;
      scope.source = project.sources.get(frame);
      scope.timer = setTimeout(() => failPending(scope), 6000);
    }
    function deliver(scope) {
      if (pending !== scope) return;
      const frame = frameFor(scope.frameId);
      if (!frame || !visible(frame) || !readyFrames.has(frame)) return;
      // A new document may reuse both the element id and URL.
      if (scope.frame && (scope.frame !== frame || scope.source !== project.sources.get(frame))) return failPending(scope);
      const local = localComment(scope);
      if (!local) return;
      clearPending();
      post(local.frame, local.payload);
    }
    window.addEventListener('message', event => {
      const data = event.data;
      if (!data || typeof data.type !== 'string') return;
      for (const frame of frames) if (!frame.isConnected) frames.delete(frame);
      if (event.source === window.parent) {
        if (['od:comment-mode', 'od:comment-projection', 'od-edit-mode', 'od-edit-guides-mode', 'od-edit-capture-chrome'].includes(data.type)) {
          if (data.type === 'od-edit-mode' && !data.enabled) stopSelection(false);
          modes.set(data.type, data);
          frames.forEach(frame => post(frame, data));
        } else if (['od-edit-hover-reset', 'od-edit-modifiers', 'od:comment-modifiers', 'od:comment-focus-cancel'].includes(data.type)) {
          if (data.type === 'od:comment-focus-cancel') {
            if (activeFocus?.requestId === data.requestId) activeFocus = null;
            if (pending?.payload.requestId === data.requestId) clearPending();
            if (switching?.scope.payload.requestId === data.requestId) finishDialog(false);
          }
          frames.forEach(frame => post(frame, data));
        } else if (data.type === 'od:comment-focus') {
          if (lastDialogRequest === data.requestId || switching?.scope.payload.requestId === data.requestId) return;
          finishDialog(false);
          if (pending?.payload.requestId === data.requestId) {
            if (pending.restored) deliver(pending);
            return;
          }
          clearPending();
          if (activeFocus?.requestId !== data.requestId) activeFocus = null;
          const scope = commentScope(data);
          if (!scope) return;
          if (data.position?.replayIncomplete) {
            window.parent.postMessage({type:'od:comment-focus-result',requestId:data.requestId,hidden:true,anchorUnavailable:true}, '*');
            return;
          }
          const frame = frameFor(scope.frameId);
          // The host retries while the staged document loads. Never navigate
          // the live preview or a retained document during a read-only check.
          if (data.staged && !data.mountedOnly && !data.readOnly) {
            if (window.__odFrameReplayPending?.(data.requestId)) return;
            // A portal can create its iframe only after the recorded menu action.
            if (scope.pageKey && (!frame || !visible(frame) || scope.pageKey !== pageKey(frame))
              && data.position?.replay?.target?.tag === 'iframe') {
              // A default child has no navigation to replay. Its fetch is
              // tracked before the observer can register the destination.
              if (!frame && !data.position.replay.steps.length) {
                const loading = [...window.__odPendingFrameLoads().keys()].filter(candidate =>
                  (candidate.id || project.generatedFrameId(candidate)) === scope.frameId && pageKey(candidate) === scope.pageKey);
                if (loading.length === 1) return waitForChild(scope, loading[0]);
              }
              pending = scope;
              window.__odRestoreFrameReplay?.(scope.frameId, data).then(restored => {
                if (pending !== scope) return;
                if (!restored) { pending = null; return; }
                scope.restored = true;
                deliver(scope);
              });
              return;
            }
            if (!frame) return;
            if (restoreFramePage(frame, scope)) {
              pending = scope;
              scope.restored = true;
              return;
            }
          }
          if (data.staged && !data.mountedOnly && !data.readOnly && frame && visible(frame) && !readyFrames.has(frame)) {
            return waitForChild(scope, frame);
          }
          const local = localComment(scope);
          if (local && visible(local.frame)) {
            if (local.payload.reuseNavigation) switching = { scope, frame };
            post(local.frame, local.payload);
          } else {
            window.parent.postMessage({type:'od:comment-focus-result',requestId:data.requestId,hidden:true,anchorUnavailable:true}, '*');
          }
        } else if (data.type === 'od:comment-watch-anchors') {
          watchedAnchors = data;
          frames.forEach(frame => sendWatchedAnchors(frame));
        } else if (['od-edit-selected-target', 'od-edit-request-tree', 'od-edit-pick', 'od-edit-preview-style', 'od-edit-preview-content',
          'od-edit-preview-text', 'od-edit-text-finish', 'od-edit-state-request', 'od-edit-state-preview'].includes(data.type)) {
          const id = data.patch?.id ?? data.id;
          const scope = /^runtime:iframe#([a-zA-Z_][a-zA-Z0-9_-]{0,100}) > ((?:body |iframe#).+)$/.exec(id || '');
          const frame = scope && frameFor(scope[1]);
          if (data.type === 'od-edit-selected-target') {
            stopSelection(false);
            frames.forEach(other => {
              if (other !== frame) post(other, { ...data, id: null });
            });
            if (frame && visible(frame)) {
              finishingText.delete(frame);
              editSelection = {frame, frameId:scope[1], id};
              selectionObserver.observe(document.documentElement, {
                subtree:true, childList:true, attributeFilter:['id','srcdoc','hidden','class','style'],
              });
            } else if (scope) {
              window.parent.postMessage({type:'od-edit-selection-lost', id}, '*');
              return;
            }
          }
          if (frame && scope) {
            const localId = 'runtime:' + scope[2];
            post(frame, data.patch ? { ...data, patch: { ...data.patch, id: localId } } : { ...data, id: localId });
          }
        }
        return;
      }
      const frame = [...frames].find(candidate => candidate.contentWindow === event.source);
      if (!frame || !(frame.hasAttribute('srcdoc') || nativeFrame(frame)) || frameFor(frame.id) !== frame) return;
      if (data.type === 'od:nested-preview-ready') {
        if (data.generation !== generations.get(frame)) return;
        readyFrames.add(frame);
        if (visible(frame)) window.__odFramePresented?.(frame);
        if (switching?.next === frame && switching.open) {
          modes.forEach(message => post(frame, message));
          sendWatchedAnchors(frame, switching.open.commentId);
          post(frame, switching.open);
          switching.open = null;
        } else syncFrame(frame);
        if (pending?.restored && pending.frameId === frame.id) deliver(pending);
        return;
      }
      if (data.type === 'od:comment-content-origins') {
        if (typeof data.pinSession === 'string' && data.pinSession !== childPinSessions.get(frame)) {
          childPinSessions.set(frame, data.pinSession);
          sendPins(frame);
        }
        return;
      }
      if (data.type === 'od:comment-pin-positions') {
        const group = pinGroups.get(frameId(frame));
        if (group && data.pinSession === childPinSessions.get(frame)
          && data.projectionRequest === group.request && Array.isArray(data.points)) {
          const points = new Map(data.points.filter(entry => Array.isArray(entry) && typeof entry[0] === 'string'
            && Number.isFinite(entry[1]?.x) && Number.isFinite(entry[1]?.y)));
          childPinPoints.set(frame, { request:group.request, points });
          window.__odScheduleNestedPinPositions();
        }
        return;
      }
      // A just-hidden child can still be acknowledging the active text edit.
      // Only allow that exact session to finish, never accept a new hidden pick.
      if (!visible(frame)) {
        if (data.type !== 'od-edit-text-commit' && !(data.type === 'od-edit-text-session' && data.active === false)) return;
        if (!finishingText.has(frame) || finishingText.get(frame) !== scopedEdit(frame, data.id)) return;
        if (data.type === 'od-edit-text-session') finishingText.delete(frame);
      }
      if (data.type === 'od:comment-frame-click') {
        window.__odObserveFrameClick?.(frame, pageKey(frame), data);
        return;
      }
      if (data.type === 'od:comment-focus-result' && (activeFocus?.frame !== frame
        || activeFocus.requestId !== data.requestId || activeFocus.generation !== generations.get(frame))) return;
      if (data.type === 'od:comment-focus-result' && data.locationKind === 'exact') {
        let point = translate(frame, data.hoverPoint);
        if (point && (activeFocus.reveal || switching?.next === frame)
          && (point.x < 0 || point.x >= innerWidth || point.y < 0 || point.y >= innerHeight)) {
          frame.scrollIntoView({ block:'nearest', inline:'nearest', behavior:'instant' });
          point = translate(frame, data.hoverPoint);
        }
        // A child only sees its own viewport. Validate every enclosing
        // frame before accepting the result or committing a dialog swap.
        if (!point || window.__odCommentFrameHit?.(point) !== frame) {
          data.hidden = true;
          data.anchorUnavailable = true;
          data.locationKind = 'text';
          data.locationReason = 'blockedByOverlay';
          delete data.outcome;
          delete data.hoverPoint;
        }
      }
      if (data.type === 'od:comment-focus-result' && switching?.scope.payload.requestId === data.requestId) {
        if (data.retainDialog && switching.frame === frame && switchDialog(frame, data.retainDialog)) return;
        finishDialog(!data.hidden && data.locationKind === 'exact');
      }
      let message;
      if (data.type === 'od:comment-targets' && Array.isArray(data.targets)) {
        childTargets.set(frame, data.targets);
        if (Array.isArray(data.hiddenCommentIds)) childHiddenCommentIds.set(frame, data.hiddenCommentIds);
        window.__odScheduleCommentTargets?.();
      } else if (['od:comment-hover', 'od:comment-target', 'od:comment-focus-result', 'od:comment-active-target-update'].includes(data.type)) {
        message = scopedComment(frame, data);
        if (data.type === 'od:comment-target' && !!pageKey(frame) && message.position) {
          const route = window.__odCaptureFrameReplay?.(frame, data.hoverPoint);
          if (route) message.position.replay = { ...route, child:message.position.replay };
          else if (window.__odCaptureFrameReplay) message.position.replayIncomplete = true;
        }
      } else if (data.type === 'od:comment-leave' || data.type === 'od-edit-background' || data.type === 'od-edit-dismiss') {
        message = data;
      } else if (['od-edit-select', 'od-edit-hover', 'od-edit-inspect-select'].includes(data.type)) {
        const target = data.target;
        const id = scopedEdit(frame, target?.id);
        if (id && target.rect) message = { ...data, target: { ...target, id, rect: translate(frame, target.rect) } };
      } else if (data.type === 'od-edit-tree' && Array.isArray(data.nodes)) {
        const id = scopedEdit(frame, data.id);
        if (id) message = { ...data, id, anchor: translate(frame, data.anchor),
          nodes: data.nodes.map(node => ({ ...node, id: scopedEdit(frame, node.id) })).filter(node => node.id) };
      } else if (['od-edit-selection-lost', 'od-edit-variables', 'od-edit-interaction', 'od-edit-text-session', 'od-edit-text-draft', 'od-edit-text-commit',
        'od-edit-preview-style-applied'].includes(data.type)) {
        const id = scopedEdit(frame, data.id);
        if (id) message = { ...data, id };
      }
      if (message) window.parent.postMessage(message, '*', data.type === 'od:comment-target' ? event.ports : []);
    });
    ${native ? `
    const tools = new DOMParser().parseFromString(childStyle + childTools, 'text/html');
    const scripts = Array.from(tools.querySelectorAll('script'), node => node.textContent).join('\\n;\\n');
    nativeFrame = (${watchApplicationFrames.toString()})((frame, child) => {
      const route = child.location.pathname + child.location.search + child.location.hash;
      if (!frame.id) frame.id = 'od_frame_' + inlineRevision(route).replace(':', '_');
      if (!frameId(frame)) return;
      const key = window.__odInlineFrameKey?.(frame.id, route);
      const revision = key && inlineRevision(key);
      if (revision) inlineSources.set(frame, revision);
      const doc = child.document;
      register(frame);
      for (const style of tools.querySelectorAll('style')) doc.head.appendChild(doc.importNode(style, true));
      const prefix = 'runtime:iframe#' + frame.id + ' > ';
      const nested = {};
      for (const kind of ['text', 'links', 'images', 'attrs', 'html', 'states']) {
        const values = Object.entries(overrides?.[kind] || {}).filter(([id]) => id.startsWith(prefix));
        if (values.length) nested[kind] = Object.fromEntries(values.map(([id,v]) => ['runtime:' + id.slice(prefix.length),v]));
      }
      if (Object.keys(nested).length) {
        const data = doc.createElement('script');
        data.type = 'application/json';
        data.id = 'od-manual-edit-runtime-overrides';
        data.textContent = JSON.stringify(nested);
        doc.head.appendChild(data);
        child.Function(${nestedScriptArgument(nativeApplier)})();
      }
      // Run only platform-generated tools in the frame's realm so postMessage
      // source checks keep identifying the actual parent and child windows.
      child.Function('odNestedRevision', scripts)(revision);
      readyFrames.add(frame);
      syncFrame(frame);
    });` : ''}
  })();`;
  return native ? code : `<script data-od-nested-preview-tools style="display:none !important">${code}</script>`;
}
