import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { ProjectMetadata } from '@open-design/contracts';

import {
  isSafeId,
  resolveProjectDir,
  resolveProjectWorktreeRoot,
  usesProjectGitWorktree,
} from './projects.js';

const GIT_COMMAND_TIMEOUT_MS = 120_000;
const GIT_FETCH_TIMEOUT_MS = 300_000;
const GIT_CLONE_TIMEOUT_MS = 600_000;

const execFileAsync = promisify(execFile);

export function resolveDefaultGitCacheDir(
  metadata: ProjectMetadata | null | undefined,
  dataDir: string,
): string | null {
  const branch = metadata?.defaultGitBranch;
  if (!branch || typeof branch !== 'object') return null;
  const repositoryUrl = typeof branch.repositoryUrl === 'string' ? branch.repositoryUrl.trim() : '';
  const normalizedDataDir = dataDir.trim();
  if (!repositoryUrl || !normalizedDataDir || !branch.branch) return null;
  const repositoryId = createHash('sha256').update(repositoryUrl).digest('hex');
  return path.join(normalizedDataDir, 'git-cache', `${repositoryId}.git`);
}

export interface PrepareProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
}

export interface PrepareProjectGitWorktreeResult {
  cacheDir: string;
  /** Directory holding the worktree's `.git` file. */
  worktreeRoot: string;
  /** Daemon-owned project output directory below `.hidesign/<projectId>`. */
  targetDir: string;
  branch: string;
  selectedBranch: string;
  /** True when Git created this checkout; false for an already-valid worktree. */
  worktreeCreated: boolean;
}

export interface ActivatePendingProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
}

export const PROJECT_GIT_TASK_BRANCH_PREFIX = 'hidesign';
const LEGACY_PROJECT_GIT_TASK_BRANCH_PREFIX = 'hideisgn';

type DeferredProjectGitWorktreeState = 'pending' | 'switching';

function isDeferredProjectGitWorktreeState(
  state: unknown,
): state is DeferredProjectGitWorktreeState {
  return state === 'pending' || state === 'switching';
}

/**
 * Natural-language Git requests are otherwise free to invent a feature branch.
 * Managed tasks always target their daemon-created worktree branch, while the
 * user's selected branch remains the read-only MR base.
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
  const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}/${projectId}`;
  return [
    '',
    '',
    'Managed Git worktree rule:',
    `This project is a sparse Git worktree for repository ${JSON.stringify(repositoryUrl)}.`,
    `Its only writable task branch is ${JSON.stringify(taskBranch)}.`,
    'The daemon stages deliverable changes automatically, but it does not auto-commit them.',
    `All commits and pushes must go to ${taskBranch}. Do not create, switch to, or push another branch (including feat/*).`,
    `For an MR or PR, use ${taskBranch} as the source branch and ${JSON.stringify(branch)} as the target branch. If a commit message was not supplied, ask the user for one before committing.`,
    `After the user confirms the commit message, commit on ${taskBranch}; if ${taskBranch} is not on the remote, push it and set upstream first.`,
    `Never push to or modify ${JSON.stringify(branch)} directly.`,
    'Keep sparse checkout enabled; do not materialize unrelated upstream files into this worktree.',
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

async function ensureBareCache(
  repositoryUrl: string,
  branch: string,
  cacheDir: string,
  dataDir: string,
): Promise<void> {
  await mkdir(cacheDir, { recursive: true });
  const entries = await readdir(cacheDir);
  if (entries.length === 0) {
    try {
      await runGit(
        [
          'clone',
          '--bare',
          '--no-local',
          '--filter=blob:none',
          '--branch',
          branch,
          '--single-branch',
          '--',
          repositoryUrl,
          cacheDir,
        ],
        dataDir,
        GIT_CLONE_TIMEOUT_MS,
      );
      await runGit(
        ['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
        cacheDir,
      );
      await runGit(
        ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`],
        cacheDir,
        GIT_FETCH_TIMEOUT_MS,
      );
      return;
    } catch (error) {
      if (selectedRemoteBranchMissing(error, branch)) {
        throw new Error(`selected git branch does not exist: ${branch}`);
      }
      throw error;
    }
  }

  const bareState = (await runGit(['rev-parse', '--is-bare-repository'], cacheDir)).trim();
  if (bareState !== 'true') {
    throw new Error('configured git cache is not a bare git repository');
  }
  try {
    await runGit(
      [
        'fetch',
        '--no-tags',
        'origin',
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
      ],
      cacheDir,
      GIT_FETCH_TIMEOUT_MS,
    );
  } catch (error) {
    if (selectedRemoteBranchMissing(error, branch)) {
      throw new Error(`selected git branch does not exist: ${branch}`);
    }
    throw error;
  }
}

async function canonicalGitPath(value: string): Promise<string> {
  const normalized = path.resolve(value.trim());
  try {
    return await realpath(normalized);
  } catch {
    return normalized;
  }
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}

async function isManagedGitCachePath(commonDir: string, dataDir: string): Promise<boolean> {
  const cacheRoot = await canonicalGitPath(path.resolve(dataDir, 'git-cache'));
  return commonDir === cacheRoot
    || commonDir.startsWith(`${cacheRoot}${path.sep}`);
}

async function detachManagedWorktreeAdminPath(
  worktreeRoot: string,
  dataDir: string,
): Promise<void> {
  const adminPath = path.join(worktreeRoot, '.git');
  const adminStat = await lstat(adminPath);
  if (adminStat.isDirectory()) {
    throw new Error('task directory belongs to a different git repository');
  }

  const commonDir = await gitCommonDir(worktreeRoot);
  if (!await isManagedGitCachePath(commonDir, dataDir)) {
    throw new Error('task directory belongs to a different git repository');
  }
  if (await configuredValue(worktreeRoot, 'od.selectedBranch') == null) {
    throw new Error('task directory is not a managed git worktree');
  }

  await rm(adminPath, { force: true });
  await runGit(['worktree', 'prune'], commonDir);
}

async function gitCommonDir(cwd: string): Promise<string> {
  const stdout = await runGit(
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    cwd,
  );
  return canonicalGitPath(stdout.trim());
}

/**
 * Git discovers repositories by walking upward. A task directory nested inside
 * another checkout therefore reports the parent repository until it owns its
 * own `.git`; managed roots must ignore that inherited repository.
 */
