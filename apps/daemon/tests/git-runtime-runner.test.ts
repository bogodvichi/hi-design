import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  ensureProjectGitRuntimeCheckout,
  fetchSelectedProjectGitBranch,
  prepareProjectGitWorktree,
} from '../src/git-workspace.js';
import { gitContextRunnerPath, gitContextRunnersDir } from '../src/git-cache-paths.js';

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, {
    recursive: true,
    force: true,
  })));
});

function branchMetadata(branch: string, repositoryUrl: string): ProjectMetadata {
  return {
    kind: 'prototype',
    defaultGitBranch: { repositoryUrl, branch },
  } as unknown as ProjectMetadata;
}

async function git(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
  return stdout.trim();
}

async function makeDataRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-git-runtime-runner-'));
  temporaryRoots.push(root);
  return root;
}

async function makeBareRemote(root: string, branch: string): Promise<{
  seedDir: string;
  remoteDir: string;
}> {
  const seedDir = path.join(root, 'seed');
  const remoteDir = path.join(root, 'remote.git');
  await mkdir(seedDir, { recursive: true });
  await git(['init', '-b', branch], seedDir);
  await git(['config', 'user.name', 'Test User'], seedDir);
  await git(['config', 'user.email', 'test@example.com'], seedDir);
  await writeFile(path.join(seedDir, 'README.md'), `${branch}\n`, 'utf8');
  await git(['add', 'README.md'], seedDir);
  await git(['commit', '-m', 'initial'], seedDir);
  await mkdir(remoteDir, { recursive: true });
  await git(['init', '--bare', '-b', branch, remoteDir], root);
  await git(['remote', 'add', 'origin', remoteDir], seedDir);
  await git(['push', 'origin', `${branch}:refs/heads/${branch}`], seedDir);
  return { seedDir, remoteDir };
}

