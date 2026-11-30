import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { clusterTest as test, expect } from '@/playwright/suite';
import { PREVIEW_OVERLAY_BUTTON_CSS } from '../../packages/components/src/preview-overlay-css.ts';
import { COMMENT_APPEARANCE_CSS } from '../../packages/preview-comments/src/document.ts';

const root = resolve(import.meta.dirname, '../..');
const css = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/@import[^;]+;/g, '');
const globalCss = css('apps/web/src/styles/tokens.css')
  + css('packages/components/src/styles.css')
  + css('apps/web/src/styles/primitives.css');
const surfaceCss = css('apps/web/src/styles/shell.css')
  + css('apps/web/src/styles/viewer/composio.css')
  + css('apps/web/src/components/TeamSpaceView.module.css');

test('comment cards reveal their checkboxes on hover or keyboard focus and keep checked boxes visible', async ({ page }) => {
  await page.setContent(`
    <style>${COMMENT_APPEARANCE_CSS} .comment-card { position: relative; width: 240px; }</style>
    <button type="button" id="outside">Outside</button>
    ${['first', 'second'].map(id => `
      <article id="${id}" class="comment-card" data-comment-card>
        <p class="comment-card-copy">Comment</p>
        <span data-comment-card-actions data-comment-hover-actions>
          <input type="checkbox" aria-label="Select comment">
        </span>
      </article>
    `).join('')}
  `);
  const outside = page.locator('#outside');
  const first = page.locator('#first');
  const checkbox = first.getByRole('checkbox');
  const otherCheckbox = page.locator('#second').getByRole('checkbox');
  await outside.hover();
  await expect(checkbox).toHaveCSS('opacity', '0');
  await expect(checkbox).toHaveCSS('pointer-events', 'none');

  await first.hover();
  await expect(checkbox).toHaveCSS('opacity', '1');
  await expect(checkbox).toHaveCSS('pointer-events', 'auto');
  await expect(otherCheckbox).toHaveCSS('opacity', '0');
  await checkbox.click({ position: { x: 18, y: 6 } });
  await expect(checkbox).toBeChecked();
  await outside.click();
  await expect(checkbox).toHaveCSS('opacity', '1');

  await outside.press('Tab');
  await expect(checkbox).toBeFocused();
  await checkbox.press('Space');
  await expect(checkbox).not.toBeChecked();
  await expect(checkbox).toHaveCSS('opacity', '1');
  await checkbox.press('Tab');
  await expect(otherCheckbox).toBeFocused();
  await expect(otherCheckbox).toHaveCSS('opacity', '1');
  await expect(checkbox).toHaveCSS('opacity', '0');
});

test('presentation uses the comment panel surface behind its divider', async ({ page }) => {
  await page.setContent(`
    <style>${globalCss}${css('apps/web/src/styles/viewer/core.css')}${surfaceCss}</style>
    <section class="present-overlay">
      <div class="present-stage"><iframe title="Preview"></iframe></div>
      <div class="comment-side-dock">
        <aside class="comment-side-panel"><header class="comment-side-header">Comments</header></aside>
      </div>
    </section>
  `);

  const dock = page.locator('.comment-side-dock');
  const header = page.locator('.comment-side-header');
  const pixel = ({ data, width }: PNG, x: number, y: number) => {
    const offset = (y * width + x) * 4;
    return Array.from(data.subarray(offset, offset + 4));
  };
  for (const stacked of [false, true]) {
    await page.locator('.present-overlay').evaluate((overlay, narrow) => {
      overlay.classList.toggle('comment-preview-layer-side-dock-stacked', narrow);
    }, stacked);
    const divider = PNG.sync.read(await dock.screenshot({ scale: 'css' }));
    const panelHeader = PNG.sync.read(await header.screenshot({ scale: 'css' }));
    const dockEdge = stacked
      ? pixel(divider, Math.floor(divider.width / 2), 0)
      : pixel(divider, 0, Math.floor(divider.height / 2));
    expect(dockEdge).toEqual(pixel(panelHeader, Math.floor(panelHeader.width / 2), panelHeader.height - 1));
  }
});

