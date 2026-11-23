import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator } from '@playwright/test';
import { clusterTest as test, expect } from '@/playwright/suite';

const root = resolve(import.meta.dirname, '../..');
const css = (path: string) => readFileSync(resolve(root, path), 'utf8')
  .replace(/composes:\s*[^;]+;/g, '')
  .replace(/:global\(([^)]+)\)/g, '$1');
const components = 'apps/web/src/components/';
const cases = [
  { id: 'task', file: 'TeamSpaceView.module.css', parent: '', button: 'solidBtn', height: '36px', radius: '999px' },
  { id: 'share', file: 'FileViewerToolbar.module.css', parent: 'toolbar', button: 'viewer-action', height: '32px', radius: '8px' },
  { id: 'upgrade', file: 'AmrArtifactUpgradeDialog.module.css', parent: 'panel', button: 'cta', height: '44px', radius: '999px' },
  { id: 'balance', file: 'AmrBalanceDialog.module.css', parent: '', button: 'cta', height: '40px', radius: '999px' },
  { id: 'home-offer', file: 'AmrArtifactUpgradeHomeCard.module.css', parent: 'card', button: 'cta', height: '32px', radius: '999px' },
  { id: 'whats-new', file: 'WhatsNewPopup.module.css', parent: '', button: 'cta', height: '36px', radius: '999px' },
  { id: 'survey', file: 'ExperienceSurvey.module.css', parent: '', button: 'submit', height: '36px', radius: '999px' },
] as const;

// A CSS integration seam: actual page styles load after the public component,
// as they do in the app. No daemon or agent run is needed to observe the cascade.
const fixture = `
<style>
${css('apps/web/src/styles/tokens.css')}
${css('apps/web/src/styles/primitives.css')}
${css('packages/components/src/button.module.css')}
${css('packages/components/src/primary-button.css')}
body { padding: 24px; font-family: sans-serif; }
.sample { margin-block: 12px; }
${cases.map(item => `@scope (.sample-${item.id}) { ${css(components + item.file)} }`).join('\n')}
@scope (.sample-icon) { ${css('apps/web/src/styles/home/home-hero.css')} }
/* Represents a legacy caller trying to override the protected appearance. */
.sample-legacy .legacy.primary {
  height: 48px; border-radius: 10px; padding: 12px 28px;
  color: green; background: brown; border: 3px dashed red;
  font-size: 20px; font-weight: 700; letter-spacing: 2px;
  box-shadow: 0 8px 20px #0008; opacity: .5;
  transition: all 1s; transform: scale(.98);
}
.sample-legacy .legacy.primary:hover { background: orange; transform: translateY(-1px); }
.sample-legacy .legacy.primary:active { background: pink; transform: scale(.9); }
</style>
<button id="reference" class="button primary">Primary <svg width="16" height="16"><path fill="currentColor" d="M0 0h16v16H0z"/></svg></button>
<button id="native-reference" class="primary">Native primary</button>
<button id="icon-reference" class="button primary icon-btn" aria-label="Reference icon"><svg width="16" height="16"><path fill="currentColor" d="M0 0h16v16H0z"/></svg></button>
<section class="sample sample-icon"><button id="home-send" class="primary primary-icon home-hero__submit" aria-label="Send"><svg width="20" height="20"><path fill="currentColor" d="M0 0h16v16H0z"/></svg></button></section>
${cases.map(item => `<section class="sample sample-${item.id}"><div class="${item.parent}"><button id="${item.id}" class="button primary ${item.button}">${item.id}<svg width="16" height="16"><path fill="currentColor" d="M0 0h16v16H0z"/></svg></button></div></section>`).join('\n')}
<section class="sample sample-legacy"><button id="legacy" class="button primary legacy">Legacy</button></section>
<button id="secondary" class="button">Secondary</button>
`;

const appearance = (button: Locator) => button.evaluate(element => {
  const style = getComputedStyle(element);
  return Object.fromEntries([
    'backgroundColor', 'color', 'borderTopColor', 'borderTopWidth', 'borderTopStyle',
    'fontSize', 'fontWeight', 'fontStyle', 'lineHeight', 'letterSpacing',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap',
    'boxShadow', 'filter', 'opacity', 'transform', 'cursor',
    'transitionProperty', 'transitionDuration', 'transitionTimingFunction',
    'outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset',
  ].map(property => [property, style[property as keyof CSSStyleDeclaration]]));
});

