import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TaskContextBinding, TaskContextRequest, EnterpriseGitTaskDependencySource } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { useTaskContext } from '../../src/artifacts/task-context.js';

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
