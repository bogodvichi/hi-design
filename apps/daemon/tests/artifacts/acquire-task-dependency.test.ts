import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TaskDependencyBinding, TaskDependencySource } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { acquireTaskDependency } from '../../src/artifacts/acquire-task-dependency.js';
import { withTaskDependencyRecovery } from '../../src/artifacts/recover-task-dependency.js';
import type { runVelaResourceCommand } from '../../src/collab/vela-cli-resource-adapter.js';
import { readProjectFile, resolveProjectFilePath, writeProjectFile } from '../../src/projects.js';
import { restoreTaskRuntimeArchive, taskRuntimeArchiveManifest, validateTaskRuntimeArchiveDeclaration } from '../../src/artifacts/task-dependency-archive.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'od-acquire-runtime-'));
  roots.push(root);
  const cwd = path.join(root, 'task');
  await mkdir(cwd);
  await writeFile(path.join(cwd, 'index.html'), '<h1>Business source retained</h1>');
  const source: TaskDependencySource = { provider: 'vela', authorityId: 'a'.repeat(64), workspaceId: 'workspace-1', resourceKind: 'plugin', resourceId: 'runtime-pack', versionId: 'version-1' };
  const versions = { head: 'version-1', pull: 'version-1' };
  const bindings: TaskDependencyBinding[] = [];
  const run = vi.fn<typeof runVelaResourceCommand>(async (args) => {
    if (args[0] === 'head') return JSON.stringify({ versionId: versions.head });
    if (args[0] !== 'pull') throw new Error('Unexpected resource operation');
    const dir = args[3]!;
    await mkdir(path.join(dir, 'runtime'), { recursive: true });
    await writeFile(path.join(dir, 'runtime/module.js'), `export const version = '${versions.pull}';`);
    await writeFile(path.join(dir, 'runtime/font.woff2'), 'font bytes');
    await writeFile(path.join(dir, 'knowledge.md'), 'Reading context stays out of the task snapshot');
    return JSON.stringify({ versionId: versions.pull });
  });
  const authorizeSource = vi.fn(async () => true);
  const retain = vi.fn((binding: TaskDependencyBinding, assertIdentity: () => void) => {
    assertIdentity();
    const index = bindings.findIndex(item => item.root === binding.root);
    if (index < 0) bindings.push(binding);
    else bindings[index] = binding;
  });
  const account = { identity: 'account-1' };
  const input = { cwd, source, files: ['runtime/module.js', 'runtime/font.woff2'], readBindings: () => bindings, retain, access: { identity: () => account.identity, authorize: authorizeSource }, run };
  const staged = () => readdir(path.join(cwd, '.od-resources')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  return { root, cwd, source, versions, bindings, run, authorizeSource, retain, input, staged, account };
}

