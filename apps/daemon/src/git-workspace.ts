import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import {
  cp,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import {
  isActiveProjectGitWorktreeState,
  isDeferredProjectGitWorktreeState,
} from '@open-design/contracts';
import type {
  ProjectGitCommitResponse,
  ProjectGitPushResponse,
  ProjectGitRunnerChange,
  ProjectGitRunnerRefreshResult,
  ProjectMetadata,
} from '@open-design/contracts';

import {
  activatePendingProjectGitWorktree,
  hasGitWorktreeMetadata,
  isSafeId,
  projectDir,
  PROJECT_GIT_WORKTREE_DIR_NAME,
  resolveProjectDir,
  resolveProjectWorktreeRoot,
  usesProjectGitWorktree,
} from './projects.js';
import {
  isProjectGitExcludedPath,
  isIgnoredProjectDirName,
  isProjectGitPrivatePath,
  PROJECT_GIT_EXCLUDE_RULES,
  projectGitOutputPathspec,
  projectGitStagePathspec,
} from './project-ignored-dirs.js';
import {
  GIT_CONTEXT_CACHE_DIR_NAME,
  GIT_OBJECT_CACHE_DIR_NAME,
  GIT_CONTEXT_RUNNERS_DIR_NAME,
  gitContextRunnerPath,
  repositoryCacheKey,
  resolveRepositoryObjectCachePath,
  sameRepositoryUrlForCache,
} from './git-cache-paths.js';
import { gitRemoteUrlAttempts, projectGitRemoteUrlAttempts } from './services/git-remote-url.js';
import { withProjectGitRuntimeRunnerOperation } from './services/project-git-runtime-operation.js';
import { clearGitRunnerWritebackState } from './services/git-runner-writeback.js';
import { TASK_TEMP_FILES_MANIFEST_NAME } from './task-temp-files.js';

const GIT_COMMAND_TIMEOUT_MS = 120_000;
const GIT_CLONE_TIMEOUT_MS = 600_000;
// A prompt is waiting on this probe, so it only has to tell a reachable SSH
// address from one that never answers.
const GIT_PROMPT_REMOTE_PROBE_TIMEOUT_MS = 15_000;
const WORKTREE_ADD_MAX_ATTEMPTS = 3;
const GIT_EMPTY_SPARSE_PATH = '/.od-no-checkout';
// The task worktree materializes ignore files so the repository's own
// `.gitignore` rules still apply while everything else stays hidden.
const TASK_SPARSE_CHECKOUT_PATTERNS = [GIT_EMPTY_SPARSE_PATH, '**/.gitignore'] as const;
const GIT_COMMIT_MESSAGE_MAX_LENGTH = 2_000;
const TASK_PROCESS_DIRECTORY = '.od-process';
const RESERVED_TASK_ROOT_ENTRIES = new Set([
  '.git',
  '.file-versions',
  TASK_PROCESS_DIRECTORY,
]);
// Daemon-owned state that stays in the outer task root instead of being
// copied into the Git worktree.
const DAEMON_PRIVATE_OUTER_ENTRIES = new Set([
  '.git',
  PROJECT_GIT_WORKTREE_DIR_NAME,
  '.open-design',
  '.live-artifacts',
  '.transcript.jsonl',
  '.transcript.lock',
  '.cover.png',
  '.cover.tmp.png',
  '.file-versions',
  TASK_PROCESS_DIRECTORY,
  TASK_TEMP_FILES_MANIFEST_NAME,
]);
/**
 * Process storage with exactly one fixed home outside `.worktree`. Only
 * entries the daemon reads and writes at one known place belong here: a
 * runtime that resolves its state relative to the working directory has to
 * keep that state where the runtime can find it.
 */
const PROCESS_STORAGE_OUTER_ENTRIES = new Set([TASK_PROCESS_DIRECTORY, '.file-versions']);

/**
 * Fixed home of one process-storage entry. The version store always reads and
 * writes under the managed project directory, while `.od-process` follows the
 * task root that owns `.worktree`.
 */
function processStorageHome(
  projectsRoot: string,
  projectId: string,
  metadata: ProjectMetadata | null | undefined,
  entry: string,
): string {
  if (entry === '.file-versions') return projectDir(projectsRoot, projectId);
  return typeof metadata?.baseDir === 'string' && path.isAbsolute(metadata.baseDir)
    ? path.normalize(metadata.baseDir)
    : projectDir(projectsRoot, projectId);
}

const execFileAsync = promisify(execFile);

const gitObjectCacheOperations = new Map<string, Promise<unknown>>();
export type ProjectWorktreePreparationMap = Map<
  string,
  Promise<PrepareProjectGitWorktreeResult | null>
>;

export const projectWorktreePreparations: ProjectWorktreePreparationMap = new Map();

export interface PrepareProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
  /** A chat run may reuse the selected branch already present in the shared reference cache. */
  preferLocalReference?: boolean;
  /**
   * Keep untracked files already present in the task root. Cloud-pull
   * settlement and every later run need it: deliverables such as `dist/` or a
   * cover image may exist before the task root owns its `.git`.
   */
  preserveExistingFiles?: boolean;
  /**
   * Re-checked before every step that can delete or overwrite task-root
   * content. A preparation that another surface already settled (branch
   * switched, selection activated, task deleted) must leave the directory
   * untouched instead of cleaning up content it no longer owns.
   */
  shouldProceed?: () => boolean | Promise<boolean>;
  /**
   * See `relocateProjectGitWorktreeProcessEntries`. A preparation leaves
   * `.od-process` inside `.worktree` while a Run still writes into it.
   */
  isProcessStorageBusy?: () => boolean | Promise<boolean>;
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
  /** True when a new sparse worktree was initialized; false on reuse. */
  worktreeCreated: boolean;
}

export interface ActivatePendingProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
  /** See `PrepareProjectGitWorktreeInput.shouldProceed`. */
  shouldProceed?: () => boolean | Promise<boolean>;
  /** See `PrepareProjectGitWorktreeInput.isProcessStorageBusy`. */
  isProcessStorageBusy?: () => boolean | Promise<boolean>;
}

export interface ProjectGitPullResult {
  projectId: string;
  branch: string;
  selectedBranch: string;
  upstreamCommit: string;
  fetchedAt: string;
  /** Public runner changes; the absolute runner directory stays daemon-private. */
  runner?: ProjectGitRunnerChange;
  /** Outcome of the daemon-owned runner refresh after the branch fetch. */
  runnerRefresh?: ProjectGitRunnerRefreshResult;
}

/** Public failure text never includes the runner's daemon-private path. */
export const PROJECT_GIT_RUNNER_REFRESH_ERROR =
  'runner refresh failed; retry the managed pull';

export interface ProjectGitCommitMessageContext {
  changedFiles: number;
  context: string;
}

export type ProjectGitOperationErrorCode =
  | 'GIT_COMMIT_CONFLICT'
  | 'GIT_PUSH_REJECTED'
  | 'GIT_PUSH_FAILED';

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

/**
 * A guard that cannot confirm the task still owes its worktree must not let a
 * destructive cleanup run, so an unreadable state aborts the preparation.
 */
async function preparationShouldProceed(
  input: Pick<PrepareProjectGitWorktreeInput, 'shouldProceed'>,
): Promise<boolean> {
  if (!input.shouldProceed) return true;
  try {
    return await input.shouldProceed();
  } catch (error) {
    console.warn(
      '[project-git-worktree] supersede guard failed, leaving the task root untouched:',
      error instanceof Error ? error.message : error,
    );
    return false;
  }
}

/**
 * Managed tasks are independent HEAD worktrees of the linked branch.
 * Natural-language Git requests must not invent temporary task branches or
 * configure remotes.
 */
export function renderProjectGitWorktreeHint(
  metadata: ProjectMetadata | null | undefined,
  projectId: string,
  runtimeRoot?: string,
  workspaceIntent?: boolean,
  /** Address the prompt names instead of the configured one; see `resolvePromptGitRepositoryUrl`. */
  promptRepositoryUrl?: string,
): string {
  if (!usesProjectGitWorktree(metadata) || !isSafeId(projectId)) return '';
  const branch = typeof metadata?.defaultGitBranch?.branch === 'string'
    ? metadata.defaultGitBranch.branch.trim()
    : '';
  const configuredRepositoryUrl = typeof metadata?.defaultGitBranch?.repositoryUrl === 'string'
    ? metadata.defaultGitBranch.repositoryUrl.trim()
    : '';
  const repositoryUrl = promptRepositoryUrl?.trim() || configuredRepositoryUrl;
  if (!branch) return '';
  if (workspaceIntent === false) {
    return [
      '',
      '',
      'Managed Git binding rule:',
      `This conversation is linked to repository ${JSON.stringify(repositoryUrl)} and branch ${JSON.stringify(branch)}.`,
      'The repository and branch binding is fixed after the first user message. Never ask to rebind it, unbind it, or select another repository or branch.',
      'This request is conversation-only. For questions, copywriting, summaries, and other requests that do not produce files, do not initialize or use a Git worktree and do not run Vue inspection.',
      'If repository work or an explicit Git operation becomes necessary, wait for that turn and initialize the task worktree then; do not prepare a workspace for this turn.',
    ].join('\n');
  }
  return [
    '',
    '',
    'Managed Git workspace rule:',
    `This project is a sparse Git worktree of repository ${JSON.stringify(repositoryUrl)}.`,
    `This worktree tracks the linked branch ${JSON.stringify(branch)} through its current HEAD.`,
    'The repository and branch binding is fixed after the first user message. Never ask to rebind it, unbind it, or select another repository or branch.',
    'Task directory boundary (system rule): the task directory is a sparse Git worktree and the authority for this task\'s final repository code state. It may contain only repository files modified by this task, build outputs, and other artifacts produced by this task conversation. Never clone or materialize a full repository checkout there, and never populate base repository files merely for context. Never run dependency installation, compilation, build, preview, or development-server commands in the task directory.',
    'For ordinary questions, copywriting, or summaries, do not initialize a Git workspace and do not run Vue inspection.',
    'Judge the user\'s actual intent before repository work; mentioning Git, Vue, a repository, or a file is not by itself a request to use the workspace.',
    'An explicit Git operation (fetch, commit, push, status, diff, log, or remote check) always requires the task worktree: initialize it first if needed, then reuse it. Use git fetch rather than raw git pull when integrating commits into the task worktree HEAD. Use the managed `od project git pull <projectId> --json` command (with the current workspace flags when required) for the freshness refresh; its Git calculation uses git-object-cache plus this task worktree, while the platform may update the task runtime directory to the latest repository and task-workspace state. The agent never prepares, inspects, commits through, or synchronizes a runtime directory for a Git operation.',
    'Prepare or use the Git workspace only when the user asks for repository work such as reading code, editing files, building, previewing, committing, or pushing. Reuse the already prepared workspace within the conversation.',
    'Repository freshness rule (system rule): when the user asks to generate, edit, build, preview, or otherwise produce repository-backed work, or when repository code, configuration, or resources are genuinely required to answer or act, proactively run the managed `od project git pull <projectId> --json` once before reading or using repository context. Include the current workspace flags when required. The managed pull fetches origin into the shared Git object cache (git-object-cache), refreshes the linked-branch context through that cache and this task worktree, and integrates remote changes only into task-owned paths. It never adds base repository files to the sparse task directory and never deletes task files. Runtime-directory updates and synchronization are platform-owned: the platform may update a runtime worktree to the latest repository and task-workspace state, and once the final task code state is settled it promptly synchronizes the latest task code there for execution. Never commit code through a runtime directory or inspect, infer from, edit, or manually write back one for freshness. Do not pull for conversation-only requests that do not need repository content, and do not repeat a successful pull within the same task flow unless the user asks or a later Git operation requires it.',
    'Multiple tasks may target the same linked branch. Do not create, switch to, or push a temporary task branch.',
    'Before staging anything, fetch the linked branch and check whether its remote tip is already integrated into HEAD. If it is not, inspect the incoming changed paths and integrate those commits with a normal merge, resolving conflicts without discarding task outputs or user changes. Do not rebase. If local changes block the merge, first preserve them in a local task commit. If integration or verification cannot be completed safely, stop, report the affected paths, and do not push.',
    'Stage and commit task outputs on HEAD only when the user explicitly asks you to commit.',
    'Commit only repository source, documentation, configuration, and other tracked project files. Compiled deliverables and build outputs are preview-only: preview-dist, dist, build, output, .output, node_modules, tmp, temp, scratch, and .scratch are excluded from every commit automatically, even when the repository already tracks them. Never stage or force-add those paths (no git add -f and no git add with an ignored path), and never commit compiled artifacts.',
    `Push only the committed HEAD to the linked branch with \`git push origin HEAD:refs/heads/${branch}\`. Never use force, force-with-lease, or another destructive remote update.`,
    'Do not attempt destructive Git cleanup or discard commands: git clean, git reset --hard, git checkout, git restore, git rm, git stash, git pull, or shell deletion of task output.',
    `Your current working directory is the task repository root for project ${JSON.stringify(projectId)}.`,
    'When this is a repository task, the repository\'s existing directory structure is the baseline to continue and extend. Read that structure from the committed Git objects exposed through this task worktree, identify its language/framework/layout conventions, and place new or modified deliverables in the directory the repository already uses for that kind of file.',
    'Do not impose a parallel output structure or dump generated outputs into the task root merely because it is the writable root. Augment the existing source, app, pages, components, assets, docs, scripts, tests, and generated-output directories. Create a new directory only when it follows an established repository pattern or no suitable existing location exists. Use the task root only for a standalone preview, a repository-root file, or when no suitable existing convention exists.',
    'When a new deliverable references an existing repository resource such as an image, font, icon, stylesheet, script, or data/config file, copy that resource into the task worktree at the relative path required by the deliverable. Preserve or consistently update relative references so they resolve inside the task output for platform preview; do not point only to the repository runtime checkout or another path outside the task directory.',
    'Write every user-facing deliverable in this directory or one of its subdirectories.',
    'This includes assets, generated media, reports, source files, and intermediate outputs. Never write deliverables to a parent directory or a sibling task.',
    'The only reserved root paths are daemon-owned Git metadata in .git, local snapshots in .file-versions, and process storage in .od-process; none is a deliverable location.',
    'The task worktree starts sparse and has no checked-out base files; do not infer repository structure from the task root. Do not create or use a .hidesign subdirectory.',
    'Repository context rule (system rule): repository context is the shared Git object cache (git-object-cache) exposed through this task worktree\'s Git metadata plus the task-owned files in the sparse task directory. The runtime directory is a platform-managed runtime worktree that the platform may keep updated to the latest repository and task-workspace state, but it is not a repository context source or an input to Git-state decisions. Never inspect, read from, or edit it to infer repository or Git state, and never commit code through it.',
    `Read the complete committed tree and blobs with read-only Git object commands from the task directory, such as \`git ls-tree -r --name-only <revision>\`, \`git show <revision>:<path>\`, \`git cat-file\`, and \`git grep <pattern> <revision> -- <path>\`. After a managed pull, use \`refs/remotes/origin/${branch}\` for the latest fetched origin revision and \`HEAD\` for the task baseline or local commits. Never infer that a base file is missing from the repository merely because the sparse task directory does not contain it.`,
    'Do not manually checkout, clone, pull, or materialize base repository files into the task directory merely to read context. Do not create or request a runtime directory to read repository context, edit source, or perform Git operations; the platform owns its lifecycle and updates it with the latest repository and task-workspace state.',
    'Repository source edit rule (system rule): write each changed or added repository file to the task directory at its exact repository-relative path. The task worktree is the sole source authority. Do not implement a source change only in a runtime directory, do not commit through it, do not inspect or edit runtime-directory contents to settle Git state, and do not copy or write changes back from the runtime directory as part of a Git operation. The platform may update the runtime directory to the latest repository and task-workspace state, and once the final task code state is settled it promptly synchronizes the latest task code there.',
    'Task worktree Git authority rule (system rule): Git freshness, conflict handling, commits, and pushes are calculated only from the shared Git object cache (git-object-cache) plus this task worktree. The runtime directory is a platform-managed runtime worktree that the platform may update to the latest repository and task-workspace state, but you must never commit code through it or use it to decide Git state, settle conflicts, or perform Git write operations. Never inspect or compare runtime-directory contents to decide freshness or conflict state, never treat runtime-side edits as task changes, and never depend on a runtime writeback as part of Git work. Once the final task code state is settled, the platform promptly synchronizes the latest task code to the runtime directory.',
    'Git integration rule (system rule): a managed pull or refresh integrates incoming origin changes with task-owned paths using git-object-cache and the task worktree. Only task-modified paths are merged or updated in the task directory; it never adds new base repository files there and never deletes task files. A repository deletion leaves an existing task-owned path behind as an uncommitted task change, and untouched paths are neither rewritten nor deleted. Conflict resolutions are edited in the task worktree; the platform promptly synchronizes the settled result to the runtime directory afterward.',
    ...(runtimeRoot ? [
      `This task has a platform-managed runtime directory at ${JSON.stringify(runtimeRoot)} (git-context-cache/<repoKey>/runners/<branchHash>/<projectId>).`,
      'The runtime directory is a platform-managed runtime worktree for dependency installation, compilation, builds, previews, and development servers. The platform may update it to the latest repository and task-workspace state, but you must never commit code through it or inspect or edit it to decide or settle Git state. Read repository context from git-object-cache plus the task directory. It is a full checkout for execution, belongs to this task only, and must never be created or recreated manually. Never read or write another task\'s runtime directory.',
      'The runtime directory is the only place where you may run dependency installation, compilation, builds, previews, and development servers. Never run those commands in the task directory.',
      'For repository reading, source editing, and Git operations, use git-object-cache and this task worktree only: never inspect the runtime directory to decide Git state, never commit through it, never edit it to resolve Git conflicts, never manually copy task files into it, and never rely on a runtime writeback. The platform may update the runtime directory to the latest repository and task-workspace state, and once the final task code state is settled it promptly synchronizes the latest task code there for execution. Do not treat files merely absent from the sparse task worktree as deletions. Run install, build, and preview commands from the runtime directory.',
      'After compiling in the runtime directory, build registration publishes the runtime directory\'s root `preview-dist` directory to the task directory\'s `preview-dist` as the registered deliverable. Compiled deliverables always live in `preview-dist/index.html` at the task root; `dist`, `build`, and `output` are ordinary files, so redirect the build output into `preview-dist` through the build configuration, command-line arguments, or environment variables. The runtime directory is a runtime and build environment, never the delivery location; do not leave compiled results only there.',
      'The runtime directory belongs to this task only. Never write to another task\'s runtime directory. If the same repository branch needs more than one service, run each service from its actual subdirectory inside this task\'s runtime directory. When isolation is required, use a dedicated service directory populated only through the platform-managed runtime synchronization flow; do not manually copy task files into it. Never create a service directory inside the task directory.',
      'Runtime synchronization rule (system rule): Git state is calculated from git-object-cache and this task worktree first; runtime-directory contents are not an input to that calculation. The platform may update this task\'s runtime directory to the latest repository and task-workspace state, and after the final task code state is determined it promptly synchronizes the latest task code there. Managed Git operations never create or update another task\'s runtime directory. Never commit code through a runtime directory or bypass this platform boundary with raw Git or manual copies.',
      'Managed Git conflict rule (system rule): `od project git pull <projectId> --json` may return HTTP 409 with `GIT_RUNNER_CONFLICT` and exact unresolved paths in `error.details.runnerRefresh.runner.conflictedPaths` (the nested compatibility field is `runnerRefresh.runner.conflictedPaths`). These names are compatibility contracts for final-state settlement and do not make the runtime directory a Git authority. The daemon has already tried every safe automatic merge strategy. When that list is non-empty, the current agent must resolve every listed path immediately instead of asking the user to choose. Resolve each path in the task worktree at the same repository-relative path: edit the existing task copy, or create it from safe repository context when absent. Preserve both the task-local intent and the incoming origin changes, and remove every `<<<<<<<`, `=======`, and `>>>>>>>` marker. Do not read, compare, edit, or synchronize the runtime directory to derive a resolution. For binary or otherwise unmergeable content, inspect repository context and the incoming version with read-only Git commands, preserve the local intent, and integrate incoming changes only when the result is safe. Only after the final task code state is resolved does the platform promptly synchronize the runtime directory again.',
      'Runtime synchronization gate rule (system rule): when a managed Git command returns `GIT_RUNNER_REFRESH_FAILED`, or its error details contain `runnerRefresh.state === "failed"`, the branch fetch may have succeeded but final-state settlement and runtime synchronization are not confirmed. Do not inspect the runtime directory to infer state and do not treat it as confirmed for execution. Retry the same managed command. If it keeps failing, do not run install, build, preview, or development-server commands from that runtime directory, and stop any operation that requires a settled state or a managed Git mutation. Read-only git-object-cache inspection remains allowed only when its revision is known. `GIT_RUNNER_NOT_READY` is the same kind of compatibility gate: retry the same managed command. `GIT_RUNNER_WRITEBACK_INCOMPLETE` is also a compatibility gate for final-state settlement: read `error.details.runnerWriteback`, resolve every path listed in `conflicted` in the task worktree, and retry the same command. Never bypass these gates with raw Git, runtime-directory edits, or manual copies.',
      'Never commit code through the runtime directory, never use raw git pull, merge, rebase, reset, checkout, restore, commit, push, or stash inside it, never manually copy task files into it, and never use raw Git to bypass a managed conflict or synchronization gate. Only stop and report when repository context truly cannot determine a safe result; include the exact paths and reason.',
      'Integrate fetched commits into the task worktree HEAD only when the user asks for it or when committing or pushing requires it; use git fetch and a normal merge, never raw git pull or rebase. Resolve task-HEAD merge conflicts directly, preserving task-local intent and incoming origin changes, instead of asking the user merely to choose. If local changes block the merge, first preserve them in a local task commit. Only stop when repository context truly cannot determine a safe result, and report the exact paths and reason.',
    ] : []),
    'Do not change remotes, Git config, branches, or rewrite repository history.',
  ].join('\n');
}

