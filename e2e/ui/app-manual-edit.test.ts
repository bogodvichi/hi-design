import { expect, test } from '@/playwright/suite';
import { expectStableCount } from '@/playwright/assertions';
import { applyStandardMocks, routeAgents, routeSuccessfulRuns } from '@/playwright/mock-factory';
import { clickDeckNextSlide, openAllProjectFiles } from '@/playwright/workspace';
import type { Locator, Page } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { T } from '@/timeouts';
import { randomUUID } from 'node:crypto';

const STORAGE_KEY = 'open-design:config';
const ACTIVE_ARTIFACT_PREVIEW_SELECTOR = '[data-testid="artifact-preview-frame"]:visible, [data-testid="artifact-preview-frame-url-load"]:visible, [data-testid="artifact-preview-frame-srcdoc"]:visible, [data-testid="live-artifact-preview-frame"]:visible';

function artifactPreview(page: Page) {
  return page.locator(ACTIVE_ARTIFACT_PREVIEW_SELECTOR).first();
}

function artifactPreviewFrame(page: Page) {
  return page.frameLocator(ACTIVE_ARTIFACT_PREVIEW_SELECTOR);
}

test.describe.configure({ timeout: T.xlong });
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test('[P1] an unannotated HTML comment restores and removes its runtime mark without editing the file', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Automatic comment marks');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'comment-mark.html';
  const html = '<!doctype html><html><body><h1 id="hero">Charging devices</h1></body></html>';
  await seedHtmlArtifact(page, projectId, file, html);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const target = artifactPreviewFrame(page).locator('#hero');
  await expect(target).toBeVisible();
  await target.click({ modifiers: ['Alt'] });
  await expect(target).toHaveAttribute('data-comment-anchor', /^auto_/);
  const marker = await target.getAttribute('data-comment-anchor');
  await page.getByTestId('comment-popover-input').fill('Check the heading');
  const responsePromise = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${projectId}/conversations/${conversationId}/comments`);
  await page.getByTestId('comment-popover-save').click();
  const response = await responsePromise;
  expect(response.ok()).toBeTruthy();
  expect((await response.json()).comment).toMatchObject({ position: { anchorId: marker, artifactAnchor: {
    target: { tag: 'h1', key: { attribute: 'id', value: 'hero' } },
  } } });
  const readSource = async () => (await page.request.get(`/api/projects/${projectId}/raw/${file}`)).text();
  expect(await readSource()).toBe(html);
  await page.reload();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const comment = page.getByTestId('comment-side-item').filter({ hasText: 'Check the heading' });
  await comment.click();
  await expect(target).toHaveAttribute('data-comment-anchor', marker!);
  await page.getByTestId('comment-popover').getByRole('button', { name: 'Close', exact: true }).click();
  await comment.hover();
  await comment.getByRole('button', { name: 'Delete comment', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Delete comment' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(comment).toHaveCount(0);
  await expect(target).not.toHaveAttribute('data-comment-anchor', /.+/);
  expect(await readSource()).toBe(html);
});

test('[P1] comments switch between a dropdown and a HUI confirmation without confirming it', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Comment popup replay');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'comment-popups.html';
  const commentsPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><body>
    <button type="button" aria-controls="stations" aria-expanded="false" onclick="
      this.setAttribute('aria-expanded', String(document.querySelector('#stations').hidden));
      document.querySelector('#stations').hidden = !document.querySelector('#stations').hidden;
    ">Choose station</button>
    <ul id="stations" role="listbox" hidden>
      <li role="option" onclick="this.setAttribute('aria-selected', 'true')">Research station</li>
    </ul>
    <button type="button" aria-controls="remove-device" onclick="document.querySelector('.el-message-box__wrapper').hidden = false">Remove device</button>
    <div id="remove-device" class="el-message-box__wrapper" role="alertdialog" aria-modal="true" hidden>
      <h2>Confirm removal</h2>
      <div><div class="form-region" style="padding:24px"><form><label>Device name <input></label></form></div></div>
    </div>
    <script>
      const popup = document.querySelector('.el-message-box__wrapper');
      popup.__vue__ = { $options: { name: 'transition' }, $parent: {
        $el: popup, showCancelButton: true, handleAction(action) {
          popup.dataset.action = action;
          popup.hidden = true;
        }
      } };
    </script>
  </body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const frame = artifactPreviewFrame(page);
  const dropdown = frame.getByRole('button', { name: 'Choose station' });
  const option = frame.getByRole('option', { name: 'Research station' });
  const form = frame.locator('.form-region');

  async function save(note: string, kind: 'menu' | 'dialog') {
    await page.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === commentsPath);
    await page.getByTestId('comment-popover-save').click();
    const response = await saved;
    expect(response.ok(), await response.text()).toBeTruthy();
    const { comment } = await response.json();
    expect(comment).toMatchObject({ position: {
      anchorId: expect.stringMatching(/^auto_/),
      artifactAnchor: { display: { steps: [expect.objectContaining({ kind })] } },
    } });
    await page.getByTestId('comment-popover').getByRole('button', { name: 'Close', exact: true }).click();
    return comment.position.anchorId as string;
  }

  await dropdown.click();
  await option.click({ modifiers: ['Alt'] });
  const menuAnchor = await save('Review station option', 'menu');
  await dropdown.click();
  await frame.getByRole('button', { name: 'Remove device' }).click();
  await form.click({ modifiers: ['Alt'], position: { x: 12, y: 12 } });
  const dialogAnchor = await save('Review device form', 'dialog');

  await page.reload();
  await openDesignFile(page, file);
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(option).toBeHidden();
  await expect(form).toBeHidden();
  await page.getByTestId('comment-side-item').filter({ hasText: 'Review station option' }).click();
  const replay = page.frameLocator('[data-testid="artifact-comment-replay-frame"]:not([aria-hidden="true"])');
  const restoredOption = replay.getByRole('option', { name: 'Research station' });
  await expect(restoredOption).toBeVisible();
  await expect(restoredOption).toHaveAttribute('data-comment-anchor', menuAnchor);
  await expect(restoredOption).not.toHaveAttribute('aria-selected', 'true');
  await page.getByTestId('comment-side-item').filter({ hasText: 'Review device form' }).click();
  await expect(restoredOption).toBeHidden();
  await expect(replay.locator('.form-region')).toBeVisible();
  await expect(replay.locator('.form-region')).toHaveAttribute('data-comment-anchor', dialogAnchor);
  await replay.owner().evaluate(el => el.setAttribute('data-test-dialog', 'true'));
  const dialogFrame = page.frameLocator('[data-test-dialog]');
  await replay.locator('.form-region input').fill('Unsaved value');
  await page.getByTestId('comment-side-item').filter({ hasText: 'Review station option' }).click();
  // The dialog exposes a business callback only. Leave its form intact and
  // verify that the isolated replay is the visible document.
  await expect(restoredOption).toHaveAttribute('data-comment-anchor', menuAnchor);
  await expect(replay.locator('.form-region')).toBeHidden();
  await expect(dialogFrame.locator('.el-message-box__wrapper')).not.toHaveAttribute('data-action', /.+/);
  await expect(dialogFrame.locator('.form-region input')).toHaveValue('Unsaved value');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await restoredOption.click();
  await expect(restoredOption).toHaveAttribute('aria-selected', 'true');
  await expect(dialogFrame.locator('.form-region input')).toHaveValue('Unsaved value');
});

for (const compiled of [false, true]) test(`[P1] new comments restore views and reference coordinates in ${compiled ? 'compiled HTML' : 'HTML'}`, async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Comment recovery across views');
  const conversationId = await latestConversationId(page, projectId);
  const file = compiled ? 'app/index.html' : 'comment-views.html';
  const commentsPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  const html = `<!doctype html><html><body>
    <nav><button type="button" data-od-page-link="home">Home</button>
    <button type="button" data-od-page-link="devices">Devices</button></nav>
    <main data-od-page-id="home" data-od-page-active><h1>Home overview</h1></main>
    <main data-od-page-id="devices" hidden><h1>Devices</h1>
      <div role="tablist">
        <button type="button" id="piles" role="tab" aria-selected="true" aria-controls="pile-panel">Piles</button>
        <button type="button" id="cameras" role="tab" aria-selected="false" aria-controls="camera-panel">Cameras</button>
      </div>
      <section id="pile-panel" role="tabpanel" aria-labelledby="piles">Pile list</section>
      <section id="camera-panel" role="tabpanel" aria-labelledby="cameras" hidden>
        <button type="button" aria-controls="station-options" aria-expanded="false">Choose station</button>
        <p id="device-code">CAM-RD-02</p>
      </section>
    </main>
    <ul id="station-options" role="listbox" hidden><li role="option" data-value="research">Research station</li></ul>
    <button type="button" aria-haspopup="dialog" aria-controls="edit-draft" id="edit">Edit draft</button>
    <dialog id="edit-draft"><label>Draft name <input id="draft-name"></label></dialog>
    <script>
      for (const button of document.querySelectorAll('[data-od-page-link]')) {
        button.onclick = () => {
          for (const panel of document.querySelectorAll('[data-od-page-id]')) {
            panel.hidden = panel.dataset.odPageId !== button.dataset.odPageLink;
            panel.toggleAttribute('data-od-page-active', !panel.hidden);
          }
          document.querySelector('[aria-controls=station-options]').setAttribute('aria-expanded', 'false');
          document.querySelector('#station-options').hidden = true;
        };
      }
      for (const tab of document.querySelectorAll('[role=tab]')) {
        tab.onclick = () => {
          for (const peer of document.querySelectorAll('[role=tab]')) {
            peer.setAttribute('aria-selected', String(peer === tab));
            document.getElementById(peer.getAttribute('aria-controls')).hidden = peer !== tab;
          }
        };
      }
      document.querySelector('[aria-controls=station-options]').onclick = event => {
        const list = document.querySelector('#station-options');
        const trigger = event.currentTarget;
        setTimeout(() => {
          list.hidden = !list.hidden;
          // The two comments must require different views, even on the same tab.
          const code = document.querySelector('#device-code');
          if (code) code.hidden = !list.hidden;
          trigger.setAttribute('aria-expanded', String(!list.hidden));
        }, 750);
      };
      document.querySelector('#edit').onclick = () => document.querySelector('#edit-draft').showModal();
    </script>
  </body></html>`;
  if (compiled) {
    await page.context().grantPermissions(['local-network-access'], { origin: new URL(page.url()).origin });
    const files = {
      'app/package.json': '{"devDependencies":{"vite":"7.3.3"}}',
      'app/index.html': html.replace('</body>', '<script type="module" src="./src/main.ts"></script></body>'),
      'app/src/main.ts': 'document.documentElement.dataset.fixtureCompiled = "true";',
    };
    for (const [name, content] of Object.entries(files)) {
      const response = await page.request.post(`/api/projects/${projectId}/files`, { data: { name, content } });
      expect(response.ok(), await response.text()).toBe(true);
    }
  } else await seedHtmlArtifact(page, projectId, file, html);
  await page.addInitScript(() => {
    const results: unknown[] = [];
    Object.assign(window, { commentTestResults: results });
    window.addEventListener('message', event => {
      if (event.data?.type === 'od:comment-focus-result') {
        const { requestId, outcome, locationReason, pageId } = event.data;
        results.push({ requestId, outcome, locationReason, pageId });
      }
      if (event.data?.type === 'od:comment-focus-result' && event.data.locationKind === 'reference') {
        document.documentElement.dataset.commentReferencePoint = JSON.stringify(event.data.position?.contentPoint?.documentPoint);
      }
    });
  });
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  if (!compiled) await openDesignFile(page, file);
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const frame = compiled ? artifactPreviewFrame(page).frameLocator('iframe[data-od-application]') : artifactPreviewFrame(page);
  const visibleFrames = ACTIVE_ARTIFACT_PREVIEW_SELECTOR.split(', ')
    .concat('[data-testid="artifact-comment-replay-frame"]')
    .map(selector => `${selector}:not([aria-hidden="true"])`).join(', ');
  const activeFrame = page.frameLocator(visibleFrames);
  const activeDocument = compiled ? activeFrame.frameLocator('iframe[data-od-application]') : activeFrame;
  const discussion = page.getByTestId('comment-popover');
  async function save(note: string, target: Locator) {
    await target.click({ modifiers: ['Alt'] });
    await page.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === commentsPath);
    await page.getByTestId('comment-popover-save').click();
    const response = await saved;
    expect(response.ok()).toBeTruthy();
    const { position, elementId } = (await response.json()).comment;
    expect(position.anchorId).toMatch(/^auto_/);
    expect(position.artifactAnchor.target).toEqual(expect.objectContaining({ tag: expect.any(String) }));
    expect(position.homePoint).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
    await discussion.getByRole('button', { name: 'Close', exact: true }).click();
    return { ...position, elementId };
  }
  const openComment = (note: string) => page.getByTestId('comment-side-item').filter({ hasText: note }).click();
  if (compiled) await expect(frame.locator('html')).toHaveAttribute('data-fixture-compiled', 'true', { timeout: T.long });
  await frame.getByRole('button', { name: 'Devices' }).click();
  await frame.getByRole('tab', { name: 'Cameras' }).click();
  const device = await save('Camera identity', frame.locator('#device-code'));
  await frame.getByRole('button', { name: 'Devices' }).click();
  await frame.getByRole('tab', { name: 'Cameras' }).click();
  await frame.getByRole('button', { name: 'Choose station' }).click();
  const dropdown = await save('Camera station', frame.getByRole('option', { name: 'Research station' }));
  await page.reload();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(frame.getByRole('heading', { name: 'Home overview' })).toBeVisible();
  await openComment('Camera station');
  await expect(activeDocument.getByRole('tab', { name: 'Cameras' })).toHaveAttribute('aria-selected', 'true');
  const station = activeDocument.getByRole('option', { name: 'Research station' });
  await expect(station).toHaveAttribute('data-comment-anchor', dropdown.anchorId);
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Camera station');
  await activeDocument.getByRole('button', { name: 'Choose station' }).evaluate(button => (button as HTMLButtonElement).click());
  await expect(station).toBeHidden();
  await expect(discussion).toBeHidden();
  // Keep the draft on the original document, outside the replay cache.
  await page.reload();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await frame.getByRole('button', { name: 'Edit draft' }).click();
  const draft = frame.getByRole('textbox', { name: 'Draft name' });
  await draft.fill('Keep this input');
  await openComment('Camera identity');
  const isolated = page.frameLocator('[data-testid="artifact-comment-replay-frame"]');
  const replay = compiled ? isolated.frameLocator('iframe[data-od-application]') : isolated;
  try {
    await expect(replay.locator('#device-code')).toHaveAttribute('data-comment-anchor', device.anchorId);
  } finally {
    await testInfo.attach('focus-results', {
      body: await page.evaluate(() => JSON.stringify((window as typeof window & { commentTestResults: unknown[] }).commentTestResults)),
      contentType: 'application/json',
    });
  }
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Camera identity');
  const replayFrame = page.getByTestId('artifact-comment-replay-frame');
  await replayFrame.evaluate(frame => { frame.setAttribute('data-test-reused-frame', 'true'); });
  await discussion.getByRole('button', { name: 'Close', exact: true }).click();
  await openComment('Camera identity');
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Camera identity');
  await expect(replayFrame).toHaveAttribute('data-test-reused-frame', 'true');
  await openComment('Camera station');
  await expect(replay.getByRole('option', { name: 'Research station' })).toHaveAttribute('data-comment-anchor', dropdown.anchorId);
  await openComment('Camera identity');
  await expect(replay.locator('#device-code')).toHaveAttribute('data-comment-anchor', device.anchorId);
  await expect(replay.getByRole('option', { name: 'Research station' })).toBeHidden();
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Camera identity');
  await discussion.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(draft).toHaveValue('Keep this input');
  // The target must also be absent in a fresh replay and retained documents.
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => document.getElementById('device-code')?.remove()));
  for (const documentFrame of page.frames()) {
    await documentFrame.evaluate(() => document.getElementById('device-code')?.remove());
  }
  await openComment('Camera identity');
  await expect(page.locator('html')).toHaveAttribute('data-comment-reference-point',
    JSON.stringify({ x: device.homePoint.x, y: device.homePoint.y }));
  await expect(activeDocument.getByRole('heading', { name: 'Devices' })).toBeVisible();
  await expect(activeDocument.getByRole('tab', { name: 'Cameras' })).toHaveAttribute('aria-selected', 'true');
  await expect(activeDocument.getByTestId(`comment-saved-marker-${device.elementId}`)).toBeVisible();
  await discussion.getByRole('button', { name: 'Close', exact: true }).click();

  await expect(draft).toHaveValue('Keep this input');
  await activeDocument.getByRole('button', { name: 'Edit draft' }).click();
  const dialogComment = await save('Draft field', activeDocument.getByRole('textbox', { name: 'Draft name' }));
  expect(dialogComment.artifactAnchor.display?.steps).toContainEqual(expect.objectContaining({ kind: 'dialog' }));
  await openComment('Draft field');
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Draft field');
  const activeDialog = activeDocument.locator('#edit-draft');
  await expect(activeDialog).toBeVisible();
  await expect(activeDocument.locator('#draft-name')).toHaveAttribute('data-comment-anchor', dialogComment.anchorId);
  await activeDialog.evaluate(dialog => (dialog as HTMLDialogElement).close());
  await expect(activeDialog).toBeHidden();
  await expect(discussion).toBeHidden();
  const source = await (await page.request.get(`/api/projects/${projectId}/raw/${file}`)).text();
  expect(source).toBe(compiled ? html.replace('</body>', '<script type="module" src="./src/main.ts"></script></body>') : html);
});

test('[P1] numbered comments keep their marked drawer for the same record and reopen it for another record', async ({ page }) => {
  // Three real saves, a cold reload and cross-record drawer transitions.
  test.setTimeout(T.xlong + T.long);
  const guide = page.getByRole('dialog', { name: 'Explore Vue design' });
  await page.addLocatorHandler(guide, () => guide.getByRole('button', { name: 'Maybe later' }).click());
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Persistent comment anchors');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'persistent-comment-anchors.html';
  const commentsPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><body>
    <button id="open-a" type="button">Show record A</button><button id="open-b" type="button">Show record B</button>
    <dialog><h2></h2><p></p><button type="button">Close record</button></dialog>
    <button type="button" onclick="document.querySelector('#independent-form').showModal()">Edit draft</button>
    <dialog id="independent-form"><label>Draft name <input></label></dialog>
    <div id="old-backdrop" hidden style="position:fixed;inset:0;background:#0003"></div>
    <output id="transitions"></output>
    <script>
      const dialog = document.querySelector('dialog');
      const title = dialog.querySelector('h2');
      const status = dialog.querySelector('p');
      const log = document.querySelector('output');
      const backdrop = document.querySelector('#old-backdrop');
      function open(record) {
        if (dialog.open || !backdrop.hidden) throw Error('Previous drawer still open');
        dialog.dataset.commentContainer = 'record:' + record;
        title.dataset.commentAnchor = 'name:' + record;
        title.textContent = 'Name ' + record;
        status.dataset.commentAnchor = 'status:' + record;
        status.textContent = 'Status ' + record;
        log.append('open ' + record + ';');
        dialog.showModal();
      }
      function close() {
        log.append('close ' + dialog.dataset.commentContainer + ';');
        dialog.close();
      }
      document.querySelector('#open-a').onclick = () => open('A');
      document.querySelector('#open-b').onclick = () => open('B');
      dialog.querySelector('button').onclick = close;
      window.odCommentPresentation = {
        reveal({containerId, signal}) {
          if (!signal.aborted) open(containerId.slice(-1));
        },
        dismiss({element}) {
          if (element !== dialog || !dialog.open) return;
          backdrop.dataset.commentBackdrop = dialog.dataset.commentContainer;
          close();
          backdrop.hidden = false;
          return new Promise(resolve => {
            window.releaseCommentBackdrop = () => { backdrop.hidden = true; resolve(); };
          });
        }
      };
    </script></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const frame = page.frameLocator(
    '[data-testid^="artifact-preview-frame"]:not([aria-hidden="true"]), [data-testid="artifact-comment-replay-frame"]:not([aria-hidden="true"])',
  );
  async function save(note: string, anchorId: string, containerId: string) {
    await frame.locator(`[data-comment-anchor="${anchorId}"]`).click({ modifiers: ['Alt'] });
    await page.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(response => response.request().method() === 'POST'
      && new URL(response.url()).pathname === commentsPath);
    await page.getByTestId('comment-popover-save').click();
    const response = await saved;
    expect(response.ok()).toBeTruthy();
    const { comment } = await response.json();
    expect(comment.position).toMatchObject({ anchorId, containerId });
    await expect(page.getByTestId('comment-popover-existing-note')).toHaveText(note);
    await page.getByTestId('comment-popover').getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByTestId('comment-popover')).toHaveCount(0);
    return comment.id as string;
  }
  await frame.getByRole('button', { name: 'Show record A' }).click();
  const name = await save('Comment on name A', 'name:A', 'record:A');
  const status = await save('Comment on status A', 'status:A', 'record:A');
  await frame.getByRole('button', { name: 'Close record' }).click();
  await frame.getByRole('button', { name: 'Show record B' }).click();
  const other = await save('Comment on name B', 'name:B', 'record:B');
  const duplicate = await page.request.post(commentsPath, { data: { note: 'Also check name A', target: {
    filePath: file, elementId: 'marker:name:A', selector: '[data-comment-anchor="name:A"]', label: 'h2', text: 'Name A',
    position: { x: 20, y: 20, width: 120, height: 25, anchorId: 'name:A', containerId: 'record:A' },
  } } });
  expect(duplicate.ok()).toBeTruthy();
  const duplicateId = (await duplicate.json()).comment.id;
  const { comments } = await (await page.request.get(commentsPath)).json();
  expect(comments.filter((item: { id: string }) => [name, status, other].includes(item.id))).toHaveLength(3);
  const old = await page.request.post(commentsPath, { data: { note: 'Old comment text only',
    target: { filePath: file, elementId: 'old-target', selector: '#open-a', label: 'Show record A', text: 'Show record A',
      htmlHint: '<button id="open-a">', position: { x: 10, y: 10, width: 90, height: 28 } },
  } });
  expect(old.ok()).toBeTruthy();
  await page.reload();
  await openDesignFile(page, file);
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await page.getByTestId('comment-side-item').filter({ hasText: 'Old comment text only' }).click();
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Old comment text only');
  await expect(page.getByTestId('comment-popover-reply-input')).toBeVisible();
  await expect(page.getByTestId('comment-side-dock').getByTestId('comment-popover-reply-input')).toHaveCount(0);
  await expect(frame.getByTestId('comment-saved-marker-old-target')).toHaveCount(0);
  await page.getByTestId('comment-popover').getByRole('button', { name: 'Close', exact: true }).click();
  await frame.getByRole('button', { name: 'Show record A' }).click();
  async function select(note: string) {
    await page.getByTestId('comment-side-item').filter({ hasText: note }).click();
    await expect(page.getByTestId('comment-popover-existing-note')).toHaveText(note);
  }
  await select('Comment on name A');
  const namePins = frame.getByTestId('comment-saved-marker-marker:name:A');
  await expect(namePins).toHaveCount(2);
  const namePin = frame.locator(`button[data-comment-id="${name}"]`);
  await expect(namePin).not.toHaveText(/^#\d+$/);
  // Separate threads on the same anchor keep independently selectable pins.
  await select('Also check name A');
  await expect(page.getByTestId('comment-side-item').filter({ hasText: 'Also check name A' })
    .locator('.comment-card-time')).toHaveText(/^[^#·]*\d[^#·]*$/);
  await expect(namePins).toHaveCount(2);
  const second = frame.locator(`button[data-comment-id="${duplicateId}"]`);
  await expect(second).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(async () => {
    const [a, b] = await Promise.all([namePin.boundingBox(), second.boundingBox()]);
    return a && b && Math.hypot(a.x - b.x, a.y - b.y) >= 36;
  }).toBe(true);
  await expect(frame.locator('#transitions')).toHaveText('open A;');
  await select('Comment on name A');
  await expect(namePin).toBeVisible();
  await expect.poll(() => namePin.evaluate(pin => {
    const box = pin.getBoundingClientRect();
    const hit = pin.ownerDocument.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit === (pin.getRootNode() as ShadowRoot).host;
  })).toBe(true);
  await select('Comment on status A');
  await expect(frame.locator('#transitions')).toHaveText('open A;');
  // A different record is restored in an independent preview. Neither of
  // the two pins from the previous drawer may transfer to its replacement.
  await select('Comment on name B');
  await expect(namePins).toHaveCount(0);
  await expect(frame.locator(`button[data-comment-id="${other}"]`)).toBeVisible();
  await expect(frame.locator('#old-backdrop')).toBeHidden();
  await expect(frame.getByRole('heading', { name: 'Name B' })).toBeVisible();
  await expect(frame.locator('#transitions')).toHaveText('open B;');
  await page.getByTestId('comment-popover').getByRole('button', { name: 'Close', exact: true }).click();
  await frame.getByRole('button', { name: 'Close record' }).click();
  await frame.getByRole('button', { name: 'Edit draft' }).click();
  await frame.getByLabel('Draft name').fill('Unsaved value');
  // Use the declared anchor without a home point here. Newer comments can
  // replay in another frame instead of reporting a blocked target.
  await select('Also check name A');
  await expect(page.getByRole('status').filter({ hasText: 'Couldn’t find this comment’s location.' })).toBeVisible();
  await expect(frame.getByLabel('Draft name')).toHaveValue('Unsaved value');
  await expect(frame.locator('#transitions')).toHaveText('open B;close record:B;');
});

test.beforeEach(async ({ page }) => {
  await applyStandardMocks(page);
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem('hidesign:vue-guide:v1:manual-edit-test', 'shown');
  });
  await page.route('**/api/auth/valid', (route) => route.fulfill({
    json: { ok: true, username: 'manual-edit-test' },
  }));
});

test('[P1] comments and manual editing select elements in a local HTML iframe', async ({ page }, testInfo) => {
  const taskId = await createProjectViaApi(page, 'Local content frame');
  const conversationId = await latestConversationId(page, taskId);
  await seedProjectFile(page, taskId, 'assets/home.js', "document.querySelector('h1').textContent = 'Overview'");
  await seedProjectFile(page, taskId, '业务-页面/子目录/首页.html',
    `<!doctype html><main><h1></h1>
      <div class="task" style="cursor:pointer"><span>Alert</span><span>Room 101</span><button>Open</button></div>
    </main><script src="../../assets/home.js"></script>`);
  await seedHtmlArtifact(page, taskId, 'index.html', `<!doctype html><html><body>
    <header>Navigation</header>
    <iframe srcdoc="<div class='card' style='padding:8px'>
      <svg aria-hidden='true' width='40' height='24'><rect width='40' height='24'/></svg>
      <h2>Embedded heading</h2></div>"></iframe>
    <script>
      window.fetch = async () => new Response('{}');
      const frame = document.createElement('iframe');
      frame.id = 'preview_home';
      frame.src = new URL('业务-页面/子目录/首页.html', document.baseURI).href;
      document.body.append(frame);
    </script></body></html>`);
  await page.goto(`/projects/${taskId}/conversations/${conversationId}/files/index.html`);
  const preview = artifactPreviewFrame(page);
  const content = preview.frameLocator('#preview_home');
  const heading = content.getByRole('heading', { name: 'Overview' });
  await expect(heading).toBeVisible();
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  if (await comments.getAttribute('aria-pressed') !== 'true') await comments.click();
  await expect(content.locator('html[data-od-comment-picker]')).toHaveCount(1);
  const subject = content.getByText('Room 101');
  await subject.hover();
  const hint = content.locator('[data-od-comment-alt-hint]');
  await expect(hint).toBeVisible();
  await page.keyboard.down('Alt');
  await expect(hint).toBeHidden();
  await subject.click();
  await page.keyboard.up('Alt');
  const composer = page.getByTestId('comment-popover');
  await expect(composer).toContainText('span');
  await expect(composer.getByTestId('comment-popover-input')).toBeEditable();
  await page.screenshot({ path: testInfo.outputPath('iframe-comment.png') });
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  const embedded = preview.frameLocator('iframe:not([src])');
  const targets = [
    { node: embedded.locator('.card'), label: 'div.card', position: { x: 4, y: 4 } },
    { node: embedded.locator('svg'), label: 'svg' },
    { node: embedded.getByRole('heading', { name: 'Embedded heading' }), label: 'h2' },
  ];
  for (const { node, label, position } of targets) {
    await node.click(position ? { position } : {});
    await expect(composer).toContainText(label);
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await comments.click();
  await page.getByTestId('manual-edit-mode-toggle').click();
  await heading.click();
  await expect(heading).toHaveAttribute('data-od-edit-selected', 'true');
  await page.screenshot({ path: testInfo.outputPath('iframe-edit.png') });
  for (const { node, position } of targets) {
    await node.click(position ? { position } : {});
    await expect(node).toHaveAttribute('data-od-edit-selected', 'true');
  }
});

test('[P1] comments restore a sibling iframe opened by a repeated task button', async ({ page }) => {
  const id = await createProjectViaApi(page, 'Sibling frame comments');
  const conversation = await latestConversationId(page, id);
  await seedProjectFile(page, id, 'tasks.html', `<!doctype html><body><section><h2>Tasks</h2>
    <div><span>Alex</span><button>Review</button></div>
    <div><span>Robin</span><button>Review</button></div></section>
    <script>document.onclick = e => parent.postMessage({review:e.target.previousElementSibling.textContent}, '*')</script>`);
  await seedProjectFile(page, id, 'records.html', `<!doctype html><body>
    <table><tr><td><div class="cell el-tooltip"><span>Monday</span></div></td></tr></table>
    <dialog><h2>Review</h2><dl><dt>Name</dt><dd></dd><dt>Status</dt><dd>Absent</dd></dl>
    <button onclick="this.closest('dialog').close()">Dismiss</button></dialog>
    <script>onmessage = e => {
      if (!e.data?.person) return;
      document.querySelector('dd').textContent = e.data.person;
      document.querySelector('dialog').showModal();
    }; parent.postMessage({ready:true}, '*')</script>`);
  await seedHtmlArtifact(page, id, 'index.html', `<!doctype html><body>
    <iframe id="tasks" src="tasks.html" height="360"></iframe><script>
    let person;
    onmessage = e => {
      if (e.data?.review) {
        person = e.data.review;
        document.querySelector('#tasks').hidden = true;
        const child = document.createElement('iframe');
        child.id = 'records'; child.height = 360; child.src = 'records.html';
        document.body.append(child);
      }
      if (e.data?.ready) e.source.postMessage({person}, '*');
    }</script>`);
  await page.goto(`/projects/${id}/conversations/${conversation}/files/index.html`);
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const preview = artifactPreviewFrame(page);
  const review = preview.frameLocator('#tasks').locator('div').filter({ hasText: 'Robin' }).getByRole('button');
  await review.click();
  const records = preview.frameLocator('#records');
  const composer = page.getByTestId('comment-popover');
  async function save(note: string) {
    await composer.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(r => r.request().method() === 'POST'
      && new URL(r.url()).pathname === `/api/projects/${id}/conversations/${conversation}/comments`);
    await composer.getByTestId('comment-popover-save').click();
    expect((await saved).ok()).toBeTruthy();
    await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText(note);
    await composer.getByRole('button', { name: 'Close', exact: true }).click();
  }
  await records.getByText('Absent').click();
  await save('Review status');
  await records.getByText('Dismiss').click();
  await records.getByText('Monday').click();
  await save('Review date');
  for (const note of ['Review status', 'Review date']) {
    await page.reload();
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
    await expect(review).toBeVisible();
    await page.getByTestId('comment-side-item').filter({ hasText: note }).click();
    const replay = page.frameLocator('[data-testid="artifact-comment-replay-frame"]:not([aria-hidden="true"])');
    const child = replay.frameLocator('#records');
    await expect(child.locator('dd').first()).toHaveText('Robin');
    await expect(child.getByRole('dialog')).toHaveCount(note === 'Review status' ? 1 : 0);
    await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText(note);
    await expect(replay.locator('button[data-comment-id][aria-expanded="true"]')).toBeVisible();
  }
  // The portal can return the wrong record with the same status and dialog title.
  await page.addInitScript(() => addEventListener('message', event => {
    if (event.data?.person === 'Robin') event.data.person = 'Alex';
  }));
  await page.reload();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(review).toBeVisible();
  await page.getByTestId('comment-side-item').filter({ hasText: 'Review status' }).click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Review status');
  await expect(page.locator('[data-testid="artifact-comment-replay-frame"]:not([aria-hidden="true"])')).toHaveCount(0);
});

test('[P1] comments restore an iframe created by the portal menu', async ({ page }) => {
  const taskId = await createProjectViaApi(page, 'Lazy frame');
  const conversationId = await latestConversationId(page, taskId);
  await seedProjectFile(page, taskId, 'list.html', `<!doctype html><body>
    <main><h1>Records</h1><span>Selected row</span><button onclick="document.querySelector('dialog').showModal()">Details</button></main>
    <dialog><span>Record details</span></dialog></body>`);
  await seedHtmlArtifact(page, taskId, 'index.html', `<!doctype html><body>
    <button id="menu" role="menuitem"><span>Manage</span></button>
    <div id="options" hidden>
      <button id="open" role="menuitem">View records</button>
      <button id="leave" role="menuitem">Other</button>
    </div>
    <script>
      const trigger = document.querySelector('#menu');
      const options = document.querySelector('#options');
      function toggle(open) {
        trigger.setAttribute('aria-expanded', String(open));
        options.hidden = !open;
      }
      trigger.querySelector('span').onmouseover = () => toggle(true);
      document.querySelector('#leave').onmouseover = () => toggle(false);
      document.querySelector('#open').onclick = () => {
        // Keyboard or replay activation can close the menu before mouseout.
        if (!options.matches(':hover')) toggle(false);
        const frame = document.createElement('iframe');
        frame.id = 'records';
        frame.src = 'list.html';
        document.body.append(frame);
      };
    </script></body>`);
  await page.goto(`/projects/${taskId}/conversations/${conversationId}/files/index.html`);
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  if (await comments.getAttribute('aria-pressed') !== 'true') await comments.click();
  const preview = artifactPreviewFrame(page);
  await preview.getByText('Manage', { exact: true }).hover();
  await preview.getByRole('menuitem', { name: 'View records' }).click();
  const child = preview.frameLocator('#records');
  await expect(child.getByText('Selected row')).toBeVisible();
  // Hovering this item immediately hides the menu under the pointer.
  await preview.getByRole('menuitem', { name: 'Other' }).hover({ force: true });
  await child.getByText('Selected row').click();
  const composer = page.getByTestId('comment-popover');
  await composer.getByTestId('comment-popover-input').fill('Check row');
  await composer.getByTestId('comment-popover-save').click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Check row');
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await child.getByRole('button', { name: 'Details' }).click();
  await child.getByText('Record details').click();
  await composer.getByTestId('comment-popover-input').fill('Check dialog');
  const endpoint = `/api/projects/${taskId}/conversations/${conversationId}/comments`;
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === endpoint);
  await composer.getByTestId('comment-popover-save').click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Check dialog');
  // Older clients only saved the outer menu and a selector inside the dialog.
  const { comment } = await (await saved).json();
  const { position } = comment;
  expect(position.replay.child.steps.at(-1).action).toBe('click');
  const legacy = await page.request.post(endpoint, { data: { note: 'Old dialog', target: {
    ...comment, position: {
      ...position, anchorId: undefined, artifactAnchor: undefined, replay: { ...position.replay, child: undefined },
      contentPoint: { ...position.contentPoint, containerSelector: 'dialog' },
    },
  } } });
  expect(legacy.ok()).toBeTruthy();
  await page.reload();
  if (await comments.getAttribute('aria-pressed') !== 'true') await comments.click();
  await expect(preview.locator('#records')).toHaveCount(0);
  await page.getByTestId('comment-side-item').filter({ hasText: 'Check row' }).click();
  const replay = page.frameLocator('[data-testid="artifact-comment-replay-frame"]:not([aria-hidden="true"])');
  await expect(replay.frameLocator('#records').getByText('Selected row')).toBeVisible();
  await expect(replay.locator('button[data-comment-id]')).toHaveCount(1);
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Check row');
  const records = replay.frameLocator('#records');
  await page.getByTestId('comment-side-item').filter({ hasText: 'Old dialog' }).click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Old dialog');
  await expect(page.getByRole('status').filter({ hasText: /comment|location/i })).toHaveCount(0);
  await expect(records.getByText('Selected row')).toBeVisible();
  await expect(replay.locator('button[data-comment-id][aria-expanded="true"]')).toHaveCount(0);
  await page.getByTestId('comment-side-item').filter({ hasText: 'Check dialog' }).click();
  await expect(records.getByRole('dialog')).toBeVisible();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Check dialog');
  await expect(replay.locator('button[data-comment-id][aria-expanded="true"]')).toBeVisible();
  const oldId = (await legacy.json()).comment.id;
  await expect(replay.locator(`button[data-comment-id="${oldId}"]`)).toBeVisible();
});

test('[P1] comments follow the same viewer across iframe pages with identical targets', async ({ page }) => {
  const taskId = await createProjectViaApi(page, 'Iframe navigation');
  const conversationId = await latestConversationId(page, taskId);
  // A and B intentionally share every child landmark and selector.
  const samePage = '<main><h1>Page A</h1><h2>Same title</h2></main>';
  await seedProjectFile(page, taskId, 'A.html', samePage);
  await seedProjectFile(page, taskId, 'B.html', samePage);
  await seedProjectFile(page, taskId, 'C.html', `<!doctype html>
    <body style="margin:0"><main style="width:90%;margin:auto;min-height:100vh"><h1>Page C</h1></main></body>`);
  await seedHtmlArtifact(page, taskId, 'index.html', `<!doctype html><head><base href="./"></head><body>
    <nav><button data-src="A.html" aria-current="page">Page A</button><button data-src="C.html">Page C</button></nav>
    <button id="next">Next</button>
    <iframe id="viewer" title="Page A" src="A.html"></iframe>
    <script>
      document.getElementById('next').onclick = () => {
        viewer.src = 'B.html';
        document.getElementById('next').textContent = 'Opened B';
      };
      for (const button of document.querySelectorAll('nav button')) button.onclick = () => {
        document.querySelector('[aria-current]').removeAttribute('aria-current');
        button.setAttribute('aria-current', 'page');
        viewer.title = button.textContent;
        viewer.src = button.dataset.src;
      };
    </script></body>`);
  // Older free pins have no DOM selector. One was saved at the current
  // iframe size, the other in a wider viewport and can only be approximated.
  for (const [note, x, y, viewportWidth] of [['Right margin', 294, 65, 300], ['Legacy C', 450, 110, 500]] as const) {
    const pin = 'pin-' + randomUUID();
    const old = await page.request.post(`/api/projects/${taskId}/conversations/${conversationId}/comments`, {
      data: { note, target: {
        filePath: 'index.html', elementId: 'nested-frame:viewer|' + pin, selector: `nested-frame:viewer|[data-od-pin="${pin}"]`,
        label: 'pin', text: '', htmlHint: '', position: {
          x: x - 2, y: y + 28, width: 24, height: 24, mx: 12, my: 12,
          homePoint: { x, y, view: { hash: '', tabs: [], landmark: 'Page C' } },
          contentPoint: { x, y, documentPoint: { x, y }, viewportWidth, viewportHeight: 150, unverified: true },
        },
      } },
    });
    expect(old.ok()).toBeTruthy();
  }
  await page.goto(`/projects/${taskId}/conversations/${conversationId}/files/index.html`);
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  if (await comments.getAttribute('aria-pressed') !== 'true') await comments.click();
  const preview = artifactPreviewFrame(page);
  const child = preview.frameLocator('#viewer');
  await expect(child.locator('h1')).toHaveText('Page A');
  await preview.getByRole('button', { name: 'Next' }).click();
  await expect(preview.locator('#viewer')).toHaveAttribute('src', /B\.html$/);
  await expect(child.locator('html[data-od-comment-picker]')).toHaveCount(1);
  await child.locator('h2').click();
  const composer = page.getByTestId('comment-popover');
  await composer.getByTestId('comment-popover-input').fill('Review B');
  await composer.getByTestId('comment-popover-save').click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Review B');
  await page.reload();
  if (await comments.getAttribute('aria-pressed') !== 'true') await comments.click();
  await expect(child.locator('h1')).toHaveText('Page A');
  await expect(preview.locator('button[data-comment-id]')).toHaveCount(0);
  await page.getByTestId('comment-side-item').filter({ hasText: 'Review B' }).click();
  const replay = page.frameLocator('[data-testid="artifact-comment-replay-frame"]:not([aria-hidden="true"])');
  await expect(replay.locator('#viewer')).toHaveAttribute('src', /B\.html$/);
  await expect(replay.locator('#next')).toHaveText('Opened B');
  await expect(replay.locator('button[data-comment-id]')).toHaveCount(1);
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Review B');
  await page.getByTestId('comment-side-item').filter({ hasText: 'Right margin' }).click();
  await expect(replay.frameLocator('#viewer').locator('h1')).toHaveText('Page C');
  await expect(replay.locator('nav [aria-current]')).toHaveText('Page C');
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Right margin');
  const warning = page.getByRole('status').filter({ hasText: 'Couldn’t confirm the exact location.' });
  expect(await warning.isVisible()).toBe(false);
  await expect(replay.locator('button[data-comment-id]')).toHaveCount(2);
  await page.getByTestId('comment-side-item').filter({ hasText: 'Legacy C' }).click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Legacy C');
  await expect(warning).toBeVisible();
});

test('[P1] comments and manual edit reach nested HTML frames across src and srcdoc', async ({ page }, testInfo) => {
  const taskId = await createProjectViaApi(page, 'Nested HTML frames');
  const conversationId = await latestConversationId(page, taskId);
  await seedProjectFile(page, taskId, 'pages/detail.html', '<h2 id="title">Inner detail</h2>');
  await seedProjectFile(page, taskId, 'pages/shell.html', `<iframe id="panel" style="margin:12px;width:350px;height:210px"
    srcdoc="<h3>Middle panel</h3><iframe id='detail' src='detail.html'></iframe>"></iframe>`);
  await seedHtmlArtifact(page, taskId, 'index.html', `<!doctype html><html><body>
    <iframe id="shell" src="pages/shell.html" style="margin:35px;width:430px;height:300px"></iframe>
  </body></html>`);
  await page.goto(`/projects/${taskId}/conversations/${conversationId}/files/index.html`);
  const preview = artifactPreviewFrame(page);
  const panel = preview.frameLocator('#shell').frameLocator('#panel');
  const middle = panel.getByRole('heading', { name: 'Middle panel' });
  const detail = panel.frameLocator('#detail').getByRole('heading', { name: 'Inner detail' });
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  if (await comments.getAttribute('aria-pressed') !== 'true') await comments.click();
  const composer = page.getByTestId('comment-popover');
  await middle.click();
  await expect(composer).toContainText('h3');
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await detail.click({ position: { x: 21, y: 12 } });
  await expect(composer).toContainText('h2');
  await composer.getByTestId('comment-popover-input').fill('Deep anchor');
  await composer.getByTestId('comment-popover-save').click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Deep anchor');
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  const pin = preview.locator('button[data-comment-id]');
  await expect.poll(async () => {
    const box = await pin.boundingBox();
    const title = await detail.boundingBox();
    return box && title ? Math.hypot(box.x + box.width / 2 - title.x - 21, box.y + box.height / 2 - title.y - 12) : Infinity;
  }).toBeLessThan(2);
  await page.screenshot({ path: testInfo.outputPath('deep-comment.png') });
  await comments.click();
  await page.getByTestId('manual-edit-mode-toggle').click();
  for (const target of [middle, detail]) {
    await target.click();
    await expect(target).toHaveAttribute('data-od-edit-selected', 'true');
  }
  await expect(middle).not.toHaveAttribute('data-od-edit-selected', 'true');
  await page.screenshot({ path: testInfo.outputPath('deep-edit.png') });
  const size = inspectorSection(page, 'Parameters').locator('.cc-row').filter({ hasText: 'Font size' }).locator('input');
  await size.fill('31');
  await expect(detail).toHaveCSS('font-size', '31px');
  await expectFileSource(page, taskId, 'index.html', ['iframe#shell > iframe#panel > iframe#detail > body', 'font-size: 31px']);
  await page.reload();
  await expect(detail).toHaveCSS('font-size', '31px');
  await expect(middle).not.toHaveCSS('font-size', '31px');
});

test('[P1] artifact comments and original editing select an opaque srcdoc content frame', async ({ page }) => {
  const taskId = await createEmptyProject(page, 'Nested artifact editing');
  const file = 'nested-artifact.html';
  await seedHtmlArtifact(page, taskId, file, `<!doctype html><html><head><title>Attendance</title></head><body>
    <h1>Navigation</h1><script>
      const frame = document.createElement('iframe');
      frame.id = 'attendance_workbench';
      frame.style.cssText = 'display:block;margin:30px 0 0 140px;width:360px;height:190px;border:0';
      frame.srcdoc = '<main><h1>Attendance content</h1></main><div style="height:900px"></div>';
      document.body.append(frame);
    </script></body></html>`);
  await page.goto(`/projects/${taskId}/files/${file}`);
  const commentButton = page.getByTestId('chrome-comment-panel-toggle');
  await expect(commentButton).toBeVisible();
  await expect(page.getByTestId('page-pilot-mode-toggle')).toHaveCount(0);
  const preview = artifactPreviewFrame(page);
  const iframe = preview.locator('#attendance_workbench');
  const content = iframe.contentFrame();
  const heading = content.getByRole('heading', { name: 'Attendance content' });
  await commentButton.click();
  await expect(content.locator('html[data-od-comment-picker]')).toHaveCount(1);
  const frameBox = await iframe.boundingBox();
  if (!frameBox) throw new Error('Attendance preview iframe is missing');
  const frameScale = frameBox.height / 190;
  const point = { x: frameBox.x + 135 * frameScale, y: frameBox.y + 115 * frameScale };
  const composer = page.getByTestId('comment-popover');
  const closeComment = () => composer.getByRole('button', { name: 'Close', exact: true }).click();
  async function saveComment(note: string) {
    await composer.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(response =>
      response.request().method() === 'POST'
      && new URL(response.url()).pathname.startsWith(`/api/projects/${taskId}/conversations/`)
      && new URL(response.url()).pathname.endsWith('/comments'));
    await composer.getByTestId('comment-popover-save').click();
    const response = await saved;
    expect(response.ok()).toBeTruthy();
    await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText(note);
    await closeComment();
    return (await response.json()).comment;
  }
  await page.mouse.click(point.x, point.y);
  const note = 'Attendance point';
  const comment = await saveComment(note);
  expect(comment.elementId).toMatch(/^nested-frame:attendance_workbench@[a-f0-9]{16}\|pin-/);
  expect(comment.position.replay).toMatchObject({ target: { tag: 'iframe' }, steps: [], child: { kind: 'point' } });
  const pinSelector = `button[data-comment-id="${comment.id}"]`;
  const outerPin = preview.locator(pinSelector);
  const innerPin = content.locator(pinSelector);
  await expect.poll(async () => {
    const box = await outerPin.boundingBox();
    if (!box) return Number.POSITIVE_INFINITY;
    return Math.round(Math.hypot(box.x + box.width / 2 - point.x, box.y + box.height / 2 - point.y));
  }, { message: 'Saved pin stays at the point clicked inside the offset iframe' }).toBeLessThan(2);
  await expect(innerPin).toHaveCount(0);
  const mountedHit = () => artifactPreview(page).evaluate((node, { pin, requestId }) => new Promise<string>(resolve => {
    const frame = node as HTMLIFrameElement;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.data?.type !== 'od:comment-focus-result'
        || event.data.requestId !== requestId) return;
      window.removeEventListener('message', receive);
      resolve(event.data.locationKind);
    };
    window.addEventListener('message', receive);
    frame.contentWindow!.postMessage({ ...pin, type: 'od:comment-focus', commentId: pin.id, requestId, mountedOnly: true }, '*');
  }), { pin: comment, requestId: randomUUID() });
  expect(await mountedHit()).toBe('exact');
  await iframe.evaluate(node => {
    const overlay = document.createElement('div');
    overlay.id = 'preview-test-cover';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:1000';
    node.after(overlay);
  });
  expect(await mountedHit()).toBe('text');
  await preview.locator('#preview-test-cover').evaluate(node => node.remove());
  const childDocument = content.locator('html');
  await childDocument.evaluate(() => window.scrollTo(0, 113));
  await expect.poll(async () => {
    const box = await outerPin.boundingBox();
    return box ? Math.abs(box.y + box.height / 2 - point.y + 113 * frameScale) : Number.POSITIVE_INFINITY;
  }).toBeLessThan(2);
  const edgePin = await outerPin.boundingBox();
  if (!edgePin) throw new Error('Comment marker near the iframe edge is missing');
  const upperHalf = { x: edgePin.x + edgePin.width / 2, y: edgePin.y + edgePin.height * 0.25 };
  expect(upperHalf.y).toBeLessThan(frameBox.y);
  await page.mouse.click(upperHalf.x, upperHalf.y);
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText(note);
  await closeComment();
  await iframe.evaluate(node => { node.style.display = 'none'; });
  await expect(outerPin).toBeHidden();
  await iframe.evaluate(node => { node.style.display = 'block'; });
  await expect(outerPin).toBeVisible();
  await childDocument.evaluate(() => window.scrollTo(0, 400));
  await expect.poll(() => childDocument.evaluate(() => window.scrollY)).toBe(400);
  await page.getByTestId('comment-side-item').filter({ hasText: note }).click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText(note);
  await expect.poll(() => childDocument.evaluate(() => window.scrollY)).toBeLessThan(115);
  await closeComment();

  await heading.click();
  await expect(composer).toContainText('h1');
  const headingNote = 'Attendance heading';
  const headingComment = await saveComment(headingNote);
  expect(headingComment.elementId).toMatch(/^nested-frame:attendance_workbench@[a-f0-9]{16}\|dom:/);
  expect(headingComment.elementId.split('|')[0]).toBe(comment.elementId.split('|')[0]);
  const headingPin = preview.locator(`button[data-comment-id="${headingComment.id}"]`);
  await headingPin.click();
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText(headingNote);
  await closeComment();
  await commentButton.click();

  await page.getByTestId('manual-edit-mode-toggle').click();
  await heading.click();
  await expect(heading).toHaveAttribute('data-od-edit-selected', 'true');
  const size = inspectorSection(page, 'Parameters').locator('.cc-row').filter({ hasText: 'Font size' }).locator('input');
  await size.fill('24');
  await expect(heading).toHaveCSS('font-size', '24px');
  await expectFileSource(page, taskId, file, ['od-manual-edit-nested-apply', 'iframe#attendance_workbench > body', 'font-size: 24px']);
  await page.reload();
  await expect(heading).toHaveCSS('font-size', '24px');
  await commentButton.click();
  await expect(outerPin).toBeVisible();
  await expect(headingPin).toBeVisible();
  await iframe.evaluate(node => {
    (node as HTMLIFrameElement).srcdoc = '<main><h1>Attendance content</h1></main><div style="height:900px"></div><p>Another page</p>';
  });
  await expect(content.getByText('Another page')).toBeVisible();
  await expect(headingPin).toBeHidden();
  await expect(outerPin).toBeHidden();
});

async function swipePreview(page: Page, area: Locator) {
  const box = (await area.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(72, 0);
  await expect.poll(() => area.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  await page.mouse.wheel(-72, 0);
  await expect.poll(() => area.evaluate(el => el.scrollLeft)).toBe(0);
}

async function dragPreviewScrollbar(page: Page, clip: Locator) {
  const bar = await clip.evaluate((el: HTMLDivElement) => {
    const rect = el.getBoundingClientRect();
    const height = el.offsetHeight - el.clientHeight;
    // Stay on the thumb even when zooming the fixed page to 150%.
    return { height, x: rect.left + el.clientWidth * 0.1, y: rect.bottom - height / 2 };
  });
  expect(bar.height).toBeGreaterThan(0);
  await page.mouse.move(bar.x, bar.y);
  await page.mouse.down();
  try {
    await page.mouse.move(bar.x + 35, bar.y, { steps: 8 });
  } finally {
    await page.mouse.up();
  }
  await expect.poll(() => clip.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
  return clip.evaluate(el => el.scrollLeft);
}

test('[P1] opening comments keeps desktop auto-fit scale and fills the canvas height', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const projectId = await createProjectViaApi(page, 'Comment auto fit');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'dashboard.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><body style="margin:0;overflow:hidden">
    <main style="min-width:1800px;height:100vh;display:grid;grid-template-rows:80px 1fr 80px;font:32px system-ui">
      <header>Dashboard</header>
      <section style="overflow:auto;background:#eef2f8"><div style="height:300vh">Revenue</div></section>
      <footer style="background:#adc8f6">End of dashboard</footer>
    </main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const preview = artifactPreview(page);
  const clip = page.locator('.comment-frame-clip');
  const width = () => preview.evaluate(el => el.clientWidth);
  await expect.poll(width).toBeGreaterThanOrEqual(1799);
  const original = await width();
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  await comments.click();
  await expect(comments).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => clip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(300);
  await expect.poll(async () => Math.abs((await preview.boundingBox())!.height - await clip.evaluate(el => el.clientHeight))).toBeLessThan(2);
  await expect.poll(async () => Math.abs((await preview.boundingBox())!.width - (await page.getByTestId('comment-preview-layout').boundingBox())!.width)).toBeLessThan(2);
  const nativeStyle = (area: Locator) => area.evaluate(el => {
    const css = getComputedStyle(el);
    return [css.scrollbarWidth, css.scrollbarColor];
  });
  const sidebarStyle = await nativeStyle(page.locator('.studio-comment-list').first());
  expect(await nativeStyle(clip)).toEqual(sidebarStyle);
  await dragPreviewScrollbar(page, clip);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const zoom = page.getByRole('textbox', { name: 'Zoom', exact: true });
  await zoom.fill('50');
  await zoom.press('Enter');
  await expect(zoom).toHaveValue('50%');
  await page.keyboard.press('Escape');
  async function expectFullHeight(area: Locator) {
    await expect.poll(async () => Math.abs((await preview.boundingBox())!.height
      - await area.evaluate(el => el.clientHeight))).toBeLessThan(2);
    await expect.poll(() => artifactPreviewFrame(page).locator('footer').evaluate(el =>
      Math.abs(el.getBoundingClientRect().bottom - window.innerHeight))).toBeLessThan(2);
    expect(await nativeStyle(area)).toEqual(sidebarStyle);
    expect(await area.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
    await area.evaluate(el => el.scrollLeft = 0);
    await swipePreview(page, area);
    await dragPreviewScrollbar(page, area);
    await page.mouse.move(20, 20);
    await area.evaluate(el => el.scrollLeft = 0);
  }
  await expectFullHeight(clip);
  await page.screenshot({ path: testInfo.outputPath('comment-fixed-width.png') });
  const edit = page.getByTestId('manual-edit-mode-toggle');
  await edit.click();
  await expect(artifactPreviewFrame(page).locator('html[data-od-edit-mode]')).toHaveCount(1);
  await expectFullHeight(page.locator('.manual-edit-canvas > div').first());
  await page.screenshot({ path: testInfo.outputPath('edit-fixed-width.png') });
  await comments.click();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await zoom.fill('100');
  await zoom.press('Enter');
  await expect(zoom).toHaveValue('100%');
  await page.keyboard.press('Escape');
  await expectFullHeight(clip);
  await comments.click();
  await expect.poll(() => clip.evaluate(el => el.scrollLeft)).toBe(0);
  await expect.poll(width).toBeLessThan(original);
});

test('[P1] a page that only overflows with a dock keeps horizontal scrolling after reopening', async ({ page }) => {
  await routeMockAgents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const projectId = await createProjectViaApi(page, 'Dock overflow');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'fixed.html';
  await seedHtmlArtifact(page, projectId, file, '<!doctype html><html style="overflow:hidden"><body style="margin:0"><main style="min-width:820px;height:100vh">Summary</main></body></html>');
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  const preview = artifactPreview(page);
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  const edit = page.getByTestId('manual-edit-mode-toggle');
  for (const toggle of [comments, edit, comments]) {
    await expect.poll(() => preview.evaluate(el => el.clientWidth)).toBeGreaterThan(820);
    await toggle.click();
    const area = toggle === comments ? page.locator('.comment-frame-clip') : page.locator('.manual-edit-canvas > div').first();
    await expect.poll(() => area.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(90);
    await swipePreview(page, area);
    await dragPreviewScrollbar(page, area);
    await toggle.click();
  }
});

test('[P1] fixed desktop edit scrolls horizontally and saved comment pins follow horizontal panning', async ({ page }) => {
  await routeMockAgents(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const projectId = await createProjectViaApi(page, 'Wide preview');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'wide.html';
  await seedHtmlArtifact(page, projectId, file, '<!doctype html><html style="overflow:hidden"><body style="margin:0;width:1800px"><div id="row" style="width:420px;overflow-x:auto"><div style="width:900px"><h1 id="hero" style="margin:60px 0 0 180px;width:180px">Revenue</h1></div></div></body></html>');
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const frame = artifactPreviewFrame(page);
  const target = frame.locator('#hero');
  await expect(target).toBeVisible();
  await page.getByRole('button', { name: 'More', exact: true }).click();
  const zoom = page.getByRole('textbox', { name: 'Zoom', exact: true });
  await zoom.fill('150');
  await zoom.press('Enter');
  await expect(zoom).toHaveValue('150%');
  await page.keyboard.press('Escape');
  const edit = page.getByTestId('manual-edit-mode-toggle');
  await edit.click();
  const root = frame.locator('html[data-od-edit-mode]');
  await expect(root).toHaveCSS('overflow-x', 'auto');
  const editClip = page.locator('.manual-edit-canvas > div').first();
  await expect.poll(() => editClip.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(120);
  await swipePreview(page, editClip);
  await editClip.evaluate(el => el.scrollLeft = 120);
  await expect.poll(() => editClip.evaluate(el => el.scrollLeft)).toBe(120);
  const dock = page.locator('.comment-side-dock');
  const dockNode = await dock.elementHandle();
  const dimensions = () => artifactPreview(page).evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  });
  const editBounds = await dimensions();
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  await comments.click();
  await expect(comments).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => target.evaluate(el => el.ownerDocument.documentElement.scrollLeft)).toBe(0);
  // Chromium reports iframe-local element boxes without the parent CSS zoom.
  const clip = page.locator('.comment-frame-clip');
  await expect.poll(() => clip.evaluate(el => el.scrollLeft)).toBe(120);
  expect(await dimensions()).toEqual(editBounds);
  expect(await dockNode!.evaluate(el => el.isConnected)).toBe(true);
  await clip.evaluate(el => el.scrollLeft = 0);
  const frameBox = await artifactPreview(page).boundingBox();
  const hero = await target.evaluate(el => el.getBoundingClientRect().toJSON());
  await page.keyboard.down('Alt');
  try {
    await page.mouse.click(frameBox!.x + (hero.x + 40) * 1.5, frameBox!.y + (hero.y + 16) * 1.5);
  } finally {
    await page.keyboard.up('Alt');
  }
  await page.getByTestId('comment-popover-input').fill('Review revenue');
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/comments'));
  await page.getByTestId('comment-popover-save').click();
  expect((await saved).ok()).toBeTruthy();
  await page.getByTestId('comment-popover').getByRole('button', { name: 'Close', exact: true }).click();
  const pin = frame.locator('od-comment-pins button.pin');
  await expect(pin).toBeVisible();
  const left = async (locator: Locator) => (await artifactPreview(page).boundingBox())!.x
    + await locator.evaluate(el => el.getBoundingClientRect().left) * 1.5;
  const pinX = await left(pin);
  const targetX = await left(target);
  const box = (await clip.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(72, 0);
  await expect.poll(async () => Math.abs(await left(pin) - pinX + 72)).toBeLessThan(1);
  await page.mouse.wheel(-72, 0);
  await expect.poll(async () => Math.abs(await left(pin) - pinX)).toBeLessThan(1);
  const pan = await dragPreviewScrollbar(page, clip);
  await expect.poll(async () => Math.abs(await left(target) - targetX + pan)).toBeLessThan(1);
  await expect.poll(async () => Math.abs(await left(pin) - pinX + pan)).toBeLessThan(1);
  await frame.locator('#row').evaluate(el => el.scrollLeft = 60);
  await expect.poll(async () => Math.abs(await left(target) - targetX + pan + 90)).toBeLessThan(1);
  await expect.poll(async () => Math.abs(await left(pin) - pinX + pan + 90)).toBeLessThan(1);
  await clip.evaluate(el => el.scrollTop = 42);
  await expect.poll(() => clip.evaluate(el => el.scrollTop)).toBe(42);
  const pannedBounds = await dimensions();
  const pinTop = () => pin.evaluate(el => el.getBoundingClientRect().top);
  const beforeSwitch = await pinTop();
  await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(dimensions).toEqual(pannedBounds);
  await comments.click();
  await expect(comments).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(dimensions).toEqual(pannedBounds);
  expect(await dockNode!.evaluate(el => el.isConnected)).toBe(true);
  await expect.poll(pinTop).toBe(beforeSwitch);
  await expect.poll(async () => Math.abs(await left(pin) - pinX + pan + 90)).toBeLessThan(1);
});

async function selectEditMain(page: Page) {
  const frame = artifactPreviewFrame(page);
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  await frame.locator('main').dispatchEvent('click');
}

async function expectCanvasFit(page: Page) {
  const canvas = page.locator('.manual-edit-canvas');
  await expect.poll(async () => {
    const bounds = await canvas.boundingBox();
    const frame = await artifactPreview(page).boundingBox();
    if (!bounds || !frame) return Infinity;
    return Math.max(Math.abs(frame.x - bounds.x), Math.abs(frame.y - bounds.y),
      Math.abs(frame.width - bounds.width), Math.abs(frame.height - bounds.height));
  }).toBeLessThanOrEqual(1);
  expect(await canvas.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
}

test('[P1] Alt opens native surfaces and inspector edits survive a reload', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Edit native surfaces');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'settings.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html lang="zh"><head><meta charset="utf-8">
    <style>
      body{margin:40px;background:#f1f5fb;font:16px system-ui;color:#192d49}
      button{display:block;min-width:200px;background:white;color:#192d49;font:inherit;padding:14px 22px;border:1px solid #c6d4e6;border-radius:8px;margin:12px 0}
      dialog,#cities{border:0;border-radius:14px;padding:24px;background:white;box-shadow:0 10px 36px #153d6526;width:260px}
      dialog::backdrop{background:#20365355}#save{background:#285bc4;color:white}
    </style></head><body><main><h2>项目设置</h2>
    <button id="open" onclick="document.querySelector('dialog').showModal()">打开弹窗</button>
    <button id="toggle" popovertarget="cities">选择城市 ▾</button>
    <div role="listbox" id="cities" popover>
      <button id="option" role="option" onpointerdown="this.dataset.fired='yes'" onclick="this.parentElement.hidePopover()">上海</button>
      <button role="option">杭州</button>
    </div>
    <dialog><h2>编辑项目</h2><button id="save" onclick="this.dataset.fired='yes';this.closest('dialog').close()">保存修改</button></dialog>
  </main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  const frame = artifactPreviewFrame(page);
  const scenarios = [
    { trigger: '#open', surface: 'dialog', id: 'save', size: '24' },
    { trigger: '#toggle', surface: '#cities', id: 'option', size: '21' },
  ];
  for (const editing of [true, false]) {
    if (!editing) await page.reload();
    await openDesignFile(page, file);
    await page.addStyleTag({ content: 'nextjs-portal { display:none; }' });
    const edit = page.getByTestId('manual-edit-mode-toggle');
    await expect(frame.locator('#open')).toBeVisible();
    if (editing) {
      await edit.click();
      await expect(frame.locator('html')).toHaveAttribute('data-od-edit-mode', '');
    }
    for (const { trigger, surface, id, size } of scenarios) {
      const popup = frame.locator(surface);
      const item = frame.locator('#' + id);
      if (editing) {
        await frame.locator(trigger).click();
        await expect(frame.locator(trigger)).toHaveAttribute('data-od-edit-selected', 'true');
        await expect(popup).toBeHidden();
      }
      await frame.locator(trigger).click({ modifiers: editing ? ['Alt'] : [] });
      await expect(popup).toBeVisible();
      if (editing) {
        await item.click();
        await expect(item).toHaveAttribute('data-od-edit-selected', 'true');
        await expect(item).not.toHaveAttribute('data-fired', 'yes');
        await expect(popup.locator('[data-od-edit-guides-layer]:popover-open .od-edit-guide-box-selected')).toBeVisible();
        const field = inspectorRow(page, 'Font size').locator('input').first();
        await expect(field).toHaveValue('16');
        await field.fill(size);
        await field.press('Enter');
        await expectFileSource(page, projectId, file, ['font-size: ' + size + 'px']);
      }
      await expect(item).toBeVisible();
      await expect(item).toHaveCSS('font-size', size + 'px');
      await page.screenshot({ path: testInfo.outputPath(id + (editing ? '-edited' : '-reloaded') + '.png') });
      await item.click({ modifiers: editing ? ['Alt'] : [] });
      await expect(popup).toBeHidden();
      await expect(item).toHaveAttribute('data-fired', 'yes');
    }
    if (editing) await edit.click();
  }
  await expectFileSourceExcludes(page, projectId, file, ['data-od-edit-guides-layer', 'data-od-edit-selected', 'data-od-edit-interacting']);
});

test('[P1] manual edit adapts to window resizing and full view without resetting the page', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  await page.setViewportSize({ width: 1280, height: 780 });
  const projectId = await createProjectViaApi(page, 'Responsive edit canvas');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'responsive.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head><style>
    body{margin:0;font:16px system-ui;color:#203350;background:#f0f4fa}
    main{box-sizing:border-box;padding:24px;min-height:100vh}
    .responsive-pair{display:flex;gap:16px}
    section{flex:1;background:white;border-radius:12px;padding:20px}
    strong{display:block;font-size:28px}
    @media(max-width:700px){.responsive-pair{flex-direction:column}}
    </style></head><body><main data-od-label="Dashboard"><h1>Weekly overview</h1>
    <div class="responsive-pair"><section>Visits<strong>12,480</strong></section>
    <section>Signups<strong>520</strong></section></div></main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const frame = artifactPreviewFrame(page);
  const pair = frame.locator('.responsive-pair');
  await expect(pair).toHaveCSS('flex-direction', 'row');
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  await expect(page.locator('.manual-edit-modal')).toContainText('PAGE');
  const responsiveBounds = await artifactPreview(page).boundingBox();
  await page.getByTestId('chrome-comment-panel-toggle').click();
  await expect(page.locator('.comment-side-panel')).toBeVisible();
  await expect.poll(() => artifactPreview(page).boundingBox()).toEqual(responsiveBounds);
  await expect(pair).toHaveCSS('flex-direction', 'column');
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  await expect.poll(() => artifactPreview(page).boundingBox()).toEqual(responsiveBounds);
  await frame.locator('main').click({ position: { x: 16, y: 16 } });
  const selected = frame.locator('main[data-od-edit-selected]');
  await expect(selected).toBeVisible();
  await selected.evaluate(el => { el.dataset.sessionMarker = 'same-page'; });
  async function expectInspectorSize() {
    const inspector = page.locator('.manual-edit-right');
    for (const [label, key] of [['Width', 'width'], ['Height', 'height']] as const) {
      const field = inspector.getByLabel(label, { exact: true });
      await expect.poll(async () => {
        const measured = await selected.evaluate((el, prop) => parseFloat(getComputedStyle(el)[prop]), key);
        return Math.abs(Number(await field.inputValue()) - measured);
      }).toBeLessThan(1);
    }
  }
  await expectCanvasFit(page);
  await expect(pair).toHaveCSS('flex-direction', 'column');
  await page.getByTestId('design-files-full-view-toggle').click();
  await expect(pair).toHaveCSS('flex-direction', 'row');
  await expectCanvasFit(page);
  await page.setViewportSize({ width: 1680, height: 920 });
  await expectCanvasFit(page);
  await expectInspectorSize();
  await page.screenshot({ path: testInfo.outputPath('edit-full-view.png') });
  await page.getByTestId('workspace-focus-toggle').click();
  await page.setViewportSize({ width: 1080, height: 690 });
  await expect(pair).toHaveCSS('flex-direction', 'column');
  await expectCanvasFit(page);
  await expect(selected).toHaveAttribute('data-session-marker', 'same-page');
  await expect(pair).toHaveCSS('font-size', '16px');
  await expectInspectorSize();
  await page.screenshot({ path: testInfo.outputPath('edit-resized.png') });
});

test('[P1] manual edit reorders flow children and moves them between containers without offsets', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Reorder layout');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'layout.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head><style>
    body{font:16px system-ui;padding:16px}main{display:flex;gap:12px}
    section{display:flex;flex-direction:column;gap:10px;width:160px;padding:16px;background:#f1f4f9}
    p{border-radius:6px;background:white;margin:0;padding:12px}
    </style></head><body><main><section id="left"><p id="one">One</p><p id="two">Two</p></section><section id="right"><p id="three">Three</p></section></main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await openDesignFile(page, file);
  const frame = artifactPreviewFrame(page);
  await expect(frame.locator('#one')).toBeVisible();
  await page.getByTestId('manual-edit-mode-toggle').click();
  await selectEditMain(page);
  await expect(frame.locator('main[data-od-edit-selected]')).toBeVisible();
  await page.getByRole('button', { name: 'Nearby layers' }).click();
  await page.getByRole('dialog', { name: 'Nearby layers' }).getByText('One', { exact: true }).click();
  const one = frame.locator('#one');
  await expect(one).toHaveAttribute('data-od-edit-selected', 'true');
  await one.hover({ position: { x: 2, y: 20 } });
  await expect(one).toHaveCSS('cursor', 'grab');
  await one.hover();
  await expect(one).toHaveCSS('cursor', 'pointer');
  async function moveTo(target: string, fraction: number) {
    const source = (await frame.locator('#one').boundingBox())!;
    const dest = (await frame.locator(target).boundingBox())!;
    await page.mouse.move(source.x + 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(dest.x + 60, dest.y + dest.height * fraction, { steps: 8 });
    await expect(frame.locator('.od-edit-drop-line')).toBeVisible();
    await expect(one).toHaveCSS('cursor', 'grabbing');
    if (target === '#three') await page.screenshot({ path: testInfo.outputPath('layout-insertion.png') });
    await page.mouse.up();
  }
  await moveTo('#two', 0.8);
  await expect(frame.locator('#left p')).toHaveText(['Two', 'One']);
  await expect(frame.locator('#one')).toHaveAttribute('data-od-edit-selected', 'true');
  await moveTo('#three', 0.2);
  await expect(frame.locator('#right p')).toHaveText(['One', 'Three']);
  await expectFileSource(page, projectId, file, ['<section id="right"><p id="one">One</p><p id="three">']);
  await expectFileSourceExcludes(page, projectId, file, ['translate(', 'position: absolute', 'inline-block', 'data-od-source-path']);
  const panel = page.locator('.manual-edit-right');
  await panel.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(frame.locator('#left p')).toHaveText(['Two', 'One']);
  await panel.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(frame.locator('#right p')).toHaveText(['One', 'Three']);
  await expect(frame.locator('#one')).toHaveAttribute('data-od-edit-selected', 'true');
});

test('[P1] manual edit retains a large nested app and tracks keyed rows through rerenders', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Nested list');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'list.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head></head><body>
    <!--${'x'.repeat(2 * 1024 * 1024)}-->
    <script>
      const frame = document.createElement('iframe');
      frame.id = 'results';
      frame.style.cssText = 'width:420px;height:320px';
      frame.srcdoc = '<!doctype html><html><head><style>button{background:#ffffff;padding:12px}</style></head>'
        + '<body><input><main><div data-row-key="a"><button>First</button></div>'
        + '<div data-row-key="b"><button>Second</button></div></main><footer style="height:900px"></footer></body></html>';
      document.body.append(frame);
    </script></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display:none; }' });
  const outer = artifactPreviewFrame(page);
  const child = outer.frameLocator('#results');
  const filter = child.locator('input');
  const a = child.locator('[data-row-key="a"] button');
  const b = child.locator('[data-row-key="b"] button');
  const toggle = page.getByTestId('manual-edit-mode-toggle');
  await filter.fill('pending filter');
  await child.locator('main').evaluate(() => window.scrollTo(0, 20));
  await outer.locator('body').evaluate(el => { el.dataset.session = 'retained'; });
  await toggle.click();
  await expect(child.locator('html[data-od-edit-mode]')).toHaveCount(1);
  await expect(filter).toHaveValue('pending filter');
  expect(await filter.evaluate(() => window.scrollY)).toBe(20);
  await b.click();
  await expect(b).toHaveAttribute('data-od-edit-selected', 'true');
  const reorder = () => child.locator('main').evaluate(el => {
    el.replaceChildren(...Array.from(el.children).reverse().map(row => row.cloneNode(true)));
    el.querySelectorAll('[data-od-edit-selected]').forEach(node => node.removeAttribute('data-od-edit-selected'));
  });
  await reorder();
  await expect(b).toHaveAttribute('data-od-edit-selected', 'true');
  await inspectorRow(page, 'Background').locator('input').first().fill('#441122');
  await expectFileSource(page, projectId, file, ['iframe#results > body div[data-row-key="b"]', 'background-color: rgb(68, 17, 34)']);
  await toggle.click();
  await expect(child.locator('html[data-od-edit-mode]')).toHaveCount(0);
  await expect(outer.locator('body')).toHaveAttribute('data-session', 'retained');
  await expect(filter).toHaveValue('pending filter');
  await expect(b).toHaveCSS('background-color', 'rgb(68, 17, 34)');
  await expect(a).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.reload();
  await expect(b).toHaveCSS('background-color', 'rgb(68, 17, 34)');
  await reorder();
  await expect(b).toHaveCSS('background-color', 'rgb(68, 17, 34)');
  await toggle.click();
  await b.click();
  await expect(b).toHaveAttribute('data-od-edit-selected', 'true');
  await a.evaluate(el => { el.parentElement!.dataset.rowKey = 'b'; });
  await expect(child.locator('[data-od-edit-selected]')).toHaveCount(0);
  await expect(b.first()).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(b.last()).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await b.last().evaluate(el => { el.parentElement!.dataset.rowKey = 'a'; });
  await expect(b).toHaveCSS('background-color', 'rgb(68, 17, 34)');
  await expect(a).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('[P1] manual edit keeps one selection and independent states across nested frames', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Nested state editing');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'frames.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head><style>
    iframe{display:block;width:380px;height:126px;border:none}button{margin:24px;padding:12px}
    button:hover{color:purple}</style></head><body><button>Navigation</button><script>
    for (const id of ['reports','summary']) {
      const frame = document.createElement('iframe');
      frame.id = id;
      frame.srcdoc = '<!doctype html><html><head><style>:root{--base:#224488;--hot:#1367cc}'
        + '.action{margin:24px;padding:12px 30px;color:white;background:var(--base)}'
        + '.action:hover:not(:disabled){background:var(--hot)}.action:active{background:#aa3366}'
        + '</style></head><body><main><button class="action">Search</button></main></body></html>';
      document.body.append(frame);
    }
    </script></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const outer = artifactPreviewFrame(page);
  const reports = outer.frameLocator('#reports');
  const summary = outer.frameLocator('#summary');
  const nav = outer.getByRole('button', { name: 'Navigation' });
  const search = reports.getByRole('button', { name: 'Search' });
  const other = summary.getByRole('button', { name: 'Search' });
  const state = page.getByRole('combobox', { name: 'Element state' });
  const selected = async (active: typeof outer) => {
    for (const frame of [outer, reports, summary]) {
      await expect(frame.locator('[data-od-edit-selected]')).toHaveCount(frame === active ? 1 : 0);
      await expect(frame.locator('.od-edit-guide-box-selected')).toHaveCount(frame === active ? 1 : 0);
    }
  };
  await page.getByTestId('manual-edit-mode-toggle').click();
  await nav.click();
  await selected(outer);
  await search.click();
  await selected(reports);
  await expect(state.locator('option')).toHaveText(['Normal', 'Hover', 'Active']);
  const input = inspectorRow(page, 'Background').locator('input').first();
  await expect(input).toHaveValue('var(--base)');
  await state.selectOption('hover');
  await expect(input).toHaveValue('var(--hot)');
  await page.screenshot({ path: testInfo.outputPath('nested-state.png') });
  await input.fill('#00aa66');
  await expect(search).toHaveCSS('background-color', 'rgb(0, 170, 102)');
  await expectFileSource(page, projectId, file, ['#00aa66', 'runtime:iframe#reports > body']);
  await state.selectOption('normal');
  await expect(input).toHaveValue('var(--base)');
  await input.fill('#441122');
  await expectFileSource(page, projectId, file, ['#441122', '#00aa66']);
  await outer.locator('#reports').evaluate(el => { el.style.display = 'none'; });
  await expect(reports.locator('[data-od-edit-selected]')).toHaveCount(0);
  await outer.locator('#reports').evaluate(el => { el.style.removeProperty('display'); });
  await expect(reports.locator('.od-edit-guide-box-selected')).toHaveCount(0);
  await other.click();
  await selected(summary);
  await state.selectOption('hover');
  await expect(other).toHaveCSS('background-color', 'rgb(19, 103, 204)');
  await nav.click();
  await selected(outer);
  await expect(state.locator('option')).toHaveText(['Normal', 'Hover']);
  await page.reload();
  await expect(search).toHaveCSS('background-color', 'rgb(68, 17, 34)');
  await search.hover();
  await expect(search).toHaveCSS('background-color', 'rgb(0, 170, 102)');
  await other.hover();
  await expect(other).toHaveCSS('background-color', 'rgb(19, 103, 204)');
});

test('[P1] manual edit previews and saves independent button states', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Interaction styles');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'states.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head><style>
    :root{--brand:#3555cc;--highlight:#ad2876}
    main{padding:32px;display:flex;gap:12px}
    .action{border:0;border-radius:8px;color:white;padding:12px;background:var(--brand);transition:background .2s}
    .action:hover:not(:disabled){background:var(--highlight)}.action:active{background:#123456}
    </style></head><body><main><button class="action">Send</button><button class="action">Next</button></main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const frame = artifactPreviewFrame(page);
  const send = frame.getByRole('button', { name: 'Send' });
  const next = frame.getByRole('button', { name: 'Next' });
  const state = page.getByRole('combobox', { name: 'Element state' });
  await page.getByTestId('manual-edit-mode-toggle').click();
  await selectEditMain(page);
  await expect(frame.locator('main[data-od-edit-selected]')).toBeVisible();
  await expect(state).toHaveCount(0);
  await send.click();
  await expect(state).toHaveValue('normal');
  await expect(state.locator('option')).toHaveText(['Normal', 'Hover', 'Active']);
  const input = inspectorRow(page, 'Background').locator('input').first();
  await expect(input).toHaveValue('var(--brand)');
  await state.selectOption('active');
  await expect(send).toHaveCSS('background-color', 'rgb(18, 52, 86)');
  await state.selectOption('hover');
  await expect(input).toHaveValue('var(--highlight)');
  await expect(send).toHaveCSS('background-color', 'rgb(173, 40, 118)');
  await expect(next).toHaveCSS('background-color', 'rgb(53, 85, 204)');
  await page.screenshot({ path: testInfo.outputPath('hover-state.png') });
  await input.fill('#00aa66');
  await expect(send).toHaveCSS('background-color', 'rgb(0, 170, 102)');
  await state.selectOption('normal');
  await expect(input).toHaveValue('var(--brand)');
  await input.fill('#441122');
  await expect(send).toHaveCSS('background-color', 'rgb(68, 17, 34)');
  await expectFileSource(page, projectId, file, ['#00aa66', '#441122', 'data-od-state-key']);
  await expectFileSourceExcludes(page, projectId, file, ['data-od-edit-state', 'data-od-edit-selected']);
  await state.selectOption('hover');
  await expect(input).toHaveValue('#00aa66');
  const panel = page.locator('.manual-edit-right');
  await panel.getByRole('button', { name: 'Undo', exact: true }).click();
  await expectFileSourceExcludes(page, projectId, file, ['#441122']);
  await expectFileSource(page, projectId, file, ['#00aa66']);
  await panel.getByRole('button', { name: 'Redo', exact: true }).click();
  await expectFileSource(page, projectId, file, ['#441122', '#00aa66']);
  await page.reload();
  await expect(send).toHaveCSS('background-color', 'rgb(68, 17, 34)');
  await send.hover();
  await expect(send).toHaveCSS('background-color', 'rgb(0, 170, 102)');
  await next.hover();
  await expect(next).toHaveCSS('background-color', 'rgb(173, 40, 118)');
});

test('[P1] manual edit writes a page variable back to its materialized stylesheet and compacts RGB', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Page variables');
  const conversationId = await latestConversationId(page, projectId);
  const raw = 'rgb(93.137254902%, 38.7843137255%, 41.5294117647%)';
  const name = 'runtime/palette.css';
  const content = ':root{--tone:red}:root{--tone:' + raw + ';--brand:#f78020}';
  const created = await page.request.post(`/api/projects/${projectId}/files`, { data: { name, content } });
  expect(created.ok()).toBeTruthy();
  const file = 'index.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head>
    <link rel="stylesheet" href="/runtime/palette.css">
    <style>main { color: var(--tone); background-color: var(--brand) }</style>
    </head><body><main>Preview</main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const main = artifactPreviewFrame(page).locator('main');
  await expect(main).toHaveCSS('background-color', 'rgb(247, 128, 32)');
  await page.getByTestId('manual-edit-mode-toggle').click();
  await selectEditMain(page);
  await page.locator('[data-variable-field="color"]').click();
  const tone = page.getByRole('dialog', { name: 'Bind variable' }).getByRole('button').filter({ hasText: '--tone' });
  await expect(tone).toContainText('#EE636A');
  await page.getByRole('button', { name: 'Configure variables' }).click();
  const panel = page.locator('.manual-edit-right');
  const table = panel.getByRole('combobox', { name: 'Variable table' });
  await expect(table).toHaveValue('runtime/palette.css · :root');
  await table.selectOption({ label: 'Page variables' });
  await panel.getByRole('button', { name: '--tone', exact: true }).click();
  const active = panel.locator('[data-active=true]');
  await expect(active).toContainText('runtime/palette.css · :root');
  await expect(active.getByRole('textbox')).toHaveValue('#EE636A');
  await expect(active.getByRole('button', { name: 'Save' })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('page-variable.png') });
  await active.getByRole('textbox').fill('#FF5500');
  await active.getByRole('button', { name: 'Save' }).click();
  await expectFileSource(page, projectId, name, [':root{--tone:red}:root{--tone:#FF5500;--brand:#f78020}']);
  await expect(main).toHaveCSS('color', 'rgb(255, 85, 0)');
});

test('[P1] manual edit batches repeated undo and redo while keeping the live canvas', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'History clicks');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'steps.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><body><main>
    <h1 data-od-id="hero" style="font-size: 20px; line-height: 32px">Title</h1>
  </main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display:none; }' });
  const frame = artifactPreviewFrame(page);
  const hero = frame.getByRole('heading', { name: 'Title' });
  await page.getByTestId('manual-edit-mode-toggle').click();
  await hero.click();
  const panel = page.locator('.manual-edit-right');
  const undo = panel.getByRole('button', { name: 'Undo', exact: true });
  const redo = panel.getByRole('button', { name: 'Redo', exact: true });
  const size = inspectorRow(page, 'Font size').locator('input').first();
  const height = inspectorRow(page, 'Line height').locator('input').first();
  await size.fill('28');
  await expectFileSource(page, projectId, file, ['font-size: 28px']);
  await height.fill('42px');
  await expectFileSource(page, projectId, file, ['line-height: 42px']);
  await expect(undo).toBeEnabled();
  await hero.evaluate(el => { el.dataset.alive = 'yes'; });
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === `/api/projects/${projectId}/files`) {
      writes.push(request.url());
    }
  });
  await undo.dblclick();
  await expect(hero).toHaveCSS('font-size', '20px');
  await expect(hero).toHaveCSS('line-height', '32px');
  await expect(undo).toBeDisabled();
  await expect(size).toHaveValue('20');
  expect(writes).toHaveLength(1);
  await redo.dblclick();
  await expect(hero).toHaveCSS('font-size', '28px');
  await expect(hero).toHaveCSS('line-height', '42px');
  await expect(redo).toBeDisabled();
  await expect(height).toHaveValue(/^42(px)?$/);
  expect(writes).toHaveLength(2);
  await expect(hero).toHaveAttribute('data-alive', 'yes');
});

test('[P1] manual edit preserves gradient bindings and changes individual stops and fill geometry', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Gradient fills');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'fills.html';
  const content = `:root{--ocean:#176cee;--dusk:#9855f8;--leaf:#14a787}
    .action {display:inline-block;padding:22px 40px;color:white;border-radius:12px;
      background:linear-gradient(135deg, var(--ocean), var(--dusk))}
    .action:hover {background:radial-gradient(circle at 40% 60%, var(--leaf), var(--dusk))}
    .layered {background:linear-gradient(red,blue),linear-gradient(white,black)}`;
  const created = await page.request.post(`/api/projects/${projectId}/files`, { data: { name: 'theme.css', content } });
  expect(created.ok()).toBeTruthy();
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head>
    <link rel="stylesheet" href="theme.css">
    </head><body><main style="padding:40px"><a class="action" href="#">Explore</a>
    <button class="layered">Layers</button></main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const frame = artifactPreviewFrame(page);
  const action = frame.getByRole('link', { name: 'Explore' });
  await page.getByTestId('manual-edit-mode-toggle').click();
  await selectEditMain(page);
  await expect(frame.locator('main[data-od-edit-selected]')).toBeVisible();
  await action.click();
  const panel = page.locator('.manual-edit-right');
  const swatch = panel.getByRole('button', { name: 'Pick Background' });
  await expect(swatch).toHaveAttribute('title', /linear-gradient\(135deg, var\(--ocean\), var\(--dusk\)\)/);
  const divider = await page.locator('.viewer-toolbar:visible').first().evaluate(el => getComputedStyle(el).borderBottomColor);
  await expect(panel).toHaveCSS('border-left-color', divider);
  await expect(panel.locator('.manual-edit-content-inspector')).toHaveCSS('border-bottom-color', divider);
  await expect(panel.locator('.manual-edit-field textarea')).toHaveCSS('border-color', divider);
  await expect(panel.locator('.cc-row').filter({ has: page.locator('.cc-swatch') }).first()).toHaveCSS('border-color', divider);
  await expect(panel.locator('.manual-edit-footer')).toHaveCSS('border-top-color', divider);
  await swatch.click();
  const picker = page.getByRole('dialog', { name: 'Pick Background' });
  await expect(picker).toHaveCSS('border-color', divider);
  const type = picker.getByRole('group', { name: 'Fill type' });
  await expect(type.getByRole('button')).toHaveCount(3);
  await expect(type.getByRole('button', { name: 'Linear gradient' })).toHaveAttribute('aria-pressed', 'true');
  await expect(panel.locator('[data-variable-field="backgroundImage"]')).toHaveAttribute('data-bound', 'false');
  const rightInset = await panel.locator('[data-fill-label]').evaluate(button => {
    const range = document.createRange();
    range.selectNodeContents(button);
    return button.getBoundingClientRect().right - range.getBoundingClientRect().right;
  });
  expect(Math.abs(rightInset)).toBeLessThan(1);
  const bind = picker.getByRole('button', { name: 'Bind variable' });
  const assertBindingCentered = async () => {
    const offsets = await bind.evaluate(button => {
      const center = (rect: DOMRect) => rect.top + rect.height / 2;
      const label = button.querySelector('span')!;
      const range = document.createRange();
      range.selectNodeContents(label);
      return [range.getBoundingClientRect(), ...Array.from(button.querySelectorAll('svg'), icon => icon.getBoundingClientRect())]
        .map(rect => Math.abs(center(rect) - center(button.getBoundingClientRect())));
    });
    expect(Math.max(...offsets)).toBeLessThanOrEqual(1);
  };
  await expect(bind).toContainText('--ocean');
  await assertBindingCentered();
  await page.screenshot({ path: testInfo.outputPath('linear.png') });
  await picker.getByRole('button', { name: 'Stop 2' }).click();
  await expect(bind).toContainText('--dusk');
  await bind.click();
  await picker.getByPlaceholder('Search variables').fill('leaf');
  await picker.getByText('--leaf', { exact: true }).click();
  await picker.getByLabel('Angle').fill('115');
  await expect(action).toHaveCSS('background-image', /linear-gradient\(115deg, rgb\(23, 108, 238\), rgb\(20, 167, 135\)\)/);
  await expectFileSourceExcludes(page, projectId, file, ['linear-gradient(115deg']);
  await type.getByRole('button', { name: 'Radial gradient' }).click();
  const gaps = await picker.evaluate(el => ['X', 'Y'].map(axis => {
    const label = Array.from(el.querySelectorAll('span')).find(node => node.textContent === axis)!;
    return label.nextElementSibling!.getBoundingClientRect().left - label.getBoundingClientRect().right;
  }));
  expect(gaps[0]).toBeCloseTo(gaps[1]!, 0);
  await picker.getByLabel('Center X').fill('35');
  await picker.getByLabel('Center Y').fill('65');
  await picker.getByRole('button', { name: 'Add stop' }).click();
  const handle = picker.getByRole('button', { name: 'Stop 2' });
  const box = await handle.boundingBox();
  if (!box) throw new Error('Missing middle stop');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  const pressed = await handle.boundingBox();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 6, { steps: 4 });
  const dragged = await handle.boundingBox();
  await page.mouse.up();
  expect(pressed?.y).toBeCloseTo(box.y, 1);
  expect(dragged?.y).toBeCloseTo(box.y, 1);
  expect((await handle.boundingBox())?.y).toBeCloseTo(box.y, 1);
  const offset = picker.getByLabel('Position', { exact: true });
  await expect.poll(async () => Number(await offset.inputValue())).toBeGreaterThan(50);
  await offset.fill('45');
  await picker.getByRole('button', { name: '#ef4444' }).click();
  await assertBindingCentered();
  await picker.getByRole('spinbutton', { name: 'Opacity' }).fill('50');
  await expect(action).toHaveCSS('background-image', /radial-gradient.*35% 65%.*45%/);
  await type.getByRole('button', { name: 'Solid' }).click();
  await picker.getByRole('button', { name: '#ef4444' }).click();
  await type.getByRole('button', { name: 'Linear gradient' }).click();
  await expect(picker.getByLabel('Angle')).toHaveValue('115');
  await expect(bind).toContainText('--leaf');
  await type.getByRole('button', { name: 'Solid' }).click();
  await expect(action).toHaveCSS('background-color', 'rgb(239, 68, 68)');
  await type.getByRole('button', { name: 'Radial gradient' }).click();
  await expect(picker.getByLabel('Center X')).toHaveValue('35');
  await expect(picker.getByLabel('Center Y')).toHaveValue('65');
  await expect(offset).toHaveValue('45');
  await expect(picker.getByRole('spinbutton', { name: 'Opacity' })).toHaveValue('50');
  await expectFileSourceExcludes(page, projectId, file, ['radial-gradient(ellipse at 35%']);
  await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath('radial.png') });
  await picker.getByRole('button', { name: 'Remove stop' }).click();
  await expect(picker.getByRole('button', { name: 'Stop 3' })).toHaveCount(0);
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await expectFileSource(page, projectId, file, ['radial-gradient(ellipse at 35% 65%, var(--ocean), var(--leaf))']);
  const state = panel.getByRole('combobox', { name: 'Element state' });
  await state.selectOption('hover');
  await expect(swatch).toHaveAttribute('title', /circle at 40% 60%/);
  await state.selectOption('normal');
  await expect(swatch).toHaveAttribute('title', /ellipse at 35% 65%/);
  await swatch.click();
  await type.getByRole('button', { name: 'Solid' }).click();
  await expect(action).toHaveCSS('background-image', 'none');
  await expect(action).toHaveCSS('background-color', 'rgb(23, 108, 238)');
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await expectFileSource(page, projectId, file, ['background-image: none', 'background-color: var(--ocean)']);
  await panel.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(action).toHaveCSS('background-image', /radial-gradient/);
  await frame.getByRole('button', { name: 'Layers', exact: true }).click();
  await expect(swatch).toBeDisabled();
  await expect(panel.getByText('Complex background')).toBeVisible();
  await expectFileSource(page, projectId, 'theme.css', [content]);
});

test('[P1] manual edit resolves a gradient variable and reuses the color controls for a solid fill', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Shared color controls');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'token.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head><style>
    :root{--start:#113355;--end:#e4a213;--paint:linear-gradient(to right, var(--start), var(--end));--alias:var(--paint)}
    [data-mode=night]{--start:#441122}
    main{padding:48px;background:var(--alias);color:rgba(200, 210, 220, .5)}
    </style></head><body><main>Theme</main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await page.getByTestId('manual-edit-mode-toggle').click();
  const main = artifactPreviewFrame(page).locator('main');
  await selectEditMain(page);
  await expect(main).toHaveAttribute('data-od-edit-selected', /.*/);
  const panel = page.locator('.manual-edit-right');
  const bg = panel.getByRole('button', { name: 'Pick Background' });
  await expect(bg).toHaveAttribute('title', 'var(--alias)');
  await bg.click();
  const picker = page.getByRole('dialog', { name: 'Pick Background' });
  await expect(picker.getByRole('button', { name: 'Bind variable' })).toContainText('--start');
  await expect(picker.getByLabel('Color value')).toHaveValue('#113355');
  await main.evaluate(el => { el.ownerDocument.documentElement.dataset.mode = 'night'; });
  await expect(picker.getByLabel('Color value')).toHaveValue('#441122');
  await picker.getByRole('button', { name: 'Stop 2' }).click();
  await picker.getByRole('button', { name: '#ef4444' }).click();
  await expectFileSource(page, projectId, file, ['var(--start)', '--paint:linear-gradient(to right, var(--start), var(--end))']);
  await expect(main).toHaveCSS('background-image', /rgb\(68, 17, 34\).*rgb\(239, 68, 68\)/);
  await picker.getByRole('button', { name: 'Close', exact: true }).click();
  await panel.getByRole('button', { name: 'Pick Text color' }).click();
  const solid = page.getByRole('dialog', { name: 'Pick Text color' });
  await expect(solid.getByRole('spinbutton', { name: 'Opacity' })).toHaveValue('50');
  await solid.getByRole('combobox', { name: 'Color format' }).selectOption('HSL');
  await solid.getByLabel('Color value').fill('hsl(120 100% 50% / 0.25)');
  await solid.getByLabel('Color value').press('Enter');
  await expect(main).toHaveCSS('color', 'rgba(0, 255, 0, 0.25)');
  await solid.getByRole('button', { name: 'Close', exact: true }).click();
  await expectFileSource(page, projectId, file, ['background-image: linear-gradient(to right, var(--start), #ef4444)']);
  await page.reload();
  await expect(main).toHaveCSS('background-image', /rgb\(17, 51, 85\).*rgb\(239, 68, 68\)/);
});

test('[P1] manual edit binds entire gradient variables and edits their referenced stops in configuration', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Background variables');
  const conversationId = await latestConversationId(page, projectId);
  const file = 'backgrounds.html';
  const theme = ':root{--ink:#112233;--gold:#ffaa44;--blue:#1244dd;--sun:radial-gradient(circle, var(--gold), var(--ink));'
    + '--sky:linear-gradient(25deg, var(--blue), var(--gold));--alias:var(--sky)}main{padding:32px;background:var(--ink)}';
  const created = await page.request.post(`/api/projects/${projectId}/files`, { data: { name: 'theme.css', content: theme } });
  expect(created.ok()).toBeTruthy();
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head><link rel="stylesheet" href="theme.css"></head>
    <body><main>Background</main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await page.getByTestId('manual-edit-mode-toggle').click();
  const main = artifactPreviewFrame(page).locator('main');
  await selectEditMain(page);
  const panel = page.locator('.manual-edit-right');
  const binding = panel.locator('[data-variable-field^=background]');
  const options = page.getByRole('dialog', { name: 'Bind variable' });
  await expect(binding).toHaveAttribute('title', /--ink/);
  await binding.click();
  await expect(options.getByRole('button', { name: /--sun/ }).locator('i')).toHaveCSS('background-image', /radial-gradient/);
  await options.getByText('--alias', { exact: true }).click();
  await expect(main).toHaveCSS('background-image', /linear-gradient/);
  await expect(panel.locator('[data-fill-label]')).toHaveText('var(--alias)');
  await expectFileSource(page, projectId, file, ['background-image: var(--alias)']);
  await binding.click();
  await options.getByText('Use fixed value').click();
  await expectFileSource(page, projectId, file, ['linear-gradient(25deg, var(--blue), var(--gold))']);
  await binding.click();
  await options.getByText('--sun', { exact: true }).click();
  await expect(main).toHaveCSS('background-image', /radial-gradient/);
  await binding.click();
  await options.getByRole('button', { name: 'Configure variables' }).click();
  const card = panel.locator('[data-active=true]');
  await expect(card.getByRole('button', { name: '--sun' }).locator('i')).toHaveCSS('background-image', /radial-gradient/);
  await card.getByRole('button', { name: 'Pick Variable value' }).click();
  const editor = page.getByRole('dialog', { name: 'Pick Variable value' });
  await editor.getByRole('button', { name: 'Linear gradient' }).click();
  await editor.getByRole('button', { name: 'Bind variable' }).click();
  await expect(editor.getByText('--sky', { exact: true })).toHaveCount(0);
  await editor.getByText('--blue', { exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('variable-fill.png') });
  await editor.getByRole('button', { name: 'Close', exact: true }).click();
  await card.getByRole('button', { name: 'Save', exact: true }).click();
  await expectFileSource(page, projectId, 'theme.css', ['--sun:linear-gradient(90deg, var(--blue), var(--ink))']);
  await expect(main).toHaveCSS('background-image', /linear-gradient/);
  await panel.getByRole('button', { name: 'Back', exact: true }).click();
  await binding.click();
  await options.getByText('--gold', { exact: true }).click();
  await expect(main).toHaveCSS('background-image', 'none');
  await expect(main).toHaveCSS('background-color', 'rgb(255, 170, 68)');
  await expectFileSource(page, projectId, file, ['background-image: none', 'background-color: var(--gold)']);
});

test('[P1] manual edit traces the active theme through imported stylesheets and edits only the winning declaration', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  await page.emulateMedia({ colorScheme: 'light' });
  const projectId = await createProjectViaApi(page, 'Variable origins');
  const conversationId = await latestConversationId(page, projectId);
  for (const [name, content] of [
    ['screen.css', '@import "./bundle.css";'],
    ['bundle.css', '@import url("./scheme.css"); :root{ --ink: #235599; --accent: #bb2366 } main { color: var(--ink) } [data-theme=contrast] main { color: var(--contrast) }'],
    ['scheme.css', [
      '[data-theme=night]{ --ink: #235599 !important } [data-theme=night]{ --ink: #334455 }',
      '[data-theme=contrast]{ --contrast: #bb2366 }',
      '@media(prefers-color-scheme:dark){html[data-theme=day]{ --ink: #222222 }}',
    ].join('\n')],
    ['theme.css', ':root{ --ink: #235599 }'],
  ]) {
    const created = await page.request.post(`/api/projects/${projectId}/files`, { data: { name, content } });
    expect(created.ok()).toBeTruthy();
  }
  const file = 'schemes.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html data-theme="night"><head>
    <link rel="stylesheet" href="screen.css">
    </head><body><main>Color preview</main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await openDesignFile(page, file);
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  const frame = artifactPreviewFrame(page);
  const main = frame.locator('main');
  await expect(main).toHaveCSS('color', 'rgb(35, 85, 153)');
  await page.getByTestId('manual-edit-mode-toggle').click();
  await selectEditMain(page);
  const color = page.locator('[data-variable-field="color"]');
  await expect(color).toHaveAttribute('title', /--ink/);
  await color.click();
  await page.getByRole('button', { name: 'Configure variables' }).click();
  const panel = page.locator('.manual-edit-right');
  const table = panel.getByRole('combobox', { name: 'Variable table' });
  const night = 'scheme.css · [data-theme=night]';
  await expect(table).toHaveValue(night);
  await expect(panel.locator('[data-active=true]')).toContainText('#235599');
  await main.evaluate(el => { el.ownerDocument.documentElement.dataset.theme = 'day'; });
  await expect(table).toHaveValue('bundle.css · :root');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(main).toHaveCSS('color', 'rgb(34, 34, 34)');
  await expect(table).toHaveValue('scheme.css · @media (prefers-color-scheme:dark) · html[data-theme=day]');
  await expect(panel.locator('[data-active=true]')).toContainText('#222222');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(table).toHaveValue('bundle.css · :root');
  await main.evaluate(el => { el.ownerDocument.documentElement.dataset.theme = 'contrast'; });
  await expect(table).toHaveValue('scheme.css · [data-theme=contrast]');
  await expect(panel.locator('[data-active=true]')).toContainText('--contrast');
  await main.evaluate(el => { el.ownerDocument.documentElement.dataset.theme = 'day'; });
  await expect(table).toHaveValue('bundle.css · :root');
  await main.evaluate(el => { el.ownerDocument.documentElement.style.setProperty('--ink', '#654321'); });
  await expect(panel.getByText(/Runtime or inline style override/)).toBeVisible();
  await main.evaluate(el => {
    el.ownerDocument.documentElement.style.removeProperty('--ink');
    el.ownerDocument.documentElement.dataset.theme = 'night';
  });
  await expect(table).toHaveValue(night);
  await page.screenshot({ path: testInfo.outputPath('active-theme.png') });
  await panel.getByRole('button', { name: 'Reference another variable' }).click();
  await page.getByRole('dialog', { name: 'Reference another variable' }).getByText('--accent', { exact: true }).click();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expectFileSource(page, projectId, 'scheme.css', ['--ink: var(--accent) !important', '--ink: #334455']);
  await expectFileSource(page, projectId, 'bundle.css', ['--ink: #235599']);
  await expect(main).toHaveCSS('color', 'rgb(187, 35, 102)');
  await panel.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(main).toHaveCSS('color', 'rgb(35, 85, 153)');
});

test('[P1] manual edit preserves disclosure layers and styles the selected wrapper', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Disclosure layers');
  const file = 'questions.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head><style>
    main { padding: 48px; font: 16px system-ui; }
    faq-list { display: block; padding: 24px; }
    details { padding: 24px; border: 1px solid #ccc; margin-bottom: 12px; }
    </style></head><body><main><faq-list>
    <details open><summary>First question</summary><p>First answer</p></details>
    <details><summary>Second question</summary><p>Second answer</p></details>
    </faq-list></main></body></html>`);
  await page.goto('/projects/' + projectId + '/files/' + file);
  await openDesignFile(page, file);
  const frame = artifactPreviewFrame(page);
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  const rows = frame.locator('details');
  await rows.first().click({ position: { x: 12, y: 12 } });
  await expect(rows.first()).toHaveAttribute('data-od-edit-selected', 'true');
  await frame.locator('.od-edit-guide-label button').click();
  const tree = page.getByRole('dialog', { name: 'Nearby layers' });
  await expect(tree.getByText('faq-list', { exact: true })).toBeVisible();
  await expect(tree.getByText('details', { exact: true })).toHaveCount(2);
  await expect(tree.getByText('summary', { exact: true })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath('disclosure-layers.png') });
  await tree.getByText('details', { exact: true }).last().click();
  await expect(rows.last()).toHaveAttribute('data-od-edit-selected', 'true');
  await inspectorRow(page, 'Background').locator('input:not([type="color"])').fill('#ffcc00');
  await expectFileSource(page, projectId, file, ['background-color:']);
  await expect(rows.last()).toHaveCSS('background-color', 'rgb(255, 204, 0)');
  await expect(rows.first()).toHaveAttribute('open', '');
  await expect(rows.last()).not.toHaveAttribute('open');
  const saved = await page.request.get('/api/projects/' + projectId + '/files/' + file);
  expect(await saved.text()).toMatch(/<details style="[^"]*background-color:[^"]*"><summary>Second question/);
});

