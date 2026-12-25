export interface GitRemoteBranchesResponse {
  ok: true;
  url: string;
  branches: string[];
}

export type GitRemoteBranchesErrorCode =
  | 'UNSUPPORTED_GIT_URL'
  | 'GIT_NOT_FOUND'
  | 'GIT_HTTP_CREDENTIALS_REQUIRED'
  | 'GIT_HTTP_AUTH_FAILED'
  | 'GIT_SSH_AUTH_FAILED'
  | 'GIT_REPOSITORY_UNAVAILABLE'
  | 'GIT_TLS_FAILED'
  | 'GIT_SSH_HOST_KEY_FAILED'
  | 'GIT_REMOTE_CONNECTION_FAILED'
  | 'GIT_REMOTE_TIMEOUT'
  | 'GIT_COMMAND_FAILED';

export interface GitRemoteBranchesError {
  ok: false;
  error: GitRemoteBranchesErrorCode;
  message: string;
}

/** Result of a read-only check of the task's configured remote branch. */
export interface ProjectGitConnectionResponse {
  status: 'connected' | 'unavailable' | 'authentication' | 'network';
}
