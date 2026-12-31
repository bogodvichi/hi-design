import { REPLAY_OBSERVER } from './replay.ts';
import { HUI_ADAPTERS } from './hui-adapters.ts';
import { createCommentPinLayout } from './comment-runtime.ts';

function createCommentMarkerProjection() {
  const semanticAttributes = [
    ['tabGroupKey', 'data-comment-tab-group-key'], ['tabKey', 'data-comment-tab-key'],
    ['tableKey', 'data-comment-table-key'], ['rowKey', 'data-comment-row-key'],
    ['colKey', 'data-comment-col-key'], ['fieldKey', 'data-comment-field-key'],
  ] as const;

  function commentSemantics(element: Element): Record<string, string> | null {
    const semantics: Record<string, string> = {};
    for (const [key, attribute] of semanticAttributes) {
      const value = key === 'fieldKey' || key === 'colKey' ? element.getAttribute(attribute)
        : element.closest('[' + attribute + ']')?.getAttribute(attribute);
      if (value && /^[a-zA-Z0-9_:.~-]{1,180}$/.test(value)) semantics[key] = value;
    }
    return semantics.fieldKey || semantics.colKey && semantics.rowKey ? semantics : null;
  }

  /** Hash the fixed-order semantic tuple, so DOM and content changes leave the ID intact. */
  function semanticAnchorId(semantics: Readonly<Record<string, string | undefined>>): string {
    const serialized = JSON.stringify(semanticAttributes.map(([key]) => semantics[key] || ''));
    let hash = 0xcbf29ce484222325n;
    for (let index = 0; index < serialized.length; index += 1) {
      hash = BigInt.asUintN(64, (hash ^ BigInt(serialized.charCodeAt(index))) * 0x100000001b3n);
    }
    return 'anc_' + hash.toString(16).padStart(16, '0');
  }

  function commentRowRegion(element: Element): 'left' | 'right' | 'main' {
    const body = element.closest('table, [role="grid"], [role="table"]');
    const vm = (body as (Element & { __vue__?: { $el?: Element; $props?: { fixed?: unknown } } }) | null)?.__vue__;
    if (vm && vm.$el === body && vm.$props && 'fixed' in vm.$props) {
      const fixed = vm.$props.fixed;
      return fixed === true || fixed === 'left' ? 'left' : fixed === 'right' ? 'right' : 'main';
    }
    // Older builds expose only the mirror wrappers, without body props.
    const mirror = body?.closest('.el-table__fixed, .el-table__fixed-right');
    if (!mirror || mirror.closest('.el-table') !== body?.closest('.el-table')) return 'main';
    return mirror.matches('.el-table__fixed-right') ? 'right' : 'left';
  }

  /** Project only authored semantic keys that resolve to exactly one node. */
  function projectStablePreviewCommentMarkers(doc: Document): void {
    const candidates = Array.from(doc.querySelectorAll('[data-comment-project-anchor]'));
    if (!candidates.length) return;
    const authored = new Set(Array.from(doc.querySelectorAll('[data-comment-anchor]:not([data-comment-project-anchor])'),
      (node) => node.getAttribute('data-comment-anchor')));
    const ids = new Map<Element, string>();
    const counts = new Map<string, number>();
    for (const element of candidates) {
      const semantics = commentSemantics(element);
      if (!semantics) continue;
      const id = semanticAnchorId(semantics);
      ids.set(element, id);
      counts.set(id, (counts.get(id) || 0) + 1);
    }
    for (const element of candidates) {
      const id = ids.get(element);
      const previous = element.getAttribute('data-comment-anchor');
      if (id && counts.get(id) === 1 && !authored.has(id)) {
        if (previous !== id) element.setAttribute('data-comment-anchor', id);
      } else if (previous !== null) element.removeAttribute('data-comment-anchor');
    }
  }
  return { semanticAttributes, commentSemantics, semanticAnchorId, commentRowRegion, projectStablePreviewCommentMarkers };
}

export const { semanticAnchorId, projectStablePreviewCommentMarkers } = createCommentMarkerProjection();
export const COMMENT_MARKER_PROJECTION = `(${createCommentMarkerProjection.toString()})()`;

const COMMENT_PIN_LAYER_CSS = `
.marker { position:absolute; width:1px; height:1px; pointer-events:none; }
.marker[hidden], img[hidden] { display:none; }
.pin {
  appearance:none; position:absolute; left:0; top:0; display:grid; place-items:center;
  box-sizing:border-box; width:36px; height:36px; margin:0; padding:0; overflow:hidden;
  border:3px solid #fff; border-radius:50%; background:transparent; color:#fff;
  font:650 13px/1 system-ui,sans-serif; cursor:pointer; pointer-events:var(--od-comment-pin-pointer,auto);
  box-shadow:0 10px 22px rgba(33,24,18,.22);
  transform:translate(-50%,-50%) scale(var(--inverse-scale,1));
}
button.pin:has(> span:not([hidden])) { background:var(--pin-color,#8a65d1); }
.pin > span[hidden] { display:none; }
button.pin[aria-expanded="true"] { outline:2px solid #363636; }
button.pin:is(:hover, [data-comment-hovered]):not([aria-expanded="true"]) { width:44px; height:44px; }
button.pin[data-status="resolved"] { filter:saturate(.45); opacity:.78; }
button.pin[data-comment-location="reference"] { border-style:dashed; opacity:.75; }
img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; border-radius:inherit; }
.draft .pin { pointer-events:none; width:32px; height:32px; border-radius:50% 50% 50% 10px; background:#d96a46; }
`;

// Run beside the artifact's scrollable content. The parent owns comment UI
// and persistence. This layer only paints and hit-tests the supplied markers.
const COMMENT_PIN_LAYER_FACTORY = `function(readPoint, emit){
  var createLayout = ${createCommentPinLayout.toString()};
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
      // Only an unsaved draft is tied to a document coordinate.
      if (scrollTarget && marker.draft && marker.point && !marker.point.containerSelector) return;
      if (scrollTarget && marker.draft && !rootScrolled && marker.point?.containerSelector) {
        var container;
        try { container = document.querySelector(marker.point.containerSelector); } catch (_) {}
        if (container && scrollTarget !== container && !scrollTarget.contains?.(container)) return;
      }
      measured.push({ entry:entry, point:readPoint(marker) });
    });
    var place = createLayout(window.innerWidth, window.innerHeight, 40 * inverseScale);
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
      if (!entry.marker.draft) {
        var center = origin ? place(origin.x + x * origin.scaleX, origin.y + y * origin.scaleY) : place(x, y);
        x = origin ? (center.x - origin.x) / origin.scaleX : center.x;
        y = origin ? (center.y - origin.y) / origin.scaleY : center.y;
      }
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
      entry.pin.toggleAttribute('data-comment-location', Boolean(marker.locationKind));
      if (marker.locationKind) entry.pin.dataset.commentLocation = marker.locationKind;
      entry.pin.title = [marker.title, marker.locationLabel].filter(Boolean).join(' · ');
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
  return { update:update, position:updatePositions, ownsHost:function(element){
    return Array.from(layers.values()).some(function(layer){ return layer.host === element; });
  } };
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
html[data-od-comment-alt-pick] { --od-comment-pin-pointer: none; }
[data-od-comment-cursor="pick"] { cursor: crosshair !important; }
[data-od-comment-cursor="action"] { cursor: pointer !important; }
`;

const POINTER_HINT_CSS = `
[data-od-comment-alt-hint], [data-od-edit-alt-hint] {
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
[data-od-comment-alt-hint][hidden], [data-od-edit-alt-hint][hidden] { display: none !important; }
`;

// Share control detection, platform labels and hint placement. Manual edit owns
// its cursor and uses the opposite gesture, so it only subscribes to Alt changes.
export const COMMENT_POINTER_FACTORY = `function(doc, onHover, pickControls, edit){
  var view = doc.defaultView;
  var platform = view.navigator.userAgentData?.platform || view.navigator.platform;
  var modifierKey = /^mac/i.test(platform) ? '⌥ Option' : 'Alt';
  var selector = ${JSON.stringify(COMMENT_ACTION_SELECTOR)};
  var cursorAttr = 'data-od-comment-cursor';
  var enabled = false;
  var alt = false;
  var label = (edit ? edit.hint : ${JSON.stringify(DEFAULT_COMMENT_ALT_HINT)}).replace('{key}', modifierKey);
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
      hint.setAttribute(edit ? 'data-od-edit-alt-hint' : 'data-od-comment-alt-hint', '');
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
    if (edit) {
      edit.onAlt(alt, point);
      updateHint();
      return;
    }
    doc.documentElement.toggleAttribute('data-od-comment-alt-pick', enabled && alt);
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
    if (!edit) hit?.removeAttribute(cursorAttr);
    hit = action = point = null;
    hideHint();
    publishHover();
  }
  function track(event){
    if (!enabled || event.pointerType === 'touch') return;
    var node = event.target;
    if (edit && node.closest?.(edit.ignore)) { clear(); return; }
    var changed = hit !== node || alt !== event.altKey;
    point = event;
    if (hit !== node) {
      if (!edit) hit?.removeAttribute(cursorAttr);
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
    if (edit) {
      if (!enabled) { setAlt(false); clear(); }
      return;
    }
    doc.documentElement.toggleAttribute('data-od-comment-picker', enabled);
    if (!enabled) { alt = false; doc.documentElement.removeAttribute('data-od-comment-alt-pick'); clear(); }
  }
  var style = doc.createElement('style');
  style.textContent = (edit ? '' : ${JSON.stringify(COMMENT_POINTER_CSS)}) + ${JSON.stringify(POINTER_HINT_CSS)};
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
    applicationDocument?: boolean;
    artifactSourceRevision?: string;
    editedSourceRevision?: string;
    artifactAnchors?: Record<string, unknown>;
    nestedPreview?: boolean;
  } = {},
): { script: string; style: string } {
  const initialComment = options.initialCommentMode ? 'true' : 'false';
  const initialInspect = options.initialInspectMode ? 'true' : 'false';
  const script = `<script data-od-selection-bridge>(function(){
  var commentEnabled = ${initialComment};
  var inspectEnabled = ${initialInspect};
  var shareReview = ${Boolean(options.shareReview)};
  var applicationDocument = ${Boolean(options.applicationDocument)};
  var artifactSourceRevision = ${JSON.stringify(options.artifactSourceRevision || '')};
  var editedSourceRevision = ${JSON.stringify(options.editedSourceRevision || '')};
  var artifactAnchors = new Map(Object.entries(${JSON.stringify(options.artifactAnchors || {}).replace(/</g, '\\u003c')}));
  var nestedPreview = ${Boolean(options.nestedPreview)};
  if (nestedPreview) artifactSourceRevision = typeof odNestedRevision === 'string' ? odNestedRevision
    : document.currentScript?.dataset.odCommentRevision || document.querySelector('base[data-od-project-preview-base]')?.dataset.odCommentRevision || '';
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
  // A scope can own visible descendants without a box of its own (display:contents).
  function commentElementHidden(el, ignoreOpacity){
    if (!el?.isConnected) return true;
    var target = el;
    for (; el; el = el.parentElement) {
      var style = window.getComputedStyle(el);
      if (el === target && (style.visibility === 'hidden' || style.visibility === 'collapse')) return true;
      if (style.display === 'none' || (!ignoreOpacity && Number(style.opacity) === 0) || style.contentVisibility === 'hidden') return true;
      if (el.matches(commentStateSelector)) {
        var kind = commentStateKind(el);
        if (kind === 'details' && (el === target || target.closest('summary')?.parentElement === el)) continue;
        if (!commentStateVisible(el, kind)) return true;
      }
    }
    return false;
  }
  // A control or target must generate its own box. It can still be offscreen.
  function commentElementRendered(el){
    if (!el?.isConnected) return false;
    if (!el.checkVisibility) return el.getClientRects().length > 0 && !commentElementHidden(el);
    if (!el.checkVisibility({ opacityProperty:true, visibilityProperty:true })) return false;
    // checkVisibility covers CSS ancestors. A box can still hide its own
    // content, and a panel can be inactive while it remains in the layout.
    return el.closest(commentStateSelector) ? !commentElementHidden(el) : getComputedStyle(el).contentVisibility !== 'hidden';
  }
  function elementVisibleForComment(el, rect){
    return !!rect && rect.width > 0 && rect.height > 0 && commentElementRendered(el) && !el.closest('[inert]');
  }
  var commentNavigationPanel = 'aside[aria-label], nav, [role="navigation"]';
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
    var path = 'body > ' + parts.join(' > ');
    if (path.length <= 1024) return path;
    // Omit redundant indices only when the shorter selector still round-trips.
    var compact = el.localName;
    for (var child = el; child && child !== document.body; child = child.parentElement) {
      if (child !== el) compact = child.localName + '>' + compact;
      if (compact.length > 1024) break;
      var matches = document.querySelectorAll(compact);
      if (matches.length === 1 && matches[0] === el) return compact;
    }
    return null;
  }
  function visibleTarget(el){
    if (!el || !el.getBoundingClientRect) return false;
    if (el === document.documentElement || el === document.body) return false;
    if (/^(script|style|template|meta|link|title|noscript)$/.test(el.tagName ? el.tagName.toLowerCase() : '')) return false;
    try {
      var rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) return false;
      if (!elementVisibleForComment(el, rect) || window.getComputedStyle(el).pointerEvents === 'none') return false;
    } catch (_) {
      return false;
    }
    return true;
  }
function meaningfulDomFallbackTarget(el) {
  if (!visibleTarget(el)) return false;

  var tag = el.tagName ? el.tagName.toLowerCase() : '';

  if (el.matches(${JSON.stringify(COMMENT_ACTION_SELECTOR)})
    || /^(a|button|input|textarea|select|label|img|video|audio|canvas|h1|h2|h3|h4|h5|h6|p|li|tr|td|th)$/.test(tag)) {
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

  if (el.style?.backgroundImage && el.style.backgroundImage.includes('url(')) return true;
  if (tag === 'svg') return true;
  // Preserve coordinate pins in the gaps of named sections. Ordinary
  // wrappers can be picked on their padding even with several children.
  if (el.childElementCount > 1 && el.matches(pinRegionSelector)
    && el.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6,[role="heading"])')
    && !commentPointer?.controlAt(el)) return false;
  return !!el.textContent?.trim() || !!el.querySelector('img,svg,video,canvas,input,textarea,select');
}
  function generatedRootAnnotation(el, id){
    return id === 'path-0' && el && el.parentElement === document.body && el.id === 'root';
  }
  ${HUI_ADAPTERS}
  var commentStateSelector = '[role="tabpanel"], dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], details, [popover], ' + hui.selectors.dialogs;
  var commentControlSelector = '[role="tab"], [aria-controls], [popovertarget], [data-target], [data-bs-target], [data-tab], [data-dialog], [data-dismiss], [data-bs-dismiss], [commandfor], details > summary';
  function queryCommentElement(selector){
    if (typeof selector !== 'string' || !selector || selector.length > 1024) return null;
    try { return document.querySelector(selector); } catch (_) { return null; }
  }
  function commentStateKind(el){
    if (el.matches('[role="tabpanel"]')) return 'tab';
    if (el.matches('dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], ' + hui.selectors.dialogs)) return 'dialog';
    if (el.matches('details')) return 'details';
    if (el.matches('[popover]')) return 'popover';
    return null;
  }
  function commentStatePath(el){
    return el.id ? '#' + esc(el.id) : annotatedSelectorFor(el) || domSelectorFor(el);
  }
  function commentStateVisible(el, kind){
    if (kind === 'details') return el.open;
    if (kind === 'popover') {
      try { return el.matches(':popover-open'); } catch (_) { return false; }
    }
    if (kind === 'dialog' && el.tagName === 'DIALOG' && !el.open) return false;
    var style = window.getComputedStyle(el);
    return !el.hidden && !el.inert
      && style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity) !== 0
      && (style.display === 'contents' || el.getClientRects().length > 0);
  }
  var transientNotice = hui.selectors.notifications + ', :is([data-toast], .toast):is([role="alert"], [role="status"])';
  var regionFeedback = [transientNotice, hui.selectors.formError, '[role="alert"]',
    ':is(form, [role="form"], ' + hui.selectors.formGroup + ') [role="status"]'].join(', ');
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
    var style = getComputedStyle(notice);
    var top = style.top;
    // CSS variables and inline URLs from the artifact are never copied.
    for (var prop of ['color','background-color','border-color','border-radius','padding','font-size','font-weight','line-height']) {
      var value = style.getPropertyValue(prop);
      if (value && /^[#a-z0-9.,%()\\s+-]+$/i.test(value) && !/url|var|image|attr/i.test(value)) copy.style.setProperty(prop, value);
    }
    var rect = notice.getBoundingClientRect();
    var container = notice.parentElement?.closest('[data-comment-container]');
    var stack = Array.from(notice.parentElement?.querySelectorAll(':scope > :is(' + transientNotice + ')') || []);
    return Object.assign({ markup:copy.outerHTML,
      feedbackKind:/\\b(success|error|warning|info)\\b/i.exec(notice.className)?.[1] || 'info',
      placement:{ containerKey:container?.getAttribute('data-comment-container'), stackIndex:Math.max(0, stack.indexOf(notice)), x:rect.left, y:rect.top },
      geometry:{ width:rect.width, height:rect.height }
    }, /^-?\\d+(?:\\.\\d+)?px$/.test(top) && Math.abs(parseFloat(top)) <= 10000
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
    for (var prop of ['color','background-color','border-color','border-radius','padding','font-size','font-weight','line-height']) {
      var value = source.style.getPropertyValue(prop);
      if (value && /^[#a-z0-9.,%()\\s+-]+$/i.test(value) && !/url|var|image|attr/i.test(value)) copy.style.setProperty(prop, value);
    }
    if (Number.isFinite(presentation.top) && Math.abs(presentation.top) <= 10000) copy.style.top = presentation.top + 'px';
    return copy;
  }
  function commentTargetText(target){
    return commentTargetContent(target).slice(0, 160);
  }
  // ECharts keeps the last tooltip text in a hidden sibling of the renderer.
  var privateText = 'textarea, [contenteditable]:not([contenteditable="false"]), script, style, '
    + '[_echarts_instance_] > div + div:is([role="tooltip"],[style*="position: absolute"],[style*="position:absolute"])';
  function commentTargetContent(target){
    if (target.matches('input[type="submit"],input[type="button"],input[type="reset"]')) return target.getAttribute('value')?.trim() || '';
    var message = target.matches(transientNotice)
      && target.querySelector(hui.selectors.notificationBody);
    return regionText(message || target).replace(/\\s+/g, ' ').trim();
  }
  function regionText(root){
    if (root.closest(privateText)) return '';
    var caption = pickedCaption && root !== pickedCaption && root.contains(pickedCaption) ? pickedCaption : null;
    if (!caption && !root.querySelector(privateText)) return root.textContent || '';
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var text = '';
    while (walker.nextNode()) {
      if (!caption?.contains(walker.currentNode) && !walker.currentNode.parentElement.closest(privateText)) text += walker.currentNode.nodeValue;
    }
    return text;
  }
  // Feedback belongs to field state. Exclude it only from surrounding
  // regions, so a pin on the message itself still verifies its own text.
  function regionFeedbackNodes(root){
    var nodes = new Set(root.querySelectorAll(regionFeedback));
    var fields = Array.from(root.querySelectorAll('[aria-errormessage]'));
    if (root.hasAttribute('aria-errormessage')) fields.push(root);
    for (var field of fields) {
      for (var id of field.getAttribute('aria-errormessage').split(/\\s+/)) {
        var message = document.getElementById(id);
        if (message) nodes.add(message);
      }
    }
    return nodes;
  }
  // A staged preview may receive the other comments only after a dialog or
  // menu has moved to a portal. Remember its original inline text slot before
  // the gesture, never the surrounding content or the pin coordinates.
  var inlineRegions = new WeakSet();
  var inlineCaptions = new WeakMap();
  function rememberInlineCaptions(popup){
    var parent = popup.parentElement;
    if (!parent || parent === document.body || inlineCaptions.has(parent) || popup.matches('details')) return;
    var slots = new Map(), index = 0, feedback = regionFeedbackNodes(parent);
    for (var child of parent.childNodes) {
      if (feedback.has(child)) continue;
      if (!child.matches?.(floatingDisplaySelector)) { index++; continue; }
      if (!slots.has(index)) slots.set(index, []);
      slots.get(index).push(regionText(child));
    }
    inlineCaptions.set(parent, slots);
    for (var node = parent; node && node !== document.body; node = node.parentElement) inlineRegions.add(node);
  }
  function regionContent(root, saved){
    if (root.closest(privateText) || root.matches(transientNotice)) return;
    var feedback = regionFeedbackNodes(root);
    if (!saved && !feedback.size && !root.querySelector(floatingDisplaySelector)) return;
    var text = '';
    function read(node){
      if (node.nodeType === 3) { text += node.nodeValue; return; }
      if (node === pickedCaption || node.nodeType !== 1 || node.matches(privateText)) return;
      // New regions exclude nested popups. Old ones included whichever
      // captions were still inline. Verify the full candidate below.
      var slots = saved && inlineCaptions.get(node), index = 0;
      function append(caption){
        var prefix = (text + caption).replace(/\\s+/g, ' ').trim().slice(0, 160);
        if (saved.text.startsWith(prefix)) text += caption;
      }
      for (var child of node.childNodes) {
        if (feedback.has(child)) continue;
        if (child.matches?.(floatingDisplaySelector)) {
          if (saved && !slots) append(regionText(child));
          continue;
        }
        slots?.get(index++)?.forEach(append);
        read(child);
      }
      slots?.get(index)?.forEach(append);
    }
    read(root);
    return text.replace(/\\s+/g, ' ').trim();
  }
  function historicalNoticeTarget(comment, page){
    var id = comment?.id || comment?.commentId;
    if (!historicalCommentNotice || (id ? historicalCommentNotice.id !== id : comment?.requestId !== historicalCommentNotice.sessionId)
      || historicalCommentNotice.sessionId !== latestCommentFocusId
      || !historicalCommentNotice.notice.isConnected || historicalCommentNotice.scope !== historicalNoticeScope(page)) return null;
    return historicalNoticePayload(historicalCommentNotice.notice, comment, page);
  }
  function historicalNoticeScope(page){
    return JSON.stringify([commentPageId(page), location.pathname, location.search, location.hash, activeCommentTabs()]);
  }
  function historicalNoticePayload(notice, comment, page){
    var rect = notice.getBoundingClientRect();
    if (notice.hidden || !elementVisibleForComment(notice, rect) || rect.right <= 0 || rect.bottom <= 0
      || rect.left >= window.innerWidth || rect.top >= window.innerHeight) return null;
    var selector = notice.matches(historyNoticeSelector) ? historyNoticeSelector : notice.localName;
    var position = comment.position;
    var anchorRect = rect;
    var path = position?.noticePresentation?.anchorPath;
    if (notice.matches(historyNoticeSelector) && typeof path === 'string' && path.startsWith(':scope > ') && path.length <= 1024) {
      try {
        var anchors = notice.querySelectorAll(path);
        if (anchors.length === 1 && commentTargetText(anchors[0]).trim() === comment.text?.trim()) {
          var measured = anchors[0].getBoundingClientRect();
          if (elementVisibleForComment(anchors[0], measured)) anchorRect = measured;
        }
      } catch (_) {}
    }
    var point = projectCommentElementPoint(anchorRect, { x:position?.mx / position?.width, y:position?.my / position?.height })
      || { x:rect.x + rect.width / 2, y:rect.y + rect.height / 2 };
    return {
      elementId:comment.elementId, selector:selector, label:comment.label, text:comment.text, htmlHint:comment.htmlHint,
      position:{ anchorId:position.anchorId, x:rect.x, y:rect.y, width:rect.width, height:rect.height, pageId:commentPageId(page) || undefined,
        contentPoint:{ containerSelector:selector, x:point.x - rect.x, y:point.y - rect.y } },
      hoverPoint:point, locationKind:'historical', historySessionId:historicalCommentNotice?.sessionId
    };
  }
  function showHistoricalNotice(comment, page){
    var message = typeof comment.text === 'string' && comment.text.trim().slice(0, 160);
    if (!message) return null;
    var snapshot = comment.position?.noticePresentation;
    var observed = renderNoticePresentation(snapshot);
    if (!observed || commentTargetText(observed).trim() !== message) {
      observed = document.createElement('od-comment-history-notice');
      observed.setAttribute('role', 'note');
      observed.appendChild(document.createTextNode(message));
    }
    observed.setAttribute('data-od-comment-history', '');
    var placement = snapshot?.placement;
    var matches = declaredNodes('data-comment-container', placement?.containerKey);
    var ancestor = comment.position?.reference?.ancestorChain?.map(function(entry){
      return resolveCommentFingerprint(entry.identity);
    }).find(function(node){ return node && !commentElementHidden(node); });
    var mount = matches.length === 1 && !commentElementHidden(matches[0]) ? matches[0] : ancestor || document.body;
    if (Number.isFinite(placement?.x) && Number.isFinite(placement?.y)) {
      var width = Math.min(snapshot.geometry?.width || 260, window.innerWidth - 12);
      observed.style.position = 'fixed';
      observed.style.left = Math.max(6, Math.min(placement.x, window.innerWidth - width - 6)) + 'px';
      observed.style.top = Math.max(6, Math.min(placement.y, window.innerHeight - 48)) + 'px';
      observed.style.maxWidth = width + 'px';
      observed.style.margin = '0';
      observed.style.transform = 'none';
    }
    mount.appendChild(observed);
    registerHistoricalNotice(observed, comment, page);
  }
  function registerHistoricalNotice(notice, comment, page){
    historicalCommentNotice = { id:comment.commentId, sessionId:comment.requestId, notice:notice, scope:historicalNoticeScope(page) };
    notice.setAttribute('data-comment-anchor', comment.position.anchorId);
  }
  var modalLayers = [hui.selectors.overlay, hui.selectors.dialogs, '[role="alertdialog"]'].join(', ');
  function activeCommentModal(){
    return Array.from(document.querySelectorAll('dialog[open], [aria-modal="true"], ' + modalLayers)).filter(function(dialog){
      return (dialog.getAttribute('aria-modal') === 'true' || dialog.matches(':modal') || dialog.matches(modalLayers))
        && commentStateVisible(dialog, 'dialog');
    }).at(-1);
  }
  function blockingCommentModal(target, wanted){
    var modal = activeCommentModal();
    return modal && !wanted.has(modal) && !modal.contains(target) ? modal : null;
  }
  function dialogSubmitControl(target){
    var control = target?.closest?.('button, input[type="submit"]');
    var method = control?.getAttribute('formmethod') || control?.form?.getAttribute('method');
    return control?.type === 'submit' && method?.toLowerCase() === 'dialog' ? control : null;
  }
  var commentPageSelector = '[data-od-page-id]';
  var commentPageIdPattern = ${pageIdPattern};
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
  function projectCommentContentPoint(point){
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return null;
    var origin = commentContentOrigin(point.containerSelector);
    if (origin) return { x:origin.x + point.x * origin.scaleX, y:origin.y + point.y * origin.scaleY };
    if (point.documentPoint) return { x:point.documentPoint.x - window.scrollX, y:point.documentPoint.y - window.scrollY };
    return null;
  }
  function captureCommentHomePoint(click, view = commentHomeView || readDisplayView()){
    return { x:Math.max(0, click.x + window.scrollX), y:Math.max(0, click.y + window.scrollY),
      view:view };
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
  var commentFocusRequest = 0;
  var latestCommentFocusId = '';
  var completedCommentFocusId = '';
  var declaredFocus = null;
  var pendingDeclaredOpening = null;
  var currentDeclaredContainers = [];
  var closingDeclaredContainers = new WeakMap();
  var focusedCommentDisplay = null;
  var focusedTicker = null;
  function releaseCommentTicker(){
    if (focusedTicker) focusedTicker.clip.scrollLeft = focusedTicker.scrollLeft;
    if (focusedTicker?.resume && focusedTicker.animation.playState === 'paused') focusedTicker.animation.play();
    focusedTicker = null;
  }
  var declaredMarkerKey = /^[a-zA-Z0-9_:.~-]{1,180}$/;
  function stopCommentFocus(){
    declaredFocus?.abort();
    declaredFocus = null;
    commentFocusRequest += 1;
  }
  function clearCommentReveal(){
    releaseCommentTicker();
    focusedCommentDisplay = null;
    activeReferenceComment = null;
    historicalCommentNotice?.notice.remove();
    historicalCommentNotice = null;
  }
  function followCommentDisplay(id, element, position){
    if (!id || !element || !(position?.homePoint || position?.artifactAnchor)) return;
    var popup = owningDisplayPopup(element) || declaredContainerChain(element)[0]?.element;
    var display = artifactAnchors.get(position.anchorId)?.display;
    if (popup || display) focusedCommentDisplay = { id:id, popup:popup, display:display, view:readDisplayView() };
  }
  function projectCommentElementPoint(rect, point){
    if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)
      || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
    return { x:rect.left + rect.width * point.x, y:rect.top + rect.height * point.y };
  }
  async function revealCommentAnchor(target, request, position, instant){
    var reduceMotion = instant || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    function delta(point, start, size){
      var margin = Math.min(20, size / 2);
      var min = start + margin;
      var max = start + size - margin;
      return point < min || point > max ? point - (start + size / 2) : 0;
    }
    function scrollPoint(scroller, left, top, width, height){
      if (request !== commentFocusRequest || !target.isConnected || !scroller.scrollTo) return;
      if (width && scroller !== root) ({ left, width } = hui.tableViewport(target, scroller, left, width));
      var rect = target.getBoundingClientRect();
      var point = markerPreferredPoint(target, position) || { x:rect.left + rect.width / 2, y:rect.top + rect.height / 2 };
      var pointX = point.x;
      var pointY = point.y;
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
    var start = target.parentElement;
    for (var ancestor = start; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
      var style = window.getComputedStyle(ancestor);
      var bounds = ancestor.getBoundingClientRect();
      await scrollPoint(ancestor, bounds.left + ancestor.clientLeft, bounds.top + ancestor.clientTop,
        commentScrollableOverflow.test(style.overflowX) && ancestor.scrollWidth > ancestor.clientWidth ? ancestor.clientWidth : 0,
        commentScrollableOverflow.test(style.overflowY) && ancestor.scrollHeight > ancestor.clientHeight ? ancestor.clientHeight : 0);
    }
    await scrollPoint(root, 0, 0, root.clientWidth || window.innerWidth, root.clientHeight || window.innerHeight);
  }
  // A scroll-triggered entrance can keep a laid-out element transparent until
  // it intersects the viewport. This candidate is only for scrolling, never a hit.
  function scrollRevealCandidate(position){
    var anchor = position.artifactAnchor, plan = position.replay;
    if (!artifactSourceRevision || anchor?.sourceRevision !== artifactSourceRevision
      || anchor.display || anchor.row || anchor.objectView || position.presentation
      || plan && (plan.kind !== 'element' || plan.steps.length || plan.sourceRevision !== artifactSourceRevision)) return;
    var target = resolveCommentFingerprint(anchor.target);
    if (!target || commentElementRendered(target) || commentElementHidden(target, true)
      || target.closest('[hidden],[inert],[aria-hidden="true"],' + displayPopupSelector)) return;
    var rect = target.getBoundingClientRect();
    if (!rect.width || !rect.height || activeCommentModal() || !commentViewMatches(anchor, activeCommentPage())
      || plan && !matchesDisplayNode(target, plan.target)) return;
    var owner = anchor.owner && readOwner(anchor.owner);
    // The owning section itself may fade in. Its key must still identify
    // the same section, without relaxing record or collection bindings.
    if (owner && !owner.root && anchor.owner.root.key && !anchor.owner.record && !anchor.owner.itemKey) {
      var section = resolveCommentFingerprint(anchor.owner.root);
      if (!section || resolveCommentFingerprint(captureOwner(target)?.root) !== section) return;
      owner = { root:section };
    }
    var root = anchor.scope ? resolveCommentFingerprint(anchor.scope) : owner?.root || document;
    if (!root?.contains(target) || !matchesContext(anchor, target, owner)) return;
    var matches = Array.from(root.getElementsByTagName(anchor.target.tag)).filter(node => matchesFingerprint(node, anchor.target));
    if (matches.length === 1 && matches[0] === target) return target;
  }
  function commentGeometryAnimating(target){
    for (var node = target; node; node = node.parentElement) {
      for (var animation of node.getAnimations?.() || []) {
        var effect = animation.effect;
        if ((!animation.pending && animation.playState !== 'running') || !animation.playbackRate
          || !Number.isFinite(effect?.getComputedTiming().endTime)) continue;
        if (effect.getKeyframes().some(function(frame){
          return ['transform','translate','rotate','scale','top','left','right','bottom','width','height']
            .some(function(property){ return property in frame; });
        })) return true;
      }
    }
    return false;
  }
  function nextGeometrySample(){
    return new Promise(function(resolve){
      var frame = window.requestAnimationFrame(sample);
      var timer = window.setTimeout(sample, 80);
      function sample(){
        window.cancelAnimationFrame(frame);
        window.clearTimeout(timer);
        resolve();
      }
    });
  }
  async function waitForCommentGeometry(target, findTarget, position, request, deadline){
    var baseline = null;
    var corrected = false;
    var stableFrames = 0;
    while (request === commentFocusRequest && Date.now() < deadline) {
      // Chromium can throttle animation frames in the invisible replay iframe.
      await nextGeometrySample();
      if (request !== commentFocusRequest) return null;
      var current = findTarget();
      if (current.reason) return null;
      if (current.el !== target) {
        target = current.el;
        corrected = false;
        baseline = null;
        stableFrames = 0;
        if (target) await revealCommentAnchor(target, request, position, true);
        continue;
      }
      if (!target) continue;
      var rect = target.getBoundingClientRect();
      var clipped = false;
      var point = declaredViewportPoint(target, markerPreferredPoint(target, position), function(reason){ clipped = reason || true; });
      // A table can reset its scroll after a page change without replacing the
      // row. Correct clipping once, then require the usual stable hit test.
      if (clipped && !corrected && rect.width && rect.height && !commentGeometryAnimating(target)) {
        corrected = true;
        if (clipped === 'edge') target.scrollIntoView?.({ block:'center', inline:'nearest', behavior:'instant' });
        else await revealCommentAnchor(target, request, position, true);
      }
      var values = [rect.left, rect.top, rect.width, rect.height,
        point?.x, point?.y, window.innerWidth, window.innerHeight];
      var ready = Boolean(point) && mediaReady(target) && !commentGeometryAnimating(target);
      if (!ready) { baseline = null; stableFrames = 0; continue; }
      if (!baseline || values.some(function(value, index){
        return Math.abs(value - baseline.values[index]) > 1;
      })) {
        baseline = { values:values };
        stableFrames = 0;
      }
      if (++stableFrames === 3) return target;
    }
    return null;
  }
  function declaredNodes(attribute, value){
    return typeof value === 'string' && declaredMarkerKey.test(value)
      ? Array.from(document.querySelectorAll('[' + attribute + '="' + value + '"]')) : [];
  }
  function nativeCommentContainer(el){
    if (!el?.matches('dialog, details, [popover]') || !declaredMarkerKey.test(el.id)) return null;
    if (declaredNodes('id', el.id).length !== 1) return null;
    var id = 'native:' + el.id;
    if (!declaredMarkerKey.test(id)) return null;
    if (!el.hasAttribute('data-comment-container')) el.setAttribute('data-comment-container', id);
    return el.getAttribute('data-comment-container') === id ? el : null;
  }
  function revealDeclaredDomView(element){
    var changed = false;
    var panel = element?.closest('[role="tabpanel"][id]');
    if (panel?.hidden && declaredNodes('id', panel.id).length === 1) {
      var tabs = Array.from(document.querySelectorAll('[data-comment-tablist] [role="tab"][aria-controls]'));
      var owners = tabs.filter(function(tab){ return tab.getAttribute('aria-controls') === panel.id; });
      if (owners.length === 1) {
        var group = owners[0].closest('[data-comment-tablist]');
        var peers = tabs.filter(function(tab){ return tab.closest('[data-comment-tablist]') === group; });
        var panels = peers.map(function(tab){ return declaredNodes('id', tab.getAttribute('aria-controls')); });
        if (panels.every(function(matches){ return matches.length === 1 && matches[0].matches('[role="tabpanel"]'); })
          && new Set(panels.map(function(matches){ return matches[0]; })).size === peers.length) {
          peers.forEach(function(tab, index){
            var selected = tab === owners[0];
            tab.setAttribute('aria-selected', String(selected));
            panels[index][0].hidden = !selected;
          });
          changed = true;
        }
      }
    }
    var page = element?.closest('[data-comment-page-index]');
    var pager = page?.parentElement;
    if (page?.hidden && pager?.hasAttribute('data-comment-paginated')) {
      var pages = Array.from(pager.children).filter(function(item){ return item.hasAttribute('data-comment-page-index'); });
      var indices = pages.map(function(item){ return item.getAttribute('data-comment-page-index'); });
      if (indices.every(function(index){ return /^[0-9]{1,7}$/.test(index); }) && new Set(indices).size === pages.length) {
        pages.forEach(function(item){ item.hidden = item !== page; });
        changed = true;
      }
    }
    return changed;
  }
  var { semanticAttributes, commentSemantics, semanticAnchorId:semanticAnchorIdForProjection,
    commentRowRegion, projectStablePreviewCommentMarkers } = ${COMMENT_MARKER_PROJECTION};
  var transientCommentMarkers = new WeakMap();
  // The host returns the saved thread id over the port from that exact pick.
  // No selector, shared anchor or completion order identifies the clicked node.
  var livePicks = new Map();
  function pickPort(pick){
    var channel = new MessageChannel();
    channel.port1.onmessage = function(event){
      channel.port1.close();
      if (typeof event.data !== 'string' || !event.data) return;
      livePicks.set(event.data, pick);
      syncCommentResizeTargets();
      schedulePostTargets(true);
    };
    return channel.port2;
  }
  function postPick(payload, element, event){
    var hit = event.target;
    if (!event.isTrusted || !element?.contains(hit) || payload.position.noticePresentation || typeof WeakRef !== 'function') {
      window.parent.postMessage(payload, '*');
      return;
    }
    var box = displayBox(hit);
    var port = pickPort({ element:new WeakRef(element), hit:new WeakRef(hit),
      offset:{ x:(event.clientX - box.left) / box.width, y:(event.clientY - box.top) / box.height },
      target:displayNode(element), child:hit !== element && displayNode(hit),
      regions:Array.from(controlRegions(element)), view:payload.position.replay?.view ?? displayState() });
    window.parent.postMessage(payload, '*', [port]);
  }
  function livePick(comment){
    var id = comment.commentId || comment.id;
    var pick = livePicks.get(id);
    if (!pick) return;
    var element = pick.element.deref(), hit = pick.hit.deref();
    if (!element?.isConnected || element.ownerDocument !== document || !hit || !element.contains(hit)) {
      livePicks.delete(id);
      return;
    }
    var plan = comment.position.replay;
    if (!commentElementRendered(element) || hit.closest('[inert]') || blockingCommentModal(element, new Set())
      || !mediaReady(element) || !mediaReady(hit) || !matchesDisplayNode(element, pick.target)
      || pick.child && !matchesDisplayNode(hit, pick.child)
      || plan?.captionHash && !verifiedCaptionHit(plan, hit)
      || !sameKeys(Array.from(controlRegions(element)), pick.regions)
      || (plan ? plan.sourceRevision !== artifactSourceRevision || plan.view !== pick.view
        || !displayPositionMatches(comment, element) : displayState() !== pick.view)) return;
    if (!comment.position.artifactAnchor) {
      var owner = savedCommentOwner(comment.position);
      if (owner === false || owner && readOwner(owner).status !== 'verified') return;
    }
    return { element, hit, offset:pick.offset };
  }
  function livePickPayload(comment, picked = livePick(comment)){
    if (!picked) return;
    var point = projectCommentElementPoint(displayBox(picked.hit), picked.offset);
    if (!point || displayHitNode(point) !== picked.hit) return;
    return displayHitPayload(comment, picked.element, displayBox(picked.element), point);
  }
  var projectedArtifactAnchors = new Map();
  var remountedAnchors = new WeakMap();
  var verifiedHomeAnchors = new Set();
  var artifactProjectionDirty = true;
  var draftArtifactAnchor = null;
  var anchorDrafts = new WeakMap();
  var savedRuntimeAnchors = new Set();
  function clearDraftArtifactAnchor(){
    if (!draftArtifactAnchor) return;
    var { id, element } = draftArtifactAnchor;
    if (element.getAttribute('data-comment-anchor') === id && projectedArtifactAnchors.get(id) !== element) {
      element.removeAttribute('data-comment-anchor');
    }
    draftArtifactAnchor = null;
  }
  var recordAttributes = ['data-comment-row-key','data-record-id','data-row-key','data-item-id','data-device-id','data-key',
    'data-id','data-uuid','data-row-id','data-resource-id','data-order-id','data-product-id','data-user-id'];
  var fingerprintKeyAttributes = ['id', 'data-od-page-id', 'data-comment-key', 'data-testid', ...recordAttributes, 'name', 'aria-label'];
  function commentLabel(element, content){
    var labels = Array.from(element.labels || [], commentTargetText);
    for (var id of element.getAttribute('aria-labelledby')?.split(/\\s+/) || []) {
      var label = document.getElementById(id);
      if (label && label !== element) labels.push(commentTargetText(label));
    }
    var name = Array.from(new Set([element.getAttribute('aria-label'), ...labels].filter(Boolean))).join(' ').trim();
    if (element.localName === 'img') {
      name = Array.from(new Set([name, element.alt.trim()].filter(Boolean))).join(' ');
    }
    if (!name && element.localName === 'svg') name = element.querySelector('title,desc')?.textContent?.trim();
    // A hover-only title repeating the saved text adds no identity.
    var title = element.getAttribute('title')?.trim();
    return (name || (title === content ? undefined : title))?.slice(0, 160) || undefined;
  }
  // Persist only a digest. Resource URLs can contain credentials and expiring signatures.
  var resourceDigests = new WeakMap();
  function stripTransientParameters(url){
    for (var key of Array.from(url.searchParams.keys())) {
      if (/^(token|access_token|auth|authorization|password|api[-_]?key|signature|sig|expires|x-amz-.+|x-goog-.+)$/i.test(key)) {
        url.searchParams.delete(key);
      }
    }
  }
  function commentHash(){
    var hash = location.hash;
    return /[?&#](token|access_token|auth|authorization|password|api[-_]?key|signature|sig)=/i.test(hash)
      ? 'private-' + automaticAnchorId(hash) : hash;
  }
  // The same file can be served through a scoped preview, an inlined raw
  // URL or a share bundle. Only strip the current project's transport prefix.
  function projectResourcePath(url, base){
    var root = base.getAttribute('data-od-project-root');
    if (root) {
      var share = new URL(root);
      if (url.origin === share.origin && url.pathname.startsWith(share.pathname)) {
        url.searchParams.delete('asset_key');
        return url.pathname.slice(share.pathname.length);
      }
      return;
    }
    var owner = new URL(base.href);
    if (url.origin !== owner.origin) return;
    var project = owner.pathname.match(/^\\/api\\/projects\\/[^/]+\\//);
    if (!project || !url.pathname.startsWith(project[0])) return;
    var path = url.pathname.slice(project[0].length);
    var route = path.match(/^(?:(?:git-context\\/)?raw|preview\\/[^/]+)\\//);
    if (!route) return;
    url.searchParams.delete('workspaceId');
    url.searchParams.delete('workspaceMemberId');
    return path.slice(route[0].length);
  }
  function resourceIdentity(value, fallbackBase){
    if (!value || value.startsWith('blob:')) return;
    if (value.startsWith('data:')) return value;
    try {
      var base = !/^[#?]/.test(value) && (document.querySelector('base[data-od-project-preview-base],base[data-od-project-root]') || fallbackBase);
      var url = new URL(value, base && base.href || 'https://preview.invalid/');
      stripTransientParameters(url);
      var path = base && projectResourcePath(url, base);
      if (path) {
        var encoded = path.split('/').map(function(part){ return encodeURIComponent(decodeURIComponent(part)); });
        return 'project:/' + encoded.join('/') + url.search + url.hash;
      }
      return url.protocol + '//' + url.host + url.pathname + url.search + url.hash;
    } catch (_) { return value; }
  }
  function resourceHash(element){
    var tag = element.localName;
    var values = [];
    function add(value){
      var identity = resourceIdentity(value);
      if (identity) values.push(identity);
    }
    if (tag === 'a') add(element.getAttribute('href'));
    else if (tag === 'svg') {
      for (var use of element.querySelectorAll('use')) add(use.getAttribute('href') || use.getAttribute('xlink:href'));
      // Inline icons often have neither a label nor a referenced resource.
      // Use geometry so a changed icon at the same DOM path cannot inherit a pin.
      if (!values.length && !commentLabel(element)) {
        for (var shape of element.querySelectorAll('path,rect,circle,ellipse,line,polyline,polygon')) {
          values.push([shape.localName, ...['d','points','x','y','width','height','cx','cy','r','rx','ry','x1','y1','x2','y2']
            .map(function(key){ return shape.getAttribute(key); })].join('|'));
        }
      }
    } else if (['img','video','audio'].includes(tag)) {
      // Re-encoded dialog images are checked against the opener and the saved image revision.
      if (tag === 'img' && element.getAttribute('src')?.startsWith('data:') && owningDisplayPopup(element)
        && !element.matches('[srcset], picture img')) return;
      add(element.getAttribute('src'));
      add(element.getAttribute('poster'));
      for (var item of [element, ...(element.closest('picture') || element).querySelectorAll('source')]) {
        if (item !== element) add(item.getAttribute('src'));
        for (var src of item.getAttribute('srcset')?.split(',') || []) add(src.trim().split(/\\s+/)[0]);
      }
    } else {
      var image = element.style?.backgroundImage;
      if (image) add(image.match(/url\\(["']?([^"')]+)/)?.[1]);
    }
    if (!values.length) return;
    var previous = resourceDigests.get(element);
    if (previous && previous.values.length === values.length && values.every(function(v, i){ return v === previous.values[i]; })) {
      return previous.digest;
    }
    var digest = automaticAnchorId(JSON.stringify(values)).slice(5);
    resourceDigests.set(element, { values:values, digest:digest });
    return digest;
  }
  function commentFingerprint(element, region){
    var content = (region && regionContent(element)) || commentTargetContent(element);
    var text = content.slice(0, 160);
    var keys = fingerprintKeyAttributes.flatMap(function(attribute){
      if (text && attribute === 'aria-label' && !element.matches('button, [role="button"]')) return [];
      var value = element.getAttribute(attribute);
      if (attribute === 'id' && hui.generatedFieldId(element.localName, value)
        && (element.getAttribute('placeholder')?.trim() || owningDisplayPopup(element))) return [];
      return value && value.length <= 180 ? [{ attribute:attribute, value:value }] : [];
    });
    var key = keys.shift();
    var selector = domSelectorFor(element);
    var placeholder = element.matches('textarea, input') && element.getAttribute('placeholder');
    var label = commentLabel(element, content);
    var identity = { selector:selector, tag:element.localName, key:key, label:label };
    var resource = resourceHash(element);
    if (resource) identity.resourceHash = resource;
    if (placeholder && placeholder.trim() && placeholder.length <= 160) identity.placeholder = placeholder;
    if (!selector || !key && !text && !label && !identity.placeholder && !resource) return null;
    if (text) identity.text = text;
    if (content.length > 160) identity.textHash = automaticAnchorId(content).slice(5);
    var attributes = Object.fromEntries(keys.map(function(item){ return [item.attribute, item.value]; }));
    for (var name of ['type','role']) {
      var value = element.getAttribute(name);
      if (value && value.length <= 180) attributes[name] = value;
    }
    if (Object.keys(attributes).length) identity.attributes = attributes;
    return identity;
  }
  function matchesAttributes(node, identity){
    return !identity.attributes || Object.entries(identity.attributes).every(function(pair){
      return node.getAttribute(pair[0]) === pair[1];
    });
  }
  function childTags(element){
    return Array.from(element.children).filter(child => child !== pickedCaption).map(child => child.localName).join(' ');
  }
  function matchesFingerprint(node, identity){
    if (!node || node.localName !== identity.tag || !matchesAttributes(node, identity)) return false;
    if (identity.resourceHash && resourceHash(node) !== identity.resourceHash) return false;
    if (identity.childTags && childTags(node) !== identity.childTags) return false;
    if (identity.key && node.getAttribute(identity.key.attribute) !== identity.key.value) return false;
    if (identity.label && commentLabel(node) !== identity.label) {
      var currentLabel = commentLabel(node);
      var labelExpandedByOptions = ['input', 'textarea'].includes(node.localName)
        && identity.placeholder && node.getAttribute('placeholder') === identity.placeholder
        && currentLabel?.startsWith(identity.label + ' ');
      if (!labelExpandedByOptions) return false;
    }
    if (identity.placeholder && node.getAttribute('placeholder') !== identity.placeholder) return false;
    function matchesText(content){
      return content?.slice(0, 160) === identity.text
        && (!identity.textHash || automaticAnchorId(content).slice(5) === identity.textHash);
    }
    if (identity.text && !matchesText(commentTargetContent(node)) && !matchesText(regionContent(node))
      && !matchesText(regionContent(node, identity))) {
      if (identity.textHash) return false;
      // A counter may change on a keyed control. Keep row labels and action text strict.
      var counter = /^(.+?)\\s+[(（]?[0-9]+[)）]?$/;
      var prefix = identity.text.match(counter)?.[1];
      if (!prefix || !identity.key || identity.textHash || node.localName !== 'button'
        || !['id','data-comment-key','data-testid'].includes(identity.key.attribute)
        || recordKeys(node).length || node.closest('tr,li,[role="row"],[role="listitem"]')
        || commentTargetText(node).match(counter)?.[1] !== prefix) return false;
    }
    if (identity.detailHash) {
      var snapshot = detailSnapshot(node);
      if (!snapshot || detailHash(snapshot) !== identity.detailHash) return false;
    }
    if (!identity.label && !identity.text && !identity.placeholder && node.matches('button,[role="button"]') && commentLabel(node)) return false;
    return !!(identity.key || identity.text || identity.placeholder || identity.label || identity.resourceHash);
  }
  function resolveCommentFingerprint(identity){
    if (!identity || typeof identity.selector !== 'string') return null;
    var key = identity.key;
    try {
      var candidates = key && fingerprintKeyAttributes.includes(key.attribute)
        ? Array.from(document.querySelectorAll('[' + key.attribute + ']')).filter(function(node){ return node.getAttribute(key.attribute) === key.value; })
        : document.querySelectorAll(identity.selector);
      var node = candidates.length === 1 && candidates[0];
      return matchesFingerprint(node, identity) ? node : null;
    } catch (_) { return null; }
  }
  function scopeTargets(root, identity, kind){
    return Array.from(root.getElementsByTagName(identity.tag)).filter(function(node){
      return matchesFingerprint(node, identity) && (kind === 'scope' ? !commentElementHidden(node) : commentElementRendered(node));
    });
  }
  function uniqueScopeTarget(root, identity, kind){
    var matches = scopeTargets(root, identity, kind);
    return matches.length === 1 ? matches[0] : null;
  }
  function distinctCommentGroup(el, target, root = document){
    for (var parent = el.parentElement; parent && parent !== document.body && parent !== root; parent = parent.parentElement) {
      var group = commentFingerprint(parent);
      if (!group || !group.key && (!group.text || group.text === target.text || group.text.length === 160)) continue;
      if (uniqueScopeTarget(root, group, 'scope') === parent && uniqueScopeTarget(parent, target) === el) return group;
    }
    return null;
  }
  function scopeIdentity(node){
    var selector = domSelectorFor(node);
    if (!selector || selector.length > 1024) return;
    var scope = { selector:selector, tag:node.localName };
    for (var attribute of ['data-comment-key', ...recordAttributes, 'id']) {
      var value = node.getAttribute(attribute);
      if (value && value.length <= 180 && !hui.generatedFieldId(node.localName, value)) {
        scope.key = { attribute:attribute, value:value };
        break;
      }
    }
    return scope;
  }
  function scopeElement(scope){
    if (!scope) return null;
    var node = scope.key ? resolveCommentFingerprint({ tag:scope.tag, key:scope.key, selector:scope.selector }) : queryCommentElement(scope.selector);
    return node?.localName === scope.tag && !commentElementHidden(node) ? node : null;
  }
  function recordKey(node){
    for (var attribute of recordAttributes) {
      var key = node.getAttribute(attribute);
      if (key && key.length <= 180) return attribute + ':' + key;
    }
    var key = hui.itemKey(node);
    return key && 'vue:' + key;
  }
  function containsRecordKey(text, key){
    var value = key.slice(key.indexOf(':') + 1);
    return value.length >= 3 && !!text?.split(/[^\\p{L}\\p{N}_-]+/u).includes(value);
  }
  function detailHasKey(root, key){
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      var text = walker.currentNode.nodeValue;
      if ((containsRecordKey(text, key) || text.trim() === key.slice(key.indexOf(':') + 1))
        && !commentElementHidden(walker.currentNode.parentElement)) return true;
    }
    return false;
  }
  var selectedRecord = ':is([aria-current="true"], [aria-selected="true"]):not([role="tab"])';
  function controlledIds(control){
    return control.getAttribute('aria-controls')?.trim().split(/\\s+/).filter(Boolean) || [];
  }
  function controlsRegion(control, root){
    return !!root.id && controlledIds(control).includes(root.id);
  }
  function recordList(current){
    var group = current.parentElement.closest('[role="list"],[role="listbox"],[role="tree"],[role="grid"],ul,ol,nav');
    return group || current.parentElement;
  }
  function recordItems(list){
    return Array.from(list.querySelectorAll('[aria-current],[aria-selected],[aria-controls]')).filter(function(item){
      return recordList(item) === list && recordKey(item) && !commentElementHidden(item);
    });
  }
  function recordOwner(root, previousText){
    var candidates = [];
    for (var current of document.querySelectorAll(selectedRecord)) {
      if (root.contains(current) || current.contains(root) || commentElementHidden(current)) continue;
      var linked = controlsRegion(current, root);
      var key = recordKey(current);
      if (!key && linked) return false;
      if (!key) continue;
      var identified = detailHasKey(root, key);
      if (!linked && !identified) continue;
      var collection = recordList(current);
      var list = scopeIdentity(collection), scope = scopeIdentity(root);
      if (!list || !scope) return false;
      var peers = new Set(recordItems(collection).map(recordKey));
      if (linked) {
        for (var peer of document.querySelectorAll('[aria-controls]')) {
          if (peer !== current && controlsRegion(peer, root) && recordKey(peer) && !commentElementHidden(peer)) peers.add(recordKey(peer));
        }
      }
      if (Array.from(peers).some(function(peer){ return peer !== key && detailHasKey(root, peer); })) return false;
      if (previousText) {
        var matches = Array.from(peers).filter(function(value){ return containsRecordKey(previousText, value); });
        if (matches.length !== 1) return false;
        key = matches[0];
      }
      var record = { key:key, list:list, tag:current.localName, link:linked ? 'controls' : 'text' };
      record.listKeys = recordKeys(current.parentElement);
      record.detailKeys = recordKeys(root);
      if (record.listKeys.length > 25 || record.detailKeys.length > 25) return false;
      if (linked && identified) record.detailKey = true;
      candidates.push({ root:scope, record:record });
    }
    return candidates.length > 1 ? false : candidates[0];
  }
  function recordPath(element, boundary){
    var path = [];
    for (var node = element; node && node !== boundary && node !== document.body; node = node.parentElement) {
      var key = recordKey(node);
      if (key) path.unshift({ key:key, node:node });
    }
    return path;
  }
  function recordKeys(element, boundary){
    return recordPath(element, boundary).map(function(entry){ return entry.key; });
  }
  function sameKeys(saved, live){
    return JSON.stringify(saved || []) === JSON.stringify(live || []);
  }
  function linkedRecord(element, popup){
    if (!document.querySelector(selectedRecord)) return;
    var region;
    for (var current of document.querySelectorAll(selectedRecord + '[aria-controls]')) {
      if (commentElementHidden(current)) continue;
      for (var id of controlledIds(current)) {
        var controlled = document.getElementById(id);
        if (controlled?.contains(element) && !controlled.contains(current) && (!popup || popup.contains(controlled))) {
          if (!uniqueDisplayId(controlled) || region && region !== controlled) return false;
          region = controlled;
        }
      }
    }
    // Prefer declared regions, but the same record identifier can also link
    // a detail rendered in an otherwise unmarked container.
    var boundary = region || element.closest('section,article,[role="region"],[aria-labelledby]');
    var linked;
    if (boundary && (!popup || popup.contains(boundary))) {
      linked = recordOwner(boundary);
      if (linked !== undefined || region) return linked;
    }
    for (var ancestor = element.parentElement; ancestor && ancestor !== document.body
      && (!popup || popup.contains(ancestor)); ancestor = ancestor.parentElement) {
      if (ancestor === boundary) continue;
      linked = recordOwner(ancestor);
      if (linked !== undefined) return linked;
    }
  }
  function captureOwner(element){
    var linked = linkedRecord(element);
    if (linked === false) return false;
    var boundary = linked && scopeElement(linked.root);
    if (linked && !boundary) return false;
    var path = recordPath(element, boundary);
    if (!boundary) boundary = (path[0]?.node || element).parentElement?.closest(
      'section[id],article[id],[role="region"][id],[data-comment-key],[data-comment-container],main[id],form[id]');
    if (!path.length) {
      if (linked) return linked;
      var root = boundary && scopeIdentity(boundary);
      if (root?.key) return { root:root };
      return;
    }
    // A key identifies one child of its collection, not a global record.
    var first = path[0].node;
    if (!boundary) boundary = first.parentElement?.closest('section,article,[role="region"],main,form') || first.parentElement;
    if (boundary === document.body && first !== element && !path[0].key.startsWith('vue:')) {
      boundary = first;
      path.shift();
    }
    var scope = linked?.root || (boundary === document.body ? { selector:'body', tag:'body' } : scopeIdentity(boundary));
    if (!scope || path.length > 25) return false;
    var owner = linked || { root:scope };
    var local = path.pop();
    if (local) {
      owner.itemKey = local.key;
      if (local.node === element) owner.itemSelf = true;
      owner.parentKeys = path.map(function(entry){ return entry.key; });
    }
    return owner;
  }
  function readRecordOwner(owner){
    var root = scopeElement(owner.root);
    if (!root) return { status:'stateMismatch' };
    var record = owner.record;
    if (record) {
      var list = scopeElement(record.list);
      if (!list) return { status:'stateMismatch' };
      var live = recordOwner(root);
      if (live === false) return { status:'ownerAmbiguous' };
      if (!live || scopeElement(live.record.list) !== list || live.record.link !== record.link
        || record.detailKey && !live.record.detailKey) return { status:'stateMismatch' };
      var matches = recordItems(list).filter(function(item){
        return item.localName === record.tag && recordKey(item) === record.key;
      });
      if (matches.length > 1) return { status:'ownerAmbiguous' };
      var control = matches[0];
      if (!control || record.link === 'controls' && !controlsRegion(control, root)
        || !sameKeys(record.listKeys, recordKeys(control.parentElement))
        || !sameKeys(record.detailKeys, live.record.detailKeys)) return { status:'stateMismatch' };
      if (!control.matches(selectedRecord) || live.record.key !== record.key) return { status:'stateMismatch', control:control };
    }
    return { status:'verified', root:root };
  }
  function readOwner(owner, opener){
    var record = readRecordOwner(owner);
    if (!record.root) return record;
    var root = record.root;
    if (owner.itemKey) {
      var items = Array.from(root.querySelectorAll('*')).filter(function(item){
        if (recordKey(item) !== owner.itemKey) return false;
        if (owner.itemSelf && opener?.key && (item.localName !== opener.tag || !matchesAttributes(item, opener)
          || item.getAttribute(opener.key.attribute) !== opener.key.value || displayCaption(item) !== opener.text)) return false;
        return sameKeys(owner.parentKeys, recordKeys(item.parentElement, root));
      });
      if (items.length !== 1) return { status:items.length ? 'ownerAmbiguous' : 'stateMismatch' };
      root = items[0];
    }
    return { status:'verified', root:root };
  }
  async function restoreOwner(owner, evidence, revision, homeOnly, signal){
    // The selected record can be confirmed before its conditional fields exist.
    var binding = readRecordOwner(owner), control = binding.control;
    if (!control || !homeOnly || signal.aborted || revision !== artifactSourceRevision || activeCommentModal()
      || !commentViewMatches(evidence, activeCommentPage())
      || !control.matches('button') || !validDisplayTrigger(control)
      || !commentElementRendered(control)) return binding.status;
    activateDisplayControl(control, 'click', true);
    var deadline = Date.now() + commentRenderWait;
    do {
      await nextGeometrySample();
      if (signal.aborted) return 'cancelled';
      binding = readRecordOwner(owner);
      if (binding.status !== 'stateMismatch') return binding.status;
    } while (Date.now() < deadline);
    return 'renderTimeout';
  }
  function detailFingerprint(element){
    var identity = commentFingerprint(element, true);
    var snapshot = identity?.text && detailSnapshot(element);
    if (snapshot) identity.detailHash = detailHash(snapshot);
    return identity;
  }
  function captureCommentReference(element, point, page){
    function offsets(x, y, width, height){
      return { x:Math.min(1, Math.max(0, x / (width || 1))), y:Math.min(1, Math.max(0, y / (height || 1))) };
    }
    var ancestors = [];
    for (var parent = element.parentElement; parent && parent !== document.body && ancestors.length < 24; parent = parent.parentElement) {
      var identity = detailFingerprint(parent);
      if (!identity || resolveCommentFingerprint(identity) !== parent) continue;
      var rect = parent.getBoundingClientRect();
      if (rect.width && rect.height) ancestors.push({ identity:identity, anchorOffset:offsets(point.x - rect.left, point.y - rect.top, rect.width, rect.height) });
    }
    var view = { pageId:commentPageId(page) || undefined, hash:commentHash(), tabs:activeCommentTabs() };
    if (applicationDocument && displayRoute()) view.route = displayRoute();
    var choices = owningDisplayPopup(element) ? [] : captureChoices(element);
    if (choices.length) view.choices = choices;
    return { view:view, fingerprint:detailFingerprint(element),
      ancestorChain:ancestors, viewportOffset:offsets(point.x, point.y, window.innerWidth, window.innerHeight) };
  }
  var choiceGroups = 'fieldset, [role="group"][aria-label], [role="radiogroup"], .el-radio-group, .h-radio-group';
  function choiceBinding(group){
    var radio = group.matches('fieldset, [role="radiogroup"], .el-radio-group, .h-radio-group');
    var native = radio && !group.querySelector('[role="radio"]');
    var owner = group.closest(radio ? 'form,[role="form"]' : 'section, article, [role="region"], [data-comment-container]');
    if (!owner && group.parentElement !== document.body) owner = group.parentElement;
    if (!owner || commentElementHidden(group)) return null;
    var label = group.querySelector(':scope > legend') || group.closest(hui.selectors.formGroup)?.querySelector('label');
    var name = group.getAttribute('aria-label') || (label && commentTargetText(label));
    if (!name?.trim() || name.length >= 160) return null;
    var fields = Array.from(group.querySelectorAll(native ? 'input[type="radio"]' : radio ? '[role="radio"]' : 'button[aria-pressed]'));
    if (fields.length < 2 || fields.length > 32 || fields.some(function(field){
      return field.closest(choiceGroups) !== group
        || native && (!field.name || field.name !== fields[0].name || field.form !== fields[0].form);
    })) return null;
    var options = fields.map(function(field){
      if (!native) return commentTargetText(field);
      return field.getAttribute('aria-label') || (field.labels?.length === 1 && commentTargetText(field.labels[0]));
    });
    var selected = fields.filter(function(field){ return native ? field.checked : field.getAttribute(radio ? 'aria-checked' : 'aria-pressed') === 'true'; });
    if (selected.length !== 1 || new Set(options).size !== options.length
      || options.some(function(option){ return !option || option.length >= 160; })) return null;
    return { group:group, owner:owner, fields:fields, choice:{ kind:radio ? 'radio' : 'filter', group:name, options:options, value:options[fields.indexOf(selected[0])] } };
  }
  var choiceObservations = new WeakMap();
  var pendingChoice;
  var choiceTargets = 'input,textarea,button,[role="button"],[role="combobox"],[aria-haspopup],[data-key],[data-row-key],' + hui.selectors.fields;
  function observeChoiceEffect(target){
    pendingChoice = null;
    var group = target?.closest?.(choiceGroups);
    var binding = group && choiceBinding(group);
    if (!binding) return;
    choiceObservations.delete(group);
    var before = new WeakMap();
    var targets = binding.choice.kind === 'filter' ? '*' : choiceTargets;
    for (var node of binding.owner.querySelectorAll(targets)) {
      before.set(node, node.getAttribute('placeholder'));
    }
    pendingChoice = { group:group, before:before, targets:targets, value:binding.choice.value, until:Date.now() + commentRenderWait };
  }
  function confirmChoiceEffect(){
    if (!pendingChoice) return;
    var pending = pendingChoice;
    if (Date.now() > pending.until || !pending.group.isConnected) {
      pendingChoice = null;
      return;
    }
    var binding = choiceBinding(pending.group);
    if (!binding || binding.choice.value === pending.value) return;
    var changes = new WeakMap();
    for (var node of binding.owner.querySelectorAll(pending.targets)) {
      var placeholder = node.getAttribute('placeholder');
      if (!pending.before.has(node) || pending.before.get(node) !== placeholder) changes.set(node, placeholder);
    }
    choiceObservations.set(pending.group, { changes:changes, value:binding.choice.value });
    pendingChoice = null;
  }
  function choiceControls(binding, element){
    return binding.fields.concat(binding.group).some(function(control){
      return controlledIds(control).some(function(id){
        var region = document.getElementById(id);
        return region?.contains(element) && uniqueDisplayId(region);
      });
    });
  }
  function captureChoices(element){
    if (element.closest('[role="radio"],input[type="radio"],button[aria-pressed]')) return [];
    confirmChoiceEffect();
    var choices = [];
    for (var group of document.querySelectorAll(choiceGroups)) {
      var observed = choiceObservations.get(group);
      if (!observed && !group.hasAttribute('aria-controls') && !group.querySelector('[aria-controls]')) continue;
      var binding = choiceBinding(group);
      if (!binding || binding.choice.kind === 'filter' && !binding.owner.contains(element)) continue;
      if (!choiceControls(binding, element) && !(binding.owner.contains(element) && observed?.value === binding.choice.value
        && observed.changes.get(element) === element.getAttribute('placeholder'))) continue;
      var scope = scopeIdentity(binding.owner);
      if (scope) choices.push(Object.assign({}, binding.choice, { scope:scope }));
    }
    return choices;
  }
  function resolveChoice(choice, target){
    var scope = choice.scope ? scopeElement(choice.scope) : document;
    if (!scope) return { status:'stateMismatch' };
    var matches = Array.from(scope.querySelectorAll(choiceGroups)).map(choiceBinding).filter(function(binding){
      return binding && binding.choice.kind === choice.kind && binding.choice.group === choice.group
        && (!choice.scope || binding.owner === scope)
        && binding.choice.options.length === choice.options.length && binding.choice.options.every(function(value){ return choice.options.includes(value); });
    });
    if (matches.length !== 1) return { status:matches.length ? 'entryAmbiguous' : 'missingEntry' };
    var binding = matches[0];
    if (target && !binding.owner.contains(target) && !choiceControls(binding, target)) return { status:'ownerAmbiguous' };
    var control = binding.fields[binding.choice.options.indexOf(choice.value)];
    return { status:binding.choice.value === choice.value ? 'verified' : 'stateMismatch', control:control };
  }
  function choicesMatch(view, target){
    var saved = view?.choices || [];
    if (target && captureChoices(target).some(function(current){
      return current.kind === 'radio' && !saved.some(function(choice){
        return choice.kind === current.kind && choice.group === current.group && choice.value === current.value
          && (!choice.scope || scopeElement(choice.scope) === scopeElement(current.scope));
      });
    })) return false;
    return saved.every(function(choice){
      if (choice.kind === 'filter' && target) return !choice.scope || !!scopeElement(choice.scope)?.contains(target);
      return resolveChoice(choice, target).status === 'verified';
    });
  }
  async function restoreChoices(evidence, homeOnly, signal){
    for (var choice of evidence.view.choices) {
      if (choice.kind === 'filter' && findArtifactAnchor(evidence, activeCommentPage())) continue;
      if (evidence.owner && readRecordOwner(evidence.owner).status !== 'verified') return 'stateMismatch';
      var binding = resolveChoice(choice);
      if (binding.status === 'verified') continue;
      if (binding.status !== 'stateMismatch') return binding.status;
      var control = binding.control;
      if (!homeOnly || evidence.sourceRevision !== artifactSourceRevision || !commentViewMatches(evidence, activeCommentPage())
        || !control || !commentElementRendered(control) || control.closest('[inert], [aria-disabled="true"], :disabled')
        || control.matches(hui.selectors.disabled) || activeCommentModal() || signal.aborted) return 'stateMismatch';
      if (!choice.scope) return 'stateMismatch';
      if (choice.kind === 'radio' && !control.matches('label, [role="radio"], input[type="radio"]:enabled')) return 'stateMismatch';
      if (control.control && (!control.contains(control.control) || !control.control.matches('input[type="radio"]:enabled'))) return 'stateMismatch';
      control.click();
      var deadline = Date.now() + commentRenderWait;
      do {
        await nextGeometrySample();
        if (signal.aborted) return 'cancelled';
        binding = resolveChoice(choice);
      } while (binding.status !== 'verified' && Date.now() < deadline);
      if (binding.status !== 'verified') return 'renderTimeout';
      artifactProjectionDirty = true;
    }
    var entry = popupEntry(evidence.display);
    var target = entry ? resolveDisplayStep(entry, null) : findArtifactAnchor(evidence, activeCommentPage());
    return choicesMatch(evidence.view, target) ? 'verified' : 'stateMismatch';
  }
  var tabControl = '[role="tab"], [role="tablist"] button[aria-controls]';
  var viewControl = tabControl + ', :is(nav, [role="navigation"], [role="tablist"]) > button[id]';
  var viewGroup = '[role="tablist"], nav, [role="navigation"]';
  var declaredSelection = '[role="tab"][aria-selected="true"], [data-comment-tab-active]';
  var observedPanels = new WeakMap();
  function uniqueDisplayId(node){
    return node?.id && declaredNodes('id', node.id).length === 1;
  }
  function panelGroup(tab){
    var group = tab?.closest(viewGroup);
    if (!group || !tab.matches(viewControl)) return null;
    var controls = Array.from(group.querySelectorAll(viewControl)).filter(function(node){
      return node.closest(viewGroup) === group;
    });
    if (controls.length < 2 || !controls.every(uniqueDisplayId)) return null;
    // Plain navigation has no semantic pairing. Only a witnessed exchange
    // between sibling regions can bind a control to one of them.
    if (!group.matches('[role="tablist"]')) {
      var regions = Array.from(group.parentElement.children).filter(function(node){
        return node !== group && node.id && !node.matches(displayTriggerSelector + ', ' + displayPopupSelector);
      });
      if (regions.length !== controls.length || !regions.every(uniqueDisplayId)) return null;
      return { controls:controls, panels:regions, observedOnly:true };
    }
    for (var root = group.parentElement; root; root = root.parentElement) {
      var panels = Array.from(root.querySelectorAll('[role="tabpanel"]')).filter(function(node){
        return node.parentElement.closest('[role="tabpanel"]') === group.closest('[role="tabpanel"]');
      });
      if (!panels.length) continue;
      if (panels.length !== controls.length || !panels.every(uniqueDisplayId)
        || Array.from(root.querySelectorAll('[role="tablist"]')).some(function(other){
          return other !== group && !panels.some(function(panel){ return panel.contains(other); });
        })) return null;
      return { controls:controls, panels:panels };
    }
    return null;
  }
  function compatiblePanel(tab, panel){
    return (!tab.hasAttribute('aria-controls') || tab.getAttribute('aria-controls') === panel.id)
      && (!panel.hasAttribute('aria-labelledby') || panel.getAttribute('aria-labelledby') === tab.id);
  }
  // A key is evidence only when it uniquely pairs every peer, regardless of
  // DOM order. Never infer the destination from a position or a CSS class.
  function keyedPanels(group){
    var pairs = new Map();
    var used = new Set();
    function tokens(node){ return node.id.split(/[^a-zA-Z0-9]+/).filter(Boolean); }
    for (var control of group.controls) {
      var keys = tokens(control).filter(function(key){
        return !group.controls.some(function(peer){ return peer !== control && tokens(peer).includes(key); });
      });
      var matches = group.panels.filter(function(panel){
        return tokens(panel).some(function(key){ return keys.includes(key); });
      });
      var panel = matches[0];
      if (matches.length !== 1 || used.has(panel) || !compatiblePanel(control, panel)) return null;
      pairs.set(control, panel);
      used.add(panel);
    }
    return pairs;
  }
  function displayTabPanel(tab, group){
    if (!tab?.matches?.(viewControl) || !uniqueDisplayId(tab)) return null;
    var id = tab.getAttribute('aria-controls');
    if (id) {
      var targets = declaredNodes('id', id);
      return targets.length === 1 && (targets[0].matches('[role="tabpanel"]') || observedPanels.get(tab) === targets[0])
        && compatiblePanel(tab, targets[0]) ? targets[0] : null;
    }
    if (group === undefined) group = panelGroup(tab);
    if (!group) return null;
    var labelled = group.panels.filter(function(panel){ return panel.getAttribute('aria-labelledby') === tab.id; });
    if (labelled.length) return labelled.length === 1 ? labelled[0] : null;
    var seen = observedPanels.get(tab);
    if (group.panels.includes(seen) && compatiblePanel(tab, seen)) return seen;
    if (group.observedOnly || !tab.matches(tabControl)) return null;
    if (group.pairs === undefined) group.pairs = keyedPanels(group);
    return group.pairs?.get(tab) || null;
  }
  function visiblePeer(group){
    var visible = group?.panels.filter(function(panel){ return !commentElementHidden(panel); });
    return visible?.length === 1 ? visible[0] : null;
  }
  function observePanelSwitch(gesture){
    if (!gesture.previousPanel) return;
    var tab = gesture.control, group = panelGroup(tab);
    var next = visiblePeer(group);
    if (!next || next === gesture.previousPanel || !group.panels.includes(gesture.previousPanel)
      || !compatiblePanel(tab, next)) return;
    observedPanels.set(tab, next);
  }
  function panelEvidence(tab){
    var panel = displayTabPanel(tab);
    if (panel && !commentElementHidden(panel)) return { selector:commentStatePath(panel), tag:panel.localName,
      key:{ attribute:'id', value:panel.id } };
  }
  function visibleStepPanel(step){
    var key = step.container.key;
    var panels = key?.attribute === 'id' && declaredNodes('id', key.value);
    return panels?.length === 1 && panels[0].localName === step.container.tag && !commentElementHidden(panels[0]);
  }
  function tabIdentity(control){
    return control.getAttribute('data-comment-tab-key') || control.id;
  }
  // A shared tabpanel names the current tab until the next selection commits.
  // Accept that association only for navigation, never for the final match.
  function sharedTabPanel(tab){
    var group = tab?.closest('[role="tablist"]');
    if (!group || !tab.matches(tabControl) || !uniqueDisplayId(tab) || tab.matches(declaredSelection)) return;
    var selected = Array.from(group.querySelectorAll(declaredSelection)).filter(function(peer){
      return peer.closest('[role="tablist"]') === group;
    });
    var active = selected.length === 1 && selected[0];
    var panel = active && displayTabPanel(active);
    if (panel && panel.getAttribute('aria-labelledby') === active.id
      && active.getAttribute('aria-controls') === panel.id && tab.getAttribute('aria-controls') === panel.id) return panel;
  }
  function verifyPanelStep(step, control, sameSource, beforeSwitch){
    if (!step.container) return true;
    if (!step.view.tabs?.includes(tabIdentity(control))) return false;
    var key = step.container.key;
    if (key?.attribute !== 'id' || !control.matches(viewControl)) return false;
    var panel = displayTabPanel(control) || beforeSwitch && sameSource && sharedTabPanel(control);
    if (panel) return panel.id === key.value && panel.localName === step.container.tag;
    // A rebuilt document must independently confirm the relationship.
    if (!sameSource) return false;
    // A lazy tab mounts its declared panel only after activation.
    if (control.matches(tabControl) && control.getAttribute('aria-controls') === key.value
      && !declaredNodes('id', key.value).length) return true;
    var group = panelGroup(control);
    panel = group?.panels.find(function(node){ return node.id === key.value && node.localName === step.container.tag; });
    if (!panel || !compatiblePanel(control, panel) || !visiblePeer(group)) return false;
    if (group.controls.some(function(peer){
      return peer !== control && displayTabPanel(peer, group) === panel;
    })) return false;
    observedPanels.set(control, panel);
    return true;
  }
  function activeEmptyPanel(tab, panel, group){
    // Some tab strips render the data outside their empty, hidden panel wrapper.
    // Require the selected control and its uniquely paired panel to agree.
    return group && !panel.children.length && !panel.textContent.trim()
      && !panel.hidden && panel.style.display !== 'none' && !panel.matches('[aria-hidden="true"]')
      && group.panels.every(function(peer){ return peer === panel || peer.hidden || peer.style.display === 'none'; })
      && (tab.matches(declaredSelection) || tab.matches('[role="tab"][tabindex="0"]:not([aria-selected="false"])')
        && group.controls.every(function(peer){ return peer === tab || peer.getAttribute('tabindex') === '-1'; }));
  }
  function activeCommentTabs(declaredOnly){
    var groups = new Map();
    return Array.from(document.querySelectorAll(declaredOnly ? declaredSelection : viewControl + ', [data-comment-tab-active]'))
      .filter(function(tab){
        if (!declaredOnly && !observedPanels.has(tab) && !tab.matches(tabControl + ', [data-comment-tab-active]')) return false;
        if (!commentElementRendered(tab)) return false;
        if (declaredOnly) return true;
        var list = tab.closest(viewGroup);
        if (list && !groups.has(list)) groups.set(list, panelGroup(tab));
        var panel = displayTabPanel(tab, groups.get(list));
        return panel ? !commentElementHidden(panel) || activeEmptyPanel(tab, panel, groups.get(list)) : tab.matches(declaredSelection);
      })
      .map(tabIdentity)
      .filter(function(id){ return declaredMarkerKey.test(id); }).sort().slice(0, 24);
  }
  function commentPageMatches(reference, page){
    var view = reference?.view;
    if (!view || (view.pageId || null) !== commentPageId(page)) return false;
    if (view.route && view.route !== displayRoute()) return false;
    if (view.hash === commentHash()) return true;
    // The compact anchor view omits the landmark recorded with its display path.
    var display = reference.display?.view || view;
    return display.hash === view.hash && display.pageId === view.pageId && matchesSectionFragment(display);
  }
  function commentViewMatches(reference, page){
    if (!commentPageMatches(reference, page)) return false;
    var view = reference.view;
    if (!view.tabs) return true;
    var active = activeCommentTabs();
    // Legacy captures only listed explicitly declared selections.
    return JSON.stringify(view.tabs) === JSON.stringify(active)
      || view.tabs.length < active.length && view.tabs.every(function(id){ return active.includes(id); })
        && JSON.stringify(view.tabs) === JSON.stringify(activeCommentTabs(true));
  }
  var displayDialogSelector = 'dialog, [role="dialog"], [role="alertdialog"], [aria-modal="true"], ' + hui.selectors.dialogs;
  var floatingDisplaySelector = [displayDialogSelector, '[role="menu"], [role="listbox"], [popover], [role="tooltip"]',
    hui.selectors.selectMenus, hui.selectors.menus, hui.selectors.popovers].join(', ');
  var displayPopupSelector = floatingDisplaySelector + ', details';
  var displayOptionSelector = '[role="option"], [role^="menuitem"], ' + hui.selectors.options;
  var clickTriggerSelector = [hui.selectors.fields, hui.selectors.picker,
    '[role="combobox"], [aria-expanded], [aria-haspopup], [aria-controls], [aria-describedby], [popovertarget], [commandfor], [data-od-page-link], [role="tab"], [role^="menuitem"], button, a[href], [role="button"], summary'].join(', ');
  var displayTriggerSelector = clickTriggerSelector + ', ' + hui.selectors.hovers;
  // HUI marks every overflow-enabled cell, even when the text fits. Keep
  // observing hover, but let clicks reach the picker unless an action owns them.
  clickTriggerSelector += ', :is(' + hui.selectors.hovers + '):not(td .cell.el-tooltip)';
  var displayOpenings = new WeakMap();
  var displayViewPaths = new Map();
  var inlineOpenings = new Map();
  var displayGestures = [];
  var pendingDialogNavigation;
  var displayReplayControl = null;
  var commentHomeView = null;
  var replayedFragment = null;
  var departedSection = null;
  var commentRenderWait = 1800;
  function displayRoute(){
    if (location.protocol !== 'http:' && location.protocol !== 'https:') return undefined;
    var url = new URL(location.href);
    stripTransientParameters(url);
    if (!applicationDocument) return url.pathname + url.search;
    url.searchParams.delete('odApplicationGeneration');
    // The preview lease and transport generation change when the document is reopened.
    return url.pathname.replace(/^\\/_od\\/[^/]+(?=\\/)/, '') + url.search;
  }
  function currentPageNavigation(){
    return Array.from(document.querySelectorAll('nav [aria-current="page"], [role="navigation"] [aria-current="page"]'))
      .filter(function(el){ return commentElementRendered(el) && !nativePageGroup(el); });
  }
  function displayLandmark(){
    var current = currentPageNavigation();
    var headings = current.length ? [] : Array.from(document.querySelectorAll('main h1, [role="main"] h1')).filter(function(el){
      return !owningDisplayPopup(el) && commentElementRendered(el);
    });
    var root = current.length === 1 ? current[0] : headings.length === 1 ? headings[0] : null;
    var landmark = root && (root.id || root.getAttribute('aria-label') || commentTargetText(root));
    return landmark ? landmark.slice(0, 160) : undefined;
  }
  function readDisplayView(){
    return { hash:commentHash(), pageId:commentPageId(activeCommentPage()) || undefined, tabs:activeCommentTabs(),
      route:displayRoute(), landmark:displayLandmark() };
  }
  function rememberCommentHome(view, interaction){
    // A shell can receive hover, focus or a replay request before its initial route mounts.
    if (!commentHomeView && (interaction || view.landmark || view.pageId || view.tabs.length)) commentHomeView = view;
  }
  function visibleSectionFragment(hash){
    if (!hash || hash[0] !== '#') return false;
    var targets = declaredNodes('id', hash.slice(1));
    return targets.length === 1 && !commentElementHidden(targets[0]) && !owningDisplayPopup(targets[0])
      && !!document.querySelector('a[href="' + hash + '"]:not([role="tab"])');
  }
  function sectionLeftView(hash){
    var targets = declaredNodes('id', hash.slice(1));
    return !targets.length || targets.length === 1 && commentElementHidden(targets[0]);
  }
  function matchesSectionFragment(view){
    // A section link can run before a reactive render mounts its destination.
    // Require independent page identity and never equate two different routes.
    if (!view.landmark && !view.pageId || view.route && view.route !== displayRoute()) return false;
    if (view.landmark && view.landmark !== displayLandmark()) return false;
    // A default tab can gain its declared fragment on the first visit back.
    // Only bridge an empty hash when the same selected tab owns a visible panel.
    if (view.tabs?.length && (view.hash === '' || !location.hash)) {
      var hash = view.hash || location.hash;
      var routes = hash.startsWith('#') ? declaredNodes('data-route', hash.slice(1)) : [];
      var tab = routes.length === 1 && routes[0];
      if (tab && tab.matches('[role="tab"][aria-selected="true"][aria-controls]')
        && view.tabs.includes(tabIdentity(tab)) && commentElementRendered(tab) && panelEvidence(tab)) return true;
    }
    if (!location.hash) return visibleSectionFragment(view.hash);
    // Conversely the old fragment can survive after replay leaves its section.
    return view.hash === '' && departedSection?.hash === location.hash
      && departedSection.landmark === view.landmark && departedSection.pageId === view.pageId
      && departedSection.route === displayRoute() && sectionLeftView(location.hash);
  }
  function identifiedDisplayView(view){
    return !!(view?.hash || view?.pageId || view?.route || view?.landmark || view?.tabs?.length);
  }
  function displayViewMatches(view){
    if (!commentViewMatches({ view:view }, activeCommentPage())) return false;
    if (!view.route && !view.landmark) return true;
    var current = readDisplayView();
    if (view.route && current.route !== view.route) return false;
    if (!view.landmark || current.landmark === view.landmark) return true;
    // Older captures used the selected navigation label instead of the heading.
    // Only accept that alias for a unique binding to the verified active page.
    if (!view.pageId) return false;
    var links = Array.from(document.querySelectorAll('nav *, [role="navigation"] *')).filter(function(item){
      return hui.navigationPageKey(item) === view.pageId && commentElementRendered(item);
    });
    return links.length === 1 && commentTargetText(links[0]) === view.landmark;
  }
  function popupLabel(el){
    var heading = el.querySelector(hui.selectors.title + ', [role="heading"], h1, h2, h3');
    return commentLabel(el) || el.getAttribute('title')?.trim().slice(0, 160) || (heading && commentTargetText(heading)) || undefined;
  }
  function displayCaption(el){
    var label = el.getAttribute('aria-label') || el.getAttribute('title');
    var heading = el.matches(displayPopupSelector) && el.querySelector(hui.selectors.title + ', [role="heading"], h1, h2, h3');
    var field = el.closest(hui.selectors.formGroup)?.querySelector('label');
    var fieldLabel = field && commentTargetText(field);
    // A select can contain the hidden option text until the menu moves under body.
    var selectLabel = el.matches(hui.selectors.fields + ', ' + hui.selectors.picker + ', [role="combobox"]') && fieldLabel;
    if (hui.control(el)?.setOpen) return (label || selectLabel || el.localName).trim().slice(0, 160);
    return (label || (heading && commentTargetText(heading)) || selectLabel || commentTargetText(el) || el.getAttribute('placeholder')
      || fieldLabel || el.getAttribute('role') || el.localName).trim().slice(0, 160);
  }
  function displayIdentity(el, controller){
    var existing = commentFingerprint(el);
    var label = el.getAttribute('aria-label');
    var key = existing?.key;
    // Mounted menu ids can change on every render. A labelled controller
    // and its verified popup stay associated across those remounts.
    if (key?.attribute === 'id') {
      var field = controller || el;
      var binding = hui.control(field);
      var caption = field.getAttribute('aria-label');
      if (binding?.kind === 'select' && (!controller || binding.popup === el)
        && caption && caption.length <= 180 && Array.from(document.getElementsByTagName(field.localName))
          .filter(function(peer){ return peer.getAttribute('aria-label') === caption; }).length === 1) key = undefined;
    }
    if (!key && label && label.length <= 180) key = { attribute:'aria-label', value:label };
    var selector = existing?.selector || domSelectorFor(el);
    return selector ? { selector:selector, tag:el.localName, key:key, text:displayCaption(el),
      label:el.matches(displayPopupSelector) ? popupLabel(el) : undefined, attributes:existing?.attributes } : null;
  }
  function displayPopupKind(el){
    if (el.matches(displayDialogSelector)) return 'dialog';
    return el.matches('[popover], details, [role="tooltip"], ' + hui.selectors.popovers) ? 'popover' : 'menu';
  }
  function owningDisplayPopup(el){
    var popup = el?.closest(displayPopupSelector);
    if (!popup) {
      for (var root = el; root; root = root.parentElement) {
        if (displayOpenings.has(root)) return root;
      }
    }
    if (!popup || popup.closest('[data-od-comment-alt-hint], [data-od-comment-history], [data-od-comment-pin-layer]')) return null;
    if (displayPopupKind(popup) === 'dialog') return popup.closest(hui.selectors.dialogs) || popup;
    return popup.closest(hui.selectors.selectMenus + ', ' + hui.selectors.pickerMenu) || popup;
  }
  function displayPopupVisible(el){
    return commentElementRendered(el)
      && (!el.matches('[popover]') || commentStateVisible(el, 'popover'))
      && (!el.matches('details') || el.open);
  }
  function visibleDisplayPopups({ forgetClosed = false, beforeGesture = false } = {}){
    return Array.from(document.querySelectorAll(displayPopupSelector)).filter(function(el){
      if (beforeGesture) rememberInlineCaptions(el);
      // A dialog node can be reopened by a different trigger after either a user or replay closes it.
      if (forgetClosed && displayOpenings.has(el) && !artifactOverlayRendered(el)) displayOpenings.delete(el);
      return owningDisplayPopup(el) === el && displayPopupVisible(el);
    });
  }
  function linkedDisplayPopup(control){
    var popup = hui.control(control)?.popup;
    if (popup?.matches?.(displayPopupSelector)) return owningDisplayPopup(popup);
    var menus = popup?.querySelectorAll?.('[role="listbox"]');
    if (menus?.length === 1) return menus[0];
    if (control.matches('summary')) return control.parentElement?.matches('details') ? control.parentElement : null;
    var ids = ['aria-controls', 'aria-owns', 'aria-describedby', 'popovertarget', 'commandfor'].flatMap(function(attr){
      return (control.getAttribute(attr) || '').split(/\\s+/).filter(Boolean);
    });
    var matches = Array.from(new Set(ids)).map(function(id){ return document.getElementById(id); })
      .filter(function(node){ return node?.matches(displayPopupSelector); });
    return matches.length === 1 ? owningDisplayPopup(matches[0]) : null;
  }
  function navigatesToPopup(step){
    return !!step?.view && step.kind !== 'view';
  }
  function navigationPopupMatches(step, control, popup){
    if (linkedDisplayPopup(control) === popup) return true;
    if (step.kind === 'dialog' && (step.ownerRegion || step.table)) {
      var row = hui.displayPrimaryRow(control.closest('tr, [role="row"]'));
      if (!row) return false;
      var peers = Array.from(row.parentElement.children);
      return artifactRowCells(row).some(function(text){
        return text && text !== step.trigger.text && detailHasKey(popup, text)
          && !peers.some(other => other !== row && artifactRowCells(other).includes(text));
      });
    }
    var title = popupLabel(popup);
    if (title && title === step.trigger.text) return true;
    // A record link can open a generically titled detail dialog. The same
    // identifier must occur on the control, in the route and in visible text.
    return step.kind === 'dialog' && Array.from(control.attributes).some(function(attr){
      return attr.name.startsWith('data-') && !attr.name.startsWith('data-od-')
        && /^[a-z0-9_-]{3,160}$/i.test(attr.value)
        && containsRecordKey(step.view.hash, attr.value) && detailHasKey(popup, attr.value);
    });
  }
  function controlForDisplayPopup(popup){
    var recorded = displayOpenings.get(popup);
    if (recorded?.control.isConnected || navigatesToPopup(recorded?.path[0])) return recorded.control;
    var trigger = hui.triggerFor(popup);
    if (trigger) return trigger;
    var owners = Array.from(document.querySelectorAll(hui.selectors.popupOwners + ', [role="combobox"], [aria-controls], [aria-owns], [aria-describedby], [popovertarget], [commandfor], summary'))
      .filter(function(control){ return !popup.contains(control) && linkedDisplayPopup(control) === popup; });
    if (popup.matches('details')) {
      var summary = popup.querySelector(':scope > summary');
      if (summary) owners.push(summary);
    }
    var unique = new Set(owners);
    return unique.size === 1 ? unique.values().next().value : null;
  }
  function displayPopupPath(popup, visited = new Set()){
    if (!popup || visited.has(popup) || visited.size >= 12) return [];
    visited.add(popup);
    var observed = displayOpenings.get(popup);
    if (observed?.control.isConnected || navigatesToPopup(observed?.path[0])) {
      var last = observed.path.at(-1);
      var step = { ...last, container:displayIdentity(popup, observed.control) };
      if (observed.hoverOwnerHash && !step.view && transparentDialogButton(observed.control)) {
        step.hoverOwnerHash = observed.hoverOwnerHash;
      }
      return observed.path.slice(0, -1).concat(step);
    }
    var control = controlForDisplayPopup(popup);
    var trigger = control && displayIdentity(control);
    var container = displayIdentity(popup, control);
    if (!trigger || !container) return [];
    var parent = owningDisplayPopup(control.parentElement);
    if (parent === popup) parent = owningDisplayPopup(popup.parentElement);
    var outer = displayPopupPath(parent, visited);
    if (parent && !outer.length) return [];
    return outer.concat(Object.assign({ kind:displayPopupKind(popup), action:'click', trigger:trigger, container:container }, displayTriggerOwner(control, trigger)));
  }
  function displayTriggerOwner(control, trigger){
    var header = control.closest('thead th, [role="columnheader"]');
    var column = header && commentFingerprint(header);
    if (column) return { owner:column };
    var row = control.closest('tr, [role="row"]');
    var primary = row && hui.displayPrimaryRow(row);
    var owner = primary && commentFingerprint(primary);
    var cell = row === control ? Array.from(row.children).find(function(child){
      return child.matches('td, [role="cell"], [role="gridcell"]') && commentTargetText(child);
    }) : control.closest('td, [role="cell"], [role="gridcell"]');
    var host = hui.tableHost(row);
    var grid = !host && row?.closest('table');
    if (cell && artifactSourceRevision && (host && hui.table(host) || grid && nativeTablePager(grid))) {
      var table = { sourceRevision:artifactSourceRevision };
      var scope = owningDisplayPopup(control.parentElement);
      var region = host && !scope && captureOwner(row.parentElement)?.root;
      if (region?.key) table.scope = region;
      if (!captureTableRow(table, row, cell, trigger, scope)) return { table:null };
      return { owner:owner, ownerRegion:hui.displayRowRegion(row), table:table };
    }
    if (owner) {
      if (!host && grid && !owner.key) {
        var key = labelledRowKey(row);
        if (key) openingRowKeys.set(owner, key);
      }
      return { owner:owner, ownerRegion:hui.displayRowRegion(row) };
    }
    if (uniqueScopeTarget(document, trigger) === control) return {};
    var group = distinctCommentGroup(control, trigger);
    return group ? { owner:group } : {};
  }
  function validDisplayTrigger(control, inline){
    return !!control?.isConnected && !control.closest('[inert], [aria-disabled="true"], :disabled')
      && !control.matches(hui.selectors.disabled)
      && (control.matches(displayTriggerSelector) || hui.control(control)?.setOpen || hui.control(control)?.directTrigger
        || inline && commentPointer.controlAt(control) === control);
  }
  function renderedDisplayTrigger(control, inline){
    return validDisplayTrigger(control, inline) && commentElementRendered(control);
  }
  function transparentDialogButton(control){
    if (!control.matches('button') || !validDisplayTrigger(control) || control.closest('[hidden],[aria-hidden="true"]')
      || commentElementHidden(control.parentElement)) return false;
    var style = getComputedStyle(control);
    var rect = control.getBoundingClientRect();
    return style.opacity === '0' && style.visibility === 'visible' && style.contentVisibility !== 'hidden'
      && rect.width > 0 && rect.height > 0;
  }
  function hoverOwnerHash(control){
    var parent = commentFingerprint(control.parentElement);
    if (!parent) return;
    // Identical siblings must remain ambiguous even if their DOM indices differ.
    delete parent.selector;
    return digestDisplay([displayNode(control).identity, parent]);
  }
  function compactDisplayTabSteps(steps){
    var result = [], previousGroup = null, previousView = null;
    for (var step of steps) {
      var tab = step.kind === 'view' && step.action === 'click' ? resolveDisplayStep(step, null) : null;
      var group = (displayTabPanel(tab) || sharedTabPanel(tab)) && tab.closest('[role="tablist"]');
      var view = step.view;
      var tabOnly = group && view.tabs?.includes(tabIdentity(tab));
      var otherView = tabOnly ? JSON.stringify([view.hash, view.pageId, view.route, view.landmark,
        view.tabs.filter(function(id){ return id !== tabIdentity(tab); })]) : null;
      // A later selection in the same tablist replaces the earlier one when
      // the rest of the view is unchanged.
      if (tabOnly && group === previousGroup && otherView === previousView) result.pop();
      result.push(step);
      previousGroup = tabOnly ? group : null;
      previousView = otherView;
    }
    return result;
  }
  function rememberDisplayPath(view, steps){
    // Keep one extra step to detect overflow instead of replaying a detached suffix.
    displayViewPaths.set(JSON.stringify(view), steps.slice(0, 17));
    if (displayViewPaths.size > 32) displayViewPaths.delete(displayViewPaths.keys().next().value);
  }
  function rememberDisplayOpening(popup, control, path, scope){
    var step = path.at(-1);
    if (!control.isConnected && !navigatesToPopup(step)) {
      if (scope && !scope.isConnected) return null;
      control = resolveDisplayStep(step, scope);
    }
    if (!control) return null;
    if (navigatesToPopup(step)) {
      // A shortcut that also opens a dialog is not a route back to the list.
      rememberDisplayPath(step.view, []);
    }
    var opening = { control:control, path:path };
    displayOpenings.set(popup, opening);
    artifactProjectionDirty = true;
    return opening;
  }
  // Capture the visible frontier before a trusted gesture. Only a newly
  // displayed branch can supply evidence; its depth and order are immaterial.
  function visibleBranches(control){
    var visible = new WeakSet([document.body]);
    for (var node of document.body.querySelectorAll('*')) {
      if (!visible.has(node.parentElement)) continue;
      // A transparent wrapper must not prune its rendered descendants.
      if (commentElementRendered(node)
        || getComputedStyle(node).display === 'contents' && !commentElementHidden(node)) visible.add(node);
    }
    // A reactive update may replace the entire branch containing the
    // control. Compare surviving content, not child offsets in that branch.
    var peers = new Set();
    for (var node = control; node && node !== document.body; node = node.parentElement) {
      for (var peer of node.parentElement.children) {
        if (peer !== node && visible.has(peer)) peers.add(commentTargetText(peer));
      }
    }
    return { visible:visible, peers:peers };
  }
  function inlineTrigger(identity, scope){
    var candidates = Array.from((scope || document).getElementsByTagName(identity.tag)).filter(function(control){
      if (identity.key && control.getAttribute(identity.key.attribute) !== identity.key.value) return false;
      return owningDisplayPopup(control) === scope && inlineControl(control) && displayCaption(control) === identity.text;
    });
    return candidates.length === 1 ? candidates[0] : null;
  }
  function inlineControl(control){
    return renderedDisplayTrigger(control, true);
  }
  function rememberInlineOpening(panel, control, trigger, action){
    inlineOpenings.set(domSelectorFor(panel), { action:action, trigger:trigger, control:control, panel:panel, text:commentTargetText(panel), view:readDisplayView() });
    if (inlineOpenings.size > 32) inlineOpenings.delete(inlineOpenings.keys().next().value);
  }
  function observeInlineOpening(gesture){
    if (!gesture.panels) return;
    var control = gesture.control.isConnected ? gesture.control : queryCommentElement(gesture.trigger.selector);
    if (!control || control.localName !== gesture.trigger.tag) return;
    var opened = [], snapshot = gesture.panels;
    for (var node of document.body.querySelectorAll('*')) {
      if (snapshot.visible.has(node) || node.contains(control) || control.contains(node)) continue;
      if (!snapshot.visible.has(node.parentElement)
        && (!node.parentElement.contains(control) || snapshot.peers.has(commentTargetText(node)))) continue;
      // Native select options can have text and visible styles but no rendered box.
      if (!commentTargetText(node) || !commentElementRendered(node)
        || owningDisplayPopup(node) !== gesture.parent || node.closest(transientNotice)
        || node.closest('[data-od-comment-alt-hint], [data-od-comment-history], [data-od-comment-pin-layer]')) continue;
      opened.push(node);
    }
    if (!opened.length) return;
    gesture.panels = null;
    if (opened.length !== 1) return;
    var panel = opened[0];
    var linked = uniqueDisplayId(panel) && displayGestures.find(function(candidate){
      return candidate.parent === gesture.parent && snapshot.visible.has(candidate.control)
        && candidate.control.getAttribute('aria-controls') === panel.id && inlineControl(candidate.control);
    });
    if (linked) { gesture = linked; control = linked.control; }
    rememberInlineOpening(panel, control, gesture.trigger, gesture.action);
  }
  // Tab panels have a verified id. Inline panels use the observed path and
  // content because both the control caption and the subtree may be replaced.
  function inlinePanelStep(step){
    return step.kind === 'view' && step.container?.text && !step.container.key;
  }
  function visibleInlinePanel(container, scope){
    // The old path may now refer to a different branch. A replacement
    // must have unique content, and its target is checked within it.
    return uniqueScopeTarget(scope || document, container, 'scope');
  }
  function inlinePanelSteps(el, view, choices){
    var steps = [];
    if (!inlineOpenings.size) return steps;
    var scope = owningDisplayPopup(el);
    for (var panel = el; panel && panel !== scope && panel !== document.body; panel = panel.parentElement) {
      var selector = domSelectorFor(panel), opening = inlineOpenings.get(selector);
      if (!opening) continue;
      if (choices?.some(function(choice){ return resolveChoice(choice, el).control === opening.control; })) continue;
      var trigger = opening.trigger;
      // A branch can appear a frame before the same action finishes navigating.
      if (opening.panel !== panel || !opening.control.isConnected || !displayViewMatches(opening.view) || !commentTargetText(panel)) continue;
      steps.unshift({ kind:'view', action:opening.action, view:view, trigger:trigger,
        container:{ selector:selector, tag:panel.localName, text:commentTargetText(panel) } });
    }
    return steps;
  }
  // A view can replace its opener without changing the route, tabs or page ID.
  // Bind the independent name visible on both sides of that transition.
  var objectEntry = null;
  var legacyObjectReferences = new WeakMap();
  var savedDisplayTargets = new WeakMap();
  function objectCaptions(name){
    var nodes = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      var text = walker.currentNode, el = text.parentElement;
      if (text.nodeValue.trim() !== name || el.closest('script, style, textarea, [contenteditable], [hidden]')
        || commentTargetContent(el) !== name || !commentElementRendered(el)) continue;
      nodes.push(el);
    }
    return nodes;
  }
  function namedObjectEntry(control){
    var label = control.getAttribute('aria-label');
    if (!label || !inlineControl(control)) return;
    var action = commentTargetContent(control);
    if (!action || action.length > 160 || label.length > 180 || !label.startsWith(action)) return;
    var name = label.slice(action.length).trim();
    if (!name || name.length > 160) return;
    var trigger = commentFingerprint(control);
    var captions = objectCaptions(name).filter(function(node){ return !control.contains(node); });
    if (!trigger || !captions.length) return;
    var root = control.parentElement;
    while (root && !captions.some(function(node){ return root.contains(node); })) root = root.parentElement;
    var local = captions.filter(function(node){ return root?.contains(node); });
    var peers = Array.from(document.querySelectorAll('[aria-label]')).filter(function(node){
      return node.getAttribute('aria-label') === label && commentTargetContent(node) === action && inlineControl(node);
    });
    var unique = local.length === 1 && peers.length === 1 && uniqueScopeTarget(document, trigger) === control;
    return { control:control, trigger:trigger, name:name, original:local[0], unique:unique };
  }
  function currentObjectEntry(){
    if (objectEntry && scopeTargets(document, objectEntry.trigger).length) objectEntry = null;
    return objectEntry;
  }
  function objectCaption(entry){
    if (!entry.unique || entry.control.isConnected || entry.original.isConnected) return null;
    var nodes = objectCaptions(entry.name);
    return nodes.length === 1 ? nodes[0] : null;
  }
  function unscopedContext(evidence, nearest){
    if (evidence.owner || evidence.scope || evidence.display || evidence.row || evidence.view?.choices) return;
    var chain = legacyObjectReferences.get(evidence);
    function independent(item){
      return item.identity.text && item.identity.text !== evidence.target.text
        && evidence.target.selector.startsWith(item.identity.selector + ' > ');
    }
    return (nearest ? chain?.find(independent) : chain?.findLast(independent))?.identity;
  }
  // Keep record numbers, field names and units. Only the clock and measured
  // values may vary within an otherwise identical local caption.
  function readingShape(text){
    return text.replace(/\\d{2}:\\d{2}:\\d{2}/g, 'HH:MM:SS')
      .replace(/(?<![\\d.-])\\d+(?:\\.\\d+)?(?=[%°])|(?<![\\d.-])\\d+\\.\\d+(?=\\s+\\p{L})/gu, '#');
  }
  // Only the observed value may differ. Verify the original local caption
  // including every other number, the field attributes and its enclosing record.
  function liveMetricValue(evidence){
    var target = evidence.target;
    if (!target.text || target.textHash || !readingFormat(target.text) || evidence.sourceRevision !== artifactSourceRevision
      || evidence.row || evidence.display || evidence.objectView || evidence.owner?.itemKey || evidence.owner?.record) return;
    var value = queryCommentElement(target.selector);
    var identity = metricIdentity(value);
    if (!identity || !liveReadings.has(value) && savedDisplayTargets.get(evidence)?.identity !== identity) return;
    var text = commentTargetContent(value);
    if (readingFormat(text) !== readingFormat(target.text)
      || resolveCommentFingerprint({ ...target, text:text }) !== value) return;
    var parent = value.parentElement;
    var pair = legacyObjectReferences.get(evidence)?.[0]?.identity;
    if (!pair?.text || pair.textHash || pair.selector !== domSelectorFor(parent)
      || metricCaption(value, target.text) !== pair.text
      || resolveCommentFingerprint({ ...pair, text:commentTargetContent(parent) }) !== parent) return;
    return value;
  }
  function liveDefinitionValue(evidence){
    var target = evidence.target;
    if (target.tag !== 'dd' || !target.text || target.textHash || evidence.objectView
      || evidence.sourceRevision !== artifactSourceRevision || !unscopedContext(evidence)) return null;
    var value = queryCommentElement(target.selector);
    var term = value?.previousElementSibling;
    if (term?.localName !== 'dt' || !value.closest('dl') || !commentElementRendered(value)) return null;
    var text = commentTargetContent(value);
    if (readingShape(text) !== readingShape(target.text)
      || resolveCommentFingerprint({ ...target, text:text }) !== value) return null;
    // The value is volatile. Require a unique term and the original term/value pair.
    var label = commentTargetContent(term);
    var pair = legacyObjectReferences.get(evidence)[0].identity;
    return label && pair.selector === domSelectorFor(value.parentElement) && pair.text === label + target.text
      && uniqueScopeTarget(document, { tag:'dt', text:label }) === term ? value : null;
  }
  // The editor can replace a sibling's text after the app renders. Keep the
  // actual before/after pair only for declared overrides, never for live data.
  var editorCopies = new Map();
  if (editedSourceRevision && editedSourceRevision !== artifactSourceRevision) {
    try {
      var editorData = document.getElementById('od-manual-edit-runtime-overrides');
      var copies = JSON.parse(editorData?.textContent || '{}').text || {};
      for (var [copyId, copyText] of Object.entries(copies)) {
        if (copyId.startsWith('runtime:body ') && copyText) editorCopies.set(copyId.slice(8), { value:copyText });
      }
    } catch (_) {}
  }
  function observeEditorCopy(record){
    if (!editorCopies.size || record.type !== 'childList' || record.removedNodes.length !== 1
      || record.removedNodes[0].nodeType !== 3 || record.addedNodes[0]?.nodeType !== 3) return;
    var node = record.target;
    var copy = editorCopies.get(domSelectorFor(node));
    if (copy && node.textContent === copy.value) {
      copy.node = node;
      copy.before = record.removedNodes[0].nodeValue;
    }
  }
  function originalContextText(region, subject, text){
    var pair = subject.parentElement;
    if (!editorCopies.size || !pair || pair === region) return text;
    for (var copy of editorCopies.values()) {
      if (!copy.before || !pair.contains(copy.node) || subject.contains(copy.node)
        || copy.node.textContent !== copy.value || text.split(copy.value).length !== 2) continue;
      text = text.replace(copy.value, function(){ return copy.before; });
    }
    return text;
  }
  // Extract pairs inside each row group. Never join a dangling label to
  // another group, or interpret a collection of paged records as a detail.
  function detailFields(table){
    if (!table.tBodies.length || table.tHead || table.tFoot || table.querySelector('table')
      || hui.tableHost(table) || nativeTablePager(table)) return;
    var pairs = [];
    for (var body of table.tBodies) {
      for (var i = 0; i < body.rows.length; i++) {
        var cells = Array.from(body.rows[i].cells);
        if (!cells.length || cells[0].localName !== 'th') return;
        if (cells[1]?.localName === 'td') {
          for (var j = 0; j < cells.length; j += 2) {
            if (cells[j].localName !== 'th' || cells[j + 1]?.localName !== 'td') return;
            pairs.push([cells[j], cells[j + 1]]);
          }
        } else {
          var values = body.rows[++i]?.cells;
          if (!values || cells.length !== values.length) return;
          for (var j = 0; j < cells.length; j++) {
            if (cells[j].localName !== 'th' || values[j].localName !== 'td') return;
            if (cells[j].colSpan !== values[j].colSpan) return null;
            pairs.push([cells[j], values[j]]);
          }
        }
      }
    }
    if (pairs.some(pair => pair.some(cell => cell.rowSpan !== 1))) return null;
    return pairedFields(pairs);
  }
  function pairedFields(pairs){
    if (!pairs.length) return;
    var fields = [], names = new Set();
    for (var [label, value] of pairs) {
      var name = commentTargetContent(label);
      if (!name || names.has(name)) return null;
      names.add(name);
      fields.push({ label:label, content:value, name:name, value:commentTargetContent(value) });
    }
    return fields;
  }
  // A definition list has explicit terms. For unlabelled layout containers
  // require repeated two-part items, not an arbitrary pair of adjacent texts.
  function descriptionFields(node){
    if (!node.children.length) return;
    var list = node.localName === 'dl';
    var items = node.children;
    var flat = items[0].matches('dt,[role="term"]');
    if (!flat && !list && (items.length < 2 || items[0].children.length !== 2)) return;
    if (!flat && !list && !items[0].firstElementChild.matches('[role="term"]')
      && !/^(inline-)?(grid|flex)$/.test(getComputedStyle(node).display)) return;
    if (node.closest('table,[role="grid"],[role="row"],form')
      || node.querySelector('table,dl,[role="grid"],[role="row"],input,select,textarea')) return;
    var pairs = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!flat && item.children.length !== 2) return;
      var label = flat ? item : item.children[0], value = flat ? items[++i] : item.children[1];
      if (!value || !commentTargetContent(label)) return;
      // Live measurements already have a term, unit and observation check.
      // A static field digest would invalidate them on every tick.
      var text = commentTargetContent(value);
      if (readingShape(text) !== text) return;
      if (list || flat || label.matches('[role="term"]')) {
        if (!label.matches('dt,[role="term"]') || !value.matches('dd,[role="definition"]')) return;
      } else if (recordKey(item) || item.localName !== items[0].localName
        || label.localName !== items[0].children[0].localName || value.localName !== items[0].children[1].localName
        || !text) return;
      pairs.push([label, value]);
    }
    if (pairs.flat().map(regionText).join('').replace(/\\s/g, '') !== regionText(node).replace(/\\s/g, '')) return;
    return pairedFields(pairs);
  }
  // Keep every non-table caption in DOM order, including the surrounding
  // record. Only the grouping of the verified label/value pairs can vary.
  function detailSnapshot(region){
    var groups = [], parts = [''], invalid = false;
    function read(node){
      if (node.nodeType === 3) { parts[groups.length] += node.nodeValue; return; }
      if (node.nodeType !== 1 || node.matches(privateText)) return;
      var table = node.localName === 'table';
      var fields = table ? detailFields(node) : descriptionFields(node);
      if (fields === null) invalid = true;
      if (fields) {
        groups.push({ table:table ? node : null, fields:fields });
        parts.push('');
        return;
      }
      if (table) {
        parts[groups.length] += regionText(node);
        return;
      }
      for (var child of node.childNodes) read(child);
    }
    read(region);
    if (invalid) return null;
    if (groups.length) return { groups:groups, parts:parts };
  }
  function detailHash(snapshot){
    var groups = snapshot.groups.map(group => group.fields.map(field => [field.name, field.value]));
    var parts = snapshot.parts.map(part => part.replace(/\\s+/g, ' ').trim());
    return automaticAnchorId([parts, groups]).slice(5);
  }
  function detailLayout(region, identity, table){
    if (!identity?.text || table !== null && !identity.detailHash && matchesFingerprint(region, identity)) return;
    var snapshot = detailSnapshot(region);
    if (!snapshot) return snapshot;
    if (scopeElement(identity) !== region || !matchesAttributes(region, identity)
      || identity.label && commentLabel(region) !== identity.label) return null;
    // A presentation switch may remove the original table. Only a single
    // verified description can substitute for that missing boundary.
    var selected = table === null ? snapshot.groups.length === 1 && snapshot.groups[0]
      : table && snapshot.groups.find(group => group.table === table);
    if (table && !selected) return;
    if (identity.detailHash) {
      if (detailHash(snapshot) !== identity.detailHash) return null;
      return selected || true;
    }
    var columns;
    // Historical comments store the flattened text, sometimes with a full
    // digest. Require a single grouping that reproduces the entire snapshot.
    var limit = Math.min(64, Math.max(...snapshot.groups.map(group => group.fields.length)));
    for (var width = 1; width <= limit; width++) {
      var candidate = snapshot.parts[0];
      snapshot.groups.forEach(function(group, index){
        for (var start = 0; start < group.fields.length; start += width) {
          var chunk = group.fields.slice(start, start + width);
          candidate += chunk.map(field => field.name).join('') + chunk.map(field => field.value).join('');
        }
        candidate += snapshot.parts[index + 1];
      });
      candidate = candidate.replace(/\\s+/g, ' ').trim();
      if (candidate.slice(0, 160) !== identity.text
        || (identity.textHash ? automaticAnchorId(candidate).slice(5) !== identity.textHash : candidate !== identity.text)) continue;
      if (columns) return null;
      columns = width;
    }
    if (!columns) return null;
    return selected ? { fields:selected.fields, columns:columns } : true;
  }
  function detailRegionTarget(evidence, root){
    var target = evidence.target;
    if (!target.text || evidence.sourceRevision !== artifactSourceRevision) return;
    var node = scopeElement(target);
    if (!node || !root.contains(node) || !commentElementRendered(node) || !detailLayout(node, target)) return;
    // Only the grouping was allowed to change. Recheck the other target
    // attributes and reject another region presenting the same record.
    var current = commentFingerprint(node);
    if (!current) return;
    var identity = { ...target, text:current.text, textHash:current.textHash };
    if (uniqueScopeTarget(root, identity) === node) return node;
  }
  function matchesObjectView(evidence, subject){
    var entry = currentObjectEntry();
    if (!evidence) return !entry;
    var saved = evidence.objectView;
    if (!saved && !entry) {
      // An editor may already be mounted before observation starts. Without
      // stronger ownership, a conflicting saved context rules out the hit.
      var outer = unscopedContext(evidence);
      if (!outer) return true;
      if (!subject) return false;
      var sameSource = evidence.sourceRevision === artifactSourceRevision;
      // Preserve the record boundary when present. Otherwise use the closest
      // saved ancestor with evidence independent of the target's own text.
      var region = subject.parentElement?.closest('section,article,[role="region"]');
      var selector = region && domSelectorFor(region);
      var local = region ? legacyObjectReferences.get(evidence).find(function(item){
        return item.identity.selector === selector;
      })?.identity : unscopedContext(evidence, true);
      if (sameSource && local?.text && local.text !== evidence.target.text) {
        var node = region || scopeElement(local);
        var scope = scopeElement(outer);
        if (node?.contains(subject) && scope?.contains(node) && matchesAttributes(scope, outer)) {
          var text = commentTargetText(node);
          if ((readingShape(local.text) === readingShape(text) || editorCopies.size
            && readingShape(local.text) === readingShape(originalContextText(node, subject, text)))
            && resolveCommentFingerprint({ ...local, text:text }) === node) return true;
          if (detailLayout(node, local)) return true;
        }
      }
      if (liveMetricValue(evidence) === subject || resolveCommentFingerprint(outer)?.contains(subject)) return true;
      // Dynamic lists can change around a stable form control.
      return sameSource && ['input', 'textarea', 'select'].includes(evidence.target.tag)
        && resolveCommentFingerprint(evidence.target) === subject;
    }
    var caption = entry ? objectCaption(entry) : resolveCommentFingerprint(saved.caption);
    if (!caption || !commentElementRendered(caption)) return false;
    if (saved) {
      if (entry && !matchesFingerprint(entry.control, saved.trigger)) return false;
      return resolveCommentFingerprint(saved.caption) === caption && !scopeTargets(document, saved.trigger).length
        && uniqueScopeTarget(document, saved.caption) === caption;
    }
    // A legacy ID may be shared by several objects. Verify the saved common
    // ancestor of this particular comment, never another comment's cached ID.
    return legacyObjectReferences.get(evidence)?.some(function(item){
      if (!item.identity.text?.includes(entry.name)) return false;
      var ancestor = resolveCommentFingerprint(item.identity);
      return ancestor?.contains(caption) && ancestor.contains(subject);
    }) || false;
  }
  function objectDisplayAction(control){
    return /^(edit|open|view|编辑|打开|查看)$/i.test(commentTargetContent(control));
  }
  function objectViewEntries(position){
    var evidence = position.artifactAnchor, saved = evidence.objectView;
    if (saved) {
      var control = uniqueScopeTarget(document, saved.trigger);
      var entry = control && namedObjectEntry(control);
      return entry && entry.name === saved.caption.text ? [entry] : [];
    }
    var ancestors = position.reference?.ancestorChain;
    if (!ancestors?.length || evidence.owner || evidence.display || evidence.row || evidence.scope
      || position.presentation || !position.homePoint || resolveCommentFingerprint(evidence.target)) return [];
    // A historical snapshot can identify an object but cannot authorize its
    // other actions (refresh, submit, delete, ...). Only accept an explicit
    // display action with an independent, visible name in the saved ancestry.
    return Array.from(document.querySelectorAll('button[aria-label], [role="button"][aria-label]'))
      .filter(objectDisplayAction)
      .map(namedObjectEntry).filter(function(candidate){
        return candidate && ancestors.some(function(item){
          return item.identity.text?.includes(candidate.name)
            && evidence.target.selector.startsWith(item.identity.selector + ' > ');
        });
      });
  }
  async function waitForDisplayControl(control, deadline, signal){
    do {
      var before = control.getBoundingClientRect();
      await nextGeometrySample();
      if (signal.aborted || !control.isConnected) return false;
      var after = control.getBoundingClientRect();
      if (!commentGeometryAnimating(control) && ['top','left','width','height'].every(function(prop){
        return Math.abs(before[prop] - after[prop]) < 0.5;
      })) return true;
    } while (Date.now() < deadline);
    return false;
  }
  async function restoreObjectView(position, homeOnly, signal){
    var evidence = position.artifactAnchor;
    if (!evidence) return;
    if (!currentObjectEntry() && !evidence.objectView && !unscopedContext(evidence)) return;
    var target = resolveCommentFingerprint(evidence.target);
    if (objectEntry || evidence.objectView || target) {
      if (matchesObjectView(evidence, target)) return;
      if (objectEntry || target) return 'stateMismatch';
    }
    var entries = objectViewEntries(position);
    if (!entries.length) return evidence.objectView ? 'stateMismatch' : undefined;
    if (entries.length !== 1 || !entries[0].unique) return 'ownerAmbiguous';
    if (!homeOnly || signal.aborted || evidence.sourceRevision !== artifactSourceRevision || activeCommentModal()
      || !displayViewMatches(position.homePoint?.view || evidence.view)) return 'stateMismatch';
    var entry = entries[0], control = entry.control;
    if (!objectDisplayAction(control)) return 'missingEntry';
    if (!await waitForDisplayControl(control, Date.now() + commentRenderWait, signal)) return 'renderTimeout';
    var confirmed = objectViewEntries(position);
    if (signal.aborted || activeCommentModal() || confirmed.length !== 1 || !confirmed[0].unique
      || confirmed[0].control !== control || confirmed[0].original !== entry.original
      || !matchesFingerprint(control, entry.trigger) || !objectDisplayAction(control)) return 'stateMismatch';
    activateDisplayControl(control, 'click', true);
    var deadline = Date.now() + commentRenderWait;
    do {
      await nextGeometrySample();
      if (signal.aborted) return 'cancelled';
      if (!control.isConnected && !entry.original.isConnected) {
        objectEntry = entry;
        target = resolveCommentFingerprint(evidence.target);
        if (matchesObjectView(evidence, target)) return;
        if (target && objectCaption(entry)) return 'stateMismatch';
      }
    } while (Date.now() < deadline);
    return 'renderTimeout';
  }
  function rememberDisplayGesture(){
    // A dialog can mount and autofocus before the router commits. Only the
    // same observed opening can acquire a later destination, until new input.
    var pending = pendingDialogNavigation;
    if (pending) {
      var opening = displayOpenings.get(pending.popup);
      if (Date.now() > pending.deadline || opening !== pending.opening || !pending.popup.isConnected) {
        pendingDialogNavigation = null;
      } else {
        var destination = readDisplayView();
        if (JSON.stringify(destination) !== JSON.stringify(pending.view)) {
          var step = { ...opening.path[0], fromView:pending.view, view:destination };
          if (navigationPopupMatches(step, opening.control, pending.popup)) opening.path[0] = step;
        }
      }
    }
    if (!displayGestures.length) return;
    var now = Date.now();
    displayGestures = displayGestures.filter(function(candidate){ return now <= candidate.deadline; });
    var gesture = displayGestures[0];
    if (!gesture) return;
    if (gesture.object && !gesture.control.isConnected && !gesture.object.original.isConnected) {
      objectEntry = gesture.object;
      gesture.object = null;
    }
    observePanelSwitch(gesture);
    var view = readDisplayView();
    if (JSON.stringify(view) !== JSON.stringify(gesture.view)) {
      // A route can unmount the old heading before its replacement is rendered.
      // Keep the candidates until the destination can be identified.
      if (gesture.view.landmark && !view.landmark && view.hash === gesture.view.hash
        && view.pageId === gesture.view.pageId && view.route === gesture.view.route
        && JSON.stringify(view.tabs) === JSON.stringify(gesture.view.tabs)) return;
      // A fading tab can briefly leave the group with no visible panel.
      var panel = displayTabPanel(gesture.control);
      if (panel && commentElementHidden(panel) && !view.tabs.includes(tabIdentity(gesture.control)) && commentElementRendered(gesture.control)
        && view.hash === gesture.view.hash && view.pageId === gesture.view.pageId && view.route === gesture.view.route) return;
      gesture = displayGestures.find(function(candidate){
        var control = candidate.control;
        var before = candidate.view;
        return view.hash && view.hash !== before.hash && control.getAttribute('href') === view.hash
          || view.pageId && view.pageId !== before.pageId && control.getAttribute('data-od-page-link') === view.pageId
          || view.tabs.includes(tabIdentity(control)) && !before.tabs.includes(tabIdentity(control)) && panelEvidence(control);
      }) || gesture;
      var path = compactDisplayTabSteps(gesture.viewPath.concat(gesture.parentPath, Object.assign({
        kind:'view', action:gesture.action, trigger:gesture.trigger, view:view, container:panelEvidence(gesture.control),
      }, gesture.owner)));
      rememberDisplayPath(view, path);
      // A router may publish the hash, the tab and the modal in separate renders.
      // Keep the original verified click until another input or its deadline.
      if (!gesture.navigation) {
        displayGestures = [];
        return;
      }
      displayGestures = [gesture];
    }
    var opened = visibleDisplayPopups().filter(function(popup){
      if (!gesture.before.has(popup)) return true;
      var previous = displayOpenings.get(popup)?.control;
      var before = gesture.before.get(popup);
      if (!previous || previous === gesture.control || before === undefined || before === commentTargetText(popup)) return false;
      if (linkedDisplayPopup(gesture.control) === popup) return true;
      displayOpenings.delete(popup);
      return false;
    });
    // A verified binding wins. Otherwise the opener must precede the change
    // and be outside the newly visible branch, even after several focus moves.
    var linked = opened.length && displayGestures.find(function(candidate){
      var target = linkedDisplayPopup(candidate.control);
      return opened.includes(target) && (candidate === gesture || !target.contains(candidate.control));
    });
    var popup = linked ? linkedDisplayPopup(linked.control) : opened.length === 1 ? opened[0] : null;
    if (!popup) {
      if (JSON.stringify(view) === JSON.stringify(gesture.view)) observeInlineOpening(gesture);
      return;
    }
    gesture = linked || displayGestures.find(function(candidate){
      return !candidate.before.has(popup) && !popup.contains(candidate.control);
    });
    if (!gesture) return;
    displayGestures = [];
    var container = displayIdentity(popup, gesture.control);
    if (container && (!gesture.parent || gesture.parentPath.length)) {
      var step = Object.assign({ kind:displayPopupKind(popup), action:gesture.action, trigger:gesture.trigger, container:container },
        gesture.owner);
      if (JSON.stringify(view) !== JSON.stringify(gesture.view)) {
        // Timing alone cannot attribute a notification or a second, unrelated dialog.
        step.fromView = gesture.view;
        step.view = view;
        if (!gesture.navigation || !navigationPopupMatches(step, gesture.control, popup)) return;
      }
      var opening = rememberDisplayOpening(popup, gesture.control, gesture.parentPath.concat(step), gesture.parent);
      if (opening && step.kind === 'dialog') {
        opening.hoverOwnerHash = gesture.hoverOwnerHash;
        if (gesture.navigation && !gesture.parent) pendingDialogNavigation = {
          popup:popup, opening:opening, deadline:gesture.deadline, view:gesture.view,
        };
      }
    }
  }
  function observeDisplayGesture(event){
    if (!artifactSourceRevision || !event.isTrusted || event.altKey || event.metaKey || event.ctrlKey || displayReplayControl) return;
    if (event.type === 'click') observeChoiceEffect(event.target);
    if (event.type === 'pointerdown' || event.type === 'keydown') {
      rememberDisplayGesture();
      pendingDialogNavigation = null;
      displayGestures = [];
      if (event.key === 'Tab') return;
    }
    var target = event.target;
    if (target?.closest?.('[role="option"], ' + hui.selectors.choice)) return;
    var control = target?.closest?.(displayTriggerSelector);
    var select = target?.closest?.(hui.selectors.fields);
    if (!select && !control && (event.type === 'click' || event.type === 'pointerdown')) select = hui.fieldFor(target);
    if (select && hui.control(select)) control = select;
    if (event.type === 'click' && target?.onclick && hui.control(target)?.directTrigger) control = target;
    if (!control && event.type === 'click') control = commentPointer.controlAt(target);
    if (!validDisplayTrigger(control, event.type === 'click')) return;
    var action = ['click', 'dblclick', 'contextmenu', 'pointerdown'].includes(event.type) ? event.type : event.type === 'mouseover' ? 'hover'
      : event.type === 'focus' ? 'focus' : event.key;
    if (!['click', 'dblclick', 'contextmenu', 'pointerdown', 'hover', 'focus', 'ArrowDown', 'ArrowRight', 'Enter', ' '].includes(action)) return;
    if (event.type === 'pointerdown' && event.button !== 0) return;
    if (action === 'hover' && ((event.relatedTarget?.nodeType && control.contains(event.relatedTarget))
      || !control.matches('[aria-haspopup], [aria-expanded], [aria-describedby], [role^="menuitem"], ' + hui.selectors.hovers))) return;
    if (action === 'focus' && control !== document.activeElement) return;
    rememberDisplayGesture();
    var trigger = displayIdentity(control);
    if (!trigger) return;
    var view = readDisplayView();
    rememberCommentHome(view, action !== 'focus' && action !== 'hover');
    var viewKey = JSON.stringify(view);
    var parent = owningDisplayPopup(control.parentElement);
    if (parent && parent === linkedDisplayPopup(control)) parent = owningDisplayPopup(parent.parentElement);
    var menu = control.closest('nav, [role="navigation"], ' + hui.selectors.navigation);
    var viewPath = menu && !menu.closest('main, [role="main"], [role="tabpanel"]')
      ? [] : displayViewPaths.get(viewKey) || hashlessNavigationPath(view);
    var before = new Map(visibleDisplayPopups({ beforeGesture:true }).map(function(popup){
      var record = action === 'click' && displayPopupKind(popup) === 'dialog' && !popup.contains(control);
      return [popup, record ? commentTargetText(popup) : undefined];
    }));
    // A new input starts a gesture. Focus may be its effect or a trigger
    // in its own right, so keep both until the UI supplies evidence.
    if (action !== 'focus') displayGestures = [];
    var previousPanel = visiblePeer(panelGroup(control));
    var trackInline = action === 'click' || action === 'focus' && !displayGestures.length;
    var owner = displayTriggerOwner(control, trigger);
    var navigation = action === 'click' && !parent && owner.table !== null && (trigger.key || trigger.text)
      && (owner.ownerRegion || owner.table
        ? resolveDisplayStep(Object.assign({ trigger:trigger }, owner), null) === control
        : resolveDisplayTrigger(trigger, null, owner.owner) === control);
    var panels = trackInline && !previousPanel && inlineControl(control) ? visibleBranches(control) : null;
    if (pendingDisplay?.element === control && panels) pendingDisplay.visible = panels.visible;
    displayGestures.push({ control:control, trigger:trigger, owner:owner, navigation:navigation, action:action, view:view, viewPath:viewPath, parent:parent,
      hoverOwnerHash:action === 'click' && event.detail > 0 && control.matches('button:hover') && commentElementRendered(control)
        ? hoverOwnerHash(control) : undefined,
      panels:panels,
      object:action === 'click' && !parent && namedObjectEntry(control),
      previousPanel:previousPanel,
      parentPath:displayPopupPath(parent), before:before, deadline:Date.now() + 1400 });
    if (displayGestures.length > 16) displayGestures.splice(1, 1);
    if (action === 'hover' || action === 'focus') window.requestAnimationFrame(rememberDisplayGesture);
  }
  function displayOptionValue(element){
    var option = element.closest(displayOptionSelector);
    var cell = element.closest('td');
    if (cell && !option) return hui.calendarDay(cell);
    var value = option && (hui.optionValue(option) ?? option.getAttribute('data-value') ?? option.getAttribute('value'));
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value).slice(0, 160) : undefined;
  }
  function hashlessNavigationPath(view){
    // An initial route has no preceding click. Verify its entry before a
    // subsequent action can replace the navigation or open a nested view.
    if (view.hash || !view.landmark) return [];
    var current = currentPageNavigation();
    if (current.length !== 1) return [];
    var entry = current[0];
    if (entry.target || !validDisplayTrigger(entry) || owningDisplayPopup(entry)) return [];
    var trigger = displayIdentity(entry);
    return trigger && resolveDisplayTrigger(trigger) === entry
      ? [{ kind:'view', action:'click', trigger:trigger, view:view }] : [];
  }
  function displayEntryForActiveView(view){
    var page = activeCommentPage();
    var active = Array.from(document.querySelectorAll(viewControl + ', a[href], [aria-controls], [data-od-page-link]')).filter(function(control){
      if (!renderedDisplayTrigger(control)) return false;
      if (page?.id && control.getAttribute('aria-controls') === page.id
        || view.pageId && control.getAttribute('data-od-page-link') === view.pageId) return true;
      if (view.hash && control.getAttribute('href') === view.hash) return true;
      return control.matches(viewControl) && view.tabs.includes(tabIdentity(control));
    });
    if (!active.length) return hashlessNavigationPath(view);
    var trigger = active.length === 1 && displayIdentity(active[0]);
    return trigger ? displayPopupPath(owningDisplayPopup(active[0].parentElement))
      .concat({ kind:'view', action:'click', trigger:trigger, view:view, container:panelEvidence(active[0]) }) : [];
  }
  function capturedArtifactDisplay(el, choices){
    rememberDisplayGesture();
    var popup = owningDisplayPopup(el);
    var view = readDisplayView();
    var panels = inlinePanelSteps(el, view, choices);
    // An untitled popup's caption includes its text. Verify the outer step
    // against its opening state, before the nested disclosure changed it.
    var popups = panels.length && displayOpenings.get(popup)?.path || displayPopupPath(popup);
    if (popup && !popups.length) return false;
    if (popups.length === 1 && popups[0].kind === 'dialog') {
      var table = liveDialogTable(popups[0], popup);
      if (table) {
        popups = [{ ...popups[0], table:table }];
        displayOpenings.get(popup).path = popups;
        // Dialog autofocus can expose the whole live definition list. Its
        // changing caption cannot identify a separate disclosure.
        panels = panels.filter(step => step.action !== 'focus' || step.container?.tag !== 'dl');
      }
    }
    var prefix = navigatesToPopup(popups[0]) ? displayViewPaths.get(JSON.stringify(popups[0].fromView)) || []
      : displayViewPaths.get(JSON.stringify(view)) || displayEntryForActiveView(view);
    var steps = prefix.concat(popups, panels);
    if (steps.length > 16 || steps.some(function(step){ return step.table === null; })) return false;
    var form = el.closest('form');
    if (form && popup?.contains(form) && popups.at(-1)?.kind === 'dialog') {
      var identity = commentFingerprint(form);
      if (identity?.key) steps[prefix.length + popups.length - 1] = { ...popups.at(-1), form:identity };
    }
    return steps.length ? { version:1, steps:steps, view:view, optionValue:displayOptionValue(el) } : null;
  }
  function legacyDetailSection(position){
    var reference = position?.reference, target = reference?.fingerprint;
    if (!position?.homePoint || position.anchorId || !reference?.view?.hash || target?.tag !== 'button' || target.key) return;
    return reference.ancestorChain?.find(function(entry){
      var section = entry.identity;
      return section?.tag === 'section' && section.text && target.selector.startsWith(section.selector + ' > ');
    })?.identity;
  }
  function savedTextarea(data, page){
    var position = data.position, reference = position?.reference;
    if (!reference || position.anchorId || reference.fingerprint || position.presentation
      || !position.homePoint || !data.selector || !/^<textarea[ >]/i.test(data.htmlHint || '')) return;
    var form = reference.ancestorChain?.find(function(entry){ return entry.identity.tag === 'form'; })?.identity;
    var selector = reference.unresolved ? position.contentPoint?.containerSelector : data.selector;
    if (!form || !selector?.startsWith(form.selector + ' > ') || !commentViewMatches(reference, page)) return;
    var attribute = data.htmlHint.match(/ placeholder="[^"]*"/);
    if (!attribute) return;
    var template = document.createElement('template');
    template.innerHTML = '<textarea' + attribute[0] + '></textarea>';
    var placeholder = template.content.firstElementChild?.getAttribute('placeholder');
    if (!placeholder?.trim() || placeholder.length > 160) return;
    return { form:form, target:{ selector:selector, tag:'textarea', placeholder:placeholder } };
  }
  function recoverTextareaChoice(data, page){
    var reference = data.position?.reference, pending = reference?.unresolved;
    if (!pending || pending.sourceRevision !== artifactSourceRevision || pending.reason || pending.candidate || pending.display
      || reference.view?.choices) return;
    var id = data.selector?.match(/^\\[data-comment-anchor="(auto_[0-9a-f]{16})"\\]$/)?.[1];
    if (!id) return;
    var saved = savedTextarea(data, page);
    if (!saved) return;
    var form = queryCommentElement(saved.form.selector);
    if (!form || form.localName !== 'form' || domSelectorFor(form) !== saved.form.selector) return;
    var radios = Array.from(form.querySelectorAll(choiceGroups)).map(choiceBinding).filter(function(binding){
      return binding?.owner === form && binding.choice.kind === 'radio';
    });
    if (radios.length !== 1) return;
    var choice = radios[0].choice;
    var display = readDisplayView();
    var candidates = choice.options.flatMap(function(value){
      var choices = [Object.assign({}, choice, { value:value })];
      var view = { pageId:display.pageId, hash:display.hash, tabs:display.tabs, choices:choices };
      if (id !== automaticAnchorId([view, saved.target, null, null])
        && id !== automaticAnchorId([display, saved.target, null, null, choices])) return [];
      choices[0].scope = scopeIdentity(form);
      return [{ sourceRevision:artifactSourceRevision, view:view, target:saved.target }];
    });
    return candidates.length === 1 ? candidates[0] : null;
  }
  function legacyTextField(data, page, recovered){
    var reference = data.position?.reference;
    if (reference?.unresolved && !recovered) return;
    var saved = savedTextarea(data, page);
    if (!saved) return;
    var binding = historicalOwner(data.position);
    if (binding === false || binding && readOwner(binding).status !== 'verified') return { reason:'stateMismatch' };
    var form = saved.form;
    var root = resolveCommentFingerprint(form);
    var field = root && uniqueScopeTarget(root, saved.target);
    if (field && !historicalPathMatches(reference, field)) return { reason:'stateMismatch' };
    var owner = reference.ancestorChain.find(function(entry){ return entry.identity.selector.startsWith(form.selector + ' > '); });
    if (!field || domSelectorFor(field) !== saved.target.selector || !owner || !resolveCommentFingerprint(owner.identity)?.contains(field)
      || !choicesMatch(recovered?.view, field)) {
      return { reason:'stateMismatch' };
    }
    return { el:field };
  }
  function historicalPathMatches(reference, target){
    for (var entry of reference.ancestorChain || []) {
      var identity = entry.identity;
      if (!identity.key) continue;
      var ancestor = resolveCommentFingerprint(identity);
      if (!ancestor?.contains(target)) return false;
    }
    return true;
  }
  function historicalOwner(position){
    var reference = position.reference;
    if (!reference || position.artifactAnchor?.owner || position.artifactAnchor?.row || position.presentation
      || !reference.ancestorChain || !document.querySelector(selectedRecord)) return;
    for (var entry of reference.ancestorChain) {
      var identity = entry.identity;
      if (!identity.text || !['section','article','main'].includes(identity.tag)) continue;
      var root = queryCommentElement(identity.selector);
      if (!root || root.localName !== identity.tag || commentElementHidden(root)) continue;
      var binding = recordOwner(root, identity.text);
      if (binding !== undefined) return binding;
    }
  }
  function savedCommentOwner(position){
    return position.artifactAnchor?.owner || position.reference?.unresolved?.owner || historicalOwner(position);
  }
  function legacyFilterScope(position){
    var anchor = position.artifactAnchor;
    if (!anchor?.target?.key || anchor.display || anchor.row || anchor.view.choices) return false;
    var section = position.reference?.ancestorChain?.find(function(entry){
      return entry.identity.key && ['section', 'article'].includes(entry.identity.tag);
    });
    var root = section && resolveCommentFingerprint(section.identity);
    return root && Array.from(root.querySelectorAll(choiceGroups)).some(function(group){
      return choiceBinding(group)?.choice.kind === 'filter';
    });
  }
  // A filtered collection can move within its region. Verify the entire saved
  // lineage in the visible DOM without executing an unverified display path.
  function visibleFilteredTarget(reference){
    var display = reference.unresolved.candidate;
    var step = display?.steps.length === 1 && display.steps[0];
    if (!step || !inlinePanelStep(step) || !displayViewMatches(display.view) || !step.trigger.text) return null;
    var chain = reference.ancestorChain || [];
    var end = chain.findIndex(function(entry){
      return entry.identity.selector === step.container.selector && entry.identity.tag === step.container.tag
        && entry.identity.text === step.container.text;
    });
    if (end < 0) return null;
    var region = chain.slice(end + 1).find(function(entry){ return entry.identity.key; });
    var root = region && scopeElement(region.identity);
    if (!root) return null;
    var filters = Array.from(root.querySelectorAll(choiceGroups)).map(choiceBinding).filter(function(binding){
      return binding?.choice.kind === 'filter' && binding.owner === root
        && binding.fields.some(function(field){ return matchesFingerprint(field, step.trigger); });
    });
    if (filters.length !== 1) return null;
    var lineage = chain.slice(0, end + 1).map(function(entry){ return entry.identity; });
    var previous = reference.fingerprint;
    for (var identity of lineage) {
      if (!previous.selector.startsWith(identity.selector + ' > ') || !identity.key && identity.text?.length === 160) return null;
      previous = identity;
    }
    var matches = scopeTargets(root, reference.fingerprint).filter(function(node){
      for (var identity of lineage) {
        node = node.parentElement;
        while (node && node !== root && !matchesFingerprint(node, identity)) {
          // Only a transparent layout wrapper can be skipped, never a record or a control.
          if (node.childElementCount !== 1 || recordKey(node) || node.matches('[id],[role],[aria-label],[data-comment-key]')
            || getComputedStyle(node).display !== 'contents') return false;
          node = node.parentElement;
        }
        if (!node || node === root) return false;
      }
      return true;
    });
    return matches.length === 1 ? matches[0] : null;
  }
  function legacyNestedTarget(reference){
    var pending = reference.unresolved;
    if (pending.reason || pending.owner || pending.candidate || reference.view.choices
      || pending.display && !readArtifactDisplays(pending.display)) return null;
    var target = resolveCommentFingerprint(reference.fingerprint);
    var parent = reference.ancestorChain?.[0]?.identity;
    if (!target || !parent || resolveCommentFingerprint(parent) !== target.parentElement
      || uniqueScopeTarget(document, parent, 'scope') !== target.parentElement
      || !historicalPathMatches(reference, target) || !matchesContext({}, target)) return null;
    var matches = scopeTargets(document, reference.fingerprint);
    return matches.length > 1 && matches.every(function(node){ return target.contains(node); }) ? target : null;
  }
  // Declared page navigation is independent of a saved, unverified interaction path.
  function declaredDestination(position, selector){
    var reference = position.reference;
    var saved = position.artifactAnchor;
    var pending = reference?.unresolved;
    var evidence = saved || pending;
    var view = saved?.view || reference?.view;
    var owner = evidence?.owner;
    if (!position.pageId || position.pageId !== view?.pageId || !commentPageIdPattern.test(position.pageId)
      || position.presentation || evidence?.sourceRevision !== artifactSourceRevision || !artifactSourceRevision
      || evidence.display || saved?.objectView || saved?.row || owner?.itemKey || owner?.record
      || view.tabs?.length || view.choices || !owner?.root.key) return;
    var pages = declaredNodes('data-od-page-id', position.pageId);
    var identities = reference?.ancestorChain?.filter(function(item){ return item.identity.key?.attribute === 'data-od-page-id'; });
    var page = pages[0], identity = identities?.[0]?.identity;
    if (pages.length !== 1 || identities?.length !== 1 || identity.key.value !== position.pageId
      || !scopeElement(owner.root)?.contains(page) || identity.tag !== page.localName
      || !identity.selector.startsWith(owner.root.selector + ' > ') || domSelectorFor(page) !== identity.selector
      || identity.label && identity.label !== commentLabel(page)) return;
    if (!saved && (position.anchorId || pending?.reason !== 'targetInsufficient' || reference.fingerprint
      || !identity.label || !selector?.startsWith(identity.selector + ' > ') || !/ > img:nth-of-type\\(\\d+\\)$/.test(selector))) return;
    if (saved && !saved.target.selector.startsWith(identity.selector + ' > ')) return;
    return page;
  }
  function verifiedLegacyMedia(position, selector, page){
    if (!page || declaredDestination(position, selector) !== page) return null;
    var image = queryCommentElement(selector);
    if (image?.localName !== 'img' || !image.complete || !image.naturalWidth || owningDisplayPopup(image)
      || !page.contains(image) || domSelectorFor(image) !== selector || recordKeys(image).length
      || image.alt.trim() !== commentLabel(page) || commentLabel(image) !== commentLabel(page)) return null;
    // Page-wide text includes navigation back to the previous view. Verify the
    // saved groups inside this page, independently of that navigation caption.
    for (var entry of position.reference.ancestorChain) {
      if (entry.identity.key?.attribute === 'data-od-page-id') break;
      var group = resolveCommentFingerprint(entry.identity);
      if (!group || !page.contains(group) || !group.contains(image)) return null;
    }
    var identity = commentFingerprint(image);
    return identity?.resourceHash && uniqueScopeTarget(page, identity) === image ? image : null;
  }
  // A decorative ticker repeats one group to loop seamlessly. Verify both
  // copies and the moving track, never pick a record by its sibling index.
  function repeatedTickerText(position){
    var reference = position.reference, pending = reference?.unresolved;
    var target = reference?.fingerprint;
    if (position.anchorId || pending?.reason !== 'targetInsufficient' || !artifactSourceRevision
      || pending.sourceRevision !== artifactSourceRevision || !target?.text || target.key
      || pending.owner?.record || pending.owner?.itemKey || popupEntry(pending.candidate)) return;
    var group = reference.ancestorChain?.[0]?.identity;
    var track = resolveCommentFingerprint(reference.ancestorChain?.[1]?.identity);
    if (!group?.text || !track?.parentElement?.closest('[aria-hidden="true"]') || track.childElementCount !== 2
      || track.querySelector('a, button, input, select, textarea, [role], [tabindex], [contenteditable]')) return;
    var motion = track.getAnimations().filter(function(animation){
      return animation.effect?.getTiming().iterations === Infinity
        && animation.effect.getKeyframes().some(frame => frame.transform?.includes('translateX(') || frame.translate);
    });
    if (motion.length !== 1) return;
    var copies = Array.from(track.children, function(child){
      return matchesFingerprint(child, group) && uniqueScopeTarget(child, target);
    });
    var owner = pending.owner && readOwner(pending.owner);
    if (!copies.every(el => el && el.parentElement.parentElement === track && !el.childElementCount
      && matchesContext({ owner:pending.owner, view:reference.view }, el, owner))) return;
    var clip = track.parentElement;
    var region = clip.getBoundingClientRect();
    function visibleWidth(el){
      var box = el.getBoundingClientRect();
      // A translated copy past the start of the scroll range cannot be revealed.
      if (box.right <= region.left - clip.scrollLeft) return -Infinity;
      return Math.min(region.right, window.innerWidth, box.right) - Math.max(region.left, 0, box.left);
    }
    var original = resolveCommentFingerprint(target);
    if (!copies.includes(original)) return;
    var other = copies.find(el => el !== original);
    return { element:visibleWidth(other) > visibleWidth(original) ? other : original, animation:motion[0],
      clip:clip, scrollLeft:clip.scrollLeft, view:reference.view, display:pending.candidate };
  }
  function referenceTarget(position, page, selector, commentId){
    var reference = position.reference;
    if (focusedTicker && focusedTicker.id === commentId && commentViewMatches(focusedTicker, page)) {
      var ticker = repeatedTickerText(position);
      if (ticker?.animation === focusedTicker.animation && ticker.element === focusedTicker.element) return ticker.element;
    }
    if (!commentViewMatches(reference, page)) return null;
    if (reference.unresolved) {
      var pending = reference.unresolved;
      if (pending.sourceRevision !== artifactSourceRevision) return null;
      if (!reference.fingerprint) return verifiedLegacyMedia(position, selector, page);
      if (!pending.reason) return legacyNestedTarget(reference);
      if (pending.reason === 'targetInsufficient') {
        var display = linkedOptionDisplay(position);
        return display && findArtifactAnchor({ display:display, view:reference.view,
          scope:reference.ancestorChain[0].identity, target:reference.fingerprint }, page);
      }
      if (pending.reason === 'ownerAmbiguous') return visibleFilteredTarget(reference);
      if (pending.reason !== 'entryAmbiguous' || !pending.candidate?.steps.some(function(step){ return step.kind === 'menu'; })) return null;
      var verified = findArtifactAnchor({ target:reference.fingerprint, view:reference.view, display:pending.candidate, owner:pending.owner }, page);
      return matchesFingerprint(verified, reference.fingerprint) ? verified : null;
    }
    var identity = reference.fingerprint;
    var target = resolveCommentFingerprint(identity);
    // The same field can appear in every row's detail dialog.
    var detail = nestedPreview && reference.ancestorChain?.find(entry => entry.identity.detailHash)?.identity;
    if (detail && !resolveCommentFingerprint(detail)?.contains(target)) return null;
    if (!position.homePoint || !['button', 'input', 'select', 'textarea'].includes(identity?.tag)) return target;
    var section = legacyDetailSection(position);
    var root = section ? uniqueScopeTarget(document, section, 'scope') : document;
    if (!root) return null;
    // Older records have no marker. A positional selector can now point at
    // another record with the same label after the list has been reordered.
    for (var entry of reference.ancestorChain || []) {
      var group = entry.identity;
      if (!group.key && (!group.text || group.text === identity.text || group.text.length === 160)) continue;
      var owner = uniqueScopeTarget(document, group, 'scope');
      if (owner && root.contains(owner)) return uniqueScopeTarget(owner, identity);
      if (group.key) return null;
    }
    return target && uniqueScopeTarget(root, identity) === target ? target : null;
  }
  async function restoreCommentFragment(hash, signal){
    if (signal.aborted || location.hash === hash || hash.startsWith('private-')) return;
    await waitForDeclaredOperation(new Promise(function(resolve){
      window.addEventListener('hashchange', resolve, { once:true, signal:signal });
      location.hash = hash;
    }), signal);
  }
  async function restoreLegacyDetail(position, signal){
    // A client-side detail view can keep the list's fragment. Only follow a
    // unique local detail link whose accessible name and title agree with the saved section.
    var section = legacyDetailSection(position);
    if (!section || !artifactSourceRevision || position.presentation) return;
    var view = position.reference.view, id = view.hash.slice(1);
    var roots = declaredNodes('id', id);
    if (!id || roots.length !== 1 || !roots[0].matches('section')) return;
    var candidates = [];
    for (var link of roots[0].querySelectorAll('a[href][aria-label]')) {
      var href = link.getAttribute('href');
      if (!href.startsWith('#/' + id + '/') || /[?#]/.test(href.slice(1)) || link.target
        || !renderedDisplayTrigger(link)) continue;
      var titles = Array.from(link.querySelectorAll('span, h2, h3, h4, strong')).map(commentTargetText)
        .filter(function(title){ return title && link.getAttribute('aria-label').includes(title) && section.text.includes(title); });
      if (titles.length === 1) candidates.push({ link:link, title:titles[0] });
    }
    if (candidates.length !== 1) return;
    var entry = candidates[0], trigger = displayIdentity(entry.link);
    if (!trigger || resolveDisplayTrigger(trigger) !== entry.link) return;
    var steps = displayEntryForActiveView(view);
    var restoreList = !commentViewMatches(position.reference, activeCommentPage()) && !steps.length;
    if (restoreList) {
      // A responsive layout may hide the list navigation while keeping its
      // unique detail card visible. Restore only the verified local fragment.
      var links = Array.from(document.querySelectorAll('a[href]')).filter(function(link){
        return link.getAttribute('href') === view.hash;
      });
      if (location.protocol !== 'about:' || location.hash || !commentHomeView?.landmark || !displayViewMatches(commentHomeView)
        || links.length !== 1 || links[0].target || !validDisplayTrigger(links[0]) || !commentElementHidden(links[0])
        || blockingCommentModal(entry.link, new Set())) return;
      await restoreCommentFragment(view.hash, signal);
      if (signal.aborted || !commentViewMatches(position.reference, activeCommentPage())) return;
    }
    var destination = Object.assign({}, view, { landmark:entry.title });
    var detail = { view:destination, steps:steps.concat({ kind:'view', action:'click', trigger:trigger, view:destination }) };
    if (!await restoreDisplaySteps(detail, signal)) return;
    if (restoreList) replayedFragment = readDisplayView();
    return detail;
  }
  function legacyColumnPopover(position){
    var reference = position.reference, target = reference?.fingerprint;
    if (position.anchorId || !position.homePoint || position.presentation || !target?.text || !commentViewMatches(reference, activeCommentPage())) return;
    var popup = resolveCommentFingerprint(target);
    if (!popup?.matches(displayPopupSelector) || displayPopupKind(popup) !== 'popover' || displayPopupVisible(popup)) return;
    // Teleport order and identical filter captions alone do not identify a column.
    var candidates = Array.from(document.querySelectorAll(displayPopupSelector)).filter(function(node){
      return displayPopupKind(node) === 'popover' && commentTargetText(node) === target.text;
    });
    if (candidates.length !== 1 || candidates[0] !== popup) return;
    var control = controlForDisplayPopup(popup);
    if (!hui.control(control)?.toggle
      || !control?.matches('th button[type="button"]') || !validDisplayTrigger(control)
      || linkedDisplayPopup(control) !== popup) return;
    var steps = displayPopupPath(popup);
    var step = steps[0];
    if (steps.length === 1 && step.owner?.tag === 'th'
      && resolveDisplayStep(step, null) === control) {
      return { steps:steps, view:readDisplayView() };
    }
  }
  function recoverArtifactSelectDisplay(evidence){
    if (evidence.sourceRevision !== artifactSourceRevision || evidence.target.tag !== 'li'
      || evidence.scope?.tag !== 'div') return null;
    var view = evidence.view, root = document, steps = [];
    if (!commentPageMatches(evidence, activeCommentPage())) return null;
    if (view.tabs?.length === 1) {
      var tabs = declaredNodes('id', view.tabs[0]);
      var tab = tabs.length === 1 && tabs[0];
      if (!tab?.matches('[role="tab"]') || !renderedDisplayTrigger(tab)) return null;
      var panel = displayTabPanel(tab);
      if (!panel) return null;
      var trigger = displayIdentity(tab);
      if (!trigger) return null;
      root = panel;
      steps.push({ kind:'view', action:'click', trigger:trigger, view:view });
    } else if (!displayViewMatches(view)) return null;
    return uniqueSelectDisplay(root, view, steps, evidence.scope.text, evidence.target.text);
  }
  function unownedMenuOption(data){
    var position = data.position, reference = position?.reference, target = reference?.fingerprint;
    if (!position?.homePoint || position.anchorId || position.presentation || reference?.unresolved
      || target?.tag !== 'li' || target.key || !/^<li[ >]/i.test(data.htmlHint || '')) return false;
    var option = document.createElement('li');
    option.className = data.htmlHint.match(/ class="([^"]*)"/)?.[1] || '';
    option.setAttribute('role', data.htmlHint.match(/ role="([^"]*)"/)?.[1] || '');
    return option.matches(displayOptionSelector);
  }
  function legacySelectDisplay(position){
    var ref = position.reference, target = ref?.fingerprint;
    // Old unmarked HUI options contain an instance-specific id. Require the
    // complete list caption and a single matching option in a verified field.
    if (position.anchorId || position.presentation || !position.homePoint || target?.tag !== 'li'
      || target.key?.attribute !== 'id' || declaredNodes('id', target.key.value).length
      || !commentViewMatches(ref, activeCommentPage())) return null;
    var list = ref.ancestorChain?.find(function(entry){ return entry.identity?.tag === 'ul'; })?.identity;
    if (!list?.text || list.text.length >= 160 || !target.text || !target.selector.startsWith(list.selector + ' > ')) return null;
    return uniqueSelectDisplay(document, readDisplayView(), [], list.text, target.text);
  }
  function calendarReference(position){
    var ref = position.reference, pending = ref?.unresolved;
    var display = pending?.candidate;
    if (!position.anchorId && pending?.reason === 'targetInsufficient' && pending.sourceRevision === artifactSourceRevision
      && ref.fingerprint && (ref.fingerprint.tag === 'td' || ref.ancestorChain?.some(item => item.identity.tag === 'td'))
      && display?.steps.at(-1)?.kind === 'menu' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(display.optionValue)) return display;
  }
  // A day can be picked on the cell or its nested label. Resolve the full
  // date first so an adjacent month's identical day cannot win by text.
  function calendarDayTarget(scope, value, target){
    var days = Array.from(scope.querySelectorAll('td')).filter(function(cell){
      return commentElementRendered(cell) && owningDisplayPopup(cell) === scope && hui.calendarDay(cell) === value;
    });
    if (days.length !== 1) return null;
    var day = days[0];
    if (target.tag === 'td') return matchesFingerprint(day, target) ? day : null;
    var label = uniqueScopeTarget(day, target);
    return label?.closest('td') === day && owningDisplayPopup(label) === scope ? label : null;
  }
  function matchesCalendarReference(display, target, el){
    var popup = owningDisplayPopup(el);
    var control = popup && controlForDisplayPopup(popup);
    var month = control && hui.calendarReplayMonth(control, popup, display.optionValue);
    var step = display.steps.at(-1);
    return month && hui.calendarShowsMonth(month) && displayViewMatches(display.view)
      && resolveDisplayStep(step, owningDisplayPopup(control)) === control && layerMatches(step, popup, el)
      && calendarDayTarget(popup, display.optionValue, target) === el;
  }
  function linkedOptionDisplay(position){
    var ref = position.reference, pending = ref?.unresolved, target = ref?.fingerprint;
    var item = ref?.ancestorChain?.[0]?.identity, list = ref?.ancestorChain?.[1]?.identity;
    if (pending?.reason !== 'targetInsufficient' || pending.sourceRevision !== artifactSourceRevision
      || pending.owner || ref.view.choices || !target?.text || item?.tag !== 'li' || list?.tag !== 'ul'
      || !list.text || list.text.length >= 160 || !item.text || !target.selector.startsWith(item.selector + ' > ')
      || !item.selector.startsWith(list.selector + ' > ') || !commentViewMatches(ref, activeCommentPage())) return;
    // Derive the opener only from a live select bound to the complete list.
    // The unverified path can veto a mismatch, never provide an action.
    var display = uniqueSelectDisplay(document, readDisplayView(), [], list.text, item.text);
    var saved = pending.candidate;
    if (display && saved?.steps.length === 1 && saved.steps[0].kind === 'menu'
      && display.optionValue === saved.optionValue && display.steps[0].trigger.text === saved.steps[0].trigger.text) return display;
  }
  function uniqueSelectDisplay(root, view, steps, menuText, optionText){
    var matches = Array.from(root.querySelectorAll(hui.selectors.selects + ', [role="combobox"]')).flatMap(function(control){
      if (hui.control(control)?.kind !== 'select' || !validDisplayTrigger(control)
        || (root === document && !commentElementRendered(control)) || owningDisplayPopup(control)) return [];
      var popup = linkedDisplayPopup(control);
      if (!popup?.matches(hui.selectors.selectMenus + ', [role="listbox"]') || commentTargetText(popup) !== menuText) return [];
      var options = Array.from(popup.querySelectorAll(displayOptionSelector)).filter(function(option){
        return commentTargetText(option) === optionText;
      });
      var optionValue = options.length === 1 ? displayOptionValue(options[0]) : undefined;
      var trigger = displayIdentity(control), container = displayIdentity(popup, control);
      return trigger && container && optionValue !== undefined
        ? [{ steps:steps.concat({ kind:'menu', action:'click', trigger:trigger, container:container }), view:view, optionValue:optionValue }]
        : [];
    });
    return matches.length === 1 ? matches[0] : null;
  }
  function matchesDisplayTriggerCaption(control, identity, container){
    var caption = displayCaption(control);
    if (!container || hui.control(control)?.kind !== 'select') return caption === identity.text;
    if (caption === identity.text && caption !== control.localName) return true;
    // Older records can carry either the tag name or the menu text as the caption.
    var popup = linkedDisplayPopup(control);
    if (!popup?.matches(hui.selectors.selectMenus + ', [role="listbox"]') || popup.localName !== container.tag) return false;
    var popupCaption = displayCaption(popup);
    var key = container.key;
    return (key ? popup.getAttribute(key.attribute) === key.value : popupCaption === container.text)
      && (caption === identity.text || popupCaption === identity.text);
  }
  function resolveDisplayStep(step, scope, failure){
    if (step.table === null) return null;
    if (navigatesToPopup(step) && displayViewMatches(step.view)) {
      // The opener can be hidden or unmounted on arrival. Only reuse the actual
      // transition witnessed in this document, never another same-named button.
      if (scope) return null;
      var openings = visibleDisplayPopups().map(function(layer){ return displayOpenings.get(layer); }).filter(function(opening){
        var saved = opening?.path[0];
        return navigatesToPopup(saved) && saved.kind === step.kind && displayViewMatches(saved.view)
          && saved.trigger.selector === step.trigger.selector && saved.trigger.text === step.trigger.text
          && saved.trigger.key?.attribute === step.trigger.key?.attribute && saved.trigger.key?.value === step.trigger.key?.value;
      });
      return openings.length === 1 ? openings[0].control : null;
    }
    var cell;
    if (step.table) {
      var native = nativeEvidenceTable(step.table, step.trigger);
      if (!native && step.table.row.nativeTable) return null;
      if (native) {
        if (scope && !scope.contains(native)) return null;
        var row = matchingTableRow(native, step.table.row);
        cell = row && nativeRowCell(row, step.table.row);
      } else {
        var context = huiArtifactTable(step.table, scope);
        var binding = context && huiArtifactRowBinding(step.table, context, step.trigger);
        cell = binding && huiArtifactCell(context, binding);
      }
      if (!cell || step.ownerRegion && hui.displayRowRegion(cell) !== step.ownerRegion) return null;
      if (step.trigger.selector === step.owner?.selector) cell = cell.closest('tr, [role="row"]');
    }
    var control = resolveDisplayTrigger(step.trigger, scope, step.owner, step.ownerRegion, step.container, cell, failure, step);
    if (control && !step.table && step.ownerRegion) {
      // Old row openers only carry the row text. A data set switch can reuse
      // both that text and the same DOM control, without changing the URL.
      var host = hui.tableHost(control);
      if (host && hui.tableCategory(host)) return null;
    }
    return control;
  }
  function resolveDisplayTrigger(identity, scope, owner, ownerRegion, container, cell, failure, step){
    var hoverHash = step?.hoverOwnerHash;
    var click = recordedDialogClicks.get(step);
    var root = cell || scope || document;
    if (!cell && owner && !ownerRegion && owner.tag !== 'tr') {
      var groups = scopeTargets(root, owner, 'scope');
      if (groups.length !== 1) {
        if (failure) failure.reason = groups.length ? 'ownerAmbiguous' : 'missingEntry';
        return null;
      }
      root = groups[0];
    } else if (!cell && owner) {
      var rows = Array.from(root.querySelectorAll('tr, [role="row"]')).filter(function(row){
        if (commentElementHidden(row) || ownerRegion && hui.displayRowRegion(row) !== ownerRegion) return false;
        var primary = hui.displayPrimaryRow(row);
        return primary?.localName === owner.tag
          && (owner.key ? primary.getAttribute(owner.key.attribute) === owner.key.value : commentTargetText(primary) === owner.text);
      });
      if (rows.length !== 1) {
        if (failure) failure.reason = rows.length ? 'ownerAmbiguous' : 'missingEntry';
        return null;
      }
      root = rows[0];
    }
    var candidates = Array.from(root.getElementsByTagName(identity.tag));
    if (owner && root.matches(displayTriggerSelector)) candidates.unshift(root);
    var key = identity.key;
    var matches = candidates.filter(function(control){
      if (control?.localName !== identity.tag || key && control.getAttribute(key.attribute) !== key.value) return false;
      if (!matchesAttributes(control, identity) || identity.text && !matchesDisplayTriggerCaption(control, identity, container)) return false;
      if (!renderedDisplayTrigger(control) && !((hoverHash || click) && transparentDialogButton(control))) return false;
      if (hoverHash && hoverOwnerHash(control) !== hoverHash) return false;
      var linked = container?.key && linkedDisplayPopup(control);
      if (linked && linked.getAttribute(container.key.attribute) !== container.key.value) return false;
      if (scope) {
        // The verified popup can move under body. Match its own controls in the current DOM.
        var popup = owningDisplayPopup(control.parentElement);
        if (popup && popup !== scope && popup === linkedDisplayPopup(control)) popup = owningDisplayPopup(popup.parentElement);
        if (popup !== scope) return false;
      }
      return true;
    });
    if (matches.length > 1 && container?.text && container.text.length < 160
      && matches.every(function(field){ return hui.control(field)?.kind === 'select' && linkedDisplayPopup(field); })) {
      matches = matches.filter(function(field){
        var menu = linkedDisplayPopup(field);
        return menu.localName === container.tag && displayCaption(menu) === container.text;
      });
    }
    if (matches.length !== 1) {
      if (failure) failure.reason = matches.length ? 'entryAmbiguous' : 'missingEntry';
      return null;
    }
    var match = matches[0];
    if (click && !renderedDisplayTrigger(match) && !matchesDisplayNode(match, click.control)) return null;
    if (!cell && !key && !owner && !scope && match !== queryCommentElement(identity.selector)
      && !(container?.key && linkedDisplayPopup(match))) return null;
    return match;
  }
  function displayRowIdentity(row){
    if (row) return [row.nativeTable?.key || row.tableKey, row.category?.key, row.category?.label,
      row.key ? [row.key.property, row.key.value] : row.cells, row.header || row.columnKey || row.column];
  }
  function matchesOpeningRow(step, opening){
    var previous = opening?.path.at(-1)?.table;
    if (!opening || JSON.stringify(displayRowIdentity(previous?.row)) === JSON.stringify(displayRowIdentity(step.table?.row))) return true;
    // A witnessed opener can have a newer snapshot of the same record.
    var saved = step.table?.row, live = previous?.row;
    if (!saved || !live || saved.key || live.key || saved.page !== live.page || step.table.sourceRevision !== artifactSourceRevision) return false;
    var host = opening.control && hui.tableHost(opening.control);
    var columns = host && hui.table(host)?.columns;
    var id = columns && recordColumn(columns);
    if (!id || columns.length !== saved.cells.length || live.cells.length !== columns.length) return false;
    var index = columns.indexOf(id);
    return !!saved.cells[index] && saved.cells[index] === live.cells[index]
      && JSON.stringify(displayRowIdentity({ ...saved, cells:live.cells })) === JSON.stringify(displayRowIdentity(live));
  }
  function matchingDisplayPopup(step, control, before){
    var component = hui.control(control);
    // HUI keeps the dropdown in the DOM while its closing transition plays.
    if (component?.expanded === false) return null;
    var linked = linkedDisplayPopup(control);
    var opening = linked && displayOpenings.get(linked);
    if (linked && !matchesOpeningRow(step, opening)) return null;
    if (linked && opening?.control && opening.control !== control
      && !(before && !before.has(linked))) return null;
    if (linked && displayPopupKind(linked) === step.kind && displayPopupVisible(linked)) return linked;
    var expected = step.container;
    // A previously declared layer may have lost its role. Require both a
    // unique, stable binding and the saved layer identity before accepting it.
    if (!linked && expected?.key?.attribute === 'id' && control.getAttribute('aria-controls') === expected.key.value) {
      var layers = declaredNodes('id', expected.key.value);
      var layer = layers.length === 1 && layers[0];
      if (layer && layer.localName === expected.tag && !layer.matches(displayPopupSelector)
        && displayCaption(layer) === expected.text && displayPopupVisible(layer)
        && (before || displayOpenings.get(layer)?.control === control)) return layer;
    }
    var matches = visibleDisplayPopups().filter(function(popup){
      if (displayPopupKind(popup) !== step.kind || popup.localName !== expected.tag) return false;
      if (navigatesToPopup(step) && !navigationPopupMatches(step, control, popup)) return false;
      var observed = displayOpenings.get(popup);
      var pending = checkingOpenings?.get(popup);
      if (pending?.control === control && pending.parent === owningDisplayPopup(control)) {
        observed = { control:control, path:[pending.step] };
      }
      if (observed?.control === control) return matchesOpeningRow(step, observed);
      if (!before || before.has(popup) || (observed?.control.isConnected && observed.control !== control)) return false;
      return expected.key ? popup.getAttribute(expected.key.attribute) === expected.key.value : displayCaption(popup) === expected.text;
    });
    return matches.length === 1 ? matches[0] : null;
  }
  function activeDisplayChain(display){
    if (display.steps.some(inlinePanelStep)) {
      display = { view:display.view, steps:display.steps.filter(step => !inlinePanelStep(step)) };
    }
    var lastView = display.steps.map(function(step){ return step.kind; }).lastIndexOf('view');
    if (!displayViewMatches(display.view)) return display.steps;
    var last = display.steps[lastView];
    if (last?.container && !visibleStepPanel(last)) return display.steps;
    return display.steps.slice(lastView + 1);
  }
  async function activateDisplayView(control, action, view, signal, destination, completePress){
    if (!commentHomeView) rememberCommentHome(readDisplayView(), true);
    var deadline = Date.now() + commentRenderWait;
    // Fragment navigation updates location before a router's hashchange handler
    // can finish rendering the list. That handler would undo the next detail click.
    var previous = location.hash, pendingHash = false;
    var section = visibleSectionFragment(previous) && readDisplayView();
    function onPopState(){ pendingHash = location.hash !== previous; }
    function onHashChange(){ pendingHash = false; }
    window.addEventListener('popstate', onPopState);
    window.addEventListener('hashchange', onHashChange);
    try {
      var input = restoredInput(signal, control, action);
      var pressed = activateDisplayControl(control, action, true);
      var frames = 0;
      while (!signal.aborted && Date.now() < deadline) {
        await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
        if (signal.aborted || pendingHash) continue;
        if (section && location.hash === previous && sectionLeftView(previous)) {
          var rendered = readDisplayView();
          if (rendered.landmark !== section.landmark || rendered.pageId !== section.pageId) departedSection = rendered;
        }
        if (displayViewMatches(view) || destination && displayViewMatches(destination)) {
          confirmRestoredInput(signal, input);
          return true;
        }
        if (section) departedSection = null;
        // An uncancelled press on a fragment link normally continues with a
        // click. Give sync handlers and the next paint a chance to navigate.
        if (pressed && completePress && ++frames === 2 && completePress()) {
          if (input) input.step.action = 'click';
          deadline = Date.now() + commentRenderWait;
        }
      }
      return false;
    } finally {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('hashchange', onHashChange);
    }
  }
  async function restoreCommentTab(reference, signal){
    var view = reference?.view;
    if (!commentPageMatches(reference, activeCommentPage())) return false;
    var active = activeCommentTabs();
    var missing = view.tabs?.filter(function(id){ return !active.includes(id); });
    if (missing?.length !== 1) return false;
    var candidates = declaredNodes('id', missing[0]);
    var tab = candidates.length === 1 ? candidates[0] : null;
    var group = displayTabPanel(tab) && tab.closest('[role="tablist"]');
    if (!group || !renderedDisplayTrigger(tab) || blockingCommentModal(tab, new Set())) return false;
    var selected = Array.from(group.querySelectorAll(tabControl)).filter(function(control){
      return control.closest('[role="tablist"]') === group && active.includes(control.id);
    });
    if (selected.length !== 1 || !displayTabPanel(selected[0])
      || JSON.stringify(active.filter(function(id){ return id !== selected[0].id; }).concat(tab.id).sort())
        !== JSON.stringify(view.tabs) || signal.aborted) return false;
    return activateDisplayView(tab, 'click', view, signal);
  }
  function layerMatches(step, popup, subject, capture){
    if (!popup?.contains(subject) || popup.localName !== step.container.tag) return false;
    var caption = popupLabel(popup);
    if (step.container.label ? step.container.label !== caption : caption && caption !== step.container.text) return false;
    var keys = recordKeys(subject, popup.parentElement);
    if (keys.length > 25) return false;
    var linked = linkedRecord(subject, popup);
    if (linked === false) return false;
    if (capture) {
      step.contentKeys = keys;
      step.contentOwner = linked;
      var choices = captureChoices(subject);
      if (choices.length > 8) return false;
      step.contentChoices = choices.length ? choices : undefined;
    }
    if (!sameKeys(step.contentKeys, keys) || !choicesMatch({ choices:step.contentChoices }, subject)) return false;
    if (!step.contentOwner) return !linked;
    return linked && scopeElement(linked.root) === readRecordOwner(step.contentOwner).root
      && linked.record.key === step.contentOwner.record.key;
  }
  function readArtifactDisplays(display, failure, captureTarget){
    if (!displayViewMatches(display.view)) return null;
    var scope = null, containers = [], control, previous;
    for (var step of activeDisplayChain(display)) {
      control = resolveDisplayStep(step, scope, failure);
      if (!control || previous && !layerMatches(previous, scope, control, captureTarget)) return null;
      previous = step;
      scope = matchingDisplayPopup(step, control, null);
      if (!scope || step.form && !scope.contains(resolveCommentFingerprint(step.form))) return null;
      var key = step.table?.row.key;
      if (isLabelledRowKey(key) && !dialogHasRowKey(scope, key)) return null;
      containers.push(scope);
    }
    if (previous && captureTarget && !layerMatches(previous, scope, captureTarget, true)) return null;
    return { scope:scope, containers:containers, calendarMonth:hui.calendarReplayMonth(control, scope, display.optionValue) };
  }
  var popupImageRevisions = new WeakMap();
  var lastFocusedImages = new WeakMap();
  var recoveredPopupImages = new WeakMap();
  function popupImageRevision(image){
    if (image.hasAttribute('srcset') || image.closest('picture')) return;
    var source = resourceIdentity(image.getAttribute('src'));
    if (!source) return;
    var cached = popupImageRevisions.get(image);
    if (cached?.source === source) return cached.revision;
    var hash = 2166136261;
    for (var index = 0; index < source.length; index++) {
      hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
    }
    var revision = source.length + ':' + (hash >>> 0).toString(16);
    popupImageRevisions.set(image, { source:source, revision:revision });
    return revision;
  }
  function popupImageMatches(image, evidence){
    var revision = evidence.imageRevision || recoveredPopupImages.get(evidence);
    if (revision) {
      if (!image.complete || !image.naturalWidth) return false;
      var current = popupImageRevision(image);
      if (current === revision || evidence.target.resourceHash && resourceHash(image) === evidence.target.resourceHash) return true;
      // Canvas encoders can produce different bytes in the client and browser.
      // Require the same document, saved dialog title and current opener's image.
      var step = evidence.display.steps.at(-1);
      if (!current || evidence.sourceRevision !== artifactSourceRevision || step?.kind !== 'dialog'
        || !image.src.startsWith('data:image/') || !image.alt || image.alt !== step.container?.text) return false;
      var control = displayOpenings.get(owningDisplayPopup(image))?.control;
      var thumbnails = control?.querySelectorAll('img');
      return thumbnails?.length === 1 && popupImageRevision(thumbnails[0]) === current;
    }
    // A reused image can still show the previous opener's pixels before the next request starts.
    var previous = lastFocusedImages.get(image);
    if (!previous || previous.trigger === JSON.stringify(evidence.display.steps.at(-1).trigger)) return true;
    return image.complete && image.naturalWidth > 0 && previous.source !== image.getAttribute('src');
  }
  function matchesDisplayTarget(element, target){
    return matchesFingerprint(element, target) || !target.resourceHash && !target.key && !target.placeholder && !target.label
      && !commentTargetText(element) && matchesAttributes(element, target) && displayCaption(element) === target.text;
  }
  function findDisplayedArtifactTarget(evidence){
    var open = readArtifactDisplays(evidence.display);
    if (!open || open.calendarMonth && !hui.calendarShowsMonth(open.calendarMonth)) return null;
    var scope = open.scope;
    if (!scope) {
      var target = resolveCommentFingerprint(evidence.target);
      return commentElementRendered(target) ? target : null;
    }
    var key = evidence.target.key;
    var value = evidence.display.optionValue;
    if (value === undefined && evidence.target.tag === 'dd' && popupEntry(evidence.display)?.table
      && evidence.sourceRevision === artifactSourceRevision) {
      var field = queryCommentElement(evidence.target.selector);
      var term = field?.previousElementSibling;
      var saved = legacyObjectReferences.get(evidence)?.[0]?.identity;
      if (term?.localName === 'dt' && saved?.selector === domSelectorFor(field.parentElement)
        && owningDisplayPopup(field) === scope && commentElementRendered(field) && fieldValueMatches(field, evidence.target)) {
        var label = commentTargetContent(term);
        if (label && saved.text?.includes(label + evidence.target.text)
          && uniqueScopeTarget(scope, { tag:'dt', text:label }) === term) return field;
      }
    }
    var container = evidence.display.steps.at(-1).container;
    var rootTarget = value === undefined && evidence.target.selector === container.selector;
    var group = value === undefined && evidence.scope?.selector.startsWith(container.selector + ' > ')
      ? uniqueScopeTarget(scope, evidence.scope, 'scope') : scope;
    if (!group) return null;
    // Older captures used a per-mount field id. Only recover the sole field
    // at the saved relative path inside the verified popup on the same source.
    if (key?.attribute === 'id' && hui.generatedFieldId(evidence.target.tag, key.value)) {
      if (evidence.sourceRevision !== artifactSourceRevision || !evidence.target.selector.startsWith(container.selector + ' > ')) return null;
      var fields = Array.from(group.getElementsByTagName(evidence.target.tag)).filter(function(field){
        return commentElementRendered(field) && owningDisplayPopup(field) === scope;
      });
      var field = fields.length === 1 && fields[0];
      return field && hui.generatedFieldId(field.localName, field.id)
        && matchesFingerprint(field, { ...evidence.target, key:undefined })
        && domSelectorFor(field) === domSelectorFor(scope) + evidence.target.selector.slice(container.selector.length) ? field : null;
    }
    // A pin on an option's label belongs to the option with the saved value.
    // Verify both the option and its actual child, without selecting it.
    if (value !== undefined && evidence.scope?.tag === 'li' && evidence.target.selector.startsWith(evidence.scope.selector + ' > ')) {
      var items = Array.from(group.querySelectorAll(displayOptionSelector)).filter(function(item){
        return commentElementRendered(item) && owningDisplayPopup(item) === scope && displayOptionValue(item) === value;
      });
      var item = items.length === 1 && items[0];
      if (!item || !matchesFingerprint(item, evidence.scope)) return null;
      var child = uniqueScopeTarget(item, evidence.target);
      return child?.closest(displayOptionSelector) === item ? child : null;
    }
    if (open.calendarMonth) return calendarDayTarget(group, value, evidence.target);
    var candidates = (rootTarget ? [scope] : Array.from(group.querySelectorAll(value !== undefined ? displayOptionSelector : evidence.target.tag)))
      .filter(function(el){
        if (!commentElementRendered(el) || owningDisplayPopup(el) !== scope) return false;
        if (value !== undefined) {
          if (displayOptionValue(el) !== value) return false;
          var transient = key?.attribute === 'id' && hui.generatedId(key.value) && hui.generatedId(el.id);
          return matchesFingerprint(el, transient ? { ...evidence.target, key:undefined } : evidence.target);
        }
        if (el.localName !== evidence.target.tag) return false;
        if (el.localName === 'img' && !popupImageMatches(el, evidence)) return false;
        return matchesDisplayTarget(el, evidence.target);
      });
    if (candidates.length === 1) return candidates[0];
    if (candidates.length < 2 || key || value !== undefined
      || !candidates.every(function(node){ return node.contains(candidates.at(-1)); })) return null;
    // The verified popup can move under body. Use the path inside it to
    // distinguish nested wrappers whose tag and text are identical.
    var prefix = container.selector + ' > ';
    if (!evidence.target.selector.startsWith(prefix)) return null;
    var relativePath = evidence.target.selector.slice(prefix.length);
    var scopePath = domSelectorFor(scope) + ' > ';
    return candidates.find(function(el){ return domSelectorFor(el) === scopePath + relativePath; }) || null;
  }
  function activateDisplayControl(control, action, open){
    var component = hui.control(control);
    displayGestures = [];
    displayReplayControl = control;
    try {
      if (component?.setOpen && open !== undefined) {
        component.setOpen(open);
      } else if (action === 'hover') {
        // A menu may delegate hover to a transparent child covering the item.
        var box = control.getBoundingClientRect();
        var mouse = { clientX:box.left + box.width / 2, clientY:box.top + box.height / 2 };
        var hit = document.elementFromPoint?.(mouse.clientX, mouse.clientY);
        var over = hit && control.contains(hit) ? hit : control;
        over.dispatchEvent(new MouseEvent('mouseover', { ...mouse, bubbles:true }));
        control.dispatchEvent(new MouseEvent('mouseenter', mouse));
        if (over !== control) over.dispatchEvent(new MouseEvent('mouseenter', mouse));
      } else if (action === 'focus') {
        control.focus({ preventScroll:true });
      } else if (action === 'dblclick' || action === 'contextmenu') {
        var rect = control.getBoundingClientRect();
        control.dispatchEvent(new MouseEvent(action, { bubbles:true, cancelable:true,
          button:action === 'contextmenu' ? 2 : 0, detail:action === 'dblclick' ? 2 : 1,
          clientX:rect.left + rect.width / 2, clientY:rect.top + rect.height / 2 }));
      } else if (action === 'pointerdown') {
        return control.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, cancelable:true, button:0, pointerType:'mouse', isPrimary:true }));
      } else if (action !== 'click') {
        control.dispatchEvent(new KeyboardEvent('keydown', { key:action, bubbles:true, cancelable:true }));
      } else {
        control.click();
      }
    } finally { displayReplayControl = null; }
  }
  var artifactOpenedDisplays = [];
  var pendingArtifactOpening = null;
  // A fading layer can still intercept input until its layout box disappears.
  function artifactOverlayRendered(el){
    return el?.isConnected && el.getClientRects().length > 0
      && getComputedStyle(el).visibility !== 'hidden';
  }
  function visibleArtifactBackdrops(){
    return Array.from(document.querySelectorAll(hui.selectors.backdrop)).filter(artifactOverlayRendered);
  }
  function beginArtifactOpening(step, control, scope, signal, previewRevision){
    var opening = openArtifactPopup(step, control, scope, previewRevision);
    pendingArtifactOpening = opening;
    var clearOpening = function(){ if (pendingArtifactOpening === opening) pendingArtifactOpening = null; };
    opening.then(clearOpening, clearOpening);
    return waitForDeclaredOperation(opening, signal);
  }
  // Only shorten CSS motion introduced by the verified replay action. Keep the
  // browser's normal end events and the framework's own close/veto semantics.
  function settleReplayMotion(entry){
    if (entry.request !== commentFocusRequest || displayOpenings.get(entry.popup) !== entry.opening) return;
    shortenReplayMotion(entry.popup, entry.step.kind, entry.motion, entry.backdrop);
  }
  function shortenReplayMotion(surface, kind, motion, backdrop){
    var wrapper = surface.parentElement;
    var layers = [surface, backdrop];
    // A router may keep the page root and animate its single content pane.
    if (kind === 'page' && surface.childElementCount === 1) layers.push(surface.firstElementChild);
    if (kind === 'dialog' && wrapper && wrapper !== document.body && wrapper.childElementCount === 1
      && getComputedStyle(wrapper).position === 'fixed') layers.push(wrapper);
    for (var layer of layers) {
      for (var animation of layer?.getAnimations?.() || []) {
        if (motion?.has(animation) || animation.playState !== 'running' || animation.playbackRate !== 1
          || !(window.CSSAnimation && animation instanceof CSSAnimation || window.CSSTransition && animation instanceof CSSTransition)) continue;
        var effect = animation.effect, duration = effect?.getComputedTiming().endTime;
        if (!Number.isFinite(duration) || duration < 80 || duration > 3000 || effect.getTiming().iterations !== 1) continue;
        if (effect.getKeyframes().some(function(frame){
          return ['opacity','transform','translate','scale'].some(function(property){ return property in frame; });
        })) animation.playbackRate = duration / (nestedPreview && kind === 'dialog' ? 16 : 50);
      }
    }
  }
  async function openArtifactPopup(step, control, scope, previewRevision){
    var request = commentFocusRequest, motion = new WeakSet(document.getAnimations?.());
    var before = new Set(visibleDisplayPopups({ forgetClosed:true, beforeGesture:true }));
    var backdrops = step.kind === 'dialog' ? visibleArtifactBackdrops() : [];
    var prior = new Map(Array.from(control.attributes, attr => [attr.name, attr.value]));
    var path = (displayOpenings.get(scope)?.path || displayPopupPath(scope)).concat(step);
    activateDisplayControl(control, step.action, true);
    var deadline = Date.now() + commentRenderWait;
    do {
      await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
      if (navigatesToPopup(step) && !displayViewMatches(step.view)) continue;
      var popup = matchingDisplayPopup(step, control, before);
      if (!popup || step.form && !popup.contains(resolveCommentFingerprint(step.form))) continue;
      var opening = rememberDisplayOpening(popup, control, path, scope);
      if (!opening) continue;
      opening.previewRevision = previewRevision;
      // Only the same bound opener that actually changed with this layer may
      // toggle it back. A stale accessibility hint alone is not evidence.
      if (step.action === 'click' && opening.control === control && !before.has(popup)
        && linkedDisplayPopup(control) === popup && !control.form && !control.matches(':any-link')) {
        var changes = Array.from(control.attributes).filter(attr =>
          /^(aria-|data-)/.test(attr.name) && !attr.name.startsWith('data-od-')
          && prior.has(attr.name) && prior.get(attr.name) !== attr.value
          && /^(true|false)$/.test(attr.value) && /^(true|false)$/.test(prior.get(attr.name)));
        if (changes.length === 1) opening.toggle = { name:changes[0].name, value:changes[0].value };
      }
      var added = step.kind === 'dialog' && !backdrops.length ? visibleArtifactBackdrops() : [];
      var entry = { popup:popup, control:opening.control, step:step, opening:opening,
        backdrop:added.length === 1 ? added[0] : null, closing:false, motion:motion, request:request };
      artifactOpenedDisplays.push(entry);
      settleReplayMotion(entry);
      return popup;
    } while (Date.now() < deadline);
    return null;
  }
  async function closeArtifactDisplay(entry){
    var { popup, control } = entry, dismissed;
    if (!displayPopupVisible(popup)) return false;
    if (popup.matches('dialog[open]')) popup.close();
    else if (popup.matches('[popover]')) popup.hidePopover?.();
    else if (popup.matches('details')) popup.open = false;
    else if (hui.control(control)?.setOpen) activateDisplayControl(control, 'click', false);
    else if (entry.step.kind === 'dialog' && (dismissed = await hui.closeDialog(popup)) !== false) return dismissed;
    else if (entry.opening.toggle && control.getAttribute(entry.opening.toggle.name) === entry.opening.toggle.value
      && validDisplayTrigger(control) && linkedDisplayPopup(control) === popup
      && resolveDisplayStep(entry.step, null) === control) activateDisplayControl(control, 'click', false);
    else if (entry.step.kind === 'popover' && entry.step.action === 'click' && renderedDisplayTrigger(control)
      && hui.control(control)?.toggle
      && linkedDisplayPopup(control) === popup) activateDisplayControl(control, 'click', false);
    else return false;
    return true;
  }
  async function releaseArtifactDisplays(id, signal){
    if (pendingArtifactOpening) await waitForDeclaredOperation(pendingArtifactOpening, signal);
    if (signal.aborted) return;
    var destination = artifactAnchors.get(id);
    var steps = destination?.display ? activeDisplayChain(destination.display) : [];
    for (var entry of artifactOpenedDisplays.slice().reverse()) {
      if (entry.closing) continue;
      if (displayOpenings.get(entry.popup) !== entry.opening || !displayPopupVisible(entry.popup)) {
        artifactOpenedDisplays.splice(artifactOpenedDisplays.indexOf(entry), 1);
        continue;
      }
      // A teleported child may have identical controls for different parent
      // records. Only the common prefix of the two open paths can be reused.
      var keep = entry.opening.path.every(function(step, index){
        return JSON.stringify(step) === JSON.stringify(steps[index]);
      });
      if (!keep) {
        entry.request = commentFocusRequest;
        entry.motion = new WeakSet(document.getAnimations?.());
        var closing = await closeArtifactDisplay(entry);
        if (closing === null) return false;
        entry.closing = closing;
        if (!entry.closing) artifactOpenedDisplays.splice(artifactOpenedDisplays.indexOf(entry), 1);
      }
    }
    // A teleported HUI filter closes with a delay. An independent dialog or
    // table can start restoring meanwhile. Keep the closing entry so switching
    // back to that filter still waits for its previous close to finish.
    var next = steps[0], independentTarget;
    if (artifactOpenedDisplays.some(function(entry){ return entry.closing && entry.step.kind === 'popover'; })) {
      if (next?.kind === 'dialog') {
        independentTarget = resolveDisplayStep(next, null);
      } else if (!next && destination?.row) independentTarget = huiArtifactTable(destination)?.host;
    }
    function anyDisplayClosing(){
      artifactOpenedDisplays = artifactOpenedDisplays.filter(function(entry){
        return !entry.closing || artifactOverlayRendered(entry.backdrop)
          || displayOpenings.get(entry.popup) === entry.opening && artifactOverlayRendered(entry.popup);
      });
      return artifactOpenedDisplays.some(function(entry){
        if (!entry.closing) return false;
        settleReplayMotion(entry);
        return !independentTarget?.isConnected || entry.backdrop || entry.step.kind !== 'popover'
          || entry.popup.matches('[aria-modal="true"]')
          || entry.control === independentTarget || entry.popup.contains(independentTarget);
      });
    }
    while (!signal.aborted && anyDisplayClosing()) {
      await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
    }
  }
  function recoverPanelView(evidence){
    var scope = evidence.scope;
    if (scope?.key?.attribute !== 'id'
      || evidence.sourceRevision !== artifactSourceRevision || !evidence.target.selector.startsWith(scope.selector + ' > ')) return;
    var panel = resolveCommentFingerprint(scope);
    if (!panel?.matches('[role="tabpanel"]') || !commentElementHidden(panel)) return;
    var owners = Array.from(document.querySelectorAll(tabControl)).filter(function(control){
      return displayTabPanel(control) === panel;
    });
    if (owners.length !== 1) return null;
    var tab = owners[0];
    if (evidence.view.tabs?.includes(tab.id)) return evidence;
    if (!commentViewMatches(evidence, activeCommentPage())) return null;
    // Keep independent tab groups exactly as they are.
    var group = tab.closest('[role="tablist"]');
    var others = activeCommentTabs().filter(function(id){
      return document.getElementById(id)?.closest('[role="tablist"]') !== group;
    });
    return { view:{ ...evidence.view, tabs:others.concat(tab.id).sort() } };
  }
  // A peer layout cannot establish what a neighbouring action does. Only
  // reuse a disclosure witnessed in this document for the same target.
  function observedInlineSteps(position, evidence, display){
    var steps = [];
    if (!inlineOpenings.size || !displayViewMatches(display.view)) return steps;
    for (var entry of position.reference?.ancestorChain || []) {
      var container = entry.identity;
      var opening = inlineOpenings.get(container?.selector);
      if (!opening || !displayViewMatches(opening.view) || !container.text || opening.text !== container.text
        || !evidence.target.selector.startsWith(container.selector + ' > ')) continue;
      steps.unshift({ kind:'view', view:display.view, action:opening.action, container:container, trigger:opening.trigger });
    }
    return steps;
  }
  // Old comments may have no recorded opening. Only trust an explicit
  // disclosure bound to the exact saved ancestor of the original target.
  function declaredInlineSteps(position, evidence){
    if (!evidence || evidence.display || evidence.sourceRevision !== artifactSourceRevision) return [];
    var target = resolveCommentFingerprint(evidence.target);
    if (!target || domSelectorFor(target) !== evidence.target.selector) return [];
    var steps = [];
    for (var entry of position.reference?.ancestorChain || []) {
      var container = entry.identity;
      if (container?.key?.attribute !== 'id' || !container.text) continue;
      var panel = resolveCommentFingerprint(container);
      if (!panel?.contains(target) || domSelectorFor(panel) !== container.selector
        || commentTargetText(panel) !== container.text || !commentElementHidden(panel)) continue;
      var controls = declaredNodes('aria-controls', panel.id);
      var control = controls.length === 1 && controls[0];
      if (!control || !control.matches('button[aria-expanded="false"], [role="button"][aria-expanded="false"]')
        || control.form || panel.contains(control) || control.matches('[aria-haspopup], [role="tab"], :any-link')) continue;
      var trigger = displayIdentity(control);
      if (trigger) steps.unshift({ action:'click', trigger:trigger, container:container, control:control });
    }
    return steps;
  }
  async function restoreArtifactDisplay(position, signal, declared){
    var id = position.anchorId;
    var evidence = scopedEvidence(position) || artifactAnchors.get(id);
    if (!evidence) return { status:'unavailable' };
    var display = evidence.display;
    var blocked = { status:'blocked', reason:'notVisible' };
    if (signal.aborted) return { status:'cancelled' };
    display ||= recoverArtifactSelectDisplay(evidence);
    var sameSource = evidence.sourceRevision === artifactSourceRevision;
    var panels = [];
    if (display) {
      if (!evidence.display) artifactAnchors.set(id, Object.assign({}, evidence, { display:display }));
      if (!await restoreDisplaySteps(display, signal, sameSource, blocked, evidence) || signal.aborted) {
        return signal.aborted ? { status:'cancelled' } : blocked;
      }
      panels = display.steps.filter(inlinePanelStep);
      if (!displayViewMatches(display.view)) return panels.length ? blocked : { status:'pending' };
    }
    // Older captures can lack the entire path when the first action opened a panel.
    var witnessed = observedInlineSteps(position, evidence, display || evidence);
    if (!panels.length) panels = witnessed;
    if (!panels.length && declared?.length && displayViewMatches(evidence.view)) panels = declared;
    if (!panels.length) return { status:display ? 'restored' : 'unavailable' };
    var scope = null;
    if (display?.steps.some(function(step){ return step.kind !== 'view'; })) {
      scope = readArtifactDisplays(display)?.scope;
      if (!scope) return blocked;
    }
    for (var step of panels) {
      if (step.action !== 'click' && step.action !== 'focus' || !evidence.target.selector.startsWith(step.container.selector + ' > ')
        && evidence.target.selector !== step.container.selector) return blocked;
      var panel = visibleInlinePanel(step.container, scope);
      if (panel) continue;
      var previous = queryCommentElement(step.container.selector);
      if (previous && !commentElementHidden(previous)) return blocked;
      var control = inlineTrigger(step.trigger, scope);
      if (!sameSource && !witnessed.includes(step) || !control
        || blockingCommentModal(control, new Set()) || signal.aborted) return blocked;
      if (step.control && (control !== step.control || !previous || control.getAttribute('aria-controls') !== previous.id
        || control.getAttribute('aria-expanded') !== 'false')) return blocked;
      activateDisplayControl(control, step.action, true);
      var deadline = Date.now() + commentRenderWait;
      do {
        await new Promise(resolve => window.requestAnimationFrame(resolve));
        if (signal.aborted) return { status:'cancelled' };
        panel = visibleInlinePanel(step.container, scope);
      } while ((!panel || commentElementHidden(panel)) && Date.now() < deadline);
      if (!panel || commentElementHidden(panel)) return { status:'blocked', reason:'renderTimeout' };
      var current = control.isConnected ? control : queryCommentElement(step.trigger.selector);
      if (current) rememberInlineOpening(panel, current, step.trigger, step.action);
      artifactProjectionDirty = true;
    }
    return { status:'restored' };
  }
  async function restoreDisplaySteps(display, signal, sameSource, failure, evidence){
    var scope = null, resolved = [], steps = activeDisplayChain(display), control;
    if (steps.some(step => step.hoverOwnerHash) && (!sameSource || !restoredDisplays.has(signal))) return false;
    var replayed = [];
    var fromHome = location.protocol === 'about:' && !location.hash && display.view.hash
      && commentHomeView?.landmark && displayViewMatches(commentHomeView);
    while (steps.length) {
      if (signal.aborted) return false;
      // A preceding step can mount a tablist that was absent when replay started.
      steps = compactDisplayTabSteps(steps);
      var step = steps.shift();
      if (navigatesToPopup(step) && displayViewMatches(step.view) && !resolveDisplayStep(step, scope)) {
        if (failure) failure.reason = 'missingEntry';
        return false;
      }
      if (navigatesToPopup(step) && !displayViewMatches(step.view)) {
        // Older storage filters new fields. The previous verified step or
        // initial document still identifies where the shortcut was available.
        var source = step.fromView || replayed.at(-1)?.view || commentHomeView;
        if (!sameSource || !source || !displayViewMatches(source) || step.action !== 'click') return false;
      }
      // An intermediate fragment can still drive a router before the next step.
      if (step.kind === 'view' && !step.container && step.view.hash === location.hash && displayViewMatches(step.view)) {
        var current = readDisplayView();
        replayed = (displayViewPaths.get(JSON.stringify(current)) || displayEntryForActiveView(current)).slice();
        scope = null; resolved = []; continue;
      }
      control = resolveDisplayStep(step, scope);
      var deadline = Date.now() + commentRenderWait;
      var pendingTable = step.table && Object.assign({ target:step.trigger }, step.table);
      // Legacy row openers only recorded the owner and the trigger.
      if (!step.table && sameSource && step.owner?.tag === 'tr' && step.ownerRegion === 'main') {
        pendingTable = { sourceRevision:artifactSourceRevision, target:step.trigger };
      }
      while (!control && !signal.aborted && Date.now() < deadline) {
        if (pendingTable) {
          var restored = await restoreTableDependency(pendingTable, signal, scope, function(){ return !!resolveDisplayStep(step, scope); });
          if (restored === false) return false;
          if (restored) pendingTable = null;
          control = resolveDisplayStep(step, scope);
          if (control) break;
        }
        await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
        control = resolveDisplayStep(step, scope);
      }
      if (signal.aborted) return false;
      if (!control && failure) control = resolveDisplayStep(step, scope, failure);
      if (!control) {
        if (failure && failure.reason === 'notVisible') failure.reason = 'missingEntry';
        return false;
      }
      if (step.kind === 'menu' || step.kind === 'popover') {
        if (!await waitForDisplayControl(control, deadline, signal)) {
          if (failure) failure.reason = 'renderTimeout';
          return false;
        }
        if (resolveDisplayStep(step, scope, failure) !== control) return false;
      }
      if (step === popupEntry(display) && !verifyOpener(evidence, step, control)
        || scope && !layerMatches(replayed.at(-1), scope, control)) {
        if (failure) failure.reason = 'ownerAmbiguous';
        return false;
      }
      if (step.kind !== 'view' && step.container?.key?.attribute === 'id' && control.hasAttribute('aria-controls')
        && !controlledIds(control).includes(step.container.key.value)) return false;
      var popup = step.kind === 'view' ? null : matchingDisplayPopup(step, control, null);
      if (!popup) {
        if (blockingCommentModal(control, new Set(resolved))) return false;
        if (step.kind === 'view') {
          if (!verifyPanelStep(step, control, sameSource, true)) return false;
          if (step.container && visibleStepPanel(step) && displayViewMatches(step.view)) {
            scope = null; resolved = []; continue;
          }
          var linkView = sameSource && step.action === 'pointerdown' && step.view.hash
            && control.matches('a[href]:not([target])') && control.getAttribute('href') === step.view.hash
            && readDisplayView();
          // Snapshot the live opener before navigation can unmount its row.
          var trigger = displayIdentity(control) || step.trigger;
          var confirmed = Object.assign({ kind:'view', action:step.action, trigger:trigger, container:step.container },
            displayTriggerOwner(control, trigger));
          function completePress(){
            if (!linkView || signal.aborted || JSON.stringify(readDisplayView()) !== JSON.stringify(linkView)
              || control !== resolveDisplayStep(step, scope) || control.getAttribute('href') !== step.view.hash
              || blockingCommentModal(control, new Set(resolved))) return false;
            confirmed.action = 'click';
            activateDisplayControl(control, 'click', true);
            return true;
          }
          if (!await activateDisplayView(control, step.action, step.view, signal, display.view, completePress)) return false;
          if (step.container && (!visibleStepPanel(step) || !verifyPanelStep(step, control, sameSource))) return false;
          confirmed.view = readDisplayView();
          replayed.push(confirmed);
          rememberDisplayPath(confirmed.view, replayed);
          // A mounted page can already remember the destination tab.
          if (displayViewMatches(display.view)) {
            if (fromHome) replayedFragment = readDisplayView();
            steps = activeDisplayChain(display);
          }
          scope = null;
          resolved = [];
          continue;
        }
        if (step.hoverOwnerHash && !displayViewMatches(display.view)) return false;
        var click = recordedDialogClicks.get(step);
        var verifyClick = click && !renderedDisplayTrigger(control);
        if (verifyClick && (!sameSource || !restoredDisplays.has(signal) || !displayViewMatches(display.view)
          || displayState(click.before) !== click.before)) return false;
        // Adopt the popup transition along with the navigation only after an exact hit.
        var input = restoredInput(signal, control, step.action);
        popup = await beginArtifactOpening(step, control, scope, signal);
        if (!popup || popup === 'aborted' || popup === 'error' || signal.aborted) return false;
        if (verifyClick && displayState(click.effect) !== click.effect) return false;
        confirmRestoredInput(signal, input);
      }
      scope = popup;
      resolved.push(popup);
      replayed.push(step);
    }
    var calendar = hui.calendarReplayMonth(control, scope, display.optionValue);
    if (calendar && !hui.calendarShowsMonth(calendar)) {
      if (signal.aborted) return false;
      var shownMonth = new Date(2000, 0, 1);
      shownMonth.setFullYear(calendar.year, calendar.month, 1);
      // HUI keeps the displayed month separate from the selected form value.
      calendar.panel.date = shownMonth;
      await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
      if (signal.aborted || !hui.calendarShowsMonth(calendar)) return false;
    }
    projectArtifactAnchors();
    return true;
  }
  function artifactRowCells(row){
    return Array.from(row.querySelectorAll(':scope > td, :scope > th, :scope > [role="cell"], :scope > [role="gridcell"]'))
      .map(commentTargetText);
  }
  function artifactRowKey(row){
    var keys = new Set();
    for (var node of [row, ...row.querySelectorAll('[data-comment-row-key]')]) {
      if (node.closest('tr, [role="row"]') !== row) continue;
      var value = node.getAttribute('data-comment-row-key');
      if (value) keys.add(value);
    }
    var key = keys.size === 1 && keys.values().next().value;
    return key && key.length <= 160 ? { property:'data-comment-row-key', value:key } : null;
  }
  function renderedColumn(row, column, columns){
    var cells = Array.from(row.cells || row.children);
    var named = column.id && cells.filter(cell => cell.classList.contains(column.id));
    if (named?.length) return named.length === 1 ? named[0] : null;
    // Only a complete, unmerged row has a one-to-one column order. Never
    // project a shortened fixed mirror or contradict an existing binding.
    if (cells.length !== columns.length || cells.some(function(cell, index){
      return cell.colSpan > 1 || cell.rowSpan > 1 || columns.some(function(other, i){
        return i !== index && other.id && cell.classList.contains(other.id);
      });
    })) return null;
    return cells[columns.indexOf(column)];
  }
  function huiColumns(table, host){
    var columns = table.columns, rows = table.data, key = table.rowKey;
    if (!Array.isArray(columns) || !Array.isArray(rows) || !rows.length || typeof key !== 'string'
      || !declaredMarkerKey.test(key) || columns.some(function(column){ return column.property === key; })) return columns;
    // A slot column can omit prop. Infer it only from a unique match of
    // the declared row keys against the rendered column, never a row index.
    var rendered = hui.tableRows(host);
    if (rendered.length !== rows.length) return columns;
    var keys = rows.map(function(row){ return String(row?.[key] ?? ''); });
    if (keys.includes('') || new Set(keys).size !== keys.length) return columns;
    var matching = columns.filter(function(column){
      return !column.property && rendered.every(function(row, i){
        var cell = renderedColumn(row, column, columns);
        return cell && commentTargetText(cell) === keys[i];
      });
    });
    if (matching.length !== 1) return columns;
    return columns.map(function(column){
      return column === matching[0] ? { id:column.id, property:key } : column;
    });
  }
  function huiArtifactTable(evidence, scope){
    var popup = evidence.display?.steps.some(function(step){ return step.kind !== 'view'; });
    var owner = scope || (popup ? readArtifactDisplays(evidence.display)?.scope
      : evidence.scope ? resolveCommentFingerprint(evidence.scope) : activeCommentPage() || document);
    if (!owner) return null;
    var hosts = hui.tableHosts(owner);
    if (evidence.row.tableKey) hosts = hosts.filter(function(host){
      return host.getAttribute('data-comment-table-key') === evidence.row.tableKey;
    });
    // A portal may mount a second grid while we verify the original opener.
    // Search only the layer containing the table, including for nested dialogs.
    var layer = owner === document ? null : owningDisplayPopup(owner);
    hosts = hosts.filter(function(host){ return !commentElementHidden(host) && owningDisplayPopup(host) === layer; });
    // Within a shared region, only a complete, unique row can disambiguate
    // unkeyed grids. Never infer table identity from the current page alone.
    if (hosts.length > 1 && !evidence.row.tableKey && !evidence.row.page && !evidence.row.category
      && evidence.sourceRevision === artifactSourceRevision && !owner.querySelector(hui.selectors.pager)) {
      var expected = JSON.stringify(evidence.row.cells);
      hosts = hosts.filter(function(host){
        var rows = hui.tableRows(host, 'main', evidence.row.headerRow);
        return rows.some(row => !commentElementHidden(row) && JSON.stringify(artifactRowCells(row)) === expected);
      });
    }
    if (hosts.length !== 1) return null;
    var host = hosts[0], table = hui.table(host);
    if (!table || !Array.isArray(table.columns)) return null;
    return { owner:owner, host:host, table:table, columns:huiColumns(table, host), navigation:hui.tableCategory(host) };
  }
  function sameTableCategory(current, wanted){
    return current?.key === wanted.key && current.label === wanted.label;
  }
  var legacyTableSections = new WeakMap();
  function tableCategoryFor(evidence, context){
    if (evidence.row.category) return evidence.row.category;
    var navigation = context.navigation;
    if (!navigation) return;
    var section = legacyTableSections.get(evidence);
    if (!section) return null;
    // Only recover from the original section on the same source revision.
    // A missing or ambiguous entry must not make another category's row exact.
    if (domSelectorFor(navigation.section) !== section.selector) return null;
    return navigation.match(function(value){ return section.text.startsWith(value.label + value.key); })?.category || null;
  }
  async function restoreTableCategory(context, category, evidence, signal, scope){
    var navigation = context.navigation;
    if (!navigation || signal.aborted || blockingCommentModal(context.host, new Set())) return false;
    if (sameTableCategory(navigation.current, category)) return true;
    var target = navigation.match(function(value){ return sameTableCategory(value, category); })?.item;
    if (!target || target.closest('[inert], [aria-disabled="true"], [disabled], form')) return false;
    var input = restoredInput(signal, target, 'click');
    activateDisplayControl(target, 'click', true);
    var deadline = Date.now() + commentRenderWait;
    do {
      await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
      if (signal.aborted) return false;
      context = huiArtifactTable(evidence, scope);
      if (context && sameTableCategory(context.navigation?.current, category)) {
        confirmRestoredInput(signal, input);
        projectArtifactAnchors();
        return true;
      }
    } while (Date.now() < deadline);
    return false;
  }
  // Older snapshots have only rendered cells. A unique identifier column
  // can bind that record even when every other displayed value has changed.
  function recordColumn(columns){
    var ids = columns.filter(column => /^(id|code)$/i.test(column.property));
    return ids.length === 1 ? ids[0] : null;
  }
  function huiArtifactRowBinding(evidence, context, target = evidence.target){
    var row = evidence.row;
    var category = tableCategoryFor(evidence, context);
    if (category === null || category && !sameTableCategory(context.navigation?.current, category)) return null;
    var columns = context.columns;
    var isCurrentRevision = evidence.sourceRevision === artifactSourceRevision;
    var key = row.key;
    if (!row.headerRow && !key && isCurrentRevision) {
      // A declared key takes precedence over inferred identity.
      var idColumns = columns.filter(function(column){
        return column.property && column.property === context.table.rowKey;
      });
      if (idColumns.length === 1) {
        var property = idColumns[0].property;
        var value = row.cells[columns.indexOf(idColumns[0])];
        if (value && declaredMarkerKey.test(property)) key = { property:property, value:value };
      }
    }
    var candidates = row.columnKey ? columns.filter(function(column){ return column.property === row.columnKey; })
      : isCurrentRevision ? [columns[row.column]] : [];
    var column = candidates.length === 1 && candidates[0];
    var keyColumns = key ? columns.filter(function(item){ return item.property === key.property; }) : [];
    if (!column?.id) return null;
    if (row.headerRow) return { column:column, headerRow:true, cells:JSON.stringify(row.cells) };
    if (row.expanded && (column.type !== 'expand' || !key || key.property !== context.table.rowKey)) return null;
    if (!key) {
      if (!isCurrentRevision || !row.cells.some(function(value, index){ return index !== row.column && value; })) return null;
      var id = !context.table.rowKey && recordColumn(columns);
      if (id && row.cells.length === columns.length && row.cells[columns.indexOf(id)]) {
        return { key:{ property:id.property, value:row.cells[columns.indexOf(id)] }, keyColumn:id, column:column, page:row.page };
      }
      return { cells:JSON.stringify(row.cells), column:column, saved:row, target:target, page:row.page };
    }
    if (key.property === 'data-comment-row-key') return { key:key, column:column };
    if (keyColumns.length !== 1 || !keyColumns[0].id) return null;
    return { key:key, column:column, keyColumn:keyColumns[0], expanded:row.expanded };
  }
  function huiArtifactCell(context, binding){
    function cell(row, column){
      return renderedColumn(row, column, context.columns);
    }
    if (binding.page && context.table.pager(context.owner)?.page !== binding.page) return null;
    var rows = hui.tableRows(context.host, 'main', binding.headerRow);
    var matches = rows.filter(function(row){
      if (commentElementHidden(row)) return false;
      if (binding.cells) return JSON.stringify(artifactRowCells(row)) === binding.cells;
      if (!binding.keyColumn) return artifactRowKey(row)?.value === binding.key.value;
      var idCell = cell(row, binding.keyColumn);
      return idCell && commentTargetText(idCell) === binding.key.value;
    });
    if (!matches.length && binding.saved && binding.target && !context.table.rowKey) {
      var original = queryCommentElement(binding.target.selector)?.closest('tr');
      var primary = original && hui.displayPrimaryRow(original);
      if (primary && rows.includes(primary) && !commentElementHidden(primary)
        && sameFieldRow(primary, binding.saved, rows)) matches.push(primary);
    }
    if (matches.length !== 1) return null;
    if (!context.table.fixedRow || !binding.column.fixed) return cell(matches[0], binding.column) || null;
    var fixed = context.table.fixedRow(binding.column.fixed, rows, matches[0]);
    return fixed && cell(fixed, binding.column) || null;
  }
  // Positional recovery needs an independent, unique record witness. Never
  // let the changing field itself or a repeated action establish identity.
  function sameFieldRow(row, saved, rows){
    var cells = artifactRowCells(row);
    if (cells.length !== saved.cells.length || artifactRowKey(row)) return false;
    return cells.some(function(value, index){
      return index !== saved.column && value && value === saved.cells[index]
        && !row.children[index].querySelector(clickTriggerSelector)
        && !rows.some(other => other !== row && other.children[index] && commentTargetText(other.children[index]) === value);
    });
  }
  function fieldValueMatches(node, target){
    return !node.children.length && !commentPointer.controlAt(node) && !node.closest(clickTriggerSelector + ', input, textarea, select, option, [role="option"], [contenteditable], [tabindex]')
      && !node.onclick && !node.onpointerdown && !node.onmousedown
      && matchesFingerprint(node, { ...target, text:commentTargetContent(node), textHash:undefined });
  }
  function cellValueTarget(cell, target){
    if (!cell || cell.localName !== 'td' || cell.querySelector('button,a,input,select,textarea,[role="button"],[role="option"]')) return null;
    var suffix = target.selector.split(/ > td(?::nth-of-type\\(\\d+\\))?/).at(-1);
    if (suffix === target.selector) return null;
    var current = suffix ? queryCommentElement(domSelectorFor(cell) + suffix) : cell;
    return current && cell.contains(current) && current.closest('td') === cell
      && commentElementRendered(current) && fieldValueMatches(current, target) ? current : null;
  }
  function huiArtifactTarget(context, binding, target, sameSource){
    var cell = huiArtifactCell(context, binding);
    if (binding.expanded) cell = hui.expansionCell(cell?.parentElement.nextElementSibling);
    if (target.tag === 'tr') cell = cell?.closest('tr');
    if (!cell) return null;
    if (sameSource && !binding.headerRow && !binding.expanded) {
      var field = cellValueTarget(cell, target);
      if (field) return field;
    }
    if (cell.localName === target.tag) return commentElementRendered(cell) && matchesDisplayTarget(cell, target) ? cell : null;
    var matches = Array.from(cell.getElementsByTagName(target.tag)).filter(function(node){
      return node.closest('td, th') === cell && commentElementRendered(node) && matchesFingerprint(node, target);
    });
    if (matches.length === 1) return matches[0];
    var suffix = target.selector.split(/ > t[dh](?::nth-of-type\\(\\d+\\))? > /).at(-1);
    return matches.find(function(node){ return domSelectorFor(node) === domSelectorFor(cell) + ' > ' + suffix; }) || null;
  }
  var artifactPaginationControl = null;
  var verifiedRowPages = new WeakMap();
  function nativePageGroup(current){
    if (!current.matches('button, [role="button"]') || !/^[1-9][0-9]*$/.test(current.textContent.trim())) return null;
    var root = current.closest('nav, [role="navigation"], [data-pagination]')
      || current.hasAttribute('data-page') && current.parentElement;
    if (!root || root.closest('[inert]') || root.querySelector('table')) return null;
    var buttons = Array.from(root.querySelectorAll('button, [role="button"]')).filter(function(button){
      var number = button.textContent.trim();
      return /^[1-9][0-9]*$/.test(number) && (!button.hasAttribute('data-page') || button.getAttribute('data-page') === number)
        && commentElementRendered(button);
    });
    if (!buttons.includes(current) || buttons.length < 2 || !buttons.every(function(button, index){
      return !index || Number(button.textContent) > Number(buttons[index-1].textContent);
    })) return null;
    return { root:root, buttons:buttons, page:Number(current.textContent) };
  }
  function nativeTablePager(table){
    // A nearby numeric control is insufficient. Stop at a competing table or
    // region, and require one visible pagination group in the shared wrapper.
    for (var root = table.parentElement; root; root = root.parentElement) {
      if (root.querySelectorAll('table').length !== 1) return null;
      var groups = Array.from(root.querySelectorAll('[aria-current="page"]')).map(nativePageGroup).filter(Boolean);
      if (groups.length) return groups.length === 1 ? groups[0] : null;
      if (root.matches('section, article, main, dialog, [role="tabpanel"], body')) break;
    }
    return null;
  }
  var nativeRowKeys = ['data-row-key', 'data-comment-row-key', 'data-device-id', 'data-record-id', 'data-item-id'];
  function nativeTableIdentity(evidence){
    if (evidence.row?.nativeTable) return evidence.row.nativeTable;
    return legacyObjectReferences.get(evidence)?.find(function(entry){
      return entry.identity.tag === 'table' && entry.identity.key && evidence.target?.selector.startsWith(entry.identity.selector + ' > ');
    })?.identity;
  }
  function nativeEvidenceTable(evidence, target = evidence.target){
    var identity = nativeTableIdentity(evidence);
    if (identity && !evidence.row?.tableKey) {
      var verified = scopeElement(identity);
      return verified && !hui.tableHost(verified) ? verified : null;
    }
    if (evidence.sourceRevision !== artifactSourceRevision || !target) return null;
    var selector = target.selector;
    var end = selector.lastIndexOf(' > tbody:');
    if (end < 0) return null;
    var path = selector.slice(0, end);
    var table = queryCommentElement(path);
    return table?.matches('table') && domSelectorFor(table) === path && !hui.tableHost(table) && !commentElementHidden(table)
      ? table : null;
  }
  async function restoreRowExpansion(evidence, signal){
    var context, cell;
    function parentVisible(){
      context = huiArtifactTable(evidence);
      var binding = context && huiArtifactRowBinding(evidence, context);
      cell = binding && huiArtifactCell(context, binding);
      return !!cell;
    }
    if (!parentVisible()) {
      var restored = await restoreTableDependency(evidence, signal, null, parentVisible);
      if (!restored) return restored;
      if (!parentVisible()) return false;
    }
    if (signal.aborted || blockingCommentModal(cell, new Set())) return false;
    if (hui.expansionCell(cell.parentElement.nextElementSibling)) return true;
    var table = context.table, key = evidence.row.key;
    if (typeof table.expand !== 'function' || !Array.isArray(table.data)) return false;
    var records = table.data.filter(function(row){ return String(row?.[key.property] ?? '') === key.value; });
    if (records.length !== 1) return false;
    table.expand(records[0], true);
    return true;
  }
  async function restoreTableDependency(evidence, signal, scope, hasTarget){
    if (signal.aborted || evidence.view && !commentViewMatches(evidence, activeCommentPage())) return;
    var native = nativeEvidenceTable(evidence);
    if (native) {
      if (evidence.sourceRevision !== artifactSourceRevision) return;
      function currentGroup(){
        var grid = nativeEvidenceTable(evidence);
        if (!grid || scope && !scope.contains(grid) || blockingCommentModal(grid, new Set())) return null;
        return nativeTablePager(grid);
      }
      var group = currentGroup();
      if (!group) return;
      return restoreTablePage(evidence, signal, hasTarget, {
        root:group.root,
        get page(){ return currentGroup()?.page; },
        controls:function(){ return currentGroup()?.buttons || []; },
      });
    }
    if (!evidence.row || evidence.row.nativeTable) return;
    var context = huiArtifactTable(evidence, scope);
    if (!context) return;
    var category = tableCategoryFor(evidence, context);
    if (category === null) return false;
    if (category) {
      if (!await restoreTableCategory(context, category, evidence, signal, scope)) return false;
      if (hasTarget()) return true;
      context = huiArtifactTable(evidence, scope);
    }
    if (!context || evidence.row.headerRow || blockingCommentModal(context.host, new Set()) || !huiArtifactRowBinding(evidence, context)) return;
    var pager = context.table.pager(context.owner);
    if (!pager) return;
    return restoreTablePage(evidence, signal, hasTarget, pager, context.table);
  }
  async function restoreTablePage(evidence, signal, hasTarget, pager, table, destination){
    var initial = pager.page;
    var direct = destination !== undefined;
    var pageCount = pager.pageCount;
    function controls(){
      return (pager.controls ? pager.controls() : hui.pageControls(pager.root)).filter(function(control){
        return commentElementRendered(control) && !control.matches(hui.selectors.disabled);
      });
    }
    function jumpInput(page){
      if (!table || !Number.isSafeInteger(page) || page < 1) return null;
      var inputs = pager.root.querySelectorAll('input[type="number"][max]');
      var input = inputs.length === 1 && inputs[0];
      return input && !input.matches(':disabled, [readonly], :focus') && commentElementRendered(input)
        && Number(input.value) === pager.page && page <= Number(input.max) ? input : null;
    }
    var pageInput;
    async function go(page, record){
      var matching = controls().filter(function(control){ return Number(control.textContent) === page; });
      if (matching.length > 1) return false;
      var button = matching[0];
      if (signal.aborted || pager.root.matches(hui.selectors.disabled)) return false;
      if (direct && (button && !replayableControl(button) || blockingCommentModal(pager.root, new Set()))) return false;
      // The picker normally consumes clicks on elements such as HUI's
      // pagination list items. Let this specific replay click reach Vue.
      var previousData = table?.data;
      if (button) {
        pageInput = record ? restoredInput(signal, button, 'click') : null;
        artifactPaginationControl = button;
        try { button.click(); }
        finally { artifactPaginationControl = null; }
      } else if (direct && pager.jump) {
        pager.jump(page);
      } else {
        var input = jumpInput(page);
        if (!input) return false;
        input.value = String(page);
        input.dispatchEvent(new Event('input', { bubbles:true }));
        input.dispatchEvent(new Event('change', { bubbles:true }));
      }
      if (pager.afterChange) await pager.afterChange();
      // The pager and the table are siblings. The pager's next tick can
      // finish before the table has rendered its new rows.
      var deadline = Date.now() + 350;
      do {
        await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
        if (signal.aborted) return false;
        if (pager.page !== page) continue;
        if (direct) {
          if ((previousData && table.data === previousData) || pager.root.closest('[aria-busy="true"]')) continue;
          await nextGeometrySample();
          return !signal.aborted && pager.root.isConnected && pager.page === page && pager.pageCount === pageCount;
        }
        projectArtifactAnchors();
        if (page === initial || hasTarget()) return true;
        if (table && table.data !== previousData && table.data?.length) return true;
      } while (Date.now() < deadline);
      return !direct && pager.page === page;
    }
    function visiblePages(){
      return controls().map(function(control){ return Number(control.textContent); }).filter(function(page){
        return Number.isSafeInteger(page) && page > 0 && page !== initial;
      });
    }
    if (direct) {
      if (!Number.isSafeInteger(destination) || destination < 1 || !Number.isSafeInteger(pageCount)
        || destination > pageCount || destination === initial) return false;
      if (!await go(destination, true) || !hasTarget()) {
        if (!signal.aborted && pager.page !== initial) await go(initial, false);
        return false;
      }
      if (pageInput) {
        var binding = boundPagination(pager.root);
        if (binding) pageInput.step.pagination = { binding:binding.binding, page:destination, size:binding.size };
        confirmRestoredInput(signal, pageInput);
      }
      return true;
    }
    var pages = visiblePages();
    var hint = verifiedRowPages.get(evidence) || evidence.row?.page;
    // Unkeyed native rows can repeat on other pages.
    if (!table && evidence.row?.page && !evidence.row.key) pages = pages.filter(function(page){ return page === hint; });
    if (hint !== initial && (pages.includes(hint) || jumpInput(hint))) {
      pages = [hint].concat(pages.filter(function(page){ return page !== hint; }));
    }
    if (!pages.length) return false;
    // On distant pages the pager collapses the first group of numbers.
    // Re-read it after returning to page one for an unpaged legacy anchor.
    var fromFirst = !hint && pages[0] === 1;
    var limit = fromFirst ? 6 : 5;
    for (var attempt = 0; pages.length && attempt < limit; attempt++) {
      var page = pages.shift();
      if (!await go(page, attempt === 0)) break;
      if (artifactProjectionDirty) projectArtifactAnchors();
      if (hasTarget()) {
        if (attempt === 0) confirmRestoredInput(signal, pageInput);
        verifiedRowPages.set(evidence, page);
        return true;
      }
      if (fromFirst && page === 1) pages = visiblePages().filter(function(value){ return value !== 1; });
    }
    if (pager.page !== initial) await go(initial);
    return true;
  }
  function nativeEntry(row){
    var entries = Array.from(row.querySelectorAll('button[data-entry],a[data-entry]')).filter(function(node){
      return node.closest('tr') === row;
    });
    var value = entries.length === 1 && entries[0].getAttribute('data-entry');
    return value && value.length <= 160 ? value : undefined;
  }
  function nativeHeaders(row){
    var head = row.closest('table')?.tHead;
    if (head?.rows.length !== 1 || head.rows[0].cells.length !== row.children.length
      || head.querySelector('[colspan],[rowspan]') || row.querySelector('[colspan],[rowspan]')) return [];
    return Array.from(head.rows[0].cells, commentTargetContent);
  }
  // A native table without row attributes can still identify the record
  // when the same labelled identifier is present in the opened dialog.
  var openingRowKeys = new WeakMap();
  function isLabelledRowKey(key){
    return key && /^header-[0-9a-f]{16}$/.test(key.property);
  }
  function labelledRowKey(row){
    var headers = nativeHeaders(row);
    var labels = headers.filter(label => /(?:编号|单号|编码|(?:^|\\s)(?:ID|Number|No\\.?))$/i.test(label));
    if (labels.length !== 1) return;
    var value = commentTargetContent(row.cells[headers.indexOf(labels[0])]);
    if (value && value.length <= 160) return { property:'header-' + digestDisplay(labels[0]), value:value };
  }
  function uniqueLabelledRow(table, key){
    var matches = Array.from(table.tBodies).flatMap(body => Array.from(body.rows)).filter(row => {
      var live = labelledRowKey(row);
      return live?.property === key.property && live.value === key.value;
    });
    return matches.length === 1 && !commentElementHidden(matches[0]) ? matches[0] : null;
  }
  function dialogHasRowKey(popup, key){
    if (!popup) return false;
    var terms = Array.from(popup.querySelectorAll('dt')).filter(term => commentElementRendered(term)
      && 'header-' + digestDisplay(commentTargetContent(term)) === key.property);
    var value = terms.length === 1 && terms[0].nextElementSibling;
    return value?.localName === 'dd' && commentElementRendered(value) && commentTargetContent(value) === key.value;
  }
  function liveDialogTable(step, popup){
    var key = openingRowKeys.get(step.owner);
    if (!key || !dialogHasRowKey(popup, key)) return;
    var control = displayOpenings.get(popup)?.control;
    var cell = control?.closest('td'), row = cell?.closest('tr');
    if (!row || !Array.from(row.cells).some(td => liveReadings.has(td))) return;
    var header = nativeHeaders(row)[cell.cellIndex];
    var table = { sourceRevision:artifactSourceRevision };
    if (!header || !captureTableRow(table, row, cell, step.trigger) || table.row.key) return;
    table.row.key = key;
    table.row.header = header;
    if (matchingTableRow(row.closest('table'), table.row) === row && nativeRowCell(row, table.row) === cell) return table;
  }
  function nativeRowCell(row, saved){
    if (!saved.header) return row.children[saved.column];
    var headers = nativeHeaders(row);
    var column = headers.indexOf(saved.header);
    return column >= 0 && headers.lastIndexOf(saved.header) === column ? row.children[column] : null;
  }
  function legacyTimedRow(row, saved, cells, table){
    // Old native snapshots included a regenerated timestamp and no entry key.
    // Require the whole table snapshot, apart from that single time, to agree.
    if (!table?.text || table.textHash || !nativeEntry(row) || cells.length !== saved.cells.length) return false;
    var changed = cells.flatMap(function(value, index){ return value !== saved.cells[index] ? [index] : []; });
    var index = changed[0];
    if (changed.length !== 1 || index === saved.column || !nativeHeaders(row)[index]) return false;
    var timestamp = /^(\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}) \\d{2}:\\d{2}(:\\d{2})?$/;
    return timestamp.test(saved.cells[index]) && timestamp.test(cells[index])
      && table.text.includes(saved.cells[index])
      && table.text.replace(saved.cells[index], cells[index]) === commentTargetContent(row.closest('table'));
  }
  function matchingTableRow(root, saved, snapshot){
    var key = saved.key;
    if (isLabelledRowKey(key) && saved.header && root.matches?.('table')) return uniqueLabelledRow(root, key);
    if (saved.page && !key && root.matches?.('table') && nativeTablePager(root)?.page !== saved.page) return null;
    if (saved.columnKey || saved.tableKey || key && key.property !== 'data-entry' && !nativeRowKeys.includes(key.property)) return null;
    var expected = JSON.stringify(saved.cells);
    var rows = Array.from(root.querySelectorAll('tr, [role="row"]')).filter(function(row){
      var table = row.closest('table, [role="table"], [role="grid"]');
      if (!table || root.matches?.('table') && table !== root) return false;
      if (commentElementHidden(row)) return false;
      if (key && (key.property === 'data-entry' ? nativeEntry(row) : row.getAttribute(key.property)) !== key.value) return false;
      if (key && saved.header && root.matches?.('table')) return true;
      var cells = artifactRowCells(row);
      return JSON.stringify(cells) === expected || snapshot && !key && legacyTimedRow(row, saved, cells, snapshot);
    });
    return rows.length === 1 ? rows[0] : null;
  }
  var detailRegionSelector = 'section,article,[role="region"]';
  function descriptionTarget(evidence, root){
    var target = evidence.target, detail = evidence.detail;
    if (evidence.sourceRevision !== artifactSourceRevision || evidence.display || evidence.objectView) return;
    var chain = legacyObjectReferences.get(evidence);
    var identity = chain?.find(item => ['section','article'].includes(item.identity.tag)
      || item.identity.attributes?.role === 'region')?.identity;
    var region = scopeElement(identity);
    if (!region || root && !root.contains(region) || !identity.text
      || evidence.scope && !scopeElement(evidence.scope)?.contains(region)) return;
    var layout = detailLayout(region, identity, null);
    if (!layout?.fields) return layout === null ? null : undefined;
    // A moved wrapper must not let two records with identical captions exchange pins.
    var current = detailFingerprint(region);
    if (!current || uniqueScopeTarget(document, current) !== region) return null;
    if (evidence.row) return detailCell(evidence, null, layout);
    if (!detail) {
      // Earlier definition lists saved the enclosing pair, without a field name.
      var pair = chain[0].identity;
      if (layout.columns !== 1 || pair.textHash || !target.selector.startsWith(pair.selector + ' > ')) return;
      var matches = layout.fields.filter(item => item.name + item.value === pair.text);
      if (matches.length !== 1) return null;
      return fieldTarget(target.tag === 'dt' ? matches[0].label : matches[0].content, target, true);
    }
    if (!identity.detailHash) return null;
    var field = layout.fields.find(item => item.name === detail.field);
    var node = detail.part === 'label' ? field?.label : field?.content;
    return node && fieldTarget(node, target, detail.self);
  }
  function fieldTarget(node, target, self){
    if (!self) return uniqueScopeTarget(node, target);
    if (!commentElementRendered(node)) return null;
    if (node.localName !== target.tag) {
      // Only the passive label/value wrapper may change type, never a control.
      if (!target.text || target.key || target.attributes || target.resourceHash || target.placeholder
        || target.label || target.childTags || !passiveHit(node)) return null;
      target = { ...target, tag:node.localName };
    }
    return matchesFingerprint(node, target) ? node : null;
  }
  function detailCell(evidence, table, layout){
    var saved = evidence.row, target = evidence.target;
    if (saved.key || saved.page || saved.header || saved.tableKey || evidence.sourceRevision !== artifactSourceRevision) return;
    var chain = legacyObjectReferences.get(evidence);
    var cell = ['th','td'].includes(target.tag) ? target : chain?.find(item =>
      ['th','td'].includes(item.identity.tag) && target.selector.startsWith(item.identity.selector + ' > '))?.identity;
    if (!cell) return saved.detailField ? null : undefined;
    var tag = cell.tag === 'th' ? 'label' : 'content';
    if (table) {
      var region = table.closest(detailRegionSelector);
      if (!region) return saved.detailField ? null : undefined;
      var selector = domSelectorFor(region);
      var identity = chain?.find(item => item.identity.selector === selector)?.identity;
      layout = detailLayout(region, identity, table);
    }
    function verify(node){
      if (!node || !fieldTarget(node, cell, true)) return null;
      return cell === target ? node : fieldTarget(node, target, false);
    }
    if (saved.detailField) {
      var field = layout?.fields.find(item => item.name === saved.detailField);
      return verify(field?.[tag]);
    }
    if (layout === undefined) return;
    if (!layout?.columns) return null;
    // Locate the saved row in the original grouping, then follow its field
    // to the current cell. A repeated row cannot establish field identity.
    var found;
    for (var i = 0; i < layout.fields.length; i += layout.columns) {
      var group = layout.fields.slice(i, i + layout.columns);
      if (group.length !== saved.cells.length
        || !group.every((field, index) => commentTargetText(field[tag]) === saved.cells[index])) continue;
      if (found) return null;
      found = group[saved.column]?.[tag];
    }
    return verify(found);
  }
  function nativeCellTarget(cell, target){
    if (!cell?.matches('td, th, [role="cell"], [role="gridcell"]') || commentElementHidden(cell)) return null;
    if (cell.localName !== target.tag) return uniqueScopeTarget(cell, target);
    return commentElementRendered(cell) && matchesFingerprint(cell, target) ? cell : null;
  }
  function tableTargetByCells(evidence, popup, host, table){
    var saved = evidence.row;
    var root = host || (popup ? readArtifactDisplays(evidence.display)?.scope
      : evidence.scope ? uniqueScopeTarget(document, evidence.scope, 'scope') : document);
    if (!root) return null;
    if (table && !root.contains(table)) return null;
    if (table && !popup) {
      var detail = detailCell(evidence, table);
      if (detail !== undefined) return detail;
    }
    var snapshot = table && !saved.key && !popup && !evidence.owner?.record
      && legacyObjectReferences.get(evidence)?.find(function(item){
        return item.identity.tag === 'table' && item.identity.selector === domSelectorFor(table);
      })?.identity;
    var row = matchingTableRow(table || root, saved, snapshot);
    if (!row) return null;
    if (evidence.target.tag === 'tr') return commentElementRendered(row) && matchesFingerprint(row, evidence.target) ? row : null;
    var cell = nativeRowCell(row, saved);
    if (table && saved.key && saved.header && evidence.sourceRevision === artifactSourceRevision) {
      var field = cellValueTarget(cell, evidence.target);
      if (field) return field;
    }
    return nativeCellTarget(cell, evidence.target);
  }
  function popupEntry(display){
    return display?.steps?.find(function(step){ return step.kind !== 'view'; });
  }
  // The row identifies a local item. Its collection still belongs to the
  // surrounding record, both for direct targets and for popup openers.
  function ownerSubject(element, rowBound, entry){
    if (!element || owningDisplayPopup(element)) return null;
    var row = element.closest('tr,[role="row"]');
    if (entry) rowBound = entry.table || entry.ownerRegion
      || row && entry.owner && uniqueScopeTarget(row, entry.owner, 'scope')?.contains(element);
    if (!!row !== !!rowBound) return null;
    return row ? row.parentElement : element;
  }
  function matchesContext(evidence, target, binding, entry, description){
    // A legacy row can lack cell evidence. Never extend this exception to descendants
    // or to an identically labelled row outside its original table and page context.
    var legacyRow = !evidence?.row && !entry && target?.localName === 'tr' && evidence?.target?.tag === 'tr'
      && evidence.target.text && target.closest('table') === nativeEvidenceTable(evidence)
      && !!unscopedContext(evidence);
    var rowBound = description ? target.closest('tr') : evidence?.row || legacyRow;
    var subject = ownerSubject(target, rowBound, entry);
    if (!subject || !matchesObjectView(evidence, subject)) return false;
    var live = captureOwner(subject);
    if (live === false) return false;
    var owner = evidence?.owner;
    if (owner) {
      if (!live || !binding.root?.contains(subject) || owner.itemSelf && subject !== binding.root
        || scopeElement(live.root) !== scopeElement(owner.root)
        || live.itemKey !== owner.itemKey || live.itemSelf !== owner.itemSelf
        || !sameKeys(live.parentKeys, owner.parentKeys) || live.record?.key !== owner.record?.key) return false;
    } else if (live?.record || live?.itemKey || live?.root.key?.attribute.startsWith('data-')) return false;
    return choicesMatch(evidence?.view, target);
  }
  function verifyOpener(evidence, entry, control){
    if (navigatesToPopup(entry) && control && displayViewMatches(entry.view)) {
      // Only the opener verified before navigation may outlive its source view.
      // A hidden source section cannot be resolved as a visible target here.
      var owner = evidence?.owner;
      var live = captureOwner(control);
      if (live === false || owner?.record || owner?.itemKey || live?.record || live?.itemKey) return false;
      return owner?.root.selector === live?.root.selector && owner?.root.key?.value === live?.root.key?.value
        && owner?.root.key?.attribute === live?.root.key?.attribute && choicesMatch(evidence?.view, control);
    }
    return matchesContext(evidence, control, evidence?.owner && readOwner(evidence.owner, entry?.trigger), entry);
  }
  // Early Vue snapshots kept only the leaf key. Rebuild ancestors only when
  // both the target's accessible name and the saved enclosing labels confirm them.
  function legacyItemOwner(evidence){
    var owner = evidence.owner;
    var label = evidence.target?.key;
    if (!owner?.itemKey?.startsWith('vue:') || owner.parentKeys || owner.record || evidence.row || evidence.display
      || label?.attribute !== 'aria-label' || evidence.sourceRevision !== artifactSourceRevision) return owner;
    var chain = legacyObjectReferences.get(evidence);
    var root = chain && scopeElement(owner.root);
    var target = root && uniqueScopeTarget(root, evidence.target);
    if (!target) return owner;
    var path = recordPath(target, root);
    if (path.pop()?.key !== owner.itemKey || !path.length) return owner;
    var name = ' ' + label.value + ' ';
    var index = chain.length;
    for (var entry of path) {
      if (!entry.key.startsWith('vue:')) return owner;
      var value = entry.key.slice(4);
      var start = name.indexOf(' ' + value + ' ');
      if (start < 0 || !(commentTargetText(entry.node) + ' ').startsWith(value + ' ')) return owner;
      name = name.slice(start + value.length + 1);
      do { index--; } while (index >= 0 && !(chain[index].identity.text + ' ').startsWith(value + ' '));
      if (index < 0) return owner;
    }
    return { ...owner, parentKeys:path.map(function(entry){ return entry.key; }) };
  }
  function findArtifactAnchor(evidence, page){
    if (!commentViewMatches(evidence, page) || evidence.display && !displayViewMatches(evidence.display.view)) return null;
    var panel = evidence.display?.steps.findLast(function(step){
      return step.kind === 'view' && step.container?.key && evidence.view.tabs?.includes(step.trigger.key?.value);
    });
    if (panel) {
      var tab = resolveDisplayStep(panel, null);
      if (!tab || !verifyPanelStep(panel, tab, false) || !visibleStepPanel(panel)) return null;
    }
    var entry = popupEntry(evidence.display);
    if (entry) {
      if (!verifyOpener(evidence, entry, resolveDisplayStep(entry, null))) return null;
      var target = resolveArtifactTarget(evidence);
      var last = evidence.display.steps.findLast(function(step){ return step.kind !== 'view'; });
      return target && layerMatches(last, owningDisplayPopup(target), target) ? target : null;
    }
    var owner = legacyItemOwner(evidence);
    // A compiler-generated Vue key cannot identify a record. Keep the
    // enclosing scope and require a unique match within it.
    if (owner?.itemKey?.startsWith('vue:') && !hui.vueIdentityKey(owner.itemKey.slice(4))
      && !owner.record && !owner.parentKeys?.length && !evidence.row) {
      var root = scopeElement(owner.root);
      var local = root && resolveArtifactTarget(evidence, root);
      return local && root.contains(local) && matchesContext({ ...evidence, owner:undefined }, local) ? local : null;
    }
    if (owner !== evidence.owner) evidence = { ...evidence, owner:owner };
    var binding = owner && readOwner(owner);
    if (binding && !binding.root) return null;
    var saved = evidence.row;
    var missingTable = saved && !saved.key && !saved.page && !saved.tableKey && !saved.header
      && !saved.headerRow && !saved.columnKey && !saved.nativeTable && !saved.category && !saved.expanded
      && evidence.target.selector.includes(' > tbody:') && !nativeEvidenceTable(evidence);
    var definition = !saved && !evidence.detail && ['dt','dd'].includes(evidence.target.tag)
      && !queryCommentElement(evidence.target.selector);
    if (evidence.detail || missingTable || definition) {
      var field = descriptionTarget(evidence, binding?.root);
      if (field !== undefined || evidence.detail || saved?.detailField) {
        return field && matchesContext(evidence, field, binding, undefined, true) ? field : null;
      }
    }
    var target = resolveArtifactTarget(evidence, binding?.root);
    return matchesContext(evidence, target, binding) ? target : null;
  }
  // A materialized bundle could resolve its own relative background against
  // the document instead. Reconstruct that full project URL only for one
  // same-version bundle, and recheck the complete saved element and owner.
  function legacyBundleBackground(evidence){
    var target = evidence.target, saved = savedDisplayTargets.get(evidence);
    if (!target.resourceHash || !target.textHash || !saved || evidence.sourceRevision !== artifactSourceRevision
      || evidence.objectView || !unscopedContext(evidence)) return;
    var el = scopeElement(target);
    var value = el?.style.backgroundImage.match(/url\\(["']?([^"')]+)/)?.[1];
    if (!value || !passiveHit(el) || !commentElementRendered(el)) return;
    var scripts = document.querySelectorAll('script[defer][src]:not([async]):not([type="module"])');
    if (scripts.length !== 1 || !document.querySelector('base[data-od-project-preview-base],base[data-od-project-root]')) return;
    var image = resourceIdentity(value), script = resourceIdentity(scripts[0].src);
    if (!image?.startsWith('project:/') || !script?.startsWith('project:/')) return;
    var page = resourceIdentity(new URL('.', document.baseURI).href);
    if (!page?.startsWith('project:/') || !script.startsWith(page)) return;
    var dir = new URL('.', script).href;
    if (dir === page || !image.startsWith(dir)) return;
    var original = page + image.slice(dir.length);
    if (automaticAnchorId(JSON.stringify([original])).slice(5) !== target.resourceHash) return;
    var previous = displayNode(el, undefined, false, target.resourceHash);
    if (previous.path !== saved.path || previous.identity !== saved.identity) return;
    var current = { ...target, resourceHash:resourceHash(el) };
    if (current.resourceHash && uniqueScopeTarget(document, current) === el
      && resolveCommentFingerprint(unscopedContext(evidence))?.contains(el)) return el;
  }
  function resolveArtifactTarget(evidence, root){
    if (root && !evidence.row && evidence.owner?.itemSelf) {
      return matchesFingerprint(root, evidence.target) && commentElementRendered(root) ? root : null;
    }
    var popup = evidence.display?.steps.some(function(step){ return step.kind !== 'view'; });
    if (evidence.row) {
      var native = nativeEvidenceTable(evidence);
      if (!native && nativeTableIdentity(evidence) && !evidence.row.tableKey) return null;
      var context = !native && huiArtifactTable(evidence);
      if (!context && (evidence.row.category || evidence.row.expanded)) return null;
      var binding = context && huiArtifactRowBinding(evidence, context);
      if (binding) return huiArtifactTarget(context, binding, evidence.target, evidence.sourceRevision === artifactSourceRevision);
      if (evidence.row.headerRow || context && (evidence.row.key || context.navigation)) return null;
      return tableTargetByCells(evidence, popup, context?.host, native);
    }
    var inline = evidence.display?.steps.filter(inlinePanelStep).at(-1);
    if (inline) {
      var open = popup && readArtifactDisplays(evidence.display);
      if (popup && !open?.scope) return null;
      var panel = visibleInlinePanel(inline.container, open?.scope);
      if (!panel) return null;
      if (inline.container.selector === evidence.target.selector) return matchesFingerprint(panel, evidence.target) ? panel : null;
      return uniqueScopeTarget(panel, evidence.target);
    }
    if (popup) return findDisplayedArtifactTarget(evidence);
    if (root && (!evidence.scope || matchesFingerprint(root, evidence.scope))) {
      // Older chart pins fingerprinted every SVG path, including the hover
      // cursor. Require the same card, exact surface path and a unique chart.
      var target = evidence.target;
      if (target.tag === 'svg' && target.resourceHash && evidence.sourceRevision === artifactSourceRevision
        && evidence.owner?.root.key && target.selector.startsWith(evidence.owner.root.selector + ' > ')) {
        var surface = queryCommentElement(target.selector);
        if (surface?.matches(chartSelector) && root.contains(surface)) {
          var charts = Array.from(root.querySelectorAll(chartSelector)).filter(commentElementRendered);
          if (charts.length !== 1 || charts[0] !== surface || !matchesAttributes(surface, target)
            || target.key && surface.getAttribute(target.key.attribute) !== target.key.value
            || target.label && commentLabel(surface) !== target.label) return null;
          return surface;
        }
      }
      var scoped = uniqueScopeTarget(root, evidence.target) || detailRegionTarget(evidence, root) || liveMetricValue(evidence);
      return scoped && root.contains(scoped) ? scoped : null;
    }
    if (evidence.scope) {
      var group = uniqueScopeTarget(root || document, evidence.scope, 'scope');
      return group && (uniqueScopeTarget(group, evidence.target) || detailRegionTarget(evidence, group));
    }
    var el = resolveCommentFingerprint(evidence.target);
    if (!el) return detailRegionTarget(evidence, document) || liveDefinitionValue(evidence) || liveMetricValue(evidence) || legacyBundleBackground(evidence);
    if (!commentElementRendered(el)) return null;
    if (!evidence.target.key && uniqueScopeTarget(document, evidence.target) !== el) return null;
    return el;
  }
  function projectArtifactAnchors(){
    artifactProjectionDirty = false;
    var page = activeCommentPage();
    var targets = [];
    for (var [id, evidence] of artifactAnchors) {
      if (evidence.sourceMarked && !savedRuntimeAnchors.has(id)) continue;
      var previous = projectedArtifactAnchors.get(id);
      var element = findArtifactAnchor(evidence, page);
      // Some renderers replace the node whenever a foreign attribute appears.
      // After a repeated remount keep the verified binding in memory so the
      // marker itself cannot restart rendering on every geometry sample.
      if (element && previous && !element.hasAttribute('data-comment-anchor') && unscopedContext(evidence)) {
        if (!previous.isConnected) remountedAnchors.set(element, id);
        if (remountedAnchors.get(previous) === id && (!previous.isConnected || previous === element)) {
          projectedArtifactAnchors.set(id, element);
          continue;
        }
      }
      if (previous && previous !== element) {
        if (previous.getAttribute('data-comment-anchor') === id) previous.removeAttribute('data-comment-anchor');
        projectedArtifactAnchors.delete(id);
      }
      if (element) targets.push([id, element]);
    }
    for (var [id, element] of targets) {
      var marker = element.getAttribute('data-comment-anchor');
      var weakPopupMarker = artifactAnchors.has(marker) && owningDisplayPopup(element)
        && !artifactAnchors.get(marker)?.display?.steps.some(function(step){ return step.kind !== 'view'; });
      var verifiedPopup = artifactAnchors.get(id)?.display?.steps.some(function(step){ return step.kind !== 'view'; });
      if (declaredNodes('data-comment-anchor', id).some(function(other){ return other !== element; })) continue;
      if (!marker || marker === id || weakPopupMarker && verifiedPopup) {
        if (marker !== id) element.setAttribute('data-comment-anchor', id);
        projectedArtifactAnchors.set(id, element);
      } else if (projectedArtifactAnchors.get(marker) === element) {
        // The DOM has one attribute, but separate verified paths can end on the same node.
        projectedArtifactAnchors.set(id, element);
      }
    }
  }
  function captureTableRow(evidence, row, cell, target, scope){
    var expanded = hui.expansionCell(row) === cell;
    if (expanded) {
      row = row.previousElementSibling;
      var host = row && hui.tableHost(row);
      var model = host && hui.table(host);
      var toggles = model?.columns?.filter(function(column){ return column.type === 'expand'; });
      if (toggles?.length !== 1) return null;
      cell = renderedColumn(row, toggles[0], model.columns);
      if (!cell) return null;
    }
    var header = row.parentElement.matches('thead') && !!hui.tableHost(row);
    var primary = hui.displayPrimaryRow(row);
    if (!primary) return null;
    var column = Array.from(row.children).indexOf(cell);
    if (primary !== row || header) {
      // Fixed bodies can render only the pinned columns. Bind the full row
      // and verify the projected cell against the actual click below.
      var columns = hui.table(hui.tableHost(row))?.columns;
      var matches = columns?.filter(function(item){ return renderedColumn(row, item, columns) === cell; });
      if (matches?.length !== 1) return null;
      column = columns.indexOf(matches[0]);
    }
    var rowEvidence = { cells:artifactRowCells(primary), column:column };
    if (expanded) rowEvidence.expanded = true;
    if (header) rowEvidence.headerRow = true;
    if (rowEvidence.cells.length > 64 || rowEvidence.column < 0 || rowEvidence.column >= rowEvidence.cells.length
      || !expanded && !rowEvidence.cells[rowEvidence.column] && !target.key) return null;
    evidence.row = rowEvidence;
    var table = hui.tableHost(row);
    if (!table || !hui.table(table)) {
      var attribute = nativeRowKeys.find(function(name){
        var value = row.getAttribute(name);
        return value && value.length <= 160;
      });
      if (attribute) rowEvidence.key = { property:attribute, value:row.getAttribute(attribute) };
      var entry = !attribute && nativeEntry(row);
      if (entry) rowEvidence.key = { property:'data-entry', value:entry };
      if (rowEvidence.key) {
        var headers = nativeHeaders(row);
        var header = headers[column];
        if (header && header.length <= 160 && headers.indexOf(header) === headers.lastIndexOf(header)) rowEvidence.header = header;
      }
      var grid = row.closest('table');
      var identity = grid && scopeIdentity(grid);
      if (identity?.key) rowEvidence.nativeTable = identity;
      var pagination = grid && nativeTablePager(grid);
      if (pagination) rowEvidence.page = pagination.page;
      return rowEvidence;
    }
    var tableKey = table.getAttribute('data-comment-table-key');
    if (tableKey && declaredMarkerKey.test(tableKey)) rowEvidence.tableKey = tableKey;
    var context = huiArtifactTable(evidence, scope);
    if (!context || context.host !== table) return null;
    var rowKey = !header && artifactRowKey(primary);
    if (rowKey) rowEvidence.key = rowKey;
    if (context.navigation) rowEvidence.category = context.navigation.current;
    var binding = huiArtifactRowBinding(evidence, context);
    if (!binding || huiArtifactCell(context, binding) !== cell) return null;
    if (binding.key) rowEvidence.key = binding.key;
    if (binding.column.property && declaredMarkerKey.test(binding.column.property)) rowEvidence.columnKey = binding.column.property;
    var pager = !header && context.table.pager(context.owner);
    if (pager) rowEvidence.page = pager.page;
    return rowEvidence;
  }
  function randomAnchorToken(){
    return Array.from(crypto.getRandomValues(new Uint8Array(8)), function(byte){
      return byte.toString(16).padStart(2, '0');
    }).join('');
  }
  // Preserve the legacy hash for text checks and old form snapshots only.
  function automaticAnchorId(key){
    return semanticAnchorIdForProjection({ fieldKey:JSON.stringify(key) }).replace(/^anc_/, 'auto_');
  }
  function captureArtifactEvidence(el, reference, display, failure){
    if (!artifactSourceRevision || !reference) return null;
    if (display === false) {
      if (failure) failure.reason = 'missingEntry';
      return null;
    }
    var target = reference.fingerprint || ((display || hui.expansionCell(el.parentElement) === el) && displayIdentity(el));
    var owner = el.parentElement?.closest(displayDialogSelector + ', [role="tabpanel"], [role="listbox"], li, [role="listitem"], ' + hui.selectors.selectMenus);
    var scope = owner && commentFingerprint(owner);
    var cell = el.matches('tbody > tr') ? Array.from(el.cells).find(commentTargetText)
      : el.closest('td, th, [role="cell"], [role="gridcell"]');
    var row = display?.optionValue === undefined ? cell?.closest('tr, [role="row"]') : null;
    var view = reference.view;
    // A wrapper can share all its text with a nested element of the same tag.
    if (target?.text && !target.key && !row && el.getElementsByTagName(target.tag).length
      && scopeTargets(el, target).length) {
      var tags = childTags(el);
      if (tags.length <= 256 && /^[a-z][a-z0-9-]*( [a-z][a-z0-9-]*)*$/.test(tags)) target = { ...target, childTags:tags };
    }
    var evidence = { sourceRevision:artifactSourceRevision, target:target, view:view };
    var entry = popupEntry(display);
    var subject = el;
    if (entry) {
      var popup = owningDisplayPopup(el);
      // A portal's DOM ancestry ends at the popup. Its record belongs to the opener.
      var single = display.steps.filter(function(step){ return step.kind !== 'view'; }).length === 1;
      subject = single && popup && controlForDisplayPopup(popup) || resolveDisplayStep(entry, null, failure);
    }
    var context = ownerSubject(subject, row, entry);
    if (!context) return null;
    var opening = currentObjectEntry();
    if (opening) {
      var caption = objectCaption(opening);
      if (!caption) {
        if (failure) failure.reason = 'ownerAmbiguous';
        return null;
      }
      evidence.objectView = { trigger:opening.trigger, caption:commentFingerprint(caption) };
    } else if (reference.ancestorChain) legacyObjectReferences.set(evidence, reference.ancestorChain);
    var binding = captureOwner(context);
    // A declared panel already scopes the target. Its visibility belongs to the view.
    if (!entry && owner?.matches('[role="tabpanel"]') && !binding?.record && !binding?.itemKey
      && binding?.root?.key?.attribute === 'id' && binding.root.key.value === owner.id) binding = undefined;
    if (binding === false) {
      if (failure) failure.reason = 'ownerAmbiguous';
      return null;
    }
    if (binding) {
      evidence.owner = binding;
      if (failure) failure.owner = binding;
      if (!entry && !scope && binding.root.key && !binding.itemKey && !binding.record) scope = binding.root;
    }
    var dependencies = entry ? captureChoices(subject) : view.choices;
    if (dependencies?.length > 8) {
      if (failure) failure.reason = 'invalidEvidence';
      delete view.choices;
      return null;
    }
    if (dependencies?.length) view.choices = dependencies;
    if (!target || owner && !scope && !display) return null;
    if (entry && resolveDisplayStep(entry, null, failure) !== subject) {
      if (failure) failure.reason ||= 'entryAmbiguous';
      return null;
    }
    if (entry) {
      // Keep observed paths reusable. Ownership belongs to this particular comment.
      display.steps = display.steps.map(function(step){ return { ...step }; });
      if (!readArtifactDisplays(display, failure, el)) return null;
    }
    if (el.localName === 'img' && display && owningDisplayPopup(el)) evidence.imageRevision = popupImageRevision(el);
    if (display) evidence.display = display;
    if (scope) evidence.scope = scope;
    var rowEvidence = row && captureTableRow(evidence, row, cell, target);
    if (row && !rowEvidence) return null;
    if (!row && !display && !opening && !el.closest('table')) {
      var region = el.closest(detailRegionSelector);
      var snapshot = region && reference.ancestorChain?.some(item => item.identity.detailHash
        && item.identity.selector === domSelectorFor(region)) && detailSnapshot(region);
      if (snapshot && snapshot.groups.length === 1) {
        for (var field of snapshot.groups[0].fields) {
          var label = field.label.contains(el), node = label ? field.label : field.content;
          if (node.contains(el) && (el !== node || passiveHit(el)) && field.name.length <= 160) {
            evidence.detail = { field:field.name, part:label ? 'label' : 'value', self:node === el };
          }
        }
      }
    }
    if (rowEvidence && !entry && !rowEvidence.key && !rowEvidence.page && !hui.tableHost(row)) {
      var table = row.closest('table');
      var region = table?.closest(detailRegionSelector);
      if (region && reference.ancestorChain?.some(item => item.identity.detailHash && item.identity.selector === domSelectorFor(region))) {
        var field = detailFields(table)?.find(item => item.label === cell || item.content === cell);
        if (field && field.name.length <= 160) rowEvidence.detailField = field.name;
      }
    }
    return { evidence:evidence, cell:cell, row:row, container:owner };
  }
  function verifiedArtifactAnchor(el, reference, display, failure){
    var captured = captureArtifactEvidence(el, reference, display, failure);
    if (!captured) return null;
    var { evidence, cell, row, container } = captured;
    var { target, row:rowEvidence } = evidence;
    // Verify the wire representation, including omissions made by JSON serialization.
    evidence = JSON.parse(JSON.stringify(evidence));
    if (reference.ancestorChain && !evidence.objectView) legacyObjectReferences.set(evidence, reference.ancestorChain);
    var resolved = findArtifactAnchor(evidence, activeCommentPage());
    // A detail header and its filters can expose the same control. Narrow
    // the search to a verified group before discarding the captured view path.
    var group;
    if (!resolved && !row && (!container || display)) {
      group = distinctCommentGroup(el, target, owningDisplayPopup(el) || document);
      if (group) {
        evidence.scope = group;
        resolved = findArtifactAnchor(evidence, activeCommentPage());
      }
    }
    if (resolved !== el && !(rowEvidence?.key && resolved === cell) && !(display && resolved?.contains(el))) {
      if (failure && display && !row) {
        if (!readArtifactDisplays(display, failure)) failure.reason ||= 'missingEntry';
        else if (display.steps.some(inlinePanelStep)) failure.reason = 'ownerAmbiguous';
      }
      return null;
    }
    // The same node can be recycled for another record. A DOM attribute
    // only suggests an ID. Recheck its saved evidence before reusing it.
    var previous = el.getAttribute('data-comment-anchor');
    var saved = artifactAnchors.get(previous);
    var draft = anchorDrafts.get(el);
    var id;
    if (saved && findArtifactAnchor(saved, activeCommentPage()) === el) id = previous;
    else if (draft && !artifactAnchors.has(draft.id) && findArtifactAnchor(draft.evidence, activeCommentPage()) === el) id = draft.id;
    if (id && declaredNodes('data-comment-anchor', id).some(function(other){ return other !== el; })) return null;
    if (!id) {
      // Keep the existing wire format. No locator, text or row index enters the ID.
      do {
        id = 'auto_' + randomAnchorToken();
      } while (artifactAnchors.has(id) || declaredNodes('data-comment-anchor', id).length);
    }
    anchorDrafts.set(el, { id:id, evidence:evidence });
    return { id:id, element:el, evidence:evidence };
  }
  function captureArtifactAnchor(el, reference, existingId){
    if (!artifactSourceRevision || !reference) return null;
    var display = capturedArtifactDisplay(el, reference.view.choices);
    var failure = {};
    var anchor = verifiedArtifactAnchor(el, reference, display, failure);
    if (!anchor) {
      if (failure.reason || failure.owner || reference.view.choices) {
        reference.unresolved = { sourceRevision:artifactSourceRevision, reason:failure.reason || 'targetInsufficient',
          owner:failure.owner, candidate:display || undefined };
      } else if (hui.tableHost(el)
        || reference.fingerprint && !uniqueScopeTarget(document, reference.fingerprint)) {
        reference.unresolved = { sourceRevision:artifactSourceRevision, display:display || undefined };
      } else if (display || reference.fingerprint) {
        reference.unresolved = { sourceRevision:artifactSourceRevision, reason:'targetInsufficient', candidate:display || undefined };
      }
      return null;
    }
    if (anchor.id === existingId) return anchor;
    el.setAttribute('data-comment-anchor', anchor.id);
    draftArtifactAnchor = anchor;
    return draftArtifactAnchor;
  }
  // A storage version can omit hoverOwnerHash while preserving both the keyed
  // dialog entry and its observed click. Keep that association local to this message.
  var recordedDialogClicks = new WeakMap();
  function rememberSavedArtifactAnchor(position, selected){
    var { anchorId, artifactAnchor:evidence, reference, replay } = position || {};
    if (!/^auto_[0-9a-f]{16}$/.test(anchorId || '') || !evidence?.target || !evidence.view) return;
    var entry = evidence.display?.steps.at(-1);
    var click = replay?.steps.at(-1);
    if (entry?.kind === 'dialog' && !entry.view && !entry.hoverOwnerHash && entry.action === 'click'
      && entry.trigger.tag === 'button' && entry.trigger.key && click?.action === 'click' && click.control.tag === 'button'
      && artifactSourceRevision && evidence.sourceRevision === artifactSourceRevision && replay.sourceRevision === artifactSourceRevision
      && click.before && click.effect !== click.before && continuousReplay(replay)) recordedDialogClicks.set(entry, click);
    if (reference?.ancestorChain && !evidence.objectView) legacyObjectReferences.set(evidence, reference.ancestorChain);
    if (replay?.kind === 'element' && replay.sourceRevision === artifactSourceRevision) {
      savedDisplayTargets.set(evidence, replay.target);
    }
    if (savedRuntimeAnchors.has(anchorId) && !selected) return;
    if (evidence.row && !evidence.row.category && evidence.sourceRevision === artifactSourceRevision) {
      var section = reference?.ancestorChain?.find(function(entry){
        return entry.identity?.tag === 'section' && entry.identity.text
          && evidence.target.selector.startsWith(entry.identity.selector + ' > ');
      })?.identity;
      if (section) legacyTableSections.set(evidence, section);
    }
    if (savedRuntimeAnchors.has(anchorId)) {
      var previous = artifactAnchors.get(anchorId);
      // A focus request can still carry the original position after the dialog
      // was verified in this document.
      if (!evidence.owner && !evidence.view.choices && !evidence.display && previous?.display && previous.sourceRevision === evidence.sourceRevision
        && JSON.stringify(previous.target) === JSON.stringify(evidence.target)
        && JSON.stringify(previous.scope) === JSON.stringify(evidence.scope)) return;
      if (JSON.stringify(previous) === JSON.stringify(evidence)
        && (!section || legacyTableSections.get(previous)?.text === section.text)) return;
    } else {
      savedRuntimeAnchors.add(anchorId);
    }
    artifactAnchors.set(anchorId, evidence);
    verifiedHomeAnchors.delete(anchorId);
    artifactProjectionDirty = true;
  }
  function registeredCommentEntry(presentation){
    var entries = window.odCommentPresentation?.entries;
    return presentation && entries && Object.hasOwn(entries, presentation.entry) ? entries[presentation.entry] : null;
  }
  async function applyCommentPresentationDimension(dimension, value, context){
    if (context.signal.aborted) return 'aborted';
    if (!dimension || !['display', 'query'].includes(dimension.sideEffect)
      || typeof dimension.verify !== 'function' || typeof dimension.read !== 'function') return 'missing';
    if (dimension.verify(value, context, dimension.read(context))) return 'ready';
    var result = await dimension.set(value, context);
    if (result === 'removed') return 'removed';
    if (context.signal.aborted) return 'aborted';
    return dimension.verify(value, context, dimension.read(context)) ? 'ready' : 'missing';
  }
  function referenceCommentTarget(data, page){
    var reference = data.position?.reference;
    if (!commentViewMatches(reference, page)) return null;
    if (reference.unresolved?.display && !readArtifactDisplays(reference.unresolved.display)) return null;
    var presentation = data.position?.presentation;
    var route = registeredCommentEntry(presentation);
    var validView = !route || !Array.isArray(presentation.dependencies) || presentation.dependencies.every(function(step){
      return !['route','page','tab'].includes(step?.key) || route[step.key]?.verify?.(step.value, { presentation:presentation }) === true;
    });
    if (!validView) return null;
    for (var ancestor of Array.isArray(reference.ancestorChain) ? reference.ancestorChain : []) {
      var element = resolveCommentFingerprint(ancestor.identity);
      var preferred = element && projectCommentElementPoint(element.getBoundingClientRect(), ancestor.anchorOffset);
      var point = preferred && declaredViewportPoint(element, preferred);
      if (point) return referencePayload(data, page, point);
    }
    var offset = reference.viewportOffset;
    if (!offset || !document.body || ![offset.x, offset.y].every(Number.isFinite)) return null;
    var point = { x:Math.min(window.innerWidth - 1, Math.max(0, offset.x * window.innerWidth)),
      y:Math.min(window.innerHeight - 1, Math.max(0, offset.y * window.innerHeight)) };
    var modal = activeCommentModal();
    if (modal) {
      var containerId = presentation?.expectedOverlay;
      if (!containerId || containerId !== data.position.containerId) return null;
      var layers = declaredNodes('data-comment-container', containerId);
      var layer = layers.length === 1 ? layers[0] : null;
      if (!layer || !(modal.contains(layer) || layer.contains(modal))) return null;
      point = declaredViewportPoint(modal.contains(layer) ? layer : modal, point);
    }
    return point && referencePayload(data, page, point);
  }
  function referencePayload(data, page, point){
    return { elementId:data.elementId, selector:'', label:data.label, text:data.text, hoverPoint:point,
      locationKind:'reference', position:{ x:point.x, y:point.y, width:1, height:1, pageId:commentPageId(page),
        contentPoint:commentContentPointFromClick(document.body, point) } };
  }
  function homeCommentTarget(data, page){
    var saved = data.position.homePoint;
    var point = { x:saved.x - window.scrollX, y:saved.y - window.scrollY };
    var target = referencePayload(data, page, point);
    target.position.contentPoint = { x:saved.x, y:saved.y, documentPoint:{ x:saved.x, y:saved.y } };
    return target;
  }
  function declaredContainerChain(node){
    var chain = [];
    for (var layer = node?.closest('[data-comment-container]'); layer; layer = layer.parentElement?.closest('[data-comment-container]')) {
      var id = layer.getAttribute('data-comment-container');
      if (declaredNodes('data-comment-container', id).length === 1) chain.push({ id:id, element:layer });
    }
    return chain;
  }
  function rememberDeclaredOpening(opening){
    var containers = opening?.containers || (opening?.id ? [{ id:opening.id, preexisting:opening.preexisting }] : []);
    for (var item of containers) {
      var candidates = declaredNodes('data-comment-container', item.id);
      var element = candidates.length === 1 && candidates[0];
      if (!element || item.preexisting === element || commentElementHidden(element)) continue;
      if (!currentDeclaredContainers.some(function(entry){ return entry.element === element && entry.id === item.id; })) {
        currentDeclaredContainers.unshift({ element:element, id:item.id, openId:Symbol(item.id) });
      }
    }
  }
  async function settleDeclaredOpening(signal){
    var opening = pendingDeclaredOpening;
    if (!opening) return;
    await waitForDeclaredOperation(opening.operation, signal);
    if (signal.aborted || pendingDeclaredOpening !== opening) return;
    rememberDeclaredOpening(opening);
    pendingDeclaredOpening = null;
  }
  function scopedEvidence(position){
    var saved = position?.artifactAnchor;
    if (saved && !saved.objectView && position.reference?.ancestorChain) {
      legacyObjectReferences.set(saved, position.reference.ancestorChain);
      if (currentObjectEntry() || unscopedContext(saved)) return saved;
    }
    return saved?.objectView || saved?.owner || saved?.view?.choices || saved?.display?.steps.some(function(step){ return step.contentKeys; })
      ? saved : undefined;
  }
  function mediaReady(el){
    return el?.localName !== 'img' || !el.matches('[src],[srcset],picture img') || el.complete && el.naturalWidth > 0;
  }
  function declaredCommentTarget(position){
    if (!replayChoicesMatch(position.replay)) return {};
    if (position.artifactAnchor || /^auto_[0-9a-f]{16}$/.test(position.anchorId || '')) {
      var stored = artifactAnchors.get(position.anchorId);
      var saved = scopedEvidence(position);
      if (saved) {
        var verified = findArtifactAnchor(saved, activeCommentPage());
        if (!verified) return {};
        var duplicates = declaredNodes('data-comment-anchor', position.anchorId);
        if (duplicates.some(function(node){ return node !== verified && commentElementRendered(node); })) return { reason:'markerConflict' };
        return { el:verified };
      }
      if (!stored || !commentViewMatches(stored, activeCommentPage())
        || (stored.display && !displayViewMatches(stored.display.view))) return {};
      // Reconcile before checking visibility. A pending projection is not
      // evidence that a previously verified target has disappeared.
      if (artifactProjectionDirty) projectArtifactAnchors();
      var marked = declaredNodes('data-comment-anchor', position.anchorId);
      if (marked.length > 1) return { reason:'markerConflict' };
      var projected = projectedArtifactAnchors.get(position.anchorId);
      var current = findArtifactAnchor(stored, activeCommentPage());
      if (!current || current !== (marked[0] || projected)) return {};
      if (stored.sourceMarked && !savedRuntimeAnchors.has(position.anchorId)) return { el:marked[0] };
      if (projected === marked[0]) return { el:marked[0] };
      if (!marked.length && projected && projectedArtifactAnchors.get(projected.getAttribute('data-comment-anchor')) === projected) {
        return { el:projected };
      }
      return {};
    }
    var matches = declaredNodes('data-comment-anchor', position.anchorId);
    if (matches.length > 1) return { reason:'markerConflict' };
    var element = matches[0];
    if (!element) return {};
    if (position.semantics) {
      var semantics = commentSemantics(element);
      if (!semantics || semanticAnchorIdForProjection(semantics) !== position.anchorId
        || semanticAttributes.some(function(entry){ return semantics[entry[0]] !== position.semantics[entry[0]]; })) return {};
    }
    var owner = element.closest('[data-comment-container]');
    var containerId = owner?.getAttribute('data-comment-container');
    if (containerId !== position.containerId || owner && declaredNodes('data-comment-container', containerId).length !== 1) {
      return { reason:'markerConflict' };
    }
    if (position.containerPath) {
      var chain = declaredContainerChain(element).map(function(entry){ return entry.id; }).reverse();
      if (chain.length !== position.containerPath.length || chain.some(function(id, index){ return id !== position.containerPath[index]; })) {
        return { reason:'markerConflict' };
      }
    }
    return { el:element };
  }
  function passiveHit(hit){
    return !hit.closest(displayTriggerSelector + ', ' + displayPopupSelector
      + ', [tabindex], [draggable="true"]') && !hit.hasAttribute('role') && !commentPointer.controlAt(hit)
      && !hit.onclick && !hit.ondblclick && !hit.onpointerdown && !hit.onpointerup
      && !hit.onmousedown && !hit.onmouseup && !hit.ontouchstart && !hit.ontouchend;
  }
  function passiveLayout(hit){
    return hit.matches('div, span, p') && passiveHit(hit);
  }
  // A text wrapper owns its padding, not the gaps between its children.
  // Keep independent panels, charts and control groups on the point path.
  function hitsWrapperPadding(el, ev){
    var style = getComputedStyle(el);
    var rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    var width = el.offsetWidth || rect.width, height = el.offsetHeight || rect.height;
    var x = (ev.clientX - rect.left) * width / rect.width;
    var y = (ev.clientY - rect.top) * height / rect.height;
    var left = x - (parseFloat(style.borderLeftWidth) || 0);
    var right = width - x - (parseFloat(style.borderRightWidth) || 0);
    var top = y - (parseFloat(style.borderTopWidth) || 0);
    var bottom = height - y - (parseFloat(style.borderBottomWidth) || 0);
    if (left < 0 || right <= 0 || top < 0 || bottom <= 0) return false;
    if (!(left < parseFloat(style.paddingLeft) || right <= parseFloat(style.paddingRight)
      || top < parseFloat(style.paddingTop) || bottom <= parseFloat(style.paddingBottom))) return false;
    return !!el.textContent.trim() && !el.querySelector(chartSelector + ', section, article, form, '
      + ${JSON.stringify(COMMENT_ACTION_SELECTOR)});
  }
  function animatedDecoration(hit){
    if (!hit.matches(':empty') || !hit.closest('[aria-hidden="true"]')
      || !hit.getAnimations?.().some(animation => animation.effect?.target === hit)
      || !passiveHit(hit) || meaningfulDomFallbackTarget(hit)
      || hit.matches('iframe, object, embed, svg, [data-comment-anchor]')) return false;
    var style = getComputedStyle(hit);
    return style.position === 'absolute' && style.backgroundColor === 'rgba(0, 0, 0, 0)'
      && style.backgroundImage === 'none' && style.boxShadow === 'none' && style.filter === 'none'
      && style.backdropFilter === 'none' && getComputedStyle(hit, '::before').content === 'none'
      && getComputedStyle(hit, '::after').content === 'none';
  }
  function decorativeBackground(hit){
    return hit?.matches('[aria-hidden="true"]:empty') && passiveLayout(hit) && !meaningfulDomFallbackTarget(hit);
  }
  // A wrapper can inherit all its text from one child. A hit inside a
  // separately identifiable region belongs to that region, not the wrapper.
  function backgroundRegion(wrapper, hit){
    if (!decorativeBackground(hit) || !passiveLayout(wrapper) || wrapper.childElementCount !== 1) return;
    var region = hit.parentElement?.closest(pinRegionSelector);
    if (region && region !== wrapper && wrapper.contains(region)) return region;
  }
  // A block can span an image even when its text ends well before the hit.
  // Check the rendered fragments, not the bounding box of the whole row.
  function imageThroughLayoutGap(image, hit, point){
    if (image?.localName !== 'img' || hit?.parentElement !== image.parentElement || !passiveLayout(hit)) return false;
    var style = getComputedStyle(hit);
    if (style.position === 'fixed' || style.position === 'sticky'
      || style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backgroundImage !== 'none'
      || style.boxShadow !== 'none' || style.textShadow !== 'none' || style.filter !== 'none'
      || style.backdropFilter !== 'none' || style.borderWidth !== '0px'
      || getComputedStyle(hit, '::before').content !== 'none' || getComputedStyle(hit, '::after').content !== 'none') return false;
    var contents = document.createRange();
    contents.selectNodeContents(hit);
    return !Array.from(contents.getClientRects()).some(function(rect){
      return point.x >= rect.left && point.x < rect.right && point.y >= rect.top && point.y < rect.bottom;
    });
  }
  function imageUnderDecoration(element, hit, point){
    if (element.localName !== 'img' || !hit || hit === element || !document.elementsFromPoint) return false;
    var stack = document.elementsFromPoint(point.x, point.y).filter(node => !pinLayer.ownsHost(node));
    if (stack[0] !== hit || stack[1] !== element) return false;
    if (hit !== element.parentElement) return imageThroughLayoutGap(element, hit, point);
    // A gradient pseudo-element reports its parent as the hit.
    if (hit.onclick || hit.closest(${JSON.stringify(COMMENT_ACTION_SELECTOR)} + ', [tabindex], dialog, [role="dialog"], [aria-modal="true"]')) return false;
    var overlay = ['::before', '::after'].some(function(pseudo){
      var style = getComputedStyle(hit, pseudo);
      return style.content === '""' && style.position === 'absolute' && style.pointerEvents !== 'none'
        && style.backgroundImage.includes('gradient(');
    });
    return overlay && closestTarget({ target:hit, clientX:point.x, clientY:point.y })?.target === element;
  }
  function translucentDialogLayer(node){
    if (!node || !artifactOpenedDisplays.some(function(entry){
      return entry.step.kind === 'dialog' && (node === entry.popup || node === entry.backdrop)
        && displayOpenings.get(entry.popup) === entry.opening;
    })) return false;
    var rect = node.getBoundingClientRect();
    if (rect.left > 0 || rect.top > 0 || rect.right < innerWidth || rect.bottom < innerHeight) return false;
    var style = getComputedStyle(node);
    return style.backgroundImage === 'none' && style.backgroundColor.startsWith('rgba(');
  }
  // A narrower card can fill its former margin with the inner layout's
  // padding. A control, floating layer or field at that point is not padding.
  function detailMarginClear(element, hit, position){
    var target = position?.artifactAnchor?.target;
    if (!hit || hit === element || !element.contains(hit) || !target?.text
      || !element.querySelector('table > tbody > tr > th') || matchesFingerprint(element, target)) return true;
    var savedHit = position.replay?.hit;
    if (savedHit && (displayNode(hit).identity === savedHit
      || regionHit(hit) && displayNode(hit, undefined, true).identity === savedHit)) return true;
    if (!hit.querySelector('table') || Array.from(hit.childNodes).some(node => node.nodeType === 3 && node.nodeValue.trim())) return false;
    for (var node = hit; node !== element; node = node.parentElement) {
      if (node.matches(displayTriggerSelector + ', ' + displayPopupSelector + ', [tabindex], [contenteditable]')
        || node.onclick || !['static','relative'].includes(getComputedStyle(node).position)) return false;
    }
    return true;
  }
  function commentViewportBounds(element, bounds){
    var left = Math.max(0, bounds.left), right = Math.min(window.innerWidth, bounds.right);
    var top = Math.max(0, bounds.top), bottom = Math.min(window.innerHeight, bounds.bottom);
    for (var parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      var style = getComputedStyle(parent);
      var clip = parent.getBoundingClientRect();
      if (/^(hidden|clip|auto|scroll)$/.test(style.overflowX)) {
        left = Math.max(left, clip.left + parent.clientLeft);
        right = Math.min(right, clip.left + parent.clientLeft + parent.clientWidth);
      }
      if (/^(hidden|clip|auto|scroll)$/.test(style.overflowY)) {
        top = Math.max(top, clip.top + parent.clientTop);
        bottom = Math.min(bottom, clip.top + parent.clientTop + parent.clientHeight);
      }
    }
    return { left, right, top, bottom };
  }
  function declaredViewportPoint(element, preferred, onClipped, passiveMarker, position){
    var bounds = element?.getBoundingClientRect();
    if (!elementVisibleForComment(element, bounds)) return null;
    var { left, right, top, bottom } = commentViewportBounds(element, bounds);
    if (right <= left || bottom <= top) {
      onClipped?.();
      return null;
    }
    var point = { x:preferred ? Math.max(left, Math.min(preferred.x, right - 1)) : (left + right) / 2,
      y:preferred ? Math.max(top, Math.min(preferred.y, bottom - 1)) : (top + bottom) / 2 };
    var hit = document.elementFromPoint?.(point.x, point.y);
    // Only passive pins can show through a replayed dialog's dimmer. The
    // panel itself and every other obstruction still participate in hit testing.
    if (pinLayer.ownsHost(hit) || passiveMarker && translucentDialogLayer(hit)) {
      hit = document.elementsFromPoint(point.x, point.y).find(function(node){
        return !pinLayer.ownsHost(node) && !(passiveMarker && translucentDialogLayer(node));
      });
    }
    if (!detailMarginClear(element, hit, position)) return null;
    if (!document.elementFromPoint || element.contains(hit) || imageUnderDecoration(element, hit, point)) return point;
    // A fixed header or footer can cover a point inside the viewport. Move
    // the original element once and let the next samples verify the same hit.
    if (onClipped && hit && !owningDisplayPopup(hit)) {
      for (var bar = hit; bar && !bar.contains(element); bar = bar.parentElement) {
        if (!['fixed','sticky'].includes(getComputedStyle(bar).position)) continue;
        var box = bar.getBoundingClientRect();
        if (box.height < window.innerHeight / 2 && (box.top <= 1 || box.bottom >= window.innerHeight - 1)) onClipped('edge');
        break;
      }
    }
    return null;
  }
  function closingPartsVisible(entry){
    var layer = entry.element;
    if (layer.isConnected && layer.getAttribute('data-comment-container') === entry.id
      && (!commentElementHidden(layer) || layer.matches(':modal') || layer.matches(':popover-open')
        || layer.getAnimations?.().some(function(animation){
          return (animation.pending || animation.playState === 'running') && Number.isFinite(animation.effect?.getComputedTiming().endTime);
        }))) return true;
    return declaredNodes('data-comment-backdrop', entry.id).some(function(backdrop){ return commentElementRendered(backdrop); });
  }
  async function dismissDeclaredContainers(position, signal){
    var destination = declaredNodes('data-comment-container', position?.containerId);
    var wanted = position?.containerPath || declaredContainerChain(destination.length === 1 ? destination[0] : null).map(function(entry){ return entry.id; });
    var kept = [];
    for (var entry of currentDeclaredContainers) {
      var layer = entry.element;
      if (signal.aborted) return false;
      var closing = closingDeclaredContainers.get(layer);
      // The drawer can disappear before its backdrop. An interrupted close
      // remains authoritative until the close operation and actual exit finish.
      if (!closing && (!layer.isConnected || layer.getAttribute('data-comment-container') !== entry.id || commentElementHidden(layer))) continue;
      if (!closing && wanted.includes(entry.id)
        && declaredNodes('data-comment-container', entry.id)[0] === layer
        && declaredNodes('data-comment-container', entry.id).length === 1) {
        kept.push(entry);
        continue;
      }
      if (!closing) {
        var dismiss = window.odCommentPresentation?.dismiss;
        if (typeof dismiss === 'function') {
          // Once initiated, finish this close before another request can reuse the instance.
          closing = Promise.resolve().then(function(){
            return dismiss.call(window.odCommentPresentation, { containerId:entry.id, element:layer, openId:entry.openId });
          });
        } else if (layer.matches('dialog[open]')) {
          layer.close();
          closing = Promise.resolve();
        } else if (layer.matches('[popover]:popover-open')) {
          layer.hidePopover();
          closing = Promise.resolve();
        } else if (layer.matches('details[open]')) {
          layer.open = false;
          closing = Promise.resolve();
        } else return false;
        closingDeclaredContainers.set(layer, closing);
      }
      var result = await waitForDeclaredOperation(closing, signal);
      if (result === 'aborted') return false;
      if (result === 'error') {
        closingDeclaredContainers.delete(layer);
        return false;
      }
      while (!signal.aborted && closingPartsVisible(entry)) {
        await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
      }
      if (signal.aborted) return false;
      closingDeclaredContainers.delete(layer);
    }
    currentDeclaredContainers = kept;
    return !signal.aborted;
  }
  function waitForDeclaredOperation(operation, signal){
    return new Promise(function(resolve){
      function done(result){
        signal.removeEventListener('abort', abort);
        resolve(result);
      }
      function abort(){ done('aborted'); }
      if (signal.aborted) { abort(); return; }
      signal.addEventListener('abort', abort, { once:true });
      Promise.resolve(operation).then(done, function(){ done('error'); });
    });
  }
  async function clearBlockingDisplayModal(target, wanted, signal){
    var modal = blockingCommentModal(target, wanted);
    if (!modal) return true;
    if (modal.matches('[data-comment-dirty]') || modal.querySelector('input:not([type="hidden"]), textarea, select, [contenteditable], [data-comment-dirty]')) return false;
    var id = modal.getAttribute('data-comment-container');
    if (id && declaredNodes('data-comment-container', id).length === 1) {
      currentDeclaredContainers.unshift({ id:id, element:modal });
      if (!await dismissDeclaredContainers({ containerPath:Array.from(wanted).map(function(el){ return el.getAttribute('data-comment-container'); }).filter(Boolean) }, signal)) return false;
    } else if (modal.matches('dialog[open]')) {
      modal.close();
      while (!signal.aborted && (modal.open || modal.getAnimations?.().some(function(animation){
        return (animation.pending || animation.playState === 'running') && Number.isFinite(animation.effect?.getComputedTiming().endTime);
      }))) await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
    } else return false;
    return !signal.aborted && !blockingCommentModal(target, wanted);
  }
  ${REPLAY_OBSERVER}
  // A row picked after pagination can retain the selected tab and landmark
  // but no clicks. Restore only verified navigation in the isolated frame.
  async function restoreRowTab(position, step, signal){
    var view = position.artifactAnchor.display.view;
    // The module router can mount the initial navigation after document load.
    var deadline = Date.now() + commentRenderWait;
    while (!signal.aborted && !displayLandmark() && Date.now() < deadline) await nextGeometrySample();
    if (activeCommentModal() || signal.aborted) return false;
    async function select(control, destination){
      if (!control || signal.aborted || !replayableControl(control)) return false;
      return activateDisplayView(control, 'click', destination, signal);
    }
    if (displayLandmark() !== view.landmark) {
      var current = currentPageNavigation();
      if (current.length !== 1 || !current[0].matches('a[href^="#/"]')) return false;
      var links = Array.from(current[0].parentElement.children).filter(function(link){
        return link.matches('a[href^="#/"]:not([target])') && commentTargetText(link) === view.landmark
          && renderedDisplayTrigger(link) && !owningDisplayPopup(link);
      });
      if (links.length !== 1 || !await select(links[0], { hash:view.hash, landmark:view.landmark })) return false;
    }
    if (!displayViewMatches(view)) {
      var control = resolveDisplayStep(step, null) || hui.categoryForTab(step.trigger.key.value, step.trigger.text);
      if (!await select(control, view)) return false;
    }
    if (signal.aborted || !displayViewMatches(view) || !resolveDisplayStep(step, null)) return false;
    return true;
  }
  async function focusDeclaredComment(data, request, signal, released){
    var position = data.position || {};
    if (data.staged && artifactSourceRevision) restoredDisplays.set(signal, { steps:[], path:[] });
    var anchorId = position?.anchorId;
    var platformAnchor = /^auto_[0-9a-f]{16}$/.test(anchorId || '');
    var pageId = position.pageId || data.pageId;
    var legacyApplicationPage = applicationDocument && !anchorId && !position.reference
      && typeof pageId === 'string' && commentPageIdPattern.test(pageId);
    var homeRequired = false;
    var retryReplay;
    var unowned = unownedMenuOption(data);
    var owner = savedCommentOwner(position);
    function post(payload, reason, kind){
      if (request !== commentFocusRequest) return;
      if (payload && !replayChoicesMatch(position.replay)) { payload = null; kind = 'text'; reason = 'stateMismatch'; }
      var page = activeCommentPage();
      // A superseded request cannot report. The current request can still
      // show a verified reference after its exact target times out.
      // The same URL may still show a branch where the saved opener does not exist.
      var missingOpener = reason === 'missingEntry' && position.artifactAnchor?.display?.steps.some(function(step){
        return step.kind !== 'view';
      });
      if (missingOpener && !data.homeOnly && position.homePoint) homeRequired = true;
      // An old iframe pin can identify the page but lack the action that
      // opened its scroller. Never project it onto the list behind the dialog.
      var frameOnly = !payload && data.frameLocated && position.contentPoint?.containerSelector
        && !commentElementRendered(queryCommentElement(position.contentPoint.containerSelector));
      var allowReference = !frameOnly && !retryReplay && !rowTab && !position.artifactAnchor?.display?.steps.some(navigatesToPopup)
        && (!position.replay || !position.artifactAnchor?.view?.pageId || commentViewMatches(position.artifactAnchor, page))
        && !position.artifactAnchor?.objectView && !currentObjectEntry() && !missingOpener && !position.reference?.unresolved?.reason && reason !== 'blockedByOverlay' && reason !== 'stateMismatch'
        && reason !== 'entryAmbiguous' && reason !== 'ownerAmbiguous' && reason !== 'renderTimeout'
        && !unowned && !owner && owner !== false
        && !position.artifactAnchor?.view?.choices && !position.reference?.view?.choices;
      if (!payload && position.homePoint && allowReference) {
        var homeView = position.homePoint.view || commentHomeView;
        // An empty route can belong to several views. Once an element lookup
        // misses, verify it once at startup instead of projecting coordinates
        // onto an unidentified page. The startup check must not retry itself.
        var unidentified = platformAnchor && position.replay?.kind === 'element' && !position.replay.steps.length
          && position.replay.sourceRevision === artifactSourceRevision && !position.artifactAnchor?.display
          && !identifiedDisplayView(homeView);
        if (unidentified) {
          homeRequired = !data.staged && !data.homeOnly;
        } else if (!homeRequired && !activeCommentModal() && (data.homeOnly && !freePin || homeView && displayViewMatches(homeView))) {
          var point = position.homePoint;
          if (point.x < window.scrollX || point.x >= window.scrollX + window.innerWidth
            || point.y < window.scrollY || point.y >= window.scrollY + window.innerHeight) {
            window.scrollTo({ left:point.x, top:point.y, behavior:'instant' });
          }
          payload = homeCommentTarget(data, page);
          kind = 'reference';
          activeReferenceComment = { data:data, id:data.commentId || data.id, home:true, view:readDisplayView() };
        } else homeRequired = true;
      } else if (!payload && reason && allowReference) {
        payload = referenceCommentTarget(data, page);
        if (payload) {
          kind = 'reference';
          activeReferenceComment = { data:data, id:data.commentId || data.id };
        }
      }
      completedCommentFocusId = data.requestId;
      var outcome = { exact:'located', historical:'historicalEcho', reference:'referenceArea', text:'textOnly' };
      var locationKind = kind || (payload ? 'exact' : 'text');
      if (locationKind === 'exact') {
        adoptRestoredDisplay(signal);
        if (data.staged && nestedPreview && tableDialog(position)) {
          var popup = focusedCommentDisplay?.popup;
          var opening = popup && displayOpenings.get(popup);
          if (opening?.path.length === 1 && opening.path[0].table) {
            replayDialog = { popup, opening, anchorId:position.anchorId };
          }
        }
      } else releaseCommentTicker();
      // A dialog's last animation frame may have moved its scroller since
      // the previous origins broadcast. Publish the point and transform together.
      var contentPoint = payload?.position?.contentPoint;
      var origins = contentPoint && !nestedPreview ? readCommentContentOrigins(contentPoint.containerSelector) : undefined;
      window.parent.postMessage(Object.assign({}, payload, {
        origins:origins, type:'od:comment-focus-result', requestId:data.requestId, pageId:commentPageId(page),
        locationKind:locationKind, outcome:outcome[locationKind], locationReason:reason,
        frameLocated:frameOnly || undefined,
        retryReplay:!payload && !signal.aborted ? retryReplay : undefined,
        hidden:!payload, anchorUnavailable:Boolean(anchorId && !payload), homeRequired:homeRequired,
      }), '*');
      scheduleCommentVisibility();
      schedulePostTargets(Boolean(payload));
    }
    var freePin = isCoordinatePin(data);
    if (nestedPreview && data.staged && data.frameTransition && position.replay) {
      var childPlan = position.replay;
      if (childPlan.sourceRevision !== artifactSourceRevision || !continuousReplay(childPlan)) {
        post(null, 'stateMismatch'); return;
      }
      // A sibling can open a dialog after the initial table paints. Wait for
      // that starting view, then use the same verified routes as a local pin.
      var initial = childPlan.steps[0]?.before || childPlan.view;
      var deadline = performance.now() + commentRenderWait;
      while (displayState(initial, !anchorId) !== initial && backgroundState() !== initial) {
        if (performance.now() >= deadline) { post(null, 'stateMismatch'); return; }
        await nextGeometrySample();
        if (signal.aborted || request !== commentFocusRequest) return;
      }
    }
    var presentation = position.presentation;
    var route = registeredCommentEntry(presentation);
    var steps = Array.isArray(presentation?.dependencies) ? presentation.dependencies : [];
    var anchor = position.artifactAnchor;
    // A verified page and its own display path supersede incidental actions
    // on previous pages. Never replay query or mutation steps as a shortcut.
    var declaredPage = data.staged && position.replay?.steps.length && artifactSourceRevision
      && position.replay.sourceRevision === artifactSourceRevision && steps.length === 1 && steps[0]?.key === 'page'
      && (!presentation.pageKey || presentation.pageKey === steps[0].value) && route?.page?.sideEffect === 'display'
      && typeof route.page.read === 'function' && typeof route.page.verify === 'function' && typeof route.page.set === 'function'
      && steps[0].value;
    var replayPage = declaredPage && platformAnchor && anchor?.sourceRevision === artifactSourceRevision
      && anchor.view.pageId === declaredPage;
    // Older day-label pins can start on an already restored page. Only the
    // registered display adapter may supply that missing page transition.
    if (declaredPage && !data.readOnly && !data.mountedOnly && !anchorId && released && !unowned && position.pageId === declaredPage
      && position.reference?.view.pageId === declaredPage && calendarReference(position)?.view.pageId === declaredPage
      && commentPageId(activeCommentPage()) !== declaredPage) {
      if (!await presentDeclaredComment() || signal.aborted || request !== commentFocusRequest) return;
      if (commentPageId(activeCommentPage()) !== declaredPage) { post(null, 'stateMismatch'); return; }
    }
    var scrollTarget = platformAnchor && released && !unowned && scrollRevealCandidate(position);
    if (scrollTarget) {
      await revealCommentAnchor(scrollTarget, request, position, true);
      // IntersectionObserver runs asynchronously. Let the page reveal its
      // section before the normal owner and hit checks run again.
      var revealDeadline = Date.now() + commentRenderWait;
      while (!signal.aborted && request === commentFocusRequest && scrollTarget.isConnected
        && (!commentElementRendered(scrollTarget) || commentGeometryAnimating(scrollTarget))) {
        if (Date.now() >= revealDeadline) { post(null, 'renderTimeout'); return; }
        await nextGeometrySample();
      }
      if (signal.aborted || request !== commentFocusRequest) return;
    }
    var ticker = repeatedTickerText(position);
    // A cold preview can still be fading in the heading that verifies a section link.
    if (ticker && ticker.display?.view.landmark && ticker.view.hash && !location.hash && !displayLandmark()) {
      var headingDeadline = Date.now() + 500;
      do {
        await nextGeometrySample();
        if (signal.aborted || request !== commentFocusRequest) return;
      } while (!displayLandmark() && Date.now() < headingDeadline);
      ticker = repeatedTickerText(position);
    }
    if (ticker && commentViewMatches(ticker, activeCommentPage())) {
      focusedTicker = { ...ticker, id:data.commentId, resume:ticker.animation.playState === 'running' };
      if (focusedTicker.resume) ticker.animation.pause();
    } else if (position.replay && !data.resumeDialog) {
      var tabStep = platformAnchor && anchor?.row?.key && !position.replay.steps.length
        && anchor.display?.steps.length === 1 && anchor.display.steps[0];
      var rowTab = tabStep && tabStep.kind === 'view' && tabStep.action === 'click' && tabStep.trigger.attributes?.role === 'tab'
        && tabStep.trigger.key?.attribute === 'id' && anchor.display.view.tabs?.length === 1
        && tabStep.trigger.key.value === anchor.display.view.tabs[0] && anchor.display.view.landmark
        && position.homePoint?.view?.landmark === anchor.display.view.landmark;
      if (rowTab && !displayViewMatches(anchor.display.view)) {
        homeRequired = !data.staged;
        if (!data.staged || !released || anchor.sourceRevision !== artifactSourceRevision
          || position.replay.sourceRevision !== artifactSourceRevision || !await restoreRowTab(position, tabStep, signal)) {
          post(null, 'stateMismatch'); return;
        }
      }
      // The observed shortcut can establish the destination before the table
      // adapter restores a row's filters and page in that destination.
      var navigatesToRow = anchor?.row && anchor.display?.steps.some(function(step){
        return step.kind === 'view' && !inlinePanelStep(step);
      });
      var declaredPath = replayPage && anchor.display?.view.pageId === anchor.view.pageId
        && !anchor.objectView && !anchor.owner?.record && !anchor.view.choices;
      // Current page and target evidence take precedence over incidental actions.
      var scopedTarget = !position.replay.captionHash && anchor && (!position.replay.steps.length || data.staged && (anchor.display || anchor.row
        || position.homePoint?.view && displayViewMatches(position.homePoint.view)))
        && declaredCommentTarget(position).el;
      // A row behind an automatically opened dialog still needs the recorded dismissal.
      var blocked = scopedTarget && blockingCommentModal(scopedTarget, new Set());
      // Restore a popup through its own opener. Keep observed actions
      // inside the popup, e.g. an arrow key revealing a nested option.
      var entry = popupEntry(anchor?.display);
      var opener = data.staged && !scopedTarget && entry && displayViewMatches(anchor.display.view) && resolveDisplayStep(entry, null);
      var localPopup = opener && position.replay.steps.length && matchesDisplayNode(opener, position.replay.steps.at(-1).control);
      // A hashless shell may match the table view before the table exists.
      // If the recorded route starts here and reaches a different opener
      // state, take it directly instead of waiting out a missing shortcut.
      var first = position.replay.steps[0], last = position.replay.steps.at(-1);
      var beforeOpener = data.staged && entry && !opener && anchor.display.steps.length === 1
        && !identifiedDisplayView(anchor.display.view) && first?.before && last?.before && first.before !== last.before
        && first.before === displayState(first.before, false);
      var preferEntry = declaredPath || localPopup || !beforeOpener
        && (entry?.table && displayViewMatches(anchor.display.view) || anchor?.row && !navigatesToRow);
      // Only the verified dialog path can check the hover button's owner before activation.
      var hoverDialog = anchor?.display?.steps.some(step => step.hoverOwnerHash);
      if (!hoverDialog && (!scopedTarget || blocked) && !rowTab && (data.staged || position.replay.captionHash || !position.anchorId || !position.replay.steps.length)) {
        var background = !position.replay.captionHash && inheritedLayoutPoint(data);
        if (background) { post(background); return; }
        var candidate = displayTarget(position.replay, position);
        var direct = candidate && displayHit(data, candidate);
        var routes = direct ? [] : replayCandidates(data, preferEntry && !blocked);
        var selected = routes[0];
        if (!direct) retryReplay = routes[1]?.kind;
        var plan = direct ? { ...position.replay, steps:[] } : selected?.plan;
        var located = data.staged && plan ? await replayDisplayPosition(data, request, signal, plan) : direct;
        if (signal.aborted || request !== commentFocusRequest) return;
        if (located) {
          if (!data.staged) followObservedTarget(data, candidate);
          post(located);
          return;
        }
        // A shorter display route must not override a missing or ambiguous
        // ancestor recorded on the observed control.
        if (selected?.plan?.steps.some(step => step.control.region && !step.fromFrame && !displayCandidate(step.control))) {
          post(null, 'ownerAmbiguous'); return;
        }
        if (selected?.plan && retryReplay && !(anchor?.row && commentViewMatches(anchor, activeCommentPage()))) {
          post(null, 'stateMismatch'); return;
        }
        if (!position.anchorId || position.replay.captionHash) { homeRequired = !data.staged; post(null, 'stateMismatch'); return; }
      }
    }
    if (!anchorId && !position.reference && !legacyApplicationPage && !freePin) { post(null); return; }
    if (!released) { post(null, 'blockedByOverlay'); return; }
    if (unowned) { post(null, 'missingEntry'); return; }
    // Older application comments carry a declared page ID instead of display evidence.
    var destinationPage = declaredDestination(position, data.selector);
    if ((legacyApplicationPage || destinationPage && typeof window.odShowPage === 'function')
      && commentPageId(activeCommentPage()) !== pageId) {
      if (blockingCommentModal(null, new Set())) { post(null, 'blockedByOverlay'); return; }
      if (typeof window.odShowPage !== 'function') { post(null, 'missingEntry'); return; }
      var navigation = await waitForDeclaredOperation(Promise.resolve().then(function(){
        return signal.aborted ? false : window.odShowPage(pageId);
      }), signal);
      if (signal.aborted || request !== commentFocusRequest) return;
      if (navigation === false || navigation === 'error') { post(null, 'missingEntry'); return; }
      while (!signal.aborted && commentPageId(activeCommentPage()) !== pageId) {
        await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
      }
      if (signal.aborted || request !== commentFocusRequest) return;
    }
    if (destinationPage && !anchorId && destinationPage === activeCommentPage()) {
      var mediaDeadline = Date.now() + commentRenderWait;
      while (!signal.aborted && Date.now() < mediaDeadline) {
        var media = queryCommentElement(data.selector);
        if (media?.complete) break;
        await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
      }
      if (signal.aborted || request !== commentFocusRequest) return;
    }
    if (freePin) {
      if (activeCommentModal()) { post(null, 'blockedByOverlay'); return; }
      // Scrolling a pane or mounting a blank region can move the point
      // again before the host receives its content origins.
      var pin = coordinatePinPayload(data, activeCommentPage(), true);
      var settled = 0, until = Date.now() + 550;
      while (pin && settled < 2 && Date.now() < until) {
        var point = pin.hoverPoint;
        if (point.x < 0 || point.x >= window.innerWidth || point.y < 0 || point.y >= window.innerHeight) {
          window.scrollBy({ left:point.x - window.innerWidth / 2, top:point.y - window.innerHeight / 2, behavior:'instant' });
        }
        await nextGeometrySample();
        if (signal.aborted || request !== commentFocusRequest) return;
        pin = coordinatePinPayload(data, activeCommentPage(), true);
        var next = pin?.hoverPoint;
        settled = next && Math.abs(point.x - next.x) < 1 && Math.abs(point.y - next.y) < 1 ? settled + 1 : 0;
      }
      if (pin && settled < 2) { post(null, 'renderTimeout'); return; }
      post(pin, undefined, pin?.locationKind);
      return;
    }
    if (owner === false) { post(null, 'ownerAmbiguous'); return; }
    var objectStatus = await restoreObjectView(position, data.homeOnly, signal);
    if (signal.aborted || request !== commentFocusRequest) return;
    if (objectStatus) {
      homeRequired = !data.homeOnly && objectStatus === 'stateMismatch';
      post(null, objectStatus);
      return;
    }
    if (!anchorId && position.reference?.unresolved?.owner && readOwner(owner).status !== 'verified') {
      post(null, 'stateMismatch');
      return;
    }
    if (owner && (owner.record || !owner.itemKey && !position.artifactAnchor?.display)) {
      var revision = position.artifactAnchor?.sourceRevision || position.reference?.unresolved?.sourceRevision;
      var ownerStatus = await restoreOwner(owner, position.artifactAnchor || position.reference, revision, data.homeOnly, signal);
      if (signal.aborted || request !== commentFocusRequest) return;
      if (ownerStatus !== 'verified') {
        homeRequired = !data.homeOnly && ownerStatus === 'stateMismatch';
        post(null, ownerStatus);
        return;
      }
    }
    var restoredField = recoverTextareaChoice(data, activeCommentPage());
    var choiceEvidence = restoredField || position.artifactAnchor;
    if (choiceEvidence?.view?.choices) {
      var status = await restoreChoices(choiceEvidence, data.homeOnly, signal);
      if (signal.aborted || request !== commentFocusRequest) return;
      if (status !== 'verified') {
        homeRequired = status === 'stateMismatch' && !data.homeOnly;
        post(null, status);
        return;
      }
    }
    var unresolved = !anchorId && position.reference?.unresolved;
    if (data.staged && !data.mountedOnly && !position.presentation && unresolved?.reason === 'targetInsufficient') {
      var linked = linkedOptionDisplay(position);
      if (linked) await restoreDisplaySteps(linked, signal);
      if (signal.aborted || request !== commentFocusRequest) return;
    }
    if (restoredField) {
      if (!legacyTextField(data, activeCommentPage(), restoredField)?.el) { post(null, 'stateMismatch'); return; }
    } else if (unresolved?.reason) {
      if (!referenceTarget(position, activeCommentPage(), data.selector, data.commentId)) { post(null, unresolved.reason); return; }
    } else if (unresolved && !position.presentation) {
      var ready = unresolved.sourceRevision === artifactSourceRevision && (!unresolved.display
        || await restoreDisplaySteps(unresolved.display, signal, true));
      if (signal.aborted || request !== commentFocusRequest) return;
      if (!ready || !referenceTarget(position, activeCommentPage())) {
        var area = ready && referenceCommentTarget(data, activeCommentPage());
        if (area) activeReferenceComment = { data:data, id:data.commentId || data.id };
        var fingerprint = position.reference.fingerprint;
        var conflict = ready && fingerprint && scopeTargets(document, fingerprint).length > 1;
        post(area || null, conflict ? 'markerConflict' : 'notVisible', area ? 'reference' : undefined);
        return;
      }
    }
    // Undo only a fragment change made by this preview's own replay. The
    // original router must restore the saved home before we look for images.
    var homeView = position.homePoint?.view;
    var destination = position.artifactAnchor?.display?.view || position.artifactAnchor?.view || position.reference?.view;
    if (replayedFragment && !signal.aborted && !data.homeOnly && !position.presentation
      && homeView?.hash === '' && homeView.landmark === commentHomeView.landmark && destination?.hash === ''
      && (!destination.landmark || destination.landmark === homeView.landmark)
      && displayViewMatches(replayedFragment) && !activeCommentModal()) {
      replayedFragment = null;
      await restoreCommentFragment('', signal);
      if (signal.aborted || request !== commentFocusRequest) return;
      if (!displayViewMatches(homeView)) { post(null, 'notVisible'); return; }
    }
    var selectDisplay = !unresolved && legacySelectDisplay(position);
    var popover = selectDisplay || !unresolved && legacyColumnPopover(position);
    if (popover) {
      await restoreDisplaySteps(popover, signal);
      if (signal.aborted || request !== commentFocusRequest) return;
    }
    projectStablePreviewCommentMarkers(document);
    if (artifactProjectionDirty) projectArtifactAnchors();
    function findTarget(){
      if (owner?.record && readOwner(owner).status !== 'verified') return { reason:'stateMismatch' };
      if (platformAnchor) {
        var display = (scopedEvidence(position) || artifactAnchors.get(anchorId))?.display;
        if (display?.steps.some(function(step){ return step.kind !== 'view'; })) {
          var open = readArtifactDisplays(display);
          if (!open || open.calendarMonth && !hui.calendarShowsMonth(open.calendarMonth)) return {};
        }
        if (artifactProjectionDirty) projectArtifactAnchors();
      }
      if (anchorId) return declaredCommentTarget(position);
      var page = activeCommentPage();
      if (legacyApplicationPage) {
        var target = commentPageId(page) === pageId && findDraftTarget(data.elementId, data.selector, page);
        return { el:target && page.contains(target) ? target : null };
      }
      if (selectDisplay) {
        // legacySelectDisplay already verified the complete menu and its sole
        // matching option. The vanished mount id cannot identify the new node.
        var option = { ...position.reference.fingerprint, key:undefined };
        return { el:findArtifactAnchor({ display:selectDisplay, view:selectDisplay.view, target:option }, page) };
      }
      return legacyTextField(data, page, restoredField) || { el:referenceTarget(position, page, data.selector, data.commentId) };
    }
    async function echoNotice(allowMissingContainer){
      var page = activeCommentPage();
      if (!position.noticePresentation) return false;
      if (position.reference && !commentViewMatches(position.reference, page)) {
        if (!await restoreCommentTab(position.reference, signal)) {
          // A page-level snapshot has no live business action. Keep the
          // historical label and require the original home view.
          if (!position.homePoint?.view || !displayViewMatches(position.homePoint.view)
            || position.containerId || position.noticePresentation.placement?.containerKey) return false;
        }
        page = activeCommentPage();
      }
      var containerId = position.noticePresentation.placement?.containerKey || position.containerId;
      var candidates = declaredNodes('data-comment-container', containerId);
      var container = candidates.length === 1 && !commentElementHidden(candidates[0]) ? candidates[0] : null;
      if (containerId && !container && !allowMissingContainer) return false;
      var chain = declaredContainerChain(container);
      if (!await clearBlockingDisplayModal(container, new Set(chain.map(function(entry){ return entry.element; })), signal)) {
        post(null, 'blockedByOverlay');
        return true;
      }
      if (signal.aborted || request !== commentFocusRequest) return true;
      showHistoricalNotice(data, page);
      var historical = historicalNoticeTarget(data, page);
      post(historical, historical ? undefined : 'notVisible', historical ? 'historical' : 'text');
      return true;
    }
    var adapter = window.odCommentPresentation;
    var reveal = adapter?.reveal;
    async function presentDeclaredComment(){
      var operation = Promise.resolve().then(async function(){
        var context = { anchorId:anchorId, containerId:position.containerId, signal:signal, presentation:presentation };
        if (signal.aborted) return 'aborted';
        if (!route) return reveal.call(adapter, context);
        var visited = new Set();
        for (var step of steps) {
          if (signal.aborted) return 'aborted';
          if (!step || visited.has(step.key)) return 'missing';
          visited.add(step.key);
          var dimension = Object.hasOwn(route, step.key) && route[step.key];
          var result = await applyCommentPresentationDimension(dimension, step.value, context);
          if (result !== 'ready') return result;
        }
        return 'ready';
      });
      var containers = (position.containerPath || (position.containerId ? [position.containerId] : [])).map(function(id){
        var nodes = declaredNodes('data-comment-container', id);
        return { id:id, preexisting:nodes.length === 1 && !commentElementHidden(nodes[0]) ? nodes[0] : null };
      });
      var opening = { containers:containers, operation:operation };
      pendingDeclaredOpening = opening;
      var result = await waitForDeclaredOperation(operation, signal);
      if (!signal.aborted && pendingDeclaredOpening === opening) {
        rememberDeclaredOpening(opening);
        pendingDeclaredOpening = null;
      }
      if (result === 'aborted') { post(null, 'notVisible'); return false; }
      if (result === 'removed') { post(null, 'targetRemoved'); return false; }
      if (result === 'missing') { post(null, 'missingEntry'); return false; }
      if (result === 'error') { post(null, 'notVisible'); return false; }
      return true;
    }
    var found = findTarget();
    var evidence = platformAnchor && (scopedEvidence(position) || artifactAnchors.get(anchorId));
    var display = evidence?.display;
    var hasRevealSteps = display?.steps.some(function(step){ return step.kind !== 'view' || inlinePanelStep(step); });
    if (position.homePoint || position.artifactAnchor) {
      // An already open, verified calendar can still require a different month.
      var open = display && readArtifactDisplays(display);
      var wanted = new Set(open && (found.el || open.calendarMonth) ? open.containers : []);
      if (blockingCommentModal(found.el || null, wanted)) { post(null, 'blockedByOverlay'); return; }
    }
    if (platformAnchor && evidence && (!data.homeOnly || replayPage) && route && steps.length) {
      var pageStep = steps.find(function(step){ return step?.key === 'page'; });
      if (pageStep && (pageStep.value !== evidence.view.pageId || route.page?.sideEffect !== 'display')) {
        post(null, 'missingEntry'); return;
      }
      var priorMotion = replayPage && new WeakSet(document.getAnimations?.());
      if (!await presentDeclaredComment() || signal.aborted || request !== commentFocusRequest) return;
      var presented = activeCommentPage();
      if (priorMotion && commentPageId(presented) === anchor.view.pageId) shortenReplayMotion(presented, 'page', priorMotion);
      projectArtifactAnchors();
      found = findTarget();
    }
    if (platformAnchor && !found.el && !found.reason) {
      var collection = owner?.itemKey && !display && scopeElement(owner.root);
      var loadingRecord = collection && commentViewMatches(evidence, activeCommentPage())
        && (collection.matches('[aria-busy="true"]') || collection.querySelector('[aria-busy="true"],[role="progressbar"],[role="status"]'));
      if (owner?.itemKey && !display && !loadingRecord || legacyFilterScope(position)) {
        homeRequired = !data.homeOnly;
        post(null, 'stateMismatch'); return;
      }
      var displayCanNavigate = display?.steps.some(function(step){ return step.kind === 'view' && !inlinePanelStep(step); });
      var replayFromHome = displayCanNavigate && evidence.sourceRevision === artifactSourceRevision
        && (homeView?.pageId || homeView?.landmark) && !displayViewMatches(display.view) && display.steps[0].kind === 'view';
      var currentPageId = commentPageId(activeCommentPage());
      var missingNavigation = replayFromHome && homeView.pageId && display.view.pageId && currentPageId
        && currentPageId !== homeView.pageId && currentPageId !== display.view.pageId && !resolveDisplayStep(display.steps[0], null);
      var observedHomeTarget = !display && verifiedHomeAnchors.has(anchorId);
      var declared = declaredInlineSteps(position, evidence);
      var revealOnAnotherView = hasRevealSteps && !displayCanNavigate && !displayViewMatches(display.view)
        || declared.length && !displayViewMatches(evidence.view);
      var homeRow = !display && evidence?.row && homeView && evidence.sourceRevision === artifactSourceRevision;
      var rowHomeView = homeRow && (homeView.landmark ? homeView : commentHomeView);
      // The home snapshot can predate the first route render and lack its landmark.
      // Never open a same-named control or project home coordinates on a conflicting view.
      if (!data.homeOnly && !position.presentation && position.homePoint
        && (missingNavigation || revealOnAnotherView || observedHomeTarget && homeView && !displayViewMatches(homeView)
          || rowHomeView?.landmark && !displayViewMatches(rowHomeView))) {
        homeRequired = true;
        post(null, 'notVisible');
        return;
      }
      // Another page may have unmounted the entry. Only replay its recorded
      // navigation in a fresh document whose home and revision both match.
      var fromVerifiedHome = replayFromHome && displayViewMatches(homeView);
      var restoreDisplay = !data.homeOnly || fromVerifiedHome || hasRevealSteps && displayViewMatches(display.view) || declared.length > 0;
      var displayResult = restoreDisplay ? await restoreArtifactDisplay(position, signal, declared) : { status:'pending' };
      var unscoped = !display && !evidence.row && !evidence.scope && !owner && !evidence.objectView
        && !evidence.view.choices && !route && !declared.length && evidence.sourceRevision === artifactSourceRevision;
      var startedAt = Date.now(), targetDeadline = startedAt + commentRenderWait;
      var checkPanel = !data.homeOnly && evidence?.scope && !evidence.display;
      var checkRow = (evidence?.row || evidence?.target.tag === 'tr') && (!data.homeOnly || homeRow || data.staged);
      while (!signal.aborted && request === commentFocusRequest) {
        found = findTarget();
        if (found.el || found.reason || displayResult.status === 'blocked') break;
        // A lazy home route may finish mounting after the replay frame loads.
        if (!restoreDisplay && (hasRevealSteps && displayViewMatches(display.view)
          || replayFromHome && displayViewMatches(homeView))) {
          restoreDisplay = true;
          displayResult = await restoreArtifactDisplay(position, signal);
          continue;
        }
        // A legacy pane may mount after focus starts. Resolve it before
        // looking for a row or pager in the currently visible pane.
        if (checkPanel) {
          var recoveredView = recoverPanelView(evidence);
          if (recoveredView !== undefined) {
            if (!recoveredView || !await restoreCommentTab(recoveredView, signal)) break;
            checkPanel = false;
            artifactProjectionDirty = true;
            continue;
          }
        }
        if (checkRow) {
          var restored = evidence.row?.expanded ? await restoreRowExpansion(evidence, signal)
            : await restoreTableDependency(evidence, signal, null, function(){ return !!findTarget().el; });
          if (restored === false) break;
          if (restored) { checkRow = false; continue; }
        }
        if (!(position.homePoint || position.artifactAnchor) || Date.now() >= targetDeadline) break;
        // Loading may finish between probes. Keep the full budget for
        // pending dependencies, but stop polling an idle, complete view.
        if (unscoped && Date.now() - startedAt >= 650 && document.readyState === 'complete'
          && !document.querySelector('[aria-busy="true"],[role="progressbar"]')) break;
        await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
        if (!signal.aborted && !artifactProjectionDirty && evidence && findArtifactAnchor(evidence, activeCommentPage())) {
          artifactProjectionDirty = true;
        }
      }
      if (signal.aborted || request !== commentFocusRequest) return;
      if (!found.el) { post(null, found.reason || displayResult.reason || 'notVisible'); return; }
    }
    if (!found.el && !anchorId) {
      var detail = await restoreLegacyDetail(position, signal);
      if (detail) {
        if (signal.aborted || request !== commentFocusRequest) return;
        found = findTarget();
        if (found.el) rememberDisplayPath(readDisplayView(), detail.steps);
      }
    }
    if (!found.el && position.noticePresentation && !position.containerId && !position.noticePresentation.placement?.containerKey) {
      if (data.staged && position.homePoint?.view && !displayViewMatches(position.homePoint.view)) {
        var noticeDeadline = Date.now() + 450;
        while (!signal.aborted && Date.now() < noticeDeadline && !displayViewMatches(position.homePoint.view)) await nextGeometrySample();
        if (signal.aborted || request !== commentFocusRequest) return;
      }
      if (await echoNotice(false)) return;
    }
    if (data.homeOnly && !found.el) { post(null, found.reason || 'notVisible'); return; }
    var requestedPresentation = false;
    if (found.reason && (!position.presentation || commentViewMatches(position.reference, activeCommentPage()))) {
      post(null, found.reason);
      return;
    }
    if (!found.el && await echoNotice(false)) return;
    // A leaving overlay can still be visible after its component state closes it.
    if (!platformAnchor && (!commentElementRendered(found.el) || (route && steps.length))) {
      var nativeContainer = declaredNodes('data-comment-container', position.containerId);
      var layer = nativeContainer.length === 1 && nativeContainer[0];
      if (!await clearBlockingDisplayModal(found.el || layer || null, new Set(layer ? [layer] : []), signal)) {
        post(null, 'blockedByOverlay');
        return;
      }
      if (route || typeof reveal === 'function') {
        requestedPresentation = true;
        if (!await presentDeclaredComment()) return;
      } else if (layer && found.el && layer.matches('dialog:not([open])')) {
        requestedPresentation = true;
        revealDeclaredDomView(found.el);
        layer.showModal();
        rememberDeclaredOpening({ id:position.containerId });
      } else if (layer && found.el && layer.matches('[popover]:not(:popover-open)')) {
        requestedPresentation = true;
        revealDeclaredDomView(found.el);
        layer.showPopover();
        rememberDeclaredOpening({ id:position.containerId });
      } else if (layer && found.el && layer.matches('details:not([open])')) {
        requestedPresentation = true;
        revealDeclaredDomView(found.el);
        layer.open = true;
        rememberDeclaredOpening({ id:position.containerId });
      } else if (revealDeclaredDomView(found.el)) {
        requestedPresentation = true;
      } else {
        if (!found.el && await echoNotice(true)) return;
        post(null, found.reason || 'missingEntry');
        return;
      }
      if (signal.aborted || request !== commentFocusRequest) return;
      projectStablePreviewCommentMarkers(document);
      found = findTarget();
      if (found.reason) { post(null, found.reason); return; }
      if (!found.el && await echoNotice(true)) return;
    }
    while (requestedPresentation && !signal.aborted && !commentElementRendered(found.el)) {
      await new Promise(function(resolve){ window.requestAnimationFrame(resolve); });
      if (request !== commentFocusRequest) return;
      found = findTarget();
      if (found.reason) { post(null, found.reason); return; }
    }
    var element = found.el;
    if (!commentElementRendered(element)) { post(null, 'notVisible'); return; }
    var chain = declaredContainerChain(element);
    var expectedOverlay = position.presentation?.expectedOverlay;
    if (expectedOverlay && !chain.some(function(entry){ return entry.id === expectedOverlay; })) {
      post(null, 'missingEntry');
      return;
    }
    var artifactDisplay = (scopedEvidence(position) || artifactAnchors.get(anchorId))?.display;
    var displayContainers = artifactDisplay ? readArtifactDisplays(artifactDisplay)?.containers || [] : [];
    if (!await clearBlockingDisplayModal(element, new Set(chain.map(function(entry){ return entry.element; }).concat(displayContainers)), signal)) {
      post(null, 'blockedByOverlay'); return;
    }
    // A staged frame is still masked. On subsequent focuses, jump directly
    // to the next target and retain the same three-frame hit verification.
    await revealCommentAnchor(element, request, position, data.staged || data.homeOnly || !!completedCommentFocusId);
    if (signal.aborted) return;
    element = await waitForCommentGeometry(element, findTarget, position, request, Date.now() + commentRenderWait);
    var verified = findTarget();
    if (signal.aborted || !element || verified.el !== element || !mediaReady(element)) { post(null, verified.reason || 'notVisible'); return; }
    // The table resolver already verified the row and column. Recheck the
    // selected category without requiring unrelated menus to match.
    if (rowTab && (!displayViewMatches(anchor.display.view) || displayNode(element).identity !== position.replay.target.identity)) {
      post(null, 'stateMismatch'); return;
    }
    chain = declaredContainerChain(element);
    if (expectedOverlay && !chain.some(function(entry){ return entry.id === expectedOverlay; })) {
      post(null, 'missingEntry'); return;
    }
    currentDeclaredContainers = chain.map(function(entry){
      return currentDeclaredContainers.find(function(current){ return current.id === entry.id && current.element === entry.element; }) || entry;
    });
    var point = declaredViewportPoint(element, markerPreferredPoint(element, position), null, false, position);
    var payload = point && targetFrom(element, true, null, null, activeCommentPage(), position);
    if (payload && element.localName === 'img' && artifactDisplay && owningDisplayPopup(element)
      && element.complete && element.naturalWidth && popupImageRevision(element)) {
      if (!evidence.imageRevision) recoveredPopupImages.set(evidence, popupImageRevision(element));
      lastFocusedImages.set(element, {
        evidence:evidence, trigger:JSON.stringify(artifactDisplay.steps.at(-1).trigger), source:element.getAttribute('src')
      });
    }
    if (payload) Object.assign(payload.position, { contentPoint:commentContentPointFromClick(element, point) });
    if (payload && destinationPage && !anchorId && verifiedLegacyMedia(position, data.selector, destinationPage) === element) {
      var repair = verifiedArtifactAnchor(element, { ...position.reference, fingerprint:commentFingerprint(element) }, null, {});
      if (repair) {
        payload.position.anchorId = repair.id;
        payload.position.artifactAnchor = repair.evidence;
      }
    }
    if (payload && unresolved && !unresolved.reason && !position.presentation) {
      var recovered = verifiedArtifactAnchor(element, position.reference, unresolved.display, {});
      if (recovered?.evidence.target.childTags) {
        payload.position.anchorId = recovered.id;
        payload.position.artifactAnchor = recovered.evidence;
      }
    }
    if (payload) payload.hoverPoint = point;
    if (payload) followCommentDisplay(data.commentId, element, position);
    post(payload, payload ? undefined : 'notVisible');
  }
  // The bridge can receive focus before deferred and module scripts have run.
  // Start replay and sample the home view only after the document is ready.
  var initialRender = document.readyState === 'loading'
    ? new Promise(function(resolve){ document.addEventListener('DOMContentLoaded', resolve, { once:true }); })
    : null;
  var replayDialog;
  function tableDialog(position){
    var anchor = position?.artifactAnchor, display = anchor?.display;
    var step = display?.steps.length === 1 && display.steps[0];
    return /^auto_[0-9a-f]{16}$/.test(position?.anchorId) && anchor?.sourceRevision === artifactSourceRevision
      && position.replay?.sourceRevision === artifactSourceRevision
      && step?.kind === 'dialog' && step.table?.sourceRevision === artifactSourceRevision
      && step.table.row?.key && displayViewMatches(display.view);
  }
  function retainedDialogId(data){
    var entry = replayDialog;
    if (replayTakenOver || !entry || entry.popup !== focusedCommentDisplay?.popup
      || displayOpenings.get(entry.popup) !== entry.opening || !displayPopupVisible(entry.popup)
      || entry.anchorId === data.position?.anchorId || !tableDialog(data.position)
      || blockingCommentModal(entry.popup, new Set([entry.popup]))) return;
    return entry.anchorId;
  }
  async function focusSavedComment(data){
    if (typeof data.requestId !== 'string' || data.requestId === latestCommentFocusId) return;
    stopCommentFocus();
    latestCommentFocusId = data.requestId;
    var request = commentFocusRequest;
    if (initialRender) {
      await initialRender;
      initialRender = null;
      if (request !== commentFocusRequest) return;
    }
    if (!commentHomeView) rememberCommentHome(readDisplayView(), false);
    clearCommentReveal();
    var controller = new AbortController();
    declaredFocus = controller;
    rememberSavedArtifactAnchor(data.position, true);
    var picked = livePick(data);
    // Passive projection never scrolls. An explicit focus may reveal a
    // clipped pick, then must check the node again after scroll handlers run.
    if (picked) {
      var bounds = commentViewportBounds(picked.element, picked.element.getBoundingClientRect());
      if (bounds.left >= bounds.right || bounds.top >= bounds.bottom) {
        await revealCommentAnchor(picked.element, request, data.position, true);
        await nextGeometrySample();
        if (controller.signal.aborted || request !== commentFocusRequest) return;
        picked = livePick(data);
      }
    }
    var live = picked && livePickPayload(data, picked);
    if (live) {
      completedCommentFocusId = data.requestId;
      followCommentDisplay(data.commentId, picked.element, data.position);
      window.parent.postMessage({ ...live, type:'od:comment-focus-result', requestId:data.requestId,
        pageId:commentPageId(activeCommentPage()), hidden:false, outcome:'located',
        origins:readCommentContentOrigins(live.position.contentPoint?.containerSelector) }, '*');
      schedulePostTargets(true);
      return;
    }
    // A retained frame may have rerendered while hidden. Recheck it without
    // opening or dismissing anything. A miss goes back to normal replay.
    if (data.mountedOnly) {
      var position = data.position;
      var lookup = function(){
        var found = declaredCommentTarget(position);
        var display = position.artifactAnchor.display;
        var layers = display && readArtifactDisplays(display)?.containers;
        return found.el && blockingCommentModal(found.el, new Set(layers)) ? { reason:'blockedByOverlay' } : found;
      };
      var candidate = position?.anchorId && position.artifactAnchor && position.artifactAnchor.sourceRevision === artifactSourceRevision && lookup();
      var element = candidate?.el;
      if (element) {
        await revealCommentAnchor(element, request, position, true);
        element = await waitForCommentGeometry(element, lookup, position, request, Date.now() + 350);
      }
      if (controller.signal.aborted || request !== commentFocusRequest) return;
      var page = activeCommentPage();
      // A wrapper can lose its aggregate text match while its recorded
      // descendant hit is still verified by the live pin observer.
      var inherited = candidate && !candidate.el && !candidate.reason && position.replay?.hit;
      var match = (inherited || element && lookup().el === element) && liveMarkedPayload(data, page);
      if (match?.locationKind !== 'exact') match = null;
      if (match) followCommentDisplay(data.commentId, element, position);
      else if (!element && position.replay) {
        var plan = position.replay;
        var observed = displayTarget(plan, position);
        match = observed && displayHit(data, observed);
        if (!match && observed && nestedPreview && !data.staged && plan.kind === 'point' && !plan.steps.length
          && plan.sourceRevision === artifactSourceRevision && displayPositionMatches(data, observed)) {
          var box = displayBox(observed);
          var point = projectCommentElementPoint(box, plan.offset);
          var clip = commentViewportBounds(observed, box);
          if (point && (point.x < clip.left || point.x >= clip.right || point.y < clip.top || point.y >= clip.bottom)) {
            await revealCommentAnchor(observed, request, { width:1, height:1, mx:plan.offset.x, my:plan.offset.y }, true);
            await nextGeometrySample();
            if (controller.signal.aborted || request !== commentFocusRequest) return;
            match = displayTarget(plan, position) === observed && displayHit(data, observed);
          }
        }
        if (match) followObservedTarget(data, observed);
      }
      completedCommentFocusId = data.requestId;
      // The host may have switched documents since the previous projection.
      if (match && shareReview && data.staged) {
        lastShareCommentPoints = undefined;
        postShareCommentPoints();
      }
      window.parent.postMessage(Object.assign({}, match, { type:'od:comment-focus-result', requestId:data.requestId,
        pageId:commentPageId(page), locationKind:match ? 'exact' : 'text', hidden:!match,
        origins:match && readCommentContentOrigins(match.position.contentPoint?.containerSelector) }), '*');
      schedulePostTargets(true);
      return;
    }
    var displaySteps = data.position?.replay?.steps.length || artifactAnchors.get(data.position?.anchorId)?.display?.steps.length
      || data.position?.reference?.unresolved?.display?.steps.length || 0;
    var timeout = window.setTimeout(function(){ controller.abort(); }, data.position?.homePoint
      ? 5400 + 2400 * displaySteps : 2600 + 1800 * displaySteps);
    try {
      var unblocked = await releaseArtifactDisplays(data.position?.anchorId, controller.signal);
      if (controller.signal.aborted || request !== commentFocusRequest) return;
      var containerId = data.position?.containerId;
      if (typeof containerId === 'string' && containerId.startsWith('native:')) {
        var native = declaredNodes('id', containerId.slice(7));
        if (native.length === 1) nativeCommentContainer(native[0]);
      }
      await settleDeclaredOpening(controller.signal);
      var released = unblocked !== false && await dismissDeclaredContainers(data.position, controller.signal);
      if (request === commentFocusRequest) await focusDeclaredComment(data, request, controller.signal, released);
    } finally {
      window.clearTimeout(timeout);
      if (request === commentFocusRequest && controller.signal.aborted) releaseCommentTicker();
      if (controller.signal.aborted && watchedTargetsOnly) schedulePostTargets(true);
    }
  }
  function pickedCommentMarker(target, selector){
    var marked = target?.closest?.(selector);
    var anchor = marked?.getAttribute('data-comment-anchor');
    if (anchor && marked !== target && (artifactAnchors.has(anchor) || transientCommentMarkers.get(marked) === anchor)
      && meaningfulDomFallbackTarget(target.closest('svg') || target)) return null;
    return marked;
  }
  function targetFrom(el, allowDomFallback, clickedEl, clickPoint, page, requestedPosition){
    var notice = clickPoint && commentEnabled && !inspectEnabled && el.closest(transientNotice);
    if (notice) el = notice;
    if (clickPoint && commentEnabled && !inspectEnabled && !notice) {
      // A framework can reuse the marked node before the mutation observer's next frame.
      if (artifactAnchors.size && el.closest('[data-comment-anchor]')) projectArtifactAnchors();
      var marked = pickedCommentMarker(clickedEl, '[data-comment-anchor], [data-comment-project-anchor]');
      if (marked && declaredNodes('data-comment-anchor', marked.getAttribute('data-comment-anchor')).length === 1) el = marked;
    }
    if (notice && !declaredMarkerKey.test(el.getAttribute('data-comment-anchor') || '')) {
      el.setAttribute('data-comment-anchor', 'notice-' + (crypto.randomUUID?.() || Date.now() + '-' + Math.random().toString(36).slice(2)));
    }
    if (page === undefined) page = activeCommentPage();
    var owningPage = el.closest(commentPageSelector);
    if (owningPage && owningPage !== page) return null;
    var id = el.getAttribute('data-od-id') || el.getAttribute('data-screen-label');
    var selector = annotatedSelectorFor(el);
    var anchorId = el.getAttribute('data-comment-anchor');
    var artifactAnchor = draftArtifactAnchor?.id === anchorId && draftArtifactAnchor.element === el
      ? draftArtifactAnchor.evidence : artifactAnchors.get(anchorId);
    var semantics = commentSemantics(el);
    var marker = allowDomFallback && (!/^auto_[0-9a-f]{16}$/.test(anchorId || '') || !!artifactAnchor)
      && transientCommentMarkers.get(el) !== anchorId
      && declaredNodes('data-comment-anchor', anchorId).length === 1
      && (!semantics || semanticAnchorIdForProjection(semantics) === anchorId);
    var container = el.closest('[data-comment-container]')
      || (!notice && clickPoint && commentEnabled && !inspectEnabled ? nativeCommentContainer(el.closest('dialog, details, [popover]')) : null);
    var containerId = container && container.getAttribute('data-comment-container');
    if (container && declaredNodes('data-comment-container', containerId).length !== 1) marker = false;
    if (!marker && allowDomFallback && id && generatedRootAnnotation(el, id)) return null;
    if (marker) {
      id = artifactAnchor ? id || 'dom:' + domSelectorFor(el) : 'marker:' + anchorId;
      selector = '[data-comment-anchor="' + anchorId + '"]';
    }
    if (!id && allowDomFallback && (notice || meaningfulDomFallbackTarget(el))) {
      selector = domSelectorFor(el);
      if (selector) id = 'dom:' + selector;
    }
    if (!id || !selector) return null;
    var rect = el.getBoundingClientRect();
    var tag = el.tagName ? el.tagName.toLowerCase() : 'element';
    var cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0,2).join('.') : '';
    var hint = document.createElement('span');
    for (var attr of ['class','role','type','aria-label','aria-modal','placeholder','alt','title']) {
      if (el.hasAttribute(attr)) hint.setAttribute(attr, el.getAttribute(attr));
    }
    var html = '<' + el.localName + hint.outerHTML.slice(5, -7);
    var position = { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
    if (!elementVisibleForComment(el, position)) return null;
    var scoped = scopedEvidence(requestedPosition);
    if (scoped) {
      position.anchorId = requestedPosition.anchorId;
      position.artifactAnchor = scoped;
    } else if (marker) {
      if (requestedPosition?.anchorId && projectedArtifactAnchors.get(requestedPosition.anchorId) === el) {
        anchorId = requestedPosition.anchorId;
        artifactAnchor = artifactAnchors.get(anchorId);
      }
      position.anchorId = anchorId;
      if (semantics) position.semantics = semantics;
      if (artifactAnchor && !clickPoint) position.artifactAnchor = artifactAnchor;
    }
    if (clickPoint && commentEnabled && !inspectEnabled) {
      rememberDisplayGesture();
      if (!commentHomeView) rememberCommentHome(readDisplayView(), true);
      position.homePoint = captureCommentHomePoint(clickPoint);
      position.reference = captureCommentReference(el, clickPoint, page);
      var adapter = window.odCommentPresentation;
      var presentation;
      if (typeof adapter?.describe === 'function') {
        try { presentation = adapter.describe({ anchorId:marker ? anchorId : undefined, containerId:containerId || undefined, element:el }); }
        catch (_) {}
      }
      if (presentation && typeof presentation === 'object') position.presentation = presentation;
      // Projection identifies the element, not the route taken to it. Each
      // new comment must verify its own view, opening steps and row evidence.
      if (marker ? artifactAnchor : !notice && (!anchorId || transientCommentMarkers.get(el) === anchorId)) {
        var automatic = captureArtifactAnchor(el, position.reference, marker && anchorId);
        if (automatic) {
          position.anchorId = automatic.id;
          position.artifactAnchor = automatic.evidence;
          selector = '[data-comment-anchor="' + automatic.id + '"]';
        } else if (marker) {
          delete position.anchorId;
          selector = domSelectorFor(el);
        }
      }
      if (!marker && !el.hasAttribute('data-comment-anchor')) {
        var transient = 'session-' + (crypto.randomUUID?.() || Date.now());
        transientCommentMarkers.set(el, transient);
        el.setAttribute('data-comment-anchor', transient);
      }
    }
    if (marker || position.reference) {
      if (containerId && declaredNodes('data-comment-container', containerId).length === 1) {
        position.containerId = containerId;
        var containerPath = declaredContainerChain(el).map(function(entry){ return entry.id; }).reverse();
        if (containerPath.length > 1) position.containerPath = containerPath;
      }
    }
    if (page) position.pageId = commentPageId(page);
    if (notice) {
      var presentation = captureNoticePresentation(notice);
      if (presentation) position.noticePresentation = presentation;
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
      payload.hoverPoint = { x: Math.round(clickPoint.x), y: Math.round(clickPoint.y) };
      var point = commentContentPointFromClick(clickedEl || el, clickPoint);
      position.contentPoint = Object.assign(point, { viewportWidth:window.innerWidth, viewportHeight:window.innerHeight });
    }
    if (clickedEl && clickedEl !== el) {
      var clickedTag = clickedEl.tagName ? clickedEl.tagName.toLowerCase() : 'element';
      var clickedCls = typeof clickedEl.className === 'string' && clickedEl.className.trim() ? '.' + clickedEl.className.trim().split(/\\s+/).slice(0,2).join('.') : '';
      payload.clickedDescendant = {
        label: clickedTag + clickedCls,
        text: commentTargetText(clickedEl).slice(0, 80)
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
      var item = targetFrom(nodes[i], includeDomFallback, null, null, page);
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
  function findDraftTarget(elementId, selector, page){
    function find(query){
      var matches = Array.from(document.querySelectorAll(query));
      if (!page) return matches.length === 1 ? matches[0] : null;
      var scoped = matches.filter(function(item){ return item.closest(commentPageSelector) === page; });
      if (!scoped.length) scoped = matches.filter(function(item){ return !item.closest(commentPageSelector); });
      return scoped.length === 1 ? scoped[0] : null;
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
  var activeSavedCommentId = null;
  // Keep observing the DOM during replay, but publish one consistent snapshot
  // after focus completes or is cancelled, not each intermediate page or transform.
  var projectionPaused = false;
  function deferCommentSnapshot(){
    return projectionPaused || watchedTargetsOnly && !inspectEnabled && mode === 'picker'
      && declaredFocus && !declaredFocus.signal.aborted && latestCommentFocusId !== completedCommentFocusId;
  }
  function postActiveCommentTarget(){
    if (!active() || !activeCommentElementId || deferCommentSnapshot()) return;
    var saved = watchedCommentsById.get(activeSavedCommentId);
    var page = activeCommentPage();
    var payload = activeSavedCommentId ? liveMarkedPayload(saved, page)
      : targetFromDraft(activeCommentElementId, activeCommentSelector, page);
    if (payload) window.parent.postMessage(Object.assign({}, payload, { type:'od:comment-active-target-update' }), '*');
  }
  function targetFromDraft(id, selector, page){
    var element = findDraftTarget(id, selector, page);
    return element && targetFrom(element, commentEnabled && !inspectEnabled, null, null, page);
  }
  function markerPreferredPoint(element, position){
    if (!(position?.width > 0 && position?.height > 0)) return null;
    return projectCommentElementPoint(element.getBoundingClientRect(), { x:position.mx / position.width, y:position.my / position.height });
  }
  function isCoordinatePin(comment){
    return comment.elementId?.startsWith('pin-') && comment.position?.contentPoint
      && !comment.position.anchorId && !comment.position.reference;
  }
  // Share-created points have no DOM selector. Both projection paths must
  // return the same synthetic selector for the host's target validation.
  function coordinatePinSelector(comment){
    return comment.selector || (/^pin-[0-9a-f-]{36}$/.test(comment.elementId)
      ? '[data-od-pin="' + comment.elementId + '"]' : '');
  }
  var pinRegions = new Map();
  var pinRegionSelector = 'section,article,div[role="region"],div[id],div[data-comment-key],div[aria-label],'
    + recordAttributes.map(function(name){ return 'div[' + name + ']'; }).join(',');
  function pinRegionTitle(node){
    var titles = Array.from(node.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')).filter(function(title){
      return title.closest(pinRegionSelector) === node && commentElementRendered(title);
    });
    if (owningDisplayPopup(node)) return;
    var keys = recordKeys(node);
    // A form can switch modes and headings without changing its outer margin.
    var form = marginForm(node);
    var heading = titles.length === 1 && commentTargetContent(titles[0]);
    if (!form && !keys.length && heading && heading.length <= 160) return heading;
    var key = scopeIdentity(node)?.key;
    if (form) key = [key, 'form', form.id];
    if (key || keys.length && recordKey(node)) {
      return 'key:' + automaticAnchorId(JSON.stringify([keys, key])).slice(5);
    }
  }
  function pinRegionElement(region, page){
    if (!region) return null;
    var matches = Array.from((page || document).querySelectorAll(pinRegionSelector)).filter(function(node){
      return node.localName === region.tag && commentElementRendered(node) && pinRegionTitle(node) === region.heading;
    });
    return matches.length === 1 ? matches[0] : null;
  }
  function capturePinRegion(node, point, page){
    var heading = node && pinRegionTitle(node);
    if (!heading) return;
    var rect = node.getBoundingClientRect();
    var region = { tag:node.localName, heading:heading, x:(point.x - rect.left) / rect.width, y:(point.y - rect.top) / rect.height };
    if (projectCommentElementPoint(rect, region) && pinRegionElement(region, page) === node) return region;
  }
  function legacyPinRegion(comment, page, content){
    var saved = comment.position.pagePoint;
    if (!page || !saved || content.containerSelector || !content.documentPoint) return;
    var point = projectCommentContentPoint(content);
    var geometry = pageContentGeometry(page);
    // Only reconstruct an old blank pin when both independent coordinate systems agree.
    if (!point || Math.abs(geometry.x + geometry.width * saved.x - point.x) > 1
      || Math.abs(geometry.y + geometry.height * saved.y - point.y) > 1) return;
    var regions = Array.from(page.querySelectorAll(pinRegionSelector)).filter(function(node){
      var rect = node.getBoundingClientRect();
      return rect.left <= point.x && rect.right >= point.x && rect.top <= point.y && rect.bottom >= point.y
        && commentElementRendered(node) && pinRegionTitle(node);
    });
    if (regions.length === 1) return capturePinRegion(regions[0], point, page);
  }
  function verifiedFrameBackground(position, point){
    var home = position.homePoint, content = position.contentPoint;
    // A free pin can refer to the document margin itself. Require the saved
    // document coordinates to agree and the actual hit to still be blank.
    if (!nestedPreview || !home?.view?.landmark || content.containerSelector
      || content.viewportWidth !== window.innerWidth || content.viewportHeight !== window.innerHeight
      || content.x !== home.x || content.y !== home.y
      || content.documentPoint?.x !== home.x || content.documentPoint?.y !== home.y) return false;
    var hit = displayHitNode(point);
    return hit === document.body || hit === document.documentElement;
  }
  function coordinatePinPayload(comment, page, reveal){
    var view = comment.position.homePoint?.view;
    if ((comment.position.pageId || null) !== commentPageId(page) || activeCommentModal()
      || (view ? !displayViewMatches(view) : !nestedPreview)) return null;
    var content = comment.position.contentPoint;
    var region = content.region || pinRegions.get(comment.elementId);
    if (!region && !content.unverified) {
      region = legacyPinRegion(comment, page, content);
      if (region) pinRegions.set(comment.elementId, region);
    }
    if (region) {
      var element = pinRegionElement(region, page);
      var projected = element && projectCommentElementPoint(element.getBoundingClientRect(), region);
      if (!projected) return null;
      content = { ...commentContentPointFromClick(element, projected), region:region };
    }
    // A reference pin near the edge may no longer fit a narrower iframe.
    // Scale only the unreachable axis, after verifying the child's saved view.
    if (nestedPreview && view?.landmark && content.unverified && !region && !content.containerSelector) {
      var root = document.scrollingElement;
      if (content.x >= root?.scrollWidth && content.x < content.viewportWidth) {
        content = { ...content, x:content.x * window.innerWidth / content.viewportWidth };
      }
      if (content.y >= root?.scrollHeight && content.y < content.viewportHeight) {
        content = { ...content, y:content.y * window.innerHeight / content.viewportHeight };
      }
    }
    var scroller = queryCommentElement(content.containerSelector);
    if (content.containerSelector && (!scroller || !scroller.clientWidth || !scroller.clientHeight)) return null;
    if (scroller && reveal) {
      var left = scroller.scrollLeft, top = scroller.scrollTop;
      if (content.x < left || content.x >= left + scroller.clientWidth) left = content.x - scroller.clientWidth / 2;
      if (content.y < top || content.y >= top + scroller.clientHeight) top = content.y - scroller.clientHeight / 2;
      if (left !== scroller.scrollLeft || top !== scroller.scrollTop) scroller.scrollTo({ left:left, top:top, behavior:'instant' });
    }
    var point = projectCommentContentPoint(content);
    if (!point) return null;
    var pin = referencePayload(comment, page, point);
    pin.selector = coordinatePinSelector(comment);
    pin.locationKind = content.unverified && !verifiedFrameBackground(comment.position, point) ? 'reference' : 'exact';
    pin.position.contentPoint = content;
    return pin;
  }
  function nestedPageMismatch(comment){
    var landmark = nestedPreview && comment.position?.homePoint?.view?.landmark;
    return landmark && landmark !== displayLandmark();
  }
  function liveMarkedPayload(comment, page){
    if (!comment?.position || comment.position.replayIncomplete || nestedPageMismatch(comment) || !replayChoicesMatch(comment.position.replay)) return null;
    var live = livePickPayload(comment);
    if (live) return live;
    if (comment.position.replay?.captionHash) return displayHit(comment);
    var observed = focusedCommentDisplay?.observed;
    if (observed && focusedCommentDisplay.id === (comment.commentId || comment.id) && comment.position.replay) {
      var plan = comment.position.replay;
      if (!observed.isConnected) {
        var replacement = displayTarget(plan, comment.position);
        return replacement && (verifiedFormGaps.has(focusedCommentDisplay.id) || metricTarget(replacement, plan.target.identity)
          || inlineRegionTarget(plan, comment.position) === replacement)
          ? displayHit(comment, replacement) : null;
      }
      var region = inlineRegionTarget(plan, comment.position);
      if (region !== undefined) return region === observed ? displayHit(comment, observed) : null;
      var verified = plan.sourceRevision !== artifactSourceRevision || pointRegion(plan, comment.position)
        ? displayTarget(plan, comment.position) === observed
        : displayNode(observed).identity === plan.target.identity || liveLayoutTarget(comment.position) === observed
          || metricTarget(observed, plan.target.identity) && displayTarget(plan, comment.position) === observed;
      return verified ? displayHit(comment, observed) : null;
    }
    var commentId = comment.commentId || comment.id;
    if (comment.position.replay && !comment.position.anchorId && (!focusedTicker || focusedTicker.id !== commentId)) return displayHit(comment);
    var activeReference = activeReferenceComment && activeReferenceComment.id === (comment.id || comment.commentId);
    if (activeReference && activeReferenceComment.home && displayViewMatches(activeReferenceComment.view)) {
      return homeCommentTarget(activeReferenceComment.data, page);
    }
    if (isCoordinatePin(comment)) return coordinatePinPayload(comment, page);
    var historical = historicalNoticeTarget(comment, page);
    if (historical) return historical;
    if (unownedMenuOption(comment)) return null;
    if (!comment.position.artifactAnchor?.owner) {
      var historicalBinding = savedCommentOwner(comment.position);
      if (historicalBinding === false || historicalBinding && readOwner(historicalBinding).status !== 'verified') return null;
    }
    var marker = comment.position.anchorId ? declaredCommentTarget(comment.position) : {
      el:legacyTextField(comment, page, recoverTextareaChoice(comment, page))?.el || referenceTarget(comment.position, page, comment.selector, commentId)
    };
    if (!marker.el && !marker.reason && comment.position.anchorId) {
      if (comment.position.replay && verifiedFormGaps.has(commentId)) return displayHit(comment);
      var background = inheritedLayoutPoint(comment);
      if (background) return background;
    }
    if (!mediaReady(marker.el)) return null;
    var point = marker.el && declaredViewportPoint(marker.el, markerPreferredPoint(marker.el, comment.position), null, true, comment.position);
    var payload = point && targetFrom(marker.el, true, null, null, page, comment.position);
    if (!payload) return activeReference ? referenceCommentTarget(activeReferenceComment.data, page) : null;
    var anchorId = comment.position.anchorId;
    var evidence = scopedEvidence(comment.position) || artifactAnchors.get(anchorId);
    var homeView = comment.position.homePoint?.view;
    if (evidence && !evidence.display && !evidence.row && homeView && !verifiedHomeAnchors.has(anchorId)
      && displayViewMatches(homeView)) verifiedHomeAnchors.add(anchorId);
    payload.locationKind = 'exact';
    payload.elementId = comment.elementId || payload.elementId;
    payload.position.contentPoint = commentContentPointFromClick(marker.el, point);
    payload.hoverPoint = point;
    return payload;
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
  var watchedTargetsOnly = false;
  var activeReferenceComment = null;
  var watchedCommentsById = new Map();
  var sizedCommentTargets = new Set();
  var commentResizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(function(){
    if (!commentEnabled) return;
    schedulePostTargets(true);
    schedulePostActiveCommentTarget();
  }) : null;
  var resizeTargetsDirty = false;
  function syncCommentResizeTargets(){
    if (!commentResizeObserver) return;
    if (deferCommentSnapshot()) { resizeTargetsDirty = true; return; }
    resizeTargetsDirty = false;
    var next = new Set();
    for (var comment of commentEnabled ? watchedComments || [] : []) {
      var target = livePicks.get(comment.id)?.element.deref()
        || comment.position?.anchorId && declaredCommentTarget(comment.position).el;
      if (isCoordinatePin(comment)) target = pinRegionElement(comment.position.contentPoint.region || pinRegions.get(comment.elementId), activeCommentPage());
      if (target) next.add(target);
    }
    for (var target of sizedCommentTargets) if (!next.has(target)) commentResizeObserver.unobserve(target);
    for (var target of next) if (!sizedCommentTargets.has(target)) commentResizeObserver.observe(target);
    sizedCommentTargets = next;
  }
  var draftContentContainer = '';
  var pinContentContainers = new Set();
  var pendingPinLayerUpdate = null;
  var hiddenPinIds = new Set();
  var lastCommentVisibility;
  var lastCommentOrigins;
  var pinSession = String(Date.now()) + ':' + Math.random();
  var projectedPins = [];
  var projectionRequest;
  var projectionFrame;
  var lastProjectedPins;
  function commentPinLayout(marker, page){
    if (marker.nestedPin) return window.__odNestedCommentPinPoint?.(marker) ?? null;
    if (marker.draft) return projectCommentContentPoint(marker.point);
    var comment = watchedCommentsById.get(marker.id);
    var payload = liveMarkedPayload(comment, page);
    var point = payload?.hoverPoint;
    if (!point) return null;
    var container;
    try { container = document.elementFromPoint(point.x, point.y)?.closest(':modal, :popover-open'); } catch (_) {}
    if (!container) return point;
    var origin = commentContentOrigin(commentStatePath(container), container);
    return origin?.pinLayer ? {
      x:(point.x - origin.x) / origin.scaleX, y:(point.y - origin.y) / origin.scaleY, container:container, origin:origin
    } : null;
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
    ownsHost:function(){ return false; },
    position:schedulePinProjection
  } : (${COMMENT_PIN_LAYER_FACTORY})(function(marker){
    return commentPinLayout(marker, activeCommentPage());
  }, function(action, id, point, viewportPoint){
    var message = { type:'od:comment-pin-action', pinSession:pinSession, action:action, id:id, point:point };
    if (viewportPoint) message.viewportPoint = viewportPoint;
    window.parent.postMessage(message, '*');
  });
  function updateCommentPins(data){
    var markers = Array.isArray(data.markers) ? data.markers : [];
    var nextContainers = new Set();
    for (var marker of markers) if (marker.point?.containerSelector) nextContainers.add(marker.point.containerSelector);
    pinLayer.update(window.__odRouteNestedCommentPins?.(markers) ?? markers, data.scale, data.projectionRequest);
    if (nextContainers.size !== pinContentContainers.size
      || Array.from(nextContainers).some(function(selector){ return !pinContentContainers.has(selector); })) {
      pinContentContainers = nextContainers;
      postCommentContentOrigins();
    }
  }
  var lastShareCommentPoints;
  function postShareCommentPoints(){
    if (!shareReview || !watchedComments) return;
    var page = activeCommentPage();
    var points = window.__odNestedSharePoints?.() || [];
    for (var comment of watchedComments) {
      var target = liveMarkedPayload(comment, page);
      if (target) points.push([comment.id, Object.assign({}, target.hoverPoint, { locationKind:target.locationKind })]);
    }
    var payload = JSON.stringify(points);
    if (payload === lastShareCommentPoints) return;
    lastShareCommentPoints = payload;
    window.parent.postMessage({ type:'od:share-comment-points', points:points }, '*');
  }
  function postCommentContentOrigins(){
    if (!commentEnabled || deferCommentSnapshot()) return;
    postShareCommentPoints();
    var origins = readCommentContentOrigins();
    var serialized = JSON.stringify(origins);
    if (serialized === lastCommentOrigins) return;
    lastCommentOrigins = serialized;
    window.parent.postMessage({ type:'od:comment-content-origins', origins:origins, pinSession:pinSession }, '*');
  }
  function readCommentContentOrigins(focusedContainer){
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
    if (focusedContainer) selectors.add(focusedContainer);
    var origins = [];
    selectors.forEach(function(selector){
      var origin = commentContentOrigin(selector);
      if (origin) origins.push(Object.assign({ selector:selector }, origin));
    });
    return origins;
  }
  var commentAnimations = new Set();
  var commentMotionFrame = null;
  function updateCommentMotion(){
    commentMotionFrame = null;
    if (!commentEnabled || projectionPaused) return;
    syncCommentVisibility();
    pinLayer.position();
    postCommentContentOrigins();
    postActiveCommentTarget();
    commentAnimations.forEach(function(animation){
      if (!animation.pending && animation.playState !== 'running') commentAnimations.delete(animation);
    });
    if (commentAnimations.size) commentMotionFrame = window.requestAnimationFrame(updateCommentMotion);
  }
  function trackCommentMotion(event){
    if (event && declaredFocus && latestCommentFocusId !== completedCommentFocusId && !declaredFocus.signal.aborted) {
      for (var entry of artifactOpenedDisplays) {
        if (event.target === entry.popup || event.target === entry.backdrop || event.target === entry.popup.parentElement) {
          settleReplayMotion(entry);
        }
      }
    }
    if (!commentEnabled || deferCommentSnapshot()) return;
    var animations = event ? event.target?.getAnimations?.() : document.getAnimations?.();
    if (!animations?.length) return;
    var page = activeCommentPage();
    var anchors = [activeCommentSelector, draftContentContainer].concat(Array.from(pinContentContainers)).map(queryCommentElement);
    for (var comment of watchedComments || []) {
      var mark = comment.position?.anchorId && declaredCommentTarget(comment.position).el;
      if (mark) anchors.push(mark);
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
  function syncCommentVisibility(publishingTargets, targets){
    if (!commentEnabled || !watchedComments || deferCommentSnapshot()) return;
    var page = activeCommentPage();
    var pageId = commentPageId(page);
    var closedDisplayCommentId;
    if (historicalCommentNotice && historicalCommentNotice.scope !== historicalNoticeScope(page)) {
      closedDisplayCommentId = historicalCommentNotice.id;
      historicalCommentNotice.notice.remove();
      historicalCommentNotice = null;
    }
    var hidden = [];
    for (var comment of watchedComments) {
      var payload = liveMarkedPayload(comment, page);
      if (!payload) hidden.push(comment.id);
      else {
        var plan = comment.position.replay;
        if (document.forms.length && payload.locationKind === 'exact' && payload.hoverPoint && !verifiedFormGaps.has(comment.id)
          && (plan?.target.tag === 'section' || plan?.target.tag === 'article'
            || plan?.kind === 'point' && comment.position.contentPoint?.region)) {
          var hit = displayHitNode(payload.hoverPoint);
          if (plan.kind === 'point' && hit && animatedDecoration(hit)) hit = hit.parentElement;
          var gap = formGapSignature(comment.position, hit);
          if (gap) {
            var current = displayState(null, true);
            if (plan.view === current || plan.kind === 'point' && plan.steps[0]?.before === current) {
              verifiedFormGaps.set(comment.id, gap);
            }
          }
        }
        if (targets) targets.push(Object.assign(payload, { commentId:comment.id }));
      }
    }
    var visibility = JSON.stringify([pageId, hidden]);
    if (focusedCommentDisplay && (!commentViewMatches(focusedCommentDisplay, page)
      || focusedCommentDisplay.popup && !displayPopupVisible(focusedCommentDisplay.popup)
      || focusedCommentDisplay.display && !readArtifactDisplays(focusedCommentDisplay.display))) {
      closedDisplayCommentId = focusedCommentDisplay.id;
      focusedCommentDisplay = null;
    }
    if (closedDisplayCommentId || visibility !== lastCommentVisibility) {
      lastCommentVisibility = visibility;
      var nextHidden = new Set(hidden);
      var revealed = watchedComments.some(function(comment){ return hiddenPinIds.has(comment.id) && !nextHidden.has(comment.id); });
      hiddenPinIds = nextHidden;
      pinLayer.position();
      window.parent.postMessage({ type:'od:comment-visibility', pageId:pageId,
        hiddenCommentIds:hidden.concat(window.__odNestedHiddenCommentIds?.() ?? []), closedDisplayCommentId:closedDisplayCommentId }, '*');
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
  function postTargets(){
    if (!active() || deferCommentSnapshot()) return;
    if (watchedTargetsOnly && artifactProjectionDirty) projectArtifactAnchors();
    if (resizeTargetsDirty) syncCommentResizeTargets();
    if (commentEnabled) pinLayer.position();
    postCommentContentOrigins();
    var page = activeCommentPage();
    var verified = [];
    var hidden = syncCommentVisibility(true, shareReview ? null : verified);
    // Picking resolves the clicked element directly. Only inspection and
    // area selection need snapshots of every candidate in the document.
    var enumerate = !watchedTargetsOnly || inspectEnabled || mode === 'pod';
    var targets = !shareReview && enumerate ? allTargets(page) : [];
    if (!shareReview && !enumerate && activeCommentElementId && !activeSavedCommentId) {
      var draft = targetFromDraft(activeCommentElementId, activeCommentSelector, page);
      if (draft) targets.push(draft);
    }
    window.parent.postMessage({
      type: 'od:comment-targets', targets:targets.concat(verified, window.__odNestedCommentTargets?.() ?? []), pageId:commentPageId(page),
      hiddenCommentIds:hidden?.concat(window.__odNestedHiddenCommentIds?.() ?? [])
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
        if (commentPickerActive() && stack[0] === event.target
          && imageThroughLayoutGap(stack[1], stack[0], { x:event.clientX, y:event.clientY })) return [stack[1]];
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
      (name.indexOf('data-') === 0 && name.indexOf('data-od-') !== 0 && name.indexOf('data-comment-') !== 0);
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
  function cancelScheduledRuntimeStateRestore(event){
    if (event.type !== 'scroll' && !displayReplayControl) replayedFragment = null;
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
  // Older clients hashed the editor's presentation layer as well. Accept the
  // exact current file alongside the base, without changing stored evidence.
  function currentCommentRevision(comment){
    var position = comment?.position;
    if (!position || !editedSourceRevision || editedSourceRevision === artifactSourceRevision) return comment;
    var anchor = position.artifactAnchor, replay = position.replay;
    if (anchor?.sourceRevision !== editedSourceRevision && replay?.sourceRevision !== editedSourceRevision) return comment;
    return { ...comment, position:{ ...position,
      artifactAnchor:anchor?.sourceRevision === editedSourceRevision ? { ...anchor, sourceRevision:artifactSourceRevision } : anchor,
      replay:replay?.sourceRevision === editedSourceRevision ? { ...replay, sourceRevision:artifactSourceRevision } : replay,
    } };
  }
  window.addEventListener('message', function(ev){
    var data = ev && ev.data;
    if (!data || !data.type) return;
    if (data.type === 'od:comment-pin-layer' && ev.source === window.parent && !shareReview) {
      if (data.pinSession !== pinSession) return;
      // The host can send its first marker batch before enabling comment mode.
      if (commentEnabled) updateCommentPins(data);
      else pendingPinLayerUpdate = data;
      return;
    }
    if (data.type === 'od:comment-projection' && ev.source === window.parent) {
      projectionPaused = data.paused === true;
      if (projectionPaused) releaseCommentTicker();
      else schedulePostTargets(true);
      return;
    }
    if (data.type === 'od:comment-watch-anchors' && ev.source === window.parent) {
      watchedTargetsOnly = data.targetScope === 'watched';
      var previouslyWatched = watchedComments || [];
      watchedComments = Array.isArray(data.comments) ? data.comments.map(currentCommentRevision) : [];
      if (window.__odNestedCommentTargets) watchedComments = watchedComments.filter(comment => !comment.elementId?.startsWith('nested-frame:'));
      var retained = new Set(watchedComments.map(function(comment){ return comment.position?.anchorId; }));
      watchedCommentsById = new Map(watchedComments.map(function(comment){ return [comment.id, comment]; }));
      for (var previous of previouslyWatched) {
        var updated = watchedCommentsById.get(previous.id);
        if (!updated) {
          pinRegions.delete(previous.elementId);
          livePicks.delete(previous.id);
        }
        if (!previous.position || updated && updated.position?.anchorId === previous.position.anchorId) continue;
        verifiedFormGaps.delete(previous.id);
        if (activeReferenceComment?.id === previous.id || historicalCommentNotice?.id === previous.id
          || focusedCommentDisplay?.id === previous.id || focusedTicker?.id === previous.id) clearCommentReveal();
        var removed = previous.position?.anchorId;
        if (!removed || retained.has(removed)
          || !previous.position.artifactAnchor && !previous.position.noticePresentation) continue;
        artifactAnchors.delete(removed);
        var detached = projectedArtifactAnchors.get(removed);
        if (detached) anchorDrafts.delete(detached);
        projectedArtifactAnchors.delete(removed);
        verifiedHomeAnchors.delete(removed);
        savedRuntimeAnchors.delete(removed);
        for (var node of declaredNodes('data-comment-anchor', removed)) node.removeAttribute('data-comment-anchor');
      }
      for (var comment of watchedComments) {
        rememberSavedArtifactAnchor(comment.position, false);
      }
      // Keyed targets can be verified directly, without a mutation to trigger projection.
      if (artifactProjectionDirty && artifactAnchors.size) projectArtifactAnchors();
      draftContentContainer = typeof data.draftContentContainer === 'string' ? data.draftContentContainer : '';
      syncCommentResizeTargets();
      trackCommentMotion();
      scheduleCommentVisibility();
      schedulePostTargets();
      return;
    }
    if (data.type === 'od:comment-artifact-anchor-saved' && ev.source === window.parent) {
      if (/^auto_[0-9a-f]{16}$/.test(data.anchorId) && data.evidence?.sourceRevision === artifactSourceRevision
        && data.evidence.target && data.evidence.view) {
        if (draftArtifactAnchor?.id === data.anchorId) clearDraftArtifactAnchor();
        rememberSavedArtifactAnchor({ anchorId:data.anchorId, artifactAnchor:data.evidence }, true);
        projectArtifactAnchors();
        schedulePostTargets();
      }
      return;
    }
    if (data.type === 'od:comment-focus' && ev.source === window.parent) {
      data = currentCommentRevision(data);
      if (data.elementId?.startsWith('nested-frame:') && window.__odNestedFramePages) return;
      if (data.position?.replayIncomplete || nestedPageMismatch(data)) {
        window.parent.postMessage({ type:'od:comment-focus-result', requestId:data.requestId, hidden:true, anchorUnavailable:true }, '*');
        return;
      }
      if (data.readOnly === true || data.mountedOnly && data.reuseNavigation) {
        rememberSavedArtifactAnchor(data.position, true);
        var found = liveMarkedPayload(data, activeCommentPage());
        window.parent.postMessage(Object.assign({}, found, {
          type:'od:comment-focus-result', requestId:data.requestId, hidden:!found,
          retainDialog:!found && !data.readOnly && data.reuseNavigation && retainedDialogId(data),
          locationKind:found?.locationKind || 'text',
        }), '*');
        return;
      }
      focusSavedComment(data);
      return;
    }
    if (data.type === 'od:comment-focus-cancel' && ev.source === window.parent) {
      if (data.requestId === latestCommentFocusId) {
        stopCommentFocus();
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
      syncCommentResizeTargets();
      lastCommentOrigins = undefined;
      mode = data.mode === 'pod' ? 'pod' : 'picker';
      if (typeof data.altHint === 'string' && data.altHint.length <= 200) commentAltHint = data.altHint;
      document.documentElement.toggleAttribute('data-od-comment-mode', commentEnabled);
      document.documentElement.setAttribute('data-od-comment-mode-kind', mode);
      commentPointer.setEnabled(commentPickerActive(), commentAltHint);
      if (shareReview && commentEnabled) postPreviewScroll();
      if (commentEnabled) {
        if (pendingPinLayerUpdate) {
          updateCommentPins(pendingPinLayerUpdate);
          pendingPinLayerUpdate = null;
        }
        trackCommentMotion();
      } else {
        clearDraftArtifactAnchor();
        pendingPinLayerUpdate = null;
        lastShareCommentPoints = undefined;
        clearCommentReveal();
        commentAnimations.clear();
        if (commentMotionFrame !== null) window.cancelAnimationFrame(commentMotionFrame);
        commentMotionFrame = null;
        pinLayer.update([], 1);
      }
      if (active()) setTimeout(postTargets, 0);
      else {
        stopCommentFocus();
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
      if (focusedTicker && focusedTicker.id !== data.commentId) releaseCommentTicker();
      if (draftArtifactAnchor && data.selector !== '[data-comment-anchor="' + draftArtifactAnchor.id + '"]') clearDraftArtifactAnchor();
      if (historicalCommentNotice && data.commentId !== historicalCommentNotice.id) clearCommentReveal();
      activeCommentElementId = data.elementId ? String(data.elementId) : null;
      activeCommentSelector = data.selector ? String(data.selector) : null;
      activeSavedCommentId = typeof data.commentId === 'string' ? data.commentId : null;
      if (focusedCommentDisplay?.id !== activeSavedCommentId) {
        focusedCommentDisplay = null;
        var position = watchedCommentsById.get(activeSavedCommentId)?.position;
        if (position?.anchorId) followCommentDisplay(activeSavedCommentId, declaredCommentTarget(position).el, position);
      }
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
  function pickerTarget(ev, control){
    if (commentPickerActive()) {
      var hit = ev.target;
      var icon = hit?.closest?.('svg');
      if (icon && visibleTarget(icon)) return { target:icon, clicked:hit };
      // Option bypasses the control's action, but the pointer can be over
      // a specific child label or image, just as in manual edit.
      if (control && hit !== control && !control.matches(':disabled') && meaningfulDomFallbackTarget(hit)) {
        return { target:hit, clicked:hit };
      }
    }
    return control ? { target:control, clicked:ev.target } : closestTarget(ev);
  }
  function postPickerHover(ev, control){
    if (!control && ev && commentPickerActive()) control = disabledCommentButton(ev.target);
    var result = ev && pickerTarget(ev, control);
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
    if (ev.isTrusted && artifactSourceRevision) hoverHit = ev.target;
    if (inspectEnabled) postPickerHover(ev);
  }, true);
  document.addEventListener('mouseout', function(ev){
    if (ev.isTrusted) hoverHit = null;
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
  // A document capture handler can synchronously navigate and fire popstate.
  // Record the input before that handler can settle the preceding gesture.
  ['pointerdown', 'click', 'dblclick', 'contextmenu', 'mouseover', 'focus', 'keydown'].forEach(function(event){
    window.addEventListener(event, observeDisplayGesture, true);
  });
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
    stopCommentFocus();
    clearDraftArtifactAnchor();
    postSelectedTarget(press.button, hit, ev, true);
  }
  for (var eventName of ['pointermove', 'pointerup', 'pointercancel']) {
    document.addEventListener(eventName, finishDisabledCommentPress, true);
  }
  function postSelectedTarget(target, clicked, ev, commentPickerClick){
    ev.preventDefault();
    if (commentPickerClick) ev.stopImmediatePropagation();
    else ev.stopPropagation();
    var clickPoint = commentPickerClick ? { x:ev.clientX, y:ev.clientY } : null;
    pickedCaption = commentPickerClick && observedCaption(target, ev.target);
    var payload = targetFrom(target, commentPickerClick, clicked, clickPoint);
    if (!payload) return;
    if (commentPickerClick) captureDisplayPosition(payload, target, ev, 'element');
    activeCommentElementId = payload.elementId || activeCommentElementId;
    activeCommentSelector = payload.selector || activeCommentSelector;
    if (commentPickerClick) postPick(payload, target, ev);
    else window.parent.postMessage(payload, '*');
  }
  document.addEventListener('click', function(ev){
    if (ev.target === artifactPaginationControl || displayReplayControl?.contains(ev.target)) return;
    var commentPickerClick = commentPickerActive();
    if (!inspectEnabled && !commentPickerClick) return;
    if (ev.target?.closest?.('[data-od-comment-pin-layer]')) return;
    if (ev.target && ev.target.closest && ev.target.closest('.od-scrollbar-layer')) return;
    var disabled = commentPickerClick && disabledCommentButton(ev.target);
    if (disabled && disabled === pickedDisabledButton && ev.isTrusted && ev.detail > 0) {
      pickedDisabledButton = null;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    var control = commentPickerClick && commentPointer.controlAt(ev.target);
    if (commentPickerClick && !ev.altKey && (control || ev.shiftKey || validDisplayTrigger(ev.target?.closest?.(clickTriggerSelector))
      || hui.fieldFor(ev.target) || ev.target?.onclick && hui.control(ev.target)?.directTrigger)) return;
    if (commentPickerClick) {
      stopCommentFocus();
      clearDraftArtifactAnchor();
    }
    var page = activeCommentPage();
    var declared = commentPickerClick && pickedCommentMarker(ev.target, '[data-comment-anchor], ' + transientNotice);
    var buttonOrControl = disabled || control;
    var result = declared ? { target:declared, clicked:ev.target }
      : pickerTarget(ev, buttonOrControl);
    // A generated container around blank space is a coordinate pin.
    var blankArea = !declared && commentPickerClick && result
      && !meaningfulDomFallbackTarget(result.target)
      && (/^path-/.test(result.target.getAttribute('data-od-id') || '')
        || (page && !result.target.hasAttribute('data-od-id')));
    // A direct hit outside the form belongs to its margin, even when an
    // older comment projected its automatic marker onto the wrapper.
    if (commentPickerClick && !buttonOrControl && result?.target === ev.target
      && (!declared || artifactAnchors.has(declared.getAttribute('data-comment-anchor')))
      && marginForm(ev.target)) blankArea = true;
    // A projected ancestor must not take ownership of a layout gap.
    if (commentPickerClick && !buttonOrControl && result && result.target !== ev.target
      && (!declared || artifactAnchors.has(declared.getAttribute('data-comment-anchor')))) {
      if (backgroundRegion(result.target, ev.target)
        || ev.target.matches('section,article') && passiveHit(ev.target) && !meaningfulDomFallbackTarget(ev.target)
        || result.target.matches('div,main,section')
        && !result.target.matches('[role],[aria-label],[title]') && ev.target.matches('div,main,section')
        && ev.target.childElementCount > 1 && !meaningfulDomFallbackTarget(ev.target)) blankArea = true;
    }
    if (result && commentPickerClick && result.target.matches('canvas,video,audio') && !commentFingerprint(result.target)) {
      blankArea = true;
    }
    // Gaps between chart panels or filter groups have no text of their own.
    // Retain the actual surface and hit, not a parent's aggregate caption.
    if (commentPickerClick && !declared && !buttonOrControl && ev.target.matches('div')
      && !ev.target.matches('[id],[aria-label],[title],[data-comment-key],[data-screen-label],[data-od-id]:not([data-od-id^="path-"])')
      && passiveLayout(ev.target)) {
      if (ev.target.matches(':empty') && result?.target.matches('main,section,article') && !meaningfulDomFallbackTarget(ev.target)
        || ev.target.childElementCount > 1
          && !Array.from(ev.target.childNodes).some(node => node.nodeType === 3 && node.nodeValue.trim())
          && !(result?.target === ev.target && hitsWrapperPadding(ev.target, ev))) blankArea = true;
    }
    var chart = commentPickerClick && (!declared || artifactAnchors.has(declared.getAttribute('data-comment-anchor')))
      && !ev.target.closest('a,button,[role="button"],[role="link"]') && ev.target.closest(chartSelector);
    if (chart) blankArea = true;
    var pinTarget = chart || ev.target;
    // Use the same blank surface when the decoration is already over the click.
    if (!chart && commentPickerClick && !declared && !buttonOrControl && animatedDecoration(pinTarget)) {
      var surface = pinTarget.parentElement;
      if (surface && !meaningfulDomFallbackTarget(surface)
        && !surface.matches('[data-screen-label],[data-od-id]:not([data-od-id^="path-"])')
        && displayHitNode(relativePoint(ev), surface) === surface) {
        pinTarget = surface;
        blankArea = true;
      }
    }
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
    var pinId = 'pin-' + (crypto.randomUUID?.() || randomAnchorToken());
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
    pinPayload.position.contentPoint = commentContentPointFromClick(pinTarget, pinPayload.hoverPoint);
    pinPayload.position.contentPoint.viewportWidth = window.innerWidth;
    pinPayload.position.contentPoint.viewportHeight = window.innerHeight;
    var region = capturePinRegion(pinTarget.closest(pinRegionSelector), pinPayload.hoverPoint, page);
    if (region) pinPayload.position.contentPoint.region = region;
    else pinPayload.position.contentPoint.unverified = true;
    var pinView = readDisplayView();
    pinPayload.position.homePoint = captureCommentHomePoint(pinPayload.hoverPoint, pinView);
    captureDisplayPosition(pinPayload, pinTarget, ev, 'point');
    pinPayload.elementId = pinId;
    if (typeof pinSlideIndex === 'number') pinPayload.slideIndex = pinSlideIndex;
    postPick(pinPayload, pinTarget, ev);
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
    schedulePostTargets();
  }, true);
  window.addEventListener('hashchange', function(){ departedSection = null; schedulePostTargets(); });
  window.addEventListener('hashchange', rememberDisplayGesture);
  window.addEventListener('popstate', rememberDisplayGesture);
  document.addEventListener('od:preview-page-change', rememberDisplayGesture);
  document.addEventListener('toggle', rememberDisplayGesture, true);
  document.addEventListener('animationend', rememberDisplayGesture, true);
  document.addEventListener('transitionend', rememberDisplayGesture, true);
  document.addEventListener('change', schedulePostTargets, true);
  document.addEventListener('toggle', schedulePostTargets, true);
  document.addEventListener('close', function(event){
    if (event.target?.matches?.('dialog:not([open])') && displayOpenings.delete(event.target)) {
      artifactProjectionDirty = true;
    }
    schedulePostTargets();
  }, true);
  document.addEventListener('toggle', scheduleCommentVisibility, true);
  document.addEventListener('close', scheduleCommentVisibility, true);
  document.addEventListener('animationstart', trackCommentMotion, true);
  document.addEventListener('transitionrun', trackCommentMotion, true);
  document.addEventListener('transitionend', function(ev){
    if (ev.target?.matches?.(commentStateSelector)) schedulePostTargets();
  }, true);
  var artifactProjectionFrame = null;
  document.addEventListener('load', function(event){
    var image = event.target;
    if (image?.localName !== 'img') return;
    var popup = owningDisplayPopup(image);
    if (!popup) return;
    if (!artifactAnchors.size) return;
    var previous = lastFocusedImages.get(image);
    if (previous && !previous.evidence.imageRevision && image.naturalWidth
      && readArtifactDisplays(previous.evidence.display)?.scope === owningDisplayPopup(image)) {
      recoveredPopupImages.set(previous.evidence, popupImageRevision(image));
    }
    lastFocusedImages.delete(image);
    artifactProjectionDirty = true;
    schedulePostTargets();
  }, true);
  var mo = new MutationObserver(function(records){
    if (!window.document?.documentElement) return;
    if (pickedCaption && !pickedCaption.isConnected) pickedCaption = null;
    for (var record of records) if (record.type !== 'attributes') {
      if (record.addedNodes.length && hoverHit && record.target.contains(hoverHit)) {
        var additions = hoverAdditions.get(record.target) || new WeakSet();
        for (var added of record.addedNodes) if (added.nodeType === 1) additions.add(added);
        hoverAdditions.set(record.target, additions);
      }
      observeReading(record);
      observeEditorCopy(record);
    }
    confirmChoiceEffect();
    if (records.every(function(record){
      return record.type === 'attributes' && record.attributeName.startsWith('data-od-comment-');
    })) return;
    reflowHits = undefined;
    rememberDisplayGesture();
    artifactProjectionDirty = true;
    if (artifactAnchors.size && artifactProjectionFrame === null) {
      artifactProjectionFrame = window.requestAnimationFrame(function(){
        artifactProjectionFrame = null;
        if (artifactProjectionDirty && !deferCommentSnapshot()) projectArtifactAnchors();
        scheduleCommentVisibility();
      });
    }
    if (!active()) return;
    if (commentEnabled) window.__odScheduleNestedPinPositions?.();
    projectStablePreviewCommentMarkers(document);
    syncCommentResizeTargets();
    scheduleCommentVisibility();
    schedulePostTargets();
    schedulePostActiveCommentTarget();
  });
  mo.observe(document.documentElement, {
    subtree:true, childList:true, characterData:true, characterDataOldValue:true, attributes:true,
  });
  // Reflect the host-requested initial modes on the documentElement so
  // the cursor/hover styles match what the bridge picks up on click.
  if (commentEnabled) document.documentElement.toggleAttribute('data-od-comment-mode', true);
  if (inspectEnabled) document.documentElement.toggleAttribute('data-od-inspect-mode', true);
  document.documentElement.setAttribute('data-od-comment-mode-kind', mode);
  commentPointer.setEnabled(commentPickerActive(), commentAltHint);
  hydrateOverridesFromDom();
  // Acknowledge the hydrated overrides to the host as a preview signal so
  // diagnostic listeners (and tests) can observe that the bridge is in sync
  // with the persisted style sheet. The host no longer treats this message
  // as save input — it parses the artifact source itself — but emitting it
  // keeps the iframe → host channel symmetric across set/reset/extract.
  if (Object.keys(overrides).length) setTimeout(postOverrides, 0);
  setTimeout(requestPreviewScrollRestore, 0);
  setTimeout(requestPreviewScrollRestore, 80);
  setTimeout(requestPreviewScrollRestore, 240);
  window.__odInlineFrameKey = function(id, revision, parent = artifactSourceRevision){ return parent && digestDisplay([parent, id, revision]); };
  window.__odCommentFrameKey = function(url, base){ return digestDisplay(resourceIdentity(url, base)); };
  window.__odScheduleCommentTargets = schedulePostTargets;
  window.__odPositionCommentPins = pinLayer.position;
  window.__odCommentFrameHit = function(point){ return displayHitNode(point); };
  function initializeCommentTargets(){
    projectArtifactAnchors();
    if (commentEnabled || shareReview) projectStablePreviewCommentMarkers(document);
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
