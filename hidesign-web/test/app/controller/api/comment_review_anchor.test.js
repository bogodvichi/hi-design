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

  it('preserves the captured scroller, layout reference and interaction for a linked element', async () => {
    const position = {
      x: 32, y: -40, width: 720, height: 600, mx: 300, my: 210,
      contentPoint: {
        x: 300, y: 470, containerSelector: '#content', documentPoint: { x: 332, y: 170 },
        viewportWidth: 1000, viewportHeight: 600, flowAnchor: { selector: '#banner', y: 150, height: 280 },
      },
      interactionSteps: [
        { kind: 'view', selector: '#library', contentKey: 'abc', routeHash: '#/library' },
        { kind: 'tab', selector: '#details', trigger: '#details-tab' },
      ],
      collectionAnchor: {
        selector: '#items', scopeKey: '0123456789abcdef', itemKey: '0123456789fedcba',
        itemPath: ' > td:nth-of-type(2)', pager: { selector: '#pager', page: 2 },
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

  it('preserves the identity and coordinates of a free pin without a prototype page', async () => {
    const contentPoint = { x: 60, y: 300, containerSelector: '#content' };
    const elementId = 'pin-00000000-0000-4000-8000-000000000001';
    const controller = createReview({ elementId, position: { x: 80, y: 250, contentPoint } });
    await controller.review();
    assert.equal(controller.ctx.request.body.comment.elementId, elementId);
    assert.deepEqual(controller.ctx.request.body.comment.position.contentPoint, contentPoint);
  });
});
