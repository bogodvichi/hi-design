import type { ProjectFileKind } from '../types';
import { randomUUID } from '../utils/uuid';

export type OverviewSourceKind = 'hidesign' | 'pixso' | 'ai';
export type OverviewFileKind = ProjectFileKind | 'stylesheet';
export interface OverviewSource {
  id: string;
  name: string;
  conversationId: string;
  conversation: string;
  kind: OverviewSourceKind;
  fileKind: OverviewFileKind;
  path?: string;
  updatedAt: number;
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
interface OverviewItemBase {
  id: string;
  parentId: string | null;
  name: string;
}
export type OverviewItem = OverviewItemBase & (
  | { kind: 'folder'; sourceId?: never; linkedAt?: never }
  | { kind: 'reference'; sourceId: string; linkedAt: number }
);
export interface OverviewSession { items: OverviewItem[]; sources: OverviewSource[]; sourceNodes: OverviewSourceNode[]; folderSequence?: number }
export interface OverviewPlacement { id: string; position: 'before' | 'after' }

// Frontend fixtures only. No server writes or browser-storage persistence.
export const OVERVIEW_DEMO_REVISION = 4;
const sessions = new Map<string, OverviewSession>();
export function overviewSession(scope: string, create: () => OverviewSession): OverviewSession {
  if (!sessions.has(scope)) sessions.set(scope, create());
  return sessions.get(scope)!;
}
export function writeOverviewSession(scope: string, session: OverviewSession): void { sessions.set(scope, session); }

export function addOverviewReferences(items: OverviewItem[], sources: OverviewSource[], parentId: string | null, linkedAt: number): OverviewItem[] | 'invalidName' {
  const next = [...items];
  for (const source of sources) {
    const original = source.name.trim();
    if (overviewNameIssue(next, parentId, original) === 'invalidName') return 'invalidName';
    const dot = original.lastIndexOf('.');
    const stem = dot > 0 ? original.slice(0, dot) : original;
    const extension = dot > 0 ? original.slice(dot) : '';
    let name = original;
    let n = 2;
    while (overviewNameIssue(next, parentId, name) === 'duplicate') name = `${stem} (${n++})${extension}`;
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
  if (!name.trim() || name.trim() === '.' || name.trim() === '..' || /[/\\\x00-\x1f]/.test(name)) return 'invalidName';
  return items.some(item => item.parentId === parentId && item.id !== exceptId && item.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase()) ? 'duplicate' : null;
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
