import { COMMENT_POINTER_FACTORY } from '@open-design/preview-comments/selection';
import { MANUAL_EDIT_STYLE_PROPS } from './types';
import { interactionBridgeScript } from './interaction-bridge';
import { variableOriginsScript } from './variable-origins';
import { styleBindingsScript } from './style-bindings';
import { layoutDragScript } from './layout-drag';
import { MANUAL_EDIT_RUNTIME_TARGET_PREFIX, NESTED_TARGET_KEYS, NESTED_TARGET_VALUE, syncNestedOverrides, uniqueRuntimeElement } from './runtime-target';

// Source annotation, canvas picking and the layer tree must agree on the
// hierarchy. Include ordinary HTML and custom wrappers by default. Skip
// metadata, non-rendered helpers and subtrees owned by another renderer.
export const MANUAL_EDIT_DISCOVERY_SELECTOR = [
  ':not(html,head,body,base,link,meta,title,style,script,noscript,template,slot)',
  ':not(br,wbr,source,track,param,area,col,colgroup,datalist,option,optgroup,input[type="hidden"])',
  ':not(iframe,frame,frameset,object,embed,math)',
  ':not(svg *,math *,object *,noscript *,datalist *)',
].join('');
// These elements can expose fallback text or a default value in textContent.
// Selecting them must not start a contenteditable session on that text.
const NON_TEXT_TARGETS = 'textarea,select,canvas,audio,video,progress,meter';
export const MANUAL_EDIT_SOURCE_PATH_ATTR = 'data-od-source-path';
export const MANUAL_EDIT_HOST_NODE_SELECTOR = [
  '[data-od-sandbox-shim]',
  '[data-od-deck-bridge]',
  '[data-od-comment-bridge]',
  '[data-od-edit-bridge]',
  '[data-od-comment-bridge-style]',
  '[data-od-edit-bridge-style]',
  '[data-od-deck-fix]',
  '[data-od-edit-guides-layer]',
  '[data-od-edit-alt-hint]',
  '[data-od-preview-scrollbars]',
  '[data-od-overlay-scrollbars]',
  '.od-scrollbar-layer',
].join(',');

export type ManualEditKind = 'text' | 'link' | 'image' | 'container';

export function manualEditDomPathForElement(el: Element): string {
  const parts: number[] = [];
  let node: Element | null = el;
  while (node && node !== node.ownerDocument.body) {
    const parentEl: Element | null = node.parentElement;
    if (!parentEl) break;
    const children = Array.from(parentEl.children).filter((child) => !isManualEditHostNode(child));
    parts.unshift(children.indexOf(node));
    node = parentEl;
  }
  return parts.length ? `path-${parts.join('-')}` : '';
}

export function isManualEditHostNode(el: Element): boolean {
  return el.matches(MANUAL_EDIT_HOST_NODE_SELECTOR);
}

export function manualEditStableIdForElement(el: Element): string {
  const explicit = el.getAttribute('data-od-id');
  if (explicit) return explicit;
  const generated = el.getAttribute(MANUAL_EDIT_SOURCE_PATH_ATTR) || el.getAttribute('data-od-runtime-id') || manualEditDomPathForElement(el);
  if (generated) el.setAttribute('data-od-runtime-id', generated);
  return generated || 'unknown';
}

export function isMeaningfulManualEditElement(el: Element, rect: Pick<DOMRect, 'width' | 'height'>): boolean {
  return !el.closest(MANUAL_EDIT_HOST_NODE_SELECTOR) && el.matches(MANUAL_EDIT_DISCOVERY_SELECTOR) && rect.width >= 4 && rect.height >= 4;
}

export function isSourceMappableManualEditElement(el: Element): boolean {
  if (isManualEditHostNode(el)) return false;
  return el.hasAttribute('data-od-id') || el.hasAttribute(MANUAL_EDIT_SOURCE_PATH_ATTR);
}

/**
 * A "text leaf" carries visible text and has NO element children, so a click
 * can drop a caret and the committed text round-trips through the source
 * patcher. This — not the tag name — is what makes a bare `<div>Title</div>`,
 * an `<li>`, a `<td>`, or an `<h4>` editable, exactly like a `<p>`.
 *
 * Elements with element children (even inline ones like `<strong>`/`<a>`) are
 * deliberately NOT text leaves. `applyManualEditPatch` can persist a flat
 * text edit through nested markup when exactly one descendant text node
 * carries the visible text (an icon `<span>` beside a label being the common
 * case), but it still refuses whenever that target is ambiguous — so
 * classifying every container as a text leaf would let the user type over
 * genuinely mixed inline content (e.g. `<p><strong>Nested</strong> copy</p>`)
 * and then fail to persist. Those stay containers (style-only) until caret
 * availability itself is worth broadening beyond this per-kind allowlist.
 */
export function manualEditElementIsTextLeaf(el: Element): boolean {
  const text = (el.textContent || '').trim();
  if (!text) return false;
  return el.children.length === 0 && !el.matches(NON_TEXT_TARGETS);
}

/**
 * Classify what a click on an element should do in manual edit mode. `text`
 * and `link` drop a text caret (and still expose styles); `container` and
 * `image` only select for styling. An explicit `data-od-edit` attribute always
 * wins so authored markup can opt a node in or out.
 */
export function manualEditKindForElement(el: Element): ManualEditKind {
  const explicit = el.getAttribute('data-od-edit');
  if (explicit) return explicit as ManualEditKind;
  const tag = el.tagName ? el.tagName.toLowerCase() : '';
  if (tag === 'a') return 'link';
  if (tag === 'img') return 'image';
  if (manualEditElementIsTextLeaf(el)) return 'text';
  return 'container';
}

export function buildManualEditKeyboardGuard(): string {
  return `<script data-od-edit-keyboard-guard>(function(){
  window.__odEditGuard = window.__odEditGuard || { editingEl: null };
  function shouldBlock(){
    var el = window.__odEditGuard && window.__odEditGuard.editingEl;
    return el && el.isConnected;
  }
  function captureFromOptions(options){
    if (options == null) return false;
    if (typeof options === 'boolean') return options;
    return !!(options && options.capture);
  }
  function onceFromOptions(options){
    if (options == null) return false;
    if (typeof options === 'boolean') return false;
    return !!(options && options.once);
  }
  function signalFromOptions(options){
    if (options == null) return null;
    if (typeof options === 'boolean') return null;
    return (options && options.signal) || null;
  }
  function removeWrappedEntry(wrapped, handler){
    for (var i = wrapped.length - 1; i >= 0; i--) {
      if (wrapped[i].handler === handler) {
        wrapped.splice(i, 1);
        return;
      }
    }
  }
  function patchTarget(target){
    var originalAdd = target.addEventListener.bind(target);
    var originalRemove = target.removeEventListener.bind(target);
    var wrapped = []; // [{ original, handler, capture }] so removeEventListener can map back to the registered wrapper
    target.addEventListener = function(type, listener, options){
      if (type === 'keydown' && typeof listener === 'function') {
        var capture = captureFromOptions(options);
        for (var i = 0; i < wrapped.length; i++) {
          if (wrapped[i].original === listener && wrapped[i].capture === capture) return;
        }
        var once = onceFromOptions(options);
        var signal = signalFromOptions(options);
        if (signal && signal.aborted) {
          // Already aborted — browser will not register the listener; skip bookkeeping entirely
          return originalAdd(type, listener, options);
        }
        var handler = function(ev){
          if (once) removeWrappedEntry(wrapped, handler);
          if (shouldBlock() && (window.__odEditGuard.editingEl === ev.target || window.__odEditGuard.editingEl.contains(ev.target))) {
            return;
          }
          return listener.call(this, ev);
        };
        wrapped.push({ original: listener, handler: handler, capture: capture });
        if (signal) {
          signal.addEventListener('abort', function(){
            removeWrappedEntry(wrapped, handler);
          });
        }
        return originalAdd(type, handler, options);
      }
      return originalAdd(type, listener, options);
    };
    target.removeEventListener = function(type, listener, options){
      if (type === 'keydown' && typeof listener === 'function') {
        var capture = captureFromOptions(options);
        for (var i = wrapped.length - 1; i >= 0; i--) {
          var entry = wrapped[i];
          if (entry.original === listener && entry.capture === capture) {
            originalRemove(type, entry.handler, options);
            wrapped.splice(i, 1);
            return;
          }
        }
      }
      return originalRemove(type, listener, options);
    };
  }
  patchTarget(document);
  patchTarget(window);
})();</script>`;
}