async function hasOwnGitAdminPath(worktreeRoot: string): Promise<boolean> {
  try {
    await stat(path.join(worktreeRoot, '.git'));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

async function currentGitBranch(cwd: string): Promise<string> {
  const stdout = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  return stdout.trim();
}

async function refExists(cwd: string, ref: string): Promise<boolean> {
  return gitSucceeds(['rev-parse', '--verify', '--quiet', ref], cwd);
}

async function configuredValue(cwd: string, key: string): Promise<string | null> {
  try {
    const value = await runGit(['config', key], cwd);
    return value.trim();
  } catch {
    return null;
  }
}

async function assertNoCheckedOutConflicts(
  cwd: string,
  commit: string,
  targetDir: string,
): Promise<void> {
  const stdout = await runGit(
    ['ls-tree', '-r', '--name-only', '-z', commit],
    cwd,
  );
  const branchFiles = stdout.split('\0').filter(Boolean);
  if (branchFiles.length === 0) return;

  const existing = new Set<string>();
  for (const relativePath of branchFiles) {
    try {
      await stat(path.join(targetDir, relativePath));
      existing.add(relativePath);
    } catch {
      // The checked-out file can safely be materialized by worktree add.
    }
  }
  if (existing.size > 0) {
    throw new Error(
      `task directory already contains selected branch files: ${
        Array.from(existing).slice(0, 5).join(', ')
      }`,
    );
  }
}

/**
 * Keep the task worktree's commit metadata connected to its task branch while
 * materializing only daemon-owned output. Upstream branch trees stay in the
 * partial bare cache and are never expanded into the task directory.
 */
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
  // `sparse-checkout set` updates the pattern but not an index created by
  // `worktree add --no-checkout`; refresh the index without checking out
  // paths excluded by the pattern.
  await runGit(['read-tree', '-mu', 'HEAD'], worktreeRoot);
}

async function assertNoUnmanagedWorktreeRootEntries(
  worktreeRoot: string,
): Promise<void> {
  const entries = await readdir(worktreeRoot);
  const unmanaged = entries.filter((entry) => entry !== '.git' && entry !== '.hidesign');
  if (unmanaged.length > 0) {
    throw new Error(
      `task directory already contains files outside .hidesign: ${
        unmanaged.slice(0, 5).join(', ')
      }`,
    );
  }
}

async function addWorktreePreservingOutputDir(
  cacheDir: string,
  worktreeRoot: string,
  args: readonly string[],
): Promise<void> {
  const outputDir = path.join(worktreeRoot, '.hidesign');
  const hasOutputDir = await stat(outputDir)
    .then(() => true)
    .catch((error: NodeJS.ErrnoException) => {
      if (error?.code === 'ENOENT') return false;
      throw error;
    });
  if (!hasOutputDir) {
    await runGit(['worktree', 'add', ...args], cacheDir);
    return;
  }

  // Git refuses to add a worktree to a non-empty directory, even with force.
  // The output directory is daemon-owned, so briefly move it aside and restore
  // it after Git has created the checkout with its real admin paths.
  const backupDir = `${worktreeRoot}.hidesign-backup-${randomUUID()}`;
  await rename(worktreeRoot, backupDir);
  let worktreeAdded = false;
  try {
    await runGit(['worktree', 'add', ...args], cacheDir);
    worktreeAdded = true;
    await rename(path.join(backupDir, '.hidesign'), outputDir);
  } catch (error) {
    if (worktreeAdded) {
      await runGit(['worktree', 'remove', '--force', worktreeRoot], cacheDir)
        .catch(() => undefined);
    }
    await rm(worktreeRoot, { recursive: true, force: true });
    await rename(backupDir, worktreeRoot);
    throw error;
  }
  await rm(backupDir, { recursive: true, force: true });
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
    await rename(source, destination);
  }
}

