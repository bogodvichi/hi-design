import { expect, it } from 'vitest';
import { formatEditHistory } from '../../src/edit-mode/history';
import type { ManualEditHistoryEntry, ManualEditPatch } from '../../src/edit-mode/types';

function record(patch: ManualEditPatch, before = {}): ManualEditHistoryEntry {
  const delta = { baseDigest: 'private-digest', edits: [] };
  return { id: 'internal', label: 'save', patch, before, forward: delta, inverse: delta, createdAt: 1 };
}

it('copies chronological Markdown with original CSS values and the final alias chain', () => {
  const base = { name: '--blue', value: '#3555cc', source: 'globals.css', scope: ':root' };
  const brand = { ...base, name: '--brand', value: 'var(--blue)' };
  const text = formatEditHistory('index.html', [
    record({ kind: 'set-token', token: '--brand', value: brand.value, definition: { ...brand, value: '#111' } }),
    record({ kind: 'set-style', id: 'hero', styles: { backgroundColor: 'var(--brand)' } }, { backgroundColor: '#333' }),
  ], [base, brand], 'zh-CN');
  expect(text).toContain('## 已保存的修改 · `index.html` (2)');
  expect(text).toContain('1. `hero` · `background-color` `#333` → `var(--brand)`');
  expect(text).toContain('2. `globals.css · :root` · `--brand` `#111` → `var(--blue)`');
  expect(text.match(/`--brand` → `--blue` → `#3555cc`/g)).toHaveLength(1);
  expect(text).not.toContain('private-digest');
});

it('omits source payloads and embedded image data and keeps text edits on one line', () => {
  const text = formatEditHistory('index.html', [
    record({ kind: 'set-full-source', source: 'secret' }),
    record({ kind: 'set-outer-html', id: 'card', html: '<b>secret</b>' }),
    record({ kind: 'set-image', id: 'avatar', src: 'data:image/png;base64,secret', alt: 'face' }),
    record({ kind: 'set-text', id: 'title', value: 'first\nsecond' }, { text: 'old' }),
  ], [], 'en');
  expect(text).toContain('`old` → `first\\nsecond`');
  expect(text).not.toContain('secret');
});
