import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { beginTaskDependencyAccess, bindTaskDependency, copyTaskDependencies, type TaskDependencyAccess } from '../../src/artifacts/task-dependencies.js';
import { buildProjectArchive, createProjectArchiveStream, readProjectFile, resolveProjectFilePath } from '../../src/projects.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'od-runtime-access-'));
  roots.push(root);
  const cwd = path.join(root, 'task');
  const resource = '.od-resources/vela-runtime-v1';
  await mkdir(path.join(cwd, resource), { recursive: true });
  await writeFile(path.join(cwd, 'index.html'), '<h1>Editable source</h1>');
  await writeFile(path.join(cwd, resource, 'module.js'), 'window.privateRuntime = 1;');
  const binding = { ...await bindTaskDependency(cwd, resource, ['module.js']), source: { provider: 'vela' as const, authorityId: 'a'.repeat(64), workspaceId: 'workspace-1', resourceKind: 'plugin' as const, resourceId: 'plugin-runtime', versionId: 'version-1' } };
  const state = { account: 'account-a-session-1', allowed: true };
  const access: TaskDependencyAccess = { identity: () => state.account, authorize: vi.fn(async () => state.allowed) };
  const metadata = { runtimeDependencies: [binding] };
  return { root, cwd, binding, name: `${resource}/module.js`, metadata, state, access };
}

it('starts independent dependency checks together and waits for every grant', async () => {
  const f = await fixture();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const authorize = vi.fn()
    .mockImplementationOnce(async () => { await pending; return true; })
    .mockImplementationOnce(async () => { await pending; return false; });
  const check = beginTaskDependencyAccess([
    f.binding,
    { source: { ...f.binding.source, resourceId: 'second-runtime' } },
  ], { ...f.access, authorize });
  const result = check.recheck();
  const startedTogether = authorize.mock.calls.length;
  release();
  await expect(result).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(startedTogether).toBe(2);
});

it('requires independent resource authority for registered source bytes across reads, streams, copies and ZIPs', async () => {
  const f = await fixture();
  await expect(readProjectFile(f.root, 'task', f.name, f.metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_AUTHORITY_UNAVAILABLE' });
  await expect(resolveProjectFilePath(f.root, 'task', f.name, f.metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_AUTHORITY_UNAVAILABLE' });
  await expect(buildProjectArchive(f.root, 'task', '', f.metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_AUTHORITY_UNAVAILABLE' });
  await expect(copyTaskDependencies(f.cwd, path.join(f.root, 'copy'), [f.binding])).rejects.toMatchObject({ code: 'DEPENDENCY_AUTHORITY_UNAVAILABLE' });
  expect(await readFile(path.join(f.cwd, 'index.html'), 'utf8')).toContain('Editable source');
});

it('rechecks warm bytes after revocation without blocking ordinary source reads', async () => {
  const f = await fixture();
  expect((await readProjectFile(f.root, 'task', f.name, f.metadata, f.access)).buffer.toString()).toContain('privateRuntime');
  f.state.allowed = false;
  await expect(readProjectFile(f.root, 'task', f.name, f.metadata, f.access)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  await expect(resolveProjectFilePath(f.root, 'task', f.name, f.metadata, f.access)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  vi.mocked(f.access.authorize).mockClear();
  expect((await readProjectFile(f.root, 'task', 'index.html', f.metadata, f.access)).buffer.toString()).toContain('Editable source');
  expect(f.access.authorize).not.toHaveBeenCalled();
});

it('rejects an account switch while an authority request is in flight', async () => {
  const f = await fixture();
  f.access.authorize = vi.fn(async () => { f.state.account = 'account-b-session-1'; return true; });
  await expect(readProjectFile(f.root, 'task', f.name, f.metadata, f.access)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
});

it('fails closed on authority outages and leaves task bytes intact', async () => {
  const f = await fixture();
  f.access.authorize = vi.fn(async () => { throw new Error('Upstream detail must not be exposed'); });
  await expect(readProjectFile(f.root, 'task', f.name, f.metadata, f.access)).rejects.toMatchObject({ code: 'DEPENDENCY_AUTHORITY_UNAVAILABLE' });
  expect(await readFile(path.join(f.cwd, f.name), 'utf8')).toContain('privateRuntime');
});

it('does not return bytes when permission is withdrawn at the completion check', async () => {
  const f = await fixture();
  f.access.authorize = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(readProjectFile(f.root, 'task', f.name, f.metadata, f.access)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
});

it('checks resource permission on every copy and archive, including cached snapshots', async () => {
  const f = await fixture();
  await copyTaskDependencies(f.cwd, path.join(f.root, 'copy'), [f.binding], f.access);
  expect(await readFile(path.join(f.root, 'copy', f.name), 'utf8')).toContain('privateRuntime');
  expect((await buildProjectArchive(f.root, 'task', '', f.metadata, f.access)).buffer.length).toBeGreaterThan(0);
  f.state.allowed = false;
  await expect(copyTaskDependencies(f.cwd, path.join(f.root, 'denied-copy'), [f.binding], f.access)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  await expect(buildProjectArchive(f.root, 'task', '', f.metadata, f.access)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
});

it('revalidates a deferred archive before its first source byte is consumed', async () => {
  const f = await fixture();
  const { stream } = await createProjectArchiveStream(f.root, 'task', '', f.metadata, { dependencyAccess: f.access });
  f.state.allowed = false;
  await expect((async () => { for await (const _chunk of stream) { /* consume */ } })()).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
});

it.each([false, true])('does not export a staging subtree or its alias outside the declared manifest (registered=%s)', async registered => {
  const f = await fixture();
  await writeFile(path.join(f.cwd, f.binding.root, 'knowledge.txt'), 'Unselected knowledge must stay out');
  await symlink(path.join(f.cwd, f.binding.root), path.join(f.cwd, 'runtime-alias'), 'dir');
  for (const root of [f.binding.root, 'runtime-alias']) {
    await expect(buildProjectArchive(f.root, 'task', root, registered ? f.metadata : undefined, f.access)).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_ROOT' });
  }
});
