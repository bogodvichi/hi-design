import { createHash } from 'node:crypto';
import { Agent, request as httpsRequest } from 'node:https';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as tls from 'node:tls';
import type { EnterpriseGitTaskDependencySource, TaskContextRequest } from '@open-design/contracts';
import { TaskDependencyError, validateRuntimeDependencyFiles } from '../artifacts/task-dependencies.js';
import { readSsoConfigFile, type SsoSession } from '../http/hik_logins/hicoo.js';
import { shouldBypassProxy } from '../http/http.js';

// Enterprise endpoints are platform-owned. Repository paths do not select arbitrary hosts.
const ENTERPRISE_ORIGINS = new Set(['https://iris.hikvision.com.cn']);
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const { getCACertificates } = tls as typeof tls & { getCACertificates(type: 'default' | 'system'): string[] };
const agentOptions = { keepAlive: true, maxSockets: 8, ca: [...getCACertificates('default'), ...getCACertificates('system')] };
const directAgent = new Agent(agentOptions);
let proxyAgent: Agent | undefined;

function resourceAgent(url: string): Agent {
  const httpsProxy = process.env.https_proxy || process.env.HTTPS_PROXY;
  if (!httpsProxy || shouldBypassProxy(new URL(url).hostname)) return directAgent;
  // The custom CA list requires a custom agent, which opts into proxy settings
  // independently of Node's global agent.
  const options = {
    ...agentOptions,
    proxyEnv: { HTTPS_PROXY: httpsProxy, NO_PROXY: process.env.no_proxy || process.env.NO_PROXY },
  };
  return proxyAgent ??= new Agent(options);
}

export function validateEnterpriseGitSource(value: EnterpriseGitTaskDependencySource): EnterpriseGitTaskDependencySource {
  if (!value || value.provider !== 'enterprise-git' || !ENTERPRISE_ORIGINS.has(value.origin)
    || typeof value.repository !== 'string' || value.repository.length > 512
    || !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)+$/.test(value.repository)
    || !/^[a-f0-9]{40}$/.test(value.revision)) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'An approved enterprise Git repository and full immutable commit are required');
  }
  return { provider: 'enterprise-git', origin: value.origin, repository: value.repository, revision: value.revision };
}

export interface EnterpriseGitResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: Buffer;
}
export type EnterpriseGitRequest = (method: 'GET' | 'HEAD', url: string, signal?: AbortSignal, headers?: Record<string, string>) => Promise<EnterpriseGitResponse>;

/** Knowledge may legitimately include repository dotfiles; it is never a runtime import. */
export function validateGitContextPath(value: string): string {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\\\x00-\x1f\x7f]/.test(value)
    || value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_PATH', 'Invalid context path');
  }
  return value;
}

export const requestResourceBytes: EnterpriseGitRequest = (method, url, signal, headers) => new Promise((resolve, reject) => {
  // Cookies and local Git credentials are deliberately absent. Public repository
  // access is verified below; private access needs the platform's Git identity exchange.
  const deadline = AbortSignal.timeout(30_000);
  const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const req = httpsRequest(url, { method, agent: resourceAgent(url), signal: requestSignal, headers: { Accept: 'application/json', 'User-Agent': 'HiDesign', ...headers } }, res => {
    const chunks: Buffer[] = []; let size = 0;
    res.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_FILE_BYTES) req.destroy(new Error('Enterprise Git response exceeds the runtime file limit'));
      else chunks.push(chunk);
    });
    res.on('error', reject);
    res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
  });
  req.setTimeout(30_000, () => req.destroy(new Error('Enterprise Git request timed out')));
  req.on('error', reject);
  req.end();
});

