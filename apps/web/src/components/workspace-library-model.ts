import { randomUUID } from '../utils/uuid';
import { WORKSPACE_LIBRARY_MAX_BYTES, type WorkspaceLibraryPermissions } from '@open-design/contracts';

export type LibraryKind = 'folder' | 'document' | 'image' | 'website' | 'archive' | 'other';
export interface WorkspaceLibraryItem {
  id: string;
  parentId: string | null;
  name: string;
  kind: LibraryKind;
  ownerId: string;
  updatedBy: string;
  updatedAt: number;
  size: number;
  file?: File;
  text?: string;
  url?: string;
  pinned?: boolean;
  deletedAt?: number;
  workspaceId?: string;
  digest?: string;
  permissions?: WorkspaceLibraryPermissions;
  matchesQuery?: boolean;
}

export interface PendingLibraryFiles {
  workspaceId: string;
  items: WorkspaceLibraryItem[];
}

export type LibraryIssue = 'duplicate' | 'invalidName' | 'sizeLimit' | 'invalidMove';
export const LIBRARY_MAX_BYTES = WORKSPACE_LIBRARY_MAX_BYTES;
export const LIBRARY_ACCEPT = '.ppt,.pptx,.xls,.xlsx,.doc,.docx,.pdf,.html,.htm,.jpg,.jpeg,.png,.gif,.webp,.svg,.md,.txt,.csv,.json,.zip';

// Account-scoped UI cache only. The project library API owns persistent data.
const sessions = new Map<string, WorkspaceLibraryItem[]>();
export function readLibrarySession(scope: string): WorkspaceLibraryItem[] {
  return sessions.get(scope) ?? [];
}
export function initializeLibrarySession(scope: string, createItems: () => WorkspaceLibraryItem[]): WorkspaceLibraryItem[] {
  if (!sessions.has(scope)) sessions.set(scope, createItems());
  return sessions.get(scope)!;
}
export function writeLibrarySession(scope: string, items: WorkspaceLibraryItem[]): void {
  sessions.set(scope, items);
}

export interface LibrarySort {
  key: 'name' | 'updatedAt';
  descending: boolean;
}

const defaultSort: LibrarySort = { key: 'updatedAt', descending: true };
const librarySorts = new Map<string, LibrarySort>();

export function readLibrarySort(scope: string): LibrarySort {
  return librarySorts.get(scope) ?? defaultSort;
}

export function writeLibrarySort(scope: string, sort: LibrarySort): void {
  librarySorts.set(scope, sort);
}

export function libraryChildren(
  items: WorkspaceLibraryItem[],
  visible: WorkspaceLibraryItem[],
  locale: string,
  sort: LibrarySort,
): Map<string | null, WorkspaceLibraryItem[]> {
  const byId = new Map(items.map(item => [item.id, item]));
  const rows = new Map(visible.map(item => [item.id, item]));
  // Restore ancestors of matching items so filtered results keep their location.
  for (const item of visible) {
    let parent = byId.get(item.parentId ?? '');
    while (parent && !rows.has(parent.id)) {
      rows.set(parent.id, parent);
      parent = byId.get(parent.parentId ?? '');
    }
  }

  const children = new Map<string | null, WorkspaceLibraryItem[]>();
  for (const item of rows.values()) {
    const parent = item.parentId && rows.has(item.parentId) ? item.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(item);
    children.set(parent, siblings);
  }
  for (const siblings of children.values()) {
    siblings.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
      || Number(b.kind === 'folder') - Number(a.kind === 'folder')
      || (sort.key === 'name' ? a.name.localeCompare(b.name, locale) : a.updatedAt - b.updatedAt) * (sort.descending ? -1 : 1));
  }
  return children;
}

