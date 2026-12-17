// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeveloperToolsStatus } from '@open-design/contracts';

import { useDevelopmentPreviewTabAutoClose } from '../../src/hooks/useDevelopmentPreviewTabAutoClose';
import { refreshDeveloperToolsStatus } from '../../src/providers/developer-tools-status';
import type { DeveloperToolsStatusSnapshot } from '../../src/providers/developer-tools-status';

vi.mock('../../src/providers/developer-tools-status', () => ({
  refreshDeveloperToolsStatus: vi.fn(),
}));

const mockedRefresh = vi.mocked(refreshDeveloperToolsStatus);

type PreviewState = DeveloperToolsStatus['preview']['state'];

function statusWith(state: PreviewState): DeveloperToolsStatus {
  return {
    preview: {
      state,
      url: state === 'running' ? 'http://127.0.0.1:5173/' : null,
      pid: null,
      error: null,
      output: '',
      canRestart: true,
      generation: 1,
    },
    build: null,
  };
}

/** Fresh object per call — the hook confirms a verdict by snapshot identity. */
function snapshotOf(
  state: PreviewState | null,
  unavailable = false,
): DeveloperToolsStatusSnapshot {
  return { status: state === null ? null : statusWith(state), unavailable };
}

interface HookProps {
  snapshot: DeveloperToolsStatusSnapshot;
  previewTabOpen: boolean;
  conversationId?: string;
}

function renderAutoClose() {
  const onClose = vi.fn();
  const view = renderHook(
    ({ snapshot, previewTabOpen, conversationId }: HookProps) =>
      useDevelopmentPreviewTabAutoClose({
        projectId: 'project-1',
        conversationId: conversationId ?? 'conv-1',
        snapshot,
        previewTabOpen,
        onClose,
      }),
    { initialProps: { snapshot: snapshotOf('running'), previewTabOpen: true } as HookProps },
  );
  return { ...view, onClose };
}

describe('useDevelopmentPreviewTabAutoClose', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(['running', 'starting', 'stopping'] as const)(
    'leaves the tab alone while the preview is %s',
    (state) => {
      const { rerender, onClose } = renderAutoClose();
      rerender({ snapshot: snapshotOf(state), previewTabOpen: true });
      expect(mockedRefresh).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it('leaves the tab alone when the status never arrived or the read failed', () => {
    const { rerender, onClose } = renderAutoClose();
    rerender({ snapshot: snapshotOf(null), previewTabOpen: true });
    rerender({ snapshot: snapshotOf('stopped', true), previewTabOpen: true });
    expect(mockedRefresh).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('confirms a dead preview with a fresh daemon read before closing the tab', () => {
    const { rerender, onClose } = renderAutoClose();
    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true });
    expect(mockedRefresh).toHaveBeenCalledTimes(1);
    expect(mockedRefresh).toHaveBeenCalledWith({
      projectId: 'project-1',
      conversationId: 'conv-1',
      workspaceContext: undefined,
    });
    expect(onClose).not.toHaveBeenCalled();

    rerender({ snapshot: snapshotOf('failed'), previewTabOpen: true });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('re-arms when the fresh read reports the preview alive again', () => {
    const { rerender, onClose } = renderAutoClose();
    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true });
    rerender({ snapshot: snapshotOf('running'), previewTabOpen: true });
    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(mockedRefresh).toHaveBeenCalledTimes(2);

    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('re-arms when the conversation changes', () => {
    const { rerender, onClose } = renderAutoClose();
    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true, conversationId: 'conv-1' });
    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true, conversationId: 'conv-2' });
    expect(onClose).not.toHaveBeenCalled();
    expect(mockedRefresh).toHaveBeenLastCalledWith({
      projectId: 'project-1',
      conversationId: 'conv-2',
      workspaceContext: undefined,
    });

    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true, conversationId: 'conv-2' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('never closes a tab that is not open', () => {
    const { rerender, onClose } = renderAutoClose();
    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: false });
    expect(mockedRefresh).not.toHaveBeenCalled();

    rerender({ snapshot: snapshotOf('stopped'), previewTabOpen: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(mockedRefresh).toHaveBeenCalledTimes(1);
  });
});
