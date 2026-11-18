import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { waitForPrintableContent } from '../../src/main/pdf-export.js';

function fixture(top: number, viewportOnly: boolean) {
  const listeners = new Map<string, () => void>();
  const image = {
    complete: false,
    loading: 'lazy',
    getBoundingClientRect: () => ({ top, bottom: top + 200, left: 0, right: 400 }),
    addEventListener: (event: string, listener: () => void) => listeners.set(event, listener),
  };
  const stop = vi.fn();
  const window = {
    webContents: {
      stop,
      executeJavaScript: (script: string) => runInNewContext(script, {
        document: { images: [image], querySelectorAll: () => [] },
        window: { innerWidth: 1200, innerHeight: 800 },
        setTimeout,
        requestAnimationFrame: (callback: () => void) => queueMicrotask(callback),
      }),
    },
  };
  let settled = false;
  const pending = waitForPrintableContent(
    window as unknown as Parameters<typeof waitForPrintableContent>[0], viewportOnly,
  ).then(() => { settled = true; });
  return { image, stop, pending, settled: () => settled, load: () => listeners.get('load')?.() };
}

afterEach(() => { vi.useRealTimers(); });

describe('printable content image scope', () => {
  it('captures a viewport without waiting ten seconds for offscreen lazy images', async () => {
    vi.useFakeTimers();
    const page = fixture(2000, true);
    await vi.advanceTimersByTimeAsync(100);
    expect(page.settled()).toBe(true);
    await page.pending;
    expect(page.image.loading).toBe('lazy');
    expect(page.stop).not.toHaveBeenCalled();
  });

  it('loads and waits for a lazy image that intersects the captured viewport', async () => {
    vi.useFakeTimers();
    const page = fixture(700, true);
    await vi.advanceTimersByTimeAsync(100);
    expect(page.settled()).toBe(false);
    expect(page.image.loading).toBe('eager');
    page.load();
    await page.pending;
    expect(page.stop).not.toHaveBeenCalled();
  });

  it('keeps waiting for offscreen images when exporting the whole document', async () => {
    vi.useFakeTimers();
    const page = fixture(2000, false);
    await vi.advanceTimersByTimeAsync(100);
    expect(page.settled()).toBe(false);
    page.load();
    await page.pending;
    expect(page.stop).not.toHaveBeenCalled();
  });
});
