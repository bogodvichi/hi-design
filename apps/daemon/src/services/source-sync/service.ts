import { sourceSyncConversationId } from '@open-design/contracts';

import { sourceSyncDirective, sourceSyncPrompt } from '../../prompts/source-sync.js';
import type { SourceSyncRouteHost } from './host.js';
import type { SourceSyncRunScope } from './run-scope.js';
import { createSourceSyncScheduler, type SourceSyncJob } from './scheduler.js';

export interface SourceSyncHiddenRunInput {
  projectId: string;
  /** Hidden conversation the run lives in. */
  conversationId: string;
  /** Conversation whose compile receipt and deliverable this run updates. */
  visibleConversationId: string;
  jobId: string;
  prompt: string;
}

export interface SourceSyncServiceDeps {
  /** Task root and branch runner root, or null without a linked Git branch. */
  gitContext(projectId: string): { taskRoot: string; runtimeRoot: string } | null;
  readTaskFile(projectId: string, file: string): Promise<string | null>;
  /** Conversation whose compile receipt the user is looking at. */
  resolveVisibleConversationId(projectId: string): string | null;
  /** A visible build already owns the deliverable receipt. */
  isBuildInFlight(projectId: string, conversationId: string): Promise<boolean>;
  /** Pre-create the build receipt the hidden run must complete. */
  beginBuild(projectId: string, conversationId: string): Promise<{ id: string } | null>;
  startHiddenRun(input: SourceSyncHiddenRunInput): Promise<void>;
  /** Copy runner source changes back into the task directory. */
  writeback(projectId: string): Promise<void>;
  scopeForRun(runId: string): SourceSyncRunScope | null;
  daemonUrl(): string;
  platform?: NodeJS.Platform | undefined;
}

export function createSourceSyncService(deps: SourceSyncServiceDeps): SourceSyncRouteHost {
  const runJob = async (job: SourceSyncJob): Promise<void | 'postpone'> => {
    const context = deps.gitContext(job.projectId);
    if (!context) throw new Error('The linked Git branch is no longer available');
    const visibleConversationId = deps.resolveVisibleConversationId(job.projectId);
    if (!visibleConversationId) throw new Error('The task has no conversation to register the deliverable in');
    // A visible build already owns the receipt: taking it over would make the
    // user's own compile fail with a stale build id.
    if (await deps.isBuildInFlight(job.projectId, visibleConversationId)) return 'postpone';
    const build = await deps.beginBuild(job.projectId, visibleConversationId);
    if (!build) return 'postpone';
    try {
      await deps.startHiddenRun({
        projectId: job.projectId,
        conversationId: sourceSyncConversationId(job.projectId),
        visibleConversationId,
        jobId: job.jobId,
        prompt: sourceSyncPrompt({
          taskId: job.projectId,
          conversationId: sourceSyncConversationId(job.projectId),
          taskRoot: context.taskRoot,
          runtimeRoot: context.runtimeRoot,
          daemonUrl: deps.daemonUrl(),
          buildId: build.id,
          files: job.files,
          platform: deps.platform,
        }),
      });
    } finally {
      // The agent edited source in the runner; the task directory is the
      // record of what this task changed, so it has to see those edits too.
      await deps.writeback(job.projectId).catch((error: unknown) => {
        console.warn(
          '[source-sync] runner writeback failed:',
          error instanceof Error ? error.message : error,
        );
      });
    }
  };

  const scheduler = createSourceSyncScheduler({
    supported: projectId => deps.gitContext(projectId) !== null,
    readTaskFile: deps.readTaskFile,
    directive: files => sourceSyncDirective(files),
    runJob,
  });

  return {
    supported: projectId => deps.gitContext(projectId) !== null,
    recordEdit: scheduler.recordEdit,
    status: scheduler.status,
    flush: scheduler.flush,
    release: scheduler.release,
    retry: scheduler.retry,
    beforeBuildComplete: scheduler.beforeBuildComplete,
    afterBuildComplete: scheduler.afterBuildComplete,
    jobFailed: scheduler.jobFailed,
    forget: scheduler.forget,
    scopeForRun: deps.scopeForRun,
  };
}
