import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { hasGitWorktreeMetadata } from '../projects.js';
import {
  copyVueArtifactMetadata,
  isConfirmedVueProjectMetadata,
  isVueArtifactCheckComplete,
} from '../projects/vue-artifact.js';

function metadataRecord(metadata: unknown): Record<string, unknown> | null {
  return typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata)
    ? metadata as Record<string, unknown>
    : null;
}

function inspectionStatus(metadata: unknown): unknown {
  const source = metadataRecord(metadata);
  const check = metadataRecord(source?.vueArtifactCheck)
    ?? metadataRecord(source?.vueArtifactDirCheck);
  return check?.status;
}

/**
 * A Git-backed task is a managed worktree whose artifact shape can depend on
 * repository context. Plain task directories own their output directly and do
 * not require a Vue classification before transfer.
 */
export function isVueArtifactInspectionRequired(metadata: unknown): boolean {
  return hasGitWorktreeMetadata(metadata);
}

/**
 * Resolve the transfer root. A completed Vue classification still keeps the
 * task root as the pull destination; adapters select whitelist subtrees. This
 * function is the fail-closed gate for any transfer made before classification.
 */
export function resolveProjectTransferDir(
  projectRoot: string,
  metadata: unknown,
): string {
  if (!isVueArtifactInspectionRequired(metadata)) {
    return resolveDirectoryInsideProject(projectRoot);
  }
  if (!metadataRecord(metadata)) {
    throw new Error('Vue project inspection metadata is missing; refusing to transfer the project root');
  }
  if (!isVueArtifactCheckComplete(metadata)) {
    const status = inspectionStatus(metadata);
    throw new Error(
      status === 'pending' || status === 'unresolved'
        ? `Vue project inspection is ${String(status)}; refusing to transfer the project root`
        : 'Vue project inspection metadata is inconsistent; refusing to transfer the project root',
    );
  }
  return resolveDirectoryInsideProject(projectRoot);
}

/**
 * Pull destinations may not exist yet on first materialization. The task root
 * is materialized; whitelist selection happens from the transfer manifest.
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

export function isProjectTransferMetadataCanonical(metadata: unknown): boolean {
  if (!isVueArtifactCheckComplete(metadata)) return false;
  const canonical = copyVueArtifactMetadata(metadata);
  return JSON.stringify(canonical) === JSON.stringify(metadata);
}

export { isConfirmedVueProjectMetadata };
