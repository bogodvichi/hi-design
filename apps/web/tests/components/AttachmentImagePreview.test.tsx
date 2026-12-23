// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttachmentImagePreview } from '../../src/components/AttachmentImagePreview';

afterEach(() => { cleanup(); vi.useRealTimers(); });

function openImage(width: number, height: number) {
  const onClose = vi.fn();
  render(<AttachmentImagePreview src="/image.png" name="Attachment" onClose={onClose} />);
  const image = screen.getByRole('img', { name: 'Attachment' }) as HTMLImageElement;
  const viewport = screen.getByRole('group', { name: 'Attachment' });
  const capturePointer = vi.fn();
  Object.defineProperties(image, {
    naturalWidth: { value: width },
    naturalHeight: { value: height },
  });
  Object.defineProperty(viewport, 'setPointerCapture', { value: capturePointer });
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 500));
  fireEvent.load(image);
  return { image, viewport, capturePointer, onClose };
}

describe('AttachmentImagePreview', () => {
  it.each([
    [160, 160, '100%'], [160, 300, '50%'], [400, 100, '50%'], [800, 250, '10%'], [800, 7600, '5%'],
  ] as const)('uses the available area to limit zoom for a %s × %s image', (width, height, minimum) => {
    const { viewport } = openImage(width, height);
    const field = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.wheel(viewport, { deltaY: 10000 });
    fireEvent.blur(window);
    expect(field.value).toBe(minimum);
    expect((screen.getByRole('button', { name: 'Zoom out' }) as HTMLButtonElement).disabled).toBe(true);
    field.focus();
    fireEvent.change(field, { target: { value: '1%' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field.value).toBe(minimum);
    fireEvent.click(field);
    expect(screen.getAllByRole('option')[0]!.textContent).toContain(minimum === '5%' ? '10%' : minimum);
  });

  it('fits with margins and only pans after the image overflows', () => {
    vi.useFakeTimers();
    const { image, viewport, capturePointer } = openImage(160, 160);
    expect(image.hasAttribute('data-fit')).toBe(true);
    const input = screen.getByRole('combobox', { name: 'Canvas zoom percentage' }) as HTMLInputElement;
    expect(input.value).toBe('237.5%');
    fireEvent.pointerDown(image, { pointerId: 1, button: 0 });
    expect(capturePointer).not.toHaveBeenCalled();
    fireEvent.click(input);
    fireEvent.click(screen.getByRole('option', { name: '400%' }));
    expect(image.style.width).toBe('640px');
    fireEvent.pointerDown(image, { pointerId: 1, button: 0, clientX: 450, clientY: 260 });
    expect(capturePointer).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 470, clientY: 280 });
    act(() => vi.advanceTimersByTime(20));
    expect(image.style.transform).toBe('translate(0px, 20px)');
    fireEvent.lostPointerCapture(viewport, { pointerId: 1 });
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 490, clientY: 300 });
    expect(image.style.transform).toBe('translate(0px, 20px)');
    expect(viewport.hasAttribute('data-dragging')).toBe(false);
    fireEvent.keyDown(viewport, { key: 'ArrowDown' });
    expect(image.style.transform).toBe('translate(0px, -20px)');
    fireEvent.click(screen.getByRole('button', { name: 'Fit to view' }));
    expect(image.hasAttribute('data-fit')).toBe(true);
    expect(image.style.transform).toBe('translate(0px, 0px)');
    expect(input.value).toBe('237.5%');
  });

  it('zooms around the cursor, constrains dragging and preserves the view when switching backgrounds', () => {
    vi.useFakeTimers();
    const { image, viewport } = openImage(1600, 1000);
    const input = screen.getByRole('combobox') as HTMLInputElement;
    expect(input.value).toBe('38%');
    input.focus();
    fireEvent.change(input, { target: { value: '100%' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(image.style.width).toBe('1600px');
    const wheel = new WheelEvent('wheel', { deltaY: -100, clientX: 440, clientY: 250, cancelable: true });
    fireEvent(viewport, wheel);
    expect(wheel.defaultPrevented).toBe(true);
    act(() => vi.advanceTimersByTime(32));
    expect(input.value).toBe('125%');
    expect(image.style.width).toBe('1600px');
    expect(image.style.transform).toBe('translate(-10px, 0px) scale(1.25)');
    act(() => vi.advanceTimersByTime(150));
    expect(image.style.width).toBe('2000px');
    expect(image.style.transform).toBe('translate(-10px, 0px)');
    fireEvent.click(screen.getByRole('button', { name: 'Switch to dark background' }));
    expect(viewport.querySelector('[data-background="dark"]')).toBeTruthy();
    expect(image.style.transform).toBe('translate(-10px, 0px)');
    fireEvent.pointerDown(image, { pointerId: 1, button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 9000, clientY: -9000 });
    act(() => vi.advanceTimersByTime(20));
    expect(image.style.transform).toBe('translate(632px, -435px)');
  });

  it('paints the latest pan once per frame and commits the release point without bouncing back', () => {
    vi.useFakeTimers();
    const { image, viewport } = openImage(1600, 1000);
    const field = screen.getByRole('combobox') as HTMLInputElement;
    field.focus();
    fireEvent.change(field, { target: { value: '400%' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.pointerDown(image, { pointerId: 1, button: 0, clientX: 400, clientY: 250 });
    for (let i = 1; i <= 20; i++) {
      fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 400 + i, clientY: 250 - 2 * i });
    }
    expect(image.style.transform).toBe('translate(0px, 0px)');
    act(() => vi.advanceTimersByTime(20));
    expect(image.style.transform).toBe('translate(20px, -40px)');
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 425, clientY: 205 });
    fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 432, clientY: 200 });
    expect(image.style.transform).toBe('translate(32px, -50px)');
    expect(viewport.hasAttribute('data-dragging')).toBe(false);
    act(() => vi.advanceTimersByTime(32));
    expect(image.style.transform).toBe('translate(32px, -50px)');
    expect(field.value).toBe('400%');
    fireEvent.keyDown(viewport, { key: 'ArrowLeft' });
    expect(image.style.transform).toBe('translate(72px, -50px)');
  });

  it('starts from the last wheel sample and follows a reversal at the pan limit', () => {
    vi.useFakeTimers();
    const { image, viewport } = openImage(1600, 1000);
    fireEvent.wheel(viewport, { deltaY: -200, clientX: 400, clientY: 250 });
    fireEvent.pointerDown(image, { pointerId: 1, button: 0, clientX: 400, clientY: 250 });
    expect(viewport.hasAttribute('data-dragging')).toBe(true);
    expect(image.style.width).toBe('950px');
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 850, clientY: 250 });
    fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 840, clientY: 250 });
    fireEvent.pointerCancel(viewport, { pointerId: 1 });
    expect(image.style.transform).toBe('translate(97px, 0px)');
    expect(viewport.hasAttribute('data-dragging')).toBe(false);
    act(() => vi.advanceTimersByTime(180));
    expect(image.style.transform).toBe('translate(97px, 0px)');
  });

  it('accumulates wheel samples without resizing the underlying image until the gesture stops', () => {
    vi.useFakeTimers();
    const { image, viewport } = openImage(1600, 1000);
    const field = screen.getByRole('combobox') as HTMLInputElement;
    const initialWidth = image.style.width;
    const wheel = (deltaY: number) => fireEvent.wheel(viewport, { deltaY, clientX: 400, clientY: 250 });
    wheel(-100);
    wheel(-100);
    act(() => vi.advanceTimersByTime(32));
    expect(field.value).toBe('59.4%');
    expect(image.style.width).toBe(initialWidth);
    wheel(100);
    act(() => vi.advanceTimersByTime(128));
    expect(field.value).toBe('47.5%');
    expect(image.style.width).toBe(initialWidth);
    act(() => vi.advanceTimersByTime(32));
    expect(image.style.width).toBe('760px');
    expect(image.style.transform).toBe('translate(0px, 0px)');
    expect(image.style.willChange).toBe('');
  });

  it('dismisses the presets before closing the viewer with Escape', () => {
    const { onClose } = openImage(160, 160);
    const input = screen.getByRole('combobox');
    input.focus();
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
