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

/**
 * Pathspec shared by every managed Git staging operation. File-version
 * snapshots are local recovery data and must never enter an index, commit,
 * push, or linked-branch operation.
 */
export function projectGitOutputPathspec(relativeOutputDir: string): string[] {
  const normalizedOutputDir = String(relativeOutputDir ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
  return [
    normalizedOutputDir ? `:(top,literal)${normalizedOutputDir}` : ':/',
    ':(top,exclude,literal).file-versions',
    ':(top,exclude,glob)**/.file-versions/**',
    ':(top,exclude,literal).od-process',
    ':(top,exclude,glob)**/.od-process/**',
  ];
}

/**
 * Positive-only pathspec for `git add`. Git fails an add whose pathspec mixes
 * include and exclude magic as soon as the include side also matches an
 * ignored path, even when every deliverable was staged. Local recovery data is
 * already kept out of the index by `info/exclude`, so staging only needs the
 * include side.
 */
export function projectGitStagePathspec(relativeOutputDir: string): string[] {
  const normalizedOutputDir = String(relativeOutputDir ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '');
  return [normalizedOutputDir ? `:(top,literal)${normalizedOutputDir}` : '.'];
}