/**
 * Ensure a selected branch is represented on disk by an on-demand bare Git
 * cache and a task-directory worktree. Home creation and the in-project
 * default-branch PATCH share this helper.
 */
export async function prepareProjectGitWorktree(
  input: PrepareProjectGitWorktreeInput,
): Promise<PrepareProjectGitWorktreeResult | null> {
  const cacheDir = resolveDefaultGitCacheDir(input.metadata, input.dataDir);
  if (!cacheDir) return null;

  const metadata = input.metadata!;
  const branch = typeof metadata.defaultGitBranch?.branch === 'string'
    ? metadata.defaultGitBranch.branch.trim()
    : '';
  if (!branch) return null;
  const repositoryUrl = typeof metadata.defaultGitBranch?.repositoryUrl === 'string'
    ? metadata.defaultGitBranch.repositoryUrl.trim()
    : '';
  const taskBranch = `${PROJECT_GIT_TASK_BRANCH_PREFIX}/${input.projectId}`;
  const legacyTaskBranch = `${LEGACY_PROJECT_GIT_TASK_BRANCH_PREFIX}/${input.projectId}`;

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
  if (!(await gitSucceeds(['check-ref-format', '--branch', taskBranch], input.dataDir))) {
    throw new Error(`invalid git task branch: ${taskBranch}`);
  }

  await ensureBareCache(repositoryUrl, branch, cacheDir, input.dataDir);
  const targetDir = resolveProjectDir(input.projectsRoot, input.projectId, metadata);
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  const remoteRef = `origin/${branch}`;
  let taskBranchExists = await refExists(cacheDir, `refs/heads/${taskBranch}`);
  const remoteBranchExists = await refExists(cacheDir, remoteRef);

  // Preserve commits made on the pre-fix task branch naming while moving new
  // worktree attachments to the canonical `hidesign/<projectId>` name.
  if (!taskBranchExists && await refExists(cacheDir, `refs/heads/${legacyTaskBranch}`)) {
    await runGit(['branch', '-m', legacyTaskBranch, taskBranch], cacheDir);
    await runGit(['branch', '--set-upstream-to', remoteRef, taskBranch], cacheDir);
    taskBranchExists = true;
  }

  if (!taskBranchExists && !remoteBranchExists) {
    throw new Error(`selected git branch does not exist: ${branch}`);
  }

  const branchRef = taskBranchExists ? taskBranch : remoteRef;
  await mkdir(worktreeRoot, { recursive: true });
  const rootStat = await stat(worktreeRoot).catch(() => null);
  if (rootStat?.isDirectory()) {
    const hasOwnGit = await hasOwnGitAdminPath(worktreeRoot);
    if (hasOwnGit && await gitSucceeds(['rev-parse', '--git-dir'], worktreeRoot)) {
      const targetCommonDir = await gitCommonDir(worktreeRoot);
      if (!samePath(cacheDir, targetCommonDir)) {
        // A repository switch intentionally happens only at the next run.
        // Detach the daemon-owned admin link so checkout contents stay intact.
        await assertNoUnmanagedWorktreeRootEntries(worktreeRoot);
        await detachManagedWorktreeAdminPath(worktreeRoot, input.dataDir);
      } else {
        const activeBranch = await currentGitBranch(worktreeRoot);
        const configuredSelectedBranch = await configuredValue(
          worktreeRoot,
          'od.selectedBranch',
        );
        if (activeBranch !== taskBranch || configuredSelectedBranch !== branch) {
          await runGit(
            ['checkout', '-B', taskBranch, remoteRef],
            worktreeRoot,
          );
        }
        else if (!(await refExists(cacheDir, `refs/heads/${taskBranch}`))) {
          throw new Error(`git task branch does not exist: ${taskBranch}`);
        }
        await applyTaskSparseCheckout(worktreeRoot, input.projectId);
        await runGit(
          ['config', 'od.selectedBranch', branch],
          worktreeRoot,
        );
        await mkdir(targetDir, { recursive: true });
        return {
          cacheDir,
          worktreeRoot,
          targetDir,
          branch: taskBranch,
          selectedBranch: branch,
          worktreeCreated: false,
        };
      }
    }

    // A cloud pull stages content at the outer root, then settles outputs
    // into `.hidesign`. That leaves only Git's eventual `.git` and the output
    // directory behind, which is the one safe non-empty case for worktree add.
    await assertNoUnmanagedWorktreeRootEntries(worktreeRoot);

    await assertNoCheckedOutConflicts(cacheDir, branchRef, targetDir);
  }

  // Each task owns `hidesign/<projectId>`, so multiple tasks can share the same
  // selected upstream branch without checking out that branch more than once.
  if (taskBranchExists) {
    await addWorktreePreservingOutputDir(
      cacheDir,
      worktreeRoot,
      ['--force', '--no-checkout', worktreeRoot, taskBranch],
    );
  } else {
    await addWorktreePreservingOutputDir(
      cacheDir,
      worktreeRoot,
      ['--force', '--no-checkout', '--track', '-b', taskBranch, worktreeRoot, remoteRef],
    );
  }
  await applyTaskSparseCheckout(worktreeRoot, input.projectId);
  await runGit(['branch', '--set-upstream-to', remoteRef, taskBranch], cacheDir);
  await runGit(['config', 'od.selectedBranch', branch], worktreeRoot);

  const checkedOut = await currentGitBranch(worktreeRoot);
  if (checkedOut !== taskBranch) {
    throw new Error(`git worktree did not select branch ${taskBranch}`);
  }
  await mkdir(targetDir, { recursive: true });
  return {
    cacheDir,
    worktreeRoot,
    targetDir,
    branch: taskBranch,
    selectedBranch: branch,
    worktreeCreated: true,
  };
}