it('acquires the requested version through the workspace transport and retains only declared runtime files', async () => {
  const f = await fixture();
  f.authorizeSource.mockImplementation(async () => {
    const pending = (await f.staged()).find((entry) => entry.startsWith('vela-'));
    if (pending) await expect(readProjectFile(f.root, 'task', `.od-resources/${pending}/runtime/module.js`)).rejects.toMatchObject({ code: 'DEPENDENCY_NOT_BOUND' });
    return true;
  });
  const binding = await acquireTaskDependency(f.input);
  expect(binding.source).toEqual(f.source);
  expect(binding.kind).toBe('runtime');
  expect(f.bindings).toEqual([binding]);
  expect(f.run.mock.calls.map(([args]) => args[0])).toEqual(['head', 'pull', 'head']);
  expect(f.run.mock.calls.every(([, workspace]) => workspace === f.source.workspaceId)).toBe(true);
  expect(f.authorizeSource).toHaveBeenCalledTimes(2);
  expect(f.authorizeSource).toHaveBeenLastCalledWith(f.source);
  expect(await readFile(path.join(f.cwd, binding.root, 'runtime/module.js'), 'utf8')).toContain('version-1');
  await expect(readFile(path.join(f.cwd, binding.root, 'knowledge.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await f.staged()).toEqual([path.basename(binding.root)]);
  expect(await readdir(f.cwd)).toEqual(['.od-resources', 'index.html']);
  expect((await readProjectFile(f.root, 'task', `${binding.root}/runtime/module.js`, { runtimeDependencies: f.bindings }, { identity: () => 'account-1', authorize: f.authorizeSource })).buffer.toString()).toContain('version-1');
});

it('reuses authorized old bytes after publication advances, and gives an explicit upgrade a separate root', async () => {
  const f = await fixture();
  const first = await acquireTaskDependency(f.input);
  f.versions.head = 'version-2';
  f.run.mockClear();
  f.authorizeSource.mockClear();
  const cached = await acquireTaskDependency({ ...f.input, files: [...f.input.files].reverse() });
  expect(cached).toBe(first);
  expect(f.run).not.toHaveBeenCalled();
  expect(f.authorizeSource).toHaveBeenCalledOnce();
  f.versions.pull = 'version-2';
  const upgraded = await acquireTaskDependency({ ...f.input, source: { ...f.source, versionId: 'version-2' } });
  expect(upgraded.root).not.toBe(first.root);
  expect(f.bindings).toHaveLength(2);
  expect(await readFile(path.join(f.cwd, first.root, 'runtime/module.js'), 'utf8')).toContain('version-1');
  expect(await readFile(path.join(f.cwd, upgraded.root, 'runtime/module.js'), 'utf8')).toContain('version-2');
});

it.each(['vela', 'enterprise-git'] as const)('pins the %s stylesheet closure and recovers the complete snapshot', async provider => {
  const f = await fixture();
  const content: Record<string, string> = {
    'runtime/ui.css': '@import "theme.css"; @font-face{src:url("fonts/icon.eot?#iefix"),url(fonts/icon.woff)}',
    'runtime/theme.css': '.icon{background:url(data:image/png;base64,AA==)}',
    'runtime/fonts/icon.eot': 'eot', 'runtime/fonts/icon.woff': 'woff',
  };
  const populate = async (dir: string, files: readonly string[]) => {
    for (const file of files) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), content[file]!, { flag: 'wx' });
    }
  };
  f.run.mockImplementation(async args => {
    if (args[0] === 'head') return JSON.stringify({ versionId: 'version-1' });
    await populate(args[3]!, Object.keys(content));
    return JSON.stringify({ versionId: 'version-1' });
  });
  const git = { materialize: vi.fn(async (_source: Extract<TaskDependencySource, { provider: 'enterprise-git' }>, directory: string, files: readonly string[]) => populate(directory, files)) };
  const request = { ...f.input, files: ['runtime/ui.css'], git, source: provider === 'vela' ? f.source
    : { provider, origin: 'https://iris.hikvision.com.cn', repository: 'team/runtime', revision: 'a'.repeat(40) } };
  const binding = await acquireTaskDependency(request);
  expect(binding.files.map(file => file.path)).toEqual(['runtime/fonts/icon.eot', 'runtime/fonts/icon.woff', 'runtime/theme.css', 'runtime/ui.css']);
  const portable = taskRuntimeArchiveManifest({ runtimeDependencies: [binding] });
  expect(await restoreTaskRuntimeArchive(f.cwd, portable)).toEqual(portable);
  expect(() => validateTaskRuntimeArchiveDeclaration({ ...portable, dependencies: [{ ...binding, requestedFiles: ['runtime/other.css'] }] })).toThrow();
  f.run.mockClear();
  git.materialize.mockClear();
  expect(await acquireTaskDependency(request)).toBe(binding);
  expect(f.run).not.toHaveBeenCalled();
  expect(git.materialize).not.toHaveBeenCalled();
  await rm(path.join(f.cwd, binding.root, 'runtime/fonts/icon.eot'));
  expect(await acquireTaskDependency(request)).toBe(binding);
  expect(await readFile(path.join(f.cwd, binding.root, 'runtime/fonts/icon.eot'), 'utf8')).toBe('eot');
  delete binding.requestedFiles;
  const recovered = await acquireTaskDependency(request);
  expect(recovered.requestedFiles).toEqual(request.files);
  expect(f.bindings[0]).toBe(recovered);
  expect(recovered.digest).toBe(binding.digest);
  expect(() => validateTaskRuntimeArchiveDeclaration(taskRuntimeArchiveManifest({ runtimeDependencies: [recovered] }))).not.toThrow();
});

