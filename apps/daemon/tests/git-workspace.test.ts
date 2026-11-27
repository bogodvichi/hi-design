import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  activateProjectGitWorktreeSelection,
  getProjectGitMergeRequestReadiness,
  prepareProjectGitWorktree,
  PROJECT_GIT_TASK_BRANCH_PREFIX,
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
  it('creates a project-local sparse partial clone after pending activation', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-workspace-pending';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const targetDir = path.join(worktreeRoot, '.hidesign', projectId);
    const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'legacy-output.md'), 'legacy\n', 'utf8');

    const activeMetadata = await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(activeMetadata.defaultGitBranch?.worktreeState).toBe('active');
    expect((await stat(path.join(worktreeRoot, '.git'))).isDirectory()).toBe(true);
    expect((await readdir(worktreeRoot)).sort()).toEqual(['.git', '.hidesign']);
    expect(await currentBranch(worktreeRoot)).toBe(taskBranch);
    expect(await git(['config', 'remote.origin.partialclonefilter'], worktreeRoot)).toBe('blob:none');
    expect(await git(['config', 'remote.origin.fetch'], worktreeRoot)).toContain('refs/heads/feature/pending');
    expect(await git(['config', 'od.repositoryUrl'], worktreeRoot)).toBe(remoteDir);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/pending');
    expect(await git(['sparse-checkout', 'list'], worktreeRoot)).toBe(`/.hidesign/${projectId}/`);
    expect(await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], worktreeRoot))
      .toBe('origin/feature/pending');
    expect((await stat(path.join(targetDir, 'legacy-output.md'))).isFile()).toBe(true);
    expect(await git(['status', '--porcelain'], worktreeRoot))
      .toContain(`.hidesign/${projectId}/legacy-output.md`);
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
    const targetDir = path.join(worktreeRoot, '.hidesign', projectId);
    expect(first).toEqual({
      gitDir: path.join(worktreeRoot, '.git'),
      worktreeRoot,
      targetDir,
      branch: taskBranch,
      selectedBranch: 'feature/one',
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
      targetDir,
      branch: taskBranch,
      selectedBranch: 'feature/one',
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
    const alternates = await readFile(
      path.join(second!.gitDir, 'objects', 'info', 'alternates'),
      'utf8',
    );
    expect(alternates).toContain(
      path.resolve(cachePath).replaceAll('\\', '/'),
    );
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

  it('settles cloud-pulled content into the isolated output directory', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pulled');
    const projectId = 'git-workspace-pulled';
    const worktreeRoot = path.join(projectsRoot, projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'PULLED.md'), 'pulled\n', 'utf8');

    const result = await settlePulledProjectGitWorktree({
      metadata: branchMetadata('feature/pulled', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      worktreeRoot,
      targetDir: path.join(worktreeRoot, '.hidesign', projectId),
      branch: `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`,
      selectedBranch: 'feature/pulled',
    });
    await expect(stat(path.join(worktreeRoot, 'PULLED.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect((await stat(path.join(result!.targetDir, 'PULLED.md'))).isFile()).toBe(true);
    expect((await stat(path.join(worktreeRoot, '.git'))).isDirectory()).toBe(true);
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
    const outputDir = path.join(worktreeRoot, '.hidesign', projectId);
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
    await git(['add', `--`, `.hidesign/${projectId}/deliverable.md`], worktreeRoot);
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
      .toBe(path.join(projectsRoot, projectId, '.hidesign', projectId));
  });
});

describe('renderProjectGitWorktreeHint', () => {
  it('confines managed deliverables to the nested output directory', () => {
    const projectId = 'git-workspace-output';
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/output'),
      projectId,
    );

    expect(hint).toContain('sparse partial clone');
    expect(hint).toContain(`feature/hd_${projectId}`);
    expect(hint).toContain('Your current working directory is .hidesign/git-workspace-output.');
    expect(hint).toContain('Write every user-facing deliverable there.');
    expect(hint).toContain('Never write deliverables to the task root');
    expect(hint).toContain('git clean, git reset --hard');
    expect(hint).toContain('assets');
    expect(hint).toContain('daemon-owned Git metadata in .git');
  });
});
