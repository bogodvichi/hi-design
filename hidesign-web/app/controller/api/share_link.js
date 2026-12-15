'use strict';

const { createKnex } = require('../../utils/knex.js');
const blobStore = require('../../utils/blob-store.js');
const { generateShortId } = require('../../utils/ids.js');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const { URL } = require('node:url');
const { WORKSPACE_OVERVIEW_SHARE_TARGET, workspaceOverviewPreparedHtmlPath } = require('../../../../packages/contracts/src/api/workspace-overview.ts');
const { viewWorkspaceOverviewShare, serveWorkspaceOverviewShareFile } = require('../../utils/workspace-overview.ts');

const { readPreviewTemplate } = require('../../utils/preview-template.ts');

const Controller = require('egg').Controller;

const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

// Share link endpoints: generate, view, get, revoke.
//
// A share link is a public-facing preview shell around a project's materialized
// artifact tree. The generated shell HTML is stored as a blob so it remains
// addressable by the stable share token.
//
// Flow:
//   1. Look up team_projects row for projectId+workspaceId.
//   2. Resolve the published version (last_synced_version_id or
//      resource_refs published ref).
//   3. Read the manifest blob -> get entries [{path, digest, size}].
//   4. Rebuild the complete artifact tree under the public static directory,
//      preserving manifest paths so nested JS/JSON/image/CSS references work.
//   5. Inject each HTML entry's static URL into preview_template.html.
//   6. Store the generated HTML as a blob, upsert share_links row.
//   7. Return the share URL.

function ok(data) { return { code: 0, msg: 'ok', data }; }
function fail(error) { return { code: -1, msg: 'FAIL', error }; }

