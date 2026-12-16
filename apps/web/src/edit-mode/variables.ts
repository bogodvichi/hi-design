import type { ProjectFile } from '@open-design/contracts';
import type { ManualEditStyles } from './types';

export interface EditVariable {
  name: string;
  value: string;
  source?: string;
  scope?: string;
  ambiguous?: boolean;
}

export const variableName = /^--[\w\u0080-\uFFFF-]+$/u;

export function boundVariable(value: string): string | undefined {
  return /^var\(\s*(--[\w\u0080-\uFFFF-]+)\s*(?:,.*)?\)$/u.exec(value)?.[1];
}

export function variableFiles(files: readonly ProjectFile[], entry: string) {
  const folder = entry.slice(0, entry.lastIndexOf('/') + 1);
  return files.filter(({ name, size }) =>
    size <= 512 * 1024 && !/(?:^|\/)(?:node_modules|vendor|\.[^/]+)\//i.test(name)
    && /(?:^|[/._-])(?:globals?|variables?|vars|tokens?|theme|colors?|palette|design-tokens)(?:[._/-][^/]*)?\.(?:css|json)$/i.test(name))
    .sort((a, b) => Number(b.name.startsWith(folder)) - Number(a.name.startsWith(folder)))
    .slice(0, 12);
}

export function compatibleValue(key: keyof ManualEditStyles, value: string) {
  if (!value || value.length > 256 || /[;{}<>\\]|(?:url|var|attr|env)\s*\(|\/\*/i.test(value)) return false;
  if (/^(?:initial|inherit|unset|revert|revert-layer)$/i.test(value)) return false;
  if (key === 'opacity' && !(Number(value) >= 0 && Number(value) <= 1)) return false;
  const prop = key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
  return typeof CSS !== 'undefined' && CSS.supports?.(prop, value) === true;
}

export function safeCssVariableValue(value: string) {
  if (/[;{}<>\\]|\/\*|!\s*important|(?:url|expression)\s*\(/i.test(value)) return false;
  return typeof CSS === 'undefined' || !CSS.supports || CSS.supports('--manual-edit', value);
}

export function tableName(item: EditVariable) {
  return [item.source, item.scope].filter(Boolean).join(' · ');
}

export function variableGraph(items: EditVariable[]) {
  const tables = new Map<string, Map<string, EditVariable>>();
  const defaults = new Map<string, EditVariable>();
  for (const item of items) {
    const key = tableName(item);
    if (!tables.has(key)) tables.set(key, new Map());
    tables.get(key)!.set(item.name, item);
    if (item.scope === ':root' || !item.source) defaults.set(item.name, item);
  }
  function references(item: EditVariable) {
    const local = tables.get(tableName(item));
    const json = /\.json$/i.test(item.source ?? '');
    const names = [...item.value.matchAll(json ? /\{([^{}]+)\}/g : /var\(\s*(--[\w\u0080-\uFFFF-]+)/gu)];
    return names.map(match => local?.get(match[1]!) ?? (json ? undefined : defaults.get(match[1]!)));
  }
  function trace(item: EditVariable) {
    const path: EditVariable[] = [];
    const seen = new Set<EditVariable>();
    let current: EditVariable | undefined = item;
    while (current) {
      path.push(current);
      if (seen.has(current)) return { path, cycle: true, resolved: undefined };
      seen.add(current);
      const reference: EditVariable | undefined = references(current)[0];
      if (!reference || !(boundVariable(current.value) || /^\{[^{}]+\}$/.test(current.value))) break;
      current = reference;
    }
    return { path, cycle: false, resolved: current?.value };
  }
  function invalid(item: EditVariable, value: string) {
    if (!value || value.length > 256 || item.ambiguous || !item.source) return true;
    const json = /\.json$/i.test(item.source);
    if (!json && !safeCssVariableValue(value)) return true;
    if (json && /[{}]/.test(value) && !/^\{[^{}]+\}$/.test(value)) return true;
    const visiting = new Set([item]);
    const checked = new Set<EditVariable>();
    function unsafe(next: EditVariable | undefined): boolean {
      if (!next || next.ambiguous || visiting.has(next) || visiting.size >= 100) return true;
      if (checked.has(next)) return false;
      visiting.add(next);
      const invalid = references(next).some(unsafe);
      visiting.delete(next);
      checked.add(next);
      return invalid;
    }
    return references({ ...item, value }).some(unsafe);
  }
  return { tables, trace, invalid };
}
