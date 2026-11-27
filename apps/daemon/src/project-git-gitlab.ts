const GITLAB_REQUEST_TIMEOUT_MS = 30_000;

export interface GitLabRemote {
  apiBaseUrl: string;
  credentialHost: string;
  credentialPath: string;
  projectPath: string;
  webBaseUrl: string;
}

export interface GitLabToken {
  scheme: 'private-token' | 'bearer';
  value: string;
}

export type GitLabMergeRequestFailure = 'auth' | 'failed';

export class GitLabMergeRequestError extends Error {
  constructor(
    message: string,
    readonly failure: GitLabMergeRequestFailure,
  ) {
    super(message);
    this.name = 'GitLabMergeRequestError';
  }
}

interface GitLabMergeRequest {
  url: string;
}

interface EnsureGitLabMergeRequestInput {
  description: string;
  fetchImpl?: typeof fetch;
  remote: GitLabRemote;
  sourceBranch: string;
  targetBranch: string;
  title: string;
  token: GitLabToken;
}

interface EnsureGitLabMergeRequestResult {
  created: boolean;
  url: string;
}

function withoutTrailingGitSuffix(value: string): string {
  return value.replace(/\/+$/u, '').replace(/\.git$/iu, '');
}

function parseRepositoryPath(value: string): string | null {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }
  const normalized = withoutTrailingGitSuffix(decoded).replace(/^\/+/u, '');
  if (!normalized || normalized.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    return null;
  }
  return normalized;
}

function remoteFromUrl(value: string): GitLabRemote | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (
    (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')
    || parsed.hostname.length === 0
  ) {
    return null;
  }
  const projectPath = parseRepositoryPath(parsed.pathname);
  if (!projectPath) return null;
  const credentialProtocol = parsed.protocol === 'http:' ? 'http' : 'https';
  return {
    apiBaseUrl: `${parsed.origin}/api/v4`,
    credentialHost: parsed.host,
    credentialPath: `${projectPath}.git`,
    projectPath,
    webBaseUrl: parsed.origin,
  };
}

function remoteFromScpSyntax(value: string): GitLabRemote | null {
  const match = /^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/u.exec(value);
  if (!match) return null;
  const host = match[1];
  const projectPath = parseRepositoryPath(match[2] ?? '');
  if (!host || !projectPath) return null;
  const webBaseUrl = `https://${host}`;
  return {
    apiBaseUrl: `${webBaseUrl}/api/v4`,
    credentialHost: host,
    credentialPath: `${projectPath}.git`,
    projectPath,
    webBaseUrl,
  };
}

function remoteFromSshUrl(value: string): GitLabRemote | null {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'ssh:' || !parsed.hostname) return null;
  const projectPath = parseRepositoryPath(parsed.pathname);
  if (!projectPath) return null;
  const webBaseUrl = `https://${parsed.host}`;
  return {
    apiBaseUrl: `${webBaseUrl}/api/v4`,
    credentialHost: parsed.host,
    credentialPath: `${projectPath}.git`,
    projectPath,
    webBaseUrl,
  };
}