test('[P1] manual edit picks covered layers and persists live CSS bindings and JSON fixed values', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('hidesign:vue-guide:v1:manual-edit-test', 'shown'));
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Manual edit variables');
  const conversationId = await latestConversationId(page, projectId);
  for (const [name, content] of [
    ['palette.css', ':root { --accent: #ad2876; --ocean: #3555cc; }'],
    ['globals.css', ':root { --base: var(--ocean); --primary: var(--base); --brand: var(--primary); --title-size: 28px; } section h2 { color: var(--primary) }'],
    ['tokens.json', JSON.stringify({ colors: { ocean: { $value: '#147d83' } } })],
  ]) {
    const created = await page.request.post(`/api/projects/${projectId}/files`, { data: { name, content } });
    expect(created.ok()).toBeTruthy();
  }
  const file = 'layers.html';
  await seedHtmlArtifact(page, projectId, file, `<!doctype html><html><head>
    <link rel="stylesheet" href="palette.css">
    <link rel="stylesheet" href="globals.css">
    <style>:root{${Array.from({ length: 24 }, (_, i) => '--sample-' + i + ':#3555cc;').join('')}}body{padding:48px;font:16px system-ui}main{display:grid;width:300px}
    section,article{grid-area:1/1;padding:20px}article{background:#edf1fa;border-radius:12px}
    main{color:var(--accent)} article{color:#ad2876}
    @media screen { h2{font-size:var(--title-size);padding:0 var(--title-size)} }
    @media print { h2{font-size:12px} }
    h2{color:#3555cc;background:var(--base)} section h2{background-color:#3555cc}</style>
    </head><body><main data-od-label="Cards"><section data-od-label="Back card"><h2 data-od-id="heading">Covered title</h2></section>
    <article data-od-label="Top card">Monthly overview</article></main></body></html>`);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${file}`);
  await expect(page.getByTestId('manual-edit-mode-toggle')).toBeEnabled({ timeout: T.long });
  await openDesignFile(page, file);
  const frame = artifactPreviewFrame(page);
  await expect(frame.locator('article')).toBeVisible();
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await page.getByTestId('manual-edit-mode-toggle').click();
  await selectEditMain(page);
  await expect(frame.locator('main[data-od-edit-selected]')).toBeVisible();
  const color = page.locator('[data-variable-field="color"]');
  await expect(color).toHaveAttribute('title', /--accent/);
  await expectCanvasFit(page);
  await frame.locator('article').click();
  await expect(frame.locator('article[data-od-edit-selected]')).toBeVisible();
  await expect(color).toHaveAttribute('data-bound', 'false');
  await frame.locator('.od-edit-guide-label button').click();
  const tree = page.getByRole('dialog', { name: 'Nearby layers' });
  await expect(tree.getByRole('button', { name: 'Cards', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(tree.getByRole('button', { name: 'Back card', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await tree.getByRole('button', { name: 'Back card', exact: true }).click();
  await page.screenshot({ path: testInfo.outputPath('local-layers.png') });
  await tree.getByText('Covered title', { exact: true }).click();
  const heading = frame.locator('h2');
  await expect(heading).toHaveAttribute('data-od-edit-selected', 'true');
  await page.getByRole('button', { name: 'Nearby layers' }).click();
  await tree.getByText('Back card', { exact: true }).click();
  await expect(frame.locator('section[data-od-edit-selected]')).toBeVisible();
  await frame.locator('.od-edit-guide-label button').click();
  await tree.getByText('Covered title', { exact: true }).click();
  await expect(heading).toHaveAttribute('data-od-edit-selected', 'true');
  await expect(inspectorRow(page, 'Text color').locator('input').first()).toHaveValue('var(--primary)');
  await expect(inspectorRow(page, 'Font size').locator('input')).toHaveValue('var(--title-size)');
  await expect(page.locator('[data-variable-field="paddingRight"]')).toHaveAttribute('data-bound', 'true');
  await expect(page.locator('[data-variable-field="backgroundColor"]')).toHaveAttribute('data-bound', 'false');
  await expect(color).toHaveAttribute('data-bound', 'true');
  await color.hover();
  await expect(color).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(heading).not.toHaveAttribute('style', /var\(/);
  const actions = page.locator('.manual-edit-footer-actions button');
  await expect(actions).toHaveCount(2);
  await expect(page.locator('.manual-edit-scroll').getByRole('button', { name: 'Delete element' })).toHaveText('Delete element');
  for (const action of await actions.all()) {
    await expect(action).toHaveCSS('width', '32px');
    await expect(action).toHaveCSS('height', '32px');
    await expect(action).toHaveCSS('border-top-left-radius', '8px');
    await expect(action.locator('svg')).toHaveCSS('width', '16px');
  }
  const inspector = page.locator('.manual-edit-right');
  const checkColorFields = async () => {
    const gaps = await inspector.locator('.cc-color').evaluateAll(fields => fields.map(field => {
      const swatch = field.querySelector('.cc-swatch')!.getBoundingClientRect();
      const input = field.querySelector('input')!.getBoundingClientRect();
      return swatch.left - input.right;
    }));
    expect(gaps.length).toBeGreaterThan(0);
    for (const gap of gaps) expect(gap).toBeCloseTo(6, 0);
  };
  await checkColorFields();
  const fixedText = await inspectorRow(page, 'Background').locator('input').first().evaluate(el => getComputedStyle(el).color);
  await expect(inspectorRow(page, 'Text color').locator('input').first()).toHaveCSS('color', fixedText);
  await expect(inspectorRow(page, 'Font size').locator('.cc-step').first()).toBeHidden();
  const stepGroups = inspector.locator('.cc-row:has(.cc-step:visible)');
  const checkFields = async () => {
    const metrics = await stepGroups.evaluateAll(rows => rows.map(row => {
      const [minus, plus] = Array.from(row.querySelectorAll('.cc-step'), button => button.getBoundingClientRect());
      return {
        gap: plus!.left - minus!.right,
        size: minus!.width,
        overflow: row.scrollWidth - row.clientWidth,
        icon: row.querySelector('.cc-step svg')?.getBoundingClientRect().width,
      };
    }));
    expect(metrics.length).toBeGreaterThanOrEqual(10);
    for (const metric of metrics) {
      expect(metric).toMatchObject({ gap: 2, size: 24, icon: 18, overflow: 0 });
    }
  };
  await checkFields();
  const icons = inspector.locator('[data-variable-field] svg');
  await expect(icons.first()).toBeVisible();
  for (const icon of await icons.evaluateAll(elements => elements.map(el => {
    const rect = el.getBoundingClientRect();
    const label = el.closest('.cc-row')!.querySelector('.cc-label')!.getBoundingClientRect();
    return { size: rect.width, offset: rect.top + rect.height / 2 - label.top - label.height / 2 };
  }))) {
    expect(icon.size).toBe(12);
    expect(Math.abs(icon.offset)).toBeLessThanOrEqual(0.5);
  }
  await expect(inspector.locator('select + svg')).toHaveCount(await inspector.locator('select').count());
  await inspectorRow(page, 'Font size').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('element-fields.png') });
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 1040, height: viewport.height });
  await checkFields();
  await inspector.locator('.cc-quad').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('spacing-fields.png') });
  await page.setViewportSize(viewport);
  await expect(inspector).toHaveCSS('width', '320px');
  const picker = page.getByRole('dialog', { name: 'Bind variable' });
  await color.click();
  await expect(picker.getByRole('button', { pressed: true })).toContainText('--primary');
  await expect(picker.getByText('colors.ocean')).toBeVisible();
  await expect(picker.getByText('--title-size')).toHaveCount(0);
  async function checkPickerClear(dialog: Locator, screenshot: string) {
    const input = dialog.getByRole('textbox');
    const clear = dialog.getByRole('button', { name: 'Clear search', exact: true });
    await expect(clear).toHaveCount(0);
    await input.fill('--accent');
    await expect(dialog.getByText('--primary', { exact: true })).toHaveCount(0);
    await expect(clear).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(screenshot) });
    await clear.click();
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
    await expect(clear).toHaveCount(0);
    await expect(dialog.getByRole('button', { pressed: true })).toContainText('--primary');
  }
  await checkPickerClear(picker, 'style-search.png');
  const search = picker.getByRole('textbox');
  const searchTop = (await search.boundingBox())!.y;
  const list = picker.locator(':scope > div').last();
  await list.evaluate(el => { el.scrollTop = 177; });
  expect(await list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect((await search.boundingBox())!.y).toBe(searchTop);
  expect((await list.boundingBox())!.y).toBeGreaterThan(searchTop + (await search.boundingBox())!.height);
  await page.screenshot({ path: testInfo.outputPath('variable-picker.png') });
  await picker.getByText('--brand').click();
  await expect(heading).toHaveCSS('color', 'rgb(53, 85, 204)');
  await expectFileSource(page, projectId, file, ['var(--brand)']);
  await page.reload();
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  await expect(frame.locator('article')).toBeVisible({ timeout: T.long });
  await expect(heading).toHaveCSS('color', 'rgb(53, 85, 204)');
  await page.getByTestId('manual-edit-mode-toggle').click();
  await selectEditMain(page);
  await expect(frame.locator('main[data-od-edit-selected]')).toBeVisible();
  await page.getByRole('button', { name: 'Nearby layers' }).click();
  await tree.getByText('Covered title', { exact: true }).click();
  await expect(color).toHaveAttribute('data-bound', 'true');
  await color.click();
  await picker.getByRole('button', { name: 'Configure variables' }).click();
  const panel = page.locator('.manual-edit-right');
  const table = panel.getByRole('combobox', { name: 'Variable table' });
  await expect(table).toHaveValue('globals.css · :root');
  await expect(panel.locator('[data-active=true]')).toContainText('--primary → --base → --ocean → #3555cc');
  const reference = panel.getByRole('button', { name: 'Reference another variable' });
  const references = page.getByRole('dialog', { name: 'Reference another variable' });
  const globalSearch = panel.getByPlaceholder('Search variables');
  const clearSearch = panel.getByRole('button', { name: 'Clear search', exact: true });
  await expect(clearSearch).toHaveCount(0);
  await globalSearch.fill('OCEAN');
  await expect(panel.getByRole('heading', { name: 'globals.css · :root' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'palette.css · :root' })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'tokens.json' })).toBeVisible();
  await expect(panel.getByRole('button', { name: '--title-size', exact: true })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('global-search.png') });
  await panel.getByRole('button', { name: '--ocean', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Pick Variable value' })).toBeVisible();
  await globalSearch.fill('no-matches');
  await expect(panel.getByText('No matching reference values')).toBeVisible();
  await clearSearch.click();
  await expect(globalSearch).toHaveValue('');
  await expect(globalSearch).toBeFocused();
  await expect(clearSearch).toHaveCount(0);
  await expect(table).toHaveValue('globals.css · :root');
  await expect(panel.getByRole('button', { name: '--ocean', exact: true })).toHaveCount(0);
  const card = panel.locator('.manual-edit-scroll > [data-active=false]').first();
  await expect(card).toHaveCSS('border-top-style', 'solid');
  expect((await card.boundingBox())!.height).toBeLessThanOrEqual(54);
  await panel.getByRole('button', { name: '--brand', exact: true }).click();
  await expect(reference).toHaveText('--primary');
  await reference.click();
  await checkPickerClear(references, 'reference-search.png');
  await expect(references.getByRole('button', { pressed: true })).toContainText('#3555cc');
  await references.getByRole('textbox').press('Escape');
  await expect(references).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('variable-configuration.png') });
  await panel.getByRole('button', { name: '--title-size', exact: true }).click();
  await panel.getByRole('button', { name: 'Variable value increase' }).click();
  await expect(panel.getByLabel('Variable value', { exact: true })).toHaveValue('29px');
  await panel.getByRole('button', { name: '--base', exact: true }).click();
  await expect(reference).toHaveText('--ocean');
  await reference.click();
  await expect(references.getByText('palette.css · :root')).toBeVisible();
  await references.getByText('Use fixed value').click();
  await expect(panel.getByRole('button', { name: 'Pick Variable value' })).toBeVisible();
  for (const name of ['--base', '--brand']) {
    const swatch = panel.getByRole('button', { name, exact: true }).locator('i');
    expect(await swatch.evaluate(el => el.nextSibling?.textContent)).toBe('#3555cc');
  }
  await checkColorFields();
  const expanded = panel.locator('[data-active=true]');
  const header = expanded.getByRole('button', { name: '--base', exact: true });
  await header.hover();
  await expect(header).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(expanded.locator('form')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.screenshot({ path: testInfo.outputPath('variable-color-field.png') });
  await reference.click();
  await references.getByText('--brand', { exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: '--brand', exact: true }).click();
  await reference.click();
  await references.getByRole('textbox').fill('AD2876');
  await expect(references.getByText('--ocean', { exact: true })).toHaveCount(0);
  const accent = references.getByRole('button').filter({ hasText: '--accent' });
  await expect(accent.locator('small')).toHaveText('#ad2876');
  await expect(accent.locator('i')).toHaveCSS('background-color', 'rgb(173, 40, 118)');
  await page.screenshot({ path: testInfo.outputPath('reference-picker.png') });
  await accent.click();
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await expectFileSource(page, projectId, 'globals.css', ['--brand: var(--accent)']);
  await expect(heading).toHaveCSS('color', 'rgb(173, 40, 118)');
  await expect(actions).toHaveCount(2);
  await panel.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(heading).toHaveCSS('color', 'rgb(53, 85, 204)');
  await expect(panel.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(heading).toHaveCSS('color', 'rgb(173, 40, 118)');
  await panel.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(heading).toHaveCSS('color', 'rgb(53, 85, 204)');
  await table.selectOption('tokens.json');
  await expect(panel.getByText('colors.ocean')).toBeVisible();
  await panel.getByRole('button', { name: 'Back', exact: true }).click();
  await color.click();
  await picker.getByText('Use fixed value').click();
  await expectFileSourceExcludes(page, projectId, file, ['var(--brand)']);
  await expect(heading).toHaveCSS('color', 'rgb(53, 85, 204)');
  await color.click();
  await picker.getByText('colors.ocean').click();
  await expect(heading).toHaveCSS('color', 'rgb(20, 125, 131)');
  await expectFileSource(page, projectId, file, ['20, 125, 131']);
  await expectFileSource(page, projectId, 'globals.css', ['--brand: var(--primary)']);
});

test('[P0] manual edit inspector previews and persists page and selected element styles', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Manual edit smoke');
  await seedHtmlArtifact(page, projectId, 'manual-edit.html', manualEditHtml());
  await page.reload();
  await openDesignFile(page, 'manual-edit.html');

  await expect(artifactPreview(page)).toBeVisible();
  const frame = artifactPreviewFrame(page);
  await expect(frame.getByRole('heading', { name: 'Original Hero' })).toBeVisible();
  await expect.poll(() => previewCss(page, '[data-od-id="responsive-pair"]', 'flexDirection')).toBe('row');

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  await expect(page.locator('.manual-edit-right')).toBeVisible();
  await expect(frame.locator('[data-od-edit-selected]')).toHaveCount(0);
  await expect(page.locator('.manual-edit-modal')).toContainText('PAGE');
  await frame.locator('main').dispatchEvent('click');
  await expect(frame.locator('main[data-od-edit-selected="true"]')).toHaveCount(1);
  await expect(page.locator('.manual-edit-modal')).toContainText('Parameters');
  await page.screenshot({ path: testInfo.outputPath('manual-edit-default-selection.png') });
  await expectCanvasFit(page);
  const editWidth = (await page.locator('.manual-edit-canvas').boundingBox())!.width;
  await expect.poll(() => previewCss(page, '[data-od-id="responsive-pair"]', 'flexDirection')).toBe(editWidth <= 700 ? 'column' : 'row');

  await frame.locator('body').evaluate(() => {
    window.parent.postMessage({ type: 'od-edit-background' }, '*');
  });
  await expect(page.locator('.manual-edit-modal')).toContainText('PAGE');
  await expect(page.locator('.manual-edit-tabs')).toHaveCount(0);
  await expect(page.locator('.manual-edit-layer-row')).toHaveCount(0);

  await inspectorRow(page, 'Background').locator('input').fill('#eef2ff');
  await inspectorRow(page, 'Font').locator('select').selectOption('Georgia, serif');
  await inspectorRow(page, 'Base size').locator('input').fill('18');
  await expect(inspectorRow(page, 'Background').locator('input:not([type="color"])')).toHaveValue('#eef2ff');
  await expect(inspectorRow(page, 'Font').locator('select')).toHaveValue('Georgia, serif');
  await expect(inspectorRow(page, 'Base size').locator('input')).toHaveValue('18');

  await selectPreviewElementThroughBridge(page, frame, '[data-od-id="hero-title"]', 'Parameters');
  const selectedTitleMarker = frame.locator('[data-od-id="hero-title"][data-od-edit-selected="true"]');
  await expect(selectedTitleMarker).toHaveCount(1);
  const parameters = inspectorSection(page, 'Parameters');
  const fontSizeInput = parameters.locator('.cc-row').filter({ hasText: 'Font size' }).locator('input');
  await fontSizeInput.click();
  await expect(selectedTitleMarker).toHaveCount(1);
  await expect(fontSizeInput).not.toHaveValue('');
  await expect(fontSizeInput).not.toHaveValue(/px/i);
  await expect(parameters.locator('.cc-row').filter({ hasText: 'Text color' }).locator('input:not([type="color"])')).toHaveValue(/^#[0-9a-f]{6}$/);
  const lineInput = parameters.locator('.cc-row').filter({ hasText: 'Line height' }).locator('input');
  await lineInput.click();
  await lineInput.blur();
  await expect(page.locator('.manual-edit-error')).toHaveCount(0);
  await frame.locator('body').evaluate(() => {
    window.parent.postMessage({ type: 'od-edit-targets', targets: [] }, '*');
  });
  await expect(page.locator('.manual-edit-modal')).toContainText('Parameters');
  await expect(page.locator('.manual-edit-modal')).not.toContainText('PAGE');
  await frame.locator('body').evaluate(() => {
    (window as Window & typeof globalThis & { __manualEditSmokeMarker?: string }).__manualEditSmokeMarker = 'stable-frame';
  });

  await fontSizeInput.fill('48');
  await parameters.locator('.cc-row').filter({ hasText: 'Text color' }).locator('input:not([type="color"])').fill('#ef4444');
  await expect(fontSizeInput).toHaveValue('48');

  const title = frame.getByRole('heading', { name: 'Original Hero' });
  await expect.poll(async () => title.evaluate((el) => getComputedStyle(el).fontSize)).toBe('48px');
  await expect(title).toHaveCSS('color', 'rgb(239, 68, 68)');
  await expectFileSource(page, projectId, 'manual-edit.html', [
    'font-size: 48px',
    'color:',
  ]);
  await expectFileSourceExcludes(page, projectId, 'manual-edit.html', ['data-od-edit-selected']);
  await expect.poll(() => previewCss(page, 'body', 'backgroundColor')).toBe('rgb(238, 242, 255)');
  await expect(page.locator('.manual-edit-right')).toBeVisible();
  await expect(page.locator('.manual-edit-floating')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Save$/ })).toHaveCount(0);
  await expect(frame.locator('.od-edit-guide-box-selected')).toBeVisible();
  const inspectorBounds = await page.locator('.manual-edit-right').boundingBox();
  const canvasBounds = await page.locator('.manual-edit-canvas').boundingBox();
  expect(inspectorBounds!.x).toBeGreaterThanOrEqual(canvasBounds!.x + canvasBounds!.width - 1);
  await expect.poll(() => frame.locator('body').evaluate(() =>
    (window as Window & { __manualEditSmokeMarker?: string }).__manualEditSmokeMarker,
  )).toBe('stable-frame');
  await page.locator('.manual-edit-titlebar').click();
  await testInfo.attach('manual-edit-layout', { body: JSON.stringify({
    title: await title.evaluate((el) => ({ rect: el.getBoundingClientRect().toJSON(), opacity: getComputedStyle(el).opacity, visibility: getComputedStyle(el).visibility, htmlAttrs: document.documentElement.outerHTML.slice(0, 400) })),
    canvas: await page.locator('.manual-edit-canvas').evaluate((el) => ({ rect: el.getBoundingClientRect().toJSON(), left: el.scrollLeft, top: el.scrollTop })),
  }), contentType: 'application/json' });
  await expect(title).toBeInViewport();
  await expect(title).toHaveCSS('opacity', '1');
  await expect(frame.locator('.od-edit-guide-box-selected')).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('manual-edit-docked-autosave.png') });
  await expect(page.locator('.manual-edit-error')).toHaveCount(0);

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.getByRole('heading', { name: 'Original Hero' })).toBeVisible();
  const viewMode = page.getByRole('tablist', { name: 'View mode' });
  await expect(viewMode).toBeVisible();
  await expect(viewMode.getByRole('tab', { name: 'Preview', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(viewMode.getByRole('tab', { name: 'Code', exact: true })).toBeVisible();
  await expect(artifactPreview(page)).toBeVisible();

  const comments = page.getByTestId('chrome-comment-panel-toggle');
  await comments.click();
  await expect(comments).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /^Share$/ })).toBeVisible();
  const actionMenu = await openShareExportMenu(page);
  await expect(actionMenu.getByRole('menuitem', { name: /Export as PDF/i })).toBeVisible();
});

test('[P1] manual edit selects individual runtime text lines and saves a seven MiB HTML file', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  // Includes six durable writes, history replay and a cold reload of the 7 MiB fixture.
  test.setTimeout(T.xlong * 3);
  const projectId = await createEmptyProject(page, 'Nested div editing');
  const content = `<!doctype html><html><head><style>
    body { margin: 0; font: 16px sans-serif; }
    .dashboard { padding: 24px; background: #f4f5f8; }
    .card { padding: 24px; background: white; }
    .chart, .other { padding: 24px; margin-top: 16px; background: #eef2ff; }
    .chart h3, .chart p { margin: 12px 0; }
  </style></head><body><div id="root"></div><script>
    document.getElementById('root').innerHTML = '<div class="dashboard"><div class="card"><div class="chart"><span class="recommendation-label">建议动作</span><h3 class="recommendation-title">建议调整目标拆解</h3><p><strong>经营信号</strong> <span class="recommendation-detail">进入客流未达到当前目标</span></p><p class="recommendation-related">关联图表：客流目标达成分析</p></div><div class="other">Other chart</div></div></div>';
  </script><!--${'x'.repeat(7 * 1024 * 1024)}--></body></html>`.replaceAll('\n', '\r\n');
  await seedHtmlArtifact(page, projectId, 'nested.html', content);
  await page.goto(`/projects/${projectId}/files/nested.html`);
  await openDesignFile(page, 'nested.html');
  const frame = artifactPreviewFrame(page);
  await expect(frame.locator('.chart')).toBeVisible();
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);

  for (const selector of ['.recommendation-title', '.recommendation-label', '.recommendation-detail', '.recommendation-related']) {
    await selectPreviewElementThroughBridge(page, frame, selector, 'Parameters');
    await expect(frame.locator('.chart[data-od-edit-selected]')).toHaveCount(0);
  }
  for (const selector of ['.chart', '.card', '.dashboard']) {
    await selectPreviewElementThroughBridge(page, frame, selector, 'Parameters', { x: 12, y: 40 });
    await expect(frame.locator('#root[data-od-edit-selected]')).toHaveCount(0);
  }
  await selectPreviewElementThroughBridge(page, frame, '.recommendation-title', 'Parameters');
  const sourceRefreshes: number[] = [];
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (response.request().method() === 'GET' && [
      `/api/projects/${projectId}/files/nested.html`, `/api/projects/${projectId}/raw/nested.html`,
    ].includes(path)) sourceRefreshes.push(response.status());
  });
  const background = inspectorSection(page, 'Parameters').locator('.cc-row')
    .filter({ hasText: 'Background' }).locator('input:not([type="color"])');
  const saved = page.waitForResponse((response) => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${projectId}/files`);
  await background.fill('#ffcc00');
  const styleResponse = await saved;
  expect(styleResponse.ok()).toBe(true);
  const stylePayload = styleResponse.request().postDataJSON();
  expect(stylePayload).not.toHaveProperty('content');
  expect(Buffer.byteLength(styleResponse.request().postData()!)).toBeLessThan(4096);
  expect(stylePayload.patch.edits).toHaveLength(1);
  expect(stylePayload.patch.edits[0].deleteCount).toBe(0);
  await expectFileSource(page, projectId, 'nested.html', ['data-od-manual-edit-runtime-overrides', 'background-color:']);
  await expect(frame.locator('.recommendation-title')).toHaveCSS('background-color', 'rgb(255, 204, 0)');
  await expect(page.locator('.manual-edit-error')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('text-line-selected.png') });

  const textSaved = page.waitForResponse((response) => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${projectId}/files`);
  await page.getByRole('textbox', { name: 'Text', exact: true }).fill('已调整目标拆解');
  const textResponse = await textSaved;
  expect(textResponse.ok()).toBe(true);
  expect(textResponse.request().postDataJSON()).not.toHaveProperty('content');
  expect(Buffer.byteLength(textResponse.request().postData()!)).toBeLessThan(8192);
  await expectFileSource(page, projectId, 'nested.html', ['od-manual-edit-runtime-overrides', '已调整目标拆解']);

  // The development issue badge can cover the history buttons at this viewport.
  await page.addStyleTag({ content: 'nextjs-portal { display: none; }' });
  for (const [action, expected] of [['Undo', '建议调整目标拆解'], ['Redo', '已调整目标拆解']] as const) {
    const historyButton = page.getByRole('button', { name: action, exact: true });
    await expect(historyButton).toBeEnabled();
    const written = page.waitForResponse((response) => response.request().method() === 'POST'
      && new URL(response.url()).pathname === `/api/projects/${projectId}/files`);
    await historyButton.click();
    const response = await written;
    expect(response.ok(), response.ok() ? undefined : String(response.status()) + ' ' + (await response.text()).slice(0, 300)).toBe(true);
    expect(response.request().postDataJSON().versionLabel).toMatch(new RegExp(`^${action} `));
    expect(response.request().postDataJSON()).not.toHaveProperty('content');
    expect(Buffer.byteLength(response.request().postData()!)).toBeLessThan(8192);
    await expect(frame.locator('.recommendation-title')).toHaveText(expected);
  }
  const persisted = await page.request.get(`/api/projects/${projectId}/files/nested.html`);
  expect(persisted.ok()).toBe(true);
  expect((await persisted.text()).includes(content.slice(content.indexOf('<body>'), content.indexOf('</body>')))).toBe(true);
  expect(sourceRefreshes.every((status) => status === 304)).toBe(true);

  // Let the file watcher see the new revision before the editor receives
  // the undo acknowledgement. Reverse direction while that POST is pending.
  const endpoint = '/api/projects/' + projectId + '/files';
  const panel = page.locator('.manual-edit-right');
  const undo = panel.getByRole('button', { name: 'Undo', exact: true });
  const redo = panel.getByRole('button', { name: 'Redo', exact: true });
  const writes: { label: string; bytes: number; status: number }[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**' + endpoint, async route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.continue();
    const entry = { label: String(request.postDataJSON().versionLabel), bytes: request.postDataBuffer()!.length, status: 0 };
    writes.push(entry);
    const response = await route.fetch();
    entry.status = response.status();
    if (entry === writes[0]) await gate;
    await route.fulfill({ response });
  });
  try {
    await undo.dblclick();
    await expect.poll(() => writes[0]?.status, { timeout: T.long }).toBe(200);
    await redo.dblclick();
    await expect(redo).toBeDisabled();
    expect(writes).toHaveLength(1);
  } finally {
    release();
  }
  await expect.poll(() => writes[1]?.status, { timeout: T.long }).toBe(200);
  await expect(panel.getByRole('status')).toHaveText('All changes saved');
  expect(writes.map(write => write.label)).toEqual([expect.stringMatching(/^Undo .*×2/), expect.stringMatching(/^Redo .*×2/)]);
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  await expect(frame.locator('.recommendation-title')).toHaveText('已调整目标拆解');
  await expect(frame.locator('.recommendation-title')).toHaveCSS('background-color', 'rgb(255, 204, 0)');
  const replayed = await page.request.get(endpoint + '/nested.html');
  expect((await replayed.body()).equals(await persisted.body())).toBe(true);
  for (const write of writes) expect(write.bytes).toBeLessThan(8192);

  await page.reload();
  const restored = artifactPreviewFrame(page);
  await expect(restored.locator('.recommendation-title')).toHaveText('已调整目标拆解');
  await expect(restored.locator('.recommendation-title')).toHaveCSS('background-color', 'rgb(255, 204, 0)');
  await expect(restored.locator('.recommendation-detail')).toHaveText('进入客流未达到当前目标');
  await expect(restored.locator('.other')).toHaveCSS('background-color', 'rgb(238, 242, 255)');
});

test('[P0] editing and commenting preserve the live page in a multi-page mobile app', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Multi-page mobile edit');
  await seedHtmlArtifact(page, projectId, 'mobile-app.html', multiPageMobileHtml());
  await page.goto(`/projects/${projectId}/files/mobile-app.html`);
  await openDesignFile(page, 'mobile-app.html');

  const preview = artifactPreviewFrame(page);
  await expect(preview.getByTestId('mobile-page-home')).toBeVisible();

  await preview.getByRole('button', { name: 'Profile' }).click();
  await expect(preview.getByTestId('mobile-page-profile')).toBeVisible();
  await expect(preview.getByTestId('mobile-page-home')).toBeHidden();

  const documentRoot = preview.locator('html');
  await documentRoot.evaluate((element) => { element.setAttribute('data-test-preview-instance', 'original'); });
  for (const [toggleId, modeAttribute] of [
    ['chrome-comment-panel-toggle', 'data-od-comment-mode'],
    ['manual-edit-mode-toggle', 'data-od-edit-mode'],
  ] as const) {
    const toggle = page.getByTestId(toggleId);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await expect(preview.locator(`html[${modeAttribute}]`)).toHaveCount(1);
    await expect(documentRoot).toHaveAttribute('data-test-preview-instance', 'original');
    await expect(preview.getByTestId('mobile-page-profile')).toBeVisible();
    await expect(preview.getByTestId('mobile-page-home')).toBeHidden();
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(preview.locator(`html[${modeAttribute}]`)).toHaveCount(0);
    await expect(documentRoot).toHaveAttribute('data-test-preview-instance', 'original');
  }

  await preview.getByRole('button', { name: 'Home' }).click();
  await expect(preview.getByTestId('mobile-page-home')).toBeVisible();
  await expect(preview.getByTestId('mobile-page-profile')).toBeHidden();

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await preview.locator('[data-od-id="mobile-page-home"]').evaluate((element) => {
    element.dispatchEvent(new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      view: window,
    }));
  });

  await page.locator('.manual-edit-modal summary').click();
  const selectedHtml = page.getByRole('textbox', { name: 'Selected element HTML' });
  await expect(selectedHtml).toBeVisible();
  const currentHtml = await selectedHtml.inputValue();
  const editedHtml = currentHtml.replace(
    'data-page="home"',
    'data-page="home" data-edit-revision="fresh"',
  );
  expect(editedHtml).not.toBe(currentHtml);
  await selectedHtml.fill(editedHtml);

  // Saving rebuilds the srcDoc transport. The consumed Profile snapshot must
  // not replay over the newer Home navigation when that later load completes.
  await expectFileSource(page, projectId, 'mobile-app.html', ['data-edit-revision="fresh"']);
  await expect(preview.locator('[data-edit-revision="fresh"]')).toBeVisible();
  await expect(preview.getByTestId('mobile-page-home')).toBeVisible();
  await expect(preview.getByTestId('mobile-page-profile')).toBeHidden();
});

test('[P0] manual edit mode preserves a runtime-rendered mobile app page', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Runtime-rendered mobile edit');
  await seedHtmlArtifact(page, projectId, 'mobile-app.html', runtimeRenderedMobileHtml());
  await page.goto(`/projects/${projectId}/files/mobile-app.html`);
  await openDesignFile(page, 'mobile-app.html');

  const preview = artifactPreviewFrame(page);
  await expect(preview.getByTestId('mobile-page-today')).toBeVisible();
  await preview.getByRole('button', { name: 'Profile' }).click();
  await expect(preview.getByTestId('mobile-page-profile')).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Profile page' })).toBeVisible();
  await expect(preview.getByTestId('mobile-page-today')).toHaveCount(0);

  await page.getByTestId('manual-edit-mode-toggle').click();

  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(preview.getByTestId('mobile-page-profile')).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Profile page' })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Today page' })).toHaveCount(0);
  await expect(preview.getByTestId('mobile-page-today')).toHaveCount(0);
  await preview.locator('[data-od-id="profile-screen"]').hover();
  await expect(preview.locator('[data-od-edit-guides-layer]')).toHaveCount(1);
  await expect(preview.locator('[data-od-edit-guides-layer] > *')).not.toHaveCount(0);
  await selectPreviewElementThroughBridge(
    page,
    preview,
    '[data-od-id="profile-screen"]',
    'Parameters',
    // Hit the main padding, clear of the editor badge and chat resize handle.
    { x: 100, y: 24 },
  );

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(preview.locator('html[data-od-edit-mode]')).toHaveCount(0);
  await preview.getByRole('button', { name: 'Today' }).click();
  await expect(preview.getByTestId('mobile-page-today')).toBeVisible();
  await expect(preview.getByTestId('mobile-page-profile')).toHaveCount(0);

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(preview.getByTestId('mobile-page-today')).toBeVisible();
  await expect(preview.getByTestId('mobile-page-profile')).toHaveCount(0);
  await preview.locator('[data-od-id="today-screen"]').hover();
  await expect(preview.locator('[data-od-edit-guides-layer] > *')).not.toHaveCount(0);
});

test('[P0] srcDoc page navigation keeps manual edit hover guides across files and re-entry', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Cross-file mobile edit');
  await seedHtmlArtifact(
    page,
    projectId,
    'today.html',
    linkedMobilePageHtml('Today page', 'today-screen', 'profile.html', 'Profile'),
  );
  await seedHtmlArtifact(
    page,
    projectId,
    'profile.html',
    linkedMobilePageHtml('Profile page', 'profile-screen', 'today.html', 'Today'),
  );
  await page.goto(`/projects/${projectId}/files/today.html`);
  await openDesignFile(page, 'today.html');

  const preview = artifactPreviewFrame(page);
  await expect(preview.getByRole('heading', { name: 'Today page' })).toBeVisible();
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await preview.locator('[data-od-id="today-screen"]').hover();
  await expect(preview.locator('[data-od-edit-guides-layer] > *')).not.toHaveCount(0);

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(preview.locator('html[data-od-edit-mode]')).toHaveCount(0);
  await preview.getByRole('link', { name: 'Profile' }).click();

  await expect(tabBySuffix(page, 'profile.html')).toHaveAttribute('aria-selected', 'true');
  await expect(preview.getByRole('heading', { name: 'Profile page' })).toBeVisible();
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await preview.locator('[data-od-id="profile-screen"]').hover();
  await expect(preview.locator('[data-od-edit-guides-layer] > *')).not.toHaveCount(0);

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(preview.locator('html[data-od-edit-mode]')).toHaveCount(0);
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(preview.locator('html[data-od-edit-mode]')).toHaveCount(1);
  await preview.locator('[data-od-id="profile-screen"]').hover();
  await expect(preview.locator('[data-od-edit-guides-layer] > *')).not.toHaveCount(0);
});

async function selectPreviewElementThroughBridge(
  page: Page,
  frame: ReturnType<Page['frameLocator']>,
  selector: string,
  section: string,
  position?: { x: number; y: number },
) {
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  // Entering manual-edit mode re-injects the edit bridge and re-emits its targets
  // for a beat (`setTimeout(postTargets, 0)` in edit-mode/bridge.ts), and the
  // preview iframe can still settle (srcDoc swap / target re-emit) at the moment we
  // click. That occasionally swallows the first click, which then hangs on
  // Playwright's post-click stability check until the 30s test timeout. Retry the
  // click until the element is actually marked selected, with a short per-attempt
  // timeout so a single dropped click rides through the settle window instead of
  // failing the whole run.
  await expect(async () => {
    await frame.locator(selector).click({ timeout: 5_000, ...(position ? { position } : {}) });
    await expect(frame.locator(`${selector}[data-od-edit-selected="true"]`)).toHaveCount(1, { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.locator('.manual-edit-modal')).toContainText(section);
}

test('[P0] @critical preview toolbar keeps share, download, comment, and zoom actions reachable', async ({ page }, testInfo) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Preview toolbar smoke');
  const entryHtml = manualEditHtml()
    .replace('/hero.png', 'assets/offline.svg')
    .replace('</head>', '<link rel="stylesheet" href="styles/offline.css"></head>')
    .replace(
      '</body>',
      '<img id="offline-image" src="assets/offline.svg">' +
        '<script type="module" src="scripts/main.js"></script></body>',
    );
  await seedHtmlArtifact(page, projectId, 'toolbar-preview.html', entryHtml);
  await seedProjectFile(
    page,
    projectId,
    'styles/offline.css',
    'body{--offline-export-proof:ready;background-image:url("../assets/offline.svg")}',
  );
  await seedProjectFile(
    page,
    projectId,
    'scripts/main.js',
    'import { markReady } from "./motion.js"; markReady();',
  );
  await seedProjectFile(
    page,
    projectId,
    'scripts/motion.js',
    'export const markReady = () => { document.body.dataset.offlineMotion = "ready"; };',
  );
  await seedProjectFile(
    page,
    projectId,
    'assets/offline.svg',
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="red"/></svg>',
  );
  await page.goto(`/projects/${projectId}/files/toolbar-preview.html`);
  await openDesignFile(page, 'toolbar-preview.html');

  await expect(page.getByTestId('artifact-preview-frame')).toBeVisible();
  const viewMode = page.getByRole('tablist', { name: 'View mode' });
  await expect(viewMode).toBeVisible();
  await expect(viewMode.getByRole('tab', { name: 'Preview', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(viewMode.getByRole('tab', { name: 'Code', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const shareDialog = page.getByRole('dialog').filter({ has: page.getByRole('tab', { name: 'Share Link' }) });
  await expect(shareDialog).toBeVisible();
  await expect(shareDialog.getByRole('menuitem', { name: /Export as PDF/i })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(shareDialog).toHaveCount(0);

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Open with', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const downloadMenu = await openShareExportMenu(page);
  await expect(downloadMenu).toBeVisible();
  await expect(downloadMenu.getByRole('menuitem', { name: /Export as PDF/ })).toBeVisible();
  await expect(downloadMenu.getByRole('menuitem', { name: /Download as \.zip/ })).toBeVisible();
  const htmlExportResponse = page.waitForResponse((response) =>
    response.url().endsWith(`/api/projects/${projectId}/export/html`),
  );
  const htmlDownload = page.waitForEvent('download');
  await downloadMenu.getByRole('menuitem', { name: /Export as standalone HTML/ }).click();
  const exportResponse = await htmlExportResponse;
  expect(exportResponse.ok(), await exportResponse.text()).toBeTruthy();
  const download = await htmlDownload;
  expect(download.suggestedFilename()).toMatch(/toolbar-preview.*\.html$/i);
  const offlinePath = testInfo.outputPath('offline-standalone.html');
  await download.saveAs(offlinePath);
  const offlinePage = await page.context().newPage();
  const failedRequests: string[] = [];
  const scriptErrors: string[] = [];
  offlinePage.on('requestfailed', (request) => failedRequests.push(request.url()));
  offlinePage.on('pageerror', (error) => scriptErrors.push(error.message));
  offlinePage.on('console', (message) => {
    if (message.type() === 'error') scriptErrors.push(message.text());
  });
  await offlinePage.goto(pathToFileURL(offlinePath).href, { waitUntil: 'load' });
  try {
    await expect.poll(() => offlinePage.locator('body').getAttribute('data-offline-motion')).toBe('ready');
  } catch {
    throw new Error(`offline module did not execute: ${scriptErrors.join(' | ') || 'no browser error reported'}`);
  }
  await expect.poll(() => offlinePage.locator('body').evaluate(
    (body) => getComputedStyle(body).getPropertyValue('--offline-export-proof').trim(),
  )).toBe('ready');
  await expect.poll(() => offlinePage.locator('#offline-image').evaluate(
    (image) => (image as HTMLImageElement).naturalWidth,
  )).toBeGreaterThan(0);
  expect(failedRequests).toEqual([]);
  await offlinePage.close();
  await expect(downloadMenu).toHaveCount(0);

  const comments = page.getByTestId('chrome-comment-panel-toggle');
  await comments.click();
  await expect(comments).toHaveAttribute('aria-pressed', 'true');
  await comments.click();
  await expect(comments).toHaveAttribute('aria-pressed', 'false');

  await page.getByRole('button', { name: 'More', exact: true }).click();
  const zoom = page.getByRole('textbox', { name: 'Zoom', exact: true });
  await expect(zoom).toHaveValue(/^\d+%$/);
  await zoom.fill('150');
  await zoom.press('Enter');
  await expect(zoom).toHaveValue('150%');
});

test('[P1] preview toolbar exports PDF and PPTX through the daemon contracts', async ({ page }) => {
  test.setTimeout(60_000);

  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Preview export contract');

  const pdfRequests: Array<Record<string, unknown>> = [];
  await page.route(`**/api/projects/${projectId}/export/pdf`, async (route) => {
    pdfRequests.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: '{"ok":true}',
    });
  });

  await seedHtmlArtifact(page, projectId, 'export-page.html', manualEditHtml());
  await page.goto(`/projects/${projectId}/files/export-page.html`);
  await openDesignFile(page, 'export-page.html');

  const pdfMenu = await openShareExportMenu(page);
  await pdfMenu.getByRole('menuitem', { name: /Export as PDF/ }).click();

  await expect
    .poll(() => pdfRequests.length, { timeout: 10_000 })
    .toBe(1);
  expect(pdfRequests[0]).toMatchObject({
    deck: false,
    fileName: 'export-page.html',
    title: 'export-page',
  });

  const pptxRequests: Array<Record<string, unknown>> = [];
  await page.route(`**/api/projects/${projectId}/export/pptx`, async (route) => {
    pptxRequests.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'content-disposition': 'attachment; filename="contract-deck.pptx"',
      },
      body: 'PK\u0003\u0004contract-pptx',
    });
  });

  await seedDeckArtifact(page, projectId, 'contract-deck.html', 'Contract Deck', ['Intro', 'Details']);
  await page.goto(`/projects/${projectId}/files/contract-deck.html`);
  await openDesignFile(page, 'contract-deck.html');
  await expect(artifactPreviewFrame(page).getByRole('heading', { name: 'Intro' })).toBeVisible();

  const pptxMenu = await openShareExportMenu(page);
  await pptxMenu.getByRole('menuitem', { name: /Export as PPTX/ }).click();
  const dialog = page.getByRole('dialog', { name: /Export as PPTX/ });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /^Export as PPTX \(editable\)/i })).toBeChecked();

  const pptxDownload = page.waitForEvent('download');
  await dialog.getByRole('button', { name: /Export/i }).click();
  const download = await pptxDownload;

  expect(download.suggestedFilename()).toBe('contract-deck.pptx');
  await expect
    .poll(() => pptxRequests.length, { timeout: 10_000 })
    .toBe(1);
  expect(pptxRequests[0]).toMatchObject({
    deck: true,
    editable: true,
    fileName: 'contract-deck.html',
    title: 'contract-deck',
  });
});

test('[P1] editing and commenting preserve a large powered portal and its nested form', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Powered asset URLs');
  const file = 'portal.html';
  // Cross the streamed-document boundary without shipping an application bundle.
  const html = `<!doctype html><html><body><main></main><script>
    document.createElement('canvas').getContext('webgl2');
    const asset = new URL('./assets/entry.js', location.href);
    const panel = document.createElement('iframe');
    panel.id = 'panel';
    panel.srcdoc = '<h1>Ready</h1><details><summary>Options</summary><input></details>';
    if (asset.pathname.endsWith('/assets/entry.js')) document.querySelector('main').append(panel);
  </script><!--${'x'.repeat(2 * 1024 * 1024)}--></body></html>`;
  await seedHtmlArtifact(page, projectId, file, html);
  await page.goto(`/projects/${projectId}/files/${file}`);
  await openDesignFile(page, file);
  const preview = artifactPreview(page);
  const frame = artifactPreviewFrame(page).frameLocator('iframe').first();
  const panel = frame.frameLocator('#panel');
  const heading = panel.getByRole('heading', { name: 'Ready' });
  const field = panel.getByRole('textbox');
  const comments = page.getByTestId('chrome-comment-panel-toggle');
  const edit = page.getByTestId('manual-edit-mode-toggle');
  await expect(preview).toHaveAttribute('data-od-powered', 'true');
  await expect(heading).toBeVisible();
  await panel.getByText('Options').click();
  await field.fill('Unsaved');
  await edit.click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  await expect(field).toHaveValue('Unsaved');
  await expect(heading).toBeVisible();
  await heading.click();
  await expect(heading).toHaveAttribute('data-od-edit-selected', 'true');
  await comments.click();
  await expect(panel.locator('html[data-od-comment-picker]')).toHaveCount(1);
  await expect(field).toHaveValue('Unsaved');
  await heading.click({ modifiers: ['Alt'] });
  const composer = page.getByTestId('comment-popover');
  await expect(composer.getByTestId('comment-popover-input')).toBeEditable();
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await comments.click();
  await expect(panel.locator('html[data-od-comment-picker]')).toHaveCount(0);
  await expect(preview).toHaveAttribute('data-od-powered', 'true');
  await expect(field).toHaveValue('Unsaved');

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Fullscreen preview', exact: true }).click();
  const fullscreen = page.getByRole('dialog', { name: 'Present', exact: true });
  const presented = fullscreen.frameLocator('iframe[title="present"]').frameLocator('iframe').first().frameLocator('#panel');
  await presented.getByText('Options').click();
  await presented.getByRole('textbox').fill('Presentation');
  await fullscreen.getByTestId('present-comment-toggle').click();
  await expect(presented.locator('html[data-od-comment-picker]')).toHaveCount(1);
  await expect(presented.getByRole('textbox')).toHaveValue('Presentation');
  await fullscreen.getByTestId('present-exit').click();
  await expect(field).toHaveValue('Unsaved');
});

test('[P1] powered WebGL HTML artifacts open through the isolated preview route', async ({ page }) => {
  test.setTimeout(60_000);

  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Powered WebGL preview smoke');
  await seedHtmlArtifact(page, projectId, 'powered-webgl.html', poweredWebglHtml());

  await page.goto(`/projects/${projectId}/files/powered-webgl.html`);
  await openDesignFile(page, 'powered-webgl.html');

  const preview = artifactPreview(page);
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute('data-od-powered', 'true');
  const isolated = new URL((await preview.getAttribute('src'))!);
  expect(isolated.origin).not.toBe(new URL(page.url()).origin);
  expect(isolated.hostname).toMatch(/^od-preview-[a-z0-9-]+\.localhost$/);

  const frame = artifactPreviewFrame(page).frameLocator('iframe:not([data-od-application-bridge])');
  await expect(frame.getByRole('heading', { name: 'Powered WebGL Smoke' })).toBeVisible({ timeout: T.long });
  await expect(frame.locator('#scene')).toBeVisible();
  await expect(frame.getByTestId('powered-status')).toHaveText(/^(?:not-)?isolated$/);
  await expect.poll(() => frame.locator('canvas#scene').evaluate((canvas: HTMLCanvasElement) =>
    Array.from(canvas.getContext('2d')!.getImageData(24, 28, 1, 1).data),
  )).toEqual([34, 197, 94, 255]);
});

test('[P1] design files and fullscreen preserve ordinary clicks and use the platform key to comment', async ({ page }) => {
  // This fixture creates a local project through the daemon API. Keep the
  // browser in the same scope when it opens the file directly.
  await page.route('**/api/workspace/directory', (route) => route.fulfill({
    json: { items: [], activeWorkspaceId: null },
  }));
  await page.route('**/api/workspace/context', (route) => route.fulfill({
    json: { context: null },
  }));
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Preview comment shortcuts');
  const fileName = 'comment-shortcuts.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body>
    <main style="padding:100px 40px">
      <button data-od-id="design-control" onclick="this.nextElementSibling.value++"><span>Design action</span></button>
      <output id="design-result">0</output>
      <button data-od-id="disabled-batch-delete" disabled onclick="this.nextElementSibling.value++"><span>Batch delete</span></button>
      <output id="delete-result">0</output>
      <button data-od-id="fullscreen-control" onclick="this.nextElementSibling.value++"><span>Fullscreen action</span></button>
      <output id="fullscreen-result">0</output>
    </main></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const commentsPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`, {
    waitUntil: 'domcontentloaded',
  });
  // The deep link owns tab selection. Wait for the authored control in the
  // iframe after the file viewer and its preview route finish compiling.
  await expect(artifactPreviewFrame(page).getByRole('button', { name: 'Design action' }))
    .toBeVisible({ timeout: T.long });

  async function checkControl(frame: ReturnType<Page['frameLocator']>, label: string, surface: string) {
    const control = frame.getByRole('button', { name: label }).locator('span');
    const result = frame.locator(`#${surface}-result`);
    const hint = frame.getByRole('tooltip');
    const documentRoot = frame.locator('html');
    await expect(documentRoot).toHaveAttribute('data-od-comment-picker', '');
    const platform = await documentRoot.evaluate(() => {
      const client = navigator as Navigator & { userAgentData?: { platform: string } };
      return client.userAgentData?.platform || client.platform;
    });
    const key = platform.toLowerCase().startsWith('mac') ? '⌥ Option' : 'Alt';
    await control.hover();
    await expect(control).toHaveCSS('cursor', 'pointer');
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText(`Hold ${key} to comment`);
    await control.click();
    await expect(result).toHaveText('1');
    const composer = page.getByTestId('comment-popover');
    await expect(composer).toBeHidden();

    await page.keyboard.down('Alt');
    try {
      await expect(control).toHaveCSS('cursor', 'crosshair');
      await expect(hint).toBeHidden();
      await control.click({ modifiers: ['Alt'] });
    } finally {
      await page.keyboard.up('Alt');
    }
    await expect(result).toHaveText('1');
    const note = `Comment on ${label}`;
    await page.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === commentsPath);
    await composer.getByRole('button', { name: /^Comment$/ }).click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    // Alt picks the specific label under the pointer on enabled controls.
    // Disabled buttons below are intentionally picked as a whole.
    const { comment } = await response.json();
    expect(comment.note).toBe(note);
    expect(await control.evaluate((label, id: string) => id.startsWith('dom:')
      && label.ownerDocument.querySelector(id.slice(4)) === label, comment.elementId)).toBe(true);
  }

  const designToggle = page.getByTestId('chrome-comment-panel-toggle');
  const design = artifactPreviewFrame(page);
  await design.locator('html').evaluate(node => node.setAttribute('data-instance', 'design'));
  await designToggle.click();
  await expect(design.locator('html[data-od-comment-picker]')).toHaveAttribute('data-instance', 'design');
  const disabled = design.getByRole('button', { name: 'Batch delete' });
  await expect(disabled).toBeDisabled();
  const disabledText = await disabled.locator('span').boundingBox();
  if (!disabledText) throw new Error('Disabled delete button is missing from the preview');
  const x = disabledText.x + disabledText.width / 2;
  const y = disabledText.y + disabledText.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y);
  await page.mouse.move(x, y);
  await page.mouse.up();
  const composer = page.getByTestId('comment-popover');
  await expect(composer).toBeHidden();
  // Exercise Chromium's actual disabled-control events with the mouse.
  await page.mouse.click(x, y);
  await composer.getByTestId('comment-popover-input').fill('Comment on disabled delete');
  const disabledSaved = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === commentsPath);
  await composer.getByTestId('comment-popover-save').click();
  const response = await disabledSaved;
  expect(response.ok()).toBeTruthy();
  expect(await response.json()).toMatchObject({ comment: { elementId: 'disabled-batch-delete' } });
  await expect(disabled).toBeDisabled();
  await expect(design.locator('#delete-result')).toHaveText('0');
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Comment on disabled delete');
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await checkControl(design, 'Design action', 'design');
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Comment on Design action');
  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await designToggle.click();

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Fullscreen preview', exact: true }).click();
  const fullscreen = page.getByRole('dialog', { name: 'Present', exact: true });
  await expect(fullscreen).toBeVisible();
  const presentation = fullscreen.frameLocator('iframe[title="present"]');
  await presentation.getByRole('button', { name: 'Fullscreen action' }).waitFor();
  await presentation.locator('html').evaluate(node => node.setAttribute('data-instance', 'fullscreen'));
  await fullscreen.getByTestId('present-comment-toggle').click();
  await expect(presentation.locator('html[data-od-comment-picker]')).toHaveAttribute('data-instance', 'fullscreen');
  await checkControl(presentation, 'Fullscreen action', 'fullscreen');
});

