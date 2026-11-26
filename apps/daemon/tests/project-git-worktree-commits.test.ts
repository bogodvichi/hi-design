import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  createProjectGitCommit,
  prepareProjectGitWorktree,
  PROJECT_GIT_TASK_BRANCH_PREFIX,
  pushProjectGitTaskBranch,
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
  it('auto-stages deliverable writes, renames, and deletions on the task branch', async () => {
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
    expect(await currentBranch(worktreeRoot)).toBe(`${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`);
    expect(await gitStatus(worktreeRoot)).toBe(`A  .hidesign/${projectId}/index.html`);
    expect(await stagedPaths(worktreeRoot)).toEqual([
      `.hidesign/${projectId}/index.html`,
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
    expect(await stagedPaths(worktreeRoot)).toContain(`.hidesign/${projectId}/nested/second.txt`);
    expect(await gitStatus(worktreeRoot)).not.toBe('');

    await deleteProjectFile(projectsRoot, projectId, 'nested/second.txt', metadata);
    expect(await stagedPaths(worktreeRoot)).toEqual([`.hidesign/${projectId}/index.html`]);

    await writeProjectFile(
      projectsRoot,
      projectId,
      'folders/removed/file.txt',
      'delete whole folder\n',
      {},
      metadata,
    );
    await deleteProjectFolder(projectsRoot, projectId, 'folders/removed', metadata);
    expect(await stagedPaths(worktreeRoot)).toEqual([`.hidesign/${projectId}/index.html`]);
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

    expect(await currentBranch(worktreeRoot)).toBe(`${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`);
    expect(await gitStatus(worktreeRoot))
      .toBe(`A  .hidesign/${projectId}/assets/shell-created.svg`);
    expect(await stagedPaths(worktreeRoot)).toEqual([
      `.hidesign/${projectId}/assets/shell-created.svg`,
    ]);
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot)).toBe(initialHead);
  }, 120_000);

  it('does not git-initialize projects without selected branches', async () => {
    const projectsRoot = await makeDataRoot();
    await writeProjectFile(projectsRoot, 'plain-task', 'index.html', '<p>plain</p>');
    await expect(stat(path.join(projectsRoot, 'plain-task', '.git'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('pushes only the committed task branch without changing the workspace', async () => {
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
      metadata: {
        ...metadata,
        defaultGitBranch: {
          ...metadata.defaultGitBranch!,
          worktreeState: 'active',
        },
      },
      projectsRoot,
      message: 'add task output',
    });
    const statusBeforePush = await gitStatus(prepared!.worktreeRoot);

    const pushed = await pushProjectGitTaskBranch({
      projectId,
      metadata: {
        ...metadata,
        defaultGitBranch: {
          ...metadata.defaultGitBranch!,
          worktreeState: 'active',
        },
      },
      projectsRoot,
    });

    expect(pushed).toMatchObject({
      projectId,
      branch: `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`,
      selectedBranch: 'feature/push',
      commit: committed.commit,
      pushed: true,
    });
    expect(await gitStatus(prepared!.worktreeRoot)).toBe(statusBeforePush);
    expect(await git([
      '--git-dir',
      remoteDir,
      'rev-parse',
      `refs/heads/${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`,
    ], root)).toBe(committed.commit);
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
