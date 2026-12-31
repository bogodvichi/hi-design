import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import {
  clearGitRunnerWritebackState,
  GitRunnerWritebackError,
  reconcileGitRunnerWriteback,
  type GitRunnerWritebackResult,
} from '../../src/services/git-runner-writeback.js';
import { GIT_RUNNER_WRITEBACK_DIR_NAME } from '../../src/git-cache-paths.js';

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];
const projectId = 'project-writeback';

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  })));
});

async function temporaryRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryRoots.push(root);
  return root;
}

async function git(args: readonly string[], cwd: string): Promise<void> {
  await execFileAsync('git', [...args], { cwd, windowsHide: true });
}

async function exists(target: string): Promise<boolean> {
  return Boolean(await stat(target).catch(() => null));
}

async function read(target: string): Promise<string | null> {
  return await readFile(target, 'utf8').catch(() => null);
}

interface Fixture {
  dataDir: string;
  runnerRoot: string;
  taskRoot: string;
  reconcile: (
    options?: boolean | { force?: boolean; strict?: boolean },
  ) => Promise<GitRunnerWritebackResult>;
}

async function createFixture(): Promise<Fixture> {
  const root = await temporaryRoot('od-runner-writeback-');
  const dataDir = path.join(root, 'data');
  const runnerRoot = path.join(root, 'runner');
  const taskRoot = path.join(root, 'projects', projectId, '.worktree');
  await mkdir(runnerRoot, { recursive: true });
  await mkdir(taskRoot, { recursive: true });
  await git(['init', '-b', 'main'], runnerRoot);
  await git(['config', 'user.name', 'Test User'], runnerRoot);
  await git(['config', 'user.email', 'test@example.com'], runnerRoot);
  await writeFile(path.join(runnerRoot, '.gitignore'), 'preview-dist/\n', 'utf8');
  await mkdir(path.join(runnerRoot, 'src'), { recursive: true });
  await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 1;\n', 'utf8');
  await git(['add', '.'], runnerRoot);
  await git(['commit', '-m', 'initial'], runnerRoot);
  return {
    dataDir,
    runnerRoot,
    taskRoot,
    reconcile: options => {
      const normalized = typeof options === 'boolean' ? { force: options } : options ?? {};
      return reconcileGitRunnerWriteback({
        runnerRoot,
        taskRoot,
        dataDir,
        projectId,
        ...(normalized.force === undefined ? {} : { force: normalized.force }),
        ...(normalized.strict === undefined ? {} : { strict: normalized.strict }),
      });
    },
  };
}

