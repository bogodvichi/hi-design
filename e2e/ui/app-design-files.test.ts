import { expect, test } from '@/playwright/suite';
import { PNG } from 'pngjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyStandardMocks, routeAgents } from '@/playwright/mock-factory';
import { openProjectFixture, expectAllProjectFilesActive, openAllProjectFiles } from '@/playwright/workspace';
import type { Locator, Page, Request } from '@playwright/test';
import { automatedUiScenarios } from '@/playwright/resources';
import type { UiScenario } from '@/playwright/resources';
import { T } from '@/timeouts';
import {
  PREVIEW_WHITE_SCREEN_CONFIRMATION_MS,
  PREVIEW_WHITE_SCREEN_TIMEOUT_MS,
} from '@open-design/contracts/runtime/preview-observability';

const STORAGE_KEY = 'open-design:config';
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=';

interface CapturedSafetyEvent {
  event?: string;
  properties?: Record<string, unknown>;
}

test.describe.configure({ timeout: T.xlong });

test.beforeEach(async ({ page }) => {
  await applyStandardMocks(page);
});

const designFileFlows = new Set([
  'design-files-upload',
  'design-files-delete',
  'design-files-tab-persistence',
  'uploaded-image-renders-in-preview',
  'python-source-preview',
]);
const CRITICAL_DESIGN_FILE_SCENARIO_IDS = new Set([
  'design-files-upload',
  'design-files-delete',
  'design-files-tab-persistence',
]);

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

async function captureSafetyTelemetry(page: Page): Promise<CapturedSafetyEvent[]> {
  const events: CapturedSafetyEvent[] = [];
  await page.unroute('**/api/app-config').catch(() => {});
  await page.addInitScript((key) => {
    window.localStorage.setItem(
      key,
      JSON.stringify({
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
      }),
    );
  }, STORAGE_KEY);
  await page.route('**/api/app-config', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      json: {
        config: {
          onboardingCompleted: true,
          agentId: 'mock',
          skillId: null,
          designSystemId: null,
          agentModels: {},
          privacyDecisionAt: 1,
          telemetry: { metrics: true, content: false, artifactManifest: false },
        },
      },
    });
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
    const body = route.request().postData();
    if (body) {
      try {
        events.push(JSON.parse(body) as CapturedSafetyEvent);
      } catch {
        // posthog-js can use non-JSON batch encodings; this witness owns only
        // the direct JSON safety-telemetry transport.
      }
    }
    await route.fulfill({ status: 200, json: { status: 1 } });
  });
  return events;
}

function capturedWhiteScreenEvents(
  events: CapturedSafetyEvent[],
): CapturedSafetyEvent[] {
  return events.filter((event) => event.event === 'client_preview_white_screen');
}

for (const entry of automatedUiScenarios().filter((scenario) => designFileFlows.has(scenario.flow ?? ''))) {
  test(`[${designFileScenarioPriority(entry)}]${criticalDesignFileScenarioTag(entry)} ${entry.id}: ${entry.title}`, async ({ page }) => {
    await routeMockAgents(page);

    await gotoEntryHome(page);
    await createProject(page, entry);
    await expectWorkspaceReady(page);

    if (entry.flow === 'design-files-upload') {
      await runDesignFilesUploadFlow(page);
      return;
    }
    if (entry.flow === 'design-files-delete') {
      await runDesignFilesDeleteFlow(page);
      return;
    }
    if (entry.flow === 'design-files-tab-persistence') {
      await runDesignFilesTabPersistenceFlow(page);
      return;
    }
    if (entry.flow === 'uploaded-image-renders-in-preview') {
      await runUploadedImageRendersInPreviewFlow(page, entry);
      return;
    }
    if (entry.flow === 'python-source-preview') {
      await runPythonSourcePreviewFlow(page, entry);
    }
  });
}

async function createProject(page: Page, entry: UiScenario) {
  await openProjectFixture(page, entry.create.projectName);
}

async function createProjectViaApi(page: Page, name: string): Promise<string> {
  const projectId = `markdown-plan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const response = await page.request.post('/api/projects', {
    data: {
      id: projectId,
      name,
      skillId: null,
      designSystemId: null,
      pendingPrompt: null,
      metadata: { kind: 'prototype' },
    },
  });
  expect(response.ok(), `create project: ${await response.text()}`).toBeTruthy();
  return projectId;
}

test('[P1] shows business files in existing categories without extra file scopes', async ({ page }, testInfo) => {
  const projectId = await createProjectViaApi(page, 'Business files');
  await seedProjectFile(page, projectId, 'demo/package.json', '{"name":"demo","scripts":{"build":"vite build"}}');
  await seedProjectFile(page, projectId, 'demo/main.js', 'document.body.dataset.ready = "true";');
  await seedProjectFile(page, projectId, 'demo/public/icons.svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 120"><path fill="#3564bc" d="M30 96 90 24l60 72z"/></svg>');
  await seedProjectFile(page, projectId, 'sketch-draft.png', TINY_PNG_B64, 'base64');
  await seedProjectFile(page, projectId, 'demo/index.html', '<!doctype html><title>Business result</title><h1>Business result</h1>');
  await page.goto(`/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await openAllProjectFiles(page);
  const panel = page.locator('.df-panel');
  await expect(panel.getByRole('button', { name: 'Deliverables', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'All files', exact: true })).toHaveCount(0);
  await expect(panel.getByText('Runtime resources', { exact: true })).toHaveCount(0);
  await expect(panel.getByTestId('design-files-tab-cat:sketch')).toHaveCount(0);
  await panel.getByTestId('design-files-tab-cat:image').click();
  const svg = designFileRow(page, 'demo/public/icons.svg');
  await expect(svg.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(designFileRow(page, 'sketch-draft.png')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('design-files-images.png') });
  const overlay = svg.getByTestId('design-image-overlay');
  const menu = svg.getByTestId('design-file-menu-demo/public/icons.svg');
  const check = svg.getByRole('checkbox');
  const tabs = panel.getByTestId('design-files-tabs');
  await tabs.hover();
  await expect(overlay).toHaveCSS('opacity', '0');
  const beforeHover = await svg.boundingBox();
  await svg.hover();
  await expect(overlay).toHaveCSS('opacity', '1');
  await expect(overlay).toHaveText('icons.svg');
  await expect(check).toHaveCSS('opacity', '1');
  await expect(check).toHaveCSS('width', '16px');
  await expect(check).toHaveCSS('height', '16px');
  await expect(check).toHaveCSS('border-radius', '4px');
  await expect(check).toHaveCSS('border', '1px solid rgb(189, 189, 189)');
  await expect(check).toHaveCSS('background-color', 'rgb(250, 250, 250)');
  await expect(check).toHaveCSS('box-shadow', 'none');
  await expect(menu).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(menu.locator('svg')).toHaveAttribute('width', '16');
  const titleBox = (await overlay.getByText('icons', { exact: true }).boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.x).toBeGreaterThan(titleBox.x + titleBox.width);
  expect(menuBox.y + menuBox.height / 2).toBeCloseTo(titleBox.y + titleBox.height / 2);
  expect(await svg.boundingBox()).toEqual(beforeHover);
  await page.screenshot({ path: testInfo.outputPath('design-files-image-hover.png') });
  await menu.click();
  const popover = page.getByTestId('design-file-menu-popover');
  await expect(popover).toBeVisible();
  await popover.hover();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(overlay).toHaveCSS('opacity', '1');
  await tabs.getByRole('tab', { selected: true }).click();
  await expect(popover).toHaveCount(0);
  await expect(overlay).toHaveCSS('opacity', '0');
  await svg.hover();
  await check.click();
  await expect(check).toHaveCSS('background-color', 'rgb(53, 53, 53)');
  await expect(check).toHaveCSS('border-color', 'rgb(53, 53, 53)');
  await expect(check.locator('svg')).toHaveCSS('color', 'rgb(250, 250, 250)');
  const box = (await check.boundingBox())!;
  const tick = (await check.locator('svg').boundingBox())!;
  expect(tick.x + tick.width / 2).toBeCloseTo(box.x + box.width / 2);
  expect(tick.y + tick.height / 2).toBeCloseTo(box.y + box.height / 2);
  await tabs.hover();
  await expect(check).toHaveAttribute('aria-checked', 'true');
  await expect(check).toHaveCSS('opacity', '1');
  await expect(overlay).toHaveCSS('opacity', '0');
  const otherCheck = designFileRow(page, 'sketch-draft.png').getByRole('checkbox');
  await expect(otherCheck).toHaveCSS('opacity', '1');
  await page.screenshot({ path: testInfo.outputPath('design-files-checkboxes.png') });
  const bar = (await panel.getByTestId('design-files-batch-bar').boundingBox())!;
  const images = (await panel.getByTestId('design-files-image-masonry').boundingBox())!;
  expect(bar.x).toBeCloseTo(images.x);
  expect(bar.x + bar.width).toBeCloseTo(images.x + images.width);
  await check.click();
  await expect(otherCheck).toHaveCSS('opacity', '0');
  await panel.getByRole('button', { name: /Vector|矢量图/ }).click();
  await expect(designFileRow(page, 'sketch-draft.png')).toHaveCount(0);
  await expect(svg).toBeVisible();
  await panel.getByTestId('design-files-tab-cat:code').click();
  await expect(panel.getByText('demo/main', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('business-files.png') });
  const resource = await page.request.get(`/api/projects/${projectId}/raw/demo/main.js`);
  expect(await resource.text()).toContain('dataset.ready');
});

