import type { StyleKey } from './source';

// Sent to the opaque iframe as a self-contained function.
export function createPilotLayout(marker: string) {
  function variableBinding(value: string) {
    return /^var\(\s*(--[\w\-\u0080-\uffff]+)\s*(?:,\s*([\s\S]*))?\)$/.exec(value.trim());
  }
  const actionItem = 'button, a[href], [role="button"], [role="menuitem"], [role="link"]';
  const collectionItem = `article,li,div,section,figure,img,p,span,${actionItem}`;
  const fixedCollection = 'table, .el-table, [role="table"], [role="grid"], [contenteditable], [role="tablist"], [role="listbox"], [role="radiogroup"], [aria-live]';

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

  function sortingGroup(el: HTMLElement, hidden: ReadonlySet<string>, original: ReadonlyMap<string, HTMLElement>) {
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
      if (hidden.has(id)) {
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
      while (start > 0 && eligible(all[start - 1]!) && hasEmptySlotAfter(all[start - 1]!)
        && sameArrangement(all.slice(start - 1, end), parentCss.display.includes('grid'))) start--;
      while (end < all.length && eligible(all[end]!) && hasEmptySlotAfter(all[end - 1]!)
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
    const firstItem = items[0];
    if (!firstItem) return false;
    const offsetParent = firstItem.offsetParent;
    const useLayoutBox = !!offsetParent && items.every((item) => item.offsetParent === offsetParent && item.ownerDocument.defaultView!.getComputedStyle(item).display !== 'inline');
    const boxes = items.map((item) => {
      if (!useLayoutBox) return item.getBoundingClientRect();
      const { offsetTop: top, offsetLeft: left, offsetWidth: width, offsetHeight: height } = item;
      return { top, left, width, height, right: left + width, bottom: top + height };
    });
    if (boxes.some(({ width, height }) => !width || !height)) return false;
    const close = (a: number, b: number) => Math.abs(a - b) <= 2;
    const separated = (axis: 'left' | 'top', edge: 'right' | 'bottom') => {
      const sorted = [...boxes].sort((a, b) => a[axis] - b[axis]);
      return sorted.every((box, index) => !index || sorted[index - 1]![edge] <= box[axis] + 1);
    };
    const [first] = boxes;
    if (!first) return false;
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
    for (const sheet of group[0]!.ownerDocument.styleSheets) {
      try { if (check(sheet.cssRules)) return true; } catch { /* inaccessible stylesheet */ }
    }
    return false;
  }

  function optionalElement(el: HTMLElement, arranged = false) {
    if (el.closest(`form,fieldset,nav,${fixedCollection}`)) return false;
    if (el.matches('[id],[role],[aria-controls],[aria-labelledby],[v-if],[v-for]')) return false;
    if (el.querySelector('[id],[required],[aria-controls],form,input,select,textarea')) return false;
    return (el.matches('p,article,li,img,figure,small,blockquote,details,span') || (arranged && el.matches('div,section')))
      && !el.closest('a,button,label,summary,h1,h2,h3,h4,h5,h6');
  }

  function supportsSize(el: HTMLElement, key: 'width' | 'height') {
    const css = el.ownerDocument.defaultView!.getComputedStyle(el);
    if (['absolute', 'fixed', 'sticky'].includes(css.position) || ['inline', 'contents', 'grid', 'flex'].includes(css.display)
      || el.matches('main,header,footer,nav,section,table,caption,thead,tbody,tfoot,colgroup,col,tr,td,th,label,details,dialog,.el-table,.el-dialog__wrapper,.el-drawer__wrapper')
      || el.querySelector('form,table')) return false;
    if (key === 'height') return el.matches('img,input,button') || (el.childElementCount === 0 && el.matches('p,h1,h2,h3,h4,h5,h6'));
    return !el.parentElement || !el.ownerDocument.defaultView!.getComputedStyle(el.parentElement).display.includes('flex')
      || el.ownerDocument.defaultView!.getComputedStyle(el.parentElement).flexDirection.startsWith('column');
  }

  const probes = new WeakMap<Document, { inherited: string; local: string }>();

  function styleDeclaration(style: CSSStyleDeclaration, key: StyleKey, computed: CSSStyleDeclaration) {
    const direct = style.getPropertyValue(key).trim();
    if (direct) return { value: direct, priority: style.getPropertyPriority(key) };
    if (key !== 'background-color') return;
    const value = style.getPropertyValue('background').trim();
    const alias = variableBinding(value);
    if (alias?.[1] && CSS.supports('color', computed.getPropertyValue(alias[1]).trim())) {
      return { value, priority: style.getPropertyPriority('background') };
    }
  }

  function originalStyleValue(el: HTMLElement, source: HTMLElement, key: StyleKey, overridden: boolean) {
    const doc = el.ownerDocument;
    const window = doc.defaultView as (Window & typeof globalThis) | null;
    if (!window) return '';
    const original = styleDeclaration(source.style, key, window.getComputedStyle(el));
    const inlineText = el.style.cssText;
    const inherited = key === 'color' || key === 'font-size';
    const restore: (() => void)[] = [];
    try {
      if (overridden) {
        if (original && source.style.getPropertyValue(key)) el.style.setProperty(key, original.value, original.priority);
        else if (key === 'background-color' && source.style.getPropertyValue('background')) {
          el.style.removeProperty(key);
          el.style.setProperty('background', source.style.getPropertyValue('background'), source.style.getPropertyPriority('background'));
        } else el.style.removeProperty(key);
      }
      let probe = probes.get(doc);
      if (!probe && typeof window.CSS?.registerProperty === 'function') {
        const random = Math.random().toString(36).slice(2);
        probe = { inherited: '--od-lab-parent-' + random, local: '--od-lab-value-' + random };
        window.CSS.registerProperty({ name: probe.inherited, syntax: '*', inherits: true });
        window.CSS.registerProperty({ name: probe.local, syntax: '*', inherits: false });
        probes.set(doc, probe);
      }
      const computed = window.getComputedStyle(el);
      const fallback = key === 'width' || key === 'height' ? 'auto' : computed.getPropertyValue(key).trim();
      if (!probe) return original?.value || fallback;
      const property = inherited ? probe.inherited : probe.local;
      const values = new Map<string, string>();
      function record(style: CSSStyleDeclaration, declaration: { value: string; priority: string }) {
        const id = 'r' + values.size;
        values.set(id, declaration.value);
        style.setProperty(property, id, declaration.priority);
        restore.push(() => style.removeProperty(property));
      }
      function matches(selector: string) {
        try { return inherited ? !!el.closest(selector) : el.matches(selector); } catch { return true; }
      }
      function walk(rules: CSSRuleList) {
        for (const rule of rules) {
          if ('selectorText' in rule && 'style' in rule) {
            const { selectorText, style } = rule as CSSStyleRule;
            const declaration = styleDeclaration(style, key, computed);
            if (declaration && matches(selectorText)) record(style, declaration);
          }
          if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules);
        }
      }
      for (const sheet of doc.styleSheets) {
        try { walk(sheet.cssRules); } catch { /* inaccessible stylesheet */ }
      }
      if (inherited) {
        for (let parent = el.parentElement; parent; parent = parent.parentElement) {
          const value = styleDeclaration(parent.style, key, computed);
          if (value) record(parent.style, value);
        }
      }
      if (original) record(el.style, original);
      return values.get(computed.getPropertyValue(property).trim()) ?? fallback;
    } finally {
      restore.reverse().forEach((undo) => undo());
      if (el.style.cssText !== inlineText) el.style.cssText = inlineText;
    }
  }

  function fillDimension(key: 'width' | 'height', el: HTMLElement) {
    const parent = el.parentElement;
    if (!parent) return;
    const window = el.ownerDocument.defaultView!;
    const container = window.getComputedStyle(parent);
    if (!['block', 'flow-root', 'flex', 'inline-flex', 'grid', 'inline-grid'].includes(container.display)) return;
    const flex = container.display.includes('flex');
    if (key === 'width' && flex && container.flexDirection.startsWith('row')) return;
    const shrinkWrapping = container.display.startsWith('inline-') || container.cssFloat !== 'none'
      || container.position === 'absolute' || container.position === 'fixed';
    if ((key === 'height' || shrinkWrapping) && !hasIndependentSize(key, parent, container)) return;
    if (key === 'height') {
      if (!container.display.includes('grid') && (!flex || container.flexDirection.startsWith('column'))) {
        const competingText = [...parent.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim());
        const competingElement = [...parent.children].some((child) => {
          if (child === el) return false;
          const style = window.getComputedStyle(child);
          return style.display !== 'none' && style.position !== 'absolute' && style.position !== 'fixed';
        });
        if (competingText || competingElement) return;
      }
    }
    if (CSS.supports(key, 'stretch')) return 'stretch';
    const style = window.getComputedStyle(el);
    const margins = key === 'width' ? [style.marginLeft, style.marginRight] : [style.marginTop, style.marginBottom];
    return style.boxSizing === 'border-box' && margins.every((value) => parseFloat(value) === 0) ? '100%' : undefined;
  }

  function hasIndependentSize(key: 'width' | 'height', parent: HTMLElement, computed: CSSStyleDeclaration) {
    const source = originalStyleValue(parent, parent, key, false);
    const binding = variableBinding(source);
    const value = binding?.[1] ? computed.getPropertyValue(binding[1]).trim() || binding[2] || '' : source;
    // A computed pixel size alone can come from the element's children.
    return /^(?:\d+(?:\.\d+)?|\.\d+)(?:px|r?em|ch|[dls]?v[wh]|vmin|vmax)$/i.test(value) && parseFloat(value) > 0;
  }

  return { actionFor, sortingGroup, hidesOptionalAction, optionalElement, originalStyleValue, supportsSize, fillDimension };
}
