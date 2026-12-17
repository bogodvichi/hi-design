import parseCss from 'css-tree/parser';
import { parse as parseHtml, type DefaultTreeAdapterTypes as Html } from 'parse5';
import type { ProjectFile } from '@open-design/contracts';
import { safeCssVariableValue, variableValueFits, variableFiles, variableName, type EditVariable } from './variables';

type Located = EditVariable & { start: number; end: number; unit?: string };

function imports(text: string): string[] {
  if (!/@import/i.test(text)) return [];
  const paths: string[] = [];
  try {
    const css = parseCss(text, { positions: true, parseRulePrelude: false, parseAtrulePrelude: false });
    for (const node of css.children) {
      if (node.type !== 'Atrule' || node.name?.toLowerCase() !== 'import') continue;
      const ref = /^(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^)\s]+))/i.exec(node.prelude?.value.trim() ?? '');
      if (ref) paths.push(ref[1] ?? ref[2] ?? ref[3]!);
    }
  } catch { /* Other linked sheets may still be readable. */ }
  return paths;
}

function linkedStyles(html: string) {
  const paths: string[] = [];
  let base: string | undefined;
  function visit(node: Html.Node) {
    if ('tagName' in node) {
      const attr = (key: string) => node.attrs.find(item => item.name === key)?.value;
      if (node.tagName === 'base') base ??= attr('href');
      if (node.tagName === 'link' && /\bstylesheet\b/i.test(attr('rel') ?? '') && attr('href')) paths.push(attr('href')!);
      if (node.tagName === 'style') {
        const asset = attr('data-od-inline-asset');
        if (asset) paths.push(asset);
        for (const child of node.childNodes) if ('value' in child) paths.push(...imports(child.value));
      }
    }
    if ('childNodes' in node) node.childNodes.forEach(visit);
  }
  visit(parseHtml(html));
  return { paths, base };
}

// Resolve against project paths only. Never fetch URLs supplied by an artifact.
export async function projectVariables(
  files: readonly ProjectFile[], entry: string, html: string, read: (name: string) => Promise<string | null>,
  loaded: readonly string[] = [], signal?: AbortSignal,
): Promise<EditVariable[]> {
  const assets = new Map(files.map(file => [file.name, file]));
  const queue: string[] = [];
  const seen = new Set<string>();
  const rows: EditVariable[] = [];
  const root = 'https://project.invalid/';
  const urlFor = (path: string) => root + path.split('/').map(encodeURIComponent).join('/');
  let remaining = 16 * 1024 * 1024;
  function enqueue(name: string) {
    const file = assets.get(name);
    if (!file || seen.has(name) || queue.length >= 64 || file.size > remaining || file.size > 4 * 1024 * 1024) return;
    remaining -= file.size;
    seen.add(name);
    queue.push(name);
  }
  function link(ref: string, base: string) {
    try {
      const url = new URL(ref, base);
      if (url.origin !== new URL(root).origin || !/\.css$/i.test(url.pathname)) return;
      enqueue(decodeURIComponent(url.pathname.slice(1)));
    } catch { /* Invalid URL or escape sequence. */ }
  }
  const document = linkedStyles(html);
  const page = urlFor(entry);
  let base = page;
  try { if (document.base) base = new URL(document.base, page).href; } catch { /* Invalid base. */ }
  for (const path of loaded) if (/\.css$/i.test(path)) enqueue(path);
  for (const path of document.paths) link(path, base);
  let cursor = 0;
  async function drain(linked: boolean) {
    while (cursor < queue.length && !signal?.aborted) {
      const batch = queue.slice(cursor, cursor + 6);
      cursor += batch.length;
      const texts = await Promise.all(batch.map(name => read(name).catch(() => null)));
      if (signal?.aborted) return;
      texts.forEach((text, i) => {
        if (!text) return;
        const name = batch[i]!;
        if (/\.css$/i.test(name)) for (const path of imports(text)) link(path, urlFor(name));
        const variables = fileVariables(name, text);
        if (linked) for (const variable of variables) variable.linked = true;
        rows.push(...variables);
      });
    }
  }
  await drain(true);
  for (const file of variableFiles(files.filter(file => !seen.has(file.name)), entry)) enqueue(file.name);
  await drain(false);
  return rows;
}

function cssDefinitions(source: string, text: string, offset = 0): Located[] {
  if (!text.includes('--')) return [];
  const entries: Located[] = [];
  const root = parseCss(text, { positions: true, parseRulePrelude: false, parseAtrulePrelude: false });
  function visit(block: typeof root, scope: string) {
    for (const node of block.children) {
      if (node.type === 'Rule' || node.type === 'Atrule') {
        const selector = (node.type === 'Atrule' ? '@' + node.name + ' ' : '') + (node.prelude?.value ?? '').trim();
        if (node.block) visit(node.block, [scope, selector].filter(Boolean).join(' · '));
      } else if (node.type === 'Declaration' && variableName.test(node.property)) {
        const { start, end } = node.value.loc;
        const raw = text.slice(start.offset, end.offset);
        const value = raw.trim();
        if (!value || !variableValueFits(value)) continue;
        const from = offset + start.offset + raw.indexOf(value);
        entries.push({ source, scope, name: node.property, value, start: from, end: from + value.length });
      }
    }
  }
  visit(root, '');
  return entries;
}