test('[P1] reopens a working preview while keeping bound resources out of the file UI', async ({ page, toolsDev }, testInfo) => {
  const taskId = await createProjectViaApi(page, 'Pinned runtime resources');
  const root = path.join(toolsDev.dataDir, 'projects', taskId, '.od-skills/demo');
  await mkdir(root, { recursive: true });
  await writeFile(path.join(root, 'SKILL.md'), '# Runtime resource');
  await writeFile(path.join(root, 'runtime.js'), 'document.querySelector("h1").textContent = "Resource loaded";');
  await seedProjectFile(page, taskId, 'app/index.html', '<!doctype html><title>Bound resource</title><h1>Waiting</h1><script src="../.od-skills/demo/runtime.js"></script>');
  // Model platform staging; the file UI has no dependency-management step.
  const binding = await page.request.post(`/api/projects/${taskId}/dependencies`, { data: { root: '.od-skills/demo' } });
  expect(binding.ok()).toBeTruthy();
  const uiDependencyRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/dependencies')) uiDependencyRequests.push(request.url());
  });
  await page.goto(`/projects/${taskId}`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await openAllProjectFiles(page);
  const panel = page.locator('.df-panel');
  await expect(panel.getByText('Runtime resources', { exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Pin resource', exact: true })).toHaveCount(0);
  await expect(panel.getByText('app/index', { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('design-files.png') });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  expect(uiDependencyRequests).toEqual([]);
  const response = await page.request.get(`/api/projects/${taskId}/dependencies`);
  expect((await response.json()).dependencies).toHaveLength(1);
  const preview = await (await page.request.get(`/api/projects/${taskId}/preview-url?file=app/index.html`)).json();
  await page.goto(preview.url, { waitUntil: 'load' });
  await expect(page.getByRole('heading', { name: 'Resource loaded' })).toBeVisible();
  const files = await (await page.request.get(`/api/projects/${taskId}/files`)).json();
  expect(files.files.map((file: { name: string }) => file.name)).toEqual(['app/index.html']);
});

async function gotoEntryHome(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await waitForLoadingToClear(page);
  const privacyDialog = page.getByRole('dialog').filter({ hasText: 'Help us improve HiDesign' });
  if (await privacyDialog.isVisible()) {
    await privacyDialog.getByRole('button', { name: /I get it|not now|got it|don't share/i }).click();
    await expect(privacyDialog).toHaveCount(0);
  }
  await expect(page.getByTestId('home-hero')).toBeVisible();
  await expect(page.getByTestId('home-hero-input')).toBeVisible();
}

async function expectWorkspaceReady(page: Page) {
  await waitForLoadingToClear(page);
  await expect(page).toHaveURL(/\/projects\//);
  await expect(page.getByTestId('chat-composer')).toBeVisible();
  await expect(page.getByTestId('chat-composer-input')).toBeVisible();
  await expect(page.getByTestId('file-workspace')).toBeVisible();
}

async function getCurrentProjectContext(page: Page): Promise<{ projectId: string; conversationId: string }> {
  const current = new URL(page.url());
  const [, projects, projectId, maybeConversations, conversationId] = current.pathname.split('/');
  if (projects !== 'projects' || !projectId) {
    throw new Error(`unexpected project route: ${current.pathname}`);
  }
  if (maybeConversations === 'conversations' && conversationId) {
    return { projectId, conversationId };
  }

  const response = await page.request.get(`/api/projects/${projectId}/conversations`);
  expect(response.ok()).toBeTruthy();
  const { conversations } = (await response.json()) as {
    conversations: Array<{ id: string; updatedAt: number }>;
  };
  const active = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!active) throw new Error(`no conversations found for project ${projectId}`);
  return { projectId, conversationId: active.id };
}

async function seedProjectFile(
  page: Page,
  projectId: string,
  name: string,
  content: string,
  encoding?: 'base64',
  artifactManifest?: Record<string, unknown>,
) {
  const response = await page.request.post(
    `/api/projects/${projectId}/files`,
    {
      data: {
        name,
        content,
        ...(encoding ? { encoding } : {}),
        ...(artifactManifest ? { artifactManifest } : {}),
      },
      timeout: 15_000,
    },
  );
  expect(response.ok()).toBeTruthy();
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

async function listProjectFilesFromApi(
  page: Page,
  projectId: string,
): Promise<Array<{ name: string; kind: string }>> {
  const response = await page.request.get(`/api/projects/${projectId}/files`);
  expect(response.ok()).toBeTruthy();
  const { files } = (await response.json()) as { files: Array<{ name: string; kind: string }> };
  return files;
}

async function expectProjectFileToContain(
  page: Page,
  projectId: string,
  fileName: string,
  expected: string,
) {
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/projects/${projectId}/files/${fileName}`);
      if (!response.ok()) return '';
      return response.text();
    }, { timeout: 15_000 })
    .toContain(expected);
}

async function readProjectFileText(page: Page, projectId: string, fileName: string): Promise<string> {
  const response = await page.request.get(`/api/projects/${projectId}/files/${fileName}`);
  expect(response.ok()).toBeTruthy();
  return response.text();
}

async function expectScenarioFiles(
  page: Page,
  entry: UiScenario,
  projectId: string,
) {
  if (!entry.expectedFiles?.length) return;
  const files = await listProjectFilesFromApi(page, projectId);
  for (const expectedFile of entry.expectedFiles) {
    const actual = files.find((file) => file.name === expectedFile.name);
    expect(actual, `missing expected file ${expectedFile.name}`).toBeDefined();
    if (expectedFile.kind) {
      expect(actual?.kind).toBe(expectedFile.kind);
    }
    if (expectedFile.previewText) {
      await expectProjectFileToContain(page, projectId, expectedFile.name, expectedFile.previewText);
    }
  }
}

async function expectScenarioPreviewText(page: Page, entry: UiScenario) {
  if (!entry.expectedPreviewText) return;
  const frame = page.frameLocator('[data-testid="artifact-preview-frame"]');
  await expect(frame.getByText(entry.expectedPreviewText, { exact: false })).toBeVisible();
}

async function expectScenarioProjectState(
  page: Page,
  entry: UiScenario,
  projectId: string,
) {
  await expectScenarioFiles(page, entry, projectId);
  await expectScenarioPreviewText(page, entry);
}

async function expectProjectFilesToIncludeSuffixes(
  page: Page,
  projectId: string,
  suffixes: string[],
) {
  await expect
    .poll(async () => {
      const names = (await listProjectFilesFromApi(page, projectId)).map((file) => file.name);
      return suffixes.every((suffix) => names.some((name) => name.endsWith(suffix)));
    })
    .toBe(true);
}

async function waitForSingleSketchFile(page: Page, projectId: string): Promise<string> {
  let sketchName = '';
  await expect
    .poll(async () => {
      const sketches = (await listProjectFilesFromApi(page, projectId))
        .filter((file) => file.kind === 'sketch' && file.name.endsWith('.sketch.json'));
      sketchName = sketches[0]?.name ?? '';
      return sketches.length;
    }, { timeout: 15_000 })
    .toBe(1);
  return sketchName;
}

async function selectComposerSessionMode(page: Page, modeTitle: 'Ask mode' | 'Plan mode' | 'Design mode') {
  // #5517 composer mode picker: Ask maps to the real `chat` session mode.
  const modeId = modeTitle === 'Ask mode' ? 'chat' : modeTitle === 'Plan mode' ? 'plan' : 'design';
  const modeName = modeTitle.replace(' mode', '');
  const trigger = page.getByTestId('chat-composer').getByTestId('composer-mode-trigger');
  await expect(trigger).toBeVisible();
  await trigger.click();

  const menu = page.getByTestId('composer-mode-menu');
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId('composer-mode-menu-chat')).toBeVisible();
  await expect(menu.getByTestId('composer-mode-menu-plan')).toBeVisible();
  await expect(menu.getByTestId('composer-mode-menu-design')).toBeVisible();
  await menu.getByTestId(`composer-mode-menu-${modeId}`).click();
  await expect(trigger).toHaveAttribute('aria-label', `Mode: ${modeName}`);
}

async function openDesignFile(page: Page, fileName: string) {
  const fileTab = page.getByRole('tab', { name: new RegExp(fileName.replace(/\./g, '\\.'), 'i') });
  if (await fileTab.isVisible()) {
    if (await fileTab.getAttribute('aria-selected') !== 'true') {
      await fileTab.click();
    }
    await expect(fileTab).toHaveAttribute('aria-selected', 'true');
    return;
  }

  await openAllProjectFiles(page);
  const fileRow = await revealDesignFileRow(page, fileName);
  // #5517 deleted the preview pane and its Open button: a single click on the
  // row's primary target opens the file in a workspace tab.
  await fileRow.getByRole('button').first().click();
  await expect(fileTab).toHaveAttribute('aria-selected', 'true');
}

// Match by path suffix because uploads may be renamed and image captions omit directories.
function designFileRow(page: Page, fileName: string): Locator {
  return page.locator(`[data-testid^="design-file-row-"][data-testid$="${fileName}"]`).first();
}

// #5517 groups the panel behind per-category tabs, so a file is only listed
// while its own category tab is active. Land on the row the way a user would:
// look under the default category, otherwise page through the tab bar.
async function revealDesignFileRow(page: Page, fileName: string): Promise<Locator> {
  const row = designFileRow(page, fileName);
  if (await row.isVisible().catch(() => false)) return row;
  const categoryTabs = page.getByTestId('design-files-tabs').getByRole('tab');
  const count = await categoryTabs.count();
  for (let index = 0; index < count; index += 1) {
    await categoryTabs.nth(index).click();
    if (await row.isVisible().catch(() => false)) return row;
  }
  await expect(row).toBeVisible();
  return row;
}

async function waitForLoadingToClear(page: Page) {
  await page.getByText('Loading HiDesign…').waitFor({ state: 'hidden', timeout: T.long });
}

async function expectVisibleAcrossAnimationFrames(locator: Locator) {
  await expect(locator).toBeVisible();
  const stayedVisible = await locator.evaluate(async (element) => {
    const isVisible = () => {
      const style = window.getComputedStyle(element);
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number(style.opacity) > 0 &&
        element.getClientRects().length > 0
      );
    };

    for (let frame = 0; frame < 3; frame += 1) {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      if (!isVisible()) return false;
    }
    return true;
  });
  expect(stayedVisible).toBe(true);
}

async function waitForObservedActivityQuiescence(
  page: Page,
  currentEpoch: () => number,
  recentActivity: () => readonly string[],
  label: string,
) {
  const deadline = Date.now() + T.short;
  let observedEpoch = currentEpoch();
  while (Date.now() < deadline) {
    const completed = await page.evaluate(
      ({ frameCount, timeoutMs }) => new Promise<boolean>((resolve) => {
        let frames = 0;
        const watchdog = window.setTimeout(() => resolve(false), timeoutMs);
        const next = () => {
          frames += 1;
          if (frames >= frameCount) {
            window.clearTimeout(watchdog);
            resolve(true);
            return;
          }
          window.requestAnimationFrame(next);
        };
        window.requestAnimationFrame(next);
      }),
      { frameCount: 36, timeoutMs: Math.max(1, deadline - Date.now()) },
    );
    if (!completed) break;
    const nextEpoch = currentEpoch();
    if (nextEpoch === observedEpoch) return;
    observedEpoch = nextEpoch;
  }
  throw new Error(
    `${label} did not settle within ${T.short}ms; recent activity: ${recentActivity().slice(-12).join(', ')}`,
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function runUploadedImageRendersInPreviewFlow(page: Page, entry: UiScenario) {
  const { projectId } = await getCurrentProjectContext(page);
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=',
    'base64',
  );
  await page.getByTestId('design-files-upload-input').setInputFiles({
    name: 'brand.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });
  await expect(page.getByRole('tab', { name: /brand\.png/i })).toBeVisible();

  const uploadedImage = await page.request.get(
    `/api/projects/${encodeURIComponent(projectId)}/raw/brand.png`,
  );
  expect(uploadedImage.ok(), `uploaded image: ${await uploadedImage.text()}`).toBeTruthy();
  expect(uploadedImage.headers()['content-type']).toContain('image/png');

  await seedHtmlArtifact(
    page,
    projectId,
    'image-preview.html',
    // Generated pages commonly use site-root paths. Before the preview asset
    // normalization fix, this resolved against the HiDesign app origin and
    // left the uploaded image broken even though its project raw URL was valid.
    '<!doctype html><html><body><main><h1>Image Preview</h1><img alt="Brand logo" src="/brand.png"></main></body></html>',
  );
  await page.reload();
  await expectWorkspaceReady(page);
  await openDesignFile(page, 'image-preview.html');

  const image = page.frameLocator('[data-testid="artifact-preview-frame"]').getByRole('img', { name: 'Brand logo' });
  await expect(image).toBeVisible();
  await expect
    .poll(async () => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0))
    .toBe(true);
  await expectScenarioProjectState(page, entry, projectId);
}

test('[P1] inspect SVG icon pixels and compare actual sizes on different backgrounds', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const id = await openProjectFixture(page, 'SVG output pixels');
  const name = 'pixel-icon.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="-16 -16 32 32">
    <path id="house" d="M-12 -1L0 -12l12 11v13H4V4H-4v8h-8Z" stroke="#356bbe" fill="none" stroke-width="2" stroke-linejoin="round"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const zoom = viewer.getByRole('combobox', { name: '画布缩放百分比' });
  const setZoom = async (n: number) => { await zoom.fill(String(n)); await zoom.press('Enter'); };
  const output = viewer.getByRole('region', { name: '输出预览' });
  const previewZoom = async (label: string) => {
    await output.getByRole('combobox', { name: /^预览倍率/ }).click();
    await page.getByRole('option', { name: label, exact: true }).click();
  };
  const pixels = viewer.locator('[data-svg-pixel-grid]');
  const shot = (file: string) => viewer.screenshot({ path: testInfo.outputPath(file), style: 'nextjs-portal { display:none }' });
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await setZoom(3200);
  await button('绘图辅助').click();
  const grid = viewer.getByRole('switch', { name: '像素网格' });
  await expect(grid).not.toBeChecked();
  await grid.check();
  await expect(viewer.getByRole('switch', { name: '坐标网格' })).not.toBeChecked();
  await expect(viewer.getByRole('switch', { name: '网格吸附' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(pixels).toHaveCSS('background-size', '32px 32px, 32px 32px');
  await setZoom(700);
  await expect(pixels).toHaveCount(0);
  await setZoom(800);
  await expect(pixels).toHaveCSS('background-size', '8px 8px, 8px 8px');
  await setZoom(2400);
  await button('输出预览').click();
  await expect(output.getByRole('tab')).toHaveCount(0);
  const surface = output.locator('[data-background]');
  const pattern = () => surface.evaluate(el => getComputedStyle(el).backgroundImage);
  const light = await pattern();
  expect(light).toContain('repeating-conic-gradient');
  await previewZoom('适应窗口');
  const samples = output.locator('canvas');
  const painted = () => samples.evaluateAll(canvases => canvases.map(node => {
    const canvas = node as HTMLCanvasElement;
    const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
    return data.some((value, i) => i % 4 === 3 && value > 0 && value < 255) && data[3] === 0;
  }));
  await expect.poll(painted).toEqual([true]);
  await expect(samples).toHaveAttribute('width', '16');
  await expect(samples).toHaveCSS('image-rendering', 'pixelated');
  expect((await samples.boundingBox())!.width).toBeGreaterThan(64);
  await shot('svg-pixel-preview.png');
  await previewZoom('400%');
  await expect(samples).toHaveCSS('width', '64px');
  await expect(samples).toHaveAttribute('width', '16');
  await previewZoom('尺寸对照');
  await button('切换到深色背景').click();
  const dark = await pattern();
  expect(dark).toContain('repeating-conic-gradient');
  expect(dark).not.toBe(light);
  await expect.poll(painted).toEqual([true, true, true, true]);
  expect(await samples.evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().width))).toEqual([16, 20, 24, 32]);
  await shot('svg-icon-sizes.png');
  await previewZoom('100%');
  await expect(output.getByRole('img')).toHaveCSS('width', '16px');
  expect(await pattern()).toBe(dark);
  await button('切换到浅色背景').click();
  expect(await pattern()).toBe(light);
  await expect(zoom).toHaveValue('2400%');
  await expect(button('保存')).toBeDisabled();
});

test('[P1] zoom and pan image resources in raster and SVG previews', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const id = await openProjectFixture(page, 'Image preview controls');
  await seedProjectFile(page, id, 'sample.png', TINY_PNG_B64, 'base64');
  await seedProjectFile(page, id, 'preview.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
    <circle cx="120" cy="100" r="84" fill="#568cda"/><circle cx="200" cy="100" r="84" fill="#f8bd58" opacity=".85"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  // The Next.js development badge covers the bottom-right preview controls.
  await page.addStyleTag({ content: 'nextjs-portal { display: none }' });
  for (const name of ['preview.svg', 'sample.png']) {
    await openDesignFile(page, name);
    const viewer = page.locator(name.endsWith('.svg') ? '.svg-viewer' : '.image-viewer').filter({ visible: true });
    const viewport = viewer.getByRole('group', { name, exact: true });
    const image = viewport.getByRole('img');
    const percentage = viewer.getByRole('combobox', { name: '画布缩放百分比' });
    await expect(percentage).toBeVisible();
    const frame = (await viewport.boundingBox())!;
    const initial = (await image.boundingBox())!;
    expect(initial.width).toBeLessThan(frame.width - 32);
    expect(initial.height).toBeLessThan(frame.height - 64);
    expect(initial.x + initial.width / 2).toBeCloseTo(frame.x + frame.width / 2, 0);
    expect(initial.y + initial.height / 2).toBeCloseTo(frame.y + frame.height / 2, 0);
    await expect(viewport).not.toHaveAttribute('data-pannable');
    const backdrop = viewport.locator('[data-background]');
    await expect(backdrop).toHaveCSS('background-image', /repeating-conic-gradient/);
    const light = await backdrop.evaluate(node => getComputedStyle(node).backgroundImage);
    await viewer.getByRole('button', { name: '切换到深色背景' }).click();
    await expect(backdrop).toHaveAttribute('data-background', 'dark');
    await expect(backdrop).toHaveCSS('background-image', /repeating-conic-gradient/);
    expect(await backdrop.evaluate(node => getComputedStyle(node).backgroundImage)).not.toBe(light);
    if (name.endsWith('.svg')) await viewer.screenshot({ path: testInfo.outputPath('image-preview-dark.png') });
    await viewer.getByRole('button', { name: '切换到浅色背景' }).click();
    await viewport.hover();
    await page.mouse.wheel(0, -400);
    await expect(viewport).toHaveAttribute('data-pannable', '');
    const enlarged = (await image.boundingBox())!;
    expect(enlarged.width).toBeGreaterThan(initial.width * 2);
    await page.mouse.down();
    await page.mouse.move(frame.x + frame.width / 2 + 48, frame.y + frame.height / 2 + 32);
    await page.mouse.up();
    await expect.poll(async () => (await image.boundingBox())!.x - enlarged.x).toBeCloseTo(48, 0);
    await percentage.click();
    await viewer.getByRole('option', { name: '实际大小（100%）' }).click();
    await expect(percentage).toHaveValue('100%');
    await expect(image).toHaveCSS('width', name.endsWith('.svg') ? '320px' : '1px');
    await expect(viewer.getByRole('button', { name: '缩小', exact: true })).toBeDisabled();
    await viewer.getByRole('button', { name: '适应画布' }).click();
    await expect(image).toHaveAttribute('data-fit', '');
    expect(await image.boundingBox()).toEqual(initial);
    if (name.endsWith('.svg')) await viewer.screenshot({ path: testInfo.outputPath('image-preview-light.png') });
  }
});

test('[P1] zoom a small SVG independently of its actual-size preview and simplify tiny overlays', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const id = await openProjectFixture(page, 'SVG icon zoom');
  const name = 'icon.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
    <path id="house" d="M2 7.5L8 2l6 5.5V14h-4v-4H6v4H2Z" stroke="#22324a" fill="none" stroke-linejoin="round"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const zoom = viewer.getByRole('combobox', { name: '画布缩放百分比' });
  const paper = viewer.locator('div:has(> iframe)');
  const output = viewer.getByRole('region', { name: '输出预览' });
  const image = output.getByRole('img');
  const ruler = viewer.locator('[data-svg-ruler=x]');
  const grid = viewer.locator('[data-svg-grid]');
  const coords = viewer.locator('[data-svg-coordinates]');
  const choose = async (control: RegExp, label: string) => {
    await viewer.getByRole('combobox', { name: control }).click();
    await page.getByRole('option', { name: label, exact: true }).click();
  };
  const enter = async (text: string, key = 'Enter') => {
    await zoom.fill(text);
    await zoom.press(key);
  };
  const shot = (file: string) => viewer.screenshot({ path: testInfo.outputPath(file), style: 'nextjs-portal { display:none }' });
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(ruler).toBeVisible();
  const fitted = (await paper.boundingBox())!.width;
  expect(fitted).toBeGreaterThan(160);
  await button('绘图辅助').click();
  await viewer.getByRole('switch', { name: '坐标网格' }).click();
  await viewer.getByRole('switch', { name: '实时坐标' }).click();
  await page.keyboard.press('Escape');
  await button('输出预览').click();
  await expect(image).toHaveCSS('width', '16px');
  await expect(image).toHaveCSS('height', '16px');
  await expect(grid).toBeVisible();
  await shot('svg-icon-fit.png');
  await choose(/^画布缩放百分比/, '实际大小（100%）');
  await expect(zoom).toHaveValue('100%');
  await expect(paper).toHaveCSS('width', '16px');
  await expect(ruler).toBeHidden();
  await expect(grid).toBeHidden();
  await paper.hover();
  await expect(coords).toBeHidden();
  await page.setViewportSize({ width: 1320, height: 900 });
  await expect(paper).toHaveCSS('width', '16px');
  await choose(/^预览倍率/, '400%');
  await expect(image).toHaveCSS('width', '64px');
  await expect(paper).toHaveCSS('width', '16px');
  await enter('250%');
  await expect(paper).toHaveCSS('width', '40px');
  await enter('0');
  await enter('700', 'Escape');
  await expect(zoom).toHaveValue('250%');
  await enter('5');
  await expect(zoom).toHaveValue('100%');
  await expect(button('缩小')).toBeDisabled();
  await button('放大').click();
  await expect(zoom).toHaveValue('125%');
  await choose(/^画布缩放百分比/, '3200%');
  await expect(paper).toHaveCSS('width', '512px');
  await expect(image).toHaveCSS('width', '64px');
  await expect(ruler).toBeVisible();
  await expect(grid).toBeVisible();
  await paper.hover();
  await expect(coords).toBeVisible();
  await choose(/^预览倍率/, '适应窗口');
  expect((await image.boundingBox())!.width).toBeGreaterThan(64);
  await choose(/^预览倍率/, '100%');
  await expect(image).toHaveCSS('width', '16px');
  await zoom.click();
  const selected = page.getByRole('option', { name: '3200%', selected: true });
  await expect(selected).toBeVisible();
  await expect(page.getByRole('listbox', { name: '画布缩放预设' }).getByRole('option', { name: '适应窗口' })).toHaveCount(0);
  expect((await selected.boundingBox())!.width).toEqual((await page.getByRole('option', { name: '200%', exact: true }).boundingBox())!.width);
  expect((await zoom.boundingBox())!.width).toBeLessThanOrEqual(50);
  await expect(page.getByRole('option', { name: '50%', exact: true })).toHaveCount(0);
  await shot('svg-icon-presets.png');
  await page.keyboard.press('Escape');
  await paper.hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 5000);
  await expect(zoom).toHaveValue('100%');
  await page.keyboard.up('Control');
  await expect(ruler).toBeHidden();
  await button('适应画布').click();
  await expect(ruler).toBeVisible();
  await expect(image).toHaveCSS('width', '16px');
  await expect(button('保存')).toBeDisabled();
  // Derive two larger square sizes from the space left after toolbars, so
  // the test also detects accidentally using the full window or monitor.
  const available = (await paper.boundingBox())!.width;
  const width = viewer.getByRole('textbox', { name: '宽度', exact: true });
  await button('锁定宽高比').click();
  for (const [size, minimum] of [[Math.round(available * .75), '50%'], [Math.round(available * 1.2), '10%']] as const) {
    await width.fill(String(size));
    await width.press('Enter');
    await enter('1');
    await expect(zoom).toHaveValue(minimum);
    await expect(button('缩小')).toBeDisabled();
    await button('适应画布').click();
  }
});

test('[P1] use floating SVG rulers, coordinates, grids and manual guides without changing the export', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const id = await openProjectFixture(page, 'SVG drafting');
  const name = 'drawing-aids.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="-50 -20 400 240">
    <rect id="leaf" x="10" y="20" width="40" height="40" rx="5" fill="#328475"/>
    <circle cx="240" cy="125" r="45" fill="#efb34c"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const tab = (name: string) => viewer.getByRole('tab', { name, exact: true });
  const shot = (file: string) => viewer.screenshot({ path: testInfo.outputPath(file), style: 'nextjs-portal { display:none }' });
  const menu = viewer.getByRole('dialog', { name: '绘图辅助' });
  const toggle = (name: string) => menu.getByRole('switch', { name, exact: true }).click();
  const paper = viewer.locator('div:has(> iframe)');
  const horizontal = viewer.locator('[data-svg-ruler="x"]'), vertical = viewer.locator('[data-svg-ruler="y"]');
  const line = viewer.locator('[data-svg-guide="y"]');
  const svg = viewer.frameLocator('iframe').locator('svg');
  await tab('编辑').click();
  await expect(svg.locator('#leaf')).toBeVisible();
  await expect(horizontal).toBeVisible();
  await expect(viewer.locator('[data-svg-grid]')).toHaveCount(0);
  await expect(button('绘图辅助')).toHaveAttribute('aria-pressed', 'false');
  await button('绘图辅助').click();
  await expect(menu.getByRole('switch', { name: '标尺' })).toBeChecked();
  await expect(menu.getByRole('switch', { name: '实时坐标' })).not.toBeChecked();
  await expect(menu.getByRole('switch', { name: '网格吸附' })).toBeChecked();
  await expect(menu.getByRole('switch', { name: '坐标网格' })).not.toBeChecked();
  await expect(menu.getByRole('spinbutton', { name: '网格间距' })).toHaveValue('1');
  await toggle('实时坐标');
  await toggle('网格吸附');
  await expect(menu.getByRole('spinbutton', { name: '网格间距' })).toBeVisible();
  await menu.getByRole('spinbutton', { name: '网格间距' }).fill('20');
  await toggle('网格吸附');
  await expect(viewer.locator('[data-svg-grid]')).toHaveCount(0);
  await toggle('坐标网格');
  await expect(viewer.locator('[data-svg-grid]')).toHaveCount(1);
  await toggle('坐标网格');
  await expect(menu.getByRole('switch', { name: '网格吸附' })).toBeChecked();
  await toggle('坐标网格');
  await expect(horizontal).toBeVisible();
  await expect(vertical).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button('绘图辅助')).toHaveAttribute('aria-pressed', 'false');
  const box = (await paper.boundingBox())!;
  const x = (value: number) => box.x + (value + 50) * box.width / 400;
  const y = (value: number) => box.y + (value + 20) * box.height / 240;
  const h = (await horizontal.boundingBox())!, v = (await vertical.boundingBox())!;
  expect(h.x).toBeCloseTo(box.x, 0);
  expect(h.y + h.height).toBeLessThan(box.y);
  expect(v.x + v.width).toBeLessThan(box.x);
  await expect(horizontal.getByText('0', { exact: true })).toBeVisible();
  const drag = async (fromX: number, fromY: number, toX: number, toY: number) => {
    await page.mouse.move(fromX, fromY);
    await page.mouse.down();
    await page.mouse.move(toX, toY, { steps: 5 });
    await page.mouse.up();
  };
  await drag(x(100), h.y + 10, x(100), y(119));
  await expect(line).toHaveCount(1);
  await drag(x(120), y(120), x(120), y(141));
  await drag(v.x + 10, y(50), x(161), y(50));
  await expect(viewer.locator('[data-svg-guide="x"]')).toHaveCount(1);
  await button('绘图辅助').click();
  await expect(menu.getByRole('spinbutton', { name: '水平参考线 1' })).toHaveValue('140');
  await menu.getByRole('spinbutton', { name: '水平参考线 1' }).fill('144');
  await button('锁定参考线').click();
  await expect(line).toHaveAttribute('data-locked', 'true');
  await expect(button('删除参考线')).toBeDisabled();
  await shot('svg-aids-menu.png');
  await page.keyboard.press('Escape');
  await page.mouse.move(x(100), y(76));
  const coords = viewer.locator('[data-svg-coordinates]');
  await expect(coords).toBeVisible();
  const text = (await coords.innerText()).split(/\s+/);
  expect(Number(text[1])).toBeCloseTo(100, 0);
  expect(Number(text[3])).toBeCloseTo(76, 0);
  await shot('svg-rulers.png');
  await expect(button('保存')).toBeDisabled();
  await tab('预览').click();
  await expect(horizontal).toHaveCount(0);
  await tab('编辑').click();
  await expect(line).toHaveAttribute('data-locked', 'true');
  await expect(svg.locator('#leaf')).toBeVisible();
  const readout = viewer.locator('[data-svg-transform-readout]');
  await page.mouse.move(x(30), y(40));
  await page.mouse.down();
  await page.mouse.move(x(74), y(77), { steps: 5 });
  await expect(readout).toHaveText('X 60 Y 60');
  await expect(coords).toBeHidden();
  await shot('svg-move-readout.png');
  await page.mouse.up();
  await expect(readout).toHaveCount(0);
  await expect(coords).toBeVisible();
  await expect(viewer.getByRole('spinbutton', { name: 'X 坐标', exact: true })).toHaveValue('60');
  await expect(viewer.getByRole('spinbutton', { name: 'Y 坐标', exact: true })).toHaveValue('60');
  const width = viewer.getByRole('spinbutton', { name: '宽度', exact: true });
  await page.mouse.move(x(100), y(80));
  await page.mouse.down();
  await page.mouse.move(x(158), y(80), { steps: 5 });
  await expect(readout).toHaveText('100 × 40');
  await expect(coords).toBeHidden();
  await page.mouse.up();
  await expect(readout).toHaveCount(0);
  await expect(coords).toBeVisible();
  await expect(width).toHaveValue('100');
  // The aligned handle must remain accessible above the guide.
  await drag(x(160), y(80), x(181), y(80));
  await expect(width).toHaveValue('120');
  await button('撤销').click();
  await button('撤销').click();
  await button('钢笔').click();
  await page.mouse.click(x(21), y(161));
  await page.mouse.click(x(78), y(179));
  await button('完成').click();
  const endpoints = await svg.locator('path').evaluate((path: SVGPathElement) => {
    const start = path.getPointAtLength(0), end = path.getPointAtLength(path.getTotalLength());
    return [start.x, start.y, end.x, end.y];
  });
  expect(endpoints).toEqual([20, 160, 80, 180]);
  await button('矩形').click();
  await page.mouse.move(x(263), y(65));
  await page.mouse.down();
  await page.mouse.move(x(218), y(41), { steps: 3 });
  await expect(readout).toHaveText('40 × 20');
  await page.mouse.move(x(184), y(24), { steps: 3 });
  await expect(readout).toHaveText('80 × 40');
  const drawing = viewer.locator('[data-svg-drawing]');
  await expect(drawing.locator('rect')).toBeVisible();
  await page.keyboard.down('Shift');
  await expect(readout).toHaveText('80 × 80');
  const square = (await drawing.locator('rect').boundingBox())!;
  expect(square.width).toBeCloseTo(square.height, 3);
  await page.keyboard.up('Shift');
  await expect(readout).toHaveText('80 × 40');
  await expect(coords).toBeHidden();
  await shot('svg-draw-readout.png');
  await page.mouse.up();
  await expect(drawing).toHaveCount(0);
  await expect(readout).toHaveCount(0);
  const added = svg.locator('rect').last();
  await expect.poll(async () => Number(await added.getAttribute('x'))).toBeCloseTo(180, 3);
  expect(Number(await added.getAttribute('width'))).toBeCloseTo(80, 3);
  expect(Number(await added.getAttribute('height'))).toBeCloseTo(40, 3);
  await button('放大').click();
  await page.mouse.move(x(100), y(70));
  await page.keyboard.down('Space');
  await drag(x(100), y(70), x(65), y(48));
  await page.keyboard.up('Space');
  const zoomed = (await paper.boundingBox())!;
  await expect.poll(async () => (await line.boundingBox())!.y + 4).toBeCloseTo(zoomed.y + zoomed.height * 164 / 240, 0);
  await shot('svg-rulers-zoom.png');
  // The ruler windows stick to the viewport when the sheet is larger than it.
  // Their labels must keep moving with the SVG, including a nonzero viewBox.
  const checkRulers = async () => {
    const sheet = (await paper.boundingBox())!;
    const labelX = horizontal.getByText('100', { exact: true });
    const labelY = vertical.getByText('100', { exact: true });
    await expect.poll(async () => Math.abs((await labelX.boundingBox())!.x - 3 - sheet.x - sheet.width * 150 / 400)).toBeLessThan(1);
    await expect.poll(async () => Math.abs((await labelY.boundingBox())!.y - 3 - sheet.y - sheet.height * 120 / 240)).toBeLessThan(1);
  };
  await checkRulers();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeGreaterThan(zoomed.width);
  await checkRulers();
  // A wheel burst should move the sheet, grid, guide and selection together
  // before the iframe is resized. Check the frame boundary, not a fixed delay.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const burst = await viewer.evaluate(async (root, timeout) => {
    const frame = root.querySelector('iframe')!;
    const sheet = frame.parentElement!;
    const guide = root.querySelector('[data-svg-guide="y"]')!;
    const outline = root.querySelector('svg:has(> [data-selection-grip="rotate"]) > g > rect')!;
    const before = sheet.getBoundingClientRect(), selection = outline.getBoundingClientRect();
    const width = frame.clientWidth;
    const clientX = Math.round(before.x + before.width * .38);
    const clientY = Math.round(before.y + before.height * .41);
    for (let i = 0; i < 6; i++) {
      sheet.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, clientX, clientY, deltaY: -12 }));
    }
    await new Promise(requestAnimationFrame);
    const during = sheet.getBoundingClientRect(), selected = outline.getBoundingClientRect();
    const guideBox = guide.getBoundingClientRect();
    const ratio = during.width / before.width;
    const liveWidth = frame.clientWidth;
    // A single frame with the old transform and the new scroll offset flashes
    // even if both the preview and the final layout have the right position.
    let jump = 0;
    const sample = () => {
      const page = sheet.getBoundingClientRect(), box = outline.getBoundingClientRect();
      jump = Math.max(jump, Math.abs(page.x - during.x), Math.abs(page.y - during.y),
        Math.abs(box.x - selected.x), Math.abs(box.y - selected.y));
    };
    const deadline = performance.now() + timeout;
    while (frame.clientWidth === width && performance.now() < deadline) {
      await new Promise(requestAnimationFrame);
      sample();
    }
    await new Promise(requestAnimationFrame);
    sample();
    return {
      width, liveWidth, settledWidth: frame.clientWidth, ratio, jump,
      error: Math.max(Math.abs(during.x + (clientX - before.x) * ratio - clientX),
        Math.abs(during.y + (clientY - before.y) * ratio - clientY),
        Math.abs(selected.x - during.x - (selection.x - before.x) * ratio),
        Math.abs(guideBox.y + guideBox.height / 2 - during.y - during.height * 164 / 240)),
    };
  }, T.short);
  expect(burst.settledWidth).toBeGreaterThan(burst.width);
  expect(burst.ratio).toBeCloseTo(Math.exp(.144), 4);
  expect(burst.width).toBe(burst.liveWidth);
  expect(burst.error).toBeLessThan(1);
  expect(burst.jump).toBeLessThan(1);
  await checkRulers();
  const enlarged = (await paper.boundingBox())!;
  const zx = (value: number) => enlarged.x + (value + 50) * enlarged.width / 400;
  const zy = (value: number) => enlarged.y + (value + 20) * enlarged.height / 240;
  for (const [tool, endY, expected] of [['椭圆', 120, '60 × 40'], ['直线', 80, '60 × 0']] as const) {
    await button(tool).click();
    await page.mouse.move(zx(80), zy(80));
    await page.mouse.down();
    await page.mouse.move(zx(140), zy(endY), { steps: 4 });
    await expect(readout).toHaveText(expected);
    await expect(drawing.locator(tool === '椭圆' ? 'ellipse' : 'line')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(readout).toHaveCount(0);
    await expect(drawing).toHaveCount(0);
    await page.mouse.up();
    await expect(svg.locator('ellipse, line')).toHaveCount(0);
  }
  await page.keyboard.press('Escape');
  await button('适应画布').click();
  await button('绘图辅助').click();
  await button('解锁参考线').click();
  await button('删除参考线').click();
  await expect(line).toHaveCount(0);
  await page.keyboard.press('Escape');
  await drag(x(160), y(80), v.x + 8, y(80));
  await expect(viewer.locator('[data-svg-guide]')).toHaveCount(0);
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).not.toMatch(/data-svg-|data-hidesign-|<pattern|<line/);
  expect(xml).toContain('viewBox="-50 -20 400 240"');
});

test('[P1] match SVG canvas and compare view box scaling and alignment with preview', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  const id = await openProjectFixture(page, 'SVG view box mapping');
  const name = 'mapping.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" width="360px" height="180" viewBox="-20 -10 100 100">
    <rect x="-120" y="-10" width="100" height="100" fill="#4687bf"/>
    <rect x="-20" y="-10" width="100" height="50" fill="#efb34c"/>
    <rect x="-20" y="40" width="100" height="50" fill="#328475"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const svg = viewer.frameLocator('iframe').locator('svg');
  const tab = (name: string) => viewer.getByRole('tab', { name, exact: true });
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const scaling = viewer.getByRole('combobox', { name: /^缩放适配/ });
  const menu = page.getByRole('listbox', { name: '缩放适配' });
  const chooseMode = async (name: string) => {
    await scaling.click();
    await menu.getByRole('option', { name, exact: true }).click();
    await expect(scaling).toHaveText(name);
    await expect(scaling.locator('circle')).toHaveCount(0);
    await expect(menu).toHaveCount(0);
  };
  const grid = viewer.getByRole('radiogroup', { name: '对齐方式' });
  const right = grid.getByRole('radio', { name: '右中' });
  const bottom = grid.getByRole('radio', { name: '下中' });
  const enabled = grid.locator('input:enabled');
  const output = viewer.getByRole('region', { name: '输出预览' });
  const toggleOutput = button('输出预览');
  const thumbnail = output.getByRole('img');
  const shot = (file: string) => viewer.screenshot({ path: testInfo.outputPath(file), style: 'nextjs-portal { display:none }' });
  const edit = async () => {
    await tab('编辑').click();
    await expect(scaling).toBeVisible();
    await expect(button('视图框')).toHaveCount(0);
    await expect(svg).toHaveAttribute('viewBox', '-20 -10 100 100');
  };
  // Sample well inside each block, away from browser subpixel rounding and image borders.
  const colors = async (element: Locator) => {
    const { width, height, data } = PNG.sync.read(await element.screenshot({
      scale: 'css', style: 'img { background: white !important; }',
    }));
    return [.25, .75].flatMap(y => [.125, .375, .625, .875].map(x => {
      const offset = (Math.floor(height * y) * width + Math.floor(width * x)) * 4;
      return data.subarray(offset, offset + 3).toString('hex');
    }));
  };
  const compare = async (expected: string[]) => {
    if (!await output.count()) await toggleOutput.click();
    await thumbnail.evaluate((img: HTMLImageElement) => img.decode());
    expect(await colors(thumbnail)).toEqual(expected);
    await tab('预览').click();
    await expect(output).toHaveCount(0);
    const image = viewer.getByRole('img', { name });
    await image.evaluate((img: HTMLImageElement) => img.decode());
    expect(await colors(image)).toEqual(expected);
    await edit();
  };
  const blue = '4687bf', gold = 'efb34c', green = '328475', white = 'ffffff';
  await edit();
  await expect(output).toHaveCount(0);
  const drawing = svg.locator('rect').nth(1);
  const initial = (await drawing.boundingBox())!;
  const stableDrawing = async () => {
    await expect(svg).toHaveAttribute('preserveAspectRatio', 'xMidYMid meet');
    const bounds = (await drawing.boundingBox())!;
    expect(bounds.width / bounds.height).toBeCloseTo(2, 3);
    for (const key of ['x', 'y', 'width', 'height'] as const) expect(bounds[key]).toBeCloseTo(initial[key], 1);
  };
  await expect(scaling).toHaveText('等比完整显示');
  await expect(scaling.locator('circle')).toHaveCount(0);
  await scaling.click();
  const options = menu.getByRole('option');
  for (const [i, label] of ['等比完整显示', '等比填满', '拉伸填满'].entries()) {
    await expect(options.nth(i)).toHaveAccessibleName(label);
    await expect(options.nth(i)).toHaveAccessibleDescription(/.+/);
  }
  await shot('svg-scale-menu.png');
  expect((await menu.boundingBox())!.width).toBeGreaterThan((await scaling.boundingBox())!.width);
  const rows = await options.evaluateAll(items => items.map(item => {
    const row = item.getBoundingClientRect();
    const sample = item.querySelector('svg')!.getBoundingClientRect();
    const text = item.querySelector('small')!.parentElement!.getBoundingClientRect();
    return { rowTop: row.top, rowBottom: row.bottom, top: sample.top, bottom: sample.bottom, textTop: text.top, textBottom: text.bottom };
  }));
  expect(rows).toHaveLength(3);
  for (const [i, row] of rows.entries()) {
    if (i) expect(row.rowTop - rows[i - 1]!.rowBottom).toBeCloseTo(2, 1);
    expect(row.top).toBeCloseTo(row.textTop, 0);
    expect(row.bottom).toBeCloseTo(row.textBottom, 0);
  }
  await scaling.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(output).toHaveCount(0);
  await expect(grid.getByRole('radio')).toHaveCount(9);
  await expect(enabled).toHaveCount(3);
  await expect(right).toBeEnabled();
  await expect(bottom).toBeDisabled();
  await expect(grid.getByRole('radio', { name: '居中' })).toBeChecked();
  await right.check();
  await expect(output).toContainText('存在留白');
  await expect(output).toContainText('360 × 180');
  expect((await thumbnail.boundingBox())!.width).toBeLessThan(360);
  await output.getByRole('combobox', { name: /^预览倍率/ }).click();
  await page.getByRole('option', { name: '100%', exact: true }).click();
  await expect(thumbnail).toHaveCSS('width', '360px');
  await expect(thumbnail).toHaveCSS('height', '180px');
  expect(await thumbnail.evaluate(el => el.parentElement!.scrollLeft)).toBeGreaterThan(0);
  await output.getByRole('combobox', { name: /^预览倍率/ }).click();
  await page.getByRole('option', { name: '自动', exact: true }).click();
  await stableDrawing();
  await shot('svg-alignment.png');
  await compare([blue, blue, gold, gold, blue, blue, green, green]);
  await grid.getByRole('radio', { name: '居中' }).check();
  await compare([blue, gold, gold, white, blue, green, green, white]);
  await right.check();
  await output.getByRole('button', { name: '关闭' }).click();
  await chooseMode('等比填满');
  await expect(output).toHaveCount(0);
  await toggleOutput.click();
  await expect(enabled).toHaveCount(3);
  await expect(right).toBeDisabled();
  await expect(grid.getByRole('radio', { name: '居中' })).toBeChecked();
  await bottom.check();
  await expect(output).toContainText('存在裁切');
  await stableDrawing();
  await shot('svg-slice.png');
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const saved = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(saved).toContain('preserveAspectRatio="xMaxYMax slice"');
  await page.reload();
  await openDesignFile(page, name);
  await edit();
  await expect(scaling).toHaveText('等比填满');
  await expect(bottom).toBeChecked();
  await stableDrawing();
  await compare(Array(8).fill(green));
  await chooseMode('拉伸填满');
  await expect(output).toContainText('存在拉伸');
  await stableDrawing();
  await expect(enabled).toHaveCount(0);
  await expect(grid).toHaveAccessibleDescription('拉伸填满时无需对齐');
  await expect(grid.locator(':checked')).toHaveCount(0);
  await shot('svg-stretch.png');
  await chooseMode('等比完整显示');
  await expect(right).toBeChecked();
  await expect(output).toContainText('存在留白');
  await button('撤销').click();
  await compare([gold, gold, gold, gold, green, green, green, green]);
  await button('撤销').click();
  await expect(bottom).toBeChecked();
  await expect(scaling).toHaveText('等比填满');
  await button('调整视图框').click();
  await button('匹配画布').click();
  await expect(output.locator('[data-mode]')).toHaveCount(0);
  await expect(viewer.getByRole('spinbutton', { name: '视图框 宽度' })).toHaveValue('360');
  await expect(viewer.locator('[data-crop-grip="nw"]')).toBeInViewport({ ratio: 1 });
  await expect(viewer.locator('[data-crop-grip="se"]')).toBeInViewport({ ratio: 1 });
  await shot('svg-match-draft.png');
  await button('取消').click();
  await expect(output).toContainText('存在裁切');
  await expect(svg).toHaveAttribute('viewBox', '-20 -10 100 100');
  await button('匹配画布').click();
  await expect(svg).toHaveAttribute('viewBox', '0 0 360 180');
  await expect(button('匹配画布')).toBeDisabled();
  await expect(enabled).toHaveCount(0);
  await expect(grid).toHaveAccessibleDescription('当前视图框与画布比例一致');
  await expect(output.locator('[data-mode]')).toHaveCount(0);
  await shot('svg-same-ratio.png');
  await expect(viewer.locator('[data-original-sheet]')).toHaveCount(0);
  await button('撤销').click();
  await expect(svg).toHaveAttribute('viewBox', '-20 -10 100 100');
  await expect(bottom).toBeChecked();
  await button('重做').click();
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  await page.reload();
  await openDesignFile(page, name);
  await tab('编辑').click();
  await expect(svg).toHaveAttribute('viewBox', '0 0 360 180');
  await expect(svg).toHaveAttribute('width', '360px');
  await expect(svg).toHaveAttribute('height', '180');
  await expect(scaling).toHaveText('等比填满');
  await expect(enabled).toHaveCount(0);
  await expect(svg).toHaveAttribute('preserveAspectRatio', 'xMidYMid meet');
  await tab('源码').click();
  await expect(viewer.locator('textarea')).toHaveValue(/preserveAspectRatio="xMaxYMax slice"/);
});

test('[P1] restore SVG canvas after fitting overflow and align selection when zooming', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG canvas edges');
  const name = 'canvas-edges.svg';
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000" viewBox="0 0 1600 1000"
      data-hidesign-canvas="-177.77 -294 2115.2 1322">
    <circle cx="1420" cy="136" r="430" fill="#ffe599"/>
    <rect width="1600" height="1000" fill="#328475"/>
  </svg>`;
  await seedProjectFile(page, id, name, source);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  const viewer = page.locator('.svg-viewer');
  const svg = viewer.frameLocator('iframe').locator('svg').first();
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const shot = (file: string) => viewer.screenshot({ path: testInfo.outputPath(file), style: 'nextjs-portal { display:none }' });
  const open = async () => {
    await page.reload();
    await openDesignFile(page, name);
    await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
    await expect(svg).toHaveAttribute('viewBox', '0 0 1600 1000');
    await expect(viewer.locator('[data-original-sheet]')).toHaveCount(0);
  };
  await open();
  await button('调整视图框').click();
  await button('适应内容').click();
  await shot('svg-fit-panel.png');
  await button('完成').click();
  await expect(svg).not.toHaveAttribute('viewBox', '0 0 1600 1000');
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  for (const [field, value] of [['X 坐标', '0'], ['Y 坐标', '0'], ['宽度', '1600']] as const) {
    const input = viewer.getByRole('spinbutton', { name: '视图框 ' + field });
    await input.fill(value);
    await input.press('Enter');
  }
  await expect(svg).toHaveAttribute('viewBox', '0 0 1600 1000');
  await expect(viewer.locator('[data-original-sheet]')).toHaveCount(0);
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const saved = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(saved).toContain('viewBox="0 0 1600 1000"');
  expect(saved).not.toContain('data-hidesign-canvas');
  await open();
  await shot('svg-restored-canvas.png');
  const backdrop = svg.locator(':scope > rect:last-child');
  const rect = (await backdrop.boundingBox())!;
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  const outline = viewer.locator('svg:has(> [data-selection-grip="rotate"]) > g > rect');
  await expect(outline).toBeVisible();
  const error = async () => {
    const frame = (await outline.boundingBox())!;
    const shape = (await backdrop.boundingBox())!;
    return Math.max(...(['x', 'y', 'width', 'height'] as const).map(k => Math.abs(frame[k] - shape[k])));
  };
  await expect.poll(error).toBeLessThan(1.5);
  await button('缩小').click();
  await shot('svg-zoom-canvas.png');
  await expect.poll(error).toBeLessThan(1.5);
  const center = (await viewer.locator('[data-svg-viewport]').boundingBox())!;
  await page.mouse.move(center.x + center.width / 2, center.y + center.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await backdrop.boundingBox())!.width).toBeGreaterThan(rect.width);
  await shot('svg-zoom-in.png');
  await expect.poll(error).toBeLessThan(1.5);
  const enlarged = (await backdrop.boundingBox())!;
  await page.keyboard.down('Control');
  for (const delta of [100, 100, 140, -100, 210]) await page.mouse.wheel(0, delta);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await backdrop.boundingBox())!.width).toBeLessThan(enlarged.width * .7);
  await shot('svg-wheel.png');
  await expect.poll(error).toBeLessThan(1.5);
  await expect(viewer.getByRole('spinbutton', { name: '宽度', exact: true })).toHaveValue('1600');
  await expect(viewer.getByRole('spinbutton', { name: '高度', exact: true })).toHaveValue('1000');
  await button('适应画布').click();
  await expect.poll(error).toBeLessThan(1.5);
  // Start dragging without releasing Control or waiting for zoom to settle.
  const x = center.x + center.width / 2, y = center.y + center.height / 2;
  await page.mouse.move(x, y);
  await viewer.locator('[data-svg-viewport]').evaluate((host, point) => {
    host.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, cancelable: true, ...point }));
  }, { clientX: x, clientY: y });
  await page.mouse.down();
  const beforeDrag = (await backdrop.boundingBox())!;
  await page.mouse.move(x + 35, y + 24, { steps: 3 });
  await page.mouse.up();
  const dragError = async (dx: number, dy: number) => {
    const shape = (await backdrop.boundingBox())!;
    return Math.max(Math.abs(shape.x - beforeDrag.x - dx), Math.abs(shape.y - beforeDrag.y - dy));
  };
  await expect.poll(() => dragError(35, 24)).toBeLessThan(1.5);
  await expect.poll(error).toBeLessThan(1.5);
  await button('撤销').click();
  await expect.poll(() => dragError(0, 0)).toBeLessThan(1.5);
  await expect.poll(error).toBeLessThan(1.5);
});