export function buildManualEditBridge(enabled: boolean, runtimeOnly = false): string {
  return `<script data-od-edit-bridge>(function(){
  var enabled = ${JSON.stringify(enabled)};
  var nestedEditFrame = ${JSON.stringify(runtimeOnly)};
  var discoverySelector = ${JSON.stringify(MANUAL_EDIT_DISCOVERY_SELECTOR)};
  var hostNodeSelector = ${JSON.stringify(MANUAL_EDIT_HOST_NODE_SELECTOR)};
  var sourcePathAttr = ${JSON.stringify(MANUAL_EDIT_SOURCE_PATH_ATTR)};
  var styleProps = ${JSON.stringify(MANUAL_EDIT_STYLE_PROPS)};
  function isHostNode(el){
    return !!(el && el.matches && el.matches(hostNodeSelector));
  }
  function stableId(el){
    if (nestedEditFrame) return runtimeId(el);
    var explicit = el.getAttribute('data-od-id');
    if (explicit) return explicit;
    var generated = el.getAttribute(sourcePathAttr) || el.getAttribute('data-od-runtime-id') || runtimeId(el);
    if (generated) el.setAttribute('data-od-runtime-id', generated);
    return generated || 'unknown';
  }
  var nestedKeys = ${JSON.stringify(NESTED_TARGET_KEYS)};
  var uniqueRuntimeElement = ${uniqueRuntimeElement.toString()};
  function runtimeId(el){
    var parts = [];
    for (var node = el; node && node !== document.body; node = node.parentElement) {
      if (nestedEditFrame) {
        for (var key of nestedKeys) {
          var value = node.getAttribute(key);
          if (!value || !${NESTED_TARGET_VALUE}.test(value)) continue;
          var anchor = node.localName + '[' + key + '="' + value + '"]';
          return 'runtime:body ' + [anchor].concat(parts).join(' > ');
        }
      }
      var index = 1;
      for (var sibling = node.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
        if (sibling.tagName === node.tagName) index++;
      }
      parts.unshift(node.tagName.toLowerCase() + ':nth-of-type(' + index + ')');
    }
    return ${JSON.stringify(MANUAL_EDIT_RUNTIME_TARGET_PREFIX)} + 'body > ' + parts.join(' > ');
  }
  function isEditableTarget(el){
    if (!el || !el.closest || el.closest(hostNodeSelector)) return false;
    return isDiscoveryTarget(el);
  }
  function markBrandKitTarget(el, id, kind, label){
    if (!el || !el.setAttribute || isHostNode(el)) return;
    if (!el.hasAttribute('data-od-id')) el.setAttribute('data-od-id', id);
    if (kind && !el.hasAttribute('data-od-edit')) el.setAttribute('data-od-edit', kind);
    if (label && !el.hasAttribute('data-od-label')) el.setAttribute('data-od-label', label);
  }
  function markBrandKitOne(selector, id, kind, label){
    markBrandKitTarget(document.querySelector(selector), id, kind, label);
  }
  function annotateBrandKitRuntimeTargets(){
    if (!document.getElementById('od-brand-payload')) return;
    markBrandKitOne('.kit-head', 'brand-header', 'container', 'Brand header');
    markBrandKitOne('.kit-title', 'brand-name', 'text');
    markBrandKitOne('.kit-tagline', 'brand-tagline', 'text');
    markBrandKitOne('.kit-source', 'brand-source', 'link');
    markBrandKitOne('.head-actions', 'brand-header-actions', 'container');
    markBrandKitOne('.logo-empty', 'brand-logo-empty', 'container', 'Logo empty state');
    markBrandKitOne('.logo-stage', 'brand-logo-stage', 'container', 'Logo stage');
    markBrandKitOne('#logo-img', 'brand-logo-img', 'image');
    markBrandKitOne('.logo-notes', 'brand-logo-notes', 'text');
    Array.prototype.forEach.call(document.querySelectorAll('.logo-thumb'), function(el, i){ markBrandKitTarget(el, 'brand-logo-thumb-' + i, 'image'); });
    markBrandKitOne('.fonts', 'brand-fonts', 'container');
    Array.prototype.forEach.call(document.querySelectorAll('.font-tile'), function(el, i){
      markBrandKitTarget(el, 'brand-font-tile-' + i, 'container');
      markBrandKitTarget(el.querySelector('.ag'), 'brand-font-sample-' + i, 'text');
      markBrandKitTarget(el.querySelector('.ft-name'), 'brand-font-name-' + i, 'text');
      markBrandKitTarget(el.querySelector('.ft-role'), 'brand-font-role-' + i, 'text');
    });
    markBrandKitOne('.kit-hero', 'brand-hero-image', 'container');
    markBrandKitOne('.kit-hero img', 'brand-hero-img', 'image');
    Array.prototype.forEach.call(document.querySelectorAll('.type-row'), function(el, i){
      markBrandKitTarget(el, 'brand-type-' + i, 'container');
      markBrandKitTarget(el.querySelector('.type-label'), 'brand-type-label-' + i, 'text');
      markBrandKitTarget(el.querySelector('.type-font'), 'brand-type-font-' + i, 'text');
      markBrandKitTarget(el.querySelector('.type-sample'), 'brand-type-sample-' + i, 'text');
    });
    markBrandKitOne('.palette', 'brand-palette', 'container');
    Array.prototype.forEach.call(document.querySelectorAll('.swatch'), function(el, i){
      markBrandKitTarget(el, 'brand-color-' + i, 'container');
      markBrandKitTarget(el.querySelector('.hex'), 'brand-color-hex-' + i, 'text');
      markBrandKitTarget(el.querySelector('.swatch-name'), 'brand-color-name-' + i, 'text');
      markBrandKitTarget(el.querySelector('.swatch-role'), 'brand-color-role-' + i, 'text');
      markBrandKitTarget(el.querySelector('.swatch-usage'), 'brand-color-usage-' + i, 'text');
    });
    markBrandKitOne('.voice-tone', 'brand-voice-tone', 'text');
    markBrandKitOne('.vocab .use .v', 'brand-voice-vocab-use', 'text');
    markBrandKitOne('.vocab .avoid .v', 'brand-voice-vocab-avoid', 'text');
    Array.prototype.forEach.call(document.querySelectorAll('.chips .chip'), function(el, i){ markBrandKitTarget(el, 'brand-voice-adjective-' + i, 'text'); });
    Array.prototype.forEach.call(document.querySelectorAll('.pillars li span:last-child'), function(el, i){ markBrandKitTarget(el, 'brand-voice-pillar-' + i, 'text'); });
    markBrandKitOne('.imagery', 'brand-imagery-card', 'container');
    markBrandKitOne('.imagery p:first-child', 'brand-imagery-style', 'text');
    markBrandKitOne('.gallery', 'brand-images-section', 'container');
    Array.prototype.forEach.call(document.querySelectorAll('.shot'), function(el, i){
      markBrandKitTarget(el, 'brand-image-' + i, 'container');
      markBrandKitTarget(el.querySelector('img'), 'brand-image-img-' + i, 'image');
      markBrandKitTarget(el.querySelector('.shot-cap'), 'brand-image-caption-' + i, 'text');
      markBrandKitTarget(el.querySelector('.shot-kind'), 'brand-image-kind-' + i, 'text');
    });
    markBrandKitOne('.ds-frame-wrap', 'brand-system-section', 'container');
    markBrandKitOne('.assets', 'brand-assets-section', 'container');
    Array.prototype.forEach.call(document.querySelectorAll('.asset'), function(el, i){
      markBrandKitTarget(el, 'brand-asset-' + i, 'container');
      markBrandKitTarget(el.querySelector('.asset-name'), 'brand-asset-name-' + i, 'text');
      markBrandKitTarget(el.querySelector('.asset-desc'), 'brand-asset-desc-' + i, 'text');
    });
  }
  function isDiscoveryTarget(el){
    return !!(el && el.matches && el.matches(discoverySelector));
  }
  function isTextLeaf(el){
    var text = (el.textContent || '').trim();
    if (!text) return false;
    return el.children.length === 0 && !el.matches(${JSON.stringify(NON_TEXT_TARGETS)});
  }
  function inferKind(el){
    var explicit = el.getAttribute('data-od-edit');
    if (explicit) return explicit;
    var tag = el.tagName ? el.tagName.toLowerCase() : '';
    if (tag === 'a') return 'link';
    if (tag === 'img') return 'image';
    if (isTextLeaf(el)) return 'text';
    return 'container';
  }
  function labelFor(el, id, kind){
    var explicit = el.getAttribute('data-od-label');
    if (explicit) return explicit;
    var tag = el.tagName ? el.tagName.toLowerCase() : 'element';
    var text = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    if (text) return text.slice(0, 42);
    if (kind === 'image') return el.getAttribute('alt') || id;
    if (id.indexOf(${JSON.stringify(MANUAL_EDIT_RUNTIME_TARGET_PREFIX)}) === 0) return el.id || el.getAttribute('class') || tag;
    return tag + ' #' + id;
  }
  function attrsFor(el){
    var attrs = {};
    for (var i = 0; i < el.attributes.length; i++) {
      var attr = el.attributes[i];
      if (!attr || attr.name.indexOf('data-od-runtime') === 0 || attr.name === 'data-od-edit-selected' || attr.name === 'data-od-edit-state') continue;
      attrs[attr.name] = attr.value;
    }
    return attrs;
  }
  ${styleBindingsScript}
  ${interactionBridgeScript}
  function stylesFor(el, bindings){
    var computed = window.getComputedStyle(el);
    var styles = {};
    styleProps.forEach(function(prop){
      var inline = el.style[prop];
      if (!inline && el.style.length) inline = fieldDeclaration(el.style, prop)?.binding;
      styles[prop] = inline || computed[prop] || '';
    });
    if (bindings) bindings(el, computed, styles);
    // A shorthand var() may resolve to a color or to an image. Do not
    // mistake a color token for an image (or display an image as the base).
    if (computed.backgroundImage === 'none') styles.backgroundImage = 'none';
    else if (styles.backgroundImage && styles.backgroundImage === styles.backgroundColor) {
      styles.backgroundColor = computed.backgroundColor;
    }
    return styles;
  }
  function rectFor(el){
    if (!el || !el.getBoundingClientRect) return null;
    var rect = el.getBoundingClientRect();
    return {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    };
  }
  function computedSummaryFor(el){
    var computed = window.getComputedStyle(el);
    return {
      display: computed.display || '',
      position: computed.position || '',
      fontFamily: computed.fontFamily || '',
      fontSize: computed.fontSize || '',
      fontWeight: computed.fontWeight || '',
      lineHeight: computed.lineHeight || '',
      letterSpacing: computed.letterSpacing || '',
      color: computed.color || '',
      backgroundColor: computed.backgroundColor || '',
      borderColor: computed.borderColor || '',
      borderRadius: computed.borderRadius || '',
      padding: computed.padding || '',
      margin: computed.margin || ''
    };
  }
  function siblingRectsFor(el){
    var parent = el && el.parentElement;
    if (!parent) return [];
    return Array.prototype.slice.call(parent.children)
      .filter(function(child){ return child !== el && !isHostNode(child); })
      .map(rectFor)
      .filter(Boolean)
      .slice(0, 24);
  }
  function alignmentGuidesFor(rect, parentRect){
    var guides = [];
    if (!rect) return guides;
    guides.push({ orientation: 'vertical', position: rect.x, label: 'left' });
    guides.push({ orientation: 'vertical', position: rect.x + Math.round(rect.width / 2), label: 'center' });
    guides.push({ orientation: 'vertical', position: rect.x + rect.width, label: 'right' });
    guides.push({ orientation: 'horizontal', position: rect.y, label: 'top' });
    guides.push({ orientation: 'horizontal', position: rect.y + Math.round(rect.height / 2), label: 'middle' });
    guides.push({ orientation: 'horizontal', position: rect.y + rect.height, label: 'bottom' });
    if (parentRect) {
      guides.push({ orientation: 'vertical', position: parentRect.x + Math.round(parentRect.width / 2), label: 'parent center' });
      guides.push({ orientation: 'horizontal', position: parentRect.y + Math.round(parentRect.height / 2), label: 'parent middle' });
    }
    return guides;
  }
  function measurementsFor(rect, parentRect, siblings){
    var measurements = [];
    if (!rect || !parentRect) return measurements;
    measurements.push({
      label: 'left',
      value: Math.max(0, Math.round(rect.x - parentRect.x)),
      orientation: 'horizontal',
      from: parentRect,
      to: rect
    });
    measurements.push({
      label: 'top',
      value: Math.max(0, Math.round(rect.y - parentRect.y)),
      orientation: 'vertical',
      from: parentRect,
      to: rect
    });
    measurements.push({
      label: 'right',
      value: Math.max(0, Math.round(parentRect.x + parentRect.width - rect.x - rect.width)),
      orientation: 'horizontal',
      from: rect,
      to: parentRect
    });
    measurements.push({
      label: 'bottom',
      value: Math.max(0, Math.round(parentRect.y + parentRect.height - rect.y - rect.height)),
      orientation: 'vertical',
      from: rect,
      to: parentRect
    });
    var nearest = (siblings || [])
      .map(function(sibling){
        var horizontalGap = sibling.x >= rect.x + rect.width
          ? sibling.x - rect.x - rect.width
          : rect.x >= sibling.x + sibling.width
            ? rect.x - sibling.x - sibling.width
            : null;
        var verticalGap = sibling.y >= rect.y + rect.height
          ? sibling.y - rect.y - rect.height
          : rect.y >= sibling.y + sibling.height
            ? rect.y - sibling.y - sibling.height
            : null;
        var gap = horizontalGap !== null ? horizontalGap : verticalGap;
        return gap === null ? null : { sibling: sibling, gap: Math.round(gap), orientation: horizontalGap !== null ? 'horizontal' : 'vertical' };
      })
      .filter(Boolean)
      .sort(function(a, b){ return a.gap - b.gap; })[0];
    if (nearest) {
      measurements.push({
        label: 'nearest',
        value: Math.max(0, nearest.gap),
        orientation: nearest.orientation,
        from: rect,
        to: nearest.sibling
      });
    }
    return measurements;
  }
  function isLayoutContainer(el){
    var display = window.getComputedStyle(el).display || '';
    if (display.indexOf('flex') >= 0 || display.indexOf('grid') >= 0) return true;
    return hasOwnDisplayHiddenState(el) && inferKind(el) === 'container';
  }
  function hasOwnDisplayHiddenState(el){
    var computed = window.getComputedStyle(el);
    return computed.display === 'none' || el.hasAttribute('hidden');
  }
  function hasHiddenAncestorDisplayState(el){
    var node = el;
    while (node && node !== document.documentElement) {
      if (hasOwnDisplayHiddenState(node)) return true;
      node = node.parentElement;
    }
    return false;
  }
  function isHiddenTarget(el, rect){
    var targetVisibility = window.getComputedStyle(el).visibility;
    if (targetVisibility === 'hidden' || targetVisibility === 'collapse') return true;
    return hasHiddenAncestorDisplayState(el);
  }
  function targetFrom(el, includeOuterHtml, bindings){
    // A modal can itself be inspected. Its guide labels and handles are not
    // authored text or HTML, so read content from a clean copy in that case.
    var content = el;
    if (surfaceGuides && el.contains(surfaceGuides)) {
      content = el.cloneNode(true);
      content.querySelector('[data-od-edit-guides-layer]')?.remove();
    }
    var rect = el.getBoundingClientRect();
    var ownRect = rectFor(el);
    var parentRect = rectFor(el.parentElement);
    var siblingRects = siblingRectsFor(el);
    var kind = inferKind(content);
    var id = stableId(el);
    var hidden = isHiddenTarget(el, rect);
    var fields = {};
    if (kind === 'link') {
      fields.text = (content.textContent || '').trim();
      fields.href = el.getAttribute('href') || '';
    } else if (kind === 'image') {
      fields.src = el.getAttribute('src') || '';
      fields.alt = el.getAttribute('alt') || '';
    } else {
      fields.text = (content.textContent || '').trim();
    }
    return {
      id: id,
      kind: kind,
      label: labelFor(content, id, kind),
      tagName: el.tagName ? el.tagName.toLowerCase() : 'element',
      className: el.getAttribute('class') || '',
      text: (content.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 180),
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      fields: fields,
      attributes: attrsFor(el),
      styles: stylesFor(el, bindings),
      computedSummary: computedSummaryFor(el),
      parentRect: parentRect,
      siblingRects: siblingRects,
      measurements: measurementsFor(ownRect, parentRect, siblingRects),
      alignmentGuides: alignmentGuidesFor(ownRect, parentRect),
      isLayoutContainer: isLayoutContainer(el),
      isHidden: hidden,
      outerHtml: includeOuterHtml ? (content.outerHTML || '').replace(/\\sdata-od-runtime-id="[^"]*"/g, '').replace(/\\sdata-od-source-path="[^"]*"/g, '').replace(/\\sdata-od-id="path-[^"]*"/g, '').replace(/\\sdata-od-edit-(selected|state)="[^"]*"/g, '') : ''
    };
  }
  function allTargets(bindings){
    annotateBrandKitRuntimeTargets();
    var nodes = document.body ? document.body.querySelectorAll(discoverySelector) : [];
    var targets = [];
    for (var i = 0; i < nodes.length; i++) {
      var rect = nodes[i].getBoundingClientRect();
      if (!isEditableTarget(nodes[i])) continue;
      if (!isHiddenTarget(nodes[i], rect) && (rect.width < 4 || rect.height < 4)) continue;
      targets.push(targetFrom(nodes[i], false, bindings));
    }
    return targets;
  }
  var treeLabel = '▾';
  function postLocalTree(id, anchor){
    var selected = findById(id);
    if (!selected || !selected.parentElement || !enabled || id !== selectedTargetId) return;
    var nodes = [];
    function visit(el, depth){
      if (isHostNode(el)) return;
      if (isEditableTarget(el)) {
        var key = stableId(el);
        nodes.push({ id:key, depth:depth, tag:el.tagName.toLowerCase(),
          label:labelFor(el, key, inferKind(el)).slice(0, 80) });
        depth++;
      }
      for (var child = el.firstElementChild; child; child = child.nextElementSibling) visit(child, depth);
    }
    visit(selected.parentElement, 0);
    window.parent.postMessage({ type:'od-edit-tree', id:id, nodes:nodes, anchor:anchor }, '*');
  }
  ${variableOriginsScript}
  function postTargets(){
    // Nested targets are inspected on demand. The parent does not consume a child inventory.
    if (!enabled || nestedEditFrame) return;
    window.parent.postMessage({ type: 'od-edit-targets', targets: withStyleBindings(allTargets) }, '*');
  }
  var lastHoverId = null;
  var lastHoverEl = null;
  // Hover-guides memory: which element's guides were rendered last and when
  // the hover was cleared. Survives od-edit-hover-reset so the host can ask
  // for the guides back (od-edit-guides-restore) right before a capture —
  // reaching a toolbar button always clears the live hover first.
  var guidesMemoryEl = null;
  var guidesMemoryId = null;
  var guidesMemoryClearedAt = 0;
  var guidesEnabled = true;
  var selectedTargetId = null;
  var selectedNode = null;
  var nestedStyles = {}, nestedScopes = {}, nestedSheet;
  var syncNested = ${syncNestedOverrides.toString()};
  function refreshNestedOverrides(){
    if (!nestedSheet) {
      nestedSheet = document.createElement('style');
      document.head.appendChild(nestedSheet);
    }
    syncNested(nestedStyles, nestedScopes, nestedSheet, uniqueRuntimeElement);
  }
  if (nestedEditFrame && window.MutationObserver) {
    var pendingReconcile = false;
    new MutationObserver(function(changes){
      if (pendingReconcile || (!nestedSheet && !(enabled && selectedTargetId))) return;
      if (changes.every(function(change){ return change.target.closest?.(hostNodeSelector); })) return;
      pendingReconcile = true;
      requestAnimationFrame(function(){
        pendingReconcile = false;
        if (nestedSheet) refreshNestedOverrides();
        if (!enabled || !selectedTargetId) return;
        var id = selectedTargetId;
        var next = findById(id);
        // A positional path provides no evidence that a replacement is the same item.
        if (!next || (id.startsWith('runtime:body > ') && next !== selectedNode)) {
          releaseSelection();
          window.parent.postMessage({type:'od-edit-selection-lost', id:id}, '*');
          return;
        }
        if (next !== selectedNode) {
          var state = selectedNode?.getAttribute('data-od-edit-state') || 'normal';
          finishActiveTextEdit(true);
          setSelectedTarget(id);
          watchVariables(next);
          postVariables(next, id);
          inspectInteraction(next, id, state);
        } else renderSelectedChromeForCurrent();
      });
    }).observe(document.body || document.documentElement, {childList:true, subtree:true, attributeFilter:nestedKeys});
  }
  ${layoutDragScript(runtimeOnly)}
  // The same controls that need Alt to comment need Alt to interact in edit mode.
  // Keep selection and the live document intact while hiding editor chrome.
  var interacting = false;
  var editPointer = (${COMMENT_POINTER_FACTORY})(document, null, false, {
    hint: '按住 {key} 可交互',
    ignore: hostNodeSelector + ',[data-od-editing="true"]',
    onAlt: function(pressed, point){
      if (pressed === interacting) return;
      interacting = pressed;
      document.documentElement.toggleAttribute('data-od-edit-interacting', pressed);
      clearHoverTracking();
      if (pressed) {
        cancelDrag();
        clearGuidesLayer();
      } else if (enabled) {
        var hovered = point && point.target.isConnected && !activeTextEdit && closestTarget(point);
        if (hovered) postHoverTarget(hovered);
        else renderSelectedChromeForCurrent();
      }
    }
  });
  editPointer.setEnabled(enabled);
  // Layout drag sees the gesture first. Keep page controls from opening on
  // pointerdown or taking focus before the editor receives the click.
  function guardEditGesture(ev){
    if (!enabled || ev.altKey || ev.button !== 0 || ev.target.closest?.(hostNodeSelector)
      || ev.target.closest?.('[data-od-editing="true"]')) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }
  ['pointerdown','pointerup','mousedown','mouseup','dblclick'].forEach(function(type){
    document.addEventListener(type, guardEditGesture, true);
  });
  function clearHoverTracking(){
    if (lastHoverEl) guidesMemoryClearedAt = Date.now();
    lastHoverId = null;
    lastHoverEl = null;
  }
  var surfaceGuides = null;
  function guideSurface(el){
    if (!el || !HTMLElement.prototype.showPopover) return null;
    return el.closest(':modal, :popover-open');
  }
  function ensureGuidesLayer(surface){
    var layer = document.querySelector('[data-od-edit-guides-layer]');
    if (!layer) {
      layer = document.createElement('div');
      layer.setAttribute('data-od-edit-guides-layer', 'true');
    }
    // Keep the layer menu inside the modal's non-inert subtree. A manual
    // popover escapes the surface's clipping and preserves viewport coordinates.
    var host = surface || document.body;
    surfaceGuides = surface ? layer : null;
    if (layer.parentElement !== host) {
      layer.removeAttribute('popover');
      host.appendChild(layer);
    }
    if (surface && !interacting && !layer.matches(':popover-open')) {
      layer.setAttribute('popover', 'manual');
      layer.showPopover();
    }
    return layer;
  }
  function clearGuidesLayer(){
    dragOutline = null;
    surfaceGuides = null;
    clearGrabCursor();
    var layer = document.querySelector('[data-od-edit-guides-layer]');
    if (!layer) return;
    layer.replaceChildren();
    if (layer.hasAttribute('popover')) layer.remove();
  }
  document.addEventListener('beforetoggle', function(ev){
    if (!surfaceGuides || ev.newState !== 'closed') return;
    if (ev.target !== surfaceGuides && ev.target.contains(surfaceGuides)) {
      clearHoverTracking();
      clearGuidesLayer();
    }
  }, true);
  function addGuideNode(layer, className, style, text){
    var node = document.createElement('div');
    node.className = className;
    Object.keys(style || {}).forEach(function(key){ node.style[key] = style[key]; });
    if (text) node.textContent = text;
    layer.appendChild(node);
    return node;
  }
  function renderBox(layer, target, mode){
    if (!target || !target.rect) return;
    var rect = target.rect;
    addGuideNode(layer, 'od-edit-guide-box od-edit-guide-box-' + mode, {
      left: rect.x + 'px',
      top: rect.y + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px'
    });
  }
  function renderSelectedChrome(layer, el){
    var target = targetFrom(el, false);
    if (target.isHidden) { dragOutline = null; return; }
    dragOutline = { el: el, rect: target.rect };
    renderBox(layer, target, 'selected');
    var label = addGuideNode(layer, 'od-edit-guide-label', {
      left: Math.max(2, target.rect.x) + 'px',
      top: Math.max(2, target.rect.y - 22) + 'px'
    });
    var name = document.createElement('span');
    name.textContent = target.label || target.tagName;
    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = '▾';
    button.setAttribute('aria-label', treeLabel);
    // The editor menu is outside custom dropdowns. Don't let a press on it
    // dismiss the dropdown through a document-level outside-click listener.
    button.addEventListener('pointerdown', function(ev){
      ev.preventDefault();
      ev.stopPropagation();
    });
    button.addEventListener('click', function(ev){
      ev.stopPropagation();
      postLocalTree(target.id, rectFor(button));
    });
    label.append(name, button);
    var rect = target.rect;
    var points = [
      [rect.x, rect.y],
      [rect.x + rect.width / 2, rect.y],
      [rect.x + rect.width, rect.y],
      [rect.x, rect.y + rect.height / 2],
      [rect.x + rect.width, rect.y + rect.height / 2],
      [rect.x, rect.y + rect.height],
      [rect.x + rect.width / 2, rect.y + rect.height],
      [rect.x + rect.width, rect.y + rect.height]
    ];
    for (var i = 0; i < points.length; i++) {
      addGuideNode(layer, 'od-edit-guide-handle', {
        left: Math.round(points[i][0]) + 'px',
        top: Math.round(points[i][1]) + 'px'
      });
    }
  }
  function renderSelectedChromeForCurrent(){
    if (!enabled || !selectedTargetId) {
      clearGuidesLayer();
      return;
    }
    var selectedEl = findById(selectedTargetId);
    if (!selectedEl) {
      clearGuidesLayer();
      return;
    }
    var layer = ensureGuidesLayer(guideSurface(selectedEl));
    layer.replaceChildren();
    renderSelectedChrome(layer, selectedEl);
  }
  function rectCenter(rect){
    return {
      x: Math.round(rect.x + rect.width / 2),
      y: Math.round(rect.y + rect.height / 2)
    };
  }
  function addRelationMeasurement(layer, selectedRect, hoverRect){
    var selectedCenter = rectCenter(selectedRect);
    var hoverCenter = rectCenter(hoverRect);
    var horizontalGap = null;
    var verticalGap = null;
    if (hoverRect.x >= selectedRect.x + selectedRect.width) {
      horizontalGap = {
        value: Math.round(hoverRect.x - selectedRect.x - selectedRect.width),
        x1: selectedRect.x + selectedRect.width,
        x2: hoverRect.x,
        y: hoverCenter.y
      };
    } else if (selectedRect.x >= hoverRect.x + hoverRect.width) {
      horizontalGap = {
        value: Math.round(selectedRect.x - hoverRect.x - hoverRect.width),
        x1: hoverRect.x + hoverRect.width,
        x2: selectedRect.x,
        y: hoverCenter.y
      };
    }
    if (hoverRect.y >= selectedRect.y + selectedRect.height) {
      verticalGap = {
        value: Math.round(hoverRect.y - selectedRect.y - selectedRect.height),
        y1: selectedRect.y + selectedRect.height,
        y2: hoverRect.y,
        x: hoverCenter.x
      };
    } else if (selectedRect.y >= hoverRect.y + hoverRect.height) {
      verticalGap = {
        value: Math.round(selectedRect.y - hoverRect.y - hoverRect.height),
        y1: hoverRect.y + hoverRect.height,
        y2: selectedRect.y,
        x: hoverCenter.x
      };
    }
    var chosen = horizontalGap && (!verticalGap || horizontalGap.value <= verticalGap.value)
      ? { orientation: 'horizontal', gap: horizontalGap }
      : verticalGap
        ? { orientation: 'vertical', gap: verticalGap }
        : null;
    if (!chosen) {
      return;
    }
    if (chosen.orientation === 'horizontal') {
      var hg = chosen.gap;
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-h od-edit-guide-line-distance', {
        left: Math.min(hg.x1, hg.x2) + 'px',
        top: hg.y + 'px',
        width: Math.abs(hg.x2 - hg.x1) + 'px'
      });
      addGuideNode(layer, 'od-edit-guide-measure', {
        left: Math.max(6, Math.min(window.innerWidth - 72, Math.min(hg.x1, hg.x2) + Math.abs(hg.x2 - hg.x1) / 2 - 18)) + 'px',
        top: Math.max(6, Math.min(window.innerHeight - 24, hg.y + 8)) + 'px'
      }, hg.value + 'px');
    } else {
      var vg = chosen.gap;
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-v od-edit-guide-line-distance', {
        left: vg.x + 'px',
        top: Math.min(vg.y1, vg.y2) + 'px',
        height: Math.abs(vg.y2 - vg.y1) + 'px'
      });
      addGuideNode(layer, 'od-edit-guide-measure', {
        left: Math.max(6, Math.min(window.innerWidth - 72, vg.x + 8)) + 'px',
        top: Math.max(6, Math.min(window.innerHeight - 24, Math.min(vg.y1, vg.y2) + Math.abs(vg.y2 - vg.y1) / 2 - 10)) + 'px'
      }, vg.value + 'px');
    }
  }
  function renderReferenceGuides(layer, rect){
    [rect.x, rect.x + rect.width].forEach(function(x){
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-v od-edit-guide-line-reference', {
        left: x + 'px',
        top: '0px',
        height: window.innerHeight + 'px'
      });
    });
    [rect.y, rect.y + rect.height].forEach(function(y){
      addGuideNode(layer, 'od-edit-guide-line od-edit-guide-line-h od-edit-guide-line-reference', {
        left: '0px',
        top: y + 'px',
        width: window.innerWidth + 'px'
      });
    });
  }
  function renderHoverRelation(hoverTarget, hoverEl){
    if (!enabled || !guidesEnabled || !hoverTarget || !hoverTarget.rect) {
      renderSelectedChromeForCurrent();
      return;
    }
    var selectedEl = selectedTargetId ? findById(selectedTargetId) : null;
    if (selectedEl && stableId(selectedEl) === hoverTarget.id) {
      // Hovering the selected element itself: the selection outline already
      // marks it, and self-relative guides would only double-draw.
      renderSelectedChromeForCurrent();
      return;
    }
    var hoverSurface = guideSurface(hoverEl);
    var selectedSurface = guideSurface(selectedEl);
    if (hoverSurface && hoverSurface !== selectedSurface) selectedEl = null;
    var layer = ensureGuidesLayer(hoverSurface || selectedSurface);
    layer.replaceChildren();
    renderReferenceGuides(layer, hoverTarget.rect);
    if (selectedEl) {
      renderSelectedChrome(layer, selectedEl);
    }
    renderBox(layer, hoverTarget, 'hover');
    if (selectedEl) {
      addRelationMeasurement(layer, targetFrom(selectedEl, false).rect, hoverTarget.rect);
    }
  }
  function postHoverTarget(el){
    if (!enabled || !el) return;
    var id = stableId(el);
    if (id === lastHoverId) return;
    lastHoverId = id;
    lastHoverEl = el;
    guidesMemoryEl = el;
    guidesMemoryId = id;
    var target = targetFrom(el, true);
    renderHoverRelation(target, el);
    window.parent.postMessage({ type: 'od-edit-hover', target: target }, '*');
    window.parent.postMessage({ type: 'od-edit-inspect-hover', target: target }, '*');
  }
  function renderHoverRelationOnly(el){
    if (!enabled || !el) return;
    var id = stableId(el);
    if (id === lastHoverId) return;
    lastHoverId = id;
    lastHoverEl = el;
    guidesMemoryEl = el;
    guidesMemoryId = id;
    renderHoverRelation(targetFrom(el, false), el);
  }
  function clearSelectedTarget(){
    var selected = document.querySelectorAll('[data-od-edit-selected]');
    for (var i = 0; i < selected.length; i++) selected[i].removeAttribute('data-od-edit-selected');
  }
  function releaseSelection(){
    // A click in another frame never reaches this document's click handler.
    // Finish inline text here so a later click can select the same node again.
    finishActiveTextEdit(true);
    setSelectedTarget(null);
    watchVariables(null);
    clearHoverTracking();
    clearGuidesLayer();
  }
  function setSelectedTarget(id){
    if (id !== selectedTargetId) { clearPaintPreview(); clearGrabCursor(); restoreInteraction(); }
    clearSelectedTarget();
    selectedTargetId = id || null;
    selectedNode = id ? findById(id) : null;
    if (!id) return;
    var el = selectedNode;
    if (el) el.setAttribute('data-od-edit-selected', 'true');
    renderSelectedChromeForCurrent();
  }
  function closestTarget(event){
    annotateBrandKitRuntimeTargets();
    var el = event.target;
    while (el && el !== document.documentElement) {
      if (el !== document.body && el !== document.documentElement && isEditableTarget(el)) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }
  function caretRangeFromClick(clickEvent){
    try {
      if (document.caretPositionFromPoint) {
        var position = document.caretPositionFromPoint(clickEvent.clientX, clickEvent.clientY);
        if (!position) return null;
        var positionRange = document.createRange();
        positionRange.setStart(position.offsetNode, position.offset);
        positionRange.collapse(true);
        return positionRange;
      }
      if (document.caretRangeFromPoint) {
        return document.caretRangeFromPoint(clickEvent.clientX, clickEvent.clientY);
      }
    } catch (e) {}
    return null;
  }
  function placeCaretFromClick(clickEvent, el){
    var range = caretRangeFromClick(clickEvent);
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    try {
      var sel = window.getSelection();
      if (!sel) return;
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) {}
  }
  var guard = window.__odEditGuard || null;
  // A single in-flight inline text edit. The session is deliberately NOT tied
  // to iframe blur: moving the pointer to the host's floating inspector blurs
  // the iframe, and committing/ending on blur is exactly the #3646 focus-loss
  // bug. The session ends only on an explicit action — Enter, Escape, picking
  // another target, clicking empty background, leaving edit mode, or an
  // od-edit-text-finish message from the host.
  var activeTextEdit = null;
  function postTextSession(el, active, extra){
    if (!el) return;
    window.parent.postMessage(Object.assign({
      type: 'od-edit-text-session',
      id: stableId(el),
      active: !!active
    }, extra || {}), '*');
  }
  function finishActiveTextEdit(commit){
    if (!activeTextEdit) return false;
    var session = activeTextEdit;
    activeTextEdit = null;
    var el = session.el;
    el.removeAttribute('contenteditable');
    el.removeAttribute('data-od-editing');
    el.removeEventListener('keydown', session.onKey);
    el.removeEventListener('input', session.onInput);
    el.removeEventListener('compositionend', session.onInput);
    if (guard) guard.editingEl = null;
    // A framework may recycle the same DOM node for a different row while
    // the editor is open. Only commit the original session's own input.
    var recycled = nestedEditFrame && findById(session.id) !== el;
    var value = (recycled ? session.lastInput : el.textContent || '').trim();
    var changed = value !== session.originalText.trim();
    if (!recycled) syncLiveOverride('text', session.id, commit ? value : session.originalText);
    if (commit && changed) {
      window.parent.postMessage({
        type: 'od-edit-text-commit',
        id: session.id,
        value: value
      }, '*');
    } else if (!commit) {
      if (!recycled) el.textContent = session.originalText;
      if (session.drafted) window.parent.postMessage({ type: 'od-edit-text-draft', id: session.id, value: session.originalText }, '*');
    }
    postTextSession(el, false, { id: session.id, committed: !!commit, changed: changed });
    return true;
  }
  function makeEditable(el, clickEvent){
    if (!el) return;
    if (activeTextEdit && activeTextEdit.el === el) {
      placeCaretFromClick(clickEvent, el);
      return;
    }
    if (activeTextEdit) finishActiveTextEdit(true);
    if (el.getAttribute('contenteditable') === 'true') return;
    var originalText = el.textContent || '';
    var editId = stableId(el);
    setSelectedTarget(editId);
    el.setAttribute('contenteditable', 'plaintext-only');
    el.setAttribute('data-od-editing', 'true');
    if (guard) guard.editingEl = el;
    try { el.focus(); } catch (e) {}
    placeCaretFromClick(clickEvent, el);
    function onKey(ev){
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        finishActiveTextEdit(true);
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        finishActiveTextEdit(false);
      }
    }
    function onInput(ev){
      if (activeTextEdit) syncLiveOverride('text', editId, el.textContent || '');
      if (!activeTextEdit || ev.isComposing) return;
      activeTextEdit.drafted = true;
      activeTextEdit.lastInput = el.textContent || '';
      window.parent.postMessage({ type: 'od-edit-text-draft', id: editId, value: el.textContent || '' }, '*');
      renderSelectedChromeForCurrent();
    }
    clearGrabCursor();
    activeTextEdit = { el: el, id: editId, originalText: originalText, lastInput: originalText, onKey: onKey, onInput: onInput, drafted: false };
    el.addEventListener('keydown', onKey);
    el.addEventListener('input', onInput);
    el.addEventListener('compositionend', onInput);
    postTextSession(el, true);
  }
  function camelToKebab(name){ return String(name).replace(/[A-Z]/g, function(m){ return '-' + m.toLowerCase(); }); }
  function cssEscapeId(value){ if (typeof CSS !== 'undefined' && CSS.escape) return CSS.escape(value); return String(value).replace(/"/g, '\\\\"'); }
  // Previously saved applications observe DOM mutations and replay this JSON.
  // Update it before touching the live node so that replay cannot undo typing.
  function syncLiveOverride(group, id, value){
    if (!id || !id.startsWith('runtime:body ')) return;
    var node = document.getElementById('od-manual-edit-runtime-overrides');
    if (!node || node.type !== 'application/json') return;
    try {
      var data = JSON.parse(node.textContent);
      if (!data[group]) data[group] = {};
      if (data[group][id] === value) return;
      data[group][id] = value;
      node.textContent = JSON.stringify(data);
    } catch (_) { /* Leave unreadable application metadata intact. */ }
  }
  function findById(id){
    if (!id) return null;
    if (id === '__body__') return document.body;
    if (nestedEditFrame && id.startsWith('runtime:body ')) return uniqueRuntimeElement(id.slice(8));
    var el = document.querySelector('[data-od-id="' + cssEscapeId(id) + '"]')
          || document.querySelector('[data-od-runtime-id="' + cssEscapeId(id) + '"]')
          || document.querySelector('[' + sourcePathAttr + '="' + cssEscapeId(id) + '"]');
    if (el) return el;
    if (id.indexOf(${JSON.stringify(MANUAL_EDIT_RUNTIME_TARGET_PREFIX)}) === 0) return document.querySelector(id.slice(${MANUAL_EDIT_RUNTIME_TARGET_PREFIX.length}));
    if (typeof id === 'string' && id.indexOf('path-') === 0) {
      var parts = id.slice('path-'.length).split('-').map(function(s){ return Number(s); });
      var node = document.body;
      for (var i = 0; i < parts.length; i++) {
        if (!node) return null;
        var idx = parts[i];
        if (!Number.isInteger(idx) || idx < 0) return null;
        var children = Array.prototype.slice.call(node.children).filter(function(c){ return !isHostNode(c); });
        node = children[idx] || null;
      }
      return node;
    }
    return null;
  }
  // A paint session uses a temporary rule, leaving the authored inline styles
  // and the interaction stylesheet untouched until the picker closes.
  var paintPreview = null;
  function clearPaintPreview(){
    if (!paintPreview) return;
    paintPreview.el.removeAttribute('data-od-edit-paint');
    paintPreview.sheet.remove();
    paintPreview = null;
  }
  function previewPaint(id, styles){
    var el = styles && findById(id);
    if (paintPreview && paintPreview.el !== el) clearPaintPreview();
    if (!el) return;
    if (!paintPreview) {
      var sheet = document.createElement('style');
      sheet.setAttribute('data-od-edit-bridge-style', '');
      document.head.appendChild(sheet);
      sheet.sheet.insertRule(':is(#od-edit-paint,[data-od-edit-paint])[data-od-edit-paint] {}');
      el.setAttribute('data-od-edit-paint', '');
      paintPreview = {el:el, sheet:sheet};
    }
    var rule = paintPreview.sheet.sheet.cssRules[0].style;
    rule.cssText = '';
    for (var key of ['color','backgroundColor','backgroundImage','borderColor']) {
      if (styles[key]) rule.setProperty(camelToKebab(key), styles[key], 'important');
    }
  }
  function applyPreviewStyles(id, styles, version){
    var el = findById(id);
    if (!el) {
      window.parent.postMessage({ type: 'od-edit-preview-style-applied', id: id || '', version: Number(version) || 0, ok: false, error: 'Target not found' }, '*');
      return;
    }
    var keys = Object.keys(styles || {});
    try {
      var keyed = nestedEditFrame && !id.startsWith('runtime:body > ');
      var targetStyle = keyed ? document.createElement('div').style : el.style;
      if (keyed) targetStyle.cssText = nestedStyles[id.slice(8)] || '';
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var value = styles[key];
        var cssName = camelToKebab(key);
        if (typeof value !== 'string' || value.trim() === '') targetStyle.removeProperty(cssName);
        else targetStyle.setProperty(cssName, value.trim(), keyed ? 'important' : '');
      }
      if (keyed) {
        nestedStyles[id.slice(8)] = targetStyle.cssText;
        refreshNestedOverrides();
      }
      renderSelectedChromeForCurrent();
      window.parent.postMessage({ type: 'od-edit-preview-style-applied', id: id, version: Number(version) || 0, ok: true }, '*');
    } catch (e) {
      window.parent.postMessage({ type: 'od-edit-preview-style-applied', id: id, version: Number(version) || 0, ok: false, error: e && e.message ? String(e.message) : 'Could not apply preview styles' }, '*');
    }
  }
  window.addEventListener('message', function(ev){
    if (!ev.data || (nestedEditFrame && ev.source !== window.parent)) return;
    if (/^runtime:iframe#/.test(ev.data.id || ev.data.patch?.id || '')) {
      // The nested router selects the child. Release the parent selection
      // too, including guides which would otherwise return on resize.
      if (ev.source === window.parent && ev.data.type === 'od-edit-selected-target') {
        releaseSelection();
      }
      return;
    }
    if (ev.data.type === 'od-edit-modifiers' && ev.source === window.parent && enabled) {
      editPointer.setAlt(ev.data.altKey === true);
      return;
    }
    if (ev.data.type === 'od-edit-mode') {
      enabled = !!ev.data.enabled;
      editPointer.setEnabled(enabled, typeof ev.data.altHint === 'string' ? ev.data.altHint : '');
      if (ev.data.treeLabel) treeLabel = ev.data.treeLabel;
      document.documentElement.toggleAttribute('data-od-edit-mode', enabled);
      if (!enabled) {
        clearPaintPreview();
        restoreInteraction();
        cancelDrag();
        watchVariables(null);
        // Leaving edit mode commits the pending inline edit rather than
        // dropping it (the #3647 exit-path regression).
        finishActiveTextEdit(true);
        setSelectedTarget(null);
        clearGuidesLayer();
        // Re-entering Edit must treat the first pointerover as fresh. Keeping
        // lastHoverId here made the same element look deduplicated forever
        // after an exit -> enter cycle, so its green guides never came back.
        clearHoverTracking();
        guidesMemoryEl = null;
        guidesMemoryId = null;
        guidesMemoryClearedAt = 0;
      }
      if (enabled) setTimeout(postTargets, 0);
      return;
    }
    if (enabled && ev.source === window.parent && ev.data.type === 'od-edit-state-request' && ev.data.id === selectedTargetId) {
      inspectInteraction(findById(ev.data.id), ev.data.id, ev.data.state);
      return;
    }
    if (enabled && ev.source === window.parent && ev.data.type === 'od-edit-state-preview') {
      previewInteraction(findById(ev.data.id), ev.data);
      return;
    }
    if (ev.data.type === 'od-edit-request-tree') {
      postLocalTree(ev.data.id);
      return;
    }
    if (ev.data.type === 'od-edit-pick' && enabled) {
      var picked = findById(ev.data.id);
      if (!isEditableTarget(picked)) return;
      if (activeTextEdit) finishActiveTextEdit(true);
      picked.scrollIntoView?.({ block:'nearest', inline:'nearest' });
      selectElement(picked);
      return;
    }
    if (ev.data.type === 'od-edit-selected-target') {
      if (!ev.data.id) { releaseSelection(); return; }
      setSelectedTarget(ev.data.id);
      var selected = enabled && findById(ev.data.id);
      watchVariables(selected);
      if (selected) {
        postVariables(selected, ev.data.id);
        if (currentInteraction?.el !== selected) inspectInteraction(selected, ev.data.id, 'normal');
      }
      return;
    }
    if (ev.data.type === 'od-edit-guides-mode') {
      guidesEnabled = ev.data.enabled !== false;
      if (!guidesEnabled) renderSelectedChromeForCurrent();
      return;
    }
    if (ev.data.type === 'od-edit-capture-chrome') {
      document.documentElement.toggleAttribute('data-od-hide-edit-chrome', !!ev.data.hidden);
      return;
    }
    if (ev.data.type === 'od-edit-hover-reset') {
      // Host signals the cursor truly left the canvas, so the next pointerover
      // re-announces the hovered element (defeats the per-element dedupe) and
      // any hover guides stop lingering over the preview.
      clearHoverTracking();
      renderSelectedChromeForCurrent();
      return;
    }
    if (ev.data.type === 'od-edit-guides-restore') {
      // Re-renders the hover guides the user was looking at before the cursor
      // left the canvas (e.g. to reach a toolbar button) so a capture can
      // include them. Deliberately does NOT touch lastHoverEl and does NOT
      // post od-edit-hover: the host hover affordance stays dismissed and the
      // next od-edit-hover-reset cleanly clears the restored guides.
      var maxAge = Number(ev.data.maxAgeMs) || 0;
      var restored = false;
      var liveHoverEl = null;
      if (enabled && guidesEnabled) {
        liveHoverEl = lastHoverEl && lastHoverEl.isConnected ? lastHoverEl : null;
        var memoryEl = null;
        if (!liveHoverEl && guidesMemoryClearedAt && (!maxAge || Date.now() - guidesMemoryClearedAt <= maxAge)) {
          memoryEl = guidesMemoryEl && guidesMemoryEl.isConnected
            ? guidesMemoryEl
            : (guidesMemoryId ? findById(guidesMemoryId) : null);
        }
        var restoreEl = liveHoverEl || memoryEl;
        if (restoreEl) {
          renderHoverRelation(targetFrom(restoreEl, false), restoreEl);
          restored = true;
        }
      }
      // "live" tells the host the guides belong to a still-active hover (e.g.
      // a keyboard-triggered capture): clearing them afterwards would blank
      // the guides under the user's cursor, so the host must skip the clear.
      window.parent.postMessage({
        type: 'od-edit-guides-restore:result',
        id: ev.data.id || null,
        restored: restored,
        live: !!(restored && liveHoverEl)
      }, '*');
      return;
    }
    if (ev.data.type === 'od-edit-runtime-css' && ev.source === window.parent && !nestedEditFrame) {
      if (typeof ev.data.css !== 'string') return;
      var sheet = document.querySelector('style[data-od-manual-edit-runtime-overrides]');
      if (!ev.data.css) {
        if (sheet) sheet.remove();
      } else {
        if (!sheet) {
          sheet = document.createElement('style');
          sheet.setAttribute('data-od-manual-edit-runtime-overrides', '');
          document.head.appendChild(sheet);
        }
        sheet.textContent = ev.data.css;
      }
      postTargets();
      renderSelectedChromeForCurrent();
      return;
    }
    if (ev.data.type === 'od-edit-preview-style') {
      if (ev.data.paint) { previewPaint(ev.data.id, ev.data.styles); return; }
      applyPreviewStyles(ev.data.id, ev.data.styles || {}, ev.data.version);
      return;
    }
    if (ev.data.type === 'od-edit-preview-content') {
      var patch = ev.data.patch || {};
      var contentEl = findById(patch.id || '');
      if (!contentEl) return;
      if (patch.kind === 'set-outer-html') {
        if (ev.source !== window.parent || !patch.id.startsWith('runtime:body > ')) return;
        var template = document.createElement('template');
        template.innerHTML = patch.html.trim();
        if (template.content.children.length !== 1) return;
        var next = template.content.firstElementChild;
        if (!next.hasAttribute('data-od-id')) next.setAttribute('data-od-id', patch.id);
        syncLiveOverride('html', patch.id, patch.html);
        if (!contentEl.isEqualNode(next)) {
          contentEl.replaceWith(next);
          if (selectedTargetId === patch.id) setSelectedTarget(patch.id);
        }
      } else if (patch.kind === 'set-image') {
        syncLiveOverride('images', patch.id, {src: patch.src, alt: patch.alt});
        contentEl.setAttribute('src', patch.src);
        contentEl.setAttribute('alt', patch.alt);
      } else if (patch.kind === 'set-link') {
        syncLiveOverride('links', patch.id, {href: patch.href, text: patch.text});
        contentEl.setAttribute('href', patch.href);
        if (!contentEl.children.length) contentEl.textContent = patch.text;
        else {
          var walker = document.createTreeWalker(contentEl, 4);
          var texts = [];
          while (walker.nextNode()) if (walker.currentNode.nodeValue.trim()) texts.push(walker.currentNode);
          if (texts.length === 1) texts[0].nodeValue = patch.text;
        }
      }
      renderSelectedChromeForCurrent();
      return;
    }
    if (ev.data.type === 'od-edit-preview-text') {
      // Live text preview from the host panel's 文本 textarea — the counterpart
      // to od-edit-preview-style. Setting textContent on the (blurred, the host
      // textarea holds focus) element mirrors exactly what the set-text patch
      // will persist, so a newline typed in the panel shows immediately instead
      // of only after Save. Guarded to text leaves (no element children) so it
      // can never clobber nested markup — set-text rejects those anyway. When an
      // inline session is live on the same element, updating its textContent is
      // safe: the session commits the current textContent on save and restores
      // its own originalText on cancel, so both paths still reconcile.
      var ptEl = findById(ev.data.id || '');
      if (ptEl && ptEl !== document.body && ptEl.children.length === 0) {
        var nextText = String(ev.data.value == null ? '' : ev.data.value);
        syncLiveOverride('text', ev.data.id, nextText);
        if (ptEl.textContent !== nextText) ptEl.textContent = nextText;
        renderSelectedChromeForCurrent();
      }
      return;
    }
    if (ev.data.type === 'od-edit-text-finish') {
      if (!finishActiveTextEdit(ev.data.commit !== false) && typeof ev.data.id === 'string' && ev.data.id) {
        // A refreshed preview can be idle while the host still tracks the old session.
        window.parent.postMessage({ type: 'od-edit-text-session', id: ev.data.id, active: false }, '*');
      }
      return;
    }
  });
  document.addEventListener('click', function(ev){
    if (!enabled || ev.altKey) return;
    if (ev.target && ev.target.closest && ev.target.closest(hostNodeSelector)) return;
    if (justDragged) { justDragged = false; ev.preventDefault(); ev.stopPropagation(); return; }
    if (ev.target && ev.target.closest && ev.target.closest('[data-od-editing="true"]')) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    var el = closestTarget(ev);
    if (!el) {
      // Clicking empty canvas (no source-mapped ancestor) is the gesture for
      // page-level styles; commit any in-flight edit first so the host and
      // iframe stay in sync, then let the host decide whether to surface the
      // page-styles card.
      if (activeTextEdit) finishActiveTextEdit(true);
      window.parent.postMessage({ type: 'od-edit-background' }, '*');
      return;
    }
    // Switching to a different target commits the in-flight edit first, so the
    // previous edit is never silently dropped.
    if (activeTextEdit && activeTextEdit.el !== el) finishActiveTextEdit(true);
    var kind = selectElement(el);
    if ((kind === 'text' || kind === 'link') && (ev.detail === 2 || !editPointer.controlAt(el))) {
      makeEditable(el, ev);
      return;
    }
  }, true);
  function selectElement(el){
    var selectedTarget = selectionTarget(el);
    if (nestedEditFrame && findById(selectedTarget.id) !== el) {
      releaseSelection();
      window.parent.postMessage({ type: 'od-edit-background' }, '*');
      return;
    }
    setSelectedTarget(selectedTarget.id);
    window.parent.postMessage({ type: 'od-edit-select', target: selectedTarget }, '*');
    window.parent.postMessage({ type: 'od-edit-inspect-select', target: selectedTarget }, '*');
    return selectedTarget.kind;
  }
  function previewHtmlFileForLink(link){
    if (!link || link.hasAttribute('download')) return null;
    var target = String(link.getAttribute('target') || '').toLowerCase();
    if (target && target !== '_self') return null;
    var href = link.getAttribute('href');
    if (!href || href.charAt(0) === '#') return null;
    try {
      var baseUrl = new URL(document.baseURI || location.href);
      var nextUrl = new URL(href, baseUrl);
      if (nextUrl.origin !== baseUrl.origin) return null;
      var fileRoot = null;
      var projectMarker = '/api/projects/';
      var projectIndex = baseUrl.pathname.indexOf(projectMarker);
      if (projectIndex < 0) return null;
      var projectIdStart = projectIndex + projectMarker.length;
      var routeMarkerStart = baseUrl.pathname.indexOf('/', projectIdStart);
      if (routeMarkerStart < 0 || routeMarkerStart === projectIdStart) return null;
      var rawMarker = '/raw/';
      if (baseUrl.pathname.slice(routeMarkerStart, routeMarkerStart + rawMarker.length) === rawMarker) {
        fileRoot = baseUrl.pathname.slice(0, routeMarkerStart + rawMarker.length);
      } else {
        var previewMarker = '/preview/';
        if (baseUrl.pathname.slice(routeMarkerStart, routeMarkerStart + previewMarker.length) !== previewMarker) return null;
        var scopeStart = routeMarkerStart + previewMarker.length;
        var scopeEnd = baseUrl.pathname.indexOf('/', scopeStart);
        if (scopeEnd < 0 || scopeEnd === scopeStart) return null;
        fileRoot = baseUrl.pathname.slice(0, scopeEnd + 1);
      }
      if (nextUrl.pathname.indexOf(fileRoot) !== 0) return null;
      var fileName = decodeURIComponent(nextUrl.pathname.slice(fileRoot.length));
      if (
        !fileName ||
        fileName.charAt(0) === '/' ||
        fileName.split('/').some(function(part){ return !part || part === '.' || part === '..'; }) ||
        !/\\.html?$/i.test(fileName)
      ) return null;
      return { fileName: fileName, search: nextUrl.search || '', hash: nextUrl.hash || '' };
    } catch (_) {
      return null;
    }
  }
  // Let the page's own handlers (including document-level routers) cancel
  // navigation first. Only hand unhandled links to the host so a raw HTML
  // navigation cannot replace the preview document and its edit bridge.
  window.addEventListener('click', function(ev){
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
    if (enabled ? !ev.altKey : ev.altKey) return;
    var origin = ev.target;
    var link = origin && origin.closest ? origin.closest('a[href]') : null;
    var destination = previewHtmlFileForLink(link);
    if (!destination) return;
    ev.preventDefault();
    window.parent.postMessage({
      type: 'od:preview-open-file',
      fileName: destination.fileName,
      search: destination.search,
      hash: destination.hash
    }, '*');
  });
  document.addEventListener('pointerover', function(ev){
    if (!enabled || ev.altKey) return;
    if (ev.target.closest?.('[data-od-edit-guides-layer]')) return;
    // A drag in progress owns the overlay (selection chrome only); pointerover
    // must not surface hover reference guides that would clutter the move.
    if (dragPending && dragPending.started) return;
    // While editing, hovering must not retarget the inspector or surface a new
    // affordance — that's the other half of the #3646 instability. It should
    // still draw the selected-vs-hover spacing overlay, though.
    if (activeTextEdit) {
      var hoverEditEl = closestTarget(ev);
      if (!hoverEditEl) {
        clearHoverTracking();
        renderSelectedChromeForCurrent();
        return;
      }
      renderHoverRelationOnly(hoverEditEl);
      return;
    }
    if (ev.target && ev.target.closest && ev.target.closest('[data-od-editing="true"]')) return;
    var el = closestTarget(ev);
    if (!el) return;
    postHoverTarget(el);
  }, true);
  document.addEventListener('pointermove', function(ev){
    if (!enabled || ev.altKey) return;
    if (dragPending) { trackLayoutDrag(ev); return; }
    document.documentElement.toggleAttribute('data-od-layout-grab', !!edgeDragSource(ev));
    if (ev.target.closest?.('[data-od-edit-guides-layer]')) return;
    var hoveredEl = closestTarget(ev);
    if (activeTextEdit) {
      if (!hoveredEl || (activeTextEdit.el && stableId(activeTextEdit.el) === stableId(hoveredEl))) {
        clearHoverTracking();
        renderSelectedChromeForCurrent();
      }
      return;
    }
    if (!hoveredEl) {
      clearHoverTracking();
      renderSelectedChromeForCurrent();
      return;
    }
    // A toolbar toggle or iframe visibility swap can leave the pointer inside
    // the same DOM element without producing a fresh pointerover. Treat normal
    // movement as the recovery path; postHoverTarget keeps this cheap through
    // its stable-id dedupe during ordinary movement.
    postHoverTarget(hoveredEl);
  }, true);
  window.addEventListener('resize', function(){ postTargets(); renderSelectedChromeForCurrent(); });
  var hoverGuidesScrollScheduled = false;
  var scheduleGuideFrame = window.requestAnimationFrame
    ? window.requestAnimationFrame.bind(window)
    : function(cb){ return setTimeout(cb, 16); };
  // Guides are drawn in viewport (fixed) coordinates, so any scroll — page or
  // inner container — invalidates them; re-measure the tracked hover element.
  window.addEventListener('scroll', function(){
    if (!enabled || hoverGuidesScrollScheduled) return;
    hoverGuidesScrollScheduled = true;
    scheduleGuideFrame(function(){
      hoverGuidesScrollScheduled = false;
      if (!lastHoverEl) { renderSelectedChromeForCurrent(); return; }
      if (!lastHoverEl.isConnected) {
        lastHoverEl = null;
        renderSelectedChromeForCurrent();
        return;
      }
      renderHoverRelation(targetFrom(lastHoverEl, false), lastHoverEl);
    });
  }, true);
  // Double-tap Command screenshot hotkey (edit mode only). Keyboard focus can
  // live inside the sandboxed iframe, where the host's window listener never
  // hears the keys — detect here and delegate the capture to the host. Two
  // quick bare Meta taps trigger; any non-Meta key cancels (so ⌘C never
  // fires), and holding BOTH Meta keys is the module-capture chord owned by
  // the snapshot bridge, so it resets instead of triggering.
  // Registered on documentElement, NOT window/document: the keyboard guard
  // wraps window/document keydown listeners and suppresses them during inline
  // text editing, which would silently eat the hotkey exactly when the user
  // is editing a text element.
  var screenshotTap = { at: 0, left: false, right: false };
  document.documentElement.addEventListener('keydown', function(ev){
    if (!enabled) return;
    if (ev.key !== 'Meta') {
      screenshotTap.at = 0;
      return;
    }
    if (ev.code === 'MetaLeft') screenshotTap.left = true;
    if (ev.code === 'MetaRight') screenshotTap.right = true;
    if (ev.repeat) return;
    if (screenshotTap.left && screenshotTap.right) {
      screenshotTap.at = 0;
      return;
    }
    var now = Date.now();
    if (screenshotTap.at && now - screenshotTap.at <= 600) {
      screenshotTap.at = 0;
      window.parent.postMessage({ type: 'od-edit-screenshot-hotkey' }, '*');
    } else {
      screenshotTap.at = now;
    }
  }, true);
  document.documentElement.addEventListener('keyup', function(ev){
    if (ev.code === 'MetaLeft') screenshotTap.left = false;
    if (ev.code === 'MetaRight') screenshotTap.right = false;
  }, true);
  window.addEventListener('blur', function(){
    screenshotTap.at = 0;
    screenshotTap.left = false;
    screenshotTap.right = false;
  });
  function bootEditBridge(){
    annotateBrandKitRuntimeTargets();
    postTargets();
    var brandRoot = document.getElementById('root') || document.body;
    if (window.MutationObserver && brandRoot && document.getElementById('od-brand-payload')) {
      new MutationObserver(function(){ annotateBrandKitRuntimeTargets(); postTargets(); })
        .observe(brandRoot, { childList: true, subtree: true });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bootEditBridge);
  else setTimeout(bootEditBridge, 0);
  document.documentElement.toggleAttribute('data-od-edit-mode', enabled);
})();</script>`;
}

