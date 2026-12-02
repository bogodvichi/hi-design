import {
  WORKSPACE_OVERVIEW_SHARE_API_PATH,
  WORKSPACE_OVERVIEW_SHARE_TARGET,
  overviewReviewMatchesFile,
  workspaceOverviewApiPath,
  type WorkspaceOverviewResponse,
  type WorkspaceOverviewReviewType,
  type WorkspaceOverviewSaveRequest,
  type WorkspaceOverviewShareLink,
  type WorkspaceOverviewShareTarget,
  type WorkspaceOverviewSource,
  type WorkspaceOverviewSourceNode,
} from '@open-design/contracts';
import { fetchHdwSharePublicBase } from '../lib/hdw-share';
import { sharedProjectCoverUrl } from '../lib/project-cover-refresh';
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

export function overviewReviewFileOptions(overview: WorkspaceOverviewResponse, reviewType: WorkspaceOverviewReviewType) {
  const sources = new Map(overview.sources.map(source => [source.id, source]));
  return overview.items.flatMap(item => {
    const source = item.kind === 'reference' ? sources.get(item.sourceId) : undefined;
    return source && overviewReviewMatchesFile(reviewType, source.path)
      ? [{ id: item.id, name: item.name, path: source.path }] : [];
  });
}

export const saveOverview = (workspaceId: string, body: WorkspaceOverviewSaveRequest) =>
  readOverview(workspaceOverviewApiPath(workspaceId), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

export async function loadOverviewSourceNodes(workspaceId: string, signal: AbortSignal) {
  const { nodes } = await overviewRequest<{ nodes: WorkspaceOverviewSourceNode[] }>(`${workspaceOverviewApiPath(workspaceId)}/sources`, { signal });
  return { nodes: nodes.map(node => {
    const coverUrl = sharedProjectCoverUrl(null, node.coverDigest);
    return coverUrl ? { ...node, coverUrl: `${coverUrl}?variant=thumbnail` } : node;
  }) };
}

export const loadOverviewFiles = (workspaceId: string, taskId: string, signal: AbortSignal) =>
  overviewRequest<{ sources: WorkspaceOverviewSource[] }>(`${workspaceOverviewApiPath(workspaceId)}/sources/${encodeURIComponent(taskId)}`, { signal });

const shareTarget = (workspaceId: string): WorkspaceOverviewShareTarget => ({
  target_type: WORKSPACE_OVERVIEW_SHARE_TARGET,
  workspace_id: workspaceId,
});

async function shareRequest<T>(url: string, init: RequestInit): Promise<T> {
  const payload = await overviewRequest<{ code: number; data: T; error?: string }>(url, init);
  if (payload.code !== 0) throw new Error(payload.error ?? 'UNAVAILABLE');
  return payload.data;
}

export async function loadOverviewShare(workspaceId: string, signal: AbortSignal) {
  const params = new URLSearchParams({ ...shareTarget(workspaceId), public_base: await fetchHdwSharePublicBase(signal) });
  return shareRequest<WorkspaceOverviewShareLink | null>(`${WORKSPACE_OVERVIEW_SHARE_API_PATH}?${params}`, { signal });
}

export async function generateOverviewShare(workspaceId: string) {
  const target = { ...shareTarget(workspaceId), public_base: await fetchHdwSharePublicBase() };
  return shareRequest<WorkspaceOverviewShareLink>(`${WORKSPACE_OVERVIEW_SHARE_API_PATH}/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(target),
  });
}

export async function revokeOverviewShare(workspaceId: string) {
  const params = new URLSearchParams({ ...shareTarget(workspaceId) });
  await shareRequest<{ deleted: true }>(`${WORKSPACE_OVERVIEW_SHARE_API_PATH}?${params}`, { method: 'DELETE' });
}

export function overviewSourceToView(source: WorkspaceOverviewSource): OverviewSource {
  return { ...source, kind: 'hidesign', conversationId: source.taskId, conversation: source.conversation ?? source.taskId };
}

export { workspaceOverviewContentApiPath as overviewContentUrl } from '@open-design/contracts';
