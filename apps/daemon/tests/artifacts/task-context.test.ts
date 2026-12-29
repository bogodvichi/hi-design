import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TaskContextBinding, TaskContextRequest, EnterpriseGitTaskDependencySource } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { taskContextPrompt, useTaskContext } from '../../src/artifacts/task-context.js';
import { formatTaskContextOutput } from '../../src/artifacts/task-context-output.js';
import { TaskDependencyError } from '../../src/artifacts/task-dependencies.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const source: EnterpriseGitTaskDependencySource = { provider: 'enterprise-git', origin: 'https://iris.hikvision.com.cn', repository: 'any-team/reference', revision: 'a'.repeat(40) };
async function fixture() {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'od-context-')); roots.push(dataDir);
  const state = { identity: 'account-a', allowed: true, taskAllowed: true, bindings: [] as TaskContextBinding[] | null };
  const access = { identity: () => state.identity, authorize: vi.fn(async () => state.allowed) };
  const git = {
    resolveContext: vi.fn(async () => source),
    listContext: vi.fn(async () => ({ entries: [{ path: '知识', kind: 'directory' as const }], nextPage: null })),
    readContextFile: vi.fn(async (_source: EnterpriseGitTaskDependencySource, _file: string, _signal?: AbortSignal) => Buffer.from('first\n第二行\nthird')),
  };
  const run = (request: TaskContextRequest, signal?: AbortSignal) => useTaskContext({
    dataDir, request, access, git, ...(signal ? { signal } : {}),
    authorizeTask: async () => state.taskAllowed,
    readBindings: () => state.bindings,
    retain: async (binding, assertIdentity) => { assertIdentity(); if (!state.bindings!.some(item => item.id === binding.id)) state.bindings!.push(binding); },
  });
  const { revision: _revision, ...repository } = source;
  const prepare = () => run({ operation: 'acquire', source: { ...repository, ref: 'main' } });
  const acquired = await prepare();
  const id = acquired.context.id;
  const read = () => run({ operation: 'read', id, path: '知识/说明.md', startLine: 2, lineCount: 1 });
  return { dataDir, state, access, git, run, prepare, read, id };
}

it('redirects a navigation mode index to pinned file acquisition without staging a guessed ZIP', async () => {
  const f = await fixture();
  const modes = { sidebar: { path: 'objects/sidebar.zip', sha256: 'b'.repeat(64) } };
  f.git.readContextFile.mockResolvedValue(Buffer.from(JSON.stringify({ format: 2, modes })));
  const readArchive = vi.fn(async () => Buffer.alloc(0));
  await expect(useTaskContext({
    dataDir: f.dataDir, access: f.access, git: f.git, readBindings: () => f.state.bindings,
    request: { operation: 'release-pack', path: 'navigation/2.61.json', runId: 'r' },
    authorizeTask: async () => true, retain: async () => {},
    releasePack: { cwd: f.dataDir, readArchive, prepareDirectory: async () => f.dataDir },
  })).rejects.toMatchObject({
    code: 'INVALID_CONTEXT_FILE',
    message: expect.stringMatching(/modes.*acquire-dependency.*sha256/i),
  });
  expect(readArchive).not.toHaveBeenCalled();
  expect(taskContextPrompt()).toContain('modes[mode].path');
});

it('stages only the archive declared by a pinned release and checks its digest before publication', async () => {
  const f = await fixture();
  const bytes = Buffer.from('zip fixture');
  const manifest = { file: '知识-1.zip', sha256: createHash('sha256').update(bytes).digest('hex') };
  f.git.readContextFile.mockResolvedValue(Buffer.from(JSON.stringify(manifest)));
  const readArchive = vi.fn(async () => bytes);
  const stage = () => useTaskContext({
    dataDir: f.dataDir, access: f.access, git: f.git, readBindings: () => f.state.bindings,
    request: { operation: 'release-pack', path: 'releases/latest.json', runId: 'r' },
    authorizeTask: async () => true, retain: async () => {},
    releasePack: { cwd: f.dataDir, readArchive, prepareDirectory: async () => f.dataDir },
  });
  const result = await stage();
  if (result.operation !== 'release-pack') throw new Error('Missing pack');
  expect(readArchive).toHaveBeenCalledWith(source, 'releases/知识-1.zip', undefined);
  expect(JSON.parse(await readFile(path.join(f.dataDir, result.manifestPath), 'utf8'))).toEqual(manifest);
  const entries = await readdir(f.dataDir);
  readArchive.mockResolvedValue(Buffer.from('corrupt'));
  await expect(stage()).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  f.git.readContextFile.mockResolvedValue(Buffer.from(JSON.stringify({ ...manifest, file: '../escape.zip' })));
  await expect(stage()).rejects.toMatchObject({ code: 'INVALID_CONTEXT_FILE' });
  expect(await readdir(f.dataDir)).toEqual(entries);
});

