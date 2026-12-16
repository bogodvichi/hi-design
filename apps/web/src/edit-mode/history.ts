import type { ManualEditHistoryEntry } from './types';
import { boundVariable, tableName, variableGraph, type EditVariable } from './variables';

// Keep pasted context readable. Never include source patches, full documents
// or embedded binary assets in a conversation.
function code(raw: string) {
  const text = raw.replace(/data:[^\s)]+/gi, '[data URI]').replace(/\r?\n/g, '\\n').replaceAll('`', 'ˋ');
  return '`' + (text.length > 300 ? text.slice(0, 299) + '…' : text) + '`';
}

export function formatEditHistory(page: string, entries: ManualEditHistoryEntry[], variables: EditVariable[], locale: string) {
  const zh = locale.startsWith('zh');
  const graph = variableGraph(variables);
  const chains = new Set<string>();
  const lines = ['## ' + (zh ? '已保存的修改' : 'Saved edits') + ' · ' + code(page) + ' (' + entries.length + ')', ''];
  function chain(item: EditVariable) {
    const { path, cycle, resolved } = graph.trace(item);
    if (cycle || !resolved) return;
    chains.add(code(tableName(item)) + ' · ' + [...path.map(row => row.name), resolved].map(code).join(' → '));
  }
  for (const [index, { patch, before, targetLabel }] of [...entries].reverse().entries()) {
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
    const changes = patch.kind === 'set-style' ? patch.styles
      : patch.kind === 'set-attributes' ? patch.attributes
      : patch.kind === 'set-image' ? { src: patch.src, alt: patch.alt }
      : patch.kind === 'set-link' ? { text: patch.text, href: patch.href } : { text: patch.value };
    const values = Object.entries(changes).map(([key, value]) => {
      const prop = patch.kind === 'set-style' ? key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()) : key;
      const name = patch.kind === 'set-style' && boundVariable(value);
      if (name) {
        for (const item of variables) {
          if (item.name === name && item.scope && !item.ambiguous) chain(item);
        }
      }
      const old = before?.[key];
      return code(prop) + ' ' + (old === undefined ? '' : (old ? code(old) : '∅') + ' → ') + (value ? code(value) : '∅');
    });
    lines.push(label + values.join(' · '));
  }
  if (chains.size) lines.push('', '### ' + (zh ? '当前变量引用' : 'Current variable references'), ...[...chains].map(value => '- ' + value));
  return lines.join('\n');
}
