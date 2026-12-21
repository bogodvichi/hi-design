import type { SqliteDb } from '../db.js';
import { getProject } from '../db.js';
import { ensureProjectGitRuntimeCheckout } from '../git-workspace.js';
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
 * Classify a project after a conversation. Git-backed projects are inspected
 * from the task's own runner so the task directory stays unattached; every
 * other project is inspected from its task directory directly.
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
    // Confirmed Vue projects never need another scan. A `not-applicable`
    // verdict may predate a freshly generated Vue skeleton, so keep checking.
    if (!project || isConfirmedVueProjectMetadata(project.metadata)) return null;

    const projectRoot = input.projectRoot ?? resolveProjectDir(
      input.projectsRoot,
      input.projectId,
      project.metadata,
    );
    const selection = project.metadata?.defaultGitBranch;
    const repositoryUrl = selection?.repositoryUrl?.trim() ?? '';
    const branch = selection?.branch?.trim() ?? '';

    if (hasGitWorktreeMetadata(project.metadata) && repositoryUrl && branch) {
      // A pending selection is still Git-backed; classifying it from the
      // runner must not activate or attach `.git` in the task directory.
      const contextRoot = await ensureProjectGitRuntimeCheckout({
        metadata: project.metadata,
        projectId: input.projectId,
        projectsRoot: input.projectsRoot,
        dataDir: input.dataDir,
      });
      if (!contextRoot) return null;
      return await inspectProjectVueArtifacts({
        db: input.db,
        projectId: input.projectId,
        projectRoot,
        contextRoot,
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
