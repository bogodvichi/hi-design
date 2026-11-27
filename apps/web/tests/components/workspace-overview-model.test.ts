import { describe, expect, it } from 'vitest';
import { addOverviewReferences, filterOverviewItems, overviewSourcesAt, overviewTasksAt, overviewSourcePath, moveOverviewItem, overviewNameIssue, ungroupOverviewFolder, type OverviewItem, type OverviewSession, type OverviewSource } from '../../src/components/workspace-overview-model';

const items: OverviewItem[] = [
  { id: 'one', parentId: null, kind: 'folder', name: 'Product' },
  { id: 'nested', parentId: 'one', kind: 'folder', name: 'Mobile' },
  { id: 'file', parentId: 'nested', kind: 'reference', name: 'Checkout', sourceId: 'pixso', linkedAt: 0 },
  { id: 'two', parentId: null, kind: 'folder', name: 'Delivery' },
  { id: 'collision', parentId: 'two', kind: 'folder', name: 'Mobile' },
  { id: 'notes', parentId: 'two', kind: 'reference', name: 'Notes', sourceId: 'notes-source', linkedAt: 0 },
];
const sources: OverviewSource[] = [{ id: 'pixso', name: 'checkout.pix', kind: 'pixso', fileKind: 'binary', conversationId: 'shopping-flow', conversation: 'Shopping flow', updatedAt: 1 }];