test('[P1] HTML preview toolbar exposes comments, mark, and edit workflows', async ({ page }) => {
  test.setTimeout(60_000);

  await page.addInitScript(() => {
    class TestClipboardItem {
      constructor(public readonly items: Record<string, Blob | Promise<Blob>>) {}
    }
    Object.defineProperty(window, 'ClipboardItem', {
      configurable: true,
      value: TestClipboardItem,
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async () => undefined,
        writeText: async () => undefined,
      },
    });
  });

  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Preview tools smoke');
  await seedHtmlArtifact(page, projectId, 'preview-tools.html', withSnapshotBridge(manualEditHtml()));
  const conversationId = await latestConversationId(page, projectId);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/preview-tools.html`);
  await openDesignFile(page, 'preview-tools.html');

  await expect(artifactPreview(page)).toBeVisible();
  await expect(artifactPreviewFrame(page).getByRole('heading', { name: 'Original Hero' })).toBeVisible();

  const commentsButton = page.getByTestId('chrome-comment-panel-toggle');
  await commentsButton.click();
  await expect(commentsButton).toHaveAttribute('aria-pressed', 'true');
  await artifactPreviewFrame(page).locator('[data-od-id="hero-title"]').click({ modifiers: ['Alt'] });
  await page.getByTestId('comment-popover-input').fill('Panel-level comment');
  const saved = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${projectId}/conversations/${conversationId}/comments`);
  await page.getByTestId('comment-popover-save').click();
  const response = await saved;
  expect(response.ok()).toBeTruthy();
  const { comment } = await response.json();
  await expect(artifactPreviewFrame(page).locator(`button[data-comment-id="${comment.id}"]`)).toBeVisible();
  await page.getByTestId('comment-popover').getByRole('button', { name: 'Close', exact: true }).click();
  await commentsButton.click();
  await expect(commentsButton).toHaveAttribute('aria-pressed', 'false');
  await commentsButton.click();
  await expect(page.getByTestId('comment-side-panel')).toContainText('Panel-level comment');
  await expect(commentsButton).toContainText('1');
  await page.getByTestId('comment-side-panel').getByRole('button', { name: /close comments/i }).click();

  await holdNextRunOpen(page);
  await sendPrompt(page, 'Keep the current preview run active');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  await activateMark(page);
  await expect(page.getByRole('button', { name: 'Box select' })).toBeVisible();
  await page.getByPlaceholder('Add a note for this mark').fill('Mark this hero crop');
  const addToInputButton = page.getByRole('button', { name: 'Add to input' });
  const queueButton = page.getByRole('button', { name: 'Queue', exact: true });
  await expect(addToInputButton).toBeEnabled();
  await expect(queueButton).toBeEnabled();

  const previewBox = await artifactPreview(page).boundingBox();
  expect(previewBox).not.toBeNull();
  await page.mouse.move(previewBox!.x + 80, previewBox!.y + 80);
  await page.mouse.down();
  await page.mouse.move(previewBox!.x + 220, previewBox!.y + 170);
  await page.mouse.up();
  await queueButton.click();
  const queuedStrip = page.getByTestId('chat-queued-send-strip');
  await expect(queuedStrip).toBeVisible();
  await expect(queuedStrip).toContainText('Mark this hero crop');
  await expect(queuedStrip).toContainText('1 mark');

  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await selectPreviewElementThroughBridge(page, artifactPreviewFrame(page), '[data-od-id="hero-title"]', 'Parameters');
  await expect(page.locator('.manual-edit-modal')).toContainText('Hero title');
  await expect(page.locator('.manual-edit-modal')).toContainText('Parameters');
  await expect(page.locator('.manual-edit-modal').getByRole('status')).toHaveText('All changes saved');
});

