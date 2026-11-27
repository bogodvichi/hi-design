import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import tls from 'node:tls';
import type { ProjectGitLabTokenStatusResponse } from '@open-design/contracts';
import { Agent, fetch as undiciFetch } from 'undici';

const GITLAB_REQUEST_TIMEOUT_MS = 30_000;
const GITLAB_TOKENS_FILE = 'gitlab-tokens.json';
const GITLAB_TOKEN_MAX_LENGTH = 20_000;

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

export interface GitLabCredential {
  password: string;
  username: string;
}

export type GitLabTokenResolutionSource =
  | 'request'
  | 'stored'
  | 'environment'
  | 'git-credential';

export interface ResolvedGitLabToken {
  token: GitLabToken;
  source: GitLabTokenResolutionSource;
}

export type GitLabMergeRequestFailure = 'auth' | 'tls' | 'network' | 'failed';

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
  fetchImpl?: GitLabFetch;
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

interface GitLabFetchInit {
  body?: string;
  dispatcher?: Agent;
  headers?: Record<string, string>;
  method?: string;
  redirect?: 'error';
  signal?: AbortSignal;
}

type GitLabFetch = (input: string | URL, init?: GitLabFetchInit) => Promise<Response>;

interface StoredGitLabToken {
  savedAt: string;
  scheme: GitLabToken['scheme'];
  token: string;
}

interface GitLabTokensFile {
  version: 1;
  hosts: Record<string, StoredGitLabToken>;
}

interface GitLabClient {
  request(endpoint: string, init: GitLabFetchInit): Promise<Response>;
}

interface GitLabOAuthTokenResponse {
  access_token: string;
}

const tokenWriteLocks = new Map<string, Promise<unknown>>();
let gitLabDispatcher: Agent | null | undefined;

const TLS_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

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
  const host = match[1] ?? '';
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

export function normalizeGitLabHost(host: string): string {
  return host.trim().toLowerCase();
}

export function gitLabTokenFromEnvironment(): GitLabToken | null {
  const oauthToken = process.env.GITLAB_OAUTH_TOKEN?.trim();
  if (oauthToken) return { scheme: 'bearer', value: oauthToken };
  const privateToken = process.env.GITLAB_PRIVATE_TOKEN?.trim()
    ?? process.env.GITLAB_TOKEN?.trim()
    ?? process.env.GL_TOKEN?.trim();
  return privateToken ? { scheme: 'private-token', value: privateToken } : null;
}

export function parseGitCredentialOutput(output: string): GitLabCredential | null {
  const fields = new Map<string, string>();
  for (const line of output.split(/\r?\n/u)) {
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim().toLowerCase();
    if (!key || fields.has(key)) continue;
    fields.set(key, line.slice(separator + 1));
  }
  const password = fields.get('password')?.trim();
  if (!password) return null;
  const username = fields.get('username')?.trim() ?? '';
  return {
    password,
    username,
  };
}

function emptyTokensFile(): GitLabTokensFile {
  return { version: 1, hosts: {} };
}

function tokensFile(dataDir: string): string {
  return path.join(dataDir, GITLAB_TOKENS_FILE);
}

function sanitizeStoredToken(value: unknown): StoredGitLabToken | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Partial<StoredGitLabToken>;
  const token = typeof record.token === 'string' ? record.token.trim() : '';
  if (
    !token
    || token.length > GITLAB_TOKEN_MAX_LENGTH
    || (record.scheme !== 'private-token' && record.scheme !== 'bearer')
  ) {
    return null;
  }
  return {
    savedAt: typeof record.savedAt === 'string' ? record.savedAt : '',
    scheme: record.scheme,
    token,
  };
}

function sanitizeTokensFile(value: unknown): GitLabTokensFile {
  const out = emptyTokensFile();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  const hosts = (value as { hosts?: unknown }).hosts;
  if (!hosts || typeof hosts !== 'object' || Array.isArray(hosts)) return out;
  for (const [host, entry] of Object.entries(hosts)) {
    const normalizedHost = normalizeGitLabHost(host);
    const token = sanitizeStoredToken(entry);
    if (normalizedHost && token) out.hosts[normalizedHost] = token;
  }
  return out;
}

