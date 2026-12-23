'use strict';

const assert = require('assert');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const blobStore = require('../../../../app/utils/blob-store.js');
const BlobController = require('../../../../app/controller/api/blob');

function digest(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function controllerWithKnex(knexFactory) {
  const controller = Object.create(BlobController.prototype);
  controller.getKnex = () => knexFactory;
  return controller;
}

describe('test/app/controller/api/blob_manifest_type.test.js', () => {
  it('serves manifest-defined CSS, JS, JSON and font MIME types with a share token', async () => {
    const blobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blob-mime-'));
    blobStore.init(blobDir);
    try {
      const cases = [
        [ 'assets/style.css', 'text/css; charset=utf-8', Buffer.from('body{}') ],
        [ 'assets/app.js', 'text/javascript; charset=utf-8', Buffer.from('export{}') ],
        [ 'data/config.json', 'application/json; charset=utf-8', Buffer.from('{}') ],
        [ 'fonts/font.woff2', 'font/woff2', Buffer.from('wOF2font') ],
        [ 'fonts/font.woff', 'font/woff', Buffer.from('wOFFfont') ],
        [ 'fonts/font.ttf', 'font/ttf', Buffer.from('ttf-font') ],
        [ 'fonts/font.otf', 'font/otf', Buffer.from('otf-font') ],
      ];
      const entries = [];
      for (const [ filePath, , data ] of cases) {
        const blobDigest = digest(data);
        await blobStore.writeBlob(blobDigest, data);
        entries.push({ path: filePath, digest: blobDigest, size: data.length });
      }
      const duplicate = Buffer.from('shared-bytes');
      await blobStore.writeBlob(digest(duplicate), duplicate);
      entries.push({ path: 'readme.unknown', digest: digest(duplicate), size: duplicate.length });
      entries.push({ path: 'shared/style.css', digest: digest(duplicate), size: duplicate.length });

      const manifestBuffer = Buffer.from(JSON.stringify({ entries }));
      const manifestDigest = digest(manifestBuffer);
      await blobStore.writeBlob(manifestDigest, manifestBuffer);
      const controller = controllerWithKnex(() => {
        throw new Error('direct manifest lookup should not query the database');
      });

      for (const [ , expected, data ] of cases) {
        assert.strictEqual(
          await controller._manifestContentType(manifestDigest, digest(data)),
          expected
        );
      }
      assert.strictEqual(
        await controller._manifestContentType(manifestDigest, digest(duplicate)),
        'text/css; charset=utf-8'
      );
    } finally {
      await fs.rm(blobDir, { recursive: true, force: true });
    }
  });

  it('falls back to magic bytes when manifest lookup fails', async () => {
    const blobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blob-mime-fallback-'));
    blobStore.init(blobDir);
    try {
      const png = Buffer.from([ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ]);
      const pngDigest = digest(png);
      await blobStore.writeBlob(pngDigest, png);
      const failingKnex = () => ({
        join() { return this; },
        where() { return this; },
        first() { return Promise.reject(new Error('manifest unavailable')); },
      });
      const headers = {};
      const warnings = [];
      const ctx = {
        params: { workspaceId: 'ws', digest: pngDigest },
        query: { share_token: 'token' },
        logger: { warn(...args) { warnings.push(args); }, error() {} },
        set(name, value) { headers[name] = value; },
      };
      const controller = controllerWithKnex(failingKnex);
      controller.ctx = ctx;

      await controller.download();

      assert.strictEqual(ctx.status, undefined);
      assert.strictEqual(headers['content-type'], 'image/png');
      assert.strictEqual(warnings.length, 1);
      assert.deepStrictEqual(ctx.body, png);
    } finally {
      await fs.rm(blobDir, { recursive: true, force: true });
    }
  });

  it('keeps no-token behavior and recognizes font magic bytes as a safe fallback', async () => {
    const blobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blob-mime-tokenless-'));
    blobStore.init(blobDir);
    try {
      const css = Buffer.from('body{}');
      const cssDigest = digest(css);
      const font = Buffer.from('wOF2font');
      const fontDigest = digest(font);
      await Promise.all([
        blobStore.writeBlob(cssDigest, css),
        blobStore.writeBlob(fontDigest, font),
      ]);

      const headers = [];
      const ctx = {
        params: { workspaceId: 'ws', digest: cssDigest },
        query: {},
        logger: { warn() {}, error() {} },
        set(name, value) { headers.push([ name, value ]); },
      };
      const controller = controllerWithKnex(() => {
        throw new Error('tokenless reads must not query share links');
      });
      controller.ctx = ctx;
      await controller.download();
      assert.deepStrictEqual(headers, [
        [ 'content-type', 'application/octet-stream' ],
        [ 'content-length', String(css.length) ],
      ]);

      ctx.params.digest = fontDigest;
      headers.length = 0;
      await controller.download();
      assert.deepStrictEqual(headers, [
        [ 'content-type', 'font/woff2' ],
        [ 'content-length', String(font.length) ],
      ]);
    } finally {
      await fs.rm(blobDir, { recursive: true, force: true });
    }
  });

  it('keeps manifest MIME caches isolated by manifest digest', async () => {
    const blobDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blob-mime-isolation-'));
    blobStore.init(blobDir);
    try {
      const data = Buffer.from('same bytes');
      const dataDigest = digest(data);
      await blobStore.writeBlob(dataDigest, data);
      const firstManifestBuffer = Buffer.from(JSON.stringify({
        entries: [{ path: 'style.css', digest: dataDigest }],
      }));
      const secondManifestBuffer = Buffer.from(JSON.stringify({
        entries: [{ path: 'app.js', digest: dataDigest }],
      }));
      const firstManifest = digest(firstManifestBuffer);
      const secondManifest = digest(secondManifestBuffer);
      await Promise.all([
        blobStore.writeBlob(firstManifest, firstManifestBuffer),
        blobStore.writeBlob(secondManifest, secondManifestBuffer),
      ]);
      const controller = controllerWithKnex(() => {
        throw new Error('direct manifest lookup should not query the database');
      });

      assert.strictEqual(
        await controller._manifestContentType(firstManifest, dataDigest),
        'text/css; charset=utf-8'
      );
      assert.strictEqual(
        await controller._manifestContentType(secondManifest, dataDigest),
        'text/javascript; charset=utf-8'
      );
      assert.strictEqual(
        await controller._manifestContentType(firstManifest, dataDigest),
        'text/css; charset=utf-8'
      );
    } finally {
      await fs.rm(blobDir, { recursive: true, force: true });
    }
  });
});