/**
 * Promote a deferred Git selection on the next run. A pending selection
 * migrates legacy task-root outputs before Git is attached; a switching
 * selection keeps its existing output directory and moves only the admin path.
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
      await rename(source, destination);
    }
  }

  const activeMetadata: ProjectMetadata = {
    ...metadata,
    defaultGitBranch: {
      ...defaultGitBranch,
      worktreeState: 'active',
    },
  };
  await prepareProjectGitWorktree({
    metadata: activeMetadata,
    projectId: input.projectId,
    projectsRoot: input.projectsRoot,
    dataDir: input.dataDir,
  });

  try {
    await runGit(
      ['add', '--all', '--', path.join('.hidesign', input.projectId)],
      worktreeRoot,
    );
  } catch {
    // Files remain safe in the managed output directory. A subsequent file
    // mutation will retry staging through the daemon's project-file writer.
  }

  return activeMetadata;
}

/**
 * Move cloud-materialized content from the legacy project root into the
 * Git-backed task's isolated output directory, then create its worktree.
 * The pull flow intentionally continues to stage against the outer root so
 * its atomic promotion/journaling contract is unchanged.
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
      const cacheDir = resolveDefaultGitCacheDir(metadata, input.dataDir);
      const isManagedWorktree = cacheDir != null
        && await gitSucceeds(['rev-parse', '--git-dir'], worktreeRoot)
        && samePath(cacheDir, await gitCommonDir(worktreeRoot));
      if (isManagedWorktree) return prepareProjectGitWorktree(input);

      // Stale cloud metadata can arrive with the pulled checkout. Only the
      // Git admin path is daemon-owned and replaceable; content settlement
      // still refuses to overwrite unrelated root files.
      await rm(path.join(worktreeRoot, '.git'), { recursive: true, force: true });
    }
    await settlePulledContent(worktreeRoot, targetDir);
  }
  return prepareProjectGitWorktree(input);
}

/** Detach a failed or deleted managed worktree from its bare cache. */
export async function removeProjectGitWorktree(
  input: ProjectGitWorktreeInput,
): Promise<boolean> {
  if (!usesProjectGitWorktree(input.metadata)) return false;
  const cacheDir = resolveDefaultGitCacheDir(input.metadata, input.dataDir);
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  if (await hasOwnGitAdminPath(worktreeRoot)) {
    if (!cacheDir) throw new Error('configured git cache path is unavailable');
    await runGit(['worktree', 'remove', '--force', worktreeRoot], cacheDir);
    return true;
  }
  await rm(worktreeRoot, { recursive: true, force: true });
  return true;
}