async function readTokensFile(dataDir: string): Promise<GitLabTokensFile> {
  try {
    return sanitizeTokensFile(JSON.parse(await readFile(tokensFile(dataDir), 'utf8')));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || (error as Error).name === 'SyntaxError') {
      return emptyTokensFile();
    }
    throw error;
  }
}

async function withTokenWriteLock<T>(dataDir: string, run: () => Promise<T>): Promise<T> {
  const previous = tokenWriteLocks.get(dataDir) ?? Promise.resolve();
  const task = previous.catch(() => undefined).then(run);
  tokenWriteLocks.set(dataDir, task);
  try {
    return await task;
  } finally {
    if (tokenWriteLocks.get(dataDir) === task) tokenWriteLocks.delete(dataDir);
  }
}

async function writeTokensFile(dataDir: string, value: GitLabTokensFile): Promise<void> {
  const file = tokensFile(dataDir);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2), {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    await rename(temporary, file);
    await chmod(file, 0o600).catch(() => undefined);
  } finally {
    await import('node:fs/promises')
      .then(({ rm }) => rm(temporary, { force: true }))
      .catch(() => undefined);
  }
}

export async function getStoredGitLabToken(
  dataDir: string,
  remote: GitLabRemote,
): Promise<GitLabToken | null> {
  const file = await readTokensFile(dataDir);
  const stored = file.hosts[normalizeGitLabHost(remote.credentialHost)];
  return stored
    ? { scheme: stored.scheme, value: stored.token }
    : null;
}

export async function setStoredGitLabToken(
  dataDir: string,
  remote: GitLabRemote,
  token: GitLabToken,
): Promise<void> {
  const value = token.value.trim();
  if (!value) throw new Error('GitLab access token is required');
  if (value.length > GITLAB_TOKEN_MAX_LENGTH) throw new Error('GitLab access token is too long');
  const host = normalizeGitLabHost(remote.credentialHost);
  if (!host) throw new Error('GitLab host is required');
  await withTokenWriteLock(dataDir, async () => {
    const file = await readTokensFile(dataDir);
    file.hosts[host] = {
      savedAt: new Date().toISOString(),
      scheme: token.scheme,
      token: value,
    };
    await writeTokensFile(dataDir, file);
  });
}

export async function clearStoredGitLabToken(
  dataDir: string,
  remote: GitLabRemote,
): Promise<void> {
  const host = normalizeGitLabHost(remote.credentialHost);
  await withTokenWriteLock(dataDir, async () => {
    const file = await readTokensFile(dataDir);
    if (!file.hosts[host]) return;
    delete file.hosts[host];
    await writeTokensFile(dataDir, file);
  });
}

export async function getGitLabTokenStatus(
  dataDir: string,
  remote: GitLabRemote,
  resolveGitCredentialToken?: () => Promise<GitLabToken | null>,
): Promise<ProjectGitLabTokenStatusResponse> {
  if (await getStoredGitLabToken(dataDir, remote)) {
    return { configured: true, source: 'stored' };
  }
  if (gitLabTokenFromEnvironment()) {
    return { configured: true, source: 'environment' };
  }
  if (await resolveGitCredentialToken?.().catch(() => null)) {
    return { configured: true, source: 'git-credential' };
  }
  return { configured: false, source: null };
}

export async function resolveGitLabToken(input: {
  dataDir: string;
  explicitToken?: string;
  remote: GitLabRemote;
  resolveGitCredentialToken?: () => Promise<GitLabToken | null>;
}): Promise<ResolvedGitLabToken | null> {
  const explicitToken = input.explicitToken?.trim();
  if (explicitToken) {
    return {
      source: 'request',
      token: { scheme: 'private-token', value: explicitToken },
    };
  }
  const stored = await getStoredGitLabToken(input.dataDir, input.remote);
  if (stored) return { source: 'stored', token: stored };
  const environment = gitLabTokenFromEnvironment();
  if (environment) return { source: 'environment', token: environment };
  let gitCredential: GitLabToken | null = null;
  try {
    gitCredential = await input.resolveGitCredentialToken?.() ?? null;
  } catch (error) {
    if (error instanceof GitLabMergeRequestError && error.failure === 'auth') {
      return null;
    }
    throw error;
  }
  return gitCredential
    ? { source: 'git-credential', token: gitCredential }
    : null;
}

