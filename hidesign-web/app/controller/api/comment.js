'use strict';

const { createKnex } = require('../../utils/knex.js');
const Controller = require('egg').Controller;
const crypto = require('node:crypto');
const blobStore = require('../../utils/blob-store.js');
const { readPreviewData } = require('./share_link');
const { ReviewOaError, verifyReviewPassword } = require('../../utils/share-review-oa');
const { recoveredCommentEvidence } = require('../../../../packages/preview-comments/src/comment-runtime.ts');
const { mergePreviewCommentRecovery, recoverPreviewCommentTarget, normalizePreviewCommentPageAnchor, normalizePreviewCommentNoticePresentation, normalizePreviewCommentContentPoint, normalizePreviewCommentMarker } =
  require('../../../../packages/contracts/src/api/comments.ts');

const VALID_ROLES = new Set(['owner', 'admin', 'member', 'guest']);
const VALID_STATUSES = new Set(['open', 'resolved', 'archived']);
const reviewScopes = new Map();
const loginAttempts = new Map();
const HANDOFF_CODE = /^[A-Za-z0-9_-]{43}$/;
const LOCAL_REVIEW_ORIGIN = 'http://127.0.0.1:7002';
const REVIEW_GUEST_MAX_AGE = 30 * 24 * 60 * 60;

function isShareReviewOrigin(origin) {
  return /^https:\/\//i.test(origin) || origin === LOCAL_REVIEW_ORIGIN;
}

function isReviewPasswordLoginAvailable(ctx, env) {
  const configured = process.env.HDW_SHARE_ACCOUNT_LOGIN_ENABLED;
  if (configured === 'false') return false;
  const origin = ctx.method === 'GET' ? ctx.origin : ctx.get('origin');
  const remoteAddress = ctx.req?.socket?.remoteAddress;
  if (env === 'local' && origin === LOCAL_REVIEW_ORIGIN && ctx.origin === LOCAL_REVIEW_ORIGIN
    && ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(remoteAddress)) return true;
  return configured === 'true' && (ctx.method === 'GET' || /^https:\/\//i.test(origin));
}

function reviewHandoffHash(value) {
  return crypto.createHash('sha256').update(value).digest('base64url');
}

function handoffSignature(payload) {
  const secret = process.env.HDW_SHARE_REVIEW_SECRET || '';
  return Buffer.byteLength(secret) < 32 ? null
    : crypto.createHmac('sha256', secret).update('review-handoff:').update(payload).digest('base64url');
}

function allowReviewLogin(key, limit) {
  const now = Date.now();
  let entry = loginAttempts.get(key);
  if (!entry || entry.until <= now) {
    for (const [key, value] of loginAttempts) {
      if (value.until <= now) loginAttempts.delete(key);
    }
    if (loginAttempts.size >= 2000) return false;
    entry = { count: 0, until: now + 5 * 60 * 1000 };
    loginAttempts.set(key, entry);
  }
  return ++entry.count <= limit;
}

async function reviewScope(digest) {
  if (reviewScopes.has(digest)) return reviewScopes.get(digest);
  const preview = readPreviewData((await blobStore.readBlob(digest)).toString('utf8'));
  if (!preview) return null;
  const scope = {
    filePaths: new Set(preview.files.map(file => file.filePath)),
    snapshotIds: new Set(preview.comments.map(comment => comment.id)),
  };
  if (reviewScopes.size >= 32) reviewScopes.delete(reviewScopes.keys().next().value);
  reviewScopes.set(digest, scope);
  return scope;
}

function recoveredPosition(target, recovery) {
  const position = parseJsonb(target.position);
  if (!position || target.parent_id) return;
  const evidence = recoveredCommentEvidence({ position, selector: target.selector }, recovery);
  return recoverPreviewCommentTarget(position, target.selector, target.element_id, recovery) ?? mergePreviewCommentRecovery(position, evidence);
}

function parseJsonb(value) {
  if (value == null) return undefined;
  if (typeof value === 'object') return value;
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return undefined; }
  }
  return undefined;
}

class CommentController extends Controller {
  async reviewDesktop() {
    const { ctx } = this;
    const { challenge } = ctx.request.body || {};
    if (!HANDOFF_CODE.test(typeof challenge === 'string' ? challenge : '')) ctx.throw(400, 'INVALID_CHALLENGE');
    const payload = Buffer.from(JSON.stringify({
      link: ctx.state.reviewLink.id, reference: ctx.state.overviewReview && ctx.query.reference,
      username: ctx.state.reviewActor.username,
      challenge, expires: Date.now() + 90 * 1000,
    })).toString('base64url');
    const signature = handoffSignature(payload);
    if (!signature) ctx.throw(503, 'REVIEW_LOGIN_UNAVAILABLE');
    ctx.body = { ticket: payload + '.' + signature };
  }

