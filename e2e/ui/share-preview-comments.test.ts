import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { clusterTest as test, expect } from '@/playwright/suite';
import { SHARE_REVIEW_LOOPBACK } from '@open-design/contracts';
const { makeShareCommentDocument, COMMENT_POINTER_FACTORY } = createRequire(import.meta.url)('../../hidesign-web/app/utils/share-preview-comments.ts') as
  typeof import('../../hidesign-web/app/utils/share-preview-comments.ts');

const { injectOverviewReviewBridge } = createRequire(import.meta.url)('../../hidesign-web/app/utils/workspace-overview-share.ts') as
  { injectOverviewReviewBridge(html: string): string };
const { previewNavigation } = createRequire(import.meta.url)('../../packages/components/src/preview-navigation.ts') as
  typeof import('../../packages/components/src/preview-navigation.ts');

for (const overview of [false, true]) {
  const title = overview ? 'Overview share' : 'Task share';
  test(title + ' links comments and pins, saves replies, and stacks the narrow dock', async ({ page }) => {
    await page.addInitScript((windows) => {
      Object.defineProperty(navigator, 'platform', { value: windows ? 'Win32' : 'MacIntel' });
      Object.defineProperty(navigator, 'userAgentData', { value: windows ? { platform: 'Windows' } : undefined });
      if (navigator.clipboard) {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          value: async (text: string) => { document.documentElement.dataset.copiedUrl = text; },
        });
      }
    }, overview);
    const [shellTemplate, loginCss, primaryCss, sidebarCss, tooltipCss, toastCss] = await Promise.all([
      readFile(new URL('../../hidesign-web/app/data/preview_template.html', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/login-card.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/primary-button.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/preview-page-sidebar.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/tooltip.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/operation-toast.css', import.meta.url), 'utf8'),
    ]);
    const shareToken = 'testsharecomment0001';
    const share = 'http://localhost/share/' + shareToken;
    const review = share + '/review' + (overview ? '?reference=reference' : '');
    const scriptJson = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
    const member = { id: 'reviewer', displayName: 'Alice', isGuest: false };
    let guest = { id: 'guest', displayName: '体验访客', isGuest: true };
    let lastGuestName: string | null = null;
    const renamedGuest = '修改后的游客';
    let actor: typeof member | null = null;
    let autoDesktopAvailable = true;
    let reviewReadOnly = false;
    let manualDesktopRequested = false;
    const comments = [{
      id: 'thread', filePath: 'index.html', selector: '#target', elementId: 'target',
      position: { x: 70, y: 720, width: 100, height: 45, mx: 12, my: 12, pageId: 'detail' },
      note: 'Existing thread', createdAt: Date.now(), memberId: 'reviewer', displayName: 'Alice',
      status: 'open', authoredByViewer: true, canChangeStatus: true, parentId: undefined as string | undefined,
    }];
    if (!overview) {
      comments.push({
        ...comments[0]!, id: 'second-thread', filePath: 'detail.html', note: 'Other page comment',
        createdAt: comments[0]!.createdAt + 1, memberId: 'another-reviewer', authoredByViewer: false,
      });
    }
    const html = shellTemplate
      .replace('/* PREVIEW_NAV_CSS */', () => sidebarCss + '\n' + previewNavigation.styles)
      .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
      .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
      .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
      .replace('/*PREVIEW_LOGIN_STYLES*/', () => loginCss + '\n' + primaryCss)
      .replace('/*PREVIEW_TOOLTIP_STYLES*/', () => tooltipCss)
      .replace('/*PREVIEW_TOAST_STYLES*/', () => toastCss)
      .replace('/*LIVE_REVIEW*/false', 'true')
      .replace("/*DESKTOP_REVIEW_BRIDGE*/''", () => scriptJson(SHARE_REVIEW_LOOPBACK))
      .replace('/*SHARED_COMMENTS*/null', () => scriptJson(makeShareCommentDocument()))
      .replace('/*SHARE_COMMENT_POINTER*/null', () => COMMENT_POINTER_FACTORY)
      .replace('/*HTML_FILES_DATA*/[]', () => scriptJson([{
        name: 'index.html', filePath: 'index.html', url: '/asset', referenceId: 'reference', interactive: overview,
      }, ...(overview ? [{
        name: 'Read-only notes', filePath: 'notes.txt', url: '/notes', referenceId: 'notes', interactive: false,
      }] : [{
        name: 'detail.html', filePath: 'detail.html', url: '/detail',
      }])]))
      .replace('/*OVERVIEW_DATA*/null', () => scriptJson(overview ? {
        title: 'Fixture', directory: ['reference', 'notes'].map(id => ({ kind: 'reference', id, parentId: null })),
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
    await page.route(SHARE_REVIEW_LOOPBACK, async route => {
      if (!overview && !manualDesktopRequested) return route.abort('connectionrefused');
      const cors = {
        'access-control-allow-origin': 'http://localhost',
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      expect(route.request().postDataJSON()).toEqual(overview
        ? { token: shareToken, challenge: 'fixture-challenge', page: 1, reference: 'reference' }
        : { token: shareToken, challenge: 'manual-challenge', page: 1 });
      await route.fulfill({ headers: cors, json: { ticket: overview ? 'automatic-ticket' : 'manual-ticket' } });
    });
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
            expect(operation).toMatchObject({ nickname: lastGuestName ? renamedGuest : '体验访客' });
            lastGuestName = operation.nickname;
            guest = { ...guest, displayName: operation.nickname };
            actor = guest;
            autoDesktopAvailable = false;
            await route.fulfill({ json: { ok: true } });
          } else if (operation.action === 'login') {
            expect(operation).toMatchObject({ username: 'alice', password: 'fixture-password' });
            await route.fulfill({ status: 401, json: { error: 'INVALID_CREDENTIALS' } });
          } else if (operation.action === 'logout') {
            expect(actor).toBe(member);
            actor = null;
            autoDesktopAvailable = false;
            await route.fulfill({ json: { ok: true } });
          } else if (operation.action === 'desktopStart') {
            manualDesktopRequested = operation.automatic === false;
            await route.fulfill({ json: { challenge: manualDesktopRequested ? 'manual-challenge' : 'fixture-challenge' } });
          } else if (operation.action === 'desktopFinish') {
            expect(operation.ticket).toBe(operation.automatic ? 'automatic-ticket' : overview ? 'fixture-ticket' : 'manual-ticket');
            autoDesktopAvailable = false;
            actor = member;
            await route.fulfill({ json: { ok: true } });
          } else if (operation.action === 'resolve') {
            expect(actor).toBe(member);
            expect(operation.id).toBe('thread');
            comments[0]!.status = 'resolved';
            await route.fulfill({ json: { seq: 4 } });
          } else {
            expect(operation).toMatchObject({ action: 'reply', id: 'thread', note: 'A shared reply' });
            expect(actor).not.toBeNull();
            comments.push({ ...comments[0]!, id: 'reply', parentId: 'thread', displayName: actor!.displayName, note: operation.note });
            await route.fulfill({ json: { id: 'reply', seq: 2 } });
          }
        } else {
          await route.fulfill({ json: {
            comments: comments.map(comment => ({ ...comment, canChangeStatus: actor === member && !comment.parentId })),
            actor, guestDisplayName: lastGuestName, reviewReadOnly, guestAvailable: !reviewReadOnly, accountLoginAvailable: !reviewReadOnly,
            desktopLoginAvailable: !reviewReadOnly, autoDesktopLoginAvailable: autoDesktopAvailable && !reviewReadOnly,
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
    const identity = page.getByRole('dialog');
    const actions = page.locator('.preview-header-actions');
    const openComments = actions.getByRole('button', { name: '打开评论' });
    const readAppearance = (element: typeof openComments, pseudo?: string) => element.evaluate((node, pseudo) => {
      const css = getComputedStyle(node, pseudo);
      return [css.backgroundColor, css.color, css.border, css.borderRadius, css.backdropFilter, css.boxShadow, css.padding];
    }, pseudo);
    const assertTip = async (button: typeof openComments, label: string) => {
      await button.hover();
      await expect.poll(() => button.evaluate(node => getComputedStyle(node, '::after').content)).toBe(JSON.stringify(label));
      const appearance = await readAppearance(button, '::after');
      expect(appearance).toEqual([
        'rgba(250, 250, 250, 0.85)', 'rgba(32, 32, 32, 0.92)', '1px solid rgba(73, 73, 73, 0.18)', '4px',
        'blur(40px) saturate(1.6)', 'rgba(28, 27, 26, 0.05) 0px 1px 2px 0px, rgba(28, 27, 26, 0.04) 0px 1px 3px 0px',
        '5px 8px',
      ]);
    };
    expect(await actions.locator(':scope > *').evaluateAll(elements => elements.map(element =>
      element.getAttribute('aria-label') ?? element.getAttribute('role') ?? element.id,
    ))).toEqual(['打开评论', '分享', 'separator', '全屏', 'separator', 'previewAccountArea']);
    await expect(actions.getByRole('separator')).toHaveCount(2);
    await assertTip(openComments, '打开评论');
    const shareAction = actions.getByRole('button', { name: '分享', exact: true });
    await assertTip(shareAction, '分享');
    await shareAction.click();
    const copyStatus = page.locator('#previewCopyStatus');
    await expect(copyStatus).toHaveText('已复制分享链接');
    expect(await copyStatus.evaluate(node => getComputedStyle(node).borderRadius)).toBe('999px');
    await expect(copyStatus).toHaveCSS('background-color', 'color(srgb 0.884706 0.950039 0.902824)');
    await expect(copyStatus.locator('.od-toast-icon svg:visible')).toHaveCount(1);
    const toast = (await copyStatus.boundingBox())!;
    expect(toast.x + toast.width / 2).toBeCloseTo(1024 / 2, 0);
    expect(toast.y).toBe(64);
    await expect(page.locator('html')).toHaveAttribute('data-copied-url', page.url());
    await assertTip(openComments, '打开评论');
    const fullscreen = actions.getByRole('button', { name: '全屏', exact: true });
    await assertTip(fullscreen, '全屏');
    await fullscreen.click();
    const exitFullscreen = actions.getByRole('button', { name: '退出全屏', exact: true });
    await assertTip(exitFullscreen, '退出全屏');
    await exitFullscreen.click();
    if (overview) {
      await expect(page.getByRole('button', { name: '收起菜单', exact: true })).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: '展开菜单', exact: true })).toBeVisible();
    }
    await openComments.click();
    const closeComments = actions.getByRole('button', { name: '关闭评论' });
    await expect(closeComments).toHaveAttribute('aria-expanded', 'true');
    await assertTip(closeComments, '关闭评论');
    await expect(panel.locator('[data-comment-list]')).toHaveCSS('scrollbar-width', 'thin');
    await expect(panel.locator('.panel-head')).toHaveCSS('cursor', 'auto');
    await expect(panel.getByRole('separator')).toHaveCount(0);
    await expect(panel.getByText('点击预览中的位置添加批注', { exact: true })).toHaveCount(0);
    await expect(identity).toBeHidden();
    if (!overview) {
      await card.hover();
      await card.getByRole('button', { name: '解决' }).click();
      await expect(page.getByRole('dialog', { name: 'HiDesign 登录' })).toBeVisible();
      await expect(identity.getByRole('textbox', { name: '用户名', exact: true })).toBeFocused();
      const closeLogin = identity.getByRole('button', { name: '关闭登录弹窗' });
      await expect(closeLogin).toHaveCSS('width', '36px');
      await expect(closeLogin).toHaveCSS('height', '36px');
      await expect(closeLogin.locator('svg')).toHaveCSS('width', '18px');
      await closeLogin.click();
      await expect(identity).toBeHidden();
    } else {
      await expect(actions.getByRole('button', { name: 'Alice', exact: true })).toBeVisible();
    }
    const sortAndFilter = panel.getByRole('button', { name: '排序与筛选' });
    await sortAndFilter.click();
    await expect(panel.getByRole('menuitemradio', { name: '按时间倒序排列' })).toBeChecked();
    await expect(panel.getByRole('menuitemradio', { name: '按时间正序排列' })).toBeEnabled();
    const currentPage = panel.getByRole('menuitemcheckbox', { name: '显示当前页面的' });
    await expect(currentPage).toBeChecked();
    if (overview) await expect(currentPage).toBeDisabled();
    else await expect(currentPage).toBeEnabled();
    const related = panel.getByRole('menuitemcheckbox', { name: '仅显示与我有关的' });
    if (overview) await expect(related).toBeEnabled();
    else await expect(related).toBeDisabled();
    await panel.getByRole('menuitemcheckbox', { name: '仅显示已解决的评论' }).click();
    await expect(card).toBeHidden();
    await sortAndFilter.click();
    await panel.getByRole('menuitemcheckbox', { name: '仅显示已解决的评论' }).click();
    if (!overview) {
      const otherPage = panel.getByText('Other page comment');
      await expect(otherPage).toBeHidden();
      await sortAndFilter.click();
      await currentPage.click();
      await expect(panel.getByText('多页面 · 2 条未解决')).toBeVisible();
      await expect(otherPage).toBeVisible();
      await sortAndFilter.click();
      await currentPage.click();
      await expect(otherPage).toBeHidden();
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
      await expect(page.getByRole('dialog', { name: 'HiDesign 登录' })).toBeVisible();
      await identity.getByRole('button', { name: '通过游客登录', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '游客登录' })).toBeVisible();
      const nickname = identity.getByRole('textbox', { name: '游客用户名' });
      await expect(nickname).toBeFocused();
      await nickname.press('Enter');
      await expect(identity.getByText('请输入用户名', { exact: true })).toBeVisible();
      await nickname.fill('体验访客');
      await nickname.press('Enter');
    }
    expect((await saved).ok()).toBe(true);
    await expect(popover.getByText('A shared reply')).toBeVisible();
    await expect(surface.locator('#comment-save-toast')).toHaveText('评论已保存');
    await expect(panel.getByText('评论已保存', { exact: true })).toHaveCount(0);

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

    if (!overview) {
      const guestAccount = actions.getByRole('button', { name: guest.displayName, exact: true });
      const switchToAccount = actions.getByRole('menuitem', { name: '使用 Hi Design 登录' });
      await guestAccount.click();
      await expect(actions.getByRole('menu', { name: '登录选项' })).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await switchToAccount.press('Escape');
      await expect(guestAccount).toBeFocused();
      await expect(switchToAccount).toBeHidden();
      await guestAccount.click();
      await switchToAccount.click();
      await expect(page.getByRole('dialog', { name: 'HiDesign 登录' })).toBeVisible();
      await page.setViewportSize({ width: 500, height: 365 });
      const guestOption = identity.getByRole('button', { name: '通过游客登录' });
      await expect(guestOption).toBeInViewport({ ratio: 1 });
      await guestOption.click();
      const nickname = identity.getByRole('textbox', { name: '游客用户名' });
      await expect(nickname).toHaveValue(guest.displayName);
      await nickname.fill(renamedGuest);
      await identity.getByRole('button', { name: '登录', exact: true }).click();
      await expect(identity).toBeHidden();
      const renamedAccount = actions.getByRole('button', { name: renamedGuest, exact: true });
      await expect(renamedAccount).toBeVisible();

      await page.setViewportSize({ width: 500, height: 740 });
      await renamedAccount.click();
      await switchToAccount.click();
      const desktopLogin = identity.getByRole('button', { name: '使用已登录的 HiDesign 客户端' });
      await expect(desktopLogin).toBeHidden();
      await identity.getByRole('textbox', { name: '用户名', exact: true }).fill('alice');
      const password = identity.getByLabel('密码', { exact: true });
      await password.fill('fixture-password');
      await identity.getByRole('button', { name: '显示密码' }).click();
      await expect(password).toHaveAttribute('type', 'text');
      await identity.getByRole('button', { name: '隐藏密码' }).click();
      await expect(password).toHaveAttribute('type', 'password');
      await identity.getByRole('button', { name: '登录', exact: true }).click();
      await expect(identity.getByText('请检查 HiDesign 账号和密码')).toBeVisible();
      const manualFinish = page.waitForResponse(response => response.url() === review
        && response.request().method() === 'POST' && response.request().postDataJSON().action === 'desktopFinish');
      const pageUrl = page.url();
      await desktopLogin.click();
      expect((await manualFinish).ok()).toBe(true);
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect(page).toHaveURL(pageUrl);
    }
    const memberAccount = actions.getByRole('button', { name: member.displayName, exact: true });
    await memberAccount.click();
    await actions.getByRole('menuitem', { name: '退出登录' }).click();
    const signIn = actions.getByRole('button', { name: '登录', exact: true });
    await expect(signIn).toBeEnabled();
    if (!overview) lastGuestName = null;
    await page.reload();
    await openComments.click();
    await expect(signIn).toBeEnabled();
    if (overview) {
      await card.hover();
      await card.getByRole('button', { name: '解决' }).click();
      await expect(identity).toBeVisible();
      const marked = page.waitForResponse(response => response.url() === review
        && response.request().method() === 'POST' && response.request().postDataJSON().action === 'resolve');
      await page.goto(share + '?reference=reference#review_ticket=fixture-ticket');
      await expect(page).toHaveURL(share + '?reference=reference');
      expect((await marked).ok()).toBe(true);
      await expect(identity).toBeHidden();
      await page.getByRole('button', { name: 'Read-only notes', exact: true }).click();
      await expect(page).toHaveURL(share + '?reference=notes');
      await expect(panel).toBeVisible();
      await memberAccount.click();
      await expect(actions.getByRole('menuitem', { name: '退出登录' })).toBeVisible();
    } else {
      await signIn.click();
      await identity.getByRole('button', { name: '通过游客登录' }).click();
      await expect(identity.getByRole('textbox', { name: '游客用户名' })).toHaveValue(renamedGuest);
      await identity.getByRole('button', { name: '关闭登录弹窗' }).click();
      reviewReadOnly = true;
      await page.reload();
      await expect(page.getByText('此分享链接仅供查看。请使用当前项目生成的分享链接参与评论。')).toBeVisible();
      await openComments.click();
      await expect(signIn).toBeHidden();
      await card.click();
      await expect(popover.getByText('Existing thread')).toBeVisible();
      await expect(popover.getByRole('button', { name: '回复' })).toHaveCount(0);
    }
  });
}
