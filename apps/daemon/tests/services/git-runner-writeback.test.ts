import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import {
  reconcileGitRunnerWriteback,
  type GitRunnerWritebackResult,
} from '../../src/services/git-runner-writeback.js';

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
  reconcile: (force?: boolean) => Promise<GitRunnerWritebackResult>;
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
    reconcile: (force = false) => reconcileGitRunnerWriteback({
      runnerRoot,
      taskRoot,
      dataDir,
      projectId,
      force,
    }),
  };
}

describe('git runner writeback', () => {
  it('copies agent edits and new files from the runner into the task directory', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await writeFile(path.join(runnerRoot, 'src', 'new.js'), 'export const added = true;\n', 'utf8');

    const result = await reconcile();

    expect(result.written).toEqual(['src/app.js', 'src/new.js']);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 2;\n');
    expect(await read(path.join(taskRoot, 'src', 'new.js'))).toBe('export const added = true;\n');
  });

  it('never deletes a task file because the runner removed it', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await rm(path.join(runnerRoot, 'src', 'app.js'));

    const result = await reconcile();

    expect(result.written).toEqual([]);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 2;\n');
  });

  it('keeps a task deletion until the runner changes the file again', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await rm(path.join(taskRoot, 'src', 'app.js'));

    const afterDeletion = await reconcile();
    expect(afterDeletion.written).toEqual([]);
    expect(await exists(path.join(taskRoot, 'src', 'app.js'))).toBe(false);

    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 3;\n', 'utf8');
    const afterEdit = await reconcile();
    expect(afterEdit.written).toEqual(['src/app.js']);
    expect(await read(path.join(taskRoot, 'src', 'app.js'))).toBe('export const version = 3;\n');
  });

  it('keeps a task deletion even when a forced run re-reads the runner', async () => {
    const { runnerRoot, taskRoot, reconcile } = await createFixture();
    await writeFile(path.join(runnerRoot, 'src', 'app.js'), 'export const version = 2;\n', 'utf8');
    await reconcile();
    await rm(path.join(taskRoot, 'src', 'app.js'));

    const result = await reconcile(true);

    expect(result.written).toEqual([]);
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

    const result = await reconcile();

    expect(result.written).toEqual([]);
    expect(result.conflicted).toEqual(['src/app.js']);
    expect(await read(path.join(taskRoot, 'src', 'app.js')))
      .toBe('export const version = 2; // task edit\n');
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
    for (const relativePath of Object.keys(runnerFiles)) {
      expect(await exists(path.join(taskRoot, ...relativePath.split('/'))), relativePath).toBe(false);
    }
  });

  it('refreshes compiled deliverables the task directory already owns', async () => {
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

    expect(result.written).toEqual(['preview-dist/assets/app.js', 'preview-dist/index.html']);
    expect(await read(path.join(taskRoot, 'preview-dist', 'index.html'))).toBe('<h1>new</h1>\n');
    expect(await read(path.join(taskRoot, 'preview-dist', 'assets', 'app.js')))
      .toBe('console.log("new");\n');
    // A build the task directory never held is not imported wholesale.
    expect(await exists(path.join(taskRoot, 'preview-dist', 'only-runner.html'))).toBe(false);
  });
});