function readPreviewData(html) {
  const files = html.match(/var HTML_FILES = \/\*HTML_FILES_DATA\*\/(\[[^\r\n]*\]);\r?\n\s*var PROJECT_ID/);
  if (!files) return null;
  const comments = html.match(/var COMMENTS_DATA = \/\*COMMENTS_DATA\*\/(\[[^\r\n]*\]);\r?\n\s*(?:var MEMBER_AVATARS|\(function)/);
  return { files: JSON.parse(files[1]), comments: comments ? JSON.parse(comments[1]) : [] };
}

function scriptJson(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
}

function pathExists(target) {
  return fs.access(target).then(() => true, () => false);
}

function hasControlCharacter(value) {
  for (let index = 0; index < value.length; index += 1) {
    const charCode = value.charCodeAt(index);
    if (charCode < 32 || charCode === 127) return true;
  }
  return false;
}

function validManifestPath(value) {
  if (typeof value !== 'string' || !value || value.length > 512) return false;
  if (value.startsWith('/') || value.endsWith('/')) return false;
  const segments = value.split('/');
  return segments.every(segment => (
    segment
    && segment !== '.'
    && segment !== '..'
    && !/[:\\]/.test(segment)
    && !hasControlCharacter(segment)
  ));
}

function isDirectoryActivationError(err) {
  return err && [ 'EPERM', 'EACCES', 'EBUSY' ].includes(err.code);
}

class ShareLinkController extends Controller {
  getKnex() {
    if (!this._knex) {
      this._knex = createKnex(this.app.config.db);
    }
    return this._knex;
  }

  _normalizePublicBase(value) {
    if (typeof value !== 'string') return null;
    const candidate = value.trim();
    if (!candidate) return null;

    try {
      const parsed = new URL(candidate);
      if (![ 'http:', 'https:' ].includes(parsed.protocol)) return null;
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
      const pathname = parsed.pathname.replace(/\/+$/, '');
      return parsed.origin + pathname;
    } catch (_err) {
      return null;
    }
  }

  _publicBase(requestedBase) {
    return this._normalizePublicBase(requestedBase)
      || this._normalizePublicBase(this.app.config.community && this.app.config.community.publicApiBase)
      || this._normalizePublicBase(this.ctx.origin);
  }

  _blobUrl(workspaceId, digest) {
    // Use a relative path so blob URLs resolve against whichever origin
    // serves the share page, rather than being pinned to publicApiBase.
    // The share page is always at {base}/hdw/share/{token}, so
    // ../api/workspaces/... resolves to {base}/hdw/api/workspaces/...
    return '../api/workspaces/' + encodeURIComponent(workspaceId) + '/blobs/' + digest;
  }

  _shareBaseUrl(publicBase) {
    return this._publicBase(publicBase) + '/hdw/share';
  }

  async _publishedPreviewLocation(token) {
    // Local development can see published link records without their preview bytes.
    const { config } = this.app;
    if (config.env !== 'local') return null;
    const base = this._normalizePublicBase(config.community?.sharePreviewFallbackBase);
    if (!base?.startsWith('https://')) return null;
    const location = new URL(base + '/hdw/share/' + encodeURIComponent(token));
    if (location.origin === this.ctx.origin) return null;
    const page = this.ctx.query.page;
    if (typeof page === 'string' && /^[1-9]\d{0,8}$/.test(page)) {
      location.searchParams.set('page', page);
    }
    try {
      const response = await fetch(location, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(3000),
      });
      return response.ok && response.headers.get('content-type')?.startsWith('text/html')
        ? location.href
        : null;
    } catch {
      return null;
    }
  }

  _staticProjectRoot(projectId) {
    if (!SHARE_ID_PATTERN.test(projectId)) {
      throw new Error('Invalid project_id for static preview');
    }
    const projectsRoot = path.join(
      this.app.baseDir, 'app', 'public', 'webresources', 'projects'
    );
    const projectRoot = path.join(projectsRoot, projectId);
    if (path.relative(projectsRoot, projectRoot).startsWith('..')) {
      throw new Error('Invalid static project path');
    }
    return projectRoot;
  }

  _staticTargetPath(projectRoot, manifestPath) {
    if (!validManifestPath(manifestPath)) {
      throw new Error(`Invalid artifact path: ${manifestPath}`);
    }
    const target = path.join(projectRoot, ...manifestPath.split('/'));
    const relative = path.relative(projectRoot, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error(`Invalid artifact path: ${manifestPath}`);
    }
    return target;
  }

  async _rebuildStaticProject(projectId, entries, entryMap) {
    const projectRoot = this._staticProjectRoot(projectId);
    const projectsRoot = path.dirname(projectRoot);
    const buildId = [
      Date.now().toString(36),
      crypto.randomBytes(6).toString('hex'),
    ].join('-');
    const buildRoot = path.join(projectsRoot, `.rebuild-${projectId}-${buildId}`);
    const backupRoot = path.join(projectsRoot, `.backup-${projectId}-${buildId}`);
    let projectRenamed = false;
    let buildInstalled = false;
    let backupCreated = false;

    try {
      await fs.mkdir(buildRoot, { recursive: true });
      for (const entry of entries) {
        if (!validManifestPath(entry.path) || !SHA256_PATTERN.test(entry.digest)) {
          throw new Error(`Invalid artifact entry: ${entry.path}`);
        }
        const target = this._staticTargetPath(buildRoot, entry.path);
        const prepared = /\.html?$/i.test(entry.path)
          ? entryMap.get(workspaceOverviewPreparedHtmlPath(entry.path))
          : undefined;
        let output;
        if (prepared) {
          if (!SHA256_PATTERN.test(prepared.digest)) {
            throw new Error(`Invalid artifact entry: ${prepared.path}`);
          }
          // The standalone HTML already embeds the runtime. Keep its bytes and
          // install it at the source page path so existing page URLs still work.
          output = await blobStore.readBlob(prepared.digest);
        } else {
          const content = await blobStore.readBlob(entry.digest);
          output = this._artifactForStatic(entry, content, entryMap);
        }
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, output);
      }

      backupCreated = await pathExists(projectRoot);
      if (!backupCreated) {
        try {
          await fs.rename(buildRoot, projectRoot);
          projectRenamed = true;
          return projectRoot;
        } catch (err) {
          if (!isDirectoryActivationError(err)) throw err;
          await this._installStaticProject(buildRoot, projectRoot, entries);
          buildInstalled = true;
          return projectRoot;
        }
      }

      let oldProjectRenamed = false;
      try {
        try {
          await fs.rename(projectRoot, backupRoot);
          oldProjectRenamed = true;
        } catch (err) {
          if (!isDirectoryActivationError(err)) throw err;

          // Windows may hold the current directory while Egg serves it. Keep
          // the current tree and replace its contents instead of swapping roots.
          await this._installStaticProject(buildRoot, projectRoot, entries);
          buildInstalled = true;
          return projectRoot;
        }

        try {
          await fs.rename(buildRoot, projectRoot);
          projectRenamed = true;
        } catch (err) {
          if (!isDirectoryActivationError(err)) throw err;
          await fs.rename(backupRoot, projectRoot);
          backupCreated = false;
          await this._installStaticProject(buildRoot, projectRoot, entries);
          buildInstalled = true;
        }
      } catch (err) {
        if (oldProjectRenamed && !(await pathExists(projectRoot))) {
          await fs.rename(backupRoot, projectRoot);
          backupCreated = false;
          oldProjectRenamed = false;
        }
        throw err;
      }

      if (backupCreated) {
        await fs.rm(backupRoot, { recursive: true, force: true });
      }
      return projectRoot;
    } catch (err) {
      // Keep the previous public tree if the new tree cannot be activated.
      if (backupCreated && !(await pathExists(projectRoot))) {
        await fs.rename(backupRoot, projectRoot);
        backupCreated = false;
      }
      throw err;
    } finally {
      if (!projectRenamed && !buildInstalled) {
        await fs.rm(buildRoot, { recursive: true, force: true });
      }
    }
  }

  async _installStaticProject(sourceRoot, projectRoot, entries) {
    const desiredFiles = new Set(entries.map(entry => entry.path));
    const desiredDirs = new Set([ '' ]);
    for (const entry of entries) {
      let dir = path.posix.dirname(entry.path);
      while (dir && dir !== '.') {
        desiredDirs.add(dir);
        dir = path.posix.dirname(dir);
      }
    }

    await fs.cp(sourceRoot, projectRoot, { recursive: true, force: true });
    await this._pruneStaticProject(
      projectRoot, desiredFiles, desiredDirs, ''
    );
    await fs.rm(sourceRoot, { recursive: true, force: true }).catch(() => {});
  }

  async _pruneStaticProject(
    currentRoot, desiredFiles, desiredDirs, relativePrefix
  ) {
    const children = await fs.readdir(currentRoot, { withFileTypes: true });
    for (const child of children) {
      const relativePath = relativePrefix
        ? relativePrefix + '/' + child.name
        : child.name;
      const target = path.join(currentRoot, child.name);

      if (child.isDirectory()) {
        if (!desiredDirs.has(relativePath)) {
          await fs.rm(target, { recursive: true, force: true });
        } else {
          await this._pruneStaticProject(
            target, desiredFiles, desiredDirs, relativePath
          );
        }
      } else if (!desiredFiles.has(relativePath)) {
        await fs.rm(target, { force: true });
      }
    }
  }

  _staticProjectUrl(projectId, manifestPath) {
    const encodedPath = manifestPath
      .split('/')
      .map(segment => encodeURIComponent(segment))
      .join('/');
    return '../../public/webresources/projects/'
      + encodeURIComponent(projectId)
      + '/'
      + encodedPath;
  }

  _artifactForStatic(entry, content, entryMap) {
    const text = content.toString('utf8');
    if (/\.html?$/i.test(entry.path)) {
      return Buffer.from(this._rewriteHtmlForStatic(text, entry.path, entryMap), 'utf8');
    }
    if (/\.css$/i.test(entry.path)) {
      return Buffer.from(this._rewriteCssForStatic(text, entry.path, entryMap), 'utf8');
    }
    return content;
  }

  _avatarUrl(digest) {
    return '../api/community/avatar/' + digest;
  }

  _replaceTemplateMarker(template, marker, value) {
    // Function replacements keep `$&`, `$'`, and `$`` in project content as
    // literal text instead of interpreting them as String.replace patterns.
    return template.replace(marker, () => value);
  }

  async _livePreview({ files, comments = [], overview, title = '' }) {
    let html = await readPreviewTemplate(path.join(this.app.baseDir, 'app', 'data', 'preview_template.html'), { liveReview: true });
    const { makeShareCommentDocument, COMMENT_ELEMENT_ANNOTATOR, COMMENT_POINTER_FACTORY, COMMENT_SOURCE_REVISION } = require('../../utils/share-preview-comments.ts');
    html = this._replaceTemplateMarker(html, /\/\*SHARED_COMMENTS\*\/null/, scriptJson(makeShareCommentDocument()));
    html = this._replaceTemplateMarker(html, /\/\*SHARE_COMMENT_POINTER\*\/null/, COMMENT_POINTER_FACTORY);
    html = this._replaceTemplateMarker(html, /\/\*SHARE_COMMENT_ANNOTATOR\*\/null/, COMMENT_ELEMENT_ANNOTATOR);
    html = this._replaceTemplateMarker(html, /\/\*SHARE_COMMENT_REVISION\*\/null/, COMMENT_SOURCE_REVISION);
    const sharedFiles = new Set(files.map(file => file.filePath));
    const sharedComments = comments.filter(comment => comment && sharedFiles.has(comment.filePath));
    html = this._replaceTemplateMarker(html, /\/\*COMMENTS_DATA\*\/\[\]/, '/*COMMENTS_DATA*/' + scriptJson(sharedComments));
    html = this._replaceTemplateMarker(html, /\/\*HTML_FILES_DATA\*\/\[\]/, '/*HTML_FILES_DATA*/' + scriptJson(files));
    html = this._replaceTemplateMarker(html, /\/\*PREVIEW_TITLE\*\/''/, '/*PREVIEW_TITLE*/' + scriptJson(title));
    return overview
      ? this._replaceTemplateMarker(html, /\/\*OVERVIEW_DATA\*\/null/, '/*OVERVIEW_DATA*/' + scriptJson(overview))
      : html;
  }

  _commentMemberIds(html) {
    const match = html.match(
      /var COMMENTS_DATA = \/\*COMMENTS_DATA\*\/(\[[\s\S]*?\]);\s*(?:var MEMBER_AVATARS|\(function)/
    );
    if (!match) return [];
    try {
      const comments = JSON.parse(match[1]);
      const memberIds = [];
      for (const comment of comments) {
        for (const memberId of [ comment.memberId, comment.authorMemberId ]) {
          if (typeof memberId === 'string' && memberId.trim()) {
            memberIds.push(memberId.trim());
          }
        }
      }
      return Array.from(new Set(memberIds));
    } catch (_err) {
      return [];
    }
  }

  async _memberAvatarMap(k, workspaceId, memberIds) {
    if (memberIds.length === 0) return {};
    const rows = await k('workspace_members as wm')
      .join(
        'community_publisher_profiles as cpp',
        k.raw('LOWER(??) = ??', [ 'wm.username', 'cpp.username' ])
      )
      .where({ 'wm.workspace_id': workspaceId })
      .whereIn('wm.workspace_member_id', memberIds)
      .select('wm.workspace_member_id', 'cpp.avatar_digest');
    const avatars = {};
    for (const row of rows) {
      if (row.workspace_member_id && row.avatar_digest) {
        avatars[row.workspace_member_id] = this._avatarUrl(row.avatar_digest);
      }
    }
    return avatars;
  }

  _injectMemberAvatars(html, avatars) {
    const encoded = JSON.stringify(avatars)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e');
    const marker = /\/\*MEMBER_AVATARS_DATA\*\/\{\}/;
    if (marker.test(html)) {
      return this._replaceTemplateMarker(
        html,
        marker,
        '/*MEMBER_AVATARS_DATA*/' + encoded
      );
    }

    // Existing links contain an older generated template. Decorate their
    // comment avatars at response time so a profile update does not require
    // regenerating the public link.
    const compatibility = `<style>.comment-avatar{position:relative;overflow:hidden}.comment-avatar>img{position:absolute;inset:0;width:100%;height:100%;border-radius:inherit;object-fit:cover;display:block}</style><script>(function(){var memberAvatars=${encoded};function memberId(comment){return comment&&(comment.authorMemberId||comment.memberId)||'';}function avatarUrl(comment){return comment&&(comment.authorAvatarUrl||comment.avatarUrl)||memberAvatars[memberId(comment)]||'';}function applyAvatar(node,url){if(!node||!url||node.querySelector('img'))return;var image=document.createElement('img');image.src=url;image.alt='';image.onerror=function(){image.remove();};node.appendChild(image);}function decorate(){var comments=Array.isArray(window.COMMENTS_DATA)?window.COMMENTS_DATA:[];var byId={};comments.forEach(function(comment){byId[comment.id]=comment;});document.querySelectorAll('.comment-card[data-comment-id]').forEach(function(card){var id=card.getAttribute('data-comment-id');var comment=byId[id];if(!comment)return;applyAvatar(card.querySelector('.comment-card-header .comment-avatar'),avatarUrl(comment));var replies=comments.filter(function(item){return item.parentId===id||(item.rootCommentId===id&&item.id!==id);});var replyAvatars=card.querySelectorAll('.comment-reply .comment-avatar');replies.forEach(function(reply,index){applyAvatar(replyAvatars[index],avatarUrl(reply));});});}var list=document.getElementById('commentList');if(list&&window.MutationObserver)new MutationObserver(decorate).observe(list,{childList:true,subtree:true});if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',decorate);else decorate();})();</script>`;
    return html.includes('</body>')
      ? this._replaceTemplateMarker(html, '</body>', compatibility + '</body>')
      : html + compatibility;
  }

  // ---- Generate: POST /hdw/api/share-link/generate ----
  async generate() {
    const { ctx } = this;
    const body = ctx.request.body || {};
    const projectId = body.project_id;
    const workspaceId = body.workspace_id;
    const displayName = body.display_name || null;
    const publicBase = this._publicBase(body.public_base);

    if (body.target_type === WORKSPACE_OVERVIEW_SHARE_TARGET) {
      ctx.set('Cache-Control', 'no-store');
      try {
        const k = this.getKnex();
        // The partial unique index gives each overview one URL, including concurrent generation.
        const [link] = await k('share_links')
          .insert({ id: crypto.randomUUID(), token: generateShortId(20), workspace_id: workspaceId, project_id: null })
          .onConflict(k.raw('(workspace_id) WHERE project_id IS NULL'))
          .merge({ workspace_id: workspaceId })
          .returning('token');
        ctx.body = ok({ token: link.token, url: this._shareBaseUrl(publicBase) + '/' + link.token });
      } catch (err) {
        ctx.logger.error('[hdw] overview share-link generate error:', err);
        ctx.status = 503;
        ctx.body = fail('SHARE_UNAVAILABLE');
      }
      return;
    }

    if (!projectId || !workspaceId) {
      ctx.body = fail('project_id and workspace_id are required');
      return;
    }

    try {
      const k = this.getKnex();

      // Check for an existing share_links row first.
      const existing = await k('share_links')
        .where({ project_id: projectId, workspace_id: workspaceId })
        .first();

      // 1. Look up the team project row (optional).
      const tp = await k('team_projects as tp')
        .join('resources as r', 'r.id', 'tp.resource_id')
        .where({ 'tp.workspace_id': workspaceId, 'tp.project_id': projectId })
        .select(
          'tp.id', 'tp.resource_id', 'tp.display_name',
          'tp.last_synced_version_id', 'tp.workspace_id',
          'r.metadata as resource_metadata'
        )
        .first();

      // If no team project record, create or return a placeholder link.
      // Content will be filled when the project is synced and generate is called again.
      if (!tp) {
        if (existing) {
          const url = this._shareBaseUrl(publicBase) + '/' + existing.token;
          ctx.body = ok({ token: existing.token, url });
          return;
        }
        const token = generateShortId(20);
        const shareId = crypto.randomUUID();
        await k('share_links').insert({
          id: shareId,
          token,
          project_id: projectId,
          workspace_id: workspaceId,
          resource_id: null,
          version_id: null,
          html_digest: null,
          display_name: displayName || null,
        });
        const url = this._shareBaseUrl(publicBase) + '/' + token;
        ctx.body = ok({ token, url });
        return;
      }

      // 2. Resolve the published version.
      let versionRow = null;
      if (tp.last_synced_version_id) {
        versionRow = await k('resource_versions')
          .where({ id: tp.last_synced_version_id })
          .select('id', 'version', 'manifest_digest')
          .first();
      }
      if (!versionRow) {
        versionRow = await k('resource_refs as rr')
          .join('resource_versions as rv', 'rv.id', 'rr.version_id')
          .where({ 'rr.resource_id': tp.resource_id, 'rr.ref': 'published' })
          .select('rv.id', 'rv.version', 'rv.manifest_digest')
          .first();
      }
      if (!versionRow) {
        // Project exists in team_projects but has no published version yet.
        if (existing) {
          const url = this._shareBaseUrl(publicBase) + '/' + existing.token;
          ctx.body = ok({ token: existing.token, url });
          return;
        }
        const token = generateShortId(20);
        const shareId = crypto.randomUUID();
        await k('share_links').insert({
          id: shareId,
          token,
          project_id: projectId,
          workspace_id: workspaceId,
          resource_id: tp.resource_id,
          version_id: null,
          html_digest: null,
          display_name: displayName || tp.display_name || null,
        });
        const url = this._shareBaseUrl(publicBase) + '/' + token;
        ctx.body = ok({ token, url });
        return;
      }

      // 3. Read the manifest blob.
      const manifestBuffer = await blobStore.readBlob(versionRow.manifest_digest);
      const manifest = JSON.parse(manifestBuffer.toString('utf-8'));
      const entries = manifest.entries || [];

      const entryMap = new Map();
      for (const entry of entries) {
        entryMap.set(entry.path, entry);
      }

      // 4. Keep the published version separate from trees used by earlier shares.
      const bundle = 'share-' + crypto.createHash('sha256')
        .update(JSON.stringify([ workspaceId, projectId, versionRow.id ])).digest('hex');
      const preparedPrefix = workspaceOverviewPreparedHtmlPath('');
      const staticEntries = entries.filter(entry => !entry.path.startsWith(preparedPrefix));
      await this._rebuildStaticProject(bundle, staticEntries, entryMap);

      const htmlEntries = staticEntries.filter(e => /\.html?$/i.test(e.path));
      if (htmlEntries.length === 0) {
        ctx.body = fail('No HTML files found in the project manifest');
        return;
      }

      const htmlFiles = [];
      for (const entry of htmlEntries) {
        const name = path.basename(entry.path);
        const home = /^(index|home|main|default)\.html?$/i.test(name);
        htmlFiles.push({
          name,
          filePath: entry.path,
          url: this._staticProjectUrl(bundle, entry.path),
          home,
        });
      }

      // 5. Load preview_template.html and inject HTML_FILES data.
      const templatePath = path.join(this.app.baseDir, 'app', 'data', 'preview_template.html');
      let template = await readPreviewTemplate(templatePath);
      // Escape all < and > in the JSON as \u003c / \u003e so that HTML
      // tags inside the embedded content (opening <script>, closing
      // </script>, <!-- comments, etc.) cannot break out of the
      // template's <script> block. The browser's JS engine decodes
      // \u003c back to < at parse time, so the data is preserved.
      const replacement = JSON.stringify(htmlFiles)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e');
      template = this._replaceTemplateMarker(
        template,
        /\/\*HTML_FILES_DATA\*\/\[\]/,
        '/*HTML_FILES_DATA*/' + replacement
      );
      template = this._replaceTemplateMarker(
        template,
        /\/\*PROJECT_ID\*\/''/,
        '/*PROJECT_ID*/' + JSON.stringify(projectId)
      );
      template = this._replaceTemplateMarker(
        template,
        /\/\*TEAM_ID\*\/''/,
        '/*TEAM_ID*/' + JSON.stringify(workspaceId)
      );
      // Inject comments data (collected by the daemon from the local SQLite
      // database) so the share page can display comments and replies without
      // a live comment API. The daemon sends this as `comments_data` in the
      // request body.
      const commentsData = Array.isArray(body.comments_data) ? body.comments_data : [];
      const commentsReplacement = JSON.stringify(commentsData)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e');
      template = this._replaceTemplateMarker(
        template,
        /\/\*COMMENTS_DATA\*\/\[\]/,
        '/*COMMENTS_DATA*/' + commentsReplacement
      );

      // 6. Store the generated HTML as a blob.
      const htmlBuffer = Buffer.from(template, 'utf-8');
      const htmlDigest = crypto.createHash('sha256').update(htmlBuffer).digest('hex');
      await blobStore.writeBlob(htmlDigest, htmlBuffer);
      await k('blobs')
        .insert({ digest: htmlDigest, size: htmlBuffer.length, storage_path: 'blob/' + htmlDigest })
        .onConflict('digest')
        .ignore();
      await k('workspace_blob_refs')
        .insert({ workspace_id: workspaceId, digest: htmlDigest })
        .onConflict()
        .ignore();

      // 7. Upsert share_links row.
      const effectiveDisplayName = displayName || tp.display_name || null;

      if (existing) {
        await k('share_links')
          .where({ id: existing.id })
          .update({
            resource_id: tp.resource_id,
            version_id: versionRow.id,
            html_digest: htmlDigest,
            display_name: effectiveDisplayName,
            updated_at: new Date(),
          });
        const updated = await k('share_links').where({ id: existing.id }).first();
        const url = this._shareBaseUrl(publicBase) + '/' + updated.token;
        ctx.body = ok({ token: updated.token, url });
      } else {
        const token = generateShortId(20);
        const shareId = crypto.randomUUID();
        await k('share_links').insert({
          id: shareId,
          token,
          project_id: projectId,
          workspace_id: workspaceId,
          resource_id: tp.resource_id,
          version_id: versionRow.id,
          html_digest: htmlDigest,
          display_name: effectiveDisplayName,
        });
        const url = this._shareBaseUrl(publicBase) + '/' + token;
        ctx.body = ok({ token, url });
      }
    } catch (err) {
      ctx.logger.error('[hdw] share-link generate error:', err);
      ctx.body = fail(err.message);
    }
  }

  // ---- View: GET /hdw/share/:token ----
  async view() {
    const { ctx } = this;
    const token = ctx.params.token;

    try {
      const k = this.getKnex();
      const row = await k('share_links').where({ token }).first();
      if (!row) {
        ctx.set('Cache-Control', 'no-store');
        ctx.status = 404;
        ctx.body = { error: 'not_found', message: 'Share link not found' };
        return;
      }

      if (row.project_id === null) {
        await viewWorkspaceOverviewShare(ctx, k, row, data => this._livePreview(data));
        return;
      }

      if (!(await blobStore.exists(row.html_digest))) {
        ctx.set('Cache-Control', 'no-store');
        const location = await this._publishedPreviewLocation(token);
        if (location) {
          ctx.set('Location', location);
          ctx.status = 302;
          return;
        }
        ctx.status = 404;
        ctx.body = { error: 'not_found', message: 'Share content not found on disk' };
        return;
      }

      const data = await blobStore.readBlob(row.html_digest);
      let sourceHtml = data.toString('utf-8');
      const preview = readPreviewData(sourceHtml);
      if (preview) sourceHtml = await this._livePreview({ ...preview, title: row.display_name || '' });
      sourceHtml = sourceHtml.replace(/(\/blobs\/[0-9a-f]{64})(?![0-9a-f])/g, '$1?share_token=' + encodeURIComponent(token));
      const memberIds = this._commentMemberIds(sourceHtml);
      const avatars = await this._memberAvatarMap(k, row.workspace_id, memberIds);
      const html = this._injectMemberAvatars(sourceHtml, avatars);
      const response = Buffer.from(html, 'utf-8');
      ctx.set('content-type', 'text/html; charset=utf-8');
      ctx.set('content-length', String(response.length));
      // Regeneration keeps the same public token while replacing html_digest.
      // Revalidate that stable URL so updated comments and avatar colors are
      // visible immediately instead of serving the previous generated page.
      ctx.set('cache-control', 'no-cache, must-revalidate');
      ctx.body = response;
    } catch (err) {
      ctx.logger.error('[hdw] share-link view error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  async overviewFile() {
    const { ctx } = this;
    const k = this.getKnex();
    await serveWorkspaceOverviewShareFile(ctx, k);
  }

  // ---- Get existing link: GET /hdw/api/share-link ----
  async get() {
    const { ctx } = this;
    const projectId = ctx.query.project_id;
    const publicBase = this._publicBase(ctx.query.public_base);
    const isOverview = ctx.query.target_type === WORKSPACE_OVERVIEW_SHARE_TARGET;

    if (!isOverview && !projectId) {
      ctx.body = fail('project_id is required');
      return;
    }

    try {
      const k = this.getKnex();
      if (isOverview) ctx.set('Cache-Control', 'no-store');
      const row = await k('share_links').where({
        workspace_id: ctx.query.workspace_id,
        project_id: isOverview ? null : projectId,
      }).first();

      if (!row) {
        ctx.body = ok(null);
        return;
      }

      const url = this._shareBaseUrl(publicBase) + '/' + row.token;
      ctx.body = ok({
        token: row.token,
        url,
        display_name: row.display_name,
        created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
      });
    } catch (err) {
      ctx.logger.error('[hdw] share-link get error:', err);
      ctx.body = fail(err.message);
    }
  }

  // ---- Revoke: DELETE /hdw/api/share-link ----
  async revoke() {
    const { ctx } = this;
    const projectId = ctx.query.project_id;
    const isOverview = ctx.query.target_type === WORKSPACE_OVERVIEW_SHARE_TARGET;

    if (!isOverview && !projectId) {
      ctx.body = fail('project_id is required');
      return;
    }

    try {
      const k = this.getKnex();
      if (isOverview) ctx.set('Cache-Control', 'no-store');
      const deleted = await k('share_links').where({
        workspace_id: ctx.query.workspace_id, project_id: isOverview ? null : projectId,
      }).del();

      if (deleted === 0) {
        ctx.body = fail('Share link not found');
        return;
      }

      ctx.body = ok({ deleted: true });
    } catch (err) {
      ctx.logger.error('[hdw] share-link revoke error:', err);
      ctx.body = fail(err.message);
    }
  }

  // ---- Helper: rewrite server-owned blob and root paths for static files ----
  _staticReferenceResolver(entryPath, entryMap) {
    const dir = path.posix.dirname(entryPath);

    // Relative paths already resolve correctly after materialization. Only
    // root-relative or editing-environment blob URLs need to be made relative
    // to the current artifact's preserved location.
    const resolveEntryPath = ref => {
      if (ref.startsWith('/')) {
        return ref.slice(1);
      }
      return path.posix.join(dir, ref);
    };

    const digestToPath = new Map();
    for (const entry of entryMap.values()) {
      if (!digestToPath.has(entry.digest)) {
        digestToPath.set(entry.digest, entry.path);
      }
    }

    const staticUrlForPath = ref => {
      const targetPath = resolveEntryPath(ref);
      const entry = entryMap.get(targetPath);
      if (entry) {
        return this._encodeRelativePath(
          path.posix.relative(dir, targetPath) || targetPath
        );
      }
      return null;
    };

    const suffixOf = val => {
      const hashIndex = val.indexOf('#');
      const queryIndex = val.indexOf('?');
      const splitIndex = hashIndex === -1 ? queryIndex
        : queryIndex === -1 ? hashIndex : Math.min(hashIndex, queryIndex);
      return splitIndex === -1 ? '' : val.slice(splitIndex);
    };

    const relativeForValue = val => {
      const suffix = suffixOf(val);
      const pathname = suffix ? val.slice(0, -suffix.length) : val;
      if (pathname.startsWith('/')) {
        const result = staticUrlForPath(pathname);
        return result ? result + suffix : null;
      }
      return null;
    };

    const relativeForBlob = val => {
      const pattern = /^\/hdw\/api\/workspaces\/[^/]+\/blobs\/([0-9a-f]{64})/i;
      const match = pattern.exec(val);
      if (!match) return null;
      const artifactPath = digestToPath.get(match[1].toLowerCase());
      if (!artifactPath) return null;
      const suffix = val.slice(match[0].length);
      return this._encodeRelativePath(path.posix.relative(dir, artifactPath)
        || artifactPath) + suffix;
    };

    return { relativeForBlob, relativeForValue };
  }

  _rewriteHtmlForStatic(html, htmlPath, entryMap) {
    const { relativeForBlob, relativeForValue } = this._staticReferenceResolver(
      htmlPath, entryMap
    );

    // Rewrite src="..." and href="..." attributes.
    // Skip absolute URLs, data URIs, protocol-relative URLs, and hash-only refs.
    const attrPattern = /\b(src|href)\s*=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s>]+)/gi;

    html = html.replace(attrPattern, (match, attr, value) => {
      let val = value;
      let quote = '';
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        quote = val.charAt(0);
        val = val.slice(1, -1);
      }
      // Try rewriting absolute blob URLs first.
      const absBlobUrl = relativeForBlob(val);
      if (absBlobUrl) {
        return attr + '=' + quote + absBlobUrl + quote;
      }
      // Skip other absolute URLs, data URIs, protocol-relative, and hash-only.
      if (/^(?:https?:)?\/\//i.test(val) || /^data:/i.test(val) || /^#/.test(val) || val === '') {
        return match;
      }
      const newUrl = relativeForValue(val);
      if (newUrl) {
        return attr + '=' + quote + newUrl + quote;
      }
      return match;
    });

    return this._rewriteCssForStatic(html, htmlPath, entryMap);
  }

  _rewriteCssForStatic(css, cssPath, entryMap) {
    const { relativeForBlob, relativeForValue } = this._staticReferenceResolver(
      cssPath, entryMap
    );

    const urlPattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]+))\s*\)/gi;
    css = css.replace(urlPattern, (match, dq, sq, bare) => {
      const val = (dq || sq || bare || '').trim();
      const absBlobUrl = relativeForBlob(val);
      if (absBlobUrl) {
        if (dq !== undefined) return 'url("' + absBlobUrl + '")';
        if (sq !== undefined) return "url('" + absBlobUrl + "')";
        return 'url(' + absBlobUrl + ')';
      }
      if (/^(?:https?:)?\/\//i.test(val) || /^data:/i.test(val) || /^#/.test(val) || val === '') {
        return match;
      }
      const newUrl = relativeForValue(val);
      if (newUrl) {
        if (dq !== undefined) return 'url("' + newUrl + '")';
        if (sq !== undefined) return "url('" + newUrl + "')";
        return 'url(' + newUrl + ')';
      }
      return match;
    });

    const importPattern = /@import\s+(?:"([^"]*)"|'([^']*)')\s*;/gi;
    css = css.replace(importPattern, (match, dq, sq) => {
      const val = dq || sq || '';
      const absBlobUrl = relativeForBlob(val);
      if (absBlobUrl) {
        const quote = dq !== undefined ? '"' : "'";
        return '@import ' + quote + absBlobUrl + quote + ';';
      }
      if (/^(?:https?:)?\/\//i.test(val) || /^data:/i.test(val) || val === '') {
        return match;
      }
      const newUrl = relativeForValue(val);
      if (newUrl) {
        const quote = dq !== undefined ? '"' : "'";
        return '@import ' + quote + newUrl + quote + ';';
      }
      return match;
    });

    return css;
  }

  _encodeRelativePath(value) {
    return value.split('/').map(segment => encodeURIComponent(segment)).join('/');
  }
}

module.exports = ShareLinkController;
module.exports.readPreviewData = readPreviewData;
