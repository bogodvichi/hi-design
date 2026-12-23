'use strict';

const { createKnex } = require('../../utils/knex.js');
const blobStore = require('../../utils/blob-store.js');
const crypto = require('node:crypto');
const path = require('node:path');

const Controller = require('egg').Controller;

const MIME_BY_EXTENSION = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}));
const MANIFEST_TYPE_CACHE_LIMIT = 64;
const MANIFEST_TYPE_ENTRY_LIMIT = 4096;
const manifestTypeCache = new Map();

function contentTypeForPath(filePath) {
  if (typeof filePath !== 'string') return null;
  return MIME_BY_EXTENSION.get(path.posix.extname(filePath).toLowerCase()) || null;
}

function cacheManifestTypes(manifestDigest, entries) {
  const byDigest = new Map();
  const sorted = entries
    .filter(entry => entry && /^[0-9a-f]{64}$/i.test(String(entry.digest || '')))
    .map(entry => ({
      digest: String(entry.digest).toLowerCase(),
      path: String(entry.path || ''),
      type: contentTypeForPath(entry.path),
    }))
    .filter(entry => entry.type)
    .sort((left, right) => left.path.localeCompare(right.path));
  for (const entry of sorted) {
    if (!byDigest.has(entry.digest)) byDigest.set(entry.digest, entry.type);
    if (byDigest.size >= MANIFEST_TYPE_ENTRY_LIMIT) break;
  }

  if (manifestTypeCache.has(manifestDigest)) manifestTypeCache.delete(manifestDigest);
  manifestTypeCache.set(manifestDigest, byDigest);
  while (manifestTypeCache.size > MANIFEST_TYPE_CACHE_LIMIT) {
    manifestTypeCache.delete(manifestTypeCache.keys().next().value);
  }
  return byDigest;
}

// Blob endpoints: upload (PUT) and download (GET).
//
// Blobs are content-addressed: the digest in the URL path is the sha256 of
// the blob content. The server verifies this on upload and rejects mismatches.
//
// The upload route receives raw binary (application/octet-stream), not JSON.
// We read the raw body from ctx.req since Egg's body parser skips non-JSON
// content types.

class BlobController extends Controller {
 getKnex() {
   if (!this._knex) {
     this._knex = createKnex(this.app.config.db);
   }
   return this._knex;
 }