test('excluding preview controls preserves ordinary button appearance and interactions', async ({ page }) => {
  const beforeExclusion = globalCss.replaceAll(':not(:where([data-preview-overlay-button]))', '');
  const variants = ['', 'ghost', 'subtle', 'primary-ghost', 'icon-btn'];
  const snapshots: unknown[][] = [];
  for (const stylesheet of [beforeExclusion, globalCss]) {
    await page.setContent(`<style>${stylesheet}</style><div id="outside" style="height:40px">Outside</div>
      ${variants.map((variant, index) => `<button type="button" id="ordinary-${index}" class="${variant}">Action</button>`).join('')}`);
    const values: unknown[] = [];
    for (let index = 0; index < variants.length; index++) {
      const button = page.locator(`#ordinary-${index}`);
      const capture = () => button.evaluate(async element => {
        getComputedStyle(element).backgroundColor;
        await Promise.all(element.getAnimations().map(animation => animation.finished));
        const style = getComputedStyle(element);
        return Object.fromEntries(['backgroundColor', 'color', 'borderTopColor', 'borderTopWidth',
          'height', 'paddingLeft', 'fontSize', 'fontWeight', 'transform'].map(property =>
          [property, style[property as keyof CSSStyleDeclaration]]));
      });
      await page.locator('#outside').hover();
      values.push(await capture());
      await button.hover();
      values.push(await capture());
      await page.mouse.down();
      values.push(await capture());
      await page.mouse.up();
      await page.locator('#outside').hover();
      await page.keyboard.press('Tab');
      await button.focus();
      values.push(await capture());
      await button.blur();
    }
    snapshots.push(values);
  }
  expect(snapshots[1]).toEqual(snapshots[0]);
});

