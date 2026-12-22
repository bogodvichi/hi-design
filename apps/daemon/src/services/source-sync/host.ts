import type { SourceSyncFlushResponse, SourceSyncStatus } from '@open-design/contracts';
import type { SourceSyncEdit } from './scheduler.js';
import type { SourceSyncRunScope } from './run-scope.js';

/**
 * The surface routes and the CLI may use. Everything behind it lives in the
 * daemon; a route never talks to the scheduler directly.
 */
export interface SourceSyncRouteHost {
  /** Whether this task links a Git branch whose source can be synced. */
  supported(projectId: string): boolean;
  /** Record one manual save of a compiled output. */
  recordEdit(projectId: string, edit: SourceSyncEdit): void;
  status(projectId: string): SourceSyncStatus;
  /** Hand the pending net change to the caller instead of a hidden run. */
  flush(projectId: string): Promise<SourceSyncFlushResponse>;
  /**
   * Take back the change the last `flush` handed to a caller that could not
   * send it, so a hidden run picks it up again.
   */
  release(projectId: string): SourceSyncStatus;
  retry(projectId: string): SourceSyncStatus;
  /**
   * Compare-and-swap gate for a hidden run's `build-complete`: mirroring the
   * runner output tree would overwrite a newer manual edit.
   */
  beforeBuildComplete(projectId: string, jobId: string): 'proceed' | 'superseded';
  /** Settle tracked outputs after any build mirrored the task directory. */
  afterBuildComplete(projectId: string, jobId?: string): Promise<void>;
  /** Record why a hidden run's build failed. */
  jobFailed(projectId: string, jobId: string, error: string): void;
  /** Drop everything a deleted task left behind. */
  forget(projectId: string): void;
  /** Private identity of a hidden run, or null for every other run. */
  scopeForRun(runId: string): SourceSyncRunScope | null;
}
