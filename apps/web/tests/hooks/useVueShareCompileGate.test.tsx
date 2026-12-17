// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { requestDeveloperToolsMock } from '../helpers/developer-tools-mock';
import { useVueShareCompileGate } from '../../src/hooks/useVueShareCompileGate';

vi.mock('../../src/providers/developer-tools', () => ({
  requestDeveloperTools: requestDeveloperToolsMock,
}));

function developerToolsStatus(
  buildStatus: 'building' | 'failed' | 'ready' | 'stale' | null,
  artifactPresent?: boolean,
) {
  return {
    preview: {
      state: 'stopped',
      url: null,
      pid: null,
      error: null,
      output: '',
      canRestart: false,
      generation: 0,
    },
    build: buildStatus
      ? {
          id: 'build-1',
          status: buildStatus,
          sourceFile: 'index.html',
          outputFile: 'preview-dist/index.html',
          sourceDigest: null,
          outputDigest: null,
          startedAt: 1,
          completedAt: null,
          error: null,
        }
      : null,
    artifactPresent,
  };
}

beforeEach(() => {
  requestDeveloperToolsMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useVueShareCompileGate', () => {
  it('rechecks the compiled artifact every time sharing opens', async () => {
    requestDeveloperToolsMock.mockResolvedValue({
      status: developerToolsStatus('ready'),
    });
    const { result, rerender } = renderHook(
      ({ open }) => useVueShareCompileGate({
        open,
        enabled: true,
        projectId: 'project-1',
        conversationId: 'conversation-1',
      }),
      { initialProps: { open: true } },
    );

    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(requestDeveloperToolsMock).toHaveBeenCalledTimes(1);

    rerender({ open: false });
    rerender({ open: true });

    await waitFor(() => expect(requestDeveloperToolsMock).toHaveBeenCalledTimes(2));
  });

  it('compiles an uncompiled Vue artifact and exposes the ready state', async () => {
    const onDevelopmentPrompt = vi.fn().mockResolvedValue(undefined);
    requestDeveloperToolsMock
      .mockResolvedValueOnce({ status: developerToolsStatus(null) })
      .mockResolvedValueOnce({
        status: developerToolsStatus('building'),
        prompt: 'compile the artifact',
      })
      .mockResolvedValue({ status: developerToolsStatus('ready') });

    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: 'conversation-1',
      onDevelopmentPrompt,
    }));

    await waitFor(() => expect(result.current.state).toBe('uncompiled'));
    await act(async () => {
      await result.current.compileArtifact();
    });
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(requestDeveloperToolsMock).toHaveBeenCalledWith(
      'project-1',
      'conversation-1',
      undefined,
      { action: 'prompt-build' },
    );
    expect(onDevelopmentPrompt).toHaveBeenCalledWith(
      'compile the artifact',
      'build',
    );
  });

  it('keeps a project without a task conversation in the uncompiled state', async () => {
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: null,
    }));

    await waitFor(() => expect(result.current.state).toBe('uncompiled'));
    expect(requestDeveloperToolsMock).not.toHaveBeenCalled();
  });

  it('reports a stale artifact so sharing can ask for a recompilation', async () => {
    requestDeveloperToolsMock.mockResolvedValue({ status: developerToolsStatus('stale', true) });
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: 'conversation-1',
    }));

    await waitFor(() => expect(result.current.state).toBe('stale'));
    expect(result.current.artifactPresent).toBe(true);
  });

  it('treats a stale receipt without an artifact output as uncompiled', async () => {
    requestDeveloperToolsMock.mockResolvedValue({ status: developerToolsStatus('stale', false) });
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: 'conversation-1',
    }));

    await waitFor(() => expect(result.current.state).toBe('uncompiled'));
    expect(result.current.artifactPresent).toBe(false);
  });

  it('reports a failed build so sharing cannot expose tabbed sharing', async () => {
    requestDeveloperToolsMock.mockResolvedValue({ status: developerToolsStatus('failed', false) });
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: 'conversation-1',
    }));

    await waitFor(() => expect(result.current.state).toBe('failed'));
    expect(result.current.artifactPresent).toBe(false);
  });

  it('reports an existing artifact while a rebuild is in progress', async () => {
    requestDeveloperToolsMock.mockResolvedValue({ status: developerToolsStatus('building', true) });
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: 'conversation-1',
    }));

    await waitFor(() => expect(result.current.state).toBe('building'));
    expect(result.current.artifactPresent).toBe(true);
  });

  it('treats ready and stale builds from an older daemon as present artifacts', async () => {
    requestDeveloperToolsMock.mockResolvedValue({ status: developerToolsStatus('ready') });
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: 'conversation-1',
    }));

    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.artifactPresent).toBe(true);
  });

  it('keeps sensing the artifact state while the share dialog stays open', async () => {
    vi.useFakeTimers();
    requestDeveloperToolsMock
      .mockResolvedValueOnce({ status: developerToolsStatus('ready') })
      .mockResolvedValueOnce({ status: developerToolsStatus('stale') });
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-1',
      conversationId: 'conversation-1',
    }));

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.state).toBe('ready');
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.state).toBe('stale');
  });

  it('keeps the last known build state across a transient status fetch failure', async () => {
    vi.useFakeTimers();
    requestDeveloperToolsMock
      .mockResolvedValueOnce({ status: developerToolsStatus('ready') })
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({ status: developerToolsStatus('stale') });
    const { result } = renderHook(() => useVueShareCompileGate({
      open: true,
      enabled: true,
      projectId: 'project-transient-failure',
      conversationId: 'conversation-1',
    }));

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.state).toBe('ready');

    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.state).toBe('ready');

    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(result.current.state).toBe('stale');
  });
});
