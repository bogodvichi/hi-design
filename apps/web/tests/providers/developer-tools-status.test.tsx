// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeveloperToolsStatus } from '@open-design/contracts';

import {
  removeDevelopmentPreviewTab,
  requestDeveloperTools,
} from '../../src/providers/developer-tools';
import {
  stopDeveloperToolsForProject,
  stopDeveloperToolsForUnload,
  useDeveloperToolsStatus,
  useDeveloperToolsUnload,
} from '../../src/providers/developer-tools-status';

vi.mock('../../src/providers/developer-tools', () => ({
  requestDeveloperTools: vi.fn(),
  removeDevelopmentPreviewTab: vi.fn(),
}));

const input = { projectId: 'restore-task', conversationId: 'restore-conversation' };
const status = (build: 'building' | 'ready'): DeveloperToolsStatus => ({
  preview: { state: 'stopped', url: null, pid: null, error: null, output: '', canRestart: false, generation: 0 },
  build: {
    id: 'build', status: build, sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(),
    completedAt: build === 'ready' ? Date.now() + 1 : null, error: null,
  },
});

const unloadStatus = (
  preview: Partial<DeveloperToolsStatus['preview']>,
  build: DeveloperToolsStatus['build'] | null,
): DeveloperToolsStatus => ({
  preview: {
    state: 'stopped', url: null, pid: null, error: null, output: '',
    canRestart: false, generation: 1, ...preview,
  },
  build,
});

