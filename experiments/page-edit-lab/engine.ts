type VueLocation = {
  file: string; open: number; original: string;
  sortable?: { parent: number; position: number; start: number; end: number };
  style?: { start: number; end: number; value: string };
  boundStyle?: boolean;
  text: { start: number; end: number; value: string }[];
};
type Sample = {
  name: string; note: string; html: string; mode: 'static' | 'hui' | 'vue';
  folder?: { id: string; entry: string; source: string };
  vue?: Record<string, VueLocation>;
};
type StyleKey = 'width' | 'height' | 'font-size' | 'color' | 'background-color';
type Value =
  | { mode: 'fixed' | 'ratio'; value: number }
  | { mode: 'color' | 'direct'; value: string }
  | { mode: 'variable'; value: string; fallback?: string }
  | { mode: 'fit' | 'fill' | 'fluid' };
type ElementEdit = { texts?: Record<number, string>; hidden?: boolean; variant?: string; size?: string; styles?: Partial<Record<StyleKey, Value>> };
type EditState = {
  elements: Record<string, ElementEdit>;
  orders: Record<string, { original: string[]; current: string[] }>;
  variables: Record<string, string>;
  tokenEdits?: Record<string, VariableEdit>;
};
type Target = { id: string; tag: string; title: string; depth: number; children: boolean; visible: boolean };
const marker = 'data-od-lab-node';
const huiVariants = ['default', 'primary', 'text'] as const;
const huiSizes = ['default', 'large', 'small', 'mini'] as const;
const styleKeys: StyleKey[] = ['width', 'height', 'font-size', 'color', 'background-color'];
const cleanState = (): EditState => ({ elements: {}, orders: {}, variables: {} });
const artifactCsp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";
const skipTags = 'script, style, link, meta, template, noscript, iframe, object, embed, svg *, source';
const selectable = 'main,section,article,div,aside,header,footer,nav,ul,ol,li,h1,h2,h3,h4,h5,h6,p,span,a,button,img,figure,figcaption,label,input,textarea,select,summary,details,blockquote,strong,small,table,thead,tbody,tr,td,th,dt,dd,el-button';
const variableName = /^--[\w\-\u0080-\uffff]+$/;
const variableAlias = /^var\(\s*(--[\w\-\u0080-\uffff]+)\s*(?:,\s*([^{};]*))?\)$/;

