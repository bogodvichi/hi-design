import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  createProjectGitCommit,
  prepareProjectGitWorktree,
  pushProjectGitBranch,
} from '../src/git-workspace.js';
import {
  deleteProjectFile,
  deleteProjectFolder,
  renameProjectFile,
  resolveProjectDir,
  stageProjectGitWorktreeOutput,
  writeProjectFile,
} from '../src/projects.js';

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
  })));
});

function branchMetadata(
  branch: string,
  repositoryUrl: string,
): ProjectMetadata {
  return {
    kind: 'prototype',
    defaultGitBranch: {
      repositoryUrl,
      branch,
    },
  } as unknown as ProjectMetadata;
}

async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
  return stdout.trim();
}

async function gitStatus(cwd: string): Promise<string> {
  return git(['status', '--porcelain'], cwd);
}

async function stagedPaths(cwd: string): Promise<string[]> {
  const stdout = await git(['diff', '--cached', '--name-only'], cwd);
  return stdout ? stdout.split(/\r?\n/) : [];
}

async function makeDataRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-git-commit-'));
  temporaryRoots.push(root);
  return root;
}

async function makeRepository(dir: string, initialBranch = 'main'): Promise<void> {
  await mkdir(dir, { recursive: true });
  await git(['init', '-b', initialBranch], dir);
  await git(['config', 'user.name', 'Test User'], dir);
  await git(['config', 'user.email', 'test@example.com'], dir);
  await writeFile(path.join(dir, 'README.md'), `${initialBranch}\n`, 'utf8');
  await git(['add', 'README.md'], dir);
  await git(['commit', '-m', 'initial'], dir);
}

async function makeBareRemote(root: string): Promise<{ seedDir: string; remoteDir: string }> {
  const seedDir = path.join(root, 'seed');
  const remoteDir = path.join(root, 'remote.git');
  await makeRepository(seedDir);
  await mkdir(remoteDir, { recursive: true });
  await git(['init', '--bare', '-b', 'main', remoteDir], root);
  await git(['remote', 'add', 'origin', remoteDir], seedDir);
  await git(['push', 'origin', 'main:refs/heads/main'], seedDir);
  return { seedDir, remoteDir };
}

async function pushBranch(seedDir: string, branch: string): Promise<void> {
  await git(['checkout', '-B', branch, 'main'], seedDir);
  await writeFile(path.join(seedDir, 'README.md'), `${branch}\n`, 'utf8');
  await git(['add', 'README.md'], seedDir);
  await git(['commit', '-m', `branch ${branch}`], seedDir);
  await git(['push', 'origin', `${branch}:refs/heads/${branch}`], seedDir);
}

async function currentBranch(dir: string): Promise<string> {
  return git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
}

