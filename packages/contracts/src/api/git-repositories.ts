/**
 * Repository options shown beside project-configured HDW git refs. A shared
 * option belongs to the current user's shared-space identity, daemon-side.
 */
export interface SharedGitRepositoryOption {
  id: string;
  workspaceId: string;
  repositoryUrl: string;
  branch: string;
  createdAt: string;
  updatedAt: string;
}

export interface SharedGitRepositoryOptionsResponse {
  ok: true;
  options: SharedGitRepositoryOption[];
}

export interface CreateSharedGitRepositoryRequest {
  repositoryUrl: string;
  branch: string;
}

export interface CreateSharedGitRepositoryResponse {
  ok: true;
  repository: SharedGitRepositoryOption;
}

export interface UpdateSharedGitRepositoryRequest {
  id: string;
  repositoryUrl: string;
  branch: string;
}

export interface UpdateSharedGitRepositoryResponse {
  ok: true;
  repository: SharedGitRepositoryOption;
}

export interface DeleteSharedGitRepositoryResponse {
  ok: true;
  deleted: boolean;
}

export function normalizeGitRepositoryUrl(value: string): string {
  return value.trim().replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}
