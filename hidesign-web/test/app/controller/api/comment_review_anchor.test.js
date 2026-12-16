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
