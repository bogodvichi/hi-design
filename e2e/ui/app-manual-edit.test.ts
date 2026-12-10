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

test.describe.configure({ timeout: T.xlong });

test('[P1] a coordinate comment keeps its card layout while the desktop window resizes', async ({ page }) => {
  await page.setViewportSize({ width: 1720, height: 920 });
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Comment on a responsive gallery');
  const fileName = 'gallery-comment.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><head><style>
    body { margin:0; } #pane { height:100vh; overflow:auto; }
    #gallery { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:16px; padding:240px 24px 60px; }
    article { height:196px; background:#e4e9ef; border-radius:8px; }
    @media (max-width:800px) { #gallery { grid-template-columns:repeat(2,minmax(0,1fr)); } }
    </style></head><body><main class="main"><div id="pane"><div id="gallery">
      <article>One</article><article>Two</article><article id="reference-card">Three</article><article>Four</article>
    </div></div></main></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const selector = 'body > main:nth-of-type(1)';
  const saved = await page.request.post(`/api/projects/${projectId}/conversations/${conversationId}/comments`, { data: {
    note: 'Above the cards',
    target: {
      filePath: fileName, elementId: `dom:${selector}`, selector, label: 'main.main',
      htmlHint: '<main class="main">', text: '',
      position: { x: 0, y: 0, width: 1158, height: 901, mx: 430, my: 222 },
    },
  } });
  expect(saved.ok()).toBeTruthy();
  const { comment } = await saved.json();
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  await page.getByTestId('chrome-comment-panel-toggle').click();
  await page.getByTestId('comment-side-item').filter({ hasText: 'Above the cards' }).click();
  const composer = page.getByTestId('comment-popover');
  await expect(composer.getByTestId('comment-popover-existing-note')).toHaveText('Above the cards');
  const frame = artifactPreviewFrame(page);
  const pin = frame.locator(`button[data-comment-id="${comment.id}"]`);
  const layout = () => pin.evaluate(button => {
    const pin = button.getBoundingClientRect();
    const card = document.getElementById('reference-card')!.getBoundingClientRect();
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      offsetX: pin.left + pin.width / 2 - card.left,
      offsetY: pin.top + pin.height / 2 - card.top,
    };
  });
  const original = await layout();
  expect(original.width).toBeGreaterThan(800);
  const canvas = page.getByTestId('comment-preview-canvas');
  await page.setViewportSize({ width: 980, height: 730 });
  await expect.poll(() => canvas.evaluate(node => node.clientWidth)).toBeLessThan(800);
  await expect.poll(async () => {
    const resized = await layout();
    return Math.max(
      Math.abs(resized.width - original.width),
      Math.abs(resized.height - original.height),
      Math.abs(resized.offsetX - original.offsetX),
      Math.abs(resized.offsetY - original.offsetY),
    );
  }).toBeLessThanOrEqual(1);
  await expect(composer).toBeVisible();

  await composer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(() => frame.locator('html').evaluate(() => window.innerWidth)).toBeLessThan(800);
});

test('[P1] a legacy background comment stays within its banner after resizing the window', async ({ page }) => {
  await page.setViewportSize({ width: 1480, height: 880 });
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Responsive background comment');
  const fileName = 'responsive-background-comment.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body style="margin:0">
    <section class="hero" aria-label="Asset library introduction"
      style="margin:50px 30px;height:250px;position:relative;overflow:hidden;background:#252439">
      <div id="reference" aria-hidden="true" style="position:absolute;left:81.793715%;top:38%;width:4px;height:4px"></div>
    </section></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const selector = 'body > section:nth-of-type(1)';
  const saved = await page.request.post(`/api/projects/${projectId}/conversations/${conversationId}/comments`, { data: {
    note: 'Banner background comment',
    target: {
      filePath: fileName, elementId: `dom:${selector}`, selector, label: 'section.hero', text: '',
      htmlHint: '<section class="hero" aria-label="Asset library introduction">',
      position: { x: 276, y: 214, width: 1082, height: 250, mx: 885, my: 95 },
    },
  } });
  expect(saved.ok()).toBeTruthy();
  const { comment } = await saved.json();
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  const frame = artifactPreviewFrame(page);
  await expect(frame.locator('.hero')).toBeVisible();
  await page.getByTestId('chrome-comment-panel-toggle').click();
  const pin = frame.locator(`button[data-comment-id="${comment.id}"]`);
  await expect(pin).toBeVisible();
  await page.getByTestId('comment-side-item').filter({ hasText: 'Banner background comment' }).click();
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Banner background comment');

  await page.setViewportSize({ width: 1010, height: 760 });
  await expect.poll(() => frame.locator('.hero').evaluate(hero => hero.getBoundingClientRect().width)).toBeLessThan(885);
  await expect.poll(() => pin.evaluate(button => {
    const rect = button.getBoundingClientRect();
    const reference = document.getElementById('reference')!.getBoundingClientRect();
    return Math.hypot(rect.left + rect.width / 2 - reference.left, rect.top + rect.height / 2 - reference.top);
  })).toBeLessThan(1);
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Banner background comment');
});

test('[P1] a legacy comment keeps its saved point when its DOM path moves', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Moved HTML comment anchor');
  const fileName = 'moved-comment-anchor.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body>
    <main style="padding:80px 50px"><button data-id="other">Other</button>
      <section style="padding:40px 60px">
        <button data-id="sample-1" aria-label="View Prism">Prism</button>
      </section>
    </main></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const oldSelector = 'body > main:nth-of-type(1) > button:nth-of-type(1)';
  const saved = await page.request.post(`/api/projects/${projectId}/conversations/${conversationId}/comments`, { data: {
    note: 'Original card comment',
    target: {
      filePath: fileName, elementId: `dom:${oldSelector}`, selector: oldSelector,
      label: 'button', text: 'Prism', htmlHint: '<button data-id="sample-1" aria-label="View Prism">',
      position: { x: 25, y: 50, width: 48, height: 21, mx: 12, my: 8 },
    },
  } });
  expect(saved.ok()).toBeTruthy();
  const { comment } = await saved.json();
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  const frame = artifactPreviewFrame(page);
  await expect(frame.getByRole('button', { name: 'View Prism' })).toBeVisible();
  await page.evaluate((id) => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => {
      if ([...document.querySelectorAll('.comment-saved-marker')].some(marker => marker.getAttribute('data-testid') === id)) {
        root.setAttribute('data-test-painted-old-comment', '');
      }
    });
    observer.observe(root, { subtree: true, childList: true });
  }, `comment-saved-marker-dom:${oldSelector}`);
  await page.getByTestId('chrome-comment-panel-toggle').click();
  const pin = frame.locator(`button[data-comment-id="${comment.id}"]`);
  await expect(pin).toBeVisible();
  const coordinate = () => pin.evaluate(node => {
    const pin = node.getBoundingClientRect();
    return { x: pin.x + pin.width / 2 + scrollX, y: pin.y + pin.height / 2 + scrollY };
  });
  const original = { x: 37, y: 58 };
  expect(await coordinate()).toEqual(original);
  await expect(page.locator('html')).not.toHaveAttribute('data-test-painted-old-comment', '');

  await page.getByTestId('comment-side-item').filter({ hasText: 'Original card comment' }).click();
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Original card comment');
  await expect(pin).toHaveAttribute('aria-expanded', 'true');

  const card = frame.getByRole('button', { name: 'View Prism' });
  await card.evaluate(node => {
    node.parentElement!.appendChild(node.cloneNode(true));
  });
  await expect.poll(coordinate).toEqual(original);
  await frame.getByRole('button', { name: 'View Prism' }).last().evaluate(node => node.remove());
  await frame.getByRole('button', { name: 'Other' }).evaluate(node => node.remove());
  await expect(pin).toBeVisible();
  await expect.poll(coordinate).toEqual(original);
  await expect(page.getByTestId('comment-side-item').filter({ hasText: 'Original card comment' })).toBeVisible();
});

