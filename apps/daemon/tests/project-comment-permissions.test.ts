import { afterEach, describe, expect, it, vi } from 'vitest';
import { previewCommentSourceRevision, type WorkspaceCollabContext } from '@open-design/contracts';
import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeDatabase,
  deletePreviewComment,
  getConversation,
  getPreviewComment,
  getProject,
  insertConversation,
  insertProject,
  listPreviewComments,
  openDatabase,
  reorderPreviewComment,
  updatePreviewCommentStatus,
  updateProject,
  upsertPreviewComment,
} from '../src/db.js';
import { registerProjectCommentRoutes } from '../src/routes/project/comments.js';
import { writeSsoConfigFile } from '../src/http/hik_logins/hicoo.js';

// Server-authoritative permission gating for the preview-comment mutation routes
// (product model 2026-07-09): editing a comment is author-only (structurally, via
// the author-scoped POST upsert); changing status (the send-to-agent lifecycle)
// is allowed for the author and the project owner. Deleting is author-only, blocking
// any other member.

let server: http.Server | null = null;
let tempDir: string | null = null;

afterEach(async () => {
  if (server) {
    const toClose = server;
    server = null;
    await new Promise<void>((resolve) => toClose.close(() => resolve()));
  }
  closeDatabase();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

const OWNER = 'm-owner';
const PROJECT = 'p1';
const CONVERSATION = 'conv-1';

/** The Authorization header carries `member:<id>` so a test can act as any member. */
function asMember(memberId: string): { authorization: string } {
  return { authorization: `member:${memberId}` };
}

  async function startServer({
    shared = true,
    runtimeDataDir,
    workspaceContext,
  }: {
    shared?: boolean;
    runtimeDataDir?: string;
    workspaceContext?: WorkspaceCollabContext | null;
  } = {}) {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comment-perms-'));
  const db = openDatabase(tempDir);
  insertProject(db, { id: PROJECT, name: 'Project', createdAt: 1, updatedAt: 1 });
  insertConversation(db, { id: CONVERSATION, projectId: PROJECT, title: 'Chat', createdAt: 1, updatedAt: 1 });

  const updated: string[] = [];
  const repairs: string[] = [];
  const deleted: string[] = [];
  const created: string[] = [];
  const localChanges: string[] = [];
  const productEvents: Array<{
    eventName: string;
    properties: Record<string, unknown>;
  }> = [];

  const app = express();
  app.use(express.json());
  const artifactPath = path.join(tempDir, PROJECT, 'index.html');
  registerProjectCommentRoutes(app, {
    db,
    projectStore: {
      updateProject,
      getProject,
      getWorkspaceProject: () => undefined,
      getWorkspaceProjectByProjectId: () => undefined,
    } as any,
    conversations: {
      getConversation,
      listPreviewComments,
      upsertPreviewComment,
      getPreviewComment,
      updatePreviewCommentStatus,
      deletePreviewComment,
      reorderPreviewComment,
    } as any,
    // Identify the caller from the `member:<id>` Authorization header.
    resolveAuthorMemberId: async (authorization) =>
      authorization?.startsWith('member:') ? authorization.slice('member:'.length) : undefined,
    // p1 is owned by OWNER.
    resolveProjectOwnerMemberId: async () => OWNER,
    isSharedProject: async () => shared,
    ...(runtimeDataDir ? { runtimeDataDir } : {}),
    ...(workspaceContext !== undefined
      ? {
          resolveWorkspaceContext: async () => ({
            ok: true as const,
            context: workspaceContext,
          }),
        }
      : {}),
    onCommentCreated: (c) => { created.push(c.id); },
    onCommentUpdated: (c, _context, mode) => {
      updated.push(c.id);
      if (mode === 'recovery') repairs.push(c.id);
    },
    onCommentDeleted: (c) => { deleted.push(c.id); },
    onLocalCommentsChanged: (projectId) => { localChanges.push(projectId); },
    telemetry: {
      captureProductEvent: (_req: unknown, eventName: string, properties: Record<string, unknown>) => {
        productEvents.push({ eventName, properties });
      },
    } as any,
  });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server did not bind to a TCP port');
  const base = `http://127.0.0.1:${address.port}`;

  async function json(
    route: string,
    options: { method?: string; body?: unknown; member?: string } = {},
  ) {
    const init: RequestInit = { method: options.method ?? 'GET', headers: {} };
    const headers: Record<string, string> = {};
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (options.member) Object.assign(headers, asMember(options.member));
    init.headers = headers;
    const response = await fetch(`${base}${route}`, init);
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as any) : {} };
  }

  const commentTarget = {
    filePath: 'index.html',
    elementId: 'hero',
    selector: '[data-od-id="hero"]',
    label: 'h1.hero',
    text: 'Hero',
    htmlHint: '<h1>',
    position: { x: 0, y: 0, width: 0, height: 0 },
  };

  async function createComment(member: string, note = 'a note') {
    const res = await json(`/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`, {
      method: 'POST',
      member,
      body: { target: commentTarget, note },
    });
    return res.body.comment as {
      id: string;
      authorMemberId?: string;
      authorUsername?: string;
      authorDisplayName?: string;
      authorAvatarUrl?: string | null;
      note: string;
      pinSeq?: number;
      sortKey?: number;
    };
  }

  const listComments = () =>
    listPreviewComments(db, PROJECT, CONVERSATION) as Array<{
      id: string;
      authorMemberId?: string;
      authorUsername?: string;
      authorDisplayName?: string;
      authorAvatarUrl?: string | null;
      note: string;
    }>;

  return {
    artifactPath,
    db,
    json,
    createComment,
    listComments,
    created,
    updated,
    repairs,
    deleted,
    localChanges,
    productEvents,
    commentTarget,
  };
}