/**
 * The address a prompt may name for the linked repository. The configured
 * address is probed first when it is an SSH address, and a prompt only carries
 * an address that answered: an SSH address that cannot reach the repository is
 * replaced by its HTTPS form. Configuration and task metadata keep the address
 * the user typed.
 */
export async function resolvePromptGitRepositoryUrl(
  metadata: ProjectMetadata | null | undefined,
): Promise<string | undefined> {
  const branch = typeof metadata?.defaultGitBranch?.branch === 'string'
    ? metadata.defaultGitBranch.branch.trim()
    : '';
  const configured = typeof metadata?.defaultGitBranch?.repositoryUrl === 'string'
    ? metadata.defaultGitBranch.repositoryUrl.trim()
    : '';
  if (!branch || !configured) return undefined;
  const httpsUrl = gitRemoteUrlAttempts(configured)[1];
  // Every other transport is used exactly as configured, without a probe.
  if (!httpsUrl) return undefined;
  const reachability = await probeGitRemoteBranch(tmpdir(), configured, branch, {
    env: {
      ...process.env,
      LC_ALL: 'C',
      // A prompt is waiting: the probe must never stop for a human at a
      // terminal, an askpass helper, or a credential manager.
      GIT_ASKPASS: '',
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      SSH_ASKPASS_REQUIRE: 'never',
    },
    timeoutMs: GIT_PROMPT_REMOTE_PROBE_TIMEOUT_MS,
  });
  // A remote that answered without the branch still proves the address works.
  return reachability === 'unreachable' ? httpsUrl : undefined;
}

/**
 * The Git hint a run sends: the managed-workspace rules with a repository
 * address the agent can actually use.
 */
export async function renderProjectGitWorktreeHintForRun(
  metadata: ProjectMetadata | null | undefined,
  projectId: string,
  runtimeRoot?: string,
  workspaceIntent?: boolean,
): Promise<string> {
  const hint = renderProjectGitWorktreeHint(
    metadata,
    projectId,
    runtimeRoot,
    workspaceIntent,
  );
  if (!hint) return hint;
  const promptRepositoryUrl = await resolvePromptGitRepositoryUrl(metadata);
  return promptRepositoryUrl
    ? renderProjectGitWorktreeHint(
      metadata,
      projectId,
      runtimeRoot,
      workspaceIntent,
      promptRepositoryUrl,
    )
    : hint;
}

interface ProjectGitWorktreeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
}

interface RemoveProjectGitWorktreeInput extends ProjectGitWorktreeInput {
  /** Stop task-owned previews and runtime mirroring before deleting the worktree. */
  releaseRuntimeRoot?: ((runtimeRoot: string) => Promise<void>) | undefined;
}

interface RemoveProjectGitRuntimeRunnerInput extends ProjectGitWorktreeInput {
  /** Stop task-owned previews and runtime mirroring before deleting the runner. */
  releaseRuntimeRoot?: ((runtimeRoot: string) => Promise<void>) | undefined;
}

function resolveProjectGitRuntimeRunnerPath(
  input: ProjectGitWorktreeInput,
): string | null {
  if (!hasGitWorktreeMetadata(input.metadata)) return null;
  const repositoryUrl = input.metadata!.defaultGitBranch!.repositoryUrl.trim();
  const branch = input.metadata!.defaultGitBranch!.branch.trim();
  try {
    return gitContextRunnerPath(input.dataDir, repositoryUrl, branch, input.projectId);
  } catch {
    return null;
  }
}

