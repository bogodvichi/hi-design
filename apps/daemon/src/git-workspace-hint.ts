import path from 'node:path';
import type { ProjectDefaultGitBranch, ProjectMetadata } from '@open-design/contracts';

function singleLineText(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > maxLength || /[\r\n]/.test(text)) return null;
  return text;
}

export function resolveDefaultGitWorkspaceDir(
  metadata: ProjectMetadata | null | undefined,
  dataDir: string,
): string | null {
  const branch = metadata?.defaultGitBranch;
  if (!branch || typeof branch !== 'object') return null;
  const gitRefId = singleLineText(branch.gitRefId, 64);
  const normalizedDataDir = dataDir.trim();
  if (!gitRefId || !normalizedDataDir || !/^[\w.-]+$/.test(gitRefId)) return null;
  return path.join(normalizedDataDir, 'gitlabs', gitRefId);
}

/**
 * Renders the daemon-side hidden instruction for a pinned Git workspace. The
 * directory name is the HDW `workspace_git_refs` row id, not a repository name.
 */
export function renderDefaultGitWorkspaceHint(
  metadata: ProjectMetadata | null | undefined,
  dataDir: string,
): string {
  const branch = metadata?.defaultGitBranch;
  if (!branch || typeof branch !== 'object') return '';

  const gitRefId = singleLineText(branch.gitRefId, 64);
  const repositoryUrl = singleLineText(branch.repositoryUrl, 2048);
  const branchName = singleLineText(branch.branch, 256);
  if (!repositoryUrl || !branchName) return '';
  const workspaceDir = resolveDefaultGitWorkspaceDir(metadata, dataDir);
  if (!workspaceDir) return '';
  return [
    '',
    '',
    'Pinned Git workspace (hidden project rule):',
    `The project pins repository ${JSON.stringify(repositoryUrl)} to branch ${JSON.stringify(branchName)}.`,
    `Its checkout directory is ${JSON.stringify(workspaceDir)}; the final path segment is the workspace_git_refs row id ${JSON.stringify(gitRefId)}.`,
    'This pinned repository and branch are the highest-priority repository context for the task. Unless the user explicitly requests a different repository or branch in the current prompt, do not ask which repository or branch to use and do not infer a different one:',
    '1. If the directory has no `.git`, create its parent directory if needed and clone exactly once into the exact directory above.',
    '2. If it is already a Git checkout, operate there, fetch when needed, and switch to the pinned branch.',
    '3. Perform all subsequent Git and repository operations inside that exact checkout. Do not create another clone, worktree, checkout, or use a different path.',
    '4. Do not clone speculatively: skip cloning for design-only tasks that do not need repository code.',
  ].join('\n');
}
