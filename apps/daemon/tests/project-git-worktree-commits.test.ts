import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  createProjectGitCommit,
  ensureProjectGitRuntimeCheckout,
  prepareProjectGitWorktree,
  pushProjectGitBranch,
} from '../src/git-workspace.js';
import {
  deleteProjectFile,
  deleteProjectFolder,
  readProjectFile,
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

// `git()` trims stdout, which drops the leading space of the first porcelain
// line and turns an unstaged ` M` into a staged-looking `M`.
async function gitStatusLines(cwd: string): Promise<string[]> {
  const { stdout } = await execFileAsync('git', ['status', '--porcelain'], {
    cwd,
    windowsHide: true,
  });
  return stdout.split(/\r?\n/u).filter(Boolean);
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

  it('resolves root-level process paths in the task root instead of the worktree', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/process-paths');

    const projectId = 'git-process-path-task';
    const metadata = branchMetadata('feature/process-paths', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;
    const outerRoot = path.join(projectsRoot, projectId);

    await writeProjectFile(
      projectsRoot,
      projectId,
      '.od-process/run-1/command.json',
      '{"run":1}\n',
      {},
      metadata,
    );

    // The task root is the fixed home of process storage, so nothing lands in
    // the worktree and nothing reaches the repository.
    expect(await readFile(path.join(outerRoot, '.od-process', 'run-1', 'command.json'), 'utf8'))
      .toBe('{"run":1}\n');
    await expect(stat(path.join(worktreeRoot, '.od-process'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await stagedPaths(worktreeRoot)).toEqual([]);
    expect(await gitStatus(worktreeRoot)).toBe('');

    const read = await readProjectFile(
      projectsRoot,
      projectId,
      '.od-process/run-1/command.json',
      metadata,
    );
    expect(read.buffer.toString('utf8')).toBe('{"run":1}\n');
    expect(read.name).toBe('.od-process/run-1/command.json');

    await renameProjectFile(
      projectsRoot,
      projectId,
      '.od-process/run-1/command.json',
      '.od-process/run-1/renamed.json',
      metadata,
    );
    expect(await readFile(path.join(outerRoot, '.od-process', 'run-1', 'renamed.json'), 'utf8'))
      .toBe('{"run":1}\n');

    await deleteProjectFile(projectsRoot, projectId, '.od-process/run-1/renamed.json', metadata);
    await expect(stat(path.join(outerRoot, '.od-process', 'run-1', 'renamed.json')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    expect(await stagedPaths(worktreeRoot)).toEqual([]);
    expect(await gitStatus(worktreeRoot)).toBe('');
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
    // The build record has to stay in the worktree root, so it is kept out of
    // commits instead of being moved.
    await writeFile(path.join(worktreeRoot, '.od-compiled-artifacts.json'), '{}\n', 'utf8');
    await writeFile(
      path.join(worktreeRoot, '.od-compiled-artifacts.json.inputs.json'),
      '{}\n',
      'utf8',
    );
    await writeFile(path.join(worktreeRoot, 'index.html'), '<p>deliverable</p>', 'utf8');
    expect(await git(['check-ignore', '-v', '.od-process/run-1/command.json'], worktreeRoot))
      .toContain('.od-process');
    expect(await git(['check-ignore', '.od-compiled-artifacts.json'], worktreeRoot))
      .toBe('.od-compiled-artifacts.json');
    expect(await git(['check-ignore', '.od-compiled-artifacts.json.inputs.json'], worktreeRoot))
      .toBe('.od-compiled-artifacts.json.inputs.json');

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

  it('never commits daemon state that has to stay inside the worktree', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/daemon-state');

    const projectId = 'git-daemon-state-task';
    const metadata = branchMetadata('feature/daemon-state', remoteDir);
    const prepared = await prepareProjectGitWorktree({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    const worktreeRoot = prepared!.worktreeRoot;

    // Entries a runtime resolves from the working directory are never moved,
    // so they are excluded from commits by exact name instead.
    const daemonDirectories = [
      '.od-preview',
      '.od-frames',
      '.od-skills',
      '.od-resources',
      '.open-design',
      '.live-artifacts',
      '.od-opencode-a1b2c3',
      'nested/.od-comment-write-d4e5f6',
      // A runtime stages its namespace beside the working directory it was
      // given, so an application root places it below the worktree root.
      'app/.od-preview',
      'app/.od-frames',
      'nested/.od-skills',
      'nested/.od-resources',
      // Any other daemon namespace is process state too, at any depth.
      '.od-run-state',
      'app/.od-whatever',
    ];
    for (const entry of daemonDirectories) {
      const segments = entry.split('/');
      await mkdir(path.join(worktreeRoot, ...segments), { recursive: true });
      await writeFile(
        path.join(worktreeRoot, ...segments, 'state.json'),
        '{}\n',
        'utf8',
      );
    }
    const daemonFiles = [
      '.od-no-checkout',
      '.transcript.jsonl',
      '.transcript.lock',
      '.cover.png',
      '.cover.tmp.png',
      'nested/.od-rename-1-2-index.html.tmp',
      // A daemon state file is process state wherever a runtime wrote it.
      '.od-state.json',
      'nested/.od-session.json',
    ];
    for (const entry of daemonFiles) {
      await writeFile(path.join(worktreeRoot, ...entry.split('/')), '{}\n', 'utf8');
    }
    await writeFile(path.join(worktreeRoot, 'index.html'), '<p>deliverable</p>\n', 'utf8');
    await writeFile(
      path.join(worktreeRoot, 'nested', 'page.html'),
      '<p>nested deliverable</p>\n',
      'utf8',
    );

    for (const ignored of [
      ...daemonDirectories.map((entry) => `${entry}/state.json`),
      ...daemonFiles,
    ]) {
      expect(await git(['check-ignore', ignored], worktreeRoot), ignored).toBe(ignored);
    }

    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'commit deliverables only',
      all: true,
    });

    expect(committed.changedFiles).toBe(2);
    expect((
      await git(['show', '--name-only', '--format=', 'HEAD'], worktreeRoot)
    ).split(/\r?\n/u).filter(Boolean).sort()).toEqual([
      'index.html',
      'nested/page.html',
    ]);
    expect(await gitStatus(worktreeRoot)).toBe('');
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
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata,
      projectId,
      projectsRoot,
      dataDir,
    });
    if (!runner) throw new Error('runner checkout was not prepared');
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
    expect(await git(['rev-parse', 'HEAD'], runner))
      .toBe(committed.commit);
    expect((await readFile(
      path.join(runner, 'workspace-notes.txt'),
      'utf8',
    )).trim()).toBe('captured from the task workspace');
    expect(await git([
      '--git-dir',
      remoteDir,
      'rev-parse',
      `refs/heads/${branch}`,
    ], root)).toBe(remoteCommitBefore);
  }, 120_000);

  it('commits source files but excludes build outputs, agent scratch, and repository-ignored files', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await writeFile(path.join(seedDir, '.gitignore'), '.env.local\nsecret.txt\n', 'utf8');
    await git(['add', '.gitignore'], seedDir);
    await git(['commit', '-m', 'ignore local secrets'], seedDir);
    await pushBranch(seedDir, 'feature/exclude');

    const projectId = 'git-exclude-task';
    const metadata = branchMetadata('feature/exclude', remoteDir);
    const prepared = await prepareProjectGitWorktree({ metadata, projectId, projectsRoot, dataDir });
    const worktreeRoot = prepared!.worktreeRoot;
    // The sparse task worktree materializes ignore files so repository rules apply.
    expect((await readFile(path.join(worktreeRoot, '.gitignore'), 'utf8')).replace(/\r\n/gu, '\n'))
      .toBe('.env.local\nsecret.txt\n');
    expect(await gitStatus(worktreeRoot)).toBe('');

    await mkdir(path.join(worktreeRoot, 'src'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'src', 'app.ts'), 'export const app = 1;\n', 'utf8');
    for (const dir of ['dist', 'preview-dist', 'build', 'output', '.output']) {
      await mkdir(path.join(worktreeRoot, dir), { recursive: true });
      await writeFile(path.join(worktreeRoot, dir, 'bundle.js'), 'compiled\n', 'utf8');
    }
    await mkdir(path.join(worktreeRoot, 'node_modules', 'pkg'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'node_modules', 'pkg', 'index.js'), 'dep\n', 'utf8');
    await mkdir(path.join(worktreeRoot, 'tmp'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'tmp', 'agent-tool.js'), 'scratch\n', 'utf8');
    await writeFile(path.join(worktreeRoot, '.env.local'), 'SECRET=1\n', 'utf8');
    await writeFile(path.join(worktreeRoot, 'secret.txt'), 'token\n', 'utf8');

    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'add app source',
      all: true,
    });

    expect(committed.changedFiles).toBe(1);
    expect(await git(['show', '--name-only', '--format=', 'HEAD'], worktreeRoot)).toBe('src/app.ts');
    expect(await gitStatus(worktreeRoot)).toBe('');
    const ignored = await git([
      'status', '--porcelain', '--ignored', '--',
      'dist', 'preview-dist', 'build', 'output', '.output',
      'node_modules', 'tmp', '.env.local', 'secret.txt',
    ], worktreeRoot);
    expect(ignored.split(/\r?\n/u).filter(Boolean).every(line => line.startsWith('!! '))).toBe(true);
  }, 120_000);

  it('never commits tracked artifact outputs even when the repository already tracks them', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    // Repositories that committed build outputs before the exclude rules
    // existed keep tracking them, and ignore rules do not apply to tracked
    // paths. The commit path must keep them out on its own.
    await mkdir(path.join(seedDir, 'preview-dist'), { recursive: true });
    await writeFile(
      path.join(seedDir, 'preview-dist', 'index.html'),
      '<html>committed</html>\n',
      'utf8',
    );
    await mkdir(path.join(seedDir, 'packages', 'web', 'dist'), { recursive: true });
    await writeFile(
      path.join(seedDir, 'packages', 'web', 'dist', 'bundle.js'),
      'committed bundle\n',
      'utf8',
    );
    await git(['add', '.'], seedDir);
    await git(['commit', '-m', 'track legacy build outputs'], seedDir);
    await pushBranch(seedDir, 'feature/tracked-outputs');

    const projectId = 'git-tracked-outputs-task';
    const metadata = branchMetadata('feature/tracked-outputs', remoteDir);
    const prepared = await prepareProjectGitWorktree({ metadata, projectId, projectsRoot, dataDir });
    const worktreeRoot = prepared!.worktreeRoot;
    // Build registration mirrors the runner's rebuilt outputs into the task root.
    await mkdir(path.join(worktreeRoot, 'preview-dist'), { recursive: true });
    await writeFile(
      path.join(worktreeRoot, 'preview-dist', 'index.html'),
      '<html>rebuilt</html>\n',
      'utf8',
    );
    await mkdir(path.join(worktreeRoot, 'packages', 'web', 'dist'), { recursive: true });
    await writeFile(
      path.join(worktreeRoot, 'packages', 'web', 'dist', 'bundle.js'),
      'rebuilt bundle\n',
      'utf8',
    );
    await mkdir(path.join(worktreeRoot, 'src'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'src', 'app.ts'), 'export const app = 3;\n', 'utf8');

    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'add app source',
      all: true,
    });

    expect(committed.changedFiles).toBe(1);
    expect(await git(['show', '--name-only', '--format=', 'HEAD'], worktreeRoot)).toBe('src/app.ts');
    expect((await git(['show', 'HEAD:preview-dist/index.html'], worktreeRoot)).trim())
      .toBe('<html>committed</html>');
    expect((await git(['show', 'HEAD:packages/web/dist/bundle.js'], worktreeRoot)).trim())
      .toBe('committed bundle');
    expect((await readFile(
      path.join(worktreeRoot, 'preview-dist', 'index.html'),
      'utf8',
    )).trim()).toBe('<html>rebuilt</html>');
    expect(await stagedPaths(worktreeRoot)).toEqual([]);
    expect(await gitStatusLines(worktreeRoot)).toEqual([
      ' M packages/web/dist/bundle.js',
      ' M preview-dist/index.html',
    ]);
  }, 120_000);

  it('fast-forwards the task runner in place after a commit instead of recreating it', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, 'feature/runner-commit');

    const projectId = 'git-runner-commit-task';
    const metadata = branchMetadata('feature/runner-commit', remoteDir);
    const prepared = await prepareProjectGitWorktree({ metadata, projectId, projectsRoot, dataDir });
    const worktreeRoot = prepared!.worktreeRoot;
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    const runnerHeadBefore = await git(['rev-parse', 'HEAD'], runner!);
    await mkdir(path.join(runner!, 'node_modules'), { recursive: true });
    await writeFile(path.join(runner!, 'node_modules', 'installed.txt'), 'deps\n', 'utf8');

    await mkdir(path.join(worktreeRoot, 'src'), { recursive: true });
    await writeFile(path.join(worktreeRoot, 'src', 'app.ts'), 'export const app = 2;\n', 'utf8');
    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'add app source',
      all: true,
      refreshContext: true,
      dataDir,
    });

    expect(committed.commit).not.toBe(runnerHeadBefore);
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(committed.commit);
    expect(await readFile(path.join(runner!, 'src', 'app.ts'), 'utf8')).toContain('app = 2');
    expect(await readFile(path.join(runner!, 'node_modules', 'installed.txt'), 'utf8')).toBe('deps\n');
    expect(await gitStatus(runner!)).toBe('');
    await expect(ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    })).resolves.toBe(runner);
  }, 120_000);

  it('aligns the shared checkout and runner with the pushed commit', async () => {
    const root = await makeDataRoot();
    const dataDir = path.join(root, 'data');
    const projectsRoot = path.join(dataDir, 'projects');
    const branch = 'feature/push-refresh';
    const { seedDir, remoteDir } = await makeBareRemote(dataDir);
    await pushBranch(seedDir, branch);

    const projectId = 'git-push-refresh-task';
    const metadata = branchMetadata(branch, remoteDir);
    const prepared = await prepareProjectGitWorktree({ metadata, projectId, projectsRoot, dataDir });
    const worktreeRoot = prepared!.worktreeRoot;
    const runner = await ensureProjectGitRuntimeCheckout({
      metadata, projectId, projectsRoot, dataDir,
    });
    await writeFile(path.join(worktreeRoot, 'index.html'), '<p>push me</p>\n', 'utf8');
    const committed = await createProjectGitCommit({
      projectId,
      metadata,
      projectsRoot,
      message: 'add task output',
      all: true,
      dataDir,
    });
    expect(await git(['rev-parse', 'HEAD'], runner!)).not.toBe(committed.commit);

    const pushed = await pushProjectGitBranch({
      projectId, metadata, projectsRoot, dataDir,
    });

    expect(pushed.commit).toBe(committed.commit);
    const objectCachePath = await git([
      'rev-parse', '--path-format=absolute', '--git-common-dir',
    ], worktreeRoot);
    expect(await git([
      '--git-dir', objectCachePath, 'rev-parse',
      `refs/heads/${branch}`, `refs/remotes/origin/${branch}`,
    ], root)).toBe(`${committed.commit}\n${committed.commit}`);
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(committed.commit);
    expect(await git(['rev-parse', 'HEAD'], runner!)).toBe(committed.commit);
    expect(await readFile(path.join(runner!, 'index.html'), 'utf8')).toContain('push me');
    expect(await git([
      '--git-dir', remoteDir, 'rev-parse', `refs/heads/${branch}`,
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
