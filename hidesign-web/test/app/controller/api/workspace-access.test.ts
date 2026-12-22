import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { planIdentityRepairs, type IdentitySnapshot } from '../../../../scripts/identity-repair-plan.ts';
import { WORKSPACE_OVERVIEW_SHARE_TARGET } from '../../../../../packages/contracts/src/api/workspace-overview.ts';
const require = createRequire(import.meta.url);
const root = new URL('../../../../', import.meta.url);
const ids = require(fileURLToPath(new URL('app/utils/ids.js', root)));
const module = { exports: {} as any };
runInNewContext(readFileSync(new URL('app/utils/workspace-access.js', root), 'utf8'), {
  module, Buffer, require(id: string) {
    if (id === 'node:crypto') return require(id);
    if (id === './knex.js') return { createKnex() { throw new Error('Real database forbidden'); } };
    if (id === './ids.js') return ids;
    if (id === '../../../packages/contracts/src/api/workspace-overview.ts') return { WORKSPACE_OVERVIEW_SHARE_TARGET };
    if (id === './community-resource-migration') return require(fileURLToPath(new URL('app/utils/community-resource-migration.js', root)));
    if (id === './oa-session-cookies') return require(fileURLToPath(new URL('app/utils/oa-session-cookies.js', root)));
    if (id === '../controller/api/himind_sso') return {
      validateOASession() { throw new Error('Real network forbidden'); },
      usernameFromUserInfo(info: any) { return info?.username || ''; },
    };
    throw new Error(id);
  },
});
const personal = ids.getSharedSpaceTeamId();
function fixture(extra: Record<string, any[]> = {}, valid = true) {
  const rows: Record<string, any[]> = {
    workspace_members: [{ workspace_id: personal, username: 'alice', workspace_member_id: 'alice', role: 'member' }],
    resources: [{ id: 'bob-private', workspace_id: personal, owner_member_id: 'bob', kind: 'skill' }],
    ...extra,
  };
  const knex = (table: string) => {
    let filters: Record<string, unknown> = {};
    const matches = (row: any) => Object.entries(filters).every(([key, value]) =>
      Array.isArray(value) ? value.includes(row[key]) : row[key] === value);
    const query = {
      where(input: object) { Object.assign(filters, input); return this; },
      whereIn(key: string, values: unknown[]) { filters[key] = values; return this; },
      whereNull(key: string) { filters[key] = null; return this; },
      join() { return this; },
      async first() { return (rows[table] || []).find(matches); },
      then(resolve: any, reject: any) { return Promise.resolve((rows[table] || []).filter(matches)).then(resolve, reject); },
    };
    return query;
  };
  let validations = 0;
  const access = module.exports.createWorkspaceAccess({ config: {} }, { knex,
    async validateSession(cookie: string, username: string) { validations++; assert.equal(cookie, 'session=fake'); assert.ok(username === 'alice' || username === ''); if (!valid) throw new Error('expired'); return { username: 'alice' }; },
  });
  async function call(domain: string, action: string, overrides: Record<string, any> = {}) {
    const ctx = { headers: { 'x-hdw-username': 'alice', cookie: 'session=fake' }, state: {}, method: 'GET',
      params: { workspaceId: personal }, query: {}, request: { body: {} }, ...overrides } as any;
    let invoked = false;
    await access(domain, action)(ctx, async () => { invoked = true; });
    return { invoked, ctx, validations };
  }
  return { call };
}

test('expired OA session never reaches a resource mutation', async () => {
  const { invoked, ctx } = await fixture({}, false).call('resource', 'create', { method: 'POST' });
  assert.equal(invoked, false); assert.equal(ctx.status, 401);
});

test('share review binds the task to the link and checks the browser OA member', async () => {
  const f = fixture({
    share_links: [
      { token: 'first', id: 'link-1', workspace_id: 'team', project_id: 'task-1', resource_id: 'resource-1', html_digest: 'digest-1' },
      { token: 'second', id: 'link-2', workspace_id: 'other', project_id: 'task-2', resource_id: 'resource-2', html_digest: 'digest-2' },
    ],
    team_projects: [{ workspace_id: 'team', project_id: 'task-1', resource_id: 'resource-1' }],
    resources: [{ id: 'resource-1', workspace_id: 'team', owner_member_id: 'team-alice' }],
    workspace_members: [{ workspace_id: 'team', username: 'alice', workspace_member_id: 'team-alice', role: 'member' }],
  });
  const request = {
    method: 'POST', headers: { cookie: 'session=fake; hdw_review=guest' },
    get: () => 'same-origin', is: () => true, set() {},
    request: { body: { workspace_id: 'other', project_id: 'task-2', username: 'someone-else' } },
  };
  const first = await f.call('shareReview', 'write', { ...request, params: { token: 'first' } });
  assert.equal(first.invoked, true);
  assert.equal(first.ctx.state.reviewLink.project_id, 'task-1');
  assert.equal(first.ctx.state.reviewActor.id, 'team-alice');
  const second = await f.call('shareReview', 'read', { ...request, method: 'GET', params: { token: 'second' } });
  assert.equal(second.ctx.state.reviewActor, undefined);
  const crossSite = await f.call('shareReview', 'write', { ...request, params: { token: 'first' }, get: () => 'cross-site' });
  assert.equal(crossSite.invoked, false);
  assert.equal(crossSite.ctx.status, 403);
  const missing = await f.call('shareReview', 'read', { ...request, params: { token: 'missing' } });
  assert.equal(missing.invoked, false);
  assert.equal(missing.ctx.status, 404);
});

test('a share for a moved task remains readable with review disabled', async () => {
  const f = fixture({
    share_links: [{ token: 'previous', id: 'link', workspace_id: 'from', project_id: 'task',
      resource_id: 'previous-resource', html_digest: 'snapshot' }],
    team_projects: [{ workspace_id: 'to', project_id: 'task', resource_id: 'current-resource' }],
    resources: [{ id: 'previous-resource', workspace_id: 'from', deleted_at: '2026-11-30' },
      { id: 'current-resource', workspace_id: 'to' }],
  });
  const params = { token: 'previous' };
  const responseMethods = { get: () => 'same-origin', is: () => true, set() {} };
  const read = await f.call('shareReview', 'read', { ...responseMethods, params });
  assert.equal(read.invoked, true);
  assert.equal(read.ctx.state.reviewReadOnly, true);
  const write = await f.call('shareReview', 'write', { ...responseMethods, params, method: 'POST' });
  assert.equal(write.invoked, false);
  assert.equal(write.ctx.status, 403);
  assert.equal(write.ctx.body.error, 'SHARE_REVIEW_READ_ONLY');
});

function reviewController(
  verifyReviewPassword = async (_username: string, _password: string) => false,
  accountLoginFlag: string | null = 'true',
) {
  const controllerModule = { exports: {} as any };
  runInNewContext(readFileSync(new URL('app/controller/api/comment.js', root), 'utf8'), {
    module: controllerModule, Buffer,
    process: { env: { HDW_SHARE_REVIEW_SECRET: 'test-secret'.repeat(4), HDW_SHARE_ACCOUNT_LOGIN_ENABLED: accountLoginFlag } },
    require(id: string) {
      if (id === 'egg') return { Controller: class {} };
      if (id === 'node:crypto') return require(id);
      if (id === '../../utils/knex.js') return {};
      if (id === '../../utils/share-review-oa') return { verifyReviewPassword };
      if (id === '../../utils/blob-store.js') return { readBlob: async () => Buffer.from('published preview') };
      if (id === './share_link') return { readPreviewData: () => ({
        files: [{ filePath: 'index.html' }], comments: [{ id: 'removed' }],
      }) };
      if (id === '../../../../packages/preview-comments/src/comment-runtime.ts') {
        return require(fileURLToPath(new URL('../packages/preview-comments/src/comment-runtime.ts', root)));
      }
      if (id === '../../../../packages/contracts/src/api/comments.ts') {
        return require(fileURLToPath(new URL('../packages/contracts/src/api/comments.ts', root)));
      }
      throw new Error(id);
    },
  });
  const controller = new controllerModule.exports();
  controller.reviewAvatar = async (username?: string) => username === 'alice' ? '/hdw/api/community/avatar/alice' : null;
  return controller;
}

