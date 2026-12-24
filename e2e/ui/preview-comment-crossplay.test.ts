import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { _electron, type Page } from '@playwright/test';
import { expect, test } from '@/playwright/suite';
import { seedCampaignDismissals } from '@/playwright/campaign-dismissals';
import { T } from '@/timeouts';

const requireLocal = createRequire(import.meta.url);
const share = requireLocal('../../hidesign-web/app/utils/share-preview-comments.ts') as
  typeof import('../../hidesign-web/app/utils/share-preview-comments.ts');
const { previewNavigation } = requireLocal('../../packages/components/src/preview-navigation.ts') as
  typeof import('../../packages/components/src/preview-navigation.ts');
const code = '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="48"><rect width="180" height="48"/></svg>';
const fixture = `<!doctype html><html><body>
<main><h1>Catalogue</h1><button type="button" id="reserve">Reserve</button></main>
<dialog id="loan"><h2>Reserve</h2><form id="booking">
<label>Start<input id="start" type="text"></label><label>End<input id="end" type="text" size="60"></label>
</form><img id="code" alt="Collection code" width="180" height="48"></dialog>
<style>article button {opacity:0} article:hover button {opacity:1}</style>
<article>November <button aria-label="Remove November" onclick="document.querySelector('#confirm').showModal()">Remove</button></article>
<dialog id="confirm"><h2>Confirm</h2><p id="warning">Remove the November reservation?</p></dialog>
<script>document.querySelector('#reserve').onclick = () => {
  location.hash = '#/loans';
  const project = new URL(document.baseURI).pathname.match(/^\\/api\\/projects\\/[^/]+/);
  document.querySelector('#code').src = project
    ? project[0] + '/raw/preview-dist/assets/code.svg' : './assets/code.svg';
  requestAnimationFrame(() => document.querySelector('dialog').showModal());
}</script></body></html>`;
const shareUrl = 'http://localhost/share/testreviewcrossplay';
const file = 'preview-dist/index.html';

// Use the real review template, with its review transport connected to the
// isolated project API. No published link, remote accounts or shared DOM.
async function reviewTransport(page: Page, api: string) {
  const shell = (await readFile(new URL('../../hidesign-web/app/data/preview_template.html', import.meta.url), 'utf8'))
    .replace('/*SHARE_COMMENT_POINTER*/null', () => share.COMMENT_POINTER_FACTORY)
    .replace('/*SHARE_COMMENT_ANNOTATOR*/null', () => share.COMMENT_ELEMENT_ANNOTATOR)
    .replace('/*SHARE_COMMENT_REVISION*/null', () => share.COMMENT_SOURCE_REVISION)
    .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
    .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
    .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
    .replace('/*LIVE_REVIEW*/false', 'true')
    .replace('/*SHARED_COMMENTS*/null', () => JSON.stringify(share.makeShareCommentDocument()).replaceAll('<', '\\u003c'))
    .replace('/*HTML_FILES_DATA*/[]', () => JSON.stringify([{ name: file, filePath: file, url: '/bundle/' + file }]));
  await page.route('http://localhost/**', async route => {
    const request = route.request();
    if (request.url() === 'http://localhost/bundle/preview-dist/assets/code.svg') {
      return route.fulfill({ contentType: 'image/svg+xml', body: code });
    }
    if (request.url() === shareUrl + '/review') {
      if (request.method() === 'GET') {
        const { comments } = await (await page.request.get(api, { maxRetries: 2 })).json();
        return route.fulfill({ json: { comments, actor: { id: 'reviewer', displayName: 'Reviewer' } } });
      }
      const { action, note, ...target } = request.postDataJSON();
      expect(action).toBe('create');
      const response = await page.request.post(api, { data: { target, note } });
      expect(response.ok(), await response.text()).toBeTruthy();
      return route.fulfill({ json: { id: (await response.json()).comment.id, seq: Date.now() } });
    }
    return route.fulfill({ contentType: 'text/html', body: request.url() === shareUrl ? shell : fixture });
  });
}

