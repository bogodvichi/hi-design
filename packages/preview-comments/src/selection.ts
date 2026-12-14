import { PREVIEW_COMMENT_COLLECTION } from './collection-anchor.ts';
import { PREVIEW_COMMENT_RECORDER } from './recorder.ts';
export { PREVIEW_COMMENT_RECORDER } from './recorder.ts';

// Collection capture excludes targets in popups. A popup can still be the
// opener for a later dialog containing the collection.
export function trimUnrelatedCollectionPopovers<Step extends { kind: string; selector: string }>(
  steps: Step[] | undefined,
  collectionSelector: string | undefined,
): Step[] | undefined {
  if (!steps?.length || !collectionSelector) return steps;
  let end = steps.length;
  while (steps[end - 1]?.kind === 'popover') end--;
  return end === steps.length ? steps : end ? steps.slice(0, end) : undefined;
}

const COMMENT_PIN_LAYER_CSS = `
.marker { position:absolute; width:1px; height:1px; pointer-events:none; }
.marker[hidden], img[hidden] { display:none; }
.pin {
  appearance:none; position:absolute; left:0; top:0; display:grid; place-items:center;
  box-sizing:border-box; width:36px; height:36px; margin:0; padding:0; overflow:hidden;
  border:3px solid #fff; border-radius:50%; background:transparent; color:#fff;
  font:650 13px/1 system-ui,sans-serif; cursor:pointer; pointer-events:auto;
  box-shadow:0 10px 22px rgba(33,24,18,.22);
  transform:translate(-50%,-50%) scale(var(--inverse-scale,1));
}
button.pin:has(> span:not([hidden])) { background:var(--pin-color,#8a65d1); }
.pin > span[hidden] { display:none; }
button.pin[aria-expanded="true"] { outline:2px solid #363636; }
button.pin:is(:hover, [data-comment-hovered]):not([aria-expanded="true"]) { width:44px; height:44px; }
button.pin[data-status="resolved"] { filter:saturate(.45); opacity:.78; }
img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; border-radius:inherit; }
.draft .pin { pointer-events:none; width:32px; height:32px; border-radius:50% 50% 50% 10px; background:#d96a46; }
`;

// Run beside the artifact's scrollable content. The parent owns comment UI
// and persistence. This layer only paints and hit-tests the supplied markers.
const COMMENT_PIN_LAYER_FACTORY = `function(readPoint, emit){
  var layers = new Map();
  var nodes = new Map();
  var inverseScale = '1';
  function mount(container, inFlow){
    var position = inFlow ? 'relative' : 'absolute';
    var layer = layers.get(container);
    if (layer?.host.isConnected) {
      if (layer.host.style.position !== position) layer.host.style.position = position;
      return layer;
    }
    var host = document.createElement('od-comment-pins');
    host.setAttribute('data-od-comment-pin-layer', '');
    host.style.cssText = 'all:initial;display:block;left:0;top:0;width:0;height:0;z-index:2147483644;pointer-events:none';
    host.style.position = position;
    host.style.setProperty('--inverse-scale', inverseScale);
    var root = host.attachShadow({ mode:'open' });
    var style = document.createElement('style');
    style.textContent = ${JSON.stringify(COMMENT_PIN_LAYER_CSS)};
    root.appendChild(style);
    container.appendChild(host);
    layer = { host:host, root:root };
    layers.set(container, layer);
    return layer;
  }
  function create(marker){
    var node = document.createElement('div');
    node.className = marker.draft ? 'marker draft' : 'marker';
    var pin = document.createElement(marker.draft ? 'span' : 'button');
    pin.className = 'pin';
    if (marker.draft) {
      node.setAttribute('aria-hidden', 'true');
    } else {
      pin.type = 'button';
      pin.dataset.commentId = marker.id;
      pin.addEventListener('click', function(event){
        event.stopPropagation();
        var current = nodes.get(marker.id)?.marker;
        var rect = current?.nestedPin ? pin.getBoundingClientRect() : null;
        emit('click', marker.id, current?.point,
          rect ? { x:rect.x + rect.width / 2, y:rect.y + rect.height / 2 } : undefined);
      });
      pin.addEventListener('pointerenter', function(event){
        if (event.pointerType !== 'touch') emit('enter', marker.id);
      });
      pin.addEventListener('pointerleave', function(){ emit('leave', marker.id); });
    }
    var text = document.createElement('span');
    text.setAttribute('aria-hidden', 'true');
    var image = document.createElement('img');
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.hidden = true;
    image.onload = function(){ image.hidden = false; };
    image.onerror = function(){ image.hidden = true; text.hidden = false; };
    pin.append(text, image);
    node.appendChild(pin);
    return { marker:marker, node:node, pin:pin, text:text, image:image, avatar:'', avatarPending:false };
  }
  function updatePositions(scrollTarget){
    var documentLayer = layers.get(document.documentElement);
    var rect = documentLayer?.host.isConnected ? documentLayer.host.getBoundingClientRect() : null;
    var rootScrolled = scrollTarget === document || scrollTarget === document.scrollingElement;
    var measured = [];
    nodes.forEach(function(entry){
      var marker = entry.marker;
      // A saved document coordinate moves natively with the page.
      if (scrollTarget && marker.point && !marker.point.containerSelector) return;
      if (scrollTarget && !rootScrolled && marker.point?.containerSelector) {
        var container;
        try { container = document.querySelector(marker.point.containerSelector); } catch (_) {}
        if (container && scrollTarget !== container && !scrollTarget.contains?.(container)) return;
      }
      measured.push({ entry:entry, point:readPoint(marker) });
    });
    measured.forEach(function(item){
      var entry = item.entry;
      var point = item.point;
      if (entry.node.hidden !== !point) entry.node.hidden = !point;
      if (!point) return;
      var origin = point.origin;
      var inFlow = origin?.pinLayer === 'flow';
      var layer = mount(point.container || document.documentElement, inFlow);
      var x = point.x;
      var y = point.y;
      if (inFlow) {
        var layerRect = layer.host.getBoundingClientRect();
        x -= (layerRect.left - origin.x) / origin.scaleX;
        y -= (layerRect.top - origin.y) / origin.scaleY;
      } else if (!point.container) {
        if (!rect) rect = layer.host.getBoundingClientRect();
        x -= rect.left;
        y -= rect.top;
      }
      var left = x + 'px';
      var top = y + 'px';
      if (entry.node.style.left !== left) entry.node.style.left = left;
      if (entry.node.style.top !== top) entry.node.style.top = top;
      if (entry.node.parentNode !== layer.root) layer.root.appendChild(entry.node);
    });
    layers.forEach(function(layer, container){
      if (!layer.host.isConnected || layer.root.childElementCount === 1) {
        layer.host.remove();
        layers.delete(container);
      }
    });
  }
  function update(markers, nextScale){
    var scale = Number.isFinite(nextScale) && nextScale > 0 ? nextScale : 1;
    var nextInverseScale = String(1 / scale);
    if (nextInverseScale !== inverseScale) {
      inverseScale = nextInverseScale;
      layers.forEach(function(layer){ layer.host.style.setProperty('--inverse-scale', inverseScale); });
    }
    var keep = new Set();
    markers.forEach(function(marker){
      keep.add(marker.id);
      var entry = nodes.get(marker.id);
      if (!entry) {
        entry = create(marker);
        nodes.set(marker.id, entry);
      }
      entry.marker = marker;
      entry.node.dataset.testid = marker.testId;
      if (marker.draft) return;
      entry.pin.setAttribute('aria-expanded', marker.expanded ? 'true' : 'false');
      entry.pin.setAttribute('aria-label', marker.label);
      entry.pin.toggleAttribute('data-comment-hovered', marker.hovered);
      entry.pin.toggleAttribute('data-status', Boolean(marker.status));
      if (marker.status) entry.pin.dataset.status = marker.status;
      entry.pin.title = marker.title;
      entry.pin.style.setProperty('--pin-color', marker.color || '#8a65d1');
      entry.text.textContent = marker.initial;
      var avatarPending = marker.avatarPending === true;
      if (entry.avatar !== marker.avatar || entry.avatarPending !== avatarPending) {
        entry.avatar = marker.avatar;
        entry.avatarPending = avatarPending;
        entry.text.hidden = Boolean(marker.avatar || avatarPending);
        entry.image.hidden = true;
        if (marker.avatar) {
          entry.image.src = marker.avatar;
          if (entry.image.complete && entry.image.naturalWidth > 0) entry.image.hidden = false;
        } else entry.image.removeAttribute('src');
      }
    });
    nodes.forEach(function(entry, id){
      if (keep.has(id)) return;
      entry.node.remove();
      nodes.delete(id);
    });
    updatePositions();
  }
  return { update:update, position:updatePositions };
}`;

const COMMENT_ACTION_SELECTOR = [
  'button', 'a[href]', 'area[href]', 'input:not([type="hidden"])', 'textarea', 'select', 'label',
  'details > summary', 'audio[controls]', 'video[controls]', '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]', '[role="link"]', '[role="tab"]', '[role="checkbox"]', '[role="radio"]', '[role="switch"]',
  '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]', '[role="option"]', '[role="slider"]',
  '[data-od-page-link]', '[popovertarget]', '[commandfor]', '[aria-controls]',
  '[data-dismiss]', '[data-bs-dismiss]', '[onclick]',
].join(', ');

export const DEFAULT_COMMENT_ALT_HINT = '按住 {key} 可评论';

const COMMENT_POINTER_CSS = `
html[data-od-comment-picker],
html[data-od-comment-picker] body { cursor: crosshair; }
[data-od-comment-cursor="pick"] { cursor: crosshair !important; }
[data-od-comment-cursor="action"] { cursor: pointer !important; }
[data-od-comment-alt-hint] {
  all: initial;
  position: fixed;
  z-index: 2147483647;
  max-width: calc(100vw - 16px);
  box-sizing: border-box;
  margin: 0;
  padding: 5px 8px;
  border-radius: 6px;
  background: #353535;
  color: #fff;
  font: 12px/1.4 system-ui, sans-serif;
  pointer-events: none !important;
}
[data-od-comment-alt-hint][hidden] { display: none !important; }
`;

// The selection bridge and same-origin share fallback use the same pointer rules.
export const COMMENT_POINTER_FACTORY = `function(doc, onHover, pickControls){
  var view = doc.defaultView;
  var platform = view.navigator.userAgentData?.platform || view.navigator.platform;
  var modifierKey = /^mac/i.test(platform) ? '⌥ Option' : 'Alt';
  var selector = ${JSON.stringify(COMMENT_ACTION_SELECTOR)};
  var cursorAttr = 'data-od-comment-cursor';
  var enabled = false;
  var alt = false;
  var label = ${JSON.stringify(DEFAULT_COMMENT_ALT_HINT)}.replace('{key}', modifierKey);
  var point = null;
  var hit = null;
  var action = null;
  var hint = null;

  function controlAt(node){
    if (!node?.closest || node.closest('[inert], [aria-disabled="true"], :disabled')) return null;
    var control = node.closest(selector);
    if (control) return control;
    if (node === hit) return action;
    if (node === doc.body || node === doc.documentElement || view.getComputedStyle(node).cursor !== 'pointer') return null;
    while (node.parentElement && node.parentElement !== doc.body
      && view.getComputedStyle(node.parentElement).cursor === 'pointer') node = node.parentElement;
    return node;
  }
  function hideHint(){
    if (!hint || hint.hidden) return;
    hint.hidePopover?.();
    hint.hidden = true;
  }
  function updateHint(){
    if (!enabled || !point || !action || alt || !label) { hideHint(); return; }
    if (!hint) {
      hint = doc.createElement('span');
      hint.setAttribute('data-od-comment-alt-hint', '');
      hint.setAttribute('role', 'tooltip');
      if (typeof hint.showPopover === 'function') hint.setAttribute('popover', 'manual');
      hint.hidden = true;
      doc.documentElement.appendChild(hint);
    }
    if (hint.textContent !== label) hint.textContent = label;
    if (hint.hidden) {
      hint.hidden = false;
      hint.showPopover?.();
    }
    var left = point.clientX + 14;
    var top = point.clientY + 16;
    if (left + hint.offsetWidth + 8 > view.innerWidth) left = point.clientX - hint.offsetWidth - 12;
    if (top + hint.offsetHeight + 8 > view.innerHeight) top = point.clientY - hint.offsetHeight - 12;
    hint.style.left = Math.max(8, left) + 'px';
    hint.style.top = Math.max(8, top) + 'px';
  }
  function render(){
    var cursor = action && !alt ? 'action' : 'pick';
    if (hit && hit.getAttribute(cursorAttr) !== cursor) hit.setAttribute(cursorAttr, cursor);
    updateHint();
  }
  function publishHover(){
    onHover?.(action && !alt ? null : point, action);
  }
  function setAlt(pressed){
    if (alt === pressed) return;
    alt = pressed;
    render();
    publishHover();
  }
  function clear(){
    hit?.removeAttribute(cursorAttr);
    hit = action = point = null;
    hideHint();
    publishHover();
  }
  function track(event){
    if (!enabled || event.pointerType === 'touch') return;
    var node = event.target;
    var changed = hit !== node || alt !== event.altKey;
    point = event;
    if (hit !== node) {
      hit?.removeAttribute(cursorAttr);
      action = pickControls ? null : controlAt(node);
      hit = node?.setAttribute ? node : null;
    }
    alt = event.altKey;
    render();
    if (changed) publishHover();
  }
  function setEnabled(next, hintText){
    if (hintText) label = hintText.replace('{key}', modifierKey);
    if (enabled === next) { updateHint(); return; }
    enabled = next;
    doc.documentElement.toggleAttribute('data-od-comment-picker', enabled);
    if (!enabled) { alt = false; clear(); }
  }
  var style = doc.createElement('style');
  style.textContent = ${JSON.stringify(COMMENT_POINTER_CSS)};
  (doc.head || doc.documentElement).appendChild(style);
  doc.addEventListener('pointerover', track, true);
  doc.addEventListener('pointermove', track, true);
  doc.addEventListener('pointerout', function(event){ if (!event.relatedTarget && hit) clear(); }, true);
  view.addEventListener('keydown', function(event){ if (enabled && event.key === 'Alt') setAlt(event.altKey); }, true);
  view.addEventListener('keyup', function(event){ if (enabled && event.key === 'Alt') setAlt(event.altKey); }, true);
  view.addEventListener('blur', function(){ setAlt(false); });
  return { controlAt:controlAt, setEnabled:setEnabled, setAlt:setAlt };
}`;