// Check both directions within one gesture, then restore the original zoom
// before the test exercises dragging the same controls.
async function checkSvgOverlayZoom(viewer: Locator, anchorSelector: string) {
  const states = await viewer.locator('[data-svg-viewport]').evaluate(async (host, selector) => {
    const frame = host.querySelector('iframe')!;
    const anchor = host.querySelector(selector)!;
    const center = (el: Element) => {
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    };
    const gap = (a: string, b: string) => {
      const from = center(host.querySelector(a)!), to = center(host.querySelector(b)!);
      return Math.hypot(from.x - to.x, from.y - to.y);
    };
    const measure = () => {
      const sheet = frame.getBoundingClientRect(), point = center(anchor);
      const handles = host.querySelectorAll('[data-handle], [data-arc-handle], circle[data-gradient]:not([data-ring]), [data-crop-grip], button[aria-label^="色标 "]');
      const sizes = Array.from(handles, el => el.getBoundingClientRect().width);
      const svg = anchor.closest('svg');
      if (svg) {
        for (const edge of svg.querySelectorAll<SVGGraphicsElement>('path[stroke], line[stroke], [data-ring]')) {
          const style = getComputedStyle(edge);
          const matrix = (style.vectorEffect === 'non-scaling-stroke' ? svg : edge).getScreenCTM()!;
          sizes.push(parseFloat(style.strokeWidth) * Math.hypot(matrix.a, matrix.b));
        }
      }
      if (host.querySelector('[data-arc-handle]')) sizes.push(gap('[data-arc-handle=rx]', '[data-arc-handle=rotation]'));
      if (host.querySelector('[data-ramp]')) sizes.push(gap('circle[data-gradient=start], circle[data-gradient=center]', 'button[aria-label="色标 1"]'));
      const crop = host.querySelector('[data-crop-box]');
      if (crop) sizes.push(parseFloat(getComputedStyle(crop).outlineWidth) * crop.getBoundingClientRect().width / parseFloat(getComputedStyle(crop).width));
      return { width: sheet.width, sizes, x: (point.x - sheet.x) / sheet.width, y: (point.y - sheet.y) / sheet.height };
    };
    const result = [measure()];
    const cursor = center(host);
    for (const deltaY of [-200, 400, -200]) {
      host.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, cancelable: true, deltaY, clientX: cursor.x, clientY: cursor.y }));
      await new Promise(requestAnimationFrame);
      result.push(measure());
    }
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }));
    await new Promise(requestAnimationFrame);
    result.push(measure());
    return result;
  }, anchorSelector);
  const initial = states[0]!;
  expect(initial.sizes.length).toBeGreaterThan(0);
  expect(states[1]!.width).toBeGreaterThan(initial.width * 1.4);
  expect(states[2]!.width).toBeLessThan(initial.width * .7);
  for (const state of states.slice(1)) {
    expect(state.sizes).toHaveLength(initial.sizes.length);
    state.sizes.forEach((value, i) => expect(Math.abs(value - initial.sizes[i]!)).toBeLessThan(.05));
    expect(state.x).toBeCloseTo(initial.x, 3);
    expect(state.y).toBeCloseTo(initial.y, 3);
  }
}

