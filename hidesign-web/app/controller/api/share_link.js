'use strict';

const { createKnex } = require('../../utils/knex.js');
const blobStore = require('../../utils/blob-store.js');
const { generateShortId } = require('../../utils/ids.js');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const { URL } = require('node:url');
const { WORKSPACE_OVERVIEW_SHARE_TARGET, workspaceOverviewPreparedHtmlPath } = require('../../../packages/contracts/src/api/workspace-overview.ts');
const { viewWorkspaceOverviewShare, serveWorkspaceOverviewShareFile } = require('../../utils/workspace-overview.ts');

const { createShareAssetResolver, rewriteShareMarkup, shareAssetPath } = require('../../utils/share-assets.ts');
const { readPreviewTemplate } = require('../../utils/preview-template.ts');
const { classifyShareHtmlPath, isOfflinePreviewableHtml } = require('../../utils/offline-preview.ts');

const Controller = require('egg').Controller;

const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const HTML_FILES_MARKER = 'var HTML_FILES = /*HTML_FILES_DATA*/';
const COMMENTS_DATA_MARKER = 'var COMMENTS_DATA = /*COMMENTS_DATA*/';
const shareBundleBuilds = new Map();
// Share-time static checks are content addressed: regenerating a link or
// sharing another project that contains the same page never re-parses it.
const offlinePreviewableByDigest = new Map();
const OFFLINE_PREVIEW_CACHE_LIMIT = 5000;

// Static tree directory name used by generate(). The hash inputs must stay
// identical so revoke() and re-share can locate the tree of a share_links row.
function shareBundleName(workspaceId, projectId, versionId) {
  if (!workspaceId || !projectId || !versionId) return null;
  return 'share-' + crypto.createHash('sha256')
    .update(JSON.stringify([ workspaceId, projectId, versionId ]))
    .digest('hex');
}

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

function unicodeEscape(charCode) {
  return '\\u' + charCode.toString(16).padStart(4, '0');
}

function scanEmbeddedJsonArray(html, startIndex) {
  if (html[startIndex] !== '[') return null;

  let depth = 0;
  let inString = false;
  let normalized = '';
  for (let cursor = startIndex; cursor < html.length; cursor += 1) {
    const character = html[cursor];
    const charCode = html.charCodeAt(cursor);

    if (inString) {
      if (character === '"') {
        inString = false;
        normalized += character;
        continue;
      }
      if (character === '\\') {
        const next = html[cursor + 1];
        if (next === undefined) return null;
        const nextCode = html.charCodeAt(cursor + 1);
        if (nextCode < 32 || nextCode === 127) {
          normalized += '\\\\' + unicodeEscape(nextCode);
          cursor += 1;
        } else {
          normalized += character + next;
          cursor += 1;
        }
        continue;
      }
      normalized += charCode < 32 || charCode === 127 ? unicodeEscape(charCode) : character;
      continue;
    }

    normalized += character;
    if (character === '"') {
      inString = true;
    } else if (character === '[') {
      depth += 1;
    } else if (character === ']') {
      depth -= 1;
      if (depth === 0) return { normalized, end: cursor + 1 };
      if (depth < 0) return null;
    }
  }
  return null;
}

function parseScannedArray(scanned) {
  if (!scanned) return null;
  try {
    return { value: JSON.parse(scanned.normalized), end: scanned.end };
  } catch (_err) {
    return null;
  }
}

function replaceLegacyPattern(value, pattern, replacement, remaining) {
  if (!pattern || value.indexOf(pattern) < 0) {
    return { value, remaining };
  }
  const parts = [];
  let cursor = 0;
  let found = value.indexOf(pattern, cursor);
  while (found >= 0) {
    if (remaining <= 0) return null;
    parts.push(value.slice(cursor, found), replacement);
    remaining -= 1;
    cursor = found + pattern.length;
    found = value.indexOf(pattern, cursor);
  }
  parts.push(value.slice(cursor));
  return { value: parts.join(''), remaining };
}