describe('project file persistence and git worktrees', () => {
  it('auto-stages deliverable writes, renames, and deletions in the task worktree', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/auto-stage');

    const projectId = 'git-auto-stage-task';
    const metadata = branchMetadata('feature/auto-stage', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;
    const initialHead = await git(['rev-parse', 'HEAD'], worktreeRoot);

    await writeProjectFile(
      projectsRoot,
      projectId,
      'index.html',
      '<!doctype html><p>deliverable</p>',
      {},
      metadata,
    );
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await gitStatus(worktreeRoot)).toBe(`A  index.html`);
    expect(await stagedPaths(worktreeRoot)).toEqual([
      'index.html',
    ]);
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot)).toBe(initialHead);

    await writeProjectFile(
      projectsRoot,
      projectId,
      'nested/first.txt',
      'rename me\n',
      {},
      metadata,
    );
    await renameProjectFile(projectsRoot, projectId, 'nested/first.txt', 'nested/second.txt', metadata);
    expect(
      (await readFile(path.join(prepared!.targetDir, 'nested/second.txt'), 'utf8')).trim(),
    ).toBe('rename me');
    expect(await stagedPaths(worktreeRoot)).toContain('nested/second.txt');
    expect(await gitStatus(worktreeRoot)).not.toBe('');

    await deleteProjectFile(projectsRoot, projectId, 'nested/second.txt', metadata);
    expect(await stagedPaths(worktreeRoot)).toEqual(['index.html']);

    await writeProjectFile(
      projectsRoot,
      projectId,
      'folders/removed/file.txt',
      'delete whole folder\n',
      {},
      metadata,
    );
    await deleteProjectFolder(projectsRoot, projectId, 'folders/removed', metadata);
    expect(await stagedPaths(worktreeRoot)).toEqual(['index.html']);
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot)).toBe(initialHead);
  }, 120_000);

  it('stages deliverables created outside the project file API', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/shell-stage');

    const projectId = 'git-shell-stage-task';
    const metadata = branchMetadata('feature/shell-stage', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;
    const initialHead = await git(['rev-parse', 'HEAD'], worktreeRoot);

    await mkdir(path.join(prepared!.targetDir, 'assets'), { recursive: true });
    await writeFile(
      path.join(prepared!.targetDir, 'assets', 'shell-created.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>',
      'utf8',
    );

    await stageProjectGitWorktreeOutput(projectsRoot, projectId, metadata);

    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await gitStatus(worktreeRoot))
      .toBe(`A  assets/shell-created.svg`);
    expect(await stagedPaths(worktreeRoot)).toEqual([
      'assets/shell-created.svg',
    ]);
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot)).toBe(initialHead);
  }, 120_000);

  it('auto-stages task output when the worktree root holds ignored process storage', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/process-storage');

    const projectId = 'git-process-storage-stage-task';
    const metadata = branchMetadata('feature/process-storage', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;
    const initialHead = await git(['rev-parse', 'HEAD'], worktreeRoot);

    await mkdir(path.join(worktreeRoot, '.od-process', 'run-1'), { recursive: true });
    await writeFile(path.join(worktreeRoot, '.od-process', 'run-1', 'command.json'), '{}\n', 'utf8');
    await writeFile(path.join(worktreeRoot, 'index.html'), '<p>deliverable</p>', 'utf8');
    expect(await git(['check-ignore', '-v', '.od-process/run-1/command.json'], worktreeRoot))
      .toContain('.od-process');

    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await stageProjectGitWorktreeOutput(projectsRoot, projectId, metadata);
    } finally {
      errorSpy.mockRestore();
    }

    expect(await stagedPaths(worktreeRoot)).toEqual(['index.html']);
    expect(await gitStatus(worktreeRoot)).toBe('A  index.html');
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot)).toBe(initialHead);
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('auto-stage failed'),
    );
  }, 120_000);

  it('commits task output when the worktree root holds ignored process storage', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/process-storage-commit');

    const projectId = 'git-process-storage-commit-task';
    const metadata = branchMetadata('feature/process-storage-commit', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;

    await mkdir(path.join(worktreeRoot, '.od-process', 'run-1'), { recursive: true });
    await writeFile(path.join(worktreeRoot, '.od-process', 'run-1', 'command.json'), '{}\n', 'utf8');
    await writeFile(path.join(worktreeRoot, 'index.html'), '<p>deliverable</p>', 'utf8');

    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'commit task output with process storage',
    });

    expect(committed.changedFiles).toBe(1);
    expect(await git(['show', '--name-only', '--format=', 'HEAD'], worktreeRoot))
      .toBe('index.html');
    expect(await git(['ls-tree', '-r', '--name-only', 'HEAD'], worktreeRoot))
      .not.toContain('.od-process');
  }, 120_000);

  it('does not git-initialize projects without selected branches', async () => {
    const projectsRoot = await makeDataRoot();
    await writeProjectFile(projectsRoot, 'plain-task', 'index.html', '<p>plain</p>');
    await expect(stat(path.join(projectsRoot, 'plain-task', '.git'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('commits and pushes legacy metadata without an explicit worktree state', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/push');

    const projectId = 'git-push-task';
    const metadata = branchMetadata('feature/push', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    await writeProjectFile(
      projectsRoot,
      projectId,
      'index.html',
      '<!doctype html><p>push me</p>',
      {},
      metadata,
    );
    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'add task output',
    });
    const statusBeforePush = await gitStatus(prepared!.worktreeRoot);

    const pushed = await pushProjectGitBranch({
      projectId,
      metadata,
      projectsRoot,
    });

    expect(pushed).toMatchObject({
      projectId,
      branch: 'feature/push',
      selectedBranch: 'feature/push',
      commit: committed.commit,
      pushed: true,
    });
    expect(await gitStatus(prepared!.worktreeRoot)).toBe(statusBeforePush);
    expect(await git([
      '--git-dir',
      remoteDir,
      'rev-parse',
      'refs/heads/feature/push',
    ], root)).toBe(committed.commit);
  }, 120_000);

  it('stages workspace changes and refreshes shared caches without pushing', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/cache-refresh');

    const projectId = 'git-cache-refresh-task';
    const branch = 'feature/cache-refresh';
    const metadata = branchMetadata(branch, remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const remoteCommitBefore = await git([
      '--git-dir',
      remoteDir,
      'rev-parse',
      `refs/heads/${branch}`,
    ], root);
    const workspaceFile = path.join(prepared!.targetDir, 'workspace-notes.txt');
    await writeFile(workspaceFile, 'captured from the task workspace\n', 'utf8');

    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'capture workspace notes',
      all: true,
      refreshContext: true,
      dataDir,
    });

    const objectCachePath = await git(
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      prepared!.worktreeRoot,
    );
    expect(await git([
      '--git-dir',
      objectCachePath,
      'rev-parse',
      `refs/heads/${branch}`,
    ], root)).toBe(committed.commit);
    expect(await git(['rev-parse', 'HEAD'], prepared!.contextCheckoutPath))
      .toBe(committed.commit);
    expect((await readFile(
      path.join(prepared!.contextCheckoutPath, 'workspace-notes.txt'),
      'utf8',
    )).trim()).toBe('captured from the task workspace');
    expect(await git([
      '--git-dir',
      remoteDir,
      'rev-parse',
      `refs/heads/${branch}`,
    ], root)).toBe(remoteCommitBefore);
  }, 120_000);

  it('leaves imported user folder commits to the user', async () => {
    const root = await makeDataRoot();
    const importedDir = path.join(root, 'imported-folder');
    await mkdir(importedDir, { recursive: true });
    await git(['init'], importedDir);
    await git(['config', 'user.name', 'Folder Owner'], importedDir);
    await git(['config', 'user.email', 'owner@example.com'], importedDir);

    const metadata = {
      kind: 'prototype',
      baseDir: importedDir,
      importedFrom: 'folder',
    } as unknown as ProjectMetadata;
    await writeProjectFile(root, 'imported-task', 'output.txt', 'new output\n', {}, metadata);

    expect(await gitStatus(importedDir)).toContain('?? output.txt');
  });
});
