import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { T } from '@/timeouts';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { developerToolsApiPath } from '@open-design/contracts';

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
    const runId = randomUUID(), userId = randomUUID(), assistantId = randomUUID();
    const messages = `/api/projects/${id}/conversations/${conversationId}/messages`;
    const user = await page.request.put(`${messages}/${userId}`, { data: {
      id: userId, role: 'user', content: 'Long internal build instructions preserved for inspection.', developmentAction: 'build',
    } });
    expect(user.ok()).toBeTruthy();
    const assistant = await page.request.put(`${messages}/${assistantId}`, { data: {
      id: assistantId, role: 'assistant', content: 'Compiled the existing frontend with its original mock configuration.', runId, runStatus: 'succeeded',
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
    const attached = await page.request.post(api, { data: { action: 'attach-preview', url: previewUrl, runId } });
    expect(attached.ok()).toBeTruthy();
    await page.goto(`/projects/${id}/conversations/${conversationId}`);
    const trigger = page.locator('.composer-working-dir-row').getByRole('button', { name: 'Developer tools' });
    await expect(trigger).toBeVisible({ timeout: T.long });
    const result = page.getByTestId('development-results');
    await expect(result).toContainText('preview-dist/index.html');
    await expect(result).toContainText(previewUrl);
    await expect(page.getByText('Compiled the existing frontend with its original mock configuration.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'View execution instructions' })).toHaveAttribute('aria-expanded', 'false');
    const openCompiled = result.getByRole('button', { name: 'Open: preview-dist/index.html' });
    await expect(openCompiled).toBeEnabled({ timeout: T.long });
    await page.reload();
    await expect(openCompiled).toBeEnabled({ timeout: T.long });
    const rowRect = await page.locator('.composer-working-dir-row').boundingBox();
    const triggerRect = await trigger.boundingBox();
    expect(triggerRect!.x + triggerRect!.width).toBeLessThanOrEqual(rowRect!.x + rowRect!.width + 1);
    await expect(page.locator('[data-composer-surface-part="input"]').getByRole('button', { name: 'Developer tools' })).toHaveCount(0);
    await trigger.click();
    const compiledRecord = page.getByTestId('compiled-artifact-record');
    await expect(compiledRecord.getByRole('status')).toHaveText('Compiled');
    await expect(compiledRecord).toContainText('preview-dist/index.html');
    await page.keyboard.press('Escape');
    await openCompiled.click();
    const frame = page.frameLocator('[data-testid="artifact-preview-frame"]:visible, [data-testid="artifact-preview-frame-srcdoc"]:visible, [data-testid="artifact-preview-frame-url-load"]:visible');
    await expect(frame.getByRole('heading', { name: 'Compiled preview' })).toBeVisible();
    await trigger.click();
    await page.screenshot({ path: testInfo.outputPath('developer-tools-ready.png') });
    const disconnected = page.waitForResponse(response => new URL(response.url()).pathname === api && response.request().method() === 'POST');
    await page.getByRole('menuitem', { name: 'Disconnect preview' }).click();
    expect((await disconnected).ok()).toBeTruthy();
    await page.reload();
    await expect(openCompiled).toBeEnabled({ timeout: T.long });
    await expect(result.getByRole('button', { name: `Open: ${previewUrl}` })).toBeDisabled();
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
    await page.getByRole('menuitem', { name: /^Compile artifact/ }).click();
    const compiling = await clicked;
    expect(compiling.ok(), await compiling.text()).toBeTruthy();
    expect((await compiling.json()).status.build).toMatchObject({ id: expect.not.stringMatching(buildId), status: 'building' });
  } finally { await new Promise<void>(resolve => previewServer.close(() => resolve())); }
});
