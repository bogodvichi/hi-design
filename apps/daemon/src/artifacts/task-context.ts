import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  TaskContextBatchItemResult, TaskContextBinding, TaskContextPageRequest, TaskContextPageResult,
  TaskContextRequest, TaskContextResponse,
} from '@open-design/contracts';
import { validateGitContextPath, type createEnterpriseGitResources } from '../integrations/enterprise-git-resources.js';
import { checkTaskDependencyAccess, TaskDependencyError, validateRuntimeDependencyFiles, withTaskDependencyLock, type TaskDependencyAccess } from './task-dependencies.js';

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const MAX_CONTEXT_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_CHARS = 64_000;
const MAX_BATCH_ITEMS = 8;
const MAX_BATCH_RESULT_BYTES = 128 * 1024;
const modeIndexGuidance = 'For a modes index, resolve the selected modes[mode].path relative to the index directory. Use files acquire-dependency using the same pinned context.source and files containing only that repository-relative ZIP path. Verify the ZIP against modes[mode].sha256 and the Skill version before use. If release-pack was used by mistake, retry automatically this way. Never guess another mode or ask for an upload on this format mismatch.';
const acquireRuntimeCommand = process.platform === 'win32'
  ? '& $env:OD_NODE_BIN $env:OD_BIN files acquire-dependency $env:OD_PROJECT_ID --prompt-file -'
  : '"$OD_NODE_BIN" "$OD_BIN" files acquire-dependency "$OD_PROJECT_ID" --prompt-file -';

class BatchAllocationError extends TaskDependencyError {
  constructor() {
    super('DEPENDENCY_TOO_LARGE', 'This result exceeds its batch allocation; request this item separately');
  }
}

type Git = Pick<ReturnType<typeof createEnterpriseGitResources>, 'resolveContext' | 'listContext' | 'readContextFile'>;

interface TaskContextInput {
  dataDir: string;
  request: TaskContextRequest;
  access: TaskDependencyAccess;
  git: Git;
  releasePack?: {
    prepareDirectory: (runId: string) => Promise<string>;
    readArchive: ReturnType<typeof createEnterpriseGitResources>['readReleaseArchive'];
    cwd: string;
  };
  signal?: AbortSignal;
  readBindings: () => TaskContextBinding[] | null;
  retain: (binding: TaskContextBinding, assertIdentity: () => void) => Promise<void>;
  authorizeTask: () => Promise<boolean>;
}

