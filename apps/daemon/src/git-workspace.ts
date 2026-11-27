import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type {
  ProjectGitCommitResponse,
  ProjectGitMergeRequestReadinessResponse,
  ProjectGitPushResponse,
  ProjectMetadata,
} from '@open-design/contracts';

import {
  isSafeId,
  resolveProjectDir,
  resolveProjectWorktreeRoot,
  usesProjectGitWorktree,
} from './projects.js';
import { projectGitOutputPathspec } from './project-ignored-dirs.js';
import {
  ensureGitLabMergeRequest,
  GitLabMergeRequestError,
  parseGitCredentialOutput,
  parseGitLabRemote,
  type GitLabRemote,
  type GitLabToken,
} from './project-git-gitlab.js';

const GIT_COMMAND_TIMEOUT_MS = 120_000;
const GIT_CLONE_TIMEOUT_MS = 600_000;
const MANAGED_OUTPUT_MOVE_RETRY_DELAYS_MS = [0, 100, 250, 500];
const GIT_OBJECT_CACHE_DIR_NAME = 'git-object-cache';
const GIT_COMMIT_MESSAGE_MAX_LENGTH = 2_000;

const execFileAsync = promisify(execFile);

const gitObjectCacheOperations = new Map<string, Promise<string | null>>();

export interface PrepareProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
}

export interface PrepareProjectGitWorktreeResult {
  /** The managed repository admin directory, directly below the task root. */
  gitDir: string;
  /** The task directory that owns `.git` and `.hidesign/<projectId>`. */
  worktreeRoot: string;
  /** Daemon-owned project output directory below `.hidesign/<projectId>`. */
  targetDir: string;
  branch: string;
  selectedBranch: string;
  /** True when a new partial clone was initialized; false on an existing one. */
  worktreeCreated: boolean;
}

export interface ActivatePendingProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
}

export interface ProjectGitPullResult {
  projectId: string;
  branch: string;
  selectedBranch: string;
  upstreamCommit: string;
  fetchedAt: string;
}

export interface ProjectGitMergeRequestResult {
  projectId: string;
  branch: string;
  selectedBranch: string;
  commit: string | null;
  changedFiles: number;
  pushed: boolean;
  mergeRequestCreated: boolean;
  mergeRequestUrl: string | null;
}

export interface ProjectGitCommitMessageContext {
  changedFiles: number;
  context: string;
}

export type ProjectGitOperationErrorCode =
  | 'GIT_PUSH_FAILED'
  | 'GIT_MR_CREATE_FAILED'
  | 'GIT_MR_AUTH_REQUIRED';

export class ProjectGitOperationError extends Error {
  constructor(
    message: string,
    readonly code: ProjectGitOperationErrorCode,
  ) {
    super(message);
    this.name = 'ProjectGitOperationError';
  }
}

export const PROJECT_GIT_TASK_BRANCH_PREFIX = 'feature/hd';

type DeferredProjectGitWorktreeState = 'pending' | 'switching';

function isDeferredProjectGitWorktreeState(
  state: unknown,
): state is DeferredProjectGitWorktreeState {
  return state === 'pending' || state === 'switching';
}

function taskBranchFor(projectId: string): string {
  return `${PROJECT_GIT_TASK_BRANCH_PREFIX}_${projectId}`;
}

/**
 * Natural-language Git requests are otherwise free to invent a feature branch.
 * Managed tasks always target their daemon-created task branch, while the
 * user's selected branch remains the read-only MR/PR base.
 */
export function renderProjectGitWorktreeHint(
  metadata: ProjectMetadata | null | undefined,
  projectId: string,
): string {
  if (!usesProjectGitWorktree(metadata) || !isSafeId(projectId)) return '';
  const branch = typeof metadata?.defaultGitBranch?.branch === 'string'
    ? metadata.defaultGitBranch.branch.trim()
    : '';
  const repositoryUrl = typeof metadata?.defaultGitBranch?.repositoryUrl === 'string'
    ? metadata.defaultGitBranch.repositoryUrl.trim()
    : '';
  if (!branch) return '';
  const taskBranch = taskBranchFor(projectId);
  return [
    '',
    '',
    'Managed Git workspace rule:',
    `This project is a sparse partial clone of repository ${JSON.stringify(repositoryUrl)}.`,
    `Its only writable task branch is ${JSON.stringify(taskBranch)}.`,
    `The selected base branch is ${JSON.stringify(branch)}; use it only as the MR/PR target.`,
    'The daemon stages deliverable changes automatically, but it does not auto-commit them.',
    `All commits and pushes must go to ${taskBranch}. Do not create, switch to, or push another branch.`,
    'The daemon blocks destructive Git cleanup and discard commands; do not attempt git clean, git reset --hard, git checkout, git restore, git rm, git stash, or shell deletion of task output.',
    `For an MR or PR, use ${taskBranch} as the source branch and ${JSON.stringify(branch)} as the target branch.`,
    'Creating an MR or PR only pushes the already committed task branch; never stage, commit, amend, or rewrite history as part of that request.',
    'If task outputs still have uncommitted changes, tell the user to use the separate commit action before creating an MR or PR.',
    `Never push to or modify ${JSON.stringify(branch)} directly.`,
    `Your current working directory is .hidesign/${projectId}. Write every user-facing deliverable there.`,
    'This includes assets, generated media, reports, source files, and intermediate outputs. Never write deliverables to the task root, another repository path, or a parent directory.',
    `The only exception is daemon-owned Git metadata in .git; it is never a deliverable location. Use relative paths below .hidesign/${projectId} unless a tool requires an absolute path.`,
    'Keep sparse checkout enabled; do not materialize unrelated upstream files into this workspace.',
    'Do not change remotes, sparse rules, Git config, branches, or repository history.',
  ].join('\n');
}