function tlsCertificates(): string[] {
  const getter = (tls as typeof tls & {
    getCACertificates?: (type: 'default' | 'system') => string[];
  }).getCACertificates;
  if (!getter) return [];
  const certificates: string[] = [];
  for (const type of ['default', 'system'] as const) {
    try {
      certificates.push(...getter.call(tls, type));
    } catch {
      // A platform without a system certificate provider still gets the
      // bundled default roots.
    }
  }
  return [...new Set(certificates)];
}

function getGitLabDispatcher(): Agent | undefined {
  if (gitLabDispatcher !== undefined) return gitLabDispatcher ?? undefined;
  try {
    const ca = tlsCertificates();
    gitLabDispatcher = ca.length
      ? new Agent({ connect: { ca } })
      : null;
  } catch {
    gitLabDispatcher = null;
  }
  return gitLabDispatcher ?? undefined;
}

function errorChain(error: unknown): unknown[] {
  const out: unknown[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current; depth++) {
    out.push(current);
    if (typeof current !== 'object') break;
    current = (current as { cause?: unknown }).cause;
  }
  return out;
}

function tlsFailure(error: unknown): boolean {
  for (const entry of errorChain(error)) {
    if (!entry || typeof entry !== 'object') continue;
    const { code, message } = entry as { code?: unknown; message?: unknown };
    if (
      typeof code === 'string'
      && (TLS_ERROR_CODES.has(code) || code.startsWith('ERR_TLS_'))
    ) {
      return true;
    }
    if (
      typeof message === 'string'
      && /certificate|self[- ]signed|unable to verify|tls handshake|ssl routines?/iu.test(message)
    ) {
      return true;
    }
  }
  return false;
}

function requestFailure(status: number): GitLabMergeRequestError {
  return new GitLabMergeRequestError(
    `GitLab merge request request failed with status ${status}`,
    'failed',
  );
}

function authFailure(): GitLabMergeRequestError {
  return new GitLabMergeRequestError('GitLab authentication failed', 'auth');
}

function createGitLabClient(input?: GitLabFetch): GitLabClient {
  const fetchImpl = input ?? undiciFetch as unknown as GitLabFetch;
  const dispatcher = input ? undefined : getGitLabDispatcher();
  return {
    async request(endpoint, init) {
      try {
        return await fetchImpl(endpoint, {
          ...init,
          redirect: 'error',
          signal: init.signal ?? AbortSignal.timeout(GITLAB_REQUEST_TIMEOUT_MS),
          ...(dispatcher ? { dispatcher } : {}),
        });
      } catch (error) {
        throw new GitLabMergeRequestError(
          tlsFailure(error)
            ? 'GitLab TLS certificate is not trusted'
            : 'GitLab API is unreachable',
          tlsFailure(error) ? 'tls' : 'network',
        );
      }
    },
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

function parseOAuthToken(value: unknown): GitLabToken | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const accessToken = (value as Partial<GitLabOAuthTokenResponse>).access_token;
  if (typeof accessToken !== 'string') return null;
  const token = accessToken.trim();
  return token ? { scheme: 'bearer', value: token } : null;
}

function isSecureCredentialExchange(webBaseUrl: string): boolean {
  const url = new URL(webBaseUrl);
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:'
    && (url.hostname === 'localhost'
      || url.hostname === '127.0.0.1'
      || url.hostname === '[::1]');
}

/**
 * Exchange a Git credential-helper username/password for a short-lived
 * GitLab OAuth token. The password is sent only to the configured GitLab
 * origin and is never persisted by this module.
 */
export async function exchangeGitLabPasswordForToken(input: {
  credential: GitLabCredential;
  fetchImpl?: GitLabFetch;
  remote: GitLabRemote;
}): Promise<GitLabToken> {
  if (!isSecureCredentialExchange(input.remote.webBaseUrl)) {
    throw new GitLabMergeRequestError(
      'GitLab credentials cannot be exchanged over an unsecured connection',
      'auth',
    );
  }
  const response = await createGitLabClient(input.fetchImpl).request(
    `${input.remote.webBaseUrl}/oauth/token`,
    {
      body: new URLSearchParams({
        grant_type: 'password',
        password: input.credential.password,
        username: input.credential.username,
      }).toString(),
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      method: 'POST',
    },
  );
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    throw authFailure();
  }
  if (!response.ok) throw requestFailure(response.status);
  const token = parseOAuthToken(await readJson(response));
  if (!token) throw requestFailure(response.status);
  return token;
}