test('[P1] a saved HTML point survives target changes and reopens hidden content', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Fixed HTML comment point');
  const fileName = 'fixed-html-point.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body style="margin:0">
    <div role="tablist">
      <button id="first-tab" role="tab" aria-selected="true" aria-controls="first">First</button>
      <button id="second-tab" role="tab" aria-selected="false" aria-controls="second">Second</button>
    </div>
    <section id="first" role="tabpanel" style="height:1000px">
      <div id="original" style="position:absolute;left:130px;top:180px;width:90px;height:32px">Target</div>
    </section>
    <section id="second" role="tabpanel" hidden>Second panel</section>
    <script>
      document.querySelectorAll('[role="tab"]').forEach(tab => tab.onclick = () => {
        document.querySelectorAll('[role="tab"]').forEach(button => {
          button.setAttribute('aria-selected', String(button === tab));
          document.getElementById(button.getAttribute('aria-controls')).hidden = button !== tab;
        });
      });
    </script></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const commentsPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  const frame = artifactPreviewFrame(page);
  const target = frame.locator('#original');
  await page.getByTestId('chrome-comment-panel-toggle').click();
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  await target.click({ position: { x: 15, y: 12 } });
  await page.getByTestId('comment-popover-input').fill('Keep the original point');
  const saved = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === commentsPath);
  await page.getByTestId('comment-popover-save').click();
  const response = await saved;
  expect(response.ok()).toBeTruthy();
  const { comment } = await response.json();
  const point = comment.position.contentPoint;
  expect(point).toMatchObject({ x: 145, y: 192 });
  const pin = frame.locator(`button[data-comment-id="${comment.id}"]`);
  const originalPoint = () => pin.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return { x: Math.round(rect.x + rect.width / 2 + scrollX), y: Math.round(rect.y + rect.height / 2 + scrollY) };
  });
  const row = page.getByTestId('comment-side-item').filter({ hasText: 'Keep the original point' });
  const popover = page.getByTestId('comment-popover');
  const close = () => popover.getByRole('button', { name: 'Close', exact: true }).click();
  const selectTab = (name: string) => frame.getByRole('tab', { name, exact: true }).click();
  await expect.poll(originalPoint).toEqual({ x: point.x, y: point.y });

  await target.evaluate(node => { node.style.setProperty('display', 'none', 'important'); });
  await expect(pin).toBeHidden();
  await row.click();
  await expect(target).toBeVisible();
  await expect(popover.getByTestId('comment-popover-existing-note')).toHaveText('Keep the original point');
  await close();
  await expect(target).toBeHidden();
  await expect(target).toHaveCSS('display', 'none');
  await target.evaluate(node => node.style.removeProperty('display'));

  await selectTab('Second');
  await expect(frame.locator('#second')).toBeVisible();
  await expect(pin).toBeHidden();
  await row.click();
  await expect(frame.getByRole('tab', { name: 'First' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(originalPoint).toEqual({ x: point.x, y: point.y });

  await target.evaluate(node => {
    node.id = 'changed';
    node.textContent = 'Edited target';
    node.style.left = '320px';
    node.style.top = '360px';
  });
  await expect.poll(originalPoint).toEqual({ x: point.x, y: point.y });
  await frame.locator('#changed').evaluate(node => node.remove());
  await expect.poll(originalPoint).toEqual({ x: point.x, y: point.y });
  await expect(popover.getByTestId('comment-popover-existing-note')).toHaveText('Keep the original point');
  await close();
  await selectTab('Second');
  await expect(pin).toBeHidden();
  await row.click();
  await expect(popover.getByTestId('comment-popover-existing-note')).toHaveText('Keep the original point');
  await expect.poll(originalPoint).toEqual({ x: point.x, y: point.y });
  await close();

  await frame.locator('html').evaluate(() => window.scrollTo(0, 70));
  await expect.poll(() => frame.locator('html').evaluate(() => scrollY)).toBe(70);
  await expect.poll(originalPoint).toEqual({ x: point.x, y: point.y });
  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.click();
  const zoom = page.getByRole('textbox', { name: 'Zoom' });
  await zoom.fill('150%');
  await zoom.press('Tab');
  await expect.poll(() => artifactPreview(page).evaluate(node =>
    node.getBoundingClientRect().width / node.clientWidth)).toBeCloseTo(1.5);
  await expect.poll(originalPoint).toEqual({ x: point.x, y: point.y });
});

test('[P1] drawer comments keep the saved point during the slide', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Sliding drawer comment');
  const fileName = 'drawer-comment.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body>
    <style>
      #drawer-slot { position:fixed; top:0; right:40px; }
      #drawer { width:260px; height:250px; overflow:auto; }
      #detail { width:40px; height:40px; background:tan; }
    </style>
    <button aria-controls="drawer" onclick="drawer.hidden = false">Details</button>
    <div id="drawer-slot"><aside id="drawer" role="dialog" aria-modal="true" hidden>
      <button style="position:absolute" onclick="drawer.hidden = true">Close details</button>
      <div style="height:500px;padding:120px 0 0 90px"><div id="detail" data-od-id="drawer-detail"></div></div>
    </aside></div></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const saved = await page.request.post(`/api/projects/${projectId}/conversations/${conversationId}/comments`, { data: {
    note: 'Drawer annotation',
    target: { filePath: fileName, elementId: 'drawer-detail', selector: '[data-od-id="drawer-detail"]',
      text: '', htmlHint: '', label: 'Detail',
      position: { x: 90, y: 120, width: 40, height: 40, mx: 20, my: 20,
        contentPoint: { x: 110, y: 140, containerSelector: '#drawer' },
        interactionSteps: [{ kind: 'dialog', selector: '#drawer' }],
      },
    },
  } });
  expect(saved.ok()).toBeTruthy();
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  await page.getByTestId('chrome-comment-panel-toggle').click();

  const frame = artifactPreviewFrame(page);
  const marker = frame.getByTestId('comment-saved-marker-drawer-detail');
  await expect(marker).toBeHidden();
  await page.getByTestId('comment-side-item').filter({ hasText: 'Drawer annotation' }).click();
  await expect(marker).toBeVisible();
  await expect(page.getByTestId('comment-saved-marker-drawer-detail')).toHaveCount(0);
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Drawer annotation');
  await frame.locator('#drawer').evaluate(node => { node.style.opacity = '0'; });
  await expect(page.getByTestId('comment-popover')).toBeHidden();
  await frame.locator('#drawer').evaluate(node => { node.style.opacity = '1'; });
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Drawer annotation');

  const offsets = await marker.evaluate(node => {
    const drawer = document.getElementById('drawer')!;
    const detail = document.getElementById('detail')!;
    const pin = node.querySelector('button')!;
    const motion = drawer.animate([{ transform: 'translateX(20px)' }, { transform: 'none' }], 220);
    motion.pause();
    const offsets = [0, 55, 110, 165, 220].map(time => {
      motion.currentTime = time;
      const pinRect = pin.getBoundingClientRect();
      const detailRect = detail.getBoundingClientRect();
      return pinRect.x + pinRect.width / 2 - detailRect.x - detailRect.width / 2;
    });
    motion.cancel();
    return offsets;
  });
  expect(offsets).toEqual([0, 0, 0, 0, 0]);
  await frame.getByRole('button', { name: 'Close details' }).click();
  await expect(marker).toBeHidden();
});

