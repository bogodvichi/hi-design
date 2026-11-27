import { validWorkspaceLibraryName, WORKSPACE_LIBRARY_NAME_MAX_LENGTH, workspaceLibraryNameKey, type WorkspaceOverviewFileKind, type WorkspaceOverviewItem, type WorkspaceOverviewSource } from '@open-design/contracts';
import { randomUUID } from '../utils/uuid';

export type OverviewSourceKind = 'hidesign' | 'pixso' | 'ai';
export type OverviewFileKind = WorkspaceOverviewFileKind;
export interface OverviewSource {
  id: string;
  name: string;
  conversationId: string;
  conversation: string;
  kind: OverviewSourceKind;
  fileKind: OverviewFileKind;
  path?: string;
  updatedAt: number;
  updated?: boolean;
  publishedVersion?: number;
  preview?: WorkspaceOverviewSource['preview'];
  taskId?: string;
  html?: string;
  text?: string;
}
export interface OverviewSourceNode {
  id: string;
  parentId: string | null;
  name: string;
  kind: 'folder' | 'conversation';
  coverUrl?: string;
}
export type OverviewItem = WorkspaceOverviewItem;
export interface OverviewSession { items: OverviewItem[]; sources: OverviewSource[]; sourceNodes: OverviewSourceNode[]; folderSequence?: number }
export interface OverviewPlacement { id: string; position: 'before' | 'after' }

export function addOverviewReferences(items: OverviewItem[], sources: OverviewSource[], parentId: string | null, linkedAt: number): OverviewItem[] | 'invalidName' {
  const next = [...items];
  for (const source of sources) {
    let issue = overviewNameIssue(next, parentId, source.name);
    const original = source.name.trim();
    const dot = original.lastIndexOf('.');
    const stem = dot > 0 ? original.slice(0, dot) : original;
    const extension = dot > 0 ? original.slice(dot) : '';
    let name = original;
    for (let n = 2; issue === 'duplicate'; n++) {
      const suffix = ` (${n})`;
      const limit = WORKSPACE_LIBRARY_NAME_MAX_LENGTH - suffix.length;
      const keptExtension = extension.length < limit ? extension : '';
      const base = keptExtension ? stem : original;
      const prefix = base.slice(0, limit - keptExtension.length).replace(/[\uD800-\uDBFF]$/u, '');
      name = `${prefix}${suffix}${keptExtension}`.trim();
      issue = overviewNameIssue(next, parentId, name);
    }
    if (issue === 'invalidName') return 'invalidName';
    next.push({ id: randomUUID(), parentId, name, kind: 'reference', sourceId: source.id, linkedAt });
  }
  return next;
}

export function overviewSourcesAt(session: OverviewSession, locationId: string | null): OverviewSource[] {
  if (!session.sourceNodes.some(node => node.id === locationId && node.kind === 'conversation')) return [];
  return session.sources.filter(source => source.conversationId === locationId);
}

export function overviewTasksAt(session: OverviewSession, locationId: string | null): OverviewSourceNode[] {
  if (locationId === null) return session.sourceNodes.filter(node => node.kind === 'conversation');
  const ids = new Set([locationId]);
  for (const id of ids) for (const node of session.sourceNodes) if (node.parentId === id) ids.add(node.id);
  return session.sourceNodes.filter(node => node.kind === 'conversation' && ids.has(node.id));
}

export function overviewSourcePath(nodes: OverviewSourceNode[], id: string): string {
  const node = nodes.find(candidate => candidate.id === id);
  return node ? [node.parentId ? overviewSourcePath(nodes, node.parentId) : '', node.name].filter(Boolean).join(' / ') : '';
}

export function overviewDescendants(items: OverviewItem[], id: string): Set<string> {
  const ids = new Set([id]);
  for (const parent of ids) for (const item of items) if (item.parentId === parent) ids.add(item.id);
  return ids;
}

export function overviewNameIssue(items: OverviewItem[], parentId: string | null, name: string, exceptId?: string): 'invalidName' | 'duplicate' | null {
  if (!validWorkspaceLibraryName(name)) return 'invalidName';
  const key = workspaceLibraryNameKey(name);
  return items.some(item => item.parentId === parentId && item.id !== exceptId && workspaceLibraryNameKey(item.name) === key) ? 'duplicate' : null;
}

export function moveOverviewItem(items: OverviewItem[], id: string, parentId: string | null, placement?: OverviewPlacement): OverviewItem[] | 'invalidMove' | 'duplicate' {
  const item = items.find(candidate => candidate.id === id);
  if (!item || (parentId && (overviewDescendants(items, id).has(parentId) || !items.some(candidate => candidate.id === parentId && candidate.kind === 'folder')))) return 'invalidMove';
  if (placement && (placement.id === id || !items.some(candidate => candidate.id === placement.id && candidate.parentId === parentId))) return 'invalidMove';
  if (overviewNameIssue(items, parentId, item.name, id)) return 'duplicate';
  if (!placement && item.parentId === parentId) return items;
  const next = items.filter(candidate => candidate.id !== id);
  const index = placement ? next.findIndex(candidate => candidate.id === placement.id) + (placement.position === 'after' ? 1 : 0) : next.length;
  next.splice(index, 0, { ...item, parentId });
  return next;
}

export function ungroupOverviewFolder(items: OverviewItem[], id: string): OverviewItem[] | 'duplicate' {
  const folder = items.find(item => item.id === id && item.kind === 'folder');
  if (!folder) return items;
  const children = items.filter(item => item.parentId === id);
  if (children.some(item => overviewNameIssue(items, folder.parentId, item.name, folder.id))) return 'duplicate';
  const promoted = children.map(item => ({ ...item, parentId: folder.parentId }));
  return items.flatMap(item => item.id === id ? promoted : item.parentId === id ? [] : [item]);
}

export function overviewPath(items: OverviewItem[], item: OverviewItem): string {
  const parent = items.find(candidate => candidate.id === item.parentId);
  return parent ? `${overviewPath(items, parent)} / ${item.name}` : item.name;
}

export function filterOverviewItems(items: OverviewItem[], sources: OverviewSource[], query: string, kind: OverviewSourceKind | 'all'): OverviewItem[] {
  const q = query.trim().toLocaleLowerCase();
  const visible = new Set<string>();
  for (const item of items) {
    const source = sources.find(candidate => candidate.id === item.sourceId);
    if (kind !== 'all' && source?.kind !== kind) continue;
    if (q && ![overviewPath(items, item), source?.name, source?.conversation].some(value => value?.toLocaleLowerCase().includes(q))) continue;
    visible.add(item.id);
    let parent = items.find(candidate => candidate.id === item.parentId);
    while (parent) { visible.add(parent.id); parent = items.find(candidate => candidate.id === parent?.parentId); }
  }
  return items.filter(item => visible.has(item.id));
}
