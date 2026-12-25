import { randomUUID } from 'node:crypto';
import { expect, test } from '@/playwright/suite';
import { openProjectFixture, expectAllProjectFilesActive, expectAllProjectFilesInactive, openAllProjectFiles } from '@/playwright/workspace';
import type { Locator, Page, Response } from '@playwright/test';
import { applyStandardMocks, routeSuccessfulRuns, successfulRunEventBody } from '@/playwright/mock-factory';

const CHAT_PANEL_WIDTH_STORAGE_KEY = 'open-design.project.chatPanelWidth';

test.beforeEach(async ({ page }) => {
  await applyStandardMocks(page);
});

test('[P0] workspace tab launcher creates a Browser tab on the reference board home', async ({ page }) => {
  await gotoEntryHome(page);
  await createProject(page, 'Workspace launcher browser tab');
  await expectWorkspaceReady(page);

  await page.getByTestId('workspace-add-tab').click();
  await expect(page.getByTestId('tab-launcher-menu')).toBeVisible();
  await expect(page.getByTestId('tab-launcher-search')).toHaveCount(0);
  await expect(page.getByTestId('tab-launcher-empty')).toHaveCount(0);
  await expect(page.getByTestId('tab-launcher-menu').getByRole('button', { name: /New Browser/i })).toBeFocused();
  // Scope to the launcher menu: the reference-board home now also renders a
  // "New Browser" empty-state CTA (design-files-empty-open-browser), so an
  // unscoped /New Browser/i matches two buttons.
  await page
    .getByTestId('tab-launcher-menu')
    .getByRole('button', { name: /New Browser/i })
    .click();

  const browserTab = page.getByTestId('file-workspace').getByRole('tab', { name: /^Browser\b/i });
  await expect(browserTab).toBeVisible();
  await expect(browserTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: /Design Browser/i })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Reference Board/i })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: /Search references/i })).toBeVisible();
});

test('[P1] workspace tab launcher searches files and opens the selected file preview', async ({ page }) => {
  await gotoEntryHome(page);
  await createProject(page, 'Workspace launcher file search');
  await expectWorkspaceReady(page);

  const projectId = currentProjectId(page);
  await seedProjectFile(page, projectId, 'launcher-alpha.png', TINY_PNG_B64, 'base64');
  await seedProjectFile(page, projectId, 'launcher-beta.png', TINY_PNG_B64, 'base64');
  await page.reload();
  await expectWorkspaceReady(page);

  await openAllProjectFiles(page);
  await expectAllProjectFilesActive(page);

  await page.getByTestId('workspace-add-tab').click();
  const launcher = page.getByTestId('tab-launcher-menu');
  await expect(launcher).toBeVisible();
  await page.getByTestId('tab-launcher-search').fill('launcher-beta');
  const result = page.getByTestId('tab-launcher-result').filter({ hasText: 'launcher-beta.png' });
  await expect(result).toBeVisible();
  await result.click();

  await expect(launcher).toHaveCount(0);
  await expectAllProjectFilesInactive(page);
  await expect(tabBySuffix(page, 'launcher-beta.png')).toHaveAttribute('aria-selected', 'true');
});