export function createEnterpriseGitResources(dataDir: string, deps: {
  readSession?: (dataDir: string) => SsoSession | null;
  request?: EnterpriseGitRequest;
} = {}) {
  const readSession = deps.readSession ?? readSsoConfigFile;
  const send = deps.request ?? requestResourceBytes;
  const assertSignedIn = () => {
    const session = readSession(dataDir);
    if (!session?.username || !session.cookies?.length) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Sign in to the platform before preparing enterprise resources');
  };
  async function read(method: 'GET' | 'HEAD', url: string, signal?: AbortSignal) {
    assertSignedIn();
    const response = await send(method, url, signal);
    assertSignedIn();
    if (response.status === 401 || response.status === 403) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Enterprise Git resource access is not granted');
    if (response.status === 404) throw new TaskDependencyError('DEPENDENCY_VERSION_UNAVAILABLE', 'The fixed enterprise Git resource version is unavailable');
    if (response.status !== 200) throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'The enterprise Git service did not return the fixed resource');
    return response;
  }
  const base = (source: EnterpriseGitTaskDependencySource) => `${source.origin}/api/v4/projects/${encodeURIComponent(source.repository)}`;
  async function resolveContext(value: Extract<TaskContextRequest, { operation: 'acquire' }>['source'], signal?: AbortSignal): Promise<EnterpriseGitTaskDependencySource> {
    const source = validateEnterpriseGitSource({ ...value, revision: value.revision ?? '0'.repeat(40) });
    const ref = value.revision ?? value.ref ?? 'HEAD';
    if (typeof ref !== 'string' || !ref || ref.length > 256 || /[\x00-\x1f\x7f]/.test(ref)) {
      throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'A repository ref is required');
    }
    if (!await authorize(source, signal)) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Enterprise Git repository access is not granted');
    const project = JSON.parse((await read('GET', base(source), signal)).body.toString('utf8'));
    if (project.path_with_namespace !== source.repository) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Enterprise Git returned a different repository');
    const commit = JSON.parse((await read('GET', `${base(source)}/repository/commits/${encodeURIComponent(ref)}`, signal)).body.toString('utf8'));
    if (typeof commit.id !== 'string' || !/^[a-f0-9]{40}$/.test(commit.id) || (value.revision && commit.id !== value.revision)) {
      throw new TaskDependencyError('DEPENDENCY_VERSION_UNAVAILABLE', 'Enterprise Git did not return the requested context version');
    }
    return { ...source, revision: commit.id };
  }
  async function listContext(value: EnterpriseGitTaskDependencySource, directory: string, page: number, signal?: AbortSignal) {
    const source = validateEnterpriseGitSource(value);
    if (directory) validateGitContextPath(directory);
    const query = new URLSearchParams({ ref: source.revision, path: directory, page: String(page), per_page: '100' });
    const response = await read('GET', `${base(source)}/repository/tree?${query}`, signal);
    const entries: unknown = JSON.parse(response.body.toString('utf8'));
    if (!Array.isArray(entries) || entries.length > 100 || entries.some(item => !item || typeof item.path !== 'string'
      || !['tree', 'blob'].includes(item.type) || (directory && !item.path.startsWith(directory + '/'))
      || item.path.slice(directory ? directory.length + 1 : 0).includes('/'))) {
      throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Enterprise Git returned an invalid context directory');
    }
    for (const item of entries) validateGitContextPath(item.path);
    const next = response.headers['x-next-page'];
    return {
      entries: entries.map(item => ({ path: item.path as string, kind: item.type === 'tree' ? 'directory' as const : 'file' as const })),
      nextPage: typeof next === 'string' && Number(next) === page + 1 ? page + 1 : null,
    };
  }
  async function authorize(value: EnterpriseGitTaskDependencySource, signal?: AbortSignal): Promise<boolean> {
    const source = validateEnterpriseGitSource(value);
    assertSignedIn();
    // Project visibility does not establish repository-feature access. Probe an
    // actual read without resolving or replacing the task's immutable commit.
    const response = await send('GET', `${base(source)}/repository/branches?per_page=1`, signal);
    assertSignedIn();
    if ([401, 403, 404].includes(response.status)) return false;
    if (response.status !== 200 || !Array.isArray(JSON.parse(response.body.toString('utf8')))) {
      throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'Enterprise Git repository access could not be checked');
    }
    return true;
  }
  async function downloadFile(source: EnterpriseGitTaskDependencySource, file: string, limit: number, reserve: (size: number) => void, signal?: AbortSignal) {
    const endpoint = `${base(source)}/repository/files/${encodeURIComponent(file)}`;
    const query = `?ref=${source.revision}`;
    const metadata = (await read('HEAD', endpoint + query, signal)).headers;
    const size = Number(metadata['x-gitlab-size']), blob = metadata['x-gitlab-blob-id'];
    if (metadata['x-gitlab-commit-id'] !== source.revision || typeof blob !== 'string' || !/^[a-f0-9]{40}$/.test(blob)
      || !Number.isSafeInteger(size) || size < 0 || size > MAX_FILE_BYTES) {
      throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Enterprise Git file metadata does not match the pinned snapshot');
    }
    if (size > limit) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'The requested file exceeds the context read limit');
    reserve(size);
    const bytes = (await read('GET', endpoint + '/raw' + query, signal)).body;
    if (bytes.length !== size || createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== blob) {
      throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Enterprise Git returned different resource bytes');
    }
    signal?.throwIfAborted();
    return { bytes, executable: metadata['x-gitlab-execute-filemode'] === 'true' };
  }
  async function readContextFile(value: EnterpriseGitTaskDependencySource, file: string, signal?: AbortSignal): Promise<Buffer> {
    const source = validateEnterpriseGitSource(value);
    validateGitContextPath(file);
    const { bytes } = await downloadFile(source, file, 4 * 1024 * 1024, () => {}, signal);
    if (!await authorize(source, signal)) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Enterprise Git repository access is not granted');
    return bytes;
  }
  async function materialize(value: EnterpriseGitTaskDependencySource, dir: string, selection: readonly string[], signal?: AbortSignal): Promise<void> {
    const source = validateEnterpriseGitSource(value);
    const files = validateRuntimeDependencyFiles(selection);
    if (!await authorize(source, signal)) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Enterprise Git repository access is not granted');
    const project = JSON.parse((await read('GET', base(source), signal)).body.toString('utf8'));
    if (project.path_with_namespace !== source.repository) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Enterprise Git returned a different repository');
    const commit = JSON.parse((await read('GET', `${base(source)}/repository/commits/${source.revision}`, signal)).body.toString('utf8'));
    if (commit.id !== source.revision) throw new TaskDependencyError('DEPENDENCY_VERSION_UNAVAILABLE', 'Enterprise Git did not return the pinned commit');
    let total = 0;
    // Bound parallelism; settle every worker before a caller may remove staging.
    const stop = new AbortController();
    const combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let cursor = 0;
    const results = await Promise.allSettled(Array.from({ length: Math.min(4, files.length) }, async () => {
      try {
        while (cursor < files.length) {
          combined.throwIfAborted();
          const file = files[cursor++]!;
          const { bytes, executable } = await downloadFile(source, file, MAX_FILE_BYTES, size => {
            total += size;
            if (total > MAX_TOTAL_BYTES) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Enterprise runtime resources exceed snapshot limits');
          }, combined);
          const target = path.join(dir, file);
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, bytes, { flag: 'wx', mode: executable ? 0o755 : 0o644 });
        }
      } catch (error) { stop.abort(); throw error; }
    }));
    const failure = results.find(result => result.status === 'rejected' && result.reason instanceof TaskDependencyError)
      ?? results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    if (!await authorize(source, signal)) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Enterprise Git repository access is not granted');
  }
  async function readReleaseArchive(source: EnterpriseGitTaskDependencySource, file: string, signal?: AbortSignal) {
    return (await downloadFile(validateEnterpriseGitSource(source), validateGitContextPath(file), MAX_FILE_BYTES, () => {}, signal)).bytes;
  }
  return { authorize, materialize, resolveContext, listContext, readContextFile, readReleaseArchive };
}
