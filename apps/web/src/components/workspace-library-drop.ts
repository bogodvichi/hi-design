import { LIBRARY_MAX_BYTES, type LibraryIssue } from './workspace-library-model';

export async function readLibraryDrop(data: DataTransfer): Promise<File[] | LibraryIssue> {
  // Capture entries synchronously: the browser clears drag data after dispatch.
  const entries = Array.from(data.items ?? []).map(item => item.webkitGetAsEntry?.()).filter((entry): entry is FileSystemEntry => Boolean(entry));
  const files = Array.from(data.files);
  const collected: File[] = [];
  let total = 0;
  async function visit(entry: FileSystemEntry, parent: string): Promise<void> {
    const path = parent ? `${parent}/${entry.name}` : entry.name;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      total += file.size;
      if (total > LIBRARY_MAX_BYTES) throw 'sizeLimit';
      Object.defineProperty(file, 'webkitRelativePath', { value: path });
      collected.push(file);
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      while (true) {
        const children = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
        if (!children.length) break;
        for (const child of children) await visit(child, path);
      }
    }
  }
  try {
    for (const entry of entries) await visit(entry, '');
  } catch (error) {
    if (error === 'sizeLimit') return error;
    throw error;
  }
  const result = entries.length ? collected : files;
  if (result.reduce((sum, file) => sum + file.size, 0) > LIBRARY_MAX_BYTES) return 'sizeLimit';
  return result;
}