// Selection bridge: shared substrate for Comment mode and Inspect mode.
// Both modes pick a [data-od-id] / [data-screen-label] element on click;
// the difference is what the host does with the selection — annotate
// (Comment) or live-tune basic styles (Inspect).
//
// Inspect adds four messages on top of the comment protocol:
//   in:  { type: 'od:inspect-set', elementId, selector, prop, value }
//        Apply (or unset, when value === '') a per-element CSS override.
//   in:  { type: 'od:inspect-reset', elementId? } Clear overrides for one
//        element, or all if elementId is omitted.
//   in:  { type: 'od:inspect-extract' } Reply with the cumulative
//        override map so the host can persist to source.
//   in:  { type: 'od:inspect-replay', overrides } Replace the in-memory
//        override map with the host's authoritative set so the iframe
//        preview matches host state after every srcdoc rebuild. Without
//        this the bridge re-hydrates only the persisted <style> block on
//        load, so any unsaved edit the host still holds disappears from
//        the preview while saveInspectToSource() can later commit CSS the
//        user is no longer seeing. Re-validates every entry under the
//        same allow-list / value sanitizer applied to od:inspect-set.
//   out: { type: 'od:inspect-overrides', overrides } The current snapshot,
//        sent in reply to extract and after every set/reset/replay. The
//        host re-derives the persisted CSS body from the structured map
//        under its own allow-list — the bridge's own stylesheet text is
//        NOT included in this message because artifact JS can forge a
//        same-source od:inspect-overrides containing a hostile `css`.
//
// Overrides are written into a single <style data-od-inspect-overrides>
// block in <head>, with `!important` on every property so the bridge
// can defeat author inline styles (common in agent-generated HTML).
//
// Security: this bridge runs inside a sandboxed iframe but still shares the
// host page context for the override <style> element. The message listener
// does NOT validate ev.origin — the web app runs on configurable ports and
// preview domains, so the host origin is not stable. The bridge therefore
// trusts any parent that can postMessage to it and relies on iframe
// sandboxing + the prop allow-list / value sanitization below to contain
// damage. Any parent able to postMessage here can already mount the iframe.
export function buildPreviewSelectionBridge(
  pageIdPattern: RegExp,
  options: {
    initialCommentMode?: boolean;
    initialInspectMode?: boolean;
    shareReview?: boolean;
    nestedPreview?: boolean;
  } = {},
): { script: string; style: string } {
  const initialComment = options.initialCommentMode ? 'true' : 'false';
  const initialInspect = options.initialInspectMode ? 'true' : 'false';
  const script = `<script data-od-selection-bridge>(function(){
  var trimCollectionSteps = (${trimUnrelatedCollectionPopovers.toString()});
  var commentEnabled = ${initialComment};
  var inspectEnabled = ${initialInspect};
  var shareReview = ${Boolean(options.shareReview)};
  var nestedPreview = ${Boolean(options.nestedPreview)};
  var interactionRecorder = (${PREVIEW_COMMENT_RECORDER})(function(el){
    return annotatedSelectorFor(el) || (el.id && !/^h-id-\\d+-\\d+$/.test(el.id) && '#' + esc(el.id)) || domSelectorFor(el);
  }, prepareObservedDialogClose, function(table){ return commentCollections.recordedPager(table); },
  function(table, pager){ return commentCollections.pagerItem(table, pager)?.active; },
  function(){ schedulePostTargets(true); });
  var commentCollections = (${PREVIEW_COMMENT_COLLECTION})(commentStatePath, domSelectorFor, queryCommentElement,
    visibleTarget, function(el){
      for (var node = el; node && node !== document.body; node = node.parentElement) {
        if (node.matches('[popover], [role="menu"], [role="listbox"], [role="tooltip"]')
          || interactionRecorder?.matchesLayer(node, { kind:'popover' })) return true;
      }
      return false;
    }, replayCommentAction, interactionRecorder);
  var commentAltHint = ${JSON.stringify(DEFAULT_COMMENT_ALT_HINT)};
  // Comment mode has two sub-tools (kept on the host side as boardTool):
  //   'picker' — click-to-select an element for annotation.
  //   'pod'    — pointer-drag a freeform stroke that the host turns into a
  //              pod selection covering whatever the stroke encloses.
  // Inspect mode always uses 'picker'-style click selection regardless of
  // this value.
  var mode = 'picker';
  var hoveredId = null;
  var drawing = false;
  var stroke = [];
  var strokeFrame = null;
  var postTargetsTimer = null;
  // overrides[elementId] = { selector: '[data-od-id="x"]', props: { color: '#fff', ... } }
  var overrides = Object.create(null);
  var styleEl = null;
  // Allow-list of CSS properties the host may override. A malicious parent
  // could otherwise smuggle arbitrary CSS (or, with </style>, raw HTML)
  // through od:inspect-set. Keep this in sync with the InspectPanel UI.
  var ALLOWED_PROPS = {
    'color': true,
    'background-color': true,
    'font-size': true,
    'font-weight': true,
    'font-family': true,
    'line-height': true,
    'text-align': true,
    'padding': true,
    'padding-top': true,
    'padding-right': true,
    'padding-bottom': true,
    'padding-left': true,
    'border-radius': true
  };
  // Reject any value that could break out of a 'prop: value' declaration:
  // semicolons (extra declarations), braces (close the rule), angle
  // brackets (close the <style> tag), and newlines (defense in depth).
  var UNSAFE_VALUE = /[;{}<>\\n\\r]/;
  function active(){ return commentEnabled || inspectEnabled; }
  function deckSlideIndexForPayload(){
    try {
      var state = window.__odDeckSlideState && window.__odDeckSlideState();
      if (state && typeof state.active === 'number' && state.count > 1) return state.active;
    } catch (_) {}
    return null;
  }
  function elementVisibleForComment(el, rect){
    if (!el || !rect || rect.width <= 0 || rect.height <= 0) return false;
    try {
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    } catch (_) {}
    for (var parent = el; parent && parent !== document.body; parent = parent.parentElement) {
      if (!parent.matches(commentStateSelector)) continue;
      if (parent.tagName === 'DETAILS' && (parent === el || el.closest('summary')?.parentElement === parent)) continue;
      if (!commentStateVisible(parent, commentStateKind(parent))) return false;
    }
    return true;
  }
  function commentElementHidden(el){
    var visibility = window.getComputedStyle(el).visibility;
    if (visibility === 'hidden' || visibility === 'collapse') return true;
    var target = el;
    for (; el; el = el.parentElement) {
      var style = window.getComputedStyle(el);
      if (style.display === 'none' || Number(style.opacity) === 0 || style.contentVisibility === 'hidden') return true;
      if (el.matches(commentStateSelector)) {
        var kind = commentStateKind(el);
        if (kind === 'details' && (el === target || target.closest('summary')?.parentElement === el)) continue;
        if (!commentStateVisible(el, kind)) return true;
      }
    }
    return false;
  }
  var commentNavigationPanel = 'aside[aria-label], nav, [role="navigation"]';
  function fixedCommentLayer(el){
    for (; el; el = el.parentElement) {
      var style = window.getComputedStyle(el);
      if (style.position === 'fixed') return { element:el, style:style };
    }
    return null;
  }
  function attachedCommentViewportPoint(rect, position){
    var x = Number.isFinite(position?.mx) && position.width > 0 ? position.mx / position.width : 0.5;
    var y = Number.isFinite(position?.my) && position.height > 0 ? position.my / position.height : 0.5;
    return { x:rect.left + rect.width * x, y:rect.top + rect.height * y };
  }
  function offscreenCommentPanel(target, position){
    var panel = fixedCommentLayer(target)?.element;
    if (!panel) return null;
    var rect = panel.getBoundingClientRect();
    var width = window.innerWidth;
    var height = window.innerHeight;
    if (!rect.width || !rect.height) return null;
    if (rect.right <= 0 || rect.left >= width || rect.bottom <= 0 || rect.top >= height) return panel;
    if (rect.left >= 0 && rect.right <= width && rect.top >= 0 && rect.bottom <= height) return null;
    // A closed panel can leave a thin strip on-screen while the marked spot is outside it.
    var point = attachedCommentViewportPoint(target === panel ? rect : target.getBoundingClientRect(), position);
    return (rect.left < 0 && point.x < 0) || (rect.right > width && point.x >= width)
      || (rect.top < 0 && point.y < 0) || (rect.bottom > height && point.y >= height) ? panel : null;
  }
  function esc(value){ try { return window.CSS && CSS.escape ? CSS.escape(value) : String(value).replace(/"/g, '\\\\"'); } catch (_) { return String(value); } }
  // Recompute the selector from elementId rather than trusting the one in
  // the inbound message — a forged selector like
  // '} </style><script>...' would otherwise be concatenated into the
  // override <style> sheet verbatim. The hint string is only inspected to
  // decide which attribute kind (data-od-id vs data-screen-label) was the
  // user's pick at click time, so we tune the same node the host
  // serializer keys off; the hint itself is never written into CSS.
  function safeSelectorFor(elementId, hint){
    var id = String(elementId);
    var kind = null;
    if (typeof hint === 'string') {
      if (hint.indexOf('[data-od-id=') === 0) kind = 'data-od-id';
      else if (hint.indexOf('[data-screen-label=') === 0) kind = 'data-screen-label';
    }
    if (kind === 'data-screen-label' && document.querySelector('[data-screen-label="' + esc(id) + '"]')) {
      return '[data-screen-label="' + esc(id) + '"]';
    }
    if (kind === 'data-od-id' && document.querySelector('[data-od-id="' + esc(id) + '"]')) {
      return '[data-od-id="' + esc(id) + '"]';
    }
    if (document.querySelector('[data-od-id="' + esc(id) + '"]')) {
      return '[data-od-id="' + esc(id) + '"]';
    }
    if (document.querySelector('[data-screen-label="' + esc(id) + '"]')) {
      return '[data-screen-label="' + esc(id) + '"]';
    }
    return null;
  }
  function ensureStyleEl(){
    if (styleEl && styleEl.isConnected) return styleEl;
    styleEl = document.querySelector('style[data-od-inspect-overrides]');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.setAttribute('data-od-inspect-overrides', '');
      (document.head || document.documentElement).appendChild(styleEl);
    }
    return styleEl;
  }
  // Hydrate the in-memory override map from any persisted
  // <style data-od-inspect-overrides> block already in the document.
  // Without this, the first od:inspect-set rebuilds the sheet from an
  // empty map and silently drops every previously saved rule for other
  // elements — a subsequent Save-to-source would then erase them from
  // the artifact too.
  function hydrateOverridesFromDom(){
    var existing = document.querySelector('style[data-od-inspect-overrides]');
    if (!existing) return;
    var text = existing.textContent || '';
    var ruleRe = /(\\[data-(?:od-id|screen-label)="[^"]*"\\])\\s*\\{\\s*([^}]*)\\}/g;
    var match;
    while ((match = ruleRe.exec(text)) !== null) {
      var selector = match[1];
      var declBody = match[2];
      var idMatch = selector.match(/="([^"]*)"/);
      if (!idMatch) continue;
      var elementId = idMatch[1];
      var props = Object.create(null);
      var decls = declBody.split(';');
      for (var d = 0; d < decls.length; d++) {
        var raw = decls[d];
        if (!raw) continue;
        var colon = raw.indexOf(':');
        if (colon <= 0) continue;
        var name = raw.slice(0, colon).trim().toLowerCase();
        if (!Object.prototype.hasOwnProperty.call(ALLOWED_PROPS, name)) continue;
        var value = raw.slice(colon + 1).replace(/!important/i, '').trim();
        if (!value || UNSAFE_VALUE.test(value)) continue;
        props[name] = value;
      }
      if (Object.keys(props).length) {
        overrides[elementId] = { selector: selector, props: props };
      }
    }
    styleEl = existing;
  }
  function rebuildStyleSheet(){
    var el = ensureStyleEl();
    var lines = [];
    Object.keys(overrides).forEach(function(id){
      var entry = overrides[id];
      if (!entry) return;
      var props = entry.props || {};
      var keys = Object.keys(props);
      if (!keys.length) return;
      var body = keys.map(function(k){ return k + ': ' + props[k] + ' !important'; }).join('; ');
      lines.push(entry.selector + ' { ' + body + ' }');
    });
    el.textContent = lines.join('\\n');
  }
  function postOverrides(){
    var clean = {};
    Object.keys(overrides).forEach(function(id){
      var entry = overrides[id];
      if (entry && entry.props && Object.keys(entry.props).length) {
        clean[id] = { selector: entry.selector, props: Object.assign({}, entry.props) };
      }
    });
    // Intentionally do NOT include a css string here. Artifact code
    // running inside this iframe shares window.parent and could forge
    // od:inspect-overrides with a hostile css (e.g. </style><script>...).
    // The host re-derives CSS from the structured overrides map under
    // its own allow-list, so any stray css field on the wire would only
    // be a false-trust trap.
    try { window.parent.postMessage({ type: 'od:inspect-overrides', overrides: clean }, '*'); } catch (_) {}
  }
  function styleSnapshot(el){
    try {
      var cs = window.getComputedStyle(el);
      return {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight,
        paddingTop: cs.paddingTop,
        paddingRight: cs.paddingRight,
        paddingBottom: cs.paddingBottom,
        paddingLeft: cs.paddingLeft,
        borderRadius: cs.borderTopLeftRadius,
        textAlign: cs.textAlign,
        fontFamily: cs.fontFamily
      };
    } catch (_) { return null; }
  }
  function annotatedSelectorFor(el){
    var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
    if (!id) return null;
    return el.hasAttribute('data-od-id') ? '[data-od-id="' + esc(id) + '"]' : '[data-screen-label="' + esc(id) + '"]';
  }
  function domSelectorFor(el){
    if (!el || !el.tagName || el === document.documentElement || el === document.body) return null;
    var parts = [];
    var node = el;
    while (node && node !== document.documentElement && node !== document.body) {
      var tag = node.tagName ? node.tagName.toLowerCase() : '';
      if (!tag || /^(script|style|template|meta|link|title|noscript)$/.test(tag)) return null;
      var parent = node.parentElement;
      if (!parent) return null;
      var index = 1;
      var sibling = node.previousElementSibling;
      while (sibling) {
        if (sibling.tagName && sibling.tagName.toLowerCase() === tag) index++;
        sibling = sibling.previousElementSibling;
      }
      parts.unshift(tag + ':nth-of-type(' + index + ')');
      node = parent;
    }
    if (!parts.length) return null;
    return 'body > ' + parts.join(' > ');
  }
  function visibleTarget(el){
    if (!el || !el.getBoundingClientRect) return false;
    if (el === document.documentElement || el === document.body) return false;
    if (/^(script|style|template|meta|link|title|noscript)$/.test(el.tagName ? el.tagName.toLowerCase() : '')) return false;
    try {
      var rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      var cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') return false;
    } catch (_) {
      return false;
    }
    return true;
  }
function meaningfulDomFallbackTarget(el) {
  if (!visibleTarget(el)) return false;

  var tag = el.tagName ? el.tagName.toLowerCase() : '';

  if (el.matches(${JSON.stringify(COMMENT_ACTION_SELECTOR)})
    || /^(a|button|input|textarea|select|label|img|video|canvas|h1|h2|h3|h4|h5|h6|p|li|td|th)$/.test(tag)) {
    return true;
  }

  if (
    el.getAttribute &&
    (
      el.getAttribute('role') ||
      el.getAttribute('aria-label') ||
      el.getAttribute('title')
    )
  ) {
    return true;
  }

  if (tag === 'svg') {
    return !!(
      el.getAttribute &&
      (
        el.getAttribute('role') ||
        el.getAttribute('aria-label') ||
        el.getAttribute('title')
      )
    );
  }

  var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (!text) return false;

  if (/^(span|strong|em|b|i|small|code|mark)$/.test(tag)) return true;

  var meaningfulChildren = 0;
  for (var child = el.firstElementChild;child;child = child.nextElementSibling) {
    var childTag = child.tagName ? child.tagName.toLowerCase() : '';
    if (/^(script|style|template|meta|link|title|noscript)$/.test(childTag)) continue;
    if ((child.textContent || '').replace(/\s+/g, ' ').trim() || /^(img|video|canvas|svg|input|textarea|select)$/.test(childTag)) {
      meaningfulChildren++;
      if (meaningfulChildren > 1) return false;
    }
  }

  return true;
}
  function generatedRootAnnotation(el, id){
    return id === 'path-0' && el && el.parentElement === document.body && el.id === 'root';
  }
  var commentStateSelector = '[role="tabpanel"], dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], details, [popover], .tab-pane, .modal, .el-message-box__wrapper';
  var commentControlSelector = '[role="tab"], [aria-controls], [popovertarget], [data-target], [data-bs-target], [data-tab], [data-dialog], [data-dismiss], [data-bs-dismiss], [commandfor], details > summary';
  function queryCommentElement(selector){
    if (typeof selector !== 'string' || !selector || selector.length > 1024) return null;
    try { return document.querySelector(selector); } catch (_) { return null; }
  }
  function commentStateKind(el){
    if (el.matches('[role="tabpanel"], .tab-pane')) return 'tab';
    if (el.matches('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], .modal, .el-message-box__wrapper')) return 'dialog';
    if (el.matches('details')) return 'details';
    if (el.matches('[popover]')) return 'popover';
    return null;
  }
  function commentStatePath(el){
    return el.id ? '#' + esc(el.id) : annotatedSelectorFor(el) || domSelectorFor(el);
  }
  function linkedCommentControl(control, container){
    if (!control || !container) return false;
    var id = container.id;
    if (control.id && (container.getAttribute('aria-labelledby') || '').split(' ').includes(control.id)) {
      if (control.matches('button, [role="tab"], [role="button"]')) return true;
    }
    if (!id) return false;
    return ['aria-controls', 'popovertarget', 'data-target', 'data-bs-target', 'data-tab', 'data-dialog', 'commandfor', 'href']
      .some(function(attr){
        var value = control.getAttribute(attr);
        return value === id || value === '#' + id;
      });
  }
  function safeCommentControl(control){
    if (!control || typeof control.click !== 'function' || control.matches(':disabled')) return false;
    if (control.matches('button, input')) return control.type === 'button' || (control.tagName === 'BUTTON' && !control.form);
    if (control.matches('a')) return (control.getAttribute('href') || '').startsWith('#');
    return control.matches('[role="tab"], [role="button"], summary');
  }
  function recordedCommentControl(step){
    var control = queryCommentElement(step.trigger);
    if (!control || control.form || control.closest('[inert], [aria-disabled="true"], :disabled')
      || !visibleTarget(control) || document.querySelectorAll(step.trigger).length !== 1) return null;
    var nav = control.closest('nav, [role="navigation"]');
    if (step.kind === 'view' && interactionRecorder?.isAbilityControl(control)) {
      return interactionRecorder.matchesLabel(control, step.triggerLabel) ? control : null;
    }
    var supported = nav && control.matches('li, [role="menuitem"]:not(a):not(button)')
      || safeCommentControl(control) && (nav || control.closest('main, [role="main"]')
        && control.matches('button[type="button"], [role="button"]'));
    var label = (control.getAttribute('aria-label') || control.title || control.textContent || '').replace(/\\s+/g, ' ').trim();
    return supported && label === step.triggerLabel ? control : null;
  }
  function recordedCommentTargetMatches(target, comment){
    if (!comment.text || commentTargetText(target) === comment.text) return true;
    // A form's text can include the transient contents of its controls.
    // Require the exact form anchor inside the restored layer in that case.
    if (!target.matches('form') || queryCommentElement(comment.selector) !== target
      || document.querySelectorAll(comment.selector).length !== 1 || positionalAnchorMismatch(comment, target)) return false;
    var savedClasses = /\\sclass="([^"]+)"/.exec(comment.htmlHint || '')?.[1];
    return !savedClasses || savedClasses.trim().split(/\\s+/).every(function(name){ return target.classList.contains(name); });
  }
  function recordedCommentDialogMatches(dialog, target, comment){
    if (!dialog || !target || !dialog.contains(target) || !commentStateVisible(dialog, 'dialog')) return false;
    if (!recordedCommentTargetMatches(target, comment)) return false;
    return commentStateKind(dialog) === 'dialog'
      || dialog.parentElement === document.body && dialog.querySelector('form')
        && getComputedStyle(dialog).position === 'fixed';
  }
  function isRecordedCommentLayer(step){
    return (step?.kind === 'popover' && step.contentKey && !step.trigger)
      || (step?.triggerLabel && (step.triggerAction === 'click' || step.triggerAction === 'focus' || step.triggerAction === 'drop'
          || interactionRecorder.passiveAction(step.triggerAction))
        && (step.kind === 'dialog' || step.kind === 'popover'));
  }
  function recordedCommentLayerMatches(step){
    var el = queryCommentElement(step.selector);
    if (step.observedSurface && queryCommentElement(step.trigger)?.getAttribute('aria-expanded') !== 'true') return false;
    return el && document.querySelectorAll(step.selector).length === 1 && interactionRecorder?.matchesLayer(el, step);
  }
  function isReplayLayer(step){
    return isRecordedCommentLayer(step) || step?.kind === 'dialog' && Boolean(step.triggerLabel);
  }
  function popupLabelMatches(layer, step, comment, selector, allowFocusedOpener){
    if (!interactionRecorder.matchesLayer(layer, { kind:'popover' })) return false;
    var opener = queryCommentElement(step.trigger);
    if (!opener || document.querySelectorAll(step.trigger).length !== 1
      || !interactionRecorder.allows(opener, step.triggerAction) || !interactionRecorder.matchesLabel(opener, step.triggerLabel)) return false;
    if (replayedCommentLayers.get(layer)?.trigger !== step.trigger && !linkedCommentControl(opener, layer)
      && !(allowFocusedOpener && step.triggerAction === 'focus' && document.activeElement === opener)) return false;
    var target = queryCommentElement(selector);
    if (!target || !layer.contains(target) || target.childElementCount || positionalAnchorMismatch(comment, target)
      || target.closest('td, [role="gridcell"], [role="option"], [role="menuitem"], button, a[href], [role="button"], [contenteditable="true"]')) return false;

    // A text label in an unchanged group can still name the same anchor when
    // other contents change. A cell's value alone cannot prove its identity.
    var classes = /\\sclass="([^"]+)"/.exec(comment.htmlHint || '')?.[1]?.trim().split(/\\s+/);
    if (!classes?.length || !classes.every(function(name){ return target.classList.contains(name); })) return false;
    var labels = Array.from(target.parentElement.children).filter(function(el){
      return el.localName === target.localName && classes.every(function(name){ return el.classList.contains(name); });
    });
    return labels.length > 1 && labels.every(function(el){ return !el.childElementCount; })
      && recordedCommentTargetMatches(target, comment)
      && labels.filter(function(el){ return recordedCommentTargetMatches(el, comment); }).length === 1;
  }
  function recordedCommentReplay(comment, steps){
    var relevantSteps = trimCollectionSteps(steps, comment.position?.collectionAnchor?.selector);
    if (relevantSteps !== steps) {
      steps = relevantSteps || [];
      comment = Object.assign({}, comment, { interactionSteps:relevantSteps });
    }
    if (!interactionRecorder || !steps?.some(isReplayLayer)) return { comment:comment, steps:steps };
    // Portalled layers can be reinserted at a different body index. Rebase
    // only when the rendered layer still proves the saved target or opener.
    var moved = new Map();
    var layers;
    var matchedPopupLabel = false;
    function rebase(selector){
      var prefix = '';
      for (var saved of moved.keys()) {
        if (saved.length > prefix.length && (selector === saved || selector?.startsWith(saved + ' > '))) prefix = saved;
      }
      return prefix ? moved.get(prefix) + selector.slice(prefix.length) : selector;
    }
    var resolved = steps.map(function(step, index){
      if (!step) return step;
      var path = step.selector;
      var trigger = rebase(step.trigger);
      var candidateStep = trigger === step.trigger ? step : Object.assign({}, step, { trigger:trigger });
      var canMatchPopupLabel = index === steps.length - 1 && step.kind === 'popover' && step.contentKey
        && step.triggerLabel && step.triggerAction && comment.selector?.startsWith(path + ' > ')
        && /\\p{L}/u.test(comment.text || '') && !/\\p{N}/u.test(comment.text)
        && !steps.slice(0, index).some(function(previous){ return previous?.selector === path; });
      if (isReplayLayer(step) && path?.startsWith('body > ') && !moved.has(path)) {
        function matches(layer, scoped){
          if (!interactionRecorder.matchesLayer(layer, { kind:step.kind })) return false;
          var live = domSelectorFor(layer);
          function within(selector){
            if (selector === path || selector?.startsWith(path + ' > ')) return live + selector.slice(path.length);
          }
          if (step.kind === 'popover' && step.contentKey) {
            for (var i = index; i < steps.length && steps[i]?.selector === path; i++) {
              if (interactionRecorder.matchesLayer(layer, steps[i])) return true;
            }
            return canMatchPopupLabel && popupLabelMatches(layer, candidateStep, comment,
              within(comment.selector), live === path);
          }
          var selector = within(comment.selector);
          var target = queryCommentElement(selector);
          if (target && !positionalAnchorMismatch(comment, target)
            && recordedCommentTargetMatches(target, Object.assign({}, comment, { selector:selector }))) return true;
          var next = steps[index + 1];
          var opener = queryCommentElement(within(next?.trigger));
          if (!isRecordedCommentLayer(next) || !next.trigger?.startsWith(path + ' > ')) return false;
          return (opener && interactionRecorder.allows(opener, next.triggerAction, layer)
            && interactionRecorder.matchesLabel(opener, next.triggerLabel))
            || (scoped && interactionRecorder.scopedTrigger(next, layer));
        }
        var original = queryCommentElement(rebase(path));
        if (!matches(original)) {
          layers = layers || interactionRecorder.visibleLayers();
          var candidates = Array.from(layers.keys()).filter(function(layer){ return matches(layer, false); });
          if (!candidates.length) {
            candidates = Array.from(layers.keys()).filter(function(layer){ return matches(layer, true); });
          }
          if (candidates.length === 1) moved.set(path, domSelectorFor(candidates[0]));
        }
      }
      var selector = rebase(path);
      if (canMatchPopupLabel) {
        var popup = queryCommentElement(selector);
        matchedPopupLabel = !interactionRecorder.matchesLayer(popup, step)
          && popupLabelMatches(popup, candidateStep, comment, rebase(comment.selector), selector === path);
      }
      var dismiss = step.dismiss && Object.assign({}, step.dismiss, { selector:rebase(step.dismiss.selector) });
      return Object.assign({}, step, { selector:selector, trigger:trigger, dismiss:dismiss,
        contentKey:matchedPopupLabel ? undefined : step.contentKey });
    });
    if (!moved.size && !matchedPopupLabel) return { comment:comment, steps:steps };
    var selector = rebase(comment.selector);
    var point = comment.contentPoint;
    var collection = comment.position?.collectionAnchor;
    var appliedFilters = collection?.appliedFilters;
    var position = collection ? Object.assign({}, comment.position, {
      collectionAnchor:Object.assign({}, collection, {
        selector:rebase(collection.selector),
        pager:collection.pager && Object.assign({}, collection.pager, { selector:rebase(collection.pager.selector) }),
        appliedFilters:appliedFilters && {
          action:Object.assign({}, appliedFilters.action, { selector:rebase(appliedFilters.action.selector) }),
          choices:appliedFilters.choices.map(function(choice){ return Object.assign({}, choice, { selector:rebase(choice.selector) }); })
        },
        scroll:collection.scroll && Object.assign({}, collection.scroll, { selector:rebase(collection.scroll.selector) })
      })
    }) : comment.position;
    return { steps:resolved, comment:Object.assign({}, comment, {
      selector:selector,
      position:position,
      interactionSteps:resolved,
      contentPoint:point && Object.assign({}, point, { containerSelector:rebase(point.containerSelector) })
    }) };
  }
  function recordedCommentLayersMatch(steps, target, comment){
    var layers = new Map(steps.filter(isRecordedCommentLayer).map(function(step){ return [step.selector, step]; }));
    if (!layers.size) return true;
    var last = steps.findLast(isRecordedCommentLayer);
    var finalLayer = queryCommentElement(last.selector);
    var passiveOpener = interactionRecorder.passiveAction(last.triggerAction) && queryCommentElement(last.trigger);
    return (finalLayer?.contains(target) || passiveOpener?.contains?.(target))
      && recordedCommentTargetMatches(target, comment)
      && Array.from(layers.values()).every(recordedCommentLayerMatches);
  }
  function findCommentControl(container){
    var controls = document.querySelectorAll(commentControlSelector);
    for (var i = 0; i < controls.length; i++) {
      if (safeCommentControl(controls[i]) && linkedCommentControl(controls[i], container)) return controls[i];
    }
    return null;
  }
  function commentPanelOpener(panel){
    function visibleControl(control){
      return safeCommentControl(control) && visibleTarget(control) && !offscreenCommentPanel(control);
    }
    var linked = findCommentControl(panel);
    if (visibleControl(linked)) return linked;
    if (!panel.matches(commentNavigationPanel)) return null;
    var controls = Array.from(document.querySelectorAll('button[data-action="nav-open"]')).filter(visibleControl);
    return controls.length === 1 ? controls[0] : null;
  }
  function commentTabControl(step, panel, page){
    function safeTab(control){
      return safeCommentControl(control) && control.matches('[role="tab"]')
        && (!page || page.contains(control)) && visibleTarget(control)
        && !control.closest('[inert], [aria-disabled="true"], :disabled');
    }
    var saved = queryCommentElement(step.trigger);
    if (step.triggerAction === 'click' && interactionRecorder) {
      return safeTab(saved) && document.querySelectorAll(step.trigger).length === 1
        && interactionRecorder.allows(saved, 'click') && interactionRecorder.matchesLabel(saved, step.triggerLabel)
        && (!panel || interactionRecorder.ownsTabPanel(saved, panel)) ? saved : null;
    }
    if (!panel) {
      var panelId = saved?.getAttribute('aria-controls')?.trim();
      return panelId && step.selector === '#' + esc(panelId) && safeTab(saved)
        && document.querySelectorAll(step.trigger).length === 1 ? saved : null;
    }
    var linked = Array.from(document.querySelectorAll('[role="tab"]')).filter(function(control){
      return safeTab(control) && linkedCommentControl(control, panel);
    });
    if (linked.length) return linked.length === 1 ? linked[0] : null;

    // Older HUI artifacts expose only a scoped tab-*/pane-* id pair.
    var group = panel.closest('.h-tabs');
    if (!group || !panel.matches('.h-tab-pane[id^="pane-"]')
      || document.querySelectorAll(step.selector).length !== 1) return null;
    var tabs = Array.from(group.querySelectorAll('[role="tab"][id^="tab-"]')).filter(function(control){
      return control.closest('.h-tabs') === group && control.closest('[role="tablist"]')
        && control.id === 'tab-' + panel.id.slice(5);
    });
    return tabs.length === 1 && safeTab(tabs[0]) ? tabs[0] : null;
  }
  function scopedTabPanel(tab, savedPanel, scope){
    if (!tab) return null;
    var panels = Array.from(scope.querySelectorAll('[role="tabpanel"], .tab-pane'));
    var id = tab.getAttribute('aria-controls');
    if (id) {
      panels = panels.filter(function(panel){ return panel.id === id; });
    } else {
      panels = panels.filter(function(panel){ return panel === savedPanel || linkedCommentControl(tab, panel); });
    }
    return panels.length === 1 && interactionRecorder.ownsTabPanel(tab, panels[0]) ? panels[0] : null;
  }
  var initialDialogContent = new WeakMap();
  var changingDialogs = new WeakSet();
  function commentDialogTitle(dialog){
    return (dialog.getAttribute('aria-labelledby') || '').trim().split(/\\s+/)
      .map(function(id){ return document.getElementById(id)?.textContent || ''; }).join(' ').trim()
      || dialog.querySelector('h1, h2, h3, [role="heading"]')?.textContent
      || dialog.getAttribute('aria-label') || '';
  }
  function commentDialogKey(label){
    label = (label || '').replace(/\\s+/g, ' ').trim().slice(0, 256);
    if (!label) return '';
    var hash = 2166136261;
    for (var i = 0; i < label.length; i++) hash = Math.imul(hash ^ label.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36);
  }
  function dialogContentKey(dialog){
    return commentDialogKey(commentDialogTitle(dialog));
  }
  var commentAssetOpener = 'button[data-action="open"][data-id]';
  function commentDialogControlKey(control){
    var label = (control.getAttribute('aria-label') || '').trim();
    var subject = /^(?:查看(.+)详情|View (.+) details|预览\\s*(.+)|Preview\\s+(.+))$/i.exec(label);
    return subject ? commentDialogKey(subject[1] || subject[2] || subject[3] || subject[4]) : '';
  }
  function commentDialogOpener(step, page, dialog){
    var saved = queryCommentElement(step.trigger);
    if (safeCommentControl(saved) && (!page || page.contains(saved))) {
      if (saved.matches(commentAssetOpener)
        || (saved.matches('button[aria-label]') && step.contentKey && commentDialogControlKey(saved) === step.contentKey)
        || (dialog && linkedCommentControl(saved, dialog))
        || (saved.getAttribute('aria-controls') && saved.getAttribute('aria-haspopup') === 'dialog'
          && step.selector === '#' + esc(saved.getAttribute('aria-controls')))) return saved;
    }
    var assetId = dialog?.querySelector('[data-action="download"][data-id]')?.getAttribute('data-id');
    var matches = Array.from((page || document).querySelectorAll(commentAssetOpener + ', button[aria-label]')).filter(function(control){
      if (!safeCommentControl(control)) return false;
      if (assetId) return control.matches(commentAssetOpener) && control.getAttribute('data-id') === assetId;
      return step.contentKey && commentDialogControlKey(control) === step.contentKey
        && (control.matches(commentAssetOpener) || visibleTarget(control));
    });
    return matches.length === 1 ? matches[0] : null;
  }
  function commentTriggerPath(control){
    if (control?.matches(commentAssetOpener)) {
      var selector = commentAssetOpener + '[data-id="' + esc(control.getAttribute('data-id')) + '"]';
      if (queryCommentElement(selector) === control) return selector;
    }
    return control && commentStatePath(control);
  }
  function rememberDialogContent(){
    document.querySelectorAll('dialog, [role="dialog"], [aria-modal="true"]').forEach(function(dialog){
      var key = dialogContentKey(dialog);
      if (!initialDialogContent.has(dialog)) initialDialogContent.set(dialog, key);
      else if (initialDialogContent.get(dialog) !== key) changingDialogs.add(dialog);
    });
  }
  function dialogAwaitingContent(dialog){
    return dialog.hasAttribute('aria-labelledby') && !dialogContentKey(dialog);
  }
  function savedDialogImageHint(comment, target){
    var hint = typeof comment.htmlHint === 'string' ? comment.htmlHint : '';
    if (target?.tagName !== 'IMG' || !hint.startsWith('<img ')) return null;
    var alt = /\\salt="([^"]+)"/i.exec(hint)?.[1];
    var source = /\\ssrc="(data:image\\/[^"]+)/i.exec(hint)?.[1];
    return alt ? { alt:alt, source:source } : null;
  }
  function matchesDialogImageHint(image, hint){
    if (!hint || !image.alt || (hint.source && !image.src.startsWith(hint.source))) return false;
    if (image.alt === hint.alt) return true;
    var probe = document.createElement('img');
    probe.alt = image.alt;
    return probe.outerHTML === '<img alt="' + hint.alt + '">';
  }
  function findDialogImageCard(target, hint){
    if (!hint) return null;
    var images = Array.from(document.querySelectorAll('article img, [data-od-card] img')).filter(function(img){
      return img !== target && !img.closest('dialog, [role="dialog"]') && matchesDialogImageHint(img, hint);
    });
    return images.length === 1 ? images[0].closest('article, [data-od-card]') : null;
  }
  function unidentifiedDialogAnchor(comment, target){
    if (comment.pageId || !target) return false;
    var dialog = target.closest('dialog, [role="dialog"], [aria-modal="true"]');
    if (dialog?.matches(huiCommentDialog) && huiCommentTarget(target) && recordedCommentTargetMatches(target, comment)) {
      var recorded = comment.interactionSteps?.find(function(step){
        return step.kind === 'dialog' && step.triggerAction === 'click' && step.triggerLabel
          && queryCommentElement(step.selector) === dialog;
      });
      var opener = recorded && queryCommentElement(recorded.trigger);
      if (opener && document.querySelectorAll(recorded.trigger).length === 1
        && interactionRecorder?.allows(opener, 'click') && interactionRecorder.matchesLabel(opener, recorded.triggerLabel)) return false;
    }
    return dialog && (changingDialogs.has(dialog)
      || (dialog.hasAttribute('aria-labelledby') && initialDialogContent.get(dialog) === ''))
      && !comment.interactionSteps?.some(function(step){ return step.kind === 'dialog' && step.contentKey; })
      && !findDialogImageCard(target, savedDialogImageHint(comment, target));
  }
  var replayingCommentControl = null;
  var replayedPress = null;
  var commentFocusGesture = null;
  function releaseReplayedPress(){
    var press = replayedPress;
    if (!press) return;
    replayedPress = null;
    if (window.PointerEvent) press.control.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles:true, pointerId:1, pointerType:press.pointer, isPrimary:true
    }));
  }
  function replayCommentAction(control, action, verifiedFocus, step){
    commentFocusGesture = null;
    interactionRecorder.beginReplay(control);
    replayingCommentControl = control;
    try {
      if (action === 'focus') {
        var fired = false;
        function hearFocus(){ fired = true; }
        control.addEventListener('focus', hearFocus, true);
        try { control.focus({ preventScroll:true }); }
        finally { control.removeEventListener('focus', hearFocus, true); }
        // An inactive iframe may suppress native focus. Deliver the saved
        // event after the replay has verified the opener.
        if (!fired && (document.activeElement === control || verifiedFocus)) {
          control.dispatchEvent(new FocusEvent('focus'));
          control.dispatchEvent(new FocusEvent('focusin', { bubbles:true }));
        }
      }
      else if (interactionRecorder.passiveAction(action)) {
        if (action === 'keydown') {
          var keys = step.triggerKey.split('+');
          var key = keys.at(-1);
          var modifiers = new Set(keys.slice(0, -1));
          var shift = modifiers.has('Shift');
          control.dispatchEvent(new KeyboardEvent('keydown', { key:key.length === 1 && !shift ? key.toLowerCase() : key,
            bubbles:true, cancelable:true, composed:true, ctrlKey:modifiers.has('Control'), altKey:modifiers.has('Alt'),
            shiftKey:shift, metaKey:modifiers.has('Meta') }));
        } else {
          var box = control.getBoundingClientRect();
          var point = step.triggerPoint || { x:0.5, y:0.5 };
          var EventType = !action.startsWith('mouse') && window.PointerEvent || MouseEvent;
          if (action === 'pointerdown') {
            releaseReplayedPress();
            replayedPress = { control:control, pointer:step.triggerPointer || 'mouse' };
          }
          control.dispatchEvent(new EventType(action, { bubbles:!action.endsWith('enter'), cancelable:!action.endsWith('enter'), composed:true,
            button:action === 'contextmenu' ? 2 : action.startsWith('pointer') && action !== 'pointerdown' ? -1 : 0,
            buttons:action === 'pointerdown' ? 1 : 0, pointerId:1, pointerType:step.triggerPointer || 'mouse', isPrimary:true,
            clientX:box.x + point.x * box.width, clientY:box.y + point.y * box.height }));
        }
      }
      else control.click();
    } finally { replayingCommentControl = null; }
  }
  function restoreDialogImage(dialog, target, hint, step){
    var card = findDialogImageCard(target, hint);
    if (!card) return false;
    function matches(){
      return dialog.open && matchesDialogImageHint(target, hint)
        && (!step?.contentKey || dialogContentKey(dialog) === step.contentKey);
    }
    if (matches()) return true;
    var buttons = Array.from(card.querySelectorAll('button')).filter(function(button){
      var label = (button.getAttribute('aria-label') || button.textContent || '').replace(/\\s+/g, ' ').trim();
      return button.closest('article, [data-od-card]') === card && !button.form && safeCommentControl(button)
        && (/^(?:查看详情|View details)$/i.test(label) || linkedCommentControl(button, dialog));
    });
    if (buttons.length !== 1) return false;
    if (dialog.open) dialog.close();
    replayCommentAction(buttons[0]);
    return matches();
  }
  function commentHasNavigation(){
    return Boolean(document.querySelector('nav, [role="navigation"], [aria-current="page"], aside[aria-label] button.active'));
  }
  function commentViewHeading(main){
    var heading = Array.from(main?.querySelectorAll('h1, [role="heading"][aria-level="1"]') || [])
      .find(function(el){ return elementVisibleForComment(el, el.getBoundingClientRect()); });
    return (heading?.textContent || '').replace(/\\s+/g, ' ').trim();
  }
  function commentViewTitleKey(title){
    if (!title) return '';
    var hash = 0;
    for (var i = 0; i < title.length; i++) hash = (Math.imul(31, hash) + title.charCodeAt(i)) | 0;
    return (hash >>> 0).toString(36);
  }
  function commentViewKey(main){
    return interactionRecorder?.abilityKey(main) || commentViewTitleKey(commentViewHeading(main));
  }
  var commentViewControls = 'button[data-action="section"][data-section], button[data-action="category"][data-category]';
  var knownCommentViewTriggers = new Map();
  var knownCommentViews = new Map();
  function validCommentRouteHash(hash){
    return typeof hash === 'string' && hash.length <= 1024 && (hash === '' || hash.startsWith('#/')) && !/\\s/.test(hash);
  }
  function currentCommentViewHash(main){
    var hash = window.location.hash;
    if (hash) return validCommentRouteHash(hash) ? hash : undefined;
    if (interactionRecorder.hasDefaultViewRoute(main)) return '';
  }
  function hasRoutedCommentNavigation(){
    return Boolean(document.querySelector('nav a[href^="#/"], [role="navigation"] a[href^="#/"]'));
  }
  function rememberCommentView(){
    var main = document.querySelector('main, [role="main"]');
    var title = commentViewHeading(main);
    var key = commentViewTitleKey(title);
    if (!key) return;
    var observed = interactionRecorder.stepsFor(main).find(function(step){
      return step.kind === 'view' && step.contentKey === key && step.trigger;
    });
    if (observed && recordedCommentControl(observed) && knownCommentViews.size < 32) {
      knownCommentViews.set(key, { title:title, step:observed });
    }
    var controls = Array.from(document.querySelectorAll(commentViewControls)).filter(function(control){
      return control.getAttribute('aria-current') === 'page' && safeCommentControl(control);
    });
    if (controls.length !== 1) return;
    var control = controls[0];
    var action = control.getAttribute('data-action');
    var attribute = 'data-' + action;
    knownCommentViewTriggers.set(key, 'button[data-action="' + action + '"][' + attribute + '="'
      + esc(control.getAttribute(attribute)) + '"]');
  }
  function legacyCommentViewStep(comment){
    var main = queryCommentElement(comment.selector);
    if (!main?.matches('main, [role="main"]') || !comment.text) return null;
    var views = Array.from(knownCommentViews.values()).filter(function(view){
      return comment.text.includes(view.title) && queryCommentElement(view.step.selector) === main;
    });
    return views.length === 1 && views[0].step;
  }
  function commentViewOpener(step){
    var control = queryCommentElement(step.trigger || knownCommentViewTriggers.get(step.contentKey));
    if (control?.matches(commentViewControls) && safeCommentControl(control)) return control;
    var knownView = knownCommentViews.get(step.contentKey);
    if (knownView) {
      var known = recordedCommentControl(knownView.step);
      if (known) return known;
    }
    if (step.trigger || !step.contentKey || step.routeHash !== undefined || hasRoutedCommentNavigation()) return null;
    // An old view anchor may identify the view but predate recording its opener.
    // Reuse the recorded entry only when this file's saved observations agree.
    var recorded;
    for (var comment of watchedComments || []) {
      var view = comment.interactionSteps?.[0];
      if (view?.kind !== 'view' || view.selector !== step.selector || view.contentKey !== step.contentKey) continue;
      if (view.routeHash !== undefined) return null;
      if (!view.trigger || !view.triggerLabel) continue;
      if (recorded && (recorded.trigger !== view.trigger || recorded.triggerLabel !== view.triggerLabel)) return null;
      recorded = view;
    }
    var saved = recorded && recordedCommentControl(recorded);
    return saved?.closest('nav, [role="navigation"]') ? saved : null;
  }
  function commentBackdropDialog(el){
    if (!el?.matches('div[data-action="drawer-close"], div[data-action="modal-close"]')) return null;
    var layer = el.querySelector(':scope > [role="dialog"], :scope > [aria-modal="true"]');
    return layer && commentStateKind(layer) === 'dialog' ? layer : null;
  }
  function legacyCommentBackdrop(comment){
    return !comment.interactionSteps?.length
      && /^<div\\b[^>]*\\sdata-action="(?:drawer|modal)-close"/i.test(comment.htmlHint || '');
  }
  function legacyCommentBackdropMatches(comment, target){
    var dialog = commentBackdropDialog(target);
    var title = dialog && commentDialogTitle(dialog).trim();
    return Boolean(title && commentStateVisible(dialog, 'dialog') && comment.text?.includes(title)
      && (target.textContent || '').replace(/\\s+/g, ' ').trim().startsWith(comment.text.trim()));
  }
  function commentInteractionSteps(el, forCapture){
    var steps = [];
    el = commentBackdropDialog(el) || el;
    for (var node = el; node && node !== document.body; node = node.parentElement) {
      if (!node.matches(commentStateSelector)) continue;
      var kind = commentStateKind(node);
      if (!kind) continue;
      // A closed details element still displays its own summary.
      if (kind === 'details' && el.closest('summary')?.parentElement === node) continue;
      var selector = commentStatePath(node);
      if (!selector) continue;
      var trigger = kind === 'tab' || kind === 'dialog' || kind === 'popover' ? findCommentControl(node) : null;
      var contentKey = kind === 'dialog' && dialogContentKey(node);
      if (kind === 'dialog' && !trigger) trigger = commentDialogOpener({ contentKey:contentKey }, node.closest(commentPageSelector), node);
      var triggerSelector = commentTriggerPath(trigger);
      steps.unshift(Object.assign({ kind:kind, selector:selector },
        triggerSelector ? { trigger:triggerSelector } : {}, contentKey ? { contentKey:contentKey } : {}));
    }
    var hasDialog = steps.some(function(step){ return step.kind === 'dialog'; });
    if ((!steps.length || hasDialog) && !el.closest(commentPageSelector) && commentHasNavigation()) {
      var main = el.closest('main, [role="main"]') || (hasDialog ? document.querySelector('main, [role="main"]') : null);
      var viewKey = commentViewKey(main);
      var viewSelector = main && commentStatePath(main);
      if (viewKey && viewSelector) {
        rememberCommentView();
        var viewTrigger = knownCommentViewTriggers.get(viewKey);
        var knownView = !forCapture && !viewTrigger && knownCommentViews.get(viewKey)?.step;
        var routeHash = interactionRecorder?.abilityKey(main) ? undefined : currentCommentViewHash(main);
        if (!hasDialog || viewTrigger || routeHash !== undefined) {
          steps.unshift({ kind:'view', selector:viewSelector, contentKey:viewKey,
            trigger:!forCapture ? viewTrigger || knownView?.trigger : undefined, triggerLabel:knownView?.triggerLabel, routeHash:routeHash });
        }
      }
    }
    return steps;
  }
  function captureCommentSteps(target){
    var inferred = commentInteractionSteps(target, true);
    var observed = interactionRecorder.stepsFor(target, true);
    if (revealedHoverCommentId && !observed.some(function(step){ return step.hoverDisplay; })) {
      var restored = Array.from(replayedCommentLayers).find(function(entry){
        return entry[1].hoverDisplay && entry[0].contains(target) && recordedCommentLayerMatches(entry[1]);
      });
      if (restored) observed.push(restored[1]);
    }
    if (!observed?.length) return inferred;
    var hasOuterRoute = observed.some(isOuterCommentRoute);
    var steps = [];
    for (var step of observed) {
      if (isOuterCommentRoute(step)) {
        steps.push(step);
        continue;
      }
      var observedElement = queryCommentElement(step.selector);
      var index = inferred.findIndex(function(candidate){
        return candidate.kind === step.kind && (step.kind === 'view' || candidate.selector === step.selector
          || (observedElement && queryCommentElement(candidate.selector) === observedElement));
      });
      if (index >= 0) {
        steps.push(...inferred.splice(0, index));
        var structural = inferred.shift();
        if (step.kind === 'popover' && !step.trigger && structural.trigger) {
          steps.push(structural);
          continue;
        }
      }
      steps.push(step);
    }
    return steps.concat(inferred).map(function(step){
      return hasOuterRoute && step.kind === 'view' && step.contentKey && step.routeHash !== undefined
        ? Object.assign({}, step, { routeHash:undefined }) : step;
    });
  }
  function commentStateVisible(el, kind){
    if (kind === 'details') return el.open;
    if (kind === 'popover') {
      try { return el.matches(':popover-open'); } catch (_) { return false; }
    }
    if (kind === 'dialog' && el.tagName === 'DIALOG' && !el.open) return false;
    var style = window.getComputedStyle(el);
    return !el.hidden && el.getAttribute('aria-hidden') !== 'true'
      && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0
      && el.getClientRects().length > 0;
  }
  function commentStateMatches(el, step){
    if (isCommentRowExpansion(step)) return Boolean(interactionRecorder.expansionState(step, el)?.panel);
    if (isObservedHashView(step)) return interactionRecorder.hashViewMatches(step);
    if (isRecordedCommentRoute(step)) {
      var route = interactionRecorder.routeState();
      var control = recordedCommentRouteControl(step, route);
      return interactionRecorder.activeRouteMatches(step, control, route) || (interactionRecorder.routeMatches(step, control, route)
        && (route.marker || (interactionRecorder.routeSurfaceReady(route) && (step.routePageKey || interactionRecorder.routePageConfirmed(route)))));
    }
    if (step.kind === 'view') return el && step.contentKey && commentViewKey(el) === step.contentKey
      && (step.routeHash === undefined || currentLegacyRouteMatches(step.routeHash)
        || (!validCommentRouteHash(step.routeHash) && step.trigger && step.triggerLabel && window.location.hash === step.routeHash));
    return el && commentStateKind(el) === step.kind && commentStateVisible(el, step.kind)
      && (step.kind !== 'dialog' || !dialogAwaitingContent(el))
      && (!step.contentKey || dialogContentKey(el) === step.contentKey);
  }
  function isCommentRowExpansion(step){ return step?.kind === 'details' && step.triggerLabel?.startsWith('hui-row-expand'); }
  function savedExpansionContext(steps){
    var expansion = steps[0];
    if (!isCommentRowExpansion(expansion) || expansion.pager || !isRecordedCommentLayer(steps[1])) return null;
    // A legacy dialog can already name the exact expansion but omit its route and page.
    // Only reuse a matching saved expansion when the comment set agrees on its context.
    var context = null;
    var routeSignature = null;
    var pageSignature = null;
    for (var comment of watchedComments || []) {
      var route = comment.interactionSteps?.[0];
      var row = comment.interactionSteps?.[1];
      if (!isRecordedCommentRoute(route) || !isCommentRowExpansion(row)
        || expansion.selector !== row.selector || expansion.trigger !== row.trigger
        || expansion.contentKey !== row.contentKey || expansion.triggerLabel !== row.triggerLabel) continue;
      var currentRoute = JSON.stringify([route.routeHash, route.selector, route.trigger]);
      if (routeSignature && routeSignature !== currentRoute) return null;
      routeSignature = currentRoute;
      if (!row.pager) continue;
      var currentPage = JSON.stringify([row.pager.selector, row.pager.page]);
      if (pageSignature && pageSignature !== currentPage) return null;
      pageSignature = currentPage;
      if (route.routePageKey) {
        if (context && context.route.routePageKey !== route.routePageKey) return null;
        context = { route:route, row:row };
      }
    }
    return context;
  }
  function isRecordedCommentRoute(step){
    return step?.kind === 'view' && !step.contentKey && step.trigger && step.triggerLabel
      && typeof step.routeHash === 'string' && step.routeHash.startsWith('#/');
  }
  function isObservedHashView(step){
    return step?.kind === 'view' && step.routePageKey && !step.contentKey && !step.trigger
      && validCommentRouteHash(step.routeHash) && step.routeHash.startsWith('#/');
  }
  function isOuterCommentRoute(step){ return isRecordedCommentRoute(step) || isObservedHashView(step); }
  function recordedCommentRouteControl(step, route){
    var control = queryCommentElement(step.trigger);
    if (control && interactionRecorder.routeHref(control) === step.routeHash
      && document.querySelectorAll(step.trigger).length === 1 && interactionRecorder.allows(control, 'click')
      && interactionRecorder.matchesLabel(control, step.triggerLabel)) return control;
    // A remounted link may acquire a different selector. It can confirm the
    // same route once active, without supplying a new control to click.
    return route?.href === step.routeHash && interactionRecorder.matchesLabel(route.link, step.triggerLabel) ? route.link : null;
  }
  function currentLegacyRouteMatches(hash){
    if (hash === '') return window.location.hash === '';
    var route = interactionRecorder.routeState();
    return route.href ? route.href === hash && (route.marker === hash || interactionRecorder.routePageConfirmed(route))
      : window.location.hash === hash;
  }
  function routeHasTarget(route, target, comment){
    return Boolean(target && route.main?.contains(target) && !commentElementHidden(target)
      && recordedCommentTargetMatches(target, comment));
  }
  var transientNotice = '.h-message, .el-message, [data-toast][role="alert"], [data-toast][role="status"]';
  var historyNoticeSelector = '[data-od-comment-history]';
  var historicalCommentNotice = null;
  function copyNoticeNode(node, size){
    if (--size.remaining < 0) return null;
    if (node.nodeType === 3) return document.createTextNode(node.textContent);
    var tag = node.localName;
    if (!tag) return null;
    var svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    var tags = svg ? 'svg g path circle ellipse line polyline polygon rect title' : 'div section aside p span i em strong b small br';
    if (!tags.split(' ').includes(tag)) return null;
    var copy = svg ? document.createElementNS(node.namespaceURI, tag) : document.createElement(tag);
    var attrs = svg ? 'class viewBox width height d fill fill-rule stroke stroke-width stroke-linecap stroke-linejoin cx cy r rx ry x y x1 x2 y1 y2 points transform'
      : 'class role data-toast';
    for (var name of attrs.split(' ')) {
      var value = node.getAttribute(name);
      if (value === null || value.length > 4096 || (svg && /[()]/.test(value) && name !== 'transform')) continue;
      if (name === 'class') value = value.split(/\\s+/).filter(function(token){
        return !/-(?:enter|leave)(?:-(?:active|from|to))?$/.test(token);
      }).join(' ');
      if (name === 'transform' && !/^[a-z0-9.,()\\s+-]+$/i.test(value)) continue;
      copy.setAttribute(name, value);
    }
    for (var child of node.childNodes) {
      var item = copyNoticeNode(child, size);
      if (item) copy.appendChild(item);
    }
    return copy;
  }
  function captureNoticePresentation(notice){
    if (notice.matches(historyNoticeSelector)) return null;
    var size = { remaining:96 };
    var copy = copyNoticeNode(notice, size);
    if (!copy || size.remaining < 0 || copy.outerHTML.length > 12000) return null;
    var top = getComputedStyle(notice).top;
    return Object.assign({ markup:copy.outerHTML }, /^-?\\d+(?:\\.\\d+)?px$/.test(top) && Math.abs(parseFloat(top)) <= 10000
      ? { top:parseFloat(top) } : {});
  }
  function renderNoticePresentation(presentation){
    if (typeof presentation?.markup !== 'string' || presentation.markup.length > 12000) return null;
    var template = document.createElement('template');
    template.innerHTML = presentation.markup;
    var source = template.content.firstElementChild;
    if (!source?.matches(transientNotice)) return null;
    var size = { remaining:96 };
    var copy = copyNoticeNode(source, size);
    if (!copy || size.remaining < 0 || !copy.textContent.trim()) return null;
    if (Number.isFinite(presentation.top) && Math.abs(presentation.top) <= 10000) copy.style.top = presentation.top + 'px';
    return copy;
  }
  function commentTargetText(target){
    var message = target.matches(transientNotice)
      && target.querySelector('.el-message__group, .el-message__content, .h-message__content');
    return (message?.textContent || target.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
  }
  function savedTransientNotice(comment){
    var classes = /\\sclass="([^"]*)"/.exec(comment.htmlHint || '')?.[1];
    return Boolean(comment.position?.noticePresentation || classes?.split(/\\s+/).some(function(name){
      return /^(?:h|el)-message(?:__content)?$/.test(name);
    }) || /\\sdata-toast(?:=|\\s|>)/.test(comment.htmlHint || ''));
  }
  function liveTransientNotice(comment, target){
    var notice = target?.closest(transientNotice);
    return notice && !notice.matches(historyNoticeSelector) && !commentElementHidden(target) && recordedCommentTargetMatches(target, comment);
  }
  function historicalNoticeTarget(comment, page){
    var id = comment?.id || comment?.commentId;
    if (!id || historicalCommentNotice?.id !== id || !historicalCommentNotice.notice.isConnected
      || historicalCommentNotice.pageId !== commentPageId(page)) return null;
    return historicalNoticePayload(historicalCommentNotice.notice, comment, page);
  }
  function historicalNoticePayload(notice, comment, page){
    var rect = notice.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var selector = notice.matches(historyNoticeSelector) ? historyNoticeSelector : notice.localName;
    var position = comment.position;
    var anchorRect = rect;
    var path = position?.noticePresentation?.anchorPath;
    if (notice.matches(historyNoticeSelector) && typeof path === 'string' && path.startsWith(':scope > ') && path.length <= 1024) {
      try {
        var anchors = notice.querySelectorAll(path);
        if (anchors.length === 1 && commentTargetText(anchors[0]).trim() === comment.text?.trim()) {
          var measured = anchors[0].getBoundingClientRect();
          if (measured.width && measured.height) anchorRect = measured;
        }
      } catch (_) {}
    }
    var point = projectCommentElementPoint(anchorRect, { x:position?.mx / position?.width, y:position?.my / position?.height })
      || { x:rect.x + rect.width / 2, y:rect.y + rect.height / 2 };
    return {
      elementId:comment.elementId, selector:selector, label:comment.label, text:comment.text, htmlHint:comment.htmlHint,
      position:{ x:rect.x, y:rect.y, width:rect.width, height:rect.height, pageId:commentPageId(page) || undefined,
        contentPoint:{ containerSelector:selector, x:point.x - rect.x, y:point.y - rect.y } },
      hoverPoint:point
    };
  }
  function showHistoricalNotice(comment, page){
    var message = typeof comment.text === 'string' && comment.text.trim().slice(0, 160);
    if (!message) return null;
    var label = document.createElement('strong');
    label.textContent = typeof comment.historicalNoticeLabel === 'string' && comment.historicalNoticeLabel.trim().slice(0, 80)
      || (/^zh/i.test(document.documentElement.lang) ? '评论时的提示' : 'Historical notification');
    var observed = renderNoticePresentation(comment.position?.noticePresentation);
    if (observed && commentTargetText(observed).trim() === message) {
      observed.setAttribute('data-od-comment-history', '');
      observed.setAttribute('aria-label', label.textContent + ' · ' + message);
      document.body.appendChild(observed);
      return registerHistoricalNotice(observed, comment, page);
    }
    var notice = document.createElement('od-comment-history-notice');
    notice.setAttribute('role', 'note');
    notice.setAttribute('aria-live', 'polite');
    var classes = /\\sclass="([^"]*)"/.exec(comment.htmlHint || '')?.[1]?.split(/\\s+/) || [];
    if (classes.includes('h-message') && classes.includes('h-message--success')) {
      notice.className = 'h-message h-message--success';
      notice.style.top = '16px';
    }
    document.documentElement.appendChild(notice);
    if (notice.classList.contains('h-message') && getComputedStyle(notice).getPropertyValue('--h-message-icon-size').trim()) {
      var typography = getComputedStyle(document.body);
      notice.style.fontFamily = typography.fontFamily;
      notice.style.color = typography.color;
      notice.setAttribute('aria-label', label.textContent + ' · ' + message);
      var icon = document.createElement('i');
      icon.className = 'h-icon h-message__icon h-message-icon--success';
      icon.setAttribute('aria-hidden', 'true');
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 16 16');
      var mark = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      mark.setAttribute('d', 'M7.5 1C11.6418 1 15 4.35815 15 8.5C15 12.6418 11.6418 16 7.5 16C3.35815 16 0 12.6418 0 8.5C0 4.35815 3.35815 1 7.5 1ZM7.5 1.9375C3.87566 1.9375 0.9375 4.87566 0.9375 8.5C0.9375 12.1243 3.87566 15.0625 7.5 15.0625C11.1243 15.0625 14.0625 12.1243 14.0625 8.5C14.0625 4.87566 11.1243 1.9375 7.5 1.9375ZM11.4578 6.45769C11.2814 6.2684 10.9847 6.25799 10.7954 6.43457L6.33865 10.5905L4.10088 8.19078C3.92441 8.00138 3.62778 7.99108 3.43826 8.16755C3.24898 8.34413 3.23868 8.64076 3.41515 8.83016L5.65315 11.2299C6.00609 11.6086 6.59935 11.6293 6.97815 11.2761L11.4347 7.12019C11.624 6.9436 11.6345 6.64709 11.4578 6.45769Z');
      mark.setAttribute('fill', 'currentColor');
      mark.setAttribute('fill-rule', 'evenodd');
      svg.appendChild(mark);
      icon.appendChild(svg);
      var content = document.createElement('p');
      content.className = 'h-message__content';
      content.textContent = message;
      notice.append(icon, content);
    } else {
      notice.className = '';
      notice.append(label, document.createTextNode(message));
    }
    return registerHistoricalNotice(notice, comment, page);
  }
  function registerHistoricalNotice(notice, comment, page){
    historicalCommentNotice = { id:comment.commentId, notice:notice, pageId:commentPageId(page) };
    undoCommentReveal.push(function(){ notice.remove(); historicalCommentNotice = null; });
    return historicalNoticePayload(notice, comment, page);
  }
  var huiCommentDialog = '.h-overlay-dialog[role="dialog"]';
  var elementMessageBox = '.el-message-box__wrapper, [role="alertdialog"]';
  function activeCommentModal(){
    return Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"], ' + huiCommentDialog + ', ' + elementMessageBox)).filter(function(dialog){
      return (dialog.getAttribute('aria-modal') === 'true' || dialog.matches(':modal') || dialog.matches(huiCommentDialog + ', ' + elementMessageBox))
        && commentStateVisible(dialog, 'dialog');
    }).at(-1);
  }
  function commentIdentityAttributes(hint){
    return Array.from(hint.matchAll(/\\s(id|aria-label|data-id|data-category|data-section|data-key)="([^"&]+)"/g));
  }
  function generatedHuiId(attribute, hint){
    return attribute?.[1] === 'id' && /^h-id-\\d+-\\d+$/.test(attribute[2])
      && /\\b(?:h-dialog__body|h-select-dropdown__item)\\b/.test(hint);
  }
  function huiCommentTarget(target){
    return target.matches('.h-dialog__body') && target.closest(huiCommentDialog)
      || target.matches('.h-select-dropdown__item[role="option"]') && target.closest('.h-select__popper');
  }
  function matchesHuiCommentTarget(target, comment){
    var layer = huiCommentTarget(target);
    if (!layer || !comment.text) return false;
    var matches = Array.from(layer.querySelectorAll('.h-dialog__body, .h-select-dropdown__item[role="option"]'))
      .filter(function(candidate){
        return huiCommentTarget(candidate) === layer && recordedCommentTargetMatches(candidate, comment);
      });
    return matches.length === 1 && matches[0] === target;
  }
  function huiCommentTargetMoving(target){
    var layer = target && huiCommentTarget(target);
    if (!layer) return false;
    for (var el = target; el; el = el.parentElement) {
      var moving = (el.getAnimations?.() || []).some(function(animation){
        var effect = animation.effect;
        return (animation.pending || animation.playState === 'running') && effect?.target === el
          && !effect.pseudoElement && Number.isFinite(effect.getComputedTiming().endTime)
          && effect.getKeyframes().some(function(frame){ return frame.transform || frame.scale || frame.translate; });
      });
      if (moving) return true;
      if (el === layer) break;
    }
    return false;
  }
  function positionalAnchorMismatch(comment, target){
    if (!comment.htmlHint) return false;
    if (!target) return true;
    var savedTag = /^<([a-z][a-z0-9-]*)/i.exec(comment.htmlHint)?.[1];
    if (savedTag && savedTag.toLowerCase() !== target.localName) return true;
    for (var attribute of commentIdentityAttributes(comment.htmlHint)) {
      if (target.getAttribute(attribute[1]) !== attribute[2]
        && !(generatedHuiId(attribute, comment.htmlHint) && matchesHuiCommentTarget(target, comment))) return true;
    }
    if (!comment.interactionSteps?.length && comment.text && target.matches('main, [role="main"]') && commentHasNavigation()) {
      var heading = commentViewHeading(target);
      return Boolean(heading && !comment.text.includes(heading));
    }
    return false;
  }
  function needsLiveCommentTarget(comment){
    // A concrete DOM target must be found again before its coordinates are used.
    return savedTransientNotice(comment) || Boolean(comment.position?.collectionAnchor)
      || (comment.elementId?.startsWith('dom:') && Boolean(comment.htmlHint)
        && (Boolean(comment.text?.trim()) || /^<(table|thead|tbody|tfoot|tr|td|th)\\b/i.test(comment.htmlHint)));
  }
  function findMovedCommentTarget(comment, page){
    var hint = typeof comment.htmlHint === 'string' ? comment.htmlHint : '';
    var tag = /^<([a-z][a-z0-9-]*)/i.exec(hint)?.[1];
    if (!tag) return null;
    var attribute = commentIdentityAttributes(hint).find(function(identity){ return !generatedHuiId(identity, hint); });
    var text = typeof comment.text === 'string' ? comment.text.trim() : '';
    if (!attribute && !text) return null;
    var selector = tag + (attribute ? '[' + attribute[1] + '="' + esc(attribute[2]) + '"]' : '');
    var steps = Array.isArray(comment.interactionSteps) ? comment.interactionSteps : [];
    var layers = steps.filter(function(step){ return step && step.kind !== 'view'; })
      .map(function(step){ return queryCommentElement(step.selector); });
    var lastRecordedLayer = steps.findLast(isRecordedCommentLayer);
    if (lastRecordedLayer) layers = [queryCommentElement(lastRecordedLayer.selector)];
    var match = null;
    for (var candidate of document.querySelectorAll(selector)) {
      if (candidate.closest(commentPageSelector) !== (page || null)
        || positionalAnchorMismatch(comment, candidate)
        || layers.some(function(layer){ return !layer?.contains(candidate); })) continue;
      var dialog = candidate.closest('dialog, [role="dialog"], [aria-modal="true"], [popover]');
      if (dialog && !layers.includes(dialog)) continue;
      if (!attribute && commentTargetText(candidate) !== text) continue;
      // A matching identity must be unique within the saved page and interaction.
      if (match) return null;
      match = candidate;
    }
    return match;
  }
  function dialogSubmitControl(target){
    var control = target?.closest?.('button, input[type="submit"]');
    var method = control?.getAttribute('formmethod') || control?.form?.getAttribute('method');
    return control?.type === 'submit' && method?.toLowerCase() === 'dialog' ? control : null;
  }
  var commentPageSelector = '[data-od-page-id]';
  var commentPageIdPattern = ${pageIdPattern};
  function usesShareAnchorIdentity(comment){
    return shareReview || /^share-[0-9a-f-]{36}$/.test(comment.elementId);
  }
  function activeCommentPage(){
    var pages = document.querySelectorAll(commentPageSelector + '[data-od-page-active]');
    var page = pages.length === 1 ? pages[0] : null;
    return page && commentPageIdPattern.test(page.getAttribute('data-od-page-id')) ? page : null;
  }
  function commentPageId(page){
    return page?.getAttribute('data-od-page-id') || null;
  }
  function commentContentOrigin(selector, container = queryCommentElement(selector)){
    if (!selector) return { x:-window.scrollX, y:-window.scrollY, scaleX:1, scaleY:1 };
    if (!container || !container.clientWidth || !container.clientHeight) return null;
    var rect = container.getBoundingClientRect();
    var scaleX = rect.width / container.offsetWidth || 1;
    var scaleY = rect.height / container.offsetHeight || 1;
    var kind = commentStateKind(container);
    var pinLayer;
    if (kind === 'dialog' || kind === 'popover') {
      // A zero-size flow anchor follows an unpositioned block drawer without
      // changing the containing block of the artifact's own children.
      var style = window.getComputedStyle(container);
      if (style.position !== 'static') pinLayer = 'absolute';
      else if (style.display === 'block') pinLayer = 'flow';
    }
    return {
      x:rect.left + (container.clientLeft - container.scrollLeft) * scaleX,
      y:rect.top + (container.clientTop - container.scrollTop) * scaleY,
      scaleX:scaleX, scaleY:scaleY,
      ...(pinLayer ? { pinLayer:pinLayer } : {}),
      clip:{ x:container.scrollLeft, y:container.scrollTop, width:container.clientWidth, height:container.clientHeight }
    };
  }
  var commentScrollableOverflow = /^(auto|scroll|hidden|overlay)$/;
  var commentUserScrollableOverflow = /^(auto|scroll|overlay)$/;
  function bodyScrollsIndependently(style){
    var body = document.body;
    if (!body || body === document.scrollingElement) return false;
    style = style || window.getComputedStyle(body);
    if (!commentUserScrollableOverflow.test(style.overflowX)
      && !commentUserScrollableOverflow.test(style.overflowY)) return false;
    // Visible root overflow can pass the body's scrollbars to the viewport.
    var rootStyle = window.getComputedStyle(document.documentElement);
    return Boolean(body.scrollTop || body.scrollLeft || rootStyle.overflowX !== 'visible' || rootStyle.overflowY !== 'visible');
  }
  function commentScrollerSelector(el){
    if (el === document.scrollingElement || !el.clientWidth || !el.clientHeight) return '';
    var style = window.getComputedStyle(el);
    // A pane can start overflowing after a viewport resize.
    if (!commentUserScrollableOverflow.test(style.overflowX)
      && !commentUserScrollableOverflow.test(style.overflowY)) return '';
    var selector = el === document.body ? (bodyScrollsIndependently(style) ? 'body' : '') : commentStatePath(el);
    return queryCommentElement(selector) === el ? selector : '';
  }
  function commentContentPointFromClick(target, click){
    var selector = '';
    for (var el = target; el instanceof Element && el !== document.scrollingElement; el = el.parentElement) {
      selector = commentScrollerSelector(el);
      if (selector) break;
    }
    var origin = commentContentOrigin(selector) || commentContentOrigin('');
    return {
      x:(click.x - origin.x) / origin.scaleX,
      y:(click.y - origin.y) / origin.scaleY,
      ...(selector ? { containerSelector:selector } : {}),
      documentPoint:{ x:click.x + window.scrollX, y:click.y + window.scrollY }
    };
  }
  function legacyScrollerPoint(target, offset, requireFullArea){
    if (!target || !Number.isFinite(offset?.x) || !Number.isFinite(offset?.y)) return;
    var targetRect = target.getBoundingClientRect();
    var x = targetRect.left + offset.x;
    var y = targetRect.top + offset.y;
    var nearest = null;
    for (var el of [target].concat(Array.from(target.querySelectorAll('*')))) {
      var rect = el.getBoundingClientRect();
      // The wrapper and its full-area pane share an origin even when the
      // saved coordinate is outside the current viewport after a resize.
      var fullArea = Math.abs(rect.left - targetRect.left) < 1 && Math.abs(rect.top - targetRect.top) < 1
        && Math.abs(rect.right - targetRect.right) < 1 && Math.abs(rect.bottom - targetRect.bottom) < 1;
      if (!fullArea && (requireFullArea || nearest || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom)) continue;
      var selector = commentScrollerSelector(el);
      if (!selector) continue;
      var origin = commentContentOrigin(selector);
      if (!origin) continue;
      // Older comments on the scroller or its wrapper only stored the viewport offset.
      // Use its unscrolled origin so opening the same comment mid-scroll gives the same point.
      var point = {
        x:(x - origin.x) / origin.scaleX - el.scrollLeft,
        y:(y - origin.y) / origin.scaleY - el.scrollTop,
        containerSelector:selector
      };
      if (point.x < 0 || point.y < 0) continue;
      if (fullArea) return point;
      if (point.x < el.clientWidth && point.y < el.clientHeight) nearest = point;
    }
    return nearest || undefined;
  }
  function restoreBlankBodyPoint(target, point, offset, pagePoint){
    if (!point || point.documentPoint || point.containerSelector || !target || !document.body?.contains(target)
      || !bodyScrollsIndependently()) return point;
    var viewportPoint = pagePoint ? commentPagePoint(target, pagePoint) : null;
    if (!viewportPoint && /^path-/.test(target.getAttribute('data-od-id') || '')
      && !meaningfulDomFallbackTarget(target) && Number.isFinite(offset?.x) && Number.isFinite(offset?.y)) {
      // Older blank comments saved the pointer offset from the generated container.
      var rect = target.getBoundingClientRect();
      viewportPoint = { x:rect.left + offset.x, y:rect.top + offset.y };
    }
    if (!viewportPoint) return point;
    var restored = commentContentPointFromClick(target, viewportPoint);
    return restored.containerSelector === 'body' ? restored : point;
  }
  function restoreCommentContentPoint(target, point, offset, pagePoint, documentPoint){
    if (point?.documentPoint) return point;
    var restored = restoreBlankBodyPoint(target, point, offset, pagePoint);
    if (pagePoint || restored?.containerSelector) return restored;
    if (!point) return legacyScrollerPoint(target, offset);
    // Some older targets recorded the click in the document even when the
    // target was a wrapper for an independent, full-area scrolling pane.
    if (documentPoint && Math.abs(point.x - documentPoint.x) < 1 && Math.abs(point.y - documentPoint.y) < 1) {
      return legacyScrollerPoint(target, offset, true) || point;
    }
    return point;
  }
  function availableCommentContentPoint(point){
    if (point?.containerSelector && !queryCommentElement(point.containerSelector) && point.documentPoint) {
      return point.documentPoint;
    }
    return point;
  }
  function projectCommentContentPoint(point){
    point = availableCommentContentPoint(point);
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null;
    var origin = commentContentOrigin(point.containerSelector);
    return origin && { x:origin.x + point.x * origin.scaleX, y:origin.y + point.y * origin.scaleY };
  }
  var initialCommentViewportWidth = window.innerWidth;
  var initialCommentViewportHeight = window.innerHeight;
  var commentFlowBlock = 'section, article, [role="region"]';
  var legacyCommentFlowAnchors = new Map();
  function commentScrollSurface(target, rect, scope){
    if (!scope || !target.contains(scope)) return false;
    var bounds = scope.getBoundingClientRect();
    return Math.abs(rect.left - bounds.left) < 2 && Math.abs(rect.right - bounds.right) < 2;
  }
  function commentFlowBlockSelector(block, scope){
    var path = block.id ? '#' + esc(block.id) : annotatedSelectorFor(block);
    if (path && document.querySelectorAll(path).length === 1) return path;
    var prefix = (scope === document.body ? 'body' : commentStatePath(scope)) + ' ' + block.localName;
    for (var attribute of ['aria-label', 'aria-labelledby']) {
      var value = block.getAttribute(attribute);
      var selector = value && prefix + '[' + attribute + '="' + esc(value) + '"]';
      if (selector && document.querySelectorAll(selector).length === 1) return selector;
    }
    for (var className of block.classList) {
      var selector = prefix + '.' + esc(className);
      if (document.querySelectorAll(selector).length === 1) return selector;
    }
    return null;
  }
  function commentFlowBounds(block, origin){
    var rect = block.getBoundingClientRect();
    var style = window.getComputedStyle(block);
    if (!rect.width || !rect.height || /^(?:absolute|fixed|sticky)$/.test(style.position)
      || style.visibility === 'hidden') return null;
    return { rect:rect, y:(rect.top - origin.y) / origin.scaleY, height:rect.height / origin.scaleY };
  }
  function nearerCommentFlowAnchor(current, candidate, y){
    if (y < candidate.y || y > candidate.y + candidate.height + 64) return current;
    if (!current) return candidate;
    var currentGap = Math.max(0, y - current.y - current.height);
    var candidateGap = Math.max(0, y - candidate.y - candidate.height);
    return candidateGap < currentGap || (candidateGap === currentGap && candidate.height < current.height)
      ? candidate : current;
  }
  function commentFlowAnchorAtPoint(scope, origin, point){
    var x = origin.x + point.x * origin.scaleX;
    var anchor = null;
    for (var block of scope.querySelectorAll(commentFlowBlock)) {
      var bounds = commentFlowBounds(block, origin);
      if (!bounds || x < bounds.rect.left || x >= bounds.rect.right) continue;
      var selector = commentFlowBlockSelector(block, scope);
      if (selector) anchor = nearerCommentFlowAnchor(anchor, { selector:selector, y:bounds.y, height:bounds.height }, point.y);
    }
    return anchor;
  }
  function legacyCommentFlowAnchor(comment, point, scope, origin, atSavedSize){
    var id = comment.id || comment.commentId;
    var known = legacyCommentFlowAnchors.get(id);
    if (known) return known;
    var anchor = null;
    for (var peer of watchedCommentsById.values()) {
      var p = peer.position;
      var q = peer.contentPoint;
      if (!p || !q || q.containerSelector !== point.containerSelector || peer.pageId !== comment.pageId
        || ![p.mx, p.my, p.width, p.height].every(Number.isFinite) || p.height <= 0
        || point.x < q.x - p.mx || point.x > q.x - p.mx + p.width) continue;
      var block = queryCommentElement(peer.selector);
      if (!block?.matches(commentFlowBlock) || !scope.contains(block) || positionalAnchorMismatch(peer, block)) continue;
      var selector = commentFlowBlockSelector(block, scope);
      if (selector) anchor = nearerCommentFlowAnchor(anchor, { selector:selector, y:q.y - p.my, height:p.height }, point.y);
    }
    if (!anchor && atSavedSize) anchor = commentFlowAnchorAtPoint(scope, origin, point);
    if (anchor && id) legacyCommentFlowAnchors.set(id, anchor);
    return anchor;
  }
  function responsiveCommentPoint(comment, target, point){
    var saved = comment?.position;
    if (!target || !saved || comment.elementId.startsWith('pin-')
      || ![saved.mx, saved.my, saved.width, saved.height].every(Number.isFinite)
      || saved.width <= 0 || saved.height <= 0) return point;
    var rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return point;
    if (saved.collectionAnchor || comment.interactionSteps?.some(isRecordedCommentLayer)) {
      return commentContentPointFromClick(target, attachedCommentViewportPoint(rect, saved));
    }
    if (!point) return point;
    if (!point.containerSelector) {
      var layer = fixedCommentLayer(target);
      if (layer?.element.matches(commentNavigationPanel)
        && (layer.style.transform !== 'none' || (layer.style.translate && layer.style.translate !== 'none'))) {
        var attached = attachedCommentViewportPoint(rect, saved);
        return Object.assign({}, point, { x:attached.x + window.scrollX, y:attached.y + window.scrollY });
      }
    }
    var scope = queryCommentElement(point.containerSelector);
    var scrollSurface = commentScrollSurface(target, rect, scope);
    var sameWidth = Math.abs(saved.width - rect.width) < 2;
    var sameHeight = Math.abs(saved.height - rect.height) < 2;
    var resized = point.viewportWidth
      ? point.viewportWidth !== window.innerWidth || (point.viewportHeight ?? initialCommentViewportHeight) !== window.innerHeight
      : Boolean(comment.contentPoint?.containerSelector) && (initialCommentViewportWidth !== window.innerWidth
        || initialCommentViewportHeight !== window.innerHeight || !sameWidth || (scrollSurface && !sameHeight));
    if (!resized && !scrollSurface) return point;
    var text = comment.text?.trim();
    if (!scrollSurface && text && !(target.textContent || '').replace(/\\s+/g, ' ').trim().startsWith(text)) return point;
    var origin = commentContentOrigin(point.containerSelector, scope);
    if (!origin) return point;
    var ratioX = saved.mx / saved.width;
    if (scrollSurface && ratioX >= 0 && ratioX <= 1) {
      var anchor = point.flowAnchor || legacyCommentFlowAnchor(comment, point, scope, origin, sameWidth && sameHeight);
      if (!resized) return point;
      var block = queryCommentElement(anchor?.selector);
      var bounds = block && scope.contains(block) && commentFlowBounds(block, origin);
      var y = point.y;
      if (bounds) {
        var offset = point.y - anchor.y;
        y = bounds.y + (offset <= anchor.height
          ? offset * bounds.height / anchor.height
          : bounds.height + offset - anchor.height);
      }
      var widthDelta = (rect.width - saved.width) / origin.scaleX;
      return Object.assign({}, point, { x:point.x + widthDelta * ratioX, y:y });
    }
    if (!resized) return point;
    var ratioY = saved.my / saved.height;
    var position = projectCommentElementPoint(rect, { x:ratioX, y:ratioY });
    if (!position) return point;
    return Object.assign({}, point, {
      x:(position.x - origin.x) / origin.scaleX, y:(position.y - origin.y) / origin.scaleY
    });
  }
  function applySavedCommentGeometry(payload, comment, target){
    if (payload && comment?.position?.collectionAnchor) payload.position.collectionAnchor = comment.position.collectionAnchor;
    if (payload && comment?.contentPoint) {
      var offset = { x:comment.position?.mx, y:comment.position?.my };
      var stored = restoreCommentContentPoint(target, originalCommentPoint(comment), offset, comment.pagePoint, comment.documentPoint);
      var point = responsiveCommentPoint(comment, target, stored);
      payload.position.contentPoint = point;
      payload.hoverPoint = projectCommentContentPoint(point);
    }
    return payload;
  }
  function savedCoordinatePayload(comment, contentPoint, page){
    if (page && !comment.pageId) return null;
    var point = projectCommentContentPoint(contentPoint);
    if (!point) return null;
    return {
      elementId:comment.elementId, selector:'', label:comment.label, text:comment.text, htmlHint:comment.htmlHint,
      position:{ x:point.x - 12, y:point.y - 12, width:24, height:24, contentPoint:contentPoint,
        pageId:commentPageId(page) || undefined },
      hoverPoint:point
    };
  }
  function originalCommentPoint(comment){
    var point = comment.contentPoint;
    if (point && (!point.containerSelector || point.documentPoint || queryCommentElement(point.containerSelector))) return point;
    if (!comment.pagePoint && Number.isFinite(comment.documentPoint?.x)
      && Number.isFinite(comment.documentPoint?.y)) {
      return { x:comment.documentPoint.x, y:comment.documentPoint.y, documentPoint:comment.documentPoint };
    }
    return point;
  }
  function movedLegacyCommentPoint(comment, target){
    if (target && comment.elementId.startsWith('dom:') && !comment.contentPoint
      && target !== queryCommentElement(comment.selector)) return originalCommentPoint(comment);
  }
  function pageContentGeometry(page){
    var rect = page.getBoundingClientRect();
    var scaleX = rect.width / (page.offsetWidth || rect.width);
    var scaleY = rect.height / (page.offsetHeight || rect.height);
    return {
      x:rect.left + (page.clientLeft - page.scrollLeft) * scaleX,
      y:rect.top + (page.clientTop - page.scrollTop) * scaleY,
      width:page.scrollWidth * scaleX, height:page.scrollHeight * scaleY
    };
  }
  function pagePointFromClick(page, x, y){
    var rect = pageContentGeometry(page);
    var point = { x:(x - rect.x) / rect.width, y:(y - rect.y) / rect.height };
    return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 ? point : null;
  }
  function commentPagePoint(page, point){
    if (!page || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)
      || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
    var rect = pageContentGeometry(page);
    if (!(rect.width > 0 && rect.height > 0)) return null;
    return { x:Math.round(rect.x + point.x * rect.width), y:Math.round(rect.y + point.y * rect.height) };
  }
  function pagePinPayload(comment, page){
    var point = commentPagePoint(page, comment.pagePoint);
    if (!point) return null;
    return {
      elementId:comment.elementId, selector:comment.selector, label:'pin', text:'', htmlHint:'',
      position:{ x:point.x - 12, y:point.y - 12, width:24, height:24,
        pageId:comment.pageId, pagePoint:comment.pagePoint },
      hoverPoint:point
    };
  }
  function pagePodPayload(comment, page){
    var members = comment.members.map(function(member){
      var target = findCommentTargetByIdentity(member.elementId, member.selector, page);
      return target && targetFrom(target, true, null, null, false, page);
    }).filter(Boolean);
    if (!members.length) return null;
    var left = Math.min.apply(null, members.map(function(m){ return m.position.x; }));
    var top = Math.min.apply(null, members.map(function(m){ return m.position.y; }));
    var right = Math.max.apply(null, members.map(function(m){ return m.position.x + m.position.width; }));
    var bottom = Math.max.apply(null, members.map(function(m){ return m.position.y + m.position.height; }));
    return {
      elementId:comment.elementId, selector:comment.selector, label:comment.label, text:'', htmlHint:'',
      position:{ x:left, y:top, width:right - left, height:bottom - top, pageId:comment.pageId },
      selectionKind:'pod', memberCount:members.length, podMembers:members
    };
  }
  var commentFocusRequest = 0;
  var latestCommentFocusId = '';
  var completedCommentFocusId = '';
  var commentVisibilityRetry = null;
  var revealedCommentElementId = null;
  var revealedHoverCommentId = null;
  var undoCommentReveal = [];
  var replayedCommentLayers = new Map();
  var replayLayerDismissals = new WeakMap();
  function commentFocusLayerIsMoving(control, layer){
    for (var el = control; el; el = el.parentElement) {
      if ((el.getAnimations?.() || []).some(function(animation){
        var effect = animation.effect;
        return (animation.pending || animation.playState === 'running') && effect?.target === el && !effect.pseudoElement
          && Number.isFinite(effect.getComputedTiming().endTime)
          && effect.getKeyframes().some(function(frame){ return frame.opacity !== undefined || frame.transform || frame.translate || frame.scale; });
      })) return true;
      if (el === layer) break;
    }
    return false;
  }
  function commentLayerIsLeaving(layer){
    return (layer.getAnimations?.() || []).some(function(animation){
      var effect = animation.effect;
      if ((!animation.pending && animation.playState !== 'running') || effect?.target !== layer
        || effect.pseudoElement || !Number.isFinite(effect.getComputedTiming().endTime)) return false;
      var end = effect.getKeyframes().at(-1);
      if (!end) return false;
      if (end.opacity === '0' || end.visibility === 'hidden' || end.visibility === 'collapse' || end.display === 'none') return true;
      if (!end.transform || end.transform === 'none') return false;
      try {
        var matrix = new DOMMatrixReadOnly(end.transform);
        // A singular 2D transform collapses the layer, for example scaleY(0).
        return matrix.is2D && matrix.a * matrix.d === matrix.b * matrix.c;
      } catch (_) { return false; }
    });
  }
  function hidePinsDuringReplayDismissal(layer, deadline){
    replayLayerDismissals.set(layer, deadline);
    scheduleCommentVisibility();
    // If the artifact vetoes the close, restore its pins when replay times out.
    window.setTimeout(function(){
      if (replayLayerDismissals.get(layer) !== deadline) return;
      replayLayerDismissals.delete(layer);
      scheduleCommentVisibility();
    }, Math.max(0, deadline - Date.now()));
  }
  function dismissReplayedCommentLayer(layer, step){
    if (step.kind === 'popover') {
      if (layer.matches('[popover]')) { layer.hidePopover(); return true; }
      var opener = queryCommentElement(step.trigger);
      if (opener && interactionRecorder.passiveAction(step.triggerAction) && interactionRecorder.matchesLabel(opener, step.triggerLabel)) {
        if (['pointerover', 'pointerenter', 'mouseover', 'mouseenter'].includes(step.triggerAction)) {
          var pointer = step.triggerAction.startsWith('pointer');
          var LeaveEvent = pointer && window.PointerEvent || MouseEvent;
          opener.dispatchEvent(new LeaveEvent(pointer ? 'pointerout' : 'mouseout', { bubbles:true }));
          opener.dispatchEvent(new LeaveEvent(pointer ? 'pointerleave' : 'mouseleave'));
          opener.parentElement?.dispatchEvent(new LeaveEvent(pointer ? 'pointerleave' : 'mouseleave'));
        } else if (step.triggerAction === 'pointerdown') {
          if (replayedPress?.control === opener) releaseReplayedPress();
        } else {
          opener.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', code:'Escape', keyCode:27, bubbles:true }));
        }
        return true;
      }
      if (layer.matches('.h-select__popper') && opener && step.triggerAction === 'click'
        && step.triggerLabel === '每页条数' && recordedCommentLayerMatches(step)
        && interactionRecorder?.allows(opener, 'click') && interactionRecorder.matchesLabel(opener, step.triggerLabel)
        && document.querySelectorAll(step.trigger).length === 1) {
        replayCommentAction(opener, 'click');
        return true;
      }
      var action = opener && (step.observedSurface || interactionRecorder.disclosurePanel(opener) === layer) && recordedCommentLayerMatches(step)
        ? 'click' : step.triggerAction === 'focus' ? 'focus' : null;
      if (opener && action && interactionRecorder?.allows(opener, action)
        && interactionRecorder.matchesLabel(opener, step.triggerLabel)) {
        opener.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', code:'Escape', keyCode:27, bubbles:true }));
        opener.blur();
        return true;
      }
      return false;
    }
    layer = interactionRecorder.dialogSurface(layer);
    if (!layer) return false;
    var observed = interactionRecorder?.observedDialogClose(layer);
    if (safeCommentControl(observed)) { replayCommentAction(observed); return true; }
    var saved = interactionRecorder?.resolveDialogClose(layer, step.dismiss);
    if (safeCommentControl(saved)) { replayCommentAction(saved); return true; }
    if (layer.matches('dialog[open]')) { layer.close(); return true; }
    if (layer.matches(huiCommentDialog)) {
      var headers = layer.querySelectorAll('.h-dialog__headerbtn');
      if (headers.length === 1 && safeCommentControl(headers[0]) && visibleTarget(headers[0])) {
        replayCommentAction(headers[0]);
        return true;
      }
      return false;
    }
    if (layer.matches(elementMessageBox)) {
      var cancel = Array.from(layer.querySelectorAll('button[type="button"]')).filter(function(control){
        return safeCommentControl(control) && visibleTarget(control) && /^(?:取消|cancel)$/i.test(control.textContent.trim());
      });
      if (cancel.length !== 1) return false;
      replayCommentAction(cancel[0]);
      return true;
    }
    var controls = Array.from(layer.querySelectorAll('button[aria-label], button[data-action], button[data-dismiss], button[data-bs-dismiss]'))
      .filter(function(control){
        return safeCommentControl(control) && visibleTarget(control)
          && (/^(?:close|关闭)$/i.test(control.getAttribute('aria-label')?.trim() || '')
            || control.matches('[data-action="drawer-close"], [data-action="modal-close"], [data-dismiss="modal"], [data-bs-dismiss="modal"]'));
      });
    if (controls.length !== 1) return false;
    replayCommentAction(controls[0]);
    return true;
  }
  function clearCommentReveal(){
    releaseReplayedPress();
    revealedCommentElementId = null;
    revealedHoverCommentId = null;
    undoCommentReveal.splice(0).reverse().forEach(function(restore){ restore(); });
  }
  function setCommentRevealStyle(el, property, value){
    var previous = el.style.getPropertyValue(property);
    var priority = el.style.getPropertyPriority(property);
    el.style.setProperty(property, value, 'important');
    undoCommentReveal.push(function(){
      if (el.style.getPropertyValue(property) === value && el.style.getPropertyPriority(property) === 'important') {
        el.style.setProperty(property, previous, priority);
      }
    });
  }
  function revealHiddenCommentElement(target, elementId){
    var ancestors = [];
    for (var el = target; el; el = el.parentElement) ancestors.unshift(el);
    for (var el of ancestors) {
      if (!el.style) continue;
      if (el.hasAttribute('hidden') && !commentStateKind(el)) {
        const node = el;
        const hidden = node.getAttribute('hidden');
        el.removeAttribute('hidden');
        undoCommentReveal.push(function(){
          if (!node.hasAttribute('hidden')) node.setAttribute('hidden', hidden);
        });
      }
      var style = window.getComputedStyle(el);
      if (style.display === 'none') setCommentRevealStyle(el, 'display', 'revert');
      if (style.visibility === 'hidden' || style.visibility === 'collapse') setCommentRevealStyle(el, 'visibility', 'visible');
      if (Number(style.opacity) === 0) setCommentRevealStyle(el, 'opacity', '1');
      if (style.contentVisibility === 'hidden') setCommentRevealStyle(el, 'content-visibility', 'visible');
    }
    if (undoCommentReveal.length) revealedCommentElementId = elementId;
  }
  var pendingCommentPageNavigation = null;
  function commentPageLink(id){
    var links = Array.from(document.querySelectorAll('[data-od-page-link]')).filter(function(control){
      if (!safeCommentControl(control)) return false;
      return ['data-od-page-link', 'data-page', 'aria-controls', 'href'].some(function(attribute){
        var value = control.getAttribute(attribute);
        return value === id || value === '#' + id;
      });
    });
    return links.find(function(link){ return link.getClientRects().length > 0; }) || links[0];
  }
  async function navigateToCommentPage(pageId, request){
    if (pendingCommentPageNavigation) await pendingCommentPageNavigation;
    if (request !== commentFocusRequest) return null;
    var page = activeCommentPageForId(pageId);
    if (page) return page;
    var hook = typeof window.odShowPage === 'function';
    var link = hook ? null : commentPageLink(pageId);
    if (!hook && !link) return null;
    var timer;
    var observer;
    var rendered = new Promise(function(resolve){
      function check(){ if (activeCommentPageForId(pageId)) resolve(true); }
      observer = new MutationObserver(check);
      observer.observe(document.documentElement, {
        subtree:true, childList:true, attributes:true, attributeFilter:['data-od-page-id', 'data-od-page-active']
      });
    });
    var navigation = Promise.race([
      Promise.resolve().then(async function(){
        if (hook) {
          if (await window.odShowPage(pageId) === false) return false;
        } else {
          link.click();
        }
        return activeCommentPageForId(pageId) || rendered;
      }),
      new Promise(function(resolve){ timer = window.setTimeout(function(){ resolve(false); }, 2000); })
    ]).catch(function(){ return false; }).finally(function(){
      window.clearTimeout(timer);
      observer.disconnect();
    });
    pendingCommentPageNavigation = navigation;
    var result = await navigation;
    if (pendingCommentPageNavigation === navigation) pendingCommentPageNavigation = null;
    return result === false ? null : activeCommentPageForId(pageId);
  }
  function projectCommentElementPoint(rect, point){
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)
      || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
    return { x:rect.left + rect.width * point.x, y:rect.top + rect.height * point.y };
  }
  async function revealCommentAnchor(target, offset, request, pagePoint, contentPoint, elementPoint){
    var x = Number.isFinite(offset?.x) ? offset.x : 0;
    var y = Number.isFinite(offset?.y) ? offset.y : 0;
    var reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    function delta(point, start, size){
      var margin = Math.min(20, size / 2);
      var min = start + margin;
      var max = start + size - margin;
      return point < min || point > max ? point - (start + size / 2) : 0;
    }
    function scrollPoint(scroller, left, top, width, height){
      if (request !== commentFocusRequest || !target.isConnected || !scroller.scrollTo) return;
      var rect = target.getBoundingClientRect();
      var point = contentPoint ? projectCommentContentPoint(contentPoint)
        : pagePoint ? commentPagePoint(target, pagePoint) : projectCommentElementPoint(rect, elementPoint);
      var pointX = point ? point.x : rect.left + x;
      var pointY = point ? point.y : rect.top + y;
      var fromX = scroller.scrollLeft;
      var fromY = scroller.scrollTop;
      var toX = width > 0 ? Math.min(scroller.scrollWidth - scroller.clientWidth,
        Math.max(0, fromX + delta(pointX, left, width))) : fromX;
      var toY = height > 0 ? Math.min(scroller.scrollHeight - scroller.clientHeight,
        Math.max(0, fromY + delta(pointY, top, height))) : fromY;
      if (toX === fromX && toY === fromY) return;
      if (reduceMotion) {
        scroller.scrollTo({ left:toX, top:toY, behavior:'instant' });
        return;
      }
      return new Promise(function(resolve){
        var started;
        function tick(now){
          if (request !== commentFocusRequest || !target.isConnected) { resolve(); return; }
          if (started === undefined) started = now;
          var progress = Math.min(1, (now - started) / 260);
          var eased = 1 - Math.pow(1 - progress, 3);
          scroller.scrollTo({
            left:fromX + (toX - fromX) * eased,
            top:fromY + (toY - fromY) * eased,
            behavior:'instant'
          });
          if (progress < 1) window.requestAnimationFrame(tick);
          else resolve();
        }
        window.requestAnimationFrame(tick);
      });
    }
    var root = document.scrollingElement || document.documentElement;
    var start = contentPoint ? queryCommentElement(contentPoint.containerSelector) : pagePoint ? target : target.parentElement;
    for (var ancestor = start; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
      var style = window.getComputedStyle(ancestor);
      var bounds = ancestor.getBoundingClientRect();
      await scrollPoint(ancestor, bounds.left + ancestor.clientLeft, bounds.top + ancestor.clientTop,
        commentScrollableOverflow.test(style.overflowX) && ancestor.scrollWidth > ancestor.clientWidth ? ancestor.clientWidth : 0,
        commentScrollableOverflow.test(style.overflowY) && ancestor.scrollHeight > ancestor.clientHeight ? ancestor.clientHeight : 0);
    }
    await scrollPoint(root, 0, 0, root.clientWidth || window.innerWidth, root.clientHeight || window.innerHeight);
  }
  async function focusSavedComment(data){
    if (typeof data.requestId !== 'string' || data.requestId === latestCommentFocusId) return;
    latestCommentFocusId = data.requestId;
    commentVisibilityRetry = null;
    var request = ++commentFocusRequest;
    clearCommentReveal();
    var steps = trimCollectionSteps(Array.isArray(data.interactionSteps) ? data.interactionSteps : undefined,
      data.position?.collectionAnchor?.selector) || [];
    var expansionContext = savedExpansionContext(steps);
    if (expansionContext) steps = [expansionContext.route, expansionContext.row, ...steps.slice(1)];
    var pageId = typeof data.pageId === 'string' && commentPageIdPattern.test(data.pageId)
      ? data.pageId : legacyCommentPageId(data);
    var page = activeCommentPage();
    var target = null;
    var outer = steps[0];
    if (steps.slice(1).some(function(step){
      return isOuterCommentRoute(step) || (isOuterCommentRoute(outer) && step?.routeHash && step.routeHash !== outer.routeHash);
    })) { finish(null, false, true); return; }
    if (pageId && (commentPageId(page) !== pageId || pendingCommentPageNavigation)) {
      page = await navigateToCommentPage(pageId, request);
      if (request !== commentFocusRequest) return;
      if (!page) { finish(null); return; }
    }
    target = commentFocusTarget(data, page);
    var restoreHistoricalNotice = savedTransientNotice(data) && !liveTransientNotice(data, target);
    if (restoreHistoricalNotice) {
      steps = [];
      target = null;
    } else if (legacyCommentBackdrop(data) && !legacyCommentBackdropMatches(data, target)) {
      finish(null, false, true);
      return;
    }
    rememberDialogContent();
    var savedDialogStep = steps.find(function(step){ return step?.kind === 'dialog' && step.contentKey; });
    var hasSavedView = steps.some(function(step){ return step?.kind === 'view'; });
    var imageHint = target && savedDialogImageHint(data, target);
    var dialog = imageHint && target.closest('dialog');
    if (dialog && !pageId && (!dialog.open || !matchesDialogImageHint(target, imageHint))
      && !(savedDialogStep && (hasSavedView || commentDialogOpener(savedDialogStep, page, null)))) {
      if (!restoreDialogImage(dialog, target, imageHint, savedDialogStep)) { finish(null, false, true); return; }
    }
    if (unidentifiedDialogAnchor(data, target)) { finish(null, false, true); return; }
    var freePin = typeof data.elementId === 'string' && data.elementId.indexOf('pin-') === 0;
    if (!restoreHistoricalNotice && shareReview && !data.contentPoint && !pageId && !page && (!target || freePin || String(data.elementId || '').startsWith('file-comment-'))
      && !steps.length && Number.isFinite(data.documentPoint?.x)
      && Number.isFinite(data.documentPoint?.y)) {
      window.scrollTo({ left:data.documentPoint.x - window.innerWidth / 2, top:data.documentPoint.y - window.innerHeight / 2 });
      postPreviewScroll();
      finish(null, true);
      return;
    }
    // Older comments can still replay states when their target exists in the DOM.
    if (!steps.length && target) steps = commentInteractionSteps(target);
    // Older menu comments may only have a view and an exact option anchor.
    // Use the declared control relationship when it identifies one safe opener.
    var disclosure = !restoreHistoricalNotice && interactionRecorder.disclosureLayer(target);
    if (disclosure && !steps.some(function(step){ return step.kind === 'popover' && queryCommentElement(step.selector) === disclosure; })) {
      var disclosureStep = interactionRecorder.disclosureStep(disclosure);
      if (!disclosureStep || !data.text || !recordedCommentTargetMatches(target, data)) { finish(null, false, true); return; }
      steps = steps.concat(disclosureStep);
      data = Object.assign({}, data, { interactionSteps:steps });
    }
    var previousMain = !restoreHistoricalNotice && !steps.length && !target ? queryCommentElement(data.selector) : null;
    if (previousMain?.matches('main, [role="main"]') && positionalAnchorMismatch(data, previousMain)) {
      var previousView = !hasRoutedCommentNavigation() && legacyCommentViewStep(data);
      if (!previousView) { finish(null, false, true); return; }
      steps = [previousView];
    }
    var savedData = data;
    var savedSteps = steps;
    var collection = data.position?.collectionAnchor;
    var collectionReplay = collection && {};
    var hasRecordedRoute = steps.some(isOuterCommentRoute);
    var recordedDialog = steps.some(function(step){ return step?.kind === 'dialog' && step.triggerLabel && !step.triggerAction; });
    var recordedLayer = steps.some(isRecordedCommentLayer);
    var dismissed = new Set();
    var attempted = new Set();
    var attemptedExpanders = new Set();
    var attemptedExpansionPages = new Set();
    var attemptedRouteHashes = new Set();
    var recordedRouteBefore = null;
    var recordedRouteAttempted = false;
    var recordedRouteConfirmed = false;
    var outgoingHadRouteTarget = false;
    var confirmedLayerIndex = -1;
    var activatedLayerIndex = -1;
    var requestedPanelOpen = false;
    var deadline = Date.now() + (collection ? 3400 : 1600);
    function finish(payload, stateOpened, unidentified){
      if (request !== commentFocusRequest) return;
      completedCommentFocusId = data.requestId;
      if (!payload && !stateOpened) clearCommentReveal();
      window.parent.postMessage(Object.assign({}, payload, {
        type:'od:comment-focus-result', requestId:data.requestId,
        hidden:Boolean(!stateOpened && !payload && (unidentified || pageId || page || target || steps.length)),
        anchorUnavailable:Boolean(!stateOpened && !payload
          && (unidentified || pageId || page || steps.some(function(step){ return step?.contentKey; })))
      }), '*');
      schedulePostTargets(Boolean(payload));
    }
    function retry(){
      if (request !== commentFocusRequest) return;
      if (Date.now() >= deadline) {
        finish(null, false, hasRecordedRoute || Boolean(collection) || recordedLayer || (data.elementId?.startsWith('dom:') && Boolean(data.htmlHint)));
        return;
      }
      function run(){
        if (timer === null) return;
        window.clearTimeout(timer);
        timer = null;
        if (commentVisibilityRetry?.run === run) commentVisibilityRetry = null;
        apply();
      }
      var timer = window.setTimeout(run, 50);
      if (typeof data.commentId === 'string') commentVisibilityRetry = { id:data.commentId, run:run };
    }
    function restoreCommentRoute(routeHash, notifyHistory){
      if (attemptedRouteHashes.has(routeHash)) return true;
      if (!validCommentRouteHash(routeHash) || window.location.hash === routeHash) return false;
      try {
        var nativeDefaultRoute = routeHash === '' && window !== globalThis;
        if (window.location.protocol === 'blob:' || nativeDefaultRoute) {
          // Keep the same document. The native bridge also needs History
          // because its sandbox blocks Location navigation of the sibling preview.
          var oldURL = window.location.href;
          window.history.replaceState(window.history.state, '', oldURL.split('#')[0] + routeHash);
          if (window.location.hash !== routeHash) return false;
          if (notifyHistory || nativeDefaultRoute) {
            window.dispatchEvent(new window.PopStateEvent('popstate', { state:window.history.state }));
          }
          window.dispatchEvent(new window.HashChangeEvent('hashchange', { oldURL:oldURL, newURL:window.location.href }));
        } else {
          window.location.hash = routeHash;
        }
        attemptedRouteHashes.add(routeHash);
        return true;
      } catch (_) {
        return false;
      }
    }
    async function apply(){
      if (request !== commentFocusRequest) return;
      if (pageId && commentPageId(activeCommentPage()) !== pageId) { finish(null); return; }
      var replay = restoreHistoricalNotice ? { comment:savedData, steps:[] } : recordedCommentReplay(savedData, savedSteps);
      data = replay.comment;
      steps = replay.steps;
      target = restoreHistoricalNotice ? null : commentFocusTarget(data, page);
      if (!restoreHistoricalNotice && !hasRecordedRoute && Array.isArray(savedData.interactionSteps)
        && hasRoutedCommentNavigation()
        && savedData.interactionSteps.some(function(step){
          return step?.kind === 'view' && step.contentKey && step.routeHash === undefined && !step.triggerLabel;
        })) { finish(null, false, true); return; }
      var wanted = new Set(steps.filter(function(step){ return step?.kind === 'dialog' || step?.kind === 'popover'; })
        .map(function(step){ return queryCommentElement(step.selector); }));
      var closingDialog = false;
      var closingPopovers = [];
      for (var [layer, oldStep] of Array.from(replayedCommentLayers).reverse()) {
        var visibleStep = { kind:oldStep.kind, triggerAction:oldStep.triggerAction, observedSurface:oldStep.observedSurface };
        if (!interactionRecorder?.matchesLayer(layer, visibleStep)) {
          replayedCommentLayers.delete(layer);
          replayLayerDismissals.delete(layer);
          continue;
        }
        var needsLayer = wanted.has(layer) || layer.contains(target);
        var dismissalPending = replayLayerDismissals.get(layer) > Date.now() || commentLayerIsLeaving(layer);
        if (!dismissalPending) {
          if (needsLayer) continue;
          if (!dismissReplayedCommentLayer(layer, oldStep)) {
            if (oldStep.kind === 'dialog') { finish(null, false, true); return; }
            continue;
          }
          hidePinsDuringReplayDismissal(layer, deadline);
        }
        if (interactionRecorder.matchesLayer(layer, visibleStep)) {
          if (oldStep.kind === 'dialog') closingDialog = true;
          else closingPopovers.push(layer);
        }
      }
      // CSS hover restoration changes only the verified tooltip's display.
      // Check its actual hit target below even if an unrelated picker is still open.
      if (closingDialog || (closingPopovers.length && steps.some(function(step){ return step?.kind === 'popover' && !step.hoverDisplay; }))) {
        retry();
        return;
      }
      if (restoreHistoricalNotice) {
        var historical = showHistoricalNotice(data, page);
        finish(historical, false, !historical);
        return;
      }
      document.querySelectorAll('dialog[open]').forEach(function(dialog){
        if (!wanted.has(dialog) && !dialog.contains(target)) dialog.close();
      });
      var modal = activeCommentModal();
      if (modal?.matches(huiCommentDialog + ', ' + elementMessageBox) && !wanted.has(modal) && !modal.contains(target)) {
        if (!dismissed.has(modal) && !commentLayerIsLeaving(modal)) {
          if (!dismissReplayedCommentLayer(modal, savedDialogDismissal(modal, page))) { finish(null, false, true); return; }
          dismissed.add(modal);
        }
        retry();
        return;
      }
      if (modal && modal.tagName !== 'DIALOG' && !wanted.has(modal)
        && !modal.contains(target) && modal !== commentBackdropDialog(target) && !dismissed.has(modal)) {
        var dismiss = modal.querySelector('button[data-action="drawer-close"], button[data-action="modal-close"], button[data-dismiss="modal"], button[data-bs-dismiss="modal"]');
        if (safeCommentControl(dismiss)) { dismiss.click(); dismissed.add(modal); }
      }
      var replayScope = null;
      for (var i = 0; i < steps.length; i++) {
        var step = steps[i];
        if (!step || typeof step !== 'object') continue;
        var el = queryCommentElement(step.selector);
        if (isObservedHashView(step)) {
          // A control opened from this view may itself switch routes.
          if (recordedRouteConfirmed) continue;
          if (interactionRecorder.hashViewMatches(step)) {
            recordedRouteConfirmed = true;
            continue;
          }
          if (window.location.hash !== step.routeHash && !restoreCommentRoute(step.routeHash, true)) {
            finish(null, false, true); return;
          }
          retry();
          return;
        }
        if (isRecordedCommentRoute(step)) {
          var route = interactionRecorder.routeState();
          var link = recordedCommentRouteControl(step, route);
          if (!link) {
            if (recordedRouteAttempted || recordedRouteConfirmed) { retry(); return; }
            finish(null, false, true); return;
          }
          if (interactionRecorder.activeRouteMatches(step, link, route)) {
            interactionRecorder.confirmRoutePage(route, step);
            recordedRouteConfirmed = true;
            continue;
          }
          var contentChanged = recordedRouteBefore && interactionRecorder.routeContentChanged(recordedRouteBefore, route);
          if (interactionRecorder.routeMatches(step, link, route) && (!recordedRouteBefore || contentChanged)) {
            var confirmed = route.marker || (interactionRecorder.routeSurfaceReady(route)
              && (step.routePageKey || interactionRecorder.routePageConfirmed(route)))
              || (!steps[i + 1] && contentChanged && !outgoingHadRouteTarget && routeHasTarget(route, target, data));
            if (confirmed) {
              interactionRecorder.confirmRoutePage(route, step);
              recordedRouteConfirmed = true;
              continue;
            }
          }
          if (!recordedRouteAttempted && !recordedRouteConfirmed && link.getAttribute('aria-current') !== 'page') {
            recordedRouteAttempted = true;
            recordedRouteBefore = route;
            outgoingHadRouteTarget = routeHasTarget(route, target, data);
            replayCommentAction(link);
          }
          retry();
          return;
        }
        if (step.kind === 'view') {
          var legacyMain = !data.contentPoint && !collection && data.position && steps.length === 1
            && step.routeHash === undefined && step.triggerLabel && data.selector === step.selector
            && el?.matches('main, [role="main"]') && data.text;
          if (!hasRecordedRoute && !step.triggerLabel && validCommentRouteHash(step.routeHash) && step.routeHash
            && !currentLegacyRouteMatches(step.routeHash)) {
            if (restoreCommentRoute(step.routeHash)) { retry(); return; }
            finish(null, false, true); return;
          }
          if (hasRecordedRoute ? el && step.contentKey && commentViewKey(el) === step.contentKey
            : commentStateMatches(el, step) && (!legacyMain || recordedCommentTargetMatches(el, data))) continue;
          var viewControl = step.triggerLabel ? recordedCommentControl(step) : null;
          if (!viewControl) {
            if (!hasRecordedRoute) {
              if (restoreCommentRoute(step.routeHash)) { retry(); return; }
            }
            if (!step.triggerLabel) viewControl = commentViewOpener(step);
          }
          if (!viewControl) {
            if (!el) retry();
            else finish(null, false, true);
            return;
          }
          if (!attempted.has(step)) {
            attempted.add(step);
            replayCommentAction(viewControl);
          }
          var restoredView = queryCommentElement(step.selector);
          if (!commentStateMatches(restoredView, step) || (legacyMain && !recordedCommentTargetMatches(restoredView, data))) { retry(); return; }
          continue;
        }
        if (step.kind === 'tab') {
          var tab;
          if (replayScope && step.triggerLabel && step.triggerAction === 'click') {
            tab = interactionRecorder.scopedTrigger(step, replayScope);
            if (!tab) { finish(null, false, true); return; }
            el = scopedTabPanel(tab, el, replayScope);
          } else {
            if (replayScope && (!el || !replayScope.contains(el))) { finish(null, false, true); return; }
            tab = commentTabControl(step, el, page);
            if (replayScope && tab && !replayScope.contains(tab)) { finish(null, false, true); return; }
          }
          if (commentStateMatches(el, step)) {
            if (replayScope || step.triggerAction === 'click') replayScope = el;
            continue;
          }
          if (!tab && el) { finish(null, false, true); return; }
          if (tab && !attempted.has(tab)) {
            attempted.add(tab);
            replayCommentAction(tab);
          }
          retry();
          return;
        }
        if (isCommentRowExpansion(step)) {
          if (step.pager) {
            var pageItem = commentCollections.pagerItem(el, step.pager);
            if (!pageItem) { retry(); return; }
            if (!pageItem.active) {
              if (!attemptedExpansionPages.has(i) && !pageItem.disabled && visibleTarget(pageItem.control)) {
                attemptedExpansionPages.add(i);
                replayCommentAction(pageItem.control);
              }
              retry(); return;
            }
          }
          var expansion = interactionRecorder.expansionState(step, el);
          if (expansion?.panel) {
            interactionRecorder.confirmReplayedExpansion(step);
            replayScope = expansion.panel;
            continue;
          }
          if (expansion?.opener && !expansion.expanded && !attemptedExpanders.has(i) && interactionRecorder.allows(expansion.opener, 'click')) {
            attemptedExpanders.add(i);
            replayCommentAction(expansion.opener);
          }
          retry(); return;
        }
        if (isRecordedCommentLayer(step)) {
          if (i <= confirmedLayerIndex) {
            replayScope = el || replayScope;
            continue;
          }
          if (interactionRecorder?.matchesLayer(el, { kind:step.kind }) && commentLayerIsLeaving(el)) { retry(); return; }
          // A panel can already be in a later recorded state, such as the
          // final month of a calendar. Never rewind it just to confirm it.
          for (var j = i; j < steps.length && isRecordedCommentLayer(steps[j]) && steps[j].selector === step.selector; j++) {
            if (recordedCommentLayerMatches(steps[j])) confirmedLayerIndex = j;
          }
          if (i <= confirmedLayerIndex) {
            replayScope = el || replayScope;
            continue;
          }
          if (activatedLayerIndex !== i) {
            var parentLayer = steps.slice(0, i).findLast(isRecordedCommentLayer);
            var owner = parentLayer && queryCommentElement(parentLayer.selector);
            var scope = replayScope || owner;
            if (step.dropTarget || step.hoverDisplay) {
              if (parentLayer && !recordedCommentLayerMatches(parentLayer)) { finish(null, false, true); return; }
              activatedLayerIndex = i;
              if (step.dropTarget) {
                commentFocusGesture = null;
                if (!interactionRecorder.replayDrop(step, scope)) { finish(null, false, true); return; }
              } else {
                var hoverControl = queryCommentElement(step.trigger);
                if (!el || !hoverControl || el.hidden || getComputedStyle(el).display !== 'none'
                  || document.querySelectorAll(step.selector).length !== 1 || document.querySelectorAll(step.trigger).length !== 1
                  || (scope && !scope.contains(hoverControl))
                  || !interactionRecorder.ownsTooltip(hoverControl, el) || !interactionRecorder.matchesLabel(hoverControl, step.triggerLabel)
                  || !interactionRecorder.allows(hoverControl, 'pointerover', owner)
                  || !['block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'table'].includes(step.hoverDisplay)) {
                  finish(null, false, true); return;
                }
                setCommentRevealStyle(el, 'display', step.hoverDisplay);
                revealedCommentElementId = data.elementId;
                revealedHoverCommentId = data.commentId;
              }
              retry(); return;
            }
            var focusScope = step.triggerAction === 'focus'
              && (scope || (recordedRouteConfirmed && queryCommentElement(steps[0].selector)));
            var opener = scope ? interactionRecorder.scopedTrigger(step, scope) : queryCommentElement(step.trigger);
            if ((parentLayer && !recordedCommentLayerMatches(parentLayer)) || !opener
              || (!scope && document.querySelectorAll(step.trigger).length !== 1)
              || (focusScope && !focusScope.contains(opener))
              || !interactionRecorder?.allows(opener, step.triggerAction, owner)
              || (step.observedSurface && opener.getAttribute('aria-expanded') !== 'false')
              || (step.triggerAction === 'keydown' && !interactionRecorder.allowsPassiveKey(opener, step.triggerKey))
              || !interactionRecorder.matchesLabel(opener, step.triggerLabel)
              || !interactionRecorder.matchesDisclosureOpener(step, opener, el)) {
              finish(null, false, true); return;
            }
            if (focusScope && commentFocusLayerIsMoving(opener, focusScope)) { retry(); return; }
            activatedLayerIndex = i;
            replayCommentAction(opener, step.triggerAction, true, step);
          }
          retry();
          return;
        }
        if (step.kind === 'dialog' && step.triggerLabel && !step.triggerAction) {
          if (recordedCommentDialogMatches(el, commentFocusTarget(data, page), data)) continue;
          var recordedOpener = recordedCommentControl(step);
          if (!recordedOpener) { finish(null, false, true); return; }
          if (!attempted.has(recordedOpener)) {
            attempted.add(recordedOpener);
            replayCommentAction(recordedOpener);
          }
          retry();
          return;
        }
        if (step.kind === 'dialog' && !commentStateMatches(el, step)) {
          var opener = commentDialogOpener(step, page, el && !step.contentKey ? el : null);
          if (opener) {
            if (step.contentKey && el?.matches('dialog[open]') && dialogContentKey(el) !== step.contentKey) {
              el.close();
              retry();
              return;
            }
            if (!attempted.has(opener)) {
              attempted.add(opener);
              opener.click();
            }
            el = queryCommentElement(step.selector);
            if (!commentStateMatches(el, step)) { retry(); return; }
          }
        }
        if (!el || commentStateKind(el) !== step.kind) { retry(); return; }
        if (commentStateMatches(el, step)) continue;
        if (step.contentKey && dialogContentKey(el) !== step.contentKey) { finish(null); return; }
        if (!attempted.has(el)) {
          attempted.add(el);
          var trigger = queryCommentElement(step.trigger) || findCommentControl(el);
          if (step.kind === 'details') el.open = true;
          else if (safeCommentControl(trigger) && linkedCommentControl(trigger, el)) {
            if (!attempted.has(trigger)) {
              attempted.add(trigger);
              trigger.click();
            }
          } else {
            if (step.kind === 'dialog' && dialogAwaitingContent(el)) { finish(null, false, true); return; }
            try {
              if (step.kind === 'dialog' && el.tagName === 'DIALOG') el.showModal();
              if (step.kind === 'popover') el.showPopover();
            } catch (_) {}
          }
        }
        if (!commentStateMatches(el, step)) { retry(); return; }
      }
      if (freePin) {
        var freePoint = restoreBlankBodyPoint(page, data.contentPoint, null, data.pagePoint);
        if (freePoint && projectCommentContentPoint(freePoint)) {
          await revealCommentAnchor(document.documentElement, null, request, null, freePoint);
          var freePayload = pageId ? pagePinPayload(data, activeCommentPageForId(pageId)) : null;
          if (!freePayload && nestedPreview && !pageId) {
            freePayload = savedCoordinatePayload(data, freePoint, activeCommentPage());
            if (freePayload) freePayload.selector = data.selector;
          }
          if (freePayload && freePoint !== data.contentPoint) freePayload.position.contentPoint = freePoint;
          finish(freePayload, true);
          return;
        }
        if (!pageId && !page) { finish(null, true); return; }
        if (!pagePinPayload(data, page)) { finish(null); return; }
        await revealCommentAnchor(page, null, request, data.pagePoint);
        finish(pagePinPayload(data, activeCommentPageForId(pageId)));
        return;
      }
      if (pageId && Array.isArray(data.members)) {
        var pod = pagePodPayload(data, page);
        var first = pod?.podMembers[0];
        var member = first && findCommentTargetByIdentity(first.elementId, first.selector, page);
        if (!member) { finish(null); return; }
        await revealCommentAnchor(member, null, request);
        var currentPage = activeCommentPageForId(pageId);
        finish(currentPage ? pagePodPayload(data, currentPage) : null);
        return;
      }
      target = commentFocusTarget(data, page);
      var collectionVisible = collection && Boolean(target && !commentElementHidden(target));
      var restoringFilters = collection?.appliedFilters
        && (!collectionReplay.appliedFilters?.done || collectionReplay.appliedFilters.waiting);
      if (collection && (!collectionVisible || restoringFilters)) {
        if (commentCollections.recover(data.position.collectionAnchor, page, collectionReplay, collectionVisible)) finish(null, false, true);
        else retry();
        return;
      }
      if (recordedLayer && (!recordedCommentLayersMatch(steps, target, data) || huiCommentTargetMoving(target))) {
        retry();
        return;
      }
      for (var step of steps.filter(isReplayLayer)) {
        var layer = queryCommentElement(step.selector);
        var visibleLayer = step.hoverDisplay ? recordedCommentLayerMatches(step)
          : interactionRecorder?.matchesLayer(layer, { kind:step.kind, triggerAction:step.triggerAction, observedSurface:step.observedSurface });
        if (visibleLayer && !replayedCommentLayers.has(layer)) {
          replayedCommentLayers.set(layer, step);
        }
      }
      if (needsLiveCommentTarget(data) && (!target || commentElementHidden(target))) { retry(); return; }
      var offscreenPanel = offscreenCommentPanel(target, data.position);
      if (offscreenPanel) {
        if (!requestedPanelOpen) {
          var opener = commentPanelOpener(offscreenPanel);
          if (!opener) { finish(null, false, true); return; }
          requestedPanelOpen = true;
          opener.click();
        }
        retry();
        return;
      }
      if (target && commentElementHidden(target)) {
        if (interactionRecorder.disclosureLayer(target)) { finish(null, false, true); return; }
        revealHiddenCommentElement(target, data.elementId);
      }
      var payload = target && targetFrom(target, true, null, null, true, page);
      var contentPoint = recordedLayer || collection ? responsiveCommentPoint(data, target)
        : movedLegacyCommentPoint(data, target)
        || restoreCommentContentPoint(target, data.contentPoint && originalCommentPoint(data),
          data.anchorOffset, null, data.documentPoint);
      if (!payload) {
        if (recordedLayer || needsLiveCommentTarget(data)) { retry(); return; }
        if (recordedDialog) { finish(null, false, true); return; }
        var originalPoint = originalCommentPoint(data);
        if (!savedCoordinatePayload(data, originalPoint, page)) { retry(); return; }
        await revealCommentAnchor(document.documentElement, null, request, null, originalPoint);
        finish(savedCoordinatePayload(data, originalPoint, page));
        return;
      }
      await revealCommentAnchor(target, data.anchorOffset, request, null,
        responsiveCommentPoint(data, target, contentPoint), data.elementPoint);
      if (collection && commentFocusTarget(data, page) !== target) { retry(); return; }
      var focused = activeCommentPage() === page && target.isConnected
        && (!recordedLayer || recordedCommentLayersMatch(steps, target, data))
        ? targetFrom(target, true, null, null, true, page) : null;
      if (focused && collection) focused.position.collectionAnchor = collection;
      if (focused && contentPoint) {
        var focusedPoint = responsiveCommentPoint(data, target, contentPoint);
        focused.position.contentPoint = focusedPoint;
        focused.hoverPoint = projectCommentContentPoint(focusedPoint);
      }
      if (focused && closingPopovers.length) {
        var rect = target.getBoundingClientRect();
        var point = focused.hoverPoint || projectCommentElementPoint(rect, data.elementPoint) || {
          x:rect.left + (Number.isFinite(data.anchorOffset?.x) ? data.anchorOffset.x : 0),
          y:rect.top + (Number.isFinite(data.anchorOffset?.y) ? data.anchorOffset.y : 0)
        };
        var hit = document.elementFromPoint?.(point.x, point.y);
        if (hit && closingPopovers.some(function(layer){ return layer.contains(hit); })) { retry(); return; }
      }
      if (focused && (collection || usesShareAnchorIdentity(data))) focused.elementId = data.elementId || focused.elementId;
      if (focused && revealedCommentElementId) revealedCommentElementId = focused.elementId;
      if (focused && request === commentFocusRequest) {
        for (var step of steps) {
          if (isCommentRowExpansion(step) && step.pager) {
            commentCollections.confirmReplayedPager(queryCommentElement(step.selector), step.pager);
          }
        }
        if (collection?.pager) commentCollections.confirmReplayedPager(queryCommentElement(collection.selector), collection.pager);
      }
      if (recordedDialog || recordedLayer || needsLiveCommentTarget(data)) finish(focused, false, !focused);
      else finish(focused || (activeCommentPage() === page && savedCoordinatePayload(data, contentPoint, page)));
    }
    apply();
  }
  function targetFrom(el, allowDomFallback, clickedEl, clickPoint, includeInteraction, page){
    var notice = clickPoint && commentEnabled && !inspectEnabled && el.closest(transientNotice);
    if (notice) el = notice;
    if (page === undefined) page = activeCommentPage();
    var owningPage = el.closest(commentPageSelector);
    if (owningPage && owningPage !== page) return null;
    var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
    if (allowDomFallback && id && generatedRootAnnotation(el, id)) return null;
    var selector = annotatedSelectorFor(el);
    if (!id && allowDomFallback && (notice || meaningfulDomFallbackTarget(el))) {
      selector = domSelectorFor(el);
      if (selector) id = 'dom:' + selector;
    }
    if (!id || !selector) return null;
    var rect = el.getBoundingClientRect();
    var tag = el.tagName ? el.tagName.toLowerCase() : 'element';
    var cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0,2).join('.') : '';
    var html = '';
    try { html = (el.outerHTML || '').replace(/\\s+/g, ' ').match(/^<[^>]+>/)?.[0] || ''; } catch (_) {}
    var position = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
    if (!elementVisibleForComment(el, position)) return null;
    if (page) position.pageId = commentPageId(page);
    if (notice) {
      var presentation = captureNoticePresentation(notice);
      if (presentation) position.noticePresentation = presentation;
    }
    if (includeInteraction || clickPoint) {
      var interactionSteps = clickPoint ? captureCommentSteps(el) : commentInteractionSteps(el, true);
      if (interactionSteps.length) position.interactionSteps = interactionSteps;
    }
    var payload = {
      type: 'od:comment-target',
      elementId: id,
      selector: selector,
      label: tag + cls,
      text: commentTargetText(el),
      position: position,
      htmlHint: html.slice(0, 180),
      style: styleSnapshot(el)
    };
    var slideIndex = deckSlideIndexForPayload();
    if (typeof slideIndex === 'number') payload.slideIndex = slideIndex;
    if (clickPoint) {
      var collection = commentEnabled && !inspectEnabled && commentCollections.capture(el);
      if (collection) {
        position.collectionAnchor = collection;
        position.interactionSteps = trimCollectionSteps(position.interactionSteps, collection.selector);
      }
      payload.hoverPoint = { x: Math.round(clickPoint.x), y: Math.round(clickPoint.y) };
      var point = commentContentPointFromClick(clickedEl || el, clickPoint);
      var scope = queryCommentElement(point.containerSelector);
      if (commentScrollSurface(el, rect, scope)) {
        var anchor = commentFlowAnchorAtPoint(scope, commentContentOrigin(point.containerSelector, scope), point);
        if (anchor) point.flowAnchor = anchor;
      }
      position.contentPoint = Object.assign(point, { viewportWidth:window.innerWidth, viewportHeight:window.innerHeight });
    }
    if (clickedEl && clickedEl !== el) {
      var clickedTag = clickedEl.tagName ? clickedEl.tagName.toLowerCase() : 'element';
      var clickedCls = typeof clickedEl.className === 'string' && clickedEl.className.trim() ? '.' + clickedEl.className.trim().split(/\\s+/).slice(0,2).join('.') : '';
      payload.clickedDescendant = {
        label: clickedTag + clickedCls,
        text: (clickedEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 80)
      };
    }
    return payload;
  }
  function allTargets(page){
    var annotatedNodes = document.querySelectorAll('[data-od-id], [data-screen-label]');
    var includeDomFallback = canUseDomFallback();
    var nodes = includeDomFallback
      ? document.querySelectorAll('body *')
      : annotatedNodes;
    var items = [];
    var seen = Object.create(null);
    for (var i = 0; i < nodes.length; i++) {
      var item = targetFrom(nodes[i], includeDomFallback, null, null, false, page);
      if (item && !seen[item.elementId]) {
        seen[item.elementId] = true;
        items.push(item);
      }
    }
    return items;
  }
  var postTargetsPending = false;
  var postPreviewScrollPending = false;
  var postActiveTargetPending = false;
  var activeCommentElementId = null;
  var activeCommentSelector = null;
  function previewScrollElement(){
    return document.querySelector('.design-canvas') || document.scrollingElement || document.documentElement;
  }
  function previewScrollBy(left, top){
    var dx = Number(left || 0);
    var dy = Number(top || 0);
    if (!Number.isFinite(dx)) dx = 0;
    if (!Number.isFinite(dy)) dy = 0;
    if (!dx && !dy) return;
    var el = previewScrollElement();
    if (!el) return;
    try {
      if (typeof el.scrollBy === 'function') el.scrollBy({ left: dx, top: dy, behavior: 'auto' });
      else {
        el.scrollLeft = (el.scrollLeft || 0) + dx;
        el.scrollTop = (el.scrollTop || 0) + dy;
      }
    } catch (_) {
      try {
        el.scrollLeft = (el.scrollLeft || 0) + dx;
        el.scrollTop = (el.scrollTop || 0) + dy;
      } catch (__) {}
    }
    schedulePostTargets();
    schedulePostPreviewScroll();
  }
  function postPreviewScroll(requestId){
    var el = previewScrollElement();
    if (!el) return;
    var frame = document.scrollingElement || document.documentElement;
    var payload = {
      type: 'od:preview-scroll',
      canvasLeft: Math.round(el.scrollLeft || 0),
      canvasTop: Math.round(el.scrollTop || 0),
      frameLeft: Math.round(frame.scrollLeft || 0),
      frameTop: Math.round(frame.scrollTop || 0)
    };
    if (typeof requestId === 'string' && requestId) payload.requestId = requestId;
    window.parent.postMessage(payload, '*');
  }
  function schedulePostPreviewScroll(){
    if (postPreviewScrollPending) return;
    postPreviewScrollPending = true;
    window.requestAnimationFrame(function(){
      postPreviewScrollPending = false;
      postPreviewScroll();
      postCommentContentOrigins();
    });
  }
  function requestPreviewScrollRestore(){
    window.parent.postMessage({ type: 'od:preview-scroll-request' }, '*');
  }
  function findCommentTargetByIdentity(elementId, selector, page, legacy){
    function find(query){
      if (!page) return document.querySelector(query);
      var matches = Array.from(document.querySelectorAll(query));
      if (legacy) {
        return matches.length === 1 && matches[0].closest(commentPageSelector) === page ? matches[0] : null;
      }
      return matches.find(function(item){ return item.closest(commentPageSelector) === page; })
        || matches.find(function(item){ return !item.closest(commentPageSelector); }) || null;
    }
    var el = null;
    if (selector) {
      try { el = find(String(selector)); } catch (_) { el = null; }
    }
    if (!el && elementId) {
      try {
        var id = String(elementId).replace(/"/g, '\\"');
        el = find('[data-od-id="' + id + '"], [data-screen-label="' + id + '"]');
      } catch (_) { el = null; }
    }
    return el;
  }
  function activeCommentPageForId(id){
    var page = activeCommentPage();
    return commentPageId(page) === id ? page : null;
  }
  function legacyCommentPageId(comment){
    // Positional DOM selectors can be reused by multiple screens after a
    // page swap. Only infer ownership from a unique stable element in the
    // artifact when the page containers coexist.
    var selector = comment.selector || '';
    if (document.querySelectorAll(commentPageSelector).length < 2
      || !['#', '[data-od-id=', '[data-screen-label='].some(function(prefix){ return selector.startsWith(prefix); })) return null;
    try {
      var matches = document.querySelectorAll(selector);
      var pageId = matches.length === 1 && commentPageId(matches[0].closest(commentPageSelector));
      return pageId && commentPageIdPattern.test(pageId) ? pageId : null;
    } catch (_) {
      return null;
    }
  }
  function commentFocusTarget(comment, page){
    if (page && !comment.pageId && legacyCommentPageId(comment) !== commentPageId(page)) return null;
    var steps = comment.interactionSteps || [];
    var route = isObservedHashView(steps[0]) && !steps.some(isReplayLayer) && steps[0];
    var routeScope = route && interactionRecorder.hashViewMatches(route) && queryCommentElement(route.selector);
    if (route && !routeScope) return null;
    if (comment.position?.collectionAnchor) {
      var expansion = steps.findLast(isCommentRowExpansion);
      var panel = expansion && interactionRecorder.expansionState(expansion, queryCommentElement(expansion.selector))?.panel;
      if (expansion && !panel) return null;
      var rowTarget = commentCollections.target(comment.position.collectionAnchor, page, comment.htmlHint, comment.text, panel);
      return !routeScope || routeScope.contains(rowTarget) ? rowTarget : null;
    }
    var target = findCommentTargetByIdentity(comment.elementId, comment.selector, page, !comment.pageId);
    if (comment.elementId?.startsWith('dom:') || /^share-[0-9a-f-]{36}$/.test(comment.elementId)) {
      // A legacy path can point into the same app shell on a different route.
      // Without recorded ownership, it needs independent target evidence.
      if (!steps.length && target && interactionRecorder.hashViewStep(target)
        && !recordedCommentTargetMatches(target, comment)) target = null;
      if (!target || positionalAnchorMismatch(comment, target)) target = findMovedCommentTarget(comment, page);
    }
    return !routeScope || routeScope.contains(target) ? target : null;
  }
  var activeSavedCommentId = null;
  function postActiveCommentTarget(){
    if (!active() || !activeCommentElementId) return;
    var saved = watchedCommentsById.get(activeSavedCommentId);
    if (saved) saved = recordedCommentReplay(saved, saved.interactionSteps).comment;
    var page = activeCommentPage();
    var historical = historicalNoticeTarget(saved, page);
    if (historical) {
      window.parent.postMessage(Object.assign(historical, { type:'od:comment-active-target-update' }), '*');
      return;
    }
    var el = saved ? commentFocusTarget(saved, page)
      : findCommentTargetByIdentity(activeCommentElementId, activeCommentSelector, page);
    if (!el) return;
    var payload = applySavedCommentGeometry(
      targetFrom(el, commentEnabled && mode === 'picker' && !inspectEnabled, null, null, false, page), saved, el);
    if (payload && saved) payload.elementId = activeCommentElementId;
    if (payload) window.parent.postMessage(Object.assign({}, payload, { type: 'od:comment-active-target-update' }), '*');
  }
  function schedulePostActiveCommentTarget(){
    if (!active() || !activeCommentElementId || postActiveTargetPending) return;
    postActiveTargetPending = true;
    window.requestAnimationFrame(function(){
      postActiveTargetPending = false;
      postActiveCommentTarget();
    });
  }
  var watchedComments = null;
  var watchedCommentsById = new Map();
  var draftContentContainer = '';
  var pinContentContainers = new Set();
  var hiddenPinIds = new Set();
  var lastCommentVisibility;
  var lastCommentOrigins;
  var pinSession = String(Date.now()) + ':' + Math.random();
  var projectedPins = [];
  var projectionRequest;
  var projectionFrame;
  var lastProjectedPins;
  function commentPinTarget(marker, page){
    var saved = watchedCommentsById.get(marker.id);
    if (saved) saved = recordedCommentReplay(saved, saved.interactionSteps).comment;
    return commentFocusTarget(saved || marker, page);
  }
  function commentPinLayout(marker, page){
    if (marker.nestedPin) return window.__odNestedCommentPinPoint?.(marker) ?? null;
    if (marker.pageId && marker.pageId !== commentPageId(page)) return null;
    var historical = historicalNoticeTarget(watchedCommentsById.get(marker.id), page);
    if (historical) return historical.hoverPoint;
    if (hiddenPinIds.has(marker.id)) return null;
    if (marker.point) {
      var comment = watchedCommentsById.get(marker.id);
      var liveComment = comment && recordedCommentReplay(comment, comment.interactionSteps).comment;
      var target = liveComment?.position ? commentFocusTarget(liveComment, page) : null;
      if (liveComment?.position?.collectionAnchor && !target) return null;
      var markerPoint = marker.point;
      if (liveComment !== comment && markerPoint.containerSelector === comment.contentPoint?.containerSelector) {
        markerPoint = Object.assign({}, markerPoint, { containerSelector:liveComment.contentPoint?.containerSelector });
      }
      var point = availableCommentContentPoint(responsiveCommentPoint(comment, target, markerPoint));
      if (point.containerSelector && !queryCommentElement(point.containerSelector) && Number.isFinite(marker.x) && Number.isFinite(marker.y)) {
        point = { x:marker.x, y:marker.y };
      }
      var container = queryCommentElement(point.containerSelector);
      var origin = commentContentOrigin(point.containerSelector, container);
      if (!origin) return null;
      var clip = origin.clip;
      if (clip && (point.x < clip.x || point.x >= clip.x + clip.width
        || point.y < clip.y || point.y >= clip.y + clip.height)) return null;
      if (origin.pinLayer) return { x:point.x, y:point.y, container:container, origin:origin };
      return { x:origin.x + point.x * origin.scaleX, y:origin.y + point.y * origin.scaleY };
    }
    if (marker.pagePoint) return commentPagePoint(page, marker.pagePoint);
    var fallback = Number.isFinite(marker.x) && Number.isFinite(marker.y)
      ? { x:marker.x - window.scrollX, y:marker.y - window.scrollY } : null;
    if (marker.selector) {
      var target = commentPinTarget(marker, page);
      var rect = target?.getBoundingClientRect();
      if (target && (!rect?.width || !rect?.height)) return null;
      if (!rect) return fallback;
      return projectCommentElementPoint(rect, marker.elementPoint) || { x:rect.left + marker.mx, y:rect.top + marker.my };
    }
    return fallback;
  }
  function schedulePinProjection(){
    if (projectionFrame != null) return;
    projectionFrame = window.requestAnimationFrame(function(){
      projectionFrame = null;
      var page = activeCommentPage();
      var points = [];
      for (var marker of projectedPins) {
        var point = commentPinLayout(marker, page);
        if (!point) continue;
        var origin = point.origin;
        var x = origin ? origin.x + point.x * origin.scaleX : point.x;
        var y = origin ? origin.y + point.y * origin.scaleY : point.y;
        if (x >= 0 && x < window.innerWidth && y >= 0 && y < window.innerHeight) points.push([marker.id, { x:x, y:y }]);
      }
      var signature = JSON.stringify([projectionRequest, points]);
      if (signature === lastProjectedPins) return;
      lastProjectedPins = signature;
      window.parent.postMessage({ type:'od:comment-pin-positions', pinSession:pinSession, projectionRequest:projectionRequest, points:points }, '*');
    });
  }
  // The child reports viewport anchors so the parent can paint the full marker across the iframe edge.
  var pinLayer = nestedPreview ? {
    update:function(markers, _scale, request){
      projectedPins = markers;
      if (request !== undefined) projectionRequest = request;
      schedulePinProjection();
    },
    position:schedulePinProjection
  } : (${COMMENT_PIN_LAYER_FACTORY})(function(marker){
    return commentPinLayout(marker, activeCommentPage());
  }, function(action, id, point, viewportPoint){
    var message = { type:'od:comment-pin-action', pinSession:pinSession, action:action, id:id, point:point };
    if (viewportPoint) message.viewportPoint = viewportPoint;
    window.parent.postMessage(message, '*');
  });
  var lastShareCommentPoints;
  function postShareCommentPoints(){
    if (!shareReview || !watchedComments) return;
    var page = activeCommentPage();
    var points = [];
    for (var comment of watchedComments) {
      var historical = historicalNoticeTarget(comment, page);
      if (historical) {
        points.push([comment.id, historical.hoverPoint]);
        continue;
      }
      if (!comment.contentPoint || hiddenPinIds.has(comment.id)) continue;
      comment = recordedCommentReplay(comment, comment.interactionSteps).comment;
      var target = commentFocusTarget(comment, page);
      if (savedTransientNotice(comment) && !liveTransientNotice(comment, target)) continue;
      var offset = { x:comment.position?.mx, y:comment.position?.my };
      var point = restoreCommentContentPoint(target, originalCommentPoint(comment), offset, comment.pagePoint, comment.documentPoint);
      if (!point) continue;
      var layout = commentPinLayout({ id:comment.id, point:point, pageId:comment.pageId }, page);
      if (!layout) continue;
      var origin = layout.origin;
      var viewportPoint = origin ? {
        x:origin.x + layout.x * origin.scaleX, y:origin.y + layout.y * origin.scaleY
      } : { x:layout.x, y:layout.y };
      if (viewportPoint.x < 0 || viewportPoint.x >= innerWidth || viewportPoint.y < 0 || viewportPoint.y >= innerHeight) continue;
      points.push([comment.id, viewportPoint]);
    }
    var payload = JSON.stringify(points);
    if (payload === lastShareCommentPoints) return;
    lastShareCommentPoints = payload;
    window.parent.postMessage({ type:'od:share-comment-points', points:points }, '*');
  }
  function postCommentContentOrigins(){
    if (!commentEnabled) return;
    postShareCommentPoints();
    var selectors = new Set(['']);
    if (historicalCommentNotice?.notice.isConnected) {
      var notice = historicalCommentNotice.notice;
      selectors.add(notice.matches(historyNoticeSelector) ? historyNoticeSelector : notice.localName);
    }
    if (bodyScrollsIndependently()) selectors.add('body');
    pinContentContainers.forEach(function(selector){ selectors.add(selector); });
    for (var comment of watchedComments || []) {
      var selector = comment.contentPoint?.containerSelector;
      if (selector) selectors.add(selector);
    }
    if (draftContentContainer) selectors.add(draftContentContainer);
    var origins = [];
    selectors.forEach(function(selector){
      var origin = commentContentOrigin(selector);
      if (origin) origins.push(Object.assign({ selector:selector }, origin));
    });
    var serialized = JSON.stringify(origins);
    if (serialized === lastCommentOrigins) return;
    lastCommentOrigins = serialized;
    window.parent.postMessage({ type:'od:comment-content-origins', origins:origins, pinSession:pinSession }, '*');
  }
  var commentAnimations = new Set();
  var commentMotionFrame = null;
  function updateCommentMotion(){
    commentMotionFrame = null;
    if (!commentEnabled) return;
    if (Array.from(commentAnimations).some(function(animation){
      var layer = animation.effect?.target;
      return fixedCommentLayer(layer) || interactionRecorder?.matchesLayer(layer, { kind:'popover' });
    })) syncCommentVisibility();
    pinLayer.position();
    postCommentContentOrigins();
    postActiveCommentTarget();
    commentAnimations.forEach(function(animation){
      if (!animation.pending && animation.playState !== 'running') commentAnimations.delete(animation);
    });
    if (commentAnimations.size) commentMotionFrame = window.requestAnimationFrame(updateCommentMotion);
  }
  function trackCommentMotion(event){
    if (!commentEnabled) return;
    var animations = event ? event.target?.getAnimations?.() : document.getAnimations?.();
    if (!animations?.length) return;
    var page = activeCommentPage();
    var anchors = [activeCommentSelector, draftContentContainer].concat(Array.from(pinContentContainers)).map(queryCommentElement);
    var movingPopup = animations.some(function(animation){
      return interactionRecorder?.matchesLayer(animation.effect?.target, { kind:'popover' });
    });
    for (var comment of watchedComments || []) {
      if (movingPopup) comment = recordedCommentReplay(comment, comment.interactionSteps).comment;
      anchors.push(queryCommentElement(comment.contentPoint?.containerSelector), commentFocusTarget(comment, page));
    }
    animations.forEach(function(animation){
      var effect = animation.effect;
      if (!effect?.target?.contains || !Number.isFinite(effect.getComputedTiming().endTime)) return;
      if (anchors.some(function(anchor){ return effect.target.contains(anchor); })) commentAnimations.add(animation);
    });
    if (commentAnimations.size && commentMotionFrame === null) {
      commentMotionFrame = window.requestAnimationFrame(updateCommentMotion);
    }
  }
  function hiddenCommentAnchors(page, pageMode){
    var modal = activeCommentModal();
    var now = Date.now();
    var closingLayers = Array.from(replayedCommentLayers.keys()).filter(function(layer){
      return replayLayerDismissals.get(layer) > now || commentLayerIsLeaving(layer);
    });
    return (watchedComments || []).filter(function(comment){
      if (comment.elementId.startsWith('file-comment-')) return false;
      if (comment.pageId && comment.pageId !== commentPageId(page)) return true;
      if (pageMode && !page) return true;
      if (historicalNoticeTarget(comment, page)) return false;
      if (page && comment.pageId && Array.isArray(comment.members)) return !pagePodPayload(comment, page);
      if (page && comment.elementId.startsWith('pin-') && !pagePinPayload(comment, page)) return true;
      var replay = recordedCommentReplay(comment, Array.isArray(comment.interactionSteps) ? comment.interactionSteps : []);
      comment = replay.comment;
      var target = commentFocusTarget(comment, page);
      if (savedTransientNotice(comment) && !liveTransientNotice(comment, target)) return true;
      if (!target && needsLiveCommentTarget(comment)) return true;
      if (legacyCommentBackdrop(comment) && !legacyCommentBackdropMatches(comment, target)) return true;
      var steps = replay.steps;
      if (!target && positionalAnchorMismatch(comment, target) && !steps.length && comment.text) {
        // Older main-area pins used the heading to tell reused views apart.
        var previous = queryCommentElement(comment.selector);
        if (previous?.matches('main, [role="main"]') && commentHasNavigation() && positionalAnchorMismatch(comment, previous)) return true;
      }
      if (unidentifiedDialogAnchor(comment, target)) return true;
      var imageHint = target?.closest('dialog') && savedDialogImageHint(comment, target);
      if (imageHint && !comment.pageId && !matchesDialogImageHint(target, imageHint)) return true;
      if (modal && !modal.contains(target) && !steps.some(function(step){
        return step?.kind === 'dialog' && modal.contains(queryCommentElement(step.selector));
      })) return true;
      if (!target && !comment.elementId.startsWith('pin-')
        && ((page && !comment.pageId) || !originalCommentPoint(comment))) return true;
      var container = queryCommentElement(comment.contentPoint?.containerSelector);
      if (closingLayers.some(function(layer){
        return layer.contains(target) || layer.contains(container) || steps.some(function(step){
          return (step?.kind === 'dialog' || step?.kind === 'popover') && layer.contains(queryCommentElement(step.selector));
        });
      })) return true;
      if (container && !elementVisibleForComment(container, container.getBoundingClientRect())) return true;
      if (target && (commentElementHidden(target) || offscreenCommentPanel(target, comment.position)
        || (!originalCommentPoint(comment) && !elementVisibleForComment(target, target.getBoundingClientRect())))) return true;
      if (!recordedCommentLayersMatch(steps, target, comment)) return true;
      var openedLayer = steps.some(isRecordedCommentLayer);
      return steps.some(function(step){
        if (!step) return true;
        if (isRecordedCommentLayer(step) || (openedLayer && isObservedHashView(step))) return false;
        var el = queryCommentElement(step.selector);
        return step.kind === 'dialog' && step.triggerLabel
          ? !recordedCommentDialogMatches(el, target, comment)
          : !commentStateMatches(el, step);
      });
    }).map(function(comment){ return comment.id; });
  }
  function syncCommentVisibility(publishingTargets){
    if (!commentEnabled || !watchedComments) return;
    var page = activeCommentPage();
    var pageId = commentPageId(page);
    var hidden = hiddenCommentAnchors(page, Boolean(page || document.querySelector(commentPageSelector) || typeof window.odShowPage === 'function'));
    var visibility = JSON.stringify([pageId, hidden]);
    if (visibility !== lastCommentVisibility) {
      lastCommentVisibility = visibility;
      var nextHidden = new Set(hidden);
      var revealed = watchedComments.some(function(comment){ return hiddenPinIds.has(comment.id) && !nextHidden.has(comment.id); });
      var focusRetry = commentVisibilityRetry;
      if (focusRetry && hiddenPinIds.has(focusRetry.id) && !nextHidden.has(focusRetry.id)) {
        window.queueMicrotask(focusRetry.run);
      }
      hiddenPinIds = nextHidden;
      pinLayer.position();
      window.parent.postMessage({ type:'od:comment-visibility', pageId:pageId,
        hiddenCommentIds:hidden.concat(window.__odNestedHiddenCommentIds?.() ?? []) }, '*');
      postShareCommentPoints();
      if (!publishingTargets) schedulePostTargets(revealed);
    }
    return hidden;
  }
  var visibilityPending = false;
  function scheduleCommentVisibility(){
    if (!commentEnabled || visibilityPending) return;
    visibilityPending = true;
    window.queueMicrotask(function(){
      visibilityPending = false;
      if (window.document?.documentElement) syncCommentVisibility();
    });
  }
  function observedLegacyRecovery(comment, target){
    var position = comment.position;
    var collection = position?.collectionAnchor;
    var steps = comment.interactionSteps || [];
    if (!position || !target) return null;
    var recorded = interactionRecorder.stepsFor(target);
    var route = interactionRecorder.routeState();
    var savedSteps = position.interactionSteps || [];
    var savedRoute = steps.find(isRecordedCommentRoute);
    var savedHashes = new Set(savedSteps.map(function(step){ return step.routeHash; })
      .filter(function(hash){ return typeof hash === 'string' && hash.startsWith('#/'); }));
    // The same row or popup can be rendered by two routes. Only the
    // comment's own route evidence can establish which one it belongs to.
    if (route.href && (savedHashes.size !== 1 || !savedHashes.has(route.href))) return null;
    if (!savedSteps.length && !collection && !comment.contentPoint && !hasRoutedCommentNavigation()
      && target.matches('main, [role="main"]') && comment.text && queryCommentElement(comment.selector) === target
      && document.querySelectorAll(comment.selector).length === 1 && !positionalAnchorMismatch(comment, target)
      && recordedCommentTargetMatches(target, comment)) {
      var view = recorded.find(function(step){
        return step.kind === 'view' && step.selector === comment.selector && step.routeHash === undefined
          && commentStateMatches(target, step) && recordedCommentControl(step)?.closest('nav, [role="navigation"]');
      });
      if (view) return { commentId:comment.id, position:Object.assign({}, position, { interactionSteps:[view] }) };
    }
    var observedLayer = recorded.at(-1);
    if (!collection && (observedLayer?.hoverDisplay || observedLayer?.dropTarget)
      && (!hasRoutedCommentNavigation() || savedHashes.size === 1)
      && comment.text && queryCommentElement(comment.selector) === target && document.querySelectorAll(comment.selector).length === 1
      && !positionalAnchorMismatch(comment, target) && recordedCommentTargetMatches(target, comment)
      && queryCommentElement(observedLayer.selector)?.contains(target) && recordedCommentLayerMatches(observedLayer)) {
      var savedIndex = steps.findIndex(function(step){ return step.selector === observedLayer.selector; });
      var savedHover = savedSteps[savedIndex];
      if (savedIndex < 0 || (savedHover?.hoverDisplay && savedHover.trigger === savedHover.selector
        && observedLayer.trigger !== observedLayer.selector && observedLayer.hoverDisplay === savedHover.hoverDisplay
        && observedLayer.contentKey === savedHover.contentKey)) {
        var layerSteps = savedSteps.slice();
        if (savedIndex < 0) layerSteps.push(observedLayer);
        else layerSteps[savedIndex] = Object.assign({}, savedHover, { trigger:observedLayer.trigger, triggerLabel:observedLayer.triggerLabel });
        return { commentId:comment.id, position:Object.assign({}, position, { interactionSteps:layerSteps }) };
      }
    }
    var layerStep = !collection && steps.find(isRecordedCommentLayer);
    var verifiedLayer = layerStep && recordedCommentLayersMatch(steps, target, comment);
    var observedRoute = (collection || verifiedLayer) && savedHashes.size === 1 && route.href
      && (recorded.find(isRecordedCommentRoute)
        || (verifiedLayer && queryCommentElement(layerStep.trigger)
          && interactionRecorder.stepsFor(queryCommentElement(layerStep.trigger)).find(isRecordedCommentRoute)));
    var updated = savedSteps.slice();
    var savedExpansion = savedSteps.findIndex(isCommentRowExpansion);
    var expansion = collection && savedRoute && recorded.findLast(isCommentRowExpansion);
    var newExpansion = expansion && savedExpansion < 0;
    var upgradeExpansion = expansion && savedExpansion >= 0 && savedSteps[savedExpansion].triggerLabel === 'hui-row-expand';
    var knownExpansion = savedSteps[savedExpansion];
    var completeExpansionPager = expansion?.pager && knownExpansion && !knownExpansion.pager
      && expansion.selector === knownExpansion.selector && expansion.contentKey === knownExpansion.contentKey
      && expansion.triggerLabel === knownExpansion.triggerLabel;
    var addRoute = observedRoute && !savedRoute;
    var refreshRoute = observedRoute && savedRoute && !savedRoute.routePageKey
      && observedRoute.routeHash === savedRoute.routeHash && observedRoute.selector === savedRoute.selector
      && observedRoute.trigger === savedRoute.trigger && observedRoute.triggerLabel === savedRoute.triggerLabel;
    if (refreshRoute) updated[0] = Object.assign({}, updated[0], { routePageKey:observedRoute.routePageKey });
    function recovery(anchor){
      return { commentId:comment.id, position:Object.assign({}, position, {
        interactionSteps:addRoute ? [observedRoute].concat(updated) : updated.length ? updated : position.interactionSteps,
        collectionAnchor:anchor
      }) };
    }
    if (!collection) {
      var index = steps.findIndex(function(step){ return step.kind === 'popover' && step.contentKey && !step.trigger; });
      if (index < 0 || !savedSteps[index]) return addRoute || refreshRoute ? recovery() : null;
      var layer = queryCommentElement(steps[index].selector);
      var opener = recorded.find(function(step){
        return step.kind === 'popover' && step.trigger && step.triggerLabel === '每页条数'
          && step.contentKey === steps[index].contentKey && queryCommentElement(step.selector) === layer;
      });
      if (!opener || !layer?.contains(target)) return addRoute || refreshRoute ? recovery() : null;
      updated[index] = Object.assign({}, opener, { selector:updated[index].selector });
      return recovery();
    }
    var innerStart = savedRoute ? 1 : 0;
    var innerIndex = savedSteps.findIndex(function(step, index){
      return index >= innerStart && step.kind === 'view' && step.contentKey && !step.trigger;
    });
    var saved = savedSteps[innerIndex];
    var observed = (saved || savedSteps.length === innerStart)
      && recorded.find(function(step){
        if (step.kind !== 'view' || !step.trigger || !step.triggerLabel || !step.contentKey) return false;
        var main = queryCommentElement(step.selector);
        return saved ? main?.contains(target) && main === queryCommentElement(saved.selector)
          && step.contentKey === saved.contentKey && commentStateMatches(main, step)
          && (step.routeHash === undefined || saved.routeHash === undefined || saved.routeHash === step.routeHash)
          && recordedCommentControl(step)
          : step.triggerLabel.startsWith('ability:') && main?.contains(target)
            && interactionRecorder.abilityKey(main) === step.contentKey;
      });
    if (observed) updated[saved ? innerIndex : innerStart] = Object.assign({}, observed, {
      selector:saved?.selector || observed.selector, routeHash:saved?.routeHash ?? observed.routeHash
    });
    var pager = !collection.pager && commentCollections.capture(target)?.pager;
    if (newExpansion) updated.push(expansion);
    if (upgradeExpansion) updated[savedExpansion] = expansion;
    if (completeExpansionPager) updated[savedExpansion] = Object.assign({}, knownExpansion, { pager:expansion.pager });
    return observed || pager || addRoute || refreshRoute || newExpansion || upgradeExpansion || completeExpansionPager
      ? recovery(pager ? Object.assign({}, collection, { pager:pager }) : collection) : null;
  }
  var observedDialogRecoveries = new Map();
  function savedDialogDismissal(layer, page){
    var result = { kind:'dialog' };
    for (var comment of watchedComments || []) {
      var live = recordedCommentReplay(comment, comment.interactionSteps).comment;
      var step = live.interactionSteps?.find(function(step){
        return step?.kind === 'dialog' && step.dismiss && interactionRecorder.dialogSurface(queryCommentElement(step.selector)) === layer;
      });
      if (!step || !interactionRecorder.resolveDialogClose(layer, step.dismiss)
        || !layer.contains(commentFocusTarget(live, page))) continue;
      if (result.dismiss && result.dismiss.selector !== step.dismiss.selector) return { kind:'dialog' };
      result = step;
    }
    return result;
  }
  function prepareObservedDialogClose(layer, dismiss){
    if (shareReview || !watchedComments?.length) return;
    var page = activeCommentPage();
    var recoveries = [];
    for (var comment of watchedComments) {
      var steps = comment.position?.interactionSteps;
      if (!steps?.length) continue;
      var live = recordedCommentReplay(comment, steps).comment;
      var index = live.interactionSteps?.findIndex(function(step){
        return step?.kind === 'dialog' && isRecordedCommentLayer(step) && !step.dismiss
          && interactionRecorder.dialogSurface(queryCommentElement(step.selector)) === layer
          && (!step.contentKey || step.contentKey === dismiss.contentKey);
      });
      if (index == null || index < 0) continue;
      var target = commentFocusTarget(live, page);
      if (!target || !recordedCommentLayersMatch(live.interactionSteps, target, live)) continue;
      var livePath = live.interactionSteps[index].selector;
      var originalPath = steps[index].selector;
      var savedDismiss = dismiss.selector.startsWith(livePath + ' > ')
        ? Object.assign({}, dismiss, { selector:originalPath + dismiss.selector.slice(livePath.length) }) : dismiss;
      var updated = steps.slice();
      updated[index] = Object.assign({}, updated[index], { dismiss:savedDismiss });
      recoveries.push({ commentId:comment.id, position:Object.assign({}, comment.position, { interactionSteps:updated }) });
    }
    return function(){
      recoveries.forEach(function(item){ observedDialogRecoveries.set(item.commentId, item); });
      schedulePostTargets(true);
    };
  }
  function postTargets(){
    if (!active()) return;
    if (commentEnabled) pinLayer.position();
    postCommentContentOrigins();
    rememberDialogContent();
    rememberCommentView();
    var page = activeCommentPage();
    var hidden = syncCommentVisibility(true);
    var targets = shareReview ? [] : allTargets(page);
    var observedRecoveries = Array.from(observedDialogRecoveries.values());
    observedDialogRecoveries.clear();
    if (hidden) {
      var hiddenIds = new Set(hidden);
      watchedComments.forEach(function(comment){
        var shareAnchor = usesShareAnchorIdentity(comment);
        var positional = comment.elementId.startsWith('dom:');
        if (hiddenIds.has(comment.id)) return;
        var historical = historicalNoticeTarget(comment, page);
        if (historical) {
          targets.push(Object.assign(historical, { commentId:comment.id }));
          return;
        }
        comment = recordedCommentReplay(comment, comment.interactionSteps).comment;
        var collection = comment.position?.collectionAnchor;
        if (!collection && !shareAnchor && !positional && !comment.contentPoint && (!page || !comment.pageId)) {
          if (comment.selector && !comment.contentPoint && !Array.isArray(comment.members)
            && !commentFocusTarget(comment, page)) {
            var fallback = savedCoordinatePayload(comment, originalCommentPoint(comment), page);
            if (fallback) targets.push(Object.assign(fallback, { commentId:comment.id }));
          }
          return;
        }
        var payload = comment.elementId.startsWith('pin-') ? pagePinPayload(comment, page)
          : Array.isArray(comment.members) ? pagePodPayload(comment, page) : null;
        if ((collection || shareAnchor || positional || (comment.contentPoint && !comment.elementId.startsWith('pin-'))) && !payload) {
          var target = commentFocusTarget(comment, page);
          var recovery = !shareReview && observedLegacyRecovery(comment, target);
          if (recovery) observedRecoveries.push(recovery);
          payload = target && targetFrom(target, true, null, null, false, page);
          payload = applySavedCommentGeometry(payload, comment, target);
          var movedPoint = !collection && movedLegacyCommentPoint(comment, target);
          if (payload && movedPoint) payload.position.contentPoint = movedPoint;
          if (!payload && !collection) payload = savedCoordinatePayload(comment, originalCommentPoint(comment), page);
          if (payload && (shareAnchor || collection)) payload.elementId = comment.elementId;
          if (payload && (collection || positional || comment.contentPoint)) payload.commentId = comment.id;
        }
        if (payload) targets.push(payload);
      });
    }
    window.parent.postMessage({
      type: 'od:comment-targets', targets:targets.concat(window.__odNestedCommentTargets?.() ?? []), pageId:commentPageId(page),
      hiddenCommentIds:hidden?.concat(window.__odNestedHiddenCommentIds?.() ?? []), observedRecoveries:observedRecoveries.length ? observedRecoveries : undefined
    }, '*');
  }
  function schedulePostTargets(onNextFrame){
    var urgent = onNextFrame === true;
    if (!active() || (postTargetsPending && (!urgent || postTargetsTimer === null))) return;
    postTargetsPending = true;
    if (postTargetsTimer !== null) window.clearTimeout(postTargetsTimer);
    function queueFrame(){
      postTargetsTimer = null;
      window.requestAnimationFrame(function(){
        postTargetsPending = false;
        postTargets();
      });
    }
    if (urgent) queueFrame();
    else postTargetsTimer = window.setTimeout(queueFrame, 120);
  }
  function relativePoint(ev){
    return { x: Math.round(ev.clientX), y: Math.round(ev.clientY) };
  }
  function postStroke(type){
    window.parent.postMessage({ type: type, points: stroke.slice() }, '*');
  }
  // Coalesce live stroke updates to one post per frame. The stroke array still
  // grows synchronously on every pointermove, but the host (which re-renders
  // the comment overlay on each od:pod-stroke) only sees ~60 updates/sec
  // instead of one per raw pointer event.
  function schedulePostStroke(){
    if (strokeFrame !== null) return;
    strokeFrame = requestAnimationFrame(function(){
      strokeFrame = null;
      postStroke('od:pod-stroke');
    });
  }
  function canUseDomFallback(){
    return commentEnabled && !inspectEnabled;
  }
  function eventCandidateElements(event){
    var items = [];
    function push(node){
      if (!node || node.nodeType !== 1) return;
      if (items.indexOf(node) >= 0) return;
      items.push(node);
    }
    try {
      if (event && typeof event.composedPath === 'function') {
        var path = event.composedPath();
        for (var i = 0; i < path.length; i++) push(path[i]);
      }
    } catch (_) {}
    push(event && event.target);
    try {
      if (
        event &&
        typeof event.clientX === 'number' &&
        typeof event.clientY === 'number' &&
        document.elementsFromPoint
      ) {
        var stack = document.elementsFromPoint(event.clientX, event.clientY);
        for (var s = 0; s < stack.length; s++) push(stack[s]);
      } else if (
        event &&
        typeof event.clientX === 'number' &&
        typeof event.clientY === 'number' &&
        document.elementFromPoint
      ) {
        push(document.elementFromPoint(event.clientX, event.clientY));
      }
    } catch (_) {}
    return items;
  }
  function closestTarget(event){
    if (event.target && event.target.closest && event.target.closest('.od-scrollbar-layer')) return null;
    var candidates = eventCandidateElements(event);
    var allowDomFallback = mode === 'picker' && canUseDomFallback();
    var annotatedFallback = null;
    for (var i = 0; i < candidates.length; i++) {
      var clicked = candidates[i];
      var el = clicked;
      while (el && el !== document.documentElement) {
        if (allowDomFallback && meaningfulDomFallbackTarget(el)) {
          return { target: el, clicked: clicked };
        }
        if (el.getAttribute && (el.hasAttribute('data-od-id') || el.hasAttribute('data-screen-label'))) {
          var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
          if (allowDomFallback && generatedRootAnnotation(el, id)) {
            el = el.parentElement;
            continue;
          }
          if (allowDomFallback && !annotatedFallback) annotatedFallback = { target: el, clicked: clicked };
          if (allowDomFallback) break;
          return { target: el, clicked: clicked };
        }
        el = el.parentElement;
      }
    }
    return annotatedFallback;
  }
  function applyOverride(elementId, selector, prop, value){
    if (!elementId || !prop) return;
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_PROPS, prop)) return;
    var safeSelector = safeSelectorFor(elementId, selector);
    if (!safeSelector) return;
    var v = (value == null) ? '' : String(value).trim();
    if (v && UNSAFE_VALUE.test(v)) return;
    var entry = overrides[elementId];
    if (!entry) {
      entry = { selector: safeSelector, props: Object.create(null) };
      overrides[elementId] = entry;
    } else {
      entry.selector = safeSelector;
    }
    if (!v) delete entry.props[prop];
    else entry.props[prop] = v;
    if (Object.keys(entry.props).length === 0) delete overrides[elementId];
    rebuildStyleSheet();
    postOverrides();
  }
  function resetOverrides(elementId){
    if (elementId) delete overrides[elementId];
    else overrides = Object.create(null);
    rebuildStyleSheet();
    postOverrides();
  }
  // Reapply the bounded UI state captured from the URL-loaded twin before
  // Manual Edit became active. data-od-* stays owned by this srcDoc's bridges.
  function runtimeStateAttributeAllowed(name){
    return name === 'class' ||
      name === 'style' ||
      name === 'hidden' ||
      name === 'open' ||
      name.indexOf('aria-') === 0 ||
      (name.indexOf('data-') === 0 && name.indexOf('data-od-') !== 0);
  }
  function applyRuntimeStateAttributes(el, attrs){
    if (!el || !attrs || typeof attrs !== 'object') return;
    var current = Array.prototype.slice.call(el.attributes || []);
    for (var i = 0; i < current.length; i++) {
      var currentName = current[i] && current[i].name;
      if (
        currentName &&
        runtimeStateAttributeAllowed(currentName) &&
        !Object.prototype.hasOwnProperty.call(attrs, currentName)
      ) {
        try { el.removeAttribute(currentName); } catch (_) {}
      }
    }
    var names = Object.keys(attrs).slice(0, 64);
    for (var a = 0; a < names.length; a++) {
      var name = names[a];
      var value = attrs[name];
      if (!runtimeStateAttributeAllowed(name) || typeof value !== 'string' || value.length > 20000) continue;
      try { el.setAttribute(name, value); } catch (_) {}
    }
  }
  function runtimeStateElementAtPath(path){
    if (!Array.isArray(path) || path.length > 64) return null;
    var node = document.body;
    for (var i = 0; node && i < path.length; i++) {
      var index = Number(path[i]);
      if (!Number.isInteger(index) || index < 0 || index > 100000) return null;
      node = node.children && node.children[index];
    }
    return node || null;
  }
  function runtimeStateElement(entry){
    var el = null;
    if (entry && typeof entry.id === 'string' && entry.id.length <= 4096) {
      try { el = document.getElementById(entry.id); } catch (_) { el = null; }
    }
    if (!el && entry && typeof entry.odId === 'string' && entry.odId.length <= 4096) {
      try { el = document.querySelector('[data-od-id="' + esc(entry.odId) + '"]'); } catch (_) { el = null; }
    }
    if (!el) el = runtimeStateElementAtPath(entry && entry.path);
    if (!el || String(el.tagName || '').toLowerCase() !== String(entry && entry.tag || '').toLowerCase()) return null;
    return el;
  }
  function restoreRuntimeState(state){
    if (
      !state ||
      state.version !== 1 ||
      !Array.isArray(state.entries) ||
      state.entries.length > 3500
    ) return;
    if (Array.isArray(state.roots) && state.roots.length <= 64) {
      var rootHtmlLength = 0;
      for (var r = 0; r < state.roots.length; r++) {
        var root = state.roots[r];
        if (!root || typeof root !== 'object' || typeof root.html !== 'string') continue;
        rootHtmlLength += root.html.length;
        if (rootHtmlLength > 2097152) break;
        var currentRoot = runtimeStateElement(root);
        if (!currentRoot) continue;
        // Preserve the root node itself: application closures and delegated
        // listeners frequently retain #app/#root by identity.
        currentRoot.innerHTML = root.html;
      }
    }
    applyRuntimeStateAttributes(document.documentElement, state.htmlAttrs);
    applyRuntimeStateAttributes(document.body, state.bodyAttrs);
    for (var i = 0; i < state.entries.length; i++) {
      var entry = state.entries[i];
      if (!entry || typeof entry !== 'object') continue;
      var el = runtimeStateElement(entry);
      if (!el) continue;
      applyRuntimeStateAttributes(el, entry.attrs);
      var tag = String(el.tagName || '').toLowerCase();
      if (
        (tag === 'input' || tag === 'textarea' || tag === 'select') &&
        typeof entry.value === 'string' &&
        entry.value.length <= 100000
      ) {
        try { el.value = entry.value; } catch (_) {}
      }
      if (tag === 'input' && typeof entry.checked === 'boolean') {
        try { el.checked = entry.checked; } catch (_) {}
      }
      if (tag === 'select' && Number.isInteger(entry.selectedIndex)) {
        try { el.selectedIndex = entry.selectedIndex; } catch (_) {}
      }
      if (Number.isFinite(entry.scrollLeft)) {
        try { el.scrollLeft = entry.scrollLeft; } catch (_) {}
      }
      if (Number.isFinite(entry.scrollTop)) {
        try { el.scrollTop = entry.scrollTop; } catch (_) {}
      }
    }
    if (typeof state.hash === 'string' && state.hash.length <= 4096 && state.hash !== window.location.hash) {
      try { window.history.replaceState(null, '', state.hash || 'about:srcdoc'); } catch (_) {}
    }
    if (active()) setTimeout(postTargets, 0);
  }
  var runtimeStateRestoreSequence = 0;
  function cancelScheduledRuntimeStateRestore(){
    runtimeStateRestoreSequence += 1;
  }
  // Retried restores help state survive an asynchronous artifact boot, but
  // after the user interacts the live document is authoritative. Invalidate
  // the pending handoff before its rAF/timeout callbacks can replay stale state.
  document.addEventListener('pointerdown', cancelScheduledRuntimeStateRestore, true);
  document.addEventListener('click', cancelScheduledRuntimeStateRestore, true);
  document.addEventListener('keydown', cancelScheduledRuntimeStateRestore, true);
  document.addEventListener('input', cancelScheduledRuntimeStateRestore, true);
  document.addEventListener('change', cancelScheduledRuntimeStateRestore, true);
  document.addEventListener('scroll', cancelScheduledRuntimeStateRestore, true);
  function scheduleRuntimeStateRestore(state){
    runtimeStateRestoreSequence += 1;
    var sequence = runtimeStateRestoreSequence;
    function restoreIfCurrent(){
      if (sequence !== runtimeStateRestoreSequence) return;
      restoreRuntimeState(state);
    }
    restoreIfCurrent();
    window.requestAnimationFrame(function(){
      restoreIfCurrent();
      window.setTimeout(restoreIfCurrent, 80);
    });
  }
  window.addEventListener('message', function(ev){
    var data = ev && ev.data;
    if (!data || !data.type) return;
    if (data.type === 'od:comment-pin-layer' && ev.source === window.parent && !shareReview) {
      if (data.pinSession !== pinSession) return;
      var markers = commentEnabled && Array.isArray(data.markers) ? data.markers : [];
      markers = window.__odRouteNestedCommentPins?.(markers) ?? markers;
      var page = activeCommentPage();
      var nextContainers = new Set();
      pinLayer.update(markers.map(function(marker){
        if (marker.nestedPin) return marker;
        if (marker.point?.containerSelector) {
          nextContainers.add(marker.point.containerSelector);
          return marker;
        }
        if (marker.point?.documentPoint) return marker;
        if (marker.pageId && marker.pageId !== commentPageId(page)) return marker;
        var target = null;
        if (marker.pagePoint) target = page;
        else if (marker.selector) target = commentPinTarget(marker, page);
        var offset = { x:marker.mx, y:marker.my };
        var point = restoreCommentContentPoint(target, marker.point, offset, marker.pagePoint,
          marker.documentPoint || { x:marker.x, y:marker.y });
        if (point?.containerSelector) nextContainers.add(point.containerSelector);
        return point === marker.point ? marker : Object.assign({}, marker, { point:point });
      }), data.scale, data.projectionRequest);
      if (nextContainers.size !== pinContentContainers.size
        || Array.from(nextContainers).some(function(selector){ return !pinContentContainers.has(selector); })) {
        pinContentContainers = nextContainers;
        postCommentContentOrigins();
      }
      return;
    }
    if (data.type === 'od:comment-watch-anchors' && ev.source === window.parent) {
      watchedComments = Array.isArray(data.comments) ? data.comments : [];
      if (window.__odNestedCommentTargets) watchedComments = watchedComments.filter(comment => !comment.elementId?.startsWith('nested-frame:'));
      watchedCommentsById = new Map(watchedComments.map(function(comment){ return [comment.id, comment]; }));
      for (var id of legacyCommentFlowAnchors.keys()) {
        if (!watchedCommentsById.has(id)) legacyCommentFlowAnchors.delete(id);
      }
      draftContentContainer = typeof data.draftContentContainer === 'string' ? data.draftContentContainer : '';
      trackCommentMotion();
      scheduleCommentVisibility();
      schedulePostTargets();
      return;
    }
    if (data.type === 'od:comment-focus' && ev.source === window.parent) {
      if (data.elementId?.startsWith('nested-frame:') && document.querySelector('[data-od-nested-preview-tools]')) return;
      focusSavedComment(data);
      return;
    }
    if (data.type === 'od:comment-focus-cancel' && ev.source === window.parent) {
      if (data.requestId === latestCommentFocusId) {
        commentFocusRequest += 1;
        if (data.requestId !== completedCommentFocusId) clearCommentReveal();
      }
      return;
    }
    if (data.type === 'od:preview-runtime-state-restore') {
      scheduleRuntimeStateRestore(data.state);
      return;
    }
    if (data.type === 'od:preview-scroll-capture') {
      postPreviewScroll(data.requestId);
      return;
    }
    if (data.type === 'od:comment-mode') {
      commentEnabled = !!data.enabled;
      lastCommentOrigins = undefined;
      mode = data.mode === 'pod' ? 'pod' : 'picker';
      if (typeof data.altHint === 'string' && data.altHint.length <= 200) commentAltHint = data.altHint;
      document.documentElement.toggleAttribute('data-od-comment-mode', commentEnabled);
      document.documentElement.setAttribute('data-od-comment-mode-kind', mode);
      commentPointer.setEnabled(commentPickerActive(), commentAltHint);
      if (shareReview && commentEnabled) postPreviewScroll();
      if (commentEnabled) trackCommentMotion();
      else {
        lastShareCommentPoints = undefined;
        clearCommentReveal();
        commentAnimations.clear();
        if (commentMotionFrame !== null) window.cancelAnimationFrame(commentMotionFrame);
        commentMotionFrame = null;
        pinLayer.update([], 1);
      }
      if (active()) setTimeout(postTargets, 0);
      else {
        commentFocusRequest += 1;
        hoveredId = null;
        activeCommentElementId = null;
        activeCommentSelector = null;
      }
      if (!commentEnabled || mode !== 'pod') {
        drawing = false;
        stroke = [];
        try { window.parent.postMessage({ type: 'od:pod-clear' }, '*'); } catch (_) {}
      }
      return;
    }
    if (data.type === 'od:comment-modifiers' && ev.source === window.parent && commentPickerActive()) {
      commentPointer.setAlt(data.altKey === true);
      return;
    }
    if (data.type === 'od:preview-scroll-restore') {
      var frame = document.scrollingElement || document.documentElement;
      var el = previewScrollElement();
      if (frame) frame.scrollTo(Number(data.frameLeft || 0), Number(data.frameTop || 0));
      if (el) el.scrollTo(Number(data.canvasLeft || 0), Number(data.canvasTop || 0));
      setTimeout(postPreviewScroll, 0);
      return;
    }
    if (data.type === 'od:comment-active-target') {
      if (revealedHoverCommentId
        ? data.commentId !== revealedHoverCommentId
        : revealedCommentElementId && data.elementId !== revealedCommentElementId) clearCommentReveal();
      activeCommentElementId = data.elementId ? String(data.elementId) : null;
      activeCommentSelector = data.selector ? String(data.selector) : null;
      activeSavedCommentId = typeof data.commentId === 'string' ? data.commentId : null;
      schedulePostActiveCommentTarget();
      return;
    }
    if (data.type === 'od:preview-scroll-by') {
      previewScrollBy(data.left, data.top);
      return;
    }

    if (data.type === 'od:inspect-mode') {
      inspectEnabled = !!data.enabled;
      document.documentElement.toggleAttribute('data-od-inspect-mode', inspectEnabled);
      commentPointer.setEnabled(commentPickerActive(), commentAltHint);
      if (active()) setTimeout(postTargets, 0);
      else hoveredId = null;
      return;
    }
    if (data.type === 'od:inspect-set') {
      applyOverride(data.elementId, data.selector, data.prop, data.value);
      return;
    }
    if (data.type === 'od:inspect-reset') {
      resetOverrides(data.elementId);
      return;
    }
    if (data.type === 'od:inspect-extract') {
      postOverrides();
      return;
    }
    if (data.type === 'od:inspect-replay') {
      // Replace the in-memory map with the host's authoritative set so
      // unsaved edits survive a srcdoc rebuild (toggling inspect off/on,
      // switching to comment, any other reload reloads the iframe from
      // previewSource without the unsaved style block). Re-validate every
      // entry: a parent able to postMessage to this bridge is otherwise
      // trusted, but applying its payload through the same allow-list /
      // value sanitizer keeps the override sheet under the bridge's own
      // contract instead of whatever the parent sent.
      var raw = (data && typeof data.overrides === 'object' && data.overrides) ? data.overrides : {};
      overrides = Object.create(null);
      var ids = Object.keys(raw);
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        var entry = raw[id];
        if (!entry || typeof entry.props !== 'object' || !entry.props) continue;
        var safeSelector = safeSelectorFor(id, entry.selector);
        if (!safeSelector) continue;
        var clean = Object.create(null);
        var pkeys = Object.keys(entry.props);
        for (var p = 0; p < pkeys.length; p++) {
          var name = String(pkeys[p]).toLowerCase();
          if (!Object.prototype.hasOwnProperty.call(ALLOWED_PROPS, name)) continue;
          var rawValue = entry.props[pkeys[p]];
          if (rawValue == null) continue;
          var v = String(rawValue).trim();
          if (!v || UNSAFE_VALUE.test(v)) continue;
          clean[name] = v;
        }
        if (Object.keys(clean).length) overrides[id] = { selector: safeSelector, props: clean };
      }
      rebuildStyleSheet();
      postOverrides();
      return;
    }
  });
  function commentPickerActive(){ return commentEnabled && mode === 'picker' && !inspectEnabled; }
  function disabledCommentButton(node){
    return node?.closest?.('button:disabled');
  }
  function clearPickerHover(){
    if (hoveredId === null) return;
    hoveredId = null;
    window.parent.postMessage({ type: 'od:comment-leave' }, '*');
  }
  function postPickerHover(ev, control){
    if (!control && ev && commentPickerActive()) control = disabledCommentButton(ev.target);
    var result = ev && (control ? { target:control } : closestTarget(ev));
    if (!result) { clearPickerHover(); return; }
    var payload = targetFrom(result.target, commentPickerActive());
    if (!payload) { clearPickerHover(); return; }
    if (payload.elementId === hoveredId) return;
    hoveredId = payload.elementId;
    window.parent.postMessage(Object.assign({}, payload, { type: 'od:comment-hover' }), '*');
  }
  var commentPointer = (${COMMENT_POINTER_FACTORY})(document, function(ev, control){
    if (commentPickerActive()) postPickerHover(ev, control);
    else if (!ev) clearPickerHover();
  });
  document.addEventListener('mouseover', function(ev){
    if (inspectEnabled) postPickerHover(ev);
  }, true);
  document.addEventListener('mouseout', function(ev){
    if (!inspectEnabled) return;
    var result = closestTarget(ev);
    if (!result) return;
    var next = ev.relatedTarget;
    while (next && next !== document.documentElement) {
      if (next === result.target) return;
      next = next.parentElement;
    }
    clearPickerHover();
  }, true);
  function preventCommentControlAction(ev){
    if (!commentPickerActive() || !ev.altKey || ev.button !== 0 || !commentPointer.controlAt(ev.target)) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }
  document.addEventListener('pointerdown', preventCommentControlAction, true);
  document.addEventListener('pointerup', preventCommentControlAction, true);
  function markCommentFocusGesture(ev){
    if (!ev.isTrusted || (ev.type === 'keydown' && ev.key !== 'Tab')) return;
    var gesture = ev.type === 'keydown' ? document : ev.target;
    commentFocusGesture = gesture;
    window.setTimeout(function(){ if (commentFocusGesture === gesture) commentFocusGesture = null; }, 0);
  }
  document.addEventListener('pointerdown', markCommentFocusGesture, true);
  document.addEventListener('keydown', markCommentFocusGesture, true);
  document.addEventListener('focus', function(ev){
    var gesture = commentFocusGesture;
    if (!gesture || inspectEnabled || replayingCommentControl) return;
    var hit = gesture === document || ev.target === gesture || ev.target?.contains(gesture)
      || gesture.closest?.('label')?.control === ev.target;
    if (hit) {
      commentFocusGesture = null;
      interactionRecorder.observe(ev);
    }
  }, true);
  var observedPress = null;
  for (var eventName of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'contextmenu', 'keydown', 'pointerdown']) {
    document.addEventListener(eventName, function(ev){
      if (inspectEnabled || replayingCommentControl || !ev.isTrusted
        || (ev.altKey && ev.type !== 'keydown') || ev.target?.closest?.('[data-od-comment-pin-layer], .od-scrollbar-layer')) return;
      if (ev.type === 'pointerdown' && ev.button === 0) {
        observedPress = { id:ev.pointerId, x:ev.clientX, y:ev.clientY };
      }
      interactionRecorder.observe(ev);
    }, true);
  }
  function finishObservedPress(ev){
    if (!ev.isTrusted || !observedPress || ev.pointerId !== observedPress.id) return;
    var moved = ev.type === 'pointermove';
    if (moved && Math.hypot(ev.clientX - observedPress.x, ev.clientY - observedPress.y) <= 7) return;
    observedPress = null;
    interactionRecorder.endPress(moved || ev.type === 'pointercancel');
  }
  for (var eventName of ['pointermove', 'pointerup', 'pointercancel']) {
    document.addEventListener(eventName, finishObservedPress, true);
  }
  // Native disabled buttons receive pointer gestures even when the browser suppresses click.
  var disabledCommentPress = null;
  var pickedDisabledButton = null;
  document.addEventListener('pointerdown', function(ev){
    if (!ev.isTrusted || !ev.isPrimary || ev.button !== 0) return;
    pickedDisabledButton = null;
    var button = commentPickerActive() && !ev.shiftKey && disabledCommentButton(ev.target);
    disabledCommentPress = button ? { button:button, pointerId:ev.pointerId, x:ev.clientX, y:ev.clientY } : null;
  }, true);
  function finishDisabledCommentPress(ev){
    var press = disabledCommentPress;
    if (!ev.isTrusted || !press || ev.pointerId !== press.pointerId) return;
    var withinClickDistance = Math.hypot(ev.clientX - press.x, ev.clientY - press.y) <= 7;
    if (ev.type === 'pointermove' && withinClickDistance) return;
    disabledCommentPress = null;
    if (ev.type !== 'pointerup' || ev.button !== 0 || !withinClickDistance || !commentPickerActive() || ev.shiftKey) return;
    var hit = document.elementFromPoint(ev.clientX, ev.clientY);
    if (disabledCommentButton(hit) !== press.button) return;
    pickedDisabledButton = press.button;
    commentFocusRequest += 1;
    postSelectedTarget(press.button, hit, ev, true);
  }
  for (var eventName of ['pointermove', 'pointerup', 'pointercancel']) {
    document.addEventListener(eventName, finishDisabledCommentPress, true);
  }
  for (var eventName of ['dragstart', 'drop', 'dragend']) {
    document.addEventListener(eventName, function(ev){
      if (!inspectEnabled && !replayingCommentControl) interactionRecorder.observeDrag(ev);
    }, true);
  }
  // A preview can switch views in its own document capture listener.
  // Take the navigation baseline at window capture, before that listener runs.
  function observeNavigationClick(ev){
    if (inspectEnabled || replayingCommentControl || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey
      || ev.button !== 0 || !ev.target?.closest?.('nav, [role="navigation"]')) return;
    if (!commentPickerActive() || commentPointer.controlAt(ev.target) || interactionRecorder.specializedControl(ev.target)) {
      interactionRecorder.observe(ev);
    }
  }
  window.addEventListener('click', observeNavigationClick, true);
  function postSelectedTarget(target, clicked, ev, commentPickerClick){
    ev.preventDefault();
    if (commentPickerClick) ev.stopImmediatePropagation();
    else ev.stopPropagation();
    var clickPoint = commentPickerClick ? { x:ev.clientX, y:ev.clientY } : null;
    var payload = targetFrom(target, commentPickerClick, clicked, clickPoint);
    if (!payload) return;
    activeCommentElementId = payload.elementId || activeCommentElementId;
    activeCommentSelector = payload.selector || activeCommentSelector;
    window.parent.postMessage(payload, '*');
  }
  document.addEventListener('click', function(ev){
    var commentPickerClick = commentPickerActive();
    if (!inspectEnabled && !commentPickerClick) {
      if (!commentEnabled) {
        commentCollections.observeClick(ev);
        interactionRecorder?.observe(ev);
      }
      return;
    }
    if (ev.target?.closest?.('[data-od-comment-pin-layer]')) return;
    if (replayingCommentControl?.contains(ev.target)) return;
    if (ev.target && ev.target.closest && ev.target.closest('.od-scrollbar-layer')) return;
    var disabled = commentPickerClick && disabledCommentButton(ev.target);
    if (disabled && disabled === pickedDisabledButton && ev.isTrusted && ev.detail > 0) {
      pickedDisabledButton = null;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    var control = commentPickerClick && commentPointer.controlAt(ev.target);
    var observedControl = commentPickerClick && (interactionRecorder?.specializedControl(ev.target)
      || ev.target?.closest?.('.h-pager > li.number'));
    if (commentPickerClick && !ev.altKey && (control || observedControl || ev.shiftKey)) {
      commentCollections.observeClick(ev);
      interactionRecorder?.observe(ev);
      return;
    }
    if (commentPickerClick) commentFocusRequest += 1;
    var page = activeCommentPage();
    var buttonOrControl = disabled || control;
    var result = buttonOrControl ? { target:buttonOrControl, clicked:ev.target } : closestTarget(ev);
    // A generated container around blank space is a coordinate pin.
    var blankArea = commentPickerClick && result
      && !meaningfulDomFallbackTarget(result.target)
      && (/^path-/.test(result.target.getAttribute('data-od-id') || '')
        || (page && !result.target.hasAttribute('data-od-id')));
    if (result && !blankArea) {
      postSelectedTarget(result.target, result.clicked, ev, commentPickerClick);
      return;
    }
    // Free-pin fallback (comment mode only). Lets users drop a comment
    // at a click location even when the artifact has no data-od-id
    // annotations. Skipped for pod mode (drawing) and inspect mode
    // (needs a real selector for live overrides).
    if (!canUseDomFallback() || mode === 'pod') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    // Store viewport coordinates to match regular getBoundingClientRect()
    // element targets; the host overlay renders this position directly.
    var pinX = Math.round(ev.clientX);
    var pinY = Math.round(ev.clientY);
    var pinId = 'pin-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
    var pinSlideIndex = deckSlideIndexForPayload();
    var pinPayload = {
      type: 'od:comment-target',
      // Synthetic selector / label so daemon upsert validation (which
      // requires both to be non-empty) accepts the saved free-pin.
      selector: '[data-od-pin="' + pinId + '"]',
      label: 'pin',
      text: '',
      position: { x: pinX - 12, y: pinY - 12, width: 24, height: 24 },
      hoverPoint: { x: pinX, y: pinY },
      htmlHint: '',
      style: null,
      freePin: true
    };
    if (page) {
      var pagePoint = pagePointFromClick(page, ev.clientX, ev.clientY);
      if (!pagePoint) return;
      pinPayload.position.pageId = commentPageId(page);
      pinPayload.position.pagePoint = pagePoint;
    }
    var pinSteps = ev.target && ev.target.nodeType === 1 ? captureCommentSteps(ev.target) : [];
    if (pinSteps.length) pinPayload.position.interactionSteps = pinSteps;
    pinPayload.position.contentPoint = commentContentPointFromClick(ev.target, pinPayload.hoverPoint);
    pinPayload.elementId = pinId;
    if (typeof pinSlideIndex === 'number') pinPayload.slideIndex = pinSlideIndex;
    window.parent.postMessage(pinPayload, '*');
  }, true);
  // Pod drawing — only active in comment mode with the 'pod' tool.
  document.addEventListener('pointerdown', function(ev){
    if (!commentEnabled || mode !== 'pod' || ev.button !== 0) return;
    if (ev.target?.closest?.('[data-od-comment-pin-layer]')) return;
    if (ev.target && ev.target.closest && ev.target.closest('.od-scrollbar-layer')) return;
    drawing = true;
    stroke = [relativePoint(ev)];
    ev.preventDefault();
    ev.stopPropagation();
    postStroke('od:pod-stroke');
  }, true);
  document.addEventListener('pointermove', function(ev){
    if (!drawing || mode !== 'pod') return;
    var point = relativePoint(ev);
    var last = stroke[stroke.length - 1];
    if (last && Math.hypot(last.x - point.x, last.y - point.y) < 4) return;
    stroke.push(point);
    ev.preventDefault();
    ev.stopPropagation();
    schedulePostStroke();
  }, true);
  function finishStroke(ev){
    if (!drawing || mode !== 'pod') return;
    drawing = false;
    if (strokeFrame !== null) { cancelAnimationFrame(strokeFrame); strokeFrame = null; }
    if (ev) {
      ev.preventDefault();
      ev.stopPropagation();
    }
    postStroke('od:pod-select');
  }
  document.addEventListener('pointerup', finishStroke, true);
  document.addEventListener('pointercancel', finishStroke, true);
  window.addEventListener('resize', function(){
    // The iframe has already reflowed. Paint the pins in this frame and
    // leave the full target scan throttled during a window resize.
    if (commentEnabled) {
      scheduleCommentVisibility();
      pinLayer.position();
      postCommentContentOrigins();
      schedulePostActiveCommentTarget();
    }
    schedulePostTargets();
  });
  document.addEventListener('scroll', function(event){
    if (commentEnabled) pinLayer.position(event.target);
    schedulePostActiveCommentTarget();
    schedulePostTargets();
    schedulePostPreviewScroll();
  }, true);
  document.addEventListener('od:preview-page-change', function(){
    hoveredId = null;
    postTargets();
  });
  document.addEventListener('click', function(ev){
    if (ev.defaultPrevented) return;
    var control = dialogSubmitControl(ev.target);
    var dialog = control?.form?.closest('dialog[open]');
    if (!dialog) return;
    // The preview sandbox blocks form submission. A method="dialog" action
    // only closes its own dialog and can run without enabling form submission.
    ev.preventDefault();
    dialog.close(control.value);
  });
  document.addEventListener('click', function(ev){
    if (ev.target?.closest?.('a[href^="#/"]')) rememberCommentView();
    schedulePostTargets();
  }, true);
  window.addEventListener('hashchange', function(){ window.requestAnimationFrame(rememberCommentView); });
  document.addEventListener('change', schedulePostTargets, true);
  document.addEventListener('toggle', schedulePostTargets, true);
  document.addEventListener('close', schedulePostTargets, true);
  document.addEventListener('toggle', scheduleCommentVisibility, true);
  document.addEventListener('close', scheduleCommentVisibility, true);
  document.addEventListener('animationstart', trackCommentMotion, true);
  document.addEventListener('transitionrun', trackCommentMotion, true);
  document.addEventListener('transitionend', function(ev){
    if (ev.target?.matches?.(commentStateSelector)) schedulePostTargets();
  }, true);
  var mo = new MutationObserver(function(records){
    if (records.some(function(record){
      return (record.type === 'childList' || record.type === 'characterData' || record.attributeName === 'open')
        && record.target.parentElement?.closest('dialog, [role="dialog"], [aria-modal="true"]');
    })) rememberDialogContent();
    if (!active()) return;
    if (commentEnabled && nestedPreview && projectedPins.length) pinLayer.position();
    if (commentEnabled) window.__odScheduleNestedPinPositions?.();
    if (records.some(function(record){
      return ['style', 'class', 'id'].includes(record.attributeName) && !record.target.hasAttribute?.('data-od-comment-pin-layer');
    })) scheduleCommentVisibility();
    if (records.some(function(record){
      return record.type === 'childList'
        || (record.type === 'characterData' && record.target.parentElement?.closest('h1, [role="heading"][aria-level="1"], dialog, [role="dialog"]'))
        || record.attributeName === 'hidden'
        || record.attributeName === 'aria-current'
        || record.attributeName === 'aria-hidden'
        || record.attributeName === 'aria-modal'
        || record.attributeName === 'aria-selected'
        || record.attributeName === 'data-od-page-id'
        || record.attributeName === 'data-od-page-active'
        || record.target.matches?.(commentStateSelector);
    })) {
      scheduleCommentVisibility();
      schedulePostTargets();
    }
  });
  mo.observe(document.documentElement, {
    subtree:true, childList:true, characterData:true, attributes:true,
    attributeFilter:['class', 'style', 'id', 'hidden', 'aria-hidden', 'aria-current', 'aria-modal', 'aria-selected', 'open', 'data-od-page-id', 'data-od-page-active']
  });
  // The active comment marker still has to follow its own element's text and
  // attribute edits, but schedulePostActiveCommentTarget re-posts exactly ONE
  // element (the active comment), so it stays cheap even on animated artifacts —
  // unlike the full allTargets() re-walk above. This is why attributes/
  // characterData live on this targeted observer instead of the main observer.
  var textMo = new MutationObserver(schedulePostActiveCommentTarget);
  textMo.observe(document.documentElement, { subtree: true, characterData: true, attributes: true });
  // Reflect the host-requested initial modes on the documentElement so
  // the cursor/hover styles match what the bridge picks up on click.
  if (commentEnabled) document.documentElement.toggleAttribute('data-od-comment-mode', true);
  if (inspectEnabled) document.documentElement.toggleAttribute('data-od-inspect-mode', true);
  document.documentElement.setAttribute('data-od-comment-mode-kind', mode);
  commentPointer.setEnabled(commentPickerActive(), commentAltHint);
  hydrateOverridesFromDom();
  rememberDialogContent();
  // Acknowledge the hydrated overrides to the host as a preview signal so
  // diagnostic listeners (and tests) can observe that the bridge is in sync
  // with the persisted style sheet. The host no longer treats this message
  // as save input — it parses the artifact source itself — but emitting it
  // keeps the iframe → host channel symmetric across set/reset/extract.
  if (Object.keys(overrides).length) setTimeout(postOverrides, 0);
  setTimeout(requestPreviewScrollRestore, 0);
  setTimeout(requestPreviewScrollRestore, 80);
  setTimeout(requestPreviewScrollRestore, 240);
  window.__odScheduleCommentTargets = schedulePostTargets;
  window.__odPositionCommentPins = pinLayer.position;
  function initializeCommentTargets(){
    if (!active()) rememberCommentView();
    postTargets();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initializeCommentTargets);
  else setTimeout(initializeCommentTargets, 0);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', postPreviewScroll);
  else setTimeout(postPreviewScroll, 0);
})();</script>`;
  const style = `<style data-od-selection-bridge-style>
html[data-od-inspect-mode] body * { cursor: crosshair !important; }
html[data-od-comment-mode][data-od-comment-mode-kind="pod"] body * { cursor: cell !important; }
/* Nested iframes (e.g. shared device frames) consume clicks in their own browsing context.
   While picker modes are on, disable pointer events on outer-document iframes so the
   hit target resolves to an annotated ancestor (card, shell) in this document. */
html[data-od-comment-mode] body iframe:not([data-od-nested-preview-frame]),
html[data-od-inspect-mode] body iframe:not([data-od-nested-preview-frame]) { pointer-events: none !important; }
od-comment-history-notice { z-index: 2147483643; pointer-events: none; }
[data-od-comment-history] { z-index: 2147483643 !important; pointer-events: none !important; }
od-comment-history-notice:not(.h-message) {
  position: fixed; top: 16px; left: 50%; transform: translateX(-50%);
  display: block; box-sizing: border-box; width: max-content; max-width: min(360px, calc(100vw - 32px));
  padding: 10px 14px; border: 1px solid GrayText; border-radius: 8px;
  color: CanvasText; background: Canvas; font: 400 13px/1.45 system-ui, sans-serif;
  overflow-wrap: anywhere;
}
od-comment-history-notice > strong { display: block; margin: 0 0 2px; font: 600 11px/1.4 system-ui, sans-serif; }
</style>`;
  return { script, style };
}