it('pins moving refs once per task and reads only demanded files with paginated text', async () => {
  const f = await fixture();
  await f.prepare(); expect(f.git.resolveContext).toHaveBeenCalledOnce();
  expect(f.git.readContextFile).not.toHaveBeenCalled();
  expect(await f.run({ operation: 'list', id: f.id })).toMatchObject({ entries: [{ path: '知识', kind: 'directory' }] });
  expect(await f.read()).toMatchObject({ content: '第二行', startLine: 2, nextLine: 3, totalLines: 3 });
  expect(f.git.readContextFile).toHaveBeenCalledExactlyOnceWith(source, '知识/说明.md', undefined);
  expect(await f.read()).toMatchObject({ content: '第二行' });
  expect(f.git.readContextFile).toHaveBeenCalledOnce();
  expect(f.access.authorize).toHaveBeenCalledTimes(5);
  expect(await f.run({ operation: 'read', path: '知识/说明.md', startLine: 2, lineCount: 1 })).toMatchObject({ content: '第二行' });
  expect(await readdir(f.dataDir)).toEqual(['context-cache']);
});

it('reads ordered slices and directory pages from one pinned source, isolating invalid items', async () => {
  const f = await fixture();
  const read = { operation: 'read', path: '知识/说明.md', lineCount: 1 } as const;
  const response = await f.run({ operation: 'batch', items: [
    { operation: 'list', path: '知识', page: 2 }, read,
    { operation: 'read', path: '../other' }, { ...read, startLine: 2 },
  ] });
  expect(response).toMatchObject({ operation: 'batch', context: { id: f.id }, results: [
    { operation: 'list', path: '知识', entries: [{ path: '知识', kind: 'directory' }] },
    { operation: 'read', path: read.path, content: 'first', nextLine: 2 },
    { operation: 'error', code: 'INVALID_DEPENDENCY_PATH' },
    { operation: 'read', path: read.path, content: '第二行', nextLine: 3 },
  ] });
  expect(f.git.listContext).toHaveBeenCalledExactlyOnceWith(source, '知识', 2, undefined);
  expect(f.git.readContextFile).toHaveBeenCalledExactlyOnceWith(source, read.path, undefined);
  const text = formatTaskContextOutput(response, false);
  expect(text).toContain('[1] 知识\n知识/');
  expect(text).toContain('[2] 知识/说明.md:1 (nextLine 2)\nfirst');
  expect(text).toContain('[3] INVALID_DEPENDENCY_PATH:');
  expect(JSON.parse(formatTaskContextOutput(response, true))).toEqual(response);
  await expect(f.run({ operation: 'batch', items: Array(9).fill(read) })).rejects.toMatchObject({ code: 'INVALID_CONTEXT_REQUEST' });
});

it('paginates large batch reads and withholds all results if repository access is revoked during a batch', async () => {
  const f = await fixture();
  const read = { operation: 'read', path: '说明.md' } as const;
  f.git.readContextFile.mockResolvedValue(Buffer.from(Array(40).fill('a'.repeat(1000)).join('\n')));
  const response = await f.run({ operation: 'batch', items: [read, { operation: 'list' }] });
  expect(response).toMatchObject({ results: [{ nextLine: 32, totalLines: 40 }, { operation: 'list' }] });
  expect(await f.run(read)).toMatchObject({ nextLine: null, totalLines: 40 });
  f.git.listContext.mockImplementationOnce(async () => {
    f.state.allowed = false;
    return { entries: [], nextPage: null };
  });
  await expect(f.run({ operation: 'batch', items: [read, { operation: 'list' }] }))
    .rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
});