test('an account outside the workspace can sign in and comment through a scoped share', async () => {
  const controller = reviewController(async (username, password) => {
    assert.equal(username, 'alice');
    assert.equal(password, 'test-password');
    return true;
  });
  const link = { token: 'share', id: 'link-1', workspace_id: 'team', project_id: 'task',
    resource_id: 'resource', html_digest: 'digest' };
  const f = fixture({
    share_links: [link],
    team_projects: [{ workspace_id: 'team', project_id: 'task', resource_id: 'resource' }],
    resources: [{ id: 'resource', workspace_id: 'team', owner_member_id: 'owner', kind: 'project' }],
    workspace_members: [{ workspace_id: 'team', username: 'bob', workspace_member_id: 'owner', role: 'owner' }],
  });
  const { invoked, ctx } = await f.call('shareReview', 'write', {
    method: 'POST', headers: {}, params: { token: link.token }, is: () => true, set() {},
    get: (header: string) => header === 'sec-fetch-site' ? 'same-origin' : 'https://share.test',
    request: { body: { action: 'login', username: ' Alice ', password: 'test-password' } },
  });
  assert.equal(invoked, true);
  assert.equal(ctx.state.reviewActor, undefined);
  const cookies = new Map<string, string>();
  let accountCookie = '';
  controller.ctx = Object.assign(ctx, {
    ip: '127.0.0.1',
    cookies: { get: (name: string) => cookies.get(name) },
    append: (_name: string, value: string) => {
      const [name, data] = value.split(';')[0].split('=');
      if (name === 'hdw_review_account') accountCookie = value;
      if (data) cookies.set(name, data);
      else cookies.delete(name);
    },
    throw(status: number, message: string) { throw Object.assign(new Error(message), { status }); },
  });
  await controller.review();
  assert.equal(controller.ctx.body.ok, true);
  assert.equal(controller.ctx.request.body.password, undefined);
  assert.match(accountCookie, /HttpOnly; SameSite=Strict; Secure/);
  assert.equal(controller.reviewAccount(link), 'alice');
  assert.equal(controller.reviewAccount({ id: 'link-2' }), null);

  const reviewerId = ids.getCollaboratorMemberId('alice');
  ctx.request.body = { action: 'create', filePath: 'index.html', note: 'A review', position: { x: 10, y: 20 } };
  controller.pushComment = async () => {
    assert.equal(ctx.request.body.comment.memberId, reviewerId);
    assert.equal(ctx.request.body.comment.username, 'alice');
    ctx.body = { seq: 1 };
  };
  await controller.review();
  assert.equal(ctx.body.seq, 1);

  const desktop = await f.call('shareReview', 'desktop', { method: 'POST', params: { token: link.token }, set() {} });
  assert.equal(desktop.invoked, true);
  assert.equal(desktop.ctx.state.reviewActor.id, reviewerId);
  assert.equal(desktop.ctx.state.reviewActor.canModerate, false);
  const browser = await f.call('shareReview', 'read', { params: { token: link.token }, set() {} });
  assert.equal(browser.ctx.state.reviewActor.id, reviewerId);
  const owner = await ctx.state.findReviewActor('bob');
  assert.equal(owner.id, 'owner');
  assert.equal(owner.canModerate, true);

  const privateTask = await f.call('teamProject', 'get', { params: { workspaceId: 'team', projectId: 'task' } });
  assert.equal(privateTask.invoked, false);
  assert.equal(privateTask.ctx.status, 403);
});

test('local password login defaults to enabled only for the loopback development origin', async () => {
  let validated = 0;
  const controller = reviewController(async () => { validated++; return true; }, null);
  controller.app = { config: { env: 'local' } };
  const origin = 'http://127.0.0.1:7002';
  const ctx = {
    method: 'POST', params: {}, ip: '127.0.0.1', origin,
    req: { socket: { remoteAddress: '127.0.0.1' } },
    state: { reviewLink: { id: 'link-1', workspace_id: 'team', project_id: 'task', html_digest: 'digest' },
      findReviewActor: async () => true },
    request: { body: { action: 'login', username: 'alice', password: 'test-password' } },
    get: () => origin,
    append() {},
    throw(status: number) { throw new Error(String(status)); },
    body: { ok: false },
  };
  controller.ctx = ctx;
  ctx.req.socket.remoteAddress = '192.0.2.10';
  await assert.rejects(controller.review(), /503/);
  assert.equal(validated, 0);
  ctx.req.socket.remoteAddress = '127.0.0.1';
  ctx.request.body.password = 'test-password';
  await controller.review();
  assert.equal(ctx.body.ok, true);
  assert.equal(validated, 1);
});

for (const automatic of [false, true]) {
  test(`desktop handoff binds the browser and overview reference (automatic=${automatic})`, async () => {
    const controller = reviewController();
    const link = { id: 'link-1', workspace_id: 'team', project_id: 'task', html_digest: 'digest' };
    const cookies = new Map<string, string>();
    const ctx = {
      method: 'POST', params: {}, query: { reference: 'original' }, request: { body: {} as Record<string, unknown> },
      state: {
        reviewLink: link, reviewActor: { username: 'alice' },
        overviewReview: { projectId: 'task', filePath: 'index.html' },
        findReviewActor: async (username: string) => username === 'alice',
      },
      get: () => 'https://share.test',
      cookies: { get: (name: string) => cookies.get(name) },
      append: (_name: string, value: string) => {
        const [name, data] = value.split(';')[0].split('=');
        if (data) cookies.set(name, data);
        else cookies.delete(name);
      },
      throw(status: number) { throw new Error(String(status)); },
      body: {} as Record<string, string>,
    };
    controller.ctx = ctx;
    if (automatic) controller.reviewAccount(link, 'previous-desktop-user', { automatic: true });
    ctx.request.body = { action: 'desktopStart', automatic };
    await controller.review();
    const challengeCookie = automatic ? 'hdw_review_challenge_' + ctx.body.challenge : 'hdw_review_challenge';
    ctx.request.body = { challenge: ctx.body.challenge };
    await controller.reviewDesktop();
    ctx.request.body = { action: 'desktopFinish', ticket: ctx.body.ticket, automatic };
    const verifier = cookies.get(challengeCookie)!;
    cookies.delete(challengeCookie);
    await assert.rejects(controller.review(), /401/);
    cookies.set(challengeCookie, verifier);
    ctx.query.reference = 'different';
    await assert.rejects(controller.review(), /401/);
    ctx.query.reference = 'original';
    if (automatic) {
      cookies.set('hdw_review_preference', 'signed-out');
      await assert.rejects(controller.review(), /409/);
      cookies.delete('hdw_review_preference');
    }
    await controller.review();
    assert.equal(controller.reviewAccount(link, undefined, { automatic }), 'alice');
    assert.equal(cookies.has(challengeCookie), false);
    await assert.rejects(controller.review(), /401/);
  });
}

