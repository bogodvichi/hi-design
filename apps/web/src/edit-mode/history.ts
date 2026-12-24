import { applyProjectFileTextEdits } from '@open-design/contracts';
import { composeProjectFileTextEdits } from '../runtime/project-file-text-patch';
import { manualEditRuntimeSelector } from './runtime-target';
import type { ManualEditHistoryEntry, ManualEditPatch } from './types';
import { tableName, variableGraph, type EditVariable } from './variables';

// Keep pasted context readable. Never include source patches, full documents
// or embedded binary assets in a conversation.
function code(raw: string) {
  const text = raw.replace(/data:[^\s)]+/gi, '[data URI]').replace(/\r?\n/g, '\\n').replaceAll('`', 'ˋ');
  return '`' + (text.length > 300 ? text.slice(0, 299) + '…' : text) + '`';
}

type CopiedField = { key: string; old?: string; value: string };
type CopiedRow = Pick<ManualEditHistoryEntry, 'patch' | 'targetLabel'> & { fields: CopiedField[] };

// Keep the first occurrence in place and update only its copied value. The
// original patches and their inverse edits still represent individual steps.
function copiedRows(entries: ManualEditHistoryEntry[]) {
  const rows: CopiedRow[] = [];
  const seen = new Map<string, CopiedField>();
  for (const { patch, before, targetLabel } of [...entries].reverse()) {
    if (patch.kind === 'set-token' || patch.kind === 'set-full-source' || patch.kind === 'set-outer-html'
      || patch.kind === 'move-element' || patch.kind === 'remove-element') {
      // Structural edits can change which element a path identifies.
      if (patch.kind !== 'set-token') seen.clear();
      rows.push({ patch, targetLabel, fields: [] });
      continue;
    }
    const changes = patch.kind === 'set-style' ? patch.styles
      : patch.kind === 'set-attributes' ? patch.attributes
      : patch.kind === 'set-image' ? { src: patch.src, alt: patch.alt }
      : patch.kind === 'set-link' ? { text: patch.text, href: patch.href } : { text: patch.value };
    const fields: CopiedField[] = [];
    const interaction = patch.kind === 'set-style' ? patch.interaction : undefined;
    for (const [key, value] of Object.entries(changes)) {
      const kind = patch.kind === 'set-style' ? 'style' : key === 'text' && patch.kind !== 'set-attributes' ? 'text' : 'attribute';
      const id = JSON.stringify([patch.id, kind, interaction?.state ?? 'normal', interaction?.scope, key]);
      const previous = seen.get(id);
      if (previous) {
        previous.value = value;
      } else {
        const field = { key, old: before?.[key], value };
        fields.push(field);
        seen.set(id, field);
      }
    }
    if (fields.length) rows.push({ patch, targetLabel, fields });
  }
  return rows.filter(row => {
    if (!row.fields.length) return true; // Structural edits and variable definitions.
    row.fields = row.fields.filter(field => field.old !== field.value);
    return row.fields.length > 0;
  });
}

