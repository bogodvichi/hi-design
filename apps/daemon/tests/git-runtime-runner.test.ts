import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  ensureProjectGitRuntimeCheckout,
  fetchSelectedProjectGitBranch,
  isProjectGitRuntimeRunnerReady,
  prepareProjectGitWorktree,
  removeLegacySharedProjectGitContextCheckouts,
  removeOrphanProjectGitRuntimeRunners,
  removeProjectGitRuntimeRunner,
  removeProjectGitWorktree,
} from '../src/git-workspace.js';
import {
  GIT_RUNNER_WRITEBACK_DIR_NAME,
  gitContextRunnerPath,
  gitContextRunnersDir,
  legacyRepositoryObjectCachePath,
  repositoryObjectCachePath,
} from '../src/git-cache-paths.js';
import { removeOrphanEmptyProjectGitWorktrees } from '../src/projects.js';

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
    const expectedRunnerA = gitContextRunnerPath(
      dataDir,
      remoteDir,
      'feature/runner',
      projectIdA,
    );
    const expectedRunnerB = gitContextRunnerPath(
      dataDir,
      remoteDir,
      'feature/runner',
      projectIdB,
    );

    // Preparation owns only the object cache and sparse task worktrees. A
    // runner stays absent until an action explicitly needs writable context.
    await expect(stat(expectedRunnerA)).rejects.toThrow();
    await expect(stat(expectedRunnerB)).rejects.toThrow();

    const runnerA = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    const runnerAAgain = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    const runnerB = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdB, projectsRoot, dataDir,
    });

    expect(runnerA).toBe(expectedRunnerA);
    expect(runnerAAgain).toBe(runnerA);
    expect(runnerB).toBe(expectedRunnerB);
    expect(runnerA).not.toBe(runnerB);
    expect(path.dirname(runnerA!)).toBe(gitContextRunnersDir(dataDir, remoteDir, 'feature/runner'));
    expect(await git(['config', '--worktree', 'od.projectId'], runnerA!)).toBe(projectIdA);
    expect(await git(['config', '--worktree', 'od.selectedBranch'], runnerA!)).toBe('feature/runner');
    expect(await git(['rev-parse', 'HEAD'], runnerA!))
      .toBe(await git(['rev-parse', 'HEAD'], preparedA!.worktreeRoot));
    expect(await git(['rev-parse', 'HEAD'], runnerB!))
      .toBe(await git(['rev-parse', 'HEAD'], preparedB!.worktreeRoot));
    expect(await readFile(path.join(runnerA!, 'README.md'), 'utf8')).toContain('feature/runner');
    expect(preparedA).not.toHaveProperty('contextRoot');
    expect(preparedB).not.toHaveProperty('contextRoot');
  });

  it('fast-forwards only the changed task runner when its worktree HEAD advances', { timeout: 120_000 }, async () => {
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
    const runnerA = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });
    const runnerB = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdB, projectsRoot, dataDir,
    });
    const runnerBHead = await git(['rev-parse', 'HEAD'], runnerB!);
    // An in-place update must keep what was installed inside the runner.
    await mkdir(path.join(runnerA!, 'node_modules'), { recursive: true });
    await writeFile(path.join(runnerA!, 'node_modules', 'installed.txt'), 'deps\n', 'utf8');

    await writeFile(path.join(preparedA!.worktreeRoot, 'local.txt'), 'local\n', 'utf8');
    await git(['add', '--sparse', '--', 'local.txt'], preparedA!.worktreeRoot);
    await git([
      '-c', 'user.name=Test User', '-c', 'user.email=test@example.com',
      'commit', '-m', 'local task change',
    ], preparedA!.worktreeRoot);
    const newHead = await git(['rev-parse', 'HEAD'], preparedA!.worktreeRoot);

    const refreshed = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: projectIdA, projectsRoot, dataDir,
    });

    expect(refreshed).toBe(runnerA);
    expect(await git(['rev-parse', 'HEAD'], runnerA!)).toBe(newHead);
    expect((await readFile(path.join(runnerA!, 'local.txt'), 'utf8')).replace(/\r\n/gu, '\n')).toBe('local\n');
    expect(await readFile(path.join(runnerA!, 'node_modules', 'installed.txt'), 'utf8')).toBe('deps\n');
    expect(await git(['rev-parse', 'HEAD'], runnerB!)).toBe(runnerBHead);
  });

  it('keeps runner deletion off the task-worktree delete path', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir, 'feature/delete');
    const projectId = 'runner-delete';
    const metadata = branchMetadata('feature/delete', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata, projectId, projectsRoot, dataDir,
    });
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    const released: string[] = [];

    const removed = await removeProjectGitWorktree({
      metadata, projectId, projectsRoot, dataDir,
    });

    expect(removed).toBe(true);
    expect(released).toEqual([]);
    await expect(stat(runner!)).resolves.toBeTruthy();
    await expect(stat(prepared!.worktreeRoot)).rejects.toThrow();

    await removeProjectGitRuntimeRunner({
      metadata, projectId, projectsRoot, dataDir,
      releaseRuntimeRoot: async runtimeRoot => {
        released.push(runtimeRoot);
      },
    });

    expect(released).toEqual([runner]);
    await expect(stat(runner!)).rejects.toThrow();
    const worktreeList = await git(
      ['worktree', 'list', '--porcelain'],
      repositoryObjectCachePath(dataDir, remoteDir),
    );
    expect(worktreeList).not.toContain(runner!);
    expect(worktreeList).not.toContain(prepared!.worktreeRoot);
  });

  it('sweeps only orphan task runners on startup', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir, 'feature/orphan-sweep');
    const projectId = 'runner-orphan-live';
    const orphanProjectId = 'runner-orphan-deleted';
    const metadata = branchMetadata('feature/orphan-sweep', remoteDir);
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    const orphanRunner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId: orphanProjectId, projectsRoot, dataDir,
    });
    const unrelatedDirectory = path.join(
      gitContextRunnersDir(dataDir, remoteDir, 'feature/orphan-sweep'),
      'runner-orphan-user-data',
    );
    await mkdir(unrelatedDirectory, { recursive: true });
    await writeFile(path.join(unrelatedDirectory, 'keep.txt'), 'keep\n', 'utf8');

    await removeOrphanProjectGitRuntimeRunners({
      dataDir,
      projectExists: candidateProjectId => candidateProjectId === projectId,
    });

    await expect(stat(runner!)).resolves.toBeTruthy();
    await expect(stat(orphanRunner!)).rejects.toThrow();
    await expect(stat(path.join(unrelatedDirectory, 'keep.txt'))).resolves.toBeTruthy();
    const worktreeList = (await git(
      ['worktree', 'list', '--porcelain'],
      repositoryObjectCachePath(dataDir, remoteDir),
    )).replace(/\\/gu, '/');
    expect(worktreeList).toContain(runner!.replace(/\\/gu, '/'));
    expect(worktreeList).not.toContain(orphanRunner!.replace(/\\/gu, '/'));
  });

  it('prunes registrations in a legacy full-length object cache', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const branch = 'feature/legacy-cache-cleanup';
    const { remoteDir } = await makeBareRemote(dataDir, branch);
    const legacyCache = legacyRepositoryObjectCachePath(dataDir, remoteDir);
    await mkdir(legacyCache, { recursive: true });
    await git(['init', '--bare', '-b', branch], legacyCache);
    await git(['remote', 'add', 'origin', remoteDir], legacyCache);
    await git(['config', 'extensions.worktreeConfig', 'true'], legacyCache);
    await git([
      'fetch',
      'origin',
      `+refs/heads/${branch}:refs/heads/${branch}`,
    ], legacyCache);

    const metadata = branchMetadata(branch, remoteDir);
    const orphanRunner = await ensureProjectGitRuntimeCheckout({
      metadata,
      projectId: 'runner-legacy-cache-orphan',
      projectsRoot,
      dataDir,
    });
    const repositoryRoot = path.dirname(path.dirname(gitContextRunnersDir(dataDir, remoteDir, branch)));
    const legacySharedRoot = path.join(repositoryRoot, 'legacy-shared-checkout');
    await mkdir(repositoryRoot, { recursive: true });
    await git(
      [
        'worktree',
        'add',
        '--detach',
        '--no-checkout',
        legacySharedRoot,
        `refs/heads/${branch}`,
      ],
      legacyCache,
    );
    await git(['config', '--worktree', 'core.bare', 'false'], legacySharedRoot);
    await git(['checkout', '--detach'], legacySharedRoot);

    await removeOrphanProjectGitRuntimeRunners({
      dataDir,
      projectExists: () => false,
    });
    await removeLegacySharedProjectGitContextCheckouts({ dataDir });

    await expect(stat(orphanRunner!)).rejects.toThrow();
    await expect(stat(legacySharedRoot)).rejects.toThrow();
    const worktreeList = (await git(
      ['worktree', 'list', '--porcelain'],
      legacyCache,
    )).replace(/\\/gu, '/');
    expect(worktreeList).not.toContain(orphanRunner!.replace(/\\/gu, '/'));
    expect(worktreeList).not.toContain(legacySharedRoot.replace(/\\/gu, '/'));
  });

  it('sweeps only empty orphan task worktree shells on startup', async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const emptyProjectRoot = path.join(projectsRoot, 'orphan-empty');
    const shellProjectRoot = path.join(projectsRoot, 'orphan-shell');
    const shellWorktreeRoot = path.join(shellProjectRoot, '.worktree');
    const guardedProjectRoot = path.join(projectsRoot, 'orphan-guarded');
    const guardedWorktreeRoot = path.join(guardedProjectRoot, '.worktree');
    const liveProjectRoot = path.join(projectsRoot, 'live-task');
    await mkdir(emptyProjectRoot, { recursive: true });
    await mkdir(shellWorktreeRoot, { recursive: true });
    await mkdir(guardedWorktreeRoot, { recursive: true });
    await mkdir(liveProjectRoot, { recursive: true });
    await writeFile(path.join(guardedWorktreeRoot, 'work.txt'), 'keep\n', 'utf8');

    await removeOrphanEmptyProjectGitWorktrees(
      projectsRoot,
      (projectId: string) => projectId === 'live-task',
    );

    await expect(stat(emptyProjectRoot)).rejects.toThrow();
    await expect(stat(shellProjectRoot)).rejects.toThrow();
    await expect(stat(guardedProjectRoot)).resolves.toBeTruthy();
    await expect(stat(path.join(guardedWorktreeRoot, 'work.txt'))).resolves.toBeTruthy();
    await expect(stat(liveProjectRoot)).resolves.toBeTruthy();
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

  it('forgets the previous runner writeback records only when it materializes a new checkout', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const branch = 'feature/rebuild-ledger';
    const { remoteDir } = await makeBareRemote(dataDir, branch);
    const projectId = 'runner-rebuild-ledger';
    const metadata = branchMetadata(branch, remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata, projectId, projectsRoot, dataDir,
    });
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    const stateFile = path.join(dataDir, GIT_RUNNER_WRITEBACK_DIR_NAME, `${projectId}.json`);
    await mkdir(path.dirname(stateFile), { recursive: true });
    await writeFile(stateFile, JSON.stringify({
      version: 1,
      runnerRoot: runner,
      files: { 'README.md': { digest: 'a'.repeat(64), size: 1, mtimeMs: 1, taskDigest: 'b'.repeat(64) } },
    }), 'utf8');

    // An in-place fast-forward keeps the runner directory and its records.
    await writeFile(path.join(prepared!.worktreeRoot, 'local.txt'), 'local\n', 'utf8');
    await git(['add', '--sparse', '--', 'local.txt'], prepared!.worktreeRoot);
    await git([
      '-c', 'user.name=Test User', '-c', 'user.email=test@example.com',
      'commit', '-m', 'advance task HEAD',
    ], prepared!.worktreeRoot);
    expect(await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    })).toBe(runner);
    expect((await stat(stateFile)).isFile()).toBe(true);

    // A runner that no longer proves its identity is removed and rebuilt.
    // The fresh checkout must not inherit the previous runner's records.
    await git(['config', '--worktree', '--unset', 'od.projectId'], runner!);
    expect(await isProjectGitRuntimeRunnerReady({
      runtimeRoot: runner!, repositoryUrl: remoteDir, branch, projectId,
    })).toBe(false);

    expect(await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    })).toBe(runner);
    expect(await isProjectGitRuntimeRunnerReady({
      runtimeRoot: runner!, repositoryUrl: remoteDir, branch, projectId,
    })).toBe(true);
    await expect(stat(stateFile)).rejects.toMatchObject({ code: 'ENOENT' });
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