export function libraryKind(name: string): LibraryKind {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(ext)) return 'image';
  if (['html', 'htm'].includes(ext)) return 'website';
  if (['zip', 'rar', '7z'].includes(ext)) return 'archive';
  if (['md', 'txt', 'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'csv', 'json'].includes(ext)) return 'document';
  return 'other';
}

export function libraryNameIssue(items: WorkspaceLibraryItem[], parentId: string | null, name: string, exceptId?: string): LibraryIssue | null {
  if (!name.trim() || name === '.' || name === '..' || /[/\\\x00-\x1f]/.test(name)) return 'invalidName';
  return items.some(item => !item.deletedAt && item.parentId === parentId && item.id !== exceptId && item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase()) ? 'duplicate' : null;
}

export function libraryDescendants(items: WorkspaceLibraryItem[], ids: string[]): Set<string> {
  const result = new Set(ids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of items) {
      if (item.parentId && result.has(item.parentId) && !result.has(item.id)) {
        result.add(item.id);
        changed = true;
      }
    }
  }
  return result;
}

export function moveLibraryItems(items: WorkspaceLibraryItem[], ids: string[], parentId: string | null): WorkspaceLibraryItem[] | LibraryIssue {
  // A selected folder carries its children; selecting both must not flatten the tree.
  const moving = items.filter(item => ids.includes(item.id) && !item.deletedAt).filter(item => {
    let parent = items.find(candidate => candidate.id === item.parentId);
    while (parent) {
      if (ids.includes(parent.id)) return false;
      parent = items.find(candidate => candidate.id === parent?.parentId);
    }
    return true;
  });
  const movingIds = new Set(moving.map(item => item.id));
  if (parentId && libraryDescendants(items, ids).has(parentId)) return 'invalidMove';
  if (parentId && !items.some(item => item.id === parentId && item.kind === 'folder' && !item.deletedAt)) return 'invalidMove';
  // Sibling conflicts are decided per item by the server, allowing partial success.
  return items.map(item => movingIds.has(item.id) ? { ...item, parentId } : item);
}

export function importLibraryFiles(items: WorkspaceLibraryItem[], files: File[], parentId: string | null, ownerId: string, updatedBy: string): WorkspaceLibraryItem[] | LibraryIssue {
  if (files.reduce((sum, file) => sum + file.size, 0) > LIBRARY_MAX_BYTES) return 'sizeLimit';
  const next = [...items];
  const now = Date.now();
  for (const file of files) {
    const path = (file.webkitRelativePath || file.name).split('/');
    let target = parentId;
    for (const segment of path.slice(0, -1)) {
      const existing = next.find(item => !item.deletedAt && item.parentId === target && item.name.toLocaleLowerCase() === segment.toLocaleLowerCase());
      if (existing?.kind === 'folder') target = existing.id;
      else {
        const issue = libraryNameIssue(next, target, segment);
        if (issue && issue !== 'duplicate') return issue;
        const folder: WorkspaceLibraryItem = { id: randomUUID(), name: segment, parentId: target, kind: 'folder', ownerId, updatedBy, updatedAt: now, size: 0 };
        next.push(folder);
        target = folder.id;
      }
    }
    const issue = libraryNameIssue(next, target, file.name);
    if (issue && issue !== 'duplicate') return issue;
    next.push({ id: randomUUID(), name: file.name, parentId: target, kind: libraryKind(file.name), ownerId, updatedBy, updatedAt: now, size: file.size, file });
  }
  return next;
}

export function restoreLibraryItems(items: WorkspaceLibraryItem[], ids: string[]): WorkspaceLibraryItem[] | LibraryIssue {
  const restoring = new Set(ids);
  // Restore ancestors too, so recovered files never disappear inside deleted folders.
  for (const id of restoring) {
    const parentId = items.find(item => item.id === id)?.parentId;
    if (parentId) restoring.add(parentId);
  }
  const next = items.map(item => restoring.has(item.id) ? { ...item, deletedAt: undefined } : item);
  for (const item of next.filter(item => restoring.has(item.id))) {
    if (libraryNameIssue(next, item.parentId, item.name, item.id)) return 'duplicate';
  }
  return next;
}

export function libraryFile(item: WorkspaceLibraryItem): File {
  return new File([item.file ?? item.text ?? item.url ?? ''], item.name, { type: item.file?.type || (item.text !== undefined ? 'text/plain' : 'text/uri-list') });
}

export function formatLibrarySize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