test('Icon primary actions keep local geometry when shared styles load last', async ({ page }) => {
  await page.setContent(`
    <style>
      ${css('apps/web/src/styles/tokens.css')}
      ${css('apps/web/src/styles/primitives.css')}
      ${css('apps/web/src/styles/home/home-hero.css')}
      ${css('apps/web/src/styles/viewer/routines.css')}
      ${css(components + 'feedback/FeedbackFab.module.css')}
    </style>
    <div class="home-hero__foot-right">
      <button id="home-send" class="primary primary-icon home-hero__submit" aria-label="Send">↑</button>
    </div>
    <div class="app"><button id="chat-send" class="primary primary-icon composer-send" aria-label="Chat send">↑</button></div>
    <button id="feedback" class="primary primary-icon fab" aria-label="Feedback">?</button>
    <button id="default-primary" class="primary">Default</button>
  `);
  // Settings and other lazy surfaces can bring the public stylesheet in later.
  await page.addStyleTag({ content: css('packages/components/src/primary-button.css') });
  await expect(page.locator('#default-primary')).toHaveCSS('height', '36px');
  await expect(page.locator('#default-primary')).toHaveCSS('border-radius', '999px');
  for (const width of [1440, 900, 480]) {
    await page.setViewportSize({ width, height: 800 });
    const sizes = await page.locator('#home-send, #chat-send, #feedback').evaluateAll(buttons => buttons.map(button => {
      const rect = button.getBoundingClientRect();
      return { width: rect.width, height: rect.height, radius: getComputedStyle(button).borderRadius };
    }));
    expect(sizes).toEqual([
      { width: 36, height: 36, radius: '999px' },
      { width: 36, height: 36, radius: '999px' },
      { width: 40, height: 40, radius: '50%' },
    ]);
  }
});

test.use({ viewport: { width: 1440, height: 1100 } });

for (const theme of ['light', 'dark'] as const) {
  test(`primary appearance stays shared across callers and states (${theme})`, async ({ page }, testInfo) => {
    await page.setContent(fixture);
    await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
    const reference = page.locator('#reference');
    const buttons = [...cases.map(item => ({ id: item.id, button: page.locator(`#${item.id}`) })), { id: 'legacy', button: page.locator('#legacy') }];
    // Share's approved 12px padding exception must not fork any other appearance/state.
    const expectedAppearance = (id: string, shared: Awaited<ReturnType<typeof appearance>>) => id === 'share'
      ? { ...shared, paddingLeft: '12px', paddingRight: '12px' }
      : shared;
    const foreground = theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(32, 32, 32)';

    await expect(reference).toHaveCSS('font-size', '14px');
    await expect(reference).toHaveCSS('font-weight', '500');
    await expect(reference).toHaveCSS('color', foreground);
    await expect(page.locator('#native-reference')).toHaveCSS('height', '36px');
    await expect(page.locator('#native-reference')).toHaveCSS('border-radius', '999px');
    await expect(page.locator('#secondary')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const normal = await appearance(reference);
    for (const { id, button } of buttons) {
      await expect.poll(() => appearance(button)).toEqual(expectedAppearance(id, normal));
      const icon = button.locator('svg');
      if (await icon.count()) {
        await expect(icon).toHaveCSS('color', foreground);
        await expect(icon).toHaveCSS('width', '16px');
        await expect(icon).toHaveCSS('height', '16px');
      }
    }
    for (const item of cases) {
      await expect(page.locator(`#${item.id}`)).toHaveCSS('height', item.height);
      await expect(page.locator(`#${item.id}`)).toHaveCSS('border-radius', item.radius);
    }
    await expect(page.locator('#legacy')).toHaveCSS('height', '48px');
    await expect(page.locator('#legacy')).toHaveCSS('border-radius', '10px');
    await expect.poll(() => appearance(page.locator('#home-send'))).toEqual(await appearance(page.locator('#icon-reference')));
    await expect(page.locator('#home-send')).toHaveCSS('height', '36px');
    await expect(page.locator('#home-send')).toHaveCSS('border-radius', '999px');
    await expect(page.locator('#home-send svg')).toHaveCSS('width', '16px');

    await reference.hover();
    await expect(reference).toHaveCSS('background-color', 'rgb(53, 53, 53)');
    const hover = await appearance(reference);
    for (const { id, button } of buttons) {
      await button.hover();
      await expect.poll(() => appearance(button)).toEqual(expectedAppearance(id, hover));
    }

    await reference.hover();
    await page.mouse.down();
    await expect(reference).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 1)');
    const pressed = await appearance(reference);
    await page.mouse.up();
    for (const { id, button } of buttons) {
      await button.hover();
      await page.mouse.down();
      try { await expect.poll(() => appearance(button)).toEqual(expectedAppearance(id, pressed)); }
      finally { await page.mouse.up(); }
    }

    await page.mouse.move(0, 0);
    await page.keyboard.press('Tab');
    await reference.focus();
    await expect(reference).toHaveCSS('outline-style', 'solid');
    await expect(reference).toHaveCSS('background-color', theme === 'light' ? 'rgb(32, 32, 32)' : 'rgb(250, 250, 250)');
    const focused = await appearance(reference);
    for (const { id, button } of buttons) {
      await button.focus();
      await expect.poll(() => appearance(button)).toEqual(expectedAppearance(id, focused));
    }
    await page.screenshot({ path: testInfo.outputPath(`primary-${theme}.png`), fullPage: true });

    await page.evaluate(() => document.querySelectorAll<HTMLButtonElement>('button.primary').forEach(button => { button.disabled = true; }));
    await expect(reference).toHaveCSS('color', theme === 'light' ? 'rgb(189, 189, 189)' : 'rgb(92, 92, 92)');
    // Transparent border colors can still be interpolating after text rounds
    // to its final color. Capture the reference after its transitions finish.
    await reference.evaluate(async element => {
      await Promise.all(element.getAnimations().map(animation => animation.finished));
    });
    const disabled = await appearance(reference);
    for (const { id, button } of buttons) {
      await button.hover({ force: true });
      await expect.poll(() => appearance(button)).toEqual(expectedAppearance(id, disabled));
    }
  });
}