interface RemoveOrphanProjectGitRuntimeRunnersInput {
  dataDir: string;
  /** Runner directories are deleted only when their task no longer exists. */
  projectExists: (projectId: string) => boolean;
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

async function isRemoteObjectCacheBranchMissing(
  cachePath: string,
  branch: string,
): Promise<boolean> {
  const configured = await configuredValue(cachePath, 'remote.origin.url');
  if (configured == null) return false;
  // Only an address that reaches the repository can tell us whether the branch exists.
  for (const remoteUrl of projectGitRemoteUrlAttempts(configured)) {
    const reachability = await probeGitRemoteBranch(cachePath, remoteUrl, branch);
    if (reachability !== 'unreachable') return reachability === 'branch-missing';
  }
  return false;
}

type GitRemoteReachability = 'reachable' | 'branch-missing' | 'unreachable';

interface GitRemoteProbeOptions {
  /** Environment overrides for a probe that must not wait for a human. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

/**
 * How one address answers for a branch. Git exits 0 when the ref exists and 2
 * when the remote answered without a matching ref; every other failure means
 * the address itself could not reach the repository.
 */
async function probeGitRemoteBranch(
  cwd: string,
  remoteUrl: string,
  branch: string,
  options: GitRemoteProbeOptions = {},
): Promise<GitRemoteReachability> {
  try {
    await execFileAsync(
      'git',
      ['ls-remote', '--exit-code', '--refs', '--', remoteUrl, `refs/heads/${branch}`],
      {
        cwd,
        ...(options.env ? { env: options.env } : {}),
        timeout: options.timeoutMs ?? GIT_COMMAND_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
    );
    return 'reachable';
  } catch (error) {
    // Git exits with 2 when the remote was queried successfully but no ref matched.
    return (error as { code?: unknown }).code === 2 ? 'branch-missing' : 'unreachable';
  }
}

/**
 * Runs a network operation against `origin` on the address configured there.
 * An unreachable address is retried over the alternate transport, and
 * `origin` then keeps the address that worked so agents in the
 * worktree use the same transport. Task metadata and `od.repositoryUrl` always
 * keep the configured address.
 */
async function runGitRemoteOperation(
  cwd: string,
  branch: string,
  run: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
    return;
  } catch (error) {
    const configured = await configuredValue(cwd, 'remote.origin.url');
    const fallback = configured == null ? undefined : projectGitRemoteUrlAttempts(configured)[1];
    if (!configured || !fallback) throw error;
    // Only an address that cannot reach the repository justifies switching
    // transports; a missing branch or a rejected push must surface unchanged.
    if (await probeGitRemoteBranch(cwd, configured, branch) !== 'unreachable') throw error;

    await runGit(['remote', 'set-url', 'origin', fallback], cwd);
    try {
      await run();
    } catch (retryError) {
      await runGit(['remote', 'set-url', 'origin', configured], cwd)
        .catch(() => undefined);
      throw retryError;
    }
  }
}

async function fetchObjectCacheBranch(
  cachePath: string,
  branch: string,
): Promise<void> {
  try {
    await runGitRemoteOperation(cachePath, branch, () => runGit(
      [
        'fetch',
        '--atomic',
        '--no-tags',
        'origin',
        `+refs/heads/${branch}:refs/heads/${branch}`,
        `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
        `+refs/heads/${branch}:refs/od/context-base/${branch}`,
      ],
      cachePath,
      GIT_CLONE_TIMEOUT_MS,
    ));
  } catch (error) {
    if (await isRemoteObjectCacheBranchMissing(cachePath, branch)) {
      throw new Error(`selected git branch does not exist: ${branch}`);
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
 * worktree and per-task runner is a Git worktree backed by this repository.
 */
async function ensureGitObjectCache(
  repositoryUrl: string,
  branch: string,
  dataDir: string,
  preferLocalReference = false,
): Promise<{ cachePath: string }> {
  const cachePath = await resolveRepositoryObjectCachePath(dataDir, repositoryUrl);
  return await withGitObjectCacheOperation(cachePath, async () => {
    const cacheRoot = path.join(dataDir, GIT_OBJECT_CACHE_DIR_NAME);
    await mkdir(cacheRoot, { recursive: true });

    const cacheStat = await stat(cachePath).catch(() => null);
    if (cacheStat) {
      if (!await isUsableObjectCache(cachePath, repositoryUrl)) {
        const configuredUrl = await configuredValue(cachePath, 'remote.origin.url');
        if (cacheStat.isDirectory() && configuredUrl == null) {
          // A directory without a readable origin may be a cache that another
          // process is still building. Deleting it here can abort that build
          // and every task sharing this repository, so fail and let the caller
          // retry once the build settles.
          throw new Error('git object cache is unavailable; retry the Git operation');
        }
        if (configuredUrl && !sameRepositoryUrlForCache(configuredUrl, repositoryUrl)) {
          throw new Error('git object cache key collision; remove the conflicting cache directory');
        }
        await rm(cachePath, { recursive: true, force: true });
      } else {
        if (preferLocalReference && await hasBranch(cachePath, branch)) return { cachePath };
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
        return { cachePath };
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
      await rename(temporaryCachePath, cachePath);
      return { cachePath };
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

/**
 * True when `.git` resolves to an admin directory that still exists on disk.
 * This is a filesystem-only check: task entry runs it for every Git task, so
 * the healthy shape must not cost a Git process.
 */
async function hasUsableGitAdminPath(worktreeRoot: string): Promise<boolean> {
  const adminStat = await stat(path.join(worktreeRoot, '.git')).catch(() => null);
  if (!adminStat) return false;
  if (adminStat.isDirectory()) return true;
  if (!adminStat.isFile()) return false;
  const pointer = (await readFile(path.join(worktreeRoot, '.git'), 'utf8').catch(() => ''))
    .trim();
  const adminPath = /^gitdir:\s*(.+)$/iu.exec(pointer)?.[1]?.trim();
  if (!adminPath) return false;
  return (await stat(path.resolve(worktreeRoot, adminPath)).catch(() => null))
    ?.isDirectory() === true;
}

async function isUnmanagedProjectGitAdminPath(
  worktreeRoot: string,
  repositoryUrl: string,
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
  const commonDir = (await runGit(['rev-parse', '--git-common-dir'], worktreeRoot)).trim();
  const excludePath = path.join(path.resolve(worktreeRoot, commonDir), 'info', 'exclude');
  const current = await readFile(excludePath, 'utf8').catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  });
  const rules = ['/.file-versions/', ...PROJECT_GIT_EXCLUDE_RULES];
  const existingRules = new Set(
    current.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean),
  );
  if (!rules.every((rule) => existingRules.has(rule))) {
    await mkdir(path.dirname(excludePath), { recursive: true });
    const separator = current && !current.endsWith('\n') ? '\n' : '';
    const appended = rules
      .filter((rule) => !existingRules.has(rule))
      .map((rule) => `${rule}\n`)
      .join('');
    await writeFile(
      excludePath,
      `${current}${separator}# HiDesign local snapshots, build outputs, and agent scratch\n${appended}`,
      'utf8',
    );
  }
  await unstageProjectGitPrivatePaths(worktreeRoot);
  await ensureTaskSparseCheckoutPatterns(worktreeRoot);
}

/** Worktrees created before ignore files were materialized upgrade in place. */
async function ensureTaskSparseCheckoutPatterns(worktreeRoot: string): Promise<void> {
  const sparsePath = (await runGit(
    ['rev-parse', '--git-path', 'info/sparse-checkout'],
    worktreeRoot,
  )).trim();
  const current = await readFile(path.resolve(worktreeRoot, sparsePath), 'utf8').catch(() => '');
  const existingPatterns = new Set(
    current.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean),
  );
  const missingPatterns = TASK_SPARSE_CHECKOUT_PATTERNS.filter(
    (pattern) => !existingPatterns.has(pattern),
  );
  if (!missingPatterns.length) return;
  if (!current) {
    await runGit(['sparse-checkout', 'init', '--no-cone'], worktreeRoot);
  }

  // Do not run `sparse-checkout set`: it re-applies every pattern and removes
  // worktree files whose daemon-staged index entries are intentionally sparse.
  // A file append only broadens the checkout; the next loop materializes the
  // newly allowed ignore files without touching task outputs.
  const separator = current && !current.endsWith('\n') ? '\n' : '';
  const appended = missingPatterns.map((pattern) => `${pattern}\n`).join('');
  await writeFile(
    path.resolve(worktreeRoot, sparsePath),
    `${current}${separator}# HiDesign managed task files\n${appended}`,
    'utf8',
  );
  await materializeTaskSparseIgnoreFiles(worktreeRoot);
}

export interface NormalizeProjectGitTaskWorktreeInput {
  worktreeRoot: string;
  /** Expected managed binding; when supplied, config drift aborts cleanup. */
  repositoryUrl?: string;
  branch?: string;
}

export interface NormalizeProjectGitTaskWorktreeResult {
  /** Repository-relative paths removed because they still matched the base. */
  removedPaths: string[];
}

interface TaskGitIndexEntry {
  mode: string;
  blob: string;
  stage: string;
}

interface TaskGitBaseEntry {
  mode: string;
  blob: string;
}

function taskGitPathKey(relative: string): string {
  const normalized = relative.replaceAll('\\', '/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isSafeTaskGitPath(relative: string): boolean {
  return relative.length > 0
    && !path.isAbsolute(relative)
    && !relative.includes('\0')
    && !relative.split(/[\\/]/u).some((segment) => segment === '..' || segment === '.');
}

function isTaskGitIgnorePath(relative: string): boolean {
  const normalized = relative.replaceAll('\\', '/');
  return normalized === '.gitignore' || normalized.endsWith('/.gitignore');
}

function parseTaskGitIndexEntries(output: string): {
  entries: Map<string, TaskGitIndexEntry>;
  conflicted: Set<string>;
  collisions: Set<string>;
} {
  const entries = new Map<string, TaskGitIndexEntry>();
  const conflicted = new Set<string>();
  const collisions = new Set<string>();
  const pathsByKey = new Map<string, Set<string>>();
  for (const record of output.split('\0')) {
    if (!record) continue;
    const match = /^(\d{6}) ([a-f0-9]+) (\d)\t([\s\S]+)$/u.exec(record);
    if (!match) throw new Error('unable to read the task Git index');
    const relative = match[4]!;
    const key = taskGitPathKey(relative);
    const paths = pathsByKey.get(key) ?? new Set<string>();
    paths.add(relative);
    pathsByKey.set(key, paths);
    if (paths.size > 1) collisions.add(key);
    if (match[3] !== '0' || entries.has(key)) {
      conflicted.add(key);
      continue;
    }
    entries.set(key, { mode: match[1]!, blob: match[2]!, stage: match[3]! });
  }
  return { entries, conflicted, collisions };
}

function parseTaskGitBaseEntries(output: string): {
  entries: Map<string, TaskGitBaseEntry>;
  collisions: Set<string>;
} {
  const entries = new Map<string, TaskGitBaseEntry>();
  const collisions = new Set<string>();
  const pathsByKey = new Map<string, Set<string>>();
  for (const record of output.split('\0')) {
    if (!record) continue;
    const match = /^(\d{6}) (\w+) ([a-f0-9]+)\t([\s\S]+)$/u.exec(record);
    if (!match) throw new Error('unable to read the task Git baseline');
    const relative = match[4]!;
    const key = taskGitPathKey(relative);
    const paths = pathsByKey.get(key) ?? new Set<string>();
    paths.add(relative);
    pathsByKey.set(key, paths);
    if (paths.size > 1) collisions.add(key);
    // Symlinks and submodules are never safe to remove through this path.
    if (match[2] !== 'blob' || !/^100(?:644|755)$/u.test(match[1]!)) continue;
    entries.set(key, { mode: match[1]!, blob: match[3]! });
  }
  return { entries, collisions };
}

async function readTaskGitOutput(
  args: readonly string[],
  worktreeRoot: string,
): Promise<string> {
  const result = await runGitBuffer(args, worktreeRoot);
  if (result.code !== 0) {
    throw new Error(`git ${args[0] ?? ''} failed while normalizing the task worktree`);
  }
  return result.stdout.toString('utf8');
}

async function taskGitFileMatchesBlob(
  worktreeRoot: string,
  relative: string,
  file: string,
  blob: string,
): Promise<boolean> {
  const hashed = await runGit(['hash-object', `--path=${relative}`, file], worktreeRoot)
    .then((value) => value.trim())
    .catch(() => null);
  return hashed !== null && hashed === blob;
}

/**
 * Restore the managed sparse boundary after an agent run.
 *
 * Agents are allowed to read repository objects and write task-owned files,
 * but a stray `git sparse-checkout add` must not leave a repository checkout
 * in the task directory. Only files that are still byte-for-byte identical to
 * the repository baseline and whose index entries are unchanged may be
 * hidden and removed. Everything else is task state and is preserved.
 */
export async function normalizeProjectGitTaskWorktree(
  input: NormalizeProjectGitTaskWorktreeInput,
): Promise<NormalizeProjectGitTaskWorktreeResult> {
  const worktreeRoot = path.resolve(input.worktreeRoot);
  if (!await hasOwnGitAdminPath(worktreeRoot)) {
    throw new Error('task directory is not a managed Git worktree');
  }
  const topLevel = (await runGit(['rev-parse', '--show-toplevel'], worktreeRoot)).trim();
  const [canonicalRoot, canonicalTopLevel] = await Promise.all([
    realpath(worktreeRoot),
    realpath(topLevel),
  ]);
  if (!samePath(canonicalRoot, canonicalTopLevel)) {
    throw new Error('task Git worktree root does not match its repository top level');
  }
  const repositoryUrl = await configuredValue(worktreeRoot, 'od.repositoryUrl');
  const branch = await configuredValue(worktreeRoot, 'od.selectedBranch');
  if (!repositoryUrl || !branch) {
    throw new Error('task Git worktree is missing its managed selection');
  }
  if (input.repositoryUrl != null && input.repositoryUrl.trim() !== repositoryUrl) {
    throw new Error('task Git worktree repository binding changed');
  }
  if (input.branch != null && input.branch.trim() !== branch) {
    throw new Error('task Git worktree branch binding changed');
  }

  // The task HEAD may contain commits produced by this task. Comparing with
  // HEAD would therefore erase committed task work. The context-base ref is
  // the daemon-owned repository baseline and is never advanced by task commits.
  const baseRef = `refs/od/context-base/${branch}`;
  if (!await gitSucceeds(
    ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`],
    worktreeRoot,
  )) {
    throw new Error('task Git baseline is unavailable; leaving the worktree untouched');
  }

  const [flagOutput, indexOutput, baseOutput, stagedOutput] = await Promise.all([
    readTaskGitOutput(['ls-files', '-t', '-z'], worktreeRoot),
    readTaskGitOutput(['ls-files', '--stage', '-z'], worktreeRoot),
    readTaskGitOutput(['ls-tree', '-r', '-z', baseRef], worktreeRoot),
    readTaskGitOutput(['diff', '--cached', '--name-only', '-z', baseRef], worktreeRoot),
  ]);
  const index = parseTaskGitIndexEntries(indexOutput);
  const base = parseTaskGitBaseEntries(baseOutput);
  const staged = new Set(
    stagedOutput.split('\0').filter(Boolean).map(taskGitPathKey),
  );
  const flags = new Map<string, { flag: string; relative: string }>();
  const flagCollisions = new Set<string>();
  for (const record of flagOutput.split('\0')) {
    if (!record) continue;
    if (record.length < 3 || record[1] !== ' ') {
      throw new Error('unable to read task Git index flags');
    }
    const relative = record.slice(2);
    const key = taskGitPathKey(relative);
    const existing = flags.get(key);
    if (existing && existing.relative !== relative) flagCollisions.add(key);
    flags.set(key, { flag: record[0]!, relative });
  }

  interface Candidate {
    key: string;
    relative: string;
    file: string;
    hidden: boolean;
    stats: Awaited<ReturnType<typeof lstat>> | null;
  }
  const candidates: Candidate[] = [];
  const materializeIgnorePaths: string[] = [];
  for (const [key, flagged] of flags) {
    if (!isSafeTaskGitPath(flagged.relative)) continue;
    const file = path.join(worktreeRoot, ...flagged.relative.split('/'));
    const stats = await lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    if (!stats && flagged.flag === 'S') {
      // A hidden, absent ignore file was removed by sparse configuration, not
      // by a task deletion. Restore it only when it is still clean in Git.
      const baseEntry = base.entries.get(key);
      const indexEntry = index.entries.get(key);
      if (
        isTaskGitIgnorePath(flagged.relative)
        && baseEntry
        && indexEntry
        && !index.conflicted.has(key)
        && !index.collisions.has(key)
        && !base.collisions.has(key)
        && !flagCollisions.has(key)
        && !staged.has(key)
        && indexEntry.mode === baseEntry.mode
        && indexEntry.blob === baseEntry.blob
      ) {
        materializeIgnorePaths.push(flagged.relative);
      }
      continue;
    }
    // A tracked path that is absent without skip-worktree is a task deletion.
    // It stays visible to Git and is never materialized again.
    if (!stats) continue;
    candidates.push({
      key,
      relative: flagged.relative,
      file,
      hidden: flagged.flag === 'S',
      stats,
    });
  }

  const preserve = new Set<string>();
  const hide = new Map<string, Candidate>();
  let nextCandidate = 0;
  const classifyCandidate = async (): Promise<void> => {
    for (;;) {
      const candidate = candidates[nextCandidate];
      nextCandidate += 1;
      if (!candidate) return;
      const { key, relative, file, stats } = candidate;
      const baseEntry = base.entries.get(key);
      const indexEntry = index.entries.get(key);
      const keep = (): void => { preserve.add(key); };
      if (
        !stats?.isFile()
        || stats.isSymbolicLink()
        || !baseEntry
        || !indexEntry
        || index.conflicted.has(key)
        || index.collisions.has(key)
        || base.collisions.has(key)
        || flagCollisions.has(key)
        || staged.has(key)
        || indexEntry.mode !== baseEntry.mode
        || indexEntry.blob !== baseEntry.blob
        || isTaskGitIgnorePath(relative)
      ) {
        keep();
        continue;
      }
      if (!await taskGitFileMatchesBlob(worktreeRoot, relative, file, baseEntry.blob)) {
        keep();
        continue;
      }
      hide.set(key, candidate);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(8, candidates.length) }, () => classifyCandidate()),
  );

  const sparsePath = (await runGit(
    ['rev-parse', '--git-path', 'info/sparse-checkout'],
    worktreeRoot,
  )).trim();
  await runGit(['config', '--worktree', 'core.sparseCheckout', 'true'], worktreeRoot);
  await runGit(['config', '--worktree', 'core.sparseCheckoutCone', 'false'], worktreeRoot);
  await writeFile(
    path.resolve(worktreeRoot, sparsePath),
    `${TASK_SPARSE_CHECKOUT_PATTERNS.join('\n')}\n`,
    'utf8',
  );

  const unskipPaths = [
    ...candidates.filter((candidate) => candidate.hidden && preserve.has(candidate.key))
      .map((candidate) => candidate.relative),
    ...materializeIgnorePaths,
  ];
  if (unskipPaths.length) {
    await runGitWithInput(
      ['update-index', '--no-skip-worktree', '-z', '--stdin'],
      unskipPaths.map((relative) => `${relative}\0`).join(''),
      worktreeRoot,
    );
  }
  if (hide.size) {
    await runGitWithInput(
      ['update-index', '--skip-worktree', '-z', '--stdin'],
      [...hide.values()].map((candidate) => `${candidate.relative}\0`).join(''),
      worktreeRoot,
    );
  }
  if (materializeIgnorePaths.length) {
    // No `-f`: a file created after the scan must win instead of being
    // overwritten by repository content.
    await runGitWithInput(
      ['checkout-index', '-z', '--stdin'],
      materializeIgnorePaths.map((relative) => `${relative}\0`).join(''),
      worktreeRoot,
    );
  }

  const removedPaths: string[] = [];
  const parentDirectories = new Set<string>();
  for (const candidate of hide.values()) {
    const current = await lstat(candidate.file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
      throw error;
    });
    // Re-check immediately before deletion. Metadata drift means another
    // writer owns the path now, so this normalization leaves it untouched.
    if (
      !current?.isFile()
      || current.isSymbolicLink()
      || current.size !== candidate.stats!.size
      || current.mtimeMs !== candidate.stats!.mtimeMs
      || current.ctimeMs !== candidate.stats!.ctimeMs
    ) continue;
    const baseEntry = base.entries.get(candidate.key)!;
    if (!await taskGitFileMatchesBlob(
      worktreeRoot,
      candidate.relative,
      candidate.file,
      baseEntry.blob,
    )) continue;
    await rm(candidate.file, { force: true });
    removedPaths.push(candidate.relative);
    let parent = path.dirname(candidate.file);
    while (parent !== worktreeRoot && parent.startsWith(worktreeRoot + path.sep)) {
      parentDirectories.add(parent);
      parent = path.dirname(parent);
    }
  }
  for (const directory of [...parentDirectories].sort((left, right) => right.length - left.length)) {
    await rmdir(directory).catch((error: NodeJS.ErrnoException) => {
      if (
        error.code === 'ENOENT'
        || error.code === 'ENOTEMPTY'
        || error.code === 'EEXIST'
        // Windows reports a non-empty directory as EPERM for rmdir. Leaving
        // an empty directory behind is harmless; failing cleanup is not.
        || error.code === 'EPERM'
      ) {
        return;
      }
      throw error;
    });
  }
  return { removedPaths: removedPaths.sort() };
}

/** Un-hide repository ignore files newly allowed by the task sparse rules. */
async function materializeTaskSparseIgnoreFiles(worktreeRoot: string): Promise<void> {
  const entries = (await runGit(['ls-files', '-t', '-z'], worktreeRoot))
    .split('\0')
    .filter(Boolean);
  const hidden = new Set<string>();
  for (const entry of entries) {
    if (entry.length < 2 || entry[1] !== ' ') continue;
    const flag = entry[0];
    const relative = entry.slice(2).replace(/\\/gu, '/');
    if (flag === 'S' && (relative === '.gitignore' || relative.endsWith('/.gitignore'))) {
      hidden.add(relative);
    }
  }
  if (!hidden.size) return;
  await runGitWithInput(
    ['update-index', '--no-skip-worktree', '-z', '--stdin'],
    [...hidden].map((relative) => `${relative}\0`).join(''),
    worktreeRoot,
  );
  const missing: string[] = [];
  for (const relative of hidden) {
    if (!await stat(path.join(worktreeRoot, ...relative.split('/'))).catch(() => null)) {
      missing.push(relative);
    }
  }
  if (missing.length) {
    await runGitWithInput(
      ['checkout-index', '-f', '-z', '--stdin'],
      missing.map((relative) => `${relative}\0`).join(''),
      worktreeRoot,
    );
  }
}

/** Older auto-stagers could place agent namespaces in the Git index. */
async function unstageProjectGitPrivatePaths(worktreeRoot: string): Promise<void> {
  const staged = (await runGit(['diff', '--cached', '--name-only', '-z'], worktreeRoot))
    .split('\0')
    .filter(Boolean);
  const privatePaths = staged.filter(isProjectGitPrivatePath);
  if (!privatePaths.length) return;
  // A removed temporary resource can still be staged with skip-worktree set.
  await runGitWithInput(
    ['restore', '--staged', '--ignore-skip-worktree-bits', '--pathspec-from-file=-', '--pathspec-file-nul'],
    privatePaths.map((relative) => `${relative}\0`).join(''),
    worktreeRoot,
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
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...args], {
      cwd,
      env: process.env,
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
      env: process.env,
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

async function fetchLinkedProjectGitBranch(
  worktreeRoot: string,
  branch: string,
): Promise<string> {
  await runGitRemoteOperation(worktreeRoot, branch, () => runGit(
    [
      'fetch',
      '--no-tags',
      'origin',
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ],
    worktreeRoot,
    GIT_CLONE_TIMEOUT_MS,
  ));
  return (await runGit(
    ['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`],
    worktreeRoot,
  )).trim();
}

async function assertLinkedProjectGitBranchIntegrated(
  worktreeRoot: string,
  branch: string,
  operation: 'commit' | 'push',
): Promise<string> {
  const upstreamCommit = await fetchLinkedProjectGitBranch(worktreeRoot, branch);
  if (
    await gitSucceeds(
      ['merge-base', '--is-ancestor', upstreamCommit, 'HEAD'],
      worktreeRoot,
    )
  ) {
    return upstreamCommit;
  }
  const message = operation === 'commit'
    ? `linked branch has upstream changes not integrated into HEAD; fetch, inspect, and integrate them before committing`
    : `linked branch has upstream changes not integrated into HEAD; refusing non-fast-forward push`;
  throw new ProjectGitOperationError(
    message,
    operation === 'commit' ? 'GIT_COMMIT_CONFLICT' : 'GIT_PUSH_REJECTED',
  );
}

function sameGitSelection(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function legacyProjectGitTaskBranch(projectId: string): string {
  return ['feature', `hd_${projectId}`].join('/');
}

async function migrateLegacyProjectGitHead(
  worktreeRoot: string,
  projectId: string,
): Promise<void> {
  const checkedOutBranch = await currentGitBranch(worktreeRoot);
  if (checkedOutBranch === 'HEAD') return;
  if (checkedOutBranch !== legacyProjectGitTaskBranch(projectId)) {
    throw new Error('managed git workspace HEAD is attached to an unexpected branch');
  }
  const commit = (await runGit(['rev-parse', 'HEAD'], worktreeRoot)).trim();
  await runGit(
    ['update-ref', '--no-deref', 'HEAD', commit],
    worktreeRoot,
  );
  if (await currentGitBranch(worktreeRoot) !== 'HEAD') {
    throw new Error('failed to prepare an independent managed git workspace HEAD');
  }
}

async function assertActiveManagedGitWorkspace(
  projectsRoot: string,
  projectId: string,
  metadata: ProjectMetadata | null | undefined,
): Promise<{ worktreeRoot: string; outputDir: string; relativeOutputDir: string }> {
  if (!isSafeId(projectId)) throw new Error('invalid project id');
  const defaultGitBranch = metadata?.defaultGitBranch;
  if (
    !defaultGitBranch
    || !isActiveProjectGitWorktreeState(defaultGitBranch.worktreeState)
  ) {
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

  const configuredRepositoryUrl = await configuredValue(worktreeRoot, 'od.repositoryUrl');
  const configuredSelectedBranch = await configuredValue(worktreeRoot, 'od.selectedBranch');
  const repositoryUrl = defaultGitBranch.repositoryUrl.trim();
  const selectedBranch = defaultGitBranch.branch.trim();
  if (
    !configuredRepositoryUrl
    || !configuredSelectedBranch
    || !sameGitSelection(configuredRepositoryUrl, repositoryUrl)
    || !sameGitSelection(configuredSelectedBranch, selectedBranch)
  ) {
    throw new Error('managed git workspace selection does not match project metadata');
  }
  await migrateLegacyProjectGitHead(worktreeRoot, projectId);
  await ensureProjectGitExcludeRules(worktreeRoot);
  return { worktreeRoot, outputDir, relativeOutputDir };
}

async function projectGitChangeContext(
  worktreeRoot: string,
  relativeOutputDir: string,
  selectedBase: string,
  all = false,
): Promise<{ changedFiles: number; context: string }> {
  const pathspec = projectGitOutputPathspec(all ? '' : relativeOutputDir);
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
      ['diff', '--no-color', '--no-ext-diff', '--find-renames',
        `refs/remotes/origin/${selectedBase}...HEAD`, '--', ...pathspec],
      worktreeRoot,
    ).catch(() => '')
    : '';
  const committedNames = selectedBase
    ? (await runGit(
      ['diff', '--name-only', '--find-renames',
        `refs/remotes/origin/${selectedBase}...HEAD`, '--', ...pathspec],
      worktreeRoot,
    ).catch(() => '')).split('\n').map((name) => name.trim()).filter(Boolean)
    : [];
  const workingNames = status
    ? status.split('\n').map((line) => line.slice(3).trim()).filter(Boolean)
    : [];
  const changedNames = new Set([...committedNames, ...workingNames]);
  const context = [
    status ? `Status:\n${status}` : '',
    stagedDiff.trim() ? `Staged diff:\n${stagedDiff}` : '',
    unstagedDiff.trim() ? `Unstaged diff:\n${unstagedDiff}` : '',
    committedDiff.trim() ? `Committed task diff:\n${committedDiff}` : '',
  ].filter(Boolean).join('\n\n').slice(0, 24_000);
  return { changedFiles: changedNames.size, context };
}

export async function getProjectGitCommitMessageContext(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  all?: boolean;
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
    input.all,
  );
}

/** Read-only lookup for discovery. Polling a conversation must never fetch or prepare a checkout. */
export function developerToolsGitContext(input: ProjectGitWorktreeInput) {
  if (!hasGitWorktreeMetadata(input.metadata)) return null;
  const selection = input.metadata!.defaultGitBranch!;
  const root = resolveProjectWorktreeRoot(input.projectsRoot, input.projectId, input.metadata);
  const runtimeRoot = gitContextRunnerPath(
    input.dataDir,
    selection.repositoryUrl.trim(),
    selection.branch.trim(),
    input.projectId,
  );
  return {
    // The runner is the task's full execution checkout. Repository context is
    // available without it through the object cache and sparse task worktree.
    directory: runtimeRoot,
    runtimeRoot,
    preparing: projectWorktreePreparations.has(projectWorktreePreparationKey(root)),
  };
}

/** Report when an already-started Git workspace preparation is still active. */
export function projectWorktreePreparationState(
  preparations: ProjectWorktreePreparationMap,
  input: ProjectGitWorktreeInput,
): boolean {
  if (!hasGitWorktreeMetadata(input.metadata)) return false;
  const root = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  return preparations.has(projectWorktreePreparationKey(root));
}

export interface EnsureProjectGitRuntimeCheckoutInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
  /**
   * Operate only on an already-existing runner with the exact task identity.
   * A missing runner fails without creating one, and an identity mismatch
   * fails without deleting or rebuilding anything. Identity-valid runners may
   * still be updated in place, including a refresh to origin.
   */
  requireExisting?: boolean;
  /**
   * Execution actions that run after an agent has copied task changes into the
   * runner must not recreate it: recreation would discard those copied files.
   * They fail with a stale-runner error so the agent can re-run the prompt
   * action and copy the task changes again.
   */
  allowRecreate?: boolean;
  /**
   * Fetch origin and move the runner to the fetched branch tip. Only task
   * activation and explicit pulls set it; ordinary runs never fetch.
   */
  refreshToOrigin?: boolean;
  /** Task-directory mirroring, used to keep both sides consistent while refreshing. */
  mirror?: ProjectGitRuntimeMirror;
  /**
   * Runs once a runner is usable, whether it was just created or reused. The
   * daemon starts mirroring task-directory changes into it from here.
   */
  onReady?: (runtimeRoot: string, taskRoot: string) => Promise<void>;
  /**
   * Runs before an existing runner is removed for a revision change. The
   * developer-tools service stops managed previews and refuses while a build
   * is still running, because an agent-owned build process cannot be stopped.
   */
  onStale?: (runtimeRoot: string) => Promise<void>;
  /** Reports runner content that changed so open previews can refresh. */
  onChanged?: (change: ProjectGitRuntimeChange) => void | Promise<void>;
  /**
   * Reports the outcome of every origin refresh, including a completed no-op.
   * A refresh problem never fails activation or a managed pull.
   */
  onRefreshResult?: (result: ProjectGitRunnerRefreshResult) => void | Promise<void>;
}

/** Task-directory mirroring used while a runner is refreshed. */
export interface ProjectGitRuntimeMirror {
  /** Mirror the task directory into the runner right now. */
  syncNow(taskRoot: string, runtimeRoot: string): Promise<void>;
  /** Stop mirroring while the daemon rewrites runner content. */
  suspend(runtimeRoot: string): Promise<void>;
  /** Resume mirroring after the rewrite. */
  resume(runtimeRoot: string): Promise<void>;
}

/** Runner content that changed during a refresh. */
export interface ProjectGitRuntimeChange {
  runtimeRoot: string;
  /** Relative paths whose runner content was replaced with newer repository content. */
  updatedPaths: string[];
  /** Relative paths three-way merged with this task's uncommitted content. */
  mergedPaths: string[];
  /** Relative paths whose merge still needs a decision: conflict markers or unmergeable content. */
  conflictedPaths: string[];
  /** Relative paths removed from the runner because the repository deleted them. */
  removedPaths: string[];
}

/**
 * Verify that a directory is the exact task-owned runner, rather than merely
 * a directory from which Git happens to resolve a parent repository.
 *
 * The real-path comparison prevents a nested directory inside another
 * worktree from being accepted, and the daemon-owned config values prevent a
 * path collision from exposing another task's runner.
 */
export async function isProjectGitRuntimeRunnerReady(input: {
  runtimeRoot: string;
  repositoryUrl: string;
  branch: string;
  projectId: string;
}): Promise<boolean> {
  try {
    return await projectGitRuntimeRunnerMatches(
      input.runtimeRoot,
      input.repositoryUrl,
      input.branch,
      input.projectId,
    );
  } catch {
    return false;
  }
}

/**
 * Runner identity validation for mutation paths. Unlike the public readiness
 * probe this deliberately lets filesystem and Git failures propagate, so an
 * update can never mistake an unreadable runner for a clean identity mismatch.
 */
async function projectGitRuntimeRunnerMatches(
  runtimeRoot: string,
  repositoryUrl: string,
  branch: string,
  projectId: string,
): Promise<boolean> {
  if (!(await stat(runtimeRoot)).isDirectory()) return false;
  const topLevel = (await runGit(['rev-parse', '--show-toplevel'], runtimeRoot)).trim();
  const [runnerRealPath, topLevelRealPath] = await Promise.all([
    realpath(runtimeRoot),
    realpath(topLevel),
  ]);
  if (!samePath(runnerRealPath, topLevelRealPath)) return false;
  const configuredUrl = await configuredValue(runtimeRoot, 'od.repositoryUrl');
  const configuredBranch = await configuredValue(runtimeRoot, 'od.selectedBranch');
  const configuredProjectId = await configuredValue(runtimeRoot, 'od.projectId');
  return sameRepositoryUrlForCache(configuredUrl ?? '', repositoryUrl)
    && configuredBranch === branch && configuredProjectId === projectId;
}

async function usableProjectGitRuntimeRunner(
  runtimeRoot: string,
  repositoryUrl: string,
  branch: string,
  projectId: string,
  revision: string,
): Promise<boolean> {
  if (!await isProjectGitRuntimeRunnerReady({
    runtimeRoot,
    repositoryUrl,
    branch,
    projectId,
  })) {
    return false;
  }
  try {
    const headCommit = (await runGit(
      ['rev-parse', '--verify', 'HEAD^{commit}'],
      runtimeRoot,
    )).trim();
    if (headCommit === revision) return true;
    // A refresh moved the runner past the task HEAD. That is a newer state,
    // never a stale one, so it must not trigger a rebuild.
    return await gitSucceeds(
      ['merge-base', '--is-ancestor', revision, headCommit],
      runtimeRoot,
    );
  } catch {
    return false;
  }
}

function runnerPathKey(relative: string): string {
  const normalized = relative.split('\\').join('/');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

async function gitPathList(args: readonly string[], cwd: string): Promise<string[]> {
  const output = await runGit(args, cwd);
  return output.split('\0').filter(Boolean);
}

/** Local runner state a refresh has to respect, split by what it may do to it. */
interface LocalRunnerPaths {
  /** Ignored files, dependency installs, and build outputs: never rewritten. */
  keep: Set<string>;
  /** Paths this task changed that can still be three-way merged. */
  mergeable: Set<string>;
}

/**
 * Paths the runner must keep whatever the incoming commit says. Uncommitted
 * changes, untracked files, and everything the runner's own commits changed
 * can still be merged; ignored files are local runtime state and are kept
 * byte for byte.
 */
async function localRunnerPaths(
  runtimeRoot: string,
  base: string | null,
  head: string,
): Promise<LocalRunnerPaths> {
  const keep = new Set<string>();
  const mergeable = new Set<string>();
  const add = (target: Set<string>, paths: readonly string[]): void => {
    for (const relative of paths) target.add(runnerPathKey(relative));
  };
  add(mergeable, await gitPathList(['diff', '--name-only', '-z', '--no-renames', 'HEAD'], runtimeRoot));
  add(mergeable, await gitPathList(['ls-files', '--others', '--exclude-standard', '-z'], runtimeRoot));
  if (base && base !== head) {
    add(mergeable, await gitPathList(['diff', '--name-only', '-z', '--no-renames', base, head], runtimeRoot));
  }
  add(keep, await gitPathList(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], runtimeRoot));
  return { keep, mergeable };
}

/** Build outputs, dependency installs, and daemon state a refresh never rewrites. */
function isRunnerLocalOnlyPath(relative: string): boolean {
  return isProjectGitExcludedPath(relative)
    || relative.split('/').some((segment) => isIgnoredProjectDirName(segment));
}

/**
 * True when `file` already holds exactly what `commit` records for
 * `relative`. Both sides are compared as blobs, so the repository's own
 * clean filters decide whether line endings matter.
 */
async function fileMatchesCommit(
  cwd: string,
  file: string,
  relative: string,
  commit: string,
): Promise<boolean> {
  const blob = await runGit(['rev-parse', '--verify', `${commit}:${relative}`], cwd)
    .then(value => value.trim())
    .catch(() => null);
  if (!blob) return false;
  const hashed = await runGit(['hash-object', `--path=${relative}`, file], cwd)
    .then(value => value.trim())
    .catch(() => null);
  return hashed !== null && hashed === blob;
}

/**
 * True when the task directory holds a file at this repository path. The task
 * directory only ever keeps files this task changed plus compiled deliverables,
 * so a refresh never rewrites or deletes anything it owns.
 */
async function taskDirectoryOwnsPath(taskRoot: string, relative: string): Promise<boolean> {
  if (isProjectGitExcludedPath(relative)) return false;
  const first = relative.split('/')[0] ?? '';
  if (!first || RESERVED_TASK_ROOT_ENTRIES.has(first) || DAEMON_PRIVATE_OUTER_ENTRIES.has(first)) {
    return false;
  }
  const info = await stat(path.join(taskRoot, ...relative.split('/'))).catch(() => null);
  return info?.isFile() === true;
}

/** Run Git and keep stdout as bytes; the exit code decides how to read it. */
function runGitBuffer(
  args: readonly string[],
  cwd: string,
  timeoutMs: number = GIT_COMMAND_TIMEOUT_MS,
): Promise<{ code: number | null; stdout: Buffer }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...args], {
      cwd,
      env: process.env,
      timeout: timeoutMs,
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => { chunks.push(chunk); });
    child.stderr.resume();
    child.on('error', reject);
    child.on('close', (code) => { resolve({ code, stdout: Buffer.concat(chunks) }); });
  });
}

