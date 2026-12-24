import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { allocateTaskCommandLogs } from '../../src/runtimes/task-process-context.js';
import { isAuthorizedRunLoggedScope } from '../../src/routes/developer-tools.js';

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'od-run-logged-scope-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const activeScope = (cwd: string, extra?: { processRoot?: string; runtimeRoot?: string }) => ({
  cwd,
  projectId: 'project',
  conversationId: 'conversation',
  actorIdentity: null,
  ...extra,
  isActive: () => true,
});

it('accepts daemon-allocated logging for imported-folder tasks without external platform state', async () => {
  const cwd = await fixture();
  const processRoot = await fixture();
  await writeFile(path.join(cwd, 'index.html'), '<main>imported</main>');
  const scope = await allocateTaskCommandLogs(cwd, 'run-1', undefined, processRoot);
  expect(scope.processRoot).toBe(await realpath(processRoot));
  await expect(isAuthorizedRunLoggedScope(scope, activeScope(cwd, { processRoot }))).resolves.toBe(true);
});

it('accepts legacy managed tasks that own their process storage', async () => {
  const cwd = await fixture();
  const scope = await allocateTaskCommandLogs(cwd, 'run-1');
  await expect(isAuthorizedRunLoggedScope(scope, activeScope(cwd))).resolves.toBe(true);
});

it('accepts Git-runtime logging when storage belongs to the outer task root', async () => {
  const taskRoot = await fixture();
  const cwd = path.join(taskRoot, '.worktree');
  const runtimeRoot = await fixture();
  await mkdir(cwd, { recursive: true });
  const scope = await allocateTaskCommandLogs(cwd, 'run-1', runtimeRoot);
  await expect(isAuthorizedRunLoggedScope(scope, activeScope(cwd, { runtimeRoot }))).resolves.toBe(true);
});

it('rejects a forged internal storage root', async () => {
  const cwd = await fixture();
  const processRoot = await fixture();
  const forgedRoot = await fixture();
  const scope = await allocateTaskCommandLogs(cwd, 'run-1', undefined, processRoot);
  await expect(isAuthorizedRunLoggedScope(
    { ...scope, processRoot: forgedRoot },
    activeScope(cwd, { processRoot }),
  )).resolves.toBe(false);
});

it('rejects scopes after the task Run ends', async () => {
  const cwd = await fixture();
  const scope = await allocateTaskCommandLogs(cwd, 'run-1');
  await expect(isAuthorizedRunLoggedScope(scope, {
    ...activeScope(cwd),
    isActive: () => false,
  })).resolves.toBe(false);
});
