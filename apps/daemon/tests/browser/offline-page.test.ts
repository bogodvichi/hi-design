import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  OFFLINE_PAGE_MAX_BYTES, captureOfflinePage, toOfflineHtmlDocument,
} from '../../src/browser/offline-page.js';
import { createBrowserSessionService, findBrowserExecutable } from '../../src/browser-sessions.js';
import { closeStaticPreviewServer, startStaticPreviewServer } from '../../src/services/static-preview-server.js';

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

it('accepts a document whose assets are data URLs or file-relative paths', () => {
  const html = toOfflineHtmlDocument(`<!doctype html><html><head>
<style>body { background: url("data:image/png;base64,AAAA"); }</style></head>
<body><script src="./app.js"></script><img src="data:image/png;base64,AAAA"><img src="./logo.png"></body></html>`);
  expect(html.toString('utf8').startsWith('<!doctype html>')).toBe(true);
});

it('adds a doctype to a fragment and keeps an existing doctype', () => {
  expect(toOfflineHtmlDocument('<body><p>ok</p></body>').toString('utf8'))
    .toBe('<!doctype html>\n<body><p>ok</p></body>');
  expect(toOfflineHtmlDocument('\n  <!doctype html><html><body>ok</body></html>').toString('utf8'))
    .toBe('<!doctype html><html><body>ok</body></html>');
});

it('rejects a document that still needs a server', () => {
  expect(() => toOfflineHtmlDocument('<!doctype html><script type="module" src="./main.js"></script>'))
    .toThrow(/classic scripts/);
  expect(() => toOfflineHtmlDocument('<!doctype html><img src="/assets/logo.png">'))
    .toThrow(/file-relative/);
  expect(() => toOfflineHtmlDocument('<!doctype html><style>body{background:url("/bg.png")}</style>'))
    .toThrow(/file-relative/);
  expect(() => toOfflineHtmlDocument('<!doctype html><link rel="stylesheet" href="/style.css">'))
    .toThrow(/file-relative/);
});

it('refuses a page beyond the offline document ceiling', () => {
  expect(() => toOfflineHtmlDocument('a'.repeat(OFFLINE_PAGE_MAX_BYTES + 1)))
    .toThrow('Offline page is larger than 64 MiB');
});

it('never captures anything that is not a local preview URL', async () => {
  const browser = {
    create: async () => { throw new Error('must not start a browser'); },
    close: async () => false,
    shutdownActive: async () => {},
  };
  for (const url of ['https://example.com/orders', 'file:///tmp/index.html', 'http://192.168.0.2:3000/']) {
    await expect(captureOfflinePage(browser, url)).rejects.toThrow('Offline capture requires a local preview URL');
  }
});

it.runIf(process.env.OD_TEST_SYSTEM_BROWSER === '1' && findBrowserExecutable() !== null)(
  'inlines legacy Git styles and their relative assets without a public resource copy',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'legacy-offline-'));
    const browser = createBrowserSessionService();
    const alias = `od-resources/git-${'c'.repeat(64)}/样式`;
    try {
      await writeFile(path.join(root, 'index.html'), `<link rel="stylesheet" href="/${alias}/theme.css"><p>Preview</p>`);
      const preview = await startStaticPreviewServer({
        root, spa: false, legacyGitResources: true,
        readResource: async file => {
          if (file === `.${alias}/theme.css`) return { buffer: Buffer.from('p{background:url("./bg.png")}'), mime: 'text/css' };
          if (file === `.${alias}/bg.png`) return { buffer: pixel, mime: 'image/png' };
          return null;
        },
      });
      try {
        const result = await captureOfflinePage(browser, preview.origin);
        expect(result.skipped).toEqual([]);
        expect(result.html.toString()).toContain(`data:image/png;base64,${pixel.toString('base64')}`);
        expect(result.html.toString()).not.toContain('/od-resources/');
      } finally {
        await closeStaticPreviewServer(preview.server);
      }
    } finally {
      await browser.shutdownActive();
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Orders</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<h1 id="heading">loading</h1>
<img id="logo" src="/logo.png" alt="logo">
<a id="detail" href="/orders/1">Order 1</a>
<form action="/submit" method="post"><input id="note" name="note" value="initial"><button type="submit">Save</button></form>
<iframe id="frame" src="/frame" title="frame"></iframe>
<script>
  document.querySelector('#heading').textContent = 'rendered orders';
  document.querySelector('#note').value = 'typed';
</script>
</body>
</html>`;

it.runIf(process.env.OD_TEST_SYSTEM_BROWSER === '1' && findBrowserExecutable() !== null)(
  'converts a rendered local preview page into an offline document',
  async () => {
    const server = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/orders') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(page);
      } else if (url === '/style.css') {
        res.writeHead(200, { 'Content-Type': 'text/css; charset=utf-8' });
        res.end('body { background: url("/bg.png"); }');
      } else if (url === '/bg.png' || url === '/logo.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(pixel);
      } else if (url === '/frame') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><p id="frame-text">frame content</p></body></html>');
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('missing');
      }
    });
    const browser = createBrowserSessionService();
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No test port');
      const capture = await captureOfflinePage(browser, `http://127.0.0.1:${address.port}/orders`);
      const text = capture.html.toString('utf8');
      // The snapshot keeps the rendered DOM, not the script that produced it.
      expect(text).toContain('rendered orders');
      expect(text).toContain('value="typed"');
      expect(text).not.toContain('<script');
      // Stylesheet, background, image, and the same-origin frame are inlined.
      expect(text).not.toContain('<link');
      expect(text).not.toContain('src="/logo.png"');
      expect(text).toContain('data:image/png;base64,');
      expect(text).toContain('srcdoc=');
      expect(text).toContain('frame content');
      // Navigation is neutralized instead of pointing at a dead origin.
      expect(text).toContain('data-od-offline-href="/orders/1"');
      expect(text).toContain('data-od-offline-action="/submit"');
      expect(capture.inlined).toBeGreaterThanOrEqual(3);
      expect(capture.skipped).toEqual([]);
    } finally {
      await browser.shutdownActive();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  },
  60_000,
);
