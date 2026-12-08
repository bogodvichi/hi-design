import { getProject, type SqliteDb } from '../db.js';
import { prepareProjectGitWorktree } from '../git-workspace.js';
import { ensureProject, usesProjectGitWorktree } from '../projects.js';
import {
  isVueArtifactCheckComplete,
  inspectProjectVueArtifacts,
  isConfirmedVueProjectMetadata,
} from '../projects/vue-artifact.js';

export interface VuePublicationClassificationInput {
  db: SqliteDb;
  projectId: string;
  projectsRoot: string;
  dataDir: string;
}

export interface VuePublicationClassification {
  metadata: unknown;
  confirmed: boolean;
}

/**
 * Publication gate: a task directory may only be pushed to HDW after its Vue
 * classification is known. Confirmed projects skip the scan. Every other
 * project is re-inspected because an earlier `not-applicable` verdict can
 * predate a freshly generated Vue skeleton. An inconclusive scan blocks the
 * publication instead of falling back to the unfiltered task directory.
 */
export async function ensureProjectVueClassificationBeforePublication(
  input: VuePublicationClassificationInput,
): Promise<VuePublicationClassification> {
  const project = getProject(input.db, input.projectId);
  if (!project) throw new Error(`Project ${input.projectId} not found`);
  if (isConfirmedVueProjectMetadata(project.metadata)) {
    return { metadata: project.metadata, confirmed: true };
  }

  const projectRoot = await ensureProject(
    input.projectsRoot,
    input.projectId,
    project.metadata,
  );
  const gitBacked = usesProjectGitWorktree(project.metadata);
  let contextRoot: string | undefined;
  if (gitBacked) {
    try {
      const preparedGitWorktree = await prepareProjectGitWorktree({
        metadata: project.metadata,
        projectId: input.projectId,
        projectsRoot: input.projectsRoot,
        dataDir: input.dataDir,
        preferLocalReference: true,
      });
      contextRoot = preparedGitWorktree?.contextCheckoutPath;
    } catch (error) {
      console.warn(
        `[od] Vue publication classification continues without the Git context checkout (${input.projectId}):`,
        error,
      );
    }
  }

  const defaultGitBranch = project.metadata?.defaultGitBranch;
  const inspected = await inspectProjectVueArtifacts({
    db: input.db,
    projectId: input.projectId,
    projectRoot,
    ...(contextRoot ? { contextRoot } : {}),
    ...(defaultGitBranch?.repositoryUrl && defaultGitBranch?.branch
      ? {
          repositoryUrl: defaultGitBranch.repositoryUrl,
          branch: defaultGitBranch.branch,
          dataDir: input.dataDir,
        }
      : {}),
    // The task directory is the publication root, so scan it even when the
    // shared Git context checkout is unavailable.
    gitBacked: false,
    force: true,
  });
  const metadata = inspected.project.metadata;
  if (!isVueArtifactCheckComplete(metadata)) {
    throw new Error(
      `Project ${input.projectId} Vue classification is incomplete; `
      + 'retry publication after the project scan finishes',
    );
  }
  return {
    metadata,
    confirmed: isConfirmedVueProjectMetadata(metadata),
  };
}