test('[P1] draw annotation composer floats near the selected mark and can be queued', async ({ page }) => {
  test.setTimeout(60_000);

  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Draw composer position smoke');
  await seedHtmlArtifact(page, projectId, 'draw-position.html', withSnapshotBridge(manualEditHtml()));
  const conversationId = await latestConversationId(page, projectId);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/draw-position.html`);
  await openDesignFile(page, 'draw-position.html');

  await page.getByTestId('chrome-comment-panel-toggle').click();
  await expect(page.getByTestId('chrome-comment-panel-toggle')).toHaveAttribute('aria-pressed', 'true');
  await holdNextRunOpen(page);
  await sendPrompt(page, 'Keep draw queue mode active');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();

  await activateMark(page);

  const previewBox = await artifactPreview(page).boundingBox();
  expect(previewBox).not.toBeNull();
  const mark = {
    x1: previewBox!.x + 120,
    y1: previewBox!.y + 96,
    x2: previewBox!.x + 300,
    y2: previewBox!.y + 190,
  };
  await page.mouse.move(mark.x1, mark.y1);
  await page.mouse.down();
  await page.mouse.move(mark.x2, mark.y2);
  await page.mouse.up();

  const noteInput = page.locator('.preview-draw-note-input');
  await expect(noteInput).toBeVisible();
  const noteBox = await noteInput.boundingBox();
  expect(noteBox).not.toBeNull();
  expect(Math.abs(noteBox!.x - mark.x2)).toBeLessThan(260);
  expect(Math.abs(noteBox!.y - mark.y2)).toBeLessThan(220);

  await noteInput.fill('Float this note near the marked hero area');
  const queueButton = page.getByRole('button', { name: 'Queue', exact: true });
  await expect(queueButton).toBeEnabled();
  await queueButton.click();
  const queuedStrip = page.getByTestId('chat-queued-send-strip');
  await expect(queuedStrip).toBeVisible();
  await expect(queuedStrip).toContainText('Float this note near the marked hero area');
  await expect(queuedStrip).toContainText('1 mark');
});

test('[P1] first-loop onboarding completes once after a successful artifact export', async ({ page }) => {
  test.setTimeout(60_000);
  const analyticsBodies: string[] = [];
  const analyticsConfig = {
    mode: 'daemon',
    apiKey: '',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-5',
    agentId: 'mock',
    skillId: null,
    designSystemId: null,
    onboardingCompleted: true,
    agentModels: {},
    privacyDecisionAt: 1,
    telemetry: { metrics: true, content: false, artifactManifest: false },
  };
  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, JSON.stringify(value));
    },
    { key: STORAGE_KEY, value: analyticsConfig },
  );
  await page.route('**/api/app-config', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { config: analyticsConfig } });
      return;
    }
    await route.continue();
  });
  await page.route('**/api/analytics/config', async (route) => {
    await route.fulfill({
      json: {
        enabled: true,
        env: 'e2e',
        key: 'phc_e2e',
        host: 'https://analytics.open-design.test',
        installationId: 'e2e-installation',
      },
    });
  });
  await page.route('https://analytics.open-design.test/**', async (route) => {
    analyticsBodies.push(route.request().postData() ?? '');
    await route.fulfill({ status: 200, json: { status: 1 } });
  });

  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'First loop export smoke');
  await seedProjectFile(page, projectId, 'hero.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>');
  await seedHtmlArtifact(page, projectId, 'first-loop-export.html', manualEditHtml().replace('/hero.png', 'hero.svg'));
  await page.addInitScript(
    ({ id }) => {
      window.sessionStorage.setItem(
        `open-design:first-loop-entry:${id}`,
        JSON.stringify({
          source: 'home_recommendation',
          productType: 'prototype',
          recommendationId: 'e2e-recommendation-card',
        }),
      );
      window.sessionStorage.setItem(
        `open-design:first-loop-steps:${id}`,
        JSON.stringify(['prompt_sent', 'generated', 'artifact_viewed']),
      );
    },
    { id: projectId },
  );
  await page.goto(`/projects/${projectId}/files/first-loop-export.html`);
  await openDesignFile(page, 'first-loop-export.html');

  async function exportStandalone() {
    const menu = await openShareExportMenu(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.waitForResponse(response => response.request().method() === 'POST'
        && new URL(response.url()).pathname === `/api/projects/${projectId}/export/html`)
        .then(async response => expect(response.ok(), await response.text()).toBeTruthy()),
      menu.getByRole('menuitem', { name: /Export as standalone HTML/ }).click(),
    ]);
    return download;
  }
  const download = await exportStandalone();
  expect(download.suggestedFilename()).toMatch(/first-loop-export.*\.html$/i);

  await expect.poll(() => analyticsBodies.join('\n'), { timeout: 15_000 }).toContain('onboarding_completed');
  const raw = analyticsBodies.join('\n');
  expect(raw).toContain('home_recommendation');
  expect(raw).toContain('e2e-recommendation-card');
  expect(raw).toContain('prompt_sent');
  expect(raw).toContain('generated');
  expect(raw).toContain('artifact_viewed');
  expect(raw).toContain('delivered');

  await exportStandalone();
  await expectStableCount(
    () => analyticsBodies.join('\n').match(/onboarding_completed/g)?.length ?? 0,
    1,
    {
      timeout: 750,
      message: 're-exporting the same first-loop artifact should not emit a duplicate completion event',
    },
  );
});

test('[P0] manual edit mode keeps deck navigation available for deck-shaped HTML', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Manual edit deck smoke');
  await seedDeckArtifact(page, projectId, 'manual-deck.html', 'Manual Deck', ['Slide One', 'Slide Two']);
  await page.goto(`/projects/${projectId}/files/manual-deck.html`);
  await openDesignFile(page, 'manual-deck.html');

  const frame = artifactPreviewFrame(page);
  await expect(frame.getByText('Slide One')).toBeVisible();
  await clickDeckNextSlide(page);
  await expect(frame.getByText('Slide Two')).toBeVisible();
});

test('[P1] deck thumbnail rail keeps complete 16:9 slides separated and aligned', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Deck thumbnail rail layout');
  await seedDeckArtifact(
    page,
    projectId,
    'thumbnail-rail.html',
    'Thumbnail Rail',
    ['Slide One', 'Slide Two', 'Slide Three'],
    { frameworkDeck: true },
  );
  await page.goto(`/projects/${projectId}/files/thumbnail-rail.html`);
  await openDesignFile(page, 'thumbnail-rail.html');

  const rail = page.locator('.deck-thumbnail-rail');
  const frames = rail.locator('.deck-thumbnail-frame');
  const numbers = rail.locator('.deck-thumbnail-number');
  await expect(rail).toBeVisible();
  await expect(frames).toHaveCount(3);

  const [railBox, firstFrame, secondFrame, firstNumber] = await Promise.all([
    rail.boundingBox(),
    frames.nth(0).boundingBox(),
    frames.nth(1).boundingBox(),
    numbers.nth(0).boundingBox(),
  ]);
  expect(railBox).not.toBeNull();
  expect(firstFrame).not.toBeNull();
  expect(secondFrame).not.toBeNull();
  expect(firstNumber).not.toBeNull();
  if (!railBox || !firstFrame || !secondFrame || !firstNumber) return;

  expect(firstFrame.width / firstFrame.height).toBeCloseTo(16 / 9, 1);
  expect(secondFrame.width / secondFrame.height).toBeCloseTo(16 / 9, 1);
  expect(secondFrame.y).toBeGreaterThanOrEqual(firstFrame.y + firstFrame.height + 8);
  expect(firstNumber.y).toBeGreaterThanOrEqual(firstFrame.y);
  expect(firstNumber.y).toBeLessThan(firstFrame.y + firstFrame.height);
  expect(firstFrame.x + firstFrame.width).toBeLessThanOrEqual(
    railBox.x + railBox.width,
  );
});

test('[P0] @critical edited HTML file restores selected tab and preview after reload', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'File edit restore smoke');
  await seedHtmlArtifact(page, projectId, 'restore-edit.html', manualEditHtml());
  await seedHtmlArtifact(
    page,
    projectId,
    'secondary-preview.html',
    '<!doctype html><html><body><main><h1>Secondary Preview</h1></main></body></html>',
  );
  await page.goto(`/projects/${projectId}/files/secondary-preview.html`);
  await openDesignFile(page, 'secondary-preview.html');
  await expect(tabBySuffix(page, 'secondary-preview.html')).toHaveAttribute('aria-selected', 'true');

  await openAllProjectFiles(page);
  await openDesignFile(page, 'restore-edit.html');

  const restoreTab = tabBySuffix(page, 'restore-edit.html');
  const secondaryTab = tabBySuffix(page, 'secondary-preview.html');
  await expect(restoreTab).toBeVisible();
  await expect(restoreTab).toHaveAttribute('aria-selected', 'true');
  await expect(secondaryTab).toBeVisible();
  await expect(secondaryTab).toHaveAttribute('aria-selected', 'false');

  const frame = artifactPreviewFrame(page);
  await expect(frame.getByRole('heading', { name: 'Original Hero' })).toBeVisible();
  const activeEditToggle = page.locator(
    '[data-testid="file-workspace"] [data-testid="manual-edit-mode-toggle"]:visible',
  );
  await expect(activeEditToggle).toHaveCount(1);
  await activeEditToggle.click();
  await selectPreviewElementThroughBridge(page, frame, '[data-od-id="hero-title"]', 'Parameters');
  const parameters = inspectorSection(page, 'Parameters');
  const fontSizeInput = parameters.locator('.cc-row').filter({ hasText: 'Font size' }).locator('input');
  await expect(fontSizeInput).toBeVisible();
  await fontSizeInput.fill('52');
  await parameters.locator('.cc-row').filter({ hasText: 'Text color' }).locator('input:not([type="color"])').fill('#2563eb');
  await expectFileSource(page, projectId, 'restore-edit.html', ['font-size: 52px', 'color:']);

  await activeEditToggle.click();
  const viewMode = page.getByRole('tablist', { name: 'View mode' });
  await expect(viewMode).toBeVisible();
  await expect(viewMode.getByRole('tab', { name: 'Preview', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(viewMode.getByRole('tab', { name: 'Code', exact: true })).toBeVisible();
  await expect(page.locator('.viewer-source')).toHaveCount(0);
  await expect(restoreTab).toHaveAttribute('aria-selected', 'true');
  await expect(secondaryTab).toHaveAttribute('aria-selected', 'false');

  await page.reload();
  await waitForLoadingToClear(page);
  await expect(page.getByTestId('file-workspace')).toBeVisible();
  const restoredTab = tabBySuffix(page, 'restore-edit.html');
  await expect(restoredTab).toBeVisible();
  await expect(restoredTab).toHaveAttribute('aria-selected', 'true');
  const restoredViewMode = page.getByRole('tablist', { name: 'View mode' });
  await expect(restoredViewMode).toBeVisible();
  await expect(restoredViewMode.getByRole('tab', { name: 'Preview', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(restoredViewMode.getByRole('tab', { name: 'Code', exact: true })).toBeVisible();
  await expect(page.locator('.viewer-source')).toHaveCount(0);
  await expect(artifactPreview(page)).toBeVisible();
  const restoredFrame = artifactPreviewFrame(page);
  const restoredTitle = restoredFrame.getByRole('heading', { name: 'Original Hero' });
  await expect(restoredTitle).toBeVisible();
  await expect(restoredTitle).toHaveCSS('font-size', '52px');
  await expect(restoredTitle).toHaveCSS('color', 'rgb(37, 99, 235)');
});

test('[P1] application edit and code switches retain the live instance and isolate task storage', async ({ page }, testInfo) => {
  test.setTimeout(T.xlong + T.long);
  const html = '<!doctype html><html><body><h1>Runtime application</h1><button id="increment">Increment</button><output id="count">starting</output>'
    + '<script>window.runtimeWorkerReady=false;const worker=new Worker("/worker.js");worker.onmessage=()=>{window.runtimeWorkerReady=true;worker.terminate();};</script>'
    + '<script type="module" src="/assets/main.js"></script></body></html>';
  const main = 'window.runtimeInstance=crypto.randomUUID();let n=Number(localStorage.getItem("runtime-count")||0);const render=()=>document.querySelector("#count").textContent=String(n);render();document.querySelector("#increment").onclick=()=>{n++;localStorage.setItem("runtime-count",String(n));render();};';
  const urls: string[] = [];
  const taskIds: string[] = [];
  for (const built of [false, true]) {
    const id = randomUUID();
    taskIds.push(id);
    const created = await page.request.post('/api/projects', { data: { id, name: 'Application runtime', skillId: null, designSystemId: null, metadata: { kind: 'prototype' } } });
    expect(created.ok(), await created.text()).toBe(true);
    const files = built ? {
      // The daemon prepares a verified build from source before serving this task.
      'app/package.json': '{"devDependencies":{"vite":"7.3.3"}}',
      'app/index.html': html.replace('/assets/main.js', '/src/main.ts'),
      'app/src/main.ts': main,
      'app/public/worker.js': 'postMessage("ready")',
    } : {
      'index.html': html.replace('<body>', '<body><script>history.replaceState(null,"","/");</script>').replace('</body>', '<button id="route" onclick="history.pushState(null,\'\',\'/rooms\')">Route</button></body>'),
      'worker.js': 'postMessage("ready")', 'assets/main.js': main,
    };
    for (const [name, content] of Object.entries(files)) {
      const saved = await page.request.post(`/api/projects/${id}/files`, { data: { name, content } });
      expect(saved.ok(), await saved.text()).toBe(true);
    }
    const opened = await page.request.post(`/api/projects/${id}/conversations`, { data: { title: 'Application runtime' } });
    expect(opened.ok(), await opened.text()).toBe(true);
    const { conversation } = await opened.json();
    urls.push(`/projects/${id}/conversations/${conversation.id}/files/${built ? 'app/index.html' : 'index.html'}`);
  }
  const frame = artifactPreviewFrame(page).frameLocator('iframe:not([data-od-application-bridge])');
  const runtime = () => frame.locator('body').evaluate(() => {
    const state = window as unknown as { runtimeInstance: string; runtimeWorkerReady: boolean };
    return { instance: state.runtimeInstance, workerReady: state.runtimeWorkerReady };
  });
  await page.goto(urls[0]!);
  await expect(frame.locator('#count')).toHaveText('0', { timeout: T.long });
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  await frame.locator('#increment').click();
  await expect(frame.locator('#count')).toHaveText('1');
  await page.reload();
  await expect(frame.locator('#count')).toHaveText('1');
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  const initial = await runtime();
  const firstOrigin = await frame.locator('body').evaluate(() => location.origin);
  expect(initial.instance).toBeTruthy();
  expect(await frame.locator('body').evaluate(() => location.protocol)).toBe('http:');
  await frame.locator('#route').click();
  expect(await frame.locator('body').evaluate(() => location.pathname)).toBe('/rooms');
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(1);
  expect(await runtime()).toEqual(initial);
  const heading = frame.getByRole('heading', { name: 'Runtime application', exact: true });
  const headingRect = await heading.evaluate((el) => el.getBoundingClientRect().toJSON());
  const outerRect = (await artifactPreview(page).boundingBox())!;
  const outerSize = await artifactPreview(page).evaluate((el) => ({ width: el.clientWidth, height: el.clientHeight }));
  const point = {
    x: outerRect.x + (headingRect.x + Math.min(20, headingRect.width / 2)) * outerRect.width / outerSize.width,
    y: outerRect.y + (headingRect.y + headingRect.height / 2) * outerRect.height / outerSize.height,
  };
  await testInfo.attach('native-edit-pointer', { body: JSON.stringify({ headingRect, outerRect, point, reportedHeadingBox: await heading.boundingBox() }), contentType: 'application/json' });
  // Drive the visible host pointer without the driver's nested-frame automatic
  // scroll, which can move this isolated document underneath the sticky toolbar.
  expect(await artifactPreview(page).evaluate((el, p) => document.elementFromPoint(p.x, p.y) === el, point)).toBe(true);
  await page.mouse.click(point.x, point.y);
  await expect(page.getByTestId('manual-edit-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  const written = page.waitForResponse((response) => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${taskIds[0]}/files`);
  await page.getByRole('textbox', { name: 'Text', exact: true }).fill('Saved runtime title');
  expect((await written).ok()).toBe(true);
  await expectFileSource(page, taskIds[0]!, 'index.html', ['Saved runtime title']);
  expect(await runtime()).toEqual(initial);
  await page.screenshot({ path: testInfo.outputPath('application-editing.png') });
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(frame.locator('html[data-od-edit-mode]')).toHaveCount(0);
  await expect(frame.getByRole('heading', { name: 'Saved runtime title', exact: true })).toBeVisible();
  expect(await runtime()).toEqual(initial);
  await page.getByRole('tab', { name: 'Code', exact: true }).click();
  await page.getByRole('tab', { name: 'Preview', exact: true }).click();
  expect(await runtime()).toEqual(initial);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: /reload preview/i }).click();
  await expect(frame.locator('#count')).toHaveText('1');
  await expect.poll(async () => (await runtime()).instance).not.toBe(initial.instance);
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  await expect(frame.getByRole('heading', { name: 'Saved runtime title', exact: true })).toBeVisible();
  await page.goto(urls[1]!);
  await expect(frame.locator('#count')).toHaveText('0', { timeout: T.long });
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  expect((await runtime()).instance).not.toBe(initial.instance);
  expect(await frame.locator('body').evaluate(() => location.origin)).not.toBe(firstOrigin);
});

