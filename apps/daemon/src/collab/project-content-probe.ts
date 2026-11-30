import { lstat, readdir } from 'node:fs/promises';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';

/**
 * Whether a pulled project has at least one non-administrative entry.
 *
 * A Git settlement can leave only `.git` behind when a prior content pull was
 * interrupted; that shell must not count as materialized HDW content. A local
 * `.open-design` manifest is intentionally counted: it proves a deliberately
 * empty project, rather than a lost worktree.
 */
export async function hasProjectContent(projectDir: string): Promise<boolean> {
  const entry = await lstat(projectDir).catch(() => null);
  if (!entry || entry.isSymbolicLink() || !entry.isDirectory()) return false;

  const entries = await readdir(projectDir, { withFileTypes: true });
  return entries.some((child) =>
    !child.isSymbolicLink()
    && !(child.isDirectory() && isIgnoredProjectDirName(child.name))
  );
}
