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
    beginBuild: async () => ({ id: 'build-1' }),
    startHiddenRun: async input => {
      await service?.afterBuildComplete(input.projectId, input.jobId);
    },
    writeback: async project => {
      writebacks.push(project);
    },
    scopeForRun: () => null,
    daemonUrl: () => 'http://127.0.0.1:1',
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

  it('keeps a completed build retryable when the hidden run fails afterwards', async () => {
    let service: SourceSyncRouteHost | null = null;
    const writebacks: string[] = [];
    service = createSourceSyncService({
      gitContext: () => ({ taskRoot: 'task-root', runtimeRoot: 'runner-root' }),
      readTaskFile: async () => 'built',
      resolveVisibleConversationId: () => 'visible-conversation',
      isBuildInFlight: async () => false,
      beginBuild: async () => ({ id: 'build-1' }),
      startHiddenRun: async input => {
        await service?.afterBuildComplete(input.projectId, input.jobId);
        throw new Error('run exploded after build');
      },
      writeback: async project => {
        writebacks.push(project);
      },
      scopeForRun: () => null,
      daemonUrl: () => 'http://127.0.0.1:1',
    });

    recordEdit(service);
    await settle();

    expect(writebacks).toEqual([projectId]);
    expect(service.status(projectId)).toMatchObject({
      state: 'failed',
      lastError: 'run exploded after build',
      pendingEdits: 1,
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
