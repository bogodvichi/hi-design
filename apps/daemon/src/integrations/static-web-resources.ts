import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { runtimeStylesheetReferences } from '../artifacts/runtime-css.js';
import type { StaticWebTaskDependencySource, TaskDependencyFile } from '@open-design/contracts';
import { TaskDependencyError, validateRuntimeDependencyFiles, withTaskDependencyLock } from '../artifacts/task-dependencies.js';
import { requestResourceBytes, type EnterpriseGitRequest } from './enterprise-git-resources.js';
import { readSsoConfigFile } from '../http/hik_logins/hicoo.js';

export const STATIC_WEB_RESOURCE_ORIGINS = [
  'https://pixso.hikvision.com.cn',
  'https://af.hikvision.com.cn',
  'https://cdn.jsdelivr.net',
  'https://unpkg.com',
] as const;
const ORIGINS = new Set<string>(STATIC_WEB_RESOURCE_ORIGINS);
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
export function normalizeStaticWebBaseUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'A public static resource URL is required'); }
  // Artifactory advertises HTTP tarball URLs. Always pin and fetch them over HTTPS.
  if (url.origin === 'http://af.hikvision.com.cn' && url.pathname.startsWith('/artifactory/api/npm/')) {
    url.protocol = 'https:';
  }
  if (!ORIGINS.has(url.origin) || url.username || url.password || url.search || url.hash) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'Choose an approved public static origin without credentials or query parameters');
  }
  return url.href.replace(/\/+$/, '');
}
function fileUrl(base: string, file: string): string { return base + '/' + file.split('/').map(encodeURIComponent).join('/'); }

export function validateStaticWebSource(source: StaticWebTaskDependencySource): StaticWebTaskDependencySource {
  const url = normalizeStaticWebBaseUrl(source.baseUrl);
  if (!Array.isArray(source.manifest)) throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'A fixed static file inventory is required');
  const files = validateRuntimeDependencyFiles(source.manifest.map(file => file.path));
  const inventory = new Map(source.manifest.map(file => [file.path, file]));
  let total = 0;
  const manifest = files.map(file => {
    const item = inventory.get(file)!;
    if (!Number.isSafeInteger(item.size) || item.size < 0 || item.size > 64 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'Invalid fixed static file metadata');
    }
    total += item.size;
    return { path: file, size: item.size, sha256: item.sha256 };
  });
  if (total > 256 * 1024 * 1024 || source.revision !== hash(JSON.stringify(manifest))) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'The static file inventory does not match its content version');
  }
  return { provider: 'static-web', baseUrl: url, revision: source.revision, manifest };
}