test('[P1] comment pins retain HTML content coordinates through scroll, zoom and reload', async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener('message', (event) => {
      if (document.documentElement.hasAttribute('data-test-hold-comment-geometry')
        && ['od:comment-targets', 'od:comment-content-origins', 'od:comment-active-target-update'].includes(event.data?.type)) {
        event.stopImmediatePropagation();
      }
    }, true);
  });
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'HTML comment coordinates');
  const fileName = 'comment-content-coordinates.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body style="margin:0">
    <main style="height:1600px;padding:0 70px">
      <h1 data-od-id="banner" style="position:relative;margin:0;padding-top:140px">Banner
        <span id="banner-mark" style="position:absolute;left:25%;top:148px;width:10px;height:10px;background:tomato"></span>
      </h1>
      <i data-od-id="legacy-anchor" style="position:absolute;left:240px;top:158px;width:8px;height:8px"></i>
      <div data-od-id="legacy-wrapper" style="margin-top:35px">
        <section id="scroller" style="height:160px;overflow:auto;border:2px solid">
          <div style="height:650px;padding-top:85px"><h2 data-od-id="nested" style="margin:0">Nested</h2></div>
        </section>
      </div>
    </main></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const commentsPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  const oldComment = await page.request.post(commentsPath, { data: {
    note: 'An older comment',
    target: { filePath: fileName, elementId: 'legacy-anchor', selector: '[data-od-id="legacy-anchor"]', label: 'Legacy',
      text: '', htmlHint: '', position: { x: 240, y: 158, width: 8, height: 8, mx: 4, my: 4 } },
  } });
  expect(oldComment.ok()).toBeTruthy();
  const { comment: legacy } = await oldComment.json();
  const oldBlankComment = await page.request.post(commentsPath, { data: {
    note: 'An older comment in the scroll wrapper',
    target: { filePath: fileName, elementId: 'legacy-wrapper', selector: '[data-od-id="legacy-wrapper"]', label: 'Wrapper',
      text: '', htmlHint: '', position: { x: 70, y: 210, width: 580, height: 164, mx: 20, my: 105 } },
  } });
  expect(oldBlankComment.ok()).toBeTruthy();
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  const frame = artifactPreviewFrame(page);
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  await toggle.click();
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);

  const pin = (id: string) => frame.getByTestId(`comment-saved-marker-${id}`).getByRole('button');
  const paintedScale = () => artifactPreview(page).evaluate(node =>
    node.getBoundingClientRect().width / node.clientWidth);
  const center = async (element: Locator) => {
    const [point, frameBox, scale] = await Promise.all([
      element.evaluate(node => {
        const pin = node.querySelector('span.pin') ?? node;
        const { x, y, width, height } = pin.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      }),
      artifactPreview(page).boundingBox(),
      paintedScale(),
    ]);
    if (!frameBox) throw new Error('Preview iframe is missing');
    return { x: frameBox.x + point.x * scale, y: frameBox.y + point.y * scale };
  };
  const withinFrame = async (element: Locator) => {
    const { x, y } = await center(element);
    const frameBox = await artifactPreview(page).boundingBox();
    if (!frameBox) throw new Error('Preview iframe is missing');
    return { x: Math.round(x - frameBox.x), y: Math.round(y - frameBox.y) };
  };
  const reference = frame.locator('#banner-mark');
  const bannerPointError = async () => {
    const [marker, spot, scale] = await Promise.all([
      withinFrame(pin('banner')),
      reference.evaluate(node => {
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      }),
      paintedScale(),
    ]);
    return Math.max(Math.abs(marker.x - spot.x * scale), Math.abs(marker.y - spot.y * scale));
  };
  async function save(note: string) {
    await page.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === commentsPath);
    await page.getByTestId('comment-popover-save').click();
    const response = await saved;
    expect(response.ok()).toBeTruthy();
    return (await response.json()).comment;
  }

  await frame.locator('html').evaluate(() => window.scrollTo(0, 45));
  await reference.click();
  const draft = frame.getByTestId('comment-active-pin');
  const initial = await withinFrame(draft);
  const documentPoint = { x: initial.x, y: initial.y + 45 };
  const saved = await save('Banner annotation');
  expect(saved.position.contentPoint).toEqual({
    ...documentPoint, documentPoint,
    viewportWidth: await frame.locator('html').evaluate(() => innerWidth),
    viewportHeight: await frame.locator('html').evaluate(() => innerHeight),
  });
  await expect.poll(() => withinFrame(pin('banner'))).toEqual(initial);
  const paintedPinWidth = async () =>
    (await pin('banner').evaluate(node => node.getBoundingClientRect().width)) * await paintedScale();
  const originalPinWidth = await paintedPinWidth();

  const nested = frame.locator('#scroller');
  await nested.evaluate(node => { node.scrollTop = 25; });
  const legacyWrapperPin = pin('legacy-wrapper');
  const legacyWrapperBefore = await withinFrame(legacyWrapperPin);
  await frame.getByRole('heading', { name: 'Nested' }).click({ position: { x: 65, y: 12 } });
  const nestedBefore = await withinFrame(draft);
  await nested.evaluate(node => { node.scrollTop = 55; });
  await expect.poll(() => withinFrame(draft)).toEqual({ ...nestedBefore, y: nestedBefore.y - 30 });
  await expect.poll(() => withinFrame(legacyWrapperPin)).toEqual({ ...legacyWrapperBefore, y: legacyWrapperBefore.y - 30 });
  const savedNested = await save('Nested annotation');
  expect(savedNested.position.contentPoint).toMatchObject({ containerSelector: '#scroller', x: 65 });
  await expect.poll(() => withinFrame(pin('nested'))).toEqual({ ...nestedBefore, y: nestedBefore.y - 30 });

  const markerIds = [legacy.id, saved.id, savedNested.id] as string[];
  for (const id of markerIds) await expect(frame.locator(`button[data-comment-id="${id}"]`)).toBeVisible();
  await page.evaluate(() => document.documentElement.setAttribute('data-test-hold-comment-geometry', ''));
  const deltas = await frame.locator('html').evaluate(async (html, ids) => {
    const layer = html.querySelector('[data-od-comment-pin-layer]')!.shadowRoot!;
    const pins = ids.map(id => layer.querySelector(`button[data-comment-id="${CSS.escape(id)}"]`)!);
    const before = pins.map(button => button.getBoundingClientRect().y);
    window.scrollTo(0, 90);
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return pins.map((button, index) => Math.round(before[index]! - button.getBoundingClientRect().y));
  }, markerIds);
  expect(deltas).toEqual([45, 45, 45]);
  await page.evaluate(() => document.documentElement.removeAttribute('data-test-hold-comment-geometry'));
  await expect.poll(() => withinFrame(pin('banner'))).toEqual({ x: documentPoint.x, y: documentPoint.y - 90 });
  const frameSize = () => frame.locator('html').evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const originalFrameSize = await frameSize();
  await frame.getByRole('heading', { name: 'Banner' }).evaluate(node => { node.style.paddingTop = '180px'; });
  await expect(frame.getByRole('heading', { name: 'Banner' })).toHaveCSS('padding-top', '180px');
  await expect.poll(() => withinFrame(pin('banner'))).toEqual({ x: documentPoint.x, y: documentPoint.y - 90 });

  const more = page.getByRole('button', { name: 'More', exact: true });
  await more.click();
  const zoom = page.getByRole('textbox', { name: 'Zoom' });
  await zoom.fill('150%');
  await zoom.press('Tab');
  await expect.poll(paintedScale).toBeCloseTo(1.5);
  await more.click();
  expect(await frameSize()).toEqual(originalFrameSize);
  await expect.poll(() => withinFrame(pin('banner'))).toEqual({
    x: Math.round(documentPoint.x * 1.5), y: Math.round((documentPoint.y - 90) * 1.5),
  });
  // Pointer coordinates and the marker's painted position are rounded separately.
  await expect.poll(bannerPointError).toBeLessThanOrEqual(2);
  expect(await paintedPinWidth()).toBeCloseTo(originalPinWidth);

  const previousCenter = await center(pin('banner'));
  const clip = page.getByTestId('comment-preview-canvas').locator('.comment-frame-clip');
  await clip.evaluate(node => node.scrollTo({ left: 60, top: 25 }));
  await expect.poll(async () => {
    const current = await center(pin('banner'));
    return { x: Math.round(previousCenter.x - current.x), y: Math.round(previousCenter.y - current.y) };
  }).toEqual({ x: 60, y: 25 });
  await expect.poll(bannerPointError).toBeLessThanOrEqual(2);

  await clip.evaluate(node => node.scrollTo({ left: 60, top: 180 }));
  await page.getByTestId('comment-side-item').filter({ hasText: 'Banner annotation' }).click();
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Banner annotation');
  await expect.poll(bannerPointError).toBeLessThanOrEqual(2);

  await page.reload();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  const scroll = await frame.locator('html').evaluate(() => window.scrollY);
  const scale = await paintedScale();
  await expect.poll(() => withinFrame(pin('banner'))).toEqual({
    x: Math.round(documentPoint.x * scale), y: Math.round((documentPoint.y - scroll) * scale),
  });

  // If the scrolling container disappears too, use the original document coordinate.
  const nestedDocumentPoint = savedNested.position.contentPoint.documentPoint;
  expect(nestedDocumentPoint).toEqual({
    x: nestedBefore.x, y: nestedBefore.y + 45,
  });
  await nested.evaluate(node => node.remove());
  await expect.poll(() => withinFrame(pin('nested'))).toEqual({
    x: Math.round(nestedDocumentPoint.x * scale), y: Math.round((nestedDocumentPoint.y - scroll) * scale),
  });
  await frame.locator('[data-od-id="legacy-anchor"]').evaluate(node => node.remove());
  await expect.poll(() => withinFrame(pin('legacy-anchor'))).toEqual({
    x: Math.round(244 * scale), y: Math.round((162 - scroll) * scale),
  });
  await page.getByTestId('comment-side-item').filter({ hasText: 'Nested annotation' }).click();
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText('Nested annotation');
});

test('[P1] free comment pins track the HTML body when it scrolls independently', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Free comment coordinates');
  const fileName = 'free-comment-coordinates.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html style="height:100%;overflow:hidden">
    <body style="height:100%;overflow:auto;margin:0">
      <div id="blank" style="height:1400px;background:linear-gradient(#abc,#fff)"></div>
    </body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const commentsPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  const older = await page.request.post(commentsPath, { data: {
    note: 'An earlier blank comment',
    target: {
      filePath: fileName, elementId: 'path-0', selector: '[data-od-id="path-0"]', label: 'Blank', text: '', htmlHint: '',
      position: { x: 0, y: -40, width: 600, height: 1400, mx: 70, my: 220, contentPoint: { x: 70, y: 180 } },
    },
  } });
  expect(older.ok()).toBeTruthy();
  const { comment: legacy } = await older.json();
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  await toggle.click();
  const frame = artifactPreviewFrame(page);
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  const body = frame.locator('body');
  await body.evaluate(node => { node.scrollTop = 40; });
  const iframe = await artifactPreview(page).boundingBox();
  if (!iframe) throw new Error('Preview iframe is missing');
  await page.mouse.click(iframe.x + 130, iframe.y + 180);
  const input = page.getByTestId('comment-popover-input');
  await input.fill('A comment in empty space');
  const request = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === commentsPath);
  await page.getByTestId('comment-popover-save').click();
  const response = await request;
  expect(response.ok()).toBeTruthy();
  const { comment } = await response.json();
  expect(comment.elementId).toMatch(/^pin-/);
  expect(comment.position.contentPoint).toMatchObject({ x: 130, y: 220, containerSelector: 'body' });

  const marker = frame.getByTestId(`comment-saved-marker-${comment.elementId}`).getByRole('button');
  await expect(marker).toBeVisible();
  await expect(frame.getByTestId('comment-saved-marker-path-0').getByRole('button')).toBeVisible();
  const move = await marker.evaluate(async (pin, legacyId: string) => {
    const blank = document.getElementById('blank')!;
    const legacyPin = (pin.getRootNode() as ShadowRoot).querySelector(`button[data-comment-id="${CSS.escape(legacyId)}"]`)!;
    const offsets = () => [pin, legacyPin].map(button => {
      const { y, height } = button.getBoundingClientRect();
      return y + height / 2 - blank.getBoundingClientRect().y;
    });
    const before = offsets();
    document.body.scrollTop = 95;
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    return { before, after: offsets(), bodyScroll: document.body.scrollTop, windowScroll: window.scrollY };
  }, legacy.id);
  expect(move).toEqual({ before: [220, 220], after: [220, 220], bodyScroll: 95, windowScroll: 0 });

  const originalWidth = await body.evaluate(node => node.clientWidth);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: viewport.width - 220, height: viewport.height });
  await expect.poll(() => body.evaluate(node => node.clientWidth)).not.toBe(originalWidth);
  await expect.poll(() => marker.evaluate(pin => {
    const { x, y, width, height } = pin.getBoundingClientRect();
    const blank = document.getElementById('blank')!.getBoundingClientRect();
    return { x: x + width / 2 - blank.x, y: y + height / 2 - blank.y };
  })).toEqual({ x: 130, y: 220 });

  await page.reload();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect.poll(() => marker.evaluate(pin => {
    const { y, height } = pin.getBoundingClientRect();
    return y + height / 2 - document.getElementById('blank')!.getBoundingClientRect().y;
  })).toBe(220);
});

