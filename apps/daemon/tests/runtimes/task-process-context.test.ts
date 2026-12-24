import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { allocateTaskCommandLogs, prepareTaskProcessDirectory, taskProcessPrompt, taskProcessRelativeRoot, taskProcessRuntimeFact } from '../../src/runtimes/task-process-context.js';
import { createTaskFileActions } from '../../src/services/task-file-actions.js';
import { runTaskCommandWithLogs } from '../../src/services/task-command-logs.js';

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'od-run-process-'));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

it('retains process materials in separate runs without changing existing business files', async () => {
  const cwd = await fixture();
  await writeFile(path.join(cwd, 'pending.json'), '{"business":true}');
  const first = await prepareTaskProcessDirectory(cwd, 'run-1');
  await writeFile(path.join(first, 'pending.json'), '{"process":1}');
  const second = await prepareTaskProcessDirectory(cwd, 'run-2');
  expect(second).not.toBe(first);
  expect(await readFile(path.join(first, 'pending.json'), 'utf8')).toBe('{"process":1}');
  expect(await readFile(path.join(cwd, 'pending.json'), 'utf8')).toBe('{"business":true}');
  expect((await lstat(second)).isDirectory()).toBe(true);
});

it('rejects an existing symlink at either process directory level', async () => {
  for (const level of ['root', 'run']) {
    const cwd = await fixture();
    const outside = await fixture();
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    if (level === 'root') await symlink(outside, path.join(cwd, '.od-process'), linkType);
    else {
      await prepareTaskProcessDirectory(cwd, 'other-run');
      await symlink(outside, path.join(cwd, '.od-process/run-1'), linkType);
    }
    await expect(prepareTaskProcessDirectory(cwd, 'run-1')).rejects.toThrow('real directory');
  }
});

it('keeps complete command logs while returning bounded tails and the child exit code', async () => {
  const cwd = await fixture();
  const scope = await allocateTaskCommandLogs(cwd, 'run-1');
  const another = await allocateTaskCommandLogs(cwd, 'run-1');
  await writeFile(path.join(cwd, 'stdout.log'), 'deliverable');
  const result = await runTaskCommandWithLogs({
    command: 'node', cwd, scope,
    args: ['-e', 'process.stdout.write("x".repeat(6000) + process.argv[1]); process.stderr.write("diagnostic"); process.exitCode = 7', '--', '--browser-flag'],
  });
  expect(result.exitCode).toBe(7);
  expect(result.stdout).toMatchObject({ bytes: 6014 });
  expect(result.stdout.tail).toHaveLength(4096);
  expect(result.stdout.tail.endsWith('--browser-flag')).toBe(true);
  expect(await readFile(result.stdout.file, 'utf8')).toBe('x'.repeat(6000) + '--browser-flag');
  expect(await readFile(result.stderr.file, 'utf8')).toBe('diagnostic');
  expect(await readFile(path.join(cwd, 'stdout.log'), 'utf8')).toBe('deliverable');
  expect(another.logDirectory).not.toBe(scope.logDirectory);
  await expect(runTaskCommandWithLogs({ command: 'node', args: ['-v'], cwd, scope })).rejects.toThrow('EEXIST');
});

