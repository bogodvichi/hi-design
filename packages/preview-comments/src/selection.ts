const COMMENT_PIN_LAYER_CSS = `
.marker { position:absolute; width:1px; height:1px; pointer-events:none; }
.marker[hidden], img[hidden] { display:none; }
.pin {
  appearance:none; position:absolute; left:0; top:0; display:grid; place-items:center;
  box-sizing:border-box; width:36px; height:36px; margin:0; padding:0; overflow:hidden;
  border:3px solid #fff; border-radius:50%; background:#8a65d1; color:#fff;
  font:650 13px/1 system-ui,sans-serif; cursor:pointer; pointer-events:auto;
  box-shadow:0 10px 22px rgba(33,24,18,.22);
  transform:translate(-50%,-50%) scale(var(--inverse-scale,1));
}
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
        emit('click', marker.id, nodes.get(marker.id)?.marker.point);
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
    image.onerror = function(){ image.hidden = true; };
    pin.append(text, image);
    node.appendChild(pin);
    return { marker:marker, node:node, pin:pin, text:text, image:image, avatar:'' };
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
      entry.pin.style.backgroundColor = marker.color;
      entry.text.textContent = marker.initial;
      if (entry.avatar !== marker.avatar) {
        entry.avatar = marker.avatar;
        entry.image.hidden = true;
        if (marker.avatar) entry.image.src = marker.avatar;
        else entry.image.removeAttribute('src');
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
export const COMMENT_POINTER_FACTORY = `function(doc, onHover){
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
      action = controlAt(node);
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
  options: { initialCommentMode?: boolean; initialInspectMode?: boolean; shareReview?: boolean } = {},
): { script: string; style: string } {
  const initialComment = options.initialCommentMode ? 'true' : 'false';
  const initialInspect = options.initialInspectMode ? 'true' : 'false';
  const script = `<script data-od-selection-bridge>(function(){
  var commentEnabled = ${initialComment};
  var inspectEnabled = ${initialInspect};
  var shareReview = ${Boolean(options.shareReview)};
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
  var commentStateSelector = '[role="tabpanel"], dialog, [role="dialog"], [aria-modal="true"], details, [popover], .tab-pane, .modal';
  var commentControlSelector = '[role="tab"], [aria-controls], [popovertarget], [data-target], [data-bs-target], [data-tab], [data-dialog], [data-dismiss], [data-bs-dismiss], [commandfor], details > summary';
  function queryCommentElement(selector){
    if (typeof selector !== 'string' || !selector || selector.length > 1024) return null;
    try { return document.querySelector(selector); } catch (_) { return null; }
  }
  function commentStateKind(el){
    if (el.matches('[role="tabpanel"], .tab-pane')) return 'tab';
    if (el.matches('dialog, [role="dialog"], [aria-modal="true"], .modal')) return 'dialog';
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
  function unmountedCommentTabControl(step, page){
    // A mounted tab can still identify its panel while the framework has unmounted it.
    var control = queryCommentElement(step.trigger);
    var panelId = control?.getAttribute('aria-controls')?.trim();
    if (!panelId || step.selector !== '#' + esc(panelId) || !control.matches('[role="tab"]')) return null;
    return (!page || page.contains(control)) && safeCommentControl(control) ? control : null;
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
    return dialog && (changingDialogs.has(dialog)
      || (dialog.hasAttribute('aria-labelledby') && initialDialogContent.get(dialog) === ''))
      && !comment.interactionSteps?.some(function(step){ return step.kind === 'dialog' && step.contentKey; })
      && !findDialogImageCard(target, savedDialogImageHint(comment, target));
  }
  var replayingDialogButton = null;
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
    replayingDialogButton = buttons[0];
    try { replayingDialogButton.click(); } finally { replayingDialogButton = null; }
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
    return commentViewTitleKey(commentViewHeading(main));
  }
  var commentViewControls = 'button[data-action="section"][data-section], button[data-action="category"][data-category]';
  var knownCommentViewTriggers = new Map();
  var knownCommentViewHashes = new Map();
  function validCommentRouteHash(hash){
    return typeof hash === 'string' && hash.length <= 1024 && (hash === '' || hash.startsWith('#/')) && !/\\s/.test(hash);
  }
  function currentCommentViewHash(){
    var hash = window.location.hash;
    if (hash && validCommentRouteHash(hash)) return hash;
    if (knownCommentViewHashes.size || document.querySelector('a[href^="#/"]')) return '';
  }
  function rememberCommentView(){
    var key = commentViewKey(document.querySelector('main, [role="main"]'));
    if (!key) return;
    // Legacy anchors have a view key but no route. Keep its first observed hash
    // so an asynchronous render cannot associate the old view with the new hash.
    if (!knownCommentViewHashes.has(key)) {
      var hash = currentCommentViewHash();
      if (hash !== undefined) knownCommentViewHashes.set(key, hash);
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
  function commentViewOpener(step){
    var control = queryCommentElement(step.trigger || knownCommentViewTriggers.get(step.contentKey));
    if (control?.matches(commentViewControls) && safeCommentControl(control)) return control;
    var matches = Array.from(document.querySelectorAll(commentViewControls)).filter(function(button){
      var name = (button.querySelector('span')?.textContent || button.textContent || '').trim();
      return safeCommentControl(button) && commentViewTitleKey(name) === step.contentKey;
    });
    return matches.length === 1 ? matches[0] : null;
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
  function commentInteractionSteps(el){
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
        var routeHash = currentCommentViewHash();
        if (!hasDialog || viewTrigger || routeHash !== undefined) {
          steps.unshift({ kind:'view', selector:viewSelector, contentKey:viewKey, trigger:viewTrigger, routeHash:routeHash });
        }
      }
    }
    return steps.slice(0, 8);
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
    if (step.kind === 'view') return el && step.contentKey && commentViewKey(el) === step.contentKey;
    return el && commentStateKind(el) === step.kind && commentStateVisible(el, step.kind)
      && (step.kind !== 'dialog' || !dialogAwaitingContent(el))
      && (!step.contentKey || dialogContentKey(el) === step.contentKey);
  }
  function activeCommentModal(){
    return Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"]')).filter(function(dialog){
      return (dialog.getAttribute('aria-modal') === 'true' || dialog.matches(':modal'))
        && commentStateVisible(dialog, 'dialog');
    }).at(-1);
  }
  function commentIdentityAttributes(hint){
    return Array.from(hint.matchAll(/\\s(id|aria-label|data-id|data-category|data-section|data-key)="([^"&]+)"/g));
  }
  function positionalAnchorMismatch(comment, target){
    if (!comment.htmlHint) return false;
    if (!target) return true;
    var savedTag = /^<([a-z][a-z0-9-]*)/i.exec(comment.htmlHint)?.[1];
    if (savedTag && savedTag.toLowerCase() !== target.localName) return true;
    for (var attribute of commentIdentityAttributes(comment.htmlHint)) {
      if (target.getAttribute(attribute[1]) !== attribute[2]) return true;
    }
    if (!comment.interactionSteps?.length && comment.text && target.matches('main, [role="main"]') && commentHasNavigation()) {
      var heading = commentViewHeading(target);
      return Boolean(heading && !comment.text.includes(heading));
    }
    return false;
  }
  function findMovedCommentTarget(comment, page){
    var hint = typeof comment.htmlHint === 'string' ? comment.htmlHint : '';
    var tag = /^<([a-z][a-z0-9-]*)/i.exec(hint)?.[1];
    if (!tag) return null;
    var attribute = commentIdentityAttributes(hint)[0];
    var text = typeof comment.text === 'string' ? comment.text.trim() : '';
    if (!attribute && !text) return null;
    var selector = tag + (attribute ? '[' + attribute[1] + '="' + esc(attribute[2]) + '"]' : '');
    var steps = Array.isArray(comment.interactionSteps) ? comment.interactionSteps : [];
    var layers = steps.filter(function(step){ return step && step.kind !== 'view'; })
      .map(function(step){ return queryCommentElement(step.selector); });
    var match = null;
    for (var candidate of document.querySelectorAll(selector)) {
      if (candidate.closest(commentPageSelector) !== (page || null)
        || positionalAnchorMismatch(comment, candidate)
        || layers.some(function(layer){ return !layer?.contains(candidate); })) continue;
      var dialog = candidate.closest('dialog, [role="dialog"], [aria-modal="true"], [popover]');
      if (dialog && !layers.includes(dialog)) continue;
      if (!attribute && (candidate.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160) !== text) continue;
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
    if (!point || !target || !saved || comment.elementId.startsWith('pin-')
      || ![saved.mx, saved.my, saved.width, saved.height].every(Number.isFinite)
      || saved.width <= 0 || saved.height <= 0) return point;
    var rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height) return point;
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
  var revealedCommentElementId = null;
  var undoCommentReveal = [];
  function clearCommentReveal(){
    revealedCommentElementId = null;
    undoCommentReveal.splice(0).reverse().forEach(function(restore){ restore(); });
  }
  function revealHiddenCommentElement(target, elementId){
    var ancestors = [];
    for (var el = target; el; el = el.parentElement) ancestors.unshift(el);
    function override(el, property, value){
      var previous = el.style.getPropertyValue(property);
      var priority = el.style.getPropertyPriority(property);
      el.style.setProperty(property, value, 'important');
      undoCommentReveal.push(function(){
        if (el.style.getPropertyValue(property) === value && el.style.getPropertyPriority(property) === 'important') {
          el.style.setProperty(property, previous, priority);
        }
      });
    }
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
      if (style.display === 'none') override(el, 'display', 'revert');
      if (style.visibility === 'hidden' || style.visibility === 'collapse') override(el, 'visibility', 'visible');
      if (Number(style.opacity) === 0) override(el, 'opacity', '1');
      if (style.contentVisibility === 'hidden') override(el, 'content-visibility', 'visible');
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
    var request = ++commentFocusRequest;
    clearCommentReveal();
    var steps = Array.isArray(data.interactionSteps) ? data.interactionSteps.slice(0, 8) : [];
    var pageId = typeof data.pageId === 'string' && commentPageIdPattern.test(data.pageId)
      ? data.pageId : legacyCommentPageId(data);
    var page = activeCommentPage();
    var target = null;
    if (pageId && (commentPageId(page) !== pageId || pendingCommentPageNavigation)) {
      page = await navigateToCommentPage(pageId, request);
      if (request !== commentFocusRequest) return;
      if (!page) { finish(null); return; }
    }
    target = commentFocusTarget(data, page);
    if (legacyCommentBackdrop(data) && !legacyCommentBackdropMatches(data, target)) {
      finish(null, false, true);
      return;
    }
    rememberDialogContent();
    var savedDialogStep = steps.find(function(step){ return step?.kind === 'dialog' && step.contentKey; });
    var hasSavedView = steps.some(function(step){ return step?.kind === 'view'; });
    var legacyDialogOnHashRoute = savedDialogStep && !hasSavedView && currentCommentViewHash()?.startsWith('#/');
    var imageHint = target && savedDialogImageHint(data, target);
    var dialog = imageHint && target.closest('dialog');
    if (dialog && !pageId && (!dialog.open || !matchesDialogImageHint(target, imageHint))
      && !(savedDialogStep && (hasSavedView || legacyDialogOnHashRoute || commentDialogOpener(savedDialogStep, page, null)))) {
      if (!restoreDialogImage(dialog, target, imageHint, savedDialogStep)) { finish(null, false, true); return; }
    }
    if (unidentifiedDialogAnchor(data, target)) { finish(null, false, true); return; }
    var freePin = typeof data.elementId === 'string' && data.elementId.indexOf('pin-') === 0;
    if (shareReview && !data.contentPoint && !pageId && !page && (!target || freePin || String(data.elementId || '').startsWith('file-comment-'))
      && !steps.length && Number.isFinite(data.documentPoint?.x)
      && Number.isFinite(data.documentPoint?.y)) {
      window.scrollTo({ left:data.documentPoint.x - window.innerWidth / 2, top:data.documentPoint.y - window.innerHeight / 2 });
      postPreviewScroll();
      finish(null, true);
      return;
    }
    // Older comments can still replay states when their target exists in the DOM.
    if (!steps.length && target) steps = commentInteractionSteps(target);
    var wantedDialogs = new Set(steps.filter(function(step){
      return step?.kind === 'dialog';
    }).map(function(step){ return queryCommentElement(step.selector); }));
    document.querySelectorAll('dialog[open]').forEach(function(dialog){
      if (!wantedDialogs.has(dialog) && !dialog.contains(target)) dialog.close();
    });
    var modal = activeCommentModal();
    if (modal && modal.tagName !== 'DIALOG' && !wantedDialogs.has(modal)
      && !modal.contains(target) && modal !== commentBackdropDialog(target)) {
      var dismiss = modal.querySelector('button[data-action="drawer-close"], button[data-action="modal-close"], button[data-dismiss="modal"], button[data-bs-dismiss="modal"]');
      if (safeCommentControl(dismiss)) dismiss.click();
    }
    var attempted = new Set();
    var attemptedRouteHashes = new Set();
    var requestedPanelOpen = false;
    var deadline = Date.now() + 1600;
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
      schedulePostTargets();
    }
    function retry(){
      if (request !== commentFocusRequest) return;
      if (Date.now() >= deadline) {
        finish(null, false, data.elementId?.startsWith('dom:') && Boolean(data.htmlHint));
        return;
      }
      window.setTimeout(apply, 50);
    }
    function restoreCommentRoute(routeHash){
      if (attemptedRouteHashes.has(routeHash)) return true;
      if (!validCommentRouteHash(routeHash) || window.location.hash === routeHash) return false;
      try {
        if (window.location.protocol === 'blob:') {
          // The artifact base points to its assets. Keep the document on its
          // Blob URL and notify the router without navigating the preview.
          var oldURL = window.location.href;
          window.history.replaceState(window.history.state, '', oldURL.split('#')[0] + routeHash);
          if (window.location.hash !== routeHash) return false;
          window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL:oldURL, newURL:window.location.href }));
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
      for (var i = 0; i < steps.length; i++) {
        var step = steps[i];
        if (!step || typeof step !== 'object') continue;
        var el = queryCommentElement(step.selector);
        if (step.kind === 'view') {
          if (commentStateMatches(el, step)) continue;
          var routeHash = validCommentRouteHash(step.routeHash)
            ? step.routeHash : knownCommentViewHashes.get(step.contentKey);
          if (restoreCommentRoute(routeHash)) { retry(); return; }
          var viewControl = commentViewOpener(step);
          if (!viewControl) { finish(null, false, true); return; }
          if (!attempted.has(viewControl)) {
            attempted.add(viewControl);
            viewControl.click();
          }
          if (!commentStateMatches(queryCommentElement(step.selector), step)) { retry(); return; }
          continue;
        }
        if (step.kind === 'dialog' && !commentStateMatches(el, step)) {
          var opener = commentDialogOpener(step, page, el && !step.contentKey ? el : null);
          // A legacy dialog anchor may only be reachable from the unfiltered view.
          // Still require its saved content key before resolving the target.
          if (!opener && step === savedDialogStep && legacyDialogOnHashRoute && restoreCommentRoute('')) {
            if (el?.matches('dialog[open]')) el.close();
            retry();
            return;
          }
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
        if (!el && step.kind === 'tab') {
          var tab = unmountedCommentTabControl(step, page);
          if (tab && !attempted.has(tab)) {
            attempted.add(tab);
            tab.click();
            el = queryCommentElement(step.selector);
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
      if (target && commentElementHidden(target)) revealHiddenCommentElement(target, data.elementId);
      var payload = target && targetFrom(target, true, null, null, true, page);
      var contentPoint = movedLegacyCommentPoint(data, target)
        || restoreCommentContentPoint(target, data.contentPoint && originalCommentPoint(data),
          data.anchorOffset, null, data.documentPoint);
      if (!payload) {
        var originalPoint = originalCommentPoint(data);
        if (!savedCoordinatePayload(data, originalPoint, page)) { retry(); return; }
        await revealCommentAnchor(document.documentElement, null, request, null, originalPoint);
        finish(savedCoordinatePayload(data, originalPoint, page));
        return;
      }
      await revealCommentAnchor(target, data.anchorOffset, request, null,
        responsiveCommentPoint(data, target, contentPoint), data.elementPoint);
      var focused = activeCommentPage() === page && target.isConnected
        ? targetFrom(target, true, null, null, true, page) : null;
      if (focused && contentPoint) {
        var focusedPoint = responsiveCommentPoint(data, target, contentPoint);
        focused.position.contentPoint = focusedPoint;
        focused.hoverPoint = projectCommentContentPoint(focusedPoint);
      }
      if (focused && usesShareAnchorIdentity(data)) focused.elementId = data.elementId || focused.elementId;
      if (focused && revealedCommentElementId) revealedCommentElementId = focused.elementId;
      finish(focused || (activeCommentPage() === page && savedCoordinatePayload(data, contentPoint, page)));
    }
    apply();
  }
  function targetFrom(el, allowDomFallback, clickedEl, clickPoint, includeInteraction, page){
    if (page === undefined) page = activeCommentPage();
    var owningPage = el.closest(commentPageSelector);
    if (owningPage && owningPage !== page) return null;
    var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
    if (allowDomFallback && id && generatedRootAnnotation(el, id)) return null;
    var selector = annotatedSelectorFor(el);
    if (!id && allowDomFallback && meaningfulDomFallbackTarget(el)) {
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
    if (includeInteraction || clickPoint) {
      var interactionSteps = commentInteractionSteps(el);
      if (interactionSteps.length) position.interactionSteps = interactionSteps;
    }
    var payload = {
      type: 'od:comment-target',
      elementId: id,
      selector: selector,
      label: tag + cls,
      text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 160),
      position: position,
      htmlHint: html.slice(0, 180),
      style: styleSnapshot(el)
    };
    var slideIndex = deckSlideIndexForPayload();
    if (typeof slideIndex === 'number') payload.slideIndex = slideIndex;
    if (clickPoint) {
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
    var target = findCommentTargetByIdentity(comment.elementId, comment.selector, page, !comment.pageId);
    if ((!comment.elementId?.startsWith('dom:') && !/^share-[0-9a-f-]{36}$/.test(comment.elementId))
      || (target && !positionalAnchorMismatch(comment, target))) return target;
    return findMovedCommentTarget(comment, page);
  }
  var activeSavedCommentId = null;
  function postActiveCommentTarget(){
    if (!active() || !activeCommentElementId) return;
    var saved = watchedCommentsById.get(activeSavedCommentId);
    var page = activeCommentPage();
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
  function commentPinTarget(marker, page){
    var saved = watchedCommentsById.get(marker.id);
    return commentFocusTarget(saved || marker, page);
  }
  function commentPinLayout(marker, page){
    if (hiddenPinIds.has(marker.id)) return null;
    if (marker.pageId && marker.pageId !== commentPageId(page)) return null;
    if (marker.point) {
      var comment = watchedCommentsById.get(marker.id);
      var point = availableCommentContentPoint(responsiveCommentPoint(comment,
        comment?.position ? commentFocusTarget(comment, page) : null, marker.point));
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
    if (marker.selector) {
      var target = commentPinTarget(marker, page);
      var rect = target?.getBoundingClientRect();
      if (target && (!rect?.width || !rect?.height)) return null;
      if (!rect) return { x:marker.x - window.scrollX, y:marker.y - window.scrollY };
      return projectCommentElementPoint(rect, marker.elementPoint) || { x:rect.left + marker.mx, y:rect.top + marker.my };
    }
    return { x:marker.x - window.scrollX, y:marker.y - window.scrollY };
  }
  var pinLayer = (${COMMENT_PIN_LAYER_FACTORY})(function(marker){
    return commentPinLayout(marker, activeCommentPage());
  }, function(action, id, point){
    window.parent.postMessage({ type:'od:comment-pin-action', pinSession:pinSession, action:action, id:id, point:point }, '*');
  });
  var lastShareCommentPoints;
  function postShareCommentPoints(){
    if (!shareReview || !watchedComments) return;
    var page = activeCommentPage();
    var points = [];
    for (var comment of watchedComments) {
      if (!comment.contentPoint || hiddenPinIds.has(comment.id)) continue;
      var target = commentFocusTarget(comment, page);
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
      return fixedCommentLayer(animation.effect?.target);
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
    for (var comment of watchedComments || []) {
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
    return (watchedComments || []).filter(function(comment){
      if (comment.elementId.startsWith('file-comment-')) return false;
      if (comment.pageId && comment.pageId !== commentPageId(page)) return true;
      if (pageMode && !page) return true;
      if (page && comment.pageId && Array.isArray(comment.members)) return !pagePodPayload(comment, page);
      if (page && comment.elementId.startsWith('pin-') && !pagePinPayload(comment, page)) return true;
      var target = commentFocusTarget(comment, page);
      if (legacyCommentBackdrop(comment) && !legacyCommentBackdropMatches(comment, target)) return true;
      var steps = Array.isArray(comment.interactionSteps) ? comment.interactionSteps.slice(0, 8) : [];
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
      if (container && !elementVisibleForComment(container, container.getBoundingClientRect())) return true;
      if (target && (commentElementHidden(target) || offscreenCommentPanel(target, comment.position)
        || (!originalCommentPoint(comment) && !elementVisibleForComment(target, target.getBoundingClientRect())))) return true;
      return steps.some(function(step){
        return !step || !commentStateMatches(queryCommentElement(step.selector), step);
      });
    }).map(function(comment){ return comment.id; });
  }
  function syncCommentVisibility(){
    if (!commentEnabled || !watchedComments) return;
    var page = activeCommentPage();
    var pageId = commentPageId(page);
    var hidden = hiddenCommentAnchors(page, Boolean(page || document.querySelector(commentPageSelector) || typeof window.odShowPage === 'function'));
    var visibility = JSON.stringify([pageId, hidden]);
    if (visibility !== lastCommentVisibility) {
      lastCommentVisibility = visibility;
      hiddenPinIds = new Set(hidden);
      pinLayer.position();
      window.parent.postMessage({ type:'od:comment-visibility', pageId:pageId, hiddenCommentIds:hidden }, '*');
      postShareCommentPoints();
      schedulePostTargets();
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
  function postTargets(){
    if (!active()) return;
    if (commentEnabled) pinLayer.position();
    postCommentContentOrigins();
    rememberDialogContent();
    rememberCommentView();
    var page = activeCommentPage();
    var hidden = syncCommentVisibility();
    var targets = shareReview ? [] : allTargets(page);
    if (hidden) {
      var hiddenIds = new Set(hidden);
      watchedComments.forEach(function(comment){
        var shareAnchor = usesShareAnchorIdentity(comment);
        var positional = comment.elementId.startsWith('dom:');
        if (hiddenIds.has(comment.id)) return;
        if (!shareAnchor && !positional && !comment.contentPoint && (!page || !comment.pageId)) {
          if (comment.selector && !comment.contentPoint && !Array.isArray(comment.members)
            && !commentFocusTarget(comment, page)) {
            var fallback = savedCoordinatePayload(comment, originalCommentPoint(comment), page);
            if (fallback) targets.push(Object.assign(fallback, { commentId:comment.id }));
          }
          return;
        }
        var payload = comment.elementId.startsWith('pin-') ? pagePinPayload(comment, page)
          : Array.isArray(comment.members) ? pagePodPayload(comment, page) : null;
        if ((shareAnchor || positional || (comment.contentPoint && !comment.elementId.startsWith('pin-'))) && !payload) {
          var target = commentFocusTarget(comment, page);
          payload = target && targetFrom(target, true, null, null, false, page);
          payload = applySavedCommentGeometry(payload, comment, target);
          var movedPoint = movedLegacyCommentPoint(comment, target);
          if (payload && movedPoint) payload.position.contentPoint = movedPoint;
          if (!payload) payload = savedCoordinatePayload(comment, originalCommentPoint(comment), page);
          if (payload && shareAnchor) payload.elementId = comment.elementId;
          if (payload && (positional || comment.contentPoint)) payload.commentId = comment.id;
        }
        if (payload) targets.push(payload);
      });
    }
    window.parent.postMessage({
      type:'od:comment-targets', targets:targets, pageId:commentPageId(page),
      hiddenCommentIds:hidden
    }, '*');
  }
  function schedulePostTargets(){
    if (!active() || postTargetsPending) return;
    postTargetsPending = true;
    if (postTargetsTimer) window.clearTimeout(postTargetsTimer);
    postTargetsTimer = window.setTimeout(function(){
      window.requestAnimationFrame(function(){
        postTargetsPending = false;
        postTargetsTimer = null;
        postTargets();
      });
    }, 120);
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
      var page = activeCommentPage();
      var nextContainers = new Set();
      pinLayer.update(markers.map(function(marker){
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
      }), data.scale);
      if (nextContainers.size !== pinContentContainers.size
        || Array.from(nextContainers).some(function(selector){ return !pinContentContainers.has(selector); })) {
        pinContentContainers = nextContainers;
        postCommentContentOrigins();
      }
      return;
    }
    if (data.type === 'od:comment-watch-anchors' && ev.source === window.parent) {
      watchedComments = Array.isArray(data.comments) ? data.comments : [];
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
      if (revealedCommentElementId && data.elementId !== revealedCommentElementId) clearCommentReveal();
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
  function clearPickerHover(){
    if (hoveredId === null) return;
    hoveredId = null;
    window.parent.postMessage({ type: 'od:comment-leave' }, '*');
  }
  function postPickerHover(ev, control){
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
  document.addEventListener('click', function(ev){
    var commentPickerClick = commentPickerActive();
    if (!inspectEnabled && !commentPickerClick) return;
    if (ev.target?.closest?.('[data-od-comment-pin-layer]')) return;
    if (replayingDialogButton?.contains(ev.target)) return;
    if (ev.target && ev.target.closest && ev.target.closest('.od-scrollbar-layer')) return;
    var control = commentPickerClick && commentPointer.controlAt(ev.target);
    if (commentPickerClick && !ev.altKey && (control || ev.shiftKey)) return;
    if (commentPickerClick) commentFocusRequest += 1;
    var page = activeCommentPage();
    var result = control ? { target:control, clicked:ev.target } : closestTarget(ev);
    // A generated container around blank space is a coordinate pin.
    var blankArea = commentPickerClick && result
      && !meaningfulDomFallbackTarget(result.target)
      && (/^path-/.test(result.target.getAttribute('data-od-id') || '')
        || (page && !result.target.hasAttribute('data-od-id')));
    if (result && !blankArea) {
      ev.preventDefault();
      if (commentPickerClick) ev.stopImmediatePropagation();
      else ev.stopPropagation();
      var clickPoint = commentPickerClick ? { x: ev.clientX, y: ev.clientY } : null;
      var payload = targetFrom(result.target, commentPickerClick, result.clicked, clickPoint);
      if (payload) {
        activeCommentElementId = payload.elementId || activeCommentElementId;
        activeCommentSelector = payload.selector || activeCommentSelector;
        window.parent.postMessage(payload, '*');
      }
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
    var pinSteps = ev.target && ev.target.nodeType === 1 ? commentInteractionSteps(ev.target) : [];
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
html[data-od-comment-mode] body iframe,
html[data-od-inspect-mode] body iframe { pointer-events: none !important; }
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