// After JSON validation, track each value's byte-preserving replacement range.
// Object order, whitespace, escaped keys and identical values must survive edits.
function jsonDefinitions(source: string, text: string): Located[] {
  const data: unknown = JSON.parse(text);
  const tokens = text.matchAll(/"(?:\\.|[^"\\])*"|[{}[\]]|[^\s,:"{}[\]]+/g);
  const next = () => tokens.next().value!;
  const entries: Located[] = [];
  function visit(node: unknown, path: string[], enabled: boolean, depth: number) {
    if (depth > 80) throw new Error('Too deeply nested');
    const token = next();
    const start = token.index;
    if (node && typeof node === 'object') {
      if (Array.isArray(node)) {
        for (const item of node) {
          const named = typeof item?.name === 'string';
          visit(item, named ? [item.name] : path, enabled && named, depth + 1);
        }
      } else {
        const record = node as Record<string, unknown>;
        const leaf = Object.hasOwn(record, '$value') ? '$value' : Object.hasOwn(record, 'value') ? 'value' : null;
        const dimension = leaf === 'value' && typeof record.unit === 'string' && typeof record.value === 'number';
        for (let i = 0, count = Object.keys(record).length; i < count; i++) {
          const key = JSON.parse(next()[0]) as string;
          const child = record[key];
          const include = leaf ? key === leaf : !key.startsWith('$')
            && !['schemaVersion', 'summary', 'source', 'generatedAt', 'format'].includes(key);
          visit(child, leaf ? path : [...path, key], enabled && include && !dimension, depth + 1);
        }
        if (enabled && dimension && path.length) {
          const end = next().index + 1;
          entries.push({ source, name: path.join('.'), value: String(record.value) + record.unit, unit: String(record.unit), start, end });
          return;
        }
      }
      const close = next()[0];
      if (close !== '}' && close !== ']') throw new Error('Ambiguous JSON key');
    } else if (enabled && path.length && (typeof node === 'number' || typeof node === 'string')) {
      const value = String(node).trim();
      if (value && variableValueFits(value)) entries.push({ source, name: path.join('.'), value, start, end: start + token[0].length });
    }
  }
  visit(data, [], true, 0);
  return entries;
}

function definitions(source: string, text: string): Located[] {
  try {
    if (/\.json$/i.test(source)) return jsonDefinitions(source, text);
    if (/\.css$/i.test(source)) return cssDefinitions(source, text);
    if (!/<style\b/i.test(text) || !text.includes('--')) return [];
    const entries: Located[] = [];
    function visit(node: Html.Node) {
      if (node.nodeName === 'style' && 'tagName' in node && !node.attrs.some(attr => attr.name === 'data-od-inline-asset')) {
        const loc = node.sourceCodeLocation;
        if (loc?.startTag && loc.endTag) {
          const start = loc.startTag.endOffset;
          entries.push(...cssDefinitions(source, text.slice(start, loc.endTag.startOffset), start));
        }
      } else if ('childNodes' in node) node.childNodes.forEach(visit);
    }
    visit(parseHtml(text, { sourceCodeLocationInfo: true }));
    return entries;
  } catch {
    return [];
  }
}

export function fileVariables(source: string, text: string): EditVariable[] {
  const result = new Map<string, EditVariable>();
  for (const { name, value, scope } of definitions(source, text)) {
    const key = JSON.stringify([scope, name]);
    const previous = result.get(key);
    if (previous) {
      previous.duplicates ??= [previous.value];
      previous.duplicates.push(value);
      previous.ambiguous = true;
      previous.value = value;
    } else {
      result.set(key, { name, value, source, ...(scope ? { scope } : {}) });
    }
  }
  // Component libraries can declare thousands of variables ahead of a
  // theme override. Truncation here loses the winning declaration entirely.
  return [...result.values()];
}

export function replaceVariable(text: string, variable: EditVariable, value: string): string | null {
  const { source, scope, name } = variable;
  if (!source || !value.trim() || !variableValueFits(value)) return null;
  const matches = definitions(source, text).filter(item => item.name === name && item.scope === scope);
  const { occurrence, duplicates } = variable;
  if (occurrence !== undefined) {
    if (!duplicates || matches.length !== duplicates.length || matches.some((row, i) => row.value !== duplicates[i])) return null;
  } else if (matches.length !== 1) return null;
  const item = matches[occurrence ?? 0];
  if (!item || item.value !== variable.value) return null;
  let insert = value;
  if (/\.json$/i.test(source)) {
    const raw = text.slice(item.start, item.end);
    const dimension = item.unit && /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]+)$/i.exec(value);
    if (dimension) {
      insert = raw.replace(/("value"\s*:\s*)-?[\d.eE+-]+/, (_, prefix) => prefix + Number(dimension[1]))
        .replace(/("unit"\s*:\s*)"[^"]*"/, (_, prefix) => prefix + JSON.stringify(dimension[2]));
    } else if (item.unit && (!/^\{[^{}]+\}$/.test(value) || Object.keys(JSON.parse(raw)).length !== 2)) {
      return null;
    } else if (typeof JSON.parse(raw) === 'number' && Number.isFinite(Number(value))) {
      insert = String(Number(value));
    } else {
      insert = JSON.stringify(value);
    }
  } else if (!safeCssVariableValue(value)) return null;
  const next = text.slice(0, item.start) + insert + text.slice(item.end);
  const updated = definitions(source, next).filter(row => row.name === name && row.scope === scope);
  return updated.length === matches.length && updated[occurrence ?? 0]?.value === value ? next : null;
}
