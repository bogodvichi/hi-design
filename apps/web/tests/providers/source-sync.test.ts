import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  requestSourceSyncFlush,
  requestSourceSyncRelease,
  requestSourceSyncRetry,
  requestSourceSyncStatus,
} from '../../src/providers/source-sync';

const status = {
  supported: true,
  state: 'pending',
  file: 'preview-dist/index.html',
  pendingEdits: 1,
  awaitingCompile: false,
  lastError: null,
  lastCompletedAt: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(payload: unknown, init?: ResponseInit) {
  const request = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify(payload), init));
  vi.stubGlobal('fetch', request);
  return request;
}

describe('source sync requests', () => {
  it('reads the status of a task', async () => {
    const request = stubFetch({ status });

    await expect(requestSourceSyncStatus('task-1')).resolves.toEqual({ status });
    expect(request).toHaveBeenCalledExactlyOnceWith(
      '/api/projects/task-1/source-sync',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('flushes, releases and retries through their own endpoints', async () => {
    const request = stubFetch({ status, flushed: true, directive: 'sync', diff: '+b', file: 'preview-dist/index.html' });

    await expect(requestSourceSyncFlush('task-1')).resolves.toMatchObject({ flushed: true, directive: 'sync' });
    await requestSourceSyncRelease('task-1');
    await requestSourceSyncRetry('task-1');

    expect(request.mock.calls.map(call => call[0])).toEqual([
      '/api/projects/task-1/source-sync/flush',
      '/api/projects/task-1/source-sync/release',
      '/api/projects/task-1/source-sync/retry',
    ]);
    expect(request.mock.calls.every(call => (call[1] as RequestInit).method === 'POST')).toBe(true);
  });

  it('surfaces the daemon error message', async () => {
    stubFetch({ error: { code: 'SOURCE_SYNC_UNAVAILABLE', message: 'Source sync is not available' } }, { status: 404 });

    await expect(requestSourceSyncStatus('task-1')).rejects.toThrow('Source sync is not available');
  });
});