test('[P1] fit SVG artwork, adjust viewBox visually and snap to nearby shapes', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG artboard');
  const name = 'bounds.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="-20 -10 200 100">
    <g id="garden" transform="translate(10 10)">
      <rect id="leaf" width="30" height="20" rx="3" fill="#328475" stroke="#184b43" stroke-width="2"/>
    </g>
    <rect id="stone" x="100" y="40" width="30" height="20" fill="#cf835c" rx="3"/>
    <g display="none"><rect width="600" height="500"/></g>
    <rect id="empty" width="900" height="800" fill="none"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const svg = viewer.frameLocator('iframe').locator('svg');
  await expect(svg.locator('#leaf')).toBeVisible();
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const number = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const shot = (file: string) => viewer.screenshot({ path: testInfo.outputPath(file), style: 'nextjs-portal { display:none }' });
  const lock = button('锁定为画布宽高比');
  await expect(viewer.getByText('同步画布尺寸')).toHaveCount(0);
  await expect(viewer.getByText('画布范围')).toHaveCount(0);
  await expect(number('适应留白')).toHaveCount(0);
  await expect(button('适应内容')).toHaveCount(0);
  await expect(lock).toHaveAttribute('aria-pressed', 'true');
  await shot('svg-canvas-settings.png');
  await viewer.getByRole('region', { name: '属性' }).getByRole('button', { name: '调整视图框' }).click();
  await expect(button('适应选区')).toBeDisabled();
  const fitGroup = viewer.getByRole('group', { name: '适应视图框' });
  await expect(fitGroup.getByRole('button', { name: '适应内容' })).toBeVisible();
  await expect(fitGroup.getByRole('button', { name: '适应选区' })).toBeDisabled();
  await fitGroup.getByRole('spinbutton', { name: '适应留白' }).fill('5');
  await button('适应内容').click();
  await expect(number('视图框 宽度')).toHaveValue('131');
  await expect(number('视图框 高度')).toHaveValue('65.5');
  await expect(svg).toHaveAttribute('viewBox', '-20 -10 200 100');
  await lock.click();
  await expect(number('视图框 高度')).toHaveValue('61');
  await lock.click();
  await button('完成').click();
  await expect(svg).toHaveAttribute('viewBox', '4 1.75 131 65.5');
  await expect(svg).toHaveAttribute('width', '400');
  await expect(svg).toHaveAttribute('height', '200');
  await button('撤销').click();
  await expect(svg).toHaveAttribute('viewBox', '-20 -10 200 100');
  const first = (await svg.locator('#leaf').boundingBox())!;
  await page.mouse.click(first.x + first.width / 2, first.y + first.height / 2);
  await expect(button('rect leaf')).toHaveAttribute('aria-pressed', 'true');
  const drag = async () => {
    const leaf = (await svg.locator('#leaf').boundingBox())!;
    const stone = (await svg.locator('#stone').boundingBox())!;
    // Playwright's painted box includes the stroke. Snap the geometric selection edge.
    const width = await svg.locator('#leaf').evaluate(el => el.getBoundingClientRect().width);
    await page.mouse.move(leaf.x + leaf.width / 2, leaf.y + leaf.height / 2);
    await page.mouse.down();
    await page.mouse.move(stone.x - width / 2 - 2, stone.y + stone.height / 2 - 2, { steps: 4 });
  };
  await drag();
  await expect(viewer.locator('[data-smart-guide]')).toHaveCount(2);
  await shot('svg-smart-guides.png');
  await page.mouse.up();
  await expect(viewer.locator('[data-smart-guide]')).toHaveCount(0);
  await expect(number('X 坐标')).toHaveValue('70');
  await expect(number('Y 坐标')).toHaveValue('40');
  await button('撤销').click();
  await button('智能吸附').click();
  await drag();
  await expect(viewer.locator('[data-smart-guide]')).toHaveCount(0);
  await page.mouse.up();
  expect(Number(await number('X 坐标').inputValue())).toBeLessThan(70);
  await button('撤销').click();
  await expect(button('适应选区')).toHaveCount(0);
  await button('调整视图框').click();
  await number('适应留白').fill('5');
  await button('适应选区').click();
  await expect(number('视图框 宽度')).toHaveValue('64');
  await button('完成').click();
  await expect(svg).toHaveAttribute('viewBox', '-7 4 64 32');
  await expect(svg).toHaveAttribute('width', '400');
  await expect(svg).toHaveAttribute('height', '200');
  await expect(svg.locator('#stone')).toHaveCount(1);
  await expect(viewer.locator('[data-original-sheet]')).toBeVisible();
  await viewer.getByRole('tab', { name: '预览', exact: true }).click();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(viewer.locator('[data-original-sheet]')).toBeVisible();
  await expect(svg.locator('#stone')).toBeVisible();
  const outside = (await svg.locator('#stone').boundingBox())!;
  const pageBox = (await viewer.locator('div:has(> iframe)').boundingBox())!;
  expect(outside.x).toBeGreaterThan(pageBox.x + pageBox.width);
  await shot('svg-outside-artwork.png');
  await page.mouse.click(outside.x + outside.width / 2, outside.y + outside.height / 2);
  await expect(button('rect stone')).toHaveAttribute('aria-pressed', 'true');
  await button('撤销').click();
  await button('调整视图框').click();
  const box = viewer.locator('[data-crop-box]');
  await lock.click();
  await expect(lock).toHaveAttribute('aria-pressed', 'false');
  await checkSvgOverlayZoom(viewer, '[data-crop-grip=se]');
  const before = (await box.boundingBox())!;
  const grip = (await viewer.locator('[data-crop-grip="se"]').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  await page.mouse.move(grip.x - 85, grip.y - 10, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const smaller = (await box.boundingBox())!;
  expect(smaller.width).toBeLessThan(before.width - 60);
  expect(smaller.x).toBeCloseTo(before.x, 1);
  expect(smaller.y).toBeCloseTo(before.y, 1);
  expect(smaller.width / smaller.height).toBeCloseTo(before.width / before.height, 3);
  await expect(svg).toHaveAttribute('viewBox', '-20 -10 200 100');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await expect(button('保存')).toBeDisabled();
  await button('调整视图框').click();
  await lock.click();
  await button('适应内容').click();
  await button('重置范围').click();
  await expect(number('视图框 宽度')).toHaveValue('200');
  await button('适应内容').click();
  await number('适应留白').fill('8');
  await expect(number('视图框 宽度')).toHaveValue('137');
  const title = (await viewer.getByText('调整视图框', { exact: true }).boundingBox())!;
  for (const name of ['取消', '完成']) {
    const text = (await button(name).locator('span').boundingBox())!;
    expect(text.y + text.height / 2).toBeCloseTo(title.y + title.height / 2, 0);
  }
  await shot('svg-visual-crop.png');
  await button('完成').click();
  await expect(svg).toHaveAttribute('viewBox', '1 0.25 137 68.5');
  await expect(svg).toHaveAttribute('width', '400');
  await expect(svg).toHaveAttribute('height', '200');
  await expect(svg.locator('#empty')).toHaveCount(1);
  await button('撤销').click();
  await expect(svg).toHaveAttribute('viewBox', '-20 -10 200 100');
  await expect(button('保存')).toBeDisabled();

  // A file from another editor can have a smaller viewBox and no HiDesign metadata.
  await viewer.getByRole('tab', { name: '源码', exact: true }).click();
  await viewer.locator('textarea').fill(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200" viewBox="80 40 200 100">
    <rect id="left" x="20" y="60" width="40" height="40" fill="#328475"/>
    <rect id="middle" x="130" y="60" width="65" height="40" fill="#cf835c"/>
    <rect id="edge" x="365" y="60" width="70" height="40" fill="#328475"/>
  </svg>`);
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(viewer.locator('[data-original-sheet]')).toBeVisible();
  await expect(svg.locator('#left')).toBeVisible();
  const sheet = (await viewer.locator('iframe').boundingBox())!;
  const left = (await svg.locator('#left').boundingBox())!;
  const edge = (await svg.locator('#edge').boundingBox())!;
  expect(left.x).toBeGreaterThan(sheet.x);
  expect(edge.x + edge.width / 2).toBeCloseTo(sheet.x + sheet.width, 0);
  await shot('svg-imported-canvas.png');
  await page.mouse.click(left.x + left.width / 2, left.y + left.height / 2);
  await expect(button('rect left')).toHaveAttribute('aria-pressed', 'true');
  await button('调整视图框').click();
  await button('适应选区').click();
  await button('完成').click();
  await expect(svg).toHaveAttribute('viewBox', '0 60 80 40');
  await button('保存').click();
  await expect(button('保存')).toBeDisabled();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  await page.reload();
  await openDesignFile(page, name);
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(svg).toHaveAttribute('viewBox', '0 60 80 40');
  await expect(svg).toHaveAttribute('width', '400');
  await expect(svg).toHaveAttribute('height', '200');
  await expect(viewer.locator('[data-original-sheet]')).toBeVisible();
});

test('[P1] convert and combine SVG shapes as editable paths in paint order', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG paths');
  const name = 'paths.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <defs><linearGradient id="ink"><stop stop-color="#5083c7"/><stop offset="1" stop-color="#4854a8"/></linearGradient></defs>
    <rect id="base" transform="translate(50 40) scale(2)" width="92" height="70" rx="12" fill="url(#ink)"/>
    <circle id="cut" cx="200" cy="110" r="55" fill="#ffbc6a"/>
    <style>polygon.mint { fill: #53b7a1 }</style>
    <polygon id="far" class="mint" points="300,80 325,133 275,133"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  await button('rect base').click();
  await button('转为路径').click();
  const result = frame.locator('path#base');
  await expect(result).toHaveAttribute('d', /A12 12/);
  await expect(result).not.toHaveAttribute('rx');
  await button('撤销').click();
  await button('polygon far').click();
  await button('转为路径').click();
  await expect(frame.locator('path#far')).toHaveCSS('fill', 'rgb(83, 183, 161)');
  await button('撤销').click();
  await button('polygon far').click();
  await button('rect base').click({ modifiers: ['Control'] });
  await button('相交').click();
  await expect(viewer.getByText('运算结果为空，已保留原图形。')).toBeVisible();
  await expect(frame.locator('rect#base, polygon#far')).toHaveCount(2);
  await button('circle cut').click();
  await button('rect base').click({ modifiers: ['Control'] });
  await expect(button('减去')).toBeEnabled();
  await button('转为路径').scrollIntoViewIfNeeded();
  await viewer.screenshot({ path: testInfo.outputPath('svg-boolean.png'), style: 'nextjs-portal{display:none}' });
  await button('减去').click();
  await expect(result).toHaveAttribute('fill', 'url(#ink)');
  await expect(result).toHaveAttribute('transform', 'translate(50 40) scale(2)');
  await expect(frame.locator('#cut')).toHaveCount(0);
  expect(await result.evaluate(el => [20, 70].map(x => (el as SVGPathElement).isPointInFill(new DOMPoint(x, 35))))).toEqual([true, false]);
  await button('撤销').click();
  await expect(viewer.getByText('已选中 2 个图层')).toBeVisible();
  await expect(frame.locator('circle#cut')).toHaveCount(1);
  await button('重做').click();
  await expect(result).toBeVisible();
  await button('路径节点').click();
  await expect(viewer.locator('[data-handle="end"]').first()).toBeVisible();
  await viewer.screenshot({ path: testInfo.outputPath('svg-boolean-result.png'), style: 'nextjs-portal{display:none}' });
  const saved = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects/' + id + '/files');
  await button('保存').click();
  expect((await saved).ok()).toBe(true);
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).toContain('<path id="base"');
  expect(xml).not.toContain('id="cut"');
  expect(xml).toContain('id="far"');
});

test('[P1] create and edit SVG masks without changing shared definitions', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG masks');
  const name = 'masks.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <defs><clipPath id="shared"><circle cx="25" cy="25" r="20"/></clipPath></defs>
    <rect id="left" width="50" height="50" clip-path="url(#shared)" fill="#6ec8ab"/>
    <rect id="right" width="50" height="50" transform="translate(305 0)" clip-path="url(#shared)" fill="#745daf"/>
    <rect id="photo" x="43" y="30" width="274" height="160" fill="#5094ce"/>
    <polygon id="hills" points="43,190 120,80 190,150 278,74 317,190" fill="#224f76"/>
    <circle id="window" cx="180" cy="110" r="76" fill="#e8a451"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  const field = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const setX = async (value: string) => {
    await field('X 坐标').fill(value);
    await field('X 坐标').press('Enter');
  };
  await button('rect photo').click();
  await button('circle window').click({ modifiers: ['Shift'] });
  await button('创建蒙版').click();
  const group = frame.locator('g[data-hidesign-mask-group]');
  await expect(group).toHaveAttribute('clip-path', /url/);
  await expect(field('宽度')).toHaveValue('152');
  await field('旋转').fill('-30');
  await field('旋转').press('Enter');
  await expect(field('旋转')).toHaveValue('-30');
  await expect(field('宽度')).toHaveValue('152');
  await expect(field('高度')).toHaveValue('152');
  await button('撤销').click();
  await expect(field('旋转')).toHaveValue('0');
  await button('展开图层 蒙版组').click();
  await expect(button('编辑蒙版 蒙版组')).toBeVisible();
  await viewer.screenshot({ path: testInfo.outputPath('svg-mask.png'), style: 'nextjs-portal{display:none}' });
  await button('编辑蒙版 蒙版组').click();
  await expect(frame.locator('[data-hidesign-focus] #window')).toHaveCount(1);
  await expect(group).toHaveCSS('clip-path', 'none');
  await viewer.screenshot({ path: testInfo.outputPath('svg-clip-edit.png'), style: 'nextjs-portal{display:none}' });
  await setX('130');
  await button('取消').click();
  await expect(frame.locator('clipPath #window')).not.toHaveAttribute('transform');
  const enabled = viewer.getByRole('switch', { name: '启用蒙版' });
  await enabled.click();
  await expect(group).not.toHaveAttribute('clip-path');
  await expect(field('宽度')).toHaveValue('274');
  await enabled.click();
  await expect(group).toHaveAttribute('clip-path', /url/);
  await button('编辑蒙版').click();
  await expect(frame.locator('[data-hidesign-focus] #window')).toHaveCount(1);
  await setX('94');
  await button('完成').click();
  await expect(frame.locator('clipPath #window')).toHaveAttribute('transform', /translate|matrix/);
  await expect(field('X 坐标')).toHaveValue('94');
  await button('编辑内容').click();
  await expect(field('宽度')).toHaveValue('274');
  await expect(frame.locator('[data-mask-boundary] circle')).toBeVisible();
  await setX('55');
  await button('完成').click();
  await expect(frame.locator('#photo')).toHaveAttribute('transform', /translate|matrix/);
  await button('释放蒙版').click();
  await expect(frame.locator('svg > circle#window')).toHaveCount(1);
  await expect(group).toHaveCount(0);
  await button('撤销').click();
  await expect(group).toHaveCount(1);
  await button('rect left').click();
  await button('编辑蒙版').click();
  await setX('10');
  await button('完成').click();
  await expect(frame.locator('#left')).not.toHaveAttribute('clip-path', 'url(#shared)');
  await expect(frame.locator('#right')).toHaveAttribute('clip-path', 'url(#shared)');
  await expect(frame.locator('#shared circle')).not.toHaveAttribute('transform');
  await expect(frame.locator('[data-hidesign-focus]')).toHaveCount(0);
  await button('编辑内容').click();
  await setX('6');
  const saved = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects/' + id + '/files');
  await button('保存').click();
  expect((await saved).ok()).toBe(true);
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).not.toMatch(/data-hidesign-(?:session|subject|focus)|data-mask-boundary/);
  await expect(frame.locator('g[clip-path] > #left')).toHaveAttribute('transform', /translate|matrix/);
  await expect(frame.locator('#right')).toHaveAttribute('clip-path', 'url(#shared)');
});

test('[P1] apply and revise SVG gradient masks with linked transforms', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG fade');
  const name = 'fade.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <defs><linearGradient id="fade"><stop stop-color="white"/><stop offset="1" stop-color="white" stop-opacity="0"/></linearGradient></defs>
    <rect id="art" x="30" y="30" width="300" height="160" rx="15" fill="#326397"/>
    <rect id="shade" x="40" y="40" width="280" height="140" fill="url(#fade)"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  await button('rect art').click();
  await button('rect shade').click({ modifiers: ['Control'] });
  await button('创建蒙版').click();
  const group = frame.locator('g[data-hidesign-mask-group]');
  await expect(group).toHaveAttribute('clip-path', /url/);
  const change = async (label: string) => {
    await viewer.getByRole('combobox', { name: /^类型/ }).click();
    await page.getByRole('option', { name: new RegExp(label) }).click();
  };
  await change('透明度蒙版');
  await expect(frame.locator('mask')).toHaveAttribute('mask-type', 'alpha');
  await expect(group).toHaveAttribute('mask', /url/);
  await viewer.screenshot({ path: testInfo.outputPath('svg-fade.png'), style: 'nextjs-portal{display:none}' });
  await button('编辑蒙版').click();
  await expect(frame.locator('mask > use')).toHaveAttribute('href', '#shade');
  await button('选择填充').click();
  await page.getByRole('dialog', { name: '选择填充' }).getByRole('button', { name: '添加色标' }).click();
  await page.keyboard.press('Escape');
  await button('选择与移动').click();
  await button('完成').click();
  await expect(frame.locator('linearGradient stop')).toHaveCount(3);
  await expect(frame.locator('mask > use')).toHaveCount(0);
  await change('亮度蒙版');
  await expect(frame.locator('mask')).toHaveAttribute('mask-type', 'luminance');
  await viewer.getByRole('switch', { name: '关联变换' }).click();
  await expect(group).toHaveAttribute('data-hidesign-mask-linked', 'true');
  await button('编辑蒙版').click();
  const x = viewer.getByRole('spinbutton', { name: 'X 坐标' });
  await x.fill('55');
  await x.press('Enter');
  await button('完成').click();
  await expect(group).toHaveAttribute('transform', /matrix/);
  await expect(x).toHaveValue('55');
  await button('撤销').click();
  await expect(group).not.toHaveAttribute('transform');
});

test('[P1] isolate imported CSS masks and protect stacked SVG masks', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG imported masks');
  const name = 'imported-masks.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <style>.crop { clip-path: url("#window") !important } .fade { mask: url(#fade) } .alpha { mask-type:alpha }</style>
    <defs>
      <clipPath id="window"><circle id="edge" cx="50" cy="50" r="40"/></clipPath>
      <mask id="fade" class="alpha"><rect width="80" height="80" fill="white"/></mask>
      <mask id="nested"><rect class="crop" width="80" height="80" fill="white"/></mask>
    </defs>
    <rect id="first" class="crop" width="100" height="100" fill="#efac53"/>
    <rect id="second" class="crop" width="100" height="100" transform="translate(110 0)" fill="#5680ef"/>
    <g id="outer" class="crop" transform="translate(220 0)"><rect id="inner" class="fade" width="100" height="100" fill="#65bf9a"/></g>
    <rect id="stack" class="crop fade" width="100" height="100" transform="translate(0 110)" fill="#429b98"/>
    <rect id="inside" mask="url(#nested)" width="100" height="100" transform="translate(110 110)" fill="#ec784d"/>
    <path id="holes" d="M220 110h100v100h-100z m20 20h60v60h-60z" fill-rule="evenodd" fill="#694aba"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  const panel = viewer.getByRole('region', { name: '属性', exact: true });
  const tag = panel.locator('code');
  await button('path holes').click();
  await expect(tag).toHaveText('cpath');
  await expect(tag).toHaveAttribute('title', '复合路径 · <path>');
  await button('rect stack').click();
  await expect(tag).toHaveText('maskg');
  await expect(tag).toHaveAttribute('title', '蒙版组 · <rect>');
  await expect(panel.getByText('#window')).toBeVisible();
  await expect(panel.getByText('#fade')).toBeVisible();
  await expect(panel.getByText('透明度蒙版')).toBeVisible();
  await expect(viewer.getByText('双击编辑内容，单击选中蒙版组。')).toHaveCount(0);
  await expect(button('释放蒙版')).toHaveCount(0);
  await viewer.screenshot({ path: testInfo.outputPath('svg-mask-stack.png'), style: 'nextjs-portal{display:none}' });
  await button('rect inside').click();
  await expect(panel.getByText(/蒙版轮廓内/)).toBeVisible();
  await expect(button('编辑蒙版')).toHaveCount(0);
  await button('展开图层 outer').click();
  await button('rect inner').click();
  await expect(panel.getByText(/外层蒙版/)).toBeVisible();
  const enabled = viewer.getByRole('switch', { name: '启用蒙版' });
  await enabled.click();
  await expect(frame.locator('#inner')).toHaveCSS('mask-image', 'none');
  await expect(frame.locator('#outer')).toHaveCSS('clip-path', /window/);
  await enabled.click();
  await expect(frame.locator('#inner')).toHaveCSS('mask-image', /fade/);
  await button('rect first').click();
  await button('编辑蒙版').click();
  await expect(tag).toHaveText('mshape');
  await expect(tag).toHaveAttribute('title', '蒙版轮廓 · <circle>');
  const x = panel.getByRole('spinbutton', { name: 'X 坐标', exact: true });
  await x.fill('18');
  await x.press('Enter');
  await button('完成').click();
  await expect(frame.locator('#first')).toHaveCSS('clip-path', /hd-mask-/);
  await expect(frame.locator('#second')).toHaveCSS('clip-path', /window/);
  await expect(frame.locator('#edge')).not.toHaveAttribute('transform');
  await expect(frame.locator('clipPath[id^="hd-mask-"] circle')).toHaveAttribute('transform', /matrix|translate/);
  await button('释放蒙版').click();
  await expect(frame.locator('#first')).toHaveCSS('clip-path', 'none');
  await expect(tag).toHaveText('rect');
  await button('撤销').click();
  await expect(frame.locator('#first')).toHaveCSS('clip-path', /hd-mask-/);
  const savedResponse = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects/' + id + '/files');
  await button('保存').click();
  const response = await savedResponse;
  expect(response.ok(), response.ok() ? '' : await response.text()).toBe(true);
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const saved = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(saved).toContain('.crop { clip-path: url("#window") !important }');
  expect(saved).not.toContain('data-hidesign-session');
});

test('[P1] edit reversible SVG booleans, outlines and compound paths', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG advanced');
  const name = 'advanced.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <rect id="base" x="50" y="30" width="140" height="134" rx="14" fill="#429b98"/>
    <circle id="ring" cx="202" cy="96" r="63" fill="#694aba"/>
    <path id="line" fill="none" stroke="#ec784d" stroke-width="9" stroke-linecap="round" d="M60 196L92 195L125 196L155 195L195 196L260 195"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  const tools = async () => {
    if (await button('路径工具').getAttribute('aria-expanded') === 'false') await button('路径工具').click();
  };
  const field = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const path = frame.locator('path#base');
  await button('rect base').click();
  await button('circle ring').click({ modifiers: ['Control'] });
  await viewer.getByRole('switch', { name: '保留原图形' }).click();
  await button('联合').click();
  await expect(path.locator('metadata')).toHaveAttribute('data-hidesign-boolean', 'unite');
  const tag = viewer.getByRole('region', { name: '属性', exact: true }).locator('code');
  await expect(tag).toHaveText('boolg');
  await expect(tag).toHaveAttribute('title', '布尔组合 · <path>');
  await expect(viewer.getByText('布尔组合 · 联合')).toBeVisible();
  await expect(field('宽度')).toHaveValue('215');
  const saved = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects/' + id + '/files');
  await button('保存').click();
  expect((await saved).ok()).toBe(true);
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).toContain('data-hidesign-boolean="unite"');
  expect(xml).not.toContain('data-hidesign-session');
  await viewer.getByRole('tab', { name: '源码', exact: true }).click();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await button('path base').click();
  await button('编辑原图形').click();
  await expect(frame.locator('[data-hidesign-focus] circle')).toHaveCount(1);
  await field('X 坐标').fill('160');
  await field('X 坐标').press('Enter');
  await viewer.screenshot({ path: testInfo.outputPath('svg-operands.png'), style: 'nextjs-portal{display:none}' });
  await button('完成').click();
  await expect(frame.locator('[data-hidesign-focus]')).toHaveCount(0);
  await expect(field('宽度')).toHaveValue('236');
  await button('转为普通路径').click();
  await expect(path.locator('metadata')).toHaveCount(0);
  await button('撤销').click();
  await button('恢复原图形').click();
  await expect(frame.locator('circle#ring')).toHaveCount(1);
  await tools();
  await button('分割重叠区域').click();
  await expect(viewer.getByText('已选中 3 个图层')).toBeVisible();
  await button('撤销').click();
  await tools();
  await button('建立复合路径').click();
  await expect(path).toHaveAttribute('d', /zM/);
  await expect(tag).toHaveText('cpath');
  await tools();
  await button('拆分复合路径').click();
  await expect(viewer.getByText('已选中 2 个图层')).toBeVisible();
  await button('path base').click();
  await tools();
  await button('偏移路径').click();
  await field('偏移距离').fill('5');
  await expect(frame.locator('[data-path-preview="offset"]')).toBeVisible();
  await viewer.screenshot({ path: testInfo.outputPath('svg-offset.png'), style: 'nextjs-portal{display:none}' });
  await button('应用').click();
  await expect(field('宽度')).toHaveValue('150');
  await expect(frame.locator('[data-path-preview]')).toHaveCount(0);
  await button('path line').click();
  await tools();
  await button('简化路径').click();
  await field('简化容差').fill('2');
  await expect(frame.locator('[data-path-preview="simplify"]')).toHaveCount(1);
  await button('应用').click();
  await expect(frame.locator('#line')).not.toHaveAttribute('d', /L92/);
  await tools();
  await button('描边转轮廓').click();
  await expect(frame.locator('#line')).toHaveAttribute('d', /z$/);
  await expect(frame.locator('#line')).toHaveCSS('stroke', 'none');
  await expect(frame.locator('#line')).toHaveCSS('fill', 'rgb(236, 120, 77)');
  await viewer.screenshot({ path: testInfo.outputPath('svg-advanced.png'), style: 'nextjs-portal{display:none}' });
});

test('[P1] resize SVG geometry without stretching the stroke or accumulating scale', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG shape size');
  const name = 'outline.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
    <style>.outline{fill:none;stroke:black;stroke-width:0.4}</style>
    <rect id="box" class="outline" x="8" y="4" width="2" height="1.6" rx="0.1"/>
    <rect id="scaled" x="1" y="9" width="2" height="2" transform="scale(2 1)" class="outline"/>
    <g id="pair"><circle cx="9" cy="11" r="1"/><circle cx="12" cy="11" r="1"/></g>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const box = viewer.frameLocator('iframe').locator('#box');
  const width = viewer.getByRole('spinbutton', { name: '宽度', exact: true });
  const setWidth = async (value: string) => {
    await width.fill(value);
    await width.press('Enter');
  };
  await button('rect box').click();
  await setWidth('4');
  await expect(box).not.toHaveAttribute('transform');
  await expect(box).toHaveAttribute('width', '4');
  await expect(box).toHaveAttribute('height', '1.6');
  await expect(box).toHaveAttribute('rx', '0.1');
  const west = (await viewer.locator('[data-selection-grip="w"]').boundingBox())!;
  const x = west.x + west.width / 2, y = west.y + west.height / 2;
  const drag = async () => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 38, y, { steps: 3 });
    await expect(box).not.toHaveAttribute('transform');
    await expect(box).toHaveCSS('stroke-width', '0.4px');
    expect(Number(await box.getAttribute('width'))).toBeGreaterThan(4);
    expect(Number(await box.getAttribute('width')) + Number(await box.getAttribute('x'))).toBeCloseTo(12, 5);
  };
  await drag();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(box).toHaveAttribute('width', '4');
  await expect(box).toHaveAttribute('x', '8');
  await drag();
  const finalWidth = await box.getAttribute('width');
  await page.mouse.up();
  await expect(box).toHaveAttribute('width', finalWidth!);
  await button('撤销').click();
  await expect(box).toHaveAttribute('width', '4');
  await button('重做').click();
  await expect(box).toHaveAttribute('width', finalWidth!);
  await viewer.screenshot({ path: testInfo.outputPath('svg-stroke-resize.png'), style: 'nextjs-portal{display:none}' });
  await button('rect scaled').click();
  await expect(viewer.getByText('X 200% Y 100%')).toBeVisible();
  await setWidth('6');
  const scaled = viewer.frameLocator('iframe').locator('#scaled');
  await expect(scaled).toHaveAttribute('width', '3');
  await expect(scaled).toHaveAttribute('transform', 'scale(2 1)');
  await button('应用本层缩放').click();
  await expect(scaled).not.toHaveAttribute('transform');
  await expect(scaled).toHaveAttribute('width', '6');
  await expect(scaled).toHaveAttribute('x', '2');
  await expect(width).toHaveValue('6');
  await expect(viewer.getByText('图形缩放')).toHaveCount(0);
  await button('撤销').click();
  await expect(scaled).toHaveAttribute('transform', 'scale(2 1)');
  await expect(scaled).toHaveAttribute('width', '3');
  await button('g pair').click();
  await page.keyboard.press('k');
  await expect(button('整体缩放')).toHaveAttribute('aria-pressed', 'true');
  await setWidth('10');
  await expect(viewer.getByRole('spinbutton', { name: '缩放倍率' })).toHaveValue('200');
  await expect(viewer.frameLocator('iframe').locator('#pair circle').first()).toHaveAttribute('r', '1');
  await page.keyboard.press('v');
  await expect(viewer.getByText('X 200% Y 200%')).toBeVisible();
  await viewer.screenshot({ path: testInfo.outputPath('svg-scale-info.png'), style: 'nextjs-portal{display:none}' });
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  const saved = xml.match(/<rect id="box"[^>]+>/)?.[0];
  expect(saved).toContain('width="' + finalWidth + '"');
  expect(saved).not.toContain('transform');
  expect(xml).toContain('stroke-width:0.4');
});

test('[P1] switch SVG resize and scale tools with nested masks and editable booleans', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG scale tools');
  const name = 'scale-tools.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240">
    <defs><clipPath id="window"><rect width="50" height="40"/></clipPath></defs>
    <g id="scene" stroke="#243861" stroke-width="2" fill="#8db6fe" transform="translate(50 55)">
      <g id="cut" clip-path="url(#window)"><rect id="box" x="5" y="5" width="60" height="30" rx="4"/></g>
      <path id="combined" d="M60 5H105V35H60Z" fill="#fea984"><metadata data-hidesign-boolean="unite">&lt;svg xmlns="http://www.w3.org/2000/svg"&gt;&lt;rect x="60" y="5" width="25" height="30"/&gt;&lt;rect x="80" y="5" width="25" height="30"/&gt;&lt;/svg&gt;</metadata></path>
    </g>
    <rect transform="translate(300 120)" clip-path="url(#window)" width="100" height="80" fill="#91c5aa"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const input = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const set = async (name: string, value: string) => {
    await input(name).fill(value);
    await input(name).press('Enter');
  };
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  const box = frame.locator('#box');
  const scaleX = () => box.evaluate(el => {
    const node = el as SVGGraphicsElement;
    return node.getScreenCTM()!.a / node.ownerSVGElement!.getScreenCTM()!.a;
  });
  await button('g scene').click();
  await expect(input('宽度')).toHaveValue('100');
  await set('宽度', '120');
  await expect(box).toHaveAttribute('width', '72');
  await expect(box).toHaveAttribute('rx', '4');
  await expect(frame.locator('#combined metadata')).toContainText('width="30"');
  await expect(frame.locator('#window rect')).toHaveAttribute('width', '50');
  expect(await scaleX()).toBeCloseTo(1);
  await button('整体缩放').click();
  await expect(input('缩放倍率')).toHaveValue('100');
  await set('缩放倍率', '200');
  await expect(input('宽度')).toHaveValue('240');
  await expect(input('高度')).toHaveValue('60');
  await set('缩放倍率', '150');
  await expect(input('宽度')).toHaveValue('180');
  await expect(box).toHaveAttribute('width', '72');
  expect(await scaleX()).toBeCloseTo(1.5);
  await viewer.screenshot({ path: testInfo.outputPath('svg-scale-tool.png'), style: 'nextjs-portal{display:none}' });
  const edge = (await viewer.locator('[data-selection-grip="e"]').boundingBox())!;
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + 36, edge.y + edge.height / 2, { steps: 3 });
  expect(Number(await input('高度').inputValue())).toBeGreaterThan(45);
  await page.mouse.up();
  await button('撤销').click();
  await expect(input('缩放倍率')).toHaveValue('150');
  await page.keyboard.press('v');
  await expect(input('缩放倍率')).toHaveCount(0);
  await button('撤销').click();
  await button('撤销').click();
  await button('撤销').click();
  await expect(box).toHaveAttribute('width', '60');
  await expect(frame.locator('#combined metadata')).toContainText('width="25"');
  await expect(frame.locator('#cut')).not.toHaveAttribute('transform');
});

test('[P1] edit SVG layer transforms independently of ancestors and bake or restore the source', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG affine controls');
  const name = 'affine.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 240">
    <g id="frame" transform="translate(128 90) rotate(15) scale(1.5)">
      <rect id="tile" x="-40" y="-20" width="80" height="40" rx="5" fill="#7195f9" transform="skewY(30)"/>
    </g>
    <path id="arrow" d="M0 0H40V-15L70 12L40 40V25H0Z" fill="#389777" transform="translate(258 142)"/>
    <rect id="original" width="10" height="10" transform="rotate(7 20 20) translate(50,55)"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const input = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const set = async (name: string, value: string) => {
    await input(name).fill(value);
    await input(name).press('Enter');
  };
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const svg = viewer.frameLocator('iframe');
  const tile = svg.locator('#tile');
  const center = () => tile.evaluate(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return [x + width / 2, y + height / 2];
  });
  await expect(tile).toBeVisible();
  const box = (await tile.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(input('旋转')).toHaveValue('15');
  await expect(button('更多变换')).toHaveAttribute('aria-expanded', 'false');
  await button('更多变换').click();
  await expect(input('本层旋转')).toHaveValue('0');
  await expect(input('X 缩放')).toHaveValue('100');
  await expect(input('垂直倾斜')).toHaveValue('30');
  const before = await center();
  await set('X 缩放', '125');
  await set('Y 缩放', '80');
  await set('水平倾斜', '-10');
  await set('垂直倾斜', '25');
  await button('水平翻转').click();
  await expect(button('水平翻转')).not.toHaveAttribute('aria-pressed');
  expect(await tile.evaluate(el => (el as SVGGraphicsElement).getCTM()!.a)).toBeLessThan(0);
  await expect(input('旋转')).toHaveValue('15');
  await expect(input('X 缩放')).toHaveValue('125');
  await expect(input('Y 缩放')).toHaveValue('80');
  await expect(svg.locator('#frame')).toHaveAttribute('transform', 'translate(128 90) rotate(15) scale(1.5)');
  const after = await center();
  after.forEach((value, i) => expect(value).toBeCloseTo(before[i]!, 3));
  await button('应用并转为路径').scrollIntoViewIfNeeded();
  await viewer.screenshot({ path: testInfo.outputPath('svg-affine.png'), style: 'nextjs-portal{display:none}' });
  const transformed = await tile.getAttribute('transform');
  await button('重置变换').click();
  await expect(tile).not.toHaveAttribute('transform');
  await expect(input('旋转')).toHaveValue('15');
  await button('撤销').click();
  await expect(tile).toHaveAttribute('transform', transformed!);
  await button('应用并转为路径').click();
  await expect(svg.locator('path#tile')).toBeVisible();
  await expect(tile).not.toHaveAttribute('transform');
  await button('撤销').click();
  await expect(svg.locator('rect#tile')).toHaveAttribute('transform', transformed!);
  await button('path arrow').click();
  await button('rect original').click({ modifiers: ['Control'] });
  await button('水平翻转').click();
  await expect(svg.locator('#original')).not.toHaveAttribute('transform', 'rotate(7 20 20) translate(50,55)');
  await expect(svg.locator('#arrow')).not.toHaveAttribute('transform', 'translate(258 142)');
  await button('撤销').click();
  await expect(svg.locator('#original')).toHaveAttribute('transform', 'rotate(7 20 20) translate(50,55)');
  await expect(svg.locator('#arrow')).toHaveAttribute('transform', 'translate(258 142)');
  await button('path arrow').click();
  await button('垂直翻转').click();
  await expect(button('垂直翻转')).not.toHaveAttribute('aria-pressed');
  expect(await svg.locator('#arrow').evaluate(el => (el as SVGGraphicsElement).getCTM()!.d)).toBeLessThan(0);
  await set('旋转', '25');
  await button('旋转归零').click();
  await expect(input('旋转')).toHaveValue('0');
  if (await button('更多变换').getAttribute('aria-expanded') === 'false') await button('更多变换').click();
  await button('应用变换').click();
  await expect(svg.locator('#arrow')).not.toHaveAttribute('transform');
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).toContain('rotate(7 20 20) translate(50,55)');
  expect(xml).toContain(transformed!);
});

test('[P1] drag SVG pivots, resize skewed edges and cross handles with both tools', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG pivot');
  const name = 'pivot.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
    <g id="group" transform="translate(180 145) rotate(15)">
      <rect id="card" x="-40" y="-28" width="80" height="56" rx="5" stroke="#2146aa" stroke-width="3"
        fill="#7195f9" transform="skewX(-22) skewY(12)"/>
    </g>
    <path id="arrow" d="M290 190h35v-12l25 22-25 22v-12h-35Z" fill="#359675"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const input = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const grip = (key: string) => viewer.locator('[data-selection-grip="' + key + '"]');
  const center = async (key: string) => {
    const b = (await grip(key).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const near = async (key: string, expected: { x: number; y: number }) => {
    const p = await center(key);
    expect(Math.hypot(p.x - expected.x, p.y - expected.y)).toBeLessThan(.25);
  };
  const drag = async (key: string, end: { x: number; y: number }) => {
    const start = await center(key);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 5 });
  };
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const card = viewer.frameLocator('iframe').locator('#card');
  await button('展开图层 group').click();
  await button('rect card').click();
  const paper = (await viewer.locator('iframe').boundingBox())!;
  const corners = await card.evaluate(node => {
    const el = node as SVGGraphicsElement;
    const box = el.getBBox();
    return [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => {
      const p = new DOMPoint(box.x + u! * box.width, box.y + v! * box.height).matrixTransform(el.getScreenCTM()!);
      return { x: p.x, y: p.y };
    });
  });
  for (const [i, key] of ['nw', 'ne', 'se', 'sw'].entries()) {
    await near(key, { x: paper.x + corners[i]!.x, y: paper.y + corners[i]!.y });
  }
  const nw = await center('nw');
  await expect(grip('pivot')).toHaveCount(0);
  await button('调整旋转中心').click();
  const middle = await center('pivot');
  await drag('pivot', { x: nw.x + 2, y: nw.y });
  await page.mouse.up();
  await near('pivot', nw);
  await expect(button('撤销')).toBeDisabled();
  await viewer.screenshot({ path: testInfo.outputPath('svg-pivot.png'), style: 'nextjs-portal{display:none}' });
  await input('旋转').fill('45');
  await input('旋转').press('Enter');
  await near('nw', nw);
  await near('pivot', nw);
  await expect(input('旋转')).toHaveValue('45');
  const knob = await center('rotate');
  await page.keyboard.down('Shift');
  await drag('rotate', { x: nw.x + knob.y - nw.y, y: nw.y - knob.x + nw.x });
  await expect(viewer.locator('[data-svg-transform-readout]')).toHaveText('-45°');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await near('nw', nw);
  await expect(input('旋转')).toHaveValue('-45');
  await button('撤销').click();
  await button('撤销').click();
  await near('pivot', nw);
  await page.mouse.dblclick(nw.x, nw.y);
  await near('pivot', middle);
  await button('调整旋转中心').click();
  const w = await center('w'), e = await center('e');
  const end = { x: w.x + (w.x - e.x) / 2, y: w.y + (w.y - e.y) / 2 };
  for (const scale of [false, true]) {
    if (scale) await button('整体缩放').click();
    await page.keyboard.down('Alt');
    await drag('e', end);
    const held = await center('e');
    await near('w', w);
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await near('w', held);
    await near('e', w);
    const width = Number(await card.getAttribute('width'));
    expect(Math.abs(width - (scale ? 80 : 40))).toBeLessThan(1);
    await expect(card).toHaveAttribute('stroke-width', '3');
    await expect(input('旋转')).toHaveValue('15');
    await button('撤销').click();
    await near('e', e);
    await expect(card).toHaveAttribute('transform', 'skewX(-22) skewY(12)');
  }
  await page.keyboard.press('v');
  await button('path arrow').click({ modifiers: ['Control'] });
  await button('调整旋转中心').click();
  const anchor = await center('nw');
  await drag('pivot', anchor);
  await page.mouse.up();
  await input('旋转').fill('30');
  await input('旋转').press('Enter');
  await near('nw', anchor);
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).not.toContain('data-selection-grip');
  expect(xml).not.toContain('pivot');
});

test('[P1] rotate SVG frames with nested artwork and resize along their own axes', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG rotated');
  const name = 'rotated.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <g id="scene" transform="translate(118 96) rotate(17) scale(2)">
      <rect id="leaf" x="-22" y="-12" width="44" height="24" rx="3" fill="#358f82" transform="rotate(14)"/>
    </g>
    <rect id="stone" x="225" y="112" width="55" height="32" fill="#cc875a" rx="6" transform="rotate(-10 252 128)"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  const input = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const set = async (name: string, value: string) => {
    await input(name).fill(value);
    await input(name).press('Enter');
  };
  const grip = (name: string) => viewer.locator('[data-selection-grip="' + name + '"]');
  const center = async (name: string) => {
    const box = (await grip(name).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const checkCorners = async () => {
    const paper = (await viewer.locator('iframe').boundingBox())!;
    const points = await frame.locator('#leaf').evaluate(node => {
      const el = node as SVGGraphicsElement;
      const { x, y, width, height } = el.getBBox();
      return [[x, y], [x + width, y + height]].map(([x, y]) => {
        const p = new DOMPoint(x, y).matrixTransform(el.getScreenCTM()!);
        return { x: p.x, y: p.y };
      });
    });
    for (const [i, key] of ['nw', 'se'].entries()) {
      const p = await center(key);
      expect(p.x - paper.x).toBeCloseTo(points[i]!.x, 1);
      expect(p.y - paper.y).toBeCloseTo(points[i]!.y, 1);
    }
  };
  await button('展开图层 scene').click();
  await button('rect leaf').click();
  await expect(button('旋转 15°')).toHaveCount(0);
  await expect(input('旋转')).toHaveValue('31');
  await expect(input('宽度')).toHaveValue('88');
  await expect(input('高度')).toHaveValue('48');
  await expect(grip('e')).toHaveCSS('cursor', 'se-resize');
  await checkCorners();
  await viewer.screenshot({ path: testInfo.outputPath('svg-rotated.png'), style: 'nextjs-portal{display:none}' });
  const fixed = await center('nw');
  await set('宽度', '110');
  await expect(frame.locator('#leaf')).toHaveAttribute('transform', 'rotate(14)');
  expect(Number(await frame.locator('#leaf').getAttribute('width'))).toBeCloseTo(55, 4);
  await expect(input('高度')).toHaveValue('48');
  expect((await center('nw')).x).toBeCloseTo(fixed.x, 2);
  expect((await center('nw')).y).toBeCloseTo(fixed.y, 2);
  const east = await center('e');
  const readout = viewer.locator('[data-svg-transform-readout]');
  await page.mouse.move(east.x, east.y);
  await page.mouse.down();
  await expect(readout).toHaveCount(0);
  await page.keyboard.down('Alt');
  await page.mouse.move(east.x + 24, east.y + 15, { steps: 3 });
  await expect(readout).toContainText('× 48');
  expect(Number((await readout.innerText()).split(' ')[0])).toBeCloseTo(Number(await input('宽度').inputValue()), 2);
  const badge = (await readout.boundingBox())!;
  expect(badge.x - east.x - 24).toBeCloseTo(14, 0);
  expect(badge.y - east.y - 15).toBeCloseTo(16, 0);
  await viewer.screenshot({ path: testInfo.outputPath('svg-resize-readout.png'), style: 'nextjs-portal{display:none}' });
  await checkCorners();
  await page.mouse.up();
  await expect(readout).toHaveCount(0);
  await page.keyboard.up('Alt');
  await expect(input('旋转')).toHaveValue('31');
  await expect(input('高度')).toHaveValue('48');
  expect(Number(await input('宽度').inputValue())).toBeGreaterThan(110);
  expect((await center('nw')).x).toBeCloseTo(fixed.x, 2);
  expect((await center('nw')).y).toBeCloseTo(fixed.y, 2);
  await button('rect stone').click();
  await button('rect leaf').click();
  await button('放大').click();
  await expect(input('旋转')).toHaveValue('31');
  await checkCorners();
  const knob = await center('rotate'), west = await center('w'), right = await center('e');
  const cx = (west.x + right.x) / 2, cy = (west.y + right.y) / 2;
  expect(Math.atan2(knob.x - cx, cy - knob.y) * 180 / Math.PI).toBeCloseTo(31, 2);
  await page.mouse.move(knob.x, knob.y);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  await page.mouse.move(cx + 54, cy - 54, { steps: 3 });
  await expect(readout).toHaveText('45°');
  await page.mouse.move(cx + 68, cy - 36, { steps: 4 });
  await expect(readout).toHaveText('60°');
  await viewer.screenshot({ path: testInfo.outputPath('svg-rotate-readout.png'), style: 'nextjs-portal{display:none}' });
  await page.mouse.up();
  await expect(readout).toHaveCount(0);
  await page.keyboard.up('Shift');
  await expect(input('旋转')).toHaveValue('60');
  await checkCorners();
  await button('撤销').click();
  await expect(input('旋转')).toHaveValue('31');
  await button('rect stone').click({ modifiers: ['Control'] });
  await expect(button('旋转 15°')).toHaveCount(0);
  await expect(input('旋转')).toHaveValue('0');
  const width = Number(await input('宽度').inputValue());
  await set('旋转', '25');
  expect(Number(await input('宽度').inputValue())).toBeCloseTo(width, 2);
  await set('宽度', '190');
  await expect(input('宽度')).toHaveValue('190');
  await expect(input('旋转')).toHaveValue('25');
  const viewport = (await viewer.locator('[data-svg-viewport]').boundingBox())!;
  const corner = await center('se');
  await page.mouse.move(corner.x, corner.y);
  await page.mouse.down();
  await page.mouse.move(viewport.x + viewport.width - 3, viewport.y + viewport.height - 3, { steps: 4 });
  await expect(readout).toContainText('×');
  const flipped = (await readout.boundingBox())!;
  expect(flipped.x + flipped.width).toBeLessThan(viewport.x + viewport.width - 10);
  expect(flipped.y + flipped.height).toBeLessThan(viewport.y + viewport.height - 10);
  await page.keyboard.press('Escape');
  await expect(readout).toHaveCount(0);
  await page.mouse.up();
  await expect(input('宽度')).toHaveValue('190');
  await button('rect leaf').click();
  await button('rect stone').click({ modifiers: ['Control'] });
  await expect(input('旋转')).toHaveValue('0');
});

test('[P1] preview SVG shapes and constrain drawing while Shift is held', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG outlines');
  const name = 'outlines.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <path d="M40 166H320" stroke="#cfd6de" fill="none"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  await expect(frame.locator('svg > path')).toBeAttached();
  const sheet = (await viewer.locator('iframe').boundingBox())!;
  const dragTo = (x: number, y: number) => page.mouse.move(sheet.x + x * sheet.width / 360,
    sheet.y + y * sheet.height / 220, { steps: 3 });
  const readout = viewer.locator('[data-svg-transform-readout]');
  const preview = viewer.locator('[data-svg-drawing]');
  const shot = (file: string) => viewer.screenshot({ path: testInfo.outputPath(file), style: 'nextjs-portal{display:none}' });
  for (const [tool, tag, x, y, dx, dy] of [
    ['矩形', 'rect', 111, 145, -70, -53], ['椭圆', 'ellipse', 144, 75, 70, 45], ['直线', 'line', 246, 145, 75, -53],
  ] as const) {
    await button(tool).click();
    await dragTo(x, y);
    await page.mouse.down();
    await dragTo(x + dx, y + dy);
    const contour = preview.locator(tag);
    await expect(contour).toBeVisible();
    await expect(frame.locator(tag)).toHaveCount(0);
    // Compare projected geometry without the overlay's fixed-width stroke.
    const projected = () => contour.evaluate(node => {
      const shape = node as SVGGraphicsElement;
      const box = shape.getBBox(), matrix = shape.getScreenCTM()!;
      const start = new DOMPoint(box.x, box.y).matrixTransform(matrix);
      return { x: start.x, y: start.y, width: box.width * matrix.a, height: box.height * matrix.d };
    });
    const free = await projected();
    expect(free.width).toBeCloseTo(Math.abs(dx) * sheet.width / 360, 0);
    expect(free.height).toBeCloseTo(Math.abs(dy) * sheet.height / 220, 0);
    if (tag === 'ellipse') await shot('svg-ellipse-outline.png');
    await page.keyboard.down('Shift');
    await expect.poll(async () => {
      const box = await projected();
      return Math.abs(box.width - box.height);
    }).toBeLessThan(.01);
    const locked = await projected();
    const [w, h] = (await readout.innerText()).split(' × ').map(Number);
    expect(w).toBe(h);
    if (tag === 'line') {
      expect(Number(await contour.getAttribute('y2'))).toBeLessThan(Number(await contour.getAttribute('y1')));
      const badge = (await readout.boundingBox())!;
      expect(badge.y + badge.height).toBeLessThan(sheet.y + (y + dy) * sheet.height / 220);
      await shot('svg-line-outline.png');
    }
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await expect(preview).toHaveCount(0);
    await expect(frame.locator(tag)).toBeVisible();
    const final = await frame.locator(tag).evaluate(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return { x, y, width, height };
    });
    expect(final.x + sheet.x).toBeCloseTo(locked.x, 1);
    expect(final.y + sheet.y).toBeCloseTo(locked.y, 1);
    expect(final.width).toBeCloseTo(locked.width, 1);
    expect(final.height).toBeCloseTo(locked.height, 1);
  }
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).not.toContain('data-svg-drawing');
  expect(xml).toMatch(/<line\b/);
});

test('[P1] keep the XML declaration when masking two closed SVG paths inside a group', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG group-mask');
  const name = 'group-mask.svg';
  await seedProjectFile(page, id, name, `<?xml version="1.0" encoding="UTF-8"?>
<!--keep-->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220">
    <g id="scene" transform="translate(30 15)">
      <path id="base" d="M20 30H210V155H20Z" fill="#efac53"/>
      <path id="notch" d="M185 15A80 80 0 1 0 260 125H185Z" fill="#5680ef"/>
    </g>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  const group = frame.locator('#scene > g[data-hidesign-mask-group]');
  const properties = viewer.getByRole('region', { name: '属性', exact: true });
  const tag = properties.locator('code');
  await button('展开图层 scene').click();
  await button('path base').click();
  await expect(tag).toHaveText('path');
  await expect(properties.getByText('base', { exact: true })).toBeVisible();
  await button('path notch').click({ modifiers: ['Control'] });
  await button('创建蒙版').click();
  await expect(group.locator('#base')).toBeVisible();
  await expect(tag).toHaveText('maskg');
  await expect(properties.getByText('蒙版组', { exact: true })).toBeVisible();
  await expect(frame.locator('clipPath > #notch')).toHaveCount(1);
  await expect(viewer.getByRole('alert')).toHaveCount(0);
  await viewer.screenshot({ path: testInfo.outputPath('svg-group-mask.png'), style: 'nextjs-portal{display:none}' });
  await button('撤销').click();
  await expect(frame.locator('#scene > path')).toHaveCount(2);
  await button('重做').click();
  await expect(group).toHaveCount(1);
  await button('g 蒙版组').dblclick();
  const rename = viewer.getByRole('textbox', { name: '图层名称' });
  const nameAfterEdit = '右侧的月牙形蒙版组，保留完整的图层名称';
  await rename.fill(nameAfterEdit);
  await rename.press('Enter');
  const summaryName = properties.getByText(nameAfterEdit, { exact: true });
  await expect(summaryName).toHaveAttribute('title', nameAfterEdit);
  await expect(summaryName).toHaveCSS('text-overflow', 'ellipsis');
  await button('编辑蒙版').click();
  await expect(frame.locator('[data-hidesign-focus] #notch')).toHaveCount(1);
  await expect(tag).toHaveText('mshape');
  await expect(properties.getByText('notch', { exact: true })).toBeVisible();
  const x = viewer.getByRole('spinbutton', { name: 'X 坐标', exact: true });
  await x.fill('140');
  await x.press('Enter');
  await button('完成').click();
  await expect(frame.locator('clipPath > #notch')).toHaveAttribute('transform', /translate|matrix/);
  await expect(tag).toHaveText('maskg');
  await expect(summaryName).toBeVisible();
  await x.fill('150');
  await x.press('Enter');
  await expect(group).toHaveAttribute('transform', /translate|matrix/);
  await viewer.getByRole('tab', { name: '源码', exact: true }).click();
  const source = await viewer.locator('textarea').inputValue();
  expect(source).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<!--keep-->/);
  expect(source.match(/<\?xml\s/g)).toHaveLength(1);
  await button('保存').click();
  await expect(viewer.getByRole('status')).toContainText('已保存');
  const saved = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(saved).toBe(source);
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(group.locator('#base')).toBeVisible();
});

test('[P1] edit SVG geometry, canvas dimensions and viewBox in document units', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG geometry');
  const name = 'geometry.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" width="400px" height="200px" viewBox="-20 -10 200 100">
    <g id="scene" transform="translate(30 12) scale(2)">
      <rect id="leaf" x="5" y="4" width="20" height="12" fill="#328475" rx="2"/>
    </g>
    <rect id="stone" x="120" y="28" width="20" height="10" fill="#cf835c" rx="3"/>
    <rect id="beyond" x="182" y="20" width="8" height="10" fill="red"/>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  await expect(frame.locator('#leaf')).toBeVisible();
  expect(await frame.locator('#beyond').evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.ownerDocument.elementFromPoint(rect.left + 2, rect.top + 2) === el;
  })).toBe(false);
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const input = (name: string) => viewer.getByRole('spinbutton', { name, exact: true });
  const set = async (name: string, value: string) => {
    await input(name).fill(value);
    await input(name).press('Enter');
  };
  await button('展开图层 scene').click();
  await button('rect leaf').click();
  await expect(input('X 坐标')).toHaveValue('40');
  await expect(input('Y 坐标')).toHaveValue('20');
  await button('放大').click();
  await expect(input('宽度')).toHaveValue('40');
  await expect(input('高度')).toHaveValue('24');
  await set('X 坐标', '-4.5');
  await expect(input('X 坐标')).toHaveValue('-4.5');
  await button('锁定宽高比').click();
  await set('宽度', '60');
  await expect(input('高度')).toHaveValue('36');
  const east = (await viewer.locator('[data-selection-grip="e"]').boundingBox())!;
  await page.mouse.move(east.x + 4, east.y + 4);
  await page.mouse.down();
  await page.mouse.move(east.x + 19, east.y + 4, { steps: 3 });
  await page.mouse.up();
  const stretched = Number(await input('宽度').inputValue());
  expect(stretched).toBeGreaterThan(60);
  expect(Number(await input('高度').inputValue())).toBeCloseTo(stretched * .6, 3);
  await button('撤销').click();
  await set('旋转', '90');
  await expect(input('宽度')).toHaveValue('60');
  await expect(input('高度')).toHaveValue('36');
  await expect(input('旋转')).toHaveValue('90');
  await button('撤销').click();
  await expect(input('旋转')).toHaveValue('0');
  await button('适应画布').click();
  await viewer.screenshot({ path: testInfo.outputPath('svg-geometry.png'), style: 'nextjs-portal { display:none }' });
  await button('rect stone').click({ modifiers: ['Control'] });
  await expect(input('宽度')).toHaveValue('144.5');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowUp');
  await expect(input('X 坐标')).toHaveValue('-3.5');
  await expect(input('Y 坐标')).toHaveValue('10');
  await set('旋转', '30');
  await expect(input('旋转')).toHaveValue('30');
  await set('旋转', '0');
  await expect(input('宽度')).toHaveValue('144.5');
  const top = Number(await input('Y 坐标').inputValue());
  await page.keyboard.press('ArrowDown');
  expect(Number(await input('Y 坐标').inputValue())).toBeCloseTo(top + 1, 3);
  await expect(viewer.getByRole('note').getByRole('button')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(input('视图框 宽度')).toHaveValue('200');
  await expect(button('视图框')).toHaveCount(0);
  await button('移除视图框').click();
  await expect(viewer.locator('[data-original-sheet]')).toHaveCount(0);
  await expect(input('视图框 宽度')).toHaveCount(0);
  await expect(button('移除视图框')).toHaveCount(0);
  await expect(button('添加视图框')).toBeVisible();
  await viewer.screenshot({ path: testInfo.outputPath('svg-add-viewbox.png'), style: 'nextjs-portal { display:none }' });
  await button('添加视图框').click();
  await expect(button('视图框')).toHaveCount(0);
  await expect(button('移除视图框')).toBeVisible();
  await expect(input('视图框 X 坐标')).toHaveValue('0');
  await expect(input('视图框 宽度')).toHaveValue('400');
  await expect(input('视图框 高度')).toHaveValue('200');
  await set('视图框 宽度', '240');
  await expect(input('视图框 高度')).toHaveValue('120');
  await button('锁定为画布宽高比').click();
  await set('视图框 高度', '90');
  await expect(input('视图框 宽度')).toHaveValue('240');
  await expect(frame.locator('svg')).toHaveAttribute('width', '400px');
  await expect(frame.locator('svg')).toHaveAttribute('height', '200px');
  await button('撤销').click();
  await button('撤销').click();
  await expect(input('视图框 宽度')).toHaveValue('400');
  await button('撤销').click();
  await expect(button('添加视图框')).toBeVisible();
  await expect(input('视图框 宽度')).toHaveCount(0);
  await button('撤销').click();
  await expect(input('视图框 X 坐标')).toHaveValue('-20');
  await set('视图框 X 坐标', '-25');
  await expect(frame.locator('svg')).toHaveAttribute('viewBox', '-25 -10 200 100');
  const width = viewer.getByRole('textbox', { name: '宽度', exact: true });
  await button('锁定宽高比').click();
  await width.fill('640px');
  await width.press('Enter');
  await expect(viewer.getByRole('textbox', { name: '高度', exact: true })).toHaveValue('320px');
  await button('锁定宽高比').click();
  await viewer.screenshot({ path: testInfo.outputPath('svg-canvas-properties.png'), style: 'nextjs-portal { display:none }' });
  await width.fill('100%');
  const saved = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects/' + id + '/files');
  await width.press('Control+s');
  expect((await saved).ok()).toBe(true);
  const xml = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(xml).toContain('width="100%" height="320px" viewBox="-25 -10 200 100"');
  expect(xml).toContain('transform="translate(30 12) scale(2)"');
});