test('[P1] Desktop, Web and share create and cold replay each other’s comments', async ({ page, context, baseURL }, info) => {
  test.setTimeout(T.xlong * 4);
  const id = randomUUID();
  const project = new URL('/api/projects/' + id, baseURL).href;
  const created = await page.request.post('/api/projects', { data: { id, name: 'Library', metadata: { kind: 'prototype' } } });
  expect(created.ok(), await created.text()).toBeTruthy();
  const conversation = (await (await page.request.get(project + '/conversations')).json()).conversations[0].id;
  const api = project + '/conversations/' + conversation + '/comments';
  const asset = await page.request.post(project + '/files', { data: { name: 'preview-dist/assets/code.svg', content: code } });
  expect(asset.ok(), await asset.text()).toBeTruthy();
  const seeded = await page.request.post(project + '/files', { data: { name: file, content: fixture } });
  expect(seeded.ok(), await seeded.text()).toBeTruthy();
  const url = new URL('/projects/' + id + '/conversations/' + conversation + '/files/' + file, baseURL).href;
  const shared = await context.newPage();
  await reviewTransport(shared, api);
  const entry = info.outputPath('renderer.cjs');
  await writeFile(entry, `const { app, BrowserWindow } = require('electron');
    app.dock?.hide();
    app.whenReady().then(() => {
      global.window = new BrowserWindow({show:false, opacity:0, width:1360, height:800,
        webPreferences:{sandbox:true, contextIsolation:true, backgroundThrottling:false}});
      global.window.setIgnoreMouseEvents(true);
      global.window.showInactive();
      global.window.loadURL('about:blank');
    });`);
  const electron = await _electron.launch({ timeout: T.medium, executablePath: requireLocal('../../apps/desktop/node_modules/electron'),
    args: ['--user-data-dir=' + info.outputPath('profile'), entry] });
  try {
    const desktop = await electron.firstWindow({ timeout: T.medium });
    await seedCampaignDismissals(desktop.context());
    // Electron's network interception cancels streamed development chunks.
    // Keep fixture responses scoped to the host's session checks.
    await desktop.addInitScript(() => {
      if (window !== top) return;
      const load = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const path = new URL(input instanceof Request ? input.url : input, location.href).pathname;
        if (path === '/api/auth/valid') {
          return Promise.resolve(Response.json({ ok: true, username: 'e2e-user', userInfo: { username: 'e2e-user' } }));
        }
        if (path === '/api/integrations/vela/status') return Promise.resolve(Response.json({}, { status: 503 }));
        return load(input, init);
      };
    });
    const clients = { Web: page, Desktop: desktop, Share: shared };
    const nextPinX = new Map<string, number>();
    for (const client of [page, desktop]) {
      await client.addInitScript(() => {
        if (window === top) localStorage.setItem('hidesign:vue-guide:v1:e2e-user', 'shown');
      });
    }
    const open = async (client: Page) => {
      const review = client === shared;
      await client.goto(review ? shareUrl : url);
      // The artifact can be interactive before the first review response grants comment creation.
      if (review) await expect(client.locator('#previewAccountAvatar')).toBeVisible({ timeout: T.long });
      else await expect(client.getByTestId('file-workspace')).toBeVisible({ timeout: T.long });
      const shell = client.frameLocator('iframe[title="分享预览"]');
      const toggle = review ? client.getByRole('button', { name: '打开评论' }) : client.getByTestId('chrome-comment-panel-toggle');
      if (review || await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
      const frame = review ? shell.frameLocator('#preview') : client.frameLocator(
        '[data-testid^="artifact-preview-frame"]:not([aria-hidden="true"]), [data-testid="artifact-comment-replay-frame"]:not([aria-hidden="true"])',
      );
      await expect(frame.locator('#reserve')).toBeVisible({ timeout: T.long });
      await expect(frame.locator('dialog[open]')).toHaveCount(0);
      const card = (note: string) => (review ? shell.locator('[data-comment-card]') : client.getByTestId('comment-side-item')).filter({ hasText: note });
      async function save(field: string, note: string) {
        // Keep each follow-up clear of the pins left by preceding clients.
        const target = frame.locator(field);
        // Share draws its pins outside the iframe. Check the whole click path.
        const width = await target.evaluate(el => el.clientWidth);
        const positions = Array.from({ length: Math.ceil((width - 16) / 44) }, (_, i) => 16 + i * 44);
        const start = Math.max(0, positions.indexOf(nextPinX.get(field) ?? 16));
        for (let i = 0; i < positions.length; ++i) {
          const x = positions[(start + i) % positions.length]!;
          const position = { x, y: 8 };
          try {
            await target.click({ modifiers: ['Alt'], position, timeout: T.short });
            nextPinX.set(field, x + 44);
            break;
          } catch (error) {
            if (i + 1 === positions.length || !String(error).includes('intercepts pointer events')) throw error;
          }
        }
        const popup = shell.locator('#comment-popover');
        const input = review ? popup.getByRole('textbox') : client.getByTestId('comment-popover-input');
        await expect(input).toBeVisible();
        await input.fill(note);
        const persisted = client.waitForResponse(response => response.request().method() === 'POST'
          && new URL(response.url()).pathname.endsWith(review ? '/review' : '/comments')
          && response.request().postDataJSON()?.note === note, { timeout: T.long });
        await (review ? popup.getByRole('button', { name: '评论', exact: true }) : client.getByTestId('comment-popover-save')).click();
        expect((await persisted).ok()).toBeTruthy();
        await expect(card(note)).toBeVisible();
      }
      async function focus(note: string, field: string) {
        const surface = review ? shell.locator('body') : client.locator('body');
        const resultAttribute = 'data-testid-comment-hit';
        await surface.evaluate((body, attribute) => {
          body.removeAttribute(attribute);
          const view = body.ownerDocument.defaultView!;
          function onFocus(event: MessageEvent) {
            if (event.data?.type !== 'od:comment-focus-result' || event.data.locationKind !== 'exact' || event.data.hidden) return;
            body.setAttribute(attribute, JSON.stringify(event.data.hoverPoint));
            view.removeEventListener('message', onFocus);
          }
          view.addEventListener('message', onFocus);
        }, resultAttribute);
        await card(note).click();
        await expect(surface).toHaveAttribute(resultAttribute, /"x":/);
        const point: { x: number; y: number } = JSON.parse((await surface.getAttribute(resultAttribute))!);
        const target = frame.locator(field);
        await expect(target).toBeVisible();
        expect(await target.evaluate((element, { x, y }) => {
          const hit = element.ownerDocument.elementsFromPoint(x, y)
            .find(candidate => !candidate.hasAttribute('data-od-comment-pin-layer'));
          return Boolean(hit && element.contains(hit));
        }, point)).toBe(true);
        const popup = review ? shell.locator('#comment-popover') : client.getByTestId('comment-popover');
        await expect(popup).toContainText(note);
        await popup.getByRole('textbox').click({ trial: true });
      }
      return { frame, card, save, focus, toggle };
    };
    for (const [source, destination] of [['Share', 'Desktop'], ['Desktop', 'Web'], ['Web', 'Share']] as const) {
      await test.step('Hover dialog ' + source + ' → ' + destination, async () => {
        const note = 'Warning from ' + source;
        const ui = await open(clients[source]);
        await ui.frame.locator('article').hover();
        await ui.frame.getByRole('button', { name: 'Remove November' }).click();
        await ui.frame.locator('#warning').hover();
        await expect(ui.frame.locator('article button')).toHaveCSS('opacity', '0');
        await ui.save('#warning', note);
        const stored = (await (await page.request.get(api)).json()).comments.find((item: { note: string }) => item.note === note);
        expect(stored.position.artifactAnchor?.display?.steps.at(-1)?.hoverOwnerHash).toMatch(/^[0-9a-f]{16}$/);
        await clients[source].goto('about:blank');
        const replay = await open(clients[destination]);
        await replay.focus(note, '#warning');
        await clients[destination].goto('about:blank');
      });
      await test.step('Dialog image ' + source + ' → ' + destination, async () => {
        const note = 'Image from ' + source;
        const ui = await open(clients[source]);
        await ui.frame.locator('#reserve').click();
        await expect(ui.frame.locator('#code')).toHaveAttribute('src', source === 'Share'
          ? './assets/code.svg' : '/api/projects/' + id + '/raw/preview-dist/assets/code.svg');
        await ui.save('#code', note);
        await clients[source].goto('about:blank');
        const replay = await open(clients[destination]);
        await replay.focus(note, '#code');
        await clients[destination].goto('about:blank');
      });
    }
    for (const [source, client] of Object.entries(clients)) {
      const note = 'Start from ' + source;
      const ui = await open(client);
      await ui.frame.locator('#reserve').click();
      await ui.save('#start', note);
      await client.goto('about:blank');
      for (const [destination, receiver] of Object.entries(clients)) await test.step(source + ' → ' + destination, async () => {
        const replay = await open(receiver);
        const stored = (await (await page.request.get(api)).json()).comments.find((item: { note: string }) => item.note === note);
        expect(stored.position.artifactAnchor?.display?.version).toBe(1);
        await replay.focus(note, '#start');
        const input = replay.frame.locator('#start');
        await (receiver === shared ? receiver.getByRole('button', { name: '关闭评论' }) : replay.toggle).click();
        await input.fill('private');
        await replay.toggle.click();
        await expect(input).toHaveValue('private');
        const follow = 'End ' + source + ' to ' + destination;
        await replay.save('#end', follow);
        await receiver.goto('about:blank');
        const fresh = await open(receiver);
        await fresh.focus(follow, '#end');
        await expect(fresh.frame.locator('#start')).toHaveValue('');
        await receiver.goto('about:blank');
      });
    }
    expect(await (await page.request.get(api)).text()).not.toContain('private');
  } finally {
    await electron.close();
  }
});
