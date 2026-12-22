import {
  ARTIFACT_OUTPUT_DIRECTORY_NAMES,
  COMPILED_ARTIFACT_INPUTS_FILE,
  COMPILED_ARTIFACT_RECEIPT_FILE,
} from './artifact-output-dirs.js';
import { TASK_TEMP_FILES_MANIFEST_NAME } from './task-temp-files.js';

// Exact directory names that should not be listed or watched for folder-backed
// projects. Dot-prefixed directories are handled separately where directory
// status is known, so this predicate never treats a dot-prefixed file as an
// ignored directory.
export const IGNORED_PROJECT_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  '.od',
  '.od-process',
  '.build',
  '.next',
  '.nuxt',
  '.turbo',
  '.cache',
  '.output',
  '.gradle',
  '.swiftpm',
  '.tmp',
  '.venv',
  '.mypy_cache',
  '.pytest_cache',
  '.tox',
  '.ruff_cache',
].map((name) => name.toLowerCase()));

export function isIgnoredProjectDirName(name: unknown): boolean {
  const normalized = String(name).toLowerCase();
  return (
    IGNORED_PROJECT_DIR_NAMES.has(normalized) ||
    normalized === 'node_modules'
  );
}

/** Top-level scratch directories agents create for throwaway tooling. */
const AGENT_SCRATCH_DIRECTORY_NAMES = ['tmp', 'temp', 'scratch', '.scratch'] as const;

/**
 * Agent-facing namespaces that are daemon state, not repository content. A
 * runtime stages each one beside the working directory it was given, so an
 * application root or a run started from a subdirectory places it below the
 * worktree root. None of these names is ever a meaningful repository path.
 */
const PROJECT_GIT_PRIVATE_DIRECTORY_NAMES = new Set([
  '.od-skills',
  '.od-resources',
  '.od-preview',
  '.od-frames',
]);
const PROJECT_GIT_PRIVATE_FILE_NAMES = new Set([TASK_TEMP_FILES_MANIFEST_NAME]);

/**
 * The local build record and its captured inputs. The build reads and writes
 * them beside the source, so they stay in the worktree root; these rules keep
 * them out of commits instead. They only ever affect untracked files, so a
 * repository that already tracks such a path keeps it.
 */
const PROJECT_GIT_LOCAL_RECEIPT_FILE_RULES = [
  `/${COMPILED_ARTIFACT_RECEIPT_FILE}`,
  `/${COMPILED_ARTIFACT_INPUTS_FILE}`,
  `/${COMPILED_ARTIFACT_RECEIPT_FILE}.*.tmp`,
];

/**
 * Daemon-owned entries a run can still create inside the worktree because
 * their owner resolves them from the working directory. They are never moved,
 * so these rules keep them out of commits instead. Exact root-anchored names
 * only: no wildcard can swallow an agent deliverable, and a repository that
 * already tracks such a path keeps it.
 */
const PROJECT_GIT_DAEMON_ROOT_ENTRY_RULES = [
  '/.od-no-checkout',
  '/.open-design/',
  '/.live-artifacts/',
  '/.transcript.jsonl',
  '/.transcript.lock',
  '/.cover.png',
  '/.cover.tmp.png',
];

/**
 * Transient entries the daemon creates next to the file it is writing, at any
 * depth. Each pattern is narrow enough that no deliverable can match it.
 */
const PROJECT_GIT_TRANSIENT_ENTRY_RULES = [
  '.od-opencode-*/',
  '.od-comment-write-*/',
  '.od-rename-*.tmp',
];

/**
 * Every other daemon namespace. The exact names above cover what the daemon
 * creates today; these patterns keep any `.od-*` directory and any
 * `.od-*.json` state file out of a commit without moving it, so an entry a
 * runtime had to leave in place can never reach the repository. They stay
 * narrow enough that no deliverable matches, and `info/exclude` only affects
 * untracked paths, so a repository that already tracks such a path keeps it.
 */
const PROJECT_GIT_DAEMON_NAMESPACE_RULES = [
  '.od-*/',
  '.od-*.json',
];

