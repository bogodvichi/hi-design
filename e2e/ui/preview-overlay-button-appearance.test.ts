import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { clusterTest as test, expect } from '@/playwright/suite';
import { PREVIEW_OVERLAY_BUTTON_CSS } from '../../packages/components/src/preview-overlay-styles.tsx';

const root = resolve(import.meta.dirname, '../..');
const css = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/@import[^;]+;/g, '');
const globalCss = css('apps/web/src/styles/tokens.css')
  + css('packages/components/src/styles.css')
  + css('apps/web/src/styles/primitives.css');
const surfaceCss = css('apps/web/src/styles/shell.css')
  + css('apps/web/src/styles/viewer/composio.css')
  + css('apps/web/src/components/TeamSpaceView.module.css');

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
        .sample { position: relative; display: block; height: 120px; width: 400px; margin-bottom: 20px; }
        .sample .present-stage { height: 100%; }
        .sample button[data-preview-overlay-button] { position: relative; top: auto; right: auto; }
      </style>
      <div id="outside" style="width:30px;height:30px">Outside</div>
      <button id="ordinary" type="button">Ordinary button</button>
      <section class="sample present-overlay"><div class="present-stage"><button id="presentation" type="button" class="present-comment-toggle" data-preview-overlay-button aria-pressed="false">Comments</button></div></section>
      <section class="sample"><button id="project" type="button" class="fullscreenExitButton" data-preview-overlay-button aria-pressed="false">Exit project</button></section>
      <section class="sample viewer"><button id="live" type="button" class="present-exit-btn" data-preview-overlay-button aria-pressed="false">Exit live</button></section>
      <section class="sample toolbar"><button id="new-tab" type="button" data-preview-overlay-button aria-pressed="false">New tab comments</button></section>
    `);

    await page.locator('#ordinary').hover();
    await expect(page.locator('#ordinary')).toHaveCSS('background-color', 'rgb(237, 237, 237)');

    for (const id of ['presentation', 'project', 'live', 'new-tab']) {
      const button = page.locator(`#${id}`);
      await page.locator('#outside').hover();
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.4)');
      await expect(button).toHaveCSS('color', 'rgba(255, 255, 255, 0.8)');
      await expect(button).toHaveCSS('border-top-width', '0px');
      await button.hover();
      expect(await button.evaluate(element => {
        const sheet = (document.querySelector('#ordinary-button-rules') as HTMLStyleElement).sheet!;
        return Array.from(sheet.cssRules)
          .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
          .filter(rule => rule.selectorText.includes('button') && element.matches(rule.selectorText))
          .map(rule => rule.selectorText);
      })).toEqual([]);
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await page.mouse.down();
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(button).toHaveCSS('transform', 'none');
      await page.mouse.up();
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await button.evaluate(element => element.setAttribute('aria-pressed', 'true'));
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await page.locator('#outside').hover();
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await button.evaluate(element => element.setAttribute('aria-pressed', 'false'));
      await page.keyboard.press('Tab');
      await button.focus();
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.4)');
      await expect(button).toHaveCSS('color', 'rgba(255, 255, 255, 0.8)');
      await button.blur();
    }
    await page.locator('.present-stage').hover({ position: { x: 300, y: 70 } });
    await expect(page.locator('#presentation')).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.4)');
    await page.screenshot({ path: testInfo.outputPath('preview-controls-default.png') });
  });
}
