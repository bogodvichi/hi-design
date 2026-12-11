import { describe, expect, it, vi } from 'vitest';

import { waitForProjectContentSync } from '../../src/collab/project-content-sync-waiter.js';

const scope = {
  workspaceId: 'workspace-1',
  resourceTeamId: 'workspace-1',
  viewerMemberId: 'viewer-1',
  ownerMemberId: 'owner-1',
};

describe('waitForProjectContentSync', () => {
  it('settles the pull tail and accepts matching sync evidence', async () => {
    const waitForInFlightContentPull = vi.fn().mockResolvedValue(undefined);
    const result = await waitForProjectContentSync('task-1', {
      waitForInFlightContentPull,
      readScope: async () => scope,
      readContentTransferState: () => ({ status: 'idle' }),
      readPublishedVersion: async () => 7,
      readMaterializedVersion: () => 7,
    });

    expect(result).toBe(true);
    expect(waitForInFlightContentPull).toHaveBeenCalledWith('task-1');
  });

  it('polls until an in-flight transfer finishes', async () => {
    let attempts = 0;
    const result = await waitForProjectContentSync('task-1', {
      readScope: async () => scope,
      readContentTransferState: () => ({ status: attempts++ < 2 ? 'downloading' : 'idle' }),
      timeoutMs: 500,
      pollIntervalMs: 1,
    });

    expect(result).toBe(true);
  });

  it('polls a materialization version mismatch until the published version arrives', async () => {
    let publishedReads = 0;
    const result = await waitForProjectContentSync('task-1', {
      readScope: async () => scope,
      readContentTransferState: () => ({ status: 'idle' }),
      readPublishedVersion: async () => {
        publishedReads += 1;
        return publishedReads === 1 ? 1 : 2;
      },
      readMaterializedVersion: () => 2,
      timeoutMs: 500,
      pollIntervalMs: 1,
    });

    expect(result).toBe(true);
    expect(publishedReads).toBe(2);
  });

  it('fails instead of capturing stale content when a pull hangs', async () => {
    const result = await waitForProjectContentSync('task-1', {
      waitForInFlightContentPull: () => new Promise<void>(() => {}),
      timeoutMs: 1,
    });

    expect(result).toBe(false);
  });

  it('fails when a version mismatch does not settle by the deadline', async () => {
    let clock = 0;
    const result = await waitForProjectContentSync('task-1', {
      readScope: async () => scope,
      readContentTransferState: () => ({ status: 'idle' }),
      readPublishedVersion: async () => 2,
      readMaterializedVersion: () => 1,
      timeoutMs: 300,
      pollIntervalMs: 100,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });

    expect(result).toBe(false);
    expect(clock).toBe(300);
  });
});
