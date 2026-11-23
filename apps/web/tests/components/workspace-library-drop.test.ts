import { describe, expect, it } from 'vitest';
import { readLibraryDrop } from '../../src/components/workspace-library-drop';
import { LIBRARY_MAX_BYTES } from '../../src/components/workspace-library-model';

function fileEntry(file: File): FileSystemEntry {
  return { name: file.name, isFile: true, isDirectory: false, file: (resolve: (file: File) => void) => resolve(file) } as FileSystemFileEntry;
}
function directory(name: string, batches: FileSystemEntry[][]): FileSystemEntry {
  return { name, isFile: false, isDirectory: true, createReader: () => {
    const pending = [...batches, []];
    return { readEntries: (resolve: (entries: FileSystemEntry[]) => void) => resolve(pending.shift() ?? []) };
  } } as FileSystemDirectoryEntry;
}
function drop(entries: FileSystemEntry[], files: File[] = []): DataTransfer {
  return { files, items: entries.map(entry => ({ webkitGetAsEntry: () => entry })) } as unknown as DataTransfer;
}

describe('library folder drops', () => {
  it('collects nested folder paths across multiple directory batches', async () => {
    const result = await readLibraryDrop(drop([directory('Research', [
      [fileEntry(new File(['a'], 'brief.md'))],
      [directory('Reviews', [[fileEntry(new File(['b'], 'design.png'))]])],
    ])]));
    expect(Array.isArray(result)).toBe(true);
    expect((result as File[]).map(file => file.webkitRelativePath)).toEqual(['Research/brief.md', 'Research/Reviews/design.png']);
  });

  it('retains plain files when directory entry APIs are unavailable', async () => {
    const file = new File(['image'], 'design.png');
    expect(await readLibraryDrop(drop([], [file]))).toEqual([file]);
  });

  it('rejects oversized folder contents without returning partial uploads', async () => {
    const large = new File(['image'], 'large.png');
    Object.defineProperty(large, 'size', { value: LIBRARY_MAX_BYTES + 1 });
    expect(await readLibraryDrop(drop([directory('Large', [[fileEntry(large)]])]))).toBe('sizeLimit');
  });

  it('accepts more than ten files in dropped folders and plain file batches', async () => {
    const files = Array.from({ length: 25 }, (_, index) => new File(['x'], `${index}.png`));
    const many = files.map(fileEntry);
    const folderFiles = await readLibraryDrop(drop([directory('Many', [many.slice(0, 12), many.slice(12)])]));
    expect(Array.isArray(folderFiles)).toBe(true);
    expect(folderFiles).toHaveLength(25);
    expect((folderFiles as File[])[24]?.webkitRelativePath).toBe('Many/24.png');
    expect(await readLibraryDrop(drop([], files))).toHaveLength(25);
  });

  it('rejects a combined batch over 100 MiB even when every file is below the limit', async () => {
    const files = ['a.png', 'b.png'].map(name => { const file = new File(['x'], name); Object.defineProperty(file, 'size', { value: LIBRARY_MAX_BYTES / 2 + 1 }); return file; });
    expect(await readLibraryDrop(drop([], files))).toBe('sizeLimit');
    expect(await readLibraryDrop(drop([directory('Folder', [files.map(fileEntry)])]))).toBe('sizeLimit');
  });
});
