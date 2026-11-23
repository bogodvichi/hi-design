import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import { prepareProjectGitWorktree, resolveDefaultGitCacheDir } from '../src/git-workspace.js';
import {
  deleteProjectFile,
  deleteProjectFolder,
  renameProjectFile,
  resolveProjectDir,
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

async function lastCommitSubject(cwd: string): Promise<string> {
  return git(['log', '-1', '--pretty=%s'], cwd);
}

async function lastCommitPaths(cwd: string): Promise<string[]> {
  const stdout = await git(['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], cwd);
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
  it('auto-commits deliverable writes, renames, and deletions to the task branch', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/auto-commit');

    const projectId = 'git-auto-commit-task';
    const metadata = branchMetadata('feature/auto-commit', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;
    const cacheDir = resolveDefaultGitCacheDir(metadata, dataDir)!;

    await writeProjectFile(
      projectsRoot,
      projectId,
      'index.html',
      '<!doctype html><p>deliverable</p>',
      {},
      metadata,
    );
    expect(await currentBranch(worktreeRoot)).toBe(`hidesign/${projectId}`);
    expect(await lastCommitSubject(worktreeRoot)).toBe('update index.html');
    expect(await gitStatus(worktreeRoot)).toBe('');
    expect(await lastCommitPaths(worktreeRoot)).toEqual([
      `.hidesign/${projectId}/index.html`,
    ]);

    const taskBranchHead = await git(['rev-parse', 'HEAD'], worktreeRoot);
    const cachedTaskBranch = await git(
      ['rev-parse', `refs/heads/hidesign/${projectId}`],
      cacheDir,
    );
    expect(cachedTaskBranch).toBe(taskBranchHead);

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
    expect(await lastCommitSubject(worktreeRoot)).toBe('rename nested/first.txt to nested/second.txt');

    await deleteProjectFile(projectsRoot, projectId, 'nested/second.txt', metadata);
    expect(await gitStatus(worktreeRoot)).toBe('');
    expect(await lastCommitSubject(worktreeRoot)).toBe('delete nested/second.txt');

    await writeProjectFile(
      projectsRoot,
      projectId,
      'folders/removed/file.txt',
      'delete whole folder\n',
      {},
      metadata,
    );
    await deleteProjectFolder(projectsRoot, projectId, 'folders/removed', metadata);
    expect(await gitStatus(worktreeRoot)).toBe('');
    expect(await lastCommitSubject(worktreeRoot)).toBe('delete folder folders/removed');
  });

  it('does not git-initialize projects without selected branches', async () => {
    const projectsRoot = await makeDataRoot();
    await writeProjectFile(projectsRoot, 'plain-task', 'index.html', '<p>plain</p>');
    await expect(stat(path.join(projectsRoot, 'plain-task', '.git'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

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
