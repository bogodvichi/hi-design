import { buildPreviewSelectionBridge } from '@open-design/preview-comments/selection';
import { PREVIEW_COMMENT_PAGE_ID_PATTERN } from '@open-design/contracts';
import { buildManualEditBridge, buildManualEditBridgeStyle, buildManualEditKeyboardGuard } from '../edit-mode/bridge';
import { nestedScriptArgument, nestedSrcdocInstallerSource } from './nested-srcdoc';

export function buildNestedPreviewTools(comment: boolean, edit: boolean) {
  const selection = comment ? buildPreviewSelectionBridge(PREVIEW_COMMENT_PAGE_ID_PATTERN, { nestedPreview: true }) : null;
  const childHead = (selection?.style ?? '') + (edit ? buildManualEditKeyboardGuard() + buildManualEditBridgeStyle() : '');
  const childTools = (selection?.script ?? '') + (edit ? buildManualEditBridge(false, true) : '');
  return `<script data-od-nested-preview-tools style="display:none !important">(function(){
    const __name = fn => fn;
    ${nestedSrcdocInstallerSource()}
    const childHead = ${nestedScriptArgument(childHead)};
    const childTools = ${nestedScriptArgument(childTools)};
    const frames = new Set();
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
    function post(frame, message) {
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
      if (frameFor(frameId) !== frame || !visible(frame) || !frame.hasAttribute('srcdoc')) {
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
    install(function(frame, html, points) {
      if (!frameId(frame) || !html.trim()) return html;
      if (frames.has(frame) && html.includes('data-od-nested-preview-ready')) return html;
      if (editSelection?.frame === frame) stopSelection(true);
      frame.setAttribute('data-od-nested-preview-frame', '');
      frames.add(frame);
      childTargets.delete(frame);
      childHiddenCommentIds.delete(frame);
      childPinSessions.delete(frame);
      childPinPoints.delete(frame);
      if (!frame.dataset.odNestedPreviewWatching) {
        frame.dataset.odNestedPreviewWatching = 'true';
        frame.addEventListener('load', () => {
          if (frame.hasAttribute('srcdoc')) syncFrame(frame);
        });
      }
      const ready = '<scr' + 'ipt data-od-nested-preview-ready>parent.postMessage({type:"od:nested-preview-ready"},"*")</scr' + 'ipt>';
      html = points.bodyEnd < 0
        ? html + childTools + ready
        : html.slice(0, points.bodyEnd) + childTools + ready + html.slice(points.bodyEnd);
      if (points.headOpen >= 0) {
        return html.slice(0, points.headOpen) + childHead + html.slice(points.headOpen);
      }
      return points.doctypeEnd >= 0
        ? html.slice(0, points.doctypeEnd) + childHead + html.slice(points.doctypeEnd)
        : childHead + html;
    });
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
      return typeof id === 'string' && id.startsWith('runtime:body ')
        ? 'runtime:iframe#' + frame.id + ' > ' + id.slice(8) : null;
    }
    function scopedComment(frame, data) {
      const prefix = 'nested-frame:' + frame.id + '|';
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
        const local = localComment(comment);
        return !local || !visible(local.frame) || (childHiddenCommentIds.get(local.frame) || []).includes(comment.id);
      }).map(comment => comment.id);
    };
    function commentScope(data) {
      const scope = /^nested-frame:([a-zA-Z_][a-zA-Z0-9_-]{0,100})\\|/.exec(data.elementId || '');
      if (!scope) return null;
      const prefix = scope[0];
      return { frameId:scope[1], payload: { ...data, elementId: data.elementId.slice(prefix.length),
        selector: data.selector?.startsWith(prefix) ? data.selector.slice(prefix.length) : '',
        // The snapshot rectangle is in the outer viewport. Only the content point belongs to the child document.
        documentPoint: (data.contentPoint ?? data.point)?.documentPoint } };
    }
    function localComment(data) {
      const scope = commentScope(data);
      const frame = scope && frameFor(scope.frameId);
      return frame ? { frame, payload:scope.payload } : null;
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
    function sendWatchedAnchors(frame) {
      if (!watchedAnchors) return;
      const comments = (watchedAnchors.comments || []).flatMap(comment => {
        const local = localComment(comment);
        return local?.frame === frame ? [local.payload] : [];
      });
      post(frame, { ...watchedAnchors, comments });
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
        } else if (data.type === 'od-edit-hover-reset' || data.type === 'od-edit-modifiers' || data.type === 'od:comment-focus-cancel') {
          frames.forEach(frame => post(frame, data));
        } else if (data.type === 'od:comment-focus') {
          const local = localComment(data);
          if (local && visible(local.frame)) post(local.frame, local.payload);
          else if (data.elementId?.startsWith('nested-frame:')) {
            window.parent.postMessage({type:'od:comment-focus-result',requestId:data.requestId,hidden:true,anchorUnavailable:true}, '*');
          }
        } else if (data.type === 'od:comment-watch-anchors') {
          watchedAnchors = data;
          frames.forEach(sendWatchedAnchors);
        } else if (['od-edit-selected-target', 'od-edit-request-tree', 'od-edit-pick', 'od-edit-preview-style', 'od-edit-preview-content',
          'od-edit-preview-text', 'od-edit-text-finish', 'od-edit-state-request', 'od-edit-state-preview'].includes(data.type)) {
          const id = data.patch?.id ?? data.id;
          const scope = /^runtime:iframe#([a-zA-Z_][a-zA-Z0-9_-]{0,100}) > (body .+)$/.exec(id || '');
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
      if (!frame || !frame.hasAttribute('srcdoc') || frameFor(frame.id) !== frame) return;
      if (data.type === 'od:nested-preview-ready') {
        syncFrame(frame);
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
      let message;
      if (data.type === 'od:comment-targets' && Array.isArray(data.targets)) {
        childTargets.set(frame, data.targets);
        if (Array.isArray(data.hiddenCommentIds)) childHiddenCommentIds.set(frame, data.hiddenCommentIds);
        window.__odScheduleCommentTargets?.();
      } else if (['od:comment-hover', 'od:comment-target', 'od:comment-focus-result', 'od:comment-active-target-update'].includes(data.type)) {
        message = scopedComment(frame, data);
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
      if (message) window.parent.postMessage(message, '*');
    });
  })();</script>`;
}
