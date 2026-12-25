import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyHtmlPreviewPath,
  HtmlPreviewStatusCache,
} from '../../src/artifacts/html-preview-status.js';
import {
  isOfflinePreviewableHtml,
  hasModuleScriptHtml,
  checkOfflinePreviewableHtml,
} from '../../src/artifacts/offline-preview.js';

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-offline-preview-'));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('isOfflinePreviewableHtml', () => {
  it('allows classic scripts, relative assets, data and http(s) references', () => {
    expect(isOfflinePreviewableHtml(`<!doctype html>
      <html><head>
        <link rel="stylesheet" href="./styles/main.css">
        <script src="assets/app.js"></script>
        <script src="https://cdn.example.com/library.js"></script>
        <script src="data:application/javascript,void 0"></script>
        <script src="#"></script>
        <script src="?"></script>
      </head>
      <body>
        <img src="images/cover.png" srcset="images/cover.png 1x, https://cdn.example.com/a.png 2x, data:image/png;base64,AAAA 3x">
        <video src="media/demo.mp4" poster="media/poster.jpg"></video>
        <div style="background-image: url('./bg.png')"></div>
      </body></html>`)).toBe(true);
  });

  it('rejects ES module scripts', () => {
    expect(isOfflinePreviewableHtml('<script type="module" src="app.js"></script>')).toBe(false);
    expect(isOfflinePreviewableHtml('<script type="MODULE">import "./app.js"</script>')).toBe(false);
    expect(hasModuleScriptHtml('<script type="MODULE">import "./app.js"</script>')).toBe(true);
    expect(checkOfflinePreviewableHtml('<script type="module" src="app.js"></script>')).toEqual({
      ok: false,
      moduleHtml: true,
    });
    expect(checkOfflinePreviewableHtml('<img src="/app.png">')).toEqual({
      ok: false,
      moduleHtml: false,
    });
  });

  it('rejects root-absolute, backslash, drive and file references', () => {
    expect(isOfflinePreviewableHtml('<script src="/assets/app.js"></script>')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="\\\\server\\share\\a.png">')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="C:/work/a.png">')).toBe(false);
    expect(isOfflinePreviewableHtml('<link href="file:///tmp/a.css" rel="stylesheet">')).toBe(false);
    expect(isOfflinePreviewableHtml('<iframe src="blob:https://example.com/id"></iframe>')).toBe(false);
    expect(isOfflinePreviewableHtml('<img srcset="/assets/a.png 1x">')).toBe(false);
  });

  it('rejects protocol-relative and unknown protocol references', () => {
    expect(isOfflinePreviewableHtml('<script src="//cdn.example.com/app.js"></script>')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="ftp://example.com/a.png">')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="%2Fassets/a.png">')).toBe(false);
  });

  it('checks inline CSS url() and @import references', () => {
    expect(isOfflinePreviewableHtml('<style>body{background:url(/assets/bg.png)}</style>')).toBe(false);
    expect(isOfflinePreviewableHtml('<style>@import "/assets/theme.css";</style>')).toBe(false);
    expect(isOfflinePreviewableHtml('<style>body{background:url(./bg.png)}</style>')).toBe(true);
    expect(isOfflinePreviewableHtml('<style>@import "https://fonts.example.com/a.css";</style>')).toBe(true);
  });

  it('checks SVG image references', () => {
    expect(isOfflinePreviewableHtml('<svg><image href="/assets/a.png"></image></svg>')).toBe(false);
    expect(isOfflinePreviewableHtml('<svg><feImage href="./a.png"></feImage></svg>')).toBe(true);
  });
});

describe('html preview path classification', () => {
  it('classifies output pages separately from checked pages regardless of source paths', () => {
    expect(classifyHtmlPreviewPath('preview-dist/index.html')).toBe('output');
    expect(classifyHtmlPreviewPath('dist/index.html')).toBe('output');
    expect(classifyHtmlPreviewPath('out/index.html')).toBe('output');
    expect(classifyHtmlPreviewPath('src/index.html')).toBe('check');
    expect(classifyHtmlPreviewPath('source/index.html')).toBe('check');
    expect(classifyHtmlPreviewPath('index.html')).toBe('check');
    expect(classifyHtmlPreviewPath('style.css')).toBeNull();
  });
});

describe('HtmlPreviewStatusCache', () => {
  it('checks a page once and reuses the answer until its size or mtime changes', async () => {
    const root = await temporaryRoot();
    const cache = new HtmlPreviewStatusCache(root);
    let reads = 0;
    const load = async () => {
      reads += 1;
      return Buffer.from('<script type="module" src="app.js"></script>');
    };

    await expect(cache.check('task:1', 'index.html', { size: 10, mtime: 1 }, load)).resolves.toEqual({
      ok: false,
      moduleHtml: true,
    });
    await expect(cache.check('task:1', 'index.html', { size: 10, mtime: 1 }, load)).resolves.toEqual({
      ok: false,
      moduleHtml: true,
    });
    expect(reads).toBe(1);
    await expect(cache.check('task:1', 'index.html', { size: 11, mtime: 1 }, load)).resolves.toEqual({
      ok: false,
      moduleHtml: true,
    });
    expect(reads).toBe(2);
  });

  it('persists results and fails open when a page cannot be read', async () => {
    const root = await temporaryRoot();
    const cache = new HtmlPreviewStatusCache(root);
    await cache.check('task:2', 'ok.html', { size: 3, mtime: 5 }, async () => Buffer.from('abc'));
    await cache.flush();

    const restored = new HtmlPreviewStatusCache(root);
    await expect(restored.check('task:2', 'ok.html', { size: 3, mtime: 5 }, async () => {
      throw new Error('must use the cache');
    })).resolves.toEqual({ ok: true, moduleHtml: false });
    await expect(restored.check('task:2', 'missing.html', { size: 3, mtime: 5 }, async () => null))
      .resolves.toEqual({ ok: true, moduleHtml: false });
  });
});