/** Knowledge is read through the platform, not mounted into an agent's filesystem. */
export async function useTaskContext(input: TaskContextInput): Promise<TaskContextResponse> {
  const { request, signal } = input;
  const assertTask = async () => {
    signal?.throwIfAborted();
    if (!await input.authorizeTask() || input.readBindings() === null) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'The task is no longer accessible');
    signal?.throwIfAborted();
  };
  await assertTask();
  if (!request || !['acquire', 'list', 'read', 'batch', 'release-pack'].includes(request.operation)) throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'Choose acquire, list, read, batch or release-pack');
  if (request.operation === 'acquire') {
    if (!request.source) throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'A context source is required');
    const value = request.source;
    const requestedRef = value.revision ? undefined : value.ref ?? 'HEAD';
    const existing = input.readBindings()?.find(item => item.source.provider === value.provider
      && item.source.origin === value.origin && item.source.repository === value.repository
      && (value.revision ? item.source.revision === value.revision : item.requestedRef === requestedRef));
    // Fence identity before resolving a mutable ref, including the cold path.
    const identity = input.access.identity();
    if (!identity) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'Sign in before preparing context');
    const source = existing?.source ?? await input.git.resolveContext(value, signal);
    const authority = await checkTaskDependencyAccess([{ source }], input.access, signal);
    if (input.access.identity() !== identity) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'The context account changed');
    const context = existing ?? { id: hash(JSON.stringify(source)), source, ...(requestedRef ? { requestedRef } : {}) };
    await assertTask();
    await input.retain(context, authority.assertIdentity);
    authority.assertIdentity();
    return { operation: 'acquire', context };
  }
  if (request.id !== undefined && (typeof request.id !== 'string' || !/^[a-f0-9]{64}$/.test(request.id))) {
    throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'Use the complete context id, or omit id when this task has one context source');
  }
  const bindings = input.readBindings() ?? [];
  const context = request.id === undefined && bindings.length === 1 ? bindings[0] : bindings.find(item => item.id === request.id);
  if (!context) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'This context is not bound to the task');
  const authority = await checkTaskDependencyAccess([context], input.access, signal);
  const assertBound = async () => {
    await assertTask();
    authority.assertIdentity();
    if (!input.readBindings()?.some(item => item.id === context.id && JSON.stringify(item.source) === JSON.stringify(context.source))) {
      throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'The context binding changed');
    }
  };
  if (request.operation === 'release-pack') {
    const file = validateGitContextPath(request.path);
    const stage = input.releasePack;
    if (!stage || !request.runId) throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'Release packs require an active managed task run');
    const manifest = await input.git.readContextFile(context.source, file, signal);
    const { file: archive, sha256, modes } = JSON.parse(manifest.toString('utf8')) ?? {};
    if (archive === undefined && modes && typeof modes === 'object' && !Array.isArray(modes)) {
      throw new TaskDependencyError('INVALID_CONTEXT_FILE', 'This is a multi-mode index. ' + modeIndexGuidance);
    }
    if (typeof archive !== 'string' || !/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,180}\.zip$/iu.test(archive)
      || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(archive) || typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
      throw new TaskDependencyError('INVALID_CONTEXT_FILE', 'The release manifest must declare a ZIP filename and SHA-256');
    }
    const bytes = await stage.readArchive(context.source, path.posix.join(path.posix.dirname(file), archive), signal);
    if (hash(bytes) !== sha256) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'The archive does not match the pinned release manifest');
    await checkTaskDependencyAccess([context], input.access, signal);
    await assertTask(); authority.assertIdentity();
    const parent = await stage.prepareDirectory(request.runId);
    const directory = await mkdtemp(path.join(parent, 'release-'));
    try {
      await writeFile(path.join(directory, archive), bytes, { flag: 'wx' });
      const manifestPath = path.join(directory, 'latest.json');
      await writeFile(manifestPath, manifest, { flag: 'wx' });
      await assertBound();
      return { operation: 'release-pack', context, manifestPath: path.relative(stage.cwd, manifestPath), sha256 };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    }
  }
  const readPage = async (page: TaskContextPageRequest, maxChars: number) => {
    try {
      return await readContextPage(input, page, context, assertBound, maxChars);
    } catch (error) {
      if (page.operation !== 'read' || !(error instanceof TaskDependencyError) || error instanceof BatchAllocationError
        || !['INVALID_CONTEXT_FILE', 'DEPENDENCY_TOO_LARGE'].includes(error.code)) throw error;
      await assertBound();
      try { validateRuntimeDependencyFiles([page.path]); } catch { throw error; }
      // Input data stays separate from shell syntax, including paths with spaces.
      const payload = JSON.stringify({ source: context.source, files: [page.path] });
      throw new TaskDependencyError(error.code,
        `${error.message}. If the application needs this file at runtime, send this UTF-8 JSON on stdin to ${acquireRuntimeCommand}. Use the returned root with the selected paths.\n${payload}`);
    }
  };
  if (request.operation === 'batch') {
    if (!Array.isArray(request.items) || !request.items.length || request.items.length > MAX_BATCH_ITEMS
      || request.items.some(item => !item || !['list', 'read'].includes(item.operation) || 'id' in item)) {
      throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'Supply 1 to 8 list/read items, with a single context id on the batch');
    }
    const results: TaskContextBatchItemResult[] = [];
    const maxItemBytes = Math.floor(MAX_BATCH_RESULT_BYTES / request.items.length);
    const maxChars = Math.floor(MAX_RESPONSE_CHARS / request.items.length);
    for (const item of request.items) {
      await assertBound();
      try {
        const page = await readPage(item, maxChars);
        const result = { ...page, path: item.path ?? '' };
        if (Buffer.byteLength(JSON.stringify(result)) > maxItemBytes) throw new BatchAllocationError();
        results.push(result);
      } catch (error) {
        // Unavailable paths and malformed slices are local to an item. Identity,
        // integrity and cancellation failures must discard the whole response.
        if (!(error instanceof TaskDependencyError) || !['INVALID_CONTEXT_REQUEST', 'INVALID_CONTEXT_FILE',
          'INVALID_DEPENDENCY_PATH', 'DEPENDENCY_TOO_LARGE', 'DEPENDENCY_VERSION_UNAVAILABLE'].includes(error.code)) throw error;
        results.push({ operation: 'error', code: error.code, message: error.message });
      }
    }
    await checkTaskDependencyAccess([context], input.access, signal);
    await assertBound();
    return { operation: 'batch', context, results };
  }
  const result = await readPage(request, MAX_RESPONSE_CHARS);
  await assertBound();
  return { ...result, context };
}

