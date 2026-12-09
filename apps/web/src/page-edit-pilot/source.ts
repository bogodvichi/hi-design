import { parse, parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { parse as parseCss, generate as generateCss } from 'css-tree';
import type { PagePilotVuePreview } from '@open-design/contracts';
import {
  pilotInteractionStates, pilotNodeMarker, pilotProjectedStyleKeys, pilotStyleKeys, pilotStyleMarker, pilotTableColumnPrefix, pilotTableMarker,
  type PilotInteractionState, type PilotTableProjection, type PilotTextAttribute,
} from './protocol';
import { controlStateSelector, controlStyleAnchor, controlStyleMarker } from './interaction-styles';

export const marker = pilotNodeMarker;
export const styleKeys = pilotStyleKeys;
export type StyleKey = typeof styleKeys[number];
export const variantValues = ['default', 'primary', 'text', 'success', 'warning', 'danger', 'info'] as const;
export const sizeValues = ['default', 'large', 'medium', 'small', 'mini'] as const;

type Range = { startOffset: number; endOffset: number };
type Replacement = Range & { value: string };
type ElementLocation = Range & { startTag?: Range; endTag?: Range; attrs?: Record<string, Range> };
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
const editableTags = new Set(('main section article div aside header footer nav ul ol li h1 h2 h3 h4 h5 h6 p span a button img figure figcaption label input textarea select option optgroup summary details dialog blockquote strong small table caption thead tbody tfoot colgroup col tr td th dl dt dd form fieldset legend output progress meter '
  + 'el-button el-input el-input-number el-date-picker el-time-picker el-time-select el-select el-option el-option-group el-switch el-checkbox el-checkbox-group el-radio el-radio-group el-slider el-cascader el-autocomplete el-table el-table-column el-dialog el-drawer el-popover el-tooltip el-tabs el-tab-pane el-pagination').split(' '));
const variableName = /^--[\w\-\u0080-\uffff]+$/;
const structuralBinding = /^v-(?:if|else|for|show)(?:-|$)/;
const tableStyleMarker = 'data-od-pilot-table-style';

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
  templateLiteral?: boolean;
  projection?: PilotTableProjection;
};
export type PilotToken = {
  id: string;
  name: string;
  value: string;
  selector: string;
  context: string[];
  theme: string | null;
  scheme: string | null;
  sheet: string | number;
  important: boolean;
  dependencies: string[];
  range: Range;
  filePath?: string;
};
export type PilotTheme = {
  id: string;
  tokens: PilotToken[];
  definitions: ReadonlyMap<string, PilotToken>;
};
export type PilotStylesheet = { filePath: string; text: string; hrefs?: string[] };
type ProjectedStyles = Partial<Record<typeof pilotProjectedStyleKeys[number], string>>;
type TableStyle = { range: Range; rules: Map<string, ProjectedStyles> };
type ControlStyles = { range: Range; rules: Map<string, string> };
export type PilotSource = {
  source: string;
  nodes: ReadonlyMap<string, PilotNode>;
  tokens: PilotToken[];
  themes: PilotTheme[];
  stylesheetRefs: string[];
  stylesheets: readonly PilotStylesheet[];
  tableStyles?: ReadonlyMap<string, TableStyle>;
  controlStyles?: ControlStyles;
  headEnd?: number;
  templateLiteral?: boolean;
};
export type PilotElementEdit = {
  styles?: Partial<Record<StyleKey, string>>;
  stateStyles?: Partial<Record<PilotInteractionState, Partial<Record<StyleKey, string>>>>;
  texts?: Record<number, string>;
  attributes?: Partial<Record<PilotTextAttribute, string>>;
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

const disabledStateTags = new Set(['button', 'input', 'select', 'textarea', 'el-button', 'h-button']);
const interactiveRoles = new Set('button link tab menuitem checkbox radio switch option combobox textbox slider'.split(' '));

export function editableInteractionStates(node: PilotNode): readonly PilotInteractionState[] | undefined {
  if (node.templateLiteral || node.boundStyle || node.projection || (node.tag === 'input' && node.attrs.get('type')?.toLowerCase() === 'hidden')) return;
  if (disabledStateTags.has(node.tag) || interactiveRoles.has(node.attrs.get('role') ?? '')) return pilotInteractionStates;
  if (node.tag === 'summary' || node.tag === 'a' && ['href', ':href', 'v-bind:href'].some(name => node.attrs.has(name))) {
    return node.attrs.has('aria-disabled') ? pilotInteractionStates : pilotInteractionStates.filter(state => state !== 'disabled');
  }
}

function readControlStyles(source: string, range: Range): ControlStyles {
  const rules = new Map<string, string>();
  const ast = parseCss(source.slice(range.startOffset, range.endOffset)) as CssNode;
  ast.children?.forEach(rule => {
    if (rule.type === 'Rule' && rule.prelude && rule.block) {
      rules.set(generateCss(rule.prelude), generateCss(rule.block).slice(1, -1));
    }
  });
  return { range, rules };
}

export function editableTextAttributes(node: PilotNode): Partial<Record<PilotTextAttribute, string>> {
  const { tag, attrs } = node;
  if (attrs.has('v-bind')) return {};
  const keys: PilotTextAttribute[] = [];
  if (/^(?:input|textarea|el-(?:input|autocomplete|select|date-picker|time-picker|time-select|cascader))$/.test(tag)) keys.push('placeholder');
  if (tag === 'el-dialog' || tag === 'el-drawer') keys.push('title');
  if (tag === 'el-table-column' || tag === 'el-option' || tag === 'optgroup') keys.push('label');
  if (tag === 'el-table') keys.push('empty-text');
  return Object.fromEntries(keys.flatMap(key => {
    if (attrs.has(':' + key) || attrs.has('v-bind:' + key)) return [];
    const value = attrs.get(key);
    return value === undefined && key !== 'placeholder' ? [] : [[key, value ?? '']];
  }));
}

export function tableProjectionSelector({ anchor, columnClass }: PilotTableProjection) {
  const table = `[${pilotTableMarker}="${anchor}"]`;
  return columnClass
    ? `${table} :is(.el-table__body,.el-table__header)>:is(tbody,thead)>tr>.${columnClass}`
    : `:where(${table}>.el-table__body-wrapper,${table}>:is(.el-table__fixed,.el-table__fixed-right)>.el-table__fixed-body-wrapper)>.el-table__body>tbody>tr:where(.el-table__row)>td`;
}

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

function themeName(value: string) {
  const name = value.trim().replace(/([a-z])([A-Z])/g, '$1-$2').replaceAll('_', '-').toLowerCase();
  const blue = /^(?:hui-)?(?:blue-|蓝-?)(light|dark)$|^(light|dark)-blue$/.exec(name);
  return blue ? `blue-${blue[1] ?? blue[2]}` : name;
}

export function pilotVariableTarget(themes: PilotTheme[], name: string, hints: string[]) {
  const candidates = themes.filter(theme => theme.definitions.has(name));
  const preferred = hints.map(themeName).find(hint => hint !== 'base' && candidates.some(theme =>
    theme.id === hint || ((hint === 'light' || hint === 'dark') && theme.id === 'blue-' + hint)));
  const scoped = candidates.find(theme => theme.id === preferred)
    ?? candidates.find(theme => (preferred === 'light' || preferred === 'dark') && theme.id === 'blue-' + preferred)
    ?? candidates.find(theme => theme.id === 'base')
    ?? (candidates.length === 1 ? candidates[0] : undefined);
  const token = scoped?.definitions.get(name);
  const owner = token && (scoped?.tokens.some(entry => entry.id === token.id)
    ? scoped : themes.find(theme => theme.tokens.some(entry => entry.id === token.id)));
  return owner && token ? { themeId: owner.id, token } : undefined;
}

function selectorTheme(selector: string): string | null | undefined {
  const themes = new Set(selector.split(',').map(part => {
    const rule = part.trim();
    if (/^(?:html|:root|html:root)$/i.test(rule)) return null;
    const theme = /^(?:html(?::root)?|:root|body)?(?:\[(?:data-hui-theme-scope|data-theme|data-color-scheme|data-color-mode)=(?:"([\w\-\u0080-\uffff]+)"|'([\w\-\u0080-\uffff]+)'|([\w\-\u0080-\uffff]+))\]|\.(?:theme-([\w\-\u0080-\uffff]+)|(light|dark)))$/i.exec(rule);
    const name = theme?.slice(1).find(Boolean);
    return name ? themeName(name) : undefined;
  }));
  return themes.size === 1 ? themes.values().next().value : undefined;
}

function mediaTheme(media: string) {
  return /^\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)$/i.exec(media)?.[1]?.toLowerCase();
}