describe('preview comment permission gating', () => {
  it('preserves a pagination destination when saving and reopening a point comment', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const control = { tag: 'li', path: '0123456789abcdef', identity: '1000000000000000' };
    const pagination = { binding: 'fedcba9876543210', page: 73, size: 8 };
    const replay = {
      version: 1, sourceRevision: '123:abcd', kind: 'point', offset: { x: 0.3, y: 0.2 },
      target: { tag: 'main', path: '1111111111111111', identity: '2222222222222222' },
      view: '3333333333333333',
      steps: [{ action: 'click', control, before: '4444444444444444', effect: '3333333333333333', pagination }],
    };
    const target = { ...api.commentTarget, elementId: 'pin-123', selector: '[data-od-pin="pin-123"]',
      position: { ...api.commentTarget.position, replay } };
    const saved = await api.json(route, { method: 'POST', member: 'alice', body: { target, note: 'Check this page' } });
    expect(saved.status).toBe(200);
    expect(saved.body.comment.position.replay).toEqual(replay);
    const listed = await api.json(route, { member: 'alice' });
    expect(listed.body.comments[0].position.replay).toEqual(replay);
  });

  it('rejects media path backfills while allowing the author to edit the note', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const pageId = 'gallery';
    const root = { tag: 'main', selector: 'body > main:nth-of-type(1)', key: { attribute: 'id', value: 'root' } };
    const page = { tag: 'section', selector: root.selector + ' > section:nth-of-type(1)', label: 'Sea',
      key: { attribute: 'data-od-page-id', value: pageId } };
    const selector = page.selector + ' > img:nth-of-type(1)';
    const sourceRevision = '123:abcd';
    const recovery = { anchorId: 'auto_0123456789abcdef', resourceHash: '0123456789abcdef', sourceRevision };
    const position = { x: 8, y: 12, width: 80, height: 120, pageId, reference: {
      view: { pageId, hash: '', tabs: [] }, viewportOffset: { x: 0.1, y: 0.2 },
      ancestorChain: [{ identity: page, anchorOffset: { x: 0.4, y: 0.5 } }],
      unresolved: { reason: 'targetInsufficient', sourceRevision, owner: { root } },
    } };
    const original = Buffer.from('<main id="root"><section data-od-page-id="gallery" aria-label="Sea"><img alt="Sea"></section></main>');
    fs.mkdirSync(path.dirname(api.artifactPath), { recursive: true });
    fs.writeFileSync(api.artifactPath, original);
    const target = { ...api.commentTarget, selector, position, label: 'img' };
    const saved = await api.json(route, { member: 'alice', method: 'POST', body: { target, note: 'Review' } });
    expect(saved.status).toBe(200);
    const id = saved.body.comment.id;
    const repair = (member: string, patch = recovery) => api.json(route + '/' + id, {
      member, method: 'PATCH', body: { recovery: patch },
    });
    expect((await repair(OWNER)).status).toBe(400);
    expect((await repair('alice', { ...recovery, sourceRevision: '456:abc' })).status).toBe(400);
    expect((await repair('alice', { ...recovery, resourceHash: 'invalid' })).status).toBe(400);
    const [edited, upgraded] = await Promise.all([
      api.json(route, { member: 'alice', method: 'POST', body: { id, target, note: 'Updated' } }),
      repair('alice'),
    ]);
    expect([edited.status, upgraded.status]).toEqual([200, 400]);
    expect((await repair('alice')).status).toBe(400);
    const listed = await api.json(route, { member: OWNER });
    expect(listed.body.comments[0]).toMatchObject({ id, note: 'Updated', position: saved.body.comment.position });
    expect(fs.readFileSync(api.artifactPath)).toEqual(original);
  });

  it('preserves a pin during edits and replies after rejecting a region backfill', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const original = Buffer.from('\uFEFF<!doctype html>\r\n<section><h3>Plans</h3></section>\r\n');
    fs.mkdirSync(path.dirname(api.artifactPath), { recursive: true });
    fs.writeFileSync(api.artifactPath, original);
    const unchanged = () => expect(fs.readFileSync(api.artifactPath)).toEqual(original);
    const position = { ...api.commentTarget.position, pageId: 'reports', pagePoint: { x: 0.2, y: 0.8 },
      homePoint: { x: 10, y: 20, view: { hash: '#reports', pageId: 'reports' } }, contentPoint: { x: 10, y: 20 } };
    const saved = await api.json(route, { member: 'alice', method: 'POST', body: {
      target: { ...api.commentTarget, elementId: 'pin-123', selector: '[data-od-pin="pin-123"]', position }, note: 'Keep',
    } });
    expect(saved.status).toBe(200);
    unchanged();
    const region = { tag: 'section', heading: 'Plans', x: 0.25, y: 0.4 };
    const patch = (member: string, x = region.x) => api.json(route + '/' + saved.body.comment.id, {
      member, method: 'PATCH', body: { recovery: { region: { ...region, x }, pageId: 'reports' } },
    });
    expect((await patch(OWNER)).status).toBe(400);
    expect((await patch('alice', 2)).status).toBe(400);
    expect((await patch('alice')).status).toBe(400);
    expect((await patch('alice')).status).toBe(400);
    const listed = await api.json(route, { member: 'alice' });
    expect(listed.body.comments[0].position.contentPoint).toEqual({ x: 10, y: 20 });
    unchanged();
    const { id, elementId, selector } = saved.body.comment;
    const edited = await api.json(route, { member: 'alice', method: 'POST', body: {
      id, target: { ...api.commentTarget, elementId, selector, position }, note: 'Edited',
    } });
    expect(edited.status).toBe(200);
    expect(edited.body.comment.position.contentPoint).toEqual({ x: 10, y: 20 });
    unchanged();
    const reply = await api.json(route, { member: OWNER, method: 'POST', body: {
      parentId: id, target: { ...api.commentTarget, elementId, selector, position }, note: 'Reply',
    } });
    expect(reply.status).toBe(200);
    expect(reply.body.comment.parentId).toBe(id);
    unchanged();
    expect((await api.json(route + '/' + id, { member: 'alice', method: 'DELETE' })).status).toBe(200);
    unchanged();
  });

  it('rejects an anchor backfill without relaying a comment update', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const view = { hash: '', tabs: [] };
    const container = { selector: '#drawer', tag: 'aside', text: 'Image' };
    const fingerprint = { selector: '#drawer > p', tag: 'p', text: 'Details' };
    const sourceRevision = '642:82d5b2ee';
    const reference = { view, fingerprint, ancestorChain: [{ identity: container, anchorOffset: { x: 0, y: 0 } }],
      viewportOffset: { x: 0.5, y: 0.5 }, unresolved: { sourceRevision } };
    const position = { ...api.commentTarget.position, homePoint: { x: 1, y: 2, view }, reference };
    const saved = await api.json(route, { member: 'alice', method: 'POST', body: {
      target: { ...api.commentTarget, selector: fingerprint.selector, position }, note: 'Keep me',
    } });
    const { id } = saved.body.comment;
    const recovery = { anchorId: 'auto_0123456789abcdef', sourceRevision, display: { view, steps: [{
      kind: 'dialog', action: 'click', trigger: { selector: '#show', tag: 'button', text: 'Show' }, container,
    }] } };
    const patch = (member: string, evidence = recovery) => api.json(`${route}/${id}`, {
      member, method: 'PATCH', body: { recovery: evidence, note: 'Ignore', status: 'resolved' },
    });
    expect((await patch(OWNER)).status).toBe(400);
    expect((await patch('alice', { ...recovery, sourceRevision: '1:abc' })).status).toBe(400);
    expect((await patch('alice')).status).toBe(400);
    expect(api.updated).toEqual([]);
    expect(api.repairs).toEqual([]);
    const listed = await api.json(route, { member: 'alice' });
    expect(listed.body.comments).toHaveLength(1);
    expect(listed.body.comments[0]).toMatchObject({
      id, authorMemberId: 'alice', note: 'Keep me', status: 'open',
      position: saved.body.comment.position,
    });
  });

  it('round-trips a verified view path without assigning an anchor to ambiguous buttons', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const view = { hash: '#detail', tabs: [] };
    const trigger = { selector: '#open', tag: 'button', text: 'Open' };
    const reference = {
      view, ancestorChain: [], viewportOffset: { x: 0.5, y: 0.5 },
      fingerprint: { selector: 'main > button', tag: 'button', text: 'Edit' },
      unresolved: { sourceRevision: previewCommentSourceRevision('<button>Edit</button>'.repeat(2)),
        display: { view, steps: [{ kind: 'view', action: 'click', trigger, view }] } },
    };
    const position = { ...api.commentTarget.position, reference };
    const saved = await api.json(route, { member: OWNER, method: 'POST', body: {
      target: { ...api.commentTarget, position }, note: 'Ambiguous action',
    } });
    expect(saved.status).toBe(200);
    const listed = await api.json(route, { member: OWNER });
    expect(listed.body.comments[0].position.reference).toEqual(reference);
    expect(listed.body.comments[0].position.anchorId).toBeUndefined();
  });

  it('keeps the textarea placeholder and radio selection when reloading a saved comment', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const anchorId = 'auto_0123456789abcdef';
    const fingerprint = { tag: 'textarea', selector: 'form > textarea', placeholder: 'Work order' };
    const view = { hash: '', tabs: ['todo'], choices: [
      { kind: 'radio', group: 'Action', value: 'Dispatch', options: ['Reset', 'Dispatch', 'Close'] },
    ] };
    const artifactAnchor = { sourceRevision: '642:82d5b2ee', target: fingerprint, view };
    const reference = { view, fingerprint, ancestorChain: [], viewportOffset: { x: 0.5, y: 0.5 } };
    const position = { ...api.commentTarget.position, anchorId, artifactAnchor, reference };
    const target = { ...api.commentTarget, selector: `[data-comment-anchor="${anchorId}"]`, position };
    expect((await api.json(route, { member: OWNER, method: 'POST', body: { target, note: 'Review' } })).status).toBe(200);
    const listed = await api.json(route, { member: OWNER });
    expect(listed.body.comments[0].position).toMatchObject({ anchorId, artifactAnchor, reference });
  });

  it('keeps anchor evidence in each comment without rewriting the artifact on save or delete', async () => {
    const api = await startServer();
    const original = '<!doctype html><table data-comment-table-key="records"><tr><td>Room 6</td><td id="date">Sep 1</td></tr></table>';
    fs.mkdirSync(path.dirname(api.artifactPath), { recursive: true });
    fs.writeFileSync(api.artifactPath, original);
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const anchorId = 'auto_0123456789abcdef';
    const homePoint = { x: 10.5, y: 42, view: { hash: '', tabs: ['home'] } };
    const artifactAnchor = {
      sourceRevision: previewCommentSourceRevision(original),
      target: { selector: '#date', tag: 'td', key: { attribute: 'id', value: 'date' }, text: 'Sep 1' },
      row: { cells: ['Room 6', 'Sep 1'], column: 1, tableKey: 'records', columnKey: 'date',
        key: { property: 'data-comment-row-key', value: 'r6' }, page: 2 },
      view: { hash: '' },
    };
    const position = { ...api.commentTarget.position, anchorId, homePoint, artifactAnchor };
    const display = { view: artifactAnchor.view, steps: [{
      kind: 'view', action: 'click', view: artifactAnchor.view,
      trigger: { selector: '#open', tag: 'button', text: 'Show records' },
      table: { sourceRevision: artifactAnchor.sourceRevision, row: {
        cells: ['Building 6', 'Show records'], column: 1, key: { property: 'id', value: 'Building 6' },
        columnKey: 'actions', page: 3, category: { label: 'Buildings', key: 'west' },
      } },
    }] };
    const laterPosition = { ...position, artifactAnchor: { ...artifactAnchor, display } };
    const first = await api.json(route, { member: OWNER, method: 'POST', body: {
      target: { ...api.commentTarget, position }, note: 'First',
    } });
    const second = await api.json(route, { member: OWNER, method: 'POST', body: {
      target: { ...api.commentTarget, position: laterPosition }, note: 'Second',
    } });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    let listed = await api.json(route, { member: OWNER });
    expect(listed.body.comments).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: first.body.comment.id, position: expect.objectContaining(position) }),
      expect.objectContaining({ id: second.body.comment.id, position: expect.objectContaining(laterPosition) }),
    ]));
    expect(fs.readFileSync(api.artifactPath, 'utf8')).toBe(original);
    expect((await api.json(`${route}/${first.body.comment.id}`, { member: OWNER, method: 'DELETE' })).status).toBe(200);
    listed = await api.json(route, { member: OWNER });
    expect(listed.body.comments).toEqual([expect.objectContaining({ position: expect.objectContaining(laterPosition) })]);
    expect((await api.json(`${route}/${second.body.comment.id}`, { member: OWNER, method: 'DELETE' })).status).toBe(200);
    expect((await api.json(route, { member: OWNER })).body.comments).toEqual([]);
    expect(fs.readFileSync(api.artifactPath, 'utf8')).toBe(original);
  });

  it('uses the local HDW proxy for saved comment avatars in list and mutation responses', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const digest = 'a'.repeat(64);
    const legacyUrl = `http://pixso.hikvision.com.cn/hdw/api/community/avatar/${digest}`;
    const proxyUrl = `/api/hdw/api/community/avatar/${digest}`;
    const oaUrl = 'https://moa.hikvision.com/imavatar/person?uid=test&bizType=avatar&sign=fixture';
    const comment = upsertPreviewComment(api.db, PROJECT, CONVERSATION, {
      target: api.commentTarget,
      note: 'Comment from a share link',
      authorMemberId: OWNER,
      authorAvatarUrl: legacyUrl,
    })!;
    const reply = upsertPreviewComment(api.db, PROJECT, CONVERSATION, {
      target: api.commentTarget,
      note: 'Reply from a share link',
      parentId: comment.id,
      authorMemberId: OWNER,
      authorAvatarUrl: legacyUrl,
    })!;
    const local = upsertPreviewComment(api.db, PROJECT, CONVERSATION, {
      target: api.commentTarget,
      note: 'Comment from the client',
      authorAvatarUrl: oaUrl,
    })!;

    const list = await api.json(route);
    expect(list.status).toBe(200);
    expect(list.body.comments).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: comment.id, authorAvatarUrl: proxyUrl }),
      expect.objectContaining({ id: reply.id, authorAvatarUrl: proxyUrl }),
      expect.objectContaining({ id: local.id, authorAvatarUrl: oaUrl }),
    ]));

    const status = await api.json(`${route}/${comment.id}`, {
      method: 'PATCH', member: OWNER, body: { status: 'resolved' },
    });
    expect(status.status).toBe(200);
    expect(status.body.comment).toMatchObject({ status: 'resolved', authorAvatarUrl: proxyUrl });
    expect(api.listComments().find(({ id }) => id === comment.id)?.authorAvatarUrl).toBe(legacyUrl);
  });

  it('notifies project viewers after committed comment changes', async () => {
    const api = await startServer();
    const comment = await api.createComment(OWNER);
    const path = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`;
    expect(api.localChanges).toEqual([PROJECT]);
    expect((await api.json(path, { method: 'PATCH', member: 'm-stranger', body: { status: 'resolved' } })).status).toBe(403);
    expect(api.localChanges).toEqual([PROJECT]);
    expect((await api.json(path, { method: 'PATCH', member: OWNER, body: { status: 'resolved' } })).status).toBe(200);
    expect((await api.json(`${path}/reorder`, { method: 'PATCH', member: OWNER, body: { sortKey: 22 } })).status).toBe(200);
    expect((await api.json(path, { method: 'DELETE', member: OWNER })).status).toBe(200);
    expect(api.localChanges).toEqual([PROJECT, PROJECT, PROJECT, PROJECT]);
  });

  it('classifies new comments as self or other and does not count edits', async () => {
    const api = await startServer();
    const ownComment = await api.createComment(OWNER, 'owner note');
    const otherComment = await api.createComment('m-member', 'member note');

    expect(api.productEvents).toEqual([
      {
        eventName: 'project_comment_create_result',
        properties: expect.objectContaining({
          result: 'success',
          target_project_relation: 'self',
          comment_level: 'top_level',
        }),
      },
      {
        eventName: 'project_comment_create_result',
        properties: expect.objectContaining({
          result: 'success',
          target_project_relation: 'other',
          comment_level: 'top_level',
        }),
      },
    ]);

    const edit = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`,
      {
        method: 'POST',
        member: 'm-member',
        body: {
          id: otherComment.id,
          target: api.commentTarget,
          note: 'edited member note',
        },
      },
    );
    expect(edit.status).toBe(200);
    expect(ownComment.id).not.toBe(otherComment.id);
    expect(api.productEvents).toHaveLength(2);
  });

  it('keeps shared comments without an author from being claimed or deleted', async () => {
    const api = await startServer();
    const legacy = upsertPreviewComment(
      api.db,
      PROJECT,
      CONVERSATION,
      { target: api.commentTarget, note: 'legacy note' },
    );
    expect(legacy?.authorMemberId).toBeUndefined();

    const memberDelete = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${legacy!.id}`,
      { method: 'DELETE', member: 'm-member' },
    );
    expect(memberDelete.status).toBe(403);
    expect(api.listComments()).toHaveLength(1);

    const ownerDelete = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${legacy!.id}`,
      { method: 'DELETE', member: OWNER },
    );
    expect(ownerDelete.status).toBe(403);
    const ownerEdit = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`,
      { method: 'POST', member: OWNER, body: { id: legacy!.id, target: api.commentTarget, note: 'claimed' } },
    );
    expect(ownerEdit.status).toBe(403);
    expect(api.listComments()).toHaveLength(1);
  });

  it('legacy comments in an unshared project keep single-user mutation behavior', async () => {
    const api = await startServer({ shared: false });
    const legacy = upsertPreviewComment(
      api.db,
      PROJECT,
      CONVERSATION,
      { target: api.commentTarget, note: 'personal legacy note' },
    );

    const memberDelete = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${legacy!.id}`,
      { method: 'DELETE', member: 'm-member' },
    );
    expect(memberDelete.status).toBe(200);
    expect(api.listComments()).toHaveLength(0);
  });

  it('a non-author non-owner member cannot change status or delete', async () => {
    const api = await startServer();
    const comment = await api.createComment('m-author');
    expect(comment.authorMemberId).toBe('m-author');

    const patch = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'PATCH', member: 'm-stranger', body: { status: 'applying' } },
    );
    expect(patch.status).toBe(403);

    const del = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'DELETE', member: 'm-stranger' },
    );
    expect(del.status).toBe(403);

    // Nothing changed / propagated.
    expect(api.listComments()).toHaveLength(1);
    expect(api.updated).toEqual([]);
    expect(api.deleted).toEqual([]);
  });

  it('an authored shared comment cannot be changed or deleted without caller identity', async () => {
    const api = await startServer();
    const comment = await api.createComment('m-author');

    const patch = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'PATCH', body: { status: 'applying' } },
    );
    expect(patch.status).toBe(403);

    const del = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'DELETE' },
    );
    expect(del.status).toBe(403);

    expect(api.listComments()).toHaveLength(1);
    expect(api.updated).toEqual([]);
    expect(api.deleted).toEqual([]);
  });

  it('the author can change status on their own comment', async () => {
    const api = await startServer();
    const comment = await api.createComment('m-author');
    const patch = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'PATCH', member: 'm-author', body: { status: 'applying' } },
    );
    expect(patch.status).toBe(200);
    expect(patch.body.comment.status).toBe('applying');
    // The status change propagated to the relay seam.
    expect(api.updated).toEqual([comment.id]);
  });

  it('the project owner can change status on another member\'s comment and only the author can delete it', async () => {
    const api = await startServer();
    const comment = await api.createComment('m-author');

    const patch = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'PATCH', member: OWNER, body: { status: 'needs_review' } },
    );
    expect(patch.status).toBe(200);

    const del = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'DELETE', member: OWNER },
    );
    expect(del.status).toBe(403);
    expect(api.deleted).toEqual([]);
    const authorDelete = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}`,
      { method: 'DELETE', member: 'm-author' },
    );
    expect(authorDelete.status).toBe(200);
    expect(api.deleted).toEqual([comment.id]);
    expect(api.listComments()).toHaveLength(0);
  });

  it('rejects image uploads on comments and replies and preserves existing attachments on text edits', async () => {
    const api = await startServer();
    const route = `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`;
    const attachments = [{ path: 'uploads/legacy.png', name: 'legacy.png' }];
    const legacy = upsertPreviewComment(api.db, PROJECT, CONVERSATION, {
      target: api.commentTarget,
      note: '',
      attachments,
      authorMemberId: 'm-author',
    })!;

    for (const body of [
      { note: 'New comment' },
      { note: 'Reply', parentId: legacy.id },
      { note: 'Edit', id: legacy.id },
    ]) {
      const response = await api.json(route, {
        method: 'POST',
        member: 'm-author',
        body: { ...body, target: api.commentTarget, attachments },
      });
      expect(response.status).toBe(400);
    }
    expect(api.listComments()).toHaveLength(1);

    const edit = await api.json(route, {
      method: 'POST',
      member: 'm-author',
      body: { id: legacy.id, target: api.commentTarget, note: 'Edited text', attachments: [] },
    });
    expect(edit.status).toBe(200);
    expect(edit.body.comment).toMatchObject({ id: legacy.id, note: 'Edited text', attachments });
  });

  it('POST is author-scoped: a second member commenting on the same element makes their own row', async () => {
    const api = await startServer();
    const first = await api.createComment('m-author', 'author note');
    const second = await api.createComment('m-other', 'other note');

    // Distinct rows — the second member did not overwrite the author's comment.
    expect(second.id).not.toBe(first.id);
    const rows = api.listComments();
    expect(rows).toHaveLength(2);
    expect(rows.find((c) => c.authorMemberId === 'm-author')?.note).toBe('author note');
    expect(rows.find((c) => c.authorMemberId === 'm-other')?.note).toBe('other note');
  });

  it('POST creates another row for the same author unless an existing id is sent', async () => {
    const api = await startServer();
    const first = await api.createComment('m-author', 'first note');
    const second = await api.createComment('m-author', 'second note');

    expect(second.id).not.toBe(first.id);
    expect(api.listComments()).toHaveLength(2);

    const edit = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`,
      {
        method: 'POST',
        member: 'm-author',
        body: { id: first.id, target: api.commentTarget, note: 'edited first' },
      },
    );

    expect(edit.status).toBe(200);
    expect(edit.body.comment.id).toBe(first.id);
    expect(api.listComments()).toHaveLength(2);
    expect(api.listComments().find((c) => c.id === first.id)?.note).toBe('edited first');
    expect(api.listComments().find((c) => c.id === second.id)?.note).toBe('second note');
  });

  it('POST cannot edit another member comment by passing its id', async () => {
    const api = await startServer();
    const first = await api.createComment('m-author', 'author note');
    const edit = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`,
      {
        method: 'POST',
        member: 'm-other',
        body: { id: first.id, target: api.commentTarget, note: 'stolen edit' },
      },
    );

    expect(edit.status).toBe(403);
    expect(api.listComments()).toHaveLength(1);
    expect(api.listComments()[0]?.note).toBe('author note');
  });

  it('stamps new comments with the current SSO display name', async () => {
    const ssoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comment-sso-'));
    try {
      writeSsoConfigFile(ssoDir, {
        username: 'yebo',
        cookies: [],
        userInfo: {
          displayName: '叶波',
          avatarUrl: 'https://hdw.example.test/hdw/api/community/avatar/yebo-avatar',
        },
      });
      const api = await startServer({ runtimeDataDir: ssoDir });
      const comment = await api.createComment('m-author');

      expect(comment.authorUsername).toBe('yebo');
      expect(comment.authorDisplayName).toBe('叶波');
      expect(comment.authorAvatarUrl).toBe(
        'https://hdw.example.test/hdw/api/community/avatar/yebo-avatar',
      );
      expect(api.listComments()[0]?.authorUsername).toBe('yebo');
      expect(api.listComments()[0]?.authorDisplayName).toBe('叶波');
      expect(api.listComments()[0]?.authorAvatarUrl).toBe(
        'https://hdw.example.test/hdw/api/community/avatar/yebo-avatar',
      );
    } finally {
      fs.rmSync(ssoDir, { recursive: true, force: true });
    }
  });

  it('preserves the original author snapshot when an existing comment is edited', async () => {
    const ssoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comment-sso-'));
    try {
      writeSsoConfigFile(ssoDir, {
        username: 'yebo',
        cookies: [],
        userInfo: {
          displayName: '叶波',
          avatarUrl: 'https://hdw.example.test/hdw/api/community/avatar/original',
        },
      });
      const api = await startServer({ runtimeDataDir: ssoDir });
      const created = await api.createComment('m-author', 'before');

      writeSsoConfigFile(ssoDir, {
        username: 'yebo-renamed',
        cookies: [],
        userInfo: {
          displayName: '新名字',
          avatarUrl: 'https://hdw.example.test/hdw/api/community/avatar/changed',
        },
      });
      const edit = await api.json(
        `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`,
        {
          method: 'POST',
          member: 'm-author',
          body: {
            id: created.id,
            target: api.commentTarget,
            note: 'after',
          },
        },
      );

      expect(edit.status).toBe(200);
      expect(edit.body.comment.authorUsername).toBe('yebo');
      expect(edit.body.comment.authorDisplayName).toBe('叶波');
      expect(edit.body.comment.authorAvatarUrl).toBe(
        'https://hdw.example.test/hdw/api/community/avatar/original',
      );
    } finally {
      fs.rmSync(ssoDir, { recursive: true, force: true });
    }
  });

  it('prefers the workspace context display name over the SSO fallback', async () => {
    const ssoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comment-sso-'));
    try {
      writeSsoConfigFile(ssoDir, {
        username: 'yebo',
        cookies: [],
        userInfo: { displayName: '叶波' },
      });
      const api = await startServer({
        runtimeDataDir: ssoDir,
        workspaceContext: {
          workspaceId: 'ws-1',
          workspaceType: 'team',
          workspaceMemberId: 'm-author',
          role: 'member',
          memberStatus: 'active',
          lifecycleState: 'active',
          billingState: 'active',
          planId: null,
          providerMode: 'platform_credits',
          seatSummary: { seatLimit: 0, usedSeats: 0, availableSeats: 0, isSeatFull: false },
          permissions: {
            canManageMembers: false,
            canManageBilling: false,
            canInviteMembers: false,
            canManageAutoRecharge: false,
            canShareProjects: false,
            canWriteSyncedFiles: false,
            canViewWorkspaceSettings: false,
            canManageSharedResources: false,
          },
          displayName: '上下文名',
        },
      });
      const comment = await api.createComment('m-author');

      expect(comment.authorDisplayName).toBe('上下文名');
    } finally {
      fs.rmSync(ssoDir, { recursive: true, force: true });
    }
  });

  it('POST cannot edit an authored shared comment when caller identity is missing', async () => {
    const api = await startServer();
    const first = await api.createComment('m-author', 'author note');
    const edit = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`,
      {
        method: 'POST',
        body: { id: first.id, target: api.commentTarget, note: 'anonymous edit' },
      },
    );

    expect(edit.status).toBe(403);
    expect(api.listComments()).toHaveLength(1);
    expect(api.listComments()[0]?.note).toBe('author note');
  });

  it('POST with an unknown id is treated as a missing edit target', async () => {
    const api = await startServer();
    const edit = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments`,
      {
        method: 'POST',
        member: 'm-author',
        body: { id: 'missing-comment', target: api.commentTarget, note: 'edit nothing' },
      },
    );

    expect(edit.status).toBe(404);
    expect(api.listComments()).toHaveLength(0);
  });

  // —— reorder (sidebar sort_key) — recvq5BVsolIxi Phase 2 ————————————————————

  it('reorder is a personal display preference: any member may reorder, not just the author', async () => {
    const api = await startServer();
    const comment = await api.createComment('m-author');

    const patch = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}/reorder`,
      { method: 'PATCH', member: 'm-stranger', body: { sortKey: 42 } },
    );
    expect(patch.status).toBe(200);
    expect(patch.body.comment.sortKey).toBe(42);
    // Unlike status change/delete, reordering is not pushed to the relay and
    // does not require caller identity at all.
    const anon = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}/reorder`,
      { method: 'PATCH', body: { sortKey: 43 } },
    );
    expect(anon.status).toBe(200);
    expect(api.updated).toEqual([]);
    expect(api.created).toEqual([comment.id]);
  });

  it('reorder writes only sort_key — pin_seq stays exactly what creation assigned', async () => {
    const api = await startServer();
    const first = await api.createComment('m-author', 'first');
    const second = await api.createComment('m-other', 'second');
    expect(first.pinSeq).toBe(1);
    expect(second.pinSeq).toBe(2);

    const patch = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${first.id}/reorder`,
      { method: 'PATCH', member: 'm-author', body: { sortKey: 99 } },
    );
    expect(patch.status).toBe(200);
    expect(patch.body.comment.sortKey).toBe(99);
    expect(patch.body.comment.pinSeq).toBe(1);
    // The untouched sibling is unaffected.
    const rows = api.listComments() as unknown as Array<{ id: string; pinSeq?: number; sortKey?: number }>;
    expect(rows.find((c) => c.id === second.id)?.pinSeq).toBe(2);
  });

  it('reorder rejects a non-finite sortKey and 404s for an unknown comment', async () => {
    const api = await startServer();
    const comment = await api.createComment('m-author');

    const bad = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/${comment.id}/reorder`,
      { method: 'PATCH', member: 'm-author', body: { sortKey: 'not-a-number' } },
    );
    expect(bad.status).toBe(400);

    const missing = await api.json(
      `/api/projects/${PROJECT}/conversations/${CONVERSATION}/comments/missing-comment/reorder`,
      { method: 'PATCH', member: 'm-author', body: { sortKey: 1 } },
    );
    expect(missing.status).toBe(404);
  });
});
