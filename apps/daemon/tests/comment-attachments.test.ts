import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closeDatabase,
  deleteConversation,
  deletePreviewComment,
  deleteProject,
  insertConversation,
  insertProject,
  listMessages,
  listPreviewComments,
  mergeSyncedPreviewComment,
  openDatabase,
  updatePreviewCommentAnchor,
  updatePreviewCommentStatus,
  upsertMessage,
  upsertPreviewComment,
} from '../src/db.js';
import {
  normalizeCommentAttachments,
  renderCommentAttachmentHint,
} from '../src/server.js';

let tempDir: string | null = null;

function tableColumnNames(rows: unknown[]): string[] {
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || !('name' in row) || typeof row.name !== 'string') {
      throw new Error('expected PRAGMA table_info row with string name');
    }
    return row.name;
  });
}

afterEach(() => {
  closeDatabase();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
});

describe('preview comment persistence', () => {
  it('keeps a recorded notice presentation when editing the same comment', () => {
    const db = seededDb();
    const origin = { x: 10, y: 20, width: 240, height: 40 };
    const noticePresentation = { markup: '<div class="el-message"><p>Transfer failed</p></div>', top: 20 };
    const messageTarget = target({
      elementId: 'dom:#notice', selector: '#notice', text: 'Transfer failed',
      position: { ...origin, noticePresentation },
    });
    const comment = upsertPreviewComment(db, 'project-1', 'conversation-1', { target: messageTarget, note: 'Check this failure' });
    if (!comment) throw new Error('comment upsert failed');
    upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: comment.id, target: { ...messageTarget, position: origin }, note: 'Check this notice',
    });
    expect(listPreviewComments(db, 'project-1', 'conversation-1')[0]?.position)
      .toEqual(messageTarget.position);
  });

  it('preserves page, content and collection anchors on reload, edits and team merge', () => {
    const db = seededDb();
    const legacyTarget = target({ elementId: 'pin-legacy' });
    const pagePoint = { x: 0.375, y: 0.65 };
    const collectionAnchor = {
      selector: '#records', scopeKey: '9aeffffe9aeffffe', itemKey: '5ade00005ade0000',
      itemPath: ' > td:nth-of-type(2)', pager: { selector: '#pager', page: 2 },
      appliedFilters: {
        action: { selector: '#apply', key: '9aeffffe9aeffffe' },
        choices: [{
          selector: '#status', key: '9aeffffe9aeffffe', valueKey: '9aeffffe9aeffffe',
          optionKey: '5ade00005ade0000', popupKey: 'combo', triggerAction: 'click' as const,
        }],
      },
    };
    const scopedTarget = target({
      elementId: 'dom:td',
      position: { x: 10, y: 20, width: 24, height: 24, pageId: 'detail', pagePoint, contentPoint: { x: 0, y: 32 }, collectionAnchor },
    });
    const legacy = upsertPreviewComment(db, 'project-1', 'conversation-1', { target: legacyTarget, note: 'Legacy' });
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', { target: scopedTarget, note: 'Detail' });
    if (!legacy || !saved) throw new Error('comment upsert failed');
    upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: legacy.id, target: { ...legacyTarget, position: scopedTarget.position }, note: 'Edited legacy',
    });
    upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: saved.id, target: { ...scopedTarget, position: { x: 10, y: 20, width: 24, height: 24 } }, note: 'Edited detail',
    });
    expect(listPreviewComments(db, 'project-1', 'conversation-1').map(({ position }) => position)).toEqual([
      { x: 10, y: 20, width: 24, height: 24 },
      scopedTarget.position,
    ]);
    expect(mergeSyncedPreviewComment(db, 'project-1', 'conversation-1', {
      ...saved, id: 'from-teammate', memberId: 'teammate', seq: 9,
    } as Parameters<typeof mergeSyncedPreviewComment>[3])).toBe(true);
    expect(listPreviewComments(db, 'project-1', 'conversation-1').find(({ id }) => id === 'from-teammate')?.position)
      .toEqual(scopedTarget.position);
  });

  it.each([
    ['body > main:nth-of-type(1) > table:nth-of-type(1)', 'body > div:nth-of-type(1)'],
    ['#records', '#options'],
  ])('drops an unrelated trailing popup when saving a collection comment at %s', (collectionSelector, popupSelector) => {
    const db = seededDb();
    const view = { kind: 'view' as const, selector: 'main', contentKey: 'records' };
    const popup = { kind: 'popover' as const, selector: popupSelector, trigger: '#status' };
    const collectionAnchor = {
      selector: collectionSelector, scopeKey: '9aeffffe9aeffffe', itemKey: '5ade00005ade0000',
      itemPath: ' > td:nth-of-type(2)', pager: { selector: '#pager', page: 2 },
    };
    const listTarget = target({
      position: {
        x: 10, y: 20, width: 24, height: 24, collectionAnchor, interactionSteps: [view, popup],
      },
    });
    const list = upsertPreviewComment(db, 'project-1', 'conversation-1', { target: listTarget, note: 'Table cell' });
    if (!list) throw new Error('comment upsert failed');
    const stored = db.prepare('SELECT position_json FROM preview_comments WHERE id = ?').get(list.id) as { position_json: string };
    expect(JSON.parse(stored.position_json).interactionSteps).toEqual([view]);
    expect(list.position.interactionSteps).toEqual([view]);
    expect(list.position.collectionAnchor).toEqual(collectionAnchor);

    db.prepare('UPDATE preview_comments SET position_json = ? WHERE id = ?').run(JSON.stringify(listTarget.position), list.id);
    expect(listPreviewComments(db, 'project-1', 'conversation-1').find(({ id }) => id === list.id)?.position.interactionSteps)
      .toEqual([view]);

    upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: list.id, note: 'Edited table cell',
      target: { ...listTarget, position: { x: 10, y: 20, width: 24, height: 24, interactionSteps: [view, popup] } },
    });
    const edited = db.prepare('SELECT position_json FROM preview_comments WHERE id = ?').get(list.id) as { position_json: string };
    expect(JSON.parse(edited.position_json).interactionSteps).toEqual([view]);

    const option = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ position: { x: 10, y: 20, width: 24, height: 24, interactionSteps: [view, popup] } }),
      note: 'Dropdown option',
    });
    expect(option?.position.interactionSteps).toEqual([view, popup]);

    const tableDialog = { kind: 'dialog' as const, selector: 'body > div:nth-of-type(2)' };
    const nested = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: { ...listTarget, position: {
        ...listTarget.position,
        collectionAnchor: { ...collectionAnchor, selector: tableDialog.selector + ' > table:nth-of-type(1)' },
        interactionSteps: [view, popup, tableDialog],
      } },
      note: 'Table in a dialog opened from the menu',
    });
    expect(nested?.position.interactionSteps).toEqual([view, popup, tableDialog]);
  });

  it('keeps the content point from creation when a comment is edited', () => {
    const db = seededDb();
    const contentPoint = {
      x: 120, y: 240, containerSelector: '#scroll-area',
      viewportWidth: 1080, viewportHeight: 720,
      flowAnchor: { selector: '#banner', y: 20, height: 200 },
    };
    const original = target({
      position: { x: 10, y: 20, width: 24, height: 24, contentPoint },
    });
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', { target: original, note: 'Original' });
    if (!saved) throw new Error('comment upsert failed');

    upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: saved.id,
      target: { ...original, position: { ...original.position, y: -200, contentPoint: { x: 500, y: 500 } } },
      note: 'Edited after scrolling',
    });

    expect(listPreviewComments(db, 'project-1', 'conversation-1')[0]?.position).toMatchObject({
      y: -200,
      contentPoint,
    });
  });

  it('keeps critique migration wired while adding pod columns on a fresh database', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comments-'));
    const db = openDatabase(tempDir);

    const previewColumns = db
      .prepare(`PRAGMA table_info(preview_comments)`)
      .all();
    const critiqueTable = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='critique_runs'`)
      .get() as { name?: string } | undefined;

    expect(tableColumnNames(previewColumns)).toEqual(
      expect.arrayContaining(['selection_kind', 'member_count', 'pod_members_json', 'slide_index', 'slide_key']),
    );
    expect(critiqueTable?.name).toBe('critique_runs');
  });

  it('adds the team-collab anchor columns on a fresh database', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comments-'));
    const db = openDatabase(tempDir);
    expect(tableColumnNames(db.prepare(`PRAGMA table_info(preview_comments)`).all())).toEqual(
      expect.arrayContaining([
        'anchor_state',
        'anchored_version',
        'author_member_id',
        'last_good_position_json',
      ]),
    );
  });

  it('round-trips team-collab anchor creation metadata and defers resolved state', () => {
    const db = seededDb();
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title', anchoredVersion: 7 }),
      note: 'Anchor me',
      authorMemberId: 'member-42',
    });
    if (!saved) throw new Error('comment upsert failed');
    // Creation metadata persists...
    expect(saved.anchoredVersion).toBe(7);
    expect(saved.authorMemberId).toBe('member-42');
    // ...while the resolved state is left for the drift ladder to fill in.
    expect(saved.anchorState).toBeUndefined();
    expect(saved.lastGoodPosition).toBeUndefined();
    // Survives the re-fetch (the list read path).
    const [listed] = listPreviewComments(db, 'project-1', 'conversation-1');
    expect(listed?.anchoredVersion).toBe(7);
    expect(listed?.authorMemberId).toBe('member-42');
  });

  it('derives rootCommentId and persists reply linkage for a reply comment', () => {
    const db = seededDb();
    const root = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title' }),
      note: 'Root comment',
      authorMemberId: 'member-42',
    });
    expect(root).not.toBeNull();
    if (!root) throw new Error('comment upsert failed');

    const reply = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title' }),
      note: 'Reply comment',
      authorMemberId: 'member-7',
      parentId: root.id,
    });
    expect(reply).not.toBeNull();
    if (!reply) throw new Error('comment upsert failed');
    expect(reply.parentId).toBe(root.id);
    expect(reply.rootCommentId).toBe(root.id);

    const listed = listPreviewComments(db, 'project-1', 'conversation-1');
    const listedReply = listed.find((comment) => comment.id === reply.id);
    expect(listedReply?.parentId).toBe(root.id);
    expect(listedReply?.rootCommentId).toBe(root.id);
  });

  it('keeps learned legacy pagination when another viewer submits an earlier anchor observation', () => {
    const db = seededDb();
    const position = {
      x: 10, y: 20, width: 24, height: 24,
      interactionSteps: [{ kind: 'view' as const, selector: '#view', contentKey: 'abc' }],
      collectionAnchor: {
        selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011',
        itemPath: ' > td:nth-of-type(1)',
      },
    };
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'dom:#records td', position }), note: 'Legacy',
    });
    if (!saved) throw new Error('comment upsert failed');
    const viewOnly = {
      ...position,
      interactionSteps: [{ ...position.interactionSteps[0]!, trigger: '#stock', triggerLabel: 'Stock', routeHash: '#stock' }],
    };
    updatePreviewCommentAnchor(db, 'project-1', 'conversation-1', saved.id, {
      anchorState: 'anchored',
      lastGoodPosition: {
        ...viewOnly, collectionAnchor: { ...position.collectionAnchor, pager: { selector: '#pager', page: 2 } },
      },
    });
    const result = updatePreviewCommentAnchor(db, 'project-1', 'conversation-1', saved.id, {
      anchorState: 'anchored', lastGoodPosition: viewOnly,
    });
    expect(result?.position).toEqual(position);
    expect(result?.lastGoodPosition?.interactionSteps).toEqual(viewOnly.interactionSteps);
    expect(result?.lastGoodPosition?.collectionAnchor?.pager).toEqual({ selector: '#pager', page: 2 });
  });

  it('keeps the saved route when an anchor write-back proposes a conflicting or unbound route', () => {
    const db = seededDb();
    const route = { kind: 'view' as const, selector: '#view', routeHash: '#/other', trigger: '#other', triggerLabel: 'Other' };
    const view = { kind: 'view' as const, selector: '#view', contentKey: 'abc' };
    const collectionAnchor = { selector: '#records', scopeKey: '1122334455667788', itemKey: 'aabbccddeeff0011', itemPath: '' };
    for (const original of [view, { ...view, routeHash: '#/events' }]) {
      const position = { x: 10, y: 20, width: 24, height: 24, interactionSteps: [original], collectionAnchor };
      const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', {
        target: target({ elementId: 'dom:#records td', position }), note: 'Legacy',
      });
      if (!saved) throw new Error('comment upsert failed');
      const result = updatePreviewCommentAnchor(db, 'project-1', 'conversation-1', saved.id, {
        anchorState: 'anchored', lastGoodPosition: { ...position, x: 22, interactionSteps: [route, view] },
      });
      expect(result?.position).toEqual(position);
      expect(result?.lastGoodPosition).toEqual({ ...position, x: 22 });
    }
  });

  it('writes back resolved anchor state and keeps last-good position on a lost resolve', () => {
    const db = seededDb();
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title' }),
      note: 'Anchor me',
    });
    if (!saved) throw new Error('comment upsert failed');

    // Engine resolves it (anchored) and writes back a known-good position.
    const good = { x: 5, y: 15, width: 120, height: 40 };
    const anchored = updatePreviewCommentAnchor(db, 'project-1', 'conversation-1', saved.id, {
      anchorState: 'anchored',
      lastGoodPosition: good,
      anchoredVersion: 3,
    });
    expect(anchored?.anchorState).toBe('anchored');
    expect(anchored?.lastGoodPosition).toEqual(good);
    expect(anchored?.anchoredVersion).toBe(3);

    // Later the element vanishes → 'lost' with no new position. Last-good must survive.
    const lost = updatePreviewCommentAnchor(db, 'project-1', 'conversation-1', saved.id, {
      anchorState: 'lost',
    });
    expect(lost?.anchorState).toBe('lost');
    expect(lost?.lastGoodPosition).toEqual(good); // COALESCE preserved it
    expect(lost?.anchoredVersion).toBe(3); // COALESCE preserved it
  });

  it('creates multiple comments on the same element unless an id is provided', () => {
    const db = seededDb();
    const first = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title', text: 'Old title' }),
      note: 'Shorten this',
    });
    const second = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title', text: 'New title' }),
      note: 'Make it more specific',
    });

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    if (!first || !second) throw new Error('comment upsert failed');
    expect(second.id).not.toBe(first.id);
    expect(listPreviewComments(db, 'project-1', 'conversation-1')).toHaveLength(2);
  });

  it('updates an existing comment when its id is provided', () => {
    const db = seededDb();
    const first = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title', text: 'Old title' }),
      note: 'Shorten this',
    });
    if (!first) throw new Error('comment upsert failed');

    const second = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: first.id,
      target: target({ elementId: 'hero-title', text: 'New title' }),
      note: 'Make it more specific',
    });

    expect(second?.id).toBe(first.id);
    expect(second?.note).toBe('Make it more specific');
    expect(second?.text).toBe('New title');
    expect(listPreviewComments(db, 'project-1', 'conversation-1')).toHaveLength(1);
  });

  it('round-trips image attachments through save and list (echo bug #regression)', () => {
    const db = seededDb();
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title' }),
      note: 'Match this reference',
      attachments: [
        { path: 'uploads/ref-a.png', name: 'ref-a.png' },
        { path: 'uploads/ref-b.png', name: 'ref-b.png' },
      ],
    });
    expect(saved).not.toBeNull();
    if (!saved) throw new Error('comment upsert failed');
    // Attachments survive the save itself...
    expect(saved.attachments).toEqual([
      { path: 'uploads/ref-a.png', name: 'ref-a.png' },
      { path: 'uploads/ref-b.png', name: 'ref-b.png' },
    ]);
    // ...and the re-fetch (the "回显" path that previously dropped images).
    const [listed] = listPreviewComments(db, 'project-1', 'conversation-1');
    expect(listed?.attachments).toEqual([
      { path: 'uploads/ref-a.png', name: 'ref-a.png' },
      { path: 'uploads/ref-b.png', name: 'ref-b.png' },
    ]);
  });

  it('preserves image attachments when updating an existing comment without new files', () => {
    const db = seededDb();
    const first = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title' }),
      note: 'Match this reference',
      attachments: [
        { path: 'uploads/ref-a.png', name: 'ref-a.png' },
      ],
    });
    const second = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: first?.id,
      target: target({ elementId: 'hero-title' }),
      note: 'Still match this reference',
    });

    expect(first?.id).toBe(second?.id);
    expect(second?.attachments).toEqual([
      { path: 'uploads/ref-a.png', name: 'ref-a.png' },
    ]);
  });

  it('lists preview comments in creation order even when older comments are updated later', () => {
    const db = seededDb();
    const first = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title' }),
      note: 'Created first',
    });
    const second = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-subtitle' }),
      note: 'Created second',
    });
    if (!first || !second) throw new Error('comment upsert failed');

    db.prepare(`UPDATE preview_comments SET created_at = ?, updated_at = ? WHERE id = ?`).run(10, 100, first.id);
    db.prepare(`UPDATE preview_comments SET created_at = ?, updated_at = ? WHERE id = ?`).run(20, 20, second.id);

    expect(listPreviewComments(db, 'project-1', 'conversation-1').map((comment) => comment.note)).toEqual([
      'Created first',
      'Created second',
    ]);
  });

  it('defaults attachments to an empty array when none are provided', () => {
    const db = seededDb();
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({}),
      note: 'No images here',
    });
    expect(saved?.attachments).toEqual([]);
  });

  it('keeps the same deck element on different slides as distinct comments', () => {
    const db = seededDb();
    const firstSlide = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title', slideIndex: 0, text: 'Slide one title' }),
      note: 'Fix slide one',
    });
    const secondSlide = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title', slideIndex: 1, text: 'Slide two title' }),
      note: 'Fix slide two',
    });
    const firstSlideEdit = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: firstSlide?.id,
      target: target({ elementId: 'hero-title', slideIndex: 0, text: 'Updated slide one title' }),
      note: 'Revise slide one',
    });

    expect(firstSlide).not.toBeNull();
    expect(secondSlide).not.toBeNull();
    expect(firstSlideEdit).not.toBeNull();
    if (!firstSlide || !secondSlide || !firstSlideEdit) throw new Error('comment upsert failed');
    expect(secondSlide.id).not.toBe(firstSlide.id);
    expect(firstSlideEdit.id).toBe(firstSlide.id);
    const comments = listPreviewComments(db, 'project-1', 'conversation-1');
    expect(comments).toHaveLength(2);
    expect(comments.map((comment) => comment.slideIndex).sort()).toEqual([0, 1]);
    expect(comments.find((comment) => comment.slideIndex === 0)?.note).toBe('Revise slide one');
    expect(comments.find((comment) => comment.slideIndex === 1)?.note).toBe('Fix slide two');
  });

  it('migrates legacy preview comments into a slide-aware conflict key', () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comments-'));
    const odDir = path.join(tempDir, '.od');
    fs.mkdirSync(odDir, { recursive: true });
    const legacyDb = new Database(path.join(odDir, 'app.sqlite'));
    legacyDb.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        skill_id TEXT,
        design_system_id TEXT,
        pending_prompt TEXT,
        metadata_json TEXT,
        custom_instructions TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE conversations (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE preview_comments (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        file_path TEXT NOT NULL,
        element_id TEXT NOT NULL,
        selector TEXT NOT NULL,
        label TEXT NOT NULL,
        text TEXT NOT NULL,
        position_json TEXT NOT NULL,
        html_hint TEXT NOT NULL,
        selection_kind TEXT,
        member_count INTEGER,
        pod_members_json TEXT,
        style_json TEXT,
        slide_index INTEGER,
        note TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        UNIQUE(project_id, conversation_id, file_path, element_id),
        FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY(conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );
    `);
    legacyDb.prepare(
      `INSERT INTO projects
         (id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?)`,
    ).run('project-1', 'Project', 1, 1);
    legacyDb.prepare(
      `INSERT INTO conversations
         (id, project_id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run('conversation-1', 'project-1', 'Chat', 1, 1);
    legacyDb.prepare(
      `INSERT INTO preview_comments
         (id, project_id, conversation_id, file_path, element_id, selector, label,
          text, position_json, html_hint, selection_kind, slide_index, note, status,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'legacy-slide-0',
      'project-1',
      'conversation-1',
      'index.html',
      'hero-title',
      '[data-od-id="hero-title"]',
      'h1.hero-title',
      'Legacy slide one',
      JSON.stringify({ x: 10, y: 20, width: 300, height: 80 }),
      '<h1 data-od-id="hero-title">',
      'element',
      0,
      'Legacy note',
      'open',
      1,
      1,
    );
    legacyDb.close();

    const db = openDatabase(tempDir);
    const table = db
      .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'preview_comments'`)
      .get() as { sql?: string } | undefined;
    expect(table?.sql).toMatch(/slide_key INTEGER NOT NULL DEFAULT -1/);
    // Comments are keyed by id only; multiple notes can target the same element.
    expect(table?.sql).not.toMatch(/UNIQUE\(project_id, conversation_id, file_path, element_id/);
    expect(listPreviewComments(db, 'project-1', 'conversation-1')[0]?.slideIndex).toBe(0);
    // Anchor columns are backfilled even though the table was rebuilt for the
    // slide-key migration (the ALTERs run after the rebuild).
    expect(tableColumnNames(db.prepare(`PRAGMA table_info(preview_comments)`).all())).toEqual(
      expect.arrayContaining([
        'anchor_state',
        'anchored_version',
        'author_member_id',
        'last_good_position_json',
      ]),
    );

    const secondSlide = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title', slideIndex: 1, text: 'Slide two title' }),
      note: 'Fix slide two',
    });
    const firstSlideEdit = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      id: 'legacy-slide-0',
      target: target({ elementId: 'hero-title', slideIndex: 0, text: 'Updated slide one title' }),
      note: 'Revise slide one',
    });

    expect(secondSlide?.id).not.toBe('legacy-slide-0');
    expect(firstSlideEdit?.id).toBe('legacy-slide-0');
    const comments = listPreviewComments(db, 'project-1', 'conversation-1');
    expect(comments).toHaveLength(2);
    expect(comments.find((comment) => comment.slideIndex === 0)?.note).toBe('Revise slide one');
    expect(comments.find((comment) => comment.slideIndex === 1)?.note).toBe('Fix slide two');
  });

  it('patches status and deletes comments', () => {
    const db = seededDb();
    const saved = upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({}),
      note: 'Fix this',
    });

    expect(saved).not.toBeNull();
    if (!saved) throw new Error('comment upsert failed');
    expect(updatePreviewCommentStatus(db, 'project-1', 'conversation-1', saved.id, 'applying')?.status)
      .toBe('applying');
    expect(deletePreviewComment(db, 'project-1', 'conversation-1', saved.id)).toBe(true);
    expect(listPreviewComments(db, 'project-1', 'conversation-1')).toEqual([]);
  });

  it('cascades comments when conversations or projects are deleted', () => {
    const db = seededDb();
    upsertPreviewComment(db, 'project-1', 'conversation-1', {
      target: target({ elementId: 'hero-title' }),
      note: 'Fix title',
    });
    deleteConversation(db, 'conversation-1');
    expect(listPreviewComments(db, 'project-1', 'conversation-1')).toEqual([]);

    insertConversation(db, {
      id: 'conversation-2',
      projectId: 'project-1',
      title: 'Second',
      createdAt: 1,
      updatedAt: 1,
    });
    upsertPreviewComment(db, 'project-1', 'conversation-2', {
      target: target({ elementId: 'chart' }),
      note: 'Fix chart',
    });
    deleteProject(db, 'project-1');
    expect(listPreviewComments(db, 'project-1', 'conversation-2')).toEqual([]);
  });

  it('persists comment attachments on user messages', () => {
    const db = seededDb();
    const attachment = commentAttachment({ id: 'c1', elementId: 'hero-title' });

    upsertMessage(db, 'conversation-1', {
      id: 'message-1',
      role: 'user',
      content: '',
      commentAttachments: [attachment],
    });

    expect(listMessages(db, 'conversation-1')[0]?.commentAttachments).toEqual([attachment]);
  });

  it('persists user message session mode and plugin context snapshot', () => {
    const db = seededDb();
    const appliedPluginSnapshot = {
      snapshotId: 'snap-1',
      pluginId: 'deck-plugin',
      pluginVersion: '1.0.0',
      manifestSourceDigest: 'a'.repeat(64),
      inputs: {},
      resolvedContext: {
        items: [
          {
            kind: 'asset',
            path: 'template.json',
            label: 'template.json',
          },
        ],
      },
      capabilitiesGranted: ['prompt:inject'],
      capabilitiesRequired: ['prompt:inject'],
      assetsStaged: [],
      taskKind: 'new-generation',
      appliedAt: 1,
      connectorsRequired: [],
      connectorsResolved: [],
      mcpServers: [],
      status: 'fresh',
      pluginTitle: 'Deck Plugin',
    };

    upsertMessage(db, 'conversation-1', {
      id: 'message-1',
      role: 'user',
      content: 'make the deck',
      sessionMode: 'design',
      runContext: {
        workspaceItems: [
          {
            id: 'browser:tab-1',
            kind: 'browser',
            label: 'Dribbble',
            tabId: 'tab-1',
            url: 'https://dribbble.com/',
          },
        ],
      },
      appliedPluginSnapshot,
    });

    expect(listMessages(db, 'conversation-1')[0]).toMatchObject({
      sessionMode: 'design',
      runContext: {
        workspaceItems: [
          {
            id: 'browser:tab-1',
            kind: 'browser',
            label: 'Dribbble',
            tabId: 'tab-1',
            url: 'https://dribbble.com/',
          },
        ],
      },
      appliedPluginSnapshot,
    });
  });

  it('persists assistant feedback on messages', () => {
    const db = seededDb();
    const feedback = {
      rating: 'positive' as const,
      reasonCodes: ['matched_request', 'other'],
      customReason: 'The output was ready to present.',
      reasonsSubmittedAt: 1_700_000_000_400,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_500,
    };

    upsertMessage(db, 'conversation-1', {
      id: 'message-1',
      role: 'assistant',
      content: 'Done',
      feedback,
    });

    expect(listMessages(db, 'conversation-1')[0]?.feedback).toEqual(feedback);
  });
});

describe('preview comment agent payload', () => {
  it('accepts empty visible text when comment attachments are present', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'c1',
        comment: 'Make the headline shorter',
        currentText: 'A very long headline '.repeat(20),
        htmlHint: `<h1>${'x'.repeat(240)}</h1>`,
      }),
    ]);

    const hint = renderCommentAttachmentHint(normalized);

    expect(normalized).toHaveLength(1);
    expect(normalized[0]?.currentText.length).toBeLessThanOrEqual(160);
    expect(normalized[0]?.htmlHint.length).toBeLessThanOrEqual(180);
    expect(hint).toContain('<attached-preview-comments>');
    expect(hint).toContain('file: index.html');
    expect(hint).toContain('selector: [data-od-id="hero-title"]');
    expect(hint).toContain('comment: Make the headline shorter');
    // The hard-scope sentence IS the behavior change. Assert its key phrases
    // so a future edit that softens or drops the directive lights the suite
    // red instead of silently re-opening the over-broad edit bug.
    expect(hint).toContain('Hard scope: change ONLY');
    expect(hint).toContain('Do NOT modify sibling sub-pages, parent layout, global CSS, design tokens, or unrelated rules');
    expect(hint).toContain('ask the user before proceeding');
  });

  it('keeps image attachments in saved comment payloads without requiring a note', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'c1',
        comment: '',
        imageAttachments: [
          { path: 'uploads/reference.png', name: 'reference.png' },
        ],
      }),
    ]);

    const hint = renderCommentAttachmentHint(normalized);

    expect(normalized[0]).toMatchObject({
      comment: 'Use the attached image as the comment reference.',
      imageAttachments: [{ path: 'uploads/reference.png', name: 'reference.png' }],
    });
    expect(hint).toContain('imageAttachments: 1');
    expect(hint).toContain('image.1: uploads/reference.png | reference.png');
  });

  it('omits comment text from context when the UI sends it as the task query', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'c1',
        comment: '',
        commentContext: 'query',
      }),
    ]);

    const hint = renderCommentAttachmentHint(normalized);

    expect(normalized[0]).toMatchObject({ comment: '', commentContext: 'query' });
    expect(hint).toContain('selector: [data-od-id="hero-title"]');
    expect(hint).not.toContain('comment:');
  });

  it('renders pod attachments with grouped member context', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'pod-1',
        selectionKind: 'pod',
        memberCount: 99,
        selector: '[data-od-id="hero"], [data-od-id="chart"]',
        label: 'Hero and chart',
        podMembers: [
          {
            elementId: 'hero',
            selector: '[data-od-id="hero"]',
            label: 'section.hero',
            text: 'Hero title',
            position: { x: 10, y: 20, width: 200, height: 100 },
            htmlHint: '<section data-od-id="hero">',
          },
          {
            elementId: 'chart',
            selector: '[data-od-id="chart"]',
            label: 'section.chart',
            text: 'Chart value',
            position: { x: 120, y: 80, width: 190, height: 120 },
            htmlHint: '<section data-od-id="chart">',
          },
        ],
      }),
    ]);

    const hint = renderCommentAttachmentHint(normalized);

    expect(hint).toContain('targetKind: pod');
    expect(hint).toContain('memberCount: 2');
    expect(normalized[0]?.memberCount).toBe(2);
    expect(hint).toContain('member.1: hero | section.hero | [data-od-id="hero"]');
  });

  it('normalizes visual annotation attachments without a selector', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'visual-1',
        elementId: 'visual-mark-1',
        selector: '',
        label: 'Marked screenshot region',
        comment: '',
        selectionKind: 'visual',
        screenshotPath: 'uploads/drawing.png',
        markKind: 'stroke',
        intent: 'The screenshot has red strokes that identify the visual region the user wants changed.',
      }),
    ]);

    const hint = renderCommentAttachmentHint(normalized);

    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toMatchObject({
      selectionKind: 'visual',
      screenshotPath: 'uploads/drawing.png',
      markKind: 'stroke',
      comment: expect.stringContaining('red strokes'),
    });
    expect(hint).toContain('targetKind: visual');
    expect(hint).toContain('screenshot: uploads/drawing.png');
    expect(hint).toContain('markKind: stroke');
    expect(hint).toContain('marked region');
    expect(hint).not.toContain('selector: ');
  });

  // Issue #4084: when the preview screenshot cannot be captured (#4080), the
  // degraded send still carries the mark's position/markKind metadata. The
  // normalizer must keep such attachments and the prompt hint must point the
  // agent at position/currentText instead of a screenshot that does not exist.
  it('keeps a visual annotation without a screenshot and renders a screenshot-free hint', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'visual-noshot-1',
        elementId: 'visual-mark-2',
        selector: '',
        label: 'Marked region',
        comment: 'Make this part bigger',
        selectionKind: 'visual',
        markKind: 'stroke',
        pagePosition: { x: 120, y: 300, width: 400, height: 250 },
      }),
    ]);

    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toMatchObject({
      selectionKind: 'visual',
      markKind: 'stroke',
      comment: 'Make this part bigger',
    });
    expect(normalized[0]?.screenshotPath).toBeUndefined();

    const hint = renderCommentAttachmentHint(normalized);
    expect(hint).toContain('targetKind: visual');
    expect(hint).toContain('markKind: stroke');
    expect(hint).not.toContain('screenshot:');
    // The agent is told there is no screenshot and to locate the region from
    // the structured fields instead.
    expect(hint).toContain('no screenshot');
  });

  it('still drops visual annotations that carry no location data at all', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'visual-empty',
        elementId: '',
        filePath: '',
        selector: '',
        selectionKind: 'visual',
        markKind: 'stroke',
      }),
    ]);

    expect(normalized).toHaveLength(0);
  });

  // PR #4105 QA: /api/runs accepts commentAttachments from any client, so a
  // screenshot-less visual attachment with filePath/elementId but no usable
  // anchor (pagePosition collapses to 0,0,0x0; no selector) must be dropped —
  // rendering it would hard-scope the agent onto fields that identify no
  // region, steering it to edit an arbitrary part of the file.
  it('drops a screenshot-less visual annotation whose position is missing or zero-size', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'visual-no-anchor-1',
        elementId: 'visual-mark-3',
        selector: '',
        selectionKind: 'visual',
        markKind: 'stroke',
        pagePosition: undefined,
      }),
      commentAttachment({
        id: 'visual-no-anchor-2',
        elementId: 'visual-mark-4',
        selector: '',
        selectionKind: 'visual',
        markKind: 'stroke',
        pagePosition: { x: 120, y: 40, width: 0, height: 0 },
      }),
    ]);

    expect(normalized).toHaveLength(0);
  });

  it('keeps a screenshot-less visual annotation anchored by a selector alone', () => {
    const normalized = normalizeCommentAttachments([
      commentAttachment({
        id: 'visual-selector-anchor',
        elementId: 'visual-mark-5',
        selector: '[data-od-id="chart"]',
        selectionKind: 'visual',
        markKind: 'stroke',
        pagePosition: undefined,
      }),
    ]);

    expect(normalized).toHaveLength(1);
    expect(normalized[0]).toMatchObject({
      selectionKind: 'visual',
      selector: '[data-od-id="chart"]',
    });
  });
});

function seededDb() {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'od-comments-'));
  const db = openDatabase(tempDir);
  insertProject(db, {
    id: 'project-1',
    name: 'Project',
    createdAt: 1,
    updatedAt: 1,
  });
  insertConversation(db, {
    id: 'conversation-1',
    projectId: 'project-1',
    title: 'Chat',
    createdAt: 1,
    updatedAt: 1,
  });
  return db;
}

function target(patch: Record<string, unknown>) {
  return {
    filePath: 'index.html',
    elementId: 'hero-title',
    selector: '[data-od-id="hero-title"]',
    label: 'h1.hero-title',
    text: 'Current title',
    position: { x: 10, y: 20, width: 300, height: 80 },
    htmlHint: '<h1 data-od-id="hero-title">',
    ...patch,
  };
}

function commentAttachment(patch: Record<string, unknown>) {
  return {
    id: 'c1',
    order: 1,
    filePath: 'index.html',
    elementId: 'hero-title',
    selector: '[data-od-id="hero-title"]',
    label: 'h1.hero-title',
    comment: 'Comment',
    currentText: 'Current title',
    pagePosition: { x: 10, y: 20, width: 300, height: 80 },
    htmlHint: '<h1 data-od-id="hero-title">',
    ...patch,
  };
}
