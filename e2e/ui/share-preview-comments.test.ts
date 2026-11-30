import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { clusterTest as test, expect } from '@/playwright/suite';
const { makeShareCommentDocument, COMMENT_POINTER_FACTORY } = createRequire(import.meta.url)('../../hidesign-web/app/utils/share-preview-comments.ts') as
  typeof import('../../hidesign-web/app/utils/share-preview-comments.ts');

const { injectOverviewReviewBridge } = createRequire(import.meta.url)('../../hidesign-web/app/utils/workspace-overview-share.ts') as
  { injectOverviewReviewBridge(html: string): string };

for (const overview of [false, true]) {
  const title = overview ? 'Overview share' : 'Task share';
  test(title + ' links comments and pins, saves replies, and stacks the narrow dock', async ({ page }) => {
    await page.addInitScript((windows) => {
      Object.defineProperty(navigator, 'platform', { value: windows ? 'Win32' : 'MacIntel' });
      Object.defineProperty(navigator, 'userAgentData', { value: windows ? { platform: 'Windows' } : undefined });
    }, overview);
    const shellTemplate = readFileSync(resolve(import.meta.dirname, '../../hidesign-web/app/data/preview_template.html'), 'utf8');
    const share = 'http://localhost/share/comment-fixture';
    const review = share + '/review' + (overview ? '?reference=reference' : '');
    const scriptJson = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
    const reviewer = { id: 'reviewer', displayName: overview ? 'Alice' : '体验访客', isGuest: !overview };
    let signedIn = overview;
    const comments = [{
      id: 'thread', filePath: 'index.html', selector: '#target', elementId: 'target',
      position: { x: 70, y: 720, width: 100, height: 45, mx: 12, my: 12, pageId: 'detail' },
      note: 'Existing thread', createdAt: Date.now(), memberId: 'reviewer', displayName: 'Alice',
      status: 'open', authoredByViewer: true, canChangeStatus: true, parentId: undefined as string | undefined,
    }];
    const html = shellTemplate
      .replace('/*LIVE_REVIEW*/false', 'true')
      .replace('/*SHARED_COMMENTS*/null', () => scriptJson(makeShareCommentDocument('')))
      .replace('/*SHARE_COMMENT_POINTER*/null', () => COMMENT_POINTER_FACTORY)
      .replace('/*HTML_FILES_DATA*/[]', () => scriptJson([{
        name: 'index.html', filePath: 'index.html', url: '/asset', referenceId: 'reference', interactive: overview,
      }]))
      .replace('/*OVERVIEW_DATA*/null', () => scriptJson(overview ? {
        title: 'Fixture', directory: [{ kind: 'reference', id: 'reference', parentId: null }],
      } : null));
    const target = `<div style="height:1600px">
      <button id="target" style="position:absolute;top:720px;left:70px;width:100px;height:45px"
        onpointerdown="this.dataset.pressed = Number(this.dataset.pressed || 0) + 1"
        onclick="this.dataset.activated = Number(this.dataset.activated || 0) + 1"><span>Target</span></button>
    </div>`;
    const asset = `
      <nav><button type="button" data-od-page-link="home" onclick="odShowPage('home')">Go home</button></nav>
      <main data-od-page-id="home" data-od-page-active>Home</main>
      <main data-od-page-id="detail" hidden>${target}</main>
      <script>
        window.odShowPage = async id => {
          await new Promise(requestAnimationFrame);
          document.querySelectorAll('[data-od-page-id]').forEach(screen => {
            const active = screen.dataset.odPageId === id;
            screen.hidden = !active;
            screen.toggleAttribute('data-od-page-active', active);
          });
          document.dispatchEvent(new Event('od:preview-page-change'));
          return true;
        };
      </script>`;
    await page.route('http://localhost/**', async route => {
      const request = route.request();
      if (request.url() === review) {
        if (request.method() === 'POST') {
          const operation = request.postDataJSON();
          if (operation.action === 'create') {
            expect(operation).toMatchObject({
              filePath: 'index.html', position: { pageId: 'detail' }, note: 'New detail comment',
            });
            const { filePath, selector, elementId, position, note } = operation;
            comments.push({ ...comments[0]!, id: 'new', filePath, selector, elementId, position, note });
            await route.fulfill({ json: { id: 'new', seq: 3 } });
          } else if (operation.action === 'guest') {
            expect(operation).toMatchObject({ nickname: '体验访客' });
            signedIn = true;
            await route.fulfill({ json: { ok: true } });
          } else {
            expect(operation).toMatchObject({ action: 'reply', id: 'thread', note: 'A shared reply' });
            expect(signedIn).toBe(true);
            comments.push({ ...comments[0]!, id: 'reply', parentId: 'thread', displayName: reviewer.displayName, note: operation.note });
            await route.fulfill({ json: { id: 'reply', seq: 2 } });
          }
        } else {
          await route.fulfill({ json: {
            comments, actor: signedIn ? reviewer : null, guestAvailable: true, desktopLoginAvailable: !overview,
          } });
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
    await page.getByRole('button', { name: '打开评论' }).click();
    await expect(page.getByRole('button', { name: '关闭评论' })).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.locator('[data-comment-list]')).toHaveCSS('scrollbar-width', 'thin');
    await expect(panel.locator('.panel-head')).toHaveCSS('cursor', 'auto');
    await expect(panel.getByRole('separator')).toHaveCount(0);
    await expect(panel.getByText('点击预览中的位置添加批注', { exact: true })).toBeVisible();
    if (!overview) {
      await page.getByRole('button', { name: '登录或使用游客身份' }).click();
      const identity = panel.getByRole('group', { name: '选择评审身份' });
      await expect(identity.getByRole('textbox', { name: '游客昵称' })).toBeFocused();
      await panel.getByRole('button', { name: '取消', exact: true }).click();
      await expect(identity).toBeHidden();
    }
    await card.click();
    const artifact = surface.frameLocator('iframe#preview');
    await expect(surface.locator('iframe#preview')).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(artifact.locator('[data-od-page-id="detail"]')).toHaveAttribute('data-od-page-active', '');
    await expect(artifact.getByRole('button', { name: 'Target' })).toBeInViewport();
    await expect(popover).toBeVisible();
    await expect(card).toHaveAttribute('aria-current', 'true');

    const reply = popover.getByRole('textbox', { name: '回复' });
    await reply.fill('A shared reply');
    const saved = page.waitForResponse(response => response.url() === review
      && response.request().method() === 'POST' && response.request().postDataJSON().action === 'reply');
    await popover.getByRole('button', { name: '回复' }).click();
    if (!overview) {
      const identity = panel.getByRole('group', { name: '发送回复' });
      const nickname = identity.getByRole('textbox', { name: '游客昵称' });
      await expect(nickname).toBeFocused();
      await expect(identity.getByRole('button', { name: '以游客身份发送' })).toBeVisible();
      await nickname.press('Enter');
      await expect(panel.getByText('请输入游客昵称', { exact: true })).toBeVisible();
      await nickname.fill('体验访客');
      await nickname.press('Enter');
    }
    expect((await saved).ok()).toBe(true);
    await expect(popover.getByText('A shared reply')).toBeVisible();
    await expect(panel.getByText('评论已保存', { exact: true })).toBeVisible();

    await popover.getByRole('button', { name: '关闭' }).click();
    await surface.locator('button.comment-saved-pin[data-comment-id="thread"]').click();
    await expect(popover).toBeVisible();
    await expect(card).toHaveAttribute('aria-current', 'true');
    await expect(surface.getByRole('button', { name: /发送到/ })).toHaveCount(0);
    await popover.getByRole('button', { name: '关闭' }).click();
    const targetButton = artifact.getByRole('button', { name: 'Target' });
    const targetLabel = targetButton.getByText('Target');
    const modifier = overview ? 'Alt' : '⌥ Option';
    const hint = artifact.getByText(`按住 ${modifier} 可评论`, { exact: true });
    await targetLabel.hover();
    await expect(targetLabel).toHaveCSS('cursor', 'pointer');
    await expect(hint).toBeVisible();
    await page.keyboard.down('Alt');
    await expect(targetLabel).toHaveCSS('cursor', 'crosshair');
    await expect(hint).toBeHidden();
    await page.keyboard.up('Alt');
    await expect(targetLabel).toHaveCSS('cursor', 'pointer');
    await expect(hint).toBeVisible();
    await targetLabel.click();
    await expect(targetButton).toHaveAttribute('data-activated', '1');
    await expect(popover).toBeHidden();
    await targetLabel.click({ modifiers: ['Alt'] });
    await expect(targetButton).toHaveAttribute('data-pressed', '1');
    await expect(targetButton).toHaveAttribute('data-activated', '1');
    await popover.getByRole('textbox').fill('New detail comment');
    const created = page.waitForResponse(response => response.url() === review
      && response.request().method() === 'POST');
    await popover.getByRole('button', { name: '评论', exact: true }).click();
    expect((await created).ok()).toBe(true);
    const savedComment = panel.locator('[data-comment-card][data-comment-id="new"]');
    await expect(savedComment).toBeVisible();
    await artifact.getByRole('button', { name: 'Go home' }).click();
    await expect(surface.locator('.comment-saved-pin[data-comment-id="new"]')).toHaveCount(0);
    await savedComment.click();
    await expect(popover.getByText('New detail comment')).toBeVisible();

    await page.setViewportSize({ width: 500, height: 740 });
    await expect(panel).toHaveCSS('position', 'relative');
    await expect.poll(async () => {
      const stageBox = await surface.locator('#stage').boundingBox();
      const panelBox = await panel.boundingBox();
      return Boolean(stageBox && panelBox && panelBox.y >= stageBox.y + stageBox.height - 1);
    }).toBe(true);
  });
}
