import { describe, expect, it } from 'vitest';
import {
  importLibraryFiles, libraryFile, moveLibraryItems, restoreLibraryItems, LIBRARY_MAX_BYTES,
  type WorkspaceLibraryItem,
} from '../../src/components/workspace-library-model';

function item(id: string, name: string, parentId: string | null = null, kind: WorkspaceLibraryItem['kind'] = 'folder'): WorkspaceLibraryItem {
  return { id, name, parentId, kind, ownerId: 'member', updatedBy: 'Ada', updatedAt: 1, size: 0 };
}

describe('project library file operations', () => {
  it('imports nested folders without flattening identically named files in different directories', () => {
    const files = ['research/one/note.md', 'research/two/note.md'].map(path => {
      const file = new File(['decision'], 'note.md');
      Object.defineProperty(file, 'webkitRelativePath', { value: path });
      return file;
    });
    const next = importLibraryFiles([], files, null, 'member', 'Ada');
    expect(typeof next).not.toBe('string');
    const rows = next as WorkspaceLibraryItem[];
    expect(rows.filter(row => row.kind === 'folder').map(row => row.name)).toEqual(['research', 'one', 'two']);
    expect(new Set(rows.filter(row => row.name === 'note.md').map(row => row.parentId)).size).toBe(2);
  });

  it('preserves colliding drafts for per-item server results without mutating existing materials', () => {
    const existing = [item('a', 'Brief.md', null, 'document')];
    const before = structuredClone(existing);
    const drafts = importLibraryFiles(existing, [new File(['a'], 'new.md'), new File(['b'], 'brief.md')], null, 'member', 'Ada') as WorkspaceLibraryItem[];
    expect(drafts).toHaveLength(3);
    expect(existing).toEqual(before);
    const nested = new File(['x'], 'note.md');
    Object.defineProperty(nested, 'webkitRelativePath', { value: 'Brief.md/note.md' });
    expect(Array.isArray(importLibraryFiles(existing, [nested], null, 'member', 'Ada'))).toBe(true);
  });

  it('accepts more than ten files and enforces the total batch size boundary', () => {
    const files = Array.from({ length: 25 }, (_, i) => new File(['x'], `${i}.png`));
    expect(Array.isArray(importLibraryFiles([], files, null, 'member', 'Ada'))).toBe(true);
    const file = new File(['x'], 'large.png');
    Object.defineProperty(file, 'size', { value: LIBRARY_MAX_BYTES, configurable: true });
    expect(Array.isArray(importLibraryFiles([], [file], null, 'member', 'Ada'))).toBe(true);
    Object.defineProperty(file, 'size', { value: LIBRARY_MAX_BYTES + 1 });
    expect(importLibraryFiles([], [file], null, 'member', 'Ada')).toBe('sizeLimit');
    const halves = ['one.png', 'two.png'].map(name => { const part = new File(['x'], name); Object.defineProperty(part, 'size', { value: LIBRARY_MAX_BYTES / 2 + 1 }); return part; });
    expect(importLibraryFiles([], halves, null, 'member', 'Ada')).toBe('sizeLimit');
  });

  it('blocks cycles and missing destinations while leaving sibling conflicts to the server', () => {
    const rows = [item('a', 'Research'), item('b', 'Notes', 'a'), item('c', 'Brief.md', 'a', 'document'), item('d', 'brief.md', 'b', 'document')];
    expect(moveLibraryItems(rows, ['a'], 'b')).toBe('invalidMove');
    expect(moveLibraryItems(rows, ['c'], 'missing')).toBe('invalidMove');
    expect((moveLibraryItems(rows, ['c'], 'b') as WorkspaceLibraryItem[]).find(row => row.id === 'c')?.parentId).toBe('b');
    expect(Array.isArray(moveLibraryItems(rows, ['c', 'd'], null))).toBe(true);
    expect((moveLibraryItems(rows, ['b'], null) as WorkspaceLibraryItem[]).find(row => row.id === 'b')?.parentId).toBeNull();
  });

  it('recovers ancestors and refuses a recovery that would overwrite a replacement file', () => {
    const rows = [item('a', 'Research'), item('b', 'Notes', 'a'), item('c', 'Brief.md', 'b', 'document')].map(row => ({ ...row, deletedAt: 100 }));
    const recovered = restoreLibraryItems(rows, ['c']) as WorkspaceLibraryItem[];
    expect(recovered.every(row => !row.deletedAt)).toBe(true);
    expect(restoreLibraryItems([...rows, item('d', 'brief.md', 'b', 'document')], ['c'])).toBe('duplicate');
    expect(rows.every(row => row.deletedAt === 100)).toBe(true);
  });

  it('preserves nesting when moving a selected folder together with its selected children', () => {
    const rows = [item('a', 'Research'), item('b', 'Notes', 'a'), item('c', 'Brief.md', 'b', 'document'), item('target', 'Delivery')];
    const moved = moveLibraryItems(rows, ['a', 'b', 'c'], 'target') as WorkspaceLibraryItem[];
    expect(moved.find(row => row.id === 'a')?.parentId).toBe('target');
    expect(moved.find(row => row.id === 'b')?.parentId).toBe('a');
    expect(moved.find(row => row.id === 'c')?.parentId).toBe('b');
    expect(moveLibraryItems(rows, ['a', 'b', 'c'], 'b')).toBe('invalidMove');
  });

  it('downloads the original file bytes even when a text search index is present', async () => {
    const file = new File(['original\r\nbytes'], 'note.txt');
    const row = { ...item('a', 'renamed.txt', null, 'document'), file, text: 'search index' };
    expect(await libraryFile(row).text()).toBe('original\r\nbytes');
    expect(libraryFile(row).name).toBe('renamed.txt');
  });
});