export async function resolveGitLabCredentialToken(input: {
  credential: GitLabCredential;
  fetchImpl?: GitLabFetch;
  remote: GitLabRemote;
}): Promise<GitLabToken> {
  const username = input.credential.username.trim().toLowerCase();
  if (username === 'oauth2') {
    return { scheme: 'bearer', value: input.credential.password };
  }
  if (/^glpat-/iu.test(input.credential.password)) {
    return { scheme: 'private-token', value: input.credential.password };
  }
  return await exchangeGitLabPasswordForToken(input);
}

function mergeRequestEndpoint(remote: GitLabRemote, suffix: string): string {
  return `${remote.apiBaseUrl}/projects/${encodeURIComponent(remote.projectPath)}${suffix}`;
}

export async function validateGitLabProjectAccess(input: {
  fetchImpl?: GitLabFetch;
  remote: GitLabRemote;
  token: GitLabToken;
}): Promise<void> {
  const response = await createGitLabClient(input.fetchImpl).request(
    mergeRequestEndpoint(input.remote, ''),
    { headers: requestHeaders(input.token), method: 'GET' },
  );
  if (response.status === 401 || response.status === 403) throw authFailure();
  if (!response.ok) throw requestFailure(response.status);
}

async function fetchExistingMergeRequest(input: {
  client: GitLabClient;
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
  const response = await input.client.request(
    mergeRequestEndpoint(input.remote, `/merge_requests?${query.toString()}`),
    { headers: requestHeaders(input.token), method: 'GET' },
  );
  if (response.status === 401 || response.status === 403) throw authFailure();
  if (!response.ok) throw requestFailure(response.status);
  const body = await readJson(response);
  if (!Array.isArray(body)) throw requestFailure(response.status);
  return body.map(parseMergeRequest).find((entry) => entry !== null) ?? null;
}

async function createMergeRequest(input: {
  client: GitLabClient;
  description: string;
  remote: GitLabRemote;
  sourceBranch: string;
  targetBranch: string;
  title: string;
  token: GitLabToken;
}): Promise<Response> {
  return await input.client.request(
    mergeRequestEndpoint(input.remote, '/merge_requests'),
    {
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
    },
  );
}

export async function ensureGitLabMergeRequest(
  input: EnsureGitLabMergeRequestInput,
): Promise<EnsureGitLabMergeRequestResult> {
  const client = createGitLabClient(input.fetchImpl);
  const existing = await fetchExistingMergeRequest({
    client,
    remote: input.remote,
    sourceBranch: input.sourceBranch,
    targetBranch: input.targetBranch,
    token: input.token,
  });
  if (existing) return { created: false, url: existing.url };

  const response = await createMergeRequest({ ...input, client });
  if (response.status === 401 || response.status === 403) throw authFailure();
  if (response.ok) {
    const created = parseMergeRequest(await readJson(response));
    if (!created) throw requestFailure(response.status);
    return { created: true, url: created.url };
  }

  // GitLab returns 409 when another request created the same open MR between
  // our lookup and POST. Re-read before treating the operation as failed.
  if (response.status === 409) {
    const raced = await fetchExistingMergeRequest({
      client,
      remote: input.remote,
      sourceBranch: input.sourceBranch,
      targetBranch: input.targetBranch,
      token: input.token,
    });
    if (raced) return { created: false, url: raced.url };
  }
  throw requestFailure(response.status);
}
