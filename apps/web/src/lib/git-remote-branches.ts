import type {
  GitRemoteBranchesError,
  GitRemoteBranchesErrorCode,
  GitRemoteBranchesResponse,
} from '@open-design/contracts';
import type { Dict } from '../i18n/types';

type GitBranchesResult =
  | { status: 'ready' | 'empty'; options: string[] }
  | {
    status: 'error';
    options: [];
    messageKey: keyof Dict;
    credentialsMayHaveChanged: boolean;
  };

export type GitBranchesState = { status: 'idle' | 'loading'; options: [] } | GitBranchesResult;

interface GitRemoteBranchesOptions {
  allowCredentialPrompt?: boolean;
}

const errorKeys = {
  UNSUPPORTED_GIT_URL: 'projectConfig.gitBranchUnsupportedUrl',
  GIT_NOT_FOUND: 'projectConfig.gitBranchGitMissing',
  GIT_HTTP_CREDENTIALS_REQUIRED: 'projectConfig.gitBranchHttpsCredentialsRequired',
  GIT_HTTP_AUTH_FAILED: 'projectConfig.gitBranchHttpsAuthFailed',
  GIT_SSH_AUTH_FAILED: 'projectConfig.gitBranchSshAuthFailed',
  GIT_REPOSITORY_UNAVAILABLE: 'projectConfig.gitBranchRepositoryUnavailable',
  GIT_TLS_FAILED: 'projectConfig.gitBranchTlsFailed',
  GIT_SSH_HOST_KEY_FAILED: 'projectConfig.gitBranchSshHostKeyFailed',
  GIT_REMOTE_CONNECTION_FAILED: 'projectConfig.gitBranchConnectionFailed',
  GIT_REMOTE_TIMEOUT: 'projectConfig.gitBranchTimedOut',
  GIT_COMMAND_FAILED: 'projectConfig.gitBranchFetchFailed',
} satisfies Record<GitRemoteBranchesErrorCode, keyof Dict>;

const credentialRecoveryErrorCodes = new Set<GitRemoteBranchesErrorCode>([
  'GIT_HTTP_CREDENTIALS_REQUIRED',
  'GIT_HTTP_AUTH_FAILED',
  'GIT_SSH_AUTH_FAILED',
  'GIT_REPOSITORY_UNAVAILABLE',
]);

export async function fetchGitRemoteBranches(
  url: string,
  signal: AbortSignal,
  options: GitRemoteBranchesOptions = {},
): Promise<GitBranchesResult> {
  const query = new URLSearchParams({ url });
  let response: Response;
  let body: Partial<GitRemoteBranchesResponse | GitRemoteBranchesError> | null;
  try {
    response = await fetch(`/api/git/remote-branches?${query.toString()}`, { signal });
    body = await response.json().catch(() => null) as
      Partial<GitRemoteBranchesResponse | GitRemoteBranchesError> | null;
    if (
      body?.ok === false
      && body.error === 'GIT_HTTP_CREDENTIALS_REQUIRED'
      && options.allowCredentialPrompt
    ) {
      query.set('credentialPrompt', '1');
      response = await fetch(`/api/git/remote-branches?${query.toString()}`, { signal });
      body = await response.json().catch(() => null) as
        Partial<GitRemoteBranchesResponse | GitRemoteBranchesError> | null;
    }
  } catch {
    return {
      status: 'error',
      options: [],
      messageKey: 'feedback.networkFailed',
      credentialsMayHaveChanged: false,
    };
  }

  if (response.ok && body?.ok && Array.isArray(body.branches)) {
    const options = body.branches.filter((branch) => typeof branch === 'string' && branch.trim().length > 0);
    return { status: options.length ? 'ready' : 'empty', options };
  }

  let messageKey: keyof Dict = 'projectConfig.gitBranchFetchFailed';
  let credentialsMayHaveChanged = false;
  if (body?.ok === false && body.error && Object.hasOwn(errorKeys, body.error)) {
    messageKey = errorKeys[body.error];
    credentialsMayHaveChanged = credentialRecoveryErrorCodes.has(body.error);
  } else if (response.status === 504) {
    messageKey = 'projectConfig.gitBranchTimedOut';
  } else if (response.status === 401) {
    messageKey = 'feedback.signInRequired';
  } else if (response.status === 403) {
    messageKey = 'projectConfig.gitBranchRequestDenied';
  }
  return { status: 'error', options: [], messageKey, credentialsMayHaveChanged };
}