function documentFor(html: string) {
  return new DOMParser().parseFromString(html, 'text/html');
}
function serialize(doc: Document) {
  const type = doc.doctype;
  const doctype = type && new XMLSerializer().serializeToString(type);
  return (doctype ? doctype + '\n' : '<!doctype html>\n') + doc.documentElement.outerHTML;
}
function indexed(doc: Document, onlyMarked = false) {
  const nodes = new Map<string, HTMLElement>();
  [...doc.body.querySelectorAll<HTMLElement>('*')].forEach((el, index) => {
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || el.closest(skipTags)) return;
    const id = 'n' + index;
    const runtimeId = el.getAttribute(marker);
    if (onlyMarked) {
      if (runtimeId && /^(?:n\d+|v[\w-]+)$/.test(runtimeId)) nodes.set(runtimeId, el);
    } else nodes.set(id, el);
  });
  return nodes;
}
function textSlots(el: HTMLElement) {
  if (el.matches('input,textarea,select,script,style,pre,code') || el.closest('[contenteditable], [v-html], [v-text]')) return [];
  return [...el.childNodes].flatMap((node, index) => {
    const value = node.textContent ?? '';
    return node.nodeType === Node.TEXT_NODE && value.trim() && !/[{}]{2}/.test(value) ? [{ node, index, value }] : [];
  });
}
function renderedTextSlot(el: HTMLElement) {
  return el.matches('.el-button') && el.childElementCount === 1 && el.firstElementChild?.localName === 'span'
    ? el.firstElementChild as HTMLElement : el;
}
function sizeCapable(el: HTMLElement, sample: Sample) {
  return sample.mode === 'hui' && el.localName === 'el-button' && !el.hasAttribute(':size')
    && huiSizes.some((size) => size === (el.getAttribute('size') || 'default'));
}
function variantCapable(el: HTMLElement, sample: Sample) {
  return sample.mode === 'hui' && el.localName === 'el-button' && !el.hasAttribute(':type')
    && huiVariants.some((variant) => variant === (el.getAttribute('type') || 'default'))
    && !el.hasAttribute('data-hui-tone');
}
function safeStyle(key: StyleKey, value: Value): string | undefined {
  if (value.mode === 'variable') {
    if (!variableName.test(value.value)) return;
    if (value.fallback && (!cleanCssValue(value.fallback) || !CSS.supports(key, value.fallback))) return;
    return variableReference(value.value, value.fallback);
  }
  if (value.mode === 'direct') return directStyle(key, value.value);
  if (value.mode === 'color') return ['color', 'background-color'].includes(key) && /^#[0-9a-f]{6}$/i.test(value.value) ? value.value : undefined;
  if (value.mode === 'fit') return key === 'width' ? 'fit-content' : key === 'height' ? 'auto' : undefined;
  if (value.mode === 'fill') return key === 'width' ? '100%' : undefined;
  if (value.mode === 'fluid') return key === 'font-size' ? 'clamp(14px, 2vw, 26px)' : undefined;
  if (value.mode === 'ratio') return key === 'width' && typeof value.value === 'number' && value.value >= 5 && value.value <= 100 ? `${value.value}%` : undefined;
  if (value.mode === 'fixed' && typeof value.value === 'number' && Number.isFinite(value.value)) {
    const limits = key === 'font-size' ? [8, 96] : ['width', 'height'].includes(key) ? [16, 1200] : undefined;
    if (limits && value.value >= limits[0] && value.value <= limits[1]) return `${value.value}px`;
  }
}
function directStyle(key: StyleKey, input: string) {
  const value = input.trim();
  if (!cleanCssValue(value) || readVariableBinding(value)) return;
  if (key.includes('color')) return CSS.supports(key, value) && !variableReferences(value).length ? value : undefined;
  const px = /^(-?\d+(?:\.\d+)?)(?:px)?$/i.exec(value);
  if (px) return safeStyle(key, { mode: 'fixed', value: Number(px[1]) });
  const ratio = /^(-?\d+(?:\.\d+)?)%$/.exec(value);
  if (ratio) {
    const amount = Number(ratio[1]);
    return amount >= 5 && amount <= 100 && CSS.supports(key, value) ? value : undefined;
  }
  if (/^(?:calc|min|max|clamp|fit-content)\(/i.test(value) || /^(?:auto|fit-content|min-content|max-content|stretch|(?:xx?-)?small|medium|(?:xx?-)?large|xxx-large|smaller|larger)$/i.test(value)) {
    return CSS.supports(key, value) ? value : undefined;
  }
  if (/^(?:\d+|\d*\.\d+)(?:r?em|ch|cap|ex|ic|[dls]?v[wh]|vmin|vmax)$/i.test(value)) {
    return CSS.supports(key, value) && parseFloat(value) > 0 ? value : undefined;
  }
}
function variableReference(name: string, fallback?: string) {
  return `var(${name}${fallback === undefined ? '' : ', ' + fallback})`;
}
function tokenKind(value: string): 'length' | 'color' | undefined {
  if (/^-?(?:\d+|\d*\.\d+)(?:px|rem|em)$/i.test(value)) return 'length';
  if (value && CSS.supports('color', value) && !/^(?:var\(|currentcolor|inherit|initial|revert|unset)/i.test(value)) return 'color';
}
function compatibleToken(key: StyleKey, value: string) {
  const kind = tokenKind(value);
  if (key.includes('color')) return kind === 'color';
  if (kind !== 'length') return /^(?:calc|min|max|clamp)\(/i.test(value) && CSS.supports(key, value);
  // Relative units retain their semantics and are checked in the preview.
  const px = /^(-?[\d.]+)px$/i.exec(value);
  return px ? !!safeStyle(key, { mode: 'fixed', value: Number(px[1]) }) : Number.parseFloat(value) > 0;
}
function acceptedVariableValue(value: string) {
  return !!tokenKind(value) || !!readVariableBinding(value);
}
function renderArtifact(sample: Sample, state: EditState, mode: 'edit' | 'live' | 'export', snapshot?: string) {
  const doc = snapshot ? cleanRuntimeSnapshot(snapshot, (id) => sample.mode === 'vue'
    ? /^v[\w-]+$/.test(id) && !!sample.vue?.[id] : /^n\d+$/.test(id)) : documentFor(sample.html);
  const nodes = indexed(doc, !!snapshot);
  applyVariableEdits(doc, state.tokenEdits, nodes);
  for (const [id, patch] of Object.entries(state.elements)) {
    const el = nodes.get(id);
    if (!el) continue;
    if (patch.texts) {
      for (const { node, index, value } of textSlots(snapshot ? renderedTextSlot(el) : el)) {
        if (typeof patch.texts[index] === 'string' && !(sample.mode === 'hui' && /{{|}}/.test(patch.texts[index]))) {
          node.textContent = (value.match(/^\s*/)?.[0] ?? '') + patch.texts[index] + (value.match(/\s*$/)?.[0] ?? '');
        }
      }
    }
    if (patch.variant && variantCapable(el, sample) && huiVariants.some((variant) => variant === patch.variant)) {
      if (patch.variant === 'default') el.removeAttribute('type');
      else el.setAttribute('type', patch.variant);
    }
    if (patch.size && sizeCapable(el, sample) && huiSizes.some((size) => size === patch.size)) {
      if (patch.size === 'default') el.removeAttribute('size');
      else el.setAttribute('size', patch.size);
    }
    if (snapshot && sample.mode === 'hui' && el.matches('.el-button')) {
      if (patch.variant && huiVariants.some((variant) => variant === patch.variant)) {
        el.classList.remove(...huiVariants.map((variant) => `el-button--${variant}`));
        el.classList.add(`el-button--${patch.variant}`);
      }
      if (patch.size && huiSizes.some((size) => size === patch.size)) {
        el.classList.remove(...huiSizes.filter((size) => size !== 'default').map((size) => `el-button--${size}`));
        if (patch.size !== 'default') el.classList.add(`el-button--${patch.size}`);
      }
    }
    for (const key of styleKeys) {
      const value = patch.styles?.[key];
      const safe = value && safeStyle(key, value);
      if (safe) el.style.setProperty(key, safe);
    }
    if (patch.hidden) el.style.setProperty('display', 'none', 'important');
  }
  reorderNodes(doc, nodes, Object.values(state.orders));
  for (const [name, value] of Object.entries(state.variables)) {
    if (!variableName.test(name) || !acceptedVariableValue(value)) continue;
    doc.documentElement.style.setProperty(name, value, 'important');
  }
  if (mode !== 'export') {
    // File preview has no network access. Interactive mode runs in an opaque frame.
    doc.querySelectorAll('base,meta[http-equiv],iframe,object,embed,link[rel=preload],link[rel=prefetch],link[rel=preconnect]').forEach((el) => el.remove());
    if (mode === 'edit') doc.querySelectorAll('script').forEach((el) => el.remove());
    const csp = doc.createElement('meta');
    csp.httpEquiv = 'Content-Security-Policy';
    csp.content = artifactCsp + (mode === 'live' ? "; script-src 'unsafe-inline' 'unsafe-eval'" : '');
    doc.head.prepend(csp);
  }
  if (mode !== 'export') {
    doc.querySelectorAll(`[${marker}]`).forEach((el) => el.removeAttribute(marker));
    for (const [id, el] of nodes) el.setAttribute(marker, id);
    if (mode === 'edit' && sample.mode === 'hui' && !snapshot) projectHui(doc);
    if (mode === 'live') {
      const bridge = doc.createElement('script');
      bridge.textContent = `(${artifactBridge.toString()})()`;
      doc.head.insertBefore(bridge, doc.head.querySelector('script'));
    }
  }
  return serialize(doc);
}

function reorderNodes(doc: Document, nodes: Map<string, HTMLElement>, orders: EditState['orders'][string][]) {
  for (const order of orders) {
    const originals = order.original.map((id) => nodes.get(id));
    const replacements = order.current.map((id) => nodes.get(id));
    const parent = originals[0]?.parentElement;
    if (!parent || originals.length !== replacements.length || new Set(replacements).size !== originals.length
      || originals.some((el) => el?.parentElement !== parent) || replacements.some((el) => !originals.includes(el))) continue;
    const slots = originals.map((el) => {
      const slot = doc.createComment('');
      el!.replaceWith(slot);
      return slot;
    });
    slots.forEach((slot, index) => slot.replaceWith(replacements[index]!));
  }
}

function projectHui(doc: Document) {
  // The HUI adapter projects the first row of the actual Vue template.
  // Source and interaction mode still use the unprojected HUI document.
  const root = doc.querySelector('main#app');
  const row = root?.querySelector(':scope > .row');
  if (!root || !row) return;
  root.removeAttribute('v-cloak');
  [...root.children].filter((el) => !el.matches('h1, p') && el !== row).forEach((el) => el.remove());
  [...row.children].filter((el) => el.localName !== 'el-button').forEach((el) => el.remove());
  row.querySelectorAll('el-button').forEach((component) => {
    const el = doc.createElement('button');
    [...component.attributes].forEach(({ name, value }) => {
      if (/^(?:id|style|class|disabled|data-od-lab-node)$/.test(name)) el.setAttribute(name, value);
    });
    const variant = component.getAttribute('type') || 'default';
    el.classList.add('el-button', `el-button--${variant}`);
    const size = component.getAttribute('size');
    if (size && huiSizes.some((entry) => entry === size)) el.classList.add(`el-button--${size}`);
    if (el.disabled) el.classList.add('is-disabled');
    el.type = 'button';
    const span = doc.createElement('span');
    span.append(...component.childNodes);
    el.append(span);
    component.replaceWith(el);
  });
}

function inspectTargets(doc: Document): Target[] {
  const targets: Target[] = [];
  const included = new Map<Element, number>();
  for (const el of doc.body.querySelectorAll<HTMLElement>(`[${marker}]`)) {
    if (targets.length >= 500 || !el.matches(selectable)) continue;
    const children = el.children.length > 0;
    if (!children && !el.textContent?.trim() && !el.matches('img,input,textarea,select,button')) continue;
    const named = el.getAttribute('aria-label') || el.getAttribute('alt');
    const title = (named || (!children || el.matches('h1,h2,h3,h4,h5,h6') || actionFor(el) ? el.textContent : textSlots(el)[0]?.value)
      || el.querySelector(':scope > h1,:scope > h2,:scope > h3')?.textContent || el.id || el.classList[0] || el.tagName.toLowerCase()).trim().replace(/\s+/g, ' ');
    let parent = el.parentElement;
    while (parent && !included.has(parent)) parent = parent.parentElement;
    const depth = parent ? (included.get(parent) ?? 0) + 1 : 0;
    included.set(el, depth);
    targets.push({ id: el.getAttribute(marker)!, tag: el.localName, title: title.slice(0, 90), depth, children, visible: !!el.getClientRects().length });
  }
  return targets;
}

const actionItem = 'button, a[href], [role="button"], [role="menuitem"], [role="link"]';
const collectionItem = `article,li,div,section,figure,img,p,span,${actionItem}`;
const fixedCollection = 'table, [contenteditable], [role="tablist"], [role="listbox"], [role="radiogroup"], [aria-live]';

function actionFor(el: Element) {
  if (el.matches(actionItem)) return el;
  if (el.childElementCount === 1 && el.firstElementChild?.matches(actionItem)
    && ![...el.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim())) {
    return el.firstElementChild;
  }
}

function requiredAction(action: Element) {
  return action.matches('[required], [aria-required="true"], input[type="submit"], input[type="reset"]')
    || (action instanceof action.ownerDocument.defaultView!.HTMLButtonElement
      && (action.type === 'submit' || action.type === 'reset') && !!action.form);
}

function sortingGroup(el: HTMLElement, edits: EditState['elements'], original: Map<string, HTMLElement>) {
  const parent = el.parentElement;
  if (!parent || !parent.hasAttribute(marker) || !el.matches(collectionItem) || parent.closest(fixedCollection)) return [];
  const window = parent.ownerDocument.defaultView!;
  const parentCss = window.getComputedStyle(parent);
  if (!['grid', 'inline-grid', 'flex', 'inline-flex', 'block', 'flow-root', 'inline-block', 'list-item'].includes(parentCss.display)
    || parentCss.flexDirection.endsWith('reverse') || parentCss.gridAutoFlow.includes('dense')) return [];
  const all = Array.from(parent.children) as HTMLElement[];
  const current = all.indexOf(el);
  const action = actionFor(el);
  const restored: { el: HTMLElement; css: string }[] = [];
  function eligible(item: HTMLElement) {
    const id = item.getAttribute(marker);
    if (!id || !item.matches(collectionItem) || item.matches('[slot],[v-for],[v-if],[v-else],[v-else-if]')) return false;
    const peer = actionFor(item);
    if (action ? !peer || requiredAction(peer) || Number(peer.getAttribute('tabindex')) > 0 : !!peer) return false;
    if (!peer && item.closest('form,fieldset')) return false;
    if (edits[id]?.hidden) {
      restored.push({ el: item, css: item.style.cssText });
      item.style.removeProperty('display');
      const style = original.get(id)?.style;
      const display = style?.getPropertyValue('display');
      if (display) item.style.setProperty('display', display, style!.getPropertyPriority('display'));
    }
    const style = window.getComputedStyle(item);
    return !['absolute', 'fixed', 'sticky'].includes(style.position) && style.order === '0'
      && [style.gridColumnStart, style.gridRowStart, style.gridColumnEnd, style.gridRowEnd].every((value) => value === 'auto')
      && style.visibility === 'visible' && item.getClientRects().length > 0;
  }
  try {
    if (!eligible(el)) return [];
    let start = current;
    let end = current + 1;
    while (start > 0 && eligible(all[start - 1]) && hasEmptySlotAfter(all[start - 1])
      && sameArrangement(all.slice(start - 1, end), parentCss.display.includes('grid'))) start--;
    while (end < all.length && eligible(all[end]) && hasEmptySlotAfter(all[end - 1])
      && sameArrangement(all.slice(start, end + 1), parentCss.display.includes('grid'))) end++;
    const group = all.slice(start, end);
    if (group.length < 2 || positionalLayoutRules(group)) return [];
    return group.map((item) => item.getAttribute(marker)!);
  } finally {
    for (const item of restored) item.el.style.cssText = item.css;
  }
}

function hasEmptySlotAfter(el: Element) {
  for (let sibling = el.nextSibling; sibling && sibling.nodeType !== Node.ELEMENT_NODE; sibling = sibling.nextSibling) {
    if (sibling.nodeType === Node.TEXT_NODE && sibling.textContent?.trim()) return false;
  }
  return true;
}

function sameArrangement(items: HTMLElement[], grid: boolean) {
  const offsetParent = items[0].offsetParent;
  const useLayoutBox = !!offsetParent && items.every((item) => item.offsetParent === offsetParent && getComputedStyle(item).display !== 'inline');
  const boxes = items.map((item) => {
    if (!useLayoutBox) return item.getBoundingClientRect();
    const { offsetTop: top, offsetLeft: left, offsetWidth: width, offsetHeight: height } = item;
    return { top, left, width, height, right: left + width, bottom: top + height };
  });
  if (boxes.some(({ width, height }) => !width || !height)) return false;
  const close = (a: number, b: number) => Math.abs(a - b) <= 2;
  const separated = (axis: 'left' | 'top', edge: 'right' | 'bottom') => {
    const sorted = [...boxes].sort((a, b) => a[axis] - b[axis]);
    return sorted.every((box, index) => !index || sorted[index - 1][edge] <= box[axis] + 1);
  };
  const [first] = boxes;
  const equalWidth = boxes.every((box) => close(box.width, first.width));
  const equalHeight = boxes.every((box) => close(box.height, first.height));
  const row = boxes.every((box) => close(box.top, first.top)) && separated('left', 'right');
  const column = boxes.every((box) => close(box.left, first.left)) && separated('top', 'bottom');
  if (!grid && (row || column)) return (row && equalHeight) || (column && equalWidth);
  if (!equalWidth || !equalHeight) return false;
  if (!grid && (!boxes.some((box, i) => boxes.some((other, j) => i !== j && close(box.top, other.top)))
    || !boxes.some((box, i) => boxes.some((other, j) => i !== j && close(box.left, other.left))))) return false;
  return boxes.every((box, index) => boxes.slice(index + 1).every((other) =>
    box.right <= other.left + 1 || other.right <= box.left + 1 || box.bottom <= other.top + 1 || other.bottom <= box.top + 1));
}

function hidesOptionalAction(el: HTMLElement) {
  const action = actionFor(el);
  if (!action || requiredAction(action) || el.closest(fixedCollection)) return false;
  return ![el, action].some((item) => item.matches('[aria-expanded], [aria-controls], [aria-haspopup]:not([aria-haspopup="false"]), [aria-current]:not([aria-current="false"]), [aria-selected="true"], [v-if], [v-for]'));
}

function positionalLayoutRules(group: Element[]) {
  const position = /:nth-(?:last-)?(?:child|of-type)\([^)]*\)|:(?:first|last|only)-(?:child|of-type)\b/g;
  const structural = /^(?:display|position|order|transform|font-size|line-height|grid(?:-|$)|flex(?:-|$)|width|height|margin(?:-|$)|padding(?:-|$))/;
  function check(rules: CSSRuleList): boolean {
    for (const rule of rules) {
      if ('cssRules' in rule && check((rule as CSSGroupingRule).cssRules)) return true;
      if (!('selectorText' in rule && 'style' in rule)) continue;
      const style = rule as CSSStyleRule;
      const selectors = style.selectorText.split(',');
      if (!Array.from(style.style).some((property) => structural.test(property))) continue;
      for (const selector of selectors) {
        const positions = [...selector.matchAll(position)].map(([value]) => value);
        const affectedSlot = positions.some((value) => group.some((el) => {
          try { return el.matches(value); } catch { return true; }
        }));
        if (!affectedSlot) continue;
        const general = selector.replace(position, ':is(*)');
        if (general === selector || !general.trim()) continue;
        try {
          if (group.some((el) => el.matches(general) || el.querySelector(general))) return true;
        } catch { /* complex selector is outside the simple position heuristic */ }
      }
    }
    return false;
  }
  for (const sheet of group[0].ownerDocument.styleSheets) {
    try { if (check(sheet.cssRules)) return true; } catch { /* inaccessible stylesheet */ }
  }
  return false;
}

function optionalElement(el: HTMLElement, arranged = false) {
  if (el.closest('form,fieldset,table,nav,[contenteditable],[role="tablist"],[aria-live]')) return false;
  if (el.matches('[id],[role],[aria-controls],[aria-labelledby],[v-if],[v-for]')) return false;
  if (el.querySelector('[id],[required],[aria-controls],form,input,select,textarea')) return false;
  return (el.matches('p,article,li,img,figure,small,blockquote,details,span') || (arranged && el.matches('div,section')))
    && !el.closest('a,button,label,summary,h1,h2,h3,h4,h5,h6');
}

function supportsSize(el: HTMLElement, key: 'width' | 'height') {
  const css = getComputedStyle(el);
  if (['absolute', 'fixed', 'sticky'].includes(css.position) || ['inline', 'contents', 'grid', 'flex'].includes(css.display)
    || el.matches('main,header,footer,nav,section,table,thead,tbody,tr,td,th,label,details')
    || el.querySelector('form,table')) return false;
  if (key === 'height') return el.matches('img,input,button') || (el.childElementCount === 0 && el.matches('p,h1,h2,h3,h4,h5,h6'));
  return !el.parentElement || !getComputedStyle(el.parentElement).display.includes('flex')
    || getComputedStyle(el.parentElement).flexDirection.startsWith('column');
}
