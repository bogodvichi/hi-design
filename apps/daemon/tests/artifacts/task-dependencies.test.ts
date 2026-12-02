import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { bindTaskDependency, bindStagedTaskDependency, copyTaskDependencies, stageTaskSkillDependency, verifyDependencyBytes } from '../../src/artifacts/task-dependencies.js';
import { buildProjectArchive, readProjectFile, writeProjectFile, deleteProjectFolder, renameProjectFile } from '../../src/projects.js';
import JSZip from 'jszip';

const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';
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

it('detects a same-size external edit with restored timestamps and keeps concurrent task copies isolated', async () => {
  const input = await fixture();
  const file = 'assets/runtime.js';
  const source = path.join(input.sourceDir, file);
  const timestamp = 1_700_000_000;
  await writeFile(source, Buffer.alloc(1024 * 1024, 1));
  await utimes(source, timestamp, timestamp);
  const binding = await stageTaskSkillDependency({ ...input, dependencies: [] });
  const otherCwd = path.join(input.root, 'other');
  await mkdir(otherCwd);
  const other = await stageTaskSkillDependency({ ...input, cwd: otherCwd, dependencies: [] });
  const staged = path.join(input.cwd, binding.root, file);
  await promisify(execFile)(process.execPath, ['-e', [
    "const fs = require('node:fs')",
    'fs.writeFileSync(process.argv[1], Buffer.alloc(1024 * 1024, 2))',
    'fs.utimesSync(process.argv[1], Number(process.argv[2]), Number(process.argv[2]))',
  ].join(';'), staged, String(timestamp)]);
  await Promise.all([
    expect(stageTaskSkillDependency({ ...input, dependencies: [binding] })).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' }),
    expect(stageTaskSkillDependency({ ...input, cwd: otherCwd, dependencies: [other] })).resolves.toBe(other),
  ]);

  // Both source and tampered task copy now contain identical new bytes. The old binding is still pinned.
  await writeFile(source, Buffer.alloc(1024 * 1024, 2));
  await utimes(source, timestamp, timestamp);
  const upgrade = await stageTaskSkillDependency({ ...input, dependencies: [binding] });
  expect(upgrade.digest).not.toBe(binding.digest);
  expect(upgrade.root).not.toBe(binding.root);
  expect((await readFile(path.join(input.cwd, upgrade.root, file)))[0]).toBe(2);
});

