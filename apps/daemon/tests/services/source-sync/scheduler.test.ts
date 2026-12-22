import { describe, expect, it } from 'vitest';

import {
  SOURCE_SYNC_MAX_WAIT_MS,
  SOURCE_SYNC_QUIET_WINDOW_MS,
  createSourceSyncScheduler,
  type SourceSyncJob,
  type SourceSyncSchedulerDeps,
  type SourceSyncService,
} from '../../../src/services/source-sync/scheduler.js';

interface Timer {
  at: number;
  callback: () => void;
}

interface Harness {
  jobs: SourceSyncJob[];
  disk: Map<string, string>;
  supported: { value: boolean };
  service: SourceSyncService;
  /** Behaviour of the hidden run; the default folds the change into source. */
  onRun: (job: SourceSyncJob) => Promise<void | 'postpone'>;
  /** Advance the injected clock and fire every timer that came due. */
  advance: (ms: number) => Promise<void>;
  /** Let in-flight work settle without moving the clock. */
  settle: () => Promise<void>;
}

function createHarness(overrides: Partial<SourceSyncSchedulerDeps> = {}): Harness {
  let clock = 0;
  let handle = 0;
  const timers = new Map<number, Timer>();
  const jobs: SourceSyncJob[] = [];
  const disk = new Map<string, string>();
  const supported = { value: true };

  const settle = async (): Promise<void> => {
    for (let round = 0; round < 5; round += 1) {
      await new Promise<void>(resolve => { setImmediate(resolve); });
    }
  };

  const harness = {
    jobs,
    disk,
    supported,
    service: null as unknown as SourceSyncService,
    onRun: async (job: SourceSyncJob) => {
      jobs.push(job);
      // Source sync never compiles: a successful run only settles the change
      // it folded into source.
      harness.service.afterSourceSync(job.projectId, job.jobId);
    },
    settle,
    advance: async (ms: number) => {
      const target = clock + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= target)
          .sort((left, right) => left[1].at - right[1].at)[0];
        if (!due) break;
        const [id, timer] = due;
        timers.delete(id);
        clock = Math.max(clock, timer.at);
        timer.callback();
        await settle();
      }
      clock = target;
      await settle();
    },
  } satisfies Harness;

  harness.service = createSourceSyncScheduler({
    runJob: job => harness.onRun(job),
    readTaskFile: async (_projectId, file) => disk.get(file) ?? null,
    directive: files => `directive:${files.map(entry => entry.file).join(',')}`,
    supported: () => supported.value,
    now: () => clock,
    setTimer: (callback, ms) => {
      handle += 1;
      timers.set(handle, { at: clock + ms, callback });
      return handle;
    },
    clearTimer: value => {
      timers.delete(value as number);
    },
    newId: () => `job-${jobs.length + 1}`,
    ...overrides,
  });

  return harness;
}

const file = 'preview-dist/index.html';