function artifactPreview(page: Page) {
  return page.locator(ACTIVE_ARTIFACT_PREVIEW_SELECTOR).first();
}

function artifactPreviewFrame(page: Page) {
  return page.frameLocator(ACTIVE_ARTIFACT_PREVIEW_SELECTOR);
}

test('[P1] page edit pilot selects disabled controls, previews interaction and saves scoped edits', async ({ page }, testInfo) => {
  let assetLoads = 0;
  await page.route('**/pilot/refresh-gate.svg', async route => {
    assetLoads++;
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>' });
  });
  const projectId = await createEmptyProject(page, 'Page edit pilot');
  const fileName = 'pilot/index.html';
  const componentVariables = Array.from({ length: 250 }, (_, i) => `.component-${i} { --component-${i}: #fff; }`).join('\n');
  const sharedVariables = Array.from({ length: 45 }, (_, i) => `--global-${i}: ${i}px;`).join(' ');
  await seedProjectFile(page, projectId, 'pilot/page.css',
    `:root { --layout-surface: #ffffff; } :root { ${sharedVariables} } .actions { display:flex; gap:12px; background:var(--layout-surface) } button { min-height:36px } ${componentVariables}`);
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html>
<html><head><link rel="stylesheet" href="page.css"><style>
:root { color-scheme: lightBlue; --brand-primary: #3456de; --brand-text: var(--brand-primary); }
html.dark { --brand-primary: #abcdef; }
.actions { color: var(--brand-text) }
h1 { font-size: clamp(30px, 4.6vw, 52px); }
</style></head><body><main>
  <h1>Prototype preview</h1>
  <div class="actions"><button type="button" id="disabled" disabled><span>Disabled action</span></button>
    <button type="button" id="enabled" onclick="document.querySelector('details').open = true">Show details</button></div>
  <details><summary>Details</summary><p>Editable detail</p></details>
  <section aria-label="Layer branch"><div><div><div><p>Deep layer</p></div></div></div></section>
  <p style="color:var(--brand-text)">Token example</p>
  <section data-od-page-id="overview" data-od-page-active>
    <button type="button" onclick="window.odShowPage('detail')">Open prototype detail</button>
  </section>
  <section data-od-page-id="detail" hidden><p>Prototype detail</p></section>
  <button type="button" onclick="document.querySelector('dialog').showModal()">Open overlay</button>
  <dialog><p>Overlay copy</p><button type="button" onclick="this.closest('dialog').close()">Close overlay</button></dialog>
  <canvas id="trend-chart" width="80" height="24" aria-label="Attendance trend"></canvas>
  <p id="late-content" hidden>Loading example</p>
  <img src="refresh-gate.svg" alt="" hidden>
  <script>
    window.odShowPage = function (id) {
      const target = Array.from(document.querySelectorAll('[data-od-page-id]')).find(page => page.dataset.odPageId === id);
      if (!target) return false;
      for (const page of document.querySelectorAll('[data-od-page-id]')) {
        page.hidden = page !== target;
        page.toggleAttribute('data-od-page-active', page === target);
      }
      document.dispatchEvent(new Event('od:preview-page-change'));
      return true;
    };
    const chart = document.querySelector('#trend-chart');
    const paint = color => {
      const ctx = chart.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, chart.width, chart.height);
    };
    paint('#3456de');
    window.addEventListener('pilot-example-repaint', () => paint('#e7492a'));
    let pulse;
    window.addEventListener('pilot-example-data-ready', () => {
      const content = document.querySelector('#late-content');
      content.textContent = 'Loaded automatically';
      content.hidden = false;
      let tick = 0;
      pulse = setInterval(() => document.documentElement.dataset.pilotPulse = String(++tick), 30);
    });
    window.addEventListener('pilot-example-data-settled', () => clearInterval(pulse));
    document.documentElement.dataset.pilotExampleReady = 'true';
  </script>
</main></body></html>`);
  await page.goto(`/projects/${projectId}/files/${fileName}`);
  await expect(artifactPreviewFrame(page).getByRole('heading', { name: 'Prototype preview' })).toBeVisible();
  const initialWidth = await artifactPreviewFrame(page).locator('body').evaluate(() => innerWidth);
  const entry = page.getByTestId('page-pilot-mode-toggle');
  await expect(entry.locator('xpath=following-sibling::*[1]')).toHaveAttribute('data-testid', 'manual-edit-mode-toggle');
  await entry.click();
  const editor = page.getByTestId('page-edit-pilot');
  await expect(editor).toBeVisible();
  await expect(editor.locator('iframe')).toHaveCount(1);
  const runtime = editor.frameLocator('[data-testid="page-pilot-runtime-frame"]');
  await expect(runtime.locator('.actions')).toHaveCSS('display', 'flex');
  const chartPixel = () => runtime.locator('#trend-chart').evaluate(node => {
    const canvas = node as HTMLCanvasElement;
    return Array.from(canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data);
  });
  await expect.poll(chartPixel).toEqual([52, 86, 222, 255]);
  await runtime.locator('html').evaluate(node => node.setAttribute('data-paint-check', 'existing-document'));
  await runtime.locator('body').evaluate(() => window.dispatchEvent(new Event('pilot-example-repaint')));
  await expect.poll(chartPixel).toEqual([231, 73, 42, 255]);
  await expect(runtime.locator('html')).toHaveAttribute('data-paint-check', 'existing-document');
  const inspector = editor.getByRole('complementary', { name: 'Parameters' });
  await expect(inspector).toHaveAttribute('aria-busy', 'false');
  const header = editor.locator('header');
  const views = header.getByRole('tablist', { name: 'Canvas view' });
  const fillView = views.getByRole('tab', { name: 'Fill available space' });
  const widthView = views.getByRole('tab', { name: 'Fixed width' });
  const ratioView = views.getByRole('tab', { name: 'Fixed aspect ratio' });
  await expect(fillView).toHaveAttribute('aria-selected', 'true');
  await expect(ratioView).toHaveText('');
  const size = editor.getByRole('combobox', { name: 'Canvas size' });
  const zoom = header.getByRole('group', { name: 'Zoom', exact: true }).getByRole('button', { name: /^[\d.]+%$/ });
  async function chooseZoom(label: string) {
    await zoom.click();
    await page.getByRole('menu', { name: 'Zoom', exact: true }).getByRole('menuitem', { name: label, exact: true }).click();
  }
  const frame = runtime.locator('body');
  const viewportWidth = () => frame.evaluate(() => innerWidth);
  const viewportHeight = () => frame.evaluate(() => innerHeight);
  const iframe = editor.getByTestId('page-pilot-runtime-frame');
  const canvasHorizontalOverflow = () => iframe.evaluate(element => {
    const canvas = element.closest('[data-canvas-view]')!;
    return canvas.scrollWidth - canvas.clientWidth;
  });
  async function expectNoOuterHorizontalOverflow() {
    await expect.poll(() => editor.evaluate(element => [element, element.parentElement!].some(container => {
      const overflow = getComputedStyle(container).overflowX;
      return overflow === 'scroll' || (overflow === 'auto' && container.scrollWidth > container.clientWidth);
    }))).toBe(false);
  }
  async function centered() {
    await expect.poll(() => iframe.evaluate(element => {
      const canvas = element.closest('[data-canvas-view]')!.getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      return Math.max(Math.abs((rect.left - canvas.left) - (canvas.right - rect.right)),
        Math.abs((rect.top - canvas.top) - (canvas.bottom - rect.bottom)));
    })).toBeLessThanOrEqual(2);
  }
  await expect(zoom).toHaveText('100%');
  await expect(size).toHaveCount(0);
  await expect.poll(canvasHorizontalOverflow).toBe(0);
  await expectNoOuterHorizontalOverflow();
  for (const percent of [50, 150]) {
    await chooseZoom(`${percent}%`);
    await expect.poll(() => iframe.evaluate((element, scale) => {
      const canvas = element.closest('[data-canvas-view]')!;
      const region = canvas.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      return Math.max(Math.abs(box.width - region.width), Math.abs(box.height - region.height),
        Math.abs((element as HTMLIFrameElement).offsetWidth * scale - region.width),
        canvas.scrollWidth - canvas.clientWidth, canvas.scrollHeight - canvas.clientHeight);
    }, percent / 100)).toBeLessThanOrEqual(1);
  }
  const pageBack = header.getByRole('button', { name: 'Go back in prototype' });
  const pageForward = header.getByRole('button', { name: 'Go forward in prototype' });
  await expect(pageBack).toBeDisabled();
  await expect(pageForward).toBeDisabled();
  await expect(pageBack).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.keyboard.down('Control');
  try {
    await runtime.getByRole('button', { name: 'Open prototype detail' }).click();
  } finally {
    await page.keyboard.up('Control');
  }
  await expect(runtime.getByText('Prototype detail', { exact: true })).toBeVisible();
  await pageBack.click();
  await expect(runtime.getByRole('button', { name: 'Open prototype detail' })).toBeVisible();
  await pageForward.click();
  await expect(runtime.getByText('Prototype detail', { exact: true })).toBeVisible();
  await pageBack.click();
  await expect(runtime.getByRole('button', { name: 'Open prototype detail' })).toBeVisible();
  await expect(runtime.locator('html')).toHaveAttribute('data-paint-check', 'existing-document');
  await ratioView.click();
  await expect(ratioView).toHaveAttribute('aria-selected', 'true');
  await expect(size).toHaveValue('original');
  await expect.poll(viewportWidth).toBe(initialWidth);
  await size.selectOption('1920x1080');
  await expect.poll(viewportWidth).toBe(1920);
  await expect.poll(viewportHeight).toBe(1080);
  await expect.poll(async () => parseFloat(await zoom.innerText())).toBeLessThan(100);
  await expect.poll(canvasHorizontalOverflow).toBe(0);
  await chooseZoom('100%');
  await expect(zoom).toHaveText('100%');
  await expect.poll(viewportWidth).toBe(1920);
  await expect.poll(canvasHorizontalOverflow).toBeGreaterThan(0);
  await expectNoOuterHorizontalOverflow();
  await chooseZoom('Fit canvas');
  await expect.poll(async () => parseFloat(await zoom.innerText())).toBeLessThan(100);
  await size.selectOption('390x844');
  await chooseZoom('25%');
  await expect.poll(viewportHeight).toBe(844);
  await centered();
  await widthView.click();
  await size.selectOption('390');
  await expect.poll(viewportWidth).toBe(390);
  await chooseZoom('25%');
  const canvasHeight = await iframe.evaluate(element => element.closest('[data-canvas-view]')!.clientHeight);
  await expect.poll(async () => Math.abs((await viewportHeight()) * 0.25 - canvasHeight)).toBeLessThanOrEqual(1);
  await centered();
  await chooseZoom('100%');
  await expect.poll(canvasHorizontalOverflow).toBeGreaterThan(0);
  await expect.poll(() => iframe.evaluate(element => Math.abs(
    element.getBoundingClientRect().height - element.closest('[data-canvas-view]')!.clientHeight,
  ))).toBeLessThanOrEqual(1);
  await fillView.click();
  await expect(size).toHaveCount(0);
  await expect(zoom).toHaveText('100%');
  await expect.poll(viewportWidth).toBe(await iframe.evaluate(element => (element.closest('[data-canvas-view]') as HTMLElement).offsetWidth));
  await ratioView.click();
  await expect(size).toHaveValue('390x844');
  await size.selectOption('custom');
  const width = editor.getByRole('spinbutton', { name: 'Canvas width (px)' });
  await width.fill('960');
  await width.press('Enter');
  await expect(size).toHaveValue('custom');
  await expect.poll(viewportWidth).toBe(960);
  await size.selectOption('original');
  await expect.poll(viewportWidth).toBe(initialWidth);
  const wideViewport = page.viewportSize()!;
  await page.setViewportSize({ ...wideViewport, width: wideViewport.width - 150 });
  await expect(views).toBeVisible();
  await expectNoOuterHorizontalOverflow();
  await page.setViewportSize(wideViewport);

  const lateContent = runtime.locator('#late-content');
  await expect(lateContent).toBeHidden();
  await expect(runtime.locator('html')).toHaveAttribute('data-pilot-example-ready', 'true');
  await runtime.locator('body').evaluate(() => window.dispatchEvent(new Event('pilot-example-data-ready')));
  try {
    await expect(lateContent).toHaveText('Loaded automatically');
    await expect(lateContent).toBeVisible();
  } finally {
    await runtime.locator('body').evaluate(() => window.dispatchEvent(new Event('pilot-example-data-settled')));
  }
  await expect(inspector).toHaveAttribute('aria-busy', 'false');

  const layersPanel = editor.getByRole('complementary', { name: 'Layers', exact: true });
  const layerSearch = layersPanel.getByRole('searchbox', { name: 'Search elements' });
  await expect(layersPanel.getByRole('treeitem', { name: 'Deep layer' })).toHaveCount(0);
  await layerSearch.fill('Deep layer');
  await expect(layersPanel.getByRole('treeitem', { name: 'Deep layer' })).toBeVisible();
  await layerSearch.clear();
  const resizeLayers = editor.getByRole('separator', { name: 'Resize layers panel' });
  const resizeInspector = editor.getByRole('separator', { name: 'Resize properties panel' });
  async function drag(handle: Locator, offset: number) {
    const bounds = (await handle.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + offset, y);
    await page.mouse.up();
  }
  await expect(layersPanel).toHaveCSS('width', '280px');
  await expect(inspector).toHaveCSS('width', '280px');
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ ...viewport, width: viewport.width + 240 });
  await expect(layersPanel).toHaveCSS('width', '280px');
  await expect(inspector).toHaveCSS('width', '280px');
  await drag(resizeLayers, 220);
  await expect(layersPanel).toHaveCSS('width', '400px');
  await drag(resizeInspector, -220);
  await expect(inspector).toHaveCSS('width', '400px');
  await page.setViewportSize({ ...viewport, width: viewport.width + 300 });
  await expect(layersPanel).toHaveCSS('width', '400px');
  await expect(inspector).toHaveCSS('width', '400px');
  await drag(resizeLayers, -220);
  await expect(layersPanel).toHaveCSS('width', '200px');
  await drag(resizeInspector, 180);
  await expect(inspector).toHaveCSS('width', '280px');
  await page.setViewportSize(viewport);
  await expect(layersPanel).toHaveCSS('width', '200px');
  await expect(inspector).toHaveCSS('width', '280px');

  await runtime.getByRole('heading', { name: 'Prototype preview' }).click();
  await expect(inspector.getByRole('textbox', { name: 'Font size', exact: true })).toHaveValue('clamp(30px, 4.6vw, 52px)');
  await expect(inspector.getByText(/^Computed value .+px$/)).toBeVisible();
  const copy = inspector.getByRole('textbox', { name: 'Text', exact: true });
  function visibleLines() {
    return copy.evaluate(element => {
      const css = getComputedStyle(element);
      return Math.round((element.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)) / parseFloat(css.lineHeight));
    });
  }
  await expect.poll(visibleLines).toBe(1);
  await copy.fill('First\nSecond\nThird');
  await expect.poll(visibleLines).toBe(3);
  await copy.fill('First\nSecond\nThird\nFourth\nFifth\nSixth');
  await expect.poll(visibleLines).toBe(5);
  expect(await copy.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await copy.fill('Prototype preview');
  await expect.poll(visibleLines).toBe(1);

  await runtime.locator('#enabled').click();
  await expect(runtime.getByText('Editable detail')).toBeHidden();
  const disabled = runtime.locator('#disabled span');
  await expect(disabled).toBeVisible();
  const rect = (await disabled.boundingBox())!;
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await expect(inspector.getByRole('heading')).toHaveText('Disabled action');
  await page.screenshot({ path: testInfo.outputPath('page-edit-pilot-inspector.png') });

  await page.keyboard.down('Control');
  await expect(runtime.locator('#disabled')).toBeDisabled();
  await runtime.locator('#enabled').click();
  await page.keyboard.up('Control');
  await expect(runtime.getByText('Editable detail')).toBeVisible();

  const overlayCopy = runtime.getByText('Overlay copy', { exact: true });
  await expect(overlayCopy).toBeHidden();
  await page.keyboard.down('Control');
  await runtime.getByRole('button', { name: 'Open overlay' }).click();
  await page.keyboard.up('Control');
  await overlayCopy.click();
  await expect(inspector.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('Overlay copy');
  await expect(layersPanel.getByRole('treeitem', { name: 'Overlay copy' })).toBeVisible();
  await page.keyboard.down('Control');
  await runtime.getByRole('button', { name: 'Close overlay' }).click();
  await page.keyboard.up('Control');
  await expect(layersPanel.getByRole('treeitem', { name: 'Overlay copy' })).toHaveCount(0);
  await runtime.getByText('Token example', { exact: true }).click();
  await inspector.getByRole('button', { name: 'Go to variable --brand-text' }).click();
  await expect(editor.getByRole('searchbox', { name: 'Search variables' })).toHaveValue('--brand-text');
  await inspector.getByRole('button', { name: 'Go to variable --brand-primary' }).click();
  await expect(editor.getByRole('searchbox', { name: 'Search variables' })).toHaveValue('--brand-primary');
  await inspector.getByRole('button', { name: 'Back to properties' }).click();
  await expect(inspector.getByRole('heading')).toHaveText('Token example');
  await disabled.scrollIntoViewIfNeeded();
  const disabledBounds = (await disabled.boundingBox())!;
  await page.mouse.click(disabledBounds.x + disabledBounds.width / 2, disabledBounds.y + disabledBounds.height / 2);
  await expect(inspector.getByRole('heading')).toHaveText('Disabled action');

  const moveEarlier = inspector.getByRole('button', { name: 'Move earlier' });
  const moveLater = inspector.getByRole('button', { name: 'Move later' });
  const firstAction = runtime.locator('.actions > button').first();
  const loadsBeforeEdit = assetLoads;
  await moveLater.click();
  await expect(firstAction).toHaveAttribute('id', 'enabled');
  await editor.getByRole('searchbox', { name: 'Search elements' }).fill('Disabled');
  await expect(inspector.getByRole('heading')).toHaveText('Disabled action');
  await expect(moveEarlier).toBeEnabled();
  await moveEarlier.click();
  await expect(firstAction).toHaveAttribute('id', 'disabled');
  await expect(moveLater).toBeEnabled();
  await moveLater.click();
  await expect(firstAction).toHaveAttribute('id', 'enabled');
  await expect(moveEarlier).toBeEnabled();
  await expect(inspector.getByRole('heading')).toHaveText('Disabled action');
  await editor.getByRole('button', { name: 'Variables', exact: true }).click();
  const variableSearch = editor.getByRole('searchbox', { name: 'Search variables' });
  const variableTheme = editor.getByRole('combobox', { name: 'Theme', exact: true });
  await expect(variableTheme).toHaveValue('blue-light');
  await expect(variableTheme.locator('option')).toHaveText(['Blue Light', 'Blue Dark', 'Shared variables']);
  await expect(editor.getByRole('textbox', { name: '--brand-primary', exact: true })).toHaveValue('#3456de');
  await variableTheme.selectOption('base');
  await expect(editor.getByRole('button', { name: /Show more variables/ })).toBeVisible();
  await variableSearch.fill('component-42');
  await expect(editor.getByRole('textbox', { name: '--component-42', exact: true })).toHaveCount(0);
  await expect(editor.getByRole('button', { name: /Show more variables/ })).toHaveCount(0);
  await variableSearch.fill('layout-surface');
  const surface = editor.getByRole('textbox', { name: '--layout-surface', exact: true });
  await surface.fill('#f1f2f3');
  await surface.press('Enter');
  await expect(runtime.locator('.actions')).toHaveCSS('background-color', 'rgb(241, 242, 243)');
  await variableSearch.clear();
  await variableTheme.selectOption('blue-dark');
  const theme = editor.getByRole('textbox', { name: '--brand-primary', exact: true });
  await expect(theme).toHaveValue('#abcdef');
  await theme.fill('#123456');
  await theme.press('Enter');
  await expect(runtime.locator('html')).toHaveAttribute('data-paint-check', 'existing-document');
  await expect(runtime.getByText('Editable detail')).toBeVisible();
  expect(assetLoads).toBe(loadsBeforeEdit);
  await expectFileSource(page, projectId, fileName, ['html.dark { --brand-primary: #abcdef; }']);
  await expectFileSource(page, projectId, 'pilot/page.css', [':root { --layout-surface: #ffffff; }']);
  const save = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${projectId}/files`
    && response.request().postDataJSON()?.name === fileName);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await save).ok()).toBe(true);
  await expectFileSource(page, projectId, fileName, [
    ':root { color-scheme: lightBlue; --brand-primary: #3456de; --brand-text: var(--brand-primary); }',
    'html.dark { --brand-primary: #123456;', 'href="page.css"', 'id="disabled" disabled',
  ]);
  await expectFileSourceExcludes(page, projectId, fileName, ['data-od-page-pilot', 'data-od-page-pilot-bitmap']);
  await expectFileSource(page, projectId, 'pilot/page.css', [':root { --layout-surface: #f1f2f3; }']);
  await entry.click();
  await expect(artifactPreviewFrame(page).locator('.actions > button').first()).toHaveAttribute('id', 'enabled');
  await page.getByTestId('manual-edit-mode-toggle').click();
  await expect(page.locator('.manual-edit-right')).toBeVisible();
});

