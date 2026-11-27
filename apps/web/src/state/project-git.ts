import type {
  ProjectGitCommitRequest,
  ProjectGitCommitResponse,
  ProjectGitCommitMessageDraftResponse,
  ProjectGitLabTokenStatusResponse,
  ProjectGitMergeRequestRequest,
  ProjectGitMergeRequestResponse,
  ProjectGitMergeRequestReadinessResponse,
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
  ) {
    super(message);
    this.name = 'ProjectGitOperationError';
  }
}

interface ApiErrorBody {
  error?: {
    code?: unknown;
    message?: unknown;
  } | string;
  code?: unknown;
  message?: unknown;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function projectGitTaskBranch(projectId: string): string {
  return `feature/hd_${projectId}`;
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
    throw new ProjectGitOperationError(message, response.status, code);
  }

  return await response.json() as TResponse;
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

export async function submitProjectGitMergeRequest(
  projectId: string,
  request: ProjectGitMergeRequestRequest,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitMergeRequestResponse> {
  return requestProjectGit<ProjectGitMergeRequestResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/mr`,
    body: request,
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

export async function checkProjectGitMergeRequest(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
  options?: { fetchRemote?: boolean },
): Promise<ProjectGitMergeRequestReadinessResponse> {
  return requestProjectGit<ProjectGitMergeRequestReadinessResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/mr-check`,
    body: { fetchRemote: options?.fetchRemote !== false },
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

export async function getProjectGitLabTokenStatus(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitLabTokenStatusResponse> {
  return requestProjectGit<ProjectGitLabTokenStatusResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/mr-token/status`,
    workspaceContext,
  });
}

export async function saveProjectGitLabToken(
  projectId: string,
  token: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitLabTokenStatusResponse> {
  return requestProjectGit<ProjectGitLabTokenStatusResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/mr-token`,
    body: { token },
    workspaceContext,
  });
}

export async function clearProjectGitLabToken(
  projectId: string,
  workspaceContext: WorkspaceCollabContext | null | undefined,
): Promise<ProjectGitLabTokenStatusResponse> {
  return requestProjectGit<ProjectGitLabTokenStatusResponse>({
    path: `/api/projects/${encodeURIComponent(projectId)}/git/mr-token/clear`,
    workspaceContext,
  });
}
