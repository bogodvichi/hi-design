import type { Project } from '@open-design/contracts';

import type { SqliteDb } from '../db.js';
import { getProject } from '../db.js';
import { getSharedProjectGitContextCheckout } from '../git-workspace.js';
import { hasGitWorktreeMetadata, resolveProjectDir } from '../projects.js';
import {
  completeVueArtifactDetectionFromMetadata,
  inspectProjectVueArtifacts,
  type InspectProjectVueArtifactsResult,
} from './vue-artifact.js';

const sharedContextInspections = new Map<
  string,
  Promise<InspectProjectVueArtifactsResult | null>
>();

function withSharedContextInspection(
  projectId: string,
  operation: () => Promise<InspectProjectVueArtifactsResult | null>,
): Promise<InspectProjectVueArtifactsResult | null> {
  const previous = sharedContextInspections.get(projectId) ?? Promise.resolve(null);
  const next = previous.catch(() => null).then(operation);
  sharedContextInspections.set(projectId, next);
  next.catch(() => undefined).finally(() => {
    if (sharedContextInspections.get(projectId) === next) {
      sharedContextInspections.delete(projectId);
    }
  });
  return next;
}

/**
 * Classify a Git-backed project from the shared branch checkout. This creates
 * daemon-owned Git caches only; the task directory itself stays unattached.
 */
export async function inspectProjectVueFromSharedContext(input: {
  db: SqliteDb;
  projectId: string;
  dataDir: string;
  projectsRoot: string;
  projectRoot?: string;
}): Promise<InspectProjectVueArtifactsResult | null> {
  return await withSharedContextInspection(input.projectId, async () => {
    const project = getProject(input.db, input.projectId);
    // A pending selection is still Git-backed; classifying it from the shared
    // context must not activate or attach `.git` in the task directory.
    if (!project || !hasGitWorktreeMetadata(project.metadata)) return null;
    if (completeVueArtifactDetectionFromMetadata(project.metadata)) return null;

    const selection = project.metadata?.defaultGitBranch;
    const repositoryUrl = selection?.repositoryUrl?.trim() ?? '';
    const branch = selection?.branch?.trim() ?? '';
    if (!repositoryUrl || !branch) return null;

    const contextRoot = await getSharedProjectGitContextCheckout({
      repositoryUrl,
      branch,
      dataDir: input.dataDir,
      preferLocalReference: true,
    });
    return await inspectProjectVueArtifacts({
      db: input.db,
      projectId: input.projectId,
      projectRoot: input.projectRoot ?? resolveProjectDir(
        input.projectsRoot,
        input.projectId,
        project.metadata,
      ),
      contextRoot,
      repositoryUrl,
      branch,
      dataDir: input.dataDir,
      gitBacked: true,
    });
  });
}