test('[P1] marquee and transform SVG selections across coordinate systems', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG selection');
  const name = 'layout.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200">
    <rect id="paper" width="360" height="200" fill="#fff8e9"/>
    <rect id="coral" x="35" y="35" width="36" height="24" rx="6" fill="#ef805e"/>
    <circle id="locked" data-hidesign-locked="true" cx="122" cy="53" r="9" fill="#d6c9aa"/>
    <circle id="hidden" display="none" cx="120" cy="90" r="12"/>
    <g id="orbit" transform="translate(166 98) rotate(-20)"><circle id="gold" r="17" fill="#ffb739"/></g>
    <g id="scaled" transform="translate(232 103) scale(1.2)"><rect id="pine" width="42" height="49" rx="6" fill="#2c7669"/></g>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const frame = viewer.frameLocator('iframe');
  await expect(frame.locator('#pine')).toBeVisible();
  const paper = viewer.locator('div:has(> iframe)');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const grip = (name: string) => paper.locator('[data-selection-grip="' + name + '"]');
  const checkZoomHandles = async () => {
    const samples = await grip('rotate').evaluate(async handle => {
      const overlay = handle.closest('svg')!;
      const corner = overlay.querySelector('[data-selection-grip="nw"]')!;
      const outline = overlay.querySelector('g > rect')!;
      const measure = () => {
        const box = outline.getBoundingClientRect(), square = corner.getBoundingClientRect(), circle = handle.getBoundingClientRect();
        // Non-scaling strokes use the SVG viewport's scale, including CSS ancestors.
        const strokes = Array.from(overlay.querySelectorAll('g > rect, g > path'), edge => {
          const style = getComputedStyle(edge);
          return style.vectorEffect === 'non-scaling-stroke' ? parseFloat(style.strokeWidth) * overlay.getScreenCTM()!.a : 0;
        });
        return { width: box.width, square: square.width, circle: circle.width, strokes,
          stem: box.top - circle.top - circle.height / 2,
          offset: Math.hypot(square.x + square.width / 2 - box.left, square.y + square.height / 2 - box.top) };
      };
      const start = outline.getBoundingClientRect();
      const samples = [measure()];
      for (const deltaY of [-200, 400, -200]) {
        handle.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY,
          clientX: start.x + start.width / 2, clientY: start.y + start.height / 2 }));
        await new Promise(requestAnimationFrame);
        samples.push(measure());
      }
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }));
      samples.push(measure());
      return samples;
    });
    expect(samples[1]!.width).toBeGreaterThan(samples[0]!.width * 1.4);
    expect(samples[2]!.width).toBeLessThan(samples[0]!.width * .7);
    for (const sample of samples) {
      expect(sample.square).toBeCloseTo(8, 2);
      expect(sample.circle).toBeCloseTo(10, 2);
      expect(sample.stem).toBeCloseTo(25, 2);
      expect(sample.offset).toBeLessThan(.01);
      for (const stroke of sample.strokes) expect(stroke).toBeCloseTo(1.25, 2);
    }
  };
  const boxes = () => frame.locator('#coral, #gold, #pine').evaluateAll(nodes =>
    nodes.map(el => {
      const { left, top, width, height } = el.getBoundingClientRect();
      const page = (el as SVGGraphicsElement).ownerSVGElement!.getBoundingClientRect();
      return { left: left - page.left, top: top - page.top, width, height };
    }));
  const area = (await paper.boundingBox())!;
  const at = (x: number, y: number) => ({ x: area.x + x * area.width / 360, y: area.y + y * area.height / 200 });
  const pine = at(257, 132.4);
  await page.mouse.click(pine.x, pine.y);
  await expect(paper.locator('[data-selection-grip]')).toHaveCount(9);
  await expect(paper.locator('[data-multi-selection]')).toHaveCount(0);
  await checkZoomHandles();
  const original = await boxes();
  const single = original[2]!;
  const startGrip = async (name: string) => {
    const handle = (await grip(name).boundingBox())!;
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    return { x, y };
  };
  await startGrip('rotate');
  await page.keyboard.down('Shift');
  await page.mouse.move(pine.x + 70, pine.y + 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const turned = (await boxes())[2]!;
  expect(turned.width).toBeCloseTo(single.height, 2);
  expect(turned.height).toBeCloseTo(single.width, 2);
  expect(turned.left + turned.width / 2).toBeCloseTo(single.left + single.width / 2, 2);
  await button('撤销').click();
  expect(await boxes()).toEqual(original);
  // Measure free pixel movement independently of the document-unit grid.
  await page.keyboard.down('Alt');
  const edge = await startGrip('e');
  await page.mouse.move(edge.x + 26, edge.y + 7, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const wider = (await boxes())[2]!;
  expect(wider.width - single.width).toBeCloseTo(26, 2);
  expect(wider.height).toBeCloseTo(single.height, 2);
  await button('撤销').click();
  const corner = await startGrip('nw');
  await page.mouse.move(corner.x - 24, corner.y - 20, { steps: 4 });
  const larger = (await boxes())[2]!;
  expect(larger.width).toBeGreaterThan(single.width);
  expect(larger.width / larger.height).toBeCloseTo(single.width / single.height, 3);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await boxes()).toEqual(original);
  await expect(button('撤销')).toBeDisabled();
  const start = at(315, 183), end = at(16, 16);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await expect(paper.locator('[data-marquee]')).toBeVisible();
  await page.mouse.up();
  await expect(viewer.getByText('已选中 3 个图层')).toBeVisible();
  await expect(grip('rotate')).toBeVisible();
  await checkZoomHandles();
  await expect(button('保存')).toBeDisabled();
  await viewer.screenshot({ path: testInfo.outputPath('svg-selection.png'), style: 'nextjs-portal { display:none }' });
  const before = await boxes();
  for (const [name, axis, size] of [['水平等间距分布', 'left', 'width'], ['垂直等间距分布', 'top', 'height']] as const) {
    await button(name).click();
    const [a, b, c] = await boxes();
    expect(b![axis] - a![axis] - a![size]).toBeCloseTo(c![axis] - b![axis] - b![size], 2);
    expect(a![axis]).toBeCloseTo(before[0]![axis], 2);
    expect(c![axis]).toBeCloseTo(before[2]![axis], 2);
    await button('撤销').click();
    expect(await boxes()).toEqual(before);
  }
  await button('顶部对齐').click();
  for (const rect of await boxes()) expect(rect.top).toBeCloseTo(before[0]!.top, 2);
  await button('撤销').click();
  const resize = (await grip('se').boundingBox())!;
  await page.mouse.move(resize.x + 4, resize.y + 4);
  await page.mouse.down();
  await page.mouse.move(resize.x - 45, resize.y - 26, { steps: 4 });
  await page.mouse.up();
  const scaled = await boxes();
  const ratio = scaled[0]!.width / before[0]!.width;
  expect(ratio).toBeLessThan(.95);
  for (const [i, rect] of scaled.entries()) expect(rect.width / before[i]!.width).toBeCloseTo(ratio, 3);
  await button('撤销').click();
  const knob = (await grip('rotate').boundingBox())!;
  const cx = knob.x + 5, cy = area.y + (before[0]!.top + before[2]!.top + before[2]!.height) / 2;
  await page.mouse.move(cx, knob.y + 5);
  await page.mouse.down();
  await page.keyboard.down('Shift');
  await page.mouse.move(cx + 100, cy, { steps: 6 });
  await expect(viewer.locator('[data-svg-transform-readout]')).toHaveText('90°');
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const rotated = await boxes();
  expect(rotated[0]!.height).toBeCloseTo(before[0]!.width, 2);
  expect(rotated[2]!.width).toBeCloseTo(before[2]!.height, 2);
  await button('撤销').click();
  expect(await boxes()).toEqual(before);
  await button('放大').click();
  const zoomed = await boxes();
  const p = (await frame.locator('#coral').boundingBox())!;
  const drag = async () => {
    await page.mouse.move(p.x + 10, p.y + 10);
    await page.mouse.down();
    await page.mouse.move(p.x + 34, p.y + 23, { steps: 4 });
  };
  await drag();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await boxes()).toEqual(zoomed);
  // Bypass snapping after starting the gesture to verify raw pointer deltas.
  await page.mouse.move(p.x + 10, p.y + 10);
  await page.mouse.down();
  await page.keyboard.down('Alt');
  await page.mouse.move(p.x + 34, p.y + 23, { steps: 4 });
  await expect(viewer.locator('[data-smart-guide]')).toHaveCount(0);
  const moveReadout = viewer.locator('[data-svg-transform-readout]');
  await expect(moveReadout).toHaveText(/^X .+Y /);
  const values = (await moveReadout.innerText()).split(/\s+/);
  for (const [i, name] of ['X 坐标', 'Y 坐标'].entries()) {
    const field = viewer.getByRole('spinbutton', { name, exact: true });
    expect(Number(values[i * 2 + 1])).toBeCloseTo(Number(await field.inputValue()), 2);
  }
  await page.mouse.up();
  await expect(moveReadout).toHaveCount(0);
  await page.keyboard.up('Alt');
  for (const [i, rect] of (await boxes()).entries()) {
    expect(rect.left - zoomed[i]!.left).toBeCloseTo(24, 2);
    expect(rect.top - zoomed[i]!.top).toBeCloseTo(13, 2);
  }
  await expect(frame.locator('#locked[transform], #paper[transform], #hidden[transform]')).toHaveCount(0);
  await button('撤销').click();
  expect(await boxes()).toEqual(zoomed);
  await button('重做').click();
  const saved = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects/' + id + '/files');
  await button('保存').click();
  expect((await saved).ok()).toBe(true);
  const raw = await page.request.get('/api/projects/' + id + '/raw/' + name);
  const xml = await raw.text();
  expect(xml).not.toContain('data-selection-grip');
  for (const layer of ['coral', 'gold', 'pine']) expect(xml).toMatch(new RegExp('id="' + layer + '"[^>]*transform='));
  await button('撤销').click();
  const close = page.getByRole('tab', { name: /layout\.svg/ }).locator('[data-file-tab-close]');
  await close.click();
  const dialog = page.getByRole('alertdialog', { name: '放弃尚未保存的 SVG 修改？' });
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused();
  await expect(dialog).toContainText(name);
  await page.screenshot({ path: testInfo.outputPath('svg-discard.png'), style: 'nextjs-portal { display:none }' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button('保存')).toBeEnabled();
  await close.click();
  await dialog.getByRole('button', { name: '放弃修改' }).click();
  await expect(close).toHaveCount(0);
  await expect(page.getByTestId('retained-file-viewer').filter({ has: viewer })).toHaveAttribute('aria-hidden', 'true');
  await openDesignFile(page, name);
  await expect(button('保存')).toBeDisabled();
});

