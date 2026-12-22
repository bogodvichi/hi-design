// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { adoptSourceSyncStatus, useSourceSyncStatus } from '../../src/providers/source-sync-status';

const { requestSourceSyncStatusMock } = vi.hoisted(() => ({
  requestSourceSyncStatusMock: vi.fn(),
}));

vi.mock('../../src/providers/source-sync', () => ({
  requestSourceSyncStatus: requestSourceSyncStatusMock,
}));

const status = (state: 'idle' | 'pending' | 'running' | 'failed') => ({
  supported: true,
  state,
  file: 'preview-dist/index.html',
  pendingEdits: state === 'idle' ? 0 : 1,
  awaitingCompile: false,
  lastError: null,
  lastCompletedAt: null,
});

beforeEach(() => {
  requestSourceSyncStatusMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('useSourceSyncStatus', () => {
  it('polls while a task is open and stops once the last subscriber leaves', async () => {
    requestSourceSyncStatusMock.mockResolvedValue({ status: status('pending') });
    const { result, unmount } = renderHook(() => useSourceSyncStatus({
      projectId: 'task-polling',
      active: true,
      interval: () => 20,
    }));

    await waitFor(() => expect(result.current.status?.state).toBe('pending'));
    expect(requestSourceSyncStatusMock).toHaveBeenCalledWith('task-polling', undefined, expect.any(AbortSignal));

    unmount();
    const callsAfterUnmount = requestSourceSyncStatusMock.mock.calls.length;
    await new Promise(resolve => { setTimeout(resolve, 80); });
    expect(requestSourceSyncStatusMock.mock.calls.length).toBe(callsAfterUnmount);
  });

  it('adopts a status a mutating request already returned', () => {
    requestSourceSyncStatusMock.mockResolvedValue({ status: status('idle') });
    const { result } = renderHook(() => useSourceSyncStatus({
      projectId: 'task-adopt',
      active: false,
      interval: () => 10_000,
    }));

    expect(result.current.status).toBeNull();
    act(() => adoptSourceSyncStatus({ projectId: 'task-adopt' }, status('running')));
    expect(result.current.status?.state).toBe('running');
    expect(requestSourceSyncStatusMock).not.toHaveBeenCalled();
  });
});
