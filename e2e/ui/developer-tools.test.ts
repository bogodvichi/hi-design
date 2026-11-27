import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { randomUUID } from 'node:crypto';
import { developerToolsApiPath } from '@open-design/contracts';

test('[P1] conversation directory bar exposes compiled artifact status and opens its registered HTML', async ({ page }, testInfo) => {
  await applyStandardMocks(page);
  const id = randomUUID();
  const created = await page.request.post('/api/projects', {
    data: { id, name: 'Developer tools preview', skillId: null, designSystemId: null, metadata: { kind: 'prototype' } },
  });
  expect(created.ok()).toBeTruthy();
  const { conversationId } = await created.json() as { conversationId: string };
  expect(conversationId).toBeTruthy();
  for (const [name, content] of [
    ['index.html', '<h1>Source project</h1>'],
    ['preview-dist/index.html', '<!doctype html><h1>Compiled preview</h1><button onclick="this.textContent=1">0</button>'],
  ]) {
    const saved = await page.request.post(`/api/projects/${id}/files`, { data: { name, content } });
    expect(saved.ok()).toBeTruthy();
  }
  const api = developerToolsApiPath(id, conversationId);
  const preparing = await page.request.post(api, { data: { action: 'prompt-build' } });
  expect(preparing.ok()).toBeTruthy();
  const buildId = (await preparing.json()).status.build.id;
  const compiled = await page.request.post(api, { data: { action: 'build-complete', buildId, file: 'preview-dist/index.html' } });
  expect(compiled.ok()).toBeTruthy();
  await page.goto(`/projects/${id}/conversations/${conversationId}`);
  const trigger = page.locator('.composer-working-dir-row').getByRole('button', { name: 'Developer tools' });
  await expect(trigger).toBeVisible();
  const rowRect = await page.locator('.composer-working-dir-row').boundingBox();
  const triggerRect = await trigger.boundingBox();
  expect(triggerRect!.x + triggerRect!.width).toBeLessThanOrEqual(rowRect!.x + rowRect!.width + 1);
  await expect(page.locator('[data-composer-surface-part="input"]').getByRole('button', { name: 'Developer tools' })).toHaveCount(0);
  await trigger.click();
  await expect(page.getByTestId('compiled-artifact-record')).toContainText('Ready');
  await expect(page.getByTestId('compiled-artifact-record')).toContainText('preview-dist/index.html');
  await page.getByRole('menuitem', { name: 'Open compiled artifact' }).click();
  const frame = page.frameLocator('[data-testid="artifact-preview-frame"]:visible, [data-testid="artifact-preview-frame-srcdoc"]:visible, [data-testid="artifact-preview-frame-url-load"]:visible');
  await expect(frame.getByRole('heading', { name: 'Compiled preview' })).toBeVisible();
  await trigger.click();
  await page.screenshot({ path: testInfo.outputPath('developer-tools-ready.png') });
});