function findLegacySuffixEnds(html, marker, startIndex) {
  let anchors;
  if (marker === HTML_FILES_MARKER) {
    anchors = [ 'var PROJECT_ID = /*PROJECT_ID*/' ];
  } else if (marker === COMMENTS_DATA_MARKER) {
    anchors = [
      'var MEMBER_AVATARS = /*MEMBER_AVATARS_DATA*/',
      'var MEMBER_AVATARS',
      '(function',
    ];
  } else {
    return [];
  }

  const payloadEnds = [];
  let closeIndex = html.indexOf('];', startIndex);
  while (closeIndex >= 0) {
    let anchorIndex = closeIndex + 2;
    const anchorLimit = Math.min(html.length, anchorIndex + 2048);
    while (anchorIndex < anchorLimit && /\s/.test(html[anchorIndex])) {
      anchorIndex += 1;
    }
    if (
      anchorIndex < html.length
      && anchors.some(anchor => html.startsWith(anchor, anchorIndex))
    ) {
      payloadEnds.push(closeIndex + 1);
    }
    closeIndex = html.indexOf('];', closeIndex + 2);
  }
  return payloadEnds;
}

// Older servers passed the serialized preview payload through a string
// replacement. Dollar-patterns such as `$``, `$&`, and `$'` were expanded
// into the outer template around the embedded JSON. Restore those expansions
// when the direct parse fails; callers still prefer the manifest for exact
// file bytes.
function repairLegacyReplacementShell(
  html, markerIndex, marker, startIndex, payloadEnd
) {
  const placeholderOffset = marker.lastIndexOf('/*');
  if (placeholderOffset < 0) return null;
  const legacyPrefix = html.slice(0, markerIndex + placeholderOffset);
  if (!legacyPrefix) return null;

  const suffix = html.slice(payloadEnd);
  let payload = html.slice(startIndex, payloadEnd);
  let remaining = 1024;
  let repaired = false;

  if (suffix.length > 1) {
    const suffixRestored = replaceLegacyPattern(
      payload, suffix, "$'", remaining
    );
    if (!suffixRestored) return null;
    repaired = repaired || suffixRestored.remaining !== remaining;
    payload = suffixRestored.value;
    remaining = suffixRestored.remaining;
  }

  const matched = marker.slice(placeholderOffset) + '[]';
  const matchedRestored = replaceLegacyPattern(
    payload, matched, '$&', remaining
  );
  if (!matchedRestored) return null;
  repaired = repaired || matchedRestored.remaining !== remaining;
  payload = matchedRestored.value;
  remaining = matchedRestored.remaining;

  const prefixRestored = replaceLegacyPattern(
    payload, legacyPrefix, '$`', remaining
  );
  if (!prefixRestored) return null;
  repaired = repaired || prefixRestored.remaining !== remaining;
  if (!repaired) return null;
  return html.slice(0, startIndex)
    + prefixRestored.value
    + html.slice(payloadEnd);
}

// Legacy share shells were produced by older clients and may contain raw
// control characters inside JSON strings. Scan the array while respecting
// quoted strings and escapes, then normalize only those illegal characters
// before passing the value to JSON.parse.
function readEmbeddedJsonArray(html, marker, fromIndex = 0, preferLast = false) {
  if (typeof html !== 'string') return null;
  const minimumIndex = Math.max(0, fromIndex);
  const markerIndex = preferLast
    ? html.lastIndexOf(marker)
    : html.indexOf(marker, minimumIndex);
  if (markerIndex < minimumIndex) return null;

  let index = markerIndex + marker.length;
  while (index < html.length && /\s/.test(html[index])) index += 1;
  if (html.charCodeAt(index) === 0xfeff) index += 1;
  if (html[index] !== '[') return null;

  const direct = parseScannedArray(scanEmbeddedJsonArray(html, index));

  const payloadEnds = findLegacySuffixEnds(html, marker, index);
  if (payloadEnds.length === 0) payloadEnds.push(html.length);
  for (let i = payloadEnds.length - 1; i >= 0; i -= 1) {
    const repairedHtml = repairLegacyReplacementShell(
      html, markerIndex, marker, index, payloadEnds[i]
    );
    const repaired = parseScannedArray(repairedHtml
      ? scanEmbeddedJsonArray(repairedHtml, index)
      : null);
    if (repaired) {
      return { value: repaired.value, end: repaired.end, repaired: true };
    }
  }
  return direct;
}