test('share logout blocks a late desktop session until the link opens again', async () => {
  const controller = reviewController(async () => true);
  const link = { id: 'link-1', workspace_id: 'team', project_id: 'task', html_digest: 'digest' };
  const cookies = new Map<string, string>();
  const browserActor = { id: 'alice', username: 'alice', displayName: 'Alice' };
  const account = { id: 'bob', username: 'bob', displayName: 'Bob' };
  const desktopActor = { id: 'desktop', username: 'desktop-user', displayName: 'Desktop user' };
  const accounts = new Map([[account.username, account], [desktopActor.username, desktopActor]]);
  let preferenceCookie = '';
  let requestHeaders: Record<string, string> = { origin: 'https://share.test' };
  const ctx = {
    method: 'GET', params: {}, ip: '127.0.0.1', request: { body: {} as Record<string, string> },
    state: { reviewLink: link, reviewActor: browserActor,
      findReviewActor: async (username: string) => accounts.get(username) },
    get: (name: string) => requestHeaders[name] ?? '',
    cookies: { get: (name: string) => cookies.get(name) },
    append: (_name: string, value: string) => {
      const [name, data] = value.split(';')[0].split('=');
      if (name === 'hdw_review_preference') preferenceCookie = value;
      if (data) cookies.set(name, data);
      else cookies.delete(name);
    },
    remove() {},
    body: {} as any,
  };
  controller.ctx = ctx;
  controller.pullComments = async () => { ctx.body = { comments: [] }; };
  const existingGuest = controller.reviewGuest(link, 'Guest');
  async function read(opening = false, fetchSite = 'same-origin') {
    ctx.method = 'GET';
    requestHeaders = { 'x-hdw-share-open': opening ? '1' : '', 'sec-fetch-site': fetchSite };
    await controller.review();
    return ctx.body.actor;
  }
  async function write(body: Record<string, string>) {
    ctx.method = 'POST';
    requestHeaders = { origin: 'https://share.test' };
    ctx.request.body = body;
    await controller.review();
  }
  assert.equal((await read()).id, browserActor.id);
  controller.reviewAccount(link, desktopActor.username, { automatic: true });
  assert.equal((await read()).id, desktopActor.id);
  assert.equal(ctx.body.autoDesktopLoginAvailable, true);
  await write({ action: 'logout' });
  assert.match(preferenceCookie, /^hdw_review_preference=signed-out; Max-Age=2592000;/);
  controller.reviewAccount(link, desktopActor.username, { automatic: true });
  assert.equal(await read(), null);
  assert.equal(ctx.body.guestDisplayName, 'Guest');
  assert.equal(ctx.body.autoDesktopLoginAvailable, false);
  await write({ action: 'guest', nickname: 'Guest' });
  assert.match(preferenceCookie, /^hdw_review_preference=guest; Max-Age=2592000;/);
  assert.equal((await read(true)).id, existingGuest.id);
  assert.equal(cookies.get('hdw_review_preference'), 'guest');
  await write({ action: 'guest', nickname: 'Renamed guest' });
  assert.equal((await read()).id, existingGuest.id);
  assert.equal(ctx.body.actor.displayName, 'Renamed guest');
  assert.equal(ctx.body.guestDisplayName, 'Renamed guest');
  assert.equal(ctx.body.autoDesktopLoginAvailable, false);
  await write({ action: 'login', username: 'bob', password: 'test-password' });
  assert.equal((await read()).id, account.id);
  await write({ action: 'logout' });
  assert.equal(cookies.has('hdw_review_account'), false);
  assert.equal(await read(), null);
  assert.equal(await read(true, 'cross-site'), null);
  assert.equal(cookies.get('hdw_review_preference'), 'signed-out');
  delete (ctx.state as { reviewActor?: typeof browserActor }).reviewActor;
  await read(true);
  assert.match(preferenceCookie, /^hdw_review_preference=; Max-Age=0;/);
  assert.equal(cookies.has('hdw_review_preference'), false);
  assert.equal(ctx.body.autoDesktopLoginAvailable, true);
  assert.equal(ctx.body.guestDisplayName, 'Renamed guest');
  assert.ok(cookies.has('hdw_review'));
});

test('signing in preserves same-browser guest edit rights and the original author', async () => {
  const controller = reviewController();
  const link = { id: 'link-1', workspace_id: 'team', project_id: 'task', html_digest: 'digest' };
  const cookies = new Map<string, string>();
  const ctx = {
    method: 'GET', params: {},
    state: { reviewLink: link, reviewActor: { id: 'alice', displayName: 'Alice', username: 'alice' } },
    request: { body: {} as Record<string, string> },
    get: () => 'https://share.test',
    cookies: { get: (name: string) => cookies.get(name) },
    append: (_name: string, value: string) => {
      const [name, data] = value.split(';')[0].split('=');
      cookies.set(name, data);
    },
    remove() {},
    throw(status: number) { throw new Error(String(status)); },
    body: {} as any,
  };
  controller.ctx = ctx;
  const guest = controller.reviewGuest(link, 'Original guest');
  const remote = { id: 'guest-note', filePath: 'index.html', memberId: guest.id, displayName: guest.displayName };
  controller.pullComments = async () => { ctx.body = { comments: [remote] }; };
  await controller.review();
  assert.equal(ctx.body.actor.id, 'alice');
  assert.equal(ctx.body.actor.isGuest, false);
  assert.equal(ctx.body.actor.avatarUrl, '/hdw/api/community/avatar/alice');
  assert.equal(ctx.body.comments[0].authoredByViewer, true);
  assert.equal(ctx.body.comments[0].canChangeStatus, false);
  assert.equal(ctx.body.comments[0].displayName, 'Original guest');

  const changes: Array<Record<string, unknown>> = [];
  const knex = Object.assign(() => ({
    where() { return this; },
    first: async () => ({ id: remote.id, member_id: guest.id, file_path: remote.filePath }),
    update(change: Record<string, unknown>) {
      changes.push(change);
      return { returning: async () => [{ seq: 4 }] };
    },
  }), { raw: (sql: string) => sql });
  controller.getKnex = () => knex;
  ctx.method = 'POST';
  ctx.request.body = { action: 'edit', id: remote.id, note: 'Updated guest note' };
  await controller.review();
  assert.deepEqual(Object.keys(changes[0]).sort(), ['note', 'seq', 'updated_at']);
  ctx.request.body = { action: 'delete', id: remote.id };
  await controller.review();
  assert.equal(changes[1].deleted, true);
  cookies.delete('hdw_review');
  await assert.rejects(controller.review(), /403/);
});

test('a guest cookie is reusable for the original share and rejected for another share', () => {
  const controller = reviewController();
  let cookie = '';
  controller.ctx = {
    secure: true, get: () => 'https://share.test',
    cookies: { get: () => cookie.split(';')[0].slice('hdw_review='.length) },
    append: (_name: string, value: string) => { cookie = value; },
  };
  const guest = controller.reviewGuest({ id: 'link-1' }, '访客');
  assert.match(cookie, /HttpOnly; SameSite=Strict; Secure/);
  assert.equal(controller.reviewGuest({ id: 'link-1' }).id, guest.id);
  assert.equal(controller.reviewGuest({ id: 'link-2' }), null);
  cookie = cookie.replace(/\.[a-f0-9]/, '.z');
  assert.equal(controller.reviewGuest({ id: 'link-1' }), null);
});

test('share review delegates in both directions using the resolved task and published files', async () => {
  const controller = reviewController();
  const ctx = {
    method: 'POST', params: { teamId: 'forged', projectId: 'forged' },
    state: {
      reviewLink: { id: 'link-1', workspace_id: 'team', project_id: 'task', html_digest: 'digest' },
      reviewActor: { id: 'actor', displayName: 'Alice', username: 'alice' },
    },
    request: { body: { action: 'create', filePath: 'index.html', note: ' A note ', position: { x: 120, y: 320 },
      memberId: 'forged', username: 'forged' } },
    body: {} as any, remove() {},
  };
  controller.ctx = ctx;
  controller.getKnex = () => { throw new Error('Unexpected database call'); };
  controller.pushComment = async () => {
    const comment = (ctx.request.body as any).comment;
    assert.equal(comment.memberId, 'actor');
    assert.equal(comment.username, 'alice');
    assert.equal(comment.note, 'A note');
    assert.equal(comment.position.y, 320);
    ctx.body = { seq: 12 };
  };
  await controller.review();
  assert.deepEqual(ctx.params, { teamId: 'team', projectId: 'task' });
  assert.equal(ctx.body.seq, 12);

  ctx.method = 'GET';
  controller.pullComments = async () => {
    ctx.body = { comments: [
      { id: 'visible', filePath: 'index.html', username: 'alice' },
      { id: 'private', filePath: 'unpublished.html', username: 'bob' },
      { id: 'removed', filePath: '', deleted: true },
    ] };
  };
  await controller.review();
  assert.deepEqual(Array.from(ctx.body.comments, (comment: any) => comment.id), ['visible', 'removed']);
  assert.equal(ctx.body.comments[0].authoredByViewer, true);
  assert.equal(Object.hasOwn(ctx.body.comments[0], 'username'), false);
});