it('restores a CSS dependency and its fonts at the original HTML URL after a cold pull', async () => {
  const f = await fixture();
  const css = '@font-face { src: url(icons.woff) }';
  const git = {
    async materialize(_source: TaskDependencySource, dir: string, files: readonly string[]) {
      for (const file of files) await writeFile(path.join(dir, file), file === 'hui.css' ? css : 'icons');
    },
  };
  const binding = await acquireTaskDependency({
    ...f.input, files: ['hui.css'], git,
    source: { provider: 'enterprise-git', origin: 'https://iris.hikvision.com.cn', repository: 'team/runtime', revision: 'a'.repeat(40) },
  });
  await rm(path.join(f.cwd, binding.root), { recursive: true });
  const name = `${binding.root}/hui.css`;
  const restored = await withTaskDependencyRecovery({
    cwd: f.cwd, name, dependencies: f.bindings, currentBindings: f.input.readBindings, access: f.input.access, git,
  }, () => readFile(path.join(f.cwd, name), 'utf8'));
  expect(restored).toBe(css);
  expect(await readFile(path.join(f.cwd, binding.root, 'icons.woff'), 'utf8')).toBe('icons');
  expect(await f.staged()).toEqual([path.basename(binding.root)]);
});

it('waits for fresh permission before returning a cached binding and rejects revocation or an authority outage', async () => {
  const f = await fixture();
  const first = await acquireTaskDependency(f.input);
  f.run.mockClear();
  let checked!: () => void;
  let answer!: (allowed: boolean) => void;
  const started = new Promise<void>(resolve => { checked = resolve; });
  const permission = new Promise<boolean>(resolve => { answer = resolve; });
  f.authorizeSource.mockImplementationOnce(() => { checked(); return permission; });
  let completed = false;
  const pending = acquireTaskDependency(f.input).finally(() => { completed = true; });
  const denied = expect(pending).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  await started;
  expect(completed).toBe(false);
  answer(false);
  await denied;
  f.authorizeSource.mockRejectedValueOnce(new Error('Private upstream details'));
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_AUTHORITY_UNAVAILABLE' });
  expect(f.run).not.toHaveBeenCalled();
  expect(f.bindings).toEqual([first]);
  expect(await readFile(path.join(f.cwd, first.root, 'runtime/module.js'), 'utf8')).toContain('version-1');
});

it('retains the starting account through cached-file validation and fresh permission checks', async () => {
  const f = await fixture();
  await acquireTaskDependency(f.input);
  f.authorizeSource.mockClear();
  await expect(acquireTaskDependency({ ...f.input, readBindings: () => {
    f.account.identity = 'account-2';
    return f.bindings;
  } })).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  f.account.identity = 'account-1';
  f.authorizeSource.mockImplementationOnce(async () => { f.account.identity = 'account-2'; return true; });
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
});

it('restores an entirely missing snapshot only when the same version and bytes remain available', async () => {
  const f = await fixture();
  const first = await acquireTaskDependency(f.input);
  await rm(path.join(f.cwd, first.root), { recursive: true });
  expect(await acquireTaskDependency(f.input)).toBe(first);
  expect(await readFile(path.join(f.cwd, first.root, 'runtime/font.woff2'), 'utf8')).toBe('font bytes');
  await rm(path.join(f.cwd, first.root), { recursive: true });
  f.versions.head = 'version-2';
  f.run.mockClear();
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_VERSION_UNAVAILABLE' });
  expect(f.run.mock.calls.map(([args]) => args[0])).toEqual(['head']);
  expect(f.bindings).toEqual([first]);
  expect(await readFile(path.join(f.cwd, 'index.html'), 'utf8')).toContain('Business source retained');
});