function readPreviewComments(html, fromIndex = 0) {
  const result = readEmbeddedJsonArray(html, COMMENTS_DATA_MARKER, fromIndex, true);
  return result && Array.isArray(result.value) ? result.value : [];
}

function readPreviewData(html) {
  const files = readEmbeddedJsonArray(html, HTML_FILES_MARKER);
  if (!files || !Array.isArray(files.value)) return null;
  const comments = readEmbeddedJsonArray(
    html, COMMENTS_DATA_MARKER, files.repaired ? 0 : files.end, true
  );
  const preview = {
    files: files.value,
    comments: comments && Array.isArray(comments.value) ? comments.value : [],
  };
  if (files.repaired || (comments && comments.repaired)) preview.repaired = true;
  return preview;
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

async function readVerifiedBlob(digest) {
  const data = await blobStore.readBlob(digest);
  const actual = sha256Hex(data);
  if (actual !== String(digest).toLowerCase()) {
    throw new Error(`Blob digest mismatch for ${digest}`);
  }
  return data;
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
      const resolve = createShareAssetResolver(entries);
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
          output = await readVerifiedBlob(prepared.digest);
        } else {
          const content = await readVerifiedBlob(entry.digest);
          const type = /\.html?$/i.test(entry.path) ? 'html' : /\.css$/i.test(entry.path) ? 'css' : null;
          output = type
            ? rewriteShareMarkup(content.toString('utf8'), type, ref => resolve(ref, entry.path))
            : content;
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
    return '../../public/webresources/projects/'
      + encodeURIComponent(projectId)
      + '/'
      + shareAssetPath(manifestPath);
  }

  /**
   * A share link publishes only pages a receiver can open offline. Build
   * output directories stay shareable as deliverables, `src`/`source` pages
   * are source code, and every other page must pass the static file:// check
   * against the bytes that will actually be served (the standalone copy when
   * the manifest has one).
   */
  async _shareableEntries(entries, entryMap) {
    const kept = [];
    for (const entry of entries) {
      const pathClass = classifyShareHtmlPath(entry.path);
      if (pathClass === 'source') continue;
      if (pathClass === 'check') {
        const prepared = entryMap.get(workspaceOverviewPreparedHtmlPath(entry.path));
        if (!(await this._isOfflinePreviewableDigest((prepared || entry).digest))) continue;
      }
      kept.push(entry);
    }
    return kept;
  }

  async _isOfflinePreviewableDigest(digest) {
    const key = String(digest || '').toLowerCase();
    const cached = offlinePreviewableByDigest.get(key);
    if (cached !== undefined) return cached;
    let previewable = true;
    try {
      const html = (await readVerifiedBlob(key)).toString('utf8');
      previewable = isOfflinePreviewableHtml(html);
    } catch (_err) {
      // The rebuild below reads the same blob and reports the real failure.
      previewable = true;
    }
    if (offlinePreviewableByDigest.size >= OFFLINE_PREVIEW_CACHE_LIMIT) {
      offlinePreviewableByDigest.clear();
    }
    offlinePreviewableByDigest.set(key, previewable);
    return previewable;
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
    const comments = readPreviewComments(html);
    const memberIds = [];
    for (const comment of comments) {
      for (const memberId of [ comment.memberId, comment.authorMemberId ]) {
        if (typeof memberId === 'string' && memberId.trim()) {
          memberIds.push(memberId.trim());
        }
      }
    }
    return Array.from(new Set(memberIds));
  }

  async _manifestFallbackPreview(k, row) {
    if (!row || !row.version_id || !row.project_id || !row.workspace_id) return null;
    const version = await k('resource_versions')
      .where({ id: row.version_id })
      .first('manifest_digest');
    if (!version || !version.manifest_digest) return null;

    const manifest = JSON.parse(
      (await readVerifiedBlob(version.manifest_digest)).toString('utf8')
    );
    const rawEntries = Array.isArray(manifest.entries) ? manifest.entries : [];
    const versionBlobs = await k('resource_version_blobs')
      .where({ version_id: row.version_id })
      .select('digest');
    const allowedDigests = new Set(versionBlobs.map(item => String(item.digest || '').toLowerCase()));
    const entries = rawEntries.filter(entry => (
      entry
      && validManifestPath(entry.path)
      && SHA256_PATTERN.test(String(entry.digest || ''))
      && allowedDigests.has(String(entry.digest).toLowerCase())
    ));
    if (entries.length === 0) return null;

    const preparedPrefix = workspaceOverviewPreparedHtmlPath('');
    const staticEntries = entries.filter(entry => !entry.path.startsWith(preparedPrefix));
    const entryMap = new Map(entries.map(entry => [ entry.path, entry ]));
    const shareableEntries = await this._shareableEntries(staticEntries, entryMap);
    const htmlEntries = shareableEntries.filter(entry => /\.html?$/i.test(entry.path));
    if (htmlEntries.length === 0) return null;

    const bundle = shareBundleName(row.workspace_id, row.project_id, row.version_id);
    if (!bundle) return null;
    const bundleRoot = this._staticProjectRoot(bundle);
    if (!(await pathExists(bundleRoot))) {
      let build = shareBundleBuilds.get(bundle);
      if (!build) {
        build = this._rebuildStaticProject(bundle, shareableEntries, entryMap)
          .finally(() => {
            if (shareBundleBuilds.get(bundle) === build) shareBundleBuilds.delete(bundle);
          });
        shareBundleBuilds.set(bundle, build);
      }
      await build;
    }

    return {
      files: htmlEntries.map(entry => {
        const name = path.basename(entry.path);
        return {
          name,
          filePath: entry.path,
          url: this._staticProjectUrl(bundle, entry.path),
          home: /^(index|home|main|default)\.html?$/i.test(name),
        };
      }),
    };
  }

  _appendShareToken(html, token) {
    const encoded = encodeURIComponent(token);
    return html.replace(
      /(\/blobs\/[0-9a-f]{64})(?![0-9a-f])(\?[^"'`\s<>]*)?/gi,
      (match, blobPath, query = '') => {
        if (/(?:^|[?&])share_token=/i.test(query)) return match;
        const suffix = query
          ? `?share_token=${encoded}&${query.slice(1)}`
          : `?share_token=${encoded}`;
        return blobPath + suffix;
      }
    );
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
    // Remembered once the static tree exists so a failed generate can clean it up.
    let createdBundle = null;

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
      const shareableEntries = await this._shareableEntries(staticEntries, entryMap);
      await this._rebuildStaticProject(bundle, shareableEntries, entryMap);
      createdBundle = { workspaceId, projectId, versionId: versionRow.id };

      const htmlEntries = shareableEntries.filter(e => /\.html?$/i.test(e.path));
      if (htmlEntries.length === 0) {
        await this._discardFailedShareBundle(createdBundle);
        ctx.body = fail('No shareable HTML files found in the project manifest');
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
        try {
          await this._releaseShareBundle(existing.workspace_id, existing.project_id, existing.version_id);
        } catch (err) {
          ctx.logger.warn('[hdw] share bundle cleanup skipped:', err);
        }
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
      await this._discardFailedShareBundle(createdBundle);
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

      let sourceHtml = '';
      const htmlDigest = typeof row.html_digest === 'string'
        ? row.html_digest.toLowerCase()
        : '';
      if (SHA256_PATTERN.test(htmlDigest)) {
        try {
          if (await blobStore.exists(htmlDigest)) {
            sourceHtml = (await readVerifiedBlob(htmlDigest)).toString('utf-8');
          }
        } catch (blobError) {
          ctx.logger.warn('[hdw] share-link snapshot read skipped:', blobError);
        }
      }

      const preview = readPreviewData(sourceHtml);
      const comments = preview ? preview.comments : readPreviewComments(sourceHtml);
      const previewFiles = preview && Array.isArray(preview.files) ? preview.files : [];
      let renderableSource = Boolean(preview);
      let livePreview = null;
      const usesInlineLegacyContent = previewFiles.some(file => (
        file && typeof file.content === 'string'
      ));
      if (!preview || previewFiles.length === 0 || preview.repaired || usesInlineLegacyContent) {
        try {
          livePreview = await this._manifestFallbackPreview(k, row);
        } catch (fallbackError) {
          ctx.logger.warn('[hdw] share-link manifest fallback skipped:', fallbackError);
        }
      }
      if ((!livePreview || livePreview.files.length === 0)
        && previewFiles.length > 0) {
        livePreview = preview;
      }
      if (livePreview && livePreview.files.length > 0) {
        try {
          const rendered = await this._livePreview({
            files: livePreview.files,
            comments,
            title: row.display_name || '',
          });
          if (rendered) {
            sourceHtml = rendered;
            renderableSource = true;
          }
        } catch (renderError) {
          // A legacy shell is still a valid last-resort response. Never turn a
          // compatibility issue into a 500 for an existing public share link.
          ctx.logger.warn('[hdw] share-link live template render skipped:', renderError);
        }
      }
      if (!sourceHtml || !renderableSource) {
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
      sourceHtml = this._appendShareToken(sourceHtml, token);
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

  // Remove the static tree of a share bundle once no share_links row
  // references it. Referenced bundles are never touched, so existing share
  // links keep working.
  async _releaseShareBundle(workspaceId, projectId, versionId) {
    const bundle = shareBundleName(workspaceId, projectId, versionId);
    if (!bundle) return false;

    const referenced = await this.getKnex()('share_links')
      .where({ workspace_id: workspaceId, project_id: projectId, version_id: versionId })
      .first();
    if (referenced) return false;

    const bundleRoot = this._staticProjectRoot(bundle);
    if (!(await pathExists(bundleRoot))) return false;

    await fs.rm(bundleRoot, { recursive: true, force: true });
    this.ctx.logger.info('[hdw] removed unreferenced share bundle ' + bundle);
    return true;
  }

  // Best-effort cleanup for a generate() that failed after the tree existed.
  async _discardFailedShareBundle(triple) {
    if (!triple) return;
    try {
      await this._releaseShareBundle(triple.workspaceId, triple.projectId, triple.versionId);
    } catch (err) {
      this.ctx.logger.warn('[hdw] share bundle cleanup skipped:', err);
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
      const sharedRows = await k('share_links')
        .select('workspace_id', 'project_id', 'version_id')
        .where({
          workspace_id: ctx.query.workspace_id, project_id: isOverview ? null : projectId,
        });
      const deleted = await k('share_links').where({
        workspace_id: ctx.query.workspace_id, project_id: isOverview ? null : projectId,
      }).del();

      if (deleted === 0) {
        ctx.body = fail('Share link not found');
        return;
      }

      // Drop the static trees that no share_links row references any more.
      for (const row of sharedRows) {
        try {
          await this._releaseShareBundle(row.workspace_id, row.project_id, row.version_id);
        } catch (err) {
          ctx.logger.warn('[hdw] share bundle cleanup skipped:', err);
        }
      }

      ctx.body = ok({ deleted: true });
    } catch (err) {
      ctx.logger.error('[hdw] share-link revoke error:', err);
      ctx.body = fail(err.message);
    }
  }
}

module.exports = ShareLinkController;
module.exports.readPreviewData = readPreviewData;
module.exports.readPreviewComments = readPreviewComments;