export function buildManualEditBridgeStyle(): string {
  return `<style data-od-edit-bridge-style>
html[data-od-edit-interacting] [data-od-edit-guides-layer] { display: none !important; }
/* Keep fixed-width documents reachable inside the reduced edit viewport. */
html[data-od-edit-mode] { overflow-x: auto !important; }
html[data-od-edit-mode] [data-od-edit-state] { transition: none !important; }
html[data-od-edit-mode] [data-od-edit-selected] {
  outline: none !important;
}
html[data-od-edit-mode] [data-od-editing="true"] {
  outline: none !important;
  cursor: text !important;
}
[data-od-edit-guides-layer] {
  position: fixed;
  inset: 0;
  z-index: 2147483646;
  pointer-events: none;
  font: 11px/1.2 Inter, system-ui, sans-serif;
}
[data-od-edit-guides-layer][popover] {
  margin: 0;
  padding: 0;
  border: 0;
  width: auto;
  height: auto;
  overflow: visible;
  background: transparent;
  box-shadow: none;
}
[data-od-edit-guides-layer][popover]::backdrop {
  background: transparent;
  pointer-events: none;
}
html[data-od-layout-grab], html[data-od-layout-grab] body, html[data-od-layout-grab] body * {
  cursor: grab !important;
}
html[data-od-layout-drag], html[data-od-layout-drag] body, html[data-od-layout-drag] body * {
  cursor: grabbing !important;
  user-select: none !important;
}
[data-od-edit-guides-layer] .od-edit-drop-zone {
  position: fixed;
  box-sizing: border-box;
  border: 1px dashed #635bff;
  background: rgb(99 91 255 / 6%);
}
[data-od-edit-guides-layer] .od-edit-drop-line {
  position: fixed;
  background: #635bff;
  border-radius: 2px;
  box-shadow: 0 0 0 1px white;
}
[data-od-edit-guides-layer] .od-edit-guide-box {
  position: fixed;
  border: 1px solid #635bff;
  box-sizing: border-box;
}
[data-od-edit-guides-layer] .od-edit-guide-box-hover {
  border-style: dashed;
}
[data-od-edit-guides-layer] .od-edit-guide-box-selected {
  border: 2px solid #635bff;
  background: rgb(99 91 255 / 5%);
}
[data-od-edit-guides-layer] .od-edit-guide-label {
  position: fixed;
  display: flex;
  align-items: center;
  max-width: 240px;
  white-space: nowrap;
  padding: 0 0 0 6px;
  border-radius: 3px;
  background: #635bff;
  color: #fff;
}
[data-od-edit-guides-layer] .od-edit-guide-label > span {
  overflow: hidden;
  text-overflow: ellipsis;
}
[data-od-edit-guides-layer] .od-edit-guide-label > button {
  all: unset;
  flex: none;
  pointer-events: auto;
  cursor: pointer;
  font: 14px/20px system-ui;
  text-align: center;
  width: 22px;
  color: white;
}
[data-od-edit-guides-layer] .od-edit-guide-label > button:is(:hover,:focus-visible) {
  background: rgb(255 255 255 / 20%);
}
[data-od-edit-guides-layer] .od-edit-guide-handle {
  position: fixed;
  width: 10px;
  height: 10px;
  margin-left: -5px;
  margin-top: -5px;
  border: 2px solid #635bff;
  border-radius: 999px;
  background: Canvas;
  box-sizing: border-box;
}
[data-od-edit-guides-layer] .od-edit-guide-line {
  position: fixed;
  background: color-mix(in srgb, var(--amber, var(--selected, var(--accent, CanvasText))) 70%, transparent);
}
[data-od-edit-guides-layer] .od-edit-guide-line-v {
  width: 1px;
}
[data-od-edit-guides-layer] .od-edit-guide-line-h {
  height: 1px;
}
[data-od-edit-guides-layer] .od-edit-guide-line-distance {
  background: var(--amber, var(--selected, var(--accent, CanvasText)));
}
[data-od-edit-guides-layer] .od-edit-guide-line-reference {
  background: color-mix(in srgb, var(--amber, var(--selected, var(--accent, CanvasText))) 36%, transparent);
}
[data-od-edit-guides-layer] .od-edit-guide-measure {
  position: fixed;
  padding: 3px 6px;
  border-radius: 4px;
  background: var(--amber, var(--selected, var(--accent, CanvasText)));
  color: var(--accent-contrast, Canvas);
  box-shadow: 0 5px 16px color-mix(in srgb, var(--selected, var(--accent, CanvasText)) 18%, transparent);
}
html[data-od-hide-edit-chrome] [data-od-edit-guides-layer],
html[data-od-hide-edit-chrome] [data-od-edit-selected],
html[data-od-hide-edit-chrome] [data-od-editing="true"] {
  opacity: 0 !important;
  box-shadow: none !important;
  outline-color: transparent !important;
}
</style>`;
}
