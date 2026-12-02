import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  activateProjectGitWorktreeSelection,
  fetchSelectedProjectGitBranch,
  getSharedProjectGitContextCheckout,
  getProjectGitMergeRequestReadiness,
  prepareProjectGitWorktree,
  PROJECT_GIT_TASK_BRANCH_PREFIX,
  projectGitRunnerPath,
  renderProjectGitWorktreeHint,
  settlePulledProjectGitWorktree,
} from '../src/git-workspace.js';
import { resolveProjectDir, usesProjectGitWorktree } from '../src/projects.js';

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
  repositoryUrl = 'https://example.com/team/repo.git',
): ProjectMetadata {
  return {
    kind: 'prototype',
    defaultGitBranch: {
      repositoryUrl,
      branch,
    },
  } as unknown as ProjectMetadata;
}

function pendingMetadata(branch: string, repositoryUrl: string): ProjectMetadata {
  return {
    kind: 'prototype',
    defaultGitBranch: {
      repositoryUrl,
      branch,
      worktreeState: 'pending',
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

async function makeDataRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-git-workspace-'));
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

async function makeBareRemote(
  root: string,
  initialBranch = 'main',
): Promise<{ seedDir: string; remoteDir: string }> {
  const seedDir = path.join(root, 'seed');
  const remoteDir = path.join(root, 'remote.git');
  await makeRepository(seedDir, initialBranch);
  await mkdir(remoteDir, { recursive: true });
  await git(['init', '--bare', '-b', initialBranch, remoteDir], root);
  await git(['remote', 'add', 'origin', remoteDir], seedDir);
  await git(['push', 'origin', `${initialBranch}:refs/heads/${initialBranch}`], seedDir);
  return { seedDir, remoteDir };
}

async function pushBranch(
  seedDir: string,
  branch: string,
  content = `${branch}\n`,
): Promise<void> {
  await git(['checkout', '-B', branch, 'main'], seedDir);
  await writeFile(path.join(seedDir, 'README.md'), content, 'utf8');
  await git(['add', 'README.md'], seedDir);
  await git(['commit', '-m', `branch ${branch}`], seedDir);
  await git(['push', 'origin', `${branch}:refs/heads/${branch}`], seedDir);
}

async function currentBranch(dir: string): Promise<string> {
  return git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
}

describe('prepareProjectGitWorktree', () => {
  it('initializes an empty project workspace on the first pull', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-workspace-first-pull';
    const worktreeRoot = path.join(projectsRoot, projectId);

    const result = await fetchSelectedProjectGitBranch({
      metadata: pendingMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      projectId,
      branch: `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`,
      selectedBranch: 'feature/pending',
    });
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await git(['config', '--worktree', 'core.bare'], worktreeRoot)).toBe('false');
    expect(path.resolve(await git(['rev-parse', '--show-toplevel'], worktreeRoot)))
      .toBe(worktreeRoot);
    expect(await currentBranch(worktreeRoot))
      .toBe(`${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/pending');
    const contextPath = await getSharedProjectGitContextCheckout({
      repositoryUrl: remoteDir,
      branch: 'feature/pending',
      dataDir,
    });
    expect(await git(['config', '--worktree', 'core.bare'], contextPath)).toBe('false');
    expect(path.resolve(await git(['rev-parse', '--show-toplevel'], contextPath)))
      .toBe(contextPath);
  });

  it('creates a shared sparse worktree and full reference checkout', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-workspace-pending';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;

    const activeMetadata = await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(activeMetadata.defaultGitBranch?.worktreeState).toBe('active');
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await currentBranch(worktreeRoot)).toBe(taskBranch);
    expect(await git(['config', 'od.repositoryUrl'], worktreeRoot)).toBe(remoteDir);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/pending');
    expect(await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], worktreeRoot))
      .toBe('origin/feature/pending');
    const contextPath = await getSharedProjectGitContextCheckout({
      repositoryUrl: remoteDir,
      branch: 'feature/pending',
      dataDir,
    });
    expect((await stat(contextPath)).isDirectory()).toBe(true);
    expect((await stat(path.join(contextPath, 'README.md'))).isFile()).toBe(true);
    await expect(stat(path.join(worktreeRoot, 'README.md'))).rejects.toThrow();
    expect(await git(['status', '--porcelain'], worktreeRoot)).toBe('');
  });

  it('refreshes the shared context checkout when pulling the selected branch', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/one');
    const projectId = 'git-workspace-pull-context';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;

    await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const contextPath = await getSharedProjectGitContextCheckout({
      repositoryUrl: remoteDir,
      branch: 'feature/one',
      dataDir,
    });
    const readContextReadme = async () =>
      (await readFile(path.join(contextPath, 'README.md'), 'utf8')).replace(/\r\n/gu, '\n');
    expect(await readContextReadme()).toBe('feature/one\n');

    await writeFile(path.join(seedDir, 'README.md'), 'feature/one updated\n', 'utf8');
    await git(['add', 'README.md'], seedDir);
    await git(['commit', '-m', 'update selected branch'], seedDir);
    await git(['push', 'origin', 'feature/one:refs/heads/feature/one'], seedDir);

    const result = await fetchSelectedProjectGitBranch({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result.upstreamCommit)
      .toBe(await git(['rev-parse', 'refs/heads/feature/one'], remoteDir));
    expect(await readContextReadme()).toBe('feature/one updated\n');
    expect(await currentBranch(worktreeRoot)).toBe(taskBranch);
    expect(await git(['status', '--porcelain'], worktreeRoot)).toBe('');
  });

  it('advances the shared context checkout for a new commit with the same tree', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/same-tree');
    const projectId = 'git-workspace-same-tree';

    await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/same-tree', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const contextPath = await getSharedProjectGitContextCheckout({
      repositoryUrl: remoteDir,
      branch: 'feature/same-tree',
      dataDir,
    });
    const previousCommit = await git(['rev-parse', 'HEAD'], contextPath);

    await git(['commit', '--allow-empty', '-m', 'same tree commit'], seedDir);
    await git(['push', 'origin', 'feature/same-tree:refs/heads/feature/same-tree'], seedDir);
    const nextCommit = await git(['rev-parse', 'HEAD'], seedDir);

    await fetchSelectedProjectGitBranch({
      metadata: branchMetadata('feature/same-tree', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(nextCommit).not.toBe(previousCommit);
    expect(await git(['rev-parse', 'HEAD'], contextPath)).toBe(nextCommit);
  });

  it('serializes concurrent preparation for the same workspace', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/race');
    const projectId = 'git-workspace-race';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;

    const [first, second] = await Promise.all([
      prepareProjectGitWorktree({
        metadata: branchMetadata('feature/race', remoteDir),
        projectId,
        projectsRoot,
        dataDir,
      }),
      prepareProjectGitWorktree({
        metadata: branchMetadata('feature/race', remoteDir),
        projectId,
        projectsRoot,
        dataDir,
      }),
    ]);

    expect(first).toMatchObject({
      branch: taskBranch,
      selectedBranch: 'feature/race',
      worktreeCreated: true,
    });
    expect(second).toMatchObject({
      branch: taskBranch,
      selectedBranch: 'feature/race',
      worktreeCreated: false,
    });
    expect(await currentBranch(worktreeRoot)).toBe(taskBranch);
    expect(await git(['config', '--worktree', 'od.repositoryUrl'], worktreeRoot))
      .toBe(remoteDir);
    expect(await git(['config', '--worktree', 'od.selectedBranch'], worktreeRoot))
      .toBe('feature/race');
  });

  it('reuses an active workspace without cloning again', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/one');
    await pushBranch(seedDir, 'feature/two');
    const projectId = 'git-workspace-managed';
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;

    const first = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = path.join(projectsRoot, projectId);
    const firstContextPath = await getSharedProjectGitContextCheckout({
      repositoryUrl: remoteDir,
      branch: 'feature/one',
      dataDir,
    });
    expect(first).toEqual({
      gitDir: path.join(worktreeRoot, '.git'),
      worktreeRoot,
      targetDir: worktreeRoot,
      branch: taskBranch,
      selectedBranch: 'feature/one',
      contextCheckoutPath: firstContextPath,
      worktreeCreated: true,
    });

    const second = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    expect(second).toEqual({
      gitDir: path.join(worktreeRoot, '.git'),
      worktreeRoot,
      targetDir: worktreeRoot,
      branch: taskBranch,
      selectedBranch: 'feature/one',
      contextCheckoutPath: firstContextPath,
      worktreeCreated: false,
    });

    const otherTaskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_other-task`;
    const third = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/two', remoteDir),
      projectId: 'other-task',
      projectsRoot,
      dataDir,
    });
    expect(third?.branch).toBe(otherTaskBranch);
    expect(await currentBranch(third!.worktreeRoot)).toBe(otherTaskBranch);
  });

  it('shares upstream objects through the daemon-owned object cache', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/shared');

    const first = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/shared', remoteDir),
      projectId: 'git-workspace-cache-first',
      projectsRoot,
      dataDir,
    });
    const cacheRoot = path.join(dataDir, 'git-object-cache');
    const cacheEntries = await readdir(cacheRoot);
    expect(cacheEntries).toHaveLength(1);
    const cachePath = path.join(cacheRoot, cacheEntries[0]!);
    expect(await git(['rev-parse', '--is-bare-repository'], cachePath)).toBe('true');
    expect(await git(['config', 'remote.origin.url'], cachePath)).toBe(remoteDir);

    const second = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/shared', remoteDir.replace(/\.git$/u, '')),
      projectId: 'git-workspace-cache-second',
      projectsRoot,
      dataDir,
    });
    expect((await stat(path.join(second!.worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await currentBranch(second!.worktreeRoot))
      .toBe(`${PROJECT_GIT_TASK_BRANCH_PREFIX}_git-workspace-cache-second`);
    expect(first?.worktreeCreated).toBe(true);
    expect(second?.worktreeCreated).toBe(true);
  });

  it('does not adopt an unmanaged repository or unmanaged root files', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/foreign');
    const projectId = 'git-workspace-foreign';
    const worktreeRoot = path.join(projectsRoot, projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await git(['init', '-b', 'master'], worktreeRoot);
    await git(['config', 'user.name', 'Test User'], worktreeRoot);
    await git(['config', 'user.email', 'test@example.com'], worktreeRoot);
    await git(['commit', '--allow-empty', '-m', 'unmanaged'], worktreeRoot);
    await writeFile(path.join(worktreeRoot, 'owner-file.md'), 'owner\n', 'utf8');

    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('feature/foreign', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    })).rejects.toThrow('task directory belongs to a different git repository');
    expect(await currentBranch(worktreeRoot)).toBe('master');
  });

  it('settles cloud-pulled content into the task repository root', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pulled');
    const projectId = 'git-workspace-pulled';
    const worktreeRoot = path.join(projectsRoot, projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'pulled.md'), 'pulled\n', 'utf8');

    const result = await settlePulledProjectGitWorktree({
      metadata: branchMetadata('feature/pulled', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      worktreeRoot,
      targetDir: worktreeRoot,
      branch: `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`,
      selectedBranch: 'feature/pulled',
    });
    await expect(stat(path.join(result!.targetDir, 'README.md'))).rejects.toThrow();
    expect((await stat(path.join(worktreeRoot, 'pulled.md'))).isFile()).toBe(true);
    const contextPath = await getSharedProjectGitContextCheckout({
      repositoryUrl: remoteDir,
      branch: 'feature/pulled',
      dataDir,
    });
    expect((await stat(path.join(contextPath, 'README.md'))).isFile()).toBe(true);
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
  });

  it('uses the remote task branch as the pull settlement source when present', { timeout: 180_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/base');
    const projectId = 'git-workspace-remote-task';
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;

    // This branch was previously pushed from another machine.
    await pushBranch(seedDir, taskBranch);

    const worktreeRoot = path.join(projectsRoot, projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'hdw-latest.md'), 'hdw\n', 'utf8');

    const result = await settlePulledProjectGitWorktree({
      metadata: branchMetadata('feature/base', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      branch: taskBranch,
      selectedBranch: 'feature/base',
    });
    expect((await stat(path.join(worktreeRoot, 'hdw-latest.md'))).isFile()).toBe(true);
    expect(await git(
      ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
      worktreeRoot,
    )).toBe(`origin/${taskBranch}`);
    expect(await git(
      ['rev-parse', 'HEAD'],
      worktreeRoot,
    )).toBe(await git(['rev-parse', `refs/heads/${taskBranch}`], seedDir));
  });

  it('rebuilds .git when the task branch already exists in the shared cache', { timeout: 180_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/base');
    const projectId = 'git-workspace-cache-rebuild';
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;
    const metadata = branchMetadata('feature/base', remoteDir);

    await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    await pushBranch(seedDir, taskBranch);
    const worktreeRoot = path.join(projectsRoot, projectId);
    await rm(path.join(worktreeRoot, '.git'), { recursive: true, force: true });
    await writeFile(path.join(worktreeRoot, 'hdw-latest.md'), 'hdw\n', 'utf8');

    await expect(settlePulledProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    })).resolves.toMatchObject({ branch: taskBranch, selectedBranch: 'feature/base' });

    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect((await stat(path.join(worktreeRoot, 'hdw-latest.md'))).isFile()).toBe(true);
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot))
      .toBe(await git(['rev-parse', `refs/heads/${taskBranch}`], seedDir));
  });

  it('syncs an existing managed worktree with the remote task branch while keeping HDW content', { timeout: 180_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/base');
    const projectId = 'git-workspace-existing-task';
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;
    const baseMetadata = branchMetadata('feature/base', remoteDir);
    const metadata = {
      ...baseMetadata,
      defaultGitBranch: {
        ...baseMetadata.defaultGitBranch,
        worktreeState: 'active',
      },
    } as ProjectMetadata;

    await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    await pushBranch(seedDir, taskBranch, 'remote task\n');
    const worktreeRoot = path.join(projectsRoot, projectId);
    await writeFile(path.join(worktreeRoot, 'README.md'), 'hdw\n', 'utf8');
    await writeFile(path.join(worktreeRoot, 'hdw-latest.md'), 'hdw\n', 'utf8');

    await expect(settlePulledProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    })).resolves.toMatchObject({ branch: taskBranch, selectedBranch: 'feature/base' });

    expect((await stat(path.join(worktreeRoot, 'README.md'))).isFile()).toBe(true);
    await expect(readFile(path.join(worktreeRoot, 'README.md'), 'utf8')).resolves.toBe('hdw\n');
    expect(await git(
      ['rev-parse', 'HEAD'],
      worktreeRoot,
    )).toBe(await git(['rev-parse', `refs/heads/${taskBranch}`], seedDir));
  });

  it('rebuilds .git for a still-pending branch selection during pull settlement', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending-pull');
    const projectId = 'git-workspace-pending-pull';
    const worktreeRoot = path.join(projectsRoot, projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'pulled.md'), 'pulled\n', 'utf8');

    await expect(settlePulledProjectGitWorktree({
      metadata: pendingMetadata('feature/pending-pull', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    })).resolves.toMatchObject({
      worktreeRoot,
      branch: `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`,
      selectedBranch: 'feature/pending-pull',
    });
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect((await stat(path.join(worktreeRoot, 'pulled.md'))).isFile()).toBe(true);
  });

  it('locks repository and selected branch after workspace creation', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const first = await makeBareRemote(dataDir, 'main');
    const second = await makeBareRemote(path.join(root, 'other'), 'main');
    await pushBranch(first.seedDir, 'feature/first');
    await pushBranch(first.seedDir, 'feature/next');
    await pushBranch(second.seedDir, 'feature/other-repo');
    const projectId = 'git-workspace-locked';
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;

    await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/first', first.remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = path.join(projectsRoot, projectId);
    const outputDir = worktreeRoot;
    await writeFile(path.join(outputDir, 'output.md'), 'output\n', 'utf8');

    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('feature/next', first.remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    })).rejects.toThrow('managed git workspace selection is locked after creation');
    await expect(activateProjectGitWorktreeSelection({
      metadata: {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: second.remoteDir,
          branch: 'feature/other-repo',
          worktreeState: 'switching',
        },
      } as unknown as ProjectMetadata,
      projectId,
      projectsRoot,
      dataDir,
    })).rejects.toThrow('managed git workspace selection is locked after creation');
    expect(await currentBranch(worktreeRoot)).toBe(taskBranch);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/first');
    expect(await git(['config', 'od.repositoryUrl'], worktreeRoot)).toBe(first.remoteDir);
    expect((await stat(path.join(outputDir, 'output.md'))).isFile()).toBe(true);
  });

  it('reports missing and invalid selected branches', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);

    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('feature/missing', remoteDir),
      projectId: 'git-workspace-missing',
      projectsRoot,
      dataDir,
    })).rejects.toThrow('selected git branch does not exist: feature/missing');
    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('..', remoteDir),
      projectId: 'git-workspace-invalid',
      projectsRoot,
      dataDir,
    })).rejects.toThrow('invalid git branch: ..');
  });

  it('detects task outputs already landed in the selected branch', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-mr-check';
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: remoteDir,
        branch: 'main',
        worktreeState: 'active',
      },
    } as unknown as ProjectMetadata;

    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;
    const outputPath = path.join(prepared!.targetDir, 'deliverable.md');
    await writeFile(outputPath, 'task output\n', 'utf8');
    await git(['add', '--sparse', '--', 'deliverable.md'], worktreeRoot);
    await git(['commit', '-m', 'add task output'], worktreeRoot);
    await git(['push', 'origin', `${taskBranch}:${taskBranch}`], worktreeRoot);

    await expect(getProjectGitMergeRequestReadiness({
      metadata,
      projectId,
      projectsRoot,
    })).resolves.toMatchObject({ branch: taskBranch, selectedBranch: 'main', state: 'ready' });

    await git(['fetch', 'origin', taskBranch], seedDir);
    await git(['checkout', 'main'], seedDir);
    await git(['reset', '--hard', 'origin/main'], seedDir);
    await git(['merge', '--squash', 'FETCH_HEAD'], seedDir);
    await git(['commit', '-m', 'land task output'], seedDir);
    await git(['push', 'origin', 'main:refs/heads/main'], seedDir);

    await expect(getProjectGitMergeRequestReadiness({
      metadata,
      projectId,
      projectsRoot,
    })).resolves.toMatchObject({
      branch: taskBranch,
      selectedBranch: 'main',
      state: 'already-merged',
    });

    await writeFile(outputPath, 'new task output\n', 'utf8');
    await git(['add', '--sparse', '--', 'deliverable.md'], worktreeRoot);
    await git(['commit', '-m', 'add follow-up task output'], worktreeRoot);
    await expect(getProjectGitMergeRequestReadiness({
      metadata,
      projectId,
      projectsRoot,
    })).resolves.toMatchObject({ state: 'ready' });
  });

  it('skips imported user folders and unusable branch settings', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const importedDir = path.join(dataDir, 'user-folder');
    await mkdir(importedDir, { recursive: true });

    await expect(prepareProjectGitWorktree({
      metadata: {
        ...branchMetadata('main'),
        baseDir: importedDir,
        importedFrom: 'folder',
      } as unknown as ProjectMetadata,
      projectId: 'git-workspace-imported',
      projectsRoot,
      dataDir,
    })).resolves.toBeNull();
    await expect(prepareProjectGitWorktree({
      metadata: {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: '',
          branch: 'main',
        },
      } as unknown as ProjectMetadata,
      projectId: 'git-workspace-no-url',
      projectsRoot,
      dataDir,
    })).resolves.toBeNull();
  });

  it('resolves a switching selection as the managed output directory', () => {
    const projectsRoot = path.join('projects-root');
    const projectId = 'git-workspace-switching-path';
    const metadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: 'main',
        worktreeState: 'switching',
      },
    } as unknown as ProjectMetadata;

    expect(usesProjectGitWorktree(metadata)).toBe(true);
    expect(resolveProjectDir(projectsRoot, projectId, metadata))
      .toBe(path.join(projectsRoot, projectId));
  });
});

