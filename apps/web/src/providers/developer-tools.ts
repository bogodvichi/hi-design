import { developerToolsApiPath, type DeveloperToolsAction, type DeveloperToolsResponse, type WorkspaceCollabContext } from '@open-design/contracts';
import { workspaceProjectHeaders } from '../state/projects';

export async function requestDeveloperTools(taskId: string, conversationId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined, action?: DeveloperToolsAction,
  signal?: AbortSignal, runId?: string,
  options?: { keepalive?: boolean }): Promise<DeveloperToolsResponse> {
  const url = developerToolsApiPath(taskId, conversationId) + (runId ? `?runId=${encodeURIComponent(runId)}` : '');
  const response = await fetch(url, {
    method: action ? 'POST' : 'GET', signal,
    ...(options?.keepalive ? { keepalive: true } : {}),
    headers: { ...(workspaceContext ? workspaceProjectHeaders(workspaceContext) : {}), ...(action ? { 'Content-Type': 'application/json' } : {}) },
    ...(action ? { body: JSON.stringify(action) } : {}),
  });
  const body = await response.json() as DeveloperToolsResponse & { error?: string | { message?: string } };
  if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : body.error?.message ?? `HTTP ${response.status}`);
  return body;
}

export async function removeDevelopmentPreviewTab(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
  requestedAt: number,
): Promise<void> {
  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/tabs/remove-development-preview`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(workspaceContext ? workspaceProjectHeaders(workspaceContext) : {}),
      },
      body: JSON.stringify({ requestedAt }),
      keepalive: true,
    },
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
}