function fileTheme(filePath: string) {
  const stem = themeName(filePath.split('/').at(-1)!.replace(/(?:[.-]tokens|\.scope|\.runtime|\.min)*\.css$/i, ''));
  const blue = /(?:^|[-.])(?:blue-|蓝-?)(light|dark)$/.exec(stem)?.[1];
  return blue ? `blue-${blue}`
    : /^(?:theme[-.])?(light|dark)$/.exec(stem)?.[1];
}

function findTokens(css: string, offset: number, media?: string, filePath?: string): PilotToken[] {
  const tokens: PilotToken[] = [];
  const linkMedia = media && media !== 'all' ? mediaTheme(media) : null;
  if (linkMedia === undefined) return tokens;
  function visit(node: CssNode, context: string[], colorMode: string | null) {
    if (node.type === 'StyleSheet') {
      node.children?.forEach(child => visit(child, context, colorMode));
      return;
    }
    if (node.type === 'Atrule' && node.block) {
      const prelude = node.prelude ? generateCss(node.prelude) : '';
      const mode = node.name === 'media' ? mediaTheme(prelude) : colorMode;
      if ((node.name === 'layer' || mode && node.name === 'media') && (!colorMode || !mode || mode === colorMode)) {
        node.block.children?.forEach(child => visit(child, [...context, `@${node.name} ${prelude}`], mode ?? null));
      }
      return;
    }
    if (node.type !== 'Rule' || !node.prelude) return;
    const selector = generateCss(node.prelude);
    const theme = selectorTheme(selector);
    if (theme === undefined || (theme && colorMode && theme !== colorMode)) return;
    const declarations: CssNode[] = [];
    let scheme: string | null = null;
    node.block?.children?.forEach(child => {
      if (child.type !== 'Declaration' || !child.property || !child.value?.loc) return;
      if (variableName.test(child.property)) declarations.push(child);
      else if (child.property === 'color-scheme') scheme = themeName(generateCss(child.value).trim());
    });
    for (const declaration of declarations) {
      const { start, end } = declaration.value!.loc!;
      const raw = css.slice(start.offset, end.offset);
      const value = raw.trim();
      const leading = raw.length - raw.trimStart().length;
      const startOffset = offset + start.offset + leading;
      const range = { startOffset, endOffset: startOffset + value.length };
      tokens.push({
        id: filePath ? JSON.stringify([filePath, startOffset]) : `v${startOffset}`,
        name: declaration.property!, value, selector, context, theme: theme ?? colorMode, scheme,
        sheet: filePath ?? offset, important: Boolean(declaration.important), dependencies: references(value), range, filePath,
      });
    }
  }
  try {
    visit(parseCss(css, { positions: true }) as CssNode, media ? [`@media ${media}`] : [], linkMedia);
  } catch {
    // Leave malformed stylesheets intact.
  }
  return tokens;
}

