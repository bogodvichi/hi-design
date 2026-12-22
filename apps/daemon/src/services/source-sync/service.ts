import { sourceSyncConversationId } from '@open-design/contracts';

import { sourceSyncDirective, sourceSyncPrompt } from '../../prompts/source-sync.js';
import type { SourceSyncRouteHost } from './host.js';
import type { SourceSyncRunScope } from './run-scope.js';
import { createSourceSyncScheduler, type SourceSyncJob } from './scheduler.js';

export interface SourceSyncHiddenRunInput {
  projectId: string;
  /** Hidden conversation the run lives in. */
  conversationId: string;
  /** Conversation whose agent and build state this run follows. */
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
  startHiddenRun(input: SourceSyncHiddenRunInput): Promise<void>;
  /** Copy runner source changes back into the task directory. */
  writeback(projectId: string): Promise<void>;
  scopeForRun(runId: string): SourceSyncRunScope | null;
}

export function createSourceSyncService(deps: SourceSyncServiceDeps): SourceSyncRouteHost {
  const runJob = async (job: SourceSyncJob): Promise<void | 'postpone'> => {
    const context = deps.gitContext(job.projectId);
    if (!context) throw new Error('The linked Git branch is no longer available');
    const visibleConversationId = deps.resolveVisibleConversationId(job.projectId);
    if (!visibleConversationId) throw new Error('The task has no conversation whose agent can edit source');
    // A visible build already owns the deliverable: starting a hidden run now
    // would make the user's own compile fail against a replaced build id.
    if (await deps.isBuildInFlight(job.projectId, visibleConversationId)) return 'postpone';
    let runFailed = false;
    let runError: unknown;
    try {
      await deps.startHiddenRun({
        projectId: job.projectId,
        conversationId: sourceSyncConversationId(job.projectId),
        visibleConversationId,
        jobId: job.jobId,
        prompt: sourceSyncPrompt({
          taskRoot: context.taskRoot,
          runtimeRoot: context.runtimeRoot,
          files: job.files,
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
    // Settling the scheduler is deliberately last: a change whose writeback
    // failed must stay pending and retryable.
    scheduler.afterSourceSync(job.projectId, job.jobId);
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
    afterBuildComplete: scheduler.afterBuildComplete,
    forget: scheduler.forget,
    scopeForRun: deps.scopeForRun,
  };
}