interface RunnerPathMerge {
  content: Buffer;
  conflicted: boolean;
}

const CRLF_BYTES = Buffer.from('\r\n');
/**
 * Different diff algorithms can disagree about which changed lines belong
 * together. A clean result from any of them is safe to accept; a conflicted
 * result is never silently reduced with `--ours`, `--theirs`, or `--union`.
 */
const RUNNER_MERGE_DIFF_ALGORITHMS = [
  undefined,
  'patience',
  'histogram',
  'minimal',
] as const;

/** Merge inputs must agree on line endings, so every side is compared with LF. */
function toLfBytes(buffer: Buffer): Buffer {
  if (!buffer.includes(0x0d)) return buffer;
  return Buffer.from(buffer.toString('latin1').replace(/\r\n/gu, '\n'), 'latin1');
}

/** Restore the line endings the local file already used. */
function restoreLocalLineEndings(buffer: Buffer, local: Buffer): Buffer {
  if (!local.includes(CRLF_BYTES)) return buffer;
  return Buffer.from(buffer.toString('latin1').replace(/\n/gu, '\r\n'), 'latin1');
}

/**
 * Read one path from a commit the way Git would write it into the working
 * tree. Raw blobs keep LF while a Windows checkout with `core.autocrlf` is
 * CRLF, which would make every line look changed.
 */
