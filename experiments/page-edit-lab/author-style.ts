const probes = new WeakMap<Document, { inherited: string; local: string }>();

function styleDeclaration(style: CSSStyleDeclaration, key: StyleKey, computed: CSSStyleDeclaration) {
  const direct = style.getPropertyValue(key).trim();
  if (direct) return { value: direct, priority: style.getPropertyPriority(key) };
  if (key !== 'background-color') return;
  const value = style.getPropertyValue('background').trim();
  const alias = readVariableBinding(value);
  if (alias && tokenKind(computed.getPropertyValue(alias[1]).trim()) === 'color') {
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
