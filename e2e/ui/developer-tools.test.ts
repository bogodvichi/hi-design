import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { T } from '@/timeouts';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { developerToolsApiPath } from '@open-design/contracts';
import type { Route } from '@playwright/test';

test('[P1] conversation directory bar exposes compiled artifact status and opens its registered HTML', async ({ page }, testInfo) => {
  await applyStandardMocks(page);
  const previewServer = createServer((_req, res) => res.end('<h1>Existing Skill preview</h1>'));
  await new Promise<void>(resolve => previewServer.listen(0, '127.0.0.1', resolve));
  const previewAddress = previewServer.address();
  if (!previewAddress || typeof previewAddress === 'string') throw new Error('No preview port');
  const previewUrl = `http://127.0.0.1:${previewAddress.port}/`;
  try {
    const id = randomUUID();
    const created = await page.request.post('/api/projects', {
      data: { id, name: 'Developer tools preview', skillId: null, designSystemId: null, metadata: { kind: 'prototype' } },
    });
    expect(created.ok()).toBeTruthy();
    const { conversationId } = await created.json() as { conversationId: string };
    expect(conversationId).toBeTruthy();
    const conversationPath = `/projects/${id}/conversations/${conversationId}`;
    const runId = randomUUID(), userId = randomUUID(), assistantId = randomUUID();
    const messages = `/api/projects/${id}/conversations/${conversationId}/messages`;
    const user = await page.request.put(`${messages}/${userId}`, { data: {
      id: userId, role: 'user', content: 'Long internal build instructions preserved for inspection.', developmentAction: 'build',
    } });
    expect(user.ok()).toBeTruthy();
    const assistant = await page.request.put(`${messages}/${assistantId}`, { data: {
      id: assistantId, role: 'assistant', content: 'Compiled the existing frontend with its original mock configuration.', runId, runStatus: 'succeeded',
      producedFiles: ['index.html', 'preview-dist/index.html'].map(name => ({
        name, path: name, type: 'file', size: 100, mtime: Date.now(), kind: 'html', mime: 'text/html',
      })),
    } });
    expect(assistant.ok()).toBeTruthy();
    for (const [name, content] of [
      ['index.html', '<h1>Source project</h1>'],
      ['preview-dist/index.html', '<!doctype html><h1>Compiled preview</h1><button onclick="this.textContent=1">0</button>'],
    ]) {
      const saved = await page.request.post(`/api/projects/${id}/files`, { data: { name, content } });
      expect(saved.ok()).toBeTruthy();
    }
    const api = developerToolsApiPath(id, conversationId);
    const preparing = await page.request.post(api, {
      headers: { Origin: new URL(created.url()).origin },
      data: { action: 'prompt-build' },
    });
    expect(preparing.ok()).toBeTruthy();
    const buildId = (await preparing.json()).status.build.id;
    const captured = await page.request.post(api, { data: { action: 'begin-build', buildId, file: 'preview-dist/index.html', sourceFile: 'index.html', runId } });
    expect(captured.ok()).toBeTruthy();
    const compiled = await page.request.post(api, { data: { action: 'build-complete', buildId, file: 'preview-dist/index.html', runId } });
    expect(compiled.ok()).toBeTruthy();
    await page.goto(conversationPath);
    const trigger = page.locator('.composer-working-dir-row').getByRole('button', { name: 'Developer tools' });
    await expect(trigger).toBeVisible({ timeout: T.long });
    const result = page.getByTestId('development-results');
    const editedFiles = page.getByTestId('file-ops-summary');
    const compiledRow = result.getByTestId('file-ops-row-preview-dist/index.html');
    const editedRow = editedFiles.getByTestId('file-ops-row-index.html');
    await expect(compiledRow.getByText('Compiled', { exact: true })).toBeVisible({ timeout: T.long });
    await expect(editedRow.getByText('Edited', { exact: true })).toBeVisible();
    await expect(result.getByRole('list')).toHaveCount(0);
    await expect(editedFiles.getByRole('list')).toHaveCount(0);
    const compiledName = compiledRow.locator('.file-ops-row-path');
    const editedName = editedRow.locator('.file-ops-row-path');
    await expect(editedName).toBeVisible();
    await expect(editedFiles.getByTestId('file-ops-row-preview-dist/index.html')).toHaveCount(0);
    for (const property of ['font-family', 'font-size', 'font-weight']) {
      const value = await editedName.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name), property);
      await expect(compiledName).toHaveCSS(property, value);
    }
    for (const row of [editedRow, compiledRow]) {
      const idleFill = await row.evaluate(element => getComputedStyle(element).backgroundColor);
      const main = row.locator('.file-ops-row-main');
      await expect(main).toHaveCSS('height', '50px');
      await main.hover();
      await expect(row.getByRole('button')).toHaveCount(1);
      await expect(row).not.toHaveCSS('background-color', idleFill);
      await expect(main).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      const insets = await row.evaluate(element => {
        const card = element.closest('.file-ops')!;
        const rowRect = element.getBoundingClientRect();
        const cardRect = card.getBoundingClientRect();
        const style = getComputedStyle(card);
        return {
          left: rowRect.left - cardRect.left - parseFloat(style.borderLeftWidth),
          right: cardRect.right - rowRect.right - parseFloat(style.borderRightWidth),
        };
      });
      expect(insets.left).toBeCloseTo(0);
      expect(insets.right).toBeCloseTo(0);
    }
    await expect(result.getByRole('link', { name: 'Download' })).toHaveAttribute('href', `/api/projects/${id}/raw/preview-dist/index.html`);
    await expect(page.getByText('Compiled the existing frontend with its original mock configuration.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'View execution instructions' })).toHaveAttribute('aria-expanded', 'false');
    const openCompiled = compiledRow.getByRole('button', { name: 'preview-dist/index.html', exact: true });
    await expect(openCompiled).toBeEnabled({ timeout: T.long });
    await result.screenshot({ path: testInfo.outputPath('compiled-result-card.png') });
    const attached = await page.request.post(api, { data: { action: 'attach-preview', url: previewUrl, runId } });
    expect(attached.ok()).toBeTruthy();
    await page.goto(conversationPath);
    await expect(result).toContainText(previewUrl, { timeout: T.long });
    await expect(result.getByText('Preview and compiled results from this turn')).toBeVisible();
    await expect(result.getByRole('listitem')).toHaveCount(2);
    await expect(openCompiled).toBeEnabled({ timeout: T.long });
    const rowRect = await page.locator('.composer-working-dir-row').boundingBox();
    const triggerRect = await trigger.boundingBox();
    expect(triggerRect!.x + triggerRect!.width).toBeLessThanOrEqual(rowRect!.x + rowRect!.width + 1);
    await expect(page.locator('[data-composer-surface-part="input"]').getByRole('button', { name: 'Developer tools' })).toHaveCount(0);
    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Developer tools' });
    await menu.hover();
    const selectedBackground = await trigger.evaluate(button => {
      const swatch = document.createElement('span');
      swatch.style.backgroundColor = 'var(--bg-subtle)';
      button.append(swatch);
      const color = getComputedStyle(swatch).backgroundColor;
      swatch.remove();
      return color;
    });
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(trigger).toHaveCSS('background-color', selectedBackground);
    await expect(menu.getByRole('region', { name: 'Compiled delivery' }).getByRole('status')).toHaveText('Compiled');
    await expect(menu.getByRole('menuitem', { name: 'Compiled artifact' })).toHaveAccessibleDescription('preview-dist/index.html');
    await expect(menu.getByRole('menuitem', { name: 'Local preview service' })).toHaveAccessibleDescription(previewUrl);
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    const frame = page.frameLocator('[data-testid="artifact-preview-frame"]:visible, [data-testid="artifact-preview-frame-srcdoc"]:visible, [data-testid="artifact-preview-frame-url-load"]:visible');
    const compiledTab = page.getByRole('tab', { name: 'preview-dist/index.html', exact: true });
    if (await compiledTab.isVisible()) await compiledTab.getByRole('button', { name: 'Close tab' }).click();
    await expect(compiledTab).toHaveCount(0);
    const runStatusUrl = (url: URL) => url.pathname === api && url.searchParams.has('runId');
    const holdStatus = async (check: () => Promise<void>) => {
      let releaseStatus!: () => void;
      const pendingStatus = new Promise<void>(resolve => { releaseStatus = resolve; });
      const hold = async (route: Route) => {
        await pendingStatus;
        await route.continue();
      };
      await page.route(runStatusUrl, hold);
      try { await check(); }
      finally {
        releaseStatus();
        if (!page.isClosed()) await page.unroute(runStatusUrl, hold);
      }
    };
    await holdStatus(async () => {
      await openCompiled.click();
      await expect(openCompiled).toHaveAttribute('aria-busy', 'true');
      await expect(openCompiled).toHaveCSS('cursor', 'progress');
      await expect(openCompiled.locator('.icon-spin')).toBeVisible();
      await expect(compiledRow.getByText('Checking', { exact: true })).toHaveCount(0);
      await result.screenshot({ path: testInfo.outputPath('development-result-opening.png') });
    });
    await expect(frame.getByRole('heading', { name: 'Compiled preview' })).toBeVisible();
    await frame.getByRole('button', { name: '0' }).click();
    await expect(frame.getByRole('button', { name: '1' })).toBeVisible();
    await editedRow.getByRole('button', { name: 'index.html', exact: true }).click();
    await expect(frame.getByRole('heading', { name: 'Source project' })).toBeVisible();
    await holdStatus(async () => {
      await openCompiled.click();
      await expect(frame.getByRole('button', { name: '1' })).toBeVisible();
      await expect(openCompiled).not.toHaveAttribute('aria-busy', 'true');
    });
    await trigger.click();
    await page.screenshot({ path: testInfo.outputPath('developer-tools-ready.png') });
    const disconnected = page.waitForResponse(response => new URL(response.url()).pathname === api && response.request().method() === 'POST');
    await page.getByRole('menuitem', { name: 'Disconnect preview' }).click();
    expect((await disconnected).ok()).toBeTruthy();
    await page.goto(conversationPath);
    await expect(openCompiled).toBeEnabled({ timeout: T.long });
    await expect(result.getByRole('button', { name: previewUrl, exact: true })).toBeDisabled();
    expect((await page.request.get(previewUrl)).ok()).toBeTruthy();

    // Keep the click real while isolating the follow-up Agent run.
    await page.route('**/api/runs', async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fulfill({ status: 409, json: { error: 'Agent run is outside this test' } });
    });
    await trigger.click();
    const beforeClick = await page.request.get(api);
    expect((await beforeClick.json()).status.build).toMatchObject({ id: buildId, status: 'ready' });
    const clicked = page.waitForResponse(response => new URL(response.url()).pathname === api
      && response.request().method() === 'POST' && response.request().postDataJSON()?.action === 'prompt-build');
    await menu.getByRole('menuitem', { name: 'Recompile' }).click();
    const compiling = await clicked;
    expect(compiling.ok(), await compiling.text()).toBeTruthy();
    expect((await compiling.json()).status.build).toMatchObject({ id: expect.not.stringMatching(buildId), status: 'building' });
  } finally { await new Promise<void>(resolve => previewServer.close(() => resolve())); }
});