export function formatEditHistory(page: string, entries: ManualEditHistoryEntry[], variables: EditVariable[], locale: string,
  options?: { omitEmpty?: boolean }) {
  const zh = locale.startsWith('zh');
  const graph = variableGraph(variables);
  const chains = new Set<string>();
  const rows = copiedRows(entries);
  if (!rows.length && options?.omitEmpty) return '';
  const lines = ['## ' + (zh ? '已保存的修改' : 'Saved edits') + ' · ' + code(page) + ' (' + rows.length + ')', ''];
  function chain(item: EditVariable) {
    const { path, cycle, resolved } = graph.trace(item);
    if (cycle || !resolved) return;
    chains.add(code(tableName(item)) + ' · ' + [...path.map(row => row.name), resolved].map(code).join(' → '));
  }
  for (const [index, { patch, fields, targetLabel }] of rows.entries()) {
    const marker = (index + 1) + '. ';
    if (patch.kind === 'set-token') {
      const item = patch.definition;
      lines.push(marker + (item ? code(tableName(item)) + ' · ' : '') + code(patch.token)
        + ' ' + (item ? code(item.value) + ' → ' : '') + code(patch.value));
      const current = item && graph.tables.get(tableName(item))?.get(item.name);
      if (current && graph.trace(current).path.length > 1) chain(current);
      continue;
    }
    if (patch.kind === 'set-full-source') {
      lines.push(marker + (zh ? '替换页面源码' : 'Replaced page source'));
      continue;
    }
    const state = patch.kind === 'set-style' && patch.interaction ? ' · ' + code(patch.interaction.state) : '';
    const label = marker + (targetLabel ? code(targetLabel) + ' ' : '') + code(patch.id) + state + ' · ';
    if (patch.kind === 'move-element') {
      const position = patch.before ? (zh ? '插入到以下元素之前 ' : 'before ') + code(patch.before) : (zh ? '末尾' : 'end');
      lines.push(label + (zh ? '移动 ' : 'Move ') + code(patch.from) + ' → ' + code(patch.parent) + ' · ' + position);
      continue;
    }
    if (patch.kind === 'remove-element' || patch.kind === 'set-outer-html') {
      lines.push(label + (patch.kind === 'remove-element' ? (zh ? '删除元素' : 'Removed element') : (zh ? '替换元素 HTML' : 'Replaced element HTML')));
      continue;
    }
    const values = fields.map(({ key, old, value }) => {
      const prop = patch.kind === 'set-style' ? key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) : key;
      if (patch.kind === 'set-style' && value.includes('var(')) {
        const names = new Set(Array.from(value.matchAll(/var\(\s*(--[\w\u0080-\uFFFF-]+)/gu), match => match[1]));
        for (const item of variables) {
          if (names.has(item.name) && item.scope && !item.ambiguous) chain(item);
        }
      }
      return code(prop) + ' ' + (old === undefined ? '' : (old ? code(old) : '∅') + ' → ') + (value ? code(value) : '∅');
    });
    lines.push(label + values.join(' · '));
  }
  if (chains.size) lines.push('', '### ' + (zh ? '当前变量引用' : 'Current variable references'), ...[...chains].map(value => '- ' + value));
  return lines.join('\n');
}

export function historyTargetFile({ patch }: ManualEditHistoryEntry, page: string) {
  return patch.kind === 'set-token' ? patch.definition?.source ?? page : page;
}

// A history step stores both endpoints. Check the chain before applying any
// offsets, and never combine across a file boundary or an external revision.
export function historyBatch(entries: ManualEditHistoryEntry[], offset: number, page: string) {
  const first = entries[0];
  if (!first || !offset) return null;
  const file = historyTargetFile(first, page);
  const undo = offset > 0;
  const start = undo ? 'inverse' : 'forward';
  const end = undo ? 'forward' : 'inverse';
  const group = [first];
  let editCount = first[start].edits.length;
  for (let i = 1; i < Math.min(entries.length, Math.abs(offset)); i++) {
    const entry = entries[i]!;
    if (historyTargetFile(entry, page) !== file || entries[i - 1]![end].baseDigest !== entry[start].baseDigest) break;
    // Keep the merged request within the projectFileTextPatchSchema limit.
    editCount += entry[start].edits.length;
    if (editCount > 10_000) break;
    group.push(entry);
  }
  return {
    group, initial: first[start],
    apply(source: string) {
      const textPatch = group.length === 1 ? first[start] : {
        baseDigest: first[start].baseDigest,
        edits: composeProjectFileTextEdits(source.length, group.map(entry => entry[start].edits)),
      };
      return { textPatch, next: applyProjectFileTextEdits(source, textPatch.edits) };
    },
  };
}

// Read each affected field once from the final revision. Anything that needs
// new markup or interaction rules is restored by one document refresh.
export function historyPreviewPatches(group: ManualEditHistoryEntry[]) {
  const patches = new Map<string, ManualEditPatch>();
  for (const { patch } of group) {
    if (patch.kind === 'remove-element' && manualEditRuntimeSelector(patch.id)?.startsWith('body > ')) {
      // All top-level runtime deletions share one stylesheet in the final revision.
      patches.set('runtime-css', patch);
      continue;
    }
    if (patch.kind !== 'set-text' && (patch.kind !== 'set-style' || patch.interaction)) return null;
    const key = patch.kind + ':' + patch.id;
    const previous = patches.get(key);
    patches.set(key, previous?.kind === 'set-style' && patch.kind === 'set-style'
      ? { ...patch, styles: { ...previous.styles, ...patch.styles } } : patch);
  }
  return [...patches.values()];
}