async function readCommitPathBytes(
  runtimeRoot: string,
  relative: string,
  commit: string,
): Promise<Buffer | null> {
  const object = `${commit}:${relative}`;
  const filtered = await runGitBuffer(
    ['cat-file', '--filters', `--path=${relative}`, object],
    runtimeRoot,
  );
  if (filtered.code === 0) return filtered.stdout;
  // A smudge filter that cannot run (Git LFS without its binary) falls back
  // to the stored blob; a path the commit does not have stays null.
  const raw = await runGitBuffer(['cat-file', 'blob', object], runtimeRoot);
  return raw.code === 0 ? raw.stdout : null;
}

/**
 * Three-way merge the runner's working copy of `relative` with the incoming
 * commit. Returns null when Git cannot merge the path at all (binary content
 * or a Git failure), in which case the local version stays and the caller
 * reports the path as still needing a decision.
 */
async function mergeRunnerPathWithIncoming(input: {
  runtimeRoot: string;
  relative: string;
  baseCommit: string;
  incomingCommit: string;
}): Promise<RunnerPathMerge | null> {
  const { runtimeRoot, relative } = input;
  const local = await readFile(path.join(runtimeRoot, ...relative.split('/'))).catch(() => null);
  if (!local) return null;
  const theirs = await readCommitPathBytes(runtimeRoot, relative, input.incomingCommit);
  if (!theirs) return null;
  const base = await readCommitPathBytes(runtimeRoot, relative, input.baseCommit);
  const scratch = await mkdtemp(path.join(tmpdir(), 'od-git-merge-'));
  try {
    const oursFile = path.join(scratch, 'ours');
    const baseFile = path.join(scratch, 'base');
    const theirsFile = path.join(scratch, 'theirs');
    await writeFile(oursFile, toLfBytes(local));
    await writeFile(baseFile, toLfBytes(base ?? Buffer.alloc(0)));
    await writeFile(theirsFile, toLfBytes(theirs));
    let firstConflict: Buffer | null = null;
    for (const algorithm of RUNNER_MERGE_DIFF_ALGORITHMS) {
      let merged: Awaited<ReturnType<typeof runGitBuffer>>;
      try {
        merged = await runGitBuffer(
          [
            'merge-file',
            '-p',
            ...(algorithm ? [`--diff-algorithm=${algorithm}`] : []),
            '-L',
            'ours',
            '-L',
            'base',
            '-L',
            'theirs',
            oursFile,
            baseFile,
            theirsFile,
          ],
          runtimeRoot,
        );
      } catch {
        // An algorithm Git cannot run is only fatal when every attempt fails.
        continue;
      }
      // `git merge-file` exits 0 when the merge is clean and with the conflict
      // count otherwise; anything above 127 means it could not merge at all.
      if (merged.code === null || merged.code > 127) continue;
      if (merged.code === 0) {
        return {
          content: restoreLocalLineEndings(merged.stdout, local),
          conflicted: false,
        };
      }
      // Keep Git's standard markers from the default algorithm. They are the
      // fallback only after every alternative still reports a conflict.
      firstConflict ??= merged.stdout;
    }
    if (!firstConflict) return null;
    return {
      content: restoreLocalLineEndings(firstConflict, local),
      conflicted: true,
    };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

interface RunnerUpdateOutcome {
  updated: boolean;
  updatedPaths: string[];
  mergedPaths: string[];
  conflictedPaths: string[];
  removedPaths: string[];
}

const EMPTY_RUNNER_UPDATE: RunnerUpdateOutcome = {
  updated: false,
  updatedPaths: [],
  mergedPaths: [],
  conflictedPaths: [],
  removedPaths: [],
};

/**
 * Move a task runner to `commit` in place, merging instead of rebuilding.
 * Deleting and recreating the worktree would discard installed dependencies
 * and build outputs, so the working tree is updated path by path:
 *
 * - paths only the repository changed take the incoming version;
 * - paths this task changed are three-way merged with the incoming version,
 *   and the merged result lands in the runner and in the task directory;
 * - paths the task directory owns are merged with the incoming version, with
 *   the task copy as the local side, so a repository change never silently
 *   disappears behind a task file and never replaces one either;
 * - ignored files, dependency installs, and build outputs are never touched;
 * - a repository deletion never removes local work, so a deleted path stays
 *   behind as an uncommitted change.
 *
 * A failure before the final reset leaves HEAD behind, so the next ensure()
 * still treats the runner as stale and rebuilds it.
 */
async function updateProjectGitRuntimeRunnerToCommit(input: {
  runtimeRoot: string;
  taskRoot: string;
  commit: string;
  repositoryUrl: string;
  branch: string;
  projectId: string;
}): Promise<RunnerUpdateOutcome> {
  const { runtimeRoot, taskRoot, commit } = input;
  if (!await projectGitRuntimeRunnerMatches(
    runtimeRoot,
    input.repositoryUrl,
    input.branch,
    input.projectId,
  )) {
    return EMPTY_RUNNER_UPDATE;
  }
  const current = (await runGit(
    ['rev-parse', '--verify', 'HEAD^{commit}'],
    runtimeRoot,
  )).trim();
  if (current === commit) return { ...EMPTY_RUNNER_UPDATE, updated: true };
  const base = (await runGit(['merge-base', current, commit], runtimeRoot)).trim();
  const local = await localRunnerPaths(runtimeRoot, base, current);
  const upstreamChanged = await gitPathList(
    ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=d', base, commit],
    runtimeRoot,
  );
  const upstreamDeleted = await gitPathList(
    ['diff', '--name-only', '-z', '--no-renames', '--diff-filter=D', base, commit],
    runtimeRoot,
  );
  const updatedPaths: string[] = [];
  const mergeCandidates: string[] = [];
  for (const relative of upstreamChanged) {
    const key = runnerPathKey(relative);
    if (local.keep.has(key)) continue;
    // A task-directory copy is task-owned work. The repository moved on, so the
    // incoming version is merged into that copy instead of replacing it or
    // being silently shadowed by it: the task copy stays the local side, and
    // the merged result lands in the runner and in the task directory.
    if (await taskDirectoryOwnsPath(taskRoot, relative)) {
      // Dependency installs and build outputs stay exactly as the task
      // produced them; only source content is merged.
      if (isRunnerLocalOnlyPath(relative)) continue;
      const taskFile = path.join(taskRoot, ...relative.split('/'));
      if (await fileMatchesCommit(runtimeRoot, taskFile, relative, commit)) {
        // Nothing to merge: the task copy already is the incoming version, so
        // the runner only has to reach it.
        updatedPaths.push(relative);
        continue;
      }
      const runnerFile = path.join(runtimeRoot, ...relative.split('/'));
      // The mirror normally leaves the runner holding the task copy. Copying it
      // here keeps the task directory the local side even for a refresh that
      // runs without one, and restores a path the runner lost.
      await mkdir(path.dirname(runnerFile), { recursive: true });
      await copyFile(taskFile, runnerFile);
      mergeCandidates.push(relative);
      continue;
    }
    if (local.mergeable.has(key)) {
      // Dependency installs and build outputs stay exactly as the task
      // produced them; only source content is merged.
      if (!isRunnerLocalOnlyPath(relative)) mergeCandidates.push(relative);
      continue;
    }
    updatedPaths.push(relative);
  }
  const removedPaths: string[] = [];
  for (const relative of upstreamDeleted) {
    const key = runnerPathKey(relative);
    // Local work and task-directory copies survive a repository deletion and
    // simply stay behind as uncommitted changes.
    if (local.keep.has(key) || local.mergeable.has(key)) continue;
    if (await taskDirectoryOwnsPath(taskRoot, relative)) continue;
    removedPaths.push(relative);
  }
  if (updatedPaths.length > 0) {
    await runGitWithInput(
      ['checkout', commit, '--pathspec-from-file=-', '--pathspec-file-nul'],
      `${updatedPaths.join('\0')}\0`,
      runtimeRoot,
    );
  }
  for (const relative of removedPaths) {
    await rm(path.join(runtimeRoot, ...relative.split('/')), { force: true });
  }
  await runGit(['reset', '--mixed', '--quiet', commit], runtimeRoot);
  const mergedPaths: string[] = [];
  const conflictedPaths: string[] = [];
  for (const relative of mergeCandidates) {
    const runnerFile = path.join(runtimeRoot, ...relative.split('/'));
    // A local deletion wins: the incoming version does not resurrect it.
    if (!(await stat(runnerFile).catch(() => null))?.isFile()) continue;
    const oursBlob = await runGit(['hash-object', runnerFile], runtimeRoot)
      .then(value => value.trim())
      .catch(() => null);
    const merge = await mergeRunnerPathWithIncoming({
      runtimeRoot,
      relative,
      baseCommit: base,
      incomingCommit: commit,
    });
    if (!merge) {
      // Binary or otherwise unmergeable content keeps the local version and
      // is reported so a human or agent can decide.
      conflictedPaths.push(relative);
      continue;
    }
    await writeFile(runnerFile, merge.content);
    mergedPaths.push(relative);
    if (merge.conflicted) conflictedPaths.push(relative);
    // The task directory only ever keeps files this task changed, so the
    // merged result replaces that file — never a path the task never owned.
    if (!await taskDirectoryOwnsPath(taskRoot, relative)) continue;
    const taskFile = path.join(taskRoot, ...relative.split('/'));
    const taskBlob = await runGit(['hash-object', taskFile], runtimeRoot)
      .then(value => value.trim())
      .catch(() => null);
    // A task edit that landed while the refresh ran still wins over the merge.
    if (!taskBlob || !oursBlob || taskBlob !== oursBlob) continue;
    await writeFile(taskFile, merge.content);
  }
  return {
    updated: true,
    updatedPaths,
    mergedPaths,
    conflictedPaths,
    removedPaths,
  };
}

/**
 * Resolve the writable per-task runner. It is an execution checkout for
 * install, build, and preview. Repository reads use the shared object cache
 * plus the sparse task worktree and do not require this runner.
 */
export async function ensureProjectGitRuntimeCheckout(
  input: EnsureProjectGitRuntimeCheckoutInput,
): Promise<string | null> {
  if (!hasGitWorktreeMetadata(input.metadata)) return null;
  if (!isSafeId(input.projectId)) throw new Error('invalid project id');
  const selection = input.metadata!.defaultGitBranch!;
  const repositoryUrl = selection.repositoryUrl.trim();
  const branch = selection.branch.trim();
  const refreshToOrigin = input.refreshToOrigin === true;
  const { cachePath } = await ensureGitObjectCache(
    repositoryUrl,
    branch,
    input.dataDir,
    // Only activation and explicit pulls pay for a network round trip.
    !refreshToOrigin,
  );
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  let revision: string | null = null;
  if (await hasOwnGitAdminPath(worktreeRoot)) {
    revision = await runGit(
      ['rev-parse', '--verify', 'HEAD^{commit}'],
      worktreeRoot,
    ).then(value => value.trim()).catch(() => null);
  }
  if (revision && !await gitSucceeds(
    ['cat-file', '-e', `${revision}^{commit}`],
    cachePath,
  )) {
    revision = null;
  }
  revision ??= await sharedContextRevision(cachePath, branch);
  const runtimeRoot = gitContextRunnerPath(
    input.dataDir,
    repositoryUrl,
    branch,
    input.projectId,
  );
  const notifyReady = async (): Promise<void> => {
    try {
      await input.onReady?.(runtimeRoot, worktreeRoot);
    } catch (error) {
      console.warn(
        '[project-git-worktree] runtime runner sync failed to start:',
        error instanceof Error ? error.message : error,
      );
    }
  };
  const emptyRunnerChange = (): ProjectGitRunnerChange => ({
    updatedPaths: [],
    mergedPaths: [],
    conflictedPaths: [],
    removedPaths: [],
  });
  const reportRefreshResult = async (
    result: ProjectGitRunnerRefreshResult,
  ): Promise<void> => {
    try {
      await input.onRefreshResult?.(result);
    } catch (error) {
      // Notification failures must not turn an already-completed refresh into
      // a failed refresh or fail activation / pull.
      console.warn(
        '[project-git-worktree] runtime runner refresh result callback failed:',
        error instanceof Error ? error.message : error,
      );
    }
  };
  /**
   * Bring the runner up to the fetched origin tip. Local work always wins:
   * paths this task changed are merged with the incoming version, paths the
   * task directory owns are merged with it too (the task copy is the local
   * side), and only paths nothing local touches take the incoming version.
   */
  const refreshRunnerToOrigin = async (): Promise<ProjectGitRunnerRefreshResult> => {
    let result: ProjectGitRunnerRefreshResult;
    try {
      const originTip = await runGit(
        ['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`],
        cachePath,
      ).then(value => value.trim()).catch(() => null)
        ?? await sharedContextRevision(cachePath, branch);
      const current = await runGit(
        ['rev-parse', '--verify', 'HEAD^{commit}'],
        runtimeRoot,
      ).then(value => value.trim()).catch(() => null);
      if (current === originTip) {
        result = { state: 'refreshed', runner: emptyRunnerChange() };
      } else {
        // Mirror first so task edits made during the fetch are part of the
        // runner state the merge preserves, then stop mirroring while the
        // daemon rewrites runner content. Either failure blocks the mutation.
        let resumeMirror = false;
        let resumeError: unknown = null;
        try {
          if (input.mirror) {
            await input.mirror.syncNow(worktreeRoot, runtimeRoot);
            resumeMirror = true;
            await input.mirror.suspend(runtimeRoot);
          }
          const outcome = await updateProjectGitRuntimeRunnerToCommit({
            runtimeRoot,
            taskRoot: worktreeRoot,
            commit: originTip,
            repositoryUrl,
            branch,
            projectId: input.projectId,
          });
          if (!outcome.updated) {
            throw new Error('runtime runner identity did not match the task');
          }
          const runner: ProjectGitRunnerChange = {
            updatedPaths: [...outcome.updatedPaths],
            mergedPaths: [...outcome.mergedPaths],
            conflictedPaths: [...outcome.conflictedPaths],
            removedPaths: [...outcome.removedPaths],
          };
          const changed = runner.updatedPaths.length > 0
            || runner.mergedPaths.length > 0
            || runner.conflictedPaths.length > 0
            || runner.removedPaths.length > 0;
          if (runner.conflictedPaths.length > 0) {
            console.warn(
              '[project-git-worktree] runtime runner refresh left paths to resolve:',
              runner.conflictedPaths.join(', '),
            );
          }
          if (changed) {
            try {
              await input.onChanged?.({
                runtimeRoot,
                ...runner,
              });
            } catch (error) {
              // The runner mutation already completed. A preview notification
              // problem must not misreport the refresh itself as failed.
              console.warn(
                '[project-git-worktree] runtime runner change callback failed:',
                error instanceof Error ? error.message : error,
              );
            }
          }
          result = { state: 'refreshed', runner };
        } finally {
          if (resumeMirror) {
            try {
              await input.mirror!.resume(runtimeRoot);
            } catch (error) {
              resumeError = error;
            }
          }
        }
        if (resumeError) throw resumeError;
      }
    } catch (error) {
      console.warn(
        '[project-git-worktree] runtime runner refresh to origin failed:',
        error instanceof Error ? error.message : error,
      );
      result = { state: 'failed', error: PROJECT_GIT_RUNNER_REFRESH_ERROR };
    }
    await reportRefreshResult(result);
    return result;
  };
  return await withGitObjectCacheOperation(cachePath, async () => (
    await withProjectGitRuntimeRunnerOperation(runtimeRoot, async () => {
    if (input.requireExisting === true) {
      const existingRunner = await lstat(runtimeRoot).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (!existingRunner) {
        throw new Error('Git runtime runner does not exist; this operation will not create one');
      }
      if (!await projectGitRuntimeRunnerMatches(
        runtimeRoot,
        repositoryUrl,
        branch,
        input.projectId,
      )) {
        throw new Error('Git runtime runner identity does not match this task');
      }
      // With an origin refresh, `refreshRunnerToOrigin` below is the single
      // in-place update and already mirrors task work first. Without one,
      // align an identity-valid stale runner to the task revision without ever
      // falling back to deletion and recreation.
      if (!refreshToOrigin && !await usableProjectGitRuntimeRunner(
        runtimeRoot,
        repositoryUrl,
        branch,
        input.projectId,
        revision!,
      )) {
        const updated = await updateProjectGitRuntimeRunnerToCommit({
          runtimeRoot,
          taskRoot: worktreeRoot,
          commit: revision!,
          repositoryUrl,
          branch,
          projectId: input.projectId,
        });
        if (!updated.updated) {
          throw new Error('Git runtime runner identity did not match the task');
        }
      }
      await notifyReady();
      if (refreshToOrigin) await refreshRunnerToOrigin();
      return runtimeRoot;
    }
    const usable = await usableProjectGitRuntimeRunner(
      runtimeRoot,
      repositoryUrl,
      branch,
      input.projectId,
      revision!,
    );
    if (!usable && input.allowRecreate === false) {
      throw new Error(
        'Git runtime runner is stale or missing; run prompt-preview or prompt-build again before this action',
      );
    }

    if (!usable) {
      const runtimeStat = await stat(runtimeRoot).catch(() => null);
      if (runtimeStat) {
        const configuredUrl = await configuredValue(runtimeRoot, 'od.repositoryUrl');
        const configuredBranch = await configuredValue(runtimeRoot, 'od.selectedBranch');
        if (configuredUrl && (!sameRepositoryUrlForCache(configuredUrl, repositoryUrl)
          || configuredBranch !== branch)) {
          throw new Error('git runtime runner key collision; remove the conflicting runner directory');
        }
        // A descendant commit updates the runner in place so dependencies and
        // build outputs survive; only divergence falls back to a rebuild.
        const updated = await updateProjectGitRuntimeRunnerToCommit({
          runtimeRoot,
          taskRoot: worktreeRoot,
          commit: revision!,
          repositoryUrl,
          branch,
          projectId: input.projectId,
        });
        if (!updated.updated) {
          await input.onStale?.(runtimeRoot);
          await rm(runtimeRoot, { recursive: true, force: true });
        }
      }
    }
    if (!usable && !(await usableProjectGitRuntimeRunner(
      runtimeRoot,
      repositoryUrl,
      branch,
      input.projectId,
      revision!,
    ))) {
      try {
        await runGit(['worktree', 'prune'], cachePath);
        await mkdir(path.dirname(runtimeRoot), { recursive: true });
        // Whether the path was missing or the previous runner was just
        // removed, this materializes a clean checkout. Writeback records
        // from the previous runner describe other bytes and must never be
        // replayed against it.
        await clearGitRunnerWritebackState(input.dataDir, input.projectId);
        await runGit(
          ['worktree', 'add', '--detach', '--no-checkout', runtimeRoot, revision!],
          cachePath,
          GIT_CLONE_TIMEOUT_MS,
        );
        await runGit(
          ['config', '--worktree', 'core.bare', 'false'],
          runtimeRoot,
        );
        await runGit(['checkout', '--detach'], runtimeRoot);
        await runGit(
          ['config', '--worktree', 'od.repositoryUrl', repositoryUrl],
          runtimeRoot,
        );
        await runGit(
          ['config', '--worktree', 'od.selectedBranch', branch],
          runtimeRoot,
        );
        await runGit(
          ['config', '--worktree', 'od.projectId', input.projectId],
          runtimeRoot,
        );
      } catch (error) {
        await rm(runtimeRoot, { recursive: true, force: true }).catch(() => undefined);
        await runGit(['worktree', 'prune'], cachePath).catch(() => undefined);
        throw error;
      }
    }
    await notifyReady();
    if (refreshToOrigin) await refreshRunnerToOrigin();
    return runtimeRoot;
    })
  ));
}

/** A successful native Git push advances origin/<branch> in the shared object store. */
async function sharedContextRevision(cachePath: string, branch: string): Promise<string> {
  const localRef = `refs/heads/${branch}`;
  const trackingRef = `refs/remotes/origin/${branch}`;
  const baseRef = `refs/od/context-base/${branch}`;
  const output = await runGit(['for-each-ref', '--format=%(refname) %(objectname)', '--', localRef, trackingRef, baseRef], cachePath);
  const refs = new Map(output.trim().split(/\r?\n/u).map((line) => {
    const separator = line.indexOf(' ');
    return [line.slice(0, separator), line.slice(separator + 1)] as const;
  }));
  const local = refs.get(localRef);
  if (!local) throw new Error(`selected git branch does not exist: ${branch}`);
  const tracking = refs.get(trackingRef);
  const base = refs.get(baseRef);
  if (!base && tracking === local) {
    // Adopt an old cache only when both references agree on the same remote snapshot.
    await runGit(['update-ref', baseRef, local], cachePath);
  }
  if (tracking && tracking !== local && base === local
    && await gitSucceeds(['merge-base', '--is-ancestor', local, tracking], cachePath)) {
    return tracking;
  }
  return local;
}

/**
 * Bring the shared branch ref and this task's runner to a commit that already
 * lives in the object cache.
 */
async function refreshGitCachesToCommit(input: {
  dataDir: string;
  repositoryUrl: string;
  branch: string;
  commit: string;
  projectId: string;
  taskRoot: string;
}): Promise<void> {
  const repositoryUrl = input.repositoryUrl.trim();
  const branch = input.branch.trim();
  const cachePath = await resolveRepositoryObjectCachePath(input.dataDir, repositoryUrl);
  const runtimeRoot = gitContextRunnerPath(
    input.dataDir,
    repositoryUrl,
    branch,
    input.projectId,
  );
  await withGitObjectCacheOperation(cachePath, async () => {
    if (!await isUsableObjectCache(cachePath, repositoryUrl)) {
      throw new Error('git object cache is not available for local commit refresh');
    }
    await runGit(
      ['update-ref', `refs/heads/${branch}`, input.commit],
      cachePath,
    );
    // Commit and push already succeeded. A task without a runner must keep
    // using only the object cache plus `.worktree`; never materialize a runner
    // as a side effect of refreshing shared refs.
    const runnerExists = await lstat(runtimeRoot).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false;
        throw error;
      },
    );
    if (!runnerExists) return;
    // Lock order is always object cache -> task runner. Page edits only take
    // the runner lock, so they can never interleave with this refresh.
    await withProjectGitRuntimeRunnerOperation(runtimeRoot, async () => {
      await updateProjectGitRuntimeRunnerToCommit({
        runtimeRoot,
        taskRoot: input.taskRoot,
        commit: input.commit,
        repositoryUrl,
        branch,
        projectId: input.projectId,
      });
    });
  });
}

async function createSparseTaskWorktree(
  cachePath: string,
  worktreeRoot: string,
  targetDir: string,
  repositoryUrl: string,
  branch: string,
  rootExisted: boolean,
  beforeWorktreeAdd: () => Promise<boolean>,
): Promise<PrepareProjectGitWorktreeResult | null> {
  await runGit(['worktree', 'prune'], cachePath);
  let superseded = false;
  await withGitObjectCacheOperation(cachePath, async () => {
    for (let attempt = 1; ; attempt++) {
      // The daemon can write into the task root (covers, file versions,
      // process storage) while the object cache is being fetched, and
      // `git worktree add` refuses a non-empty directory even with --force.
      // Empty it again right before attaching and retry if a writer wins.
      if (!await beforeWorktreeAdd()) {
        superseded = true;
        return;
      }
      try {
        await runGit(
          [
            'worktree',
            'add',
            '--detach',
            '--no-checkout',
            ...(rootExisted ? ['--force'] : []),
            worktreeRoot,
            `refs/heads/${branch}`,
          ],
          cachePath,
          GIT_CLONE_TIMEOUT_MS,
        );
        break;
      } catch (error) {
        const occupied = (await readdir(worktreeRoot).catch(() => [] as string[]))
          .some((entry) => entry !== '.git');
        if (!occupied || attempt >= WORKTREE_ADD_MAX_ATTEMPTS) throw error;
      }
    }
    if (superseded) return;
    await runGit(
      ['config', '--worktree', 'core.bare', 'false'],
      worktreeRoot,
    );
    await runGit(['sparse-checkout', 'init', '--no-cone'], worktreeRoot);
    await runGit(
      ['sparse-checkout', 'set', ...TASK_SPARSE_CHECKOUT_PATTERNS],
      worktreeRoot,
    );
    await runGit(['checkout', '--detach'], worktreeRoot);
    await runGit(['config', '--worktree', 'od.repositoryUrl', repositoryUrl], worktreeRoot);
    await runGit(['config', '--worktree', 'od.selectedBranch', branch], worktreeRoot);
    await ensureProjectGitExcludeRules(worktreeRoot);
  });

  if (superseded) return null;
  const checkedOut = await currentGitBranch(worktreeRoot);
  if (checkedOut !== 'HEAD') {
    throw new Error('git workspace did not detach HEAD');
  }
  await mkdir(targetDir, { recursive: true });
  return {
    gitDir: path.join(worktreeRoot, '.git'),
    worktreeRoot,
    targetDir,
    branch,
    selectedBranch: branch,
    worktreeCreated: true,
  };
}

/**
 * Copy task-root entries into the Git worktree, then remove the outer
 * copies. Copying never renames a directory a watcher may hold open, and a
 * second pass picks up entries a daemon writer created during the first one.
 * `overwriteExisting` is false when the worktree already owns deliverables:
 * a leftover outer entry whose removal failed is older than the worktree copy
 * and must not replace it.
 */
async function migrateOuterTaskEntries(
  outerRoot: string,
  worktreeRoot: string,
  options: { overwriteExisting: boolean },
): Promise<void> {
  const copyStartedAtMs = Date.now();
  const migrated = new Set<string>();
  const copyEntry = async (entry: string): Promise<void> => {
    const target = path.join(worktreeRoot, entry);
    if (!options.overwriteExisting && await stat(target).catch(() => null)) {
      migrated.add(entry);
      return;
    }
    try {
      await cp(
        path.join(outerRoot, entry),
        target,
        { recursive: true, force: options.overwriteExisting },
      );
      migrated.add(entry);
    } catch (error) {
      // A concurrent writer removed the entry between readdir and copy.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  };
  for (const entry of await readdir(outerRoot).catch(() => [] as string[])) {
    if (DAEMON_PRIVATE_OUTER_ENTRIES.has(entry)) continue;
    await copyEntry(entry);
  }
  for (const entry of await readdir(outerRoot).catch(() => [] as string[])) {
    if (DAEMON_PRIVATE_OUTER_ENTRIES.has(entry)) continue;
    if (!options.overwriteExisting) {
      if (!migrated.has(entry)) await copyEntry(entry);
      continue;
    }
    const sourceStat = await stat(path.join(outerRoot, entry)).catch(() => null);
    if (migrated.has(entry) && sourceStat && sourceStat.mtimeMs < copyStartedAtMs) {
      continue;
    }
    await copyEntry(entry);
  }
  for (const entry of migrated) {
    await rm(path.join(outerRoot, entry), { recursive: true, force: true, maxRetries: 3 })
      .catch(() => {
        console.warn(
          `[project-git-worktree] retained outer task entry after copy: ${entry}`,
        );
      });
  }
}

/**
 * Move `.od-process` and `.file-versions` that ended up inside `.worktree`
 * back to their fixed home, which is the only place the daemon reads and
 * writes them. Every other platform entry is left exactly where it is: a
 * runtime resolves it from the working directory, or it is transient state of
 * a live run. The outer copy always wins, so a repair fills gaps instead of
 * overwriting authoritative state, and the source is removed only after a
 * complete copy. Copying rather than renaming keeps a directory a watcher may
 * hold open readable for the whole move.
 *
 * Repairs never throw: a task stays usable and the next entry retries.
 */
export async function relocateProjectGitWorktreeProcessEntries(input: {
  projectsRoot: string;
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  /** `.od-process` stays in place while a Run still writes into it. */
  isProcessStorageBusy?: () => boolean | Promise<boolean>;
}): Promise<void> {
  const metadata = input.metadata;
  if (!metadata || !hasGitWorktreeMetadata(metadata)) return;
  if (!isSafeId(input.projectId)) return;
  const outerRoot = processStorageHome(input.projectsRoot, input.projectId, metadata, TASK_PROCESS_DIRECTORY);
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  // A legacy task root that owns `.git` directly is its own worktree.
  if (samePath(worktreeRoot, outerRoot)) return;
  for (const entry of PROCESS_STORAGE_OUTER_ENTRIES) {
    const source = path.join(worktreeRoot, entry);
    try {
      const sourceStat = await lstat(source).catch(() => null);
      // A task that never leaked process storage has nothing to repair.
      if (!sourceStat) continue;
      if (sourceStat.isSymbolicLink()) {
        console.warn(
          `[project-git-worktree] retained symlinked ${entry} inside .worktree for ${input.projectId}`,
        );
        continue;
      }
      if (entry === TASK_PROCESS_DIRECTORY && await input.isProcessStorageBusy?.()) continue;
      const home = processStorageHome(input.projectsRoot, input.projectId, metadata, entry);
      await mkdir(home, { recursive: true });
      await cp(source, path.join(home, entry), {
        recursive: true,
        force: false,
        errorOnExist: false,
      });
      await rm(source, { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      console.warn(
        `[project-git-worktree] could not move ${entry} out of .worktree for ${input.projectId}:`,
        error,
      );
    }
  }
}

/**
 * Ensure a selected branch is represented by the shared object cache plus a
 * sparse task worktree. Runner creation stays with callers that explicitly
 * need to execute repository code for preview or build.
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
  const outerRoot = typeof metadata.baseDir === 'string' && path.isAbsolute(metadata.baseDir)
    ? path.normalize(metadata.baseDir)
    : projectDir(input.projectsRoot, input.projectId);
  // Keeps the sandbox availability validation resolveProjectDir performs for
  // imported task roots.
  resolveProjectDir(input.projectsRoot, input.projectId, metadata);
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  const nestedLayout = !samePath(worktreeRoot, outerRoot);
  const targetDir = worktreeRoot;

  if (!await preparationShouldProceed(input)) return null;

  // Classify the current shape before anything is touched: a strict
  // preparation must be able to reject a task root without having deleted or
  // moved a single file.
  const rootStat = await stat(worktreeRoot).catch(() => null);
  const rootIsDirectory = rootStat?.isDirectory() === true;
  const hasAdminPath = rootIsDirectory && await hasOwnGitAdminPath(worktreeRoot);
  // A crashed preparation can leave a partial worktree whose `.git` never
  // received the selection markers. It is rebuilt instead of rejecting the
  // task as a foreign repository, and its entries are migrated, not deleted.
  const rebuildingPartialNestedWorktree = nestedLayout
    && hasAdminPath
    && await isUnmanagedProjectGitAdminPath(worktreeRoot, repositoryUrl);

  if (!rebuildingPartialNestedWorktree) {
    await assertManagedWorkspaceSelectionLocked(
      worktreeRoot,
      repositoryUrl,
      branch,
    );
  }

  if (hasAdminPath && !rebuildingPartialNestedWorktree) {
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
    await migrateLegacyProjectGitHead(worktreeRoot, input.projectId);
    await ensureProjectGitExcludeRules(worktreeRoot);
    await mkdir(targetDir, { recursive: true });
    if (nestedLayout) {
      await migrateOuterTaskEntries(outerRoot, worktreeRoot, {
        overwriteExisting: false,
      });
      await relocateProjectGitWorktreeProcessEntries({
        projectsRoot: input.projectsRoot,
        projectId: input.projectId,
        metadata,
        ...(input.isProcessStorageBusy ? { isProcessStorageBusy: input.isProcessStorageBusy } : {}),
      });
    }
    return {
      gitDir: path.join(worktreeRoot, '.git'),
      worktreeRoot,
      targetDir,
      branch,
      selectedBranch: branch,
      worktreeCreated: false,
    };
  }

  // Everything below rebuilds `.worktree`. A leftover worktree (without Git
  // metadata, or with an incomplete one) holds files an interrupted
  // preparation stranded inside it; they merge back into the outer root so
  // the strict content check sees them and nothing is deleted.
  const strandedWorktreeEntries = nestedLayout && rootIsDirectory
    ? (await readdir(worktreeRoot).catch(() => [] as string[]))
      .filter((entry) => entry !== '.git')
    : [];
  const outerEntries = (await stat(outerRoot).catch(() => null))?.isDirectory()
    ? await readdir(outerRoot).catch(() => [] as string[])
    : [];
  const unmanaged = [...new Set([...outerEntries, ...strandedWorktreeEntries])]
    .filter(
      (entry) => !DAEMON_PRIVATE_OUTER_ENTRIES.has(entry)
        && !RESERVED_TASK_ROOT_ENTRIES.has(entry),
    );
  if (
    unmanaged.length > 0
    && !input.preserveExistingFiles
    && !rebuildingPartialNestedWorktree
  ) {
    throw new Error(
      `task directory already contains files outside Git metadata: ${
        unmanaged.slice(0, 5).join(', ')
      }`,
    );
  }

  // Finish remote I/O before moving any preview files. A failed fetch must
  // leave the published directory (including its timestamps) untouched.
  if (!await preparationShouldProceed(input)) return null;
  const { cachePath } = await ensureGitObjectCache(
    repositoryUrl,
    branch,
    input.dataDir,
    input.preferLocalReference === true,
  );
  if (!await preparationShouldProceed(input)) return null;

  // The nested layout is the only one that owns a `.worktree` to replace. A
  // legacy task root resolves to itself and must never be emptied or removed.
  if (nestedLayout && (await stat(worktreeRoot).catch(() => null))?.isDirectory()) {
    if (!hasAdminPath && await hasOwnGitAdminPath(worktreeRoot)) return null;
    await mkdir(outerRoot, { recursive: true });
    // Files can arrive while the fetch is in flight.
    for (const entry of await readdir(worktreeRoot)) {
      if (entry === '.git') continue;
      // The outer task root owns process storage, so its existing files are
      // authoritative and a stranded copy only fills the gaps.
      const outerOwned = PROCESS_STORAGE_OUTER_ENTRIES.has(entry);
      const destination = outerOwned
        ? processStorageHome(input.projectsRoot, input.projectId, metadata, entry)
        : outerRoot;
      // A configured project location keeps `.file-versions` in the managed
      // project directory, which a rebuild does not otherwise create.
      if (outerOwned) await mkdir(destination, { recursive: true });
      await cp(
        path.join(worktreeRoot, entry),
        path.join(destination, entry),
        outerOwned
          ? { recursive: true, force: false, errorOnExist: false }
          : { recursive: true, force: true },
      );
    }
    await rm(worktreeRoot, { recursive: true, force: true, maxRetries: 3 });
  }

  await mkdir(worktreeRoot, { recursive: true });
  try {
    const result = await createSparseTaskWorktree(
      cachePath,
      worktreeRoot,
      targetDir,
      repositoryUrl,
      branch,
      rootIsDirectory,
      async () => {
        if (!await preparationShouldProceed(input)) return false;
        // `git worktree add` refuses a non-empty directory even with --force.
        if (!nestedLayout) return true;
        for (const entry of await readdir(worktreeRoot).catch(() => [] as string[])) {
          if (entry !== '.git') {
            await rm(path.join(worktreeRoot, entry), { recursive: true, force: true });
          }
        }
        return true;
      },
    );
    // Another surface settled this task while the clone was in flight. The
    // task root now belongs to that surface, so neither the migration below
    // nor the cleanup in `catch` may touch it.
    if (!result) return null;
    if (!await preparationShouldProceed(input)) return null;
    // Copying keeps every watched outer entry in place while it is read; only
    // after the worktree owns a full copy are the outer entries removed.
    if (nestedLayout) {
      await migrateOuterTaskEntries(outerRoot, worktreeRoot, {
        overwriteExisting: true,
      });
    }
    return result;
  } catch (error) {
    if (!await preparationShouldProceed(input)) return null;
    if (nestedLayout) {
      await rm(worktreeRoot, { recursive: true, force: true, maxRetries: 3 })
        .catch(() => undefined);
    }
    throw error;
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
 * Fetch only the linked branch, then let the caller refresh this task's runner
 * to the fetched branch tip. This intentionally never checks out, merges, or
 * resets the task worktree; the task's current working tree is the
 * authoritative deliverable surface and must remain untouched.
 */
export async function fetchSelectedProjectGitBranch(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  dataDir: string;
  /**
   * Bring this task's runner up to the fetched origin tip. Callers own the
   * mirror, the preview release, and the change notification. This low-level
   * function reports a runner problem in `runnerRefresh`; the managed HTTP
   * pull route settles that problem as HTTP 409 after it proves whether the
   * task worktree and runner copies are safe to use.
   */
  refreshRuntimeRunner?: () => Promise<ProjectGitRunnerRefreshResult>;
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
      // The first pull may attach `.git` to a task root that already holds
      // agent output or cloud-pulled deliverables.
      preserveExistingFiles: true,
    });
  }
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    activeMetadata,
  );
  const selectedBranch = defaultGitBranch.branch.trim();
  await runGitRemoteOperation(workspace.worktreeRoot, selectedBranch, () => runGit(
    [
      'fetch',
      '--no-tags',
      'origin',
      `+refs/heads/${selectedBranch}:refs/remotes/origin/${selectedBranch}`,
    ],
    workspace.worktreeRoot,
    GIT_CLONE_TIMEOUT_MS,
  ));
  let runnerRefresh: ProjectGitRunnerRefreshResult | undefined;
  try {
    runnerRefresh = await input.refreshRuntimeRunner?.();
  } catch (error) {
    console.warn(
      '[project-git-worktree] runtime runner refresh after pull failed:',
      error instanceof Error ? error.message : error,
    );
    runnerRefresh = {
      state: 'failed',
      error: PROJECT_GIT_RUNNER_REFRESH_ERROR,
    };
  }
  const upstreamCommit = (await runGit(
    ['rev-parse', '--verify', `refs/remotes/origin/${selectedBranch}^{commit}`],
    workspace.worktreeRoot,
  )).trim();
  return {
    projectId: input.projectId,
    branch: selectedBranch,
    selectedBranch,
    upstreamCommit,
    fetchedAt: new Date().toISOString(),
    ...(runnerRefresh?.state === 'refreshed' && runnerRefresh.runner
      ? { runner: runnerRefresh.runner }
      : {}),
    ...(runnerRefresh ? { runnerRefresh } : {}),
  };
}

/**
 * `info/exclude` cannot stop an already-tracked artifact path from being
 * staged, so compiled outputs are removed from the index right before a
 * commit. Only the index changes; the working tree keeps the built files.
 */
async function unstageProjectGitExcludedPaths(worktreeRoot: string): Promise<void> {
  const status = await runGit(
    ['diff', '--cached', '--name-status', '--find-renames'],
    worktreeRoot,
  );
  const excluded = new Set<string>();
  for (const line of status.split('\n')) {
    const [kind, ...paths] = line.trim().split('\t');
    if (!kind) continue;
    // A rename or copy touches both paths; unstaging only the destination
    // would commit the source deletion.
    const candidates = kind.startsWith('R') || kind.startsWith('C')
      ? paths
      : [paths[0] ?? ''];
    if (candidates.some((candidate) => isProjectGitExcludedPath(candidate))) {
      for (const candidate of candidates) {
        if (candidate) excluded.add(candidate);
      }
    }
  }
  if (!excluded.size) return;
  await runGit(['restore', '--staged', '--', ...excluded], worktreeRoot);
}

/**
 * Commit only daemon-owned task outputs after proving the linked branch tip is
 * integrated. This operation deliberately does not push; users can review the
 * commit before pushing.
 */
export async function createProjectGitCommit(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  message: string;
  all?: boolean;
  refreshContext?: boolean;
  dataDir?: string;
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
  const pathspec = projectGitOutputPathspec(
    input.all ? '' : workspace.relativeOutputDir,
  );
  const stagePathspec = projectGitStagePathspec(
    input.all ? '' : workspace.relativeOutputDir,
  );
  const branch = input.metadata!.defaultGitBranch!.branch.trim();
  await assertLinkedProjectGitBranchIntegrated(
    workspace.worktreeRoot,
    branch,
    'commit',
  );
  await runGit(
    ['add', '--sparse', '--all', '--', ...stagePathspec],
    workspace.worktreeRoot,
  );
  await unstageProjectGitExcludedPaths(workspace.worktreeRoot);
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
  if (input.refreshContext) {
    if (!input.dataDir) {
      console.warn(
        '[project-git-worktree] context refresh after commit skipped: data directory is unavailable',
      );
    } else {
      try {
        await refreshGitCachesToCommit({
          dataDir: input.dataDir,
          repositoryUrl: input.metadata!.defaultGitBranch!.repositoryUrl.trim(),
          branch,
          commit,
          projectId: input.projectId,
          taskRoot: workspace.worktreeRoot,
        });
      } catch (error) {
        // The commit already exists. A runner/cache refresh problem must not
        // turn a successful commit into a failed response and invite a retry
        // that creates a second commit.
        console.warn(
          '[project-git-worktree] context refresh after commit failed:',
          error instanceof Error ? error.message : error,
        );
      }
    }
  }
  return {
    projectId: input.projectId,
    branch,
    selectedBranch: branch,
    commit,
    changedFiles: stagedNames.split('\n').filter(Boolean).length,
  };
}

/**
 * Push only the already-committed HEAD after proving the linked branch has
 * been integrated. This operation never stages, commits, merges, resets, or
 * changes the working tree.
 */
export async function pushProjectGitBranch(input: {
  projectId: string;
  metadata: ProjectMetadata | null | undefined;
  projectsRoot: string;
  dataDir?: string;
}): Promise<ProjectGitPushResponse> {
  const workspace = await assertActiveManagedGitWorkspace(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const branch = input.metadata!.defaultGitBranch!.branch.trim();
  await assertLinkedProjectGitBranchIntegrated(
    workspace.worktreeRoot,
    branch,
    'push',
  );
  const commit = (await runGit(['rev-parse', 'HEAD'], workspace.worktreeRoot)).trim();
  try {
    await runGitRemoteOperation(workspace.worktreeRoot, branch, () => runGitWithDiagnostics(
      ['push', 'origin', `HEAD:refs/heads/${branch}`],
      workspace.worktreeRoot,
      GIT_CLONE_TIMEOUT_MS,
    ));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      /non-fast-forward|fetch first|remote contains work|updates were rejected|stale info|\[rejected\]/iu
        .test(message)
    ) {
      throw new ProjectGitOperationError(
        'linked branch advanced while pushing; integrate the new commits and retry without force',
        'GIT_PUSH_REJECTED',
        { cause: error },
      );
    }
    throw new ProjectGitOperationError(
      'failed to push linked branch',
      'GIT_PUSH_FAILED',
      { cause: error },
    );
  }
  if (input.dataDir) {
    // The push advanced origin/<branch>; align the local branch ref, the shared
    // checkout, and this task's runner with it. The push itself already
    // succeeded, so a cache problem must not turn into a push failure.
    try {
      await refreshGitCachesToCommit({
        dataDir: input.dataDir,
        repositoryUrl: input.metadata!.defaultGitBranch!.repositoryUrl.trim(),
        branch,
        commit,
        projectId: input.projectId,
        taskRoot: workspace.worktreeRoot,
      });
    } catch (error) {
      console.warn(
        '[project-git-worktree] cache refresh after push failed:',
        error instanceof Error ? error.message : error,
      );
    }
  }
  return {
    projectId: input.projectId,
    branch,
    selectedBranch: branch,
    commit,
    pushed: true,
  };
}

export interface ProjectGitWorktreeRepairProbeInput {
  metadata: ProjectMetadata | null | undefined;
  projectId: string;
  projectsRoot: string;
}

/**
 * Decide whether a Git-associated task directory lost the shape the daemon
 * owns: `.worktree` holds `.git`, the task files live inside it, and the outer
 * task root keeps only daemon-private state.
 *
 * The probe never mutates. An intact worktree bound to a different repository
 * or branch is a locked selection rather than a broken shape, so it reports
 * `false` and the existing lock error keeps surfacing.
 */
export async function projectGitWorktreeNeedsRebuild(
  input: ProjectGitWorktreeRepairProbeInput,
): Promise<boolean> {
  const metadata = input.metadata;
  const defaultGitBranch = metadata?.defaultGitBranch;
  if (!defaultGitBranch || !hasGitWorktreeMetadata(metadata)) return false;
  if (!isSafeId(input.projectId)) return false;
  const branch = typeof defaultGitBranch.branch === 'string'
    ? defaultGitBranch.branch.trim()
    : '';
  const repositoryUrl = typeof defaultGitBranch.repositoryUrl === 'string'
    ? defaultGitBranch.repositoryUrl.trim()
    : '';
  if (!branch || !repositoryUrl) return false;
  // A deferred selection has not built its worktree at all.
  if (isDeferredProjectGitWorktreeState(defaultGitBranch.worktreeState)) return true;

  const outerRoot = typeof metadata.baseDir === 'string' && path.isAbsolute(metadata.baseDir)
    ? path.normalize(metadata.baseDir)
    : projectDir(input.projectsRoot, input.projectId);
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  // A task root that already owns `.git` (the pre-nested layout) resolves to
  // itself and keeps its own shape.
  if (samePath(worktreeRoot, outerRoot)) return false;

  const rootStat = await stat(worktreeRoot).catch(() => null);
  if (!rootStat?.isDirectory()) return true;
  if (!await hasOwnGitAdminPath(worktreeRoot)) return true;

  const outerEntries = (await stat(outerRoot).catch(() => null))?.isDirectory()
    ? await readdir(outerRoot).catch(() => [] as string[])
    : [];
  const outerIsClean = !outerEntries.some(
    (entry) => !DAEMON_PRIVATE_OUTER_ENTRIES.has(entry)
      && !RESERVED_TASK_ROOT_ENTRIES.has(entry),
  );
  // The healthy shape is recognized without spawning Git: `.worktree` owns a
  // usable admin path and the outer task root holds nothing but daemon state.
  // Repository identity only decides whether a suspicious directory may be
  // rebuilt, so it is checked once something is already wrong.
  if (outerIsClean && await hasUsableGitAdminPath(worktreeRoot)) return false;

  if (!await gitSucceeds(['rev-parse', '--git-dir'], worktreeRoot)) return true;
  const selectedBranch = await configuredValue(worktreeRoot, 'od.selectedBranch');
  const configuredRepositoryUrl = await configuredValue(worktreeRoot, 'od.repositoryUrl');
  // An interrupted preparation can leave a repository that never received its
  // selection markers; it belongs to this task and is rebuilt.
  if (selectedBranch == null || configuredRepositoryUrl == null) return true;
  if (selectedBranch !== branch || configuredRepositoryUrl !== repositoryUrl) return false;

  // The selection matches, so the only remaining problem is task content
  // stranded beside `.worktree`.
  return !outerIsClean;
}

/**
 * Promote a deferred Git selection on the next run. The task root itself is
 * initialized as the Git workspace. Callers must persist the returned metadata
 * atomically. An already-activated task is re-entered only when its directory
 * shape is broken; see `projectGitWorktreeNeedsRebuild`.
 */
export async function activateProjectGitWorktreeSelection(
  input: ActivatePendingProjectGitWorktreeInput,
): Promise<ProjectMetadata | null> {
  const metadata = input.metadata!;
  const defaultGitBranch = metadata?.defaultGitBranch;
  if (!defaultGitBranch) return metadata;
  // A healthy task still needs its process storage back in the task root, so
  // this runs before the shape probe decides nothing else has to happen.
  await relocateProjectGitWorktreeProcessEntries({
    projectsRoot: input.projectsRoot,
    projectId: input.projectId,
    metadata,
    ...(input.isProcessStorageBusy ? { isProcessStorageBusy: input.isProcessStorageBusy } : {}),
  });
  const deferred = isDeferredProjectGitWorktreeState(defaultGitBranch.worktreeState);
  const repairing = !deferred && await projectGitWorktreeNeedsRebuild({
    metadata,
    projectId: input.projectId,
    projectsRoot: input.projectsRoot,
  });
  if (!deferred && !repairing) return metadata;
  if (!isSafeId(input.projectId)) throw new Error('invalid project id');
  if (!await preparationShouldProceed(input)) return null;

  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    metadata,
  );
  if (deferred) await mkdir(worktreeRoot, { recursive: true });

  const activeMetadata: ProjectMetadata = {
    ...metadata,
    defaultGitBranch: {
      ...defaultGitBranch,
      worktreeState: 'active',
    },
  };
  const prepared = await prepareProjectGitWorktree({
    metadata: deferred ? activeMetadata : metadata,
    projectId: input.projectId,
    projectsRoot: input.projectsRoot,
    dataDir: input.dataDir,
    // A plain chat run may have created the task root before Git was attached,
    // so earlier agent output must survive as the worktree's untracked files.
    preserveExistingFiles: true,
    // A repair only restores the directory shape around files this task
    // already owns, so it must not depend on reaching the remote.
    ...(repairing ? { preferLocalReference: true } : {}),
    ...(input.shouldProceed ? { shouldProceed: input.shouldProceed } : {}),
    ...(input.isProcessStorageBusy ? { isProcessStorageBusy: input.isProcessStorageBusy } : {}),
  });

  if (!prepared) {
    // Superseded while preparing. The caller re-reads the persisted metadata
    // instead of overwriting a selection another surface already settled.
    if (input.shouldProceed && !await preparationShouldProceed(input)) return null;
    throw new Error('git workspace preparation returned no result');
  }
  return deferred ? activeMetadata : metadata;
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
      )
    ) {
      const workspace = await assertActiveManagedGitWorkspace(
        input.projectsRoot,
        input.projectId,
        metadata,
      );
      const { repositoryUrl, branch } = metadata.defaultGitBranch!;
      return {
        gitDir: path.join(workspace.worktreeRoot, '.git'),
        worktreeRoot: workspace.worktreeRoot,
        targetDir: workspace.outputDir,
        branch: branch.trim(),
        selectedBranch: branch.trim(),
        worktreeCreated: false,
      };
    }
    await removeProjectGitAdminPath(worktreeRoot).catch(() => undefined);
  }
  return prepareProjectGitWorktree({
    ...input,
    metadata,
    preserveExistingFiles: true,
  });
}