const splitCases = [
  {
    id: 'preview', source: 'PreviewModal.tsx', styles: 'composio.css',
    parent: 'ds-modal-actions', group: 'ds-modal-primary-action-group',
    main: 'ds-modal-primary-action--split', caret: 'ds-modal-primary-action-caret',
    height: 34, radius: '999px',
  },
  {
    id: 'scenario', source: 'plugin-details/PluginScenarioDetail.tsx', styles: 'templates-plugins.css',
    parent: 'plugin-details-modal__foot', group: 'plugin-details-modal__use-split',
    main: 'plugin-details-modal__use-main', caret: 'plugin-details-modal__use-caret',
    height: 36, radius: '999px',
  },
] as const;

for (const item of splitCases) {
  for (const theme of ['light', 'dark'] as const) {
    for (const order of ['early', 'late'] as const) {
      test(`split primary keeps its joined shape and shared states (${item.id}, ${theme}, ${order})`, async ({ page }, testInfo) => {
        // Read the actual caller classes so removing the group contract at an
        // entry point breaks this browser witness as well as missing CSS does.
        const source = readFileSync(resolve(root, components + item.source), 'utf8');
        const classes = (marker: string) => {
          const match = source.match(new RegExp(`className="([^"]*${marker})"`));
          if (!match) throw new Error(`Missing split button classes for ${marker}`);
          return match[1];
        };
        const shared = css('packages/components/src/primary-button.css');
        const local = css(`apps/web/src/styles/viewer/${item.styles}`);
        await page.setContent(`
          <style>
            ${css('apps/web/src/styles/tokens.css')}
            ${css('apps/web/src/styles/primitives.css')}
            ${order === 'early' ? shared : ''}
            ${local}
            body { padding: 24px; font-family: sans-serif; }
          </style>
          <button id="reference" class="primary">Reference</button>
          <div class="${item.parent}">
            <div id="split" class="${classes(item.group)}">
              <button id="main" class="${classes(item.main)}">复用</button>
              <button id="caret" class="${classes(item.caret)}" aria-label="More ways to reuse">
                <svg width="14" height="14" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg>
              </button>
            </div>
          </div>
        `);
        await page.evaluate(value => document.documentElement.dataset.theme = value, theme);
        if (order === 'late') await page.addStyleTag({ content: shared });

        const reference = page.locator('#reference');
        const main = page.locator('#main');
        const caret = page.locator('#caret');
        const geometry = () => page.locator('#split button').evaluateAll(buttons => buttons.map(button => {
          const rect = button.getBoundingClientRect();
          const style = getComputedStyle(button);
          return {
            width: rect.width, height: rect.height, left: rect.left, right: rect.right,
            radii: [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
          };
        }));
        await expect.poll(async () => (await geometry())[1]?.width).toBe(32);
        const [mainRect, caretRect] = await geometry();
        expect(mainRect?.height).toBe(item.height);
        expect(caretRect?.height).toBe(item.height);
        expect(mainRect?.radii).toEqual([item.radius, '0px', '0px', item.radius]);
        expect(caretRect?.radii).toEqual(['0px', item.radius, item.radius, '0px']);
        expect(caretRect!.left).toBeCloseTo(mainRect!.right - 1, 3);
        await expect(caret).toHaveCSS('border-left-color', 'rgba(255, 255, 255, 0.32)');
        await expect(caret.locator('svg')).toHaveCSS('width', '16px');
        await page.locator('#split').screenshot({ path: testInfo.outputPath(`split-${item.id}-${theme}-${order}.png`) });

        for (const button of [main, caret]) {
          await expect(button).toHaveCSS('font-size', '14px');
          await expect(button).toHaveCSS('font-weight', '500');
          await expect(button).toHaveCSS('background-color', await reference.evaluate(el => getComputedStyle(el).backgroundColor));
          await button.hover();
          await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
          await expect(caret).toHaveCSS('border-left-color', 'rgba(255, 255, 255, 0.32)');
          await page.mouse.down();
          try {
            await expect(button).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 1)');
            await expect(caret).toHaveCSS('border-left-color', 'rgba(255, 255, 255, 0.32)');
          } finally { await page.mouse.up(); }
          await page.keyboard.press('Tab');
          await button.focus();
          await expect(button).toHaveCSS('outline-style', 'solid');
          await page.mouse.move(0, 0);
          await page.locator('body').click({ position: { x: 0, y: 0 } });
        }
        await page.evaluate(() => document.querySelectorAll<HTMLButtonElement>('#split button').forEach(button => { button.disabled = true; }));
        await expect(caret).toHaveCSS('border-left-color', 'rgba(0, 0, 0, 0)');
        await expect(caret).toBeDisabled();
        await expect(main).toBeDisabled();
        expect((await geometry())[1]?.width).toBe(32);
      });
    }
  }
}