/** Public static bytes only. Neither cookies nor local credentials are sent. */
export function createStaticWebResources(dataDir: string, deps: { request?: EnterpriseGitRequest } = {}) {
  const send = deps.request ?? requestResourceBytes;
  const root = path.join(dataDir, 'static-resource-cache');
  const signedIn = () => {
    const session = readSsoConfigFile(dataDir);
    if (!session?.username || !session.cookies?.length) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Sign in before preparing static resources');
  };
  async function request(method: 'GET' | 'HEAD', url: string, signal?: AbortSignal, headers?: Record<string, string>) {
    signedIn(); signal?.throwIfAborted();
    const response = await send(method, url, signal, { Accept: '*/*', ...headers });
    signedIn(); signal?.throwIfAborted();
    if ([401, 403].includes(response.status)) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Static resource access is not granted');
    if (response.status === 404) throw new TaskDependencyError('DEPENDENCY_VERSION_UNAVAILABLE', 'The static resource is unavailable');
    if (![200, 304].includes(response.status)) throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'The static resource service did not return file bytes');
    return response;
  }
  const blobPath = (sha: string) => path.join(root, 'blobs', sha);
  async function blob(file: TaskDependencyFile): Promise<Buffer | null> {
    try {
      const bytes = await readFile(blobPath(file.sha256));
      if (bytes.length !== file.size || hash(bytes) !== file.sha256) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Cached static resource bytes were modified');
      return bytes;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  }
  async function store(bytes: Buffer, file: TaskDependencyFile) {
    await withTaskDependencyLock(blobPath(file.sha256), async () => {
      if (await blob(file)) return;
      const target = blobPath(file.sha256), temporary = target + '-' + randomUUID();
      await mkdir(path.dirname(target), { recursive: true });
      try { await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 }); await rename(temporary, target); }
      finally { await rm(temporary, { force: true }); }
    });
  }
  async function resolve(value: { baseUrl: string }, selection: readonly string[], signal?: AbortSignal): Promise<StaticWebTaskDependencySource> {
    const url = normalizeStaticWebBaseUrl(value.baseUrl), files = validateRuntimeDependencyFiles(selection);
    let total = 0;
    const manifest: TaskDependencyFile[] = [];
    const selected = new Set(files);
    // A small worker pool bounds network load and observes cancellation before publication.
    const stop = new AbortController(), combined = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    let cursor = 0;
    const results = await Promise.allSettled(Array.from({ length: Math.min(4, files.length) }, async () => {
      try {
        while (cursor < files.length) {
          combined.throwIfAborted();
          const file = files[cursor++]!, endpoint = fileUrl(url, file);
          const indexPath = path.join(root, 'urls', hash(endpoint) + '.json');
          let index: (TaskDependencyFile & { etag?: string }) | null = null;
          try { index = JSON.parse(await readFile(indexPath, 'utf8')); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Static resource URL cache is invalid'); }
          if (index && (index.path !== file || !/^[a-f0-9]{64}$/.test(index.sha256) || !Number.isSafeInteger(index.size)
            || index.size < 0 || index.size > 64 * 1024 * 1024
            || (index.etag !== undefined && (typeof index.etag !== 'string' || index.etag.length > 1024 || /[\x00-\x1f\x7f]/.test(index.etag))))) {
            throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Static resource URL cache metadata was modified');
          }
          const cached = index ? await blob(index) : null;
          const response = await request('GET', endpoint, combined, cached && index?.etag ? { 'If-None-Match': index.etag } : undefined);
          const bytes = response.status === 304 ? cached : response.body;
          if (!bytes) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'The static service reused bytes absent from the cache');
          total += bytes.length;
          if (bytes.length > 64 * 1024 * 1024 || total > 256 * 1024 * 1024) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Static runtime resources exceed snapshot limits');
          const item = { path: file, size: bytes.length, sha256: hash(bytes) };
          await store(bytes, item); manifest.push(item);
          if (/\.css$/i.test(file) || /^text\/css\b/i.test(String(response.headers['content-type'] ?? ''))) {
            const references = runtimeStylesheetReferences(bytes.toString('utf8'));
            for (const reference of references) {
              if (!reference || /^(?:data:|blob:|#)/i.test(reference)) continue;
              const asset = new URL(reference, endpoint);
              if (asset.origin !== new URL(url).origin || asset.search || !asset.href.startsWith(url + '/')) {
                throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'A stylesheet dependency is outside its static source root; choose a common parent source URL');
              }
              const relative = decodeURIComponent(asset.pathname.slice(new URL(url).pathname.replace(/\/$/, '').length + 1));
              validateRuntimeDependencyFiles([relative]);
              if (!selected.has(relative)) {
                if (selected.size >= 10_000) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Static stylesheet dependencies exceed the file limit');
                selected.add(relative); files.push(relative);
              }
            }
          }
          const etag = response.status === 304 ? index?.etag : response.headers.etag;
          await mkdir(path.dirname(indexPath), { recursive: true });
          const temporary = indexPath + '-' + randomUUID();
          try { await writeFile(temporary, JSON.stringify({ ...item, ...(typeof etag === 'string' ? { etag } : {}) }), { flag: 'wx', mode: 0o600 }); await rename(temporary, indexPath); }
          finally { await rm(temporary, { force: true }); }
        }
      } catch (error) { stop.abort(); throw error; }
    }));
    const failure = results.find(result => result.status === 'rejected' && result.reason instanceof TaskDependencyError) ?? results.find(result => result.status === 'rejected');
    if (failure?.status === 'rejected') throw failure.reason;
    manifest.sort((a, b) => a.path.localeCompare(b.path));
    return validateStaticWebSource({ provider: 'static-web', baseUrl: url, revision: hash(JSON.stringify(manifest)), manifest });
  }
  async function authorize(value: StaticWebTaskDependencySource, signal?: AbortSignal): Promise<boolean> {
    const source = validateStaticWebSource(value);
    try { return (await request('HEAD', fileUrl(source.baseUrl, source.manifest[0]!.path), signal)).status === 200; }
    catch (error) { if (error instanceof TaskDependencyError && ['DEPENDENCY_ACCESS_DENIED', 'DEPENDENCY_VERSION_UNAVAILABLE'].includes(error.code)) return false; throw error; }
  }
  async function materialize(value: StaticWebTaskDependencySource, directory: string, selection: readonly string[], signal?: AbortSignal) {
    const source = validateStaticWebSource(value);
    for (const file of validateRuntimeDependencyFiles(selection)) {
      const item = source.manifest.find(entry => entry.path === file);
      if (!item) throw new TaskDependencyError('INVALID_DEPENDENCY_FILES', 'The selected file is outside the fixed static inventory');
      let bytes = await blob(item);
      if (!bytes) {
        bytes = (await request('GET', fileUrl(source.baseUrl, file), signal)).body;
        if (bytes.length !== item.size || hash(bytes) !== item.sha256) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'The static URL no longer serves the task version');
        await store(bytes, item);
      }
      signal?.throwIfAborted();
      const target = path.join(directory, file); await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, { flag: 'wx' });
    }
  }
  return { resolve, authorize, materialize };
}
