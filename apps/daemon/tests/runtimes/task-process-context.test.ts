import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { prepareTaskProcessDirectory, taskProcessPrompt, taskProcessRelativeRoot, taskProcessRuntimeFact } from '../../src/runtimes/task-process-context.js';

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
    if (level === 'root') await symlink(outside, path.join(cwd, '.od-process'), 'dir');
    else {
      await prepareTaskProcessDirectory(cwd, 'other-run');
      await symlink(outside, path.join(cwd, '.od-process/run-1'), 'dir');
    }
    await expect(prepareTaskProcessDirectory(cwd, 'run-1')).rejects.toThrow('real directory');
  }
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
