// Entry → template-detail-modal mapping (飞书 recvqxDuYM6Uxk).
import { dragNativeScrollbar } from '@/playwright/scrollbars';
//
// Two template detail surfaces exist and each belongs to one entry point:
//   • the Community gallery card opens the FULL plugin details modal
//     (Use split action + Share menu + close);
//   • the creation page's active template chip opens the LIGHTWEIGHT
//     community preview (header title/category + close, footer category +
//     Remix).
// Before the swap the two entries were reversed. These specs pin the
// corrected mapping end-to-end through the real entry shell.

import { expect, test } from '@/playwright/suite';
import type { Page } from '@playwright/test';
import { mockAmrPersonalWorkspace } from '@/playwright/amr';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { ensureRailOpen } from '@/playwright/rail';
import { T } from '@/timeouts';

const DECK_PLUGIN = {
  id: 'mapping-fundraising-deck',
  title: 'Mapping Fundraising Deck',
  version: '1.0.0',
  trust: 'trusted',
  sourceKind: 'bundled',
  source: '/tmp/mapping-fundraising-deck',
  capabilitiesGranted: ['prompt:inject'],
  fsPath: '/tmp/mapping-fundraising-deck',
  installedAt: 0,
  updatedAt: 0,
  manifest: {
    name: 'mapping-fundraising-deck',
    title: 'Mapping Fundraising Deck',
    version: '1.0.0',
    description: 'A decision-grade seed round narrative.',
    tags: ['deck'],
    od: {
      kind: 'scenario',
      taskKind: 'new-generation',
      mode: 'deck',
      category: 'fundraising-pitch',
      preview: { type: 'html', entry: './example.html' },
      useCase: { query: { en: 'Create a seed round pitch deck.' } },
    },
  },
} as const;

const PROTOTYPE_PLUGIN = {
  ...DECK_PLUGIN,
  id: 'mapping-product-prototype',
  title: 'Mapping Product Prototype',
  source: '/tmp/mapping-product-prototype',
  fsPath: '/tmp/mapping-product-prototype',
  manifest: {
    ...DECK_PLUGIN.manifest,
    name: 'mapping-product-prototype',
    title: 'Mapping Product Prototype',
    description: 'A high-fidelity product prototype.',
    tags: ['prototype'],
    od: {
      ...DECK_PLUGIN.manifest.od,
      mode: 'prototype',
      category: 'product-prototype',
      useCase: { query: { en: 'Create a high-fidelity product prototype.' } },
    },
  },
} as const;

function makeApplyResult(pluginId: string) {
  return {
    ok: true,
    query: 'Create a seed round pitch deck.',
    contextItems: [],
    inputs: [],
    assets: [],
    mcpServers: [],
    trust: 'trusted',
    capabilitiesGranted: ['prompt:inject'],
    capabilitiesRequired: ['prompt:inject'],
    appliedPlugin: {
      snapshotId: `snap-${pluginId}`,
      pluginId,
      pluginVersion: '1.0.0',
      manifestSourceDigest: 'a'.repeat(64),
      inputs: {},
      resolvedContext: { items: [] },
      capabilitiesGranted: ['prompt:inject'],
      capabilitiesRequired: ['prompt:inject'],
      assetsStaged: [],
      taskKind: 'new-generation',
      appliedAt: 0,
      connectorsRequired: [],
      connectorsResolved: [],
      mcpServers: [],
      status: 'fresh',
    },
    projectMetadata: {},
  };
}

async function routeMappingFixtures(page: Page) {
  await page.route('**/api/plugins', async (route) => {
    await route.fulfill({ json: { plugins: [DECK_PLUGIN, PROTOTYPE_PLUGIN] } });
  });
  await page.route(`**/api/plugins/${DECK_PLUGIN.id}/preview`, async (route) => {
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'text/html' },
      body: '<!doctype html><html><body><h1>Deck preview</h1></body></html>',
    });
  });
  await page.route(`**/api/plugins/${DECK_PLUGIN.id}/{apply,apply-local}`, async (route) => {
    await route.fulfill({ json: makeApplyResult(DECK_PLUGIN.id) });
  });
}