/**
 * Remove a task worktree and its deliverable root, then prune the shared
 * repository registration. Imported folders and legacy local clones remain
 * direct filesystem removals. The task-private runtime runner is removed
 * separately so its dependency install does not block task deletion.
 */
export async function removeProjectGitWorktree(
  input: RemoveProjectGitWorktreeInput,
): Promise<boolean> {
  if (!usesProjectGitWorktree(input.metadata)) return false;
  const worktreeRoot = resolveProjectWorktreeRoot(
    input.projectsRoot,
    input.projectId,
    input.metadata,
  );
  const runtimeRoot = resolveProjectGitRuntimeRunnerPath(input);
  if (runtimeRoot) {
    await input.releaseRuntimeRoot?.(runtimeRoot).catch(() => undefined);
  }
  const repositoryUrl = typeof input.metadata?.defaultGitBranch?.repositoryUrl === 'string'
    ? input.metadata.defaultGitBranch.repositoryUrl.trim()
    : '';
  if (repositoryUrl) {
    const cachePath = await resolveRepositoryObjectCachePath(input.dataDir, repositoryUrl);
    try {
      await runGit(
        ['worktree', 'remove', '--force', worktreeRoot],
        cachePath,
      );
    } catch {
      await rm(worktreeRoot, { recursive: true, force: true });
    }
    await rm(worktreeRoot, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    }).catch(() => undefined);
    await runGit(
      ['worktree', 'prune'],
      cachePath,
    ).catch(() => undefined);
  } else {
    await rm(worktreeRoot, { recursive: true, force: true });
  }
  return true;
}