test('[P1] page edit pilot preserves Vue state and writes template drafts on save', async ({ page }, testInfo) => {
  const projectId = await createEmptyProject(page, 'Vue page edit pilot');
  const entryFile = 'vue-visit/index.html';
  const componentFile = 'vue-visit/src/VisitDetails.vue';
  const fixtureRoot = new URL('../../experiments/page-edit-lab/examples/vue-visit/', import.meta.url);
  const fixtureFiles = ['index.html', 'src/main.ts', 'src/App.vue', 'src/VisitDetails.vue', 'src/styles/base.css'];
  for (const name of fixtureFiles) {
    const content = await readFile(new URL(name, fixtureRoot), 'utf8');
    if (name === 'index.html') await seedHtmlArtifact(page, projectId, entryFile, content);
    else await seedProjectFile(page, projectId, 'vue-visit/' + name, content);
  }
  await page.goto(`/projects/${projectId}/files/${entryFile}`);
  const opening = performance.now();
  await page.getByTestId('page-pilot-mode-toggle').click();
  const editor = page.getByTestId('page-edit-pilot');
  const iframe = editor.getByTestId('page-pilot-runtime-frame');
  const runtime = iframe.contentFrame();
  const heading = runtime.getByRole('heading', { name: '预约入园' });
  await expect(heading).toBeVisible();
  const inspector = editor.getByRole('complementary', { name: 'Parameters' });
  await expect(inspector.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('预约入园');
  const openingMs = performance.now() - opening;
  const initialPage = await heading.evaluate(() => performance.timeOrigin);
  const openButton = runtime.getByRole('button', { name: '查看预约' });
  await openButton.click();
  await expect(runtime.getByRole('heading', { name: '预约详情' })).toHaveCount(0);
  await page.keyboard.down('Control');
  await expect(editor.locator('[data-canvas-view]')).toHaveAttribute('data-interacting', 'true');
  await openButton.click();
  await runtime.getByRole('combobox').selectOption('周二');
  await page.keyboard.up('Control');
  await expect(editor.locator('[data-canvas-view]')).toHaveAttribute('data-interacting', 'false');
  await runtime.getByRole('combobox').press('ArrowDown');
  await expect(runtime.getByRole('combobox')).toHaveValue('周二');
  const detail = runtime.getByRole('heading', { level: 2 });
  await expect(detail).toHaveText('预约详情');
  await detail.click();
  const copy = inspector.getByRole('textbox', { name: 'Text', exact: true });
  await expect(copy).toHaveValue('预约详情');
  const editMs: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const start = performance.now();
    const value = `预约详情 ${i}`;
    await copy.fill(value);
    await copy.evaluate(element => element.blur());
    await expect(detail).toHaveText(value);
    editMs.push(performance.now() - start);
  }
  await expect(runtime.getByText('已选择：周二')).toBeVisible();
  expect(await detail.evaluate(() => performance.timeOrigin)).toBe(initialPage);
  await expect(editor.locator('iframe')).toHaveCount(1);
  await expectFileSource(page, projectId, componentFile, ['<h2>预约详情</h2>']);
  const save = page.waitForResponse(response => response.request().method() === 'POST'
    && new URL(response.url()).pathname === `/api/projects/${projectId}/files`
    && response.request().postDataJSON()?.name === componentFile);
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await save).ok()).toBe(true);
  await expect(editor.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await expectFileSource(page, projectId, componentFile, ['<h2>预约详情 5</h2>']);
  await expectFileSourceExcludes(page, projectId, componentFile, ['data-od-page-pilot']);
  expect(await detail.evaluate(() => performance.timeOrigin)).toBe(initialPage);
  await testInfo.attach('vue-live-edit-timing', {
    body: JSON.stringify({ openingMs, editMs, runtimeRestarts: 0 }, null, 2), contentType: 'application/json',
  });
});


