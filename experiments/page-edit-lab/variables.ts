type CssAst = {
  type: string; property?: string; name?: string; prelude?: CssAst; block?: CssAst;
  children?: { forEach: (visit: (node: CssAst) => void) => void };
  value?: CssAst; important?: boolean; loc?: { start: { offset: number }; end: { offset: number } };
};
declare const csstree: {
  parse(text: string, options: { positions: boolean; context?: 'declarationList' | 'value' }): CssAst;
  generate(node: CssAst): string;
};
type VariableAddress = {
  name: string; selector: string; contexts: string[]; ordinal: number; sheet: string;
  file?: string; block?: number; media?: string; inline?: boolean; inlineNode?: string; important?: boolean;
};
type VariableEdit = { address: VariableAddress; original: string; value: string };
type Token = {
  id: string; address: VariableAddress; name: string; value: string; current: string;
  resolved: string; scope: string; uses: number;
};
type CssLocation = { address: VariableAddress; id: string; start: number; end: number; value: string; important: boolean };
const cssSourceFile = 'data-od-lab-css-file';
const cssSourceBlock = 'data-od-lab-css-block';
const cssInlineSource = 'data-od-lab-css-inline';

function variableReferences(value: string) {
  return [...value.matchAll(/var\(\s*(--[\w\-\u0080-\uffff]+)/g)].map((match) => match[1]);
}
function readVariableBinding(value: string) {
  const match = variableAlias.exec(value);
  if (!match) return null;
  try {
    const items: CssAst[] = [];
    csstree.parse(value, { positions: false, context: 'value' }).children?.forEach((item) => items.push(item));
    return items.length === 1 && items[0].type === 'Function' && items[0].name === 'var' ? match : null;
  } catch { return null; }
}
function cleanCssValue(value: string) {
  if (!value || value.length > 6000 || /<\/style|\0/i.test(value)) return false;
  try {
    const parsed = csstree.parse('--od-lab-test:' + value, { positions: true, context: 'declarationList' });
    const items: CssAst[] = [];
    parsed.children?.forEach((item) => items.push(item));
    if (items.length !== 1 || items[0].type !== 'Declaration' || items[0].important) return false;
  } catch { return false; }
  const style = document.createElement('div').style;
  style.setProperty('--od-lab-test', value);
  return !!style.getPropertyValue('--od-lab-test').trim();
}
function variableKey(address: VariableAddress) {
  return JSON.stringify([address.sheet, address.contexts, address.inlineNode ?? address.selector, address.name, address.ordinal]);
}
function styleDescriptor(style: HTMLStyleElement, index: number) {
  const file = style.getAttribute(cssSourceFile) ?? undefined;
  const block = style.hasAttribute(cssSourceBlock) ? Number(style.getAttribute(cssSourceBlock)) : undefined;
  const media = style.media || undefined;
  const inline = style.getAttribute(cssInlineSource);
  return {
    sheet: file ? `file:${file}:${block ?? ''}:${media ?? ''}` : `style:${inline ?? index}`,
    file, block, media,
  };
}
function cssDeclarations(
  text: string,
  descriptor: Pick<VariableAddress, 'sheet' | 'file' | 'block' | 'media' | 'inlineNode'>,
  inline?: string,
  onProperty?: (property: string, value: string) => void,
) {
  const found: CssLocation[] = [];
  const counts = new Map<string, number>();
  try {
    const ast = csstree.parse(text, { positions: true, ...(inline ? { context: 'declarationList' as const } : {}) });
    function visit(node: CssAst, selector: string, contexts: string[]) {
      if (node.type === 'Rule' && node.prelude) {
        const child = csstree.generate(node.prelude);
        selector = selector ? (child.includes('&') ? child.replaceAll('&', `:is(${selector})`) : `:is(${selector}) ${child}`) : child;
      }
      if (node.type === 'Atrule' && node.name && node.block) {
        contexts = [...contexts, '@' + node.name + (node.prelude ? ' ' + csstree.generate(node.prelude) : '')];
      }
      if (node.type === 'Declaration' && node.property && node.value?.loc) {
        const { start, end } = node.value.loc;
        const value = text.slice(start.offset, end.offset).trim();
        onProperty?.(node.property, value);
        if (selector && variableName.test(node.property)) {
          const countKey = JSON.stringify([contexts, selector, node.property]);
          const ordinal = counts.get(countKey) ?? 0;
          counts.set(countKey, ordinal + 1);
          const address = { ...descriptor, name: node.property, selector, contexts, ordinal, inline: !!inline, important: !!node.important };
          found.push({ address, id: variableKey(address), start: start.offset, end: end.offset, value, important: !!node.important });
        }
      }
      node.block?.children?.forEach((child) => visit(child, selector, contexts));
      node.children?.forEach((child) => visit(child, selector, contexts));
    }
    visit(ast, inline ?? '', []);
  } catch { /* Invalid or unsupported CSS is left untouched. */ }
  return found;
}

function inlineSelector(el: Element) {
  const parts: string[] = [];
  for (let cursor: Element | null = el; cursor; cursor = cursor.parentElement) {
    const parent: Element | null = cursor.parentElement;
    if (cursor.id && cursor.ownerDocument.querySelectorAll('#' + CSS.escape(cursor.id)).length === 1) {
      parts.unshift('#' + CSS.escape(cursor.id));
      break;
    }
    parts.unshift(cursor.localName + (parent ? `:nth-child(${[...parent.children].indexOf(cursor) + 1})` : ''));
  }
  return parts.join(' > ');
}
function scopeLabel(address: VariableAddress) {
  if (address.inline) return `行内 · ${address.selector}`;
  const scope = /^(?:html|:root)$/.test(address.selector) ? '页面默认' : address.selector;
  return [scope, ...address.contexts, ...(address.media ? ['@media ' + address.media] : []),
    address.file, address.ordinal > 0 ? `定义 ${address.ordinal + 1}` : undefined].filter(Boolean).join(' · ');
}

function inspectTokens(doc: Document, edits: EditState['tokenEdits']): Token[] {
  const matches: CssLocation[] = [];
  const usage = new Map<string, number>();
  function record(property: string, value: string) {
    for (const name of variableReferences(value)) {
      if (name !== property) usage.set(name, (usage.get(name) ?? 0) + 1);
    }
  }
  [...doc.querySelectorAll<HTMLStyleElement>('style')].forEach((style, index) => {
    matches.push(...cssDeclarations(style.textContent ?? '', styleDescriptor(style, index), undefined, record));
  });
  for (const el of doc.querySelectorAll<HTMLElement>('[style]')) {
    const text = el.getAttribute('style') ?? '';
    if (!text.includes('--') && !text.includes('var(')) continue;
    const selector = inlineSelector(el);
    const inlineNode = el.getAttribute(marker) ?? undefined;
    matches.push(...cssDeclarations(text, { sheet: 'inline:' + (inlineNode ?? selector), inlineNode }, selector, record));
  }
  const window = doc.defaultView!;
  const computedByScope = new Map<string, CSSStyleDeclaration | undefined>();
  return matches.map((item) => {
    const { address, id, value } = item;
    const scope = JSON.stringify([address.selector, address.contexts, address.media]);
    if (!computedByScope.has(scope)) {
      let computed: CSSStyleDeclaration | undefined;
      try {
        const active = [...address.contexts, ...(address.media ? ['@media ' + address.media] : [])]
          .every((condition) => condition.startsWith('@media ') ? window.matchMedia(condition.slice(7)).matches
            : condition.startsWith('@supports ') ? CSS.supports(condition.slice(10)) : true);
        const el = active && doc.querySelector(address.selector);
        if (el) computed = window.getComputedStyle(el);
      } catch { /* A matching element may not exist at this viewport or theme. */ }
      computedByScope.set(scope, computed);
    }
    const resolved = computedByScope.get(scope)?.getPropertyValue(address.name).trim() ?? '';
    return {
      id, address, name: address.name, value: edits?.[id]?.original ?? value, current: value,
      resolved, scope: scopeLabel(address), uses: usage.get(address.name) ?? 0,
    };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.scope.localeCompare(b.scope));
}

function sameVariableScope(a: VariableAddress, b: VariableAddress) {
  return a.selector === b.selector && a.media === b.media && JSON.stringify(a.contexts) === JSON.stringify(b.contexts);
}
function isBaseVariableScope(address: VariableAddress) {
  return /^(?:html|:root)$/.test(address.selector) && !address.media && !address.contexts.length;
}
function scopedVariableChoices(token: Token, tokens: Token[]): BindingChoice[] {
  const found = new Map<string, { token: Token; priority: number }>();
  const expected = tokenKind(token.resolved || token.value);
  for (const entry of tokens) {
    if (entry.name === token.name) continue;
    const priority = sameVariableScope(entry.address, token.address) ? 2 : isBaseVariableScope(entry.address) ? 1 : 0;
    if (!priority || (found.get(entry.name)?.priority ?? 0) > priority) continue;
    found.set(entry.name, { token: entry, priority });
  }
  return [...found.values()].flatMap(({ token }) => {
    const resolved = token.resolved || token.current;
    const actual = tokenKind(resolved);
    return expected && actual && actual !== expected ? [] : [{ name: token.name, resolved }];
  });
}

function variableEditError(token: Token, next: string, tokens: Token[]) {
  if (!cleanCssValue(next)) return '请输入有效的 CSS 值。优先级沿用原定义。';
  const values = new Map<string, Token[]>();
  for (const entry of tokens) {
    const definitions = values.get(entry.name) ?? [];
    definitions.push(entry);
    values.set(entry.name, definitions);
  }
  const path = new Set<string>();
  const done = new Set<string>();
  function definition(name: string, from: Token) {
    const options = [...values.get(name) ?? []].reverse();
    return options.find((item) => sameVariableScope(item.address, from.address))
      ?? options.find((item) => isBaseVariableScope(item.address)) ?? (options.length === 1 ? options[0] : undefined);
  }
  function cycle(entry: Token): boolean {
    if (path.has(entry.id)) return true;
    if (done.has(entry.id)) return false;
    path.add(entry.id);
    const linked = variableReferences(entry.id === token.id ? next : entry.current);
    if (linked.some((name) => {
      const target = definition(name, entry);
      return target ? cycle(target) : name === entry.name;
    })) return true;
    path.delete(entry.id);
    done.add(entry.id);
    return false;
  }
  if (cycle(token)) return '该引用会形成循环';
  const alias = readVariableBinding(next);
  const expected = tokenKind(token.resolved || token.value);
  if (alias) {
    const target = definition(alias[1], token);
    const actual = target && tokenKind(target.resolved || target.value);
    if (expected && actual && actual !== expected) return '引用目标的值类型不匹配';
    if (!target && !alias[2]) return '找不到该变量，请选择已有变量或填写备用值';
  }
}

function replaceCssDefinitions(text: string, locations: CssLocation[], edits: VariableEdit[], matchByScope = false) {
  const replacements: { start: number; end: number; value: string }[] = [];
  for (const edit of edits) {
    if (!cleanCssValue(edit.value)) continue;
    const selector = edit.address.selector.replace(/\[data-v-[a-f0-9]+\]/g, '');
    const target = locations.find((location) => matchByScope
      ? location.address.name === edit.address.name && location.address.selector === selector
        && location.address.ordinal === edit.address.ordinal && JSON.stringify(location.address.contexts) === JSON.stringify(edit.address.contexts)
      : location.id === variableKey(edit.address));
    if (target) replacements.push({ start: target.start, end: target.end, value: ' ' + edit.value + (target.important ? ' ' : '') });
  }
  for (const change of replacements.sort((a, b) => b.start - a.start)) {
    text = text.slice(0, change.start) + change.value + text.slice(change.end);
  }
  return { text, count: replacements.length };
}

function applyVariableEdits(doc: Document, edits: EditState['tokenEdits'], nodes?: Map<string, HTMLElement>) {
  const changes = Object.values(edits ?? {});
  const applied = new Set<string>();
  if (!changes.length) return applied;
  const bySheet = new Map<string, VariableEdit[]>();
  for (const edit of changes) {
    const group = bySheet.get(edit.address.sheet) ?? [];
    group.push(edit);
    bySheet.set(edit.address.sheet, group);
  }
  [...doc.querySelectorAll<HTMLStyleElement>('style')].forEach((style, index) => {
    const description = styleDescriptor(style, index);
    const pending = bySheet.get(description.sheet);
    if (!pending) return;
    const text = style.textContent ?? '';
    const locations = cssDeclarations(text, description);
    const edited = replaceCssDefinitions(text, locations, pending);
    for (const location of locations) {
      if (pending.some((entry) => variableKey(entry.address) === location.id)) applied.add(location.id);
    }
    if (edited.count) style.textContent = edited.text;
  });
  for (const edit of changes) {
    if (!edit.address.inline) continue;
    try {
      const { inlineNode, selector } = edit.address;
      const el = inlineNode ? nodes?.get(inlineNode) : doc.querySelector<HTMLElement>(selector);
      if (!el) continue;
      const text = el.getAttribute('style') ?? '';
      const css = cssDeclarations(text, { sheet: edit.address.sheet, inlineNode }, selector);
      const updated = replaceCssDefinitions(text, css, [edit]);
      if (updated.count) {
        el.setAttribute('style', updated.text);
        applied.add(variableKey(edit.address));
      }
    } catch { /* The original target is absent in this state. */ }
  }
  return applied;
}

function variableUpdates(html: string, edits: EditState['tokenEdits']) {
  if (!edits || !Object.keys(edits).length) return [];
  const doc = documentFor(html);
  const styles = [...doc.querySelectorAll('style')];
  const before = styles.map((style) => style.textContent);
  applyVariableEdits(doc, edits);
  return styles.flatMap((style, index) => style.textContent !== before[index] ? [{ index, text: style.textContent ?? '' }] : []);
}

function variablePrefix(name: string) {
  const parts = name.slice(2).split(/[-_]+/).filter(Boolean);
  if (parts.length <= 1) return '其他';
  const knownNamespaces = ['hui', 'el', 'od', 'tw', 'core', 'semantic', 'component'];
  if (knownNamespaces.includes(parts[0]) && parts.length > 2) return '--' + parts.slice(0, 2).join('-');
  return '--' + parts[0];
}