async function gotoCommunity(page: Page) {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByText('Loading HiDesign…').waitFor({ state: 'hidden', timeout: T.long });
  const privacyDialog = page.getByRole('dialog').filter({ hasText: 'Help us improve HiDesign' });
  if (await privacyDialog.isVisible().catch(() => false)) {
    await privacyDialog.getByRole('button', { name: /I get it|not now|got it|don't share/i }).click();
    await expect(privacyDialog).toHaveCount(0);
  }
  await ensureRailOpen(page);
  await page.getByTestId('entry-nav-community').click();
  await expect(page).toHaveURL(/\/community$/);
  await expect(page.locator('article.community-template-card').first()).toBeVisible();
}

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test.beforeEach(async ({ page }) => {
  await applyStandardMocks(page);
  await routeMappingFixtures(page);
});

test('[P2] global scrollbars remain usable against the bottom and right viewport edges', async ({ page }) => {
  test.setTimeout(T.xlong);
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoCommunity(page);
  await page.evaluate(() => {
    const scrollport = document.createElement('section');
    scrollport.id = 'viewport-edge-scrollport';
    scrollport.style.cssText = 'position:fixed;right:0;bottom:0;width:320px;height:200px;overflow:auto;background:white;z-index:9999';
    const content = document.createElement('div');
    content.style.cssText = 'width:640px;height:800px';
    scrollport.append(content);
    document.body.append(scrollport);
  });
  const scrollport = page.locator('#viewport-edge-scrollport');
  const community = page.locator('.entry-main--scroll');
  await expect(community).toHaveCSS('scrollbar-width', 'thin');
  const color = await community.evaluate(e => getComputedStyle(e).scrollbarColor);
  expect(color).toBe('rgba(0, 0, 0, 0.08) rgba(0, 0, 0, 0)');
  await expect(scrollport).toHaveCSS('scrollbar-width', 'thin');
  await expect(scrollport).toHaveCSS('scrollbar-color', color);
  await scrollport.evaluate(e => { e.style.colorScheme = 'dark'; });
  expect(await scrollport.evaluate(e => getComputedStyle(e).scrollbarColor)).toContain('255, 255, 255');
  await scrollport.evaluate(e => { e.style.colorScheme = ''; });
  const width = await scrollport.evaluate(e => e.clientWidth);
  await scrollport.hover();
  expect(await scrollport.evaluate(e => e.clientWidth)).toBe(width);
  await expect(community).toHaveCSS('scrollbar-color', color);
  await dragNativeScrollbar(page, scrollport);
  await expect.poll(() => scrollport.evaluate(e => e.scrollTop)).toBeGreaterThan(0);
  await dragNativeScrollbar(page, scrollport, 'horizontal');
  await expect.poll(() => scrollport.evaluate(e => e.scrollLeft)).toBeGreaterThan(0);
  // CSS scaling, newly enabled axes and the browser top layer need no JS geometry sync.
  await scrollport.evaluate(e => {
    e.scrollTop = 0; e.scrollLeft = 0;
    e.style.overflowX = 'hidden';
    e.style.transform = 'scale(.5)'; e.style.transformOrigin = 'bottom right';
  });
  await dragNativeScrollbar(page, scrollport);
  await expect.poll(() => scrollport.evaluate(e => e.scrollTop)).toBeGreaterThan(0);
  await scrollport.evaluate(e => { e.style.overflowX = 'auto'; });
  await dragNativeScrollbar(page, scrollport, 'horizontal');
  await expect.poll(() => scrollport.evaluate(e => e.scrollLeft)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.id = 'native-scroll-dialog';
    dialog.innerHTML = '<section style="width:300px;height:200px;overflow:auto"><div style="height:800px">Dialog content</div></section>';
    document.body.append(dialog); dialog.showModal();
  });
  const modalScrollport = page.locator('#native-scroll-dialog section');
  await dragNativeScrollbar(page, modalScrollport);
  await expect.poll(() => modalScrollport.evaluate(e => e.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('.od-scrollbar-layer')).toHaveCount(0);
});

test('[P2] community preview aligns actions right and uses slim scrollbars inside its sandbox', async ({ page }, testInfo) => {
  test.setTimeout(T.xlong);
  await page.route(`**/api/plugins/${PROTOTYPE_PLUGIN.id}/preview`, route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><style>
      body{margin:0;min-height:2400px;background:#fff}
      *::-webkit-scrollbar{width:18px}
      #rounded,#clipped{width:320px;height:200px;margin:24px}
      #rounded{overflow:auto;border-radius:24px}
      #clipped{overflow:hidden;border-radius:32px}
      #inner{height:100%;overflow:auto;scrollbar-color:rgb(80,80,80) transparent}
      .long{height:800px;background:#eee}
    </style></head><body><h1>Scrollable prototype</h1>
      <section id="rounded"><div class="long">Rounded scrollport</div></section>
      <section id="clipped"><div id="inner"><div class="long">Rounded ancestor</div></div></section>
    </body></html>`,
  }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await gotoCommunity(page);
  await page.getByRole('button', { name: 'Prototype', exact: true }).click();
  await page.locator('article.community-template-card').first().click();
  const dialog = page.locator('.ds-modal');
  await expect(dialog.locator('iframe')).toBeVisible();
  const header = dialog.locator('.ds-modal-header');
  const row = dialog.locator('.ds-modal-header-top');
  expect.soft(await row.evaluate(element => Math.abs(element.getBoundingClientRect().right - element.parentElement!.getBoundingClientRect().right + parseFloat(getComputedStyle(element.parentElement!).paddingRight))))
    .toBeLessThan(1);
  const preview = dialog.locator('iframe');
  const frame = preview.contentFrame();
  await expect(frame.locator('html')).toHaveAttribute('data-od-native-scrollbars', '');
  // Standard native defaults replace legacy pixel styling; explicit standard colors still win.
  await expect(frame.locator('#rounded')).toHaveCSS('scrollbar-width', 'thin');
  expect(await frame.locator('#inner').evaluate(e => getComputedStyle(e).scrollbarColor)).toContain('rgb(80, 80, 80)');
  await dragNativeScrollbar(page, frame.locator('html'), 'vertical', preview);
  await expect.poll(() => frame.locator('html').evaluate(e => e.scrollTop)).toBeGreaterThan(0);
  await frame.locator('html').evaluate(e => { e.scrollTop = 0; });
  for (const id of ['rounded', 'inner']) {
    await dragNativeScrollbar(page, frame.locator('#' + id));
    await expect.poll(() => frame.locator('#' + id).evaluate(e => e.scrollTop)).toBeGreaterThan(0);
  }
  await expect(frame.locator('.od-scrollbar-layer')).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(header).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('community-preview-scrollbars.png') });
});

test('[P1] published community template opens with the light detail header', async ({ page }, testInfo) => {
  const name = 'published-template';
  const title = 'Published Community Template';
  const endpoint = '**/api/marketplaces/hdw-community/plugins';
  await page.route(endpoint, route => route.fulfill({ json: { plugins: [{ name, title, version: '1.0.0' }] } }));
  await page.route(`${endpoint}/${name}/preview`, route => route.fulfill({
    contentType: 'text/html', body: '<h1>Published preview</h1>',
  }));
  await page.goto('/square');
  await page.getByTestId('square-projects-grid').getByRole('button', { name: new RegExp(title) }).click();

  const dialog = page.getByRole('dialog', { name: `${title} preview` });
  const header = dialog.locator('.ds-modal > header');
  await expect(header).toHaveCSS('background-color', 'rgb(250, 250, 250)');
  await expect(header.locator('[data-dialog-part="title"]')).toHaveText(title);
  await expect(dialog.frameLocator('iframe').getByRole('heading', { name: 'Published preview' })).toBeVisible();
  await testInfo.attach('community-template-detail', { body: await page.screenshot(), contentType: 'image/png' });
});

test('[P1] community template card opens the full details modal (Use split + Share), not the lightweight preview', async ({ page }, testInfo) => {
  await gotoCommunity(page);

  await page.getByRole('button', { name: 'Slides', exact: true }).click();
  await page.locator('article.community-template-card').first().click();

  const header = page.locator('.ds-modal > header');
  await expect(header).toHaveCSS('background-color', 'rgb(250, 250, 250)');
  await expect(header.locator('[data-dialog-part="title"]')).toHaveText(DECK_PLUGIN.title);
  await testInfo.attach('template-detail', { body: await page.screenshot(), contentType: 'image/png' });

  // Full modal chrome: Use split action (main face + caret), Share menu,
  // and the ds-modal shell — the lightweight footer-Remix preview must not
  // be what this card opens.
  await expect(page.getByTestId(`plugin-details-use-${DECK_PLUGIN.id}`)).toBeVisible();
  await expect(page.getByTestId(`plugin-details-use-${DECK_PLUGIN.id}-menu`)).toBeVisible();
  await expect(page.locator('.template-share-trigger')).toBeVisible();
  await expect(page.locator('.community-template-preview')).toHaveCount(0);

  // The split dropdown actually operates: it offers the prompt-loading Use,
  // the structure-only Use, and the community Remix mapping.
  await page.getByTestId(`plugin-details-use-${DECK_PLUGIN.id}-menu`).click();
  await expect(page.getByTestId(`plugin-details-use-with-query-${DECK_PLUGIN.id}`)).toBeVisible();
  await expect(page.getByTestId(`plugin-details-use-option-${DECK_PLUGIN.id}`)).toBeVisible();
  await expect(page.getByTestId(`plugin-details-duplicate-${DECK_PLUGIN.id}`)).toBeVisible();
  await page.getByTestId(`plugin-details-use-${DECK_PLUGIN.id}-menu`).click();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(header.locator('[data-dialog-part="title"]')).toBeInViewport();
  await header.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(header).toHaveCount(0);
});

test('[P1] community Use hands into Home and the active template chip opens the lightweight preview', async ({ page }) => {
  await mockAmrPersonalWorkspace(page);
  await gotoCommunity(page);

  // Use from the community card's full modal routes the plugin as the Home
  // composer's active driver (EntryShell onUsePlugin hand-off).
  await page.getByRole('button', { name: 'Slides', exact: true }).click();
  await page.locator('article.community-template-card').first().click();
  const applied = page.waitForResponse(response =>
    response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/plugins/${DECK_PLUGIN.id}/apply-local`,
  );
  await page.getByTestId(`plugin-details-use-${DECK_PLUGIN.id}`).click();
  expect((await applied).ok()).toBe(true);
  const activeTemplate = page.getByTestId('home-hero-active-plugin').getByRole('button', {
    name: DECK_PLUGIN.title, exact: true,
  });

  // The chip's detail entry opens the LIGHTWEIGHT preview: footer category +
  // Remix, no Use split action, no Share menu.
  await activeTemplate.click();
  await expect(page.locator('.community-template-preview')).toBeVisible();
  const foot = page.locator('.community-template-preview__foot');
  await expect(foot).toContainText('Remix');
  await expect(page.getByTestId(`plugin-details-use-${DECK_PLUGIN.id}`)).toHaveCount(0);
  await expect(page.locator('.template-share-trigger')).toHaveCount(0);

  // Close chrome works and returns to the composer untouched.
  await page.getByRole('button', { name: 'Close preview' }).click();
  await expect(page.locator('.community-template-preview')).toHaveCount(0);
  await expect(activeTemplate).toBeVisible();
});

test('[P1] community category tabs filter the current template catalog', async ({ page }) => {
  await gotoCommunity(page);

  const cards = page.locator('article.community-template-card');
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('.community-template-card__foot')).toContainText('Prototype');

  await page.getByRole('button', { name: 'Slides', exact: true }).click();

  await expect(cards).toHaveCount(1);
  await expect(cards.locator('.community-template-card__foot')).toContainText('Slides');
});

test('[P1] Remix finishes before returning to the preserved template page', async ({ page, toolsDev }, testInfo) => {
  const response = await page.request.get(`${toolsDev.daemonUrl}/api/plugins/example-dashboard`);
  expect(response.ok()).toBe(true);
  const plugin = await response.json();
  await page.route('**/api/plugins', (route) => route.fulfill({ json: { plugins: [plugin] } }));
  await gotoCommunity(page);
  // Freeze the old timeout so a slow browser cannot accidentally make the
  // regression pass by spending eight seconds opening the project.
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 60_000));
  let copies = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/api/plugins/example-dashboard/duplicate-project')) copies += 1;
  });
  await page.getByRole('button', { name: 'Remix', exact: true }).click();
  await expect(page).toHaveURL(/\/projects\//);
  await page.goBack();
  await expect(page).toHaveURL(/\/community$/);
  await expect(page.getByTestId('entry-nav-community')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remix', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Loading…', exact: true })).toHaveCount(0);
  expect(copies).toBe(1);
  await testInfo.attach('remix-return-ready', { body: await page.screenshot(), contentType: 'image/png' });
});