function tokenThemes(tokens: PilotToken[]): PilotTheme[] {
  const blueSheets = new Set(tokens.filter(token => token.scheme === 'blue-light').map(token => token.sheet));
  const namedFiles = new Map<string, string | undefined>();
  for (const { filePath } of tokens) {
    if (filePath && !namedFiles.has(filePath)) namedFiles.set(filePath, fileTheme(filePath));
  }
  const explicitBlue = new Set(tokens.flatMap(token => {
    const named = (token.filePath && namedFiles.get(token.filePath)) || token.theme;
    return named === 'blue-light' || named === 'blue-dark' ? [named] : [];
  }));
  const bundledDark = new Set(tokens.filter(token => token.theme === 'dark' && blueSheets.has(token.sheet)).map(token => token.sheet));
  const hasDedicatedThemes = explicitBlue.size === 2;
  const blueDarkNames = new Set(tokens.filter(token => token.theme === 'dark' && blueSheets.has(token.sheet)).map(token => token.name));
  const sources = new Map<string, string>();
  const assignments: [string, PilotToken][] = [];
  for (const token of tokens) {
    if (hasDedicatedThemes && bundledDark.has(token.sheet)) continue;
    const namedFile = token.filePath && namedFiles.get(token.filePath);
    const colorVariant = token.theme === 'light' || token.theme === 'dark';
    const id = colorVariant && (blueSheets.has(token.sheet) || namedFile === `blue-${token.theme}`) ? `blue-${token.theme}`
      : token.theme ?? (namedFile || (!hasDedicatedThemes && blueDarkNames.has(token.name) ? 'blue-light' : 'base'));
    const previous = sources.get(token.id);
    sources.set(token.id, previous && previous !== id ? 'base' : id);
    assignments.push([id, token]);
  }
  const groups = new Map<string, Map<string, PilotToken>>();
  for (const [id, token] of assignments) {
    const scope = sources.get(token.id) ?? id;
    let definitions = groups.get(scope);
    if (!definitions) groups.set(scope, definitions = new Map());
    const previous = definitions.get(token.name);
    if (!previous || tokenPriority(token) >= tokenPriority(previous)) definitions.set(token.name, token);
  }
  const shared = groups.get('base');
  const pairedLight = hasDedicatedThemes ? [] : [...(groups.get('blue-light') ?? [])].filter(([name]) => blueDarkNames.has(name));
  return [...groups].sort(([a], [b]) => {
    const rank = (id: string) => id === 'base' && !groups.has('blue-light') ? 0 : /(?:^|-)light$/.test(id) ? 1 : id === 'base' ? 3 : 2;
    return rank(a) - rank(b) || a.localeCompare(b);
  }).map(([id, definitions]) => ({
    id,
    tokens: [...definitions.values()].sort((a, b) => a.name.localeCompare(b.name)),
    definitions: new Map([...(shared ?? []), ...(id === 'base' ? pairedLight : []), ...definitions]),
  }));
}