describe('git runner writeback', () => {
  it('forgets the previous runner history so a rebuilt runner never replays it', async () => {
    const { dataDir, runnerRoot, taskRoot, reconcile } = await createFixture();
    const stateFile = path.join(dataDir, GIT_RUNNER_WRITEBACK_DIR_NAME, `${projectId}.json`);
    await writeFile(path.join(runnerRoot, 'src/app.js'), 'agent edit');
    expect(await reconcile()).toMatchObject({ complete: true, written: ['src/app.js'] });
    expect(await exists(stateFile)).toBe(true);

    // A rebuilt runner is a different checkout: its copy holds other bytes
    // while the task copy still holds the delivered agent edit. Stale
    // history would treat the task copy as unchanged and overwrite it.
    await writeFile(path.join(runnerRoot, 'src/app.js'), 'repository bytes');
    expect(await reconcile()).toMatchObject({ complete: true, written: ['src/app.js'] });
    expect(await read(path.join(taskRoot, 'src/app.js'))).toBe('repository bytes');

    await writeFile(path.join(taskRoot, 'src/app.js'), 'agent edit');
    await clearGitRunnerWritebackState(dataDir, projectId);
    expect(await exists(stateFile)).toBe(false);
    // Without history an existing task copy is the version to keep: the
    // rebuilt runner is behind it, not ahead of it. Nothing is written and
    // nothing blocks; the task -> runner mirror brings the runner back in step.
    expect(await reconcile()).toMatchObject({
      complete: true,
      superseded: ['src/app.js'],
      written: [],
    });
    expect(await read(path.join(taskRoot, 'src/app.js'))).toBe('agent edit');
    expect(await read(path.join(runnerRoot, 'src/app.js'))).toBe('repository bytes');

    // Removing history that is already gone is not an error.
    await expect(clearGitRunnerWritebackState(dataDir, projectId)).resolves.toBeUndefined();
    await expect(clearGitRunnerWritebackState(dataDir, '../escape')).rejects.toThrow('invalid project id');
  });

  it('recovers the untracked legacy preview link only on strict sync and keeps the task resources', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    const resources = path.join(taskRoot, '.od-resources');
    const link = path.join(runnerRoot, '.preview-resource-reference');
    await mkdir(resources);
    await writeFile(path.join(resources, 'style.css'), 'body{}');
    await symlink(resources, link, process.platform === 'win32' ? 'junction' : 'dir');
    await reconcile({ strict: false });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    await writeFile(path.join(runnerRoot, 'src/new.js'), 'new');

    expect(await reconcile()).toMatchObject({ complete: true, written: ['src/new.js'], skipped: [] });
    await expect(lstat(link)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await read(path.join(resources, 'style.css'))).toBe('body{}');
    expect((await reconcile()).complete).toBe(true);
  });

  it('keeps the task copy after repairing a legacy preview link when both sides moved', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    const link = path.join(runnerRoot, '.preview-resource-reference');
    const resources = path.join(taskRoot, '.od-resources');
    await mkdir(resources);
    await writeFile(path.join(runnerRoot, 'src/app.js'), 'initial');
    await reconcile();
    await writeFile(path.join(taskRoot, 'src/app.js'), 'local');
    await writeFile(path.join(runnerRoot, 'src/app.js'), 'runner');
    await symlink(resources, link, process.platform === 'win32' ? 'junction' : 'dir');

    expect(await reconcile()).toMatchObject({
      complete: true,
      superseded: ['src/app.js'],
      skipped: [],
    });
    await expect(lstat(link)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await read(path.join(taskRoot, 'src/app.js'))).toBe('local');
    expect(await read(path.join(runnerRoot, 'src/app.js'))).toBe('runner');
  });

  it('keeps a preview link to another task and a Git-tracked path replaced with a link', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    const name = '.preview-resource-reference';
    const link = path.join(runnerRoot, name);
    const other = path.join(path.dirname(taskRoot), 'other', '.od-resources');
    const resources = path.join(taskRoot, '.od-resources');
    const kind = process.platform === 'win32' ? 'junction' : 'dir';
    await mkdir(other, { recursive: true });
    await mkdir(resources);
    await symlink(other, link, kind);
    await expect(reconcile()).rejects.toMatchObject({ result: { skipped: [name] } });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    await rm(link);
    await writeFile(link, 'tracked');
    await git(['add', name], runnerRoot);
    await git(['commit', '-m', 'tracked file'], runnerRoot);
    await git(['rm', name], runnerRoot);
    await symlink(resources, link, kind);
    await expect(reconcile()).rejects.toMatchObject({ result: { skipped: [name] } });
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
  });

  it('copies agent edits and new files from the runner into the task directory', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await writeFile(path.join(runnerRoot, 'src', 'new.js'), 'export const added = true;\n', 'utf8');

    const result = await reconcile();

    expect(result.written).toEqual(['src/app.js', 'src/new.js']);
    expect(result.complete).toBe(true);
    expect(result.failed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 2;\n');
    expect(await read(path.join(taskRoot, 'src', 'new.js'))).toBe('export const added = true;\n');
  });

  it('keeps a task file when the runner removed it without blocking Git operations', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await rm(path.join(runnerRoot, 'src', 'app.js'));

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.skipped).toEqual(['src/app.js']);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 2;\n');

    // A missing runner path is routine for a sparse task worktree and must
    // not gate a Git mutation.
    await expect(reconcile()).resolves.toMatchObject({
      complete: true,
      skipped: ['src/app.js'],
    });
  });

  it('keeps a task deletion until the runner changes the file again', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await rm(path.join(taskRoot, 'src', 'app.js'));

    const afterDeletion = await reconcile({ strict: false });
    expect(afterDeletion.written).toEqual([]);
    expect(afterDeletion.complete).toBe(true);
    expect(afterDeletion.conflicted).toEqual([]);
    expect(afterDeletion.superseded).toEqual(['src/app.js']);
    expect(await exists(path.join(taskRoot, 'src', 'app.js'))).toBe(false);

    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 3;\n', 'utf8');
    const afterEdit = await reconcile();
    expect(afterEdit.written).toEqual(['src/app.js']);
    expect(afterEdit.complete).toBe(true);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 3;\n');
  });

  it('keeps a task deletion when a forced run re-reads the runner', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await rm(path.join(taskRoot, 'src', 'app.js'));

    const result = await reconcile({ force: true, strict: false });

    expect(result.written).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.conflicted).toEqual([]);
    expect(result.superseded).toEqual(['src/app.js']);
    expect(await exists(path.join(taskRoot, 'src', 'app.js'))).toBe(false);
  });

  it('leaves a task copy alone when it already holds the runner bytes', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await mkdir(path.join(taskRoot, 'src'), { recursive: true });
    await writeFile(path.join(taskRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');

    const result = await reconcile();

    expect(result.written).toEqual([]);
    expect(result.unchanged).toBe(1);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 2;\n');
  });

  it('keeps the task copy when both sides changed since the last writeback', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 3;\n', 'utf8');
    await writeFile(path.join(taskRoot, 'src', 'app.js'), 'export const version = 2; // task edit\n', 'utf8');

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.conflicted).toEqual([]);
    expect(result.superseded).toEqual(['src/app.js']);
    expect(result.complete).toBe(true);
    expect(await read(path.join(taskRoot, 'src', 'app.js')))
      .toBe('export const version = 2; // task edit\n');
    expect(await read(path.join(runnerRoot, 'src', 'app.js'))).toBe('export const version = 3;\n');

    // The superseded record is dropped, so the next run sees no history and
    // reaches the same decision without ever blocking.
    expect(await reconcile()).toMatchObject({ complete: true, superseded: ['src/app.js'] });
    expect(await read(path.join(taskRoot, 'src', 'app.js')))
      .toBe('export const version = 2; // task edit\n');
  });

  it('does not report a conflict when only the task copy changed', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await writeFile(path.join(taskRoot, 'src', 'app.js'), 'export const version = 2; // task edit\n', 'utf8');

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.conflicted).toEqual([]);
    expect(result.superseded).toEqual(['src/app.js']);
    expect(result.complete).toBe(true);
    expect(await read(path.join(taskRoot, 'src', 'app.js')))
      .toBe('export const version = 2; // task edit\n');
  });

  it('does not block when the runner is still at an older commit', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    // The runner delivered this edit once, so the path has writeback history.
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    // The task worktree moved on while the runner stayed at its commit.
    await writeFile(path.join(taskRoot, 'src', 'app.js'), 'export const version = 4; // agent edit\n', 'utf8');
    await git(['checkout', '--', 'src/app.js'], runnerRoot);

    const result = await reconcile();

    expect(result.written).toEqual([]);
    expect(result.conflicted).toEqual([]);
    expect(result.superseded).toEqual(['src/app.js']);
    expect(result.complete).toBe(true);
    expect(await read(path.join(taskRoot, 'src', 'app.js')))
      .toBe('export const version = 4; // agent edit\n');
  });

  it('drops writeback history for every runner path a sparse cleanup removed', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    for (const name of ['one.js', 'two.js', 'three.js']) {
      await writeFile(path.join(runnerRoot, 'src', name), `${name}\n`, 'utf8');
    }
    expect(await reconcile()).toMatchObject({ written: ['src/one.js', 'src/three.js', 'src/two.js'] });

    for (const name of ['one.js', 'two.js', 'three.js']) {
      await rm(path.join(runnerRoot, 'src', name));
    }

    const result = await reconcile();

    expect(result.written).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.skipped).toEqual(['src/one.js', 'src/three.js', 'src/two.js']);
    for (const name of ['one.js', 'two.js', 'three.js']) {
      expect(await read(path.join(taskRoot, 'src', name))).toBe(`${name}\n`);
    }
  });

  it('never overwrites an existing task file without writeback history', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await mkdir(path.join(taskRoot, 'src'), { recursive: true });
    await writeFile(path.join(taskRoot, 'src', 'app.js'), 'export const task = true;\n', 'utf8');

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.conflicted).toEqual([]);
    expect(result.superseded).toEqual(['src/app.js']);
    expect(result.complete).toBe(true);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const task = true;\n');
    expect(await read(path.join(runnerRoot, 'src', 'app.js'))).toBe('export const version = 2;\n');
  });

  it('follows a runner revert even after Git no longer reports the path as changed', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    const runnerFile = path.join(runnerRoot, 'src', 'app.js');
    await writeFile(runnerFile, 'export const version = 2;\n', 'utf8');
    await reconcile();
    await writeFile(runnerFile, 'export const version = 1;\n', 'utf8');

    const result = await reconcile();

    expect(result.written).toEqual(['src/app.js']);
    expect(result.complete).toBe(true);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 1;\n');
  });

  it('reports a task path that cannot hold the runner file', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await mkdir(path.join(taskRoot, 'src', 'app.js'), { recursive: true });

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.failed).toEqual(['src/app.js']);
    expect(result.complete).toBe(false);
    expect((await stat(path.join(taskRoot, 'src', 'app.js'))).isDirectory()).toBe(true);
  });

  it('reports a runner candidate that is no longer a regular file without blocking', async () => {
    const { runnerRoot, reconcile } = await createFixture();
    await rm(path.join(runnerRoot, 'src', 'app.js'));
    await mkdir(path.join(runnerRoot, 'src', 'app.js'));

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.skipped).toEqual(['src/app.js']);
    expect(result.complete).toBe(true);
  });

  it('reports a Git status failure instead of returning no candidates', async () => {
    const { runnerRoot, reconcile } = await createFixture();
    await rm(path.join(runnerRoot, '.git'), { recursive: true, force: true });

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.failed).toEqual(['<git-status>']);
    expect(result.complete).toBe(false);

    const error = await reconcile().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(GitRunnerWritebackError);
    expect((error as GitRunnerWritebackError).result.failed).toEqual(['<git-status>']);
  });

  it('reports unreadable writeback state instead of guessing task history', async () => {
    const { dataDir, runnerRoot, taskRoot, reconcile } = await createFixture();
    const stateDirectory = path.join(dataDir, 'git-runner-writeback');
    await mkdir(stateDirectory, { recursive: true });
    await writeFile(path.join(stateDirectory, `${projectId}.json`), '{', 'utf8');
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');

    const result = await reconcile({ strict: false });

    expect(result.written).toEqual([]);
    expect(result.failed).toEqual(['<state>']);
    expect(result.complete).toBe(false);
    expect(await exists(path.join(taskRoot, 'src', 'app.js'))).toBe(false);
  });

  it('reports an unavailable runner or task root', async () => {
    const { dataDir, runnerRoot, taskRoot } = await createFixture();
    const runnerResult = await reconcileGitRunnerWriteback({
      runnerRoot: `${runnerRoot}-missing`,
      taskRoot,
      dataDir,
      projectId,
      strict: false,
    });
    expect(runnerResult.failed).toEqual(['<runner-root>']);
    expect(runnerResult.complete).toBe(false);

    const taskResult = await reconcileGitRunnerWriteback({
      runnerRoot,
      taskRoot: `${taskRoot}-missing`,
      dataDir,
      projectId,
      strict: false,
    });
    expect(taskResult.failed).toEqual(['<task-root>']);
    expect(taskResult.complete).toBe(false);
  });

  it('never writes daemon-owned, dependency, output, or manifest-listed runner paths', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    const runnerFiles: Record<string, string> = {
      '.od-skills/secret.html': '<h1>private</h1>\n',
      'node_modules/pkg/index.js': 'module.exports = 1;\n',
      'preview.config.json': '{}\n',
      '.od-compiled-artifacts.json': '{}\n',
      '.file-versions/snapshot.html': '<h1>snapshot</h1>\n',
      'dist/bundle.js': 'console.log(1);\n',
      'pages/helper.html': '<h1>helper</h1>\n',
    };
    for (const [relativePath, content] of Object.entries(runnerFiles)) {
      const target = path.join(runnerRoot, ...relativePath.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
    }
    await writeFile(
      path.join(taskRoot, '..', '.temp.task.files.json'),
      `${JSON.stringify({ files: [{ path: 'pages/helper.html' }] })}\n`,
      'utf8',
    );

    const result = await reconcile();

    expect(result.written).toEqual([]);
    expect(result.complete).toBe(true);
    for (const relativePath of Object.keys(runnerFiles)) {
      expect(await exists(path.join(taskRoot, ...relativePath.split('/'))), relativePath).toBe(false);
    }
  });

  it('never copies a runner build tree into the task directory', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    const taskFiles: Record<string, string> = {
      'preview-dist/index.html': '<h1>old</h1>\n',
      'preview-dist/assets/app.js': 'console.log("old");\n',
    };
    for (const [relativePath, content] of Object.entries(taskFiles)) {
      const target = path.join(taskRoot, ...relativePath.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
    }
    const runnerFiles: Record<string, string> = {
      'preview-dist/index.html': '<h1>new</h1>\n',
      'preview-dist/assets/app.js': 'console.log("new");\n',
      'preview-dist/only-runner.html': '<h1>runner only</h1>\n',
    };
    for (const [relativePath, content] of Object.entries(runnerFiles)) {
      const target = path.join(runnerRoot, ...relativePath.split('/'));
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
    }

    const result = await reconcile();

    // Compiled deliverables reach the task directory only when a registered
    // build mirrors them, never through a runner reconciliation.
    expect(result.written).toEqual([]);
    expect(result.complete).toBe(true);
    expect(await read(path.join(taskRoot, 'preview-dist', 'index.html'))).toBe('<h1>old</h1>\n');
    expect(await read(path.join(taskRoot, 'preview-dist', 'assets', 'app.js')))
      .toBe('console.log("old");\n');
    expect(await exists(path.join(taskRoot, 'preview-dist', 'only-runner.html'))).toBe(false);
  });
});