test('overview review uses the current reference task and rejects comments on other files', async () => {
  const controller = reviewController();
  const ctx = {
    method: 'GET', params: { teamId: 'forged', projectId: 'forged' },
    state: {
      reviewLink: { id: 'overview', workspace_id: 'team', project_id: null },
      overviewReview: { projectId: 'second-task', filePath: 'index.html' },
      reviewActor: { id: 'actor', displayName: 'Alice', username: 'alice' },
    },
    request: { body: {} as any }, body: {} as any, remove() {},
    throw(status: number, message: string) { throw Object.assign(new Error(message), { status }); },
  };
  controller.ctx = ctx;
  controller.pullComments = async () => {
    assert.deepEqual(ctx.params, { teamId: 'team', projectId: 'second-task' });
    ctx.body = { comments: [{ id: 'visible', filePath: 'index.html' }, { id: 'private', filePath: 'unreferenced.html' }] };
  };
  await controller.review();
  assert.deepEqual(Array.from(ctx.body.comments, (item: { id: string }) => item.id), ['visible']);
  ctx.method = 'POST';
  ctx.request.body = { action: 'create', filePath: 'unreferenced.html', note: 'test', position: { x: 20, y: 30 } };
  controller.pushComment = () => assert.fail('unreferenced comment must never be saved');
  await assert.rejects(controller.review(), { status: 400, message: 'INVALID_FILE' });
  ctx.request.body.filePath = 'index.html';
  controller.pushComment = () => {
    assert.deepEqual(ctx.params, { teamId: 'team', projectId: 'second-task' });
    assert.equal(ctx.request.body.comment.memberId, 'actor');
    assert.equal(ctx.request.body.comment.filePath, 'index.html');
  };
  await controller.review();
});
test('0.21.3 Cookie-only project lists resolve the OA identity before checking team membership', async () => {
  const f = fixture({ workspace_members: [{ workspace_id: 'team', username: 'alice', workspace_member_id: 'team-alice', role: 'member' }] });
  const request = { headers: { cookie: 'session=fake' }, params: { workspaceId: 'team' } };
  const first = await f.call('teamProject', 'list', request);
  assert.equal(first.invoked, true);
  assert.equal(first.ctx.state.user.username, 'alice');
  const second = await f.call('teamProject', 'list', request);
  assert.equal(second.invoked, true);
  assert.equal(second.validations, 1);
  const stranger = await f.call('teamProject', 'list', { ...request, params: { workspaceId: 'other-team' } });
  assert.equal(stranger.invoked, false);
  assert.equal(stranger.ctx.status, 403);
});
test('Cookie-only project lists reject missing or expired sessions', async () => {
  for (const [valid, headers] of [[true, {}], [false, { cookie: 'session=fake' }]] as const) {
    const result = await fixture({}, valid).call('teamProject', 'list', { headers });
    assert.equal(result.invoked, false);
    assert.equal(result.ctx.status, 401);
  }
});
test('a cached Cookie-only identity cannot be replaced by a claimed username', async () => {
  const f = fixture();
  assert.equal((await f.call('teamProject', 'list', { headers: { cookie: 'session=fake' } })).invoked, true);
  const forged = await f.call('teamProject', 'list', { headers: { cookie: 'session=fake', 'x-hdw-username': 'bob' } });
  assert.equal(forged.invoked, false);
  assert.equal(forged.ctx.status, 401);
  assert.equal(forged.validations, 1);
});
test('legacy clients can browse explicitly public Skill and MCP catalogs without a session', async () => {
  for (const kind of ['skill', 'mcp']) {
    const result = await fixture().call('resource', 'list', {
      headers: {}, query: { kind, scope: 'public' },
    });
    assert.equal(result.invoked, true);
    assert.equal(result.validations, 0);
  }
  for (const query of [{ kind: 'skill' }, { kind: 'skill', scope: 'private' }, { kind: 'project', scope: 'public' }]) {
    assert.equal((await fixture().call('resource', 'list', { headers: {}, query })).ctx.status, 401);
  }
});
test('legacy public resource reads authorize the persisted scope and published ref only', async () => {
  for (const kind of ['skill', 'mcp']) {
    const f = fixture({ resources: [{ id: 'public', workspace_id: personal, scope: 'public', kind }] });
    const params = { workspaceId: personal, resourceId: 'public', ref: 'published' };
    for (const action of ['show', 'head', 'materialize']) {
      assert.equal((await f.call('resource', action, { params, headers: {}, method: action === 'materialize' ? 'POST' : 'GET' })).invoked, true);
    }
    for (const [action, method] of [['update', 'PUT'], ['publish', 'PUT'], ['remove', 'DELETE']]) {
      assert.equal((await f.call('resource', action, { params, method, headers: {} })).ctx.status, 401);
    }
    assert.equal((await f.call('resource', 'head', { params: { ...params, ref: 'draft' }, headers: {} })).ctx.status, 401);
    assert.equal((await f.call('resource', 'materialize', { params, method: 'POST', headers: {}, request: { body: { ref: 'draft' } } })).ctx.status, 401);
    assert.equal((await f.call('resource', 'show', { params: { ...params, workspaceId: 'other' }, headers: {} })).ctx.status, 401);
  }
  for (const extra of [{ scope: null }, { scope: 'public', deleted_at: '2026-10-23' }, { scope: 'public', kind: 'project' }]) {
    const f = fixture({ resources: [{ id: 'public', workspace_id: personal, kind: 'skill', ...extra }] });
    assert.equal((await f.call('resource', 'show', { params: { workspaceId: personal, resourceId: 'public' }, headers: {} })).ctx.status, 401);
  }
});
test('a withdrawn community snapshot is only readable by its author', async () => {
  const params = { workspaceId: 'team', resourceId: 'withdrawn', ref: 'published' };
  const row = { id: 'withdrawn', workspace_id: 'team', owner_member_id: 'bob', kind: 'skill', scope: 'community-unpublished' };
  const f = fixture({
    resources: [row],
    workspace_members: [{ workspace_id: 'team', username: 'alice', workspace_member_id: 'alice', role: 'admin' }],
  });
  assert.equal((await f.call('resource', 'show', { params, headers: {} })).ctx.status, 401);
  assert.equal((await f.call('resource', 'show', { params })).ctx.status, 403);
  assert.equal((await f.call('resource', 'materialize', { params, method: 'POST' })).ctx.status, 403);
  assert.equal((await f.call('resource', 'list', { params, query: { scope: row.scope } })).ctx.status, 403);
  assert.equal((await f.call('resource', 'setCommunityPublication', { params, method: 'PUT' })).ctx.status, 403);
  const owner = fixture({
    resources: [row],
    workspace_members: [{ workspace_id: 'team', username: 'alice', workspace_member_id: 'bob', role: 'member' }],
  });
  assert.equal((await owner.call('resource', 'show', { params })).invoked, true);
});
test('anonymous blob reads are limited to live published public Skill or MCP bytes', async () => {
  const row = { 'vb.digest': 'allowed', 'rr.ref': 'published', 'r.workspace_id': personal, 'r.scope': 'public', 'r.kind': 'skill', 'r.deleted_at': null };
  for (const patch of [{}, { 'r.kind': 'mcp' }, { 'rr.ref': 'draft' }, { 'r.scope': null }, { 'r.deleted_at': '2026-10-23' }, { 'r.kind': 'project' }, { 'r.workspace_id': 'other' }, { 'vb.digest': 'private' }]) {
    const result = await fixture({ 'resource_version_blobs as vb': [{ ...row, ...patch }] }).call('blob', 'download', {
      headers: {}, params: { workspaceId: personal, digest: 'allowed' },
    });
    assert.equal(result.invoked, Object.keys(patch).length === 0 || patch['r.kind'] === 'mcp');
  }
});
test('legacy share-list username and recipient ID cannot replace a verified session', async () => {
  for (const domain of ['sharedSpace', 'resourceShare']) {
    const result = await fixture().call(domain, 'sharedWithMe', {
      headers: {}, query: { username: 'alice', recipient_member_id: ids.getSharedSpaceMemberId('alice') },
    });
    assert.equal(result.invoked, false);
    assert.equal(result.ctx.status, 401);
    assert.equal(result.validations, 0);
  }
});
test('forwarded session verifies the actor and overrides stale share-list usernames', async () => {
  for (const domain of ['sharedSpace', 'resourceShare']) {
    const result = await fixture().call(domain, 'sharedWithMe', {
      headers: { 'x-hdw-username': 'alice', 'x-hdw-oa-session': Buffer.from(JSON.stringify([{ name: 'session', value: 'fake' }])).toString('base64') },
      query: { username: 'bob' },
    });
    assert.equal(result.invoked, true);
    assert.equal(result.ctx.query.username, 'alice');
    assert.equal(result.validations, 1);
  }
});
test('request owner is replaced by the verified directory member', async () => {
  const { invoked, ctx } = await fixture().call('resource', 'create', { method: 'POST', request: { body: { ownerMemberId: 'bob' } } });
  assert.equal(invoked, true); assert.equal(ctx.request.body.ownerMemberId, 'alice');
});