test('[P1] multi-select, group and move SVG layers between transformed groups', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG layer actions');
  const name = 'shapes.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200">
    <defs><linearGradient id="ink"><stop stop-color="#3c756c"/><stop offset="1" stop-color="#193f43"/></linearGradient></defs>
    <rect id="paper" width="360" height="200" fill="#fff5df"/>
    <g id="lights" transform="translate(182 95) rotate(-12) scale(.9)">
      <circle id="sun" r="39" fill="#ffad48"/>
    </g>
    <g id="peaks" transform="translate(30 56)" fill="url(#ink)">
      <path id="hill" d="M-30 144V95L50 43L154 144Z"/>
      <path id="mountain" d="M50 144L220 22L330 116V144Z"/>
      <circle id="moon" cx="52" cy="0" r="15" fill="#ec7c51"/>
    </g>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  const panel = viewer.getByRole('region', { name: '图层' });
  const button = (name: string) => viewer.getByRole('button', { name, exact: true });
  const frame = viewer.frameLocator('iframe');
  const hill = button('path hill'), mountain = button('path mountain'), moon = button('circle moon');
  const active = panel.locator('button[aria-pressed="true"]');
  const initial = (await frame.locator('#hill').boundingBox())!;
  await button('展开图层 peaks').click();
  await moon.click();
  await hill.click({ modifiers: ['Shift'] });
  await expect(active).toHaveCount(3);
  await mountain.click({ modifiers: ['Control'] });
  await expect(active).toHaveCount(2);
  await expect(mountain).toHaveAttribute('aria-pressed', 'false');
  await expect(viewer.getByText('已选中 2 个图层')).toBeVisible();
  await viewer.screenshot({ path: testInfo.outputPath('svg-multi.png'), style: 'nextjs-portal { display:none }' });
  await button('编组').click();
  await expect(frame.locator('#peaks > g > #hill + #moon')).toHaveCount(1);
  await expect(button('g 组合 1')).toHaveAttribute('aria-pressed', 'true');
  await button('撤销').click();
  await expect(active).toHaveCount(2);
  await expect(frame.locator('#peaks > #hill')).toHaveCount(1);
  await button('重做').click();
  await button('取消编组').click();
  await expect(active).toHaveCount(2);
  await expect(frame.locator('#peaks > #hill + #moon')).toHaveCount(1);
  await hill.dragTo(button('g lights'));
  await expect(frame.locator('#lights > #hill + #moon')).toHaveCount(1);
  await expect(active).toHaveCount(2);
  await expect(frame.locator('#hill')).toHaveAttribute('fill', 'url(#ink)');
  const moved = (await frame.locator('#hill').boundingBox())!;
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(moved[key] - initial[key])).toBeLessThan(.1);
  await viewer.screenshot({ path: testInfo.outputPath('svg-cross-group.png'), style: 'nextjs-portal { display:none }' });
  await button('撤销').click();
  await expect(frame.locator('#peaks > #hill')).toHaveCount(1);
  await button('重做').click();
  await hill.dragTo(button('g lights'), { targetPosition: { x: 38, y: 3 } });
  await expect(frame.locator('svg > #hill + #moon')).toHaveCount(1);
  await page.keyboard.press('Control+g');
  await expect(frame.locator('svg > g[data-hidesign-name] > #hill + #moon')).toHaveCount(1);
  await page.keyboard.press('Control+Shift+g');
  await expect(frame.locator('svg > #hill + #moon')).toHaveCount(1);
  await button('锁定图层 moon').click();
  await expect(button('编组')).toBeDisabled();
  await button('解锁图层 moon').click();
  await button('编组').click();
  const saved = page.waitForResponse(res => res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects/' + id + '/files');
  await button('保存').click();
  expect((await saved).ok()).toBe(true);
  const raw = await page.request.get('/api/projects/' + id + '/raw/' + name);
  expect(await raw.text()).toContain('data-hidesign-name="组合 1"');
});

test('[P1] preserve SVG effects and draft an AI request for the saved selection', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG selection draft');
  const name = 'sunset.svg';
  await seedProjectFile(page, id, name, `<?xml version="1.0"?>
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 200">
      <defs>
        <clipPath id="window"><rect x="25" y="18" width="310" height="164" rx="26"/></clipPath>
        <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#ffa787"/><stop offset="1" stop-color="#fff6c8"/></linearGradient>
      </defs>
      <rect width="360" height="200" fill="#f7f3ec"/>
      <g id="landscape" clip-path="url(#window)" opacity=".85">
        <rect width="360" height="200" fill="url(#sky)"/>
        <circle id="sun" cx="236" cy="75" r="35" fill="#fff8ca"/>
        <path id="hills" d="M0 180L110 62L173 126L210 97L360 177V200H0Z" fill="#386363"/>
      </g>
    </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  const button = (name: string) => viewer.getByRole('button', { name, exact: true });
  const canvas = viewer.locator('iframe');
  const frame = viewer.frameLocator('iframe');
  const input = page.getByTestId('chat-composer-input');
  await input.fill('请将太阳改成金色。');
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(frame.locator('#sun')).toBeVisible();
  const before = await canvas.screenshot();
  await button('g landscape').click();
  await button('取消编组').click();
  await expect(button('g landscape')).toHaveCount(0);
  await expect(button('circle sun')).toHaveAttribute('aria-pressed', 'true');
  await expect(frame.locator('#landscape')).toHaveAttribute('clip-path', 'url(#window)');
  await page.keyboard.press('Escape');
  await expect(button('circle sun')).toHaveAttribute('aria-pressed', 'false');
  expect(PNG.sync.read(await canvas.screenshot()).data.equals(PNG.sync.read(before).data)).toBe(true);
  await button('circle sun').click();
  await button('path hills').click({ modifiers: ['Control'] });
  await page.keyboard.press('ArrowRight');
  await expect(frame.locator('#sun')).toHaveAttribute('transform', /translate|matrix/);
  await button('撤销').click();
  await expect(frame.locator('#sun')).not.toHaveAttribute('transform', /.+/);
  await button('撤销').click();
  await expect(button('g landscape')).toBeVisible();
  await button('重做').click();
  await button('重做').click();
  await expect(frame.locator('#sun')).toHaveAttribute('transform', /translate|matrix/);
  const ask = button('保存并交给 AI');
  await expect(ask.locator('svg')).toBeVisible();
  expect(await ask.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await viewer.screenshot({ path: testInfo.outputPath('svg-effects.png'), style: 'nextjs-portal { display:none }' });
  const files = '**/api/projects/' + id + '/files';
  await page.route(files, route => route.request().method() === 'POST'
    ? route.fulfill({ status: 409, json: { error: 'Conflict', code: 'FILE_EDIT_CONFLICT' } }) : route.fallback());
  await button('保存并交给 AI').click();
  await expect(viewer.getByRole('alert')).toBeVisible();
  await expect(input).toHaveText('请将太阳改成金色。');
  await page.unroute(files);
  await button('保存并交给 AI').click();
  await expect(input).toContainText('请将太阳改成金色。');
  await expect(input).toContainText(name);
  await expect(input).toContainText('circle:nth-child(2)');
  await expect(input).toContainText('path:nth-child(3)');
  await expect(input).toBeFocused();
  const saved = await (await page.request.get('/api/projects/' + id + '/raw/' + name)).text();
  expect(saved).toContain('<?xml version="1.0"?>');
  expect(saved).toContain('data-hidesign-effects="preserve"');
  expect(saved).toMatch(/id="sun"[^>]*transform="(?:translate|matrix)/);
  await expect(button('交给 AI')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('svg-ai-draft.png'), style: 'nextjs-portal { display:none }' });
});

test('[P1] resize and navigate a large SVG layer tree', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG groups');
  const name = 'groups.svg';
  const dots = Array.from({ length: 450 }, (_, i) => `<circle id="dot-${i}" cx="${i % 30}" cy="${Math.floor(i / 30)}" r=".25"/>`).join('');
  const base = Array.from({ length: 9 }, (_, i) => `<rect id="base-${i}" x="${i}" y="90" width="1" height="1"/>`).join('');
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
    <g id="base">${base}</g><g id="scene"><g id="sky">${dots}<circle id="sun" cx="50" cy="50" r="14" fill="orange"/></g></g>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(viewer.frameLocator('iframe').locator('#sun')).toBeVisible();
  const panel = viewer.getByRole('region', { name: '图层' });
  const button = (name: string) => panel.getByRole('button', { name, exact: true });
  const rows = panel.locator('button[aria-pressed]');
  const divider = viewer.getByRole('separator', { name: /调整图层高度/ });
  await expect(rows).toHaveCount(2);
  await expect(panel).toHaveCSS('height', '184px');
  await viewer.screenshot({ path: testInfo.outputPath('svg-small-tree.png'), style: 'nextjs-portal { display:none }' });
  await button('展开图层 base').click();
  await expect(rows).toHaveCount(11);
  await expect(panel).toHaveCSS('height', '320px');
  await expect(button('展开图层 scene')).toHaveAttribute('aria-expanded', 'false');
  await expect(button('g sky')).toHaveCount(0);
  const area = (await panel.boundingBox())!;
  const eighth = (await rows.nth(7).boundingBox())!;
  expect(eighth.y + eighth.height).toBeLessThanOrEqual(area.y + area.height);
  const grip = (await divider.boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y - 58, { steps: 4 });
  await page.mouse.up();
  expect((await panel.boundingBox())!.height).toBeGreaterThan(area.height + 50);
  await divider.dblclick();
  await expect.poll(async () => (await panel.boundingBox())!.height).toBe(area.height);
  await divider.press('ArrowDown');
  await expect.poll(async () => (await panel.boundingBox())!.height).toBe(area.height - 34);
  await button('收起图层 base').click();
  await expect(panel).toHaveCSS('height', '286px');
  await button('展开图层 base').click();
  await divider.press('Home');
  await expect(panel).toHaveCSS('height', '40px');
  await divider.press('End');
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeGreaterThan(area.height + 150);
  await divider.press('Enter');
  await expect.poll(async () => (await panel.boundingBox())!.height).toBe(area.height);
  const arrow = (await button('展开图层 scene').boundingBox())!;
  expect(arrow.x).toBeGreaterThan((await button('锁定图层 scene').boundingBox())!.x);
  await button('展开图层 scene').click();
  await expect(button('展开图层 sky')).toHaveAttribute('aria-expanded', 'false');
  await button('展开图层 sky').click();
  await expect(button('circle sun')).toBeVisible();
  expect(await rows.count()).toBeLessThan(30);
  await button('收起图层 scene').click();
  await expect(button('circle sun')).toHaveCount(0);
  await viewer.locator('div:has(> iframe)').click();
  await expect(button('circle sun')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('收起图层 sky')).toHaveAttribute('aria-expanded', 'true');
  await expect(viewer.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await viewer.screenshot({ path: testInfo.outputPath('svg-tree.png'), style: 'nextjs-portal { display:none }' });
  const frame = viewer.frameLocator('iframe');
  const unrelated = await frame.locator('#dot-449').elementHandle();
  await button('隐藏图层 sun').click();
  await expect(frame.locator('#sun')).toBeHidden();
  await viewer.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(frame.locator('#sun')).toBeVisible();
  await button('circle sun').click();
  await page.keyboard.press('ArrowRight');
  await expect(frame.locator('#sun')).toHaveAttribute('transform', /translate|matrix/);
  await viewer.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(frame.locator('#sun')).not.toHaveAttribute('transform', /.+/);
  expect(await unrelated!.evaluate(node => node.isConnected)).toBe(true);
  await expect(viewer.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await panel.hover();
  await page.mouse.wheel(0, 24000);
  await expect(button('rect base-0')).toBeInViewport();
  expect(await rows.count()).toBeLessThan(30);
  await expect(button('circle sun')).toHaveCount(0);
});

test('[P1] drag an SVG shape and save without dropping animations or filters', async ({ page }, testInfo) => {
  const id = await openProjectFixture(page, 'SVG edit');
  const name = 'artwork.svg';
  await seedProjectFile(page, id, name, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180">
    <defs>
      <filter id="shadow"><feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#ce6526" flood-opacity=".2"/></filter>
      <linearGradient id="dawn" x2="0" y2="1"><stop stop-color="#ffd6a6"/><stop offset="1" stop-color="#fff2cb"/></linearGradient>
      <linearGradient id="ink" gradientUnits="userSpaceOnUse" x1="227" y1="35" x2="267" y2="35" gradientTransform="rotate(90 227 35)">
        <stop stop-color="#23484b"/><stop offset="1" stop-color="#47736f"/>
      </linearGradient>
    </defs>
    <rect id="sky" width="320" height="180" fill="url(#dawn)"/>
    <circle id="sun" cx="160" cy="90" r="31" fill="#f67442" filter="url(#shadow)">
      <animate attributeName="opacity" values=".85;1;.85" dur="3s" repeatCount="indefinite"/>
    </circle>
    <path id="ridge" fill="#979e94" d="M0 95 68 63 132 108 165 97 202 117 280 68 320 86V180H0Z"/>
    <path id="valley" fill="#47736f" d="M0 116 56 98 130 134 235 114 320 129V180H0Z"/>
    <path id="forest" fill="#23484b" d="M0 120 80 151 162 144 224 151 320 107V180H0Z"/>
    <path id="flight" stroke="url(#ink)" stroke-width="2" fill="none" transform="translate(8 5)" d="M227 35 A22 12 0 0 1 267 35"/>
    <text x="16" y="25" font-size="10" font-family="sans-serif" letter-spacing="3" fill="#23484b">ALPINE</text>
  </svg>`);
  await page.evaluate(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.reload();
  await openDesignFile(page, name);
  const viewer = page.locator('.svg-viewer');
  await viewer.getByRole('tab', { name: '编辑', exact: true }).click();
  await expect(viewer.frameLocator('iframe').locator('#sun')).toBeVisible();
  const paper = viewer.locator('div:has(> iframe)');
  const beforePan = (await paper.boundingBox())!;
  const cx = beforePan.x + beforePan.width / 2, cy = beforePan.y + beforePan.height / 2;
  await page.mouse.move(cx, cy);
  await page.keyboard.down('Space');
  await expect(paper).toHaveCSS('cursor', 'grab');
  await page.mouse.down();
  await page.mouse.move(cx + 36, cy + 20, { steps: 4 });
  await expect(paper).toHaveCSS('cursor', 'grabbing');
  await page.mouse.up();
  await page.keyboard.up('Space');
  const afterPan = (await paper.boundingBox())!;
  expect(afterPan.x - beforePan.x).toBeCloseTo(36, 0);
  expect(afterPan.y - beforePan.y).toBeCloseTo(20, 0);
  await expect(viewer.getByRole('button', { name: '撤销' })).toBeDisabled();
  await expect(viewer.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await viewer.getByRole('button', { name: '适应画布' }).click();
  await paper.click();
  await expect(viewer.getByRole('button', { name: /circle.*sun/ })).toHaveAttribute('aria-pressed', 'true');
  const area = await paper.boundingBox();
  if (!area) throw new Error('No SVG viewport');
  await viewer.getByRole('button', { name: '锁定图层 sun', exact: true }).click();
  await expect(paper.locator('[data-selection-grip]')).toHaveCount(0);
  await paper.dragTo(paper, { targetPosition: { x: area.width * 0.6, y: area.height / 3 } });
  await expect(viewer.frameLocator('iframe').locator('#sun')).not.toHaveAttribute('transform', /translate/);
  await viewer.getByRole('button', { name: '撤销' }).click();
  await expect(viewer.getByRole('button', { name: '锁定图层 sun', exact: true })).toBeVisible();
  await paper.dragTo(paper, { targetPosition: { x: area.width * 0.6, y: area.height / 3 } });
  await expect(viewer.frameLocator('iframe').locator('#sun')).toHaveAttribute('transform', /translate/);
  await viewer.getByRole('button', { name: '撤销' }).click();
  await expect(viewer.frameLocator('iframe').locator('#sun')).not.toHaveAttribute('transform', /translate/);
  await viewer.getByRole('button', { name: '重做' }).click();
  await expect(viewer.frameLocator('iframe').locator('#sun')).toHaveAttribute('transform', /translate/);
  await viewer.screenshot({ path: testInfo.outputPath('svg-editor.png'), style: 'nextjs-portal { display:none }' });
  const tool = (name: string) => viewer.getByRole('button', { name, exact: true }).first();
  const fill = tool('选择填充');
  const valueBox = (await fill.locator('span').boundingBox())!;
  expect((await fill.locator('i').boundingBox())!.x).toBeGreaterThan(valueBox.x + valueBox.width);
  const at = (x: number, y: number) => ({ x: area.width * x, y: area.height * y });
  // The filled mountain, valley and forest overlap the sky. Only painted
  // shapes should participate, and dragging must keep the selected layer.
  const overlap = at(.3, .92);
  const layer = (name: string) => viewer.getByRole('button', { name, exact: true });
  for (const name of ['path forest', 'path valley', 'path ridge', 'rect sky', 'path forest', 'path valley']) {
    await paper.click({ position: overlap });
    await expect(layer(name)).toHaveAttribute('aria-pressed', 'true');
  }
  await paper.dragTo(paper, { sourcePosition: overlap, targetPosition: at(.34, .86) });
  await expect(viewer.frameLocator('iframe').locator('#valley')).toHaveAttribute('transform', /translate/);
  await expect(viewer.frameLocator('iframe').locator('#forest[transform]')).toHaveCount(0);
  await tool('撤销').click();
  await paper.click({ position: at(.41, .92) });
  await expect(layer('path forest')).toHaveAttribute('aria-pressed', 'true');
  await tool('锁定图层 forest').click();
  await paper.click({ position: overlap });
  await expect(layer('path valley')).toHaveAttribute('aria-pressed', 'true');
  await tool('撤销').click();
  await paper.click({ position: overlap });
  await paper.click({ position: overlap });
  await expect(layer('path valley')).toHaveAttribute('aria-pressed', 'true');
  await paper.dblclick({ position: overlap });
  await expect(tool('路径节点')).toHaveAttribute('aria-pressed', 'true');
  await expect(layer('path valley')).toHaveAttribute('aria-pressed', 'true');
  await tool('选择与移动').click();
  const handle = (key: string) => paper.locator('circle[data-gradient="' + key + '"]:not([data-ring])');
  const controls = viewer.getByRole('group', { name: '绘图工具' });
  const hint = viewer.getByRole('note');
  const zoomBar = viewer.getByRole('group', { name: '画布缩放' });
  await expect(hint.locator('svg')).toBeVisible();
  const hintBox = (await hint.boundingBox())!;
  const zoomBarBox = (await zoomBar.boundingBox())!;
  expect(hintBox.x + hintBox.width).toBeLessThan(zoomBarBox.x);
  expect(hintBox.y + hintBox.height).toBeCloseTo(zoomBarBox.y + zoomBarBox.height, 0);
  const zoomText = (await zoomBar.getByRole('combobox', { name: '画布缩放百分比' }).boundingBox())!;
  const zoomButton = (await tool('放大').boundingBox())!;
  expect(zoomText.y + zoomText.height / 2).toBeCloseTo(zoomButton.y + zoomButton.height / 2, 0);
  const toolbarY = (await controls.boundingBox())!.y;
  const focus = at(.28, .38);
  await page.mouse.move(area.x + focus.x, area.y + focus.y);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await paper.boundingBox())!.width).toBeGreaterThan(area.width);
  const enlarged = (await paper.boundingBox())!;
  expect(Math.abs(enlarged.x + enlarged.width * .28 - area.x - focus.x)).toBeLessThan(2);
  expect(Math.abs(enlarged.y + enlarged.height * .38 - area.y - focus.y)).toBeLessThan(2);
  expect((await controls.boundingBox())!.y).toBe(toolbarY);
  await tool('适应画布').click();
  await paper.dblclick({ position: at(.22, .47) });
  await expect(tool('路径节点')).toHaveAttribute('aria-pressed', 'true');
  await expect(paper.locator('[data-selection-grip]')).toHaveCount(0);
  await tool('选择与移动').click();
  await viewer.getByRole('button', { name: /path.*flight/ }).click();
  await tool('路径节点').click();
  await paper.locator('[data-handle="end"][data-index="1"]').click();
  const rxBox = (await viewer.getByRole('spinbutton', { name: 'X 半径' }).boundingBox())!;
  const ryBox = (await viewer.getByRole('spinbutton', { name: 'Y 半径' }).boundingBox())!;
  expect(ryBox.y).toBeGreaterThan(rxBox.y + rxBox.height);
  expect(ryBox.x).toBeCloseTo(rxBox.x, 0);
  await viewer.getByRole('spinbutton', { name: 'X 半径' }).fill('27');
  await viewer.getByRole('spinbutton', { name: 'Y 半径' }).fill('14');
  await viewer.getByRole('spinbutton', { name: '轴旋转角' }).fill('12');
  await tool('大弧').click();
  await expect(tool('大弧')).toHaveAttribute('aria-pressed', 'true');
  await expect(tool('顺时针')).toHaveAttribute('aria-pressed', 'true');
  await tool('顺时针').click();
  await expect(tool('大弧')).toHaveAttribute('aria-pressed', 'true');
  await expect(tool('顺时针')).toHaveAttribute('aria-pressed', 'false');
  const flight = viewer.frameLocator('iframe').locator('#flight');
  await expect(flight).toHaveAttribute('d', 'M227 35 A27 14 12 1 0 267 35');
  await checkSvgOverlayZoom(viewer, '[data-handle=end]');
  const layersPanel = viewer.getByRole('region', { name: '图层' });
  const layerBox = (await layersPanel.boundingBox())!;
  expect(layerBox.height).toBe(48 + 7 * 34);
  await viewer.getByRole('region', { name: '属性' }).evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect((await layersPanel.boundingBox())!.y).toBe(layerBox.y);
  await viewer.getByRole('region', { name: '属性' }).evaluate(el => { el.scrollTop = 0; });
  for (const [key, dx, dy] of [['rx', 12, 0], ['ry', 0, -10], ['rotation', -4, 12]] as const) {
    const knob = paper.locator('[data-arc-handle="' + key + '"]');
    const box = (await knob.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
    await expect(flight).not.toHaveAttribute('d', 'M227 35 A27 14 12 1 0 267 35');
    await tool('撤销').click();
    await expect(flight).toHaveAttribute('d', 'M227 35 A27 14 12 1 0 267 35');
  }
  await viewer.screenshot({ path: testInfo.outputPath('svg-arc.png'), style: 'nextjs-portal { display:none }' });
  await tool('渐变手柄').click();
  await checkSvgOverlayZoom(viewer, 'circle[data-gradient=end]');
  await tool('放大').click();
  const zoomed = await paper.boundingBox();
  const tip = await handle('end').boundingBox();
  if (!zoomed || !tip) throw new Error('Missing gradient handle');
  expect(Math.abs(tip.x + tip.width / 2 - zoomed.x - zoomed.width * 235 / 320)).toBeLessThan(2);
  expect(Math.abs(tip.y + tip.height / 2 - zoomed.y - zoomed.height * 80 / 180)).toBeLessThan(2);
  await tool('适应画布').click();
  await handle('end').dragTo(paper, { targetPosition: at(245 / 320, 65 / 180) });
  const ink = viewer.frameLocator('iframe').locator('#ink');
  expect(Math.abs(Number(await ink.getAttribute('x2')) - 252)).toBeLessThan(2);
  expect(Math.abs(Number(await ink.getAttribute('y2')) - 25)).toBeLessThan(2);
  await tool('钢笔').click();
  await paper.click({ position: at(.32, .25) });
  await page.mouse.move(area.x + area.width * .4, area.y + area.height * .21);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width * .44, area.y + area.height * .21, { steps: 5 });
  await page.mouse.up();
  await paper.click({ position: at(.48, .25) });
  await page.keyboard.press('Enter');
  const drawn = viewer.frameLocator('iframe').locator('path').last();
  await expect(drawn).toHaveAttribute('d', /^M.+ C.+ C/);
  await tool('路径节点').click();
  const middle = paper.locator('[data-handle="end"][data-index="1"]');
  const oldPath = await drawn.getAttribute('d');
  await middle.dragTo(paper, { targetPosition: at(.4, .17) });
  await expect(drawn).not.toHaveAttribute('d', oldPath!);
  await tool('插入中点').click();
  await expect(paper.locator('[data-handle="end"]')).toHaveCount(4);
  await page.keyboard.press('Delete');
  await expect(paper.locator('[data-handle="end"]')).toHaveCount(3);
  const beforeHandle = await drawn.getAttribute('d');
  await checkSvgOverlayZoom(viewer, '[data-handle=c1]');
  await paper.locator('[data-handle="c1"][data-index="2"]').dragTo(paper, { targetPosition: at(.45, .13) });
  await expect(drawn).not.toHaveAttribute('d', beforeHandle!);
  await viewer.screenshot({ path: testInfo.outputPath('svg-nodes.png'), style: 'nextjs-portal { display:none }' });
  await tool('完成').click();
  await tool('钢笔').click();
  for (const position of [at(.7, .2), at(.75, .12), at(.8, .2), at(.7, .2)]) await paper.click({ position });
  await expect(drawn).toHaveAttribute('d', / Z$/);
  await tool('撤销').click();
  await expect(drawn).not.toHaveAttribute('d', / Z$/);
  await tool('撤销').click();
  await tool('撤销').click();
  await expect(drawn).toHaveAttribute('d', /^M.+ C/);
  await viewer.getByRole('button', { name: /rect.*sky/ }).click();
  await tool('选择填充').click();
  const picker = page.getByRole('dialog', { name: '选择填充' });
  await picker.getByRole('button', { name: '添加色标' }).click();
  await picker.getByRole('button', { name: '#f97316' }).click();
  await picker.getByRole('button', { name: '色标 2' }).press('ArrowRight');
  await expect(viewer.frameLocator('iframe').locator('#dawn stop')).toHaveCount(3);
  await viewer.screenshot({ path: testInfo.outputPath('svg-gradient.png'), style: 'nextjs-portal { display:none }' });
  await page.keyboard.press('Escape');
  const bottom = await handle('end').boundingBox();
  if (!bottom) throw new Error('Missing vertical gradient handle');
  expect(Math.abs(bottom.y + bottom.height / 2 - area.y - area.height)).toBeLessThan(2);
  await handle('start').dragTo(paper, { targetPosition: at(.16, .24) });
  await handle('end').dragTo(paper, { targetPosition: at(.79, .72) });
  const dawn = viewer.frameLocator('iframe').locator('#dawn');
  await expect(dawn).toHaveAttribute('x2', /^7\d.*%$/);
  await tool('撤销').click();
  await expect(dawn).toHaveAttribute('x2', '0');
  await tool('重做').click();
  await expect(dawn).toHaveAttribute('x2', /^7\d.*%$/);
  const ramp = paper.locator('[data-ramp]');
  await ramp.click();
  await expect(dawn.locator('stop')).toHaveCount(4);
  const secondStop = paper.getByRole('button', { name: '色标 2' });
  await secondStop.dragTo(paper, { targetPosition: at(.32, .36) });
  await expect(dawn.locator('stop').nth(1)).toHaveAttribute('offset', /^2\d.*%$/);
  await secondStop.click();
  const stopPopup = page.getByRole('dialog', { name: '色标 2' });
  await expect(stopPopup).toBeVisible();
  expect((await stopPopup.boundingBox())!.x).toBeGreaterThanOrEqual((await viewer.boundingBox())!.x);
  await stopPopup.getByRole('button', { name: '#eab308' }).click();
  await expect(dawn.locator('stop').nth(1)).toHaveAttribute('stop-color', '#eab308');
  await viewer.screenshot({ path: testInfo.outputPath('svg-canvas-stop.png'), style: 'nextjs-portal { display:none }' });
  await page.keyboard.press('Escape');
  await viewer.screenshot({ path: testInfo.outputPath('svg-linear-handles.png'), style: 'nextjs-portal { display:none }' });
  await tool('选择描边').click();
  await page.getByRole('dialog', { name: '选择描边' }).getByRole('button', { name: '径向渐变' }).click();
  await page.getByRole('spinbutton', { name: '渐变半径' }).fill('75');
  await viewer.screenshot({ path: testInfo.outputPath('svg-radial.png'), style: 'nextjs-portal { display:none }' });
  await page.keyboard.press('Escape');
  await checkSvgOverlayZoom(viewer, 'circle[data-gradient=radius]:not([data-ring])');
  await handle('center').dragTo(paper, { targetPosition: at(.43, .44) });
  await handle('radius').dragTo(paper, { targetPosition: at(.77, .55) });
  const radial = viewer.frameLocator('iframe').locator('radialGradient');
  await expect(radial).toHaveAttribute('cx', /^4\d.*%$/);
  await expect(radial).toHaveAttribute('r', /^3\d.*%$/);
  await ramp.click();
  await expect(radial.locator('stop')).toHaveCount(3);
  await secondStop.click();
  await stopPopup.getByRole('button', { name: '删除色标' }).click();
  await expect(radial.locator('stop')).toHaveCount(2);
  await viewer.screenshot({ path: testInfo.outputPath('svg-radial-handles.png'), style: 'nextjs-portal { display:none }' });
  await tool('在画布上编辑填充渐变').click();
  await expect(handle('start')).toBeVisible();
  await tool('选择与移动').click();
  const forest = layersPanel.getByRole('button', { name: /path.*forest/ });
  const valley = layersPanel.getByRole('button', { name: /path.*valley/ });
  const stack = viewer.frameLocator('iframe').locator('#forest, #valley');
  await forest.click();
  await expect(stack.first()).toHaveAttribute('id', 'valley');
  await forest.dragTo(valley, { targetPosition: { x: 45, y: 23 } });
  await expect(stack.first()).toHaveAttribute('id', 'forest');
  await expect(forest).toHaveAttribute('aria-pressed', 'true');
  await tool('撤销').click();
  await expect(stack.first()).toHaveAttribute('id', 'valley');
  await expect(forest).toHaveAttribute('aria-pressed', 'true');
  await tool('重做').click();
  await expect(stack.first()).toHaveAttribute('id', 'forest');
  await tool('锁定图层 forest').click();
  await expect(forest).toHaveAttribute('draggable', 'false');
  await expect(viewer.getByText('图层已锁定')).toBeVisible();
  await page.keyboard.press('Delete');
  await expect(stack).toHaveCount(2);
  await tool('解锁图层 forest').click();
  await expect(forest).toHaveAttribute('draggable', 'true');
  await tool('隐藏图层 valley').click();
  await expect(stack.last()).toBeHidden();
  await tool('显示图层 valley').click();
  await expect(stack.last()).toBeVisible();
  await tool('隐藏图层 valley').click();
  await tool('锁定图层 flight').click();
  const unlockFlight = tool('解锁图层 flight');
  await expect(forest).toHaveText('forest');
  await expect(forest.locator('svg')).toHaveCount(1);
  await expect(forest).toHaveCSS('height', '32px');
  await expect(unlockFlight).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(unlockFlight).toHaveCSS('opacity', '1');
  await expect(tool('隐藏图层 flight')).toHaveCSS('opacity', '1');
  await valley.hover();
  await expect(tool('显示图层 valley')).toHaveCSS('opacity', '1');
  await forest.hover();
  await expect(forest).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(tool('隐藏图层 forest')).toHaveCSS('opacity', '1');
  await expect(tool('锁定图层 forest')).toHaveCSS('opacity', '1');
  await paper.hover();
  await expect(unlockFlight).toHaveCSS('opacity', '0');
  await expect(tool('显示图层 valley')).toHaveCSS('opacity', '0');
  await expect(tool('隐藏图层 flight')).toHaveCSS('opacity', '0');
  await expect(tool('锁定图层 valley')).toHaveCSS('opacity', '0');
  await expect(tool('隐藏图层 forest')).toHaveCSS('opacity', '0');
  await expect(tool('锁定图层 forest')).toHaveCSS('opacity', '0');
  const rename = layersPanel.getByRole('textbox', { name: '图层名称' });
  await layersPanel.getByRole('button', { name: /path.*flight/ }).dblclick();
  await expect(rename).toHaveCount(0);
  await forest.dblclick();
  await expect(rename).toBeFocused();
  await expect(rename).toHaveValue('forest');
  await rename.fill('取消修改');
  await rename.press('Escape');
  await expect(forest).toBeVisible();
  await forest.dblclick();
  await rename.fill('前景森林');
  await rename.press('Enter');
  const renamed = layersPanel.getByRole('button', { name: /path.*前景森林/ });
  await expect(renamed).toHaveAttribute('aria-pressed', 'true');
  await tool('撤销').click();
  await expect(forest).toBeVisible();
  await tool('重做').click();
  await expect(renamed).toBeVisible();
  await renamed.dblclick();
  await rename.fill('森林剪影');
  await viewer.screenshot({ path: testInfo.outputPath('svg-rename.png'), style: 'nextjs-portal { display:none }' });
  await layersPanel.getByText('图层', { exact: true }).click();
  await expect(layersPanel.getByRole('button', { name: /path.*森林剪影/ })).toBeVisible();
  await expect(stack.first()).toHaveAttribute('id', 'forest');
  await viewer.screenshot({ path: testInfo.outputPath('svg-layers.png'), style: 'nextjs-portal { display:none }' });
  const saved = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === '/api/projects/' + id + '/files');
  await viewer.getByRole('button', { name: '保存', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  const raw = await page.request.get('/api/projects/' + id + '/raw/' + name);
  expect(raw.ok()).toBe(true);
  const svg = await raw.text();
  expect(svg).toContain('transform="translate(');
  expect(svg).toContain('<animate ');
  expect(svg).toContain('<feDropShadow ');
  expect(svg).toContain('stop-color="#f97316"');
  expect(svg).toContain('stop-color="#eab308"');
  expect(svg).toContain('offset="51%"');
  expect(svg).toContain('<radialGradient');
  expect(svg).toContain('r="' + await radial.getAttribute('r') + '"');
  expect(svg).toContain('x2="' + await dawn.getAttribute('x2') + '"');
  expect(svg).toContain('A27 14 12 1 0 267 35');
  expect(svg.indexOf('id="forest"')).toBeLessThan(svg.indexOf('id="valley"'));
  expect(svg).toMatch(/<path id="forest"[^>]*data-hidesign-name="森林剪影"/);
  expect(svg).toMatch(/<path id="valley"[^>]*display="none"/);
  expect(svg).toMatch(/<path id="flight"[^>]*data-hidesign-locked="true"/);
  expect(svg).not.toContain('svg-preview');
  expect(svg).toMatch(/<path[^>]*d="M[^"]+ C/);
});

