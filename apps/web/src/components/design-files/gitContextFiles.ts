import type { ProjectGitContextFile } from '@open-design/contracts';
import type { ProjectFile } from '../../types';

/**
 * A file rendered by the workspace. Runner entries deliberately keep the
 * ordinary ProjectFile shape so directory navigation, renderer selection, and
 * tabs stay identical. The marker only changes where bytes are read/written
 * and which cover badge is rendered.
 */
export type WorkspaceFile = ProjectFile & { readonly gitContext?: true };

export function isGitContextFile(file: ProjectFile): boolean {
  return (file as WorkspaceFile).gitContext === true;
}

const GIT_CONTEXT_HIDDEN_PAGE_SEGMENTS = new Set(['preview-dist']);

/**
 * A `preview-dist` path at any depth is a compiled deliverable, never
 * repository context. The task directory owns it, so it takes part in no
 * repository action even when a repository happens to hold the same path.
 */
export function isPreviewDistPath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/gu, '/');
  return normalized.split('/').some((segment) => (
    GIT_CONTEXT_HIDDEN_PAGE_SEGMENTS.has(segment.toLowerCase())
  ));
}

/**
 * Directories that only ever hold source code. The session view does not list
 * an unchanged repository page inside one; the daemon already filters its
 * listing and this keeps the invariant when an older daemon answers with a
 * wider set. A page the daemon reports as changed is task work and stays.
 * Preview asset resolution still uses `isHiddenGitContextPagePath`, so a link
 * from a visible page keeps resolving. Only `src` and `source` qualify here
 * too, so the daemon and this fallback never disagree about the set.
 */
const GIT_CONTEXT_SOURCE_DIRECTORY_SEGMENTS = new Set(['src', 'source']);

/**
 * Repository-context output is never a repository page. Once the same path is
 * copied into the task directory it is an ordinary task file and this helper
 * is not consulted for it.
 */
export function isHiddenGitContextPagePath(relativePath: string): boolean {
  return /\.html?$/iu.test(relativePath) && isPreviewDistPath(relativePath);
}

/** Whether a repository-context HTML path lives in a source-code directory. */
function isSourceDirectoryGitContextPagePath(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/gu, '/');
  return /\.html?$/iu.test(normalized)
    && normalized.split('/').some((segment) => (
      GIT_CONTEXT_SOURCE_DIRECTORY_SEGMENTS.has(segment.toLowerCase())
    ));
}

/**
 * The repository surface is pages only. Linked repository resources (CSS, JS,
 * images, fonts) stay invisible as cards and are resolved only while a page
 * renders. The daemon already filters the listing; this keeps the invariant
 * when an older daemon answers with a wider set. A daemon that predates the
 * `changed` flag reports nothing as changed, so its source-directory pages
 * stay hidden.
 */
export function isGitContextPagePath(relativePath: string, changed = false): boolean {
  const normalized = relativePath.replace(/\\/gu, '/');
  return /\.html?$/iu.test(normalized)
    && !isHiddenGitContextPagePath(normalized)
    && (changed || !isSourceDirectoryGitContextPagePath(normalized));
}

/**
 * Windows resolves paths case-insensitively. The daemon reports its own
 * filesystem semantics; callers may supply a browser fallback for older
 * daemons that do not return that field.
 */
export function gitContextPathKey(
  relativePath: string,
  caseInsensitive: boolean,
): string {
  const normalized = relativePath.replace(/\\/gu, '/');
  return caseInsensitive ? normalized.toLowerCase() : normalized;
}

export function gitContextFileToWorkspaceFile(
  entry: ProjectGitContextFile,
): WorkspaceFile {
  return {
    name: entry.relativePath,
    path: entry.relativePath,
    type: 'file',
    size: entry.size,
    mtime: entry.mtime,
    kind: 'html',
    mime: 'text/html',
    gitContext: true,
  };
}

/**
 * Task-directory files always win. A runner page is added only when no task
 * file resolves to the same relative path, so a path can never be rendered
 * twice and task-only operations never receive a virtual runner entry.
 */
export function mergeGitContextFiles(
  taskFiles: readonly ProjectFile[],
  gitContextFiles: readonly ProjectGitContextFile[],
  options: { caseInsensitivePaths: boolean },
): WorkspaceFile[] {
  const taken = new Set(
    taskFiles.map((file) => gitContextPathKey(file.name, options.caseInsensitivePaths)),
  );
  const merged: WorkspaceFile[] = [...taskFiles];
  for (const entry of gitContextFiles) {
    if (!isGitContextPagePath(entry.relativePath, entry.changed === true)) continue;
    const key = gitContextPathKey(entry.relativePath, options.caseInsensitivePaths);
    if (taken.has(key)) continue;
    taken.add(key);
    merged.push(gitContextFileToWorkspaceFile(entry));
  }
  return merged;
}

/** Stable identity for caches and mounted React viewers. */
export function workspaceFileSourceKey(file: ProjectFile): string {
  return `${isGitContextFile(file) ? 'git-context' : 'task'}:${file.name}`;
}