export function parseGitLabRemote(repositoryUrl: string): GitLabRemote | null {
  const value = repositoryUrl.trim();
  if (!value) return null;
  if (/^https?:\/\//iu.test(value)) return remoteFromUrl(value);
  if (/^ssh:\/\//iu.test(value)) return remoteFromSshUrl(value);
  return remoteFromScpSyntax(value);
}

export function parseGitCredentialOutput(output: string): GitLabToken | null {
  const fields = new Map<string, string>();
  for (const line of output.split(/\r?\n/u)) {
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    if (!key || fields.has(key)) continue;
    fields.set(key, line.slice(separator + 1));
  }
  const token = fields.get('password')?.trim();
  if (!token) return null;
  return {
    scheme: fields.get('username')?.trim().toLowerCase() === 'oauth2'
      ? 'bearer'
      : 'private-token',
    value: token,
  };
}

function requestHeaders(token: GitLabToken): Record<string, string> {
  return {
    Accept: 'application/json',
    ...(token.scheme === 'bearer'
      ? { Authorization: `Bearer ${token.value}` }
      : { 'PRIVATE-TOKEN': token.value }),
  };
}

function parseMergeRequest(value: unknown): GitLabMergeRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const url = (value as { web_url?: unknown }).web_url;
  if (typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return { url: parsed.toString() };
  } catch {
    return null;
  }
}

async function readJson(response: Response): Promise<unknown> {
  return await response.json().catch(() => null);
}

function failed(status: number): GitLabMergeRequestError {
  return new GitLabMergeRequestError(
    `GitLab merge request request failed with status ${status}`,
    'failed',
  );
}

async function fetchExistingMergeRequest(input: {
  fetchImpl: typeof fetch;
  remote: GitLabRemote;
  sourceBranch: string;
  targetBranch: string;
  token: GitLabToken;
}): Promise<GitLabMergeRequest | null> {
  const query = new URLSearchParams({
    state: 'opened',
    source_branch: input.sourceBranch,
    target_branch: input.targetBranch,
  });
  const endpoint = `${input.remote.apiBaseUrl}/projects/${
    encodeURIComponent(input.remote.projectPath)
  }/merge_requests?${query.toString()}`;
  const response = await input.fetchImpl(endpoint, {
    headers: requestHeaders(input.token),
    method: 'GET',
    signal: AbortSignal.timeout(GITLAB_REQUEST_TIMEOUT_MS),
  }).catch(() => {
    throw failed(0);
  });
  if (response.status === 401 || response.status === 403) {
    throw new GitLabMergeRequestError('GitLab authentication failed', 'auth');
  }
  if (!response.ok) throw failed(response.status);
  const body = await readJson(response);
  if (!Array.isArray(body)) throw failed(response.status);
  return parseMergeRequest(body[0]);
}

async function createMergeRequest(input: {
  description: string;
  fetchImpl: typeof fetch;
  remote: GitLabRemote;
  sourceBranch: string;
  targetBranch: string;
  title: string;
  token: GitLabToken;
}): Promise<Response> {
  const endpoint = `${input.remote.apiBaseUrl}/projects/${
    encodeURIComponent(input.remote.projectPath)
  }/merge_requests`;
  return await input.fetchImpl(endpoint, {
    body: new URLSearchParams({
      description: input.description,
      remove_source_branch: 'false',
      source_branch: input.sourceBranch,
      target_branch: input.targetBranch,
      title: input.title,
    }).toString(),
    headers: {
      ...requestHeaders(input.token),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    method: 'POST',
    signal: AbortSignal.timeout(GITLAB_REQUEST_TIMEOUT_MS),
  }).catch(() => {
    throw failed(0);
  });
}

export async function ensureGitLabMergeRequest(
  input: EnsureGitLabMergeRequestInput,
): Promise<EnsureGitLabMergeRequestResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const existing = await fetchExistingMergeRequest({
    fetchImpl,
    remote: input.remote,
    sourceBranch: input.sourceBranch,
    targetBranch: input.targetBranch,
    token: input.token,
  });
  if (existing) return { created: false, url: existing.url };

  const response = await createMergeRequest({ ...input, fetchImpl });
  if (response.status === 401 || response.status === 403) {
    throw new GitLabMergeRequestError('GitLab authentication failed', 'auth');
  }
  if (response.ok) {
    const created = parseMergeRequest(await readJson(response));
    if (!created) throw failed(response.status);
    return { created: true, url: created.url };
  }

  // GitLab returns 409 when another request created the same open MR between
  // our lookup and POST. Re-read before treating the operation as failed.
  if (response.status === 409) {
    const raced = await fetchExistingMergeRequest({
      fetchImpl,
      remote: input.remote,
      sourceBranch: input.sourceBranch,
      targetBranch: input.targetBranch,
      token: input.token,
    });
    if (raced) return { created: false, url: raced.url };
  }
  throw failed(response.status);
}