async function routeMockAgents(page: Page) {
  await routeAgents(page, [
    {
      id: 'mock',
      name: 'Mock Agent',
      bin: 'mock-agent',
      available: true,
      version: 'test',
      models: [{ id: 'default', label: 'Default' }],
    },
  ]);
}

async function createEmptyProject(page: Page, name: string): Promise<string> {
  const projectId = await createProjectViaApi(page, name);
  await page.goto(`/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
  await waitForLoadingToClear(page).catch(() => {});
  await expect(page.getByTestId('file-workspace')).toBeVisible();
  return projectId;
}

async function activateMark(page: Page) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Screen tools', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Mark', exact: true }).click();
  await expect(page.locator('.preview-draw-note-input')).toBeVisible();
}

async function openShareExportMenu(page: Page): Promise<ReturnType<Page['locator']>> {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Export', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'Export', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^Export as/ }).first()).toBeVisible();
  return menu;
}

async function previewCss(page: Page, selector: string, property: keyof CSSStyleDeclaration): Promise<string> {
  return artifactPreviewFrame(page)
    .locator(selector)
    .evaluate((el, cssProperty) => String(getComputedStyle(el)[cssProperty as keyof CSSStyleDeclaration] ?? ''), property)
    .catch(() => '');
}

async function createProjectViaApi(page: Page, name: string): Promise<string> {
  await gotoEntryHome(page);
  const id = `playwright-export-${Date.now()}`;
  const response = await page.request.post('/api/projects', {
    data: {
      id,
      name,
      skillId: null,
      designSystemId: null,
      metadata: { kind: 'prototype' },
    },
    timeout: 15_000,
  });
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { project?: { id?: string } };
  const projectId = body.project?.id;
  if (!projectId) throw new Error(`project create response missing id: ${JSON.stringify(body)}`);
  return projectId;
}

async function gotoEntryHome(page: Page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/ERR_ABORTED|frame was detached/i.test(message)) throw error;
    }
    await waitForLoadingToClear(page).catch(() => {});
    if (await page.getByTestId('home-hero').isVisible({ timeout: 3_000 }).catch(() => false)) break;
  }
  const privacyDialog = page.getByRole('dialog').filter({ hasText: 'Help us improve HiDesign' });
  if (await privacyDialog.isVisible()) {
    await privacyDialog.getByRole('button', { name: /I get it|not now|got it|don't share/i }).click();
    await expect(privacyDialog).toHaveCount(0);
  }
  await expect(page.getByTestId('home-hero')).toBeVisible();
  await expect(page.getByTestId('home-hero-input')).toBeVisible();
}

async function seedHtmlArtifact(page: Page, projectId: string, fileName: string, content: string) {
  const resp = await page.request.post(
    `/api/projects/${projectId}/files`,
    {
      data: {
        name: fileName,
        content,
        artifactManifest: {
          version: 1,
          kind: 'html',
          title: fileName,
          entry: fileName,
          renderer: 'html',
          exports: ['html'],
        },
      },
      timeout: 15_000,
    },
  );
  expect(resp.ok()).toBeTruthy();
}

async function seedProjectFile(page: Page, projectId: string, fileName: string, content: string) {
  const response = await page.request.post(`/api/projects/${projectId}/files`, {
    data: { name: fileName, content },
    timeout: 15_000,
  });
  expect(response.ok()).toBeTruthy();
}

async function latestConversationId(page: Page, projectId: string): Promise<string> {
  const response = await page.request.get(`/api/projects/${projectId}/conversations`, { timeout: 15_000 });
  expect(response.ok()).toBeTruthy();
  const { conversations } = (await response.json()) as {
    conversations: Array<{ id: string; updatedAt: number }>;
  };
  const latest = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!latest) throw new Error(`no conversations found for project ${projectId}`);
  return latest.id;
}

async function holdNextRunOpen(page: Page) {
  await routeSuccessfulRuns(page, {
    runIdPrefix: 'preview-tools-run',
    events: 'pending',
  });
}

async function sendPrompt(page: Page, prompt: string) {
  const input = page.getByTestId('chat-composer-input');
  const sendButton = page.getByTestId('chat-send');
  await expect(input).toBeVisible({ timeout: T.short });
  await input.click();
  await input.fill(prompt);
  await expect(input).toHaveText(prompt, { timeout: T.short });
  await expect(sendButton).toBeEnabled({ timeout: T.short });
  await Promise.all([
    page.waitForResponse(isCreateRunResponse, { timeout: 5_000 }),
    sendButton.evaluate((button: HTMLButtonElement) => button.click()),
  ]);
}

function isCreateRunResponse(resp: { url(): string; request(): { method(): string } }): boolean {
  const url = new URL(resp.url());
  return url.pathname === '/api/runs' && resp.request().method() === 'POST';
}

function withSnapshotBridge(html: string): string {
  const bridge = `
<script>
window.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type !== 'od:snapshot') return;
  event.source?.postMessage({
    type: 'od:snapshot:result',
    id: data.id,
    dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
    w: 1,
    h: 1,
  }, '*');
});
</script>`;
  return html.replace('</body>', `${bridge}</body>`);
}

function poweredWebglHtml(): string {
  return `<!doctype html>
