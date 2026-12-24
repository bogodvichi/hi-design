import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { expectAllProjectFilesActive, openAllProjectFiles } from '@/playwright/workspace';
import { T } from '@/timeouts';

test('[P1] an absolute image path in a saved reply shows the filename, copies the path and previews the image', async ({ page }) => {
  await applyStandardMocks(page);
  await page.addInitScript(() => {
    localStorage.setItem('hidesign:vue-guide:v1:e2e-user', 'shown');
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (text: string) => sessionStorage.setItem('copied', text),
    } });
  });

  const id = `chat-image-${Date.now()}`;
  const api = `/api/projects/${id}`;
  const project = await page.request.post('/api/projects', {
    data: { id, name: '圣诞树', metadata: { kind: 'prototype' }, skillId: null, designSystemId: null },
  });
  expect(project.ok()).toBeTruthy();
  const { conversationId } = await project.json();
  const { resolvedDir } = await (await page.request.get(api)).json();
  expect(resolvedDir).toBeTruthy();

  const name = 'christmas-tree.png';
  const image = await page.request.post(`${api}/files`, {
    data: {
      name,
      encoding: 'base64',
      content: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=',
    },
  });
  expect(image.ok()).toBeTruthy();
  const path = `${resolvedDir}/${name}`;
  const content = `完整路径：  \n\`${path}\``;
  const message = await page.request.put(`${api}/conversations/${conversationId}/messages/assistant-${id}`, {
    data: {
      role: 'assistant', content, runStatus: 'succeeded',
      events: [{ kind: 'text', text: content }], createdAt: Date.now(),
    },
  });
  expect(message.ok()).toBeTruthy();

  await page.goto(`/projects/${id}/conversations/${conversationId}`, { waitUntil: 'domcontentloaded' });
  const chat = page.locator('.msg.assistant .prose-block');
  const link = chat.getByRole('link', { name, exact: true });
  await expect(link).toBeVisible({ timeout: T.long });
  await expect(chat).not.toContainText(resolvedDir);
  await openAllProjectFiles(page);
  await link.hover();
  await expect(page.getByRole('tooltip')).toHaveText(path);
  await chat.getByRole('button').click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied'))).toBe(path);
  await expectAllProjectFilesActive(page);

  await link.click();
  await expect(page.getByRole('tab', { name: /christmas-tree\.png/i })).toHaveAttribute('aria-selected', 'true');
  const preview = page.locator('.image-viewer img:visible').first();
  await expect(preview).toBeVisible();
  await expect.poll(() => preview.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});