it('repairs missing files while preserving a partial snapshot when authorization or commit fails', async () => {
  const f = await fixture();
  const first = await acquireTaskDependency(f.input);
  const modulePath = path.join(f.cwd, first.root, 'runtime/module.js');
  const fontPath = path.join(f.cwd, first.root, 'runtime/font.woff2');
  await rm(fontPath);
  await expect(acquireTaskDependency({ ...f.input, retain: () => { throw new Error('Task binding changed'); } })).rejects.toMatchObject({ code: 'DEPENDENCY_SOURCE_UNAVAILABLE' });
  expect(await readFile(modulePath, 'utf8')).toContain('version-1');
  await expect(readFile(fontPath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await f.staged()).toEqual([path.basename(first.root)]);
  expect(await acquireTaskDependency(f.input)).toBe(first);
  expect(await readFile(fontPath, 'utf8')).toBe('font bytes');
  await rm(fontPath);
  await writeFile(modulePath, 'Keep this modified source as evidence');
  f.run.mockClear();
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  expect(f.run).not.toHaveBeenCalled();
  expect(await readFile(modulePath, 'utf8')).toBe('Keep this modified source as evidence');
});

it('rejects a ref changing between head and pull without committing metadata or partial runtime files', async () => {
  const f = await fixture();
  f.versions.pull = 'version-2';
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_VERSION_UNAVAILABLE' });
  expect(f.retain).not.toHaveBeenCalled();
  expect(await f.staged()).toEqual([]);
});

it.each([false, true])('rejects resource revocation before or after acquisition (during=%s)', async (during) => {
  const f = await fixture();
  f.authorizeSource.mockResolvedValueOnce(during).mockResolvedValueOnce(false);
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  if (!during) expect(f.run).not.toHaveBeenCalled();
  expect(f.retain).not.toHaveBeenCalled();
  expect(await f.staged()).toEqual([]);
});

it('cancels the transport before cleanup and never commits a canceled snapshot', async () => {
  const f = await fixture();
  const controller = new AbortController();
  let started!: () => void;
  const pullStarted = new Promise<void>((resolve) => { started = resolve; });
  f.run.mockImplementation(async (args, _workspace, signal) => {
    if (args[0] === 'head') return JSON.stringify({ versionId: 'version-1' });
    expect(signal).toBe(controller.signal);
    started();
    return new Promise<string>((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('transport canceled')), { once: true }));
  });
  const pending = acquireTaskDependency({ ...f.input, signal: controller.signal });
  const rejected = expect(pending).rejects.toMatchObject({ code: 'DEPENDENCY_CANCELED' });
  await pullStarted;
  controller.abort();
  await rejected;
  expect(f.retain).not.toHaveBeenCalled();
  expect(await f.staged()).toEqual([]);
});

it('serializes identical acquisitions so concurrent callers share one materialization', async () => {
  const f = await fixture();
  const [first, second] = await Promise.all([acquireTaskDependency(f.input), acquireTaskDependency(f.input)]);
  expect(second).toBe(first);
  expect(f.run.mock.calls.filter(([args]) => args[0] === 'pull')).toHaveLength(1);
  expect(f.retain).toHaveBeenCalledOnce();
});

it('does not retain bytes acquired across a platform account switch', async () => {
  const f = await fixture();
  const transport = f.run.getMockImplementation()!;
  f.run.mockImplementation(async (args, workspace, signal) => {
    const result = await transport(args, workspace, signal);
    if (args[0] === 'pull') f.account.identity = 'account-2';
    return result;
  });
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  expect(f.retain).not.toHaveBeenCalled();
  expect(await f.staged()).toEqual([]);
});

