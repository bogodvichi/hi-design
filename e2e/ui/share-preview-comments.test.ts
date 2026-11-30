import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { clusterTest as test, expect } from '@/playwright/suite';
const { makeShareCommentDocument } = createRequire(import.meta.url)('../../hidesign-web/app/utils/share-preview-comments.ts') as
  typeof import('../../hidesign-web/app/utils/share-preview-comments.ts');

const { injectOverviewReviewBridge } = createRequire(import.meta.url)('../../hidesign-web/app/utils/workspace-overview-share.ts') as
  { injectOverviewReviewBridge(html: string): string };

for (const overview of [false, true]) {
  const title = overview ? 'Overview share' : 'Task share';
  test(title + ' links comments and pins, saves replies, and stacks the narrow dock', async ({ page }) => {
    const shellTemplate = readFileSync(resolve(import.meta.dirname, '../../hidesign-web/app/data/preview_template.html'), 'utf8');
    const share = 'http://localhost/share/comment-fixture';
    const review = share + '/review' + (overview ? '?reference=reference' : '');
    const scriptJson = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
    const comments = [{
      id: 'thread', filePath: 'index.html', selector: '#target', elementId: 'target',
      position: { x: 70, y: 720, width: 100, height: 45, mx: 12, my: 12 },
      note: 'Existing thread', createdAt: Date.now(), memberId: 'reviewer', displayName: 'Alice',
      status: 'open', authoredByViewer: true, canChangeStatus: true, parentId: undefined as string | undefined,
    }];
    const html = shellTemplate
      .replace('/*LIVE_REVIEW*/false', 'true')
      .replace('/*SHARED_COMMENTS*/null', () => scriptJson(makeShareCommentDocument('')))
      .replace('/*HTML_FILES_DATA*/[]', () => scriptJson([{
        name: 'index.html', filePath: 'index.html', url: '/asset', referenceId: 'reference', interactive: overview,
      }]))
      .replace('/*OVERVIEW_DATA*/null', () => scriptJson(overview ? {
        title: 'Fixture', directory: [{ kind: 'reference', id: 'reference', parentId: null }],
      } : null));
    const asset = '<div style="height:1600px"><button id="target" style="position:absolute;top:720px;left:70px">Target</button></div>';
    await page.route('http://localhost/**', async route => {
      const request = route.request();
      if (request.url() === review) {
        if (request.method() === 'POST') {
          const reply = request.postDataJSON();
          expect(reply).toMatchObject({ action: 'reply', id: 'thread', note: 'A shared reply' });
          comments.push({ ...comments[0]!, id: 'reply', parentId: 'thread', note: reply.note });
          await route.fulfill({ json: { id: 'reply', seq: 2 } });
        } else {
          await route.fulfill({ json: { comments, actor: { id: 'reviewer', displayName: 'Alice' } } });
        }
        return;
      }
      await route.fulfill({
        contentType: 'text/html',
        body: request.url().startsWith(share) ? html : overview ? injectOverviewReviewBridge(asset) : asset,
      });
    });
    await page.setViewportSize({ width: 1024, height: 740 });
    await page.goto(share);
    const surface = page.frameLocator('iframe[title="分享预览"]');
    const panel = surface.locator('[data-comment-panel]');
    const popover = surface.locator('#comment-popover');
    const card = panel.locator('[data-comment-card][data-comment-id="thread"]');
    await surface.locator('#comments-toggle').click();
    await card.click();
    await expect(popover).toBeVisible();
    await expect(card).toHaveAttribute('aria-current', 'true');

    const reply = popover.getByRole('textbox', { name: '回复' });
    await reply.fill('A shared reply');
    const saved = page.waitForResponse(response => response.url() === review
      && response.request().method() === 'POST');
    await popover.getByRole('button', { name: '回复' }).click();
    expect((await saved).ok()).toBe(true);
    await expect(popover.getByText('A shared reply')).toBeVisible();

    await popover.getByRole('button', { name: '关闭' }).click();
    await surface.locator('button.comment-saved-pin[data-comment-id="thread"]').click();
    await expect(popover).toBeVisible();
    await expect(card).toHaveAttribute('aria-current', 'true');
    await expect(surface.getByRole('button', { name: /发送到/ })).toHaveCount(0);

    await page.setViewportSize({ width: 500, height: 740 });
    await expect(panel).toHaveCSS('position', 'relative');
    await expect.poll(async () => {
      const stageBox = await surface.locator('#stage').boundingBox();
      const panelBox = await panel.boundingBox();
      return Boolean(stageBox && panelBox && panelBox.y >= stageBox.y + stageBox.height - 1);
    }).toBe(true);
  });
}