test('team project sharing allows formal members without requiring project ownership', async () => {
  for (const role of ['owner', 'admin', 'member', 'guest', null]) {
    const f = fixture({
      workspace_members: role ? [{ workspace_id: 'team', username: 'alice', workspace_member_id: 'team-alice', role }] : [],
      resources: [{ id: 'source', workspace_id: 'team', kind: 'project', owner_member_id: 'team-bob' }],
      team_projects: [{ workspace_id: 'team', project_id: 'project', resource_id: 'source' }],
    });
    const result = await f.call('sharedSpace', 'share', {
      method: 'POST', params: {}, request: { body: {
        project_id: 'project', home_workspace_id: 'team', created_by_username: 'bob',
      } },
    });
    const allowed = role !== 'guest' && role !== null;
    assert.equal(result.invoked, allowed, String(role));
    if (allowed) {
      assert.equal(result.ctx.request.body.created_by_username, 'alice');
      assert.equal(result.ctx.request.body.created_by_member_id, ids.getSharedSpaceMemberId('alice'));
    } else {
      assert.equal(result.ctx.status, 403);
    }
  }
});

test('only the personal project owner may transfer into a writable team', async () => {
  for (const [owner, targetRole, allowed] of [['alice', 'member', true], ['bob', 'admin', false], ['alice', 'guest', false]] as const) {
    const f = fixture({
      workspace_members: [
        { workspace_id: personal, username: 'alice', workspace_member_id: 'alice', role: 'member' },
        { workspace_id: 'team', username: 'alice', workspace_member_id: 'team-alice', role: targetRole },
      ],
      team_projects: [{ workspace_id: personal, project_id: 'project', resource_id: 'source' }],
      resources: [{ workspace_id: personal, id: 'source', kind: 'project', owner_member_id: owner }],
    });
    const result = await f.call('teamProject', 'transfer', { method: 'POST',
      params: { workspaceId: personal, projectId: 'project' }, request: { body: { targetWorkspaceId: 'team' } },
    });
    assert.equal(result.invoked, allowed);
    if (!allowed) assert.equal(result.ctx.status, 403);
  }
});

test('team creators may transfer to Personal while management rights never substitute for ownership', async () => {
  for (const [owner, sourceRole, targetRole, allowed] of [
    ['team-alice', 'member', 'member', true],
    ['team-alice', 'owner', 'member', true],
    ['team-alice', 'admin', 'member', true],
    ['bob', 'owner', 'member', false],
    ['bob', 'admin', 'member', false],
    ['team-alice', 'guest', 'member', false],
    ['team-alice', 'member', 'guest', false],
  ] as const) {
    const f = fixture({
      workspace_members: [
        { workspace_id: personal, username: 'alice', workspace_member_id: 'alice', role: targetRole },
        { workspace_id: 'team', username: 'alice', workspace_member_id: 'team-alice', role: sourceRole },
      ],
      team_projects: [{ workspace_id: 'team', project_id: 'project', resource_id: 'source' }],
      resources: [{ workspace_id: 'team', id: 'source', kind: 'project', owner_member_id: owner }],
    });
    const result = await f.call('teamProject', 'transfer', { method: 'POST',
      params: { workspaceId: 'team', projectId: 'project' }, request: { body: { targetWorkspaceId: personal } },
    });
    assert.equal(result.invoked, allowed, `${owner}/${sourceRole}/${targetRole}`);
    if (!allowed) assert.equal(result.ctx.status, 403);
  }
});

test('team assets cannot transfer directly to another team or the same workspace', async () => {
  for (const targetWorkspaceId of ['other-team', 'team']) {
    const result = await fixture().call('teamProject', 'transfer', { method: 'POST',
      params: { workspaceId: 'team', projectId: 'project' }, request: { body: { targetWorkspaceId } },
    });
    assert.equal(result.invoked, false);
    assert.equal(result.ctx.status, 403);
  }
});
test('private resource of another personal-space user is not readable or deletable', async () => {
  for (const method of ['GET', 'DELETE']) {
    const { invoked, ctx } = await fixture().call('resource', method === 'GET' ? 'show' : 'remove', { method, params: { workspaceId: personal, resourceId: 'bob-private' } });
    assert.equal(invoked, false); assert.equal(ctx.status, 403);
  }
});
test('recipient grants permit reads but never ownership changes', async () => {
  const f = fixture({ workspace_resource_shares: [{ resource_id: 'bob-private', home_workspace_id: personal, recipient_member_id: ids.getSharedSpaceMemberId('alice') }] });
  const params = { workspaceId: personal, resourceId: 'bob-private' };
  assert.equal((await f.call('resource', 'show', { params })).invoked, true);
  assert.equal((await f.call('resource', 'update', { params, method: 'PUT' })).ctx.status, 403);
});
test('cross-workspace resource grant permits an authenticated recipient but rejects strangers', async () => {
  const record = { id: 'private-source', workspace_id: 'owner-team', owner_member_id: 'owner-member', kind: 'mcp', scope: null };
  const recipient = ids.getSharedSpaceMemberId('alice');
  const f = fixture({ resources: [record], workspace_resource_shares: [{
    resource_id: 'private-source', home_workspace_id: 'owner-team', recipient_member_id: recipient,
  }] });
  const params = { workspaceId: 'owner-team', resourceId: 'private-source' };
  assert.equal((await f.call('resource', 'show', { params })).invoked, true);
  assert.equal((await f.call('resource', 'remove', { method: 'DELETE', params })).ctx.status, 403);
  const stranger = fixture({ resources: [record] });
  assert.equal((await stranger.call('resource', 'show', { params })).ctx.status, 403);
});

test('MCP reference publication preserves trusted provenance through the metadata filter', async () => {
  const metadata = {
    id: 'template', label: 'MCP', transport: 'http', url: 'https://example.invalid',
    publicationSourceType: 'reference', communitySourceResourceId: 'original-mcp',
    communitySourceWorkspaceId: personal, publishedAt: '2026-10-27T00:00:00.000Z',
    publicationVersion: 1, legacyCommunityUnpublishedAt: '2026-10-28T00:00:00.000Z',
    arbitraryCredential: 'must never persist',
  };
  const { invoked, ctx } = await fixture().call('resource', 'create', {
    method: 'POST', request: { body: { kind: 'mcp', metadata } },
  });
  assert.equal(invoked, true);
  for (const key of ['publicationSourceType', 'communitySourceResourceId', 'communitySourceWorkspaceId',
    'publishedAt', 'publicationVersion', 'legacyCommunityUnpublishedAt']) {
    assert.equal(ctx.request.body.metadata[key], metadata[key], key);
  }
  assert.equal(ctx.request.body.metadata.arbitraryCredential, undefined);
});

