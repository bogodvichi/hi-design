import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ProjectGitRunnerRefreshResult,
  ProjectMetadata,
} from '@open-design/contracts';

import {
  activateProjectGitWorktreeSelection,
  ensureProjectGitRuntimeCheckout,
  fetchSelectedProjectGitBranch,
  normalizeProjectGitTaskWorktree,
  prepareProjectGitWorktree,
  projectGitWorktreeNeedsRebuild,
  relocateProjectGitWorktreeProcessEntries,
  renderProjectGitWorktreeHint,
  renderProjectGitWorktreeHintForRun,
  settlePulledProjectGitWorktree,
  type ProjectGitRuntimeChange,
} from '../src/git-workspace.js';
import { gitContextRunnerPath, repositoryObjectCachePath } from '../src/git-cache-paths.js';
import { resolveProjectDir, usesProjectGitWorktree } from '../src/projects.js';

let beforeGitCommand: ((args: readonly string[] | null | undefined) => Promise<void>) | undefined;

vi.mock(import('node:child_process'), async (importOriginal) => {
  const original = await importOriginal();
  const { promisify } = await import('node:util');
  const runGit = promisify(original.execFile);
  const branch = 'feature/missing';
  const refspec = `+refs/heads/${branch}:refs/heads/${branch}`;
  const execFile = Object.defineProperty(original.execFile.bind(null), promisify.custom, {
    value: async (...args: Parameters<typeof runGit>) => {
      await beforeGitCommand?.(args[1]);
      try {
        return await runGit(...args);
      } catch (error) {
        if (args[1]?.includes(refspec) && (error as { code?: unknown }).code === 128) {
          Object.assign(error as Error, { stderr: `致命错误：无法找到远程引用 refs/heads/${branch}` });
        }
        throw error;
      }
    },
  });
  return { ...original, execFile };
});

const execFileAsync = promisify(execFile);
const temporaryRoots: string[] = [];
const gitEnvRestores: Array<() => void> = [];

const GIT_ENV_KEYS = [
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'LC_ALL',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0',
  'GIT_CONFIG_VALUE_0',
  'GIT_CONFIG_KEY_1',
  'GIT_CONFIG_VALUE_1',
] as const;

/**
 * Applies Git configuration through the environment so every `git` child
 * process in this file sees it, including the daemon's own commands. The
 * previous values are restored after the test.
 */