describe('renderProjectGitWorktreeHint', () => {
  it('uses the task repository root as the deliverable directory', () => {
    const projectId = 'git-workspace-output';
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/output'),
      projectId,
    );

    expect(hint).toContain('sparse Git worktree');
    expect(hint).toContain(`feature/hd_${projectId}`);
    expect(hint).toContain('existing directory structure is the baseline to continue and extend');
    expect(hint).toContain('Do not impose a parallel output structure');
    expect(hint).toContain('copy that resource into the task worktree');
    expect(hint).toContain('resolve inside the task output for platform preview');
    expect(hint).toContain('Your current working directory is the task repository root');
    expect(hint).toContain('Write every user-facing deliverable in this directory');
    expect(hint).toContain('Do not create or use a .hidesign subdirectory');
    expect(hint).toContain('git clean, git reset --hard');
    expect(hint).toContain('assets');
    expect(hint).toContain('daemon-owned Git metadata in .git');
  });

  it('describes how to prepare the task service runner directory', () => {
    const projectId = 'git-workspace-service';
    const dataDir = path.join('data-root', 'data');
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/service'),
      projectId,
      'data-root/context',
      projectGitRunnerPath(dataDir, projectId),
    );

    expect(projectGitRunnerPath(dataDir, projectId))
      .toBe(path.join(dataDir, 'runners', projectId));
    expect(hint).toContain(JSON.stringify(path.join(dataDir, 'runners', projectId)));
    expect(hint).toContain('materialize the latest linked branch code');
    expect(hint).toContain('copy this task worktree\'s deliverable outputs');
    expect(hint).toContain('install them before starting the service');
    expect(hint).toContain('Keep the service isolated from the product runtime');
    expect(hint).toContain('OD_PORT or OD_WEB_PORT');
    expect(hint).toContain('never restart, stop, or kill the daemon or web process');
    expect(hint).toContain('Do not run services or install dependencies in the read-only reference checkout');
  });
});
