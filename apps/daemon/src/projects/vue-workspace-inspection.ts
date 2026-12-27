import type { SqliteDb } from '../db.js';
import { getProject } from '../db.js';
import { hasGitWorktreeMetadata, resolveProjectDir } from '../projects.js';
import {
  inspectProjectVueArtifacts,
  isConfirmedVueProjectMetadata,
  type InspectProjectVueArtifactsResult,
} from './vue-artifact.js';

const workspaceInspections = new Map<
  string,
  Promise<InspectProjectVueArtifactsResult | null>
>();

function withWorkspaceInspection(
  projectId: string,
  operation: () => Promise<InspectProjectVueArtifactsResult | null>,
): Promise<InspectProjectVueArtifactsResult | null> {
  const previous = workspaceInspections.get(projectId) ?? Promise.resolve(null);
  const next = previous.catch(() => null).then(operation);
  workspaceInspections.set(projectId, next);
  next.catch(() => undefined).finally(() => {
    if (workspaceInspections.get(projectId) === next) {
      workspaceInspections.delete(projectId);
    }
  });
  return next;
}

/**
 * Classify a project after a conversation. Git-backed projects overlay the
 * task directory on the read-only object cache, so this background scan never
 * creates a runner or attaches `.git` to the task directory.
 */
export async function inspectProjectVueAfterConversation(input: {
  db: SqliteDb;
  projectId: string;
  dataDir: string;
  projectsRoot: string;
  projectRoot?: string;
}): Promise<InspectProjectVueArtifactsResult | null> {
  return await withWorkspaceInspection(input.projectId, async () => {
    const project = getProject(input.db, input.projectId);
    if (!project) return null;
    // One rescan repairs older classifications polluted by a staged demo.
    // A negative verdict may predate a newly generated Vue skeleton.
    const metadata = project.metadata;
    const legacyDependencies = metadata?.runtimeDependencies?.length
      && !metadata.vueArtifactCheck?.excludesInternalDirectories;
    if (isConfirmedVueProjectMetadata(metadata) && !legacyDependencies) return null;

    const projectRoot = input.projectRoot ?? resolveProjectDir(
      input.projectsRoot,
      input.projectId,
      project.metadata,
    );
    const selection = project.metadata?.defaultGitBranch;
    const repositoryUrl = selection?.repositoryUrl?.trim() ?? '';
    const branch = selection?.branch?.trim() ?? '';

    if (hasGitWorktreeMetadata(project.metadata) && repositoryUrl && branch) {
      return await inspectProjectVueArtifacts({
        db: input.db,
        projectId: input.projectId,
        projectRoot,
        repositoryUrl,
        branch,
        dataDir: input.dataDir,
        gitBacked: true,
        force: true,
      });
    }

    return await inspectProjectVueArtifacts({
      db: input.db,
      projectId: input.projectId,
      projectRoot,
      dataDir: input.dataDir,
      gitBacked: false,
      force: true,
    });
  });
}
