// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileTabsViewport } from '../src/file-tabs-viewport';

let viewportWidth = 300;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.getAttribute('role') === 'tablist' ? viewportWidth : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    const tabs = Array.from(this.querySelectorAll<HTMLElement>(':scope > [data-file-tab-id]'));
    return tabs.reduce((total, tab) => total + Number.parseFloat(tab.style.getPropertyValue('--file-tab-width') || '90'), Math.max(0, tabs.length - 1) * 4)
      + Number.parseFloat(this.style.paddingInlineEnd || '0');
  });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const siblings = Array.from(this.parentElement?.children ?? []) as HTMLElement[];
    const index = siblings.indexOf(this);
    const width = this.dataset.fileTabId ? Number.parseFloat(this.style.getPropertyValue('--file-tab-width') || '90') : viewportWidth;
    const left = this.dataset.fileTabId
      ? siblings.slice(0, index).reduce((total, item) => total + Number.parseFloat(item.style.getPropertyValue('--file-tab-width') || '90') + 4, 0) - this.parentElement!.scrollLeft : 0;
    return { x: left, y: 0, left, right: left + width, top: 0, bottom: 30, width, height: 30, toJSON: () => ({}) };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); viewportWidth = 300; });

function tabs(active = 'root', ids = ['root', 'a', 'b', 'c']) {
  return <FileTabsViewport activeTabId={active} previousLabel="Previous tabs" nextLabel="Next tabs" role="tablist">
    {ids.map(id => <div key={id} role="tab" data-file-tab-id={id} data-file-tab-fixed-width={id === 'root' ? 95 : undefined}>
      {id}{id !== 'root' && <button data-file-tab-close>Close {id}</button>}
    </div>)}
  </FileTabsViewport>;
}

it('reveals a selected overflowed tab beyond the arrow area and preserves the root width', () => {
  const view = render(tabs());
  const node = screen.getByRole('tablist');
  expect(node.querySelector<HTMLElement>('[data-file-tab-id="root"]')!.style.getPropertyValue('--file-tab-width')).toBe('95px');
  expect(screen.getByRole('button', { name: 'Next tabs' })).toBeTruthy();
  view.rerender(tabs('c'));
  expect(node.scrollLeft).toBeGreaterThan(0);
  expect(screen.getByRole('button', { name: 'Previous tabs' })).toBeTruthy();
});

it('freezes compressed widths during pointer closes and redistributes after the 300ms leave delay', async () => {
  viewportWidth = 600;
  const ids = ['root', 'a', 'b', 'c', 'd'];
  const view = render(tabs('a', ids));
  const node = screen.getByRole('tablist');
  const width = () => node.querySelector<HTMLElement>('[data-file-tab-id="b"]')!.style.getPropertyValue('--file-tab-width');
  const original = width();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'Close a' }), { button: 0 });
  view.rerender(tabs('b', ids.filter(id => id !== 'a')));
  expect(width()).toBe(original);
  fireEvent.pointerLeave(node);
  await act(() => vi.advanceTimersByTimeAsync(299));
  expect(width()).toBe(original);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(Number.parseFloat(width())).toBeGreaterThan(Number.parseFloat(original));
});

it('does not convert vertical wheel input or reset a manual scroll to the active tab', () => {
  render(tabs());
  const node = screen.getByRole('tablist');
  node.scrollLeft = 30;
  fireEvent.scroll(node);
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 80 });
  act(() => { node.dispatchEvent(event); });
  expect(node.scrollLeft).toBe(30);
  expect(event.defaultPrevented).toBe(false);
});