describe('isProjectGitRuntimeRunnerReady', () => {
  it('rejects a nested directory that resolves to a parent Git worktree', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir, 'feature/readiness-nested');
    const projectId = 'runner-readiness-nested';
    const metadata = branchMetadata('feature/readiness-nested', remoteDir);
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    const nested = path.join(runner!, 'nested');
    await mkdir(nested);

    await expect(isProjectGitRuntimeRunnerReady({
      runtimeRoot: nested,
      repositoryUrl: remoteDir,
      branch: 'feature/readiness-nested',
      projectId,
    })).resolves.toBe(false);
  });

  it.each(['repository', 'branch', 'project'] as const)(
    'rejects a runner whose %s identity does not match',
    { timeout: 120_000 },
    async (mismatch) => {
      const projectId = 'runner-readiness';
      const dataDir = await makeDataRoot();
      const projectsRoot = path.join(dataDir, 'projects');
      const { remoteDir: actualRemoteDir } = await makeBareRemote(dataDir, 'feature/readiness');
      const repositoryUrl = mismatch === 'repository'
        ? 'https://example.com/other/repo.git'
        : actualRemoteDir;
      const branch = mismatch === 'branch' ? 'feature/other' : 'feature/readiness';
      const candidateProjectId = mismatch === 'project'
        ? 'runner-readiness-other'
        : projectId;
    const metadata = branchMetadata('feature/readiness', actualRemoteDir);
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });

    await expect(isProjectGitRuntimeRunnerReady({
      runtimeRoot: runner!,
        repositoryUrl,
      branch,
      projectId: candidateProjectId,
    })).resolves.toBe(false);
    },
  );
});