it('keeps the identity check at an asynchronously delayed metadata commit', async () => {
  const f = await fixture();
  let ready!: () => void;
  let commit!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const continueCommit = new Promise<void>(resolve => { commit = resolve; });
  f.retain.mockImplementationOnce(async (binding, assertIdentity) => {
    ready();
    await continueCommit;
    assertIdentity();
    f.bindings.push(binding);
  });
  const pending = acquireTaskDependency(f.input);
  const rejected = expect(pending).rejects.toMatchObject({ code: 'DEPENDENCY_ACCESS_DENIED' });
  await started;
  f.account.identity = 'account-2';
  commit();
  await rejected;
  expect(f.bindings).toEqual([]);
  expect(await f.staged()).toEqual([]);
});

it.each([false, true])('cleans up only its own new snapshot when metadata persistence fails (async=%s)', async (asynchronous) => {
  const f = await fixture();
  await mkdir(path.join(f.cwd, '.od-resources/unrelated'), { recursive: true });
  await writeFile(path.join(f.cwd, '.od-resources/unrelated/notes.txt'), 'Keep this file');
  f.retain.mockImplementationOnce(() => {
    if (asynchronous) return Promise.reject(new Error('metadata unavailable'));
    throw new Error('metadata unavailable');
  });
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_SOURCE_UNAVAILABLE' });
  expect(await f.staged()).toEqual(['unrelated']);
  expect(await readFile(path.join(f.cwd, '.od-resources/unrelated/notes.txt'), 'utf8')).toBe('Keep this file');
});

it('does not overwrite modified pinned files or adopt unregistered bytes as a trusted resource', async () => {
  const f = await fixture();
  const first = await acquireTaskDependency(f.input);
  const filename = path.join(f.cwd, first.root, 'runtime/module.js');
  await writeFile(filename, 'Modified outside the platform');
  f.run.mockClear();
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  expect(f.run).not.toHaveBeenCalled();
  f.bindings.length = 0;
  await expect(acquireTaskDependency(f.input)).rejects.toMatchObject({ code: 'DEPENDENCY_ROOT_CONFLICT' });
  expect(await readFile(filename, 'utf8')).toBe('Modified outside the platform');
});

it('requires resource versions and safe declarations before invoking authority or download', async () => {
  const f = await fixture();
  await expect(acquireTaskDependency({ ...f.input, source: { ...f.source, versionId: '' } })).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_SOURCE' });
  await expect(acquireTaskDependency({ ...f.input, files: ['../private.txt'] })).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_PATH' });
  await expect(acquireTaskDependency({ ...f.input, files: ['.env'] })).rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_FILES' });
  expect(f.authorizeSource).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

it('prevents reads, streams and writes to uncommitted runtime files, including filesystem aliases', async () => {
  const f = await fixture();
  await mkdir(path.join(f.cwd, '.od-resources/pending'), { recursive: true });
  await writeFile(path.join(f.cwd, '.od-resources/pending/runtime.js'), 'Not committed');
  await symlink(path.join(f.cwd, '.od-resources/pending'), path.join(f.cwd, 'alias'),
    process.platform === 'win32' ? 'junction' : 'dir');
  for (const filename of ['.od-resources/pending/runtime.js', 'alias/runtime.js']) {
    await expect(readProjectFile(f.root, 'task', filename)).rejects.toMatchObject({ code: 'DEPENDENCY_NOT_BOUND' });
    await expect(resolveProjectFilePath(f.root, 'task', filename)).rejects.toMatchObject({ code: 'DEPENDENCY_NOT_BOUND' });
    await expect(writeProjectFile(f.root, 'task', filename, 'modified')).rejects.toMatchObject({ code: 'DEPENDENCY_READ_ONLY' });
  }
  expect(await readFile(path.join(f.cwd, '.od-resources/pending/runtime.js'), 'utf8')).toBe('Not committed');
  expect((await readProjectFile(f.root, 'task', 'index.html')).buffer.toString()).toContain('Business source retained');
});