it('rejects command logging outside the task and runs deletions inside it', async () => {
  const cwd = await fixture();
  const outside = await fixture();
  const scope = await allocateTaskCommandLogs(cwd, 'run-1');
  const obsolete = path.join(cwd, 'obsolete.txt');
  await writeFile(obsolete, 'build output');
  await expect(runTaskCommandWithLogs({ command: 'node', args: ['-v'], cwd: outside, scope }))
    .rejects.toThrow('inside the current task');
  const result = await runTaskCommandWithLogs({
    command: 'node', cwd, scope,
    args: ['-e', "const fs = require('node:fs'); fs.rmSync('obsolete.txt')"],
  });
  expect(result.exitCode).toBe(0);
  await expect(lstat(obsolete)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('allows Git-linked command logging from the task runtime directory', async () => {
  const cwd = await fixture();
  const runtimeRoot = await fixture();
  const outside = await fixture();
  const scope = await allocateTaskCommandLogs(cwd, 'run-1', runtimeRoot);
  expect(scope.runtimeRoot).toBe(runtimeRoot);
  await expect(runTaskCommandWithLogs({ command: 'node', args: ['-v'], cwd: outside, scope }))
    .rejects.toThrow('inside the current task directory or its Git runtime directory');
  const result = await runTaskCommandWithLogs({
    command: 'node', cwd: runtimeRoot, scope,
    args: ['-e', "process.stdout.write('runtime-ok')"],
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.tail).toBe('runtime-ok');
});

it('stores imported-folder process materials under the daemon data root', async () => {
  const cwd = await fixture();
  const dataRoot = await fixture();
  await writeFile(path.join(cwd, 'index.html'), '<main>imported</main>');
  const scope = await allocateTaskCommandLogs(cwd, 'run-1', undefined, dataRoot);
  expect(scope.taskRoot).toBe(await realpath(cwd));
  expect(scope.processRoot).toBe(await realpath(dataRoot));
  expect(scope.logDirectory).toMatch(/^\.od-process\/run-1\/command-[a-zA-Z0-9]+$/);

  const result = await runTaskCommandWithLogs({
    command: 'node', cwd, scope,
    args: ['-e', "process.stdout.write('imported-ok')"],
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.file).toBe(path.join(dataRoot, ...scope.logDirectory.split('/'), 'stdout.log'));
  expect(result.stdout.tail).toBe('imported-ok');
  await expect(lstat(path.join(cwd, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await lstat(path.join(dataRoot, '.od-process', 'run-1'))).isDirectory()).toBe(true);

  const actions = createTaskFileActions();
  const scratchScope = {
    cwd, processRoot: dataRoot, projectId: 'project', conversationId: 'conversation',
    actorIdentity: null, isActive: () => true,
  };
  const scratch = await actions.allocateScratch(scratchScope, 'run-1');
  await writeFile(path.join(scratch.directory, 'profile.txt'), 'scratch');
  await expect(actions.releaseScratch(scratchScope, 'run-1', scratch.id)).resolves.toEqual({ released: true });
  await expect(lstat(path.join(cwd, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(taskProcessRuntimeFact(cwd, 'run-1', dataRoot)).toContain('"absoluteRoot"');
  expect(taskProcessRuntimeFact(cwd, 'run-1', dataRoot)).not.toContain('"relativeRoot"');
});

it('keeps process storage in the task root when the run works inside .worktree', async () => {
  const taskRoot = await fixture();
  const cwd = path.join(taskRoot, '.worktree');
  await mkdir(cwd, { recursive: true });
  const outerRoot = await realpath(taskRoot);

  expect(await prepareTaskProcessDirectory(cwd, 'run-1'))
    .toBe(path.join(outerRoot, '.od-process', 'run-1'));
  const scope = await allocateTaskCommandLogs(cwd, 'run-1');
  expect(scope.taskRoot).toBe(outerRoot);
  expect(scope.logDirectory).toMatch(/^\.od-process\/run-1\/command-[a-zA-Z0-9]+$/);

  const result = await runTaskCommandWithLogs({
    command: 'node', cwd, scope,
    args: ['-e', "process.stdout.write('worktree-ok')"],
  });
  expect(result.exitCode).toBe(0);
  expect(result.stdout.file).toBe(path.join(outerRoot, ...scope.logDirectory.split('/'), 'stdout.log'));
  expect(await readFile(result.stdout.file, 'utf8')).toBe('worktree-ok');
  // The worktree holds business files only; process storage never lands in it.
  await expect(lstat(path.join(cwd, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it.each(['../outside', 'nested/run', '', 'a\\b'])('rejects unsafe run identity %j', id => {
  expect(() => taskProcessRelativeRoot(id)).toThrow('Invalid process run ID');
});

it('keeps the destination directive stable across runs and preserves user-requested deliverables', () => {
  const prompt = taskProcessPrompt();
  expect(prompt).toContain('OD_PROCESS_DIR');
  expect(prompt).toContain('generation-manifest.json');
  expect(prompt).toContain('User-requested JSON, test suites and audit reports remain deliverables');
  expect(prompt).not.toContain('run-1');
  expect(taskProcessRuntimeFact('/task', 'run-1')).toContain('"relativeRoot":".od-process/run-1"');
  expect(taskProcessRuntimeFact('/task', 'run-2')).not.toContain('run-1');
});
