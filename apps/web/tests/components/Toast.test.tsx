// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Toast } from '../../src/components/Toast';
import { ToastProvider } from '../../src/components/ToastProvider';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('Toast', () => {
  it('renders the message and primary line by default', () => {
    const { container } = render(<Toast message="Folder opened." />);
    expect(screen.getByText('Folder opened.')).not.toBeNull();
    expect(container.querySelector('.od-toast')?.className).toContain('placement-top');
  });

  it('keeps an explicit bottom placement available for exceptional surfaces', () => {
    const { container } = render(<Toast message="Pinned low" placement="bottom" />);
    expect(container.querySelector('.od-toast')?.className).toContain('placement-bottom');
  });

  it('omits legacy secondary details', () => {
    render(<Toast message="Upstream issue" details="Account cap until 2026-06-01" />);
    expect(screen.queryByText('Account cap until 2026-06-01')).toBeNull();
  });

  it('renders the code body in a <pre> when copy fails so users can manually copy the prompt', () => {
    const prompt = '# Continue in CLI — Acme\n\nWorking directory:\n/Users/me/projects/acme\n';
    render(<Toast message="Clipboard unavailable. Copy this prompt manually." code={prompt} />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const pre = screen.getByText((_content, node) => node?.tagName === 'PRE');
    expect(pre.textContent).toBe(prompt);
  });

  it('does not auto-dismiss when code is present (user needs time to copy)', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<Toast message="manual copy" code="some prompt" ttlMs={100} onDismiss={onDismiss} />);
    vi.advanceTimersByTime(10_000);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('pauses dismissal while expanded and starts a new timer on collapse', () => {
    vi.useFakeTimers();
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(320);
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    try {
      const onDismiss = vi.fn();
      render(<Toast message={'First line\nSecond line\nThird line'} ttlMs={2000} onDismiss={onDismiss} />);
      act(() => vi.advanceTimersByTime(1500));
      const more = screen.getByRole('button', { name: 'More' });
      expect(more.closest('.od-toast-text-row')).not.toBeNull();
      fireEvent.click(more);
      act(() => vi.advanceTimersByTime(5000));
      expect(onDismiss).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Show less' }));
      act(() => vi.advanceTimersByTime(1999));
      expect(onDismiss).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(onDismiss).toHaveBeenCalledTimes(1);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it('auto-dismisses at ttlMs when code is not present, with the exit fade playing inside the window', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { container } = render(
      <Toast message="folder opened" ttlMs={2000} onDismiss={onDismiss} />,
    );
    // The fade-out begins before the deadline (ttlMs - exit), so the toast is
    // already in its leaving state just shy of ttlMs but has not unmounted yet.
    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(container.querySelector('.od-toast.leaving')).not.toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();
    // onDismiss (which unmounts the toast) fires at exactly ttlMs, so the exit
    // animation does not extend the toast's lifetime beyond ttlMs.
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('lets users dismiss non-code toasts manually', () => {
    const onDismiss = vi.fn();
    render(<Toast message="Browser opened" details="Use Download Page." onDismiss={onDismiss} />);

    fireEvent.click(screen.getByRole('button', { name: /Dismiss/i }));

    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('shows a leading status glyph for the success tone', () => {
    const { container } = render(<Toast message="Screenshot copied to clipboard" tone="success" />);
    expect(container.querySelector('.od-toast.tone-success .od-toast-icon')).not.toBeNull();
  });

  it('distinguishes the error status glyph from the dismiss icon', () => {
    const { container } = render(<Toast message="Could not read the page" tone="error" onDismiss={() => {}} />);
    expect(
      // The error glyph is the Remix `error-warning-line` circle (inline SVG
      // icon language from #5517) — distinct from the close-line dismiss glyph.
      container.querySelector('.od-toast.tone-error .od-toast-icon path[d^="M12 22C6.47715"]'),
    ).not.toBeNull();
  });

  it('renders a Dismiss button when both code and onDismiss are present', () => {
    render(<Toast message="manual copy" code="x" onDismiss={() => {}} />);
    expect(screen.getByRole('button', { name: /Dismiss/i })).not.toBeNull();
  });

  it('renders an optional action button', () => {
    const onAction = vi.fn();
    render(<Toast message="Image saved" actionLabel="Open file" onAction={onAction} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open file' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('renders the action label inline with the message', () => {
    const { container } = render(
      <Toast
        message="The task list could not be updated."
        actionLabel="Retry updating tasks"
        onAction={() => {}}
      />,
    );
    const action = screen.getByRole('button', { name: 'Retry updating tasks' });
    expect(action.classList.contains('link-text')).toBe(true);
    expect(action.textContent).toBe('Retry updating tasks');
    expect(action.closest('.od-toast-body')).not.toBeNull();
    expect(container.querySelector('.od-toast-text-frame + .od-toast-action')).toBe(action);
  });

  it('places all business actions below the message in the global toast', () => {
    const retry = vi.fn();
    const open = vi.fn();
    render(
      <ToastProvider>
        <Toast
          tone="error"
          message="Some files could not be uploaded"
          actions={[{ label: 'Retry', onClick: retry }, { label: 'Open details', onClick: open }]}
        />
      </ToastProvider>,
    );

    const retryButton = screen.getByRole('button', { name: 'Retry' });
    const openButton = screen.getByRole('button', { name: 'Open details' });
    const actionRow = retryButton.closest('.od-toast-actions');
    expect(actionRow?.previousElementSibling?.classList.contains('od-toast-body')).toBe(true);
    expect(openButton.closest('.od-toast-actions')).toBe(actionRow);
    fireEvent.click(retryButton);
    fireEvent.click(openButton);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('puts More before business actions and keeps the row below expanded content', () => {
    render(
      <Toast
        message="Clipboard unavailable"
        code="Copy this prompt"
        actionLabel="Open settings"
        onAction={() => {}}
      />,
    );
    const more = screen.getByRole('button', { name: 'More' });
    const action = screen.getByRole('button', { name: 'Open settings' });
    const row = more.closest('.od-toast-actions');
    expect(row?.firstElementChild).toBe(more);
    expect(row?.lastElementChild).toBe(action);
    fireEvent.click(more);
    expect(row?.firstElementChild).toBe(screen.getByRole('button', { name: 'Show less' }));
    expect(row?.previousElementSibling?.contains(screen.getByText('Copy this prompt'))).toBe(true);
  });
});
