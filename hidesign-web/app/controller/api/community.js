'use strict';

const { createKnex } = require('../../utils/knex.js');
const blobStore = require('../../utils/blob-store.js');
const { generateShortId } = require('../../utils/ids.js');
const {
  normalizeUsername,
  oaSessionCookieFromRequest,
  validateOASession,
} = require('./himind_sso');
const crypto = require('node:crypto');

const Controller = require('egg').Controller;

function ok(data) { return { code: 0, msg: 'ok', data }; }
function fail(error) { return { code: -1, msg: 'FAIL', error }; }

function toIsoDate(value) {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

async function blobIsReferenced(db, digest) {
  const checks = [
    () => db('community_plugin_versions')
      .where('archive_digest', digest)
      .orWhere('manifest_digest', digest)
      .first(),
    () => db('community_plugins').where({ cover_digest: digest }).first(),
    () => db('community_publisher_profiles').where({ avatar_digest: digest }).first(),
    () => db('pending_version_uploads')
      .where('manifest_digest', digest)
      .orWhereRaw('? = ANY(missing_digests)', [digest])
      .first(),
    () => db('resource_versions').where({ manifest_digest: digest }).first(),
    () => db('resource_version_blobs').where({ digest }).first(),
    () => db('share_links').where({ html_digest: digest }).first(),
    () => db('workspace_blob_refs').where({ digest }).first(),
    () => db('team_projects').where({ cover_digest: digest }).first(),
  ];
  for (const check of checks) {
    if (await check()) return true;
  }
  return false;
}

class CommunityController extends Controller {
  getKnex() {
    if (!this._knex) {
      this._knex = createKnex(this.app.config.db);
    }
    return this._knex;
  }

  _archiveUrl(name, version) {
    const base = (this.app.config.community && this.app.config.community.publicApiBase) || this.ctx.origin;
    return base + '/hdw/api/community/plugins/' + encodeURIComponent(name) + '/versions/' + encodeURIComponent(version) + '/archive';
  }

  _coverUrl(digest) {
    const base = (this.app.config.community && this.app.config.community.publicApiBase) || this.ctx.origin;
    return base + '/hdw/api/community/cover/' + digest;
  }

  _avatarUrl(digest) {
    const base = (this.app.config.community && this.app.config.community.publicApiBase) || this.ctx.origin;
    return base + '/hdw/api/community/avatar/' + digest;
  }

  _parseJsonb(val) {
    if (!val) return undefined;
    if (typeof val === 'string') {
      try { return JSON.parse(val); } catch { return undefined; }
    }
    return val;
  }

  async marketplace() {
    const { ctx } = this;
    const tag = ctx.query.tag;
    const publisherUsername = ctx.query.publisher_username || ctx.query.username || '';
    try {
      const k = this.getKnex();
      let query = k('community_plugins as cp')
        .leftJoin('community_plugin_versions as cpv', 'cpv.id', 'cp.current_version_id')
        .leftJoin('community_publisher_profiles as cpp', 'cpp.username', 'cp.publisher_username')
        .select(
          'cp.id', 'cp.name', 'cp.source',
          'cp.publisher_username', 'cp.publisher_displayname', 'cp.publisher_github', 'cp.publisher_url',
          'cpp.avatar_digest as publisher_avatar_digest',
          'cp.homepage', 'cp.license',
          'cp.title', 'cp.title_i18n', 'cp.description', 'cp.description_i18n',
          'cp.icon', 'cp.tags', 'cp.capabilities_summary', 'cp.prompt', 'cp.cover_digest',
          'cp.status', 'cp.deleted_at', 'cp.current_version_id', 'cp.created_at', 'cp.updated_at',
          'cpv.design_notes', 'cpv.version as cv_version', 'cpv.archive_digest as cv_archive_digest',
          'cpv.archive_size as cv_archive_size', 'cpv.archive_integrity as cv_archive_integrity',
          'cpv.manifest_digest as cv_manifest_digest', 'cpv.created_at as cv_created_at',
        )
        .orderBy('cp.updated_at', 'desc');
      if (tag) {
        query = query.whereRaw('cp.tags @> ARRAY[?]', [tag]);
      }
      if (publisherUsername) {
        query = query.where('cp.publisher_username', publisherUsername);
      } else {
        query = query.whereNull('cp.deleted_at').where('cp.status', 'published');
      }
      const rows = await query;
      const statRows = rows.length > 0
        ? await k('community_resource_stats')
          .where('resource_type', 'project')
          .whereIn('resource_id', rows.map(row => row.name))
        : [];
      const statsById = new Map(statRows.map(row => [ row.resource_id, row ]));
      for (const row of rows) row.community_stats = statsById.get(row.name) || null;
      const plugins = rows.map(row => this._toMarketplaceEntry(row));
      const manifest = {
        $schema: 'https://open-design.dev/schemas/open-design.marketplace.v1.json',
        specVersion: '1.0.0',
        name: 'hdw-community',
        version: '1.0.0',
        owner: { name: 'HDW Community' },
        metadata: { description: 'Community plugins from HDW' },
        plugins,
      };
      ctx.body = ok(manifest);
    } catch (err) {
      ctx.logger.error('[hdw] community marketplace error:', err);
      ctx.body = fail(err.message);
    }
  }

  async detail() {
    const { ctx } = this;
    const name = ctx.params.name;
    try {
      const k = this.getKnex();
      const row = await k('community_plugins as cp')
        .leftJoin('community_plugin_versions as cpv', 'cpv.id', 'cp.current_version_id')
        .leftJoin('community_publisher_profiles as cpp', 'cpp.username', 'cp.publisher_username')
        .whereNull('cp.deleted_at')
        .where('cp.status', 'published')
        .where('cp.name', name)
        .select(
          'cp.id', 'cp.name', 'cp.source',
          'cp.publisher_username', 'cp.publisher_displayname', 'cp.publisher_github', 'cp.publisher_url',
          'cpp.avatar_digest as publisher_avatar_digest',
          'cp.homepage', 'cp.license',
          'cp.title', 'cp.title_i18n', 'cp.description', 'cp.description_i18n',
          'cp.icon', 'cp.tags', 'cp.capabilities_summary', 'cp.prompt', 'cp.cover_digest',
          'cp.status', 'cp.current_version_id', 'cp.created_at', 'cp.updated_at',
          'cpv.design_notes', 'cpv.version as cv_version', 'cpv.archive_digest as cv_archive_digest',
          'cpv.archive_size as cv_archive_size', 'cpv.archive_integrity as cv_archive_integrity',
          'cpv.manifest_digest as cv_manifest_digest', 'cpv.created_at as cv_created_at',
        )
        .first();
      if (!row) {
        ctx.body = fail('Plugin not found');
        return;
      }
      row.community_stats = await k('community_resource_stats')
        .where({ resource_type: 'project', resource_id: row.name })
        .first() || null;
      ctx.body = ok(this._toMarketplaceEntry(row));
    } catch (err) {
      ctx.logger.error('[hdw] community plugin detail error:', err);
      ctx.body = fail(err.message);
    }
  }

  async publish() {
    const { ctx } = this;
    const body = ctx.request.body || {};
    if (!body.name || !body.version || !body.archiveDigest) {
      ctx.body = fail('Missing required fields: name, version, archiveDigest');
      return;
    }
    if ((body.designNotes !== undefined && (typeof body.designNotes !== 'string' || body.designNotes.length > 8000))
      || (body.designWriteHash !== undefined && (typeof body.designWriteHash !== 'string' || !/^[a-f0-9]{64}$/.test(body.designWriteHash)))) {
      ctx.body = fail('Invalid design notes');
      return;
    }
    const publisherUsername = body.publisherUsername || body.username;
    if (!publisherUsername) {
      ctx.body = fail('Missing required field: publisherUsername');
      return;
    }
    try {
      const k = this.getKnex();
      // Resolve the publisher username from workspace_members when the
      // caller provides a workspace member ID. The member ID is the
      // reliable publisher identity (from x-od-workspace-member-id);
      // the SSO username may be absent or differ from the original.
      let effectivePublisherUsername = publisherUsername;
      if (body.publisherMemberId && body.publisherWorkspaceId) {
        const member = await k('workspace_members')
          .where({
            workspace_id: body.publisherWorkspaceId,
            workspace_member_id: body.publisherMemberId,
          })
          .select('username')
          .first();
        if (member?.username) {
          effectivePublisherUsername = member.username;
        }
      }
      const blob = await k('blobs').where({ digest: body.archiveDigest }).first();
      if (!blob) {
        ctx.body = fail('Archive blob not found. Upload the blob first via PUT /community/blobs/:digest');
        return;
      }
      const existing = await k('community_plugins')
        .whereRaw('name = ? AND deleted_at IS NULL', [body.name])
        .first();
      let recoverable = existing;
      if (!recoverable) {
        recoverable = await k('community_plugins')
          .where({ name: body.name, publisher_username: effectivePublisherUsername })
          .whereNotNull('deleted_at')
          .orderBy('updated_at', 'desc')
          .first();
      }
      if (!recoverable) {
        const otherDeleted = await k('community_plugins')
          .where({ name: body.name })
          .whereNotNull('deleted_at')
          .orderBy('updated_at', 'desc')
          .first();
        if (otherDeleted) {
          if (otherDeleted.publisher_username !== 'unknown') {
            ctx.body = fail('Only the original publisher can publish new versions');
            return;
          }
          recoverable = otherDeleted;
        }
      }
      if (recoverable) {
        // Allow a real publisher to claim a plugin whose original publisher
        // was 'unknown' (from a task-based publish that didn't pass publisher
        // params). Once claimed, the normal ownership check applies.
        if (recoverable.publisher_username !== effectivePublisherUsername
          && recoverable.publisher_username !== 'unknown') {
          ctx.body = fail('Only the original publisher can publish new versions');
          return;
        }
        const dupVersion = await k('community_plugin_versions')
          .where({ plugin_id: recoverable.id, version: body.version })
          .first();
        if (dupVersion) {
          if (dupVersion.archive_digest === body.archiveDigest) {
            const update = {
              status: 'published',
              deleted_at: null,
              updated_at: new Date(),
            };
            if (recoverable.publisher_username === 'unknown'
              && effectivePublisherUsername !== 'unknown') {
              update.publisher_username = effectivePublisherUsername;
            }
            await k('community_plugins')
              .where({ id: recoverable.id })
              .update(update);
            ctx.body = ok({
              pluginId: recoverable.id,
              versionId: dupVersion.id,
              name: body.name,
              version: body.version,
            });
            return;
          }
          ctx.body = fail('Version ' + body.version + ' already exists');
          return;
        }
      }
      const pluginId = recoverable ? recoverable.id : generateShortId();
      const versionId = crypto.randomUUID();
      await k.transaction(async trx => {
        if (recoverable) {
          const update = {
            status: 'published',
            deleted_at: null,
            updated_at: new Date(),
          };
          if (recoverable.publisher_username === 'unknown' && effectivePublisherUsername !== 'unknown') {
            update.publisher_username = effectivePublisherUsername;
          }
          if (body.title !== undefined) update.title = body.title;
          if (body.titleI18n !== undefined) update.title_i18n = JSON.stringify(body.titleI18n);
          if (body.description !== undefined) update.description = body.description;
          if (body.descriptionI18n !== undefined) update.description_i18n = JSON.stringify(body.descriptionI18n);
          if (body.icon !== undefined) update.icon = body.icon;
          if (body.tags !== undefined) update.tags = body.tags;
          const caps = body.capabilitiesSummary; if (caps !== undefined) update.capabilities_summary = caps;
          if (body.prompt !== undefined) update.prompt = body.prompt;
          if (body.homepage !== undefined) update.homepage = body.homepage;
          if (body.license !== undefined) update.license = body.license;
          if (body.publisherDisplayname !== undefined) update.publisher_displayname = body.publisherDisplayname;
          if (body.publisherGithub !== undefined) update.publisher_github = body.publisherGithub;
          if (body.publisherUrl !== undefined) update.publisher_url = body.publisherUrl;
          if (body.coverDigest !== undefined) update.cover_digest = body.coverDigest;
          await trx('community_plugins').where({ id: pluginId }).update(update);
        } else {
          await trx('community_plugins').insert({
            id: pluginId,
            name: body.name,
            source: 'hdw-community',
            publisher_username: effectivePublisherUsername,
            publisher_displayname: body.publisherDisplayname || null,
            publisher_github: body.publisherGithub || null,
            publisher_url: body.publisherUrl || null,
            homepage: body.homepage || null,
            license: body.license || null,
            title: body.title || null,
            title_i18n: body.titleI18n ? JSON.stringify(body.titleI18n) : null,
            description: body.description || null,
            description_i18n: body.descriptionI18n ? JSON.stringify(body.descriptionI18n) : null,
            icon: body.icon || null,
            tags: body.tags || ['project'],
            capabilities_summary: body.capabilitiesSummary || [],
            prompt: body.prompt || null,
            cover_digest: body.coverDigest || null,
          });
        }
        await trx('community_plugin_versions').insert({
          id: versionId,
          plugin_id: pluginId,
          version: body.version,
          archive_digest: body.archiveDigest,
          archive_size: body.archiveSize || blob.size,
          archive_integrity: body.archiveIntegrity || ('sha256-' + body.archiveDigest),
          manifest_digest: body.manifestDigest || null,
          changelog: body.changelog || null,
          design_notes: body.designNotes ?? null,
          design_write_hash: body.designNotes === undefined ? body.designWriteHash || null : null,
        });
        await trx('community_plugins')
          .where({ id: pluginId })
          .update({ current_version_id: versionId, updated_at: new Date() });
      });
      ctx.body = ok({ pluginId, versionId, name: body.name, version: body.version });
    } catch (err) {
      ctx.logger.error('[hdw] community publish error:', err);
      ctx.body = fail(err.message);
    }
  }

  // The capability is generated by the publishing daemon. Only its hash is
  // stored, and the conditional update consumes it atomically for this version.
  async completeDesignNotes() {
    const { ctx } = this;
    const { versionId, token, designNotes } = ctx.request.body || {};
    if (typeof versionId !== 'string' || !versionId || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)
      || typeof designNotes !== 'string' || !designNotes.trim() || designNotes.length > 8000) {
      ctx.body = fail('Invalid design notes');
      return;
    }
    const k = this.getKnex();
    const count = await k('community_plugin_versions')
      .where({ id: versionId, design_write_hash: crypto.createHash('sha256').update(token).digest('hex') })
      .whereNull('design_notes')
      .update({ design_notes: designNotes.trim(), design_write_hash: null });
    ctx.body = ok({ updated: count === 1 });
  }

  async uploadBlob() {
    const { ctx } = this;
    const digest = (ctx.params.digest || '').toLowerCase();
    if (!digest || !/^[0-9a-f]{64}$/.test(digest)) {
      ctx.body = fail('digest must be a 64-char hex sha256');
      return;
    }
    try {
      const chunks = [];
      for await (const chunk of ctx.req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const data = Buffer.concat(chunks);
      const actual = crypto.createHash('sha256').update(data).digest('hex');
      if (actual !== digest) {
        ctx.body = fail('digest mismatch: declared ' + digest + ', actual ' + actual);
        return;
      }
      await blobStore.writeBlob(digest, data);
      const k = this.getKnex();
      await k('blobs')
        .insert({ digest, size: data.length, storage_path: 'blob/' + digest })
        .onConflict('digest')
        .ignore();
      ctx.body = ok({ ok: true, digest, size: data.length });
    } catch (err) {
      ctx.logger.error('[hdw] community blob upload error:', err);
      ctx.body = fail(err.message);
    }
  }

  async syncPublisherAvatar() {
    const { ctx } = this;
    const username = normalizeUsername(ctx.params.username);
    const avatarDigest = typeof ctx.request.body?.avatarDigest === 'string'
      ? ctx.request.body.avatarDigest.trim().toLowerCase()
      : '';
    if (!username || !/^[a-z0-9._-]{2,100}$/.test(username)) {
      ctx.status = 400;
      ctx.body = fail('username is invalid');
      return;
    }
    if (!/^[0-9a-f]{64}$/.test(avatarDigest)) {
      ctx.status = 400;
      ctx.body = fail('avatarDigest must be a 64-char hex sha256');
      return;
    }
    try {
      await validateOASession(oaSessionCookieFromRequest(ctx), username);
    } catch (err) {
      ctx.logger.warn('[hdw] community avatar OA session validation failed: %s', err.message);
      ctx.status = 401;
      ctx.body = fail('OA session is invalid');
      return;
    }
    try {
      const k = this.getKnex();
      const blob = await k('blobs').where({ digest: avatarDigest }).first();
      if (!blob || !(await blobStore.exists(avatarDigest))) {
        ctx.status = 400;
        ctx.body = fail('Avatar blob not found');
        return;
      }
      await k('community_publisher_profiles')
        .insert({ username, avatar_digest: avatarDigest })
        .onConflict('username')
        .merge({ avatar_digest: avatarDigest, updated_at: new Date() });
      ctx.body = ok({ synced: true });
    } catch (err) {
      ctx.logger.error('[hdw] community avatar sync error:', err);
      ctx.body = fail(err.message);
    }
  }

  async downloadArchive() {
    const { ctx } = this;
    const name = ctx.params.name;
    const version = ctx.params.version;
    try {
      const k = this.getKnex();
      // Soft-deleted plugins stay out of the public catalog, but their
      // publisher's client still needs the archive to keep the withdrawn
      // version previewable. Prefer an active row; a deleted row is only
      // served after the OA session is verified to belong to its publisher.
      const rows = await k('community_plugin_versions as cpv')
        .join('community_plugins as cp', 'cp.id', 'cpv.plugin_id')
        .where('cp.status', 'published')
        .where('cp.name', name)
        .where('cpv.version', version)
        .where('cpv.yanked', false)
        .select('cpv.archive_digest', 'cp.deleted_at', 'cp.publisher_username');
      const row = rows.find((candidate) => candidate.deleted_at == null) ?? rows[0];
      if (!row) {
        ctx.status = 404;
        ctx.body = { error: 'not_found', message: 'Plugin version not found' };
        return;
      }
      if (row.deleted_at != null) {
        let publisher = null;
        try {
          publisher = await validateOASession(
            oaSessionCookieFromRequest(ctx),
            normalizeUsername(row.publisher_username),
          );
        } catch { /* Not the publisher: keep the withdrawn archive private. */ }
        if (!publisher) {
          ctx.status = 404;
          ctx.body = { error: 'not_found', message: 'Plugin version not found' };
          return;
        }
      }
      if (!(await blobStore.exists(row.archive_digest))) {
        ctx.status = 404;
        ctx.body = { error: 'not_found', message: 'Archive blob not found on disk' };
        return;
      }
      const data = await blobStore.readBlob(row.archive_digest);
      ctx.set('content-type', 'application/octet-stream');
      ctx.set('content-length', String(data.length));
      ctx.body = data;
    } catch (err) {
      ctx.logger.error('[hdw] community archive download error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  async downloadCover() {
    const { ctx } = this;
    const digest = (ctx.params.digest || '').toLowerCase();
    if (!digest || !/^[0-9a-f]{64}$/.test(digest)) {
      ctx.status = 400;
      ctx.body = { error: 'bad_request', message: 'digest must be a 64-char hex sha256' };
      return;
    }
    try {
      if (!(await blobStore.exists(digest))) {
        ctx.status = 404;
        ctx.body = { error: 'not_found', message: 'Cover blob not found on disk' };
        return;
      }
      const original = await blobStore.readBlob(digest);
      const thumbnail = ctx.query.variant === 'thumbnail';
      const data = thumbnail
        ? await require('sharp')(original).resize(120, 90, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer()
        : original;
      ctx.set('content-type', thumbnail ? 'image/webp' : 'image/png');
      ctx.set('content-length', String(data.length));
      ctx.set('cache-control', 'public, max-age=86400');
      ctx.body = data;
    } catch (err) {
      ctx.logger.error('[hdw] community cover download error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  async downloadAvatar() {
    const { ctx } = this;
    const digest = (ctx.params.digest || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(digest)) {
      ctx.status = 400;
      ctx.body = { error: 'bad_request', message: 'digest must be a 64-char hex sha256' };
      return;
    }
    try {
      if (!(await blobStore.exists(digest))) {
        ctx.status = 404;
        ctx.body = { error: 'not_found', message: 'Avatar blob not found on disk' };
        return;
      }
      const data = await blobStore.readBlob(digest);
      let contentType = 'application/octet-stream';
      if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) contentType = 'image/jpeg';
      else if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([ 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a ]))) contentType = 'image/png';
      else if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP') contentType = 'image/webp';
      else if (data.length >= 6 && (data.subarray(0, 6).toString('ascii') === 'GIF87a' || data.subarray(0, 6).toString('ascii') === 'GIF89a')) contentType = 'image/gif';
      if (contentType === 'application/octet-stream') {
        ctx.status = 415;
        ctx.body = { error: 'unsupported_media_type', message: 'Avatar blob is not a supported image' };
        return;
      }
      ctx.set('content-type', contentType);
      ctx.set('content-length', String(data.length));
      ctx.set('cache-control', 'public, max-age=31536000, immutable');
      ctx.body = data;
    } catch (err) {
      ctx.logger.error('[hdw] community avatar download error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  async remove() {
    const { ctx } = this;
    const name = ctx.params.name;
    const publisherUsername = ctx.query.publisherUsername || ctx.query.username;
    const permanent = ctx.query.permanent === 'true' || ctx.query.permanent === '1';
    if (!publisherUsername) {
      ctx.body = fail('Missing required query: publisherUsername');
      return;
    }
    try {
      const k = this.getKnex();
      const owned = await k('community_plugins')
        .where({ name, publisher_username: publisherUsername })
        .orderBy('updated_at', 'desc')
        .select('id', 'cover_digest', 'deleted_at', 'status');

      if (!permanent) {
        const active = owned.find(row => row.deleted_at == null);
        if (active) {
          const deletedAt = new Date();
          await k('community_plugins')
            .where({ id: active.id })
            .update({ deleted_at: deletedAt, updated_at: deletedAt });
          ctx.body = ok({ deleted: true, deletedAt: deletedAt.toISOString() });
          return;
        }
        const deleted = owned.find(row => row.deleted_at != null);
        if (deleted) {
          ctx.body = ok({
            deleted: true,
            alreadyDeleted: true,
            deletedAt: toIsoDate(deleted.deleted_at),
          });
          return;
        }
        ctx.body = fail('Plugin not found');
        return;
      }

      if (owned.length === 0) {
        const sameName = await k('community_plugins')
          .where({ name })
          .first();
        if (sameName) {
          ctx.body = fail('Plugin not found');
          return;
        }
        ctx.body = ok({ deleted: true, alreadyDeleted: true });
        return;
      }

      const removedDigests = await k.transaction(async trx => {
        const pluginIds = owned.map(row => row.id);
        const versions = await trx('community_plugin_versions')
          .whereIn('plugin_id', pluginIds)
          .select('archive_digest', 'manifest_digest');
        const digests = new Set();
        for (const row of owned) {
          if (row.cover_digest) digests.add(row.cover_digest);
        }
        for (const row of versions) {
          if (row.archive_digest) digests.add(row.archive_digest);
          if (row.manifest_digest) digests.add(row.manifest_digest);
        }

        await trx('community_plugins')
          .whereIn('id', pluginIds)
          .update({ current_version_id: null });
        await trx('community_plugin_versions').whereIn('plugin_id', pluginIds).del();
        await trx('community_plugins').whereIn('id', pluginIds).del();
        const remaining = await trx('community_plugins').where({ name }).first();
        if (!remaining) {
          await trx('community_resource_stats')
            .where({ resource_type: 'project', resource_id: name })
            .del();
          await trx('community_resource_actor_stats')
            .where({ resource_type: 'project', resource_id: name })
            .del();
        }

        const unreferenced = [];
        for (const digest of digests) {
          if (await blobIsReferenced(trx, digest)) continue;
          await trx('blobs').where({ digest }).del();
          unreferenced.push(digest);
        }
        return unreferenced;
      });

      const cleanupResults = await Promise.allSettled(
        removedDigests.map(digest => blobStore.removeBlob(digest)),
      );
      cleanupResults.forEach((result, index) => {
        if (result.status === 'rejected') {
          ctx.logger.error(
            '[hdw] community plugin blob cleanup failed:',
            removedDigests[index],
            result.reason,
          );
        }
      });
      ctx.body = ok({ deleted: true });
    } catch (err) {
      ctx.logger.error('[hdw] community plugin delete error:', err);
      ctx.body = fail(err.message);
    }
  }

  _toMarketplaceEntry(row) {
    const name = row.name;
    const version = row.cv_version;
    return {
      name: name,
      source: row.source || 'hdw-community',
      version: version || '',
      dist: {
        archive: version ? this._archiveUrl(name, version) : undefined,
        integrity: row.cv_archive_integrity || undefined,
        manifestDigest: row.cv_manifest_digest || undefined,
      },
      publisher: {
        id: row.publisher_username,
        displayName: row.publisher_displayname || undefined,
        github: row.publisher_github || undefined,
        url: row.publisher_url || undefined,
        avatarUrl: row.publisher_avatar_digest ? this._avatarUrl(row.publisher_avatar_digest) : undefined,
      },
      homepage: row.homepage || undefined,
      license: row.license || undefined,
      tags: row.tags || [],
      title: row.title || undefined,
      title_i18n: this._parseJsonb(row.title_i18n),
      description: row.description || undefined,
      description_i18n: this._parseJsonb(row.description_i18n),
      icon: row.icon || undefined,
      capabilitiesSummary: row.capabilities_summary || [],
      prompt: row.prompt || undefined,
      designNotes: row.design_notes || undefined,
      coverUrl: row.cover_digest ? this._coverUrl(row.cover_digest) : undefined,
      communityId: row.id,
      publicationId: row.id,
      versionId: row.current_version_id || undefined,
      status: row.status,
      deletedAt: toIsoDate(row.deleted_at) || null,
      publishedAt: row.cv_created_at || row.updated_at || row.created_at || undefined,
      updatedAt: row.updated_at || undefined,
      previewCount: Number(row.community_stats?.preview_count || 0),
      previewUserCount: Number(row.community_stats?.preview_user_count || 0),
      actionCount: Number(row.community_stats?.action_count || 0),
      actionUserCount: Number(row.community_stats?.action_user_count || 0),
    };
  }
}

module.exports = CommunityController;