function tokenPriority(token: PilotToken) {
  const layered = token.context.some(item => item.startsWith('@layer '));
  const specificity = Math.max(...token.selector.split(',').map(selector => {
    const part = selector.trim();
    return (/:root|\[|\./.test(part) ? 10 : 0) + (/^(?:html|body)/i.test(part) ? 1 : 0);
  }));
  return (token.important ? 100 : 0) + (layered === token.important ? 20 : 0) + specificity;
}

export function createPilotSource(source: string, stylesheets: readonly PilotStylesheet[] = []): PilotSource {
  const doc = parse(source, { sourceCodeLocationInfo: true, scriptingEnabled: false });
  const nodes = new Map<string, PilotNode>();
  const tableStyles = new Map<string, TableStyle>();
  let controlStyles: ControlStyles | undefined;
  const reservedAnchors = new Set<string>();
  const reservedColumns = new Set<string>();
  let headEnd: number | undefined;
  const tokens = stylesheets.filter(sheet => !sheet.hrefs?.length).flatMap(({ filePath, text }) => findTokens(text, 0, undefined, filePath));
  const linkedStylesheets = new Map(stylesheets.flatMap(sheet => (sheet.hrefs ?? []).map(href => [href, sheet] as const)));
  const linkedTokens = new Map<string, PilotToken[]>();
  const stylesheetRefs = new Set<string>();
  function shifted(range: Range, offset: number): Range {
    return { startOffset: range.startOffset + offset, endOffset: range.endOffset + offset };
  }
  function visit(node: Html.Node, parentId: string | null, conditional: boolean, repeated: boolean, offset = 0) {
    if (!('childNodes' in node)) return;
    if ('tagName' in node) {
      const parsed = node.sourceCodeLocation;
      const loc: ElementLocation | null | undefined = parsed && offset ? {
        ...shifted(parsed, offset),
        ...(parsed.startTag ? { startTag: shifted(parsed.startTag, offset) } : {}),
        ...(parsed.endTag ? { endTag: shifted(parsed.endTag, offset) } : {}),
        ...(parsed.attrs ? { attrs: Object.fromEntries(Object.entries(parsed.attrs).map(([name, range]) => [name, shifted(range, offset)])) } : {}),
      } : parsed;
      const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
      if (node.tagName === 'script' && offset === 0 && attrs.get('type')?.toLowerCase() === 'text/x-template' && loc?.startTag && loc.endTag) {
        const start = loc.startTag.endOffset;
        const template = parseFragment(source.slice(start, loc.endTag.startOffset), { sourceCodeLocationInfo: true, scriptingEnabled: false });
        for (const child of template.childNodes) visit(child, parentId, true, repeated, start);
        return;
      }
      const anchor = attrs.get(pilotTableMarker);
      if (anchor) reservedAnchors.add(anchor);
      if (node.tagName === 'head') headEnd = loc?.endTag?.startOffset;
      if (node.tagName === 'el-table-column') {
        for (const name of (attrs.get('class-name') ?? '').split(/\s+/)) if (name.startsWith(pilotTableColumnPrefix)) reservedColumns.add(name);
      }
      const href = attrs.get('href');
      if (node.tagName === 'link' && href && attrs.get('rel')?.toLowerCase().split(/\s+/).includes('stylesheet')) {
        stylesheetRefs.add(href);
        const sheet = linkedStylesheets.get(href);
        if (sheet) {
          const media = attrs.get('media');
          const key = JSON.stringify([sheet.filePath, media]);
          let declarations = linkedTokens.get(key);
          if (!declarations) {
            declarations = findTokens(sheet.text, 0, media, sheet.filePath);
            linkedTokens.set(key, declarations);
          }
          declarations.forEach(token => tokens.push(token));
        }
      }
      if (node.tagName === 'style' && loc?.startTag && loc.endTag) {
        const text = source.slice(loc.startTag.endOffset, loc.endTag.startOffset);
        const tableAnchor = attrs.get(tableStyleMarker);
        if (attrs.has(controlStyleMarker)) {
          controlStyles = readControlStyles(source, { startOffset: loc.startTag.endOffset, endOffset: loc.endTag.startOffset });
        } else if (tableAnchor) {
          const rules = new Map<string, ProjectedStyles>();
          const ast = parseCss(text) as CssNode;
          ast.children?.forEach(rule => {
            if (rule.type !== 'Rule' || !rule.prelude || !rule.block) return;
            const values: ProjectedStyles = {};
            rule.block.children?.forEach(decl => {
              const key = pilotProjectedStyleKeys.find(name => name === decl.property);
              if (key && decl.value) values[key] = generateCss(decl.value);
            });
            rules.set(generateCss(rule.prelude), values);
          });
          tableStyles.set(tableAnchor, { range: loc, rules });
        } else tokens.push(...findTokens(text, loc.startTag.endOffset, attrs.get('media')));
      }
      if (node.namespaceURI !== htmlNamespace || ['script', 'style', 'noscript'].includes(node.tagName)) return;
      conditional ||= [...attrs.keys()].some(key => structuralBinding.test(key));
      repeated ||= attrs.has('v-for') || attrs.has('slot-scope') || attrs.has('scope') || [...attrs.keys()].some(key => key.startsWith('v-slot') || key.startsWith('#'));
      if (node.tagName === 'template') {
        if (conditional || repeated || attrs.has('slot')) {
          for (const child of (node as Html.Template).content.childNodes) visit(child, parentId, true, repeated, offset);
        }
        return;
      }
      const boundStyle = attrs.has(':style') || attrs.has('v-bind:style') || attrs.has('v-bind') || attrs.has('v-show');
      if (loc?.startTag && editableTags.has(node.tagName)) {
        const id = `p${loc.startOffset}`;
        const texts = attrs.has('v-html') || attrs.has('v-text') || ['textarea', 'select'].includes(node.tagName) ? [] : node.childNodes.flatMap((child, key) => {
          if (!('value' in child) || !child.sourceCodeLocation || !child.value.trim() || /{{|}}/.test(child.value)) return [];
          const range = shifted(child.sourceCodeLocation, offset);
          if (source.slice(range.startOffset, range.endOffset).includes('<')) return [];
          return [{ key, value: child.value, range }];
        });
        nodes.set(id, { id, tag: node.tagName, parentId, location: loc, attrs, texts, conditional, repeated, boundStyle });
        parentId = id;
      }
    }
    for (const child of node.childNodes) visit(child, parentId, conditional, repeated, offset);
  }
  visit(doc, null, false, false);
  function allocate(candidate: string, reserved: Set<string>) {
    while (reserved.has(candidate)) candidate += 'x';
    reserved.add(candidate);
    return candidate;
  }
  for (const node of [...nodes.values()]) {
    if (node.tag === 'el-table' && !node.attrs.has('v-bind')) {
      const savedAnchor = node.attrs.get(pilotTableMarker);
      const anchor = savedAnchor && /^p\d+x*$/.test(savedAnchor) ? savedAnchor : allocate(node.id, reservedAnchors);
      const id = node.id + '-rows';
      nodes.set(id, { ...node, id, tag: 'table-rows', parentId: node.id, conditional: true, repeated: true,
        boundStyle: false, attrs: new Map(), texts: [], projection: { tableId: node.id, anchor } });
    } else if (node.tag === 'el-table-column') {
      let parent = node.parentId;
      while (parent && nodes.get(parent)?.tag === 'el-table-column') parent = nodes.get(parent)?.parentId ?? null;
      const projection = nodes.get(parent + '-rows')?.projection;
      if (!projection) continue;
      const names = ['class-name', 'label-class-name'];
      if (node.attrs.has('v-bind') || names.some(name => node.attrs.has(':' + name) || node.attrs.has('v-bind:' + name))) continue;
      const savedClass = node.attrs.get('class-name')?.split(/\s+/).find(name => /^od-pilot-column-p\d+x*$/.test(name));
      const columnClass = savedClass ?? allocate(pilotTableColumnPrefix + node.id, reservedColumns);
      node.projection = { ...projection, columnClass };
      node.conditional = true;
    }
  }
  const themes = tokenThemes(tokens);
  const editable = new Map(themes.flatMap(theme => theme.tokens.map(token => [token.id, token] as const)));
  return { source, nodes, tokens: [...editable.values()], themes, stylesheetRefs: [...stylesheetRefs], stylesheets, tableStyles, controlStyles, headEnd };
}

export function addPilotVueSources(fileName: string, html: PilotSource, vue?: PagePilotVuePreview | null) {
  const files = new Map([[fileName, html]]);
  if (!vue) return { files, model: html };
  const combined = new Map(html.nodes);
  const tokens = [...html.tokens];
  for (const { filePath, source, nodes, globalStyles } of vue.components) {
    const templateLiteral = /\.[cm]?[jt]s$/i.test(filePath);
    const componentNodes = new Map(nodes.map(({ id, tag, parentId, range, startTag, endTag, attrs, texts, conditional, repeated, boundStyle }): [string, PilotNode] => [id, {
      id, tag, parentId, texts, conditional, repeated: !!repeated, boundStyle, templateLiteral,
      attrs: new Map(attrs.map(({ name, value }) => [name, value])),
      location: { ...range, startTag, ...(endTag ? { endTag } : {}), attrs: Object.fromEntries(attrs.map(({ name, range }) => [name, range])) },
    }]));
    let controlStyles: ControlStyles | undefined;
    const componentTokens = globalStyles.flatMap(({ sheet, range }) => {
      const { startOffset, endOffset } = range;
      const opening = source.slice(source.lastIndexOf('<style', startOffset), startOffset);
      if (opening.startsWith('<style') && opening.includes(controlStyleMarker)) {
        controlStyles = readControlStyles(source, range);
        return [];
      }
      return findTokens(source.slice(startOffset, endOffset), startOffset).map(token => ({ ...token, sheet, id: `${filePath}:${token.id}` }));
    });
    files.set(filePath, { source, nodes: componentNodes, tokens: componentTokens, stylesheets: [], stylesheetRefs: [], themes: [], controlStyles, templateLiteral });
    for (const [id, node] of componentNodes) combined.set(id, node);
    tokens.push(...componentTokens.map(token => ({ ...token, filePath })));
  }
  const themes = tokenThemes(tokens);
  return { files, model: { ...html, nodes: combined, themes, tokens: [...new Map(themes.flatMap(theme => theme.tokens.map(token => [token.id, token] as const))).values()] } };
}

export function resolvedTokenValue(tokens: ReadonlyMap<string, PilotToken>, edits: PilotDraft['tokens'], token: PilotToken) {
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

export function validTokenEdit(themes: PilotTheme[], edits: PilotDraft['tokens'], token: PilotToken, value: string) {
  if (!validCssValue(value)) return false;
  const dependencies = references(value);
  return themes.every(({ definitions }) => {
    if (definitions.get(token.name)?.id !== token.id) return true;
    const visited = new Set<string>();
    function reaches(name: string): boolean {
      if (name === token.name) return true;
      const next = definitions.get(name);
      if (!next || visited.has(name)) return false;
      visited.add(name);
      return (edits[next.id] === undefined ? next.dependencies : references(edits[next.id]!)).some(reaches);
    }
    return !dependencies.some(reaches);
  });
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
  let controlRules: Map<string, string> | undefined;
  const controlAnchors = new Set([...nodes.values()].map(node => node.attrs.get(controlStyleAnchor)).filter(Boolean));
  const activeTables = new Map<string, PilotTableProjection>();
  const tableEdits = new Map<string, TableStyle['rules']>();
  for (const node of nodes.values()) {
    const projection = node.projection;
    if (!projection) continue;
    const style: ProjectedStyles = {};
    for (const key of pilotProjectedStyleKeys) {
      const value = draft.elements[node.id]?.styles?.[key];
      const valid = value === undefined ? undefined : normalizeStyleValue(key, value);
      if (valid !== undefined) style[key] = valid;
    }
    const changed = Object.keys(style).length > 0;
    if (annotate || changed) activeTables.set(projection.tableId, projection);
    if (!changed) continue;
    const rules = tableEdits.get(projection.anchor) ?? new Map(model.tableStyles?.get(projection.anchor)?.rules);
    const selector = tableProjectionSelector(projection);
    rules.set(selector, { ...rules.get(selector), ...style });
    tableEdits.set(projection.anchor, rules);
  }
  for (const [anchor, rules] of tableEdits) {
    const code = [...rules].map(([selector, style]) =>
      `${selector} {${Object.entries(style).map(([key, value]) => `${key}: ${value} !important;`).join(' ')}}`).join('\n');
    const at = model.headEnd ?? source.length;
    edits.push({ ...(model.tableStyles?.get(anchor)?.range ?? { startOffset: at, endOffset: at }),
      value: `<style ${tableStyleMarker}="${anchor}">\n${code}\n</style>` });
  }
  if (annotate) {
    const sheets = new Set(tokens.flatMap(token => typeof token.sheet === 'number' ? [token.sheet] : []));
    for (const offset of sheets) {
      edits.push({ startOffset: offset - 1, endOffset: offset - 1, value: ` ${pilotStyleMarker}="${offset}"` });
    }
  }
  for (const node of nodes.values()) {
    if (node.tag === 'table-rows') continue;
    const change = draft.elements[node.id];
    const attributes: Record<string, string | null> = annotate ? { [marker]: node.id } : {};
    const table = activeTables.get(node.id);
    if (table && node.attrs.get(pilotTableMarker) !== table.anchor) attributes[pilotTableMarker] = table.anchor;
    const column = node.projection?.columnClass;
    if (column && (annotate || tableEdits.has(node.projection!.anchor) && change?.styles)) {
      for (const name of ['class-name', 'label-class-name']) {
        const current = node.attrs.get(name) ?? '';
        if (!current.split(/\s+/).includes(column)) attributes[name] = [current, column].filter(Boolean).join(' ');
      }
    }
    if (change) {
      const interactionStates = editableInteractionStates(node);
      if (interactionStates && (change.styles || change.stateStyles)) for (const state of ['normal', ...interactionStates] as const) {
        const styles = state === 'normal' ? change.styles : change.stateStyles?.[state];
        if (!styles) continue;
        const updates = styleKeys.flatMap(key => {
          const input = styles[key];
          const value = input === undefined ? undefined : normalizeStyleValue(key, input);
          return value === undefined ? [] : [[key, key + ':' + value + '!important'] as const];
        });
        if (!updates.length) continue;
        let anchor = attributes[controlStyleAnchor] ?? node.attrs.get(controlStyleAnchor);
        if (!anchor || !/^[a-z\d-]+$/.test(anchor)) {
          anchor = node.id;
          while (controlAnchors.has(anchor)) anchor += 'x';
          controlAnchors.add(anchor);
          attributes[controlStyleAnchor] = anchor;
        }
        const selector = controlStateSelector(`[${controlStyleAnchor}="${anchor}"]`, state);
        controlRules ??= new Map(model.controlStyles?.rules);
        const declarations = new Map<string, string>();
        const previous = controlRules.get(selector);
        if (previous) (parseCss(previous, { context: 'declarationList' }) as CssNode).children?.forEach(declaration => {
          if (declaration.property) declarations.set(declaration.property, generateCss(declaration));
        });
        for (const [key, value] of updates) declarations.set(key, value);
        controlRules.set(selector, [...declarations.values()].join(';'));
      }
      const inlineEdits = interactionStates ? undefined : change.styles;
      if (!node.projection && !node.boundStyle && (inlineEdits || (change.hidden && !node.conditional))) {
        const style = document.createElement('div').style;
        style.cssText = node.attrs.get('style') ?? '';
        for (const key of styleKeys) {
          const requested = inlineEdits?.[key];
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
      for (const [key, original] of Object.entries(editableTextAttributes(node))) {
        const value = change.attributes?.[key as PilotTextAttribute];
        if (value !== undefined && value !== original && !/{{|}}/.test(value)) attributes[key] = value;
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
  if (controlRules) {
    const states = ['normal', ...pilotInteractionStates] as const;
    const order = (selector: string) => states.findIndex(state => selector.endsWith(controlStateSelector('', state)));
    const code = [...controlRules].sort(([a], [b]) => order(a) - order(b))
      .map(([selector, declarations]) => `${selector} {${declarations}}`).join('\n');
    const at = model.headEnd ?? source.length;
    const existing = model.controlStyles;
    edits.push({ ...(existing?.range ?? { startOffset: at, endOffset: at }),
      value: existing ? `\n${code}\n` : `\n<style ${controlStyleMarker}>\n${code}\n</style>\n` });
  }

  // Keep generated HTML inside the original JavaScript literal. The Vue compiler decodes these entities.
  if (model.templateLiteral) {
    for (const edit of edits) edit.value = edit.value.replaceAll('\\', '&#92;').replaceAll('`', '&#96;').replaceAll('${', '&#36;{');
  }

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
  return name.match(/^--((?:h|hui)-[^_-]+)[_-]/)?.[1] ?? name.match(/^--([^_-]+)[_-]/)?.[1] ?? name.slice(2);
}