test.beforeEach(async ({ page }) => {
  await applyStandardMocks(page);
  await page.route('**/api/auth/valid', (route) => route.fulfill({
    json: { ok: true, username: 'manual-edit-test' },
  }));
});

test('[P1] artifact comments and original editing select an opaque srcdoc content frame', async ({ page }) => {
  const taskId = await createEmptyProject(page, 'Nested artifact editing');
  const file = 'nested-artifact.html';
  await seedHtmlArtifact(page, taskId, file, `<!doctype html><html><head><title>Attendance</title></head><body>
    <h1>Navigation</h1><script>
      const frame = document.createElement('iframe');
      frame.id = 'attendance_workbench';
      frame.srcdoc = '<main><h1>Attendance content</h1></main>';
      document.body.append(frame);
    </script></body></html>`);
  await page.goto(`/projects/${taskId}/files/${file}`);
  const commentButton = page.getByTestId('chrome-comment-panel-toggle');
  const content = artifactPreviewFrame(page).frameLocator('#attendance_workbench');
  const heading = content.getByRole('heading', { name: 'Attendance content' });
  await commentButton.click();
  await heading.click();
  const composer = page.getByTestId('comment-popover');
  await expect(composer).toContainText('h1');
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
  await expect(frame.locator('main[data-od-edit-selected="true"]')).toHaveCount(1);
  await expect(page.locator('.manual-edit-modal')).toContainText('Parameters');
  await page.screenshot({ path: testInfo.outputPath('manual-edit-default-selection.png') });
  await expect.poll(() => previewCss(page, '[data-od-id="responsive-pair"]', 'flexDirection')).toBe('row');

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

  await page.getByTestId('board-mode-toggle').click();
  await expect(page.getByRole('button', { name: /^Comment$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Share$/ })).toBeVisible();
  const actionMenu = await openShareExportMenu(page);
  await expect(actionMenu.getByRole('menuitem', { name: /Export as PDF/i })).toBeVisible();
});