describe('ensureProjectGitRuntimeCheckout', () => {
  it('gives each task on the same branch a private runner and reuses it', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir, 'feature/runner');
    const projectIdA = 'runner-task-a';
    const projectIdB = 'runner-task-b';
    const metadata = branchMetadata('feature/runner', remoteDir);

    const preparedA = await prepareProjectGitWorktree({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    const preparedB = await prepareProjectGitWorktree({
      metadata, projectId: projectIdB, projectsRoot, dataDir,
    });
    const baseline = preparedA!.contextCheckoutPath;
    const baselineHead = await git(['rev-parse', 'HEAD'], baseline);

    const runnerA = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    const runnerAAgain = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    const runnerB = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdB, projectsRoot, dataDir,
    });

    expect(runnerA).toBe(gitContextRunnerPath(dataDir, remoteDir, 'feature/runner', projectIdA));
    expect(runnerAAgain).toBe(runnerA);
    expect(runnerB).toBe(gitContextRunnerPath(dataDir, remoteDir, 'feature/runner', projectIdB));
    expect(runnerA).not.toBe(runnerB);
    expect(path.dirname(runnerA!)).toBe(gitContextRunnersDir(dataDir, remoteDir, 'feature/runner'));
    expect(await git(['config', '--worktree', 'od.projectId'], runnerA!)).toBe(projectIdA);
    expect(await git(['config', '--worktree', 'od.selectedBranch'], runnerA!)).toBe('feature/runner');
    expect(await git(['rev-parse', 'HEAD'], runnerA!))
      .toBe(await git(['rev-parse', 'HEAD'], preparedA!.worktreeRoot));
    expect(await git(['rev-parse', 'HEAD'], runnerB!))
      .toBe(await git(['rev-parse', 'HEAD'], preparedB!.worktreeRoot));
    expect(await readFile(path.join(runnerA!, 'README.md'), 'utf8')).toContain('feature/runner');
    expect(await git(['rev-parse', 'HEAD'], baseline)).toBe(baselineHead);
  });

  it('recreates only the changed task runner when its worktree HEAD advances', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir, 'feature/recreate');
    const projectIdA = 'runner-recreate-a';
    const projectIdB = 'runner-recreate-b';
    const metadata = branchMetadata('feature/recreate', remoteDir);
    const preparedA = await prepareProjectGitWorktree({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    await prepareProjectGitWorktree({
      metadata, projectId: projectIdB, projectsRoot, dataDir,
    });
    const baseline = preparedA!.contextCheckoutPath;
    const baselineHead = await git(['rev-parse', 'HEAD'], baseline);
    const runnerA = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    const runnerB = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdB, projectsRoot, dataDir,
    });
    const runnerBHead = await git(['rev-parse', 'HEAD'], runnerB!);

    await writeFile(path.join(preparedA!.worktreeRoot, 'local.txt'), 'local\n', 'utf8');
    await git(['add', '--sparse', '--', 'local.txt'], preparedA!.worktreeRoot);
    await git([
      '-c', 'user.name=Test User', '-c', 'user.email=test@example.com',
      'commit', '-m', 'local task change',
    ], preparedA!.worktreeRoot);
    const newHead = await git(['rev-parse', 'HEAD'], preparedA!.worktreeRoot);

    const recreated = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });

    expect(recreated).toBe(runnerA);
    expect(await git(['rev-parse', 'HEAD'], runnerA!)).toBe(newHead);
    expect((await readFile(path.join(runnerA!, 'local.txt'), 'utf8')).replace(/\r\n/gu, '\n')).toBe('local\n');
    expect(await git(['rev-parse', 'HEAD'], runnerB!)).toBe(runnerBHead);
    expect(await git(['rev-parse', 'HEAD'], baseline)).toBe(baselineHead);
  });

  it('keeps the runner on the task HEAD until fetched commits are integrated', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir, 'feature/pull');
    const projectId = 'runner-pull';
    const metadata = branchMetadata('feature/pull', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata, projectId, projectsRoot, dataDir,
    });
    const taskHead = await git(['rev-parse', 'HEAD'], prepared!.worktreeRoot);
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(taskHead);

    await git(['checkout', 'feature/pull'], seedDir);
    await writeFile(path.join(seedDir, 'README.md'), 'remote advanced\n', 'utf8');
    await git(['add', 'README.md'], seedDir);
    await git(['commit', '-m', 'advance remote'], seedDir);
    await git(['push', 'origin', 'feature/pull:refs/heads/feature/pull'], seedDir);
    const remoteHead = await git(['rev-parse', 'HEAD'], seedDir);

    const pull = await fetchSelectedProjectGitBranch({
      projectId, metadata, projectsRoot, dataDir,
    });

    expect(pull.upstreamCommit).toBe(remoteHead);
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(taskHead);
    await git(['merge', '--ff-only', 'refs/remotes/origin/feature/pull'], prepared!.worktreeRoot);
    expect(await git(['rev-parse', 'HEAD'], prepared!.worktreeRoot)).toBe(remoteHead);
    const updated = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    expect(updated).toBe(runner);
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(remoteHead);
    expect(await readFile(path.join(runner!, 'README.md'), 'utf8')).toContain('remote advanced');
  });

  it('refuses to recreate a stale runner for execution actions', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir, 'feature/reuse-only');
    const projectId = 'runner-reuse-only';
    const metadata = branchMetadata('feature/reuse-only', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata, projectId, projectsRoot, dataDir,
    });
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    const originalHead = await git(['rev-parse', 'HEAD'], runner!);

    await expect(ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir, allowRecreate: false,
    })).resolves.toBe(runner);

    await writeFile(path.join(prepared!.worktreeRoot, 'local.txt'), 'local\n', 'utf8');
    await git(['add', '--sparse', '--', 'local.txt'], prepared!.worktreeRoot);
    await git([
      '-c', 'user.name=Test User', '-c', 'user.email=test@example.com',
      'commit', '-m', 'advance task HEAD',
    ], prepared!.worktreeRoot);

    await expect(ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir, allowRecreate: false,
    })).rejects.toThrow('Git runtime runner is stale or missing');
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(originalHead);

    const recreated = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    expect(recreated).toBe(runner);
    expect(await git(['rev-parse', 'HEAD'], runner!)).not.toBe(originalHead);
  });

  it('rejects unsafe project ids', async () => {
    const dataDir = await makeDataRoot();
    await expect(ensureProjectGitRuntimeCheckout({
      metadata: branchMetadata('main', 'https://example.com/team/repo.git'),
      projectId: '../escape',
      projectsRoot: path.join(dataDir, 'projects'),
      dataDir,
    })).rejects.toThrow('invalid project id');
  });
});
