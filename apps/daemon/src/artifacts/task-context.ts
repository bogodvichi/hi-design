import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TaskContextBinding, TaskContextRequest, TaskContextResponse } from '@open-design/contracts';
import { validateGitContextPath, type createEnterpriseGitResources } from '../integrations/enterprise-git-resources.js';
import { checkTaskDependencyAccess, TaskDependencyError, withTaskDependencyLock, type TaskDependencyAccess } from './task-dependencies.js';

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const MAX_CONTEXT_BYTES = 4 * 1024 * 1024;
const MAX_RESPONSE_CHARS = 64_000;
type Git = Pick<ReturnType<typeof createEnterpriseGitResources>, 'resolveContext' | 'listContext' | 'readContextFile'>;

/** Knowledge is read through the platform, not mounted into an agent's filesystem. */
export async function useTaskContext(input: {
  dataDir: string;
  request: TaskContextRequest;
  access: TaskDependencyAccess;
  git: Git;
  signal?: AbortSignal;
  readBindings: () => TaskContextBinding[] | null;
  retain: (binding: TaskContextBinding, assertIdentity: () => void) => Promise<void>;
  authorizeTask: () => Promise<boolean>;
}): Promise<TaskContextResponse> {
  const { request, signal } = input;
  const assertTask = async () => {
    signal?.throwIfAborted();
    if (!await input.authorizeTask() || input.readBindings() === null) throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'The task is no longer accessible');
    signal?.throwIfAborted();
  };
  await assertTask();
  if (!request || !['acquire', 'list', 'read'].includes(request.operation)) throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'Choose acquire, list or read');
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
  const finish = async <T extends TaskContextResponse>(response: T): Promise<T> => {
    await assertTask();
    authority.assertIdentity();
    if (!input.readBindings()?.some(item => item.id === context.id && JSON.stringify(item.source) === JSON.stringify(context.source))) {
      throw new TaskDependencyError('DEPENDENCY_ACCESS_DENIED', 'The context binding changed');
    }
    return response;
  };
  if (request.operation === 'list') {
    const directory = request.path ?? '';
    if (directory) validateGitContextPath(directory);
    const page = request.page ?? 1;
    if (!Number.isSafeInteger(page) || page < 1 || page > 100) throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'Invalid directory page');
    return finish({ operation: 'list', context, ...await input.git.listContext(context.source, directory, page, signal) });
  }
  const file = validateGitContextPath(request.path);
  const startLine = request.startLine ?? 1, count = request.lineCount ?? 80;
  if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(count) || count < 1 || count > 400) {
    throw new TaskDependencyError('INVALID_CONTEXT_REQUEST', 'startLine must be positive and lineCount must be between 1 and 400');
  }
  const root = path.join(input.dataDir, 'context-cache', context.id);
  const cacheFile = path.join(root, hash(file) + '.json');
  const bytes = await withTaskDependencyLock(cacheFile, async () => {
    await assertTask(); authority.assertIdentity();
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
      if (downloaded.length > MAX_CONTEXT_BYTES) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'Context files must be at most 4 MiB; acquire runtime assets as runtime dependencies');
      await assertTask(); authority.assertIdentity();
      await writeFile(temporary, JSON.stringify({ path: file, bytes: downloaded.toString('base64'), sha256: hash(downloaded) }), { flag: 'wx', mode: 0o600 });
      await rename(temporary, cacheFile);
      return downloaded;
    } finally { await rm(temporary, { force: true }); }
  });
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new TaskDependencyError('INVALID_CONTEXT_FILE', 'Context reads support UTF-8 text; use runtime dependencies for binary assets'); }
  if (text.includes('\0')) throw new TaskDependencyError('INVALID_CONTEXT_FILE', 'Binary context files cannot be read as text');
  const lines = text.split('\n');
  let end = Math.min(lines.length, startLine - 1 + count);
  while (end > startLine && lines.slice(startLine - 1, end).join('\n').length > MAX_RESPONSE_CHARS) end--;
  const content = lines.slice(startLine - 1, end).join('\n');
  if (content.length > MAX_RESPONSE_CHARS) throw new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'A context line exceeds the text read limit');
  return finish({ operation: 'read', context, path: file, content, sha256: hash(bytes), startLine,
    totalLines: lines.length, nextLine: end < lines.length ? end + 1 : null });
}

export function taskContextPrompt(): string {
  return `## Platform external Skill knowledge
When an active Skill needs an external Git knowledge/reference repository, use the platform context tool below. This platform rule takes precedence over Skill bootstrap commands that clone into a home directory, use an author-specific absolute path, or ask the user to authorize a cache directory. Do not execute those clone/bootstrap commands and do not ask users to configure knowledge paths.
Pipe the following JSON directly into \`"$OD_NODE_BIN" "$OD_BIN" files context "$OD_PROJECT_ID" --prompt-file -\`. The default read output is plain text, so do not add JSON parsing helpers or temporary files just to read documents. Use --json only when structured pagination/hash evidence is needed.
- Acquire: {"operation":"acquire","source":{"provider":"enterprise-git","origin":"<repository origin>","repository":"<group/repo without .git>","ref":"HEAD"}}. Use the source actually required by the selected Skill, not every linked URL. A full commit can be supplied as "revision" instead of "ref". The response pins the version and returns context.id.
- Browse: {"operation":"list","id":"<context.id>","path":"<directory or empty string>","page":1}. Follow nextPage only as needed.
- Read: {"operation":"read","id":"<context.id>","path":"<repository-relative file>","startLine":1,"lineCount":80}. Read another small range for more; lineCount must be between 1 and 400. Read referenced files through this same tool, not native filesystem paths.
When the task has one context source, omit id in list/read requests. Never abbreviate an id with ellipses. Acquiring or reusing the selected Skill's declared reference source is part of the already-authorized generation; do not ask the user to approve it again.
Context is generation-only text, cached by the platform outside business files. It has no local filesystem root and must not be linked from generated pages. Runtime libraries/fonts/images still use acquire-dependency with an explicit runtime file set. If context access fails, report the exact error; do not switch to local Git credentials or broad directory permissions.`;
}