// This bug needs Chromium's real :hover/:active cascade; jsdom click tests
// never enter those states. Load the real global and surface styles together.
for (const lateGlobals of [false, true]) {
  test(`preview controls keep their appearance through mouse and keyboard states (late globals: ${lateGlobals})`, async ({ page }, testInfo) => {
    await page.setContent(`
      ${lateGlobals ? `<style>${PREVIEW_OVERLAY_BUTTON_CSS}</style>` : ''}
      <style id="ordinary-button-rules">${globalCss}</style>
      ${lateGlobals ? '' : `<style>${PREVIEW_OVERLAY_BUTTON_CSS}</style>`}
      <style>${surfaceCss}
        body { margin: 0; padding: 40px; }
        .sample { display: block; height: 140px; width: 400px; margin-bottom: 20px; }
        .sample:not(.live-artifact-viewer) { position: relative; }
        .sample .present-stage { height: 100%; }
      </style>
      <div id="outside" style="width:30px;height:30px">Outside</div>
      <button id="ordinary" type="button">Ordinary button</button>
      <section class="sample present-overlay"><div class="present-stage"><div class="present-toolbar" data-preview-overlay-toolbar>
        <button id="presentation-exit" type="button" class="present-exit-btn" data-preview-overlay-button aria-label="Exit"></button>
        <button id="presentation" type="button" class="present-comment-toggle" data-preview-overlay-button aria-pressed="false">Comments 12</button>
      </div></div><aside class="comment-side-dock" hidden></aside></section>
      <section class="sample deliverablesSurface"><div data-preview-overlay-toolbar><button id="project" type="button" class="fullscreenExitButton" data-preview-overlay-button aria-pressed="false">Exit project</button></div></section>
      <section class="sample viewer live-artifact-viewer is-tab-present"><div data-preview-overlay-toolbar><button id="live" type="button" class="present-exit-btn" data-preview-overlay-button aria-pressed="false">Exit live</button></div></section>
      <section class="sample"><div class="toolbar" data-preview-overlay-toolbar><button id="new-tab" type="button" data-preview-overlay-button aria-pressed="false">New tab comments</button></div></section>
      <section class="sample ds-modal-stage-iframe"><div id="modal-controls" data-preview-overlay-toolbar>
        <button id="modal" type="button" class="ds-modal-stage-fullscreen" data-preview-overlay-button aria-label="Fullscreen"></button>
      </div></section>
    `);

    for (const id of ['presentation-exit', 'project', 'live', 'new-tab']) {
      const insets = await page.locator(`#${id}`).evaluate(button => {
        const control = button.getBoundingClientRect();
        const stage = button.parentElement!.parentElement!.getBoundingClientRect();
        return { top: control.top - stage.top, right: stage.right - control.right };
      });
      expect(insets).toEqual({ top: 40, right: 30 });
    }
    const exit = (await page.locator('#presentation-exit').boundingBox())!;
    const comment = (await page.locator('#presentation').boundingBox())!;
    expect(comment.y - (exit.y + exit.height)).toBe(8);
    expect(comment.x + comment.width).toBe(exit.x + exit.width);
    const modalInsets = await page.locator('#modal-controls').evaluate(controls => {
      const group = controls.getBoundingClientRect();
      const stage = controls.parentElement!.getBoundingClientRect();
      return { top: group.top - stage.top, right: stage.right - group.right };
    });
    expect(modalInsets).toEqual({ top: 40, right: 30 });

    await page.locator('#ordinary').hover();
    await expect(page.locator('#ordinary')).toHaveCSS('background-color', 'rgb(237, 237, 237)');

    for (const id of ['presentation', 'project', 'live', 'new-tab', 'modal']) {
      const button = page.locator(`#${id}`);
      await page.locator('#outside').hover();
      if (id === 'modal') {
        await page.locator('.ds-modal-stage-iframe').hover({ position: { x: 100, y: 70 } });
        await expect(page.locator('#modal-controls')).toHaveCSS('opacity', '1');
      }
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(button).toHaveCSS('border-top-width', '0px');
      await button.hover();
      expect(await button.evaluate(element => {
        const sheet = (document.querySelector('#ordinary-button-rules') as HTMLStyleElement).sheet!;
        return Array.from(sheet.cssRules)
          .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
          .filter(rule => rule.selectorText.includes('button') && element.matches(rule.selectorText))
          .map(rule => rule.selectorText);
      })).toEqual([]);
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await page.mouse.down();
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(button).toHaveCSS('transform', 'none');
      await page.mouse.up();
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await button.evaluate(element => element.setAttribute('aria-pressed', 'true'));
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await page.locator('#outside').hover();
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await button.evaluate(element => element.setAttribute('aria-pressed', 'false'));
      await page.keyboard.press('Tab');
      await button.focus();
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      if (id === 'modal') await expect(page.locator('#modal-controls')).toHaveCSS('opacity', '1');
      await button.blur();
    }
    await page.locator('.present-stage').hover({ position: { x: 100, y: 70 } });
    await expect(page.locator('#presentation')).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
    await page.screenshot({ path: testInfo.outputPath('preview-controls-default.png') });

    if (!lateGlobals) {
      await page.setViewportSize({ width: 640, height: 640 });
      const dock = page.locator('.present-overlay .comment-side-dock');
      await dock.evaluate(element => {
        const overlay = element.parentElement!;
        overlay.classList.add('comment-preview-layer-side-dock-stacked');
        overlay.style.height = '420px';
        overlay.style.display = 'flex';
        element.style.height = '220px';
        element.removeAttribute('hidden');
      });
      await expect(dock).toHaveCSS('border-top-width', '1px');
      const dockBounds = (await dock.boundingBox())!;
      const stageBounds = (await page.locator('.present-stage').boundingBox())!;
      expect(dockBounds.y).toBe(stageBounds.y + stageBounds.height);
    }
  });
}
