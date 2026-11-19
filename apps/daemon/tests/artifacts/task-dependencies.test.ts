import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { bindStagedTaskDependency, stageTaskSkillDependency, verifyDependencyBytes } from '../../src/artifacts/task-dependencies.js';
import { buildProjectArchive, readProjectFile, writeProjectFile, deleteProjectFolder, renameProjectFile } from '../../src/projects.js';
import JSZip from 'jszip';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'od-dependency-'));
  roots.push(root);
  const sourceDir = path.join(root, 'source');
  const cwd = path.join(root, 'task');
  await mkdir(path.join(sourceDir, 'assets'), { recursive: true });
  await mkdir(cwd);
  await writeFile(path.join(sourceDir, 'SKILL.md'), '# Skill');
  await writeFile(path.join(sourceDir, 'assets/runtime.js'), 'export const version = 1;');
  return { root, sourceDir, cwd, folderName: 'demo' };
}

it('reuses the staged directory, pins upgrades separately, and survives removal of the installed Skill', async () => {
  const input = await fixture();
  const first = await stageTaskSkillDependency({ ...input, dependencies: [] });
  expect(first.root).toBe('.od-skills/demo');
  const second = await stageTaskSkillDependency({ ...input, dependencies: [first] });
  expect(second).toBe(first);
  await writeFile(path.join(input.sourceDir, 'assets/runtime.js'), 'export const version = 2;');
  const upgraded = await stageTaskSkillDependency({ ...input, dependencies: [first] });
  expect(upgraded.root).not.toBe(first.root);
  await rm(input.sourceDir, { recursive: true });
  const bytes = await readFile(path.join(input.cwd, first.root, 'assets/runtime.js'));
  expect(bytes.toString()).toContain('version = 1');
  verifyDependencyBytes(`${first.root}/assets/runtime.js`, bytes, [first]);
});

it('rejects modified bytes, links and roots outside the staging directory', async () => {
  const input = await fixture();
  const first = await stageTaskSkillDependency({ ...input, dependencies: [] });
  expect(() => verifyDependencyBytes(`${first.root}/assets/runtime.js`, Buffer.from('modified'), [first])).toThrow('modified');
  await expect(bindStagedTaskDependency(input.cwd, '../source')).rejects.toThrow('path');
  await symlink(path.join(input.root, 'source'), path.join(input.cwd, '.od-skills', 'linked'));
  await expect(bindStagedTaskDependency(input.cwd, '.od-skills/linked')).rejects.toThrow('real directories');
});

it('continues supporting linked installed Skill resources while staging regular task-owned files', async () => {
  const input = await fixture();
  const shared = path.join(input.root, 'shared.js');
  await writeFile(shared, 'shared resource');
  await symlink(shared, path.join(input.sourceDir, 'assets/shared.js'));
  const binding = await stageTaskSkillDependency({ ...input, dependencies: [] });
  expect(await readFile(path.join(input.cwd, binding.root, 'assets/shared.js'), 'utf8')).toBe('shared resource');
  await rm(shared);
  verifyDependencyBytes(`${binding.root}/assets/shared.js`, await readFile(path.join(input.cwd, binding.root, 'assets/shared.js')), [binding]);
});

it('reads pinned resources in imported folders and rejects all file mutations', async () => {
  const input = await fixture();
  const binding = await stageTaskSkillDependency({ ...input, dependencies: [] });
  const metadata = { baseDir: input.cwd, runtimeDependencies: [binding] };
  const name = `${binding.root}/assets/runtime.js`;
  const read = await readProjectFile(input.root, 'task', name, metadata);
  expect(read.buffer.toString()).toContain('version = 1');
  await expect(writeProjectFile(input.root, 'task', name, 'modified', {}, metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_READ_ONLY' });
  await expect(deleteProjectFolder(input.root, 'task', '.od-skills', metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_READ_ONLY' });
  await expect(renameProjectFile(input.root, 'task', name, 'new.js', metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_READ_ONLY' });
  await symlink(path.join(input.cwd, binding.root), path.join(input.cwd, 'resource-alias'));
  await expect(writeProjectFile(input.root, 'task', 'resource-alias/assets/runtime.js', 'modified', {}, metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_READ_ONLY' });
  await writeFile(path.join(input.cwd, name), 'modified externally');
  await expect(readProjectFile(input.root, 'task', name, metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  await expect(readProjectFile(input.root, 'task', 'resource-alias/assets/runtime.js', metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
});

it('exports referenced snapshots alongside source without copying them into business folders', async () => {
  const input = await fixture();
  const binding = await stageTaskSkillDependency({ ...input, dependencies: [] });
  const metadata = { baseDir: input.cwd, runtimeDependencies: [binding] };
  await mkdir(path.join(input.cwd, 'app'));
  await writeFile(path.join(input.cwd, 'app/index.html'), `<script type="module" src="../${binding.root}/assets/runtime.js"></script>`);
  const { buffer } = await buildProjectArchive(input.root, 'task', 'app', metadata);
  const zip = await JSZip.loadAsync(buffer);
  expect(await zip.file(`${binding.root}/assets/runtime.js`)?.async('string')).toContain('version = 1');
  expect(await zip.file('app/index.html')?.async('string')).toContain(`../${binding.root}/assets/runtime.js`);
  await expect(readFile(path.join(input.cwd, 'app/assets/runtime.js'))).rejects.toMatchObject({ code: 'ENOENT' });
});