test('[P1] manual edit selects individual runtime text lines and saves a seven MiB HTML file', async ({ page }, testInfo) => {
  await routeMockAgents(page);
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
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON().versionLabel).toMatch(new RegExp(`^${action} `));
    expect(response.request().postDataJSON()).not.toHaveProperty('content');
    expect(Buffer.byteLength(response.request().postData()!)).toBeLessThan(8192);
    await expect(frame.locator('.recommendation-title')).toHaveText(expected);
  }
  const persisted = await page.request.get(`/api/projects/${projectId}/files/nested.html`);
  expect(persisted.ok()).toBe(true);
  expect((await persisted.text()).includes(content.slice(content.indexOf('<body>'), content.indexOf('</body>')))).toBe(true);
  expect(sourceRefreshes.every((status) => status === 304)).toBe(true);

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
    'CONTENT',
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

  // The three intents are top-level header controls again — Share, Export, and
  // the hand-off split button sit side by side, with no tab strip to cross.
  await expect(page.getByRole('button', { name: /^Export$/ })).toBeVisible();
  await expect(page.getByTestId('handoff-trigger')).toBeVisible();

  await page.getByRole('button', { name: /^Share$/ }).click();
  const shareMenu = page.locator('.share-menu-popover[role="menu"]');
  await expect(shareMenu).toBeVisible();
  // Share opens straight onto the link/asset-shaped rows; file formats are
  // Export's job now, so they must NOT be reachable from this panel.
  await expect(shareMenu.getByRole('menuitem', { name: /Export as PDF/i })).toHaveCount(0);
  // This local Personal fixture deliberately has neither a Team identity nor
  // an authenticated public-publish capability. Keep this toolbar smoke about
  // the stable action surface instead of requiring a workspace-specific card.
  await expect(shareMenu.getByText(/Share project in workspace/i)).toHaveCount(0);
  await expect(shareMenu.getByText(/Publish this file/i)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(shareMenu).toHaveCount(0);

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

  await page.getByRole('button', { name: /^Comment$/ }).click();
  await expect(page.getByTestId('board-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /^Comment$/ }).click();
  await expect(page.getByTestId('board-mode-toggle')).toHaveAttribute('aria-pressed', 'false');

  const zoomButton = page.locator('.viewer-toolbar-zoom .zoom-trigger');
  await expect(zoomButton).toHaveText(/^\d+%$/);
  await zoomButton.click();
  const zoomMenu = page.locator('.zoom-menu-popover[role="menu"]');
  await expect(zoomMenu).toBeVisible();
  await zoomMenu.getByRole('menuitem', { name: '150%' }).click();
  await expect(zoomButton).toHaveText('150%');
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
  await expect(preview).toHaveAttribute('data-od-render-mode', 'url-load');
  await expect(preview).toHaveAttribute('src', new RegExp(`/api/projects/${projectId}/powered/powered-webgl\\.html`));

  const frame = artifactPreviewFrame(page);
  await expect(frame.getByRole('heading', { name: 'Powered WebGL Smoke' })).toBeVisible();
  await expect(frame.locator('#scene')).toBeVisible();
  await expect(frame.getByTestId('powered-status')).toContainText(/isolated|not-isolated/);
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
    expect(await response.json()).toMatchObject({ comment: { elementId: `${surface}-control`, note } });
  }

  const designToggle = page.getByTestId('chrome-comment-panel-toggle');
  await designToggle.click();
  await checkControl(artifactPreviewFrame(page), 'Design action', 'design');
  await designToggle.click();

  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Fullscreen preview', exact: true }).click();
  const fullscreen = page.getByRole('dialog', { name: 'Present', exact: true });
  await expect(fullscreen).toBeVisible();
  await fullscreen.getByTestId('present-comment-toggle').click();
  await checkControl(fullscreen.frameLocator('iframe[title="present"]'), 'Fullscreen action', 'fullscreen');
});