async function readContextPage(
  input: TaskContextInput, request: TaskContextPageRequest, context: TaskContextBinding,
  assertBound: () => Promise<void>, maxChars: number,
): Promise<TaskContextPageResult> {
  const { signal } = input;
  if (request.operation === 'list') {
    const directory = request.path ?? '';
    if (directory !== '') validateGitContextPath(directory);
    const page = request.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > 100) throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'Invalid directory page');
    return { operation: 'list', ...await input.git.listContext(context.source, directory, page, signal) };
  }
  const file = validateGitContextPath(request.path);
  const startLine = request.startLine ?? 1, count = request.lineCount ?? 80;
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(count) || count < 1 || count > 400) {
    throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'startLine must be positive and lineCount must be between 1 and 400');
  }
  const root = path.join(input.dataDir, 'context-cache', context.id);
  const cacheFile = path.join(root, hash(file) + '.json');
  const bytes = await withTaskDependencyLock(cacheFile, async () => {
    await assertBound();
    let cached: Buffer | undefined;
    try {
      const info = await lstat(cacheFile);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_CONTEXT_BYTES * 2) throw new Error('Invalid cache file');
      const record = JSON.parse(await readFile(cacheFile, 'utf8'));
      if (record.path !== file || typeof record.bytes !== 'string' || typeof record.sha256 !== 'string') throw new Error('Invalid cache record');
      cached = Buffer.from(record.bytes, 'base64');
      if (cached.length > MAX_CONTEXT_BYTES || hash(cached) !== record.sha256) throw new Error('Changed cache bytes');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Cached context integrity check failed');
    }
    if (cached) return cached;
    await mkdir(root, { recursive: true });
    const temporary = path.join(root, '.prepare-' + randomUUID());
    try {
      const downloaded = await input.git.readContextFile(context.source, file, signal);
      if (downloaded.length > MAX_CONTEXT_BYTES) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Context files must be at most 4 MiB');
      await assertBound();
      await writeFile(temporary, JSON.stringify({ path: file, bytes: downloaded.toString('base64'), sha256: hash(downloaded) }), { flag: 'wx', mode: 0o600 });
      await rename(temporary, cacheFile);
      return downloaded;
    } finally { await rm(temporary, { force: true }); }
  });
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new TaskDependencyError('INVALID_CONTEXT_FILE', 'Context reads support UTF-8 text'); }
  if (text.includes('\0')) throw new TaskDependencyError('INVALID_CONTEXT_FILE', 'Binary context files cannot be read as text');
  const lines = text.split('\n');
  const start = Math.min(startLine - 1, lines.length);
  const limit = Math.min(start + count, lines.length);
  let end = start;
  let chars = 0;
  while (end < limit) {
    const added = lines[end]!.length + (end === start ? 0 : 1);
    if (chars + added > maxChars) break;
    chars += added;
    end++;
  }
  if (end === start && start < lines.length) {
    if (lines[start]!.length <= MAX_RESPONSE_CHARS) throw new BatchAllocationError();
    throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'A context line exceeds the text read limit');
  }
  const content = lines.slice(start, end).join('\n');
  return { operation: 'read', path: file, content, sha256: hash(bytes), startLine,
    totalLines: lines.length, nextLine: end < lines.length ? end + 1 : null };
}