interface ProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
}

function messageFromGitError(error: unknown, fallback: string): string {
  const err = error as NodeJS.ErrnoException & { stderr?: unknown; stdout?: unknown };
  if (err?.code === 'ENOENT') {
    return 'Git is not installed or is not available in PATH.';
  }
  const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
  const stdout = typeof err?.stdout === 'string' ? err.stdout.trim() : '';
  return stderr || stdout || (err?.message ?? fallback);
}

async function runGit(
  args: readonly string[],
  cwd: string,
  timeoutMs: number = GIT_COMMAND_TIMEOUT_MS,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout;
  } catch (error) {
    throw new Error(messageFromGitError(error, `git ${args[0] ?? ''} failed`));
  }
}

async function gitSucceeds(args: readonly string[], cwd: string): Promise<boolean> {
  try {
    await execFileAsync('git', [...args], {
      cwd,
      timeout: GIT_COMMAND_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

function selectedRemoteBranchMissing(error: unknown, branch: string): boolean {
  const err = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
  const output = [
    typeof err?.stderr === 'string' ? err.stderr : '',
    typeof err?.stdout === 'string' ? err.stdout : '',
    typeof err?.message === 'string' ? err.message : '',
  ].join('\n');
  return output.includes(`Remote branch ${branch} not found`)
    || output.includes(`couldn't find remote ref ${branch}`)
    || output.includes(`remote ref refs/heads/${branch} does not exist`);
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}

function normalizedRepositoryUrlForCache(repositoryUrl: string): string {
  return repositoryUrl.trim().replace(/\/+$/u, '').replace(/\.git$/iu, '');
}

function repositoryCacheKey(repositoryUrl: string): string {
  return createHash('sha256')
    .update(normalizedRepositoryUrlForCache(repositoryUrl))
    .digest('hex');
}

function repositoryObjectCachePath(dataDir: string, repositoryUrl: string): string {
  return path.join(
    dataDir,
    GIT_OBJECT_CACHE_DIR_NAME,
    `${repositoryCacheKey(repositoryUrl)}.git`,
  );
}

function sameRepositoryUrlForCache(left: string, right: string): boolean {
  return normalizedRepositoryUrlForCache(left)
    === normalizedRepositoryUrlForCache(right);
}

async function hasBranch(cachePath: string, branch: string): Promise<boolean> {
  return gitSucceeds(
    ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`],
    cachePath,
  );
}

async function isUsableObjectCache(
  cachePath: string,
  repositoryUrl: string,
): Promise<boolean> {
  try {
    const cacheStat = await stat(cachePath);
    if (!cacheStat.isDirectory()) return false;
    if (!await gitSucceeds(['rev-parse', '--is-bare-repository'], cachePath)) {
      return false;
    }
    const configuredUrl = await configuredValue(cachePath, 'remote.origin.url');
    return configuredUrl != null
      && sameRepositoryUrlForCache(configuredUrl, repositoryUrl);
  } catch {
    return false;
  }
}

async function fetchObjectCacheBranch(
  cachePath: string,
  branch: string,
): Promise<void> {
  await runGit(
    [
      'fetch',
      '--no-tags',
      '--',
      'origin',
      `+refs/heads/${branch}:refs/heads/${branch}`,
    ],
    cachePath,
    GIT_CLONE_TIMEOUT_MS,
  );
}

/**
 * A daemon-owned bare cache lets managed task clones borrow upstream Git
 * objects instead of duplicating the selected branch's history and blobs. It
 * is an optimization only: a stale, invalid, or unreachable cache must never
 * prevent the project-local partial clone from being created.
 */
async function ensureGitObjectCache(
  repositoryUrl: string,
  branch: string,
  dataDir: string,
): Promise<string | null> {
  const cachePath = repositoryObjectCachePath(dataDir, repositoryUrl);
  const previousOperation = gitObjectCacheOperations.get(cachePath)
    ?? Promise.resolve(null);
  const operation = previousOperation.catch(() => null).then(async () => {
    const cacheRoot = path.join(dataDir, GIT_OBJECT_CACHE_DIR_NAME);
    await mkdir(cacheRoot, { recursive: true });

    const cacheStat = await stat(cachePath).catch(() => null);
    if (cacheStat) {
      if (!await isUsableObjectCache(cachePath, repositoryUrl)) return null;
      try {
        await fetchObjectCacheBranch(cachePath, branch);
      } catch {
        // Existing objects can still be borrowed even if refreshing fails.
      }
      return await hasBranch(cachePath, branch) ? cachePath : null;
    }

    const temporaryCachePath = path.join(
      cacheRoot,
      `.${repositoryCacheKey(repositoryUrl)}.git.tmp-${randomUUID()}`,
    );
    try {
      await runGit(
        ['init', '--bare', '--', temporaryCachePath],
        cacheRoot,
      );
      await runGit(
        ['remote', 'add', 'origin', '--', repositoryUrl],
        temporaryCachePath,
      );
      await fetchObjectCacheBranch(temporaryCachePath, branch);
      await rename(temporaryCachePath, cachePath);
      return cachePath;
    } catch {
      await rm(temporaryCachePath, { recursive: true, force: true })
        .catch(() => undefined);
      return null;
    }
  });

  gitObjectCacheOperations.set(cachePath, operation);
  operation.catch(() => undefined).finally(() => {
    if (gitObjectCacheOperations.get(cachePath) === operation) {
      gitObjectCacheOperations.delete(cachePath);
    }
  });
  return operation;
}

async function hasOwnGitAdminPath(worktreeRoot: string): Promise<boolean> {
  try {
    await stat(path.join(worktreeRoot, '.git'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function ensureProjectGitExcludeRules(worktreeRoot: string): Promise<void> {
  const excludePath = path.join(worktreeRoot, '.git', 'info', 'exclude');
  const current = await readFile(excludePath, 'utf8').catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  });
  const rule = '.file-versions/';
  if (current.split(/\r?\n/u).some((line) => line.trim() === rule)) return;

  await mkdir(path.dirname(excludePath), { recursive: true });
  const separator = current && !current.endsWith('\n') ? '\n' : '';
  await writeFile(
    excludePath,
    `${current}${separator}# HiDesign local snapshots\n${rule}\n`,
    'utf8',
  );
}

/**
 * Once the daemon attaches its managed `.git`, the selected repository and
 * upstream branch are immutable. Otherwise a metadata PATCH could redirect a
 * directory that agents and watchers already treat as one stable workspace.
 */
async function assertManagedWorkspaceSelectionLocked(
  worktreeRoot: string,
  repositoryUrl: string,
  branch: string,
): Promise<void> {
  const rootStat = await stat(worktreeRoot).catch(() => null);
  if (!rootStat?.isDirectory()) return;
  if (!await hasOwnGitAdminPath(worktreeRoot)) return;
  if (!await gitSucceeds(['rev-parse', '--git-dir'], worktreeRoot)) return;

  const selectedBranch = await configuredValue(worktreeRoot, 'od.selectedBranch');
  const configuredRepositoryUrl = await configuredValue(worktreeRoot, 'od.repositoryUrl');
  if (selectedBranch == null && configuredRepositoryUrl == null) {
    throw new Error('task directory belongs to a different git repository');
  }

  if (selectedBranch !== branch || configuredRepositoryUrl !== repositoryUrl) {
    throw new Error('managed git workspace selection is locked after creation');
  }
}

async function currentGitBranch(cwd: string): Promise<string> {
  const stdout = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  return stdout.trim();
}

async function runGitWithInput(
  args: readonly string[],
  input: string,
  cwd: string,
  timeoutMs: number = GIT_COMMAND_TIMEOUT_MS,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...args], {
      cwd,
      env: { ...process.env, ...extraEnv },
      timeout: timeoutMs,
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(stdout);
        return;
      }
      reject(new Error(stderr || stdout || `git ${args[0] ?? ''} exited with ${code}`));
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

async function runGitWithDiagnostics(
  args: readonly string[],
  cwd: string,
  timeoutMs: number = GIT_COMMAND_TIMEOUT_MS,
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync('git', [...args], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    throw new Error(messageFromGitError(error, `git ${args[0] ?? ''} failed`));
  }
}

async function configuredValue(cwd: string, key: string): Promise<string | null> {
  try {
    const value = await runGit(['config', key], cwd);
    return value.trim();
  } catch {
    return null;
  }
}

function sameGitSelection(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

async function assertActiveManagedGitWorkspace(
  projectsRoot: string,
  projectId: string,
  metadata: ProjectMetadata | null | undefined,
): Promise<{ worktreeRoot: string; outputDir: string; relativeOutputDir: string }> {
  if (!isSafeId(projectId)) throw new Error('invalid project id');
  if (metadata?.defaultGitBranch?.worktreeState !== 'active') {
    throw new Error('git workspace is not active');
  }
  const worktreeRoot = resolveProjectWorktreeRoot(projectsRoot, projectId, metadata);
  if (!(await hasOwnGitAdminPath(worktreeRoot))) {
    throw new Error('git workspace has not been prepared');
  }

  const outputDir = resolveProjectDir(projectsRoot, projectId, metadata);
  const relativeOutputDir = path.relative(worktreeRoot, outputDir).replace(/\\/gu, '/');
  if (!relativeOutputDir || relativeOutputDir.startsWith('..')) {
    throw new Error('managed output directory is outside the git workspace');
  }

  const checkedOutBranch = await currentGitBranch(worktreeRoot);
  const configuredRepositoryUrl = await configuredValue(worktreeRoot, 'od.repositoryUrl');
  const configuredSelectedBranch = await configuredValue(worktreeRoot, 'od.selectedBranch');
  const repositoryUrl = metadata.defaultGitBranch.repositoryUrl.trim();
  const selectedBranch = metadata.defaultGitBranch.branch.trim();
  if (
    checkedOutBranch !== taskBranchFor(projectId)
    || !configuredRepositoryUrl
    || !configuredSelectedBranch
    || !sameGitSelection(configuredRepositoryUrl, repositoryUrl)
    || !sameGitSelection(configuredSelectedBranch, selectedBranch)
  ) {
    throw new Error('managed git workspace selection does not match project metadata');
  }
  await ensureProjectGitExcludeRules(worktreeRoot);
  return { worktreeRoot, outputDir, relativeOutputDir };
}

async function projectGitChangeContext(
  worktreeRoot: string,
  relativeOutputDir: string,
  selectedBase: string,
  taskBranch: string,
): Promise<{ changedFiles: number; context: string }> {
  const remoteTaskExists = await gitSucceeds(
    ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${taskBranch}`],
    worktreeRoot,
  );
  const pathspec = projectGitOutputPathspec(relativeOutputDir);
  const status = (await runGit(
    ['status', '--porcelain=v1', '--', ...pathspec],
    worktreeRoot,
  )).trim();
  const stagedDiff = await runGit(
    ['diff', '--cached', '--no-color', '--no-ext-diff', '--find-renames', '--', ...pathspec],
    worktreeRoot,
  );
  const unstagedDiff = await runGit(
    ['diff', '--no-color', '--no-ext-diff', '--find-renames', '--', ...pathspec],
    worktreeRoot,
  );
  const committedDiff = selectedBase
    ? await runGit(
      ['diff', '--no-color', '--no-ext-diff', '--find-renames', remoteTaskExists
        ? `refs/remotes/origin/${taskBranch}..HEAD`
        : `origin/${selectedBase}...HEAD`, '--', ...pathspec],
      worktreeRoot,
    ).catch(() => '')
    : '';
  const changedNames = status
    ? status.split('\n').map((line) => line.slice(3).trim()).filter(Boolean)
    : [];
  const context = [
    status ? `Status:\n${status}` : '',
    stagedDiff.trim() ? `Staged diff:\n${stagedDiff}` : '',
    unstagedDiff.trim() ? `Unstaged diff:\n${unstagedDiff}` : '',
    committedDiff.trim() ? `Committed task diff:\n${committedDiff}` : '',
  ].filter(Boolean).join('\n\n').slice(0, 24_000);
  return { changedFiles: changedNames.length, context };
}

export async function getProjectGitCommitMessageContext(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
}): Promise<ProjectGitCommitMessageContext> {
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  return await projectGitChangeContext(
    workspace.worktreeRoot,
    workspace.relativeOutputDir,
    input.metadata!.defaultGitBranch!.branch.trim(),
    taskBranchFor(input.projectId),
  );
}

function isGitAuthenticationError(message: string): boolean {
  return /authentication|credential|permission denied|access denied|401|403/iu.test(message);
}

function gitLabTokenFromEnvironment(): GitLabToken | null {
  const oauthToken = process.env.GITLAB_OAUTH_TOKEN?.trim();
  if (oauthToken) return { scheme: 'bearer', value: oauthToken };
  const privateToken = process.env.GITLAB_PRIVATE_TOKEN?.trim()
    ?? process.env.GITLAB_TOKEN?.trim()
    ?? process.env.GL_TOKEN?.trim();
  return privateToken ? { scheme: 'private-token', value: privateToken } : null;
}

async function gitLabTokenFromCredentialHelper(
  remote: GitLabRemote,
  cwd: string,
): Promise<GitLabToken | null> {
  try {
    const output = await runGitWithInput(
      ['credential', 'fill'],
      [
        'protocol=https',
        `host=${remote.credentialHost}`,
        `path=${remote.credentialPath}`,
        '',
        '',
      ].join('\n'),
      cwd,
      15_000,
      {
        GCM_INTERACTIVE: 'Never',
        GIT_TERMINAL_PROMPT: '0',
      },
    );
    return parseGitCredentialOutput(output);
  } catch {
    // The Git remote may use an SSH key and have no HTTPS credential helper.
    return null;
  }
}

async function applyTaskSparseCheckout(
  worktreeRoot: string,
  projectId: string,
): Promise<void> {
  const sparsePattern = `/.hidesign/${projectId}/`;
  await runGit(['sparse-checkout', 'init', '--no-cone'], worktreeRoot);
  await runGit(
    ['sparse-checkout', 'set', '--no-cone', '--', sparsePattern],
    worktreeRoot,
  );
  // A no-checkout clone has an index but no working tree. Refresh the index
  // while keeping paths excluded by the sparse rule out of the task root.
  await runGit(['read-tree', '-mu', 'HEAD'], worktreeRoot);
}

async function settlePulledContent(
  worktreeRoot: string,
  targetDir: string,
): Promise<void> {
  await mkdir(targetDir, { recursive: true });
  const entries = await readdir(worktreeRoot, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.git' || entry.name === '.hidesign') continue;
    const source = path.join(worktreeRoot, entry.name);
    const destination = path.join(targetDir, entry.name);
    try {
      await stat(destination);
      // Do not silently overwrite an output directory that already exists.
      // A conflict is reported by worktree preparation below.
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    await movePathToManagedOutput(source, destination);
  }
}

/**
 * Windows processes can hold transient handles over task-root entries while
 * outputs are being migrated. A short retry usually clears it; the recursive
 * copy fallback keeps activation working when rename remains unavailable.
 */
async function movePathToManagedOutput(
  source: string,
  destination: string,
): Promise<void> {
  for (let attempt = 0; attempt < MANAGED_OUTPUT_MOVE_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await rename(source, destination);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY') throw error;
      const isFinalAttempt = attempt === MANAGED_OUTPUT_MOVE_RETRY_DELAYS_MS.length - 1;
      if (isFinalAttempt) break;
      await new Promise((resolve) => setTimeout(resolve, MANAGED_OUTPUT_MOVE_RETRY_DELAYS_MS[attempt + 1]));
    }
  }

  await cp(source, destination, { recursive: true, force: false, errorOnExist: true });
  await rm(source, { recursive: true, force: true });
}

async function clonePartialWorkspace(
  repositoryUrl: string,
  branch: string,
  worktreeRoot: string,
  dataDir: string,
): Promise<void> {
  const cloneDir = path.join(
    path.dirname(worktreeRoot),
    `.${path.basename(worktreeRoot)}.partial-clone-${randomUUID()}`,
  );
  const destinationGitDir = path.join(worktreeRoot, '.git');
  try {
    const objectCachePath = await ensureGitObjectCache(
      repositoryUrl,
      branch,
      dataDir,
    );
    try {
      await runGit(
        [
          'clone',
          '--filter=blob:none',
          '--no-checkout',
          '--single-branch',
          '--branch',
          branch,
          ...(objectCachePath
            ? ['--reference-if-able', objectCachePath]
            : []),
          // Windows can refuse to rename an active `.git` directory. Ask Git
          // to create the daemon-owned admin directory at its final location.
          '--separate-git-dir',
          destinationGitDir,
          '--no-hardlinks',
          '--',
          repositoryUrl,
          cloneDir,
        ],
        dataDir,
        GIT_CLONE_TIMEOUT_MS,
      );
    } catch (error) {
      if (selectedRemoteBranchMissing(error, branch)) {
        throw new Error(`selected git branch does not exist: ${branch}`);
      }
      throw error;
    }

    await runGit(['config', 'core.worktree', worktreeRoot], destinationGitDir);
    await rm(cloneDir, { recursive: true, force: true });
  } catch (error) {
    await rm(cloneDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function initializeManagedWorkspace(
  input: PrepareProjectGitWorktreeInput,
  worktreeRoot: string,
  targetDir: string,
  repositoryUrl: string,
  branch: string,
): Promise<PrepareProjectGitWorktreeResult> {
  const taskBranch = taskBranchFor(input.projectId);

  await clonePartialWorkspace(
    repositoryUrl,
    branch,
    worktreeRoot,
    input.dataDir,
  );
  await applyTaskSparseCheckout(worktreeRoot, input.projectId);
  await runGit(
    ['checkout', '--track', '-b', taskBranch, `origin/${branch}`],
    worktreeRoot,
  );
  await runGit(
    ['branch', '--set-upstream-to', `origin/${branch}`, taskBranch],
    worktreeRoot,
  );
  await runGit(['config', 'od.repositoryUrl', repositoryUrl], worktreeRoot);
  await runGit(['config', 'od.selectedBranch', branch], worktreeRoot);
  await ensureProjectGitExcludeRules(worktreeRoot);

  const checkedOut = await currentGitBranch(worktreeRoot);
  if (checkedOut !== taskBranch) {
    throw new Error(`git workspace did not select branch ${taskBranch}`);
  }
  await mkdir(targetDir, { recursive: true });
  return {
    gitDir: path.join(worktreeRoot, '.git'),
    worktreeRoot,
    targetDir,
    branch: taskBranch,
    selectedBranch: branch,
    worktreeCreated: true,
  };
}

/**
 * Ensure a selected branch is represented on disk by a project-local partial
 * Git clone. Home creation and the in-project default-branch PATCH share this
 * helper. Only daemon-owned outputs below `.hidesign/<projectId>` materialize.
 */
export async function prepareProjectGitWorktree(
  input: PrepareProjectGitWorktreeInput,
): Promise<PrepareProjectGitWorktreeResult | null> {
  const metadata = input.metadata;
  const defaultGitBranch = metadata?.defaultGitBranch;
  const branch = typeof defaultGitBranch?.branch === 'string'
    ? defaultGitBranch.branch.trim()
    : '';
  const repositoryUrl = typeof defaultGitBranch?.repositoryUrl === 'string'
    ? defaultGitBranch.repositoryUrl.trim()
    : '';
  if (!defaultGitBranch || !branch || !repositoryUrl) return null;

  // Imported user folders already contain their own filesystem state. A
  // configured project location is the explicit exception: it is a newly
  // created daemon-managed task directory that may live outside PROJECTS_DIR.
  if (
    typeof metadata.baseDir === 'string'
    && metadata.importedFrom !== 'project-location'
  ) {
    return null;
  }

  if (!(await gitSucceeds(['check-ref-format', '--branch', branch], input.dataDir))) {
    throw new Error(`invalid git branch: ${branch}`);
  }
  const taskBranch = taskBranchFor(input.projectId);
  if (!(await gitSucceeds(['check-ref-format', '--branch', taskBranch], input.dataDir))) {
    throw new Error(`invalid git task branch: ${taskBranch}`);
  }

  const targetDir = resolveProjectDir(input.projectsRoot, input.projectId, metadata);
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  await assertManagedWorkspaceSelectionLocked(
    worktreeRoot,
    repositoryUrl,
    branch,
  );

  const rootStat = await stat(worktreeRoot).catch(() => null);
  if (rootStat?.isDirectory() && await hasOwnGitAdminPath(worktreeRoot)) {
    if (!await gitSucceeds(['rev-parse', '--git-dir'], worktreeRoot)) {
      throw new Error('task directory contains invalid git metadata');
    }
    await applyTaskSparseCheckout(worktreeRoot, input.projectId);
    await runGit(['config', 'od.repositoryUrl', repositoryUrl], worktreeRoot);
    await runGit(['config', 'od.selectedBranch', branch], worktreeRoot);
    await ensureProjectGitExcludeRules(worktreeRoot);
    await mkdir(targetDir, { recursive: true });
    return {
      gitDir: path.join(worktreeRoot, '.git'),
      worktreeRoot,
      targetDir,
      branch: taskBranch,
      selectedBranch: branch,
      worktreeCreated: false,
    };
  }

  const entries = rootStat?.isDirectory() ? await readdir(worktreeRoot) : [];
  const unmanaged = entries.filter((entry) => entry !== '.git' && entry !== '.hidesign');
  if (unmanaged.length > 0) {
    throw new Error(
      `task directory already contains files outside .hidesign: ${
        unmanaged.slice(0, 5).join(', ')
      }`,
    );
  }
  await mkdir(worktreeRoot, { recursive: true });
  return initializeManagedWorkspace(
    input,
    worktreeRoot,
    targetDir,
    repositoryUrl,
    branch,
  );
}

/**
 * Fetch only the selected upstream ref. This intentionally never checks out,
 * merges, resets, or expands sparse rules; the task's current working tree is
 * the authoritative deliverable surface and must remain untouched.
 */
export async function fetchSelectedProjectGitBranch(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
}): Promise<ProjectGitPullResult> {
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const selectedBranch = input.metadata!.defaultGitBranch!.branch.trim();
  await runGit(
    [
      'fetch',
      '--no-tags',
      '--',
      'origin',
      `+refs/heads/${selectedBranch}:refs/remotes/origin/${selectedBranch}`,
    ],
    workspace.worktreeRoot,
    GIT_CLONE_TIMEOUT_MS,
  );
  const upstreamCommit = (await runGit(
    ['rev-parse', '--verify', `refs/remotes/origin/${selectedBranch}^{commit}`],
    workspace.worktreeRoot,
  )).trim();
  return {
    projectId: input.projectId,
    branch: taskBranchFor(input.projectId),
    selectedBranch,
    upstreamCommit,
    fetchedAt: new Date().toISOString(),
  };
}

/**
 * Compare committed task-output content with the latest selected base branch.
 * GitLab can land an MR as a merge, fast-forward, or squash commit, so
 * ancestry alone is insufficient; tree equality for task changes covers the
 * squash case. Uncommitted outputs always remain submitable.
 */
export async function getProjectGitMergeRequestReadiness(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  fetchRemote?: boolean;
}): Promise<ProjectGitMergeRequestReadinessResponse> {
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const selectedBranch = input.metadata!.defaultGitBranch!.branch.trim();
  const taskBranch = taskBranchFor(input.projectId);

  if (input.fetchRemote !== false) {
    await runGit(
      [
        'fetch',
        '--no-tags',
        '--',
        'origin',
        `+refs/heads/${selectedBranch}:refs/remotes/origin/${selectedBranch}`,
      ],
      workspace.worktreeRoot,
      GIT_CLONE_TIMEOUT_MS,
    );
  }
  const targetRef = `refs/remotes/origin/${selectedBranch}`;
  const targetCommit = (await runGit(
    ['rev-parse', '--verify', `${targetRef}^{commit}`],
    workspace.worktreeRoot,
  )).trim();
  const headCommit = (await runGit(['rev-parse', 'HEAD'], workspace.worktreeRoot)).trim();

  const pathspec = projectGitOutputPathspec(workspace.relativeOutputDir);
  const outputStatus = (await runGit(
    ['status', '--porcelain=v1', '--', ...pathspec],
    workspace.worktreeRoot,
  )).trim();
  const aheadCommitCount = Number((await runGit(
    ['rev-list', '--count', `${targetRef}..HEAD`],
    workspace.worktreeRoot,
  )).trim() || '0');
  const committedMessage = aheadCommitCount > 0
    ? (await runGit(
      ['log', '-1', '--format=%B', '--', ...pathspec],
      workspace.worktreeRoot,
    ).catch(() => '')).trim() || null
    : null;
  const hasUncommittedChanges = outputStatus.length > 0;

  if (hasUncommittedChanges) {
    return {
      projectId: input.projectId,
      branch: taskBranch,
      selectedBranch,
      targetCommit,
      state: 'needs-commit',
      hasUncommittedChanges,
      committedMessage,
      aheadCommitCount,
    };
  }

  // Merge and fast-forward merges keep the task commit in target history.
  // Equality handles the no-change retry; ancestry handles target advancement
  // after the merge.
  if (headCommit === targetCommit || await gitSucceeds(
    ['merge-base', '--is-ancestor', 'HEAD', targetRef],
    workspace.worktreeRoot,
  )) {
    return {
      projectId: input.projectId,
      branch: taskBranch,
      selectedBranch,
      targetCommit,
      state: 'already-merged',
      hasUncommittedChanges,
      committedMessage,
      aheadCommitCount,
    };
  }

  const taskChangedPaths = (await runGit(
    [
      'diff',
      '--name-only',
      '--find-renames',
      `origin/${selectedBranch}...HEAD`,
      '--',
      ...pathspec,
    ],
    workspace.worktreeRoot,
  )).trim();
  if (!taskChangedPaths) {
    return {
      projectId: input.projectId,
      branch: taskBranch,
      selectedBranch,
      targetCommit,
      state: 'already-merged',
      hasUncommittedChanges,
      committedMessage,
      aheadCommitCount,
    };
  }

  const outputsMatchTarget = await gitSucceeds(
    ['diff', '--quiet', 'HEAD', targetRef, '--', ...pathspec],
    workspace.worktreeRoot,
  );
  return {
    projectId: input.projectId,
    branch: taskBranch,
    selectedBranch,
    targetCommit,
    state: outputsMatchTarget ? 'already-merged' : 'ready',
    hasUncommittedChanges,
    committedMessage,
    aheadCommitCount,
  };
}

/**
 * Commit only daemon-owned task outputs. This operation deliberately does not
 * push or create a merge request; users can review the commit before opening
 * the separate MR flow.
 */
export async function createProjectGitCommit(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  message: string;
}): Promise<ProjectGitCommitResponse> {
  const message = input.message.trim();
  if (!message) throw new Error('commit message is required');
  if (message.length > GIT_COMMIT_MESSAGE_MAX_LENGTH) {
    throw new Error('commit message is too long');
  }
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const pathspec = projectGitOutputPathspec(workspace.relativeOutputDir);
  await runGit(['add', '--all', '--', ...pathspec], workspace.worktreeRoot);
  const stagedNames = (await runGit(
    ['diff', '--cached', '--name-only', '--find-renames', '--', ...pathspec],
    workspace.worktreeRoot,
  )).trim();
  if (!stagedNames) throw new Error('no task output changes to commit');

  await runGitWithInput(
    ['commit', '--no-verify', '--file', '-'],
    message,
    workspace.worktreeRoot,
  );
  const commit = (await runGit(['rev-parse', 'HEAD'], workspace.worktreeRoot)).trim();
  return {
    projectId: input.projectId,
    branch: taskBranchFor(input.projectId),
    selectedBranch: input.metadata!.defaultGitBranch!.branch.trim(),
    commit,
    changedFiles: stagedNames.split('\n').filter(Boolean).length,
  };
}

/**
 * Push only the already-committed task branch. This operation never stages,
 * commits, merges, resets, or changes the working tree.
 */
export async function pushProjectGitTaskBranch(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
}): Promise<ProjectGitPushResponse> {
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const taskBranch = taskBranchFor(input.projectId);
  const commit = (await runGit(['rev-parse', 'HEAD'], workspace.worktreeRoot)).trim();
  try {
    await runGitWithDiagnostics(
      ['push', '--set-upstream', '--', 'origin', taskBranch],
      workspace.worktreeRoot,
      GIT_CLONE_TIMEOUT_MS,
    );
  } catch (error) {
    throw new ProjectGitOperationError(
      'failed to push task branch',
      'GIT_PUSH_FAILED',
    );
  }
  return {
    projectId: input.projectId,
    branch: taskBranch,
    selectedBranch: input.metadata!.defaultGitBranch!.branch.trim(),
    commit,
    pushed: true,
  };
}

/**
 * Push the already-committed immutable task branch, then find or create an MR
 * through the GitLab API. Push options alone are not sufficient because GitLab
 * skips them when the remote branch is already up to date.
 */
export async function createProjectGitMergeRequest(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  description: string;
}): Promise<ProjectGitMergeRequestResult> {
  const description = input.description.trim();
  if (!description) throw new Error('merge request description is required');
  if (description.length > GIT_COMMIT_MESSAGE_MAX_LENGTH) {
    throw new Error('merge request description is too long');
  }
  const readiness = await getProjectGitMergeRequestReadiness({
    projectId: input.projectId,
    metadata: input.metadata,
    projectsRoot: input.projectsRoot,
    fetchRemote: true,
  });
  if (readiness.state === 'needs-commit') {
    throw new Error('task output changes must be committed before creating a merge request');
  }
  if (readiness.state === 'already-merged') {
    throw new Error('task branch has no merge request changes');
  }

  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const metadata = input.metadata!;
  const selectedBranch = metadata.defaultGitBranch!.branch.trim();
  const taskBranch = taskBranchFor(input.projectId);
  const headCommit = (await runGit(['rev-parse', 'HEAD'], workspace.worktreeRoot)).trim();
  const changedFiles = (await runGit(
    [
      'diff',
      '--name-only',
      '--find-renames',
      `origin/${selectedBranch}...HEAD`,
      '--',
      ...projectGitOutputPathspec(workspace.relativeOutputDir),
    ],
    workspace.worktreeRoot,
  )).split('\n').filter(Boolean).length;

  try {
    await runGitWithDiagnostics(
      ['push', '--set-upstream', '--', 'origin', taskBranch],
      workspace.worktreeRoot,
      GIT_CLONE_TIMEOUT_MS,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ProjectGitOperationError(
      'failed to push task branch before creating merge request',
      isGitAuthenticationError(message) ? 'GIT_MR_AUTH_REQUIRED' : 'GIT_MR_CREATE_FAILED',
    );
  }

  const repositoryUrl = (
    await runGit(['remote', 'get-url', 'origin'], workspace.worktreeRoot).catch(() => '')
  ).trim().split(/\r?\n/u)[0]
    || metadata.defaultGitBranch!.repositoryUrl.trim();
  const remote = parseGitLabRemote(repositoryUrl);
  if (!remote) {
    throw new ProjectGitOperationError(
      'merge requests require a GitLab HTTP or SSH repository remote',
      'GIT_MR_CREATE_FAILED',
    );
  }

  const token = gitLabTokenFromEnvironment()
    ?? await gitLabTokenFromCredentialHelper(remote, workspace.worktreeRoot);
  if (!token) {
    throw new ProjectGitOperationError(
      'GitLab authentication is required to create a merge request',
      'GIT_MR_AUTH_REQUIRED',
    );
  }

  const mergeRequest = await ensureGitLabMergeRequest({
    description,
    remote,
    sourceBranch: taskBranch,
    targetBranch: selectedBranch,
    title: description.split('\n', 1)[0]?.slice(0, 200) || 'Update task outputs',
    token,
  }).catch((error: unknown) => {
    if (error instanceof GitLabMergeRequestError) {
      throw new ProjectGitOperationError(
        error.message,
        error.failure === 'auth' ? 'GIT_MR_AUTH_REQUIRED' : 'GIT_MR_CREATE_FAILED',
      );
    }
    throw error;
  });

  return {
    projectId: input.projectId,
    branch: taskBranch,
    selectedBranch,
    commit: headCommit,
    changedFiles,
    pushed: true,
    mergeRequestCreated: mergeRequest.created,
    mergeRequestUrl: mergeRequest.url,
  };
}

/**
 * Promote a deferred Git selection on the next run. A pending selection
 * migrates legacy task-root outputs before Git is attached; a switching
 * selection keeps its existing output directory and moves only Git metadata.
 * Callers must persist the returned metadata atomically.
 */
export async function activateProjectGitWorktreeSelection(
  input: ActivatePendingProjectGitWorktreeInput,
): Promise<ProjectMetadata> {
  const metadata = input.metadata!;
  const defaultGitBranch = metadata?.defaultGitBranch;
  if (!defaultGitBranch || !isDeferredProjectGitWorktreeState(defaultGitBranch.worktreeState)) {
    return metadata;
  }
  if (!isSafeId(input.projectId)) throw new Error('invalid project id');

  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  const outputDir = path.join(worktreeRoot, '.hidesign', input.projectId);
  await mkdir(worktreeRoot, { recursive: true });
  await mkdir(outputDir, { recursive: true });

  if (defaultGitBranch.worktreeState === 'pending') {
    const entries = await readdir(worktreeRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === '.git' || entry.name === '.hidesign') continue;
      const source = path.join(worktreeRoot, entry.name);
      const destination = path.join(outputDir, entry.name);
      try {
        await stat(destination);
        // Preserve existing daemon-owned output on retries; never overwrite it.
        continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      await movePathToManagedOutput(source, destination);
    }
  }

  const activeMetadata: ProjectMetadata = {
    ...metadata,
    defaultGitBranch: {
      ...defaultGitBranch,
      worktreeState: 'active',
    },
  };
  const prepared = await prepareProjectGitWorktree({
    metadata: activeMetadata,
    projectId: input.projectId,
    projectsRoot: input.projectsRoot,
    dataDir: input.dataDir,
  });

  try {
    const relativeOutputDir = path.relative(worktreeRoot, outputDir).replace(/\\/gu, '/');
    await runGit(
      ['add', '--no-all', '--', ...projectGitOutputPathspec(relativeOutputDir)],
      worktreeRoot,
    );
  } catch {
    // Files remain safe in the managed output directory. A subsequent file
    // mutation will retry staging through the daemon's project-file writer.
  }
  if (!prepared) throw new Error('git workspace preparation returned no result');
  return activeMetadata;
}

/**
 * Move cloud-materialized content from the legacy project root into the
 * Git-backed task's isolated output directory, then attach its partial clone.
 */
export async function settlePulledProjectGitWorktree(
  input: ProjectGitWorktreeInput,
): Promise<PrepareProjectGitWorktreeResult | null> {
  if (!usesProjectGitWorktree(input.metadata)) return null;
  const metadata = input.metadata!;
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  const targetDir = resolveProjectDir(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  const rootStat = await stat(worktreeRoot).catch(() => null);
  if (rootStat?.isDirectory()) {
    if (await hasOwnGitAdminPath(worktreeRoot)) {
      return prepareProjectGitWorktree(input);
    }
    await settlePulledContent(worktreeRoot, targetDir);
  }
  return prepareProjectGitWorktree(input);
}

/**
 * A project-local partial clone owns its `.git` and output directory together.
 * Project deletion removes the whole task root rather than leaving admin state
 * behind or touching a repository that lives elsewhere.
 */
export async function removeProjectGitWorktree(
  input: ProjectGitWorktreeInput,
): Promise<boolean> {
  if (!usesProjectGitWorktree(input.metadata)) return false;
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  await rm(worktreeRoot, { recursive: true, force: true });
  return true;
}