function useGitConfigEnv(entries: ReadonlyArray<readonly [string, string]>): void {
  const saved = GIT_ENV_KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of GIT_ENV_KEYS) delete process.env[key];
  process.env.LC_ALL = 'C';
  process.env.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([key, value], index) => {
    process.env[`GIT_CONFIG_KEY_${index}`] = key;
    process.env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  gitEnvRestores.push(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

afterEach(async () => {
  beforeGitCommand = undefined;
  gitEnvRestores.splice(0).forEach((restore) => restore());
  // A fixture `git commit`/`push` can leave a short-lived background
  // maintenance child holding the seed repo on Windows, so a single-shot
  // `rm` reports EBUSY while that handle drains.
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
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

function activeMetadata(branch: string, repositoryUrl: string): ProjectMetadata {
  return {
    kind: 'prototype',
    defaultGitBranch: {
      repositoryUrl,
      branch,
      worktreeState: 'active',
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

/** Git output whose leading status columns are part of the assertion. */
async function gitRaw(args: readonly string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...args], {
    cwd,
    windowsHide: true,
  });
  return stdout.replace(/\r?\n$/u, '');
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

/** An object cache from an earlier run whose `origin` still uses SSH. */
async function makeSshObjectCache(dataDir: string, repositoryUrl: string): Promise<string> {
  const cachePath = repositoryObjectCachePath(dataDir, repositoryUrl);
  await mkdir(path.dirname(cachePath), { recursive: true });
  await git(['init', '--bare', cachePath], dataDir);
  await git(['remote', 'add', 'origin', repositoryUrl], cachePath);
  return cachePath;
}

async function currentBranch(dir: string): Promise<string> {
  return git(['rev-parse', '--abbrev-ref', 'HEAD'], dir);
}

const RUNNER_PAGE_SEED = '<h1>one</h1>\n<p>two</p>\n<p>three</p>\n';

interface RunnerFixture {
  dataDir: string;
  projectsRoot: string;
  remoteDir: string;
  projectId: string;
  metadata: ProjectMetadata;
  worktreeRoot: string;
  runnerRoot: string;
}

async function makeRunnerFixture(projectId: string): Promise<RunnerFixture> {
  const dataDir = await makeDataRoot();
  const projectsRoot = path.join(dataDir, 'projects');
  const remoteDir = path.join(dataDir, 'upstream');
  await makeRepository(remoteDir, 'main');
  await writeFile(path.join(remoteDir, 'page.html'), RUNNER_PAGE_SEED, 'utf8');
  await git(['add', 'page.html'], remoteDir);
  await git(['commit', '-m', 'add runner page'], remoteDir);

  const metadata = branchMetadata('main', remoteDir);
  const workspace = await prepareProjectGitWorktree({
    metadata,
    projectId,
    projectsRoot,
    dataDir,
  });
  if (!workspace) throw new Error('runner fixture worktree was not prepared');
  const runnerRoot = await ensureProjectGitRuntimeCheckout({
    metadata,
    projectId,
    projectsRoot,
    dataDir,
  });
  if (!runnerRoot) throw new Error('runner fixture checkout was not prepared');
  return {
    dataDir,
    projectsRoot,
    remoteDir,
    projectId,
    metadata,
    worktreeRoot: path.join(projectsRoot, projectId, '.worktree'),
    runnerRoot,
  };
}

async function readNormalized(file: string): Promise<string> {
  return (await readFile(file, 'utf8')).replace(/\r\n/gu, '\n');
}

async function writeTaskAndRunner(
  fixture: RunnerFixture,
  relative: string,
  content: string,
): Promise<void> {
  const taskFile = path.join(fixture.worktreeRoot, ...relative.split('/'));
  const runnerFile = path.join(fixture.runnerRoot, ...relative.split('/'));
  await mkdir(path.dirname(taskFile), { recursive: true });
  await mkdir(path.dirname(runnerFile), { recursive: true });
  await writeFile(taskFile, content, 'utf8');
  await writeFile(runnerFile, content, 'utf8');
}

async function commitOriginPage(
  fixture: RunnerFixture,
  content: string,
  message: string,
): Promise<void> {
  await writeFile(path.join(fixture.remoteDir, 'page.html'), content, 'utf8');
  await git(['add', 'page.html'], fixture.remoteDir);
  await git(['commit', '-m', message], fixture.remoteDir);
}

async function pullRunner(fixture: RunnerFixture): Promise<{
  changes: ProjectGitRuntimeChange[];
  result: Awaited<ReturnType<typeof fetchSelectedProjectGitBranch>>;
}> {
  const changes: ProjectGitRuntimeChange[] = [];
  const result = await fetchSelectedProjectGitBranch({
    metadata: fixture.metadata,
    projectId: fixture.projectId,
    projectsRoot: fixture.projectsRoot,
    dataDir: fixture.dataDir,
    refreshRuntimeRunner: () => refreshFixtureRunner(fixture, changes),
  });
  return { changes, result };
}

async function refreshFixtureRunner(
  fixture: Pick<RunnerFixture, 'metadata' | 'projectId' | 'projectsRoot' | 'dataDir'>,
  changes: ProjectGitRuntimeChange[] = [],
): Promise<ProjectGitRunnerRefreshResult> {
  let result: ProjectGitRunnerRefreshResult | undefined;
  await ensureProjectGitRuntimeCheckout({
    metadata: fixture.metadata,
    projectId: fixture.projectId,
    projectsRoot: fixture.projectsRoot,
    dataDir: fixture.dataDir,
    refreshToOrigin: true,
    onChanged: (change) => {
      changes.push(change);
    },
    onRefreshResult: (next) => {
      result = next;
    },
  });
  if (!result) throw new Error('runner refresh did not report an outcome');
  return result;
}

describe('prepareProjectGitWorktree', () => {
  it('opens an existing chat worktree offline with its selected reference', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const remote = path.join(dataDir, 'upstream');
    await makeRepository(remote);
    const input = {
      metadata: branchMetadata('main', remote),
      projectId: 'chat-reuses-branch',
      projectsRoot: path.join(dataDir, 'projects'),
      dataDir,
      preferLocalReference: true,
    };
    const initial = await prepareProjectGitWorktree(input);
    await rename(remote, path.join(dataDir, 'offline'));
    const resumed = await prepareProjectGitWorktree(input);
    expect(resumed).toEqual({ ...initial, worktreeCreated: false });
    // The sparse task worktree intentionally materializes no repository files.
    // Its selected revision is still readable from the linked object cache.
    expect((await git(['show', 'HEAD:README.md'], resumed!.worktreeRoot)).trim()).toBe('main');
    await expect(fetchSelectedProjectGitBranch(input)).rejects.toThrow();
  });

  it('removes accidentally materialized clean repository files while preserving task changes', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await mkdir(path.join(seedDir, 'source'), { recursive: true });
    await writeFile(path.join(seedDir, '.gitignore'), 'node_modules\n', 'utf8');
    await writeFile(path.join(seedDir, 'source', 'index.html'), '<html>base</html>\n', 'utf8');
    await writeFile(path.join(seedDir, 'source', 'app.js'), 'export const value = 1;\n', 'utf8');
    await writeFile(path.join(seedDir, 'source', 'clean.png'), 'base image\n', 'utf8');
    await git(['add', '.gitignore', 'source'], seedDir);
    await git(['commit', '-m', 'add source'], seedDir);
    await git(['push', 'origin', 'main:refs/heads/main'], seedDir);

    const projectId = 'git-workspace-normalize-sparse';
    const prepared = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    if (!prepared) throw new Error('task worktree was not prepared');
    const worktreeRoot = prepared.worktreeRoot;

    // Reproduce the agent command that polluted the task directory.
    await git(['sparse-checkout', 'add', '/source/'], worktreeRoot);
    await writeFile(path.join(worktreeRoot, 'source', 'app.js'), 'export const value = 2;\n', 'utf8');
    await rm(path.join(worktreeRoot, 'source', 'index.html'));
    await writeFile(path.join(worktreeRoot, 'source', 'new.html'), '<html>task</html>\n', 'utf8');
    await mkdir(path.join(worktreeRoot, 'preview-dist'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'preview-dist', 'index.html'), '<html>built</html>\n', 'utf8');

    const normalized = await normalizeProjectGitTaskWorktree({ worktreeRoot });

    expect(normalized.removedPaths).toEqual(['source/clean.png']);
    await expect(stat(path.join(worktreeRoot, 'source', 'clean.png'))).rejects.toThrow();
    await expect(readFile(path.join(worktreeRoot, 'source', 'app.js'), 'utf8'))
      .resolves.toBe('export const value = 2;\n');
    await expect(readFile(path.join(worktreeRoot, 'source', 'new.html'), 'utf8'))
      .resolves.toBe('<html>task</html>\n');
    await expect(stat(path.join(worktreeRoot, 'source', 'index.html'))).rejects.toThrow();
    await expect(readFile(path.join(worktreeRoot, 'preview-dist', 'index.html'), 'utf8'))
      .resolves.toBe('<html>built</html>\n');
    await expect(readFile(path.join(worktreeRoot, '.gitignore'), 'utf8'))
      .resolves.toBe('node_modules\n'.replace(/\n/u, process.platform === 'win32' ? '\r\n' : '\n'));

    const status = await gitRaw(
      ['status', '--porcelain', '--untracked-files=all'],
      worktreeRoot,
    );
    expect(status).toContain(' M source/app.js');
    expect(status).toContain(' D source/index.html');
    expect(status).toContain('?? source/new.html');
    const sparsePath = (await git(['rev-parse', '--git-path', 'info/sparse-checkout'], worktreeRoot));
    expect((await readFile(path.resolve(worktreeRoot, sparsePath), 'utf8')).split(/\r?\n/u).filter(Boolean))
      .toEqual(['/.od-no-checkout', '**/.gitignore']);
  });

  it('keeps task changes that were already committed after the repository baseline', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await mkdir(path.join(seedDir, 'source'), { recursive: true });
    await writeFile(path.join(seedDir, 'source', 'app.js'), 'export const value = 1;\n', 'utf8');
    await writeFile(path.join(seedDir, 'source', 'clean.html'), '<html>base</html>\n', 'utf8');
    await git(['add', 'source'], seedDir);
    await git(['commit', '-m', 'add source'], seedDir);
    await git(['push', 'origin', 'main:refs/heads/main'], seedDir);

    const projectId = 'git-workspace-normalize-committed';
    const prepared = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    if (!prepared) throw new Error('task worktree was not prepared');
    const worktreeRoot = prepared.worktreeRoot;
    await git(['sparse-checkout', 'add', '/source/'], worktreeRoot);
    await writeFile(path.join(worktreeRoot, 'source', 'app.js'), 'export const value = 2;\n', 'utf8');
    await git(['add', '--sparse', '--', 'source/app.js'], worktreeRoot);
    await git([
      '-c', 'user.name=Test User',
      '-c', 'user.email=test@example.com',
      'commit', '-m', 'task change',
    ], worktreeRoot);

    const normalized = await normalizeProjectGitTaskWorktree({ worktreeRoot });

    expect(normalized.removedPaths).toEqual(['source/clean.html']);
    await expect(readFile(path.join(worktreeRoot, 'source', 'app.js'), 'utf8'))
      .resolves.toBe('export const value = 2;\n');
    await expect(stat(path.join(worktreeRoot, 'source', 'clean.html'))).rejects.toThrow();
    expect(await git(['status', '--porcelain'], worktreeRoot)).toBe('');
  });

  it('does not resurrect a task-deleted ignore file', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await writeFile(path.join(seedDir, '.gitignore'), 'node_modules\n', 'utf8');
    await git(['add', '.gitignore'], seedDir);
    await git(['commit', '-m', 'add ignore'], seedDir);
    await git(['push', 'origin', 'main:refs/heads/main'], seedDir);

    const projectId = 'git-workspace-normalize-deleted-ignore';
    const prepared = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    if (!prepared) throw new Error('task worktree was not prepared');
    const worktreeRoot = prepared.worktreeRoot;
    await rm(path.join(worktreeRoot, '.gitignore'));

    await normalizeProjectGitTaskWorktree({ worktreeRoot });

    await expect(stat(path.join(worktreeRoot, '.gitignore'))).rejects.toThrow();
    expect(await gitRaw(['status', '--porcelain'], worktreeRoot)).toContain(' D .gitignore');
  });

  it('keeps the task worktree usable when runner creation fails', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-runner-failure';
    const metadata = branchMetadata('main', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    if (!prepared) throw new Error('task worktree was not prepared');
    const runnerRoot = gitContextRunnerPath(dataDir, remoteDir, 'main', projectId);

    beforeGitCommand = async (args) => {
      if (args?.[0] === 'worktree' && args[1] === 'add' && args.includes(runnerRoot)) {
        throw new Error('runner checkout failed');
      }
    };

    await expect(ensureProjectGitRuntimeCheckout({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    })).rejects.toThrow('runner checkout failed');

    expect((await stat(path.join(prepared.worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await git(['rev-parse', 'HEAD'], prepared.worktreeRoot))
      .toBe(await git(['rev-parse', 'HEAD'], remoteDir));
    await expect(stat(runnerRoot)).rejects.toThrow();

    beforeGitCommand = undefined;
    await expect(ensureProjectGitRuntimeCheckout({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    })).resolves.toBe(runnerRoot);
  });

  it('follows a native push from the shared repository even when the files are unchanged', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const remote = path.join(dataDir, 'upstream');
    await makeRepository(remote);
    await git(['config', 'receive.denyCurrentBranch', 'updateInstead'], remote);
    const options = {
      metadata: branchMetadata('main', remote),
      projectId: 'git-workspace-native-push',
      projectsRoot: path.join(dataDir, 'projects'),
      dataDir,
    };
    const runner = await ensureProjectGitRuntimeCheckout(options);
    const cache = await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], runner!);
    const base = await git(['rev-parse', 'HEAD'], runner!);
    const pushed = await git([
      '-c', 'user.name=Test User', '-c', 'user.email=test@example.com',
      'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'same files',
    ], cache);
    await git(['push', 'origin', `${pushed}:refs/heads/main`], cache);
    await ensureProjectGitRuntimeCheckout(options);
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(pushed);
  });

  it('keeps the synchronized branch when its local tracking ref is older', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const remote = path.join(dataDir, 'upstream');
    await makeRepository(remote);
    const old = await git(['rev-parse', 'HEAD'], remote);
    await git(['commit', '--allow-empty', '-m', 'advance branch'], remote);
    const current = await git(['rev-parse', 'HEAD'], remote);
    const options = {
      metadata: branchMetadata('main', remote),
      projectId: 'git-workspace-tracking-ref',
      projectsRoot: path.join(dataDir, 'projects'),
      dataDir,
    };
    const runner = await ensureProjectGitRuntimeCheckout(options);
    await git(['update-ref', 'refs/remotes/origin/main', old], runner!);
    await ensureProjectGitRuntimeCheckout(options);
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(current);
  });

  it('initializes an empty project workspace on the first pull', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-workspace-first-pull';
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');

    const result = await fetchSelectedProjectGitBranch({
      metadata: pendingMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      projectId,
      branch: 'feature/pending',
      selectedBranch: 'feature/pending',
    });
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await git(['config', '--worktree', 'core.bare'], worktreeRoot)).toBe('false');
    expect(path.resolve(await git(['rev-parse', '--show-toplevel'], worktreeRoot)))
      .toBe(await realpath(worktreeRoot));
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/pending');
    const runnerRoot = await ensureProjectGitRuntimeCheckout({
      metadata: branchMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    expect(runnerRoot).toBe(gitContextRunnerPath(dataDir, remoteDir, 'feature/pending', projectId));
    expect(await git(['config', '--worktree', 'core.bare'], runnerRoot!)).toBe('false');
    expect(path.resolve(await git(['rev-parse', '--show-toplevel'], runnerRoot!)))
      .toBe(await realpath(runnerRoot!));
  });

  it('creates a sparse task worktree and a full task runner', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-workspace-pending';
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');

    const activeMetadata = await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(activeMetadata?.defaultGitBranch?.worktreeState).toBe('active');
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await git(['config', 'od.repositoryUrl'], worktreeRoot)).toBe(remoteDir);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/pending');
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot))
      .toBe(await git(['rev-parse', 'refs/heads/feature/pending'], remoteDir));
    const runnerRoot = await ensureProjectGitRuntimeCheckout({
      metadata: branchMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    expect((await stat(runnerRoot!)).isDirectory()).toBe(true);
    expect((await stat(path.join(runnerRoot!, 'README.md'))).isFile()).toBe(true);
    await expect(stat(path.join(worktreeRoot, 'README.md'))).rejects.toThrow();
    expect(await git(['status', '--porcelain'], worktreeRoot)).toBe('');
  });

  it('activates a deferred worktree around files an earlier run left behind', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-workspace-pending-existing-files';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    // A plain chat run creates the task root without Git intent, so the
    // agent may already have written deliverables before the first Git run.
    await mkdir(path.join(outerRoot, 'nevms-preview', 'assets'), { recursive: true });
    await writeFile(path.join(outerRoot, 'nevms-preview', 'index.html'), '<h1>preview</h1>\n', 'utf8');
    await writeFile(path.join(outerRoot, 'nevms-preview', 'assets', 'app.css'), 'body{}\n', 'utf8');
    await writeFile(path.join(outerRoot, 'preview-server.py'), 'print("preview")\n', 'utf8');
    await writeFile(path.join(outerRoot, 'preview.config.json'), '{"port": 4173}\n', 'utf8');

    const activeMetadata = await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(activeMetadata?.defaultGitBranch?.worktreeState).toBe('active');
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot))
      .toBe(await git(['rev-parse', 'refs/heads/feature/pending'], seedDir));
    expect(await readFile(path.join(worktreeRoot, 'nevms-preview', 'index.html'), 'utf8'))
      .toBe('<h1>preview</h1>\n');
    expect(await readFile(path.join(worktreeRoot, 'nevms-preview', 'assets', 'app.css'), 'utf8'))
      .toBe('body{}\n');
    expect(await readFile(path.join(worktreeRoot, 'preview-server.py'), 'utf8'))
      .toBe('print("preview")\n');
    expect(await readFile(path.join(worktreeRoot, 'preview.config.json'), 'utf8'))
      .toBe('{"port": 4173}\n');
    // The earlier output survives as untracked content in the new worktree.
    const status = await git(['status', '--porcelain', '--untracked-files=normal'], worktreeRoot);
    expect(status.split('\n').sort()).toEqual([
      '?? nevms-preview/',
      '?? preview-server.py',
      '?? preview.config.json',
    ]);
    expect((await readdir(outerRoot)).sort()).toEqual(['.worktree']);
  });

  it('leaves stranded task-root content alone when another surface settles the selection', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending');
    const projectId = 'git-workspace-superseded';
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
    const stranded = path.join(worktreeRoot, '.od-resources', 'web-fixture');
    await mkdir(stranded, { recursive: true });
    await writeFile(path.join(stranded, 'runtime.js'), 'window.platformRuntime = "fixed-v1";\n', 'utf8');

    // The activation is allowed to start, then another surface settles the
    // selection while it is still in flight.
    let checks = 0;
    const activeMetadata = await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/pending', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      shouldProceed: () => ++checks <= 2,
    });

    expect(activeMetadata).toBeNull();
    expect(await readFile(path.join(stranded, 'runtime.js'), 'utf8'))
      .toBe('window.platformRuntime = "fixed-v1";\n');
    expect(await stat(path.join(worktreeRoot, '.git')).catch(() => null)).toBeNull();
  });

  it('refreshes this task runner when pulling the selected branch', { timeout: 120_000 }, async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const remoteDir = path.join(dataDir, 'upstream');
    await makeRepository(remoteDir, 'feature/one');
    const projectId = 'git-workspace-pull-context';
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');

    await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const contextPath = await ensureProjectGitRuntimeCheckout({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    if (!contextPath) throw new Error('runner checkout was not prepared');
    const readContextReadme = async () =>
      (await readFile(path.join(contextPath, 'README.md'), 'utf8')).replace(/\r\n/gu, '\n');
    expect(await readContextReadme()).toBe('feature/one\n');

    await writeFile(path.join(remoteDir, 'README.md'), 'feature/one updated\n', 'utf8');
    await git(['commit', '-am', 'update selected branch'], remoteDir);

    const changes: ProjectGitRuntimeChange[] = [];
    const result = await fetchSelectedProjectGitBranch({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      // A pull is one of the two moments the daemon brings the runner up to
      // origin; the task directory keeps its own sparse state.
      refreshRuntimeRunner: () => refreshFixtureRunner({
        metadata: branchMetadata('feature/one', remoteDir),
        projectId,
        projectsRoot,
        dataDir,
      }, changes),
    });

    expect(result.upstreamCommit)
      .toBe(await git(['rev-parse', 'refs/heads/feature/one'], remoteDir));
    expect(await readContextReadme()).toBe('feature/one updated\n');
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      updatedPaths: ['README.md'],
      mergedPaths: [],
      conflictedPaths: [],
      removedPaths: [],
    });
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await git(['status', '--porcelain'], worktreeRoot)).toBe('');
  });

  it('advances this task runner for a new commit with the same tree', { timeout: 120_000 }, async () => {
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
    const contextPath = await ensureProjectGitRuntimeCheckout({
      metadata: branchMetadata('feature/same-tree', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const previousCommit = await git(['rev-parse', 'HEAD'], contextPath!);

    await git(['commit', '--allow-empty', '-m', 'same tree commit'], seedDir);
    await git(['push', 'origin', 'feature/same-tree:refs/heads/feature/same-tree'], seedDir);
    const nextCommit = await git(['rev-parse', 'HEAD'], seedDir);

    await fetchSelectedProjectGitBranch({
      metadata: branchMetadata('feature/same-tree', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      refreshRuntimeRunner: () => refreshFixtureRunner({
        metadata: branchMetadata('feature/same-tree', remoteDir),
        projectId,
        projectsRoot,
        dataDir,
      }),
    });

    expect(nextCommit).not.toBe(previousCommit);
    expect(await git(['rev-parse', 'HEAD'], contextPath!)).toBe(nextCommit);
  });

  it('keeps the runner path short under a long data directory', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const targetLength = Math.max(root.length + 2, 78);
    const dataDir = path.join(root, 'd'.repeat(targetLength - root.length - 1));
    await mkdir(dataDir, { recursive: true });
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/long-path');
    const projectId = 'git-workspace-long-path';
    const worktreeAdds: string[][] = [];
    beforeGitCommand = async (args) => {
      if (args?.[0] === 'worktree' && args[1] === 'add') worktreeAdds.push([...args]);
    };

    const runnerPath = await ensureProjectGitRuntimeCheckout({
      metadata: branchMetadata('feature/long-path', remoteDir),
      projectId,
      projectsRoot: path.join(dataDir, 'projects'),
      dataDir,
    });

    expect(runnerPath!.length).toBeLessThan(220);
    expect(path.basename(runnerPath!)).toBe(projectId);
    expect(path.basename(path.dirname(runnerPath!))).toMatch(/^[a-z2-7]{16}$/u);
    expect(path.basename(path.dirname(path.dirname(path.dirname(runnerPath!)))))
      .toMatch(/^[a-z2-7]{16}$/u);
    expect(worktreeAdds.some((args) => args.includes('--no-checkout')
      && args.at(-2) === runnerPath)).toBe(true);
    expect(await currentBranch(runnerPath!)).toBe('HEAD');
    expect((await readFile(path.join(runnerPath!, 'README.md'), 'utf8')).trim())
      .toBe('feature/long-path');
  });

  it('serializes concurrent preparation for the same workspace', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/race');
    const projectId = 'git-workspace-race';
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');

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
      branch: 'feature/race',
      selectedBranch: 'feature/race',
      worktreeCreated: true,
    });
    expect(second).toMatchObject({
      branch: 'feature/race',
      selectedBranch: 'feature/race',
      worktreeCreated: false,
    });
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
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

    const first = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/one', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
    expect(first).toEqual({
      gitDir: path.join(worktreeRoot, '.git'),
      worktreeRoot,
      targetDir: worktreeRoot,
      branch: 'feature/one',
      selectedBranch: 'feature/one',
      worktreeCreated: true,
    });
    await expect(stat(gitContextRunnerPath(
      dataDir,
      remoteDir,
      'feature/one',
      projectId,
    ))).rejects.toThrow();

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
      branch: 'feature/one',
      selectedBranch: 'feature/one',
      worktreeCreated: false,
    });

    const third = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/two', remoteDir),
      projectId: 'other-task',
      projectsRoot,
      dataDir,
    });
    expect(third?.branch).toBe('feature/two');
    expect(await currentBranch(third!.worktreeRoot)).toBe('HEAD');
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
    expect(await currentBranch(second!.worktreeRoot)).toBe('HEAD');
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

  it('keeps existing task process storage when activating a worktree', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-process-storage';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
    const processRoot = path.join(worktreeRoot, '.od-process', 'run-1');
    await mkdir(processRoot, { recursive: true });
    await writeFile(path.join(processRoot, 'command.json'), '{}\n', 'utf8');
    // Files stranded in a worktree that never received Git metadata are
    // merged back instead of being deleted.

    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      preferLocalReference: true,
    });

    expect(result?.worktreeRoot).toBe(worktreeRoot);
    // Process storage belongs to the task root, so the stranded copy lands
    // beside `.worktree` instead of inside the rebuilt worktree.
    expect((await stat(path.join(outerRoot, '.od-process', 'run-1', 'command.json'))).isFile()).toBe(true);
    await expect(stat(path.join(worktreeRoot, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(['check-ignore', '.od-process/run-1/command.json'], worktreeRoot))
      .toBe('.od-process/run-1/command.json');
  });

  it('never copies outer process storage into a new worktree', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-outer-process-storage';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(path.join(outerRoot, '.od-process', 'run-1'), { recursive: true });
    await writeFile(path.join(outerRoot, '.od-process', 'run-1', 'command.json'), '{}\n', 'utf8');
    await mkdir(path.join(outerRoot, '.file-versions', 'digest'), { recursive: true });
    await writeFile(
      path.join(outerRoot, '.file-versions', 'digest', '0001-version.html'),
      '<html></html>\n',
      'utf8',
    );

    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      preferLocalReference: true,
    });

    expect(result?.worktreeRoot).toBe(worktreeRoot);
    // Both entries keep their fixed home in the task root.
    expect(await readFile(path.join(outerRoot, '.od-process', 'run-1', 'command.json'), 'utf8')).toBe('{}\n');
    expect(await readFile(path.join(outerRoot, '.file-versions', 'digest', '0001-version.html'), 'utf8'))
      .toBe('<html></html>\n');
    await expect(stat(path.join(worktreeRoot, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(worktreeRoot, '.file-versions'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(['status', '--porcelain'], worktreeRoot)).toBe('');
  });

  it('rebuilds a partial nested worktree that has invalid Git metadata', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-partial-nested';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, '.git'), 'not a gitdir pointer\n', 'utf8');
    await mkdir(outerRoot, { recursive: true });
    await writeFile(path.join(outerRoot, 'hdw-latest.md'), 'pulled\n', 'utf8');

    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      preferLocalReference: true,
    });

    expect(result?.worktreeRoot).toBe(worktreeRoot);
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await readFile(path.join(worktreeRoot, 'hdw-latest.md'), 'utf8')).toBe('pulled\n');
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
  });

  it('rebuilds a nested worktree without creating a runner', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-runner-before-rebuild';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(worktreeRoot, { recursive: true });
    await writeFile(path.join(worktreeRoot, '.git'), 'not a gitdir pointer\n', 'utf8');
    await mkdir(outerRoot, { recursive: true });
    await writeFile(path.join(outerRoot, 'hdw-latest.md'), 'pulled\n', 'utf8');

    const runnerRoot = gitContextRunnerPath(dataDir, remoteDir, 'main', projectId);
    let runnerWasAdded = false;
    beforeGitCommand = async (args) => {
      if (args?.[0] === 'worktree' && args[1] === 'add' && args.includes(runnerRoot)) {
        runnerWasAdded = true;
      }
    };
    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      preferLocalReference: true,
    });

    expect(result?.worktreeRoot).toBe(worktreeRoot);
    expect(runnerWasAdded).toBe(false);
    await expect(stat(runnerRoot)).rejects.toThrow();
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await readFile(path.join(worktreeRoot, 'hdw-latest.md'), 'utf8')).toBe('pulled\n');
  });

  it('keeps pre-existing task output when the first pull attaches the worktree', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/prebuilt');
    const projectId = 'git-workspace-prebuilt';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    const metadata = pendingMetadata('feature/prebuilt', remoteDir);
    await mkdir(path.join(outerRoot, 'dist'), { recursive: true });
    await writeFile(path.join(outerRoot, 'dist', 'index.html'), '<html></html>\n', 'utf8');
    await writeFile(path.join(outerRoot, '.cover.png'), 'cover\n', 'utf8');

    // The strict default still refuses to adopt a task root it does not know.
    await expect(prepareProjectGitWorktree({
      metadata, projectId, projectsRoot, dataDir,
    })).rejects.toThrow('task directory already contains files outside Git metadata');

    const result = await fetchSelectedProjectGitBranch({
      metadata, projectId, projectsRoot, dataDir,
    });

    expect(result.upstreamCommit)
      .toBe(await git(['rev-parse', 'refs/heads/feature/prebuilt'], remoteDir));
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await readFile(path.join(worktreeRoot, 'dist', 'index.html'), 'utf8'))
      .toBe('<html></html>\n');
    await expect(stat(path.join(worktreeRoot, '.cover.png'))).rejects.toThrow();
    expect(await readFile(path.join(outerRoot, '.cover.png'), 'utf8')).toBe('cover\n');
    const status = await git(['status', '--porcelain'], worktreeRoot);
    expect(status).not.toContain('?? dist/');
    expect(status).not.toContain('.cover.png');
    expect((await readdir(outerRoot)).sort()).toEqual(['.cover.png', '.worktree']);
  });

  it('sweeps files written into the task root while the worktree is being attached', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-late-writer';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(path.join(outerRoot, 'dist'), { recursive: true });
    await writeFile(path.join(outerRoot, 'dist', 'index.html'), '<html></html>\n', 'utf8');
    const lateCover = path.join(outerRoot, '.cover.png');
    let worktreeAddAttempts = 0;
    // A daemon writer can create a cover in the pending task root right
    // before `git worktree add` runs. The outer root keeps daemon-owned cover
    // files, so the late file must survive without a second attach attempt.
    beforeGitCommand = async (args) => {
      if (args?.[0] !== 'worktree' || args[1] !== 'add' || !args.includes(worktreeRoot)) return;
      worktreeAddAttempts += 1;
      if (worktreeAddAttempts === 1) await writeFile(lateCover, 'late cover\n', 'utf8');
    };

    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      preferLocalReference: true,
      preserveExistingFiles: true,
    });

    expect(worktreeAddAttempts).toBe(1);
    expect(result?.worktreeCreated).toBe(true);
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await readFile(path.join(worktreeRoot, 'dist', 'index.html'), 'utf8'))
      .toBe('<html></html>\n');
    await expect(stat(path.join(worktreeRoot, '.cover.png'))).rejects.toThrow();
    expect(await readFile(lateCover, 'utf8')).toBe('late cover\n');
    const status = await git(['status', '--porcelain'], worktreeRoot);
    expect(status).not.toContain('?? dist/');
    expect(status).not.toContain('.cover.png');
    expect((await readdir(projectsRoot)).filter((name) => name.includes('.git-prepare-')))
      .toEqual([]);
  });

  it('settles cloud-pulled content on the linked branch without a task branch', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pulled');
    const projectId = 'git-workspace-pulled';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(outerRoot, { recursive: true });
    await writeFile(path.join(outerRoot, 'pulled.md'), 'pulled\n', 'utf8');

    const result = await settlePulledProjectGitWorktree({
      metadata: branchMetadata('feature/pulled', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      worktreeRoot,
      targetDir: worktreeRoot,
      branch: 'feature/pulled',
      selectedBranch: 'feature/pulled',
    });
    await expect(stat(path.join(result!.targetDir, 'README.md'))).rejects.toThrow();
    expect((await stat(path.join(worktreeRoot, 'pulled.md'))).isFile()).toBe(true);
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot))
      .toBe(await git(['rev-parse', 'refs/heads/feature/pulled'], seedDir));
    const runnerRoot = gitContextRunnerPath(dataDir, remoteDir, 'feature/pulled', projectId);
    await expect(stat(runnerRoot)).rejects.toThrow();
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
  });

  it('settles on the linked branch when a legacy remote task branch exists', { timeout: 180_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/base');
    const projectId = 'git-workspace-remote-task';

    // A legacy task branch from another machine must not replace the linked branch.
    await pushBranch(seedDir, `feature/hd_${projectId}`);

    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(outerRoot, { recursive: true });
    await writeFile(path.join(outerRoot, 'hdw-latest.md'), 'hdw\n', 'utf8');

    const result = await settlePulledProjectGitWorktree({
      metadata: branchMetadata('feature/base', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result).toMatchObject({
      branch: 'feature/base',
      selectedBranch: 'feature/base',
    });
    expect((await stat(path.join(worktreeRoot, 'hdw-latest.md'))).isFile()).toBe(true);
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await git(
      ['rev-parse', 'HEAD'],
      worktreeRoot,
    )).toBe(await git(['rev-parse', 'refs/heads/feature/base'], seedDir));
  });

  it('rebuilds .git on the latest linked branch when the shared cache already exists', { timeout: 180_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/base');
    const projectId = 'git-workspace-cache-rebuild';
    const metadata = branchMetadata('feature/base', remoteDir);

    await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    await git(['commit', '--allow-empty', '-m', 'advance the linked branch'], seedDir);
    await git(['push', 'origin', 'feature/base:refs/heads/feature/base'], seedDir);
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
    await rm(path.join(worktreeRoot, '.git'), { recursive: true, force: true });
    await writeFile(path.join(worktreeRoot, 'hdw-latest.md'), 'hdw\n', 'utf8');

    await expect(settlePulledProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    })).resolves.toMatchObject({ branch: 'feature/base', selectedBranch: 'feature/base' });

    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect((await stat(path.join(worktreeRoot, 'hdw-latest.md'))).isFile()).toBe(true);
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot))
      .toBe(await git(['rev-parse', 'refs/heads/feature/base'], seedDir));
  });

  it('keeps the existing worktree HEAD and HDW content when its linked branch advances', { timeout: 180_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/base');
    const projectId = 'git-workspace-existing-task';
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
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
    const initialHead = await git(['rev-parse', 'HEAD'], worktreeRoot);
    await git(['commit', '--allow-empty', '-m', 'advance the linked branch'], seedDir);
    await git(['push', 'origin', 'feature/base:refs/heads/feature/base'], seedDir);
    await writeFile(path.join(worktreeRoot, 'README.md'), 'hdw\n', 'utf8');
    await writeFile(path.join(worktreeRoot, 'hdw-latest.md'), 'hdw\n', 'utf8');

    await expect(settlePulledProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    })).resolves.toMatchObject({ branch: 'feature/base', selectedBranch: 'feature/base' });

    expect((await stat(path.join(worktreeRoot, 'README.md'))).isFile()).toBe(true);
    await expect(readFile(path.join(worktreeRoot, 'README.md'), 'utf8')).resolves.toBe('hdw\n');
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot)).toBe(initialHead);
  });

  it('rebuilds .git for a still-pending branch selection during pull settlement', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/pending-pull');
    const projectId = 'git-workspace-pending-pull';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(outerRoot, { recursive: true });
    await writeFile(path.join(outerRoot, 'pulled.md'), 'pulled\n', 'utf8');

    await expect(settlePulledProjectGitWorktree({
      metadata: pendingMetadata('feature/pending-pull', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    })).resolves.toMatchObject({
      worktreeRoot,
      branch: 'feature/pending-pull',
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

    await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/first', first.remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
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
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/first');
    expect(await git(['config', 'od.repositoryUrl'], worktreeRoot)).toBe(first.remoteDir);
    expect((await stat(path.join(outputDir, 'output.md'))).isFile()).toBe(true);
  });

  it('reports a missing selected branch with Chinese Git output and rejects invalid branches', { timeout: 120_000 }, async () => {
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

  it('detaches a legacy task worktree without losing commits or file changes', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-legacy-head';
    const metadata = branchMetadata('main', remoteDir);
    const input = { metadata, projectId, projectsRoot, dataDir };
    const prepared = await prepareProjectGitWorktree(input);
    const worktreeRoot = prepared!.worktreeRoot;
    const legacyBranch = `feature/hd_${projectId}`;
    await git(['switch', '-c', legacyBranch], worktreeRoot);
    const outputPath = path.join(worktreeRoot, 'deliverable.md');
    await writeFile(outputPath, 'committed output\n', 'utf8');
    await git(['add', '--sparse', '--', 'deliverable.md'], worktreeRoot);
    await git(['commit', '-m', 'add legacy task output'], worktreeRoot);
    const legacyCommit = await git(['rev-parse', 'HEAD'], worktreeRoot);
    await writeFile(outputPath, 'uncommitted output\n', 'utf8');

    await expect(prepareProjectGitWorktree(input)).resolves.toMatchObject({
      branch: 'main',
      worktreeCreated: false,
    });
    expect(await currentBranch(worktreeRoot)).toBe('HEAD');
    expect(await git(['rev-parse', 'HEAD'], worktreeRoot)).toBe(legacyCommit);
    expect(await readFile(outputPath, 'utf8')).toBe('uncommitted output\n');
  });

  it('upgrades legacy sparse patterns without deleting staged task outputs', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await writeFile(path.join(seedDir, '.gitignore'), 'node_modules\n', 'utf8');
    await git(['add', '.gitignore'], seedDir);
    await git(['commit', '-m', 'add ignore rules'], seedDir);
    await pushBranch(seedDir, 'feature/legacy-sparse-upgrade');
    const projectId = 'git-workspace-legacy-sparse-upgrade';
    const input = {
      metadata: branchMetadata('feature/legacy-sparse-upgrade', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    };
    await prepareProjectGitWorktree(input);
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');

    // Simulate a worktree created before ignore files were materialized.
    await git(['sparse-checkout', 'set', '/.od-no-checkout'], worktreeRoot);
    await mkdir(path.join(worktreeRoot, '.od-skills', 'demo'), { recursive: true });
    await writeFile(path.join(worktreeRoot, '.od-skills', 'demo', 'SKILL.md'), 'skill\n', 'utf8');
    await writeFile(path.join(worktreeRoot, 'index.html'), '<html></html>\n', 'utf8');
    await git(['add', '--sparse', '--no-all', '--', '.'], worktreeRoot);
    expect(await git(['ls-files', '--', '.od-skills', 'index.html'], worktreeRoot))
      .toContain('index.html');

    await expect(prepareProjectGitWorktree(input)).resolves.toMatchObject({
      worktreeCreated: false,
    });
    expect(await readFile(path.join(worktreeRoot, 'index.html'), 'utf8'))
      .toBe('<html></html>\n');
    expect(await readFile(path.join(worktreeRoot, '.od-skills', 'demo', 'SKILL.md'), 'utf8'))
      .toBe('skill\n');
    expect((await stat(path.join(worktreeRoot, '.gitignore'))).isFile()).toBe(true);
    expect(await git(['ls-files', '--', '.od-skills'], worktreeRoot)).toBe('');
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
      .toBe(path.join(projectsRoot, projectId, '.worktree'));
  });

  it('keeps resolving a legacy task root that owns .git directly', async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const projectId = 'git-workspace-legacy-layout';
    const outerRoot = path.join(projectsRoot, projectId);
    await mkdir(outerRoot, { recursive: true });
    await writeFile(path.join(outerRoot, '.git'), 'gitdir: somewhere-else\n', 'utf8');

    expect(resolveProjectDir(projectsRoot, projectId, branchMetadata('main'))).toBe(outerRoot);
  });
});

