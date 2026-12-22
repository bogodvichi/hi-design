import { describe, expect, it } from 'vitest';

import {
  createSourceSyncService,
  type SourceSyncServiceDeps,
} from '../../../src/services/source-sync/service.js';
import type { SourceSyncRouteHost } from '../../../src/services/source-sync/host.js';

const projectId = 'task';
const file = 'preview-dist/index.html';

async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await new Promise<void>(resolve => { setImmediate(resolve); });
  }
}

interface Harness {
  service: SourceSyncRouteHost;
  writebacks: string[];
}

function createHarness(overrides: Partial<SourceSyncServiceDeps> = {}): Harness {
  const writebacks: string[] = [];
  let service: SourceSyncRouteHost | null = null;
  const deps: SourceSyncServiceDeps = {
    gitContext: () => ({ taskRoot: 'task-root', runtimeRoot: 'runner-root' }),
    readTaskFile: async () => 'built',
    resolveVisibleConversationId: () => 'visible-conversation',
    isBuildInFlight: async () => false,
    startHiddenRun: async () => {},
    writeback: async project => {
      writebacks.push(project);
    },
    scopeForRun: () => null,
    ...overrides,
  };
  service = createSourceSyncService(deps);
  return { service, writebacks };
}

function recordEdit(service: SourceSyncRouteHost): void {
  service.recordEdit(projectId, { file, baseContent: 'before', nextContent: 'after' });
  service.retry(projectId);
}

describe('source sync service writeback', () => {
  it('writes runner changes back after a successful hidden run', async () => {
    const harness = createHarness();

    recordEdit(harness.service);
    await settle();

    expect(harness.writebacks).toEqual([projectId]);
    expect(harness.service.status(projectId)).toMatchObject({
      state: 'idle',
      lastError: null,
      pendingEdits: 0,
      awaitingCompile: true,
    });
  });

  it('fails the retryable job when runner writeback fails', async () => {
    const harness = createHarness({
      writeback: async project => {
        harness.writebacks.push(project);
        throw new Error('writeback exploded');
      },
    });

    recordEdit(harness.service);
    await settle();

    expect(harness.writebacks).toEqual([projectId]);
    expect(harness.service.status(projectId)).toMatchObject({
      state: 'failed',
      lastError: 'writeback exploded',
      pendingEdits: 1,
    });
  });

  it('still writes back after a failed hidden run', async () => {
    const harness = createHarness({
      startHiddenRun: async () => {
        throw new Error('run exploded');
      },
    });

    recordEdit(harness.service);
    await settle();

    expect(harness.writebacks).toEqual([projectId]);
    expect(harness.service.status(projectId)).toMatchObject({
      state: 'failed',
      lastError: 'run exploded',
      pendingEdits: 1,
    });
  });

  it('postpones the run while a visible build owns the deliverable', async () => {
    const runs: string[] = [];
    const harness = createHarness({
      isBuildInFlight: async () => true,
      startHiddenRun: async input => {
        runs.push(input.jobId);
      },
    });

    recordEdit(harness.service);
    await settle();

    expect(runs).toEqual([]);
    expect(harness.writebacks).toEqual([]);
    expect(harness.service.status(projectId)).toMatchObject({
      state: 'pending',
      lastError: null,
      pendingEdits: 1,
      awaitingCompile: false,
    });
  });

  it('settles a visible build immediately', async () => {
    const harness = createHarness();
    harness.service.recordEdit(projectId, { file, baseContent: 'before', nextContent: 'after' });
    expect((await harness.service.flush(projectId)).flushed).toBe(true);

    await harness.service.afterBuildComplete(projectId);

    expect(harness.service.status(projectId)).toMatchObject({
      state: 'idle',
      lastError: null,
      pendingEdits: 0,
      awaitingCompile: false,
    });
    expect(harness.writebacks).toEqual([]);
  });

  it('keeps both errors when the hidden run and writeback fail', async () => {
    const harness = createHarness({
      startHiddenRun: async () => {
        throw new Error('run exploded');
      },
      writeback: async project => {
        harness.writebacks.push(project);
        throw new Error('writeback exploded');
      },
    });

    recordEdit(harness.service);
    await settle();

    expect(harness.writebacks).toEqual([projectId]);
    const status = harness.service.status(projectId);
    expect(status.state).toBe('failed');
    expect(status.pendingEdits).toBe(1);
    expect(status.lastError).toContain('run exploded');
    expect(status.lastError).toContain('writeback exploded');
  });
});
