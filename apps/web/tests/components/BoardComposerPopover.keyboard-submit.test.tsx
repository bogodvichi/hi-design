// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BoardComposerPopover } from '../../src/components/BoardComposerPopover';
import type { PreviewCommentSnapshot } from '../../src/comments';

afterEach(() => {
  cleanup();
});

const target: PreviewCommentSnapshot = {
  filePath: 'index.html',
  elementId: 'hero-title',
  selector: '#hero-title',
  label: 'Hero title',
  text: '',
  position: { x: 0, y: 0, width: 100, height: 24 },
  htmlHint: '',
  selectionKind: 'element',
};

function renderPopover({
  onSaveComment = () => {},
  onSendBatch = () => {},
  sending = false,
  selectionKind = 'element',
  targetOverride = {},
  draft = 'Tighten this heading',
  existingImages = [],
  bounds,
  otherPins,
}: {
  onSaveComment?: () => void;
  onSendBatch?: () => void;
  sending?: boolean;
  selectionKind?: PreviewCommentSnapshot['selectionKind'];
  targetOverride?: Partial<PreviewCommentSnapshot>;
  draft?: string;
  existingImages?: { url: string; name: string }[];
  bounds?: { width: number; height: number; scrollLeft?: number; scrollTop?: number };
  otherPins?: { x: number; y: number }[];
} = {}) {
  return render(
    <BoardComposerPopover
      target={{ ...target, ...targetOverride, selectionKind }}
      existing={null}
      draft={draft}
      notes={[]}
      onDraft={() => {}}
      onAddDraft={() => {}}
      onRemoveQueuedNote={() => {}}
      onClose={() => {}}
      onSaveComment={onSaveComment}
      onSendBatch={onSendBatch}
      onRemoveMember={() => {}}
      existingImages={existingImages}
      sending={sending}
      t={((key: string) => String(key)) as never}
      bounds={bounds}
      otherPins={otherPins}
    />,
  );
}

describe('BoardComposerPopover keyboard submit', () => {
  it('saves an element comment with Enter and keeps Shift+Enter for multiline text', () => {
    const onSaveComment = vi.fn();
    renderPopover({ onSaveComment });

    fireEvent.keyDown(screen.getByTestId('comment-popover-input'), { key: 'Enter' });

    expect(onSaveComment).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(screen.getByTestId('comment-popover-input'), { key: 'Enter', shiftKey: true });
    expect(onSaveComment).toHaveBeenCalledTimes(1);
  });

  it('sends a pod comment with Enter', () => {
    const onSendBatch = vi.fn();
    renderPopover({ onSendBatch, selectionKind: 'pod' });

    fireEvent.keyDown(screen.getByTestId('comment-popover-input'), { key: 'Enter' });

    expect(onSendBatch).toHaveBeenCalledTimes(1);
  });

  it('shows a saved image without treating it or a pasted image as a new comment', () => {
    const onSaveComment = vi.fn();
    const onSendBatch = vi.fn();
    renderPopover({
      draft: '',
      existingImages: [{ url: '/api/projects/project-1/raw/uploads/ref.png', name: 'ref.png' }],
      onSaveComment,
      onSendBatch,
    });

    const input = screen.getByTestId('comment-popover-input');
    fireEvent.paste(input, {
      clipboardData: { files: [new File(['image'], 'new.png', { type: 'image/png' })] },
    });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSaveComment).not.toHaveBeenCalled();
    expect(screen.getByTestId('comment-popover-existing-image')).toBeInTheDocument();
    expect(screen.getByTestId('comment-popover').querySelector('input[type="file"]')).toBeNull();

    fireEvent.click(screen.getByTestId('comment-add-send'));
    expect(onSendBatch).not.toHaveBeenCalled();
  });

  it('does not submit while disabled or while IME text is composing', () => {
    const onSaveComment = vi.fn();
    const { rerender } = renderPopover({ onSaveComment, sending: true });
    const input = screen.getByTestId('comment-popover-input');

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSaveComment).not.toHaveBeenCalled();

    rerender(
      <BoardComposerPopover
        target={target}
        existing={null}
        draft="Tighten this heading"
        notes={[]}
        onDraft={() => {}}
        onAddDraft={() => {}}
        onRemoveQueuedNote={() => {}}
        onClose={() => {}}
        onSaveComment={onSaveComment}
        onSendBatch={() => {}}
        onRemoveMember={() => {}}
        sending={false}
        t={((key: string) => String(key)) as never}
      />,
    );

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onSaveComment).not.toHaveBeenCalled();
  });

  it.each([600, 200])('fits a half-height composer around low targets in a %ipx preview', (height) => {
    renderPopover({
      targetOverride: {
        position: { x: 24, y: height - 40, width: 120, height: 40 },
      },
      bounds: { width: 800, height },
    });

    const popover = screen.getByTestId('comment-popover');
    const top = Number.parseInt(popover.style.top, 10);

    expect(top).toBeGreaterThanOrEqual(14);
    expect(top + height / 2).toBeLessThanOrEqual(height - 14);
  });

  it('anchors the composer to the mouse point instead of the selected element edges', () => {
    renderPopover({
      targetOverride: {
        hoverPoint: { x: 400, y: 250 },
        position: { x: 80, y: 220, width: 640, height: 100 },
      },
      bounds: { width: 800, height: 600 },
    });

    const popover = screen.getByTestId('comment-popover');
    const top = Number.parseInt(popover.style.top, 10);
    const left = Number.parseInt(popover.style.left, 10);

    expect(top).toBe(250);
    expect(left).toBeGreaterThan(400);
  });

  it('keeps nearby pins clickable when the composer only fits on one side', () => {
    renderPopover({
      targetOverride: { hoverPoint: { x: 780, y: 340 } },
      bounds: { width: 800, height: 760 },
      otherPins: [{ x: 670, y: 170 }, { x: 720, y: 540 }],
    });
    const top = Number.parseFloat(screen.getByTestId('comment-popover').style.top);
    expect(top).toBeGreaterThanOrEqual(170 + 18);
    expect(top + 320).toBeLessThanOrEqual(540 - 18);
  });

  it('keeps the pin centers clear even when the gap barely fits the thread', () => {
    renderPopover({
      targetOverride: { hoverPoint: { x: 780, y: 340 } },
      bounds: { width: 800, height: 760 },
      otherPins: [{ x: 670, y: 200 }, { x: 720, y: 526 }],
    });
    const top = Number.parseFloat(screen.getByTestId('comment-popover').style.top);
    expect(top).toBeGreaterThan(200);
    expect(top + 320).toBeLessThan(526);
  });

  it('drags the composer and clamps it inside the preview bounds', () => {
    renderPopover({
      targetOverride: {
        hoverPoint: { x: 120, y: 120 },
        position: { x: 110, y: 110, width: 80, height: 40 },
      },
      bounds: { width: 800, height: 600 },
    });

    const handle = screen.getByLabelText('Move comment box');
    fireEvent.pointerDown(handle, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(document, { clientX: 2000, clientY: 2000, pointerId: 1 });
    fireEvent.pointerUp(document, { pointerId: 1 });

    const popover = screen.getByTestId('comment-popover');
    expect(Number.parseInt(popover.style.left, 10)).toBeLessThanOrEqual(466);
    expect(Number.parseInt(popover.style.top, 10)).toBe(286);
  });
});