describe('runner refresh merge semantics', () => {
  it('automatically merges non-overlapping task and origin edits and propagates the pull result', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-clean-merge');
    const taskContent = RUNNER_PAGE_SEED.replace('<h1>one</h1>', '<h1>local</h1>');
    const originContent = RUNNER_PAGE_SEED.replace('<p>three</p>', '<p>origin</p>');
    const expected = RUNNER_PAGE_SEED
      .replace('<h1>one</h1>', '<h1>local</h1>')
      .replace('<p>three</p>', '<p>origin</p>');
    await writeTaskAndRunner(fixture, 'page.html', taskContent);
    await commitOriginPage(fixture, originContent, 'change another line');

    const { changes, result } = await pullRunner(fixture);

    expect(await readNormalized(path.join(fixture.runnerRoot, 'page.html'))).toBe(expected);
    expect(await readNormalized(path.join(fixture.worktreeRoot, 'page.html'))).toBe(expected);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      updatedPaths: [],
      mergedPaths: ['page.html'],
      conflictedPaths: [],
      removedPaths: [],
    });
    expect(result.runnerRefresh).toEqual({
      state: 'refreshed',
      runner: {
        updatedPaths: [],
        mergedPaths: ['page.html'],
        conflictedPaths: [],
        removedPaths: [],
      },
    });
  });

  it('keeps conflict markers and reports exact paths when no safe automatic merge exists', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-conflict');
    await writeTaskAndRunner(
      fixture,
      'page.html',
      RUNNER_PAGE_SEED.replace('<h1>one</h1>', '<h1>local</h1>'),
    );
    await commitOriginPage(
      fixture,
      RUNNER_PAGE_SEED.replace('<h1>one</h1>', '<h1>origin</h1>'),
      'change the same line',
    );

    const { changes, result } = await pullRunner(fixture);
    const runnerContent = await readNormalized(path.join(fixture.runnerRoot, 'page.html'));
    const taskContent = await readNormalized(path.join(fixture.worktreeRoot, 'page.html'));

    expect(runnerContent).toContain('<<<<<<< ours');
    expect(runnerContent).toContain('=======');
    expect(runnerContent).toContain('>>>>>>> theirs');
    expect(taskContent).toBe(runnerContent);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      updatedPaths: [],
      mergedPaths: ['page.html'],
      conflictedPaths: ['page.html'],
      removedPaths: [],
    });
    expect(result.runnerRefresh).toEqual({
      state: 'refreshed',
      runner: {
        updatedPaths: [],
        mergedPaths: ['page.html'],
        conflictedPaths: ['page.html'],
        removedPaths: [],
      },
    });
  });

  it('keeps a task-owned page when origin deletes it', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-origin-delete');
    await writeFile(path.join(fixture.worktreeRoot, 'page.html'), RUNNER_PAGE_SEED, 'utf8');
    await git(['rm', 'page.html'], fixture.remoteDir);
    await git(['commit', '-m', 'delete page'], fixture.remoteDir);

    const { changes, result } = await pullRunner(fixture);

    expect(await readNormalized(path.join(fixture.runnerRoot, 'page.html'))).toBe(RUNNER_PAGE_SEED);
    expect(await readNormalized(path.join(fixture.worktreeRoot, 'page.html'))).toBe(RUNNER_PAGE_SEED);
    expect(changes.flatMap(change => change.removedPaths)).toEqual([]);
    expect(result.runnerRefresh).toEqual({
      state: 'refreshed',
      runner: {
        updatedPaths: [],
        mergedPaths: [],
        conflictedPaths: [],
        removedPaths: [],
      },
    });
    expect(await git(['status', '--porcelain', '--', 'page.html'], fixture.runnerRoot))
      .toContain('page.html');
  });

  it('merges newer origin content into an untouched task-owned copy', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-untouched-task-copy');
    await writeFile(path.join(fixture.worktreeRoot, 'page.html'), RUNNER_PAGE_SEED, 'utf8');
    const originContent = RUNNER_PAGE_SEED.replace('<p>three</p>', '<p>origin</p>');
    await commitOriginPage(
      fixture,
      originContent,
      'change page',
    );

    const { changes, result } = await pullRunner(fixture);

    expect(await readNormalized(path.join(fixture.runnerRoot, 'page.html'))).toBe(originContent);
    expect(await readNormalized(path.join(fixture.worktreeRoot, 'page.html'))).toBe(originContent);
    expect(changes.flatMap(change => change.updatedPaths)).not.toContain('page.html');
    expect(result.runnerRefresh).toEqual({
      state: 'refreshed',
      runner: {
        updatedPaths: [],
        mergedPaths: ['page.html'],
        conflictedPaths: [],
        removedPaths: [],
      },
    });
  });

  it('merges an edited task-owned copy with newer origin content', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-edited-task-copy');
    const taskContent = RUNNER_PAGE_SEED.replace('<h1>one</h1>', '<h1>task</h1>');
    const originContent = RUNNER_PAGE_SEED.replace('<p>three</p>', '<p>origin</p>');
    const expected = RUNNER_PAGE_SEED
      .replace('<h1>one</h1>', '<h1>task</h1>')
      .replace('<p>three</p>', '<p>origin</p>');
    await writeFile(path.join(fixture.worktreeRoot, 'page.html'), taskContent, 'utf8');
    await commitOriginPage(fixture, originContent, 'change another line');

    const { changes, result } = await pullRunner(fixture);

    expect(await readNormalized(path.join(fixture.runnerRoot, 'page.html'))).toBe(expected);
    expect(await readNormalized(path.join(fixture.worktreeRoot, 'page.html'))).toBe(expected);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      updatedPaths: [],
      mergedPaths: ['page.html'],
      conflictedPaths: [],
      removedPaths: [],
    });
    expect(result.runnerRefresh?.state).toBe('refreshed');
  });
});

