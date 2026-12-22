import type { SourceSyncFlushResponse, SourceSyncState, SourceSyncStatus } from '@open-design/contracts';
import { computeNetDiff, type NetDiffResult } from './net-diff.js';

/** A burst of saves closes after this much quiet time. */
export const SOURCE_SYNC_QUIET_WINDOW_MS = 8_000;
/** A continuous stream of saves still starts one run after this long. */
export const SOURCE_SYNC_MAX_WAIT_MS = 45_000;
/** Build error reported to the agent when a newer manual edit invalidated its build. */
export const SOURCE_SYNC_SUPERSEDED_BUILD_ERROR = 'source-sync-superseded';

export interface SourceSyncEdit {
  /** Canonical task-relative compiled output, e.g. `preview-dist/index.html`. */
  file: string;
  /** Content on disk immediately before this write. */
  baseContent: string;
  /** Content this write produced. */
  nextContent: string;
}

export interface SourceSyncJobFile {
  file: string;
  diff: NetDiffResult;
}

export interface SourceSyncJob {
  jobId: string;
  projectId: string;
  files: SourceSyncJobFile[];
  /** Highest manual revision folded into this job. */
  revision: number;
}

export interface SourceSyncSchedulerDeps {
  /**
   * Start the hidden run and resolve once it has ended. `postpone` means the
   * run must not start yet (a visible build owns the deliverable); the change
   * goes back into the queue without being reported as a failure.
   */
  runJob: (job: SourceSyncJob) => Promise<void | 'postpone'>;
  /** Read a task-relative compiled output after a build mirrored it. */
  readTaskFile: (projectId: string, file: string) => Promise<string | null>;
  /** Prompt fragment for a visible session that takes over a pending change. */
  directive: (files: SourceSyncJobFile[]) => string;
  /** Whether this task has a linked Git branch whose source can be synced. */
  supported?: (projectId: string) => boolean;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  newId?: () => string;
}

export interface SourceSyncService {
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
  /** Start a hidden run right now, whatever the quiet window says. */
  retry(projectId: string): SourceSyncStatus;
  /**
   * Compare-and-swap gate for a hidden run's `build-complete`. Mirroring the
   * runner output tree would overwrite a newer manual edit, so a job whose
   * inputs moved must not complete.
   */
  beforeBuildComplete(projectId: string, jobId: string): 'proceed' | 'superseded';
  /** Settle tracked outputs after any build mirrored the task directory. */
  afterBuildComplete(projectId: string, jobId?: string): Promise<void>;
  /** Record why a hidden run's build failed. */
  jobFailed(projectId: string, jobId: string, error: string): void;
  /** Drop everything a deleted task left behind. */
  forget(projectId: string): void;
}

interface TrackedFile {
  baseContent: string;
  latestContent: string;
  latestRevision: number;
  /** Highest revision already handed to an agent, by a run or a flush. */
  ackedRevision: number;
}

interface RunningJob {
  jobId: string;
  revision: number;
  files: string[];
  /** A `build-complete` for this job was accepted. */
  confirmed: boolean;
  /** A `build-complete` for this job was rejected because inputs moved. */
  superseded: boolean;
}

interface HandedOffEntry {
  file: string;
  tracked: TrackedFile;
  /** Revision the entry was acked at before the flush took it. */
  ackedRevision: number;
}

interface ProjectState {
  projectId: string;
  files: Map<string, TrackedFile>;
  revision: number;
  pendingSince: number | null;
  timer: unknown;
  running: RunningJob | null;
  lastError: string | null;
  lastCompletedAt: number | null;
  lastFile: string | null;
  /** What the last flush took, until a caller takes it back or a build settles it. */
  handOff: HandedOffEntry[] | null;
}

let jobCounter = 0;