it('keeps an older alias reserved across a source upgrade when its staged copy is missing', async () => {
  const input = await fixture();
  const first = await stageTaskSkillDependency({ ...input, dependencies: [] });
  await rename(path.join(input.cwd, first.root), path.join(input.root, 'moved'));
  await writeFile(path.join(input.sourceDir, 'assets/runtime.js'), 'export const version = 2;');
  const upgrade = await stageTaskSkillDependency({ ...input, dependencies: [first] });
  expect(upgrade.root).not.toBe(first.root);
  await expect(readFile(path.join(input.cwd, first.root, 'SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('rejects modified bytes, links and roots outside the staging directory', async () => {
  const input = await fixture();
  const first = await stageTaskSkillDependency({ ...input, dependencies: [] });
  expect(() => verifyDependencyBytes(`${first.root}/assets/runtime.js`, Buffer.from('modified'), [first])).toThrow('modified');
  await expect(bindStagedTaskDependency(input.cwd, '../source')).rejects.toThrow('path');
  await symlink(path.join(input.root, 'source'), path.join(input.cwd, '.od-skills', 'linked'), directoryLink);
  await expect(bindStagedTaskDependency(input.cwd, '.od-skills/linked')).rejects.toThrow('real directories');
});

it('continues supporting linked installed Skill resources while staging regular task-owned files', async () => {
  const input = await fixture();
  const sharedDir = path.join(input.root, 'shared');
  await mkdir(sharedDir);
  const shared = path.join(sharedDir, 'shared.js');
  await writeFile(shared, 'shared resource');
  // Windows directory junctions exercise dereferencing without requiring symbolic-link privileges.
  const useJunction = process.platform === 'win32';
  const alias = useJunction ? 'assets/linked' : 'assets/shared.js';
  const file = useJunction ? 'assets/linked/shared.js' : alias;
  await symlink(useJunction ? sharedDir : shared, path.join(input.sourceDir, alias), useJunction ? 'junction' : 'file');
  const binding = await stageTaskSkillDependency({ ...input, dependencies: [] });
  expect(await readFile(path.join(input.cwd, binding.root, file), 'utf8')).toBe('shared resource');
  await rm(shared);
  verifyDependencyBytes(`${binding.root}/${file}`, await readFile(path.join(input.cwd, binding.root, file)), [binding]);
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
  await symlink(path.join(input.cwd, binding.root), path.join(input.cwd, 'resource-alias'), directoryLink);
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

it('exports and duplicates an explicit runtime file set, including computed URLs, without Skill context or business copies', async () => {
  const input = await fixture();
  const root = '.od-resources/components-v1';
  await mkdir(path.join(input.cwd, root, 'fonts'), { recursive: true });
  await writeFile(path.join(input.cwd, root, 'runtime.js'), 'export const version = 1;');
  await writeFile(path.join(input.cwd, root, 'fonts/demo.woff2'), 'font');
  await writeFile(path.join(input.cwd, root, 'knowledge.md'), 'Reading context, not a runtime file');
  const binding = await bindTaskDependency(input.cwd, root, ['fonts/demo.woff2', 'runtime.js']);
  expect(binding.kind).toBe('runtime');
  await expect(readFile(path.join(input.cwd, root, 'SKILL.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(path.join(input.cwd, root, 'knowledge.md'), 'Unrelated reading context changed');
  const metadata = { baseDir: input.cwd, runtimeDependencies: [binding] };
  await mkdir(path.join(input.cwd, 'app'));
  const source = '<script>const url = ["", ".od-resources", "components-v1", "runtime.js"].join("/");</script>';
  await writeFile(path.join(input.cwd, 'app/index.html'), source);
  const { buffer } = await buildProjectArchive(input.root, 'task', 'app', metadata);
  const zip = await JSZip.loadAsync(buffer);
  expect(await zip.file(`${root}/runtime.js`)?.async('string')).toContain('version = 1');
  expect(await zip.file(`${root}/fonts/demo.woff2`)?.async('string')).toBe('font');
  expect(zip.file(`${root}/knowledge.md`)).toBeNull();
  expect(await zip.file('app/index.html')?.async('string')).toBe(source);
  expect(await readProjectFile(input.root, 'task', `${root}/runtime.js`, metadata)).toMatchObject({ buffer: Buffer.from('export const version = 1;') });
  await expect(readProjectFile(input.root, 'task', `${root}/knowledge.md`, metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
  await expect(writeProjectFile(input.root, 'task', `${root}/runtime.js`, 'changed', {}, metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_READ_ONLY' });
  await expect(readFile(path.join(input.cwd, 'app/runtime.js'))).rejects.toMatchObject({ code: 'ENOENT' });
  const target = path.join(input.root, 'duplicate');
  await copyTaskDependencies(input.cwd, target, [binding]);
  expect(await readFile(path.join(target, root, 'fonts/demo.woff2'), 'utf8')).toBe('font');
  await expect(readFile(path.join(target, root, 'knowledge.md'))).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(path.join(input.cwd, root, 'runtime.js'), 'modified outside the API');
  await expect(buildProjectArchive(input.root, 'task', 'app', metadata)).rejects.toMatchObject({ code: 'DEPENDENCY_CHANGED' });
});

it('requires a runtime file declaration and rejects traversal, hidden controls and linked ancestors', async () => {
  const input = await fixture();
  const root = '.od-resources/components';
  await mkdir(path.join(input.cwd, root), { recursive: true });
  await symlink(input.sourceDir, path.join(input.cwd, root, 'linked'), directoryLink);
  for (const files of [undefined, [], ['../SKILL.md'], ['.env'], ['runtime.js', 'runtime.js']]) {
    await expect(bindTaskDependency(input.cwd, root, files)).rejects.toBeInstanceOf(Error);
  }
  await expect(bindTaskDependency(input.cwd, root, ['linked/assets/runtime.js'])).rejects.toMatchObject({ code: 'DEPENDENCY_SYMLINK' });
  await expect(bindTaskDependency(input.cwd, root, ['missing.js'])).rejects.toMatchObject({ code: 'ENOENT' });
});