/**
 * Delete only the task-private runtime runner. This may contain dependency
 * installs, so deletion is safe to schedule in the background after a task
 * delete response while the task worktree remains a synchronous cleanup step.
 */
export async function removeProjectGitRuntimeRunner(
  input: RemoveProjectGitRuntimeRunnerInput,
): Promise<void> {
  if (!hasGitWorktreeMetadata(input.metadata)) return;
  const repositoryUrl = input.metadata!.defaultGitBranch!.repositoryUrl.trim();
  const runtimeRoot = resolveProjectGitRuntimeRunnerPath(input);
  if (!runtimeRoot || !await stat(runtimeRoot).catch(() => null)) return;
  await input.releaseRuntimeRoot?.(runtimeRoot).catch(() => undefined);
  const cachePath = await resolveRepositoryObjectCachePath(input.dataDir, repositoryUrl);
  try {
    await runGit(
      ['worktree', 'remove', '--force', runtimeRoot],
      cachePath,
    );
  } catch {
    await rm(runtimeRoot, { recursive: true, force: true }).catch(() => undefined);
  }
  await runGit(
    ['worktree', 'prune'],
    cachePath,
  ).catch(() => undefined);
  await rm(runtimeRoot, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  }).catch(() => undefined);
}

/**
 * Cleanup may delete only a directory that proves it is itself a Git
 * worktree. A nested directory inside a repository, an unreadable directory,
 * or an unrelated user directory must never be removed by a name-only sweep.
 */