test('[P1] keyboard chat panel resize persists after reload', async ({ page }) => {
  // The first-run tutorial would take keyboard focus from the resize handle.
  await page.addInitScript(() => localStorage.setItem('hidesign:vue-guide:v1:e2e-user', 'shown'));
  const projectId = randomUUID();
  const created = await page.request.post('/api/projects', {
    data: { id: projectId, name: 'Chat panel resize persistence', metadata: { kind: 'prototype', nameSource: 'user' } },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { conversationId } = await created.json() as { conversationId: string };
  const conversationPath = `/projects/${projectId}/conversations/${conversationId}`;
  const question = [
    '<question-form id="layout" title="Confirm design requirements">',
    JSON.stringify({ questions: [{ id: 'audience', label: 'Audience', type: 'text', required: true }] }),
    '</question-form>',
  ].join('\n');
  const todoSnapshot = await page.request.put(`/api${conversationPath}/messages/resize-todo-snapshot`, {
    data: {
      role: 'assistant',
      content: question,
      runStatus: 'succeeded',
      createdAt: Date.now(),
      events: [{
        kind: 'tool_use',
        id: 'resize-todo',
        name: 'TodoWrite',
        input: { todos: [{ content: 'Check workspace layout', status: 'pending' }] },
      }, { kind: 'text', text: question }],
    },
  });
  expect(todoSnapshot.ok(), await todoSnapshot.text()).toBeTruthy();

  await page.route(`**/api/projects/${projectId}/linked-dir-access-requests`, (route) => route.fulfill({
    json: {
      requests: [{
        requestId: 'resize-access', projectId, source: 'agent', status: 'pending',
        dir: '/workspace/assets', canonicalDir: '/workspace/assets', reason: null,
        requestedAt: Date.now(), expiresAt: Date.now() + 60_000,
      }],
    },
  }));

  await page.goto(conversationPath, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);

  const handle = page.locator('.split-resize-handle');
  await expect(handle).toBeVisible();

  const initialWidth = await readChatPanelWidth(handle);
  await handle.focus();
  await page.keyboard.press('End');
  let resizedWidth = await readChatPanelWidth(handle);
  if (resizedWidth === initialWidth) {
    await page.keyboard.press('Home');
    resizedWidth = await readChatPanelWidth(handle);
  }
  expect(resizedWidth).not.toBe(initialWidth);

  const savedWidth = await page.evaluate(
    (key) => window.localStorage.getItem(key),
    CHAT_PANEL_WIDTH_STORAGE_KEY,
  );
  expect(savedWidth).toBe(String(resizedWidth));

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  const restoredWidth = await readChatPanelWidth(handle);
  expect(restoredWidth).toBe(resizedWidth);

  const pane = page.locator('.split-chat-slot > .pane');
  const contentWidth = await pane.evaluate(element => element.getBoundingClientRect().width);
  const readVerticalBounds = () => pane.evaluate(element => {
    const { top, bottom, height } = element.getBoundingClientRect();
    return { top, bottom, height };
  });
  const verticalBounds = await readVerticalBounds();
  const approval = page.getByTestId('linked-dir-access-request');
  const form = pane.locator('.chat-log .question-form[data-form-id="layout"]');
  await expectAlignedWithComposer(form);
  await expectAlignedWithComposer(approval);
  await page.getByTestId('design-files-toggle').click();
  await expect(page.getByTestId('file-workspace')).toBeHidden();
  await expect(page.getByRole('button', { name: /Expand design files|展开设计文件/ })).toBeVisible();
  expect(await pane.evaluate(element => element.getBoundingClientRect().width)).toBeGreaterThan(contentWidth);
  await expect(page.locator('.chat-composer-fixed-layer')).toBeVisible();
  expect(await readVerticalBounds()).toEqual(verticalBounds);
  const todoHeader = page.locator('.chat-pinned-todo .op-todo-head');
  await expectAlignedWithComposer(todoHeader);
  await expectAlignedWithComposer(form);
  await expectAlignedWithComposer(approval);
  await page.getByTestId('design-files-toggle').click();
  await expect(page.getByTestId('file-workspace')).toBeVisible();
  expect(await readChatPanelWidth(handle)).toBe(resizedWidth);
  expect(await readVerticalBounds()).toEqual(verticalBounds);

});

test('[P0] @critical project chat Enter sends while Shift+Enter inserts a newline', async ({ page }) => {
  const runRequests = await routeSuccessfulRuns(page, {
    runIdPrefix: 'keyboard-run',
    eventBody: successfulRunEventBody([
      'event: start',
      'data: {"bin":"mock-agent"}',
      '',
      'event: stdout',
      `data: ${JSON.stringify({
        chunk:
          '<artifact identifier="keyboard-artifact" type="text/html" title="Keyboard Artifact"><!doctype html><html><body><main><h1>Keyboard Artifact</h1></main></body></html></artifact>',
      })}`,
      '',
    ]),
  });

  await gotoEntryHome(page);
  await createProject(page, 'Project chat keyboard send');
  await expectWorkspaceReady(page);

  const input = page.getByTestId('chat-composer-input');
  await input.click();
  await input.fill('first line');
  await input.press('Shift+Enter');
  await input.pressSequentially('second line');
  // Lexical renders the soft break as separate block nodes, so the editor's
  // textContent collapses the newline; assert both lines are present rather
  // than an exact "\n"-joined value. The newline reaching the sent message is
  // verified by the `.msg.user` assertions below.
  await expect(input).toContainText('first line');
  await expect(input).toContainText('second line');
  await runRequests.expectNone({ timeout: 100 });

  await Promise.all([
    page.waitForResponse(isCreateRunResponse, { timeout: 5_000 }),
    input.press('Enter'),
  ]);

  await runRequests.expectCount(1);
  await expect(input).toHaveText('');
  await expect(page.locator('.msg.user', { hasText: 'first line' })).toHaveCount(1);
  await expect(page.locator('.msg.user', { hasText: 'second line' })).toHaveCount(1);
  await expect(page.getByRole('tab', { name: /keyboard-artifact\.html/i })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

async function expectAlignedWithComposer(target: Locator) {
  await expect(target).toBeVisible();
  await expect.poll(() => target.evaluate((element) => {
    const input = element.ownerDocument.querySelector('.chat-composer-fixed-layer .composer-input-wrap');
    if (!input) return Number.POSITIVE_INFINITY;
    const bounds = element.getBoundingClientRect();
    const inputBounds = input.getBoundingClientRect();
    return Math.max(
      Math.abs(bounds.left - inputBounds.left),
      Math.abs(bounds.right - inputBounds.right),
    );
  }), { message: `${target} should align with both composer edges` }).toBeLessThanOrEqual(1);
}

async function createProject(
  page: Page,
  projectName: string,
) {
  await openProjectFixture(page, projectName);
}

async function gotoEntryHome(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByText('Loading HiDesign…').waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
  const privacyDialog = page.getByRole('dialog').filter({ hasText: 'Help us improve HiDesign' });
  if (await privacyDialog.isVisible()) {
    await privacyDialog.getByRole('button', { name: /I get it|not now|got it|don't share/i }).click();
    await expect(privacyDialog).toHaveCount(0);
  }
  await expect(page.getByTestId('home-hero')).toBeVisible();
  await expect(page.getByTestId('home-hero-input')).toBeVisible();
}

async function expectWorkspaceReady(page: Page) {
  await expect(page).toHaveURL(/\/projects\//);
  await expect(page.getByText('Loading HiDesign…')).toHaveCount(0);
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  await expect(page.getByTestId('chat-composer-input')).toBeVisible();
  await expect(page.getByTestId('file-workspace')).toBeVisible();
}

const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=';

async function seedProjectFile(
  page: Page,
  projectId: string,
  name: string,
  content: string,
  encoding?: 'base64',
) {
  const response = await page.request.post(`/api/projects/${projectId}/files`, {
    data: {
      name,
      content,
      ...(encoding ? { encoding } : {}),
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
}

async function readChatPanelWidth(handle: Locator): Promise<number> {
  const raw = await handle.getAttribute('aria-valuenow');
  const parsed = Number.parseInt(raw ?? '', 10);
  expect(Number.isFinite(parsed)).toBeTruthy();
  return parsed;
}

function tabBySuffix(page: Page, name: string): Locator {
  return page.getByTestId('file-workspace').getByRole('tab', { name: new RegExp(escapeRegExp(name), 'i') });
}

// Uploaded files can land under a deduplicated name, and #5517 image cards
// carry no visible filename text, so match the row by its `data-testid`
// suffix instead of by rendered text.
function currentProjectId(page: Page): string {
  const url = new URL(page.url());
  const [, projectId] = url.pathname.match(/\/projects\/([^/]+)/) ?? [];
  expect(projectId).toBeTruthy();
  return projectId!;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isCreateRunResponse(resp: Response): boolean {
  const url = new URL(resp.url());
  return url.pathname === '/api/runs' && resp.request().method() === 'POST';
}