describe('project overview directory rules', () => {
  it('creates batch references with distinct IDs and numbers same-name files without changing existing entries', () => {
    const existing: OverviewItem[] = [...items, { id: 'existing', kind: 'reference', parentId: null, name: 'index.html', sourceId: 'index-source', linkedAt: 0 }];
    const selected = [{ ...sources[0]!, id: 'first', name: 'index.html' }, { ...sources[0]!, id: 'second', name: 'index.html', conversationId: 'other-task' }];
    const next = addOverviewReferences(existing, selected, null, 42) as OverviewItem[];
    expect(next.slice(existing.length).map(item => [item.name, item.sourceId, item.parentId, item.linkedAt])).toEqual([
      ['index (2).html', 'first', null, 42], ['index (3).html', 'second', null, 42],
    ]);
    expect(new Set(next.map(item => item.id)).size).toBe(next.length);
    expect(existing).toHaveLength(items.length + 1);
    expect(next.slice(0, existing.length)).toEqual(existing);
  });

  it('rejects invalid batch names atomically', () => {
    const selected = [{ ...sources[0]!, name: 'valid.html' }, { ...sources[0]!, id: 'invalid', name: 'bad/name.html' }];
    expect(addOverviewReferences(items, selected, 'one', 42)).toBe('invalidName');
    expect(items.some(item => item.name === 'valid.html')).toBe(false);
  });

  it('keeps the extension and stays within the name limit as duplicate numbers grow', () => {
    const name = `${'a'.repeat(195)}.html`;
    const selected = Array.from({ length: 10 }, (_, index) => ({ ...sources[0]!, id: `source-${index}`, name }));
    const next = addOverviewReferences([], selected, null, 42) as OverviewItem[];
    expect(next[0]?.name).toBe(name);
    expect(next[1]?.name).toBe(`${'a'.repeat(191)} (2).html`);
    expect(next[9]?.name).toBe(`${'a'.repeat(190)} (10).html`);
    expect(next.map(item => item.sourceId)).toEqual(selected.map(source => source.id));
    expect(next.every(item => item.name.length <= 200)).toBe(true);
  });

  it('shortens a duplicate name without splitting an emoji at the limit', () => {
    const name = `${'a'.repeat(190)}😀xyz.html`;
    const source = { ...sources[0]!, name };
    const next = addOverviewReferences([], [source, source], null, 42) as OverviewItem[];
    expect(next[1]?.name).toBe(`${'a'.repeat(190)} (2).html`);
  });

  it('fits a numbered alias when the extension alone leaves no room for the suffix', () => {
    const name = `a.${'b'.repeat(198)}`;
    const source = { ...sources[0]!, name };
    const next = addOverviewReferences([], [source, source], null, 42) as OverviewItem[];
    expect(next[0]?.name).toBe(name);
    expect(next[1]?.name).toBe(`${name.slice(0, 196)} (2)`);
    expect(next[1]?.sourceId).toBe(source.id);
  });

  it('scopes source files through nested project folders and task IDs independently of overview aliases', () => {
    const session: OverviewSession = { items, sourceNodes: [
      { id: 'folder', parentId: null, kind: 'folder', name: 'Product' },
      { id: 'nested-folder', parentId: 'folder', kind: 'folder', name: 'Desktop' },
      { id: 'shopping-flow', parentId: 'nested-folder', kind: 'conversation', name: 'Design' },
      { id: 'other-task', parentId: null, kind: 'conversation', name: 'Design' },
      { id: 'empty', parentId: null, kind: 'folder', name: 'Empty' },
    ], sources: [...sources, { ...sources[0]!, id: 'other-source', conversationId: 'other-task' }] };
    for (const id of [null, 'folder', 'nested-folder']) expect(overviewSourcesAt(session, id)).toEqual([]);
    expect(overviewSourcesAt(session, 'shopping-flow').map(source => source.id)).toEqual(['pixso']);
    expect(overviewTasksAt(session, null).map(node => node.id)).toEqual(['shopping-flow', 'other-task']);
    expect(overviewTasksAt(session, 'folder').map(node => node.id)).toEqual(['shopping-flow']);
    expect(overviewTasksAt(session, 'nested-folder').map(node => node.id)).toEqual(['shopping-flow']);
    expect(overviewTasksAt(session, 'empty')).toEqual([]);
    expect(overviewSourcesAt(session, 'other-task').map(source => source.id)).toEqual(['other-source']);
    expect(overviewSourcesAt(session, 'empty')).toEqual([]);
    expect(overviewSourcesAt(session, 'unknown')).toEqual([]);
    expect(overviewSourcePath(session.sourceNodes, 'shopping-flow')).toBe('Product / Desktop / Design');
    expect(overviewSourcePath(session.sourceNodes, 'other-task')).toBe('Design');
    expect(overviewSourcePath(session.sourceNodes, 'unknown')).toBe('');
  });

  it('keeps the complete ancestor path for combined source and conversation search', () => {
    expect(filterOverviewItems(items, sources, 'shopping', 'pixso').map(item => item.id)).toEqual(['one', 'nested', 'file']);
    expect(filterOverviewItems(items, sources, 'mobile', 'all').map(item => item.id)).toEqual(['one', 'nested', 'file', 'two', 'collision']);
    expect(filterOverviewItems(items, sources, '', 'hidesign')).toEqual([]);
  });

  it('moves a directory with its subtree and rejects cycles and name collisions', () => {
    expect(moveOverviewItem(items, 'one', 'nested')).toBe('invalidMove');
    expect(moveOverviewItem(items, 'one', 'one')).toBe('invalidMove');
    expect(moveOverviewItem(items, 'nested', 'two')).toBe('duplicate');
    const moved = moveOverviewItem(items, 'nested', null) as OverviewItem[];
    expect(moved.find(item => item.id === 'nested')?.parentId).toBeNull();
    expect(moved.find(item => item.id === 'file')?.parentId).toBe('nested');
    expect(items.find(item => item.id === 'nested')?.parentId).toBe('one');
  });

  it('validates sibling names without rejecting identical names in different directories', () => {
    expect(overviewNameIssue(items, 'one', '  MOBILE  ')).toBe('duplicate');
    expect(overviewNameIssue(items, null, 'Mobile')).toBeNull();
    expect(overviewNameIssue(items, 'one', 'Mobile', 'nested')).toBeNull();
    for (const name of [' ', '..', 'one/two', 'one\\two', 'bad\x7f', 'a'.repeat(201)]) expect(overviewNameIssue(items, null, name)).toBe('invalidName');
  });

  it('inserts before or after the indicated sibling and keeps folder descendants attached', () => {
    const before = moveOverviewItem(items, 'notes', 'two', { id: 'collision', position: 'before' }) as OverviewItem[];
    expect(before.filter(item => item.parentId === 'two').map(item => item.id)).toEqual(['notes', 'collision']);
    const after = moveOverviewItem(before, 'notes', 'two', { id: 'collision', position: 'after' }) as OverviewItem[];
    expect(after.filter(item => item.parentId === 'two').map(item => item.id)).toEqual(['collision', 'notes']);
    const roots = moveOverviewItem(items, 'two', null, { id: 'one', position: 'before' }) as OverviewItem[];
    expect(roots.filter(item => item.parentId === null).map(item => item.id)).toEqual(['two', 'one']);
    expect(roots.find(item => item.id === 'notes')?.parentId).toBe('two');
    expect(moveOverviewItem(items, 'one', 'one', { id: 'nested', position: 'after' })).toBe('invalidMove');
    expect(moveOverviewItem(items, 'notes', 'two', { id: 'notes', position: 'after' })).toBe('invalidMove');
    expect(moveOverviewItem(items, 'notes', 'two', { id: 'file', position: 'before' })).toBe('invalidMove');
  });

  it('appends a reparented item to its new folder or root when dropping inside', () => {
    const moved = moveOverviewItem(items, 'file', 'two') as OverviewItem[];
    expect(moved.filter(item => item.parentId === 'two').map(item => item.id)).toEqual(['collision', 'notes', 'file']);
    const root = moveOverviewItem(items, 'nested', null) as OverviewItem[];
    expect(root.filter(item => item.parentId === null).map(item => item.id)).toEqual(['one', 'two', 'nested']);
    expect(root.find(item => item.id === 'file')?.parentId).toBe('nested');
  });

  it('ungroups at the folder position while retaining nested descendants and reference fields', () => {
    const referenced = items.map(item => item.kind === 'reference' && item.id === 'file' ? { ...item, linkedAt: 42 } : item);
    const nested = ungroupOverviewFolder(referenced, 'nested') as OverviewItem[];
    expect(nested.filter(item => item.parentId === 'one').map(item => item.id)).toEqual(['file']);
    expect(nested.find(item => item.id === 'file')).toMatchObject({ parentId: 'one', sourceId: 'pixso', linkedAt: 42 });
    const root = ungroupOverviewFolder(items, 'one') as OverviewItem[];
    expect(root.filter(item => item.parentId === null).map(item => item.id)).toEqual(['nested', 'two']);
    expect(root.find(item => item.id === 'file')?.parentId).toBe('nested');
    expect(items.find(item => item.id === 'nested')?.parentId).toBe('one');
  });

  it('rejects ungrouping with sibling name conflicts without changing the folder', () => {
    const conflict = [...items, { id: 'root-mobile', name: 'Mobile', kind: 'folder' as const, parentId: null }];
    expect(ungroupOverviewFolder(conflict, 'one')).toBe('duplicate');
    expect(conflict.find(item => item.id === 'nested')?.parentId).toBe('one');
    expect(conflict.some(item => item.id === 'one')).toBe(true);
  });

  it('ungroups an empty folder and allows a child to have the removed folder name', () => {
    const empty = items.filter(item => item.id !== 'file');
    expect(ungroupOverviewFolder(empty, 'nested')).toEqual(empty.filter(item => item.id !== 'nested'));
    const sameName = items.map(item => item.id === 'file' ? { ...item, name: 'Mobile' } : item);
    const result = ungroupOverviewFolder(sameName, 'nested') as OverviewItem[];
    expect(result.find(item => item.id === 'file')).toMatchObject({ parentId: 'one', name: 'Mobile' });
  });

});