it('offers the exact pinned runtime request for oversized and binary reads, including per-item failures', async () => {
  const f = await fixture();
  f.git.readContextFile
    .mockRejectedValueOnce(new TaskDependencyError('DEPENDENCY_TOO_LARGE', 'The requested file exceeds the context read limit'))
    .mockResolvedValueOnce(Buffer.from([0xff]))
    .mockResolvedValueOnce(Buffer.from('a'.repeat(64_001)))
    .mockResolvedValueOnce(Buffer.from([0]));
  const file = 'dist/application bundle.js';
  const expected = JSON.stringify({ source, files: [file] });
  await expect(f.run({ operation: 'read', path: file })).rejects.toMatchObject({
    code: 'DEPENDENCY_TOO_LARGE', message: expect.stringContaining(expected),
  });
  const paths = ['fonts/icon.woff2', file, '.private/config'];
  const result = await f.run({ operation: 'batch', items: paths.map(path => ({ operation: 'read', path })) });
  if (result.operation !== 'batch') throw new Error('Expected a batch');
  for (const [i, item] of result.results.entries()) {
    if (item.operation !== 'error') throw new Error('Expected a read error');
    if (i === 2) expect(item.message).not.toContain('files acquire-dependency');
    else {
      expect(item.message).toContain('files acquire-dependency');
      expect(item.message).toContain(JSON.stringify({ source, files: [paths[i]] }));
    }
  }
});

it('retries text that fits a single read without suggesting a runtime dependency', async () => {
  const f = await fixture();
  const file = 'reference.md';
  const content = 'a'.repeat(32_001);
  f.git.readContextFile.mockResolvedValue(Buffer.from(content));
  const result = await f.run({ operation: 'batch', items: [
    { operation: 'read', path: file },
    { operation: 'list', path: '' },
  ] });
  if (result.operation !== 'batch') throw new Error('Expected a batch');
  expect(result.results[0]).toEqual({
    operation: 'error', code: 'DEPENDENCY_TOO_LARGE',
    message: 'This result exceeds its batch allocation; request this item separately',
  });
  await expect(f.run({ operation: 'read', path: file })).resolves.toMatchObject({ content, nextLine: null });
});

it('rechecks authority on cache hits and refuses task removal and cross-account operations', async () => {
  const f = await fixture(); await f.read();
  f.state.allowed = false;
  await expect(f.read()).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  f.state.allowed = true;
  f.access.authorize.mockImplementationOnce(async () => { f.state.identity = 'account-b'; return true; });
  await expect(f.read()).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  f.state.bindings = null;
  await expect(f.read()).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(f.git.readContextFile).toHaveBeenCalledOnce();
});

it('detects corrupt cached bytes and restores missing bytes at the original version', async () => {
  const f = await fixture(); await f.read();
  const root = path.join(f.dataDir, 'context-cache', f.id);
  const file = path.join(root, createHash('sha256').update('知识/说明.md').digest('hex') + '.json');
  const record = JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify({ ...record, bytes: Buffer.from('changed').toString('base64') }));
  await expect(f.read()).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  expect(f.git.readContextFile).toHaveBeenCalledOnce();
  await rm(file);
  expect(await f.read()).toMatchObject({ content: '第二行' });
  expect(f.git.readContextFile).toHaveBeenCalledTimes(2);
  expect(f.git.resolveContext).toHaveBeenCalledOnce();
});

it.each(['../escape', '/absolute', 'C:/home/secret', 'foo\\bar', 'foo/../../secret'])('rejects unsafe reference path %s before fetching', async file => {
  const f = await fixture();
  await expect(f.run({ operation: 'read', id: f.id, path: file })).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_PATH' });
  expect(f.git.readContextFile).not.toHaveBeenCalled();
});

it('does not retain a context when the account changes during ref resolution', async () => {
  const f = await fixture(); f.state.bindings = [];
  f.git.resolveContext.mockImplementationOnce(async () => { f.state.identity = 'another-account'; return source; });
  await expect(f.prepare()).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(f.state.bindings).toEqual([]);
});

it('cancels before cache publication and cleans partial staging', async () => {
  const f = await fixture(), controller = new AbortController();
  f.git.readContextFile.mockImplementationOnce(async () => { controller.abort(); return Buffer.from('partial'); });
  await expect(f.run({ operation: 'read', id: f.id, path: 'guide.md' }, controller.signal)).rejects.toThrow();
  expect(await readdir(path.join(f.dataDir, 'context-cache', f.id))).toEqual([]);
});
