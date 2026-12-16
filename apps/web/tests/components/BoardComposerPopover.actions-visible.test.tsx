// @vitest-environment jsdom

// Acceptance defect #89: with the inspect/comment tool active, clicking an
// element low in the preview stage opened the annotation popover with content
// cut off by the height clamp. Keep the close button fixed outside one scrolling
// composer wrapper so the rest of the content remains reachable.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { BoardComposerPopover } from '../../src/components/BoardComposerPopover';
import type { PreviewCommentSnapshot } from '../../src/comments';
import { COMMENT_APPEARANCE_CSS } from '../../src/runtime/comment-appearance';

afterEach(() => {
  cleanup();
});

const target: PreviewCommentSnapshot = {
  filePath: 'index.html',
  elementId: 'ag',
  selector: 'div.ag',
  label: 'div.ag',
  text: '',
  // Anchor near the bottom of the stage to exercise positioning with the height cap.
  position: { x: 40, y: 460, width: 1200, height: 64 },
  htmlHint: '',
  selectionKind: 'element',
};

function renderPopover(avatarUrl?: string, height = 520) {
  return render(
    <>
      <style>{COMMENT_APPEARANCE_CSS}</style>
      <BoardComposerPopover
        target={target}
        existing={null}
        draft="Tighten this heading"
        notes={[]}
        onDraft={() => {}}
        onAddDraft={() => {}}
        onRemoveQueuedNote={() => {}}
        onClose={() => {}}
        onSaveComment={() => {}}
        onSendBatch={() => {}}
        onRemoveMember={() => {}}
        sending={false}
        currentAuthorDisplayName="Mei"
        currentAuthorAvatarUrl={avatarUrl}
        t={((key: string) => String(key)) as never}
        bounds={height ? { width: 760, height } : undefined}
      />
    </>,
  );
}

describe('BoardComposerPopover action row', () => {
  it('renders the action row', () => {
    renderPopover();
    expect(screen.getByTestId('comment-add-send')).toBeTruthy();
    expect(screen.getByTestId('comment-popover-save')).toBeTruthy();
    expect(screen.getByTestId('comment-popover').querySelector('.comment-popover-meta-avatar')?.textContent).toBe('M');
  });

  it('keeps the default avatar out of view while the author image loads', () => {
    renderPopover('/avatars/mei.png');
    const avatar = screen.getByTestId('comment-popover').querySelector('.comment-popover-input-row .comment-popover-meta-avatar')!;
    const image = avatar.querySelector('img')!;
    expect(avatar.textContent).toBe('');
    expect(image).toHaveAttribute('hidden');

    fireEvent.load(image);
    expect(image).not.toHaveAttribute('hidden');
    expect(avatar.textContent).toBe('');
  });

  it('shows the default avatar when the image fails', () => {
    renderPopover('/avatars/mei.png');
    const avatar = screen.getByTestId('comment-popover').querySelector('.comment-popover-input-row .comment-popover-meta-avatar')!;
    fireEvent.error(avatar.querySelector('img')!);

    expect(avatar.textContent).toBe('M');
    expect(avatar.querySelector('img')).toBeNull();
  });

  it('keeps the close button outside the scrolling composer wrapper', () => {
    renderPopover();
    const popover = screen.getByTestId('comment-popover');
    const closeButton = screen.getByRole('button', { name: 'common.close' });
    const wrapper = popover.querySelector('.comment-popover-composer-wrap');
    const body = popover.querySelector('.comment-popover-body');
    const titlebar = popover.querySelector('.comment-popover-titlebar');
    const actions = popover.querySelector('.comment-popover-actions');

    expect(closeButton).not.toBeNull();
    expect(wrapper).not.toBeNull();
    expect(body).not.toBeNull();
    expect(titlebar).not.toBeNull();
    expect(actions).not.toBeNull();
    // The close button and titlebar stay pinned while composer content scrolls.
    expect(titlebar!.contains(closeButton)).toBe(true);
    expect(closeButton).toHaveAttribute('data-comment-action');
    expect(wrapper!.parentElement).toBe(popover);
    expect(titlebar!.parentElement).toBe(popover);
    expect(wrapper!.contains(titlebar!)).toBe(false);
    expect(wrapper!.contains(body!)).toBe(true);
    expect(wrapper!.contains(actions!)).toBe(true);
  });

  it('caps the card at half the preview height even for a low anchor', () => {
    renderPopover();
    const popover = screen.getByTestId('comment-popover');
    expect(getComputedStyle(popover).maxHeight).toBe('260px');
  });

  it('keeps the percentage cap until canvas bounds are available', () => {
    renderPopover(undefined, 0);
    expect(getComputedStyle(screen.getByTestId('comment-popover')).maxHeight).toBe('50%');
  });
});
