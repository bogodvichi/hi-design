import type {
  ProjectGitConnectionResponse,
  ProjectGitCommitRequest,
  ProjectGitCommitResponse,
  ProjectGitCommitMessageDraftResponse,
  ProjectGitPullResponse,
  ProjectGitPushResponse,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import { workspaceProjectHeaders } from '../collab/workspace-identity';

export class ProjectGitOperationError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ProjectGitOperationError';
  }
}

interface ApiErrorBody {
  error?: {
    code?: unknown;
    message?: unknown;
    details?: unknown;
  } | string;
  code?: unknown;
  message?: unknown;
  details?: unknown;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function requestProjectGit<TResponse>(input: {
  path: string;
  body?: unknown;
  workspaceContext: WorkspaceCollabContext | null | undefined;
}): Promise<TResponse> {
  if (!input.workspaceContext) {
    throw new ProjectGitOperationError('Workspace context unavailable', 409, 'WORKSPACE_UNAVAILABLE');
  }

  const response = await fetch(input.path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...workspaceProjectHeaders(input.workspaceContext),
    },
    body: JSON.stringify(input.body ?? {}),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as ApiErrorBody | null;
    const envelope = typeof body?.error === 'object' && body.error !== null ? body.error : null;
    const code = asString(envelope?.code)
      ?? asString(body?.code)
      ?? (typeof body?.error === 'string' ? body.error : null)
      ?? 'GIT_OPERATION_FAILED';
    const message = asString(envelope?.message)
      ?? asString(body?.message)
      ?? code;
    const details = envelope?.details ?? body?.details;
    throw new ProjectGitOperationError(message, response.status, code, details);
  }

  return await response.json() as TResponse;
}

export async function checkProjectGitConnection(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
  signal: AbortSignal,
): Promise<ProjectGitConnectionResponse['status'] | null> {
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/git/check`, {
    method: 'POST',
    signal,
    headers: workspaceContext ? workspaceProjectHeaders(workspaceContext) : {},
  });
  // A daemon or workspace error is not evidence of a remote Git failure.
  if (!response.ok) return null;
  const result = await response.json() as ProjectGitConnectionResponse;
  return result.status;
}

export async function pullProjectGitBranch(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitPullResponse> {
  return requestProjectGit<ProjectGitPullResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/pull`,
    workspaceContext,
  });
}

export async function submitProjectGitCommit(
  projectId: string,
  request: ProjectGitCommitRequest,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitCommitResponse> {
  return requestProjectGit<ProjectGitCommitResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/commit`,
    body: request,
    workspaceContext,
  });
}

export async function submitProjectGitPush(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitPushResponse> {
  return requestProjectGit<ProjectGitPushResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/push`,
    workspaceContext,
  });
}

export async function generateProjectGitCommitMessageDraft(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitCommitMessageDraftResponse> {
  return requestProjectGit<ProjectGitCommitMessageDraftResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/commit-message-draft`,
    workspaceContext,
  });
}
