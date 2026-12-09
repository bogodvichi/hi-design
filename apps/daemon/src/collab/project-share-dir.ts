import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * Resolve the transfer root for a project. Team sharing syncs the whole task
 * directory, so publication and pull materialization both use the task root.
 */
export function resolveProjectTransferDir(
  projectRoot: string,
  _metadata: unknown,
): string {
  return resolveDirectoryInsideProject(projectRoot);
}

/**
 * Pull destinations may not exist yet on first materialization. The task root
 * is materialized and receives the whole filtered transfer tree.
 */
export function resolveProjectPullTransferDir(
  projectRoot: string,
  metadata: unknown,
): string {
  return resolveProjectTransferDir(projectRoot, metadata);
}

function resolveDirectoryInsideProject(
  projectRoot: string,
): string {
  try {
    const rootInfo = lstatSync(projectRoot);
    if (!rootInfo.isDirectory()) {
      throw new Error('project root is not a directory');
    }
  } catch (error) {
    throw new Error(
      `Project root is unavailable: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const rootReal = realpathSync(projectRoot);
  const relative = path.relative(rootReal, rootReal);
  if (relative) {
    throw new Error('Project transfer root escaped the task directory');
  }
  return rootReal;
}

export function resolveProjectShareDir(
  projectsRoot: string,
  projectId: string,
  project: { id: string; metadata?: unknown } | null | undefined,
  resolveProjectDir: (projectsRoot: string, projectId: string, metadata?: unknown) => string,
): string {
  if (!project) throw new Error(`Project ${projectId} not found`);
  return resolveProjectTransferDir(
    resolveProjectDir(projectsRoot, projectId, project.metadata),
    project.metadata,
  );
}