test('[P1] historical compiled results follow updates to their own file', async ({ page }, testInfo) => {
  await applyStandardMocks(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  const taskId = randomUUID();
  const created = await page.request.post('/api/projects', {
    data: { id: taskId, name: '设备运维工作台', skillId: null, designSystemId: null, metadata: { kind: 'prototype' } },
  });
  expect(created.ok()).toBeTruthy();
  const { conversationId } = await created.json() as { conversationId: string };
  const conversationPath = `/projects/${taskId}/conversations/${conversationId}`;
  const messages = `/api${conversationPath}/messages`;
  const api = developerToolsApiPath(taskId, conversationId);
  const origin = new URL(created.url()).origin;
  const original = 'preview-dist/index.html';
  const replacement = 'preview-dist/device-review.html';
  const source = 'index.html';

  const write = async (name: string, content: string) => {
    const saved = await page.request.post(`/api/projects/${taskId}/files`, { data: { name, content } });
    expect(saved.ok(), await saved.text()).toBeTruthy();
  };
  const compile = async (file: string, title: string) => {
    const runId = randomUUID(), messageId = randomUUID();
    const message = await page.request.put(`${messages}/${messageId}`, {
      data: { id: messageId, role: 'assistant', content: title, runId, runStatus: 'succeeded' },
    });
    expect(message.ok()).toBeTruthy();
    const started = await page.request.post(api, { headers: { Origin: origin }, data: { action: 'prompt-build' } });
    expect(started.ok(), await started.text()).toBeTruthy();
    const buildId = (await started.json()).status.build.id;
    const begun = await page.request.post(api, { data: { action: 'begin-build', buildId, file, sourceFile: source, runId } });
    expect(begun.ok(), await begun.text()).toBeTruthy();
    await write(file, `<!doctype html><h1>${title}</h1>`);
    const finished = await page.request.post(api, {
      data: { action: 'build-complete', buildId, file, sourceFile: source, runId },
    });
    expect(finished.ok(), await finished.text()).toBeTruthy();
  };

  await write(source, '<h1>设备详情初稿</h1>');
  await compile(original, '设备详情初版');
  await page.goto(conversationPath);
  const results = page.getByTestId('development-results');
  const firstResult = results.first();
  const firstFile = firstResult.getByRole('button', { name: original, exact: true });
  const firstTitle = firstResult.locator('.file-ops-head .file-ops-label');
  const compiledArtifactTitle = /^(已编译|Compiled)$/;
  const updated = /^(已更新|Updated)$/;
  const stale = /^(编译可更新|Update available)$/;
  const missing = /^(文件已移除|File removed)$/;
  const statusInset = (label: RegExp) => firstResult.getByText(label).evaluate(element =>
    element.closest('[data-testid="development-results"]')!.getBoundingClientRect().right - element.getBoundingClientRect().right,
  );
  const frame = page.frameLocator('[data-testid="artifact-preview-frame"]:visible, [data-testid="artifact-preview-frame-srcdoc"]:visible, [data-testid="artifact-preview-frame-url-load"]:visible');
  await expect(firstFile).toBeEnabled({ timeout: T.long });
  await expect(firstTitle).toHaveText(compiledArtifactTitle);
  await firstFile.click();
  await expect(frame.getByRole('heading', { name: '设备详情初版' })).toBeVisible();

  await write(source, '<h1>设备详情新增告警</h1>');
  await compile(original, '设备详情新版');
  await expect(firstFile).toHaveAccessibleDescription(updated, { timeout: T.long });
  await expect(firstTitle).toHaveText(compiledArtifactTitle);
  await expect(firstFile).toBeEnabled();
  await page.mouse.move(0, 0);
  await expect(firstResult.getByText(updated)).toHaveCSS('opacity', '1');
  const updatedInset = await statusInset(updated);
  await firstResult.screenshot({ path: testInfo.outputPath('01-recompiled-same-path.png') });
  await firstFile.hover();
  await expect(firstResult.getByText(updated)).toHaveCSS('opacity', '0');
  await expect(firstFile).toHaveAccessibleDescription(updated);
  const download = firstResult.getByRole('link', { name: /^(下载|Download)$/ });
  const rawFile = `/api/projects/${taskId}/raw/${original}`;
  await expect(download).toHaveAttribute('href', rawFile);
  expect(await (await page.request.get(rawFile)).text()).toContain('设备详情新版');
  await firstFile.click();
  await expect(frame.getByRole('heading', { name: '设备详情新版' })).toBeVisible();

  await write(source, '<h1>设备详情待编译</h1>');
  // Return focus to the app after the external edit and check the refreshed result.
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(firstFile).toHaveAccessibleDescription(stale, { timeout: T.long });
  await expect(firstTitle).toHaveText(compiledArtifactTitle);
  await expect(firstFile).toBeEnabled();
  await page.mouse.move(0, 0);
  await expect(firstResult.getByText(stale)).toHaveCSS('opacity', '1');
  const staleInset = await statusInset(stale);
  await firstResult.screenshot({ path: testInfo.outputPath('02-recompile-available.png') });
  await firstFile.hover();
  await expect(firstResult.getByText(stale)).toHaveCSS('opacity', '0');
  await expect(download).toHaveCSS('opacity', '1');

  await compile(replacement, '从新路径导出的设备详情');
  await page.goto(conversationPath, { waitUntil: 'domcontentloaded' });
  await expect(results).toHaveCount(3, { timeout: T.long });
  const replacementResult = results.last();
  await expect(replacementResult.getByRole('button', { name: replacement, exact: true })).toBeEnabled();
  await expect(firstFile).toBeEnabled();
  await expect(firstFile).toHaveAccessibleDescription(stale);
  await expect(replacementResult.locator('.file-ops-head .file-ops-label')).toHaveText(compiledArtifactTitle);
  await expect(firstResult.getByText(replacement, { exact: true })).toHaveCount(0);
  await expect(replacementResult.getByText(original, { exact: true })).toHaveCount(0);
  await page.mouse.move(0, 0);
  await firstResult.screenshot({ path: testInfo.outputPath('03a-original-path.png') });
  await replacementResult.screenshot({ path: testInfo.outputPath('03b-new-path.png') });

  const removed = await page.request.delete(rawFile);
  expect(removed.ok(), await removed.text()).toBeTruthy();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(firstFile).toHaveAccessibleDescription(missing, { timeout: T.long });
  await expect(firstTitle).toHaveText(compiledArtifactTitle);
  await expect(firstFile).toBeDisabled();
  await expect(firstFile).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(download).toHaveCount(0);
  await firstFile.hover();
  await expect(firstResult.getByText(missing)).toHaveCSS('opacity', '1');
  const missingInset = await statusInset(missing);
  expect(updatedInset).toBeCloseTo(missingInset, 0);
  expect(staleInset).toBeCloseTo(missingInset, 0);
  await page.mouse.move(0, 0);
  await firstResult.screenshot({ path: testInfo.outputPath('04-file-removed.png'), animations: 'disabled' });
});