const buildingBuild = (): DeveloperToolsStatus['build'] => ({
  id: 'unload-build', status: 'building', sourceFile: 'index.html',
  outputFile: 'preview-dist/index.html', sourceDigest: null, outputDigest: null,
  startedAt: Date.now(), completedAt: null, error: null,
});

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('sends keepalive stops for active preview and build on real page hide', async () => {
  const activeInput = { projectId: 'unload-active', conversationId: 'unload-conversation' };
  const idleInput = { projectId: 'unload-idle', conversationId: 'unload-conversation' };
  const externalInput = { projectId: 'unload-external', conversationId: 'unload-conversation' };
  vi.mocked(requestDeveloperTools)
    .mockResolvedValueOnce({ status: unloadStatus({
      state: 'running', attemptId: 'attempt-live', instanceId: 'instance-live',
      url: 'http://127.0.0.1:4321',
    }, buildingBuild()) })
    .mockResolvedValueOnce({ status: unloadStatus({}, status('ready').build) })
    .mockResolvedValueOnce({ status: unloadStatus({
      state: 'running', url: 'http://127.0.0.1:4322', ownership: 'external',
      instanceId: 'instance-external',
    }, null) });
  renderHook(() => useDeveloperToolsUnload());
  renderHook(() => useDeveloperToolsStatus({ ...activeInput, active: true, interval: () => 10_000 }));
  renderHook(() => useDeveloperToolsStatus({ ...idleInput, active: true, interval: () => 10_000 }));
  renderHook(() => useDeveloperToolsStatus({ ...externalInput, active: true, interval: () => 10_000 }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  vi.mocked(requestDeveloperTools).mockClear();

  window.dispatchEvent(new Event('pagehide'));
  await act(async () => {});

  expect(requestDeveloperTools).toHaveBeenCalledTimes(6);
  const mockedRequest = vi.mocked(requestDeveloperTools);
  expect(mockedRequest.mock.calls[0]?.slice(0, 4)).toEqual([
    activeInput.projectId,
    activeInput.conversationId,
    undefined,
    { action: 'stop', unload: true, attemptId: 'attempt-live', instanceId: 'instance-live' },
  ]);
  expect(mockedRequest.mock.calls[0]?.[6]).toEqual({ keepalive: true });
  expect(mockedRequest.mock.calls[1]?.[3]).toEqual({
    action: 'stop-build', unload: true, buildId: 'unload-build',
  });
  expect(mockedRequest.mock.calls[1]?.[6]).toEqual({ keepalive: true });
  expect(mockedRequest.mock.calls[2]?.[0]).toBe(idleInput.projectId);
  expect(mockedRequest.mock.calls[2]?.[3]).toEqual({ action: 'stop', unload: true });
  expect(mockedRequest.mock.calls[3]?.[3]).toEqual({
    action: 'stop-build', unload: true, buildId: 'build',
  });
  expect(mockedRequest.mock.calls[4]?.[0]).toBe(externalInput.projectId);
  expect(mockedRequest.mock.calls[4]?.[3]).toEqual({
    action: 'stop', unload: true, instanceId: 'instance-external',
  });
  expect(mockedRequest.mock.calls[5]?.[3]).toEqual({ action: 'stop-build', unload: true });
});

it('ignores pagehide persisted into the bfcache', async () => {
  const input = { projectId: 'unload-persisted', conversationId: 'unload-conversation' };
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({
    status: unloadStatus({ state: 'starting', attemptId: 'attempt-live' }, buildingBuild()),
  });
  renderHook(() => useDeveloperToolsUnload());
  renderHook(() => useDeveloperToolsStatus({ ...input, active: true, interval: () => 10_000 }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  vi.mocked(requestDeveloperTools).mockClear();

  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  await act(async () => {});

  expect(requestDeveloperTools).not.toHaveBeenCalled();
});

it('stops every known conversation for only the closing project', async () => {
  const closingInput = { projectId: 'closing-project', conversationId: 'closing-conversation' };
  const otherInput = { projectId: 'other-project', conversationId: 'other-conversation' };
  renderHook(() => useDeveloperToolsStatus({ ...closingInput, active: true, interval: () => 10_000 }));
  renderHook(() => useDeveloperToolsStatus({ ...otherInput, active: true, interval: () => 10_000 }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  vi.mocked(requestDeveloperTools).mockClear();

  stopDeveloperToolsForProject(closingInput.projectId);

  expect(requestDeveloperTools).toHaveBeenCalledTimes(2);
  expect(removeDevelopmentPreviewTab).toHaveBeenCalledTimes(1);
  expect(removeDevelopmentPreviewTab).toHaveBeenCalledWith(
    closingInput.projectId,
    undefined,
    expect.any(Number),
  );
  const mockedRequest = vi.mocked(requestDeveloperTools);
  expect(mockedRequest.mock.calls[0]?.slice(0, 4)).toEqual([
    closingInput.projectId,
    closingInput.conversationId,
    undefined,
    { action: 'stop', unload: true },
  ]);
  expect(mockedRequest.mock.calls[1]?.[3]).toEqual({ action: 'stop-build', unload: true });
  expect(mockedRequest.mock.calls.every(([projectId]) => projectId === closingInput.projectId)).toBe(true);
});

it('adopts stopped preview and build responses for the closing project', async () => {
  const closingInput = { projectId: 'stop-status-project', conversationId: 'stop-status-conversation' };
  const activeStatus = unloadStatus({
    state: 'running',
    attemptId: 'stop-status-attempt',
    instanceId: 'stop-status-instance',
    url: 'http://127.0.0.1:4333',
  }, buildingBuild());
  vi.mocked(requestDeveloperTools)
    .mockResolvedValueOnce({ status: activeStatus })
    .mockResolvedValueOnce({
      status: {
        ...activeStatus,
        preview: { ...activeStatus.preview, state: 'stopped', url: null, pid: null },
      },
    })
    .mockResolvedValueOnce({
      status: {
        ...activeStatus,
        build: { ...activeStatus.build!, status: 'failed', error: 'Run ended before the build completed' },
      },
    });
  const hook = renderHook(() => useDeveloperToolsStatus({
    ...closingInput, active: true, interval: () => 10_000,
  }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(hook.result.current.status?.preview.state).toBe('running');
  expect(hook.result.current.status?.build?.status).toBe('building');
  vi.mocked(requestDeveloperTools).mockClear();

  stopDeveloperToolsForProject(closingInput.projectId);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });

  expect(hook.result.current.status?.preview.state).toBe('stopped');
  expect(hook.result.current.status?.preview.url).toBeNull();
  expect(hook.result.current.status?.build?.status).toBe('failed');
  expect(hook.result.current.status?.build?.error).toBe('Run ended before the build completed');
});

it('restores the last daemon status after navigation and resumes polling', async () => {
  vi.mocked(requestDeveloperTools)
    .mockResolvedValueOnce({ status: status('building') })
    .mockResolvedValueOnce({ status: status('ready') });

  const first = renderHook(() => useDeveloperToolsStatus({
    ...input, active: true, interval: () => 10_000,
  }));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(first.result.current.status?.build?.status).toBe('building');

  first.unmount();
  await act(async () => {});
  expect(requestDeveloperTools).toHaveBeenCalledTimes(1);

  const restored = renderHook(() => useDeveloperToolsStatus({
    ...input, active: true, interval: () => 10_000,
  }));
  expect(restored.result.current.status?.build?.status).toBe('building');
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(restored.result.current.status?.build?.status).toBe('ready');
});