async function runPythonSourcePreviewFlow(page: Page, entry: UiScenario) {
  const { projectId } = await getCurrentProjectContext(page);
  await seedProjectFile(page, projectId, 'app.py', 'def greet():\n    return "hello from python"\n');
  await page.reload();
  await openDesignFile(page, 'app.py');

  await expect(page.locator('.code-viewer')).toContainText('def greet');
  await expect(page.locator('.code-viewer')).toContainText('hello from python');
  await expectScenarioFiles(page, entry, projectId);
}

async function runDesignFilesUploadFlow(page: Page) {
  const { projectId } = await getCurrentProjectContext(page);
  await page.getByTestId('design-files-upload-input').setInputFiles({
    name: 'moodboard.png',
    mimeType: 'image/png',
    buffer: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=',
      'base64',
    ),
  });

  await expect(page.getByRole('tab', { name: /moodboard\.png/i })).toBeVisible();
  await openAllProjectFiles(page);
  // #5517 deleted the preview pane that used to spell out kind / size /
  // download for the picked file. The panel's category tab bar is what states
  // the kind now, and the card grid itself is the preview: uploading an image
  // has to file it under Images and reopen it on a single click. (The row's ⋯
  // menu still carries Download — covered by the single-file actions spec.)
  const imagesTab = page.getByTestId('design-files-tab-cat:image');
  await expect(imagesTab).toBeVisible();
  await imagesTab.click();
  const fileRow = designFileRow(page, 'moodboard.png');
  await expect(fileRow).toBeVisible();

  await fileRow.getByRole('button').first().click();
  await expect(page.getByRole('tab', { name: /moodboard\.png/i })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expectProjectFilesToIncludeSuffixes(page, projectId, ['moodboard.png']);
}

async function runDesignFilesDeleteFlow(page: Page) {
  const { projectId } = await getCurrentProjectContext(page);
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=',
    'base64',
  );

  await page.getByTestId('design-files-upload-input').setInputFiles({
    name: 'keep-me.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });
  await expect(page.getByRole('tab', { name: /keep-me\.png/i })).toBeVisible();

  await page.getByTestId('design-files-upload-input').setInputFiles({
    name: 'trash-me.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });

  await expect(page.getByRole('tab', { name: /trash-me\.png/i })).toBeVisible();
  await openAllProjectFiles(page);

  const fileRow = designFileRow(page, 'trash-me.png');
  await expect(fileRow).toBeVisible();
  await fileRow.hover();
  await fileRow.locator('[data-testid^="design-file-menu-"]').click();
  await expect(page.getByTestId('design-file-menu-popover')).toBeVisible();
  await page.locator('[data-testid^="design-file-delete-"]').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();

  await expect(fileRow).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /trash-me\.png/i })).toHaveCount(0);
  await expectAllProjectFilesActive(page);
  await expect(page.getByRole('tab', { name: /keep-me\.png/i })).toBeVisible();
  await expect
    .poll(async () => {
      const names = (await listProjectFilesFromApi(page, projectId)).map((file) => file.name);
      return (
        names.length === 1 &&
        names.some((name) => name.endsWith('keep-me.png')) &&
        names.every((name) => !name.endsWith('trash-me.png'))
      );
    })
    .toBe(true);
}

test('[P1] design files truncates page names, aligns actions and shares folder row hover', async ({ page }, testInfo) => {
  const projectId = await createProjectViaApi(page, 'Design files layout');
  const namePrefix = `runners/${'M'.repeat(23)}`;
  const longName = `${namePrefix}-extended-page-title.html`;
  await seedProjectFile(page, projectId, 'index.html', '<!doctype html><h1>Index</h1>');
  await seedProjectFile(page, projectId, longName, '<!doctype html><h1>Long name</h1>');
  await seedProjectFile(page, projectId, 'runners/styles.css', 'body { margin: 0; }');
  await seedProjectFile(page, projectId, 'runners/layout.css', 'main { display: grid; }');
  await seedProjectFile(page, projectId, 'draft.sketch.json', JSON.stringify({ type: 'excalidraw', version: 2, elements: [] }));
  await seedProjectFile(page, projectId, 'runners/assets/notes.txt', 'Nested folder');
  await page.goto(`/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await openAllProjectFiles(page);

  const card = designFileRow(page, longName);
  const name = card.locator('.df-card-name');
  const menu = page.getByTestId(`design-file-menu-${longName}`);
  const taskActions = page.getByRole('button', { name: 'Task actions' });
  await expect(name).toHaveText(`${namePrefix}…`);
  await expect(name).toHaveAttribute('title', longName);
  await expect(name).toHaveCSS('text-overflow', 'ellipsis');
  await card.hover();
  await expect(menu).toHaveCSS('opacity', '1');
  await expect(menu.locator('svg')).toHaveAttribute('width', '16');
  expect(await menu.locator('svg').innerHTML()).toBe(await taskActions.locator('svg').innerHTML());
  await expect(menu).toHaveCSS('width', '32px');
  await expect(menu).toHaveCSS('height', '32px');
  await expect(menu).toHaveCSS('border-radius', '8px');
  const nameBox = (await name.boundingBox())!;
  const menuBox = (await menu.boundingBox())!;
  expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(menuBox.x);
  expect(nameBox.y + nameBox.height / 2).toBeCloseTo(menuBox.y + menuBox.height / 2);
  await page.screenshot({ path: testInfo.outputPath('design-files-page-cards.png') });

  await menu.press('Enter');
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('design-file-menu-popover')).toBeVisible();
  await menu.press('Escape');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');

  await page.getByTestId('design-files-tab-cat:sketch').click();
  const sketch = designFileRow(page, 'draft.sketch.json');
  const drawing = sketch.getByTestId('sketch-preview-svg').locator('svg');
  await expect(drawing).toBeVisible();
  await sketch.screenshot({ path: testInfo.outputPath('design-files-sketch.png') });
  await expect(drawing).toHaveCSS('border-width', '0px');
  await expect(drawing).toHaveCSS('border-radius', '0px');

  await page.addStyleTag({ content: '.df-row { transition: none !important; }' });
  const foldersTab = page.getByTestId('design-files-tab-folders');
  await foldersTab.click();
  await page.getByRole('button', { name: /^runners\b/ }).click();
  await page.getByTestId('design-files-tab-cat:code').click();
  const stylesheet = designFileRow(page, 'runners/styles.css');
  await stylesheet.hover();
  const stylesheetHover = await stylesheet.evaluate((row) => getComputedStyle(row).backgroundColor);
  expect(stylesheetHover).not.toBe('rgba(0, 0, 0, 0)');
  const check = stylesheet.getByRole('checkbox', { name: 'runners/styles.css' });
  await expect(check).toHaveCSS('border', '1px solid rgb(189, 189, 189)');
  await expect(check).toHaveCSS('width', '16px');
  await expect(check).toHaveCSS('height', '16px');
  await expect(check).toHaveCSS('border-radius', '4px');
  const before = (await stylesheet.boundingBox())!;
  const nameColor = await stylesheet.locator('.df-row-name').evaluate(el => getComputedStyle(el).color);
  await check.click();
  await check.hover();
  await expect(check).toBeChecked();
  await expect(check).toHaveCSS('background-color', 'rgb(53, 53, 53)');
  await expect(stylesheet).toHaveCSS('background-color', stylesheetHover);
  await foldersTab.hover();
  await expect(stylesheet).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(stylesheet.locator('.df-row-name')).toHaveCSS('color', nameColor);
  await expect(designFileRow(page, 'runners/layout.css').getByRole('checkbox')).toHaveCSS('opacity', '1');
  expect(await stylesheet.boundingBox()).toMatchObject({ x: before.x, width: before.width, height: before.height });
  await page.screenshot({ path: testInfo.outputPath('design-files-row-checked.png') });
  await check.press('Space');
  await expect(check).not.toBeChecked();

  await foldersTab.click();
  const folder = page.locator('.df-dir-row').filter({ hasText: 'assets' });
  await folder.hover();
  await expect(folder).toHaveCSS('background-color', stylesheetHover);
  await page.screenshot({ path: testInfo.outputPath('design-files-folder-hover.png') });
});

test('[P1] design files page keeps its menu actions and preserves file format on rename', async ({ page }, testInfo) => {
  await routeMockAgents(page);

  await gotoEntryHome(page);
  await openProjectFixture(page, 'Design files current surface');
  await expectWorkspaceReady(page);

  const { projectId } = await getCurrentProjectContext(page);
  await seedProjectFile(page, projectId, 'alpha.html', '<!doctype html><title>alpha</title><h1>alpha</h1>');
  await page.reload();
  await expectWorkspaceReady(page);
  await openAllProjectFiles(page);

  await expect(page.getByRole('button', { name: /filter by kind/i })).toHaveCount(0);
  await expect(page.getByTestId('design-files-batch-delete')).toHaveCount(0);

  const fileRow = page.getByTestId('design-file-row-alpha.html');
  await expect(fileRow).toBeVisible();
  await fileRow.hover();
  await page.getByTestId('design-file-menu-alpha.html').click();

  const menu = page.getByTestId('design-file-menu-popover');
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('button', { name: /open in tab/i })).toBeVisible();
  await expect(menu.getByRole('button', { name: /rename/i })).toBeVisible();
  await expect(menu.getByRole('button', { name: /download/i })).toBeVisible();
  await expect(menu.getByRole('button', { name: /delete/i })).toBeVisible();
  await menu.getByRole('button', { name: /open in tab/i }).click();
  await expect(page.getByRole('tab', { name: 'alpha.html' }).locator('.ws-tab-label')).toHaveText('alpha');
  await openAllProjectFiles(page);
  await expect(fileRow.locator('.df-card-name')).toHaveText('alpha');
  await fileRow.locator('.df-card-name-btn').click();
  const rename = fileRow.getByRole('textbox', { name: 'Rename' });
  await expect(rename).toHaveValue('alpha');
  await rename.fill('alpha.v2');
  const renamed = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${projectId}/files/rename`);
  await rename.press('Enter');
  expect((await renamed).ok()).toBe(true);
  expect(await listProjectFilesFromApi(page, projectId)).toEqual([
    expect.objectContaining({ name: 'alpha.v2.html', kind: 'html' }),
  ]);
  await expect(page.getByTestId('design-file-row-alpha.v2.html').locator('.df-card-name')).toHaveText('alpha.v2');
  await expect(page.getByRole('tab', { name: 'alpha.v2.html' }).locator('.ws-tab-label')).toHaveText('alpha.v2');
  await page.screenshot({ path: testInfo.outputPath('design-files-renamed.png') });
});

