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

// JSON paths and CSS custom properties have separate reference syntax. CSS
// declarations can also share a selector across stylesheets and inline styles.
export function isJsonVariable(item: EditVariable) {
  return /\.json$/i.test(item.source ?? '');
}

function referenceScope(item: EditVariable) {
  if (isJsonVariable(item)) return null;
  return !item.source || /^(?:html|:root)$/i.test(item.scope ?? '') ? ':root' : item.scope;
}

export function variableGraph(items: EditVariable[]) {
  const tables = new Map<string, Map<string, EditVariable>>();
  const scopes = new Map<ReturnType<typeof referenceScope>, Map<string, EditVariable | null>>();
  for (const item of items) {
    const key = tableName(item);
    if (!tables.has(key)) tables.set(key, new Map());
    tables.get(key)!.set(item.name, item);
    const scope = referenceScope(item);
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    const shared = scopes.get(scope)!;
    // A bare reference cannot choose between conflicting external definitions.
    shared.set(item.name, shared.has(item.name) ? null : item);
  }
  function sources(item: EditVariable) {
    const scope = referenceScope(item);
    const result: ReadonlyMap<string, EditVariable | null>[] = [];
    const local = tables.get(tableName(item));
    const shared = scopes.get(scope);
    const globals = scopes.get(':root');
    if (local) result.push(local);
    if (shared) result.push(shared);
    if (scope !== null && scope !== ':root' && globals) result.push(globals);
    return result;
  }
  function referenceGroups(item: EditVariable) {
    const groups = new Map<string, string[]>();
    const seen = new Set([item.name]);
    for (const source of sources(item)) {
      for (const [name, row] of source) {
        if (seen.has(name)) continue;
        seen.add(name);
        if (!row || row.ambiguous) continue;
        const table = tableName(row);
        if (!groups.has(table)) groups.set(table, []);
        groups.get(table)!.push(name);
      }
    }
    return groups;
  }
  function references(item: EditVariable) {
    const names = [...item.value.matchAll(isJsonVariable(item) ? /\{([^{}]+)\}/g : /var\(\s*(--[\w\u0080-\uFFFF-]+)/gu)];
    const order = sources(item);
    return names.map(([, name]) => order.find(source => source.has(name!))?.get(name!) ?? undefined);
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
    const json = isJsonVariable(item);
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
  return { tables, trace, invalid, referenceGroups };
}