test('workspace path must match even when resource ID is known', async () => {
  const result = await fixture().call('resource', 'remove', { method: 'DELETE', params: { workspaceId: 'other', resourceId: 'bob-private' } });
  assert.equal(result.invoked, false); assert.equal(result.ctx.status, 404);
});
test('a stale publisher cannot revive a transferred source resource', async () => {
  const f = fixture({ resources: [{ id: 'old', workspace_id: personal, owner_member_id: 'alice', deleted_at: '2026-10-23' }] });
  const result = await f.call('resource', 'publish', { method: 'PUT', params: { workspaceId: personal, resourceId: 'old' } });
  assert.equal(result.invoked, false); assert.equal(result.ctx.status, 410);
});
test('share removal cannot target another issuer or recipient', async () => {
  const result = await fixture({ workspace_project_shares: [{ id: 'grant', created_by_username: 'bob', recipient_member_id: 'carol' }] })
    .call('sharedSpace', 'unshare', { method: 'DELETE', params: { share_id: 'grant' } });
  assert.equal(result.invoked, false); assert.equal(result.ctx.status, 403);
});
test('folder descendant read accepts ancestor grant and mutation still fails', async () => {
  const f = fixture({ folders: [
    { folder_id: 'child', folder_pid: 'root', workspace_id: personal, owner_member_id: 'bob' },
    { folder_id: 'root', folder_pid: null, workspace_id: personal, owner_member_id: 'bob' },
  ], folder_shares: [{ folder_id: 'root', recipient_member_id: ids.getSharedSpaceMemberId('alice') }] });
  assert.equal((await f.call('folder', 'detail', { params: {}, query: { folder_id: 'child' } })).invoked, true);
  assert.equal((await f.call('folder', 'rename', { method: 'POST', params: {}, request: { body: { folder_id: 'child' } } })).ctx.status, 403);
});
test('public share blob capability is limited to the shared immutable version', async () => {
  const f = fixture({ share_links: [{ token: 'token', workspace_id: personal, version_id: 'v1' }], resource_version_blobs: [{ version_id: 'v1', digest: 'allowed' }] });
  for (const digest of ['allowed', 'private']) {
    const result = await f.call('blob', 'download', { headers: {}, params: { workspaceId: personal, digest }, query: { share_token: 'token' } });
    assert.equal(result.invoked, digest === 'allowed');
  }
});
test('batch folder creation accepts new parents but rejects cycles and foreign parents', async () => {
  const f = fixture({ folders: [{ folder_id: 'foreign', workspace_id: 'other', owner_member_id: 'alice' }],
    workspace_members: [
      { workspace_id: personal, username: 'alice', workspace_member_id: 'alice', role: 'member' },
      { workspace_id: 'other', username: 'alice', workspace_member_id: 'alice', role: 'member' },
    ] });
  const call = (folders: object[]) => f.call('folder', 'create', { method: 'POST', request: { body: { workspace_id: personal, folders } } });
  const result = await call([{ folder_id: 'parent' }, { folder_id: 'child', folder_pid: 'parent' }]);
  assert.equal(result.invoked, true);
  assert.equal(result.ctx.state.folderOwnerMemberId, 'alice');
  assert.equal((await call([{ folder_id: 'a', folder_pid: 'b' }, { folder_id: 'b', folder_pid: 'a' }])).ctx.status, 400);
  assert.equal((await call([{ folder_id: 'a', folder_pid: 'foreign' }])).ctx.status, 409);
});
test('bulk personal folder move checks every source owner and deletion stamps the verified operator', async () => {
  const f = fixture({ folders: [
    { folder_id: 'mine', workspace_id: personal, owner_member_id: 'alice' },
    { folder_id: 'theirs', workspace_id: personal, owner_member_id: 'bob' },
  ] });
  const move = await f.call('folder', 'move', { method: 'POST', request: { body: { folder_ids: ['mine', 'theirs'] } } });
  assert.equal(move.invoked, false); assert.equal(move.ctx.status, 403);
  const del = await f.call('folder', 'del', { method: 'DELETE', params: { folder_id: 'mine' }, query: { operator_member_id: 'bob' } });
  assert.equal(del.invoked, true); assert.equal(del.ctx.query.operator_member_id, 'alice');
});
test('shared-folder project grants use the authenticated issuer', async () => {
  const f = fixture({ folders: [{ folder_id: 'mine', workspace_id: personal, owner_member_id: 'alice' }] });
  const result = await f.call('folder', 'shareProjects', { method: 'POST', request: { body: { folder_id: 'mine', created_by_username: 'bob', created_by_member_id: 'bob' } } });
  assert.equal(result.invoked, true);
  assert.equal(result.ctx.request.body.created_by_username, 'alice');
  assert.equal(result.ctx.request.body.created_by_member_id, ids.getSharedSpaceMemberId('alice'));
});
test('team managers can delete native Skill/MCP but not other resource kinds or another workspace', async () => {
  const workspaceId = 'team-delete-roles';
  for (const kind of ['skill', 'mcp', 'project'] as const) {
    for (const role of ['owner', 'admin', 'member', 'guest'] as const) {
      const f = fixture({
        workspace_members: [{ workspace_id: workspaceId, username: 'alice', workspace_member_id: 'alice', role }],
        resources: [{ id: 'resource-1', workspace_id: workspaceId, kind, owner_member_id: 'bob' }],
      });
      const result = await f.call('resource', 'remove', {
        method: 'DELETE', params: { workspaceId, resourceId: 'resource-1' },
      });
      const allowed = kind !== 'project' && (role === 'owner' || role === 'admin');
      assert.equal(result.invoked, allowed, `${kind} / ${role}`);
      if (!allowed) assert.equal(result.ctx.status, 403);
    }
  }
});

test('team project removal accepts managers and the creator, not other members or guests', async () => {
  const workspaceId = 'team-project-delete';
  for (const [role, ownerId, allowed] of [
    ['owner', 'bob', true], ['admin', 'bob', true], ['member', 'bob', false],
    ['member', 'alice', true], ['guest', 'alice', false],
  ] as const) {
    const f = fixture({
      workspace_members: [{ workspace_id: workspaceId, username: 'alice', workspace_member_id: 'alice', role }],
      resources: [{ id: 'resource-1', workspace_id: workspaceId, kind: 'project', owner_member_id: ownerId }],
      team_projects: [{ project_id: 'project-1', workspace_id: workspaceId, resource_id: 'resource-1' }],
    });
    const result = await f.call('teamProject', 'remove', {
      method: 'DELETE', params: { workspaceId, projectId: 'project-1' },
    });
    assert.equal(result.invoked, allowed, `${role} / creator ${ownerId}`);
    if (!allowed) assert.equal(result.ctx.status, 403);
  }
});

test('team folder placement admits managers and project creators but not unrelated members or guests', async () => {
  const workspaceId = 'team-folder-roles';
  for (const [role, owner, allowed] of [
    ['owner', 'bob', true], ['admin', 'bob', true], ['member', 'bob', false],
    ['member', 'alice', true], ['guest', 'alice', false],
  ] as const) {
    const f = fixture({
      workspace_members: [{ workspace_id: workspaceId, username: 'alice', workspace_member_id: 'alice', role }],
      resources: [{ id: 'resource', workspace_id: workspaceId, kind: 'project', owner_member_id: owner }],
      team_projects: [{ project_id: 'project-1', workspace_id: workspaceId, resource_id: 'resource' }],
    });
    const result = await f.call('folder', 'moveProject', {
      method: 'POST', params: {}, request: { body: { workspace_id: workspaceId, project_id: 'project-1', folder_id: null } },
    });
    assert.equal(result.invoked, allowed, `${role} / ${owner}`);
    if (!allowed) assert.equal(result.ctx.status, 403);
  }
});

test('team folder-project sharing permits members but not guests or foreign projects', async () => {
  const workspaceId = 'team-folder-share';
  const data = {
    resources: [{ id: 'resource', workspace_id: workspaceId, kind: 'project', owner_member_id: 'bob' }],
    team_projects: [{ project_id: 'project-1', workspace_id: workspaceId, resource_id: 'resource' }],
  };
  for (const role of ['member', 'guest'] as const) {
    const f = fixture({ ...data,
      workspace_members: [{ workspace_id: workspaceId, username: 'alice', workspace_member_id: 'alice', role }],
    });
    const result = await f.call('folder', 'shareProjects', {
      method: 'POST', params: {}, request: { body: { workspace_id: workspaceId, project_ids: ['project-1'] } },
    });
    assert.equal(result.invoked, role === 'member');
    if (role === 'guest') assert.equal(result.ctx.status, 403);
  }
  const f = fixture({ ...data,
    workspace_members: [{ workspace_id: 'foreign-team', username: 'alice', workspace_member_id: 'alice', role: 'admin' }],
  });
  const rejected = await f.call('folder', 'moveProject', {
    method: 'POST', params: {}, request: { body: { workspace_id: 'foreign-team', project_id: 'project-1' } },
  });
  assert.equal(rejected.invoked, false);
  assert.equal(rejected.ctx.status, 404);
});

test('cross-team project transfers admit source managers and creators with writable target membership', async () => {
  for (const [sourceRole, targetRole, owner, allowed] of [
    ['owner', 'member', 'alice', true], ['admin', 'admin', 'alice', true],
    ['member', 'owner', 'alice', true], ['guest', 'member', 'alice', false],
    ['owner', 'guest', 'alice', false], ['member', null, 'alice', false],
    ['owner', 'member', 'bob', true], ['admin', 'member', 'bob', true],
    ['member', 'member', 'bob', false],
  ] as const) {
    const f = fixture({
      workspace_members: [
        { workspace_id: 'transfer-source', username: 'alice', workspace_member_id: 'alice', role: sourceRole },
        ...(targetRole ? [{ workspace_id: 'other-team', username: 'alice', workspace_member_id: 'target-alice', role: targetRole }] : []),
      ],
      resources: [{ id: 'resource', workspace_id: 'transfer-source', owner_member_id: owner, kind: 'project' }],
      team_projects: [{ project_id: 'project', workspace_id: 'transfer-source', resource_id: 'resource' }],
    });
    const result = await f.call('teamProject', 'transfer', {
      method: 'POST', params: { workspaceId: 'transfer-source', projectId: 'project' },
      request: { body: { targetWorkspaceId: 'other-team' } },
    });
    assert.equal(result.invoked, allowed, `${sourceRole}/${targetRole}/${owner}`);
    if (!allowed) assert.equal(result.ctx.status, 403);
  }
});

