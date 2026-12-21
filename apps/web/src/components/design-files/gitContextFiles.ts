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

/**
 * The repository surface is pages only. Linked repository resources (CSS, JS,
 * images, fonts) stay invisible as cards and are resolved only while a page
 * renders. The daemon already filters the listing; this keeps the invariant
 * when an older daemon answers with a wider set.
 */
export function isGitContextPagePath(relativePath: string): boolean {
  return /\.html?$/iu.test(relativePath.replace(/\\/gu, '/'));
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
    if (!isGitContextPagePath(entry.relativePath)) continue;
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
