import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { resolveProjectDir, resolveProjectWorktreeRoot, usesProjectGitWorktree } from '../projects.js';
import { extractToolFilePath, WRITE_OR_EDIT_TOOL_NAMES } from './run-artifacts.js';

export const PROJECT_OUTPUT_CONTAINMENT_VIOLATION = 'PROJECT_OUTPUT_CONTAINMENT_VIOLATION';

export interface ProjectOutputContainmentViolation {
  requestedPath: string;
  resolvedPath: string;
}

export interface ResolveProjectOutputContainmentRootInput {
  projectsRoot: string;
  projectId: string;
  metadata: unknown;
  cwd: string;
}

function isSamePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()
    : path.resolve(left) === path.resolve(right);
}

function isInsideDir(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== ''
    && !relative.startsWith('..')
    && !path.isAbsolute(relative);
}

function canonicalPathForWrite(value: string): string {
  const normalized = path.resolve(value);
  try {
    return realpathSync(normalized);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return normalized;

    // The target is usually new. Canonicalize the nearest existing ancestor,
    // including through a chain of not-yet-created directories, so a symlinked
    // ancestor cannot launder a write outside the output root.
    const missing = [path.basename(normalized)];
    let cursor = path.dirname(normalized);
    while (cursor !== path.dirname(cursor)) {
      try {
        return path.join(realpathSync(cursor), ...missing);
      } catch (ancestorError) {
        if ((ancestorError as NodeJS.ErrnoException).code !== 'ENOENT') {
          return normalized;
        }
        missing.unshift(path.basename(cursor));
        cursor = path.dirname(cursor);
      }
    }
    try {
      return path.join(realpathSync(cursor), ...missing);
    } catch {
        return normalized;
    }
  }
}

function canonicalDirPath(value: string): string {
  try {
    return realpathSync(value);
  } catch {
    return path.resolve(value);
  }
}

/**
 * Managed Git workspaces use the task repository root as the deliverable root.
 * A plain project keeps using its normal project directory.
 */
export async function resolveProjectOutputContainmentRoot({
  projectsRoot,
  projectId,
  metadata,
  cwd,
}: ResolveProjectOutputContainmentRootInput): Promise<string | null> {
  if (!usesProjectGitWorktree(metadata as never)) return null;

  const outputRoot = resolveProjectDir(projectsRoot, projectId, metadata as never);
  if (!isSamePath(cwd, outputRoot)) return null;

  const worktreeRoot = resolveProjectWorktreeRoot(projectsRoot, projectId, metadata as never);
  const [adminPath, resolvedOutputRoot] = await Promise.all([
    stat(path.join(worktreeRoot, '.git')).catch(() => null),
    stat(outputRoot).catch(() => null),
  ]);
  if (!resolvedOutputRoot?.isDirectory()) return null;
  return adminPath?.isFile() || adminPath?.isDirectory()
    ? outputRoot
    : null;
}

export function findProjectOutputContainmentViolation(
  event: unknown,
  outputRoot: string | null,
  effectiveCwd: string,
  extraWritableRoots: readonly string[] = [],
): ProjectOutputContainmentViolation | null {
  if (!outputRoot) return null;
  const data = event as { type?: unknown; name?: unknown; input?: unknown } | null | undefined;
  if (data?.type !== 'tool_use' || typeof data.name !== 'string') return null;
  if (!WRITE_OR_EDIT_TOOL_NAMES.has(data.name)) return null;

  const requestedPath = extractToolFilePath(data.input);
  if (!requestedPath) return null;

  const requested = path.isAbsolute(requestedPath)
    ? path.resolve(requestedPath)
    : path.resolve(effectiveCwd, requestedPath);
  const resolvedPath = canonicalPathForWrite(requested);
  const writableRoots = [outputRoot, ...extraWritableRoots].map(canonicalDirPath);
  const reservedRelativePath = writableRoots.some((root) => {
    const relative = path.relative(root, resolvedPath).replace(/\\/gu, '/');
    return relative === '.git'
      || relative.startsWith('.git/')
      || relative === '.file-versions'
      || relative.startsWith('.file-versions/');
  });
  if (reservedRelativePath || !writableRoots.some(root => isInsideDir(root, resolvedPath))) {
      return { requestedPath, resolvedPath };
  }
  return null;
}
