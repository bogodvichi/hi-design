'use strict';

const assert = require('node:assert/strict');
const CommentController = require('../../../../app/controller/api/comment');

describe('share review comment anchors', () => {
  function createReview(body) {
    const controller = Object.create(CommentController.prototype);
    controller.ctx = {
      method: 'POST',
      params: {},
      state: {
        reviewLink: { workspace_id: 'workspace', project_id: 'project' },
        overviewReview: { filePath: 'index.html' },
        reviewActor: { id: 'reviewer', displayName: 'Reviewer' },
      },
      request: { body: { action: 'create', filePath: 'index.html', note: 'Review', ...body } },
      throw(status, message) { throw new Error(message, { cause: status }); },
    };
    controller.reviewGuest = () => null;
    controller.reviewAccount = () => null;
    controller.pushComment = () => { controller.ctx.body = { seq: 1 }; };
    return controller;
  }

  it('persists a recovered dialog on the live author record without editing other fields', async () => {
    const view = { hash: '', tabs: [] };
    const container = { selector: '#modal', tag: 'div', text: 'Upload' };
    const sourceRevision = '642:82d5b2ee';
    const position = { x: 8, y: 22, width: 100, height: 50, homePoint: { x: 10, y: 12, view },
      reference: { view, fingerprint: container, unresolved: { sourceRevision } } };
    const recovery = { anchorId: 'auto_0123456789abcdef', sourceRevision, display: { view, steps: [{
      kind: 'dialog', action: 'click', trigger: { selector: '#open', tag: 'button', text: 'Upload' }, container,
    }] } };
    const controller = createReview({ action: 'recover', id: 'old', recovery });
    const row = { id: 'old', member_id: 'reviewer', file_path: 'index.html', position, selector: '#modal', updated_at: 12 };
    let changes;
    const query = {
      where() { return this; },
      first() { return row; },
      update(values) { changes = values; return this; },
      returning() { return [{ seq: 42 }]; },
    };
    controller.getKnex = () => Object.assign(() => query, { raw: sql => sql });
    controller.ctx.state.reviewActor = { id: 'other', canModerate: true };
    await assert.rejects(controller.review(), /NOT_COMMENT_AUTHOR/);
    controller.ctx.state.reviewActor.id = row.member_id;
    await controller.review();
    assert.deepEqual(Object.keys(changes).sort(), ['position', 'seq', 'updated_at']);
    assert.equal(changes.position.anchorId, recovery.anchorId);
    assert.deepEqual(changes.position.artifactAnchor.display, recovery.display);
    assert.equal(changes.position.reference.unresolved, undefined);
    assert.equal(changes.position.x, 8);
    assert.equal(controller.ctx.body.seq, 42);
    const persisted = changes.position;
    row.position = persisted;
    await assert.rejects(controller.review(), /INVALID_COMMENT_RECOVERY/);

    // A delayed desktop delivery cannot overwrite a newer cloud edit.
    row.position = position;
    changes = null;
    controller.ctx.state.commentRecoveryTarget = row;
    controller.ctx.request.body = { comment: {
      id: row.id, filePath: row.file_path, recoveryOnly: true, position: persisted, note: 'Stale text', status: 'open',
    } };
    await CommentController.prototype.pushComment.call(controller);
    assert.deepEqual(Object.keys(changes).sort(), ['position', 'seq', 'updated_at']);
    assert.deepEqual(changes.position, persisted);
  });

  it('preserves the semantic marker, display entry and ancestor reference when saving', async () => {
    const position = {
      x: 32, y: -40, width: 720, height: 600, mx: 300, my: 210,
      anchorId: 'record-0123-name',
      containerId: 'record-0123',
      containerPath: ['library', 'record-0123'],
      semantics: { rowKey: '0123', fieldKey: 'name' },
      presentation: { entry: 'records', pageKey: 'library', dependencies: [{ key: 'pageIndex', value: 2 }] },
      reference: { view: { hash: '#/library', tabs: ['records'] }, ancestorChain: [], viewportOffset: { x: 0.3, y: 0.5 } },
      contentPoint: {
        x: 300, y: 470, containerSelector: '#content', documentPoint: { x: 332, y: 170 },
        viewportWidth: 1000, viewportHeight: 600, flowAnchor: { selector: '#banner', y: 150, height: 280 },
      },
      noticePresentation: { markup: '<div class="message">Saved</div>', top: 30 },
    };
    const controller = createReview({
      selector: '#content', elementId: 'share-00000000-0000-4000-8000-000000000001',
      position, text: 'Original section',
    });
    await controller.review();
    assert.deepEqual(controller.ctx.request.body.comment.position, position);
    assert.equal(controller.ctx.request.body.comment.text, 'Original section');
  });

  it('keeps the table dependency of a dialog opener through review creation', async () => {
    const view = { hash: '' };
    const sourceRevision = '123:abcd';
    const row = { cells: ['R2', 'Open'], column: 1, key: { property: 'code', value: 'R2' },
      category: { label: 'Devices', key: 'access' }, page: 2 };
    const position = {
      x: 32, y: 40, width: 100, height: 30, mx: 5, my: 10, anchorId: 'auto_0123456789abcdef',
      artifactAnchor: { sourceRevision, view, target: { selector: '#details p', tag: 'p', text: 'Details' },
        display: { view, steps: [{
          kind: 'dialog', action: 'click', trigger: { selector: 'td button', tag: 'button', text: 'Open' },
          table: { sourceRevision, row }, container: { selector: '#details', tag: 'dialog', text: 'Details' },
        }] } },
    };
    const controller = createReview({ selector: '#details p', position });
    await controller.review();
    assert.deepEqual(controller.ctx.request.body.comment.position, position);
  });

  it('preserves the identity and coordinates of a free pin without a prototype page', async () => {
    const contentPoint = { x: 60, y: 300, containerSelector: '#content' };
    const elementId = 'pin-00000000-0000-4000-8000-000000000001';
    const homePoint = { x: 80, y: 250, view: { hash: '#/records', tabs: ['details'] } };
    const controller = createReview({ elementId, position: { x: 80, y: 250, contentPoint, homePoint } });
    await controller.review();
    assert.equal(controller.ctx.request.body.comment.elementId, elementId);
    assert.deepEqual(controller.ctx.request.body.comment.position.contentPoint, contentPoint);
    assert.deepEqual(controller.ctx.request.body.comment.position.homePoint, homePoint);
  });
});
