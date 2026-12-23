import { expect, it } from 'vitest';
import { formatEditHistory, historyBatch, historyPreviewPatches } from '../../src/edit-mode/history';
import type { ManualEditHistoryEntry, ManualEditPatch } from '../../src/edit-mode/types';

function record(patch: ManualEditPatch, before = {}): ManualEditHistoryEntry {
  const delta = { baseDigest: 'private-digest', edits: [] };
  return { id: 'internal', label: 'save', patch, before, forward: delta, inverse: delta, createdAt: 1 };
}

it('copies only the first and last values of a field without changing individual undo steps', () => {
  const entries = [
    record({ kind: 'set-style', id: 'hero', styles: { fontSize: '24px' } }, { fontSize: '20px' }),
    record({ kind: 'set-style', id: 'subtitle', styles: { fontSize: '15px' } }, { fontSize: '14px' }),
    record({ kind: 'set-style', id: 'hero', styles: { fontSize: '20px', color: 'red' } },
      { fontSize: '16px', color: 'blue' }),
  ];
  const original = structuredClone(entries);
  expect(formatEditHistory('index.html', entries, [], 'zh-CN')).toBe([
    '## 已保存的修改 · `index.html` (2)', '',
    '1. `hero` · `font-size` `16px` → `24px` · `color` `blue` → `red`',
    '2. `subtitle` · `font-size` `14px` → `15px`',
  ].join('\n'));
  expect(entries).toEqual(original);
  expect(formatEditHistory('index.html', entries.slice(1), [], 'zh-CN')).toContain('`16px` → `20px`');
});

it('omits reverted fields while keeping distinct interaction states and numbering the remaining edits', () => {
  const reverted = [
    record({ kind: 'set-style', id: 'hero', styles: { color: 'blue' } }, { color: 'var(--brand)' }),
    record({ kind: 'set-style', id: 'hero', styles: { color: 'var(--brand)' } }, { color: 'blue' }),
  ];
  expect(formatEditHistory('index.html', reverted, [], 'zh-CN').trim()).toBe('## 已保存的修改 · `index.html` (0)');
  const hover = record({ kind: 'set-style', id: 'hero', styles: { color: 'green' },
    interaction: { state: 'hover', scope: '.hero', exclusions: {} } }, { color: 'red' });
  expect(formatEditHistory('index.html', [reverted[0]!, hover, reverted[1]!], [], 'en')).toBe([
    '## Saved edits · `index.html` (1)', '',
    '1. `hero` · `hover` · `color` `red` → `green`',
  ].join('\n'));
});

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

it('includes each gradient stop binding when copying edit history', () => {
  const image = 'linear-gradient(135deg, var(--start), var(--end))';
  const text = formatEditHistory('index.html', [
    record({ kind: 'set-style', id: 'cta', styles: { backgroundImage: image } }),
  ], [
    { name: '--start', value: '#1277ff', source: 'colors.css', scope: ':root' },
    { name: '--end', value: '#7744ff', source: 'colors.css', scope: ':root' },
  ], 'en');
  expect(text).toContain(image);
  expect(text).toContain('#1277ff');
  expect(text).toContain('#7744ff');
});

it('stops a history batch at another file or a broken digest chain', () => {
  const page = record({ kind: 'set-text', id: 'hero', value: 'Changed' });
  const table = record({ kind: 'set-token', token: '--ink', value: 'blue',
    definition: { source: 'global.css', name: '--ink', value: 'red', scope: ':root' } });
  const earlier = { ...page, inverse: { baseDigest: 'other-revision', edits: [] } };
  expect(historyBatch([page, table, page], 3, 'index.html')?.group).toEqual([page]);
  expect(historyBatch([table, table, page], -3, 'index.html')?.group).toEqual([table, table]);
  expect(historyBatch([page, earlier], 2, 'index.html')?.group).toEqual([page]);
  expect(historyBatch([earlier, page], -2, 'index.html')?.group).toEqual([earlier]);
});

it('collects all restored style keys per target and refreshes structural changes once', () => {
  const color = record({ kind: 'set-style', id: 'button', styles: { color: 'red' } });
  const size = record({ kind: 'set-style', id: 'button', styles: { fontSize: '16px' } });
  const text = record({ kind: 'set-text', id: 'label', value: 'Next' });
  expect(historyPreviewPatches([color, text, size, color, text])).toEqual([
    { kind: 'set-style', id: 'button', styles: { color: 'red', fontSize: '16px' } },
    text.patch,
  ]);
  expect(historyPreviewPatches([size, record({ kind: 'remove-element', id: 'button' })])).toBeNull();
});