export function sourcePathForElement(el: Element): string {
  const parts: number[] = [];
  let node: Element | null = el;
  while (node && node !== node.ownerDocument.body) {
    const parent: Element | null = node.parentElement;
    if (!parent) break;
    parts.unshift(Array.prototype.indexOf.call(parent.children, node));
    node = parent;
  }
  return parts.length ? `path-${parts.join('-')}` : '';
}

/** Give structural elements the same generated IDs in client and shared previews. */
export function annotatePreviewCommentElements(doc: Document): void {
  // Only target divs that are direct children of semantic containers or body;
  // deeply nested layout divs (e.g. flex/grid wrappers) create noise in the
  // selection bridge without adding meaningful pickable targets.
  const selector = [
    'section', 'article', 'header', 'footer', 'nav', 'main', 'aside',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'button', 'a', '[id]',
    'body > div[class]', 'body > div[id]',
    'section > div[class]', 'section > div[id]',
    'article > div[class]', 'article > div[id]',
    'main > div[class]', 'main > div[id]',
    'header > div[class]', 'header > div[id]',
    'footer > div[class]', 'footer > div[id]',
    'nav > div[class]', 'nav > div[id]',
    'aside > div[class]', 'aside > div[id]',
    '[id] > div[class]', '[id] > div[id]',
  ].join(', ');
  const skipTags = new Set(['script', 'style', 'template', 'noscript', 'iframe', 'object', 'embed']);
  let fallbackIndex = 0;
  doc.body.querySelectorAll(selector).forEach((el) => {
    if (el.hasAttribute('data-od-id') || el.hasAttribute('data-screen-label')) return;
    const tag = el.tagName.toLowerCase();
    if (skipTags.has(tag)) return;
    const path = sourcePathForElement(el);
    el.setAttribute('data-od-id', path || `od-${tag}-${fallbackIndex++}`);
  });
}

export const COMMENT_ELEMENT_ANNOTATOR = `(function(doc) {
  ${sourcePathForElement.toString()}
  (${annotatePreviewCommentElements.toString()})(doc);
})`;
