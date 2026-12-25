import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { openPrivateBrowser } from './private-browser.js';
import { startTaskBrowserProxy } from './task-browser-network.js';

const origin = 'http://thumbnail.invalid';
const width = 1200;
const height = 675;
export const thumbnailBatchSize = 6;
type Asset = { buffer: Buffer; mime: string };

// One isolated browser per visible batch. No HTTP listener serves task bytes.
// The deny-all proxy also covers requests outside the intercepted page target.
export async function captureHtmlThumbnails(
  profileRoot: string, files: string[], read: (path: string) => Promise<Asset | null>, signal: AbortSignal,
) {
  const proxy = await startTaskBrowserProxy();
  const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  try {
    const page = await openPrivateBrowser(profileRoot, proxy.port, stop);
    try {
      const assets = new Map<string, Promise<Asset | null>>();
      let bytes = 0;
      const html = '<!doctype html><style>*{margin:0;border:0}iframe{display:block}</style>' +
        files.map(name => `<iframe width="${width}" height="${height}" sandbox="allow-scripts allow-same-origin" src="/${name.split('/').map(encodeURIComponent).join('/')}"></iframe>`).join('');
      async function load(url: URL): Promise<Asset | null> {
        if (url.origin !== origin || url.username || url.password) return null;
        if (url.pathname === '/') return { buffer: Buffer.from(html), mime: 'text/html' };
        const name = decodeURIComponent(url.pathname.slice(1));
        if (!assets.has(name) && assets.size < 160 && bytes < 32 * 1024 * 1024) {
          assets.set(name, read(name).then(asset => {
            bytes += asset?.buffer.length ?? 0;
            return bytes <= 32 * 1024 * 1024 ? asset : null;
          }));
        }
        return assets.get(name) ?? null;
      }
      // Chromium can request dozens of imports at once. Bound simultaneous
      // disk reads and outstanding protocol replies on the shared pipe.
      const lanes = Array.from({ length: 6 }, () => Promise.resolve());
      let requests = 0;
      page.events.on('Fetch.requestPaused', ({ requestId, request }) => {
        const lane = requests++ % lanes.length;
        if (requests > 500) return;
        lanes[lane] = lanes[lane]!.then(async () => {
          if (page.signal.aborted) return;
          const asset = request.method === 'GET' ? await load(new URL(request.url)).catch(() => null) : null;
          await page.command('Fetch.fulfillRequest', {
            requestId, responseCode: asset ? 200 : 404,
            responseHeaders: [{ name: 'Content-Type', value: asset?.mime ?? 'text/plain' }],
            body: asset?.buffer.toString('base64') ?? '',
          });
        }).catch(() => {});
      });
      await page.command('Fetch.enable');
      await page.command('Emulation.setDeviceMetricsOverride', {
        width, height: height * files.length, deviceScaleFactor: 1, mobile: false,
      });
      await page.command('Page.navigate', { url: origin + '/' });
      const until = Date.now() + 5500;
      // Wait for nested application mounts, not merely the shell's load event.
      const expression = `(() => {
        function visible(doc, depth) {
          if (!doc?.body || depth > 3 || doc.readyState !== 'complete') return false;
          const child = Array.from(doc.querySelectorAll('iframe')).find(f => f.offsetWidth > 600 && f.offsetHeight > 330);
          if (child) return visible(child.contentDocument, depth + 1);
          return doc.body.innerText.trim().length > 0 || !!doc.querySelector('canvas,video,svg,img');
        }
        return Array.from(document.querySelectorAll('iframe'), f => visible(f.contentDocument, 0));
      })()`;
      let ready: boolean[] = [];
      do {
        await delay(90, undefined, { signal: stop });
        const result = await page.command<{result: {value?: boolean[]}}>('Runtime.evaluate', { expression, returnByValue: true });
        ready = result.result.value ?? [];
        if (ready.length === files.length && ready.every(Boolean)) break;
      } while (Date.now() < until);
      await delay(300, undefined, { signal: stop });
      const { data } = await page.command<{ data: string }>('Page.captureScreenshot', {
        format: 'png', clip: { x: 0, y: 0, width, height: height * files.length, scale: 0.4 },
      });
      const sheet = await sharp(Buffer.from(data, 'base64')).removeAlpha().raw().toBuffer();
      const thumbnails: Record<string, string> = {};
      for (const [i, file] of files.entries()) {
        if (!ready[i]) continue;
        const tile = sheet.subarray(i * 480 * 270 * 3, (i + 1) * 480 * 270 * 3);
        // Ignore the top navigation strip. Reject solid black/white shells.
        const stats = await sharp(tile.subarray(34 * 480 * 3), { raw: { width: 480, height: 236, channels: 3 } }).stats();
        if (stats.channels.every(channel => channel.stdev < 2)) continue;
        const png = await sharp(tile, { raw: { width: 480, height: 270, channels: 3 } }).png().toBuffer();
        thumbnails[file] = 'data:image/png;base64,' + png.toString('base64');
      }
      return thumbnails;
    } finally { await page.close(); }
  } finally { proxy.close(); }
}