describe('source sync scheduler', () => {
  it('folds a burst of saves into one run after the quiet window', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS - 1);
    harness.service.recordEdit('task', { file, baseContent: 'b', nextContent: 'c' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS - 1);
    expect(harness.jobs).toHaveLength(0);
    expect(harness.service.status('task').state).toBe('pending');

    await harness.advance(1);
    expect(harness.jobs).toHaveLength(1);
    // Only the net change reaches the agent: the intermediate save is invisible.
    expect(harness.jobs[0]!.files[0]!.diff.diff).toContain('-a');
    expect(harness.jobs[0]!.files[0]!.diff.diff).toContain('+c');
    expect(harness.jobs[0]!.files[0]!.diff.diff).not.toContain('+b');
  });

  it('starts one run after the maximum wait while saves keep arriving', async () => {
    const harness = createHarness();
    // Five quiet windows stay just inside the 45s ceiling.
    for (let index = 0; index < 5; index += 1) {
      harness.service.recordEdit('task', { file, baseContent: `v${index}`, nextContent: `v${index + 1}` });
      await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS - 1);
      expect(harness.jobs).toHaveLength(0);
    }
    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(1);
  });

  it('never starts a run for an edit that reverts to the original content', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    harness.service.recordEdit('task', { file, baseContent: 'b', nextContent: 'a' });
    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(0);
    expect(harness.service.status('task')).toMatchObject({ state: 'idle', pendingEdits: 0 });
  });

  it('keeps one run at a time and re-arms the edits that arrived during it', async () => {
    const harness = createHarness();
    let release = (): void => {};
    const started = new Promise<void>(resolve => { release = resolve; });
    harness.onRun = async job => {
      harness.jobs.push(job);
      await started;
      harness.service.afterSourceSync('task', job.jobId);
    };

    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(1);
    expect(harness.service.status('task').state).toBe('running');

    harness.service.recordEdit('task', { file, baseContent: 'b', nextContent: 'c' });
    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(1);

    release();
    await harness.settle();
    expect(harness.service.status('task')).toMatchObject({ state: 'pending', pendingEdits: 1 });

    harness.onRun = async job => {
      harness.jobs.push(job);
      harness.service.afterSourceSync('task', job.jobId);
    };
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(2);
    // The second run carries the whole net change, including the edit the
    // first run never saw.
    expect(harness.jobs[1]!.files[0]!.diff.diff).toContain('+c');
    expect(harness.service.status('task')).toMatchObject({
      state: 'idle',
      pendingEdits: 0,
      awaitingCompile: true,
    });
  });

  it('re-queues the change without failing when a visible build owns the deliverable', async () => {
    const harness = createHarness();
    harness.onRun = async job => {
      harness.jobs.push(job);
      return 'postpone';
    };

    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(1);
    expect(harness.service.status('task')).toMatchObject({
      state: 'pending',
      lastError: null,
      pendingEdits: 1,
    });

    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(2);
  });

  it('keeps the change retryable when a run fails', async () => {
    const harness = createHarness();
    harness.onRun = async job => {
      harness.jobs.push(job);
      throw new Error('runner exploded');
    };
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.service.status('task')).toMatchObject({ state: 'failed', lastError: 'runner exploded' });

    // A failure must not silently spend another run on its own.
    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(1);

    harness.onRun = async job => {
      harness.jobs.push(job);
      harness.service.afterSourceSync('task', job.jobId);
    };
    expect(harness.service.retry('task')).toMatchObject({ state: 'running', lastError: null });
    await harness.settle();
    expect(harness.jobs).toHaveLength(2);
    expect(harness.service.status('task')).toMatchObject({ state: 'idle', awaitingCompile: true });
  });

  it('settles a run that never rebuilt the deliverable and only reports the compile', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(1);
    expect(harness.service.status('task')).toMatchObject({
      state: 'idle',
      pendingEdits: 0,
      awaitingCompile: true,
      lastError: null,
    });
    // Nothing rebuilt the deliverable on its own.
    expect(harness.disk.size).toBe(0);
  });

  it('hands a pending change to a visible session instead of a hidden run', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    const flushed = await harness.service.flush('task');
    expect(flushed).toMatchObject({ flushed: true, file, directive: `directive:${file}` });
    expect(flushed.diff).toContain('+b');

    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(0);
    expect(harness.service.status('task')).toMatchObject({
      state: 'idle',
      pendingEdits: 0,
      awaitingCompile: true,
    });
  });

  it('refuses to flush while a hidden run owns the change', async () => {
    const harness = createHarness();
    let release = (): void => {};
    const started = new Promise<void>(resolve => { release = resolve; });
    harness.onRun = async job => { harness.jobs.push(job); await started; };
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);

    expect((await harness.service.flush('task')).flushed).toBe(false);
    release();
    await harness.settle();
  });

  it('settles a flushed change once a visible build mirrors the output', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.service.flush('task');
    harness.disk.set(file, 'built');
    await harness.service.afterBuildComplete('task');
    expect(harness.service.status('task')).toMatchObject({
      state: 'idle',
      pendingEdits: 0,
      awaitingCompile: false,
    });
  });

  it('clears the compile hint once a registered build mirrors the output', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.service.status('task').awaitingCompile).toBe(true);

    harness.disk.set(file, 'built');
    await harness.service.afterBuildComplete('task');
    expect(harness.service.status('task')).toMatchObject({
      state: 'idle',
      pendingEdits: 0,
      awaitingCompile: false,
    });
  });

  it('gives a flushed change back to a hidden run when the caller cannot send it', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    expect((await harness.service.flush('task')).flushed).toBe(true);
    expect(harness.service.status('task')).toMatchObject({
      state: 'idle',
      pendingEdits: 0,
      awaitingCompile: true,
    });

    expect(harness.service.release('task')).toMatchObject({
      state: 'pending',
      pendingEdits: 1,
      awaitingCompile: false,
    });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(1);
    expect(harness.jobs[0]!.files[0]!.diff.diff).toContain('+b');
    expect(harness.service.status('task')).toMatchObject({
      state: 'idle',
      pendingEdits: 0,
      awaitingCompile: true,
    });
  });

  it('keeps a hand-off that is still outstanding while another run is going', async () => {
    const harness = createHarness();
    let release = (): void => {};
    const started = new Promise<void>(resolve => { release = resolve; });
    harness.onRun = async job => {
      harness.jobs.push(job);
      await started;
      harness.service.afterSourceSync('task', job.jobId);
    };

    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.service.flush('task');
    // A newer edit starts a run of its own while the flushed change is unsent.
    harness.service.recordEdit('task', { file, baseContent: 'b', nextContent: 'c' });
    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(1);

    expect(harness.service.release('task')).toMatchObject({ state: 'running', pendingEdits: 1 });
    release();
    await harness.settle();
    expect(harness.service.status('task')).toMatchObject({ state: 'pending', pendingEdits: 1 });

    await harness.advance(SOURCE_SYNC_QUIET_WINDOW_MS);
    expect(harness.jobs).toHaveLength(2);
    expect(harness.jobs[1]!.files[0]!.diff.diff).toContain('+c');
  });

  it('does not resurrect a flushed change a build already settled', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.service.flush('task');
    harness.disk.set(file, 'built');
    await harness.service.afterBuildComplete('task');

    expect(harness.service.release('task')).toMatchObject({ state: 'idle', pendingEdits: 0 });
    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(0);
  });

  it('ignores tasks without a linked Git branch', async () => {
    const harness = createHarness();
    harness.supported.value = false;
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(0);
    expect(harness.service.status('task')).toMatchObject({ supported: false, state: 'idle' });
    expect((await harness.service.flush('task')).flushed).toBe(false);
  });

  it('drops everything a deleted task left behind', async () => {
    const harness = createHarness();
    harness.service.recordEdit('task', { file, baseContent: 'a', nextContent: 'b' });
    harness.service.forget('task');
    await harness.advance(SOURCE_SYNC_MAX_WAIT_MS);
    expect(harness.jobs).toHaveLength(0);
    expect(harness.service.status('task')).toMatchObject({ state: 'idle', pendingEdits: 0 });
  });
});
