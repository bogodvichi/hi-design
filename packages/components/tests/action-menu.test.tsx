// @vitest-environment jsdom
import { useRef, useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionMenu } from '../src/action-menu';

function Example({ onSelect = () => {}, preventClose = false, exportEnabled = false }: { onSelect?: () => void; preventClose?: boolean; exportEnabled?: boolean }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<string | null>(null);
  return <>
    <button ref={ref} onClick={() => setOpen(!open)}>More</button>
    <ActionMenu label="Actions" anchorRef={ref} open={open} onClose={() => { setOpen(false); setSubmenu(null); }}
      submenuId={submenu} onSubmenuChange={setSubmenu} groups={[[
        { id: 'review', label: 'Review', submenu: <button role="menuitem" onClick={event => {
          if (preventClose) event.preventDefault();
          onSelect();
        }}>Start review</button> },
        { id: 'export', label: 'Export', disabled: !exportEnabled, submenu: <button role="menuitem" onClick={onSelect}>Export PDF</button> },
        { id: 'history', label: 'History', onSelect },
      ]]} />
  </>;
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('ActionMenu', () => {
  it('opens and switches submenus on hover without stealing focus or closing on the following click', () => {
    render(<Example exportEnabled />);
    const more = screen.getByText('More');
    fireEvent.click(more);
    more.focus();
    const review = screen.getByRole('menuitem', { name: 'Review' });
    fireEvent.mouseEnter(review);
    expect(screen.getByRole('menu', { name: 'Review' })).toBeTruthy();
    expect(document.activeElement).toBe(more);
    fireEvent.click(review);
    expect(screen.getByRole('menu', { name: 'Review' })).toBeTruthy();
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'Export' }));
    expect(screen.queryByRole('menu', { name: 'Review' })).toBeNull();
    expect(screen.getByRole('menu', { name: 'Export' })).toBeTruthy();
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'History' }));
    expect(screen.queryByRole('menu', { name: 'Export' })).toBeNull();
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy();
  });
  it('hides only the secondary panel when the mouse leaves it and allows reopening', () => {
    render(<Example />);
    fireEvent.click(screen.getByText('More'));
    const review = screen.getByRole('menuitem', { name: 'Review' });
    fireEvent.click(review);
    const submenu = screen.getByRole('menu', { name: 'Review' });
    fireEvent.mouseOut(screen.getByRole('menuitem', { name: 'Start review' }), { relatedTarget: submenu });
    expect(screen.getByRole('menu', { name: 'Review' })).toBeTruthy();
    fireEvent.mouseLeave(submenu, { relatedTarget: document.body });
    expect(screen.queryByRole('menu', { name: 'Review' })).toBeNull();
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy();
    expect(review.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(review);
    expect(screen.getByRole('menu', { name: 'Review' })).toBeTruthy();
  });
  it('keeps a submenu open when an asynchronous action defers dismissal', () => {
    const onSelect = vi.fn();
    render(<Example onSelect={onSelect} preventClose />);
    fireEvent.click(screen.getByText('More'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Review' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start review' }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.getByRole('menu', { name: 'Review' })).toBeTruthy();
  });
  it('opens adjacent submenus without a back row and closes after choosing an action', () => {
    const onSelect = vi.fn();
    render(<Example onSelect={onSelect} />);
    fireEvent.click(screen.getByText('More'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Review' }));
    expect(screen.getByRole('menu', { name: 'Review' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /back/i })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start review' }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('skips disabled items and supports entering and leaving a submenu with the keyboard', async () => {
    render(<Example />);
    fireEvent.click(screen.getByText('More'));
    fireEvent.mouseEnter(screen.getByRole('menuitem', { name: 'Export' }));
    expect(screen.queryByRole('menu', { name: 'Export' })).toBeNull();
    const review = screen.getByRole('menuitem', { name: 'Review' });
    review.focus();
    fireEvent.keyDown(review, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'History' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    fireEvent.keyDown(review, { key: 'ArrowRight' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Start review' })));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(review);
    expect(screen.queryByRole('menu', { name: 'Review' })).toBeNull();
    fireEvent.keyDown(review, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByText('More'));
  });

  it('dismisses on preview iframe focus but survives an ordinary window blur', () => {
    render(<Example />);
    fireEvent.click(screen.getByText('More'));
    fireEvent(window, new Event('blur'));
    expect(screen.getByRole('menu', { name: 'Actions' })).toBeTruthy();
    const iframe = document.createElement('iframe');
    document.body.append(iframe);
    iframe.focus();
    fireEvent(window, new Event('blur'));
    expect(screen.queryByRole('menu')).toBeNull();
    iframe.remove();
  });

  it('flips a submenu left when the right edge has insufficient room', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isTrigger = this.dataset.actionMenuId === 'review';
      return { x: 900, y: isTrigger ? 160 : 100, left: 900, top: isTrigger ? 160 : 100,
        right: 1000, bottom: 132, width: 100, height: 32, toJSON: () => ({}) };
    });
    render(<Example />);
    fireEvent.click(screen.getByText('More'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Review' }));
    const main = screen.getByRole('menu', { name: 'Actions' });
    const sub = screen.getByRole('menu', { name: 'Review' });
    expect(parseFloat(sub.style.left)).toBeLessThan(parseFloat(main.style.left));
    expect(sub.style.top).toBe('160px');
  });
});