<html>
<head>
  <title>Powered WebGL Smoke</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #0f172a; color: #f8fafc; font-family: sans-serif; }
    main { display: grid; gap: 12px; justify-items: center; }
    canvas { width: 160px; height: 96px; border: 1px solid #38bdf8; background: #111827; }
  </style>
</head>
<body>
  <main>
    <h1>Powered WebGL Smoke</h1>
    <canvas id="scene" width="160" height="96"></canvas>
    <p data-testid="powered-status">booting</p>
  </main>
  <script>
    document.createElement('canvas').getContext('webgl2');
    const canvas = document.getElementById('scene');
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(16, 20, 128, 56);
    ctx.fillStyle = '#0f172a';
    ctx.font = '18px sans-serif';
    ctx.fillText('OD', 66, 55);
    document.querySelector('[data-testid="powered-status"]').textContent =
      window.crossOriginIsolated ? 'isolated' : 'not-isolated';
  </script>
</body>
</html>`;
}

async function seedDeckArtifact(
  page: Page,
  projectId: string,
  fileName: string,
  title: string,
  slides: string[],
  options: {
    selfHandlesSlideMessages?: boolean;
    mentionsSlideMessageProtocol?: boolean;
    stopsSlideMessagePropagation?: boolean;
    handlesKeyboard?: boolean;
    frameworkDeck?: boolean;
  } = {},
) {
  const slideHtml = slides
    .map((slide, index) => `<section class="slide" data-od-id="slide-${index + 1}"${index === 0 ? '' : ' hidden'}><h1>${slide}</h1></section>`)
    .join('\n');
  const deckHtml = options.frameworkDeck
    ? `<div class="deck-stage" id="deck-stage">${slideHtml}</div>`
    : slideHtml;
  const deckChrome = options.stopsSlideMessagePropagation
    ? '<nav><span id="deck-cur">01</span> / <span id="deck-total">03</span></nav>'
    : '';
  const slideScript =
    options.selfHandlesSlideMessages || options.stopsSlideMessagePropagation || options.handlesKeyboard
    ? `<script>
    (() => {
      let active = 0;
      const slides = Array.from(document.querySelectorAll('.slide'));
      function render() {
        slides.forEach((slide, index) => {
          slide.style.display = index === active ? '' : 'none';
          slide.toggleAttribute('hidden', index !== active);
        });
        const cur = document.getElementById('deck-cur');
        const total = document.getElementById('deck-total');
        if (cur) cur.textContent = String(active + 1).padStart(2, '0');
        if (total) total.textContent = String(slides.length).padStart(2, '0');
      }
      window.addEventListener('message', (event) => {
        if (!event.data || event.data.type !== 'od:slide') return;
        ${options.stopsSlideMessagePropagation ? 'event.stopImmediatePropagation();' : ''}
        if (event.data.action === 'next') active = Math.min(slides.length - 1, active + 1);
        if (event.data.action === 'prev') active = Math.max(0, active - 1);
        if (event.data.action === 'first') active = 0;
        if (event.data.action === 'last') active = slides.length - 1;
        if (event.data.action === 'go' && typeof event.data.index === 'number') {
          active = Math.max(0, Math.min(slides.length - 1, event.data.index));
        }
        render();
        ${options.stopsSlideMessagePropagation ? '' : "window.parent.postMessage({ type: 'od:slide-state', active, count: slides.length }, '*');"}
      });
      ${
        options.handlesKeyboard
          ? `function onKey(event) {
        if (event.key !== 'ArrowRight') return;
        event.preventDefault();
        active = Math.min(slides.length - 1, active + 1);
        render();
      }
      window.addEventListener('keydown', onKey, true);
      document.addEventListener('keydown', onKey, true);
      document.body.setAttribute('tabindex', '-1');
      document.body.focus();`
          : ''
      }
      render();
      ${options.stopsSlideMessagePropagation ? '' : "window.parent.postMessage({ type: 'od:slide-state', active, count: slides.length }, '*');"}
    })();
    </script>`
    : '';
  const protocolText = options.mentionsSlideMessageProtocol
    ? '<p>Protocol token: od:slide</p>'
    : '';
  const resp = await page.request.post(
    `/api/projects/${projectId}/files`,
    {
      data: {
        name: fileName,
        content: `<!doctype html><html><body>${deckChrome}${deckHtml}${protocolText}${slideScript}</body></html>`,
        artifactManifest: {
          version: 1,
          kind: 'deck',
          title,
          entry: fileName,
          renderer: 'deck-html',
          exports: ['html', 'pdf'],
        },
      },
      timeout: 15_000,
    },
  );
  expect(resp.ok()).toBeTruthy();
}

async function openDesignFile(page: Page, fileName: string) {
  const preview = artifactPreview(page);
  await waitForLoadingToClear(page).catch(() => {});
  const activePath = new URL(page.url()).pathname;
  if (activePath.endsWith(`/files/${encodeURIComponent(fileName)}`)) {
    await expect(preview).toBeVisible();
    return;
  }
  const filePattern = new RegExp(fileName.replace(/\./g, '\\.'), 'i');
  const fileTabButton = page.getByRole('tab', { name: filePattern }).first();
  let tabFound = true;
  try {
    await fileTabButton.waitFor({ state: 'visible', timeout: 5_000 });
  } catch {
    tabFound = false;
  }

  if (tabFound) {
    const isSelected = await fileTabButton.getAttribute('aria-selected');
    if (isSelected !== 'true') {
      await fileTabButton.click();
    }
  } else {
    // #5517 deleted the design-file preview pane and its "Open" button: the
    // Design Files row's primary target opens the file in a workspace tab on
    // a single click, so the preview renders straight away.
    const fileRow = page
      .locator(`[data-testid^="design-file-row-"][data-testid$="${fileName}"]`)
      .first();
    await expect(fileRow).toBeVisible();
    await fileRow.getByRole('button').first().click();
  }
  await expect(preview).toBeVisible();
}

async function waitForLoadingToClear(page: Page) {
  await page.getByText('Loading HiDesign…').waitFor({ state: 'hidden', timeout: T.long });
}

async function expectFileSource(page: Page, projectId: string, fileName: string, snippets: string[]) {
  await expect
    .poll(async () => {
      const resp = await page.request.get(`/api/projects/${projectId}/files/${fileName}`);
      if (!resp.ok()) return false;
      const source = await resp.text();
      return snippets.every((snippet) => source.includes(snippet));
    })
    .toBe(true);
}

async function expectFileSourceExcludes(page: Page, projectId: string, fileName: string, snippets: string[]) {
  await expect
    .poll(async () => {
      const resp = await page.request.get(`/api/projects/${projectId}/files/${fileName}`);
      if (!resp.ok()) return false;
      const source = await resp.text();
      return snippets.every((snippet) => !source.includes(snippet));
    })
    .toBe(true);
}

function inspectorRow(page: Page, label: string) {
  return page.locator('.manual-edit-modal .cc-row').filter({ hasText: label }).first();
}

function inspectorSection(page: Page, title: string) {
  return page.locator('.manual-edit-modal .cc-section').filter({ hasText: title }).first();
}


function tabBySuffix(page: Page, name: string) {
  return page.getByRole('tablist', { name: 'Pages' }).getByRole('tab', { name, exact: true });
}

function manualEditHtml(): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Manual Edit</title>
    <style>
      .responsive-pair { display: flex; gap: 24px; }
      .responsive-pair > div { flex: 1 1 0; min-height: 40px; }
      @media (max-width: 700px) {
        .responsive-pair { flex-direction: column; }
      }
    </style>
  </head>
  <body style="font-family: Inter, system-ui, sans-serif; font-size: 16px; letter-spacing: 0.01em;">
    <main>
      <section data-od-id="responsive-pair" data-od-label="Responsive pair" class="responsive-pair">
        <div data-od-id="pair-a">Left panel</div>
        <div data-od-id="pair-b">Right panel</div>
      </section>
      <section data-od-id="hero" data-od-label="Hero section" style="display:flex;gap:8px;align-items:center;">
        <h1 data-od-id="hero-title" data-od-label="Hero title">Original Hero</h1>
        <a data-od-id="cta" data-od-label="Primary CTA" href="/start">Start now</a>
        <img data-od-id="hero-image" data-od-label="Hero image" src="/hero.png" alt="Hero" style="width:64px;height:64px;">
      </section>
    </main>
  </body>
</html>`;
}