export function taskContextPrompt(): string {
  return `## Platform external Skill knowledge
When an active Skill needs an external Git knowledge/reference repository, use the platform context tool below. This platform rule takes precedence over Skill bootstrap commands that clone into a home directory, use an author-specific absolute path, or ask the user to authorize a cache directory. Do not execute those clone/bootstrap commands and do not ask users to configure knowledge paths.
Send UTF-8 JSON to \`"$OD_NODE_BIN" "$OD_BIN" files context "$OD_PROJECT_ID" --prompt-file -\`. In Windows PowerShell use \`$OutputEncoding = [System.Text.UTF8Encoding]::new($false)\` and pipe the JSON into \`& $env:OD_NODE_BIN $env:OD_BIN files context $env:OD_PROJECT_ID --prompt-file -\`. Read and batch results default to plain text; use --json for structured pagination/hash evidence.
- Acquire: {"operation":"acquire","source":{"provider":"enterprise-git","origin":"<repository origin>","repository":"<group/repo without .git>","ref":"HEAD"}}. Use the source actually required by the selected Skill, not every linked URL. A full commit can be supplied as "revision" instead of "ref". The response pins the version and returns context.id.
- Browse: {"operation":"list","id":"<context.id>","path":"<directory or empty string>","page":1}. Follow nextPage only as needed.
- Group known independent reads and listings in one stdin request: {"operation":"batch","items":[{"operation":"list","path":"examples"},{"operation":"read","path":"README.md","startLine":1,"lineCount":20}]}. Use paths from the selected source and keep request JSON in the pipeline. Supply up to 8 items per source; follow nextLine/nextPage or retry individual failed items only as needed.
- Read the manifest first. ${modeIndexGuidance} For example, navigation/index.json plus objects/example.zip resolves to navigation/objects/example.zip.
- Only a single release manifest with top-level file (ZIP filename) and sha256 uses {"operation":"release-pack","path":"<published manifest path>"}. The files context CLI supplies the active run ID. Use the returned task-relative manifestPath with the Skill's offline installer (--latest-file when supported), with its extraction cache inside the task process directory. Preserve version, hash and receipt checks. Request an official offline pack only if the correct acquisition route cannot supply a verified pack. Never substitute another task's files, visual theme or gate expectations.
- Read: {"operation":"read","id":"<context.id>","path":"<repository-relative file>","startLine":1,"lineCount":80}. Read another small range for more; lineCount must be between 1 and 400. Read referenced files through this same tool, not native filesystem paths.
When the task has one context source, omit id in list/read requests. Never abbreviate an id with ellipses. Acquiring or reusing the selected Skill's declared reference source is part of the already-authorized generation; do not ask the user to approve it again.
For files the running application needs (e.g. a minified library, font, or image), send UTF-8 JSON to \`${acquireRuntimeCommand}\`. Set source to the acquired context.source object including its pinned revision, and files to the list of repository-relative runtime paths. Group the needed files from that revision in one request and reference the returned root plus their paths. Generation-only reference text stays in the platform cache; use list/read and their cursors. If context access fails, report the exact error; do not switch to local Git credentials or broad directory permissions.`;
}
