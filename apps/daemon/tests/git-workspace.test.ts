import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  activateProjectGitWorktreeSelection,
  prepareProjectGitWorktree,
  resolveDefaultGitCacheDir,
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

describe('resolveDefaultGitCacheDir', () => {
  it('resolves a repository-scoped bare cache directory', () => {
    const metadata = branchMetadata('main');
    const expected = resolveDefaultGitCacheDir(metadata, 'C:\\oda-data\\root');
    expect(expected).toMatch(/^C:\\oda-data\\root\\git-cache\\[0-9a-f]{64}\.git$/);
    expect(expected).toBe(resolveDefaultGitCacheDir(branchMetadata('feature/x'), 'C:\\oda-data\\root'));
  });

  it('requires a repository URL and branch', () => {
    expect(resolveDefaultGitCacheDir({
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: '',
        branch: 'main',
      },
    } as unknown as ProjectMetadata, '/data/root')).toBeNull();
    expect(resolveDefaultGitCacheDir({
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: 'https://example.com/team/repo.git',
        branch: '',
      },
    } as unknown as ProjectMetadata, '/data/root')).toBeNull();
    expect(resolveDefaultGitCacheDir({
      kind: 'prototype',
    } as unknown as ProjectMetadata, '/data/root')).toBeNull();
  });
});

