import type { ProjectFile } from '@open-design/contracts';
import type { ManualEditStyles } from './types';

export interface VariableOrigin {
  file: string; // Empty for a <style> in the document.
  scope: string;
  value: string;
  index: number;
  count: number;
}

export interface EditVariable {
  name: string;
  value: string;
  source?: string;
  scope?: string;
  ambiguous?: boolean;
  duplicates?: string[];
  occurrence?: number;
  origin?: VariableOrigin | 'runtime' | 'mismatch' | 'missing';
  activeValue?: string;
  linked?: boolean;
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

// Compiled theme CSS can contain ten decimal places per RGB channel.
// Keep the authored string for source matching, binding and round trips.
export function displayVariableValue(value: string): string {
  if (!value.includes('%')) return value;
  const match = /^rgba?\(\s*(\d*\.?\d+)%(?:\s*,\s*|\s+)(\d*\.?\d+)%(?:\s*,\s*|\s+)(\d*\.?\d+)%(?:\s*[,/]\s*(\d*\.?\d+)(%)?)?\s*\)$/i.exec(value);
  if (!match) return value;
  const channels = match.slice(1, 4).map(n => Math.round(Math.min(100, Number(n)) * 255 / 100));
  const alpha = match[4] === undefined ? 1 : Number(match[4]) / (match[5] ? 100 : 1);
  if (alpha < 1) return 'rgba(' + channels.join(', ') + ', ' + Number(alpha.toFixed(4)) + ')';
  return '#' + channels.map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
}

// Long gradients can contain many named stops. Keep the tighter bound for
// unrelated custom properties (including embedded assets).
export const MAX_GRADIENT_LENGTH = 4096;

export function variableValueFits(value: string) {
  return value.length <= 256 || (value.length <= MAX_GRADIENT_LENGTH && /^(?:linear|radial)-gradient\(/i.test(value));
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

// CSSOM serializes attribute selectors with quotes and normalizes whitespace.
function canonicalScope(scope: string) {
  return scope.replace(/=\s*(['"])([\w-]+)\1/g, '=$2')
    .replace(/\s*([,>+~])\s*/g, '$1').replace(/:\s+/g, ':').replace(/@media\s*\(/gi, '@media(').trim();
}

export function resolveVariableSources(rows: EditVariable[], live: EditVariable[], page: string, name?: string) {
  const byName = new Map<string, EditVariable[]>();
  for (const row of rows) {
    if (isJsonVariable(row)) continue;
    if (!byName.has(row.name)) byName.set(row.name, []);
    byName.get(row.name)!.push(row);
  }
  const winners = new Map<EditVariable, EditVariable>();
  const unlocated: EditVariable[] = [];
  let initial: EditVariable | undefined;
  let fallback: ReturnType<typeof variableGraph> | undefined;
  for (const variable of live) {
    const candidates = byName.get(variable.name) ?? [];
    const origin = variable.origin;
    let match: EditVariable | undefined;
    let occurrence: number | undefined;
    let ambiguous = false;
    if (origin && typeof origin === 'object') {
      const matches = candidates.filter(row => row.source === (origin.file || page)
        && canonicalScope(row.scope ?? '') === canonicalScope(origin.scope));
      const row = matches.length === 1 ? matches[0] : undefined;
      ambiguous = matches.length > 1;
      if (row?.duplicates) {
        // CSSOM combines repeated properties inside one rule. A unique raw
        // value can still identify the winning declaration in the source.
        const values = row.duplicates;
        const index = values.length === origin.count ? origin.index : values.indexOf(origin.value);
        ambiguous = values.length !== origin.count && index !== values.lastIndexOf(origin.value);
        if (!ambiguous && values[index] === origin.value) {
          match = row;
          occurrence = index;
        }
      } else if (row && !row.ambiguous && origin.count === 1 && row.value === origin.value) {
        match = row;
      }
    } else if ((!origin || origin === 'missing') && candidates.length) {
      // Some preview transports expose computed values but not CSS rules.
      // Only use the page's dependency graph, never a file found by name.
      // A repeated :root may have one unambiguous matching occurrence.
      const eligible = candidates.filter(row => row.linked || row.source === page);
      if (eligible.length) {
        fallback ??= variableGraph(rows.filter(row => row.linked || row.source === page));
        for (const row of eligible) {
          const values = row.duplicates ?? [row.value];
          for (let i = 0; i < values.length; i++) {
            const raw = values[i]!;
            if (raw !== variable.value && (!boundVariable(raw)
              || fallback.trace({ ...row, value: raw }).resolved !== variable.value)) continue;
            if (match) ambiguous = true;
            match = row;
            occurrence = row.duplicates ? i : undefined;
          }
        }
        if (ambiguous) match = undefined;
      }
    }
    if (match) {
      const current = { ...match, activeValue: variable.value, ...(occurrence === undefined ? {} : {
        occurrence, ambiguous: false, value: match.duplicates![occurrence]!,
      }) };
      winners.set(match, current);
      if (variable.name === name) initial = current;
    } else {
      const missing: EditVariable = { ...variable, activeValue: variable.value,
        ambiguous: ambiguous || (!origin && (candidates.length > 1 || candidates.some(row => row.ambiguous))),
        origin: typeof origin === 'object'
          ? candidates.some(row => row.source === (origin.file || page)) ? 'mismatch' : 'missing'
          : origin };
      unlocated.push(missing);
      if (variable.name === name) initial = missing;
    }
  }
  // Before a live snapshot arrives, a missing binding must not select an
  // unrelated theme's definition just because it appears first in the list.
  const graph = variableGraph([...rows.map(row => winners.get(row) ?? row), ...unlocated]);
  return { graph, initial };
}

export function variableGraph(items: EditVariable[]) {
  const tables = new Map<string, Map<string, EditVariable>>();
  const active = new Map<string, EditVariable>();
  const scopes = new Map<ReturnType<typeof referenceScope>, Map<string, EditVariable | null>>();
  for (const item of items) {
    const key = tableName(item);
    if (!tables.has(key)) tables.set(key, new Map());
    tables.get(key)!.set(item.name, item);
    if (item.activeValue !== undefined) active.set(item.name, item);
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
    if (item.activeValue !== undefined) result.push(active);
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
  function trace(item: EditVariable, resolveStops = true) {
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
    const original = tables.get(tableName(item))?.get(item.name);
    const liveValue = original?.value === item.value ? original.activeValue : undefined;
    let resolved = liveValue ?? current?.value;
    // Non-active tables have no browser-computed preview. Substitute simple
    // color aliases only in the preview, keeping the source path intact.
    if (resolveStops && !liveValue && current && resolved && /^(?:linear|radial)-gradient\(/i.test(resolved)) {
      const order = sources(current);
      resolved = resolved.replace(/var\(\s*(--[\w\u0080-\uFFFF-]+)\s*\)/gu, (raw, name: string) => {
        const stop = order.find(source => source.has(name))?.get(name);
        const color: string | undefined = stop && !stop.ambiguous ? trace(stop, false).resolved : undefined;
        return color && compatibleValue('color', color) ? color : raw;
      });
    }
    return { path, cycle: false, resolved };
  }
  function invalid(item: EditVariable, value: string) {
    if (!value || !variableValueFits(value) || item.ambiguous || !item.source) return true;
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
  return { tables, active, trace, invalid, referenceGroups };
}