  reviewAccount(link, username, { automatic = false } = {}) {
    const secret = process.env.HDW_SHARE_REVIEW_SECRET;
    if (!secret || Buffer.byteLength(secret) < 32) return null;
    const cookieName = automatic ? 'hdw_review_desktop' : 'hdw_review_account';
    const scope = automatic ? 'review-desktop:' : 'review-account:';
    const sign = payload => crypto.createHmac('sha256', secret).update(scope).update(payload).digest('hex');
    if (username) {
      const maxAge = 30 * 60;
      const payload = Buffer.from(JSON.stringify({ link: link.id, username, expires: Date.now() + maxAge * 1000 })).toString('base64url');
      this.ctx.append('Set-Cookie', `${cookieName}=${payload}.${sign(payload)}; Max-Age=${maxAge}; HttpOnly; SameSite=Strict; Secure`);
      return username;
    }
    const value = this.ctx.cookies?.get(cookieName, { signed: false });
    const match = /^([\w-]{1,1024})\.([a-f0-9]{64})$/.exec(value || '');
    if (!match || !crypto.timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(match[1])))) return null;
    const account = JSON.parse(Buffer.from(match[1], 'base64url').toString());
    return account.link === link.id && account.expires > Date.now() ? account.username : null;
  }

  reviewGuest(link, nickname, existingGuest) {
    const secret = process.env.HDW_SHARE_REVIEW_SECRET;
    if (!secret || Buffer.byteLength(secret) < 32) return null;
    const sign = payload => crypto.createHmac('sha256', secret).update(payload).digest('hex');
    if (nickname) {
      const guest = { link: link.id, id: existingGuest?.id ?? 'share-guest-' + crypto.randomUUID(), displayName: nickname,
        expires: Date.now() + REVIEW_GUEST_MAX_AGE * 1000 };
      const payload = Buffer.from(JSON.stringify(guest)).toString('base64url');
      const secure = this.ctx.get('origin').startsWith('https://') || this.ctx.secure ? '; Secure' : '';
      // The browser's default cookie path is the individual share URL.
      this.ctx.append('Set-Cookie', `hdw_review=${payload}.${sign(payload)}; Max-Age=${REVIEW_GUEST_MAX_AGE}; HttpOnly; SameSite=Strict${secure}`);
      return guest;
    }
    const value = this.ctx.cookies?.get('hdw_review', { signed: false });
    const match = /^([\w-]{1,1024})\.([a-f0-9]{64})$/.exec(value || '');
    if (!match || !crypto.timingSafeEqual(Buffer.from(match[2]), Buffer.from(sign(match[1])))) return null;
    const guest = JSON.parse(Buffer.from(match[1], 'base64url').toString());
    return guest.link === link.id && guest.expires > Date.now() ? guest : null;
  }

  async reviewAvatar(username) {
    if (!username) return null;
    const profile = await this.getKnex()('community_publisher_profiles')
      .whereRaw('LOWER(??) = LOWER(?)', [ 'username', username ])
      .first('avatar_digest');
    return profile?.avatar_digest ? this._avatarUrl(profile.avatar_digest) : null;
  }

  async review() {
    const { ctx } = this;
    const link = ctx.state.reviewLink;
    const overview = ctx.state.overviewReview;
    const reviewReadOnly = ctx.state.reviewReadOnly === true;
    const reviewLoginAvailable = !reviewReadOnly && Buffer.byteLength(process.env.HDW_SHARE_REVIEW_SECRET || '') >= 32;
    const { action, nickname, id, filePath, note, position, selector, elementId, label, htmlHint, text: anchorText } = ctx.request.body || {};
    if (ctx.method === 'POST' && action === 'logout') {
      ctx.append('Set-Cookie', 'hdw_review_account=; Max-Age=0; HttpOnly; SameSite=Strict; Secure');
      ctx.append('Set-Cookie', 'hdw_review_desktop=; Max-Age=0; HttpOnly; SameSite=Strict; Secure');
      this.setReviewChallenge('', 0);
      this.setReviewPreference('signed-out');
      ctx.body = { ok: true };
      return;
    }
    ctx.params.teamId = link.workspace_id;
    ctx.params.projectId = overview?.projectId ?? link.project_id;
    const savedPreference = ctx.cookies?.get('hdw_review_preference', { signed: false });
    const openedAfterLogout = savedPreference === 'signed-out' && reviewLoginAvailable && ctx.method === 'GET'
      && ctx.get('sec-fetch-site') === 'same-origin' && ctx.get('x-hdw-share-open') === '1';
    const preference = openedAfterLogout ? undefined : savedPreference;
    const guest = reviewReadOnly ? null : this.reviewGuest(link);
    const useAccount = !reviewReadOnly && preference !== 'signed-out' && preference !== 'guest';
    const account = useAccount ? this.reviewAccount(link) : null;
    // Late automatic handoffs have their own cookie so a manual choice still wins.
    const useDesktopAccount = useAccount && preference !== 'account';
    const desktopAccount = useDesktopAccount ? this.reviewAccount(link, undefined, { automatic: true }) : null;
    const username = account || desktopAccount;
    const actor = useAccount
      ? (username && await ctx.state.findReviewActor(username)) || ctx.state.reviewActor || guest
      : preference === 'guest' ? guest : null;
    // A fresh page can check the current desktop account even if a previous visit signed in.
    const mayUseDesktopAutomatically = useDesktopAccount && !account;
    const authoredByActor = (memberId, username) => Boolean(actor && (
      memberId === actor.id || (actor.username && username === actor.username)
    ));
    const authoredByGuest = memberId => Boolean(actor && guest && memberId === guest.id);
    const scope = { team_id: ctx.params.teamId, project_id: ctx.params.projectId };
    const published = overview ? { filePaths: new Set([overview.filePath]), snapshotIds: new Set() } : await reviewScope(link.html_digest);
    if (!published) ctx.throw(404, 'SHARE_CONTENT_NOT_FOUND');
    const { filePaths, snapshotIds } = published;

    if (ctx.method === 'GET') {
      // The share token grants access only to the files present in its preview.
      await this.pullComments();
      ctx.remove('etag');
      if (!ctx.body?.comments) return;
      const comments = ctx.body.comments.filter(comment => filePaths.has(comment.filePath)
        || (comment.deleted && snapshotIds.has(comment.id)));
      const publishedImages = new Map();
      if (!overview && link.version_id && link.token
        && comments.some(comment => Array.isArray(comment.attachments) && comment.attachments.length)) {
        const version = await this.getKnex()('resource_versions').where({ id: link.version_id }).first('manifest_digest');
        if (version?.manifest_digest) {
          const manifest = JSON.parse((await blobStore.readBlob(version.manifest_digest)).toString('utf8'));
          for (const entry of manifest.entries || []) {
            if (typeof entry?.path === 'string' && /\.(png|jpe?g|gif|webp|avif)$/i.test(entry.path) && /^[0-9a-f]{64}$/.test(entry.digest)) {
              publishedImages.set(entry.path, entry.digest);
            }
          }
        }
      }
      const avatarUrl = await this.reviewAvatar(actor?.username);
      if (openedAfterLogout) this.setReviewPreference('');
      ctx.body = {
        comments: comments.map(comment => ({
          id: comment.id, memberId: comment.memberId, displayName: comment.displayName,
          avatarUrl: comment.avatarUrl, note: comment.note, text: comment.text,
          filePath: comment.filePath, position: comment.position, selector: comment.selector,
          elementId: comment.elementId, label: comment.label, htmlHint: comment.htmlHint, slideIndex: comment.slideIndex,
          ...(publishedImages.size && Array.isArray(comment.attachments) ? {
            previewAttachments: comment.attachments.flatMap(attachment => {
              const digest = publishedImages.get(attachment?.path);
              return digest ? [{
                name: typeof attachment.name === 'string' ? attachment.name : '',
                url: '../api/workspaces/' + encodeURIComponent(link.workspace_id) + '/blobs/' + digest
                  + '?share_token=' + encodeURIComponent(link.token),
              }] : [];
            }),
          } : {}),
          status: comment.status, parentId: comment.parentId, rootCommentId: comment.rootCommentId,
          createdAt: comment.createdAt, updatedAt: comment.updatedAt, deleted: comment.deleted,
          authoredByViewer: authoredByActor(comment.memberId, comment.username) || authoredByGuest(comment.memberId),
          canChangeStatus: !comment.parentId && Boolean(actor?.canModerate
            || authoredByActor(comment.memberId, comment.username)),
        })),
        actor: actor ? { id: actor.id, displayName: actor.displayName, isGuest: !actor.username,
          avatarUrl,
          canModerate: Boolean(actor.canModerate) } : null,
        guestDisplayName: guest?.displayName ?? null,
        reviewReadOnly,
        guestAvailable: reviewLoginAvailable,
        accountLoginAvailable: reviewLoginAvailable && isReviewPasswordLoginAvailable(ctx, this.app?.config?.env),
        desktopLoginAvailable: reviewLoginAvailable,
        autoDesktopLoginAvailable: reviewLoginAvailable && mayUseDesktopAutomatically,
      };
      return;
    }

    if (action === 'desktopStart' || action === 'desktopFinish') {
      const automatic = ctx.request.body.automatic === true;
      if (!isShareReviewOrigin(ctx.get('origin')) || !handoffSignature('')) ctx.throw(503, 'REVIEW_LOGIN_UNAVAILABLE');
      if (automatic && !mayUseDesktopAutomatically) ctx.throw(409, 'REVIEW_IDENTITY_ALREADY_SELECTED');
      if (action === 'desktopStart') {
        const verifier = crypto.randomBytes(32).toString('base64url');
        const challenge = reviewHandoffHash(verifier);
        this.setReviewChallenge(verifier, 180, automatic ? challenge : undefined);
        ctx.body = { challenge };
        return;
      }
      const ticket = ctx.request.body.ticket;
      const match = /^([\w-]{1,1024})\.([\w-]{43})$/.exec(typeof ticket === 'string' ? ticket : '');
      if (!match || !crypto.timingSafeEqual(Buffer.from(match[2]), Buffer.from(handoffSignature(match[1])))) {
        ctx.throw(401, 'INVALID_HANDOFF');
      }
      const handoff = JSON.parse(Buffer.from(match[1], 'base64url').toString());
      if (!HANDOFF_CODE.test(handoff.challenge)) ctx.throw(401, 'INVALID_HANDOFF');
      const challengeKey = automatic ? handoff.challenge : undefined;
      const verifier = ctx.cookies.get(this.reviewChallengeCookie(challengeKey), { signed: false }) || '';
      if (handoff.link !== link.id || handoff.reference !== (overview && ctx.query.reference)
        || !HANDOFF_CODE.test(verifier) || handoff.expires <= Date.now() || handoff.challenge !== reviewHandoffHash(verifier)) {
        ctx.throw(401, 'INVALID_HANDOFF');
      }
      this.setReviewChallenge('', 0, challengeKey);
      if (!await ctx.state.findReviewActor(handoff.username)) ctx.throw(403, 'SHARE_ACCESS_DENIED');
      this.reviewAccount(link, handoff.username, { automatic });
      if (!automatic) this.setReviewPreference('account');
      ctx.body = { ok: true };
      return;
    }
    if (action === 'login') {
      const credentials = ctx.request.body;
      const username = typeof credentials.username === 'string' ? credentials.username.trim().toLowerCase() : '';
      const password = credentials.password;
      delete credentials.password;
      if (!isReviewPasswordLoginAvailable(ctx, this.app?.config?.env)
        || !handoffSignature('')) {
        ctx.throw(503, 'REVIEW_LOGIN_UNAVAILABLE');
      }
      if (!/^[a-z0-9._-]{2,100}$/.test(username) || typeof password !== 'string' || !password || password.length > 117) {
        ctx.throw(400, 'INVALID_CREDENTIALS');
      }
      if (!allowReviewLogin('ip:' + ctx.ip, 120) || !allowReviewLogin('account:' + username, 8)) {
        ctx.throw(429, 'REVIEW_LOGIN_RATE_LIMITED');
      }
      let verified;
      try {
        verified = await verifyReviewPassword(username, password);
      } catch (error) {
        ctx.logger.warn('[share-review] OA account login failed (%s)',
          error instanceof ReviewOaError ? error.stage : 'oa-request');
        ctx.throw(503, 'OA_LOGIN_UNAVAILABLE');
      }
      if (!verified) ctx.throw(401, 'INVALID_CREDENTIALS');
      if (!await ctx.state.findReviewActor(username)) ctx.throw(403, 'SHARE_ACCESS_DENIED');
      this.reviewAccount(link, username);
      this.setReviewPreference('account');
      ctx.body = { ok: true };
      return;
    }
    if (action === 'guest') {
      const name = typeof nickname === 'string' ? nickname.trim() : '';
      if (!name || name.length > 60) ctx.throw(400, 'INVALID_NICKNAME');
      if (guest?.displayName !== name && !this.reviewGuest(link, name, guest)) ctx.throw(503, 'GUEST_REVIEW_UNAVAILABLE');
      this.setReviewPreference('guest');
      ctx.body = { ok: true };
      return;
    }
    if (!actor) ctx.throw(401, 'REVIEW_IDENTITY_REQUIRED');
    const scopedComments = () => this.getKnex()('project_comments').where(scope);
    const target = action !== 'create' && typeof id === 'string'
      && await scopedComments().where({ id, deleted: false }).first();
    if (action !== 'create' && (!target || !filePaths.has(target.file_path))) ctx.throw(404, 'COMMENT_NOT_FOUND');
    const text = typeof note === 'string' ? note.trim() : '';
    if (['create', 'reply', 'edit'].includes(action) && (!text || text.length > 4000)) ctx.throw(400, 'INVALID_NOTE');

    if (action === 'create' || action === 'reply') {
      const parent = action === 'reply' ? target : null;
      const targetPath = parent ? parent.file_path : filePath;
      if (!filePaths.has(targetPath)) ctx.throw(400, 'INVALID_FILE');
      const anchor = parent ? parseJsonb(parent.position) : position;
      const contentPoint = !parent && normalizePreviewCommentContentPoint(anchor?.contentPoint);
      const hasSelector = typeof selector === 'string' && selector.length > 0 && selector.length <= 1024;
      if (!parent && (!anchor || ![anchor.x, anchor.y].every(
        value => Number.isFinite(value) && ((contentPoint && hasSelector) || value >= 0) && Math.abs(value) <= 10000000,
      ))) ctx.throw(400, 'INVALID_POSITION');
      const commentId = crypto.randomUUID();
      const anchored = !parent && hasSelector
        && [anchor.width, anchor.height, anchor.mx, anchor.my].every(value =>
          Number.isFinite(value) && value >= 0 && value <= 10000000);
      const pageAnchor = parent ? {} : normalizePreviewCommentPageAnchor(anchor);
      const noticePresentation = !parent && anchored && normalizePreviewCommentNoticePresentation(anchor.noticePresentation);
      const marker = normalizePreviewCommentMarker(anchor);
      const positionMetadata = {
        ...pageAnchor,
        ...(anchored ? marker : marker.homePoint ? { homePoint: marker.homePoint } : {}),
        ...(contentPoint ? { contentPoint } : {}),
        ...(noticePresentation ? { noticePresentation } : {}),
      };
      ctx.request.body = { comment: {
        id: commentId, filePath: targetPath, note: text,
        position: parent ? anchor : anchored
          ? { x: anchor.x, y: anchor.y, width: anchor.width, height: anchor.height, mx: anchor.mx, my: anchor.my,
            ...positionMetadata }
          : { x: anchor.x, y: anchor.y, width: 0, height: 0, ...positionMetadata },
        selector: parent ? parent.selector : anchored ? selector : undefined,
        elementId: parent ? parent.element_id : typeof elementId === 'string'
          && (/^share-[0-9a-f-]{36}$/.test(elementId)
            || ((pageAnchor.pagePoint || contentPoint) && /^pin-[0-9a-f-]{36}$/.test(elementId)))
          ? elementId : undefined,
        label: parent ? parent.label : anchored && typeof label === 'string' ? label.slice(0, 120) : undefined,
        htmlHint: parent ? parent.html_hint : anchored && typeof htmlHint === 'string' ? htmlHint.slice(0, 180) : undefined,
        text: parent ? parent.text : anchored && typeof anchorText === 'string' ? anchorText.slice(0, 160) : undefined,
        memberId: actor.id, displayName: actor.displayName, username: actor.username,
        parentId: parent?.id, rootCommentId: parent && (parent.root_comment_id || parent.parent_id || parent.id),
      } };
      await this.pushComment();
      if (ctx.body?.seq != null) ctx.body = { ...ctx.body, id: commentId };
      return;
    }

    if (!['edit', 'delete', 'resolve', 'reopen', 'recover'].includes(action)) ctx.throw(400, 'INVALID_ACTION');
    const changesStatus = action === 'resolve' || action === 'reopen';
    const author = authoredByActor(target.member_id, target.username)
      || (!changesStatus && authoredByGuest(target.member_id));
    if (!author && (!actor.canModerate || action === 'edit' || action === 'recover')) ctx.throw(403, 'NOT_COMMENT_AUTHOR');
    if (target.parent_id && changesStatus) ctx.throw(400, 'INVALID_ACTION');
    const match = { id, member_id: target.member_id, deleted: false };
    let changes;
    if (action === 'recover') {
      const recovered = target.file_path === filePath && recoveredPosition(target, ctx.request.body.recovery);
      if (!recovered) ctx.throw(400, 'INVALID_COMMENT_RECOVERY');
      match.updated_at = target.updated_at;
      changes = { position: recovered };
    } else {
      changes = action === 'edit' ? { note: text } : action === 'delete' ? { deleted: true }
        : { status: action === 'resolve' ? 'resolved' : 'open' };
    }
    const k = this.getKnex();
    const rows = await scopedComments().where(match)
      .update({ ...changes, updated_at: k.raw('GREATEST(updated_at + 1, ?)', [Date.now()]),
        seq: k.raw('DEFAULT') }).returning('seq');
    if (!rows.length) ctx.throw(404, 'COMMENT_NOT_FOUND');
    ctx.body = { seq: Number(rows[0].seq) };
  }

  getKnex() {
    if (!this._knex) {
      this._knex = createKnex(this.app.config.db);
    }
    return this._knex;
  }

  reviewChallengeCookie(challenge) {
    return challenge ? 'hdw_review_challenge_' + challenge : 'hdw_review_challenge';
  }

  setReviewChallenge(value, age, challenge) {
    this.ctx.append('Set-Cookie', `${this.reviewChallengeCookie(challenge)}=${value}; Max-Age=${age}; HttpOnly; SameSite=Strict; Secure`);
  }

  setReviewPreference(value) {
    const secure = this.ctx.secure || this.ctx.get('origin').startsWith('https://') ? '; Secure' : '';
    const persistent = value === 'guest' || value === 'signed-out';
    const expiry = persistent ? `; Max-Age=${REVIEW_GUEST_MAX_AGE}` : value ? '' : '; Max-Age=0';
    this.ctx.append('Set-Cookie', `hdw_review_preference=${value}${expiry}; HttpOnly; SameSite=Strict${secure}`);
  }

  _avatarUrl(digest) {
    const base = (this.app.config.community && this.app.config.community.publicApiBase) || this.ctx.origin;
    return base + '/hdw/api/community/avatar/' + digest;
  }

  // PUT /teams/:teamId/members/:memberId
  // Idempotently updates the member's display name and role. A non-empty
  // displayName from the daemon only repairs rows whose value is empty/null
  // or still equals the memberId fallback from an older build; it never
  // overwrites a real name set during team invite.
  // The member must already exist in workspace_members (created via team
  // invite flow) because username and workspace_name are NOT NULL columns
  // we don't have values for from the daemon's request body.
  // Only updates displayname when the existing value is empty/null or still
  // holds a member-id fallback, so a later request with the real SSO name can
  // repair the row without letting an id overwrite a real name from the team
  // invite flow.
  async registerMember() {
    const { ctx } = this;
    const { teamId, memberId } = ctx.params;
    const { displayName, role } = ctx.request.body || {};

    if (!VALID_ROLES.has(role)) {
      ctx.status = 400;
      ctx.body = { error: 'invalid_request', message: 'a valid role is required' };
      return;
    }

    try {
      const k = this.getKnex();
      // Allow repair when the existing value is empty/null or still holds a
      // member-id fallback from an older daemon build. A real name from the
      // team invite flow is never overwritten.
      if (displayName && displayName.trim()) {
        const updated = await k('workspace_members')
          .where({ workspace_id: teamId, workspace_member_id: memberId })
          .where(function () {
            this.whereNull('displayname')
              .orWhere('displayname', '')
              .orWhere('displayname', memberId);
          })
          .update({ displayname: displayName.trim(), role, updated_at: new Date() });

        if (updated === 0) {
          // displayname was already set — do a role-only update so the
          // member still exists and the role stays in sync.
          const roleUpdated = await k('workspace_members')
            .where({ workspace_id: teamId, workspace_member_id: memberId })
            .update({ role, updated_at: new Date() });
          if (roleUpdated === 0) {
            ctx.status = 404;
            ctx.body = { error: 'member_not_found', message: 'Member not found in this team. Use team invite first.' };
            return;
          }
        }
      } else {
        const roleUpdated = await k('workspace_members')
          .where({ workspace_id: teamId, workspace_member_id: memberId })
          .update({ role, updated_at: new Date() });
        if (roleUpdated === 0) {
          ctx.status = 404;
          ctx.body = { error: 'member_not_found', message: 'Member not found in this team. Use team invite first.' };
          return;
        }
      }

      ctx.body = { member: { memberId, displayName: displayName ? displayName.trim() : null, role } };
    } catch (err) {
      ctx.logger.error('Comment registerMember error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  // GET /teams/:teamId/members
  async listMembers() {
    const { ctx } = this;
    const { teamId } = ctx.params;

    try {
      const k = this.getKnex();
      const members = await k('workspace_members as wm')
        .leftJoin(
          'community_publisher_profiles as cpp',
          k.raw('LOWER(??) = LOWER(??)', [ 'wm.username', 'cpp.username' ]),
        )
        .where({ 'wm.workspace_id': teamId })
        .select(
          'wm.workspace_member_id',
          'wm.displayname',
          'wm.role',
          'cpp.avatar_digest',
        )
        .orderBy('wm.created_at', 'asc');

      ctx.body = {
        members: members.map(m => ({
          memberId: m.workspace_member_id,
          displayName: m.displayname || null,
          role: m.role,
          avatarUrl: m.avatar_digest ? this._avatarUrl(m.avatar_digest) : null,
        })),
      };
    } catch (err) {
      ctx.logger.error('Comment listMembers error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  // POST /teams/:teamId/projects/:projectId/comments
  // Body: { comment: CollabCloudComment }
  // Returns: { seq: number }
  async pushComment() {
    const { ctx } = this;
    const { teamId, projectId } = ctx.params;
    const comment = ctx.request.body && ctx.request.body.comment;

    if (!comment || !comment.id) {
      ctx.status = 400;
      ctx.body = { error: 'invalid_request', message: 'comment.id is required' };
      return;
    }

    const target = ctx.state.commentRecoveryTarget;
    if (target && comment.recoveryOnly === true) {
      const { anchorId, artifactAnchor, contentPoint, pageId } = comment.position || {};
      const position = !target.deleted && target.file_path === comment.filePath
        && recoveredPosition(target, { ...artifactAnchor, anchorId, region: contentPoint?.region, pageId,
          childTags: artifactAnchor?.target?.childTags, resourceHash: artifactAnchor?.target?.resourceHash });
      // A later repair or deletion wins over delayed outbox deliveries.
      if (!position) {
        ctx.body = { seq: Number(target.seq) };
        return;
      }
      const k = this.getKnex();
      const rows = await k('project_comments').where({ team_id: teamId, project_id: projectId, id: target.id,
        deleted: false, updated_at: target.updated_at })
        .update({ position, updated_at: k.raw('GREATEST(updated_at, ?, ?) + 1', [Date.now(), comment.updatedAt]),
          seq: k.raw('DEFAULT') }).returning('seq');
      if (!rows.length) ctx.throw(409, 'COMMENT_CHANGED');
      ctx.body = { seq: Number(rows[0].seq) };
      return;
    }

    if (ctx.state.commentModeration) {
      const moderation = ctx.state.commentModeration;
      try {
        const k = this.getKnex();
        const rows = await k('project_comments')
          .where({ team_id: teamId, project_id: projectId, id: moderation.id })
          .update({ status: moderation.status, deleted: moderation.deleted,
            updated_at: Date.now(), seq: k.raw('DEFAULT') })
          .returning('seq');
        ctx.status = rows.length ? 200 : 404;
        ctx.body = rows.length ? { seq: Number(rows[0].seq) } : { error: 'comment_not_found' };
      } catch (err) {
        ctx.logger.error('Comment moderation error:', err);
        ctx.status = 500;
        ctx.body = { error: 'internal_error', message: err.message };
      }
      return;
    }

    // Validate/coerce field values (mirrors mergeSyncedPreviewComment in db.ts)
    const status = VALID_STATUSES.has(comment.status) ? comment.status : 'open';
    const selectionKind = comment.selectionKind === 'pod' ? 'pod'
      : comment.selectionKind === 'element' ? 'element' : null;
    const memberCount = Number.isFinite(comment.memberCount) ? Math.round(comment.memberCount) : null;
    const slideIndex = Number.isFinite(comment.slideIndex) ? Math.max(0, Math.round(comment.slideIndex)) : null;
    const anchoredVersion = Number.isFinite(comment.anchoredVersion) ? Math.max(0, Math.round(comment.anchoredVersion)) : null;
    const createdAt = Number.isFinite(comment.createdAt) ? comment.createdAt : Date.now();
    const updatedAt = Number.isFinite(comment.updatedAt) ? comment.updatedAt : Date.now();
    const deleted = Boolean(comment.deleted);
    const anchorState = typeof comment.anchorState === 'string' ? comment.anchorState : null;
    const position = JSON.stringify(comment.position || { x: 0, y: 0, width: 0, height: 0 });
    const style = comment.style ? JSON.stringify(comment.style) : null;
    const podMembers = comment.podMembers ? JSON.stringify(comment.podMembers) : null;
    const attachments = comment.attachments ? JSON.stringify(comment.attachments) : null;
    const lastGoodPosition = comment.lastGoodPosition ? JSON.stringify(comment.lastGoodPosition) : null;
    const parentId = typeof comment.parentId === 'string' && comment.parentId.trim()
      ? comment.parentId.trim()
      : null;
    const rootCommentId = typeof comment.rootCommentId === 'string' && comment.rootCommentId.trim()
      ? comment.rootCommentId.trim()
      : null;
    const displayName = typeof comment.displayName === 'string' && comment.displayName.trim()
      ? comment.displayName.trim()
      : null;
    const pushedUsername = typeof comment.username === 'string' && comment.username.trim()
      ? comment.username.trim()
      : null;

    try {
      const k = this.getKnex();
      // Prefer values pushed by the daemon, but fall back to the member
      // directory when older builds omit the author profile fields.
      let resolvedDisplayName = displayName;
      let resolvedUsername = pushedUsername;
      if (
        (!resolvedDisplayName || !resolvedUsername)
        && typeof comment.memberId === 'string'
        && comment.memberId
      ) {
        const member = await k('workspace_members')
          .where({ workspace_id: teamId, workspace_member_id: comment.memberId })
          .first('displayname', 'username');
        if (member && member.displayname) {
          resolvedDisplayName = member.displayname;
        }
        if (member && member.username) {
          resolvedUsername = member.username;
        }
      }
      const authorDisplayName = resolvedDisplayName || '';
      const authorUsername = resolvedUsername || '';
      let resolvedRootCommentId = rootCommentId;
      if (parentId && !resolvedRootCommentId) {
        // Older daemon builds may send parentId without rootCommentId. Look up
        // the parent so the relay always stores a reusable thread root.
        const parent = await k('project_comments')
          .where({ team_id: teamId, project_id: projectId, id: parentId })
          .first('root_comment_id', 'parent_id', 'id');
        resolvedRootCommentId = parent
          ? (parent.root_comment_id || parent.parent_id || parent.id)
          : parentId;
      }
      // Both inserts and edits need a fresh sequence for pull cursors.
      // DEFAULT calls nextval with the connecting role's privileges. Grant
      // sequence USAGE or migrate an empty legacy relay with script 019.
      const result = await k.raw(
        `INSERT INTO project_comments (
          id, team_id, project_id, conversation_id, member_id,
            displayname, username,
            parent_id, root_comment_id,
            note, file_path, element_id, selector, label, text, html_hint,
            position, style, selection_kind, member_count, pod_members,
            slide_index, attachments, status, anchor_state, anchored_version,
            last_good_position, created_at, updated_at, deleted, seq
          ) VALUES (
            ?, ?, ?, ?, ?, ?, ?,
            ?,
            ?, ?, ?, ?, ?, ?, ?,
            ?,
            ?::jsonb,
            ?::jsonb,
            ?,
            ?,
            ?::jsonb,
            ?,
            ?::jsonb,
            ?,
            ?,
            ?,
            ?::jsonb,
            ?,
            ?,
            ?,
            DEFAULT
          )
          ON CONFLICT (team_id, project_id, id) DO UPDATE SET
            conversation_id = EXCLUDED.conversation_id,
            member_id = EXCLUDED.member_id,
            displayname = COALESCE(NULLIF(EXCLUDED.displayname, ''), project_comments.displayname),
            username = COALESCE(NULLIF(EXCLUDED.username, ''), project_comments.username),
            note = EXCLUDED.note,
            file_path = EXCLUDED.file_path,
            element_id = EXCLUDED.element_id,
            selector = EXCLUDED.selector,
            label = EXCLUDED.label,
            text = EXCLUDED.text,
            html_hint = EXCLUDED.html_hint,
            position = EXCLUDED.position,
            style = EXCLUDED.style,
            selection_kind = EXCLUDED.selection_kind,
            member_count = EXCLUDED.member_count,
            pod_members = EXCLUDED.pod_members,
            slide_index = EXCLUDED.slide_index,
            attachments = EXCLUDED.attachments,
            status = EXCLUDED.status,
            anchor_state = EXCLUDED.anchor_state,
            anchored_version = EXCLUDED.anchored_version,
            last_good_position = EXCLUDED.last_good_position,
            updated_at = EXCLUDED.updated_at,
            deleted = EXCLUDED.deleted,
            parent_id = COALESCE(EXCLUDED.parent_id, project_comments.parent_id),
            root_comment_id = COALESCE(EXCLUDED.root_comment_id, project_comments.root_comment_id),
            seq = DEFAULT
          WHERE NOT ?::boolean
          RETURNING seq`,
        [
          comment.id, teamId, projectId,
          typeof comment.conversationId === 'string' ? comment.conversationId : '',
          typeof comment.memberId === 'string' ? comment.memberId : '',
          authorDisplayName,
          authorUsername,
          parentId, resolvedRootCommentId,
          typeof comment.note === 'string' ? comment.note : '',
          typeof comment.filePath === 'string' ? comment.filePath : '',
          typeof comment.elementId === 'string' ? comment.elementId : '',
          typeof comment.selector === 'string' ? comment.selector : '',
          typeof comment.label === 'string' ? comment.label : '',
          typeof comment.text === 'string' ? comment.text : '',
          typeof comment.htmlHint === 'string' ? comment.htmlHint : '',
          position, style, selectionKind, memberCount, podMembers,
          slideIndex, attachments, status, anchorState, anchoredVersion,
          lastGoodPosition, createdAt, updatedAt, deleted, comment.recoveryOnly === true,
        ],
      );

      if (comment.recoveryOnly === true && !result.rows?.length) {
        ctx.status = 409;
        ctx.body = { error: 'comment_changed' };
        return;
      }
      const seq = Number(result.rows && result.rows[0] ? result.rows[0].seq : 0);
      ctx.body = { seq };
    } catch (err) {
      ctx.logger.error('Comment push error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }

  // GET /teams/:teamId/projects/:projectId/comments?sinceSeq=N
  // Returns: { comments: CollabCloudComment[], latestSeq: number }
  // Supports ETag/304 short-circuit.
  async pullComments() {
    const { ctx } = this;
    const { teamId, projectId } = ctx.params;
    const sinceSeq = ctx.state?.reviewLink ? 0 : parseInt(ctx.query.sinceSeq || '0', 10) || 0;

    try {
      const k = this.getKnex();

      // Compute max seq for ETag
      const maxRow = await k('project_comments')
        .where({ team_id: teamId, project_id: projectId })
        .max('seq as max_seq')
        .first();
      const maxSeq = Number((maxRow && maxRow.max_seq) || 0);
      const etag = `"seq-${maxSeq}"`;

      // 304 short-circuit
      const ifNoneMatch = ctx.get('if-none-match');
      if (!ctx.state?.reviewLink && ifNoneMatch && ifNoneMatch === etag) {
        ctx.status = 304;
        ctx.set('etag', etag);
        return;
      }

      const rows = await k('project_comments as pc')
        .leftJoin('community_publisher_profiles as cpp', function () {
          this.on(k.raw('LOWER(??) = LOWER(??)', [ 'pc.username', 'cpp.username' ]));
        })
        .where({ 'pc.team_id': teamId, 'pc.project_id': projectId })
        .where('pc.seq', '>', sinceSeq)
        .orderBy('pc.seq', 'asc')
        .select('pc.*', 'cpp.avatar_digest');

      const comments = rows.map(r => ({
        id: r.id,
        projectId: r.project_id,
        conversationId: r.conversation_id,
        memberId: r.member_id,
        displayName: r.displayname || null,
        username: r.username || undefined,
        avatarUrl: r.avatar_digest ? this._avatarUrl(r.avatar_digest) : null,
        seq: Number(r.seq),
        note: r.note,
        filePath: r.file_path,
        elementId: r.element_id,
        selector: r.selector,
        label: r.label,
        text: r.text,
        htmlHint: r.html_hint,
        position: parseJsonb(r.position) || { x: 0, y: 0, width: 0, height: 0 },
        style: parseJsonb(r.style),
        selectionKind: r.selection_kind || undefined,
        memberCount: r.member_count != null ? r.member_count : undefined,
        podMembers: parseJsonb(r.pod_members),
        slideIndex: r.slide_index != null ? r.slide_index : undefined,
        attachments: parseJsonb(r.attachments),
        status: r.status,
        anchorState: r.anchor_state || undefined,
        anchoredVersion: r.anchored_version != null ? r.anchored_version : undefined,
        lastGoodPosition: parseJsonb(r.last_good_position),
        createdAt: Number(r.created_at),
        updatedAt: Number(r.updated_at),
        parentId: r.parent_id || undefined,
        rootCommentId: r.root_comment_id || undefined,
        deleted: r.deleted || undefined,
      }));

      ctx.set('etag', etag);
      ctx.body = { comments, latestSeq: maxSeq };
    } catch (err) {
      ctx.logger.error('Comment pull error:', err);
      ctx.status = 500;
      ctx.body = { error: 'internal_error', message: err.message };
    }
  }
}

module.exports = CommentController;
