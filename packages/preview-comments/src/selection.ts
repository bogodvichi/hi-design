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
  function unmountedCommentTabControl(step, page){
    // A mounted tab can still identify its panel while the framework has unmounted it.
    var control = queryCommentElement(step.trigger);
    var panelId = control?.getAttribute('aria-controls')?.trim();
    if (!panelId || step.selector !== '#' + esc(panelId) || !control.matches('[role="tab"]')) return null;
    return (!page || page.contains(control)) && safeCommentControl(control) ? control : null;
  }
  var initialDialogContent = new WeakMap();
  var changingDialogs = new WeakSet();
  function dialogContentKey(dialog){
    var label = (dialog.getAttribute('aria-labelledby') || '').trim().split(/\\s+/)
      .map(function(id){ return document.getElementById(id)?.textContent || ''; }).join(' ').trim()
      || dialog.querySelector('h1, h2, h3, [role="heading"]')?.textContent
      || dialog.getAttribute('aria-label') || '';
    label = label.replace(/\\s+/g, ' ').trim().slice(0, 256);
    if (!label) return '';
    var hash = 2166136261;
    for (var i = 0; i < label.length; i++) hash = Math.imul(hash ^ label.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(36);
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
  function commentInteractionSteps(el){
    var steps = [];
    for (var node = el; node && node !== document.body; node = node.parentElement) {
      if (!node.matches(commentStateSelector)) continue;
      var kind = commentStateKind(node);
      if (!kind) continue;
      // A closed details element still displays its own summary.
      if (kind === 'details' && el.closest('summary')?.parentElement === node) continue;
      var selector = commentStatePath(node);
      if (!selector) continue;
      var trigger = kind === 'tab' || kind === 'dialog' || kind === 'popover' ? findCommentControl(node) : null;
      var triggerSelector = trigger && commentStatePath(trigger);
      var contentKey = kind === 'dialog' && dialogContentKey(node);
      steps.unshift(Object.assign({ kind:kind, selector:selector },
        triggerSelector ? { trigger:triggerSelector } : {}, contentKey ? { contentKey:contentKey } : {}));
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
  async function revealCommentAnchor(target, offset, request, pagePoint){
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
      var point = pagePoint && commentPagePoint(target, pagePoint);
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
    var scrollable = /^(auto|scroll|hidden|overlay)$/;
    for (var ancestor = pagePoint ? target : target.parentElement; ancestor && ancestor !== root; ancestor = ancestor.parentElement) {
      var style = window.getComputedStyle(ancestor);
      var bounds = ancestor.getBoundingClientRect();
      await scrollPoint(ancestor, bounds.left + ancestor.clientLeft, bounds.top + ancestor.clientTop,
        scrollable.test(style.overflowX) && ancestor.scrollWidth > ancestor.clientWidth ? ancestor.clientWidth : 0,
        scrollable.test(style.overflowY) && ancestor.scrollHeight > ancestor.clientHeight ? ancestor.clientHeight : 0);
    }
    await scrollPoint(root, 0, 0, root.clientWidth || window.innerWidth, root.clientHeight || window.innerHeight);
  }
  async function focusSavedComment(data){
    if (typeof data.requestId !== 'string' || data.requestId === latestCommentFocusId) return;
    latestCommentFocusId = data.requestId;
    var request = ++commentFocusRequest;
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
    rememberDialogContent();
    var savedDialogStep = steps.find(function(step){ return step?.kind === 'dialog' && step.contentKey; });
    var imageHint = target && savedDialogImageHint(data, target);
    var dialog = imageHint && target.closest('dialog');
    if (dialog && !pageId && (!dialog.open || !matchesDialogImageHint(target, imageHint))) {
      if (!restoreDialogImage(dialog, target, imageHint, savedDialogStep)) { finish(null, false, true); return; }
    }
    if (unidentifiedDialogAnchor(data, target)) { finish(null, false, true); return; }
    var freePin = typeof data.elementId === 'string' && data.elementId.indexOf('pin-') === 0;
    if (shareReview && !pageId && !page && (!target || freePin || String(data.elementId || '').startsWith('file-comment-'))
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
    var attempted = new Set();
    var deadline = Date.now() + 1600;
    function finish(payload, stateOpened, unidentified){
      if (request !== commentFocusRequest) return;
      window.parent.postMessage(Object.assign({}, payload, {
        type:'od:comment-focus-result', requestId:data.requestId,
        hidden:Boolean(!stateOpened && !payload && (pageId || page || target || steps.length)),
        anchorUnavailable:Boolean(!stateOpened && !payload
          && (unidentified || pageId || page || steps.some(function(step){ return step?.contentKey; })))
      }), '*');
      schedulePostTargets();
    }
    function retry(){
      if (request !== commentFocusRequest) return;
      if (Date.now() >= deadline) { finish(null); return; }
      window.setTimeout(apply, 50);
    }
    async function apply(){
      if (request !== commentFocusRequest) return;
      if (pageId && commentPageId(activeCommentPage()) !== pageId) { finish(null); return; }
      for (var i = 0; i < steps.length; i++) {
        var step = steps[i];
        if (!step || typeof step !== 'object') continue;
        var el = queryCommentElement(step.selector);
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
      var payload = target && targetFrom(target, true, null, null, true, page);
      if (!payload) {
        if (page && !steps.length) finish(null);
        else retry();
        return;
      }
      await revealCommentAnchor(target, data.anchorOffset, request);
      var focused = activeCommentPage() === page && target.isConnected
        ? targetFrom(target, true, null, null, true, page) : null;
      if (focused && usesShareAnchorIdentity(data)) focused.elementId = data.elementId || focused.elementId;
      finish(focused);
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
    if (!page) return findCommentTargetByIdentity(comment.elementId, comment.selector);
    if (!comment.pageId && legacyCommentPageId(comment) !== commentPageId(page)) return null;
    return findCommentTargetByIdentity(comment.elementId, comment.selector, page, !comment.pageId);
  }
  function postActiveCommentTarget(){
    if (!active() || !activeCommentElementId) return;
    var el = findCommentTargetByIdentity(activeCommentElementId, activeCommentSelector, activeCommentPage());
    if (!el) return;
    var payload = targetFrom(el, commentEnabled && mode === 'picker' && !inspectEnabled);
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
  function hiddenCommentAnchors(page, pageMode){
    var modal = activeCommentModal();
    return (watchedComments || []).filter(function(comment){
      if (comment.elementId.startsWith('file-comment-')) return false;
      if (comment.pageId && comment.pageId !== commentPageId(page)) return true;
      if (pageMode && !page) return true;
      if (page && comment.pageId && Array.isArray(comment.members)) return !pagePodPayload(comment, page);
      if (page && comment.elementId.startsWith('pin-') && !pagePinPayload(comment, page)) return true;
      var target = commentFocusTarget(comment, page);
      var steps = Array.isArray(comment.interactionSteps) ? comment.interactionSteps.slice(0, 8) : [];
      if (unidentifiedDialogAnchor(comment, target)) return true;
      var imageHint = target?.closest('dialog') && savedDialogImageHint(comment, target);
      if (imageHint && !comment.pageId && !matchesDialogImageHint(target, imageHint)) return true;
      if (modal && !modal.contains(target) && !steps.some(function(step){
        return step?.kind === 'dialog' && modal.contains(queryCommentElement(step.selector));
      })) return true;
      if (page && !target && !comment.elementId.startsWith('pin-')) return true;
      if (target && !elementVisibleForComment(target, target.getBoundingClientRect())) return true;
      return steps.some(function(step){
        return !step || !commentStateMatches(queryCommentElement(step.selector), step);
      });
    }).map(function(comment){ return comment.id; });
  }
  function postTargets(){
    if (!active()) return;
    rememberDialogContent();
    var page = activeCommentPage();
    var pageMode = Boolean(page || document.querySelector(commentPageSelector) || typeof window.odShowPage === 'function');
    var hidden = watchedComments ? hiddenCommentAnchors(page, pageMode) : undefined;
    var targets = shareReview ? [] : allTargets(page);
    if (hidden) {
      var hiddenIds = new Set(hidden);
      watchedComments.forEach(function(comment){
        var shareAnchor = usesShareAnchorIdentity(comment);
        if ((!shareAnchor && (!page || !comment.pageId)) || hiddenIds.has(comment.id)) return;
        var payload = comment.elementId.startsWith('pin-') ? pagePinPayload(comment, page)
          : Array.isArray(comment.members) ? pagePodPayload(comment, page) : null;
        if (shareAnchor && !payload) {
          var target = commentFocusTarget(comment, page);
          payload = target && targetFrom(target, true, null, null, false, page);
          if (payload) payload.elementId = comment.elementId;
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
    if (data.type === 'od:comment-watch-anchors' && ev.source === window.parent) {
      watchedComments = Array.isArray(data.comments) ? data.comments : [];
      schedulePostTargets();
      return;
    }
    if (data.type === 'od:comment-focus' && ev.source === window.parent) {
      focusSavedComment(data);
      return;
    }
    if (data.type === 'od:comment-focus-cancel' && ev.source === window.parent) {
      if (data.requestId === latestCommentFocusId) commentFocusRequest += 1;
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
      mode = data.mode === 'pod' ? 'pod' : 'picker';
      if (typeof data.altHint === 'string' && data.altHint.length <= 200) commentAltHint = data.altHint;
      document.documentElement.toggleAttribute('data-od-comment-mode', commentEnabled);
      document.documentElement.setAttribute('data-od-comment-mode-kind', mode);
      commentPointer.setEnabled(commentPickerActive(), commentAltHint);
      if (shareReview && commentEnabled) postPreviewScroll();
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
      activeCommentElementId = data.elementId ? String(data.elementId) : null;
      activeCommentSelector = data.selector ? String(data.selector) : null;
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
    if (replayingDialogButton?.contains(ev.target)) return;
    if (ev.target && ev.target.closest && ev.target.closest('.od-scrollbar-layer')) return;
    var control = commentPickerClick && commentPointer.controlAt(ev.target);
    if (commentPickerClick && !ev.altKey && (control || ev.shiftKey)) return;
    if (commentPickerClick) commentFocusRequest += 1;
    var page = activeCommentPage();
    var result = control ? { target:control, clicked:ev.target } : closestTarget(ev);
    // A generated container around blank page space is a coordinate pin.
    var pageBlank = page && commentPickerClick && result
      && !meaningfulDomFallbackTarget(result.target)
      && (!result.target.hasAttribute('data-od-id') || /^path-/.test(result.target.getAttribute('data-od-id')));
    if (result && !pageBlank) {
      ev.preventDefault();
      if (commentPickerClick) ev.stopImmediatePropagation();
      else ev.stopPropagation();
      var clickPoint = commentPickerClick ? { x: ev.clientX, y: ev.clientY } : null;
      var payload = targetFrom(result.target, commentPickerClick, result.clicked, clickPoint);
      if (payload) {
        if (commentPickerClick && /^path-/.test(payload.elementId) && !meaningfulDomFallbackTarget(result.target)) {
          payload.blankArea = true;
        }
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
    pinPayload.elementId = pinId;
    if (typeof pinSlideIndex === 'number') pinPayload.slideIndex = pinSlideIndex;
    window.parent.postMessage(pinPayload, '*');
  }, true);
  // Pod drawing — only active in comment mode with the 'pod' tool.
  document.addEventListener('pointerdown', function(ev){
    if (!commentEnabled || mode !== 'pod' || ev.button !== 0) return;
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
  window.addEventListener('resize', schedulePostTargets);
  document.addEventListener('scroll', function(){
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
  document.addEventListener('click', schedulePostTargets, true);
  document.addEventListener('change', schedulePostTargets, true);
  document.addEventListener('toggle', schedulePostTargets, true);
  document.addEventListener('close', schedulePostTargets, true);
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
      return record.type === 'childList'
        || (record.type === 'characterData' && record.target.parentElement?.closest('dialog, [role="dialog"]'))
        || record.attributeName === 'hidden'
        || record.attributeName === 'aria-selected'
        || record.attributeName === 'data-od-page-id'
        || record.attributeName === 'data-od-page-active'
        || record.target.matches?.(commentStateSelector);
    })) schedulePostTargets();
  });
  mo.observe(document.documentElement, {
    subtree:true, childList:true, characterData:true, attributes:true,
    attributeFilter:['class', 'style', 'hidden', 'aria-hidden', 'aria-selected', 'open', 'data-od-page-id', 'data-od-page-active']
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
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', postTargets);
  else setTimeout(postTargets, 0);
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