test('guests may inspect existing links and add comments, but only formal members can generate links', async () => {
  const workspaceId = 'team-sharing';
  const rows = {
    resources: [{ id: 'resource', workspace_id: workspaceId, kind: 'project', owner_member_id: 'creator' }],
    team_projects: [{ project_id: 'project', workspace_id: workspaceId, resource_id: 'resource' }],
  };
  for (const role of ['guest', 'member', 'admin'] as const) {
    const f = fixture({ ...rows,
      workspace_members: [{ workspace_id: workspaceId, username: 'alice', workspace_member_id: 'alice', role }],
    });
    const view = await f.call('shareLink', 'get', {
      method: 'GET', params: {}, query: { workspace_id: workspaceId, project_id: 'project' },
    });
    assert.equal(view.invoked, true, role);
    const generate = await f.call('shareLink', 'generate', {
      method: 'POST', params: {}, request: { body: { workspace_id: workspaceId, project_id: 'project' } },
    });
    assert.equal(generate.invoked, role !== 'guest', role);
    if (role === 'guest') assert.equal(generate.ctx.status, 403);

    const comment = await f.call('comment', 'pushComment', {
      method: 'POST', params: { teamId: workspaceId, projectId: 'project' },
      request: { body: { comment: { id: 'comment-one', text: 'Feedback' } } },
    });
    assert.equal(comment.invoked, true, role);
    assert.equal(comment.ctx.request.body.comment.memberId, 'alice');
  }
});

test('task link revocation requires task ownership and resolves the workspace for legacy requests', async () => {
  const workspaceId = 'team-sharing';
  for (const [memberId, role, allowed] of [ ['creator', 'member', true], ['admin', 'admin', false], ['creator', 'guest', false] ] as const) {
    const f = fixture({
      resources: [{ id: 'resource', workspace_id: workspaceId, kind: 'project', owner_member_id: 'creator' }],
      team_projects: [{ project_id: 'task', workspace_id: workspaceId, resource_id: 'resource' }],
      share_links: [{ project_id: 'task', workspace_id: workspaceId }],
      workspace_members: [{ workspace_id: workspaceId, username: 'alice', workspace_member_id: memberId, role }],
    });
    const result = await f.call('shareLink', 'revoke', { method: 'DELETE', params: {}, query: { project_id: 'task' } });
    assert.equal(result.invoked, allowed, role);
    if (allowed) assert.equal(result.ctx.query.workspace_id, workspaceId);
    else assert.equal(result.ctx.status, 403);
  }
});

function snapshot(): IdentitySnapshot { return { workspace_members: [], resources: [], resource_versions: [], team_projects: [], workspace_project_shares: [], folders: [], folder_shares: [] }; }
test('recovery repairs the exact legacy namespace mismatch and is idempotent', () => {
  const data = snapshot();
  data.workspace_members.push({ workspace_id: personal, username: 'alice', workspace_member_id: ids.getSharedSpaceMemberId('alice') });
  data.resources.push({ id: 'r', workspace_id: personal, owner_member_id: ids.getTeamMemberId(personal, 'alice') });
  const plan = planIdentityRepairs(data);
  assert.equal(plan.repairs.length, 1);
  Object.assign(data.resources[0], plan.repairs[0].after);
  assert.equal(planIdentityRepairs(data).repairs.length, 0);
});
test('recovery never assigns a null owner to the current or only user', () => {
  const data = snapshot();
  data.workspace_members.push({ workspace_id: personal, username: 'alice', workspace_member_id: 'alice' });
  data.resources.push({ id: 'r', workspace_id: personal, owner_member_id: null });
  assert.equal(planIdentityRepairs(data).repairs.length, 0);
  assert.equal(planIdentityRepairs(data).unresolved.length, 1);
});
test('recovery follows the persisted version only when workspace and owner agree', () => {
  const data = snapshot();
  data.workspace_members.push({ workspace_id: 'team', username: 'alice', workspace_member_id: 'alice' });
  data.resources.push({ id: 'transferred-resource', workspace_id: 'team', owner_member_id: 'alice' });
  data.resource_versions.push({ id: 'v', resource_id: 'transferred-resource' });
  data.team_projects.push({ id: 'tp', workspace_id: 'team', owner_member_id: 'alice', resource_id: 'recomputed-wrong-id', last_synced_version_id: 'v' });
  assert.equal(planIdentityRepairs(data).repairs[0]?.after.resource_id, 'transferred-resource');
  data.resources[0].owner_member_id = 'bob';
  assert.equal(planIdentityRepairs(data).repairs.length, 0);
});
test('recovery does not treat a missing resource as an active sharing home', () => {
  const data = snapshot();
  data.workspace_members.push({ workspace_id: 'team', username: 'alice', workspace_member_id: 'alice' });
  data.team_projects.push({ id: 'tp', project_id: 'p', workspace_id: 'team', owner_member_id: 'alice', resource_id: 'missing' });
  data.workspace_project_shares.push({ id: 'share', project_id: 'p', home_workspace_id: 'old', created_by_username: 'alice' });
  assert.equal(planIdentityRepairs(data).repairs.length, 0);
});
test('recovery distinguishes duplicate project IDs by the verified share issuer and resource owner', () => {
  const data = snapshot();
  for (const username of ['alice', 'bob']) {
    data.workspace_members.push({ workspace_id: username, username, workspace_member_id: username });
    data.resources.push({ id: `r-${username}`, workspace_id: username, owner_member_id: username });
    data.team_projects.push({ id: `p-${username}`, project_id: 'duplicate', workspace_id: username, owner_member_id: username, resource_id: `r-${username}` });
  }
  data.workspace_project_shares.push({ id: 'grant', project_id: 'duplicate', home_workspace_id: 'alice', created_by_username: 'alice' });
  assert.equal(planIdentityRepairs(data).unresolved.length, 0);
  data.workspace_project_shares[0].home_workspace_id = 'stale';
  assert.deepEqual(planIdentityRepairs(data).repairs.map(row => row.after), [{ home_workspace_id: 'alice' }]);
  data.resources[0].owner_member_id = 'bob';
  assert.equal(planIdentityRepairs(data).repairs.length, 0);
  assert.ok(planIdentityRepairs(data).unresolved.some(row => row.id === 'grant'));
});
test('recovery keeps a valid recorded home but does not guess between two homes of one issuer', () => {
  const data = snapshot();
  for (const workspace of ['one', 'two']) {
    data.workspace_members.push({ workspace_id: workspace, username: 'alice', workspace_member_id: workspace });
    data.resources.push({ id: `r-${workspace}`, workspace_id: workspace, owner_member_id: workspace });
    data.team_projects.push({ id: `p-${workspace}`, project_id: 'duplicate', workspace_id: workspace, owner_member_id: workspace, resource_id: `r-${workspace}` });
  }
  data.workspace_project_shares.push({ id: 'grant', project_id: 'duplicate', home_workspace_id: 'one', created_by_username: 'alice' });
  assert.equal(planIdentityRepairs(data).unresolved.length, 0);
  data.workspace_project_shares[0].home_workspace_id = 'stale';
  assert.equal(planIdentityRepairs(data).repairs.length, 0);
  assert.ok(planIdentityRepairs(data).unresolved.some(row => row.id === 'grant'));
});

test('project owner can moderate a recipient comment without taking its authorship', async () => {
  const f = fixture({
    resources: [{ id: 'project-resource', workspace_id: personal, owner_member_id: 'alice', kind: 'project' }],
    team_projects: [{ project_id: 'project', workspace_id: personal, resource_id: 'project-resource', owner_member_id: 'alice' }],
    project_comments: [{ id: 'comment', team_id: personal, project_id: 'project', member_id: 'bob', status: 'open', deleted: false }],
  });
  const call = (comment: object) => f.call('comment', 'pushComment', { method: 'POST', params: { teamId: personal, projectId: 'project' }, request: { body: { comment: { id: 'comment', ...comment } } } });
  for (const change of [{ status: 'resolved' }, { deleted: true }]) {
    const result = await call(change);
    assert.equal(result.invoked, true);
    assert.equal(result.ctx.state.commentModeration.id, 'comment');
    assert.equal(result.ctx.request.body.comment.memberId, undefined);
  }
  assert.equal((await call({ note: 'replace recipient text' })).ctx.status, 403);
  assert.equal((await call({ recoveryOnly: true, status: 'resolved' })).ctx.status, 403);
});

