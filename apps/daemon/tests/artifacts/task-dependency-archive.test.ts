import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { bindTaskDependency } from '../../src/artifacts/task-dependencies.js';
import { restoreTaskRuntimeArchive } from '../../src/artifacts/task-dependency-archive.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'od-runtime-archive-'));
  dirs.push(cwd);
  const root = '.od-resources/library';
  await mkdir(path.join(cwd, root), { recursive: true });
  await writeFile(path.join(cwd, root, 'runtime.js'), 'export const version = 1;');
  const binding = await bindTaskDependency(cwd, root, ['runtime.js']);
  return { cwd, root, binding, manifest: { schema: 'open-design.task-runtime.v1', applicationPreviewVersion: 1, dependencies: [binding] } };
}
it('restores native preview and runtime locks from the actual extracted files', async () => {
  const { cwd, manifest } = await fixture();
  expect(await restoreTaskRuntimeArchive(cwd, manifest)).toEqual(manifest);
});
it('rejects modified or missing runtime bytes instead of adopting the archive lock', async () => {
  const { cwd, root, manifest } = await fixture();
  await writeFile(path.join(cwd, root, 'runtime.js'), 'export const version = 2;');
  await expect(restoreTaskRuntimeArchive(cwd, manifest)).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  await rm(path.join(cwd, root, 'runtime.js'));
  await expect(restoreTaskRuntimeArchive(cwd, manifest)).rejects.toThrow();
});
it('rejects duplicate roots, traversal and unsupported preview schemas', async () => {
  const { cwd, binding, manifest } = await fixture();
  for (const invalid of [
    { ...manifest, schema: 'future' },
    { ...manifest, applicationPreviewVersion: 2 },
    { ...manifest, dependencies: [binding, binding] },
    { ...manifest, dependencies: [{ ...binding, root: '.od-resources/../outside' }] },
    { ...manifest, dependencies: [{ ...binding, files: [{ ...binding.files[0], path: '../outside' }] }] },
  ]) await expect(restoreTaskRuntimeArchive(cwd, invalid)).rejects.toThrow();
});
it('cannot turn an unmanaged archive directory into a provider-owned runtime snapshot', async () => {
  const { cwd, binding, manifest } = await fixture();
  await expect(restoreTaskRuntimeArchive(cwd, { ...manifest, dependencies: [{ ...binding, root: '.od-resources/git-forged' }] }))
    .rejects.toMatchObject({ code: 'INVALID_DEPENDENCY_ARCHIVE' });
});
