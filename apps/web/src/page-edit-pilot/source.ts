import { parse, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { parse as parseCss, generate as generateCss } from 'css-tree';

export const marker = 'data-od-page-pilot';
export const styleKeys = ['width', 'height', 'font-size', 'color', 'background-color'] as const;
export type StyleKey = typeof styleKeys[number];
export const variantValues = ['default', 'primary', 'text', 'success', 'warning', 'danger', 'info'] as const;
export const sizeValues = ['default', 'large', 'medium', 'small', 'mini'] as const;

type Range = { startOffset: number; endOffset: number };
type Replacement = Range & { value: string };
type ElementLocation = NonNullable<Html.Element['sourceCodeLocation']>;
type CssNode = {
  type: string;
  name?: string;
  property?: string;
  important?: boolean;
  loc?: { start: { offset: number }; end: { offset: number } };
  children?: { forEach: (visit: (node: CssNode) => void) => void };
  prelude?: CssNode;
  block?: CssNode;
  value?: CssNode;
};

const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const editableTags = new Set('main section article div aside header footer nav ul ol li h1 h2 h3 h4 h5 h6 p span a button img figure figcaption label input textarea select summary details blockquote strong small table thead tbody tr td th dt dd el-button'.split(' '));
const variableName = /^--[\w\-\u0080-\uffff]+$/;
const structuralBinding = /^v-(?:if|else|for)(?:-|$)/;

export type PilotText = { key: number; value: string; range: Range };
export type PilotNode = {
  id: string;
  tag: string;
  parentId: string | null;
  location: ElementLocation;
  attrs: Map<string, string>;
  texts: PilotText[];
  conditional: boolean;
  repeated: boolean;
  boundStyle: boolean;
};
export type PilotToken = {
  id: string;
  name: string;
  value: string;
  selector: string;
  context: string[];
  dependencies: string[];
  range: Range;
  filePath?: string;
};
export type PilotStylesheet = { filePath: string; text: string };
export type PilotSource = {
  source: string;
  nodes: ReadonlyMap<string, PilotNode>;
  tokens: PilotToken[];
  stylesheetRefs: string[];
  stylesheets: readonly PilotStylesheet[];
};
export type PilotElementEdit = {
  styles?: Partial<Record<StyleKey, string>>;
  texts?: Record<number, string>;
  hidden?: boolean;
  variant?: string;
  size?: string;
};
export type PilotOrder = { slots: string[]; order: string[] };
export type PilotDraft = {
  elements: Record<string, PilotElementEdit>;
  tokens: Record<string, string>;
  orders: Record<string, PilotOrder>;
};
export const emptyDraft: PilotDraft = { elements: {}, tokens: {}, orders: {} };

export function variableBinding(value: string): RegExpExecArray | null {
  return /^var\(\s*(--[\w\-\u0080-\uffff]+)\s*(?:,\s*([\s\S]*))?\)$/.exec(value.trim());
}

function references(value: string): string[] {
  return Array.from(value.matchAll(/var\(\s*(--[\w\-\u0080-\uffff]+)/g), match => match[1]!);
}

export function validCssValue(value: string): boolean {
  if (!value || value.length > 4000 || /[\0{}]|<\/style/i.test(value)) return false;
  try {
    const declarations: CssNode[] = [];
    (parseCss(`--od-check:${value}`, { context: 'declarationList' }) as CssNode).children?.forEach(node => declarations.push(node));
    return declarations.length === 1 && declarations[0]?.type === 'Declaration' && !declarations[0].important;
  } catch {
    return false;
  }
}

export function normalizeStyleValue(key: StyleKey, input: string): string | undefined {
  const value = input.trim();
  if (!validCssValue(value) || /^(?:initial|inherit|unset|revert(?:-layer)?)$/i.test(value)) return;
  if (variableBinding(value) || key.includes('color')) return CSS.supports(key, value) ? value : undefined;
  const px = /^(-?\d+(?:\.\d+)?)(?:px)?$/i.exec(value);
  if (px) {
    const number = Number(px[1]);
    const [min, max]: [number, number] = key === 'font-size' ? [8, 96] : [16, 1200];
    return number >= min && number <= max ? `${number}px` : undefined;
  }
  const ratio = /^(-?\d+(?:\.\d+)?)%$/.exec(value);
  if (ratio && (Number(ratio[1]) < 5 || Number(ratio[1]) > 100)) return;
  if (/^[\d.]/.test(value) && parseFloat(value) <= 0) return;
  return CSS.supports(key, value) ? value : undefined;
}

function findTokens(css: string, offset: number, media?: string, filePath?: string): PilotToken[] {
  const tokens: PilotToken[] = [];
  function visit(node: CssNode, selector: string, context: string[]) {
    if (node.type === 'Rule' && node.prelude) {
      const next = generateCss(node.prelude);
      selector = selector ? (next.includes('&') ? next.replaceAll('&', `:is(${selector})`) : `:is(${selector}) ${next}`) : next;
    }
    if (node.type === 'Atrule' && node.block) {
      context = [...context, `@${node.name}${node.prelude ? ' ' + generateCss(node.prelude) : ''}`];
    }
    if (node.type === 'Declaration' && node.property && variableName.test(node.property) && node.value?.loc && selector) {
      const { start, end } = node.value.loc;
      const raw = css.slice(start.offset, end.offset);
      const value = raw.trim();
      const leading = raw.length - raw.trimStart().length;
      const startOffset = offset + start.offset + leading;
      const range = { startOffset, endOffset: startOffset + value.length };
      tokens.push({
        id: filePath ? JSON.stringify([filePath, startOffset]) : `v${startOffset}`,
        name: node.property, value, selector, context, dependencies: references(value), range, filePath,
      });
    }
    node.children?.forEach(child => visit(child, selector, context));
    node.block?.children?.forEach(child => visit(child, selector, context));
  }
  try {
    visit(parseCss(css, { positions: true }) as CssNode, '', media ? [`@media ${media}`] : []);
  } catch {
    // Leave malformed stylesheets intact.
  }
  return tokens;
}

export function createPilotSource(source: string, stylesheets: readonly PilotStylesheet[] = []): PilotSource {
  const doc = parse(source, { sourceCodeLocationInfo: true, scriptingEnabled: false });
  const nodes = new Map<string, PilotNode>();
  const tokens = stylesheets.flatMap(({ filePath, text }) => findTokens(text, 0, undefined, filePath));
  const stylesheetRefs = new Set<string>();
  function visit(node: Html.Node, parentId: string | null, conditional: boolean, repeated: boolean) {
    if (!('childNodes' in node)) return;
    if ('tagName' in node) {
      const loc = node.sourceCodeLocation;
      const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
      const href = attrs.get('href');
      if (node.tagName === 'link' && href && attrs.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) stylesheetRefs.add(href);
      if (node.tagName === 'style' && loc?.startTag && loc.endTag) {
        tokens.push(...findTokens(source.slice(loc.startTag.endOffset, loc.endTag.startOffset), loc.startTag.endOffset, attrs.get('media')));
      }
      if (node.namespaceURI !== htmlNamespace || ['script', 'style', 'template', 'noscript'].includes(node.tagName)) return;
      conditional ||= [...attrs.keys()].some(key => structuralBinding.test(key));
      repeated ||= attrs.has('v-for');
      const boundStyle = attrs.has(':style') || attrs.has('v-bind:style') || attrs.has('v-bind');
      if (loc?.startTag && editableTags.has(node.tagName) && nodes.size < 800) {
        const id = `p${loc.startOffset}`;
        const texts = repeated || attrs.has('v-html') || attrs.has('v-text') || ['textarea', 'select'].includes(node.tagName) ? [] : node.childNodes.flatMap((child, key) => {
          if (!('value' in child) || !child.sourceCodeLocation || !child.value.trim() || /{{|}}/.test(child.value)) return [];
          if (source.slice(child.sourceCodeLocation.startOffset, child.sourceCodeLocation.endOffset).includes('<')) return [];
          return [{ key, value: child.value, range: child.sourceCodeLocation }];
        });
        nodes.set(id, { id, tag: node.tagName, parentId, location: loc, attrs, texts, conditional, repeated, boundStyle });
        parentId = id;
      }
    }
    for (const child of node.childNodes) visit(child, parentId, conditional, repeated);
  }
  visit(doc, null, false, false);
  return { source, nodes, tokens, stylesheetRefs: [...stylesheetRefs], stylesheets };
}

export function scopedTokens(tokens: PilotToken[], token: PilotToken) {
  const scopes = tokens.filter(candidate => candidate.selector === token.selector && candidate.context.join('\n') === token.context.join('\n'));
  const defaults = tokens.filter(candidate => !candidate.context.length && /^(?:html|:root)$/.test(candidate.selector));
  return new Map([...defaults, ...scopes].map(candidate => [candidate.name, candidate]));
}

export function resolvedTokenValue(tokens: Map<string, PilotToken>, edits: PilotDraft['tokens'], token: PilotToken) {
  const visited = new Set<string>();
  function resolve(current: PilotToken): string {
    const value = edits[current.id] ?? current.value;
    if (visited.has(current.name)) return '';
    visited.add(current.name);
    const binding = variableBinding(value);
    if (!binding?.[1]) return value;
    const next = tokens.get(binding[1]);
    return (next && resolve(next)) || binding[2]?.trim() || '';
  }
  return resolve(token);
}

export function validTokenEdit(tokens: PilotToken[], edits: PilotDraft['tokens'], token: PilotToken, value: string) {
  if (!validCssValue(value)) return false;
  const definitions = scopedTokens(tokens, token);
  function reaches(name: string, visited: Set<string>): boolean {
    if (name === token.name) return true;
    const next = definitions.get(name);
    if (!next || visited.has(name)) return false;
    visited.add(name);
    return (edits[next.id] === undefined ? next.dependencies : references(edits[next.id]!)).some(dep => reaches(dep, visited));
  }
  return !references(value).some(name => reaches(name, new Set()));
}

export function isVariantEditable(node: PilotNode) {
  return node.tag === 'el-button' && !node.repeated && !node.attrs.has('v-bind') && !node.attrs.has(':type') && !node.attrs.has('v-bind:type')
    && !node.attrs.has('data-hui-tone') && variantValues.some(value => value === (node.attrs.get('type') || 'default'));
}

export function isSizeEditable(node: PilotNode) {
  return node.tag === 'el-button' && !node.repeated && !node.attrs.has('v-bind') && !node.attrs.has(':size') && !node.attrs.has('v-bind:size')
    && sizeValues.some(value => value === (node.attrs.get('size') || 'default'));
}

function escapeText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function editAttribute(source: string, node: PilotNode, name: string, value: string | null): Replacement | undefined {
  const existing = node.location.attrs?.[name];
  const pair = value === null ? '' : `${name}="${escapeText(value).replaceAll('"', '&quot;')}"`;
  if (existing) return { ...existing, value: pair };
  if (value === null) return;
  const end = node.location.startTag!.endOffset;
  const slashIsAttribute = Object.values(node.location.attrs ?? {}).some(attr => attr.endOffset >= end - 1);
  const at = source[end - 2] === '/' && !slashIsAttribute ? end - 2 : end - 1;
  return { startOffset: at, endOffset: at, value: ` ${pair}` };
}

function applyRange(source: string, edits: Replacement[], start = 0, end = source.length) {
  let outcome = '';
  let offset = start;
  for (const edit of edits.sort((a, b) => a.startOffset - b.startOffset)) {
    if (edit.startOffset < offset) throw new Error('Overlapping page edit');
    outcome += source.slice(offset, edit.startOffset) + edit.value;
    offset = edit.endOffset;
  }
  return outcome + source.slice(offset, end);
}

export function renderPilotSource(model: PilotSource, draft: PilotDraft, annotate = false): string {
  const { source, nodes, tokens } = model;
  let edits: Replacement[] = [];
  for (const node of nodes.values()) {
    const change = draft.elements[node.id];
    const attributes: Record<string, string | null> = annotate ? { [marker]: node.id } : {};
    if (change && !node.repeated) {
      if (!node.boundStyle && (change.styles || (change.hidden && !node.conditional))) {
        const style = document.createElement('div').style;
        style.cssText = node.attrs.get('style') ?? '';
        for (const key of styleKeys) {
          const requested = change.styles?.[key];
          const value = requested === undefined ? undefined : normalizeStyleValue(key, requested);
          if (value !== undefined) style.setProperty(key, value, style.getPropertyPriority(key));
        }
        if (change.hidden && !node.conditional) style.setProperty('display', 'none', 'important');
        attributes.style = style.cssText;
      }
      if (change.variant && isVariantEditable(node) && variantValues.some(value => value === change.variant)) {
        attributes.type = change.variant === 'default' ? null : change.variant;
      }
      if (change.size && isSizeEditable(node) && sizeValues.some(value => value === change.size)) {
        attributes.size = change.size === 'default' ? null : change.size;
      }
      for (const text of node.texts) {
        const value = change.texts?.[text.key];
        if (value === undefined || value === text.value.trim() || /{{|}}/.test(value)) continue;
        const leading = text.value.match(/^\s*/)?.[0] ?? '';
        const trailing = text.value.match(/\s*$/)?.[0] ?? '';
        edits.push({ ...text.range, value: escapeText(leading + value + trailing) });
      }
    }
    for (const [name, value] of Object.entries(attributes)) {
      const edit = editAttribute(source, node, name, value);
      if (edit) edits.push(edit);
    }
  }
  edits.push(...tokenReplacements(tokens, draft.tokens));

  // Inner groups are resolved first so swapping outer cards carries their edits with them.
  const orders = Object.values(draft.orders).sort((a, b) =>
    (nodes.get(b.slots[0]!)?.location.startOffset ?? 0) - (nodes.get(a.slots[0]!)?.location.startOffset ?? 0));
  for (const { slots, order } of orders) {
    if (slots.every((id, index) => id === order[index])) continue;
    const peers = slots.flatMap(id => {
      const node = nodes.get(id);
      return node && !node.conditional && node.location.endTag ? [node] : [];
    });
    if (peers.length !== slots.length || order.length !== slots.length || new Set(order).size !== slots.length
      || peers.some(node => node.parentId !== peers[0]?.parentId) || order.some(id => !slots.includes(id))) continue;
    const raw = new Map(peers.map(({ id, location }) => {
      const inside = edits.filter(edit => edit.startOffset >= location.startOffset && edit.endOffset <= location.endOffset);
      return [id, applyRange(source, inside, location.startOffset, location.endOffset)] as const;
    }));
    edits = edits.filter(edit => !peers.some(({ location }) => edit.startOffset >= location.startOffset && edit.endOffset <= location.endOffset));
    peers.forEach(({ location }, index) => edits.push({ ...location, value: raw.get(order[index]!)! }));
  }
  return applyRange(source, edits);
}

function tokenReplacements(tokens: readonly PilotToken[], changes: PilotDraft['tokens'], filePath?: string): Replacement[] {
  return tokens.flatMap(token => {
    const value = changes[token.id];
    return token.filePath === filePath && value !== undefined && value !== token.value && validCssValue(value)
      ? [{ ...token.range, value }] : [];
  });
}

export function renderPilotStylesheets(model: PilotSource, draft: PilotDraft) {
  return new Map(model.stylesheets.map(({ filePath, text }) =>
    [filePath, applyRange(text, tokenReplacements(model.tokens, draft.tokens, filePath))]));
}

export function tokenPrefix(name: string) {
  return name.match(/^--([^_-]+)[_-]/)?.[1] ?? name.slice(2);
}
