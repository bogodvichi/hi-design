import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { captureHtmlThumbnails } from '../../src/browser/html-thumbnails.js';

it.runIf(process.env.OD_TEST_SYSTEM_BROWSER === '1')('renders a shared asset once and rejects solid page shells', async () => {
  const read = vi.fn(async (name: string) => {
    if (name === 'theme.css') return { mime: 'text/css', buffer: Buffer.from('main{background:#89b;height:360px}') };
    const html = name === 'empty.html'
      ? '<body style="background:black;color:white">Top bar only</body>'
      : name === 'white.html' ? '<body style="color:white">Invisible</body>'
      : '<link rel="stylesheet" href="theme.css"><main>Page content</main>';
    return { mime: 'text/html', buffer: Buffer.from(html) };
  });
  const result = await captureHtmlThumbnails(tmpdir(), ['one.html', 'empty.html', 'white.html', 'two.html'],
    read, AbortSignal.timeout(20_000));
  expect(Object.keys(result)).toEqual(['one.html', 'two.html']);
  expect(read.mock.calls.filter(([name]) => name === 'theme.css')).toHaveLength(1);
  const png = Buffer.from(result['one.html']!.split(',')[1]!, 'base64');
  expect(await sharp(png).metadata()).toMatchObject({ width: 480, height: 270 });
}, 25_000);
