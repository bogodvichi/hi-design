import parseCss from 'css-tree/parser';
import { parse as parseHtml, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { safeCssVariableValue, variableName, type EditVariable } from './variables';

type Located = EditVariable & { start: number; end: number; unit?: string };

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
        if (!value || value.length > 256) continue;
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
      if (value && value.length <= 256) entries.push({ source, name: path.join('.'), value, start, end: start + token[0].length });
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
      if (node.nodeName === 'style' && 'tagName' in node) {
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
    result.set(key, { name, value, source, ...(scope ? { scope } : {}), ...(result.has(key) ? { ambiguous: true } : {}) });
  }
  return [...result.values()].slice(0, 1500);
}

export function replaceVariable(text: string, variable: EditVariable, value: string): string | null {
  const { source, scope, name } = variable;
  if (!source || !value.trim() || value.length > 256) return null;
  const matches = definitions(source, text).filter(item => item.name === name && item.scope === scope);
  const item = matches[0];
  if (!item || matches.length !== 1 || item.value !== variable.value) return null;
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
  return definitions(source, next).some(row => row.name === name && row.scope === scope && row.value === value) ? next : null;
}