describe('runner refresh outcome resilience', () => {
  it('reports a no-op runner refresh as refreshed with empty changes', { timeout: 240_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-refresh-noop');

    const { changes, result } = await pullRunner(fixture);

    expect(changes).toEqual([]);
    expect(result.runner).toEqual({
      updatedPaths: [],
      mergedPaths: [],
      conflictedPaths: [],
      removedPaths: [],
    });
    expect(result.runnerRefresh).toEqual({
      state: 'refreshed',
      runner: {
        updatedPaths: [],
        mergedPaths: [],
        conflictedPaths: [],
        removedPaths: [],
      },
    });
  });

  it('keeps a managed pull successful when runner refresh throws', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-refresh-throws');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await fetchSelectedProjectGitBranch({
      metadata: fixture.metadata,
      projectId: fixture.projectId,
      projectsRoot: fixture.projectsRoot,
      dataDir: fixture.dataDir,
      refreshRuntimeRunner: async () => {
        throw new Error(`refresh failed at ${fixture.runnerRoot}`);
      },
    });

    expect(result.upstreamCommit).toBe(await git(['rev-parse', 'HEAD'], fixture.remoteDir));
    expect(result.runnerRefresh?.state).toBe('failed');
    expect(result.runnerRefresh?.error).toContain('retry the managed pull');
    expect(result.runnerRefresh?.error).not.toContain(fixture.runnerRoot);
    expect(result).not.toHaveProperty('runner');
    warn.mockRestore();
  });

  it('keeps a completed refresh result when its result callback throws', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-refresh-result-callback');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let reported: ProjectGitRunnerRefreshResult | undefined;

    await expect(ensureProjectGitRuntimeCheckout({
      metadata: fixture.metadata,
      projectId: fixture.projectId,
      projectsRoot: fixture.projectsRoot,
      dataDir: fixture.dataDir,
      refreshToOrigin: true,
      onRefreshResult: (next) => {
        reported = next;
        throw new Error('refresh result callback failed');
      },
    })).resolves.toBe(fixture.runnerRoot);

    expect(reported).toEqual({
      state: 'refreshed',
      runner: {
        updatedPaths: [],
        mergedPaths: [],
        conflictedPaths: [],
        removedPaths: [],
      },
    });
    warn.mockRestore();
  });

  it('keeps a completed refresh result when its change callback throws', { timeout: 120_000 }, async () => {
    const fixture = await makeRunnerFixture('git-runner-refresh-change-callback');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const originContent = RUNNER_PAGE_SEED.replace('<p>three</p>', '<p>origin</p>');
    await commitOriginPage(fixture, originContent, 'change runner page');
    let reported: ProjectGitRunnerRefreshResult | undefined;

    await expect(ensureProjectGitRuntimeCheckout({
      metadata: fixture.metadata,
      projectId: fixture.projectId,
      projectsRoot: fixture.projectsRoot,
      dataDir: fixture.dataDir,
      refreshToOrigin: true,
      onChanged: () => {
        throw new Error('runner change callback failed');
      },
      onRefreshResult: (next) => {
        reported = next;
      },
    })).resolves.toBe(fixture.runnerRoot);

    expect(await readNormalized(path.join(fixture.runnerRoot, 'page.html'))).toBe(originContent);
    expect(reported).toEqual({
      state: 'refreshed',
      runner: {
        updatedPaths: ['page.html'],
        mergedPaths: [],
        conflictedPaths: [],
        removedPaths: [],
      },
    });
    warn.mockRestore();
  });
});