/**
 * Repository-level excludes written into `info/exclude` for every managed task
 * worktree. Build outputs, dependency installs, and agent scratch state are
 * local to a task and must never enter a commit, and neither may daemon state
 * that has to stay where a runtime can find it. Directory patterns are
 * anchored to the worktree root so a tracked source directory that happens to
 * share a name (for example `build/`) keeps its tracked files. Daemon
 * namespaces are the exception: they follow the working directory of the run
 * that stages them, so they are excluded at every depth.
 */
export const PROJECT_GIT_EXCLUDE_RULES: readonly string[] = [
  ...new Set([
    ...IGNORED_PROJECT_DIR_NAMES,
    ...ARTIFACT_OUTPUT_DIRECTORY_NAMES,
    ...AGENT_SCRATCH_DIRECTORY_NAMES,
  ]),
]
  .filter((name) => name !== '.git')
  .map((name) => `/${name}/`)
  .concat([...PROJECT_GIT_PRIVATE_FILE_NAMES].map((name) => `/${name}`))
  .concat([...PROJECT_GIT_PRIVATE_DIRECTORY_NAMES].map((name) => `${name}/`))
  .concat(PROJECT_GIT_LOCAL_RECEIPT_FILE_RULES)
  .concat(PROJECT_GIT_DAEMON_ROOT_ENTRY_RULES)
  .concat(PROJECT_GIT_TRANSIENT_ENTRY_RULES)
  .concat(PROJECT_GIT_DAEMON_NAMESPACE_RULES);

/**
 * Pathspec shared by every managed Git staging operation. File-version
 * snapshots and compiled artifact directories are local task state and must
 * never enter an index, commit, push, or linked-branch operation. Unlike
 * `info/exclude`, these excludes also apply to paths a repository already
 * tracks, so a stale tracked `preview-dist/` cannot be re-committed.
 */
export function projectGitOutputPathspec(relativeOutputDir: string): string[] {
  const normalizedOutputDir = String(relativeOutputDir ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
  return [
    normalizedOutputDir ? `:(top,literal)${normalizedOutputDir}` : ':/',
    ...excludedDirectoryPathspec('.file-versions'),
    ...excludedDirectoryPathspec('.od-process'),
    ...[...ARTIFACT_OUTPUT_DIRECTORY_NAMES].flatMap(excludedDirectoryPathspec),
  ];
}

function excludedDirectoryPathspec(name: string): string[] {
  return [
    `:(top,exclude,icase,literal)${name}`,
    `:(top,exclude,icase,glob)**/${name}/**`,
  ];
}

/**
 * True for any path that must never be committed, including when the
 * repository already tracks it. Ignore rules cannot protect tracked paths,
 * so `createProjectGitCommit` removes these from the index before committing.
 */
export function isProjectGitExcludedPath(relativePath: string): boolean {
  const segments = String(relativePath ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());
  return segments.some((segment) => (
    segment === '.file-versions'
    || segment === '.od-process'
    || PROJECT_GIT_PRIVATE_FILE_NAMES.has(segment)
    || ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(segment)
    || PROJECT_GIT_PRIVATE_DIRECTORY_NAMES.has(segment)
  ));
}

/**
 * Unlike compiled outputs, these namespaces are never meaningful repository
 * paths; agents read Skill, resource, preview snapshot, and device shell
 * copies from the task filesystem.
 */
export function isProjectGitPrivatePath(relativePath: string): boolean {
  const segments = String(relativePath ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .map((segment) => segment.toLowerCase());
  return segments.some((segment) => PROJECT_GIT_PRIVATE_DIRECTORY_NAMES.has(segment));
}

/**
 * Positive-only pathspec for `git add`. Git fails an add whose pathspec mixes
 * include and exclude magic as soon as the include side also matches an
 * ignored path, even when every deliverable was staged. Local recovery data is
 * already kept out of the index by `info/exclude`, and `createProjectGitCommit`
 * unstages tracked artifact paths afterwards, so staging only needs the
 * include side.
 */
export function projectGitStagePathspec(relativeOutputDir: string): string[] {
  const normalizedOutputDir = String(relativeOutputDir ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
  return [normalizedOutputDir ? `:(top,literal)${normalizedOutputDir}` : '.'];
}