test('department reads follow the verified organization, never a caller-supplied department', async () => {
  const base = {
    resources: [{ id: 'department-skill', workspace_id: personal, owner_member_id: 'bob', scope: 'department:platform', kind: 'skill' }],
    community_user_organizations: [{ username: 'alice', department_id: 'platform' }],
  };
  const params = { workspaceId: personal, resourceId: 'department-skill' };
  assert.equal((await fixture(base).call('resource', 'show', { params: { ...params } })).invoked, true);
  assert.equal((await fixture(base).call('resource', 'update', { params: { ...params }, method: 'PUT' })).ctx.status, 403);
  const forged = await fixture({ ...base, community_user_organizations: [{ username: 'alice', department_id: 'other' }] }).call('resource', 'show', { params: { ...params }, query: { department: 'platform' }, request: { body: { department: 'platform' } } });
  assert.equal(forged.ctx.status, 403);
  const publish = await fixture(base).call('resource', 'create', { method: 'POST', request: { body: { kind: 'skill', scope: 'department:other' } } });
  assert.equal(publish.ctx.body.error, 'DEPARTMENT_SCOPE_FORBIDDEN');
});
test('department publication requires a verified organization even for the literal null scope', async () => {
  for (const scope of ['department:null', 'department:platform']) {
    const result = await fixture().call('resource', 'create', { method: 'POST', request: { body: { kind: 'skill', scope } } });
    assert.equal(result.invoked, false);
    assert.equal(result.ctx.status, 403);
    assert.equal(result.ctx.body.error, 'DEPARTMENT_SCOPE_FORBIDDEN');
  }
});
test('migrated resource aliases retain permission checks and never match arbitrary old workspace IDs', async () => {
  const rows = {
    workspace_members: [{ workspace_id: personal, username: 'alice', workspace_member_id: 'personal-alice', role: 'member' }],
    resources: [{ id: 'moved', workspace_id: personal, owner_member_id: 'personal-alice', kind: 'skill', scope: 'department:platform' }],
    community_resource_migrations: [{ resource_id: 'moved', source_workspace_id: 'old-team', target_workspace_id: personal }],
  };
  const own = await fixture(rows).call('resource', 'show', { params: { workspaceId: 'old-team', resourceId: 'moved' } });
  assert.equal(own.invoked, true); assert.equal(own.ctx.params.workspaceId, personal);
  const wrong = await fixture(rows).call('resource', 'show', { params: { workspaceId: 'unrelated', resourceId: 'moved' } });
  assert.equal(wrong.ctx.status, 404);
});


test('personal workspace members cannot post revisions or batch library writes', async () => {
  const { call } = fixture({ workspaces: [{ workspace_id: personal }] });
  const result = await call('workspaceLibrary', 'write', { method: 'POST', params: { workspaceId: personal } });
  assert.equal(result.invoked, false);
  assert.equal(result.ctx.status, 403);
});

test('project library allows guest previews but rejects writes and non-member project access', async () => {
  const { call } = fixture({
    workspaces: [{ workspace_id: 'project-one' }],
    workspace_members: [{ workspace_id: 'project-one', username: 'alice', workspace_member_id: 'alice', role: 'guest' }],
  });
  assert.equal((await call('workspaceLibrary', 'preview', { params: { workspaceId: 'project-one' } })).invoked, true);
  const write = await call('workspaceLibrary', 'write', { method: 'POST', params: { workspaceId: 'project-one' } });
  assert.equal(write.invoked, false);
  assert.equal(write.ctx.status, 403);
  assert.equal((await call('workspaceLibrary', 'list', { params: { workspaceId: 'project-two' } })).invoked, false);
});

test('generic resource APIs cannot bypass project-library download and ownership rules', async () => {
  const { call } = fixture({ resources: [{ id: 'library-file', workspace_id: personal, kind: 'workspace_library', owner_member_id: 'alice' }] });
  const read = await call('resource', 'show', { params: { workspaceId: personal, resourceId: 'library-file' } });
  assert.equal(read.invoked, false);
  assert.equal(read.ctx.status, 403);
  const create = await call('resource', 'create', { method: 'POST', request: { body: { kind: 'workspace_library' } } });
  assert.equal(create.invoked, false);
});

test('library writes support the current workspace schema while honoring explicit frozen/deleted lifecycle states', async () => {
  for (const state of [undefined, 'active', 'frozen', 'deleted']) {
    const { call } = fixture({
      workspaces: [{ workspace_id: 'project-one', lifecycle_state: state }],
      workspace_members: [{ workspace_id: 'project-one', username: 'alice', workspace_member_id: 'alice', role: 'member' }],
    });
    const read = await call('workspaceLibrary', 'preview', { params: { workspaceId: 'project-one' } });
    const write = await call('workspaceLibrary', 'write', { method: 'POST', params: { workspaceId: 'project-one' } });
    assert.equal(read.invoked, state !== 'deleted');
    assert.equal(write.invoked, !state || state === 'active');
  }
});

test('overview permissions distinguish guests, members and managers and prevent direct resource writes', async () => {
  for (const role of ['guest', 'member', 'admin', 'owner']) {
    const f = fixture({
      workspaces: [{ workspace_id: 'team', lifecycle_state: 'active' }],
      workspace_members: [{ workspace_id: 'team', username: 'alice', workspace_member_id: 'team-alice', role }],
    });
    const request = { params: { workspaceId: 'team' } };
    assert.equal((await f.call('workspaceOverview', 'read', request)).invoked, true);
    for (const action of ['manage', 'write']) {
      const result = await f.call('workspaceOverview', action, request);
      assert.equal(result.invoked, role === 'owner' || role === 'admin');
      if (!result.invoked) assert.equal(result.ctx.body.error, 'ADMIN_REQUIRED');
    }
    const genericWrite = await f.call('resource', 'publish', {
      ...request, method: 'PUT', request: { body: { kind: 'workspace_overview' } },
    });
    assert.equal(genericWrite.invoked, false);
    assert.equal(genericWrite.ctx.status, 403);
  }
  assert.equal((await fixture().call('workspaceOverview', 'read', { params: { workspaceId: 'other' } })).ctx.status, 403);
});

test('overview link management checks membership and limits revocation to workspace owners and admins', async () => {
  const target = { target_type: 'workspace_overview', workspace_id: 'team' };
  for (const role of ['guest', 'member', 'admin', 'owner']) {
    const f = fixture({
      workspaces: [{ workspace_id: 'team', lifecycle_state: 'active' }],
      workspace_members: [{ workspace_id: 'team', username: 'alice', workspace_member_id: 'team-alice', role }],
    });
    const generate = await f.call('shareLink', 'generate', { method: 'POST', request: { body: target } });
    assert.equal(generate.invoked, role !== 'guest');
    if (role === 'guest') assert.equal(generate.ctx.body.error, 'MEMBER_REQUIRED');
    assert.equal((await f.call('shareLink', 'get', { query: target })).invoked, true);
    const revoke = await f.call('shareLink', 'revoke', { method: 'DELETE', query: target });
    assert.equal(revoke.invoked, role === 'owner' || role === 'admin', role);
    assert.equal((await f.call('shareLink', 'get', { query: { ...target, workspace_id: 'other' } })).ctx.status, 403);
    assert.equal((await f.call('shareLink', 'get', { query: { ...target, project_id: 'task' } })).ctx.status, 400);
    assert.equal((await f.call('shareLink', 'get', { query: target, headers: {} })).ctx.status, 401);
  }
  const publicLink = { token: 'overview', workspace_id: 'team', project_id: null, version_id: null, html_digest: null };
  const f = fixture({ share_links: [publicLink] });
  assert.equal((await f.call('blob', 'download', {
    headers: {}, query: { share_token: publicLink.token }, params: { workspaceId: 'team', digest: 'asset' },
  })).ctx.status, 403);
  assert.equal((await f.call('shareReview', 'read', { headers: {}, params: { token: publicLink.token } })).ctx.status, 404);
});