describe('projectGitWorktreeNeedsRebuild', () => {
  it('recognizes an intact managed task without spawning Git', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/intact');
    const projectId = 'git-workspace-probe-intact';
    const metadata = (await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/intact', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    }))!;
    const commands: string[][] = [];
    beforeGitCommand = async (args) => {
      if (args) commands.push([...args]);
    };

    // Task entry runs this probe for every Git task, so the healthy shape has
    // to be recognized from the filesystem alone.
    await expect(projectGitWorktreeNeedsRebuild({
      metadata,
      projectId,
      projectsRoot,
    })).resolves.toBe(false);
    expect(commands).toEqual([]);
  });

  it('keeps the published preview in place when repair cannot reach the repository', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const projectId = 'offline-preview';
    const metadata = branchMetadata('main', path.join(root, 'missing.git'));
    const dir = resolveProjectDir(projectsRoot, projectId, metadata);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, 'index.html');
    await writeFile(file, '<h1>Published</h1>');
    const before = await stat(file);

    await expect(activateProjectGitWorktreeSelection({
      projectId, metadata, projectsRoot, dataDir,
    })).rejects.toThrow();

    expect(await readFile(file, 'utf8')).toBe('<h1>Published</h1>');
    expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
    expect(await readdir(path.dirname(dir))).toEqual(['.worktree']);
  });

  it('preserves a preview that finishes downloading during the Git fetch', async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'late-preview';
    const metadata = activeMetadata('main', remoteDir);
    const dir = resolveProjectDir(projectsRoot, projectId, metadata);
    beforeGitCommand = async args => {
      if (args?.[0] !== 'fetch') return;
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, 'index.html'), 'Published');
    };
    await activateProjectGitWorktreeSelection({ projectId, metadata, projectsRoot, dataDir });
    expect(await readFile(path.join(dir, 'index.html'), 'utf8')).toBe('Published');
  });

  it('repairs a stranded active task on entry without losing files', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/stranded');
    const projectId = 'git-workspace-probe-stranded';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    const metadata = (await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/stranded', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    }))!;

    // An interrupted sync strands task output beside a `.worktree` that lost
    // its Git metadata.
    await rm(path.join(worktreeRoot, '.git'), { recursive: true, force: true });
    await writeFile(path.join(worktreeRoot, 'output.md'), 'stranded inside\n', 'utf8');
    await mkdir(path.join(outerRoot, 'preview-dist'), { recursive: true });
    await writeFile(
      path.join(outerRoot, 'preview-dist', 'index.html'),
      '<p>stranded</p>\n',
      'utf8',
    );

    await expect(projectGitWorktreeNeedsRebuild({
      metadata,
      projectId,
      projectsRoot,
    })).resolves.toBe(true);

    const repaired = await activateProjectGitWorktreeSelection({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });

    // The selection was already active, so the repair has nothing to persist.
    expect(repaired).toBe(metadata);
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    expect(await readFile(path.join(worktreeRoot, 'output.md'), 'utf8'))
      .toBe('stranded inside\n');
    expect(await readFile(path.join(worktreeRoot, 'preview-dist', 'index.html'), 'utf8'))
      .toBe('<p>stranded</p>\n');
    expect((await readdir(outerRoot)).sort()).toEqual(['.worktree']);
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/stranded');
    await expect(projectGitWorktreeNeedsRebuild({
      metadata,
      projectId,
      projectsRoot,
    })).resolves.toBe(false);
  });

  it('moves process storage out of a healthy worktree on task entry', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/process-repair');
    const projectId = 'git-workspace-process-repair';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    const metadata = (await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/process-repair', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    }))!;

    // An older daemon or an agent left process storage inside the worktree,
    // next to the copy the task root already owns.
    await mkdir(path.join(worktreeRoot, '.od-process', 'run-1'), { recursive: true });
    await writeFile(
      path.join(worktreeRoot, '.od-process', 'run-1', 'command.json'),
      '{"stranded":true}\n',
      'utf8',
    );
    await writeFile(
      path.join(worktreeRoot, '.od-process', 'run-1', 'recovered.txt'),
      'recovered\n',
      'utf8',
    );
    await mkdir(path.join(outerRoot, '.od-process', 'run-1'), { recursive: true });
    await writeFile(
      path.join(outerRoot, '.od-process', 'run-1', 'command.json'),
      '{"authoritative":true}\n',
      'utf8',
    );
    await mkdir(path.join(worktreeRoot, '.file-versions', 'digest'), { recursive: true });
    await writeFile(
      path.join(worktreeRoot, '.file-versions', 'digest', '0001-version.html'),
      '<html></html>\n',
      'utf8',
    );

    const repaired = await activateProjectGitWorktreeSelection({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });

    // The task was healthy, so entry repairs process storage without
    // rebuilding the worktree or persisting a new selection.
    expect(repaired).toBe(metadata);
    expect(await readFile(path.join(outerRoot, '.od-process', 'run-1', 'command.json'), 'utf8'))
      .toBe('{"authoritative":true}\n');
    expect(await readFile(path.join(outerRoot, '.od-process', 'run-1', 'recovered.txt'), 'utf8'))
      .toBe('recovered\n');
    expect(await readFile(path.join(outerRoot, '.file-versions', 'digest', '0001-version.html'), 'utf8'))
      .toBe('<html></html>\n');
    await expect(stat(path.join(worktreeRoot, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(worktreeRoot, '.file-versions'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/process-repair');
    await expect(projectGitWorktreeNeedsRebuild({ metadata, projectId, projectsRoot })).resolves.toBe(false);
  });

  it('leaves process storage in place while a run still writes into it', async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const projectId = 'git-workspace-process-busy';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(path.join(worktreeRoot, '.od-process', 'run-1'), { recursive: true });
    await writeFile(path.join(worktreeRoot, '.od-process', 'run-1', 'command.json'), '{}\n', 'utf8');
    await mkdir(path.join(worktreeRoot, '.file-versions', 'digest'), { recursive: true });
    await writeFile(
      path.join(worktreeRoot, '.file-versions', 'digest', '0001-version.html'),
      '<html></html>\n',
      'utf8',
    );

    await relocateProjectGitWorktreeProcessEntries({
      projectsRoot,
      projectId,
      metadata: activeMetadata('main', 'https://example.com/team/repo.git'),
      isProcessStorageBusy: () => true,
    });

    // The next entry retries the busy entry instead of pulling files out from
    // under a live Run.
    expect(await readFile(path.join(worktreeRoot, '.od-process', 'run-1', 'command.json'), 'utf8'))
      .toBe('{}\n');
    await expect(stat(path.join(outerRoot, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(path.join(outerRoot, '.file-versions', 'digest', '0001-version.html'), 'utf8'))
      .toBe('<html></html>\n');
    await expect(stat(path.join(worktreeRoot, '.file-versions'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects a strict preparation without touching a leftover worktree', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { remoteDir } = await makeBareRemote(dataDir);
    const projectId = 'git-workspace-probe-strict';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await mkdir(path.join(worktreeRoot, 'stranded'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'stranded', 'file.md'), 'stranded\n', 'utf8');
    await mkdir(path.join(outerRoot, 'dist'), { recursive: true });
    await writeFile(path.join(outerRoot, 'dist', 'index.html'), '<html></html>\n', 'utf8');

    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('main', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
      preferLocalReference: true,
    })).rejects.toThrow('task directory already contains files outside Git metadata');

    // The rejection happens before any mutation, so nothing was moved or lost.
    expect(await readFile(path.join(worktreeRoot, 'stranded', 'file.md'), 'utf8'))
      .toBe('stranded\n');
    expect(await readFile(path.join(outerRoot, 'dist', 'index.html'), 'utf8'))
      .toBe('<html></html>\n');
    await expect(stat(path.join(worktreeRoot, '.git'))).rejects.toThrow();
  });

  it('keeps a worktree bound to another selection locked', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/first');
    await pushBranch(seedDir, 'feature/next');
    const projectId = 'git-workspace-probe-foreign';
    const outerRoot = path.join(projectsRoot, projectId);
    const worktreeRoot = path.join(outerRoot, '.worktree');
    await activateProjectGitWorktreeSelection({
      metadata: pendingMetadata('feature/first', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    });
    // Output stranded beside `.worktree` makes the shape suspicious, but the
    // selection markers prove the worktree belongs to another binding.
    await writeFile(path.join(outerRoot, 'stranded.md'), 'stranded\n', 'utf8');

    await expect(projectGitWorktreeNeedsRebuild({
      metadata: activeMetadata('feature/next', remoteDir),
      projectId,
      projectsRoot,
    })).resolves.toBe(false);
    await expect(prepareProjectGitWorktree({
      metadata: activeMetadata('feature/next', remoteDir),
      projectId,
      projectsRoot,
      dataDir,
    })).rejects.toThrow('managed git workspace selection is locked after creation');
    expect(await git(['config', 'od.selectedBranch'], worktreeRoot)).toBe('feature/first');
    expect(await readFile(path.join(outerRoot, 'stranded.md'), 'utf8')).toBe('stranded\n');
  });

  it('leaves a legacy task root that owns .git alone', async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const projectId = 'git-workspace-probe-legacy';
    const outerRoot = path.join(projectsRoot, projectId);
    await mkdir(outerRoot, { recursive: true });
    await writeFile(path.join(outerRoot, '.git'), 'gitdir: somewhere-else\n', 'utf8');
    await writeFile(path.join(outerRoot, 'index.html'), '<html></html>\n', 'utf8');
    const commands: string[][] = [];
    beforeGitCommand = async (args) => {
      if (args) commands.push([...args]);
    };

    await expect(projectGitWorktreeNeedsRebuild({
      metadata: activeMetadata('main', 'https://example.com/team/repo.git'),
      projectId,
      projectsRoot,
    })).resolves.toBe(false);
    expect(commands).toEqual([]);
  });

  it('reports the shapes task entry has to settle', async () => {
    const dataDir = await makeDataRoot();
    const projectsRoot = path.join(dataDir, 'projects');
    const repositoryUrl = 'https://example.com/team/repo.git';

    // A task without a managed Git binding never owes a worktree.
    await expect(projectGitWorktreeNeedsRebuild({
      metadata: { kind: 'prototype' } as unknown as ProjectMetadata,
      projectId: 'git-workspace-probe-unbound',
      projectsRoot,
    })).resolves.toBe(false);
    // A deferred selection has not built its worktree at all.
    await expect(projectGitWorktreeNeedsRebuild({
      metadata: pendingMetadata('main', repositoryUrl),
      projectId: 'git-workspace-probe-pending',
      projectsRoot,
    })).resolves.toBe(true);
    // An active selection whose `.worktree` is missing has to be rebuilt.
    await expect(projectGitWorktreeNeedsRebuild({
      metadata: activeMetadata('main', repositoryUrl),
      projectId: 'git-workspace-probe-missing',
      projectsRoot,
    })).resolves.toBe(true);
    // An unsafe task id never resolves to a directory.
    await expect(projectGitWorktreeNeedsRebuild({
      metadata: activeMetadata('main', repositoryUrl),
      projectId: '../escape',
      projectsRoot,
    })).resolves.toBe(false);
    // A `.git` pointer whose admin directory is gone is a broken worktree.
    const danglingRoot = path.join(projectsRoot, 'git-workspace-probe-dangling', '.worktree');
    await mkdir(danglingRoot, { recursive: true });
    await writeFile(path.join(danglingRoot, '.git'), 'gitdir: ../.git/worktrees/gone\n', 'utf8');
    await expect(projectGitWorktreeNeedsRebuild({
      metadata: activeMetadata('main', repositoryUrl),
      projectId: 'git-workspace-probe-dangling',
      projectsRoot,
    })).resolves.toBe(true);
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
    expect(hint).toContain('git push origin HEAD:refs/heads/feature/output');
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

  it('reads repository context from git-object-cache without using the runtime directory as context', () => {
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/object-context'),
      'git-workspace-object-context',
      undefined,
      true,
    );

    expect(hint).toContain('Repository context rule (system rule)');
    expect(hint).toContain('shared Git object cache (git-object-cache) exposed through this task worktree');
    expect(hint).toContain('The runtime directory is a platform-managed runtime worktree');
    expect(hint).toContain('the platform may keep updated to the latest repository and task-workspace state');
    expect(hint).toContain('never commit code through it');
    expect(hint).toContain('git ls-tree -r --name-only <revision>');
    expect(hint).toContain('git show <revision>:<path>');
    expect(hint).toContain('git cat-file');
    expect(hint).toContain('git grep <pattern> <revision> -- <path>');
    expect(hint).toContain('refs/remotes/origin/feature/object-context');
    expect(hint).toContain('Do not create or request a runtime directory to read repository context, edit source, or perform Git operations');
    expect(hint).toContain('the platform owns its lifecycle and updates it with the latest repository and task-workspace state');
    expect(hint).toContain('Repository source edit rule (system rule)');
    expect(hint).toContain('Task worktree Git authority rule (system rule)');
    expect(hint).toContain('Git freshness, conflict handling, commits, and pushes are calculated only from the shared Git object cache (git-object-cache) plus this task worktree');
    expect(hint).toContain('Git integration rule (system rule)');
    expect(hint).toContain('a managed pull or refresh integrates incoming origin changes with task-owned paths using git-object-cache and the task worktree');
    expect(hint).toContain('write each changed or added repository file to the task directory');
    expect(hint).toContain('Once the final task code state is settled, the platform promptly synchronizes the latest task code to the runtime directory');
    expect(hint).not.toContain('does not participate in Git operations');
    expect(hint).not.toContain('does not perform Git operations');
    expect(hint).not.toContain('This task has a platform-managed runtime directory at');
    expect(hint).not.toContain('Runtime synchronization rule (system rule)');
    expect(hint).not.toContain('The runtime directory is both the runtime environment and the repository context source');
    expect(hint).not.toContain('Inspect the linked-branch runtime checkout first');
  });

  it('keeps conversation-only Git guidance mode-independent', () => {
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/chat'),
      'git-workspace-chat',
      path.join('data-root', 'context'),
      false,
    );

    expect(hint).toContain('Managed Git binding rule');
    expect(hint).toContain('This request is conversation-only');
    expect(hint).toContain('do not initialize or use a Git worktree');
    expect(hint).toContain('do not run Vue inspection');
    expect(hint).not.toContain('Managed Git workspace rule');
    expect(hint).not.toContain('git push origin');
    expect(hint).not.toContain('read-only reference checkout');
    expect(hint).not.toContain('runners/git-workspace-chat');
    expect(hint).not.toContain('Repository freshness rule');
    expect(hint).not.toContain('od project git pull');
  });

  it('renders workspace guidance when a chat request needs repository work', () => {
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/chat-work'),
      'git-workspace-chat-work',
      path.join('data-root', 'context'),
      true,
    );

    expect(hint).toContain('Managed Git workspace rule');
    expect(hint).toContain('git push origin HEAD:refs/heads/feature/chat-work');
    expect(hint).toContain('git-context-cache');
    expect(hint).toContain('This task has a platform-managed runtime directory at');
    expect(hint).toContain('The runtime directory is a platform-managed runtime worktree for dependency installation, compilation, builds, previews, and development servers');
    expect(hint).toContain('The platform may update it to the latest repository and task-workspace state');
    expect(hint).toContain('you must never commit code through it or inspect or edit it to decide or settle Git state');
    expect(hint).not.toContain('does not perform Git operations');
    expect(hint).not.toContain('read-only reference checkout');
    expect(hint).toContain('Use git fetch rather than raw git pull');
    expect(hint).toContain('Judge the user\'s actual intent before repository work');
    expect(hint).toContain('An explicit Git operation');
    expect(hint).toContain('Repository freshness rule (system rule)');
    expect(hint).toContain(
      'proactively run the managed `od project git pull <projectId> --json` once',
    );
    expect(hint).toContain('git-object-cache');
    expect(hint).toContain('Runtime synchronization rule (system rule)');
    expect(hint).toContain('Git state is calculated from git-object-cache and this task worktree first');
    expect(hint).toContain('after the final task code state is determined it promptly synchronizes the latest task code there');
    expect(hint).toContain('Do not pull for conversation-only requests');
    expect(hint).toContain('do not repeat a successful pull within the same task flow');
    expect(hint).toContain('Managed Git conflict rule (system rule)');
    expect(hint).toContain('`error.details.runnerRefresh.runner.conflictedPaths`');
    expect(hint).toContain('`GIT_RUNNER_CONFLICT`');
    expect(hint).toContain(
      'must resolve every listed path immediately instead of asking the user to choose',
    );
    expect(hint).toContain('Runtime synchronization gate rule (system rule)');
    expect(hint).toContain('`runnerRefresh.state === "failed"`');
    expect(hint).toContain('Retry the same managed command');
    expect(hint).toContain('`GIT_RUNNER_NOT_READY`');
    expect(hint).toContain('`GIT_RUNNER_WRITEBACK_INCOMPLETE`');
    expect(hint).toContain('Do not inspect the runtime directory to infer state');
  });

  it('describes the task worktree and runtime directory boundary', () => {
    const projectId = 'git-workspace-runtime';
    const runtimeRoot = path.join('data-root', 'git-context-cache', 'repo', 'runners', 'branch', projectId);
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/service'),
      projectId,
      runtimeRoot,
      true,
    );

    expect(hint).toContain('Task directory boundary (system rule)');
    expect(hint).toContain('the task directory is a sparse Git worktree and the authority for this task\'s final repository code state');
    expect(hint).toContain('only repository files modified by this task, build outputs, and other artifacts produced by this task conversation');
    expect(hint).toContain('Never clone or materialize a full repository checkout there, and never populate base repository files merely for context');
    expect(hint).toContain('Never run dependency installation, compilation, build, preview, or development-server commands in the task directory');
    expect(hint).toContain('This task has a platform-managed runtime directory at');
    expect(hint).toContain(JSON.stringify(runtimeRoot));
    expect(hint).toContain('runners/<branchHash>/<projectId>');
    expect(hint).toContain('The runtime directory is a platform-managed runtime worktree for dependency installation, compilation, builds, previews, and development servers');
    expect(hint).toContain('you must never commit code through it or inspect or edit it to decide or settle Git state');
    expect(hint).toContain('Read repository context from git-object-cache plus the task directory');
    expect(hint).toContain('must never be created or recreated manually');
    expect(hint).toContain('Never read or write another task\'s runtime directory');
    expect(hint).toContain('For repository reading, source editing, and Git operations, use git-object-cache and this task worktree only');
    expect(hint).toContain('never inspect the runtime directory to decide Git state, never commit through it, never edit it to resolve Git conflicts');
    expect(hint).toContain('never manually copy task files into it, and never rely on a runtime writeback');
    expect(hint).toContain('once the final task code state is settled it promptly synchronizes the latest task code there for execution');
    expect(hint).not.toContain('first copy every modified and untracked task file');
    expect(hint).toContain('build registration publishes the runtime directory\'s root `preview-dist` directory to the task directory\'s `preview-dist`');
    expect(hint).toContain('Compiled deliverables always live in `preview-dist/index.html` at the task root');
    expect(hint).toContain('never the delivery location');
    expect(hint).toContain('Never write to another task\'s runtime directory');
    expect(hint).toContain('Runtime synchronization rule (system rule)');
    expect(hint).toContain('Git state is calculated from git-object-cache and this task worktree first');
    expect(hint).toContain('runtime-directory contents are not an input to that calculation');
    expect(hint).toContain('after the final task code state is determined it promptly synchronizes the latest task code there');
    expect(hint).toContain('Managed Git operations never create or update another task\'s runtime directory');
    expect(hint).toContain('Managed Git conflict rule (system rule)');
    expect(hint).toContain(
      'exact unresolved paths in `error.details.runnerRefresh.runner.conflictedPaths`',
    );
    expect(hint).toContain('`GIT_RUNNER_CONFLICT`');
    expect(hint).toContain(
      'must resolve every listed path immediately instead of asking the user to choose',
    );
    expect(hint).toContain('Resolve each path in the task worktree at the same repository-relative path');
    expect(hint).toContain('Do not read, compare, edit, or synchronize the runtime directory to derive a resolution');
    expect(hint).toContain('Runtime synchronization gate rule (system rule)');
    expect(hint).toContain('`runnerRefresh.state === "failed"`');
    expect(hint).toContain('`GIT_RUNNER_NOT_READY`');
    expect(hint).toContain('`GIT_RUNNER_WRITEBACK_INCOMPLETE`');
    expect(hint).toContain('`error.details.runnerWriteback`');
    expect(hint).toContain('never use raw git pull, merge, rebase, reset, checkout, restore, commit, push, or stash inside it');
    expect(hint).toContain('Never create a service directory inside the task directory');
    expect(hint).not.toContain('read-only reference checkout');
  });

  it('gives agents the configured repository address', () => {
    const hint = renderProjectGitWorktreeHint(
      branchMetadata('feature/repository-hint', 'git@git.example.com:team/repo.git'),
      'git-workspace-repository-hint',
    );

    expect(hint).toContain(JSON.stringify('git@git.example.com:team/repo.git'));
    expect(hint).not.toContain('https://git.example.com');
  });

  it('names a prompt address in place of the configured one', () => {
    const metadata = branchMetadata('feature/repository-override', 'git@git.example.com:team/repo.git');
    const workspaceHint = renderProjectGitWorktreeHint(
      metadata,
      'git-workspace-repository-override',
      undefined,
      true,
      'https://git.example.com/team/repo.git',
    );
    const conversationHint = renderProjectGitWorktreeHint(
      metadata,
      'git-workspace-repository-override',
      undefined,
      false,
      'https://git.example.com/team/repo.git',
    );

    expect(workspaceHint).toContain(JSON.stringify('https://git.example.com/team/repo.git'));
    expect(conversationHint).toContain(JSON.stringify('https://git.example.com/team/repo.git'));
    expect(workspaceHint).not.toContain('git@git.example.com');
    expect(conversationHint).not.toContain('git@git.example.com');
  });
});

describe('renderProjectGitWorktreeHintForRun', () => {
  const repositoryUrl = 'git@git.example.com:team/repo.git';
  const httpsUrl = 'https://git.example.com/team/repo.git';
  const insteadOf = (target: string): string => `url.${target.replace(/\\/gu, '/')}.insteadOf`;

  it('names the HTTPS address when SSH cannot reach the repository', async () => {
    // The SSH transport fails before any network access.
    useGitConfigEnv([['core.sshCommand', 'false']]);

    const hint = await renderProjectGitWorktreeHintForRun(
      branchMetadata('feature/prompt-unreachable', repositoryUrl),
      'git-workspace-prompt-unreachable',
    );

    expect(hint).toContain(JSON.stringify(httpsUrl));
    expect(hint).not.toContain('git@git.example.com');
  });

  it('keeps the configured SSH address when it reaches the repository', async () => {
    const dataDir = await makeDataRoot();
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/prompt-reachable');
    // The fixture remote answers for the SSH address instead of the network.
    useGitConfigEnv([[insteadOf(remoteDir), repositoryUrl]]);

    const hint = await renderProjectGitWorktreeHintForRun(
      branchMetadata('feature/prompt-reachable', repositoryUrl),
      'git-workspace-prompt-reachable',
    );

    expect(hint).toContain(JSON.stringify(repositoryUrl));
    expect(hint).not.toContain('https://git.example.com');
  });

  it('keeps the configured SSH address when the remote answers without the branch', async () => {
    const dataDir = await makeDataRoot();
    const { remoteDir } = await makeBareRemote(dataDir);
    useGitConfigEnv([[insteadOf(remoteDir), repositoryUrl]]);

    const hint = await renderProjectGitWorktreeHintForRun(
      branchMetadata('feature/prompt-missing', repositoryUrl),
      'git-workspace-prompt-missing',
    );

    expect(hint).toContain(JSON.stringify(repositoryUrl));
    expect(hint).not.toContain('https://git.example.com');
  });

  it('never probes an address that is not SSH', async () => {
    const commands: string[][] = [];
    beforeGitCommand = async (args) => {
      if (args) commands.push([...args]);
    };

    const hint = await renderProjectGitWorktreeHintForRun(
      branchMetadata('feature/prompt-https', httpsUrl),
      'git-workspace-prompt-https',
    );

    expect(hint).toContain(JSON.stringify(httpsUrl));
    expect(commands).toEqual([]);
  });

  it('skips the probe for a task without a managed Git binding', async () => {
    const commands: string[][] = [];
    beforeGitCommand = async (args) => {
      if (args) commands.push([...args]);
    };

    const hint = await renderProjectGitWorktreeHintForRun(
      { kind: 'prototype' } as unknown as ProjectMetadata,
      'git-workspace-prompt-unbound',
    );

    expect(hint).toBe('');
    expect(commands).toEqual([]);
  });
});

describe('SSH remote fallback', () => {
  const repositoryUrl = 'git@git.example.com:team/repo.git';
  const httpsUrl = 'https://git.example.com/team/repo.git';
  const insteadOf = (target: string): string => `url.${target.replace(/\\/gu, '/')}.insteadOf`;

  it.each([
    [repositoryUrl, httpsUrl],
    [httpsUrl, repositoryUrl],
  ])('fetches a new cache when %s fails and %s works', { timeout: 120_000 }, async (configured, fallback) => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/ssh-fallback');
    // Both transports resolve locally, but only the fallback has a repository.
    useGitConfigEnv([
      [insteadOf(path.join(root, 'missing')), configured],
      [insteadOf(remoteDir), fallback],
    ]);

    const projectId = 'git-workspace-ssh-fallback';
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/ssh-fallback', configured),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result?.worktreeCreated).toBe(true);
    expect((await stat(path.join(worktreeRoot, '.git'))).isFile()).toBe(true);
    // The cache keeps the address that worked, so the task worktree shares it.
    const cachePath = repositoryObjectCachePath(dataDir, configured);
    expect(await git(['config', 'remote.origin.url'], cachePath)).toBe(fallback);
    // The configured address is what task metadata and worktree markers keep.
    expect(await git(['config', 'od.repositoryUrl'], worktreeRoot)).toBe(configured);
  });

  it('keeps the configured SSH address when it reaches the repository', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/ssh-reachable');
    const cachePath = await makeSshObjectCache(dataDir, repositoryUrl);
    // The fixture remote answers for the SSH address instead of the network.
    await git(['config', insteadOf(remoteDir), repositoryUrl], cachePath);
    const commands: string[][] = [];
    beforeGitCommand = async (args) => {
      if (args) commands.push([...args]);
    };

    const projectId = 'git-workspace-ssh-reachable';
    const worktreeRoot = path.join(projectsRoot, projectId, '.worktree');
    const result = await prepareProjectGitWorktree({
      metadata: branchMetadata('feature/ssh-reachable', repositoryUrl),
      projectId,
      projectsRoot,
      dataDir,
    });

    expect(result?.worktreeCreated).toBe(true);
    expect(await git(['config', 'remote.origin.url'], cachePath)).toBe(repositoryUrl);
    expect(commands.some((args) => args[0] === 'remote' && args[1] === 'set-url')).toBe(false);
    expect(await git(['config', 'od.repositoryUrl'], worktreeRoot)).toBe(repositoryUrl);
  });

  it('reports the HTTPS failure and restores the configured address when neither works', { timeout: 120_000 }, async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/unreachable');
    const cachePath = await makeSshObjectCache(dataDir, repositoryUrl);
    // SSH cannot reach the host, and the HTTPS address resolves to a directory
    // that is not a repository.
    useGitConfigEnv([
      ['core.sshCommand', 'false'],
      [insteadOf(path.join(root, 'missing.git')), httpsUrl],
    ]);

    await expect(prepareProjectGitWorktree({
      metadata: branchMetadata('feature/unreachable', repositoryUrl),
      projectId: 'git-workspace-ssh-unreachable',
      projectsRoot,
      dataDir,
    })).rejects.toThrow(/does not appear to be a git repository/);
    // A failed fallback leaves `origin` on the configured address.
    expect(await git(['config', 'remote.origin.url'], cachePath)).toBe(repositoryUrl);
  });
});