test('[P1] prototype comments stay on their page and reopen after reload', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Prototype page comments');
  const fileName = 'prototype-pages.html';
  const legacyFileName = 'legacy-preview.html';
  await seedHtmlArtifact(page, projectId, legacyFileName, `<!doctype html><html><body>
    <nav><button id="library" aria-current="page">Library</button><button id="favorites">Favorites</button></nav>
    <main id="main-view"><h1 data-od-id="legacy-title">Legacy page</h1></main>
    <script>
      for (const button of document.querySelectorAll('nav button')) {
        button.addEventListener('click', () => {
          document.querySelector('[aria-current="page"]').removeAttribute('aria-current');
          button.setAttribute('aria-current', 'page');
          document.querySelector('h1').textContent = button.id === 'library' ? 'Legacy page' : 'Favorite items';
        });
      }
    </script></body></html>`);
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body>
    <nav><button data-od-page-link data-page="home">Go home</button>
      <button data-od-page-link data-page="detail">Go to detail</button></nav>
    <main data-od-page-id="home" data-od-page-active><h1 data-od-id="home-title">Home page</h1></main>
    <main data-od-page-id="detail" hidden><h1 data-od-id="detail-title">Detail page</h1>
      <p>Detail content</p><div style="height:160px" aria-hidden="true"></div></main>
    <script>
      window.odShowPage = async (id) => {
        const pages = [...document.querySelectorAll('[data-od-page-id]')];
        if (!pages.some(page => page.dataset.odPageId === id)) return false;
        await new Promise(requestAnimationFrame);
        pages.forEach(page => {
          const active = page.dataset.odPageId === id;
          page.hidden = !active;
          page.toggleAttribute('data-od-page-active', active);
        });
        document.dispatchEvent(new Event('od:preview-page-change'));
        return true;
      };
      document.querySelectorAll('[data-od-page-link]').forEach(button => {
        button.addEventListener('click', () => window.odShowPage(button.dataset.page));
      });
    </script></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const commentPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  const legacy = await page.request.post(commentPath, { data: {
    note: 'Old coordinate comment',
    target: { filePath: fileName, elementId: 'pin-legacy', selector: '[data-od-pin="pin-legacy"]',
      label: 'pin', text: '', htmlHint: '', position: { x: 25, y: 65, width: 24, height: 24 } },
  } });
  expect(legacy.ok()).toBeTruthy();
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  const frame = artifactPreviewFrame(page);
  await expect(frame.locator('script[data-od-selection-bridge]')).toHaveCount(1);
  await expect(frame.getByRole('heading', { name: 'Home page' })).toBeVisible();
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  const count = toggle.locator('span');
  await expect(count).toHaveText('1');
  await expect(toggle).toHaveCSS('padding-left', '7px');
  await expect(toggle).toHaveCSS('padding-right', '7px');
  const commentButtonWidth = () => toggle.evaluate(button => button.getBoundingClientRect().width);
  expect(await commentButtonWidth()).toBeGreaterThan(32);
  const originalUrl = page.url();
  await frame.getByRole('button', { name: 'Go to detail' }).click();
  await expect(frame.getByRole('heading', { name: 'Detail page' })).toBeVisible();
  await toggle.click();
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  await expect(frame.getByRole('heading', { name: 'Detail page' })).toBeVisible();

  async function save(note: string, expectedPage?: string) {
    await page.getByTestId('comment-popover-input').fill(note);
    const saved = page.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === commentPath);
    await page.getByTestId('comment-popover').getByRole('button', { name: /^Comment$/ }).click();
    const response = await saved;
    expect(response.ok()).toBeTruthy();
    const { comment } = await response.json();
    expect(comment.position.pageId).toBe(expectedPage);
    return comment;
  }

  await frame.getByRole('heading', { name: 'Detail page' }).click();
  await save('Detail element comment', 'detail');
  await expect(frame.getByTestId('comment-saved-marker-detail-title')).toBeVisible();
  await frame.locator('[data-od-page-id="detail"] div').click();
  const pin = await save('Detail coordinate comment', 'detail');
  expect(pin.elementId).toMatch(/^pin-/);
  expect(pin.position.pagePoint).toEqual({ x: expect.any(Number), y: expect.any(Number) });
  const detailPin = frame.getByTestId(`comment-saved-marker-${pin.elementId}`);
  await expect(detailPin).toBeVisible();
  await frame.getByRole('button', { name: 'Go home' }).click();
  await expect(frame.getByRole('heading', { name: 'Home page' })).toBeVisible();
  await expect(detailPin).toHaveCount(0);
  await frame.getByRole('heading', { name: 'Home page' }).click();
  await save('Home element comment', 'home');
  await expect(frame.getByTestId('comment-saved-marker-home-title')).toBeVisible();
  expect(page.url()).toBe(originalUrl);

  await page.reload();
  await expect(frame.getByRole('heading', { name: 'Home page' })).toBeVisible();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  const detailComment = page.getByTestId('comment-side-item').filter({ hasText: 'Detail coordinate comment' });
  await detailComment.click();
  await expect(frame.getByRole('heading', { name: 'Detail page' })).toBeVisible();
  await expect(detailPin).toBeVisible();
  await expect(frame.getByTestId('comment-saved-marker-home-title')).toHaveCount(0);
  await expect(frame.getByTestId('comment-saved-marker-pin-legacy')).toHaveCount(0);
  await expect(page.getByTestId('comment-side-item').filter({ hasText: 'Old coordinate comment' })).toBeVisible();

  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${legacyFileName}`);
  await expect(frame.getByRole('heading', { name: 'Legacy page' })).toBeVisible();
  await expect(count).toHaveCount(0);
  await expect.poll(commentButtonWidth).toBe(32);
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  await frame.getByRole('heading', { name: 'Legacy page' }).click();
  const savedView = await save('Legacy HTML comment', undefined);
  expect(savedView.position.interactionSteps).toEqual([expect.objectContaining({ kind: 'view', selector: '#main-view' })]);
  const viewPin = frame.getByTestId('comment-saved-marker-legacy-title');
  await expect(viewPin).toBeVisible();
  await frame.getByRole('button', { name: 'Favorites' }).click();
  await expect(frame.getByRole('heading', { name: 'Favorite items' })).toBeVisible();
  await expect(viewPin).toBeHidden();
  await expect(page.getByTestId('comment-side-item').filter({ hasText: 'Legacy HTML comment' })).toBeVisible();
  await frame.getByRole('button', { name: 'Library' }).click();
  await expect(viewPin).toBeVisible();
});

test('[P1] a new task comment returns to the default route after reload', async ({ page }) => {
  await routeMockAgents(page);
  const projectId = await createProjectViaApi(page, 'Comment on the default route');
  const fileName = 'default-route-comment.html';
  await seedHtmlArtifact(page, projectId, fileName, `<!doctype html><html><body>
    <nav><button type="button" id="home">Go home</button>
      <button type="button" id="detail">Go to detail</button></nav>
    <main id="view" data-od-route-key=""><h1 data-od-id="view-title">Home view</h1></main>
    <script>
      const view = document.querySelector('main');
      function render() {
        view.dataset.odRouteKey = location.hash;
        view.querySelector('h1').textContent = location.hash ? 'Detail view' : 'Home view';
      }
      function show(hash) {
        history.replaceState(null, '', location.href.split('#')[0] + hash);
        render();
      }
      document.querySelector('#home').onclick = () => show('');
      document.querySelector('#detail').onclick = () => show('#/detail');
      addEventListener('hashchange', render);
      render();
    </script></body></html>`);
  const conversationId = await latestConversationId(page, projectId);
  const commentPath = `/api/projects/${projectId}/conversations/${conversationId}/comments`;
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/${fileName}`);
  await openDesignFile(page, fileName);
  const frame = artifactPreviewFrame(page).frameLocator('iframe:not([data-od-application-bridge])');
  const target = frame.locator('main h1');
  const toggle = page.getByTestId('chrome-comment-panel-toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  await expect(target).toHaveText('Home view');
  await target.click();
  const note = 'Review the original home heading';
  await page.getByTestId('comment-popover-input').fill(note);
  const saved = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === commentPath);
  await page.getByTestId('comment-popover-save').click();
  const response = await saved;
  expect(response.ok()).toBeTruthy();
  const { comment } = await response.json();
  expect(comment.position.interactionSteps).toMatchObject([{ kind: 'view', routeHash: '' }]);

  await page.reload();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  await expect(target).toHaveText('Home view');
  const card = page.getByTestId('comment-side-item').filter({ hasText: note });
  await expect(card).toHaveAttribute('data-comment-id', comment.id);
  await frame.getByRole('button', { name: 'Go to detail' }).click();
  await expect(target).toHaveText('Detail view');
  await card.click();
  await expect(target).toHaveText('Home view');
  const pin = frame.getByTestId('comment-saved-marker-view-title');
  await expect(pin).toBeVisible();
  await expect(page.getByTestId('comment-popover-existing-note')).toHaveText(note);
  const point = (await pin.boundingBox())!;
  const rect = (await target.boundingBox())!;
  expect(point.x + point.width / 2).toBeGreaterThanOrEqual(rect.x);
  expect(point.x + point.width / 2).toBeLessThanOrEqual(rect.x + rect.width);
  expect(point.y + point.height / 2).toBeGreaterThanOrEqual(rect.y);
  expect(point.y + point.height / 2).toBeLessThanOrEqual(rect.y + rect.height);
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

  // The screenshot step is gone: `screenshot-copy-button` no longer exists in
  // apps/web, and FileViewer's own suite asserts its absence. Comments, mark
  // and edit below are still live, so the rest of this spec stands.
  await page.getByTestId('board-mode-toggle').click();
  await expect(page.getByTestId('board-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await artifactPreviewFrame(page).locator('[data-od-id="hero-title"]').click();
  await expect(page.getByTestId('comment-popover')).toBeVisible();
  await page.getByTestId('comment-popover-input').fill('Panel-level comment');
  await page.getByTestId('comment-popover').getByRole('button', { name: /^Comment$/ }).click();
  await expect(artifactPreviewFrame(page).getByTestId('comment-saved-marker-hero-title')).toBeVisible();

  await expect(page.getByTestId('comment-side-panel')).toHaveCount(0);
  const commentsButton = page.getByTestId('comment-panel-toggle');
  await commentsButton.click();
  await expect(commentsButton).toHaveAttribute('aria-pressed', 'false');
  await commentsButton.click();
  await expect(page.getByTestId('comment-side-panel')).toBeVisible();
  await expect(page.getByTestId('comment-side-panel')).toContainText('Panel-level comment');
  await expect(commentsButton).toContainText('1');
  await page.getByTestId('comment-side-panel').getByRole('button', { name: /close comments/i }).click();
  await expect(page.getByTestId('chat-composer')).toBeVisible();

  await holdNextRunOpen(page);
  await sendPrompt(page, 'Keep the current preview run active');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  await page.getByTestId('draw-overlay-toggle').click();
  await expect(page.getByTestId('draw-overlay-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Box select' })).toBeVisible();
  await page.getByPlaceholder('Add a note for this mark').fill('Mark this hero crop');
  const addToInputButton = page.getByRole('button', { name: 'Add to input' });
  const queueButton = page.getByRole('button', { name: 'Queue' });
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
  await expect(page.getByRole('button', { name: /^Save$/ })).toBeVisible();
});

test('[P1] draw annotation composer floats near the selected mark and can be queued', async ({ page }) => {
  test.setTimeout(60_000);

  await routeMockAgents(page);
  const projectId = await createEmptyProject(page, 'Draw composer position smoke');
  await seedHtmlArtifact(page, projectId, 'draw-position.html', withSnapshotBridge(manualEditHtml()));
  const conversationId = await latestConversationId(page, projectId);
  await page.goto(`/projects/${projectId}/conversations/${conversationId}/files/draw-position.html`);
  await openDesignFile(page, 'draw-position.html');

  await page.getByTestId('board-mode-toggle').click();
  await expect(page.getByTestId('board-mode-toggle')).toHaveAttribute('aria-pressed', 'true');
  await holdNextRunOpen(page);
  await sendPrompt(page, 'Keep draw queue mode active');
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();

  await page.getByTestId('draw-overlay-toggle').click();
  await expect(page.getByTestId('draw-overlay-toggle')).toHaveAttribute('aria-pressed', 'true');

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
  const queueButton = page.getByRole('button', { name: 'Queue' });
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
  await seedHtmlArtifact(page, projectId, 'first-loop-export.html', manualEditHtml());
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

  const shareMenu = await openShareExportMenu(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    shareMenu.getByRole('menuitem', { name: /Export as standalone HTML/ }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/first-loop-export.*\.html$/i);

  await expect.poll(() => analyticsBodies.join('\n'), { timeout: 15_000 }).toContain('onboarding_completed');
  const raw = analyticsBodies.join('\n');
  expect(raw).toContain('home_recommendation');
  expect(raw).toContain('e2e-recommendation-card');
  expect(raw).toContain('prompt_sent');
  expect(raw).toContain('generated');
  expect(raw).toContain('artifact_viewed');
  expect(raw).toContain('delivered');

  await openShareExportMenu(page);
  await Promise.all([
    page.waitForEvent('download'),
    shareMenu.getByRole('menuitem', { name: /Export as standalone HTML/ }).click(),
  ]);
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
      'app/package.json': '{"devDependencies":{"vite":"*"}}',
      'app/index.html': '<script type="module" src="/src/main.ts"></script>',
      'app/dist/index.html': html,
      'app/dist/worker.js': 'postMessage("ready")',
      'app/dist/assets/main.js': main,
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
  await expect(frame.locator('#count')).toHaveText('0');
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  await frame.locator('#increment').click();
  await expect(frame.locator('#count')).toHaveText('1');
  await page.reload();
  await expect(frame.locator('#count')).toHaveText('1');
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  const initial = await runtime();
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
  await page.getByRole('button', { name: /reload preview/i }).click();
  await expect(frame.locator('#count')).toHaveText('1');
  await expect.poll(async () => (await runtime()).instance).not.toBe(initial.instance);
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  await expect(frame.getByRole('heading', { name: 'Saved runtime title', exact: true })).toBeVisible();
  await page.goto(urls[1]!);
  await expect(frame.locator('#count')).toHaveText('0');
  await expect.poll(async () => (await runtime()).workerReady).toBe(true);
  expect((await runtime()).instance).not.toBe(initial.instance);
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
  return page
    .getByRole('tab')
    .filter({
      hasText: new RegExp(`${escapeRegExp(name)}$`),
    })
    .first();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
          '<main data-testid="mobile-page-profile" data-od-id="profile-screen">' +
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
