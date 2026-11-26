import {
  workspaceOverviewApiPath,
  type WorkspaceOverviewResponse,
  type WorkspaceOverviewSaveRequest,
  type WorkspaceOverviewSource,
  type WorkspaceOverviewSourceNode,
} from '@open-design/contracts';
import type { OverviewSource } from './workspace-overview-model';

async function overviewRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', ...init });
  const payload = await response.json();
  if (!response.ok) throw new Error(typeof payload?.error === 'string' ? payload.error : 'UNAVAILABLE');
  return payload as T;
}

async function readOverview(url: string, init: RequestInit) {
  const data = await overviewRequest<WorkspaceOverviewResponse>(url, init);
  if (!data || !Number.isSafeInteger(data.revision) || typeof data.canEdit !== 'boolean'
    || !Array.isArray(data.items) || !Array.isArray(data.sources)
    || !['owner', 'admin', 'member', 'guest'].includes(data.role)) throw new Error('UNAVAILABLE');
  return data;
}

export const loadOverview = (workspaceId: string, signal?: AbortSignal) =>
  readOverview(workspaceOverviewApiPath(workspaceId), { signal });

export const saveOverview = (workspaceId: string, body: WorkspaceOverviewSaveRequest) =>
  readOverview(workspaceOverviewApiPath(workspaceId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export const loadOverviewSourceNodes = (workspaceId: string, signal: AbortSignal) =>
  overviewRequest<{ nodes: WorkspaceOverviewSourceNode[] }>(`${workspaceOverviewApiPath(workspaceId)}/sources`, { signal });

export const loadOverviewFiles = (workspaceId: string, taskId: string, signal: AbortSignal) =>
  overviewRequest<{ sources: WorkspaceOverviewSource[] }>(`${workspaceOverviewApiPath(workspaceId)}/sources/${encodeURIComponent(taskId)}`, { signal });

export function overviewSourceToView(source: WorkspaceOverviewSource): OverviewSource {
  return { ...source, kind: 'hidesign', conversationId: source.taskId, conversation: source.conversation ?? source.taskId };
}

export function overviewContentUrl(workspaceId: string, itemId: string, file: string) {
  return `${workspaceOverviewApiPath(workspaceId)}/references/${encodeURIComponent(itemId)}/content/${file.split('/').map(encodeURIComponent).join('/')}`;
}
