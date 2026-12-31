import { srcdocUrlShim } from './srcdoc-url.ts';
import { buildPreviewSelectionBridge } from './selection.ts';
import { PREVIEW_COMMENT_PAGE_ID_PATTERN, previewCommentRevisionDigest } from '../../contracts/src/api/comments.ts';
import type { findHtmlInjectionPoints } from './html-injection-points.ts';
import { nestedScriptArgument, nestedSrcdocInstallerSource } from './nested-srcdoc.ts';

// The share bundle is a separate deployment. Only observe child HTML in
// the current bundle, with the same resource and revision keys as the client.
function watchProjectFrames(
  findPoints: typeof findHtmlInjectionPoints,
  frames: Set<HTMLIFrameElement>,
  frameIdPattern: RegExp,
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
    const base = document.querySelector<HTMLBaseElement>('base[data-od-project-root]');
    const prefix = base?.dataset.odProjectRoot;
    if (!base || !prefix || !URL.canParse(path, base.href)) return;
    const root = new URL(prefix);
    const child = new URL(path, base.href);
    if (child.origin !== root.origin || !child.pathname.startsWith(root.pathname)
      || !/\.html?$/i.test(child.pathname)) return;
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
      childBase.dataset.odProjectRoot = document.querySelector<HTMLBaseElement>('base[data-od-project-root]')!.dataset.odProjectRoot!;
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
  return { sources, generatedFrameId, resolveChild };
}

export function buildShareNestedPreview() {
  const selection = buildPreviewSelectionBridge(PREVIEW_COMMENT_PAGE_ID_PATTERN, { nestedPreview: true, shareReview: true });
  return `<script data-od-nested-preview-tools style="display:none !important">(function(){
    const __name = fn => fn;
    ${nestedSrcdocInstallerSource()}
    // Reuse this installer at each level without recursively embedding copies
    // in the generated source. Bound recursion for cyclic project pages.
    const installer = document.currentScript?.cloneNode(true);
    const depth = Number(installer?.dataset.depth || 0);
    if (installer) installer.dataset.depth = String(depth + 1);
    let childHead;
    const childStyle = ${nestedScriptArgument(srcdocUrlShim + selection.style)};
    const inlineSources = new WeakMap();
    const projectWrites = new WeakSet();
    const beforeStyles = new WeakMap();
    const styledFrames = new WeakSet();
    window.__odBeforeFrameStyles = (frame, html) => beforeStyles.set(frame, inlineRevision(html));
    const generations = new WeakMap();
    const inlineRevision = ${previewCommentRevisionDigest.toString()};
    const childTools = ${nestedScriptArgument(selection.script)};
    const frames = new Set();
    const readyFrames = new WeakSet();
    const modes = new Map();
    const childTargets = new WeakMap();
    const childHiddenCommentIds = new WeakMap();
    const childPoints = new WeakMap();
    let watchedAnchors = null;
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
    function syncFrame(frame) {
      modes.forEach(message => post(frame, message));
      sendWatchedAnchors(frame);
    }
    install(function(frame, html, points) {
      if (!html.trim()) return html;
      if (!frame.id && frame.isConnected) frame.id = 'od_frame_' + inlineRevision(html).replace(':', '_');
      if (!frameId(frame)) return html;
      if (frames.has(frame) && html.includes('data-od-nested-preview-ready')) return html;
      frame.setAttribute('data-od-nested-preview-frame', '');
      frames.add(frame);
      readyFrames.delete(frame);
      childTargets.delete(frame);
      childHiddenCommentIds.delete(frame);
      childPoints.delete(frame);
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
      const tools = revision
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
    const project = (${watchProjectFrames.toString()})(findHtmlInjectionPoints, frames, frameIdPattern,
      inlineRevision, projectWrites);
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
    window.__odNestedSharePoints = function(){
      return [...frames].flatMap(frame => visible(frame) && frameFor(frame.id) === frame
        ? (childPoints.get(frame) || []).map(([id, point]) => [id, translate(frame, point)]) : []);
    };
    function pageKey(frame) {
      const inline = inlineSources.get(frame);
      if (inline && frame.hasAttribute('srcdoc')) return window.__odInlineFrameKey?.(frame.id, inline);
      const url = project.sources.get(frame);
      return url && window.__odCommentFrameKey?.(url.href);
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
        if (url) pages.push({ control, key:window.__odCommentFrameKey(url.href), title:control.textContent.trim() });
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
    // The review host sends one request. Delivery needs both the witnessed
    // navigation and a ready listener in the destination frame.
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
        if (['od:comment-mode', 'od:comment-projection'].includes(data.type)) {
          modes.set(data.type, data);
          frames.forEach(frame => post(frame, data));
        } else if (['od:comment-modifiers', 'od:comment-focus-cancel'].includes(data.type)) {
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
          // Never navigate the live preview during a read-only check.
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
            if (frame && restoreFramePage(frame, scope)) {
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
        }
        return;
      }
      const frame = [...frames].find(candidate => candidate.contentWindow === event.source);
      if (!frame || !frame.hasAttribute('srcdoc') || frameFor(frame.id) !== frame) return;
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
      if (data.type === 'od:share-comment-points' && Array.isArray(data.points)) {
        childPoints.set(frame, data.points);
        window.__odScheduleCommentTargets?.();
        return;
      }
      if (!visible(frame)) return;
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
      } else if (data.type === 'od:comment-leave') message = data;
      if (message) window.parent.postMessage(message, '*', data.type === 'od:comment-target' ? event.ports : []);
    });
  })();</script>`;
}
