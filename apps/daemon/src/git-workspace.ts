import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import type {
  ProjectGitCommitResponse,
  ProjectGitLabTokenStatusResponse,
  ProjectGitMergeRequestReadinessResponse,
  ProjectGitPushResponse,
  ProjectMetadata,
} from '@open-design/contracts';

import {
  activatePendingProjectGitWorktree,
  hasGitWorktreeMetadata,
  isSafeId,
  resolveProjectDir,
  resolveProjectWorktreeRoot,
  usesProjectGitWorktree,
} from './projects.js';
import { projectGitOutputPathspec } from './project-ignored-dirs.js';
import {
  clearStoredGitLabToken,
  ensureGitLabMergeRequest,
  getGitLabTokenStatus as readGitLabTokenStatus,
  GitLabMergeRequestError,
  parseGitCredentialOutput,
  parseGitLabRemote,
  resolveGitLabCredentialToken,
  resolveGitLabToken,
  setStoredGitLabToken,
  validateGitLabProjectAccess,
  type GitLabRemote,
  type GitLabToken,
} from './project-git-gitlab.js';

const GIT_COMMAND_TIMEOUT_MS = 120_000;
const GIT_CLONE_TIMEOUT_MS = 600_000;
const GIT_OBJECT_CACHE_DIR_NAME = 'git-object-cache';
const GIT_CONTEXT_CACHE_DIR_NAME = 'git-context-cache';
const GIT_EMPTY_SPARSE_PATH = '/.od-no-checkout';
const GIT_COMMIT_MESSAGE_MAX_LENGTH = 2_000;
const GIT_NONINTERACTIVE_ENV: NodeJS.ProcessEnv = {
  GCM_INTERACTIVE: 'Never',
  GIT_TERMINAL_PROMPT: '0',
};

const execFileAsync = promisify(execFile);

const gitObjectCacheOperations = new Map<string, Promise<unknown>>();
const projectWorktreePreparations = new Map<
  string,
  Promise<PrepareProjectGitWorktreeResult | null>
>();

export interface PrepareProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
  /** Set only by cloud-pull settlement, after deliverables have materialized. */
  allowExistingPulledFiles?: boolean;
  /** Prefer the remote feature/hd_* branch when rebuilding a pulled task. */
  preferRemoteTaskBranch?: boolean;
}

