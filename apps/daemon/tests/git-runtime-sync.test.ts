import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { createGitRuntimeSync } from '../src/git-runtime-sync.js';

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];
const syncs: ReturnType<typeof createGitRuntimeSync>[] = [];

afterEach(async () => {
  await Promise.all(syncs.splice(0).map(sync => sync.shutdown()));
  // A fixture `git commit` can leave a short-lived background maintenance
  // child holding the seed repo on Windows, so a single-shot `rm` reports
  // EBUSY while that handle drains.
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  })));
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], { cwd, windowsHide: true });
  return stdout.trim();
}

async function exists(target: string): Promise<boolean> {
  return Boolean(await stat(target).catch(() => null));
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('timed out waiting for runtime sync');
}

function makeSync(): ReturnType<typeof createGitRuntimeSync> {
  const sync = createGitRuntimeSync();
  syncs.push(sync);
  return sync;
}

describe('git runtime sync', () => {
  it('mirrors task files into the runner and keeps later changes in sync', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-task-');
    const runtimeRoot = await tempRoot('od-git-sync-runner-');
    await mkdir(path.join(taskRoot, 'src'), { recursive: true });
    await mkdir(path.join(taskRoot, '.github', 'workflows'), { recursive: true });
    await mkdir(path.join(taskRoot, 'dist'), { recursive: true });
    await mkdir(path.join(taskRoot, '.od-process'), { recursive: true });
    await mkdir(path.join(taskRoot, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(taskRoot, 'src', 'a.txt'), 'a\n', 'utf8');
    await writeFile(path.join(taskRoot, '.github', 'workflows', 'ci.yml'), 'ci\n', 'utf8');
    await writeFile(path.join(taskRoot, 'dist', 'old.txt'), 'old\n', 'utf8');
    await writeFile(path.join(taskRoot, '.od-process', 'state.json'), '{}\n', 'utf8');
    await writeFile(path.join(taskRoot, '.od-compiled-artifacts.json'), '{}\n', 'utf8');
    await writeFile(path.join(taskRoot, '.od-compiled-artifacts.json.build.tmp'), '{}\n', 'utf8');
    await writeFile(path.join(taskRoot, 'node_modules', 'pkg', 'index.js'), 'module\n', 'utf8');

    const sync = makeSync();
    await sync.ensure(taskRoot, runtimeRoot);

    expect(await readFile(path.join(runtimeRoot, 'src', 'a.txt'), 'utf8')).toBe('a\n');
    expect(await readFile(path.join(runtimeRoot, '.github', 'workflows', 'ci.yml'), 'utf8')).toBe('ci\n');
    expect(await exists(path.join(runtimeRoot, 'dist'))).toBe(false);
    expect(await exists(path.join(runtimeRoot, '.od-process'))).toBe(false);
    expect(await exists(path.join(runtimeRoot, '.od-compiled-artifacts.json'))).toBe(false);
    expect(await exists(path.join(runtimeRoot, '.od-compiled-artifacts.json.build.tmp'))).toBe(false);
    expect(await exists(path.join(runtimeRoot, 'node_modules'))).toBe(false);

    await writeFile(path.join(taskRoot, 'src', 'b.txt'), 'b\n', 'utf8');
    await writeFile(path.join(taskRoot, 'src', 'a.txt'), 'a2\n', 'utf8');
    await waitFor(async () => await readFile(path.join(runtimeRoot, 'src', 'b.txt'), 'utf8').catch(() => '') === 'b\n'
      && await readFile(path.join(runtimeRoot, 'src', 'a.txt'), 'utf8').catch(() => '') === 'a2\n');

    await rm(path.join(taskRoot, 'src', 'a.txt'));
    await waitFor(async () => !await exists(path.join(runtimeRoot, 'src', 'a.txt')));
  });

  it('mirrors tracked deletions but keeps sparse-checkout absences', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-sparse-task-');
    const runtimeRoot = await tempRoot('od-git-sync-sparse-runner-');
    await git(['init', '-b', 'main'], taskRoot);
    await git(['config', 'user.name', 'Test User'], taskRoot);
    await git(['config', 'user.email', 'test@example.com'], taskRoot);
    await writeFile(path.join(taskRoot, 'tracked.txt'), 'tracked\n', 'utf8');
    await writeFile(path.join(taskRoot, 'sparse.txt'), 'sparse\n', 'utf8');
    await git(['add', '.'], taskRoot);
    await git(['commit', '-m', 'initial'], taskRoot);
    await git(['sparse-checkout', 'init', '--no-cone'], taskRoot);
    await git(['sparse-checkout', 'set', '/tracked.txt'], taskRoot);
    expect(await exists(path.join(taskRoot, 'sparse.txt'))).toBe(false);

    await rm(path.join(taskRoot, 'tracked.txt'));
    await writeFile(path.join(runtimeRoot, 'tracked.txt'), 'tracked\n', 'utf8');
    await writeFile(path.join(runtimeRoot, 'sparse.txt'), 'sparse\n', 'utf8');

    const sync = makeSync();
    await sync.ensure(taskRoot, runtimeRoot);

    expect(await exists(path.join(runtimeRoot, 'tracked.txt'))).toBe(false);
    expect(await readFile(path.join(runtimeRoot, 'sparse.txt'), 'utf8')).toBe('sparse\n');
  });

  it('mirrors directory deletions without removing sparse-checkout base files', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-sparse-dir-task-');
    const runtimeRoot = await tempRoot('od-git-sync-sparse-dir-runner-');
    await git(['init', '-b', 'main'], taskRoot);
    await git(['config', 'user.name', 'Test User'], taskRoot);
    await git(['config', 'user.email', 'test@example.com'], taskRoot);
    await mkdir(path.join(taskRoot, 'feature'), { recursive: true });
    await writeFile(path.join(taskRoot, 'feature', 'base.txt'), 'base\n', 'utf8');
    await writeFile(path.join(taskRoot, 'feature', 'task.txt'), 'task\n', 'utf8');
    await git(['add', '.'], taskRoot);
    await git(['commit', '-m', 'initial'], taskRoot);
    await git(['sparse-checkout', 'init', '--no-cone'], taskRoot);
    await git(['sparse-checkout', 'set', '/feature/task.txt'], taskRoot);
    expect(await exists(path.join(taskRoot, 'feature', 'base.txt'))).toBe(false);

    await mkdir(path.join(runtimeRoot, 'feature'), { recursive: true });
    await writeFile(path.join(runtimeRoot, 'feature', 'base.txt'), 'base\n', 'utf8');
    await writeFile(path.join(runtimeRoot, 'feature', 'task.txt'), 'task\n', 'utf8');

    const sync = makeSync();
    await sync.ensure(taskRoot, runtimeRoot);
    await rm(path.join(taskRoot, 'feature'), { recursive: true, force: true });
    await waitFor(async () => !await exists(path.join(runtimeRoot, 'feature', 'task.txt')));
    await new Promise(resolve => setTimeout(resolve, 500));

    expect(await readFile(path.join(runtimeRoot, 'feature', 'base.txt'), 'utf8')).toBe('base\n');
  });

  it('stops mirroring after release and resyncs on the next ensure', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-release-task-');
    const runtimeRoot = await tempRoot('od-git-sync-release-runner-');
    await writeFile(path.join(taskRoot, 'first.txt'), 'first\n', 'utf8');
    const sync = makeSync();
    await sync.ensure(taskRoot, runtimeRoot);
    expect(await readFile(path.join(runtimeRoot, 'first.txt'), 'utf8')).toBe('first\n');

    await sync.release(runtimeRoot);
    await writeFile(path.join(taskRoot, 'late.txt'), 'late\n', 'utf8');
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(await exists(path.join(runtimeRoot, 'late.txt'))).toBe(false);

    await sync.ensure(taskRoot, runtimeRoot);
    expect(await readFile(path.join(runtimeRoot, 'late.txt'), 'utf8')).toBe('late\n');
  });

  it('removes an untracked mirror that disappeared while suspended', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-suspended-task-');
    const runtimeRoot = await tempRoot('od-git-sync-suspended-runner-');
    const taskFile = path.join(taskRoot, 'untracked.txt');
    const runnerFile = path.join(runtimeRoot, 'untracked.txt');
    await writeFile(taskFile, 'task-owned\n', 'utf8');

    const sync = makeSync();
    await sync.ensure(taskRoot, runtimeRoot);
    expect(await readFile(runnerFile, 'utf8')).toBe('task-owned\n');

    await sync.suspend(runtimeRoot);
    await rm(taskFile);
    await sync.resume(runtimeRoot);

    expect(await exists(runnerFile)).toBe(false);
  });

  it('does not miss a task change made while a suspended mirror catches up', { timeout: 60_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-resume-window-task-');
    const runtimeRoot = await tempRoot('od-git-sync-resume-window-runner-');
    const bulkRoot = path.join(taskRoot, 'bulk');
    const markerFile = path.join(runtimeRoot, 'bulk', '0000.txt');
    await mkdir(bulkRoot, { recursive: true });
    for (let index = 0; index < 2_000; index += 1) {
      await writeFile(
        path.join(bulkRoot, `${String(index).padStart(4, '0')}.txt`),
        `${index}\n`.repeat(512),
        'utf8',
      );
    }

    const sync = makeSync();
    await sync.ensure(taskRoot, runtimeRoot);
    await sync.suspend(runtimeRoot);
    await rm(markerFile);

    const resuming = sync.resume(runtimeRoot);
    // The marker proves the catch-up traversal already read the task root, so
    // a new root file cannot be discovered by that traversal itself.
    await waitFor(async () => await exists(markerFile));
    await writeFile(path.join(taskRoot, 'late.txt'), 'late\n', 'utf8');
    await resuming;

    await waitFor(async () => (
      await readFile(path.join(runtimeRoot, 'late.txt'), 'utf8').catch(() => '') === 'late\n'
    ));
  });

  it('does not miss a task change made while the initial mirror catches up', { timeout: 60_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-ensure-window-task-');
    const runtimeRoot = await tempRoot('od-git-sync-ensure-window-runner-');
    const bulkRoot = path.join(taskRoot, 'bulk');
    const markerFile = path.join(runtimeRoot, 'bulk', '0000.txt');
    await mkdir(bulkRoot, { recursive: true });
    for (let index = 0; index < 2_000; index += 1) {
      await writeFile(
        path.join(bulkRoot, `${String(index).padStart(4, '0')}.txt`),
        `${index}\n`.repeat(512),
        'utf8',
      );
    }

    const sync = makeSync();
    const ensuring = sync.ensure(taskRoot, runtimeRoot);
    // The marker proves the catch-up traversal already read the task root, so
    // a new root file cannot be discovered by that traversal itself.
    await waitFor(async () => await exists(markerFile));
    await writeFile(path.join(taskRoot, 'late.txt'), 'late\n', 'utf8');
    await ensuring;

    await waitFor(async () => (
      await readFile(path.join(runtimeRoot, 'late.txt'), 'utf8').catch(() => '') === 'late\n'
    ));
  });

  it('resumes a suspended mirror when ensure is called again', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-reensure-task-');
    const runtimeRoot = await tempRoot('od-git-sync-reensure-runner-');
    await writeFile(path.join(taskRoot, 'first.txt'), 'first\n', 'utf8');
    const sync = makeSync();
    await sync.ensure(taskRoot, runtimeRoot);

    await sync.suspend(runtimeRoot);
    await writeFile(path.join(taskRoot, 'missed.txt'), 'missed\n', 'utf8');
    await sync.ensure(taskRoot, runtimeRoot);

    expect(await readFile(path.join(runtimeRoot, 'missed.txt'), 'utf8')).toBe('missed\n');
    await writeFile(path.join(taskRoot, 'later.txt'), 'later\n', 'utf8');
    await waitFor(async () => (
      await readFile(path.join(runtimeRoot, 'later.txt'), 'utf8').catch(() => '') === 'later\n'
    ));
  });

  it('pushes the task directory copy over newer runner bytes', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-task-authority-task-');
    const runtimeRoot = await tempRoot('od-git-sync-task-authority-runner-');
    const runnerRoot = await realpath(runtimeRoot);
    await mkdir(path.join(taskRoot, 'src'), { recursive: true });
    await mkdir(path.join(runnerRoot, 'src'), { recursive: true });
    // A writeback copied the runner bytes into the task directory...
    await writeFile(path.join(taskRoot, 'src', 'a.txt'), 'written back\n', 'utf8');
    await writeFile(path.join(runnerRoot, 'src', 'a.txt'), 'written back\n', 'utf8');
    // ...and the agent edited the runner again before the next reconciliation.
    await writeFile(path.join(runnerRoot, 'src', 'a.txt'), 'newer runner work\n', 'utf8');

    const sync = makeSync();
    await sync.ensure(taskRoot, runnerRoot);
    // The task directory is the authority for the path it owns, so even an
    // unchanged task copy replaces runner bytes written after the writeback.
    expect(await readFile(path.join(runnerRoot, 'src', 'a.txt'), 'utf8')).toBe('written back\n');

    await sync.syncNow(taskRoot, runnerRoot);
    expect(await readFile(path.join(runnerRoot, 'src', 'a.txt'), 'utf8')).toBe('written back\n');
  });

  it('pushes a task edit over newer runner bytes', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-task-edit-task-');
    const runtimeRoot = await tempRoot('od-git-sync-task-edit-runner-');
    const runnerRoot = await realpath(runtimeRoot);
    await mkdir(path.join(taskRoot, 'src'), { recursive: true });
    await mkdir(path.join(runnerRoot, 'src'), { recursive: true });
    // A writeback copied the runner bytes into the task directory...
    await writeFile(path.join(taskRoot, 'src', 'a.txt'), 'written back\n', 'utf8');
    await writeFile(path.join(runnerRoot, 'src', 'a.txt'), 'written back\n', 'utf8');
    // ...the agent edited the runner again...
    await writeFile(path.join(runnerRoot, 'src', 'a.txt'), 'newer runner work\n', 'utf8');

    const sync = makeSync();
    await sync.ensure(taskRoot, runnerRoot);
    // ...and the task directory itself was edited afterwards.
    await writeFile(path.join(taskRoot, 'src', 'a.txt'), 'task edit\n', 'utf8');

    await waitFor(async () => (
      await readFile(path.join(runnerRoot, 'src', 'a.txt'), 'utf8').catch(() => '') === 'task edit\n'
    ));
    expect(await readFile(path.join(taskRoot, 'src', 'a.txt'), 'utf8')).toBe('task edit\n');
  });

  it('mirrors one saved path without waiting for a watcher', { timeout: 30_000 }, async () => {
    const taskRoot = await tempRoot('od-git-sync-path-task-');
    const runtimeRoot = await tempRoot('od-git-sync-path-runner-');
    const runnerRoot = await realpath(runtimeRoot);
    await mkdir(path.join(taskRoot, 'src'), { recursive: true });
    await mkdir(path.join(taskRoot, '.od-process'), { recursive: true });
    await writeFile(path.join(taskRoot, 'src', 'a.txt'), 'saved\n', 'utf8');
    await writeFile(path.join(taskRoot, 'src', 'b.txt'), 'not saved\n', 'utf8');
    await writeFile(path.join(taskRoot, '.od-process', 'state.json'), '{}\n', 'utf8');

    const sync = makeSync();
    await sync.syncPath(taskRoot, runnerRoot, 'src/a.txt');

    expect(await readFile(path.join(runnerRoot, 'src', 'a.txt'), 'utf8')).toBe('saved\n');
    expect(await exists(path.join(runnerRoot, 'src', 'b.txt'))).toBe(false);

    // Process state and a path that leaves the task directory never travel.
    await sync.syncPath(taskRoot, runnerRoot, '.od-process/state.json');
    await sync.syncPath(taskRoot, runnerRoot, '../escape.txt');
    expect(await readdir(runnerRoot)).toEqual(['src']);

    // A saved directory copies that subtree and nothing else.
    await sync.syncPath(taskRoot, runnerRoot, 'src');
    expect(await readFile(path.join(runnerRoot, 'src', 'b.txt'), 'utf8')).toBe('not saved\n');
    expect(await readdir(runnerRoot)).toEqual(['src']);
  });
});