test('[P1] design files new sketch creates a persisted sketch tab and restores it after reload', async ({ page }) => {
  test.setTimeout(90_000);
  await routeMockAgents(page);

  const projectId = await createProjectViaApi(page, 'Design files sketch restore');
  await page.goto(`/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);

  await openAllProjectFiles(page);
  await page.getByTestId('design-files-empty-new-sketch').click();

  const sketchName = await waitForSingleSketchFile(page, projectId);
  const sketchTab = page.getByTestId('file-workspace').getByRole('tab', {
    name: new RegExp(escapeRegExp(sketchName), 'i'),
  });
  await expect(sketchTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('sketch-excalidraw-editor')).toBeVisible();
  await expect(page.getByTestId('sketch-save-state')).toContainText(/saved|saving/i);
  await expectProjectFileToContain(page, projectId, sketchName, '"type": "excalidraw"');
  await expectProjectFileToContain(page, projectId, sketchName, `"name": "${sketchName}"`);

  await page.reload();
  await expectWorkspaceReady(page);
  await expect(page.getByTestId('file-workspace').getByRole('tab', {
    name: new RegExp(escapeRegExp(sketchName), 'i'),
  })).toBeVisible();
  await expect(page.getByTestId('sketch-excalidraw-editor')).toBeVisible();
});

test('[P1] closing an unsaved sketch requires confirmation', async ({ page }) => {
  const projectId = await openProjectFixture(page, 'Unsaved sketch close');
  await expectWorkspaceReady(page);
  await page.route(`**/api/projects/${projectId}/files`, async (route) => {
    if (route.request().method() !== 'POST') {
      await route.fallback();
      return;
    }
    await route.fulfill({ status: 503, json: { error: 'Sketch save unavailable' } });
  });

  await openAllProjectFiles(page);
  await page.getByTestId('design-files-empty-new-sketch').click();
  const sketchTab = page.getByTestId('file-workspace').getByRole('tab', { name: /sketch-.*\.sketch\.json/i });
  await expect(sketchTab).toBeVisible();
  const closeTab = sketchTab.getByRole('button', { name: 'Close tab' });
  const confirmation = page.getByRole('alertdialog');

  await closeTab.click();
  await expect(confirmation).toContainText('unsaved changes');
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(sketchTab).toBeVisible();

  await closeTab.click();
  await confirmation.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sketchTab).toHaveCount(0);
});

test('[P1] design files tab launcher creates a sketch and exposes editor menu actions', async ({ page }) => {
  test.setTimeout(90_000);
  await routeMockAgents(page);

  await gotoEntryHome(page);
  await openProjectFixture(page, 'Design files sketch launcher');
  await expectWorkspaceReady(page);
  const { projectId } = await getCurrentProjectContext(page);
  await seedProjectFile(page, projectId, 'alpha.html', '<!doctype html><title>alpha</title><h1>alpha</h1>');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await openAllProjectFiles(page);

  await expect(page.getByTestId('design-file-row-alpha.html')).toBeVisible();
  await page.getByTestId('workspace-add-tab').click();
  const launcher = page.getByTestId('tab-launcher-menu');
  await expect(launcher).toBeVisible();
  await launcher.getByRole('button', { name: /^New Sketch$/i }).click();

  const sketchName = await waitForSingleSketchFile(page, projectId);
  await expect(page.getByTestId('file-workspace').getByRole('tab', {
    name: new RegExp(escapeRegExp(sketchName), 'i'),
  })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('sketch-excalidraw-editor')).toBeVisible();
  await expect(page.getByTestId('sketch-save-state')).toContainText(/saved|saving/i);

  await page.getByTestId('sketch-excalidraw-editor').getByTestId('main-menu-trigger').click();
  await expect(page.getByTestId('sketch-menu-save')).toBeVisible();
  await expect(page.getByTestId('sketch-menu-export-image')).toBeVisible();
  await expect(page.getByTestId('sketch-menu-export-image')).toBeDisabled();
  await expect(page.getByTestId('sketch-menu-clear')).toBeVisible();
  await expect(page.getByTestId('sketch-menu-clear')).toBeDisabled();
});

test('[P1] plan mode selection and new Excalidraw sketch emit analytics dimensions', async ({ page }) => {
  test.setTimeout(90_000);
  const analyticsBodies: string[] = [];
  await page.unroute('**/api/app-config').catch(() => {});
  await page.addInitScript((key) => {
    window.localStorage.setItem(
      key,
      JSON.stringify({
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
      }),
    );
  }, STORAGE_KEY);
  await page.route('**/api/app-config', async (route) => {
    if (route.request().method() !== 'GET') {
      await route.continue();
      return;
    }
    await route.fulfill({
      json: {
        config: {
          onboardingCompleted: true,
          agentId: 'mock',
          skillId: null,
          designSystemId: null,
          agentModels: {},
          privacyDecisionAt: 1,
          telemetry: { metrics: true, content: false, artifactManifest: false },
        },
      },
    });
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

  const projectId = await createProjectViaApi(page, 'Plan and sketch analytics');
  await page.goto(`/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await selectComposerSessionMode(page, 'Plan mode');
  await openAllProjectFiles(page);
  await page.getByTestId('design-files-empty-new-sketch').click();

  const sketchName = await waitForSingleSketchFile(page, projectId);
  await expect(page.getByTestId('sketch-excalidraw-editor')).toBeVisible();
  await expectProjectFileToContain(page, projectId, sketchName, '"type": "excalidraw"');

  await expect.poll(() => analyticsBodies.join('\n')).toContain('session_mode_toggle');
  await expect.poll(() => analyticsBodies.join('\n'), { timeout: T.medium }).toContain('new_sketch');
  const raw = analyticsBodies.join('\n');
  expect(raw).toContain('"mode_after":"plan"');
  expect(raw).toContain(projectId);
});

test('[P1] markdown plan documents support code, split, preview, and autosaved edits', async ({ page }) => {
  await routeMockAgents(page);

  await gotoEntryHome(page);
  await openProjectFixture(page, 'Markdown plan editor modes');
  await expectWorkspaceReady(page);
  const { projectId } = await getCurrentProjectContext(page);
  await seedProjectFile(
    page,
    projectId,
    'plan.md',
    [
      '# Seeded Plan',
      '',
      '## Scope',
      '- Confirm markdown editing modes.',
      '',
    ].join('\n'),
  );

  await page.goto(`/projects/${projectId}/files/plan.md`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await expect(page.getByTestId('file-workspace').getByRole('tab', { name: /plan\.md/i })).toBeVisible();

  const markdownModes = page.getByRole('tablist', { name: /markdown view mode/i });
  const codeTab = markdownModes.getByRole('tab', { name: /^Code$/ });
  const splitTab = markdownModes.getByRole('tab', { name: /^Split$/ });
  const previewTab = markdownModes.getByRole('tab', { name: /^Preview$/ });
  const editor = page.getByRole('textbox', { name: /markdown editor/i });
  const preview = page.getByLabel(/markdown preview/i);

  await expect(codeTab).toBeEnabled();
  await expect(splitTab).toBeEnabled();
  await previewTab.click();
  await expect(previewTab).toHaveAttribute('aria-selected', 'true');
  await expect(editor).toHaveCount(0);
  await expect(preview).toContainText('Scope');

  await codeTab.click();
  await expect(codeTab).toHaveAttribute('aria-selected', 'true');
  await expect(editor).toBeVisible();
  await expect(preview).toHaveCount(0);
  await editor.fill(`${await editor.inputValue()}\n## Code Edit\n- Edited from code mode.\n`);
  await expectProjectFileToContain(page, projectId, 'plan.md', 'Edited from code mode.');

  await splitTab.click();
  await expect(splitTab).toHaveAttribute('aria-selected', 'true');
  await expect(editor).toBeVisible();
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('Code Edit');
  await editor.fill(`${await readProjectFileText(page, projectId, 'plan.md')}\n## Split Edit\n- Edited from split mode.\n`);
  await expectProjectFileToContain(page, projectId, 'plan.md', 'Edited from split mode.');
  await expect(preview).toContainText('Split Edit');

  await previewTab.click();
  await expect(previewTab).toHaveAttribute('aria-selected', 'true');
  await expect(editor).toHaveCount(0);
  await expect(preview).toBeVisible();
  await expect(preview).toContainText('Edited from code mode.');
  await expect(preview).toContainText('Edited from split mode.');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await expect(codeTab).toBeEnabled();
  await previewTab.click();
  await expect(previewTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel(/markdown preview/i)).toContainText('Edited from split mode.');
  await codeTab.click();
  await expect(page.getByRole('textbox', { name: /markdown editor/i })).toHaveValue(/Edited from code mode/);
});

test('[P1] design files batch delete removes selected files and keeps cancel retryable', async ({ page }) => {
  await routeMockAgents(page);

  await gotoEntryHome(page);
  await openProjectFixture(page, 'Design files batch delete');
  await expectWorkspaceReady(page);

  const { projectId } = await getCurrentProjectContext(page);
  await seedProjectFile(page, projectId, 'batch-alpha.txt', 'alpha');
  await seedProjectFile(page, projectId, 'batch-beta.txt', 'beta');
  await seedProjectFile(page, projectId, 'batch-keep.txt', 'keep');
  await page.reload();
  await expectWorkspaceReady(page);
  await openAllProjectFiles(page);

  const alpha = page.getByTestId('design-file-row-batch-alpha.txt');
  const beta = page.getByTestId('design-file-row-batch-beta.txt');
  const keep = page.getByTestId('design-file-row-batch-keep.txt');
  await expect(alpha).toBeVisible();
  await expect(beta).toBeVisible();
  await expect(keep).toBeVisible();
  await alpha.getByRole('checkbox').click();
  await beta.getByRole('checkbox').click();

  const batchBar = page.getByTestId('design-files-batch-bar');
  await expect(batchBar).toBeVisible();
  await expect(batchBar).toContainText('2');

  await page.getByTestId('design-files-batch-delete').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(batchBar).toBeVisible();
  await expect(alpha.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
  await expect(beta.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');

  await page.getByTestId('design-files-batch-delete').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();

  await expect(alpha).toHaveCount(0);
  await expect(beta).toHaveCount(0);
  await expect(keep).toBeVisible();
  await expect(page.getByTestId('design-files-batch-bar')).toHaveCount(0);
  await expect
    .poll(async () => {
      const names = (await listProjectFilesFromApi(page, projectId)).map((file) => file.name);
      return (
        names.includes('batch-keep.txt') &&
        !names.includes('batch-alpha.txt') &&
        !names.includes('batch-beta.txt')
      );
    })
    .toBe(true);
});

test('[P1] design files batch download posts selected names to the archive endpoint', async ({ page }) => {
  await routeMockAgents(page);

  await gotoEntryHome(page);
  await openProjectFixture(page, 'Design files batch download');
  await expectWorkspaceReady(page);

  const { projectId } = await getCurrentProjectContext(page);
  let archiveRequest: { files?: string[] } | null = null;
  await page.route(`**/api/projects/${projectId}/archive/batch`, async (route) => {
    archiveRequest = route.request().postDataJSON() as { files?: string[] };
    await route.fulfill({
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-disposition': "attachment; filename*=UTF-8''selected-design-files.zip",
      },
      body: Buffer.from('PK\x05\x06batch-download'),
    });
  });

  await seedProjectFile(page, projectId, 'download-alpha.txt', 'alpha');
  await seedProjectFile(page, projectId, 'download-beta.txt', 'beta');
  await seedProjectFile(page, projectId, 'download-skip.txt', 'skip');
  await page.reload();
  await expectWorkspaceReady(page);
  await openAllProjectFiles(page);

  const alpha = page.getByTestId('design-file-row-download-alpha.txt');
  const beta = page.getByTestId('design-file-row-download-beta.txt');
  await expect(alpha).toBeVisible();
  await expect(beta).toBeVisible();
  await alpha.getByRole('checkbox').click();
  await beta.getByRole('checkbox').click();

  const downloadPromise = page.waitForEvent('download');
  await page.getByTestId('design-files-batch-bar').getByRole('button', { name: /^Download$/i }).click();
  const download = await downloadPromise;

  expect(download.suggestedFilename()).toBe('selected-design-files.zip');
  expect(archiveRequest).toEqual({ files: ['download-alpha.txt', 'download-beta.txt'] });
});

test('[P0] @critical file workspace restores HTML preview after switching through a source file', async ({ page }) => {
  await routeMockAgents(page);

  await gotoEntryHome(page);
  await openProjectFixture(page, 'File workspace preview restore');
  await expectWorkspaceReady(page);

  const { projectId } = await getCurrentProjectContext(page);
  await seedHtmlArtifact(
    page,
    projectId,
    'dashboard.html',
    '<!doctype html><html><body><main><h1>Risk Dashboard</h1><p>Preview survives file switches.</p></main></body></html>',
  );
  await seedProjectFile(page, projectId, 'logic.ts', 'export const riskScore = 17.3;\n');
  await page.reload();
  await expectWorkspaceReady(page);

  await openDesignFile(page, 'dashboard.html');
  await expect(page.getByRole('tab', { name: /dashboard\.html/i })).toHaveAttribute('aria-selected', 'true');
  await expect(page.frameLocator('[data-testid="artifact-preview-frame"]').getByRole('heading', {
    name: 'Risk Dashboard',
  })).toBeVisible();

  await openAllProjectFiles(page);
  const sourceRow = await revealDesignFileRow(page, 'logic.ts');
  // #5517: one click on the row opens the file — no preview card in between.
  await sourceRow.getByRole('button').first().click();
  await expect(page.getByRole('tab', { name: /logic\.ts/i })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.code-viewer')).toContainText('riskScore');

  await page.getByRole('tab', { name: /dashboard\.html/i }).click();
  await expect(page.getByRole('tab', { name: /dashboard\.html/i })).toHaveAttribute('aria-selected', 'true');
  await expect(page.frameLocator('[data-testid="artifact-preview-frame"]').getByRole('heading', {
    name: 'Risk Dashboard',
  })).toBeVisible();
  await expect(page.getByTestId('file-workspace')).toBeVisible();
});

test('[P0] @critical white-screen monitoring recovers layout stalls and confirms persistent blanks', async ({ page }) => {
  const safetyEvents = await captureSafetyTelemetry(page);
  await routeMockAgents(page);

  const projectId = await createProjectViaApi(page, 'Preview white-screen monitoring');
  await seedHtmlArtifact(
    page,
    projectId,
    'recoverable-blank.html',
    `<!doctype html>
      <html>
        <head><style>main { display: none; }</style></head>
        <body data-monitor-fixture="recoverable" data-monitor-recovered="false">
          <main><h1>Recovered preview paint</h1></main>
          <script>
            window.__monitorFixtureStartedAt = performance.now();
            window.addEventListener('resize', function () {
              if (performance.now() - window.__monitorFixtureStartedAt < 4500) return;
              document.querySelector('main').style.display = 'block';
              document.body.dataset.monitorRecovered = 'true';
            });
          </script>
        </body>
      </html>`,
  );
  await seedHtmlArtifact(
    page,
    projectId,
    'persistent-blank.html',
    `<!doctype html>
      <html>
        <body data-monitor-fixture="persistent">
          <script>window.__monitorFixtureReady = true;</script>
        </body>
      </html>`,
  );

  await page.goto(`/projects/${projectId}?forceInline=1`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);
  await openDesignFile(page, 'recoverable-blank.html');

  const activePreview = page.frameLocator('[data-testid="artifact-preview-frame"]');
  const recoverableBody = activePreview.locator('body[data-monitor-fixture="recoverable"]');
  const recoverableMain = recoverableBody.locator('main');
  await expect(recoverableBody).toBeVisible();
  await expect(recoverableBody).toHaveAttribute('data-monitor-recovered', 'true', {
    timeout: PREVIEW_WHITE_SCREEN_TIMEOUT_MS + T.short,
  });
  await expect(recoverableMain).toHaveCSS('display', 'block', {
    timeout: PREVIEW_WHITE_SCREEN_TIMEOUT_MS + T.short,
  });
  await page.waitForTimeout(PREVIEW_WHITE_SCREEN_CONFIRMATION_MS + 100);
  expect(capturedWhiteScreenEvents(safetyEvents)).toEqual([]);

  await openAllProjectFiles(page);
  const persistentRow = await revealDesignFileRow(page, 'persistent-blank.html');
  await persistentRow.getByRole('button').first().click();
  await expect(page.getByRole('tab', { name: /persistent-blank\.html/i }))
    .toHaveAttribute('aria-selected', 'true');
  const persistentBody = activePreview.locator('body[data-monitor-fixture="persistent"]');
  await expect(persistentBody).toBeAttached();

  await page.waitForTimeout(PREVIEW_WHITE_SCREEN_TIMEOUT_MS - 500);
  expect(capturedWhiteScreenEvents(safetyEvents)).toEqual([]);

  await expect.poll(
    () => capturedWhiteScreenEvents(safetyEvents).length,
    { timeout: PREVIEW_WHITE_SCREEN_CONFIRMATION_MS + T.short },
  ).toBe(1);
  const [whiteScreen] = capturedWhiteScreenEvents(safetyEvents);
  expect(whiteScreen?.properties).toMatchObject({
    blank_observation_count: 2,
    sample_interval_ms: PREVIEW_WHITE_SCREEN_CONFIRMATION_MS,
    visible_element_count: 0,
    visibility_state: 'visible',
  });
});

test('[P0] @critical HTML file list and previews stay stable across repeated switches', async ({ page }) => {
  await routeMockAgents(page);

  const projectId = await createProjectViaApi(page, 'Uploaded file switching stability');
  const seededHtml = new Map([
    ['stable-alpha.html', '<!doctype html><html><body><main><h1>Stable Alpha</h1></main></body></html>'],
    ['stable-beta.html', '<!doctype html><html><body><main><h1>Stable Beta</h1></main></body></html>'],
  ]);
  const seededFiles = [...seededHtml.keys()].map((name, index) => ({
    name,
    size: Buffer.byteLength(seededHtml.get(name) ?? ''),
    mtime: 1_785_570_000_000 + index,
    kind: 'html',
    mime: 'text/html',
  }));
  await page.route(`**/api/projects/${projectId}/files`, async (route) => {
    await route.fulfill({ json: { files: seededFiles } });
  });
  await page.route(`**/api/projects/${projectId}/text-preview/*`, async (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) ?? '');
    const text = seededHtml.get(name) ?? '';
    await route.fulfill({
      json: {
        text,
        truncated: false,
        size: Buffer.byteLength(text),
        limit: 131_072,
        mime: 'text/html',
        kind: 'html',
        poweredPreview: { required: false, scannedBytes: Buffer.byteLength(text), complete: true },
      },
    });
  });
  await page.route(`**/api/projects/${projectId}/raw/*`, async (route) => {
    const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1) ?? '');
    await route.fulfill({ contentType: 'text/html', body: seededHtml.get(name) ?? '' });
  });
  let warmReadEpoch = 0;
  const warmReadUrls: string[] = [];
  const recordWarmProjectRead = (request: Request) => {
    if (request.method() !== 'GET') return;
    const pathname = new URL(request.url()).pathname;
    const projectPrefix = `/api/projects/${encodeURIComponent(projectId)}/`;
    if (pathname === `${projectPrefix}files` || pathname.startsWith(`${projectPrefix}raw/`)) {
      warmReadEpoch += 1;
      warmReadUrls.push(request.url());
    }
  };
  page.on('request', recordWarmProjectRead);
  await page.goto(`/projects/${projectId}`, { waitUntil: 'domcontentloaded' });
  await expectWorkspaceReady(page);

  await openAllProjectFiles(page);
  const alphaRow = await revealDesignFileRow(page, 'stable-alpha.html');
  const betaRow = designFileRow(page, 'stable-beta.html');
  await expectVisibleAcrossAnimationFrames(alphaRow);
  await expectVisibleAcrossAnimationFrames(betaRow);
  await alphaRow.getByRole('button').first().click();

  const alphaTab = page.getByRole('tab', { name: /stable-alpha\.html/i });
  const alphaHeading = page.frameLocator('[data-testid="artifact-preview-frame"]').getByRole('heading', {
    name: 'Stable Alpha',
  });
  type WarmFrame = HTMLIFrameElement & { __odWarmLoadCount?: number };
  const captureWarmFrame = async (fileName: string) => {
    const activeFrame = page.locator(`iframe[title="${fileName}"][data-od-active="true"]`);
    await expect(activeFrame).toHaveCount(1);
    const handle = await activeFrame.elementHandle();
    if (!handle) throw new Error(`Missing active preview frame for ${fileName}`);
    await handle.evaluate((node) => {
      const frame = node as WarmFrame;
      frame.__odWarmLoadCount = 0;
      frame.addEventListener('load', () => {
        frame.__odWarmLoadCount = (frame.__odWarmLoadCount ?? 0) + 1;
      });
    });
    return handle;
  };
  const expectWarmFrameUnchanged = async (
    fileName: string,
    handle: Awaited<ReturnType<typeof captureWarmFrame>>,
    active: boolean,
  ) => {
    expect(await handle.evaluate((node) => node.isConnected), `${fileName} iframe was detached`).toBe(true);
    if (active) {
      const activeFrame = page.locator(`iframe[title="${fileName}"][data-od-active="true"]`);
      expect(
        await activeFrame.evaluate((node, original) => node === original, handle),
        `${fileName} iframe was remounted`,
      ).toBe(true);
    }
    expect(
      await handle.evaluate((node) => (node as WarmFrame).__odWarmLoadCount ?? 0),
      `${fileName} iframe navigated again`,
    ).toBe(0);
  };
  await expect(alphaTab).toHaveAttribute('aria-selected', 'true');
  await expect(alphaHeading).toBeVisible();
  const alphaFrameHandle = await captureWarmFrame('stable-alpha.html');

  await openAllProjectFiles(page);
  await betaRow.getByRole('button').first().click();
  const betaTab = page.getByRole('tab', { name: /stable-beta\.html/i });
  const betaHeading = page.frameLocator('[data-testid="artifact-preview-frame"]').getByRole('heading', {
    name: 'Stable Beta',
  });
  await expect(betaTab).toHaveAttribute('aria-selected', 'true');
  await expect(betaHeading).toBeVisible();
  const betaFrameHandle = await captureWarmFrame('stable-beta.html');
  await expectWarmFrameUnchanged('stable-alpha.html', alphaFrameHandle, false);

  // Warm both mounted previews before observing the repeated-switch path. A
  // first render may legitimately load; once warm, switching must not put the
  // workspace back into loading or an empty viewer.
  await alphaTab.click();
  await expect(alphaHeading).toBeVisible();
  await expectWarmFrameUnchanged('stable-alpha.html', alphaFrameHandle, true);
  await expectWarmFrameUnchanged('stable-beta.html', betaFrameHandle, false);
  await betaTab.click();
  await expect(betaHeading).toBeVisible();
  await expectWarmFrameUnchanged('stable-alpha.html', alphaFrameHandle, false);
  await expectWarmFrameUnchanged('stable-beta.html', betaFrameHandle, true);
  await waitForObservedActivityQuiescence(
    page,
    () => warmReadEpoch,
    () => warmReadUrls,
    'Warm project file reads',
  );
  page.off('request', recordWarmProjectRead);

  let rawFileReads = 0;
  const rawFileReadUrls: string[] = [];
  let fileListReads = 0;
  const fileListReadUrls: string[] = [];
  let measurementStep = 'idle';
  page.on('request', (request) => {
    if (request.method() !== 'GET') return;
    const pathname = new URL(request.url()).pathname;
    const projectPrefix = `/api/projects/${encodeURIComponent(projectId)}/`;
    if (pathname.startsWith(`${projectPrefix}raw/`)) {
      rawFileReads += 1;
      rawFileReadUrls.push(`${measurementStep}: ${request.url()}`);
    }
    if (pathname === `${projectPrefix}files`) {
      fileListReads += 1;
      fileListReadUrls.push(`${measurementStep}: ${request.url()}`);
    }
  });

  await page.evaluate(() => {
    const state = { loadingSeen: false };
    const isVisible = (element: Element) => {
      const htmlElement = element as HTMLElement;
      const style = window.getComputedStyle(htmlElement);
      return (
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        Number(style.opacity) > 0 &&
        htmlElement.getClientRects().length > 0
      );
    };
    const observeLoading = () => {
      state.loadingSeen ||= Array.from(
        document.querySelectorAll('.viewer-loading, [data-testid="design-files-reloading"]'),
      ).some(isVisible);
    };
    observeLoading();
    const observer = new MutationObserver(observeLoading);
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      subtree: true,
    });
    (window as typeof window & { __odFileSwitchStability?: typeof state }).__odFileSwitchStability = state;
  });

  for (let round = 0; round < 3; round += 1) {
    measurementStep = `round-${round}-design-files`;
    await openAllProjectFiles(page);
    const alphaRow = await revealDesignFileRow(page, 'stable-alpha.html');
    const betaRow = designFileRow(page, 'stable-beta.html');
    await expectVisibleAcrossAnimationFrames(alphaRow);
    await expectVisibleAcrossAnimationFrames(betaRow);
    await expectVisibleAcrossAnimationFrames(alphaTab);
    await expectVisibleAcrossAnimationFrames(betaTab);

    measurementStep = `round-${round}-alpha`;
    await alphaRow.getByRole('button').first().click();
    await expect(alphaTab).toHaveAttribute('aria-selected', 'true');
    await expect(alphaHeading).toBeVisible();
    await expectVisibleAcrossAnimationFrames(page.getByTestId('artifact-preview-frame'));
    await expectVisibleAcrossAnimationFrames(betaTab);
    await expectWarmFrameUnchanged('stable-alpha.html', alphaFrameHandle, true);
    await expectWarmFrameUnchanged('stable-beta.html', betaFrameHandle, false);

    measurementStep = `round-${round}-beta`;
    await betaTab.click();
    await expect(betaTab).toHaveAttribute('aria-selected', 'true');
    await expect(betaHeading).toBeVisible();
    await expectVisibleAcrossAnimationFrames(page.getByTestId('artifact-preview-frame'));
    await expectVisibleAcrossAnimationFrames(alphaTab);
    await expectWarmFrameUnchanged('stable-alpha.html', alphaFrameHandle, false);
    await expectWarmFrameUnchanged('stable-beta.html', betaFrameHandle, true);
  }

  const loadingSeen = await page.evaluate(() => (
    window as typeof window & { __odFileSwitchStability?: { loadingSeen: boolean } }
  ).__odFileSwitchStability?.loadingSeen ?? false);
  expect(loadingSeen, 'a warm file list or preview returned to a loading state').toBe(false);
  // Both previews are warm before measurement. Switching among already-open
  // tabs must keep their iframe documents connected and never reload raw HTML.
  expect(rawFileReads, `warm preview switching reloaded raw HTML: ${rawFileReadUrls.join(', ')}`).toBe(0);
  // The warmed Design Files snapshot also stays resident; reopening the tab
  // must not refetch the file list on every switch.
  expect(fileListReads, `warm switching refetched the project file list: ${fileListReadUrls.join(', ')}`).toBe(0);
  await expectWarmFrameUnchanged('stable-alpha.html', alphaFrameHandle, false);
  await expectWarmFrameUnchanged('stable-beta.html', betaFrameHandle, true);
});

async function runDesignFilesTabPersistenceFlow(page: Page) {
  const { projectId } = await getCurrentProjectContext(page);
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=',
    'base64',
  );

  await page.getByTestId('design-files-upload-input').setInputFiles({
    name: 'first-tab.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });
  await expect(page.getByRole('tab', { name: /first-tab\.png/i })).toBeVisible();

  await page.getByTestId('design-files-upload-input').setInputFiles({
    name: 'second-tab.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });
  const firstTab = page.getByRole('tab', { name: /first-tab\.png/i });
  const secondTab = page.getByRole('tab', { name: /second-tab\.png/i });
  await expect(firstTab).toBeVisible();
  await expect(secondTab).toBeVisible();

  await firstTab.click();
  await expect(firstTab).toHaveAttribute('aria-selected', 'true');
  await expect(secondTab).toHaveAttribute('aria-selected', 'false');

  await page.reload();

  const restoredFirstTab = page.getByRole('tab', { name: /first-tab\.png/i });
  await expect(restoredFirstTab).toBeVisible();
  await expect(restoredFirstTab).toHaveAttribute('aria-selected', 'true');

  const restoredSecondTab = page.getByRole('tab', { name: /second-tab\.png/i });
  const secondTabAlreadyRestored = await restoredSecondTab
    .waitFor({ state: 'visible', timeout: 3_000 })
    .then(() => true)
    .catch(() => false);
  if (secondTabAlreadyRestored) {
    await restoredSecondTab.click();
  } else {
    // Depending on restoration timing, inactive files can either be restored as
    // tabs already or remain available from the Design Files list.
    await openAllProjectFiles(page);
    const secondFileRow = designFileRow(page, 'second-tab.png');
    await expect(secondFileRow).toBeVisible();
    // #5517: one click on the row opens the file — no preview card in between.
    await secondFileRow.getByRole('button').first().click();
  }

  await expect(restoredSecondTab).toBeVisible();
  await expect(restoredSecondTab).toHaveAttribute('aria-selected', 'true');
  await expect(restoredFirstTab).toHaveAttribute('aria-selected', 'false');
  await expectProjectFilesToIncludeSuffixes(page, projectId, ['first-tab.png', 'second-tab.png']);
}

function homeDesignCard(page: Page, name: string): Locator {
  return page.locator('.design-card', {
    has: page.locator('.design-card-name', { hasText: name }),
  });
}

function designFileScenarioPriority(entry: UiScenario): 'P0' | 'P1' {
  switch (entry.flow) {
    case 'design-files-upload':
    case 'design-files-delete':
    case 'design-files-tab-persistence':
      return 'P0';
    case 'uploaded-image-renders-in-preview':
    case 'python-source-preview':
    default:
      return 'P1';
  }
}

function criticalDesignFileScenarioTag(entry: UiScenario): string {
  return CRITICAL_DESIGN_FILE_SCENARIO_IDS.has(entry.id) ? ' @critical' : '';
}