export interface PrepareProjectGitWorktreeResult {
  /** The managed repository admin directory, directly below the task root. */
  gitDir: string;
  /** The sparse task worktree and deliverable root. */
  worktreeRoot: string;
  /** The project deliverable directory, identical to `worktreeRoot`. */
  targetDir: string;
  branch: string;
  selectedBranch: string;
  /** Full-checkout reference checkout shared by tasks on this repo/branch. */
  contextCheckoutPath: string;
  /** True when a new sparse worktree was initialized; false on reuse. */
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
  | 'GIT_MR_AUTH_FAILED'
  | 'GIT_PUSH_FAILED'
  | 'GIT_MR_TOKEN_REQUIRED'
  | 'GIT_MR_TLS_UNTRUSTED'
  | 'GIT_MR_CREATE_FAILED';

export class ProjectGitOperationError extends Error {
  constructor(
    message: string,
    readonly code: ProjectGitOperationErrorCode,
    options?: ErrorOptions,
  ) {
    super(message, options);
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

function projectWorktreePreparationKey(worktreeRoot: string): string {
  const resolved = path.resolve(worktreeRoot);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function withProjectWorktreePreparation(
  worktreeRoot: string,
  operation: () => Promise<PrepareProjectGitWorktreeResult | null>,
): Promise<PrepareProjectGitWorktreeResult | null> {
  const key = projectWorktreePreparationKey(worktreeRoot);
  const previousOperation = projectWorktreePreparations.get(key)
    ?? Promise.resolve();
  const nextOperation = previousOperation.catch(() => undefined).then(operation);
  projectWorktreePreparations.set(key, nextOperation);
  nextOperation.catch(() => undefined).finally(() => {
    if (projectWorktreePreparations.get(key) === nextOperation) {
      projectWorktreePreparations.delete(key);
    }
  });
  return nextOperation;
}

/** Daemon-owned checkout used for running a managed project's local service. */
export function projectGitRunnerPath(dataDir: string, projectId: string): string {
  return path.join(dataDir, 'runners', projectId);
}

/**
 * Natural-language Git requests are otherwise free to invent a feature branch.
 * Managed tasks always target their daemon-created task branch, while the
 * user's selected branch remains the read-only MR/PR base.
 */
export function renderProjectGitWorktreeHint(
  metadata: ProjectMetadata | null | undefined,
  projectId: string,
  contextCheckoutPath?: string,
  runnerPath?: string,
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
    `This project is a sparse Git worktree of repository ${JSON.stringify(repositoryUrl)}.`,
    `Its only writable task branch is ${JSON.stringify(taskBranch)}.`,
    `The selected base branch is ${JSON.stringify(branch)}; use it only as the MR/PR target.`,
    'The daemon stages deliverable changes automatically, but it does not auto-commit them.',
    `All commits and pushes must go to ${taskBranch}. Do not create, switch to, or push another branch.`,
    'The daemon blocks destructive Git cleanup and discard commands; do not attempt git clean, git reset --hard, git checkout, git restore, git rm, git stash, or shell deletion of task output.',
    `For an MR or PR, use ${taskBranch} as the source branch and ${JSON.stringify(branch)} as the target branch.`,
    'Creating an MR or PR only pushes the already committed task branch; never stage, commit, amend, or rewrite history as part of that request.',
    'If task outputs still have uncommitted changes, tell the user to use the separate commit action before creating an MR or PR.',
    `Never push to or modify ${JSON.stringify(branch)} directly.`,
    `Your current working directory is the task repository root for project ${JSON.stringify(projectId)}.`,
    'When this is a repository task, the repository\'s existing directory structure is the baseline to continue and extend. Inspect the selected-branch reference checkout first, identify its language/framework/layout conventions, and place new or modified deliverables in the directory the repository already uses for that kind of file.',
    'Do not impose a parallel output structure or dump generated outputs into the task root merely because it is the writable root. Augment the existing source, app, pages, components, assets, docs, scripts, tests, and generated-output directories. Create a new directory only when it follows an established repository pattern or no suitable existing location exists. Use the task root only for a standalone preview, a repository-root file, or when no suitable existing convention exists.',
    'When a new deliverable references an existing repository resource such as an image, font, icon, stylesheet, script, or data/config file, copy that resource into the task worktree at the relative path required by the deliverable. Preserve or consistently update relative references so they resolve inside the task output for platform preview; do not point only to the read-only reference checkout or another path outside the task directory.',
    'Write every user-facing deliverable in this directory or one of its subdirectories.',
    'This includes assets, generated media, reports, source files, and intermediate outputs. Never write deliverables to a parent directory or a sibling task.',
    'The only reserved paths are daemon-owned Git metadata in .git and local snapshots in .file-versions; neither is a deliverable location.',
    'The task worktree starts sparse and has no checked-out base files; do not infer repository structure from the task root. Do not create or use a .hidesign subdirectory.',
    ...(contextCheckoutPath ? [
      `The selected branch reference checkout is ${JSON.stringify(contextCheckoutPath)}.`,
      'Read existing source and business files there when you need repository context; it is read-only daemon-owned context.',
      'Never edit, switch, reset, clean, build, install dependencies in, or delete the reference checkout. Do not copy its dependencies or build output into the task worktree.',
      'Copy only the source, runtime assets, configuration, and lockfiles needed to modify, build, or preview the project into the same relative directories in the task worktree. Do not overwrite existing task changes. Fetching the base branch updates Git context; it does not populate the sparse task files.',
    ] : []),
    ...(runnerPath ? [
      `To start a local development service, materialize the latest linked branch code into the task service runner directory ${JSON.stringify(runnerPath)}.`,
      'Then copy this task worktree\'s deliverable outputs into that runner directory at their original relative paths before starting the service.',
      'If required dependencies are missing there, install them before starting the service. Do not run services or install dependencies in the read-only reference checkout.',
      'Keep the service isolated from the product runtime: run it only from the runner directory, do not reuse or override OD_PORT or OD_WEB_PORT, and never restart, stop, or kill the daemon or web process.',
    ] : []),
    'Do not change remotes, Git config, branches, or repository history.',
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

/** Index paths identify repository inputs, excluding local cache files and submodules. */
export async function listGitReferenceFiles(checkout: string): Promise<Set<string>> {
  const entries = await runGit(['ls-files', '--stage', '-z'], checkout);
  return new Set(entries.split('\0').flatMap((entry) => {
    const match = /^100(?:644|755) [a-f0-9]+ 0\t([\s\S]+)$/.exec(entry);
    return match?.[1] ? [match[1]] : [];
  }));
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
  try {
    await runGit(
      [
        'fetch',
        '--no-tags',
        'origin',
        `+refs/heads/${branch}:refs/heads/${branch}`,
      ],
      cachePath,
      GIT_CLONE_TIMEOUT_MS,
    );
  } catch (error) {
    if (/couldn't find remote ref refs\/heads\//iu.test((error as Error).message)) {
      throw new Error(`selected git branch does not exist: ${branch}`);
    }
    throw error;
  }
}

/**
 * A feature/hd_* branch is generated per task and may not have been pushed
 * yet. Its absence is expected; network or permission failures still fail the
 * explicit Git operation.
 */
async function fetchOptionalObjectCacheBranch(
  cachePath: string,
  branch: string,
): Promise<boolean> {
  try {
    await runGit(
      [
        'fetch',
        '--no-tags',
        'origin',
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      ],
      cachePath,
      GIT_CLONE_TIMEOUT_MS,
    );
    return gitSucceeds(
      ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`],
      cachePath,
    );
  } catch (error) {
    if (/couldn't find remote ref refs\/heads\/|selected git branch does not exist/iu.test(
      (error as Error).message,
    )) {
      return false;
    }
    throw error;
  }
}

async function worktreeGitDir(worktreeRoot: string): Promise<string> {
  const adminPath = path.join(worktreeRoot, '.git');
  const adminStat = await stat(adminPath);
  if (adminStat.isDirectory()) return adminPath;
  const gitFile = await readFile(adminPath, 'utf8');
  const match = /^gitdir:\s*(.+)$/imu.exec(gitFile);
  if (!match) throw new Error(`invalid git worktree metadata: ${worktreeRoot}`);
  return path.resolve(path.dirname(adminPath), match[1]!.trim());
}

async function withGitObjectCacheOperation<T>(
  cachePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previousOperation = gitObjectCacheOperations.get(cachePath)
    ?? Promise.resolve();
  const nextOperation = previousOperation.catch(() => undefined).then(operation);
  gitObjectCacheOperations.set(cachePath, nextOperation);
  nextOperation.catch(() => undefined).finally(() => {
    if (gitObjectCacheOperations.get(cachePath) === nextOperation) {
      gitObjectCacheOperations.delete(cachePath);
    }
  });
  return await nextOperation;
}

/**
 * The daemon-owned bare cache owns the selected refs and objects. Every task
 * and shared reference checkout is a Git worktree backed by this repository.
 */
async function ensureGitObjectCache(
  repositoryUrl: string,
  branch: string,
  dataDir: string,
  taskBranch?: string,
): Promise<{ cachePath: string; taskBranchExists: boolean }> {
  const cachePath = repositoryObjectCachePath(dataDir, repositoryUrl);
  return await withGitObjectCacheOperation(cachePath, async () => {
    const cacheRoot = path.join(dataDir, GIT_OBJECT_CACHE_DIR_NAME);
    await mkdir(cacheRoot, { recursive: true });

    const cacheStat = await stat(cachePath).catch(() => null);
    if (cacheStat) {
      if (!await isUsableObjectCache(cachePath, repositoryUrl)) {
        await rm(cachePath, { recursive: true, force: true });
      } else {
        await runGit(
          ['config', 'extensions.worktreeConfig', 'true'],
          cachePath,
        );
        await runGit(
          ['config', 'core.longpaths', 'true'],
          cachePath,
        );
        await fetchObjectCacheBranch(cachePath, branch);
        if (!await hasBranch(cachePath, branch)) {
          throw new Error(`selected git branch does not exist: ${branch}`);
        }
        const taskBranchExists = taskBranch
          ? await fetchOptionalObjectCacheBranch(cachePath, taskBranch)
          : false;
        return { cachePath, taskBranchExists };
      }
    }

    const temporaryCachePath = path.join(
      cacheRoot,
      `.${repositoryCacheKey(repositoryUrl)}.git.tmp-${randomUUID()}`,
    );
    try {
      await runGit(
        ['init', '--bare', temporaryCachePath],
        cacheRoot,
      );
      await runGit(
        ['config', 'extensions.worktreeConfig', 'true'],
        temporaryCachePath,
      );
      await runGit(
        ['config', 'core.longpaths', 'true'],
        temporaryCachePath,
      );
      await runGit(
        ['remote', 'add', 'origin', repositoryUrl],
        temporaryCachePath,
      );
      await fetchObjectCacheBranch(temporaryCachePath, branch);
      if (!await hasBranch(temporaryCachePath, branch)) {
        throw new Error(`selected git branch does not exist: ${branch}`);
      }
      const taskBranchExists = taskBranch
        ? await fetchOptionalObjectCacheBranch(temporaryCachePath, taskBranch)
        : false;
      await rename(temporaryCachePath, cachePath);
      return { cachePath, taskBranchExists };
    } catch (error) {
      await rm(temporaryCachePath, { recursive: true, force: true })
        .catch(() => undefined);
      throw error;
    }
  });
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

async function isUnmanagedProjectGitAdminPath(
  worktreeRoot: string,
  repositoryUrl: string,
  branch: string,
): Promise<boolean> {
  if (!await hasOwnGitAdminPath(worktreeRoot)) return false;
  if (!await gitSucceeds(['rev-parse', '--git-dir'], worktreeRoot)) return true;
  const selectedBranch = await configuredValue(worktreeRoot, 'od.selectedBranch');
  const configuredRepositoryUrl = await configuredValue(worktreeRoot, 'od.repositoryUrl');
  // A valid repository with both markers is either exact or is rejected by
  // the lock check in prepareProjectGitWorktree. An incomplete repository is
  // a partially-created managed worktree and must be rebuilt on cloud pull.
  return selectedBranch == null || configuredRepositoryUrl == null;
}

async function removeProjectGitAdminPath(worktreeRoot: string): Promise<void> {
  await rm(path.join(worktreeRoot, '.git'), { recursive: true, force: true });
  await rm(path.join(worktreeRoot, GIT_EMPTY_SPARSE_PATH), { force: true });
}

async function ensureProjectGitExcludeRules(worktreeRoot: string): Promise<void> {
  const gitDir = await worktreeGitDir(worktreeRoot);
  const excludePath = path.join(gitDir, 'info', 'exclude');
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
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync('git', [...args], {
      cwd,
      env: { ...process.env, ...extraEnv },
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return { stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    throw new Error(messageFromGitError(error, `git ${args[0] ?? ''} failed`));
  }
}

async function gitLabTokenFromCredentialHelper(
  remote: GitLabRemote,
  cwd: string,
): Promise<GitLabToken | null> {
  const protocol = new URL(remote.apiBaseUrl).protocol === 'http:' ? 'http' : 'https';
  let output: string;
  try {
    output = await runGitWithInput(
      ['credential', 'fill'],
      [
        `protocol=${protocol}`,
        `host=${remote.credentialHost}`,
        `path=${remote.credentialPath}`,
        '',
        '',
      ].join('\n'),
      cwd,
      15_000,
      GIT_NONINTERACTIVE_ENV,
    );
  } catch {
    // SSH remotes and machines without a configured helper have no HTTPS
    // credential available. Git operations can still fail explicitly later.
    return null;
  }
  const credential = parseGitCredentialOutput(output);
  if (!credential) return null;
  return await resolveGitLabCredentialToken({ credential, remote });
}

function isGitAuthenticationError(message: string): boolean {
  return /authentication|credential|permission denied|access denied|401|403/iu.test(message);
}

export function parseGitLabMergeRequestPushUrl(
  output: string,
  remote: GitLabRemote,
): string | null {
  const expectedOrigin = new URL(remote.webBaseUrl).origin;
  const matches = output.matchAll(
    /https?:\/\/[^\s<>"']+\/-\/merge_requests\/\d+(?:[?#][^\s<>"']*)?/giu,
  );
  for (const match of matches) {
    const candidate = match[0].replace(/[),.;\]}]+$/u, '');
    try {
      const url = new URL(candidate);
      if (url.origin === expectedOrigin) return url.toString();
    } catch {
      // Ignore URLs embedded in unexpected remote output.
    }
  }
  return null;
}

function gitPushOptionValue(value: string): string {
  return value
    .replace(/\u0000/gu, ' ')
    .replace(/\r\n|\r|\n/gu, ' ')
    .trim();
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
  if (relativeOutputDir.startsWith('..') || path.isAbsolute(relativeOutputDir)) {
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

async function managedProjectGitLabContext(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
}): Promise<{
  remote: GitLabRemote;
  relativeOutputDir: string;
  selectedBranch: string;
  taskBranch: string;
  worktreeRoot: string;
}> {
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const metadata = input.metadata!;
  const selectedBranch = metadata.defaultGitBranch!.branch.trim();
  // The locked metadata URL is the provider identity. `origin` may be
  // rewritten by url.<base>.insteadOf for enterprise proxies or local mirrors,
  // so resolving the GitLab API host from it would reject a valid workspace.
  const repositoryUrl = metadata.defaultGitBranch!.repositoryUrl.trim();
  const remote = parseGitLabRemote(repositoryUrl);
  if (!remote) {
    throw new Error('merge requests require a GitLab HTTP or SSH repository remote');
  }
  return {
    remote,
    relativeOutputDir: workspace.relativeOutputDir,
    selectedBranch,
    taskBranch: taskBranchFor(input.projectId),
    worktreeRoot: workspace.worktreeRoot,
  };
}

function projectGitLabFailure(error: unknown): never {
  if (error instanceof GitLabMergeRequestError) {
    throw new ProjectGitOperationError(
      error.message,
      error.failure === 'auth'
        ? 'GIT_MR_AUTH_FAILED'
        : error.failure === 'tls'
          ? 'GIT_MR_TLS_UNTRUSTED'
          : 'GIT_MR_CREATE_FAILED',
    );
  }
  throw error;
}

export async function getProjectGitLabTokenStatus(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  dataDir: string;
}): Promise<ProjectGitLabTokenStatusResponse> {
  const { remote, worktreeRoot } = await managedProjectGitLabContext(input);
  return await readGitLabTokenStatus(
    input.dataDir,
    remote,
    () => gitLabTokenFromCredentialHelper(remote, worktreeRoot),
  );
}

export async function setProjectGitLabToken(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  dataDir: string;
  token: string;
}): Promise<ProjectGitLabTokenStatusResponse> {
  const value = input.token.trim();
  if (!value) throw new Error('GitLab access token is required');
  const { remote } = await managedProjectGitLabContext(input);
  const token = { scheme: 'private-token' as const, value };
  await validateGitLabProjectAccess({ remote, token }).catch(projectGitLabFailure);
  await setStoredGitLabToken(input.dataDir, remote, token);
  return { configured: true, source: 'stored' };
}

export async function clearProjectGitLabToken(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  dataDir: string;
}): Promise<ProjectGitLabTokenStatusResponse> {
  const { remote, worktreeRoot } = await managedProjectGitLabContext(input);
  await clearStoredGitLabToken(input.dataDir, remote);
  return await readGitLabTokenStatus(
    input.dataDir,
    remote,
    () => gitLabTokenFromCredentialHelper(remote, worktreeRoot),
  );
}

function contextCheckoutPath(dataDir: string, repositoryUrl: string, branch: string): string {
  return path.join(
    dataDir,
    GIT_CONTEXT_CACHE_DIR_NAME,
    repositoryCacheKey(repositoryUrl),
    createHash('sha256').update(branch).digest('hex'),
  );
}

async function usableSharedContextCheckout(
  contextPath: string,
  repositoryUrl: string,
  branch: string,
): Promise<boolean> {
  try {
    const contextStat = await stat(contextPath);
    if (!contextStat.isDirectory()) return false;
    if (!await gitSucceeds(['rev-parse', '--show-toplevel'], contextPath)) return false;
    const configuredUrl = await configuredValue(contextPath, 'od.repositoryUrl');
    const configuredBranch = await configuredValue(contextPath, 'od.selectedBranch');
    if (!sameRepositoryUrlForCache(configuredUrl ?? '', repositoryUrl)
      || configuredBranch !== branch) return false;
    return await gitSucceeds(
      ['diff', '--quiet', 'HEAD', `refs/heads/${branch}`],
      contextPath,
    );
  } catch {
    return false;
  }
}

export async function getSharedProjectGitContextCheckout(input: {
  repositoryUrl: string;
  branch: string;
  dataDir: string;
}): Promise<string> {
  const repositoryUrl = input.repositoryUrl.trim();
  const branch = input.branch.trim();
  if (!repositoryUrl || !branch) throw new Error('git context checkout requires repository and branch');
  const { cachePath } = await ensureGitObjectCache(repositoryUrl, branch, input.dataDir);
  const contextPath = contextCheckoutPath(input.dataDir, repositoryUrl, branch);
  return await withGitObjectCacheOperation(cachePath, async () => {
    if (await usableSharedContextCheckout(contextPath, repositoryUrl, branch)) {
      return contextPath;
    }

    const contextStat = await stat(contextPath).catch(() => null);
    if (contextStat) {
      await rm(contextPath, { recursive: true, force: true });
    }
    try {
      // A stale rebuild removes the checkout directory, but its worktree
      // registration stays behind; prune it before re-adding the same path.
      await runGit(['worktree', 'prune'], cachePath);
      await runGit(
        ['worktree', 'add', '--detach', contextPath, `refs/heads/${branch}`],
        cachePath,
        GIT_CLONE_TIMEOUT_MS,
      );
      await runGit(
        ['config', '--worktree', 'core.bare', 'false'],
        contextPath,
      );
      await runGit(
        ['config', '--worktree', 'od.repositoryUrl', repositoryUrl],
        contextPath,
      );
      await runGit(
        ['config', '--worktree', 'od.selectedBranch', branch],
        contextPath,
      );
      return contextPath;
    } catch (error) {
      await rm(contextPath, { recursive: true, force: true }).catch(() => undefined);
      await runGit(['worktree', 'prune'], cachePath).catch(() => undefined);
      throw error;
    }
  });
}

async function createSparseTaskWorktree(
  input: PrepareProjectGitWorktreeInput,
  worktreeRoot: string,
  targetDir: string,
  repositoryUrl: string,
  branch: string,
  rootExisted: boolean,
): Promise<PrepareProjectGitWorktreeResult> {
  const taskBranch = taskBranchFor(input.projectId);
  const {
    cachePath,
    taskBranchExists,
  } = await ensureGitObjectCache(
    repositoryUrl,
    branch,
    input.dataDir,
    input.preferRemoteTaskBranch ? taskBranch : undefined,
  );

  let sourceRef = taskBranchExists
    ? `origin/${taskBranch}`
    : `origin/${branch}`;
  await runGit(['worktree', 'prune'], cachePath);
  const taskBranchCacheExists = await hasBranch(cachePath, taskBranch);
  if (taskBranchCacheExists && taskBranchExists) {
    // The cache branch can survive a removed or damaged task `.git`. Align it
    // with the remote before the rebuilt worktree checks it out.
    await runGit(
      ['branch', '-f', taskBranch, `origin/${taskBranch}`],
      cachePath,
      GIT_CLONE_TIMEOUT_MS,
    );
  }
  if (taskBranchCacheExists) {
    sourceRef = `refs/heads/${taskBranch}`;
  }

  await withGitObjectCacheOperation(cachePath, async () => {
    await runGit(
      [
        'worktree',
        'add',
        '--no-checkout',
        ...(rootExisted ? ['--force'] : []),
        ...(taskBranchCacheExists
          ? []
          : ['--track', '-b', taskBranch]),
        worktreeRoot,
        sourceRef,
      ],
      cachePath,
      GIT_CLONE_TIMEOUT_MS,
    );
    await runGit(
      ['config', '--worktree', 'core.bare', 'false'],
      worktreeRoot,
    );
    await runGit(['sparse-checkout', 'init', '--no-cone'], worktreeRoot);
    await runGit(
      ['sparse-checkout', 'set', GIT_EMPTY_SPARSE_PATH],
      worktreeRoot,
    );
    await runGit(['checkout', taskBranch], worktreeRoot);
    await runGit(
      [
        'branch',
        '--set-upstream-to',
        taskBranchExists ? `origin/${taskBranch}` : `origin/${branch}`,
        taskBranch,
      ],
      worktreeRoot,
    );
    await runGit(['config', '--worktree', 'od.repositoryUrl', repositoryUrl], worktreeRoot);
    await runGit(['config', '--worktree', 'od.selectedBranch', branch], worktreeRoot);
    await ensureProjectGitExcludeRules(worktreeRoot);
  });

  const checkedOut = await currentGitBranch(worktreeRoot);
  if (checkedOut !== taskBranch) {
    throw new Error(`git workspace did not select branch ${taskBranch}`);
  }
  await mkdir(targetDir, { recursive: true });
  const contextCheckoutPathValue = await getSharedProjectGitContextCheckout({
    repositoryUrl,
    branch,
    dataDir: input.dataDir,
  });
  return {
    gitDir: path.join(worktreeRoot, '.git'),
    worktreeRoot,
    targetDir,
    contextCheckoutPath: contextCheckoutPathValue,
    branch: taskBranch,
    selectedBranch: branch,
    worktreeCreated: true,
  };
}

/**
 * Ensure a selected branch is represented by a sparse task worktree plus a
 * shared read-only reference checkout. Home creation and the in-project
 * default-branch PATCH share this helper.
 */
async function prepareProjectGitWorktreeUnlocked(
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
  const hadGitAdminPath = rootStat?.isDirectory() === true
    && await hasOwnGitAdminPath(worktreeRoot);
  if (rootStat?.isDirectory() && await hasOwnGitAdminPath(worktreeRoot)) {
    if (!await gitSucceeds(['rev-parse', '--git-dir'], worktreeRoot)) {
      throw new Error('task directory contains invalid git metadata');
    }
    const adminStat = await stat(path.join(worktreeRoot, '.git'));
    if (adminStat.isFile()) {
      await runGit(['config', '--worktree', 'od.repositoryUrl', repositoryUrl], worktreeRoot);
      await runGit(['config', '--worktree', 'od.selectedBranch', branch], worktreeRoot);
    } else {
      await runGit(['config', 'od.repositoryUrl', repositoryUrl], worktreeRoot);
      await runGit(['config', 'od.selectedBranch', branch], worktreeRoot);
    }
    await ensureProjectGitExcludeRules(worktreeRoot);
    const contextCheckoutPath = await getSharedProjectGitContextCheckout({
      repositoryUrl,
      branch,
      dataDir: input.dataDir,
    });
    await mkdir(targetDir, { recursive: true });
    return {
      gitDir: path.join(worktreeRoot, '.git'),
      worktreeRoot,
      targetDir,
      contextCheckoutPath,
      branch: taskBranch,
      selectedBranch: branch,
      worktreeCreated: false,
    };
  }

  const entries = rootStat?.isDirectory() ? await readdir(worktreeRoot) : [];
  const unmanaged = entries.filter((entry) => entry !== '.git' && entry !== '.file-versions');
  if (unmanaged.length > 0 && !input.allowExistingPulledFiles) {
    throw new Error(
      `task directory already contains files outside Git metadata: ${
        unmanaged.slice(0, 5).join(', ')
      }`,
    );
  }
  await mkdir(worktreeRoot, { recursive: true });
  const stagedEntries = new Map<string, string>();
  let stageRoot: string | null = null;
  if (unmanaged.length > 0) {
    // A cloud pull materializes deliverables before the daemon can attach
    // Git. Move only this pulled tree aside for the sparse worktree creation,
    // then restore it as the task's initial output.
    stageRoot = path.join(
      path.dirname(worktreeRoot),
      `.${input.projectId}.git-prepare-${randomUUID()}`,
    );
    await mkdir(stageRoot, { recursive: true });
    try {
      for (const entry of unmanaged) {
        const stagedPath = path.join(stageRoot, entry);
        await mkdir(path.dirname(stagedPath), { recursive: true });
        await rename(path.join(worktreeRoot, entry), stagedPath);
        stagedEntries.set(entry, stagedPath);
      }
    } catch (error) {
      await rm(stageRoot, { recursive: true, force: true });
      throw error;
    }
  }

  let restored = false;
  try {
    const result = await createSparseTaskWorktree(
      input,
      worktreeRoot,
      targetDir,
      repositoryUrl,
      branch,
      rootStat?.isDirectory() === true,
    );
    try {
      for (const [entry, stagedPath] of stagedEntries) {
        const restoredPath = path.join(worktreeRoot, entry);
        await mkdir(path.dirname(restoredPath), { recursive: true });
        await rename(stagedPath, restoredPath);
      }
      restored = true;
      return result;
    } finally {
      if (!restored && stageRoot) {
        // Keep unrecovered pull data in the sibling stage instead of deleting
        // it. A later manual recovery can complete the attachment.
        console.error(`Preserved staged pulled files at ${stageRoot}`);
      }
    }
  } catch (error) {
    if (!hadGitAdminPath) {
      await removeProjectGitAdminPath(worktreeRoot).catch(() => undefined);
      const onlyWorktreeCreatedRoot = !rootStat?.isDirectory();
      if (onlyWorktreeCreatedRoot
        && (await readdir(worktreeRoot)).length === 0) {
        await rm(worktreeRoot, { force: true }).catch(() => undefined);
      }
    }
    if (stagedEntries.size > 0) {
      try {
        for (const [entry, stagedPath] of stagedEntries) {
          const restoredPath = path.join(worktreeRoot, entry);
          await mkdir(path.dirname(restoredPath), { recursive: true });
          await rename(stagedPath, restoredPath);
        }
        stagedEntries.clear();
        await rm(stageRoot!, { recursive: true, force: true });
      } catch (restoreError) {
        console.error(`Preserved staged pulled files at ${stageRoot}`);
        console.error('Failed to restore staged pulled files after git setup:', restoreError);
      }
    }
    throw error;
  } finally {
    if (stageRoot && restored) {
      await rm(stageRoot, { recursive: true, force: true });
    }
  }

}

/**
 * First Git activation and the first run can race while worktree markers are
 * still being written. Serialize per worktree so the run waits for activation
 * instead of rejecting a partially initialized (but valid) selection.
 */
export async function prepareProjectGitWorktree(
  input: PrepareProjectGitWorktreeInput,
): Promise<PrepareProjectGitWorktreeResult | null> {
  const metadata = input.metadata;
  const defaultGitBranch = metadata?.defaultGitBranch;
  const branch = typeof defaultGitBranch?.branch === 'string'
    ? defaultGitBranch.branch.trim()
    : '';
  if (!defaultGitBranch || !branch) return null;

  if (!(await gitSucceeds(['check-ref-format', '--branch', branch], input.dataDir))) {
    throw new Error(`invalid git branch: ${branch}`);
  }
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  return withProjectWorktreePreparation(
    worktreeRoot,
    () => prepareProjectGitWorktreeUnlocked(input),
  );
}

/**
 * Fetch only the selected upstream ref, then refresh the shared read-only
 * reference checkout to the fetched branch tip. This intentionally never
 * checks out, merges, or resets the task worktree; the task's current working
 * tree is the authoritative deliverable surface and must remain untouched.
 */
export async function fetchSelectedProjectGitBranch(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  dataDir: string;
}): Promise<ProjectGitPullResult> {
  const defaultGitBranch = input.metadata?.defaultGitBranch;
  if (!defaultGitBranch) throw new Error('git workspace has not been prepared');
  const activeMetadata: ProjectMetadata = {
    ...input.metadata!,
    defaultGitBranch: {
      ...defaultGitBranch,
      worktreeState: 'active',
    },
  };
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    activeMetadata,
  );
  if (!(await hasOwnGitAdminPath(worktreeRoot))) {
    await prepareProjectGitWorktree({
      ...input,
      metadata: activeMetadata,
    });
  }
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    activeMetadata,
  );
  const selectedBranch = defaultGitBranch.branch.trim();
  await runGit(
    [
      'fetch',
      '--no-tags',
      'origin',
      `+refs/heads/${selectedBranch}:refs/remotes/origin/${selectedBranch}`,
    ],
    workspace.worktreeRoot,
    GIT_CLONE_TIMEOUT_MS,
  );
  // Refreshing the shared context checkout fetches the same branch into the
  // daemon-owned cache and rebuilds the detached checkout when it lags, so
  // agent context follows the pulled branch tip without touching the task
  // worktree.
  await getSharedProjectGitContextCheckout({
    repositoryUrl: defaultGitBranch.repositoryUrl.trim(),
    branch: selectedBranch,
    dataDir: input.dataDir,
  });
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
  await runGit(
    ['add', '--sparse', '--all', '--', ...pathspec],
    workspace.worktreeRoot,
  );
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
      ['push', '--set-upstream', 'origin', taskBranch],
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
 * Push the already-committed immutable task branch and ask GitLab to create
 * the MR in the same push. This reuses the user's normal Git authentication
 * without persisting its secret. The REST API remains the fallback when GitLab
 * does not return an MR URL, notably when the branch is already up to date and
 * Git ignores push options.
 */
export async function createProjectGitMergeRequest(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  dataDir: string;
  description: string;
  token?: string;
  saveToken?: boolean;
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

  const context = await managedProjectGitLabContext(input);
  const title = description.split(/\r?\n/u, 1)[0]?.trim().slice(0, 200)
    || 'Update task outputs';
  const headCommit = (await runGit(['rev-parse', 'HEAD'], context.worktreeRoot)).trim();
  const changedFiles = (await runGit(
    [
      'diff',
      '--name-only',
      '--find-renames',
      `origin/${context.selectedBranch}...HEAD`,
      '--',
      ...projectGitOutputPathspec(context.relativeOutputDir),
    ],
    context.worktreeRoot,
  )).split('\n').filter(Boolean).length;

  let pushOutput: { stdout: string; stderr: string };
  try {
    pushOutput = await runGitWithDiagnostics(
      [
        'push',
        '--set-upstream',
        '--push-option',
        'merge_request.create',
        '--push-option',
        `merge_request.target=${context.selectedBranch}`,
        '--push-option',
        `merge_request.title=${title}`,
        '--push-option',
        `merge_request.description=${gitPushOptionValue(description)}`,
        'origin',
        context.taskBranch,
      ],
      context.worktreeRoot,
      GIT_CLONE_TIMEOUT_MS,
      GIT_NONINTERACTIVE_ENV,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new ProjectGitOperationError(
      'failed to push task branch before creating merge request',
      isGitAuthenticationError(message) ? 'GIT_MR_AUTH_FAILED' : 'GIT_PUSH_FAILED',
      { cause: error },
    );
  }

  const pushedMergeRequestUrl = parseGitLabMergeRequestPushUrl(
    `${pushOutput.stdout}\n${pushOutput.stderr}`,
    context.remote,
  );
  if (pushedMergeRequestUrl) {
    return {
      projectId: input.projectId,
      branch: context.taskBranch,
      selectedBranch: context.selectedBranch,
      commit: headCommit,
      changedFiles,
      pushed: true,
      mergeRequestCreated: true,
      mergeRequestUrl: pushedMergeRequestUrl,
    };
  }

  // Git drivers do not send push options when the remote branch is already
  // up to date. Only that fallback needs GitLab API authentication.
  const resolvedToken = await resolveGitLabToken({
    dataDir: input.dataDir,
    remote: context.remote,
    ...(input.token?.trim() ? { explicitToken: input.token } : {}),
    resolveGitCredentialToken: () => (
      gitLabTokenFromCredentialHelper(context.remote, context.worktreeRoot)
    ),
  });
  if (!resolvedToken) {
    throw new ProjectGitOperationError(
      'The branch is already up to date; a GitLab access token is required to create the merge request through the API',
      'GIT_MR_TOKEN_REQUIRED',
    );
  }

  if (input.token?.trim() && input.saveToken) {
    await validateGitLabProjectAccess({
      remote: context.remote,
      token: resolvedToken.token,
    }).catch(projectGitLabFailure);
    await setStoredGitLabToken(input.dataDir, context.remote, resolvedToken.token);
  }

  let mergeRequest: Awaited<ReturnType<typeof ensureGitLabMergeRequest>>;
  try {
    mergeRequest = await ensureGitLabMergeRequest({
      description,
      remote: context.remote,
      sourceBranch: context.taskBranch,
      targetBranch: context.selectedBranch,
      title,
      token: resolvedToken.token,
    });
  } catch (error) {
    if (
      resolvedToken.source === 'git-credential'
      && error instanceof GitLabMergeRequestError
      && error.failure === 'auth'
    ) {
      throw new ProjectGitOperationError(
        'Git credentials can push the branch but cannot access the GitLab API when there are no new commits; a GitLab access token is required',
        'GIT_MR_TOKEN_REQUIRED',
      );
    }
    projectGitLabFailure(error);
  }

  return {
    projectId: input.projectId,
    branch: context.taskBranch,
    selectedBranch: context.selectedBranch,
    commit: headCommit,
    changedFiles,
    pushed: true,
    mergeRequestCreated: mergeRequest.created,
    mergeRequestUrl: mergeRequest.url,
  };
}

/**
 * Promote a deferred Git selection on the next run. The task root itself is
 * initialized as the Git workspace. Callers must persist the returned metadata
 * atomically.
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
  await mkdir(worktreeRoot, { recursive: true });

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

  if (!prepared) throw new Error('git workspace preparation returned no result');
  return activeMetadata;
}

/**
 * Attach the Git-backed task root after cloud synchronization. Pulled
 * deliverables stay in the task root and become the new worktree's first
 * uncommitted output.
 */
export async function settlePulledProjectGitWorktree(
  input: ProjectGitWorktreeInput,
): Promise<PrepareProjectGitWorktreeResult | null> {
  if (!hasGitWorktreeMetadata(input.metadata)) return null;
  const metadata = activatePendingProjectGitWorktree(input.metadata)!;
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  const rootStat = await stat(worktreeRoot).catch(() => null);
  if (rootStat?.isDirectory()) {
    if (
      await hasOwnGitAdminPath(worktreeRoot)
      && !await isUnmanagedProjectGitAdminPath(
        worktreeRoot,
        metadata.defaultGitBranch!.repositoryUrl.trim(),
        metadata.defaultGitBranch!.branch.trim(),
      )
    ) {
      const workspace = await assertActiveManagedGitWorkspace(
        input.projectsRoot,
        input.projectId,
        metadata,
      );
      const { repositoryUrl, branch } = metadata.defaultGitBranch!;
      const taskBranch = taskBranchFor(input.projectId);
      const { taskBranchExists } = await ensureGitObjectCache(
        repositoryUrl.trim(),
        branch.trim(),
        input.dataDir,
        taskBranch,
      );
      if (taskBranchExists) {
        // HDW content has already replaced the working tree before settlement.
        // Mixed reset moves the managed task branch and index to the remote
        // baseline without checking out or deleting the authoritative files.
        await runGit(
          ['reset', '--mixed', `refs/remotes/origin/${taskBranch}`],
          workspace.worktreeRoot,
        );
      }
      const contextCheckoutPath = await getSharedProjectGitContextCheckout({
        repositoryUrl: repositoryUrl.trim(),
        branch: branch.trim(),
        dataDir: input.dataDir,
      });
      return {
        gitDir: path.join(workspace.worktreeRoot, '.git'),
        worktreeRoot: workspace.worktreeRoot,
        targetDir: workspace.outputDir,
        contextCheckoutPath,
        branch: taskBranch,
        selectedBranch: branch.trim(),
        worktreeCreated: false,
      };
    }
    await removeProjectGitAdminPath(worktreeRoot).catch(() => undefined);
  }
  return prepareProjectGitWorktree({
    ...input,
    metadata,
    allowExistingPulledFiles: true,
    preferRemoteTaskBranch: true,
  });
}

/**
 * Remove a task worktree and its deliverable root, then prune the shared
 * repository registration. Imported folders and legacy local clones remain
 * direct filesystem removals.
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
  const repositoryUrl = typeof input.metadata?.defaultGitBranch?.repositoryUrl === 'string'
    ? input.metadata.defaultGitBranch.repositoryUrl.trim()
    : '';
  if (repositoryUrl) {
    try {
      await runGit(
        ['worktree', 'remove', '--force', worktreeRoot],
        repositoryObjectCachePath(input.dataDir, repositoryUrl),
      );
    } catch {
      await rm(worktreeRoot, { recursive: true, force: true });
    }
    await runGit(
      ['worktree', 'prune'],
      repositoryObjectCachePath(input.dataDir, repositoryUrl),
    ).catch(() => undefined);
  } else {
    await rm(worktreeRoot, { recursive: true, force: true });
  }
  return true;
}
