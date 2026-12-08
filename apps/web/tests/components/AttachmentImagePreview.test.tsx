// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentImagePreview } from '../../src/components/AttachmentImagePreview';

afterEach(cleanup);

function openImage(width: number, height: number) {
  const onClose = vi.fn();
  render(<AttachmentImagePreview src="/image.png" name="Attachment" onClose={onClose} />);
  const image = screen.getByRole('img', { name: 'Attachment' }) as HTMLImageElement;
  const viewport = screen.getByRole('group', { name: 'Attachment' });
  const capturePointer = vi.fn();
  Object.defineProperties(image, {
    naturalWidth: { value: width },
    naturalHeight: { value: height },
    setPointerCapture: { value: capturePointer },
  });
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 500));
  fireEvent.load(image);
  return { image, viewport, capturePointer, onClose };
}

describe('AttachmentImagePreview', () => {
  it('zooms toward the cursor and pans the enlarged image until pointer capture ends', () => {
    const { image, viewport, capturePointer } = openImage(160, 160);
    expect(image.hasAttribute('data-fit')).toBe(true);
    expect(screen.getByRole('button', { name: 'Zoom (100%)' })).toBeTruthy();

    const wheel = new WheelEvent('wheel', { deltaY: -100, clientX: 440, clientY: 250, cancelable: true });
    fireEvent(viewport, wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(image.style.width).toBe('200px');
    expect(image.style.left).toBe('290px');
    expect(image.style.top).toBe('150px');

    fireEvent.pointerDown(image, { pointerId: 1, button: 0, clientX: 450, clientY: 260 });
    expect(capturePointer).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 470, clientY: 280 });
    expect(image.style.left).toBe('310px');
    expect(image.style.top).toBe('170px');
    fireEvent.lostPointerCapture(image, { pointerId: 1 });
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 490, clientY: 300 });
    expect(image.style.left).toBe('310px');
    expect(image.hasAttribute('data-dragging')).toBe(false);

    fireEvent.keyDown(viewport, { key: 'ArrowRight' });
    expect(image.style.left).toBe('270px');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom (125%)' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Zoom to fit window' }));
    expect(image.hasAttribute('data-fit')).toBe(true);
  });

  it('shows the presets and marks the active zoom mode', () => {
    const { image } = openImage(1600, 2000);
    fireEvent.click(screen.getByRole('button', { name: 'Zoom (25%)' }));
    const menu = screen.getByRole('menu', { name: 'Zoom' });
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      '25%', '50%', '100%', '150%', '200%', 'Zoom to fit window',
    ]);
    expect(within(menu).getByRole('menuitem', { name: 'Zoom to fit window' }).hasAttribute('data-selected')).toBe(true);
    fireEvent.click(within(menu).getByRole('menuitem', { name: '150%' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(image.style.width).toBe('2400px');
    const zoomTrigger = screen.getByRole('button', { name: 'Zoom (150%)' });
    expect(document.activeElement).toBe(zoomTrigger);
    fireEvent.click(zoomTrigger);
    expect(screen.getByRole('menuitem', { name: '150%' }).hasAttribute('data-selected')).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Zoom to fit window' }));
    expect(image.hasAttribute('data-fit')).toBe(true);
    expect(screen.getByRole('button', { name: 'Zoom (25%)' })).toBeTruthy();
  });

  it('dismisses the zoom menu before closing the viewer with Escape', () => {
    const { onClose } = openImage(160, 160);
    const trigger = screen.getByRole('button', { name: 'Zoom (100%)' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const fit = screen.getByRole('menuitem', { name: 'Zoom to fit window' });
    fireEvent.keyDown(fit, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