describe('prepareProjectGitWorktree', () => {
  it('defers legacy output and Git attachment until pending activation', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-worktree-pending';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const targetDir = path.join(worktreeRoot, '.hidesign', projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'legacy-output.md'), 'legacy\n', 'utf8');

    const activeMetadata = await activateProjectGitWorktreeSelection({
      metadata: {
        ...branchMetadata('feature/pending', remoteDir),
        defaultGitBranch: {
          repositoryUrl: remoteDir,
          branch: 'feature/pending',
          worktreeState: 'pending',
        },
      } as unknown as ProjectMetadata,
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(activeMetadata.defaultGitBranch?.worktreeState).toBe('active');
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await currentBranch(worktreeRoot)).toBe(`hidesign/${projectId}`);
    expect((await stat(path.join(targetDir, 'legacy-output.md'))).isFile()).toBe(true);
    expect(await git(['status', '--porcelain'], worktreeRoot))
      .toContain('.hidesign/git-worktree-pending/legacy-output.md');
  });

  it('attaches managed task directories to an on-demand bare cache', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/one');
    await pushBranch(seedDir, 'feature/two');

    const metadata = branchMetadata('feature/one', remoteDir);
    const cacheDir = resolveDefaultGitCacheDir(metadata, dataDir);
    const first = await prepareProjectGitWorktree({
      metadata,
      projectId: 'git-worktree-managed',
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = path.join(projectsRoot, 'git-worktree-managed');
    const targetDir = path.join(worktreeRoot, '.hidesign', 'git-worktree-managed');

    expect(first).toEqual({
      cacheDir,
      worktreeRoot,
      targetDir,
      branch: 'hidesign/git-worktree-managed',
      selectedBranch: 'feature/one',
      worktreeCreated: true,
    });
    expect(await git(['rev-parse', '--is-bare-repository'], cacheDir!)).toBe('true');
    expect(await git(['config', 'remote.origin.partialclonefilter'], cacheDir!)).toBe('blob:none');
    expect(await currentBranch(worktreeRoot)).toBe('hidesign/git-worktree-managed');
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/one');
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect((await readdir(worktreeRoot, { withFileTypes: true })).map((entry) => entry.name).sort())
      .toEqual(['.git', '.hidesign']);
    expect(await git(['status', '--porcelain'], worktreeRoot)).toBe('');
    expect(await git(['sparse-checkout', 'list'], worktreeRoot))
      .toBe('/.hidesign/git-worktree-managed/');

    const second = await prepareProjectGitWorktree({
      metadata,
      projectId: 'git-worktree-managed',
      projectsRoot,
      dataDir,
    });
    expect(second).toEqual({
      cacheDir,
      worktreeRoot,
      targetDir,
      branch: 'hidesign/git-worktree-managed',
      selectedBranch: 'feature/one',
      worktreeCreated: false,
    });

    const third = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/two', remoteDir),
      projectId: 'git-worktree-second-branch',
      projectsRoot,
      dataDir,
    });
    expect(third).toMatchObject({
      cacheDir,
      branch: 'hidesign/git-worktree-second-branch',
      selectedBranch: 'feature/two',
      worktreeCreated: true,
    });
    expect(await currentBranch(third!.worktreeRoot)).toBe('hidesign/git-worktree-second-branch');
  });

  it('migrates the legacy task branch name without dropping its head', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/legacy-name');
    const projectId = 'git-worktree-legacy';
    const metadata = branchMetadata('feature/legacy-name', remoteDir);
    const cacheDir = resolveDefaultGitCacheDir(metadata, dataDir);

    const initial = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    await writeFile(path.join(initial!.targetDir, 'legacy-output.md'), 'legacy\n', 'utf8');
    await git(['add', '.'], initial!.worktreeRoot);
    await git(['commit', '-m', 'legacy task output'], initial!.worktreeRoot);
    await git(
      ['branch', '-m', `hidesign/${projectId}`, `hideisgn/${projectId}`],
      cacheDir!,
    );

    const migrated = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(migrated).toMatchObject({
      branch: `hidesign/${projectId}`,
      selectedBranch: 'feature/legacy-name',
    });
    expect(await currentBranch(initial!.worktreeRoot)).toBe(`hidesign/${projectId}`);
    await expect(git(['rev-parse', '--quiet', '--verify', `refs/heads/hideisgn/${projectId}`], cacheDir!))
      .rejects.toThrow();
    expect(await git(['rev-parse', `refs/heads/hidesign/${projectId}`], cacheDir!))
      .toBe(await git(['rev-parse', 'HEAD'], initial!.worktreeRoot));
  });

  it('ignores a parent repository when the task root has no own .git', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const outerDir = path.join(root, 'outer');
    const dataDir = path.join(outerDir, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/nested');
    await makeRepository(outerDir);
    await writeFile(path.join(outerDir, '.gitignore'), '/data/\n', 'utf8');
    await git(['add', '.gitignore'], outerDir);
    await git(['commit', '-m', 'ignore data'], outerDir);

    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/nested', remoteDir),
      projectId: 'git-worktree-nested',
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      worktreeRoot: path.join(projectsRoot, 'git-worktree-nested'),
      targetDir: path.join(
        projectsRoot,
        'git-worktree-nested',
        '.hidesign',
        'git-worktree-nested',
      ),
      selectedBranch: 'feature/nested',
    });
    expect(await currentBranch(result!.worktreeRoot)).toBe('hidesign/git-worktree-nested');
    expect(path.normalize(await git(['rev-parse', '--show-toplevel'], result!.worktreeRoot)))
      .toBe(path.normalize(result!.worktreeRoot));
  });

  it('materializes a remote-only branch as a tracked local branch', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/remote');

    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/remote', remoteDir),
      projectId: 'git-worktree-remote-only',
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      branch: 'hidesign/git-worktree-remote-only',
      selectedBranch: 'feature/remote',
      worktreeCreated: true,
    });
    expect(await currentBranch(result!.worktreeRoot)).toBe('hidesign/git-worktree-remote-only');
    expect(await git(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], result!.worktreeRoot))
      .toBe('origin/feature/remote');
  });

  it('attaches an explicitly configured project location without importing its root', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const projectDir = path.join(dataDir, 'locations', 'configured-task');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/location');
    await mkdir(projectDir, { recursive: true });

    const result = await prepareProjectGitWorktree({
      metadata: {
        ...branchMetadata('feature/location', remoteDir),
        baseDir: projectDir,
        importedFrom: 'project-location',
      } as unknown as ProjectMetadata,
      projectId: 'git-worktree-location',
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      worktreeRoot: projectDir,
      targetDir: path.join(projectDir, '.hidesign', 'git-worktree-location'),
      branch: 'hidesign/git-worktree-location',
      selectedBranch: 'feature/location',
      worktreeCreated: true,
    });
    expect(await currentBranch(projectDir)).toBe('hidesign/git-worktree-location');
  });

  it('settles cloud-pulled content into the isolated output directory', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pulled');
    const projectId = 'git-worktree-pulled';
    const metadata = branchMetadata('feature/pulled', remoteDir);
    const worktreeRoot = path.join(projectsRoot, projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, 'PULLED.md'), 'pulled\n', 'utf8');

    const result = await settlePulledProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      worktreeRoot,
      targetDir: path.join(worktreeRoot, '.hidesign', projectId),
      branch: `hidesign/${projectId}`,
      selectedBranch: 'feature/pulled',
    });
    await expect(stat(path.join(worktreeRoot, 'PULLED.md'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect((await stat(path.join(result!.targetDir, 'PULLED.md'))).isFile()).toBe(true);
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
  });

  it('replaces stale pulled Git metadata before settling cloud content', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/stale-git');
    const projectId = 'git-worktree-stale-git';
    const metadata = branchMetadata('feature/stale-git', remoteDir);
    const worktreeRoot = path.join(projectsRoot, projectId);
    await mkdir(worktreeRoot, { recursive: true });
    await git(['init'], worktreeRoot);
    await writeFile(path.join(worktreeRoot, 'PULLED.md'), 'pulled\n', 'utf8');

    const result = await settlePulledProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      worktreeRoot,
      targetDir: path.join(worktreeRoot, '.hidesign', projectId),
      selectedBranch: 'feature/stale-git',
    });
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect((await stat(path.join(result!.targetDir, 'PULLED.md'))).isFile()).toBe(true);
  });

  it('switches selected branches in the same repository while preserving output', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/one');
    await pushBranch(seedDir, 'feature/two');
    const projectId = 'git-worktree-branch-switch';

    await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = path.join(projectsRoot, projectId);
    const outputDir = path.join(worktreeRoot, '.hidesign', projectId);
    await writeFile(path.join(outputDir, 'output.md'), 'output\n', 'utf8');

    const switched = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/two', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(switched).toMatchObject({
      branch: `hidesign/${projectId}`,
      selectedBranch: 'feature/two',
      worktreeCreated: false,
    });
    expect(await currentBranch(worktreeRoot)).toBe(`hidesign/${projectId}`);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/two');
    expect((await stat(path.join(outputDir, 'output.md'))).isFile()).toBe(true);
    expect(await git(['status', '--porcelain'], worktreeRoot))
      .toContain(`?? .hidesign/${projectId}/output.md`);
  });

  it('resolves a switching selection as the managed output directory', () => {
    const projectsRoot = path.join('projects-root');
    const projectId = 'git-worktree-switching-path';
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

  it('switches managed worktrees to another repository at the next run', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const first = await makeBareRemote(dataDir, 'main');
    const second = await makeBareRemote(path.join(root, 'other'), 'main');
    await pushBranch(first.seedDir, 'feature/first');
    await pushBranch(second.seedDir, 'feature/second');
    const projectId = 'git-worktree-repo-switch';
    const worktreeRoot = path.join(projectsRoot, projectId);
    const outputDir = path.join(worktreeRoot, '.hidesign', projectId);

    const activeMetadata = await activateProjectGitWorktreeSelection({
      metadata: {
        kind: 'prototype',
        defaultGitBranch: {
          repositoryUrl: first.remoteDir,
          branch: 'feature/first',
          worktreeState: 'pending',
        },
      } as unknown as ProjectMetadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    await writeFile(path.join(outputDir, 'output.md'), 'output\n', 'utf8');

    const switchingMetadata = {
      kind: 'prototype',
      defaultGitBranch: {
        repositoryUrl: second.remoteDir,
        branch: 'feature/second',
        worktreeState: 'switching',
      },
    } as unknown as ProjectMetadata;
    const switchedMetadata = await activateProjectGitWorktreeSelection({
      metadata: switchingMetadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const firstCacheDir = resolveDefaultGitCacheDir(activeMetadata, dataDir)!;
    const secondCacheDir = resolveDefaultGitCacheDir(switchedMetadata, dataDir)!;

    expect(switchedMetadata.defaultGitBranch?.worktreeState).toBe('active');
    expect(path.normalize(await git(['rev-parse', '--git-common-dir'], worktreeRoot)))
      .toBe(path.normalize(secondCacheDir));
    expect(await currentBranch(worktreeRoot)).toBe(`hidesign/${projectId}`);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/second');
    expect((await stat(path.join(outputDir, 'output.md'))).isFile()).toBe(true);
    expect(await git(['worktree', 'list', '--porcelain'], firstCacheDir))
      .not.toContain(worktreeRoot);
  });

  it('reports missing and invalid selected branches', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);

    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('feature/missing', remoteDir),
      projectId: 'git-worktree-missing',
      projectsRoot,
      dataDir,
    })).rejects.toThrow('selected git branch does not exist: feature/missing');
    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('..', remoteDir),
      projectId: 'git-worktree-invalid',
      projectsRoot,
      dataDir,
    })).rejects.toThrow('invalid git branch: ..');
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
      projectId: 'git-worktree-imported',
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
      projectId: 'git-worktree-no-url',
      projectsRoot,
      dataDir,
    })).resolves.toBeNull();
  });
});
