import {
  sourceSyncApiPath,
  sourceSyncFlushApiPath,
  sourceSyncReleaseApiPath,
  sourceSyncRetryApiPath,
  type SourceSyncFlushResponse,
  type SourceSyncReleaseResponse,
  type SourceSyncRetryResponse,
  type SourceSyncStatusResponse,
  type WorkspaceCollabContext,
} from '@open-design/contracts';
import { workspaceProjectHeaders } from '../state/projects';

interface SourceSyncRequest {
  method: 'GET' | 'POST';
  workspaceContext?: WorkspaceCollabContext | null;
  signal?: AbortSignal;
}

async function request<T>(path: string, { method, workspaceContext, signal }: SourceSyncRequest): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    headers: {
      ...(workspaceContext ? workspaceProjectHeaders(workspaceContext) : {}),
      ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  const body = await response.json() as T & { error?: string | { message?: string } };
  if (!response.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : body.error?.message ?? `HTTP ${response.status}`);
  }
  return body;
}

/** Whether a task still owes a source sync for hand-edited compiled output. */
export function requestSourceSyncStatus(
  taskId: string,
  workspaceContext?: WorkspaceCollabContext | null,
  signal?: AbortSignal,
): Promise<SourceSyncStatusResponse> {
  return request(sourceSyncApiPath(taskId), { method: 'GET', workspaceContext, signal });
}

/**
 * Take the pending net change over from the hidden run, so the visible session
 * that is about to send a prompt edits source itself.
 */
export function requestSourceSyncFlush(
  taskId: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<SourceSyncFlushResponse> {
  return request(sourceSyncFlushApiPath(taskId), { method: 'POST', workspaceContext });
}

/** Hand a flushed change back because the caller could not send it. */
export function requestSourceSyncRelease(
  taskId: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<SourceSyncReleaseResponse> {
  return request(sourceSyncReleaseApiPath(taskId), { method: 'POST', workspaceContext });
}

/** Start the pending source sync now instead of waiting for the quiet window. */
export function requestSourceSyncRetry(
  taskId: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<SourceSyncRetryResponse> {
  return request(sourceSyncRetryApiPath(taskId), { method: 'POST', workspaceContext });
}