function multiPageMobileHtml(): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>
      body { margin: 0; font-family: sans-serif; }
      main { min-height: 480px; padding: 32px; }
      nav { display: flex; gap: 12px; padding: 16px 32px; }
      [hidden] { display: none !important; }
    </style>
  </head>
  <body>
    <nav aria-label="Mobile navigation">
      <button type="button" data-target-page="home">Home</button>
      <button type="button" data-target-page="profile">Profile</button>
    </nav>
    <main data-testid="mobile-page-home" data-od-id="mobile-page-home" data-page="home">
      <h1>Home page</h1>
    </main>
    <main data-testid="mobile-page-profile" data-od-id="mobile-page-profile" data-page="profile" hidden>
      <h1>Profile page</h1>
    </main>
    <script>
      document.querySelectorAll('[data-target-page]').forEach((button) => {
        button.addEventListener('click', () => {
          const target = button.getAttribute('data-target-page');
          document.querySelectorAll('[data-page]').forEach((page) => {
            page.toggleAttribute('hidden', page.getAttribute('data-page') !== target);
          });
        });
      });
    </script>
  </body>
</html>`;
}

function runtimeRenderedMobileHtml(): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body>
    <div id="app"></div>
    <script>
      const app = document.querySelector('#app');
      const renderToday = () => {
        app.innerHTML =
          '<main data-testid="mobile-page-today" data-od-id="today-screen">' +
            '<h1>Today page</h1>' +
            '<button type="button" data-page-target="profile">Profile</button>' +
          '</main>';
      };
      const renderProfile = () => {
        app.innerHTML =
          '<main data-testid="mobile-page-profile" data-od-id="profile-screen" style="padding:32px">' +
            '<section><h1>Profile page</h1><p>Current page content</p></section>' +
            '<button type="button" data-page-target="today">Today</button>' +
          '</main>';
      };
      document.addEventListener('click', (event) => {
        if (event.target.closest('[data-page-target="profile"]')) renderProfile();
        if (event.target.closest('[data-page-target="today"]')) renderToday();
      });
      renderToday();
    </script>
  </body>
</html>`;
}

function linkedMobilePageHtml(
  heading: string,
  screenId: string,
  href: string,
  linkLabel: string,
): string {
  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body>
    <main data-od-id="${screenId}">
      <h1>${heading}</h1>
      <a href="${href}">${linkLabel}</a>
    </main>
  </body>
</html>`;
}

function deckHtml(): string {
  return `<!doctype html>
<html>
  <body>
    <section class="slide" data-od-id="slide-1"><h1>Slide One</h1></section>
    <section class="slide" data-od-id="slide-2" hidden><h1>Slide Two</h1></section>
    <script>
      let active = 0;
      const slides = Array.from(document.querySelectorAll('.slide'));
      function render() { slides.forEach((slide, index) => { slide.hidden = index !== active; }); }
      window.addEventListener('message', (event) => {
        if (!event.data || event.data.type !== 'od:slide') return;
        if (event.data.action === 'next') active = Math.min(slides.length - 1, active + 1);
        if (event.data.action === 'prev') active = Math.max(0, active - 1);
        render();
        window.parent.postMessage({ type: 'od:slide-state', active, count: slides.length }, '*');
      });
      render();
      window.parent.postMessage({ type: 'od:slide-state', active, count: slides.length }, '*');
    </script>
  </body>
</html>`;
}
