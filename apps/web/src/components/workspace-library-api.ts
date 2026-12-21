import type { ChatAttachment, WorkspaceCollabContext, WorkspaceLibraryBatchResponse, WorkspaceLibraryListResponse, WorkspaceLibraryOperation, WorkspaceLibraryReferenceResponse, WorkspaceLibraryRevisionRequest, WorkspaceLibraryRevisionResponse, WorkspaceLibraryRevisionDraftRequest, WorkspaceLibraryRevisionDraftResponse } from '@open-design/contracts';
import { workspaceProjectHeaders } from '../state/projects';
import type { WorkspaceLibraryItem } from './workspace-library-model';

export const workspaceLibraryUrl = (workspaceId: string) => `/api/hdw/api/workspaces/${encodeURIComponent(workspaceId)}/library`;
export const libraryContentUrl = (workspaceId: string, itemId: string, download = false) => `${workspaceLibraryUrl(workspaceId)}/${encodeURIComponent(itemId)}/content${download ? '?download=1' : ''}`;
async function checked(response: Response) {
  const body = await response.json();
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'UNAVAILABLE');
  return body;
}
export async function loadWorkspaceLibrary(workspaceId: string, query: string, signal: AbortSignal): Promise<WorkspaceLibraryItem[]> {
  const body: WorkspaceLibraryListResponse = await checked(await fetch(`${workspaceLibraryUrl(workspaceId)}?q=${encodeURIComponent(query)}`, { cache: 'no-store', signal }));
  if (!Array.isArray(body.items)) throw new Error('UNAVAILABLE');
  return body.items;
}
export async function appendWorkspaceLibraryRevision(workspaceId: string, content: string, taskId?: string): Promise<WorkspaceLibraryRevisionResponse> {
  const request: WorkspaceLibraryRevisionRequest = { content, taskId };
  const result: WorkspaceLibraryRevisionResponse = await checked(await fetch(`${workspaceLibraryUrl(workspaceId)}/revisions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  }));
  if (!result.item?.id || !result.item.pinned) throw new Error('UNAVAILABLE');
  return result;
}
export async function generateWorkspaceLibraryRevision(taskId: string, request: WorkspaceLibraryRevisionDraftRequest, context: WorkspaceCollabContext | null | undefined, signal: AbortSignal): Promise<string> {
  const result: WorkspaceLibraryRevisionDraftResponse = await checked(await fetch(`/api/projects/${encodeURIComponent(taskId)}/library-revision-draft`, {
    method: 'POST', headers: { ...(context ? workspaceProjectHeaders(context) : {}), 'Content-Type': 'application/json' }, body: JSON.stringify(request), signal,
  }));
  if (!result.content?.trim()) throw new Error('EMPTY_DRAFT');
  return result.content;
}
export async function saveWorkspaceLibrary(workspaceId: string, previous: WorkspaceLibraryItem[], next: WorkspaceLibraryItem[], query = ''): Promise<WorkspaceLibraryBatchResponse> {
  const operations: WorkspaceLibraryOperation[] = [];
  const data = new FormData();
  for (const item of next) {
    const before = previous.find(candidate => candidate.id === item.id);
    if (!before) {
      if (item.taskFile) {
        const { taskId, path } = item.taskFile;
        operations.push({ action: 'create', id: item.id, parentId: item.parentId, name: item.name, kind: 'reference', taskFile: { taskId, path } });
        continue;
      }
      const operation: WorkspaceLibraryOperation = { action: 'create', id: item.id, parentId: item.parentId, name: item.name, kind: item.kind === 'folder' ? 'folder' : item.url ? 'link' : 'file', url: item.url };
      if (operation.kind === 'file') {
        operation.fileKey = item.id;
        data.append(item.id, item.file ?? new File([item.text ?? ''], item.name, { type: 'text/plain' }));
      }
      operations.push(operation);
    } else if (item.deletedAt && !before.deletedAt) {
      let parent = next.find(candidate => candidate.id === item.parentId);
      let ancestorDeleted = false;
      while (parent) { if (parent.deletedAt) { ancestorDeleted = true; break; } parent = next.find(candidate => candidate.id === parent?.parentId); }
      if (!ancestorDeleted) operations.push({ action: 'delete', id: item.id });
    } else if (item.name !== before.name) operations.push({ action: 'rename', id: item.id, name: item.name });
    else if (item.parentId !== before.parentId) operations.push({ action: 'move', id: item.id, parentId: item.parentId });
  }
  data.append('operations', JSON.stringify(operations));
  const result: WorkspaceLibraryBatchResponse = await checked(await fetch(`${workspaceLibraryUrl(workspaceId)}/batch?q=${encodeURIComponent(query)}`, { method: 'POST', body: data }));
  if (!Array.isArray(result.items) || !Array.isArray(result.results)) throw new Error('UNAVAILABLE');
  return result;
}

export async function materializeLibraryReferences(context: WorkspaceCollabContext, projectId: string, items: WorkspaceLibraryItem[]) {
  const body: WorkspaceLibraryReferenceResponse = await checked(await fetch(`/api/projects/${encodeURIComponent(projectId)}/library-references`, {
    method: 'POST', headers: { ...workspaceProjectHeaders(context), 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: context.workspaceId, itemIds: items.map(item => item.id) }),
  }));
  const attachments: ChatAttachment[] = body.references.map(reference => ({ path: reference.path, name: reference.name, kind: items.find(item => item.id === reference.materialId)?.kind === 'image' ? 'image' : 'file', size: items.find(item => item.id === reference.materialId)?.size ?? 0 }));
  return { attachments, failed: body.results.filter(result => !result.ok).map(result => items.find(item => item.id === result.id)?.name ?? result.id), succeeded: body.references.map(reference => reference.materialId) };
}