  // Detect content-type from magic bytes so images render correctly
  // even when loaded via CSS url() or strict content-type contexts.
  _detectContentType(data) {
    if (data.length >= 4) {
      // PNG: 89 50 4E 47
      if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
      // JPEG: FF D8 FF
      if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
      // GIF: 47 49 46 38
      if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x38) return 'image/gif';
      // WebP: 52 49 46 46 ?? ?? ?? ?? 57 45 42 50
      if (data.length >= 12 && data[0] === 0x52 && data[1] === 0x49 && data[2] === 0x46 && data[3] === 0x46 &&
          data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) return 'image/webp';
      // SVG / XML: 3C 3F 78 6D 6C or 3C 73 76 67
      if (data[0] === 0x3c && data[1] === 0x3f) return 'image/svg+xml';
      if (data[0] === 0x3c && data[1] === 0x73 && data[2] === 0x76 && data[3] === 0x67) return 'image/svg+xml';
      // Fonts: wOFF, wOF2, TTF, OTTO (OpenType).
      if (data[0] === 0x77 && data[1] === 0x4f && data[2] === 0x46 && data[3] === 0x46) return 'font/woff';
      if (data[0] === 0x77 && data[1] === 0x4f && data[2] === 0x46 && data[3] === 0x32) return 'font/woff2';
      if (data[0] === 0x00 && data[1] === 0x01 && data[2] === 0x00 && data[3] === 0x00) return 'font/ttf';
      if (data[0] === 0x4f && data[1] === 0x54 && data[2] === 0x54 && data[3] === 0x4f) return 'font/otf';
      if (data[0] === 0x74 && data[1] === 0x72 && data[2] === 0x75 && data[3] === 0x65) return 'font/ttf';
    }
    return 'application/octet-stream';
  }

  async _shareManifestDigest(workspaceId, token) {
    if (!token) return null;
    const version = await this.getKnex()('share_links as sl')
      .join('resource_versions as rv', 'rv.id', 'sl.version_id')
      .where({ 'sl.token': token, 'sl.workspace_id': workspaceId })
      .first('rv.manifest_digest');
    return version && version.manifest_digest ? version.manifest_digest : null;
  }

  async _manifestContentType(manifestDigest, digest) {
    if (!manifestDigest) return null;
    const normalizedDigest = String(digest).toLowerCase();
    let types = manifestTypeCache.get(manifestDigest);
    if (types) {
      manifestTypeCache.delete(manifestDigest);
      manifestTypeCache.set(manifestDigest, types);
    } else {
      const manifest = JSON.parse(
        (await blobStore.readBlob(manifestDigest)).toString('utf8')
      );
      types = cacheManifestTypes(
        manifestDigest,
        Array.isArray(manifest.entries) ? manifest.entries : []
      );
    }
    return types.get(normalizedDigest) || null;
  }

 // ---- Upload: PUT /api/workspaces/:ws/blobs/:digest ----
  async upload() {
    const { ctx } = this;
    const workspaceId = ctx.params.workspaceId;
    const digest = (ctx.params.digest || '').toLowerCase();

    if (!digest || !/^[0-9a-f]{64}$/.test(digest)) {
      ctx.status = 400;
      ctx.body = { error: 'invalid_digest', message: 'digest must be a 64-char hex sha256' };
      return;
    }

    try {
      // Collect raw body from the stream.
      const chunks = [];
      for await (const chunk of ctx.req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const data = Buffer.concat(chunks);

      // Verify digest.
      const actual = crypto.createHash('sha256').update(data).digest('hex');
      if (actual !== digest) {
        ctx.status = 400;
        ctx.body = { error: 'digest_mismatch', message: `declared ${digest}, actual ${actual}` };
        return;
      }

      // Write to disk.
      await blobStore.writeBlob(digest, data);

      // Record in blobs table and workspace_blob_refs.
      const k = this.getKnex();
      await k('blobs')
        .insert({ digest, size: data.length, storage_path: `blob/${digest}` })
        .onConflict('digest')
        .ignore();
      await k('workspace_blob_refs')
        .insert({ workspace_id: workspaceId, digest })
        .onConflict()
        .ignore();

      ctx.status = 201;
      ctx.body = { ok: true, digest, size: data.length };
    } catch (err) {
      ctx.logger.error('[hdw] blob upload error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  // ---- Download: GET /api/workspaces/:ws/blobs/:digest ----
  async download() {
    const { ctx } = this;
    const digest = (ctx.params.digest || '').toLowerCase();

    if (!digest || !/^[0-9a-f]{64}$/.test(digest)) {
      ctx.status = 400;
      ctx.body = { error: 'invalid_digest', message: 'digest must be a 64-char hex sha256' };
      return;
    }

    try {
      if (!(await blobStore.exists(digest))) {
        ctx.status = 404;
        ctx.body = { error: 'not_found', message: 'blob not found' };
        return;
      }

     const data = await blobStore.readBlob(digest);
     let contentType = null;
     if (ctx.query.share_token) {
       try {
         const manifestDigest = await this._shareManifestDigest(ctx.params.workspaceId, ctx.query.share_token);
         contentType = await this._manifestContentType(manifestDigest, digest);
       } catch (err) {
         ctx.logger.warn('[hdw] blob manifest content-type fallback:', err);
       }
     }
     ctx.set('content-type', contentType || this._detectContentType(data));
     ctx.set('content-length', String(data.length));
      ctx.body = data;
    } catch (err) {
      ctx.logger.error('[hdw] blob download error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }
}

module.exports = BlobController;
