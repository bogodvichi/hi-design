import { describe, expect, it, vi } from 'vitest';
import { createHtmlThumbnailCache } from '../../src/artifacts/html-thumbnail-cache.js';

describe('HTML thumbnail render cache', () => {
  it('coalesces concurrent requests and invalidates shared assets and previously missing files', async () => {
    const render = createHtmlThumbnailCache();
    const files = new Map([['page.html', 'same'], ['shared.js', 'one']]);
    const read = async (name: string): Promise<{ buffer: Buffer; mime: string } | null> =>
      files.has(name) ? { buffer: Buffer.from(files.get(name)!), mime: 'text/plain' } : null;
    const capture = vi.fn(async (load: typeof read) => {
      await load('page.html');
      await load('icon.svg');
      return { 'page.html': (await load('shared.js'))!.buffer.toString() };
    });
    const run = () => render('task', read, capture);
    await Promise.all([run(), run()]);
    expect(await run()).toEqual({ 'page.html': 'one' });
    expect(capture).toHaveBeenCalledTimes(1);
    files.set('shared.js', 'two');
    expect(await run()).toEqual({ 'page.html': 'two' });
    files.set('icon.svg', 'new icon');
    await run();
    await render('other', read, capture);
    expect(capture).toHaveBeenCalledTimes(4);
  });

  it('does not persist failed renders or block the next batch', async () => {
    const render = createHtmlThumbnailCache();
    const read = async () => null;
    await expect(render('a', read, async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    expect(await render('a', read, async () => ({}))).toEqual({});
    expect(await render('a', read, async () => ({ entry: 'ready' }))).toEqual({ entry: 'ready' });
  });
});
