import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from '../artifact-output-dirs.js';
import { IGNORED_PROJECT_DIR_NAMES } from '../project-ignored-dirs.js';

/**
 * Secret-bearing and daemon-private entries that must never leave the
 * author's machine. Matched by name at any depth, for files and directories.
 */
export const PROJECT_TRANSFER_EXCLUDED_ENTRIES = new Set([
  '.file-versions',
  '.live-artifacts',
  '.od',
  '.od-frames',
  '.od-preview',
  '.od-process',
  '.od-resources',
  '.od-skills',
  '.open-design',
  '.git',
  'node_modules',
  '.npmrc',
  '.yarnrc',
  '.yarnrc.yml',
  '.aws',
  '.ssh',
  '.azure',
  '.docker',
  '.gnupg',
  '.kube',
  '.pulumi',
  '.terraform',
  '.git-credentials',
  '.netrc',
  '.pypirc',
  'terraform.tfstate',
  'terraform.tfstate.backup',
]);

/** `.env` is secret-bearing whether it is a file, a directory, or `.env.local`. */
export const PROJECT_TRANSFER_EXCLUDED_PREFIXES = ['.env'] as const;

/**
 * Generated/cache directories that never carry deliverables. Artifact output
 * directories stay transferable even though the owner UI hides them.
 */
export const PROJECT_TRANSFER_IGNORED_DIR_NAMES = new Set(
  [...IGNORED_PROJECT_DIR_NAMES].filter((name) => (
    !PROJECT_TRANSFER_EXCLUDED_ENTRIES.has(name)
    && !ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(name)
  )),
);

export function isProjectTransferExcludedName(
  name: string,
  isDirectory: boolean,
): boolean {
  const normalized = name.toLowerCase();
  if (PROJECT_TRANSFER_EXCLUDED_ENTRIES.has(normalized)) return true;
  if (isDirectory && PROJECT_TRANSFER_IGNORED_DIR_NAMES.has(normalized)) return true;
  return PROJECT_TRANSFER_EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}
