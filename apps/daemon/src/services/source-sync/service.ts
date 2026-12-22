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
  const activeHiddenJobs = new Map<string, string>();
  const deferredBuildCompletions = new Set<string>();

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
    let runFailed = false;
    let runError: unknown;
    activeHiddenJobs.set(job.projectId, job.jobId);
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
    } catch (error) {
      runFailed = true;
      runError = error;
    }
    // The agent edited source in the runner; the task directory is the record
    // of what this task changed, so it has to see those edits even when the
    // hidden run itself failed. Neither failure may hide the other.
    let writebackFailed = false;
    let writebackError: unknown;
    try {
      await deps.writeback(job.projectId);
    } catch (error) {
      writebackFailed = true;
      writebackError = error;
    }
    try {
      if (runFailed && writebackFailed) {
        const runMessage = runError instanceof Error ? runError.message : String(runError);
        const writebackMessage = writebackError instanceof Error
          ? writebackError.message
          : String(writebackError);
        throw new AggregateError(
          [runError, writebackError],
          `Source sync run failed: ${runMessage}; runner writeback failed: ${writebackMessage}`,
        );
      }
      if (runFailed) throw runError;
      if (writebackFailed) throw writebackError;
      // Settling the scheduler is deliberately last: a build that completed
      // before a failed writeback must stay pending and retryable.
      if (deferredBuildCompletions.has(job.projectId)) {
        await scheduler.afterBuildComplete(job.projectId, job.jobId);
      }
    } finally {
      if (activeHiddenJobs.get(job.projectId) === job.jobId) {
        activeHiddenJobs.delete(job.projectId);
      }
      deferredBuildCompletions.delete(job.projectId);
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
    async afterBuildComplete(projectId, jobId) {
      if (jobId && activeHiddenJobs.get(projectId) === jobId) {
        // The hidden run still has to write its runner edits back. Settling
        // now would prune the retryable change before that write succeeds.
        deferredBuildCompletions.add(projectId);
        return;
      }
      await scheduler.afterBuildComplete(projectId, jobId);
    },
    jobFailed: scheduler.jobFailed,
    forget: scheduler.forget,
    scopeForRun: deps.scopeForRun,
  };
}