async function isExactGitWorktreeRoot(candidate: string): Promise<boolean> {
  try {
    const marker = await lstat(path.join(candidate, '.git'));
    if (marker.isSymbolicLink() || (!marker.isFile() && !marker.isDirectory())) {
      return false;
    }
    const topLevel = (await runGit(['rev-parse', '--show-toplevel'], candidate)).trim();
    const [candidateRealPath, topLevelRealPath] = await Promise.all([
      realpath(candidate),
      realpath(topLevel),
    ]);
    return samePath(candidateRealPath, topLevelRealPath);
  } catch {
    return false;
  }
}

function pathIdentity(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathWithin(parent: string, child: string): boolean {
  const relative = path.relative(pathIdentity(parent), pathIdentity(child));
  return relative === ''
    || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * Resolve the object caches that actually own the worktrees being removed.
 * Context directories use the current short repository key, while an older
 * installation may still keep its objects and worktree registrations in the
 * full-length cache key. Only caches below the daemon-owned object-cache root
 * are returned, so cleanup never mutates an unrelated repository.
 */
async function resolveWorktreeObjectCachePaths(input: {
  dataDir: string;
  worktreeRoots: readonly string[];
  fallbackCachePath: string;
}): Promise<string[]> {
  const objectCacheRoot = await realpath(
    path.join(input.dataDir, GIT_OBJECT_CACHE_DIR_NAME),
  ).catch(() => null);
  if (!objectCacheRoot) return [];
  const cachePaths = new Map<string, string>();
  const addCachePath = (candidate: string): void => {
    if (!isPathWithin(objectCacheRoot, candidate)) return;
    cachePaths.set(pathIdentity(candidate), candidate);
  };
  for (const worktreeRoot of input.worktreeRoots) {
    try {
      const commonDir = (await runGit(
        ['rev-parse', '--git-common-dir'],
        worktreeRoot,
      )).trim();
      addCachePath(await realpath(path.resolve(worktreeRoot, commonDir)));
    } catch {
      // The fallback below still covers the current short cache key.
    }
  }
  const fallbackRealPath = await realpath(input.fallbackCachePath).catch(() => null);
  if (fallbackRealPath) addCachePath(fallbackRealPath);
  return [...cachePaths.values()];
}

async function pruneGitObjectCaches(cachePaths: readonly string[]): Promise<void> {
  await Promise.all(cachePaths.map(cachePath => (
    withGitObjectCacheOperation(cachePath, async () => {
      await runGit(['worktree', 'prune'], cachePath);
    }).catch(() => undefined)
  )));
}

/**
 * Delete the shared read-only checkouts earlier daemon versions kept directly
 * below `git-context-cache/<repoKey>/`. Runners below `runners/` and the small
 * classification side files are the only entries that still belong there.
 */
export async function removeLegacySharedProjectGitContextCheckouts(input: {
  dataDir: string;
}): Promise<void> {
  const contextRoot = path.join(input.dataDir, GIT_CONTEXT_CACHE_DIR_NAME);
  const repositoryEntries = await readdir(contextRoot, { withFileTypes: true }).catch(() => []);
  for (const repositoryEntry of repositoryEntries) {
    if (!repositoryEntry.isDirectory()) continue;
    const repositoryRoot = path.join(contextRoot, repositoryEntry.name);
    const legacyPaths: string[] = [];
    for (const entry of await readdir(repositoryRoot, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      if (entry.name === GIT_CONTEXT_RUNNERS_DIR_NAME) continue;
      const legacyPath = path.join(repositoryRoot, entry.name);
      if (await isExactGitWorktreeRoot(legacyPath)) legacyPaths.push(legacyPath);
    }
    if (legacyPaths.length === 0) continue;
    const fallbackCachePath = path.join(
      input.dataDir,
      GIT_OBJECT_CACHE_DIR_NAME,
      `${repositoryEntry.name}.git`,
    );
    // Resolve the owning object cache while each checkout still has its Git
    // admin metadata. Deleting first makes `--git-common-dir` unavailable and
    // leaves legacy full-length cache registrations prunable only by luck.
    const cachePaths = await resolveWorktreeObjectCachePaths({
      dataDir: input.dataDir,
      worktreeRoots: legacyPaths,
      fallbackCachePath,
    });
    await Promise.all(legacyPaths.map(legacyPath => rm(legacyPath, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    }).catch(() => undefined)));
    await pruneGitObjectCaches(cachePaths);
  }
}

/**
 * Repair runners left behind when the daemon stopped before asynchronous task
 * deletion finished. Only exact per-task directories below
 * `git-context-cache/<repo>/runners/<branch>/<taskId>` are candidates.
 */
export async function removeOrphanProjectGitRuntimeRunners(
  input: RemoveOrphanProjectGitRuntimeRunnersInput,
): Promise<void> {
  const contextRoot = path.join(input.dataDir, GIT_CONTEXT_CACHE_DIR_NAME);
  const repositoryEntries = await readdir(contextRoot, { withFileTypes: true }).catch(() => []);
  for (const repositoryEntry of repositoryEntries) {
    if (!repositoryEntry.isDirectory()) continue;
    const runnersRoot = path.join(
      contextRoot,
      repositoryEntry.name,
      GIT_CONTEXT_RUNNERS_DIR_NAME,
    );
    const branchEntries = await readdir(runnersRoot, { withFileTypes: true }).catch(() => []);
    const orphanPaths: string[] = [];
    for (const branchEntry of branchEntries) {
      if (!branchEntry.isDirectory()) continue;
      const runnerRoot = path.join(runnersRoot, branchEntry.name);
      const runnerEntries = await readdir(runnerRoot, { withFileTypes: true }).catch(() => []);
      for (const runnerEntry of runnerEntries) {
        if (!runnerEntry.isDirectory()) continue;
        if (!isSafeId(runnerEntry.name)) continue;
        if (input.projectExists(runnerEntry.name)) continue;
        const orphanPath = path.join(runnerRoot, runnerEntry.name);
        if (await isExactGitWorktreeRoot(orphanPath)) orphanPaths.push(orphanPath);
      }
    }
    if (orphanPaths.length === 0) continue;
    const fallbackCachePath = path.join(
      input.dataDir,
      GIT_OBJECT_CACHE_DIR_NAME,
      `${repositoryEntry.name}.git`,
    );
    // Keep the real common-dir result from before removal. In particular, an
    // older installation can own these runners from a full-length cache key
    // that differs from the current short-key fallback.
    const cachePaths = await resolveWorktreeObjectCachePaths({
      dataDir: input.dataDir,
      worktreeRoots: orphanPaths,
      fallbackCachePath,
    });
    await Promise.all(orphanPaths.map(orphanPath => rm(orphanPath, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    }).catch(() => undefined)));
    await pruneGitObjectCaches(cachePaths);
  }
}