export function createSourceSyncScheduler(deps: SourceSyncSchedulerDeps): SourceSyncService {
  const now = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms));
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as NodeJS.Timeout));
  const newId = deps.newId ?? (() => `source-sync-job-${Date.now().toString(36)}-${(jobCounter += 1)}`);
  const states = new Map<string, ProjectState>();

  const stateFor = (projectId: string): ProjectState => {
    let state = states.get(projectId);
    if (!state) {
      state = {
        projectId,
        files: new Map(),
        revision: 0,
        pendingSince: null,
        timer: null,
        running: null,
        lastError: null,
        lastCompletedAt: null,
        lastFile: null,
        handOff: null,
      };
      states.set(projectId, state);
    }
    return state;
  };

  /** Outputs whose net change nobody has taken yet. */
  const pendingEntries = (state: ProjectState): Array<{ file: string; tracked: TrackedFile }> =>
    [...state.files.entries()]
      .filter(([, tracked]) => tracked.baseContent !== tracked.latestContent
        && tracked.latestRevision > tracked.ackedRevision)
      .map(([file, tracked]) => ({ file, tracked }));

  const stopTimer = (state: ProjectState): void => {
    if (state.timer !== null) clearTimer(state.timer);
    state.timer = null;
  };

  const pruneSettled = (state: ProjectState): void => {
    for (const [file, tracked] of state.files) {
      if (tracked.baseContent === tracked.latestContent) state.files.delete(file);
    }
  };

  const arm = (state: ProjectState): void => {
    if (state.running) return;
    const started = state.pendingSince ?? now();
    state.pendingSince = started;
    const deadline = Math.min(now() + SOURCE_SYNC_QUIET_WINDOW_MS, started + SOURCE_SYNC_MAX_WAIT_MS);
    stopTimer(state);
    state.timer = setTimer(() => {
      state.timer = null;
      void startJob(state);
    }, Math.max(0, deadline - now()));
  };

  const statusOf = (projectId: string): SourceSyncStatus => {
    const supported = deps.supported ? deps.supported(projectId) : true;
    const state = states.get(projectId);
    if (!state) {
      return { supported, state: 'idle', file: null, pendingEdits: 0, lastError: null, lastCompletedAt: null };
    }
    const pending = pendingEntries(state);
    const name: SourceSyncState = state.running
      ? 'running'
      : pending.length > 0
        ? (state.lastError ? 'failed' : 'pending')
        : 'idle';
    return {
      supported,
      state: name,
      file: state.running?.files[0] ?? pending[0]?.file ?? state.lastFile,
      pendingEdits: pending.length,
      lastError: state.lastError,
      lastCompletedAt: state.lastCompletedAt,
    };
  };

  const startJob = async (state: ProjectState): Promise<void> => {
    if (state.running) return;
    stopTimer(state);
    const entries = pendingEntries(state);
    const files = entries
      .map(({ file, tracked }) => ({ file, diff: computeNetDiff(tracked.baseContent, tracked.latestContent) }))
      .filter(entry => entry.diff.changed);
    if (files.length === 0) {
      state.pendingSince = null;
      pruneSettled(state);
      return;
    }
    const revision = Math.max(...entries.map(entry => entry.tracked.latestRevision));
    const acked = entries.map(({ tracked }) => tracked.ackedRevision);
    for (const { tracked } of entries) tracked.ackedRevision = tracked.latestRevision;
    const job: SourceSyncJob = { jobId: newId(), projectId: state.projectId, revision, files };
    state.running = {
      jobId: job.jobId,
      revision,
      files: files.map(entry => entry.file),
      confirmed: false,
      superseded: false,
    };
    state.pendingSince = null;
    state.lastError = null;
    let succeeded = false;
    let requeue = false;
    try {
      const outcome = await deps.runJob(job);
      if (state.running?.jobId !== job.jobId) return;
      if (outcome === 'postpone' || state.running.superseded) {
        // The run did nothing wrong: a newer manual edit landed mid-build and
        // the whole net change has to go through a fresh run.
        requeue = true;
      } else if (!state.running.confirmed) {
        throw new Error('Source sync finished without rebuilding the deliverable');
      } else {
        succeeded = true;
        state.lastCompletedAt = now();
      }
    } catch (error) {
      state.lastError ??= error instanceof Error ? error.message : String(error);
    } finally {
      if (state.running?.jobId === job.jobId) state.running = null;
      if (!succeeded) {
        // Hand the change back so the net change stays visible and retryable.
        entries.forEach(({ tracked }, index) => {
          tracked.ackedRevision = Math.min(tracked.ackedRevision, acked[index]!);
        });
      }
      pruneSettled(state);
      // Only a settled run re-arms itself: retrying a real failure on its own
      // would spend agent runs on a problem the user has to look at.
      if ((succeeded || requeue) && pendingEntries(state).length > 0) {
        state.pendingSince ??= now();
        arm(state);
      }
    }
  };

  return {
    recordEdit(projectId, edit) {
      if (deps.supported && !deps.supported(projectId)) return;
      const state = stateFor(projectId);
      state.revision += 1;
      const revision = state.revision;
      const existing = state.files.get(edit.file);
      if (existing) {
        existing.latestContent = edit.nextContent;
        existing.latestRevision = revision;
      } else {
        state.files.set(edit.file, {
          baseContent: edit.baseContent,
          latestContent: edit.nextContent,
          latestRevision: revision,
          ackedRevision: 0,
        });
      }
      state.lastFile = edit.file;
      state.pendingSince ??= now();
      arm(state);
    },
    status: statusOf,
    async flush(projectId) {
      const state = states.get(projectId);
      const empty = (): SourceSyncFlushResponse => ({
        status: statusOf(projectId),
        flushed: false,
        directive: '',
        diff: '',
        file: null,
      });
      if (deps.supported && !deps.supported(projectId)) return empty();
      if (!state || state.running) return empty();
      const entries = pendingEntries(state);
      const files = entries
        .map(({ file, tracked }) => ({ file, diff: computeNetDiff(tracked.baseContent, tracked.latestContent) }))
        .filter(entry => entry.diff.changed);
      if (files.length === 0) return empty();
      stopTimer(state);
      state.pendingSince = null;
      // Remember what the caller now owns: a caller that cannot send it has to
      // be able to hand it back, otherwise the next compile drops the edit
      // nobody took.
      const handedOff = new Set(files.map(entry => entry.file));
      state.handOff = entries
        .filter(({ file }) => handedOff.has(file))
        .map(({ file, tracked }) => ({ file, tracked, ackedRevision: tracked.ackedRevision }));
      for (const { tracked } of entries) tracked.ackedRevision = tracked.latestRevision;
      return {
        status: statusOf(projectId),
        flushed: true,
        directive: deps.directive(files),
        diff: files.map(entry => `### ${entry.file}\n${entry.diff.diff}`).join('\n\n'),
        file: files[0]!.file,
      };
    },
    release(projectId) {
      if (deps.supported && !deps.supported(projectId)) return statusOf(projectId);
      const state = states.get(projectId);
      const handOff = state?.handOff ?? null;
      if (state) state.handOff = null;
      if (!state || !handOff) return statusOf(projectId);
      for (const { file, tracked, ackedRevision } of handOff) {
        // A build that already mirrored the deliverable settled the entry, and
        // a newer run owns whatever it rebuilt; only a hand-off nobody took
        // goes back into the queue.
        if (state.files.get(file) !== tracked) continue;
        tracked.ackedRevision = Math.min(tracked.ackedRevision, ackedRevision);
      }
      // A run that is already going re-arms whatever is still pending once it
      // settles, so the hand-off survives it instead of being dropped.
      if (pendingEntries(state).length > 0) {
        state.pendingSince ??= now();
        arm(state);
      }
      return statusOf(projectId);
    },
    retry(projectId) {
      if (deps.supported && !deps.supported(projectId)) return statusOf(projectId);
      const state = stateFor(projectId);
      state.lastError = null;
      if (!state.running) void startJob(state);
      return statusOf(projectId);
    },
    beforeBuildComplete(projectId, jobId) {
      const state = states.get(projectId);
      const job = state?.running;
      if (!state || !job || job.jobId !== jobId) return 'proceed';
      const superseded = job.files.some(file => {
        const tracked = state.files.get(file);
        return tracked ? tracked.latestRevision > job.revision : false;
      });
      if (superseded) job.superseded = true;
      return superseded ? 'superseded' : 'proceed';
    },
    async afterBuildComplete(projectId, jobId) {
      const state = states.get(projectId);
      if (!state) return;
      if (jobId && state.running?.jobId === jobId) state.running.confirmed = true;
      let stillPending = false;
      for (const [file, tracked] of [...state.files]) {
        const disk = await deps.readTaskFile(projectId, file);
        if (disk === null) continue;
        // Edits that arrived after the hand-off stay pending on top of the new
        // build; everything already handed off is settled by the rebuild.
        if (tracked.latestRevision > tracked.ackedRevision) tracked.baseContent = disk;
        else tracked.baseContent = tracked.latestContent = disk;
        if (tracked.baseContent !== tracked.latestContent) stillPending = true;
      }
      pruneSettled(state);
      if (stillPending && !state.running) arm(state);
    },
    jobFailed(projectId, jobId, error) {
      const state = states.get(projectId);
      if (!state || state.running?.jobId !== jobId) return;
      state.lastError = error.slice(0, 4096);
    },
    forget(projectId) {
      const state = states.get(projectId);
      if (!state) return;
      stopTimer(state);
      states.delete(projectId);
    },
  };
}
