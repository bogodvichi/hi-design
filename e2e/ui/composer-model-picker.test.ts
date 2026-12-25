import { readFileSync } from 'node:fs';
import { clusterTest as test, expect } from '@/playwright/suite';

test('[P1] model picker stays inside the composer when Send expands to Thinking', async ({ page }) => {
  const css = ['tokens', 'base', 'chat', 'viewer/routines', 'home/entry-layout', 'home/home-hero']
    .map(name => readFileSync(new URL(`../../apps/web/src/styles/${name}.css`, import.meta.url), 'utf8'))
    .join('\n');
  await page.setContent(`
    <style>${css}</style>
    <div class="chat-composer-fixed-layer" style="left: 100px; bottom: 40px; width: 310px">
      <div class="home-hero__input-foot composer-row">
        <span class="composer-spacer"></span>
        <div class="home-hero__execution-switcher">
          <div class="inline-switcher">
            <button class="inline-switcher__chip">EB-GLM-Pro</button>
            <div class="inline-switcher__popover inline-switcher__popover--up">Lanz</div>
          </div>
        </div>
        <button class="primary composer-send">↑</button>
      </div>
    </div>
  `);
  const bounds = () => page.locator('.inline-switcher__popover').evaluate(panel => {
    const row = panel.closest('.composer-row')!.getBoundingClientRect();
    const chip = panel.closest('.inline-switcher')!.querySelector('button')!.getBoundingClientRect();
    const rect = panel.getBoundingClientRect();
    return { left: rect.left - row.left, right: row.right - rect.right, width: rect.width, offset: rect.right - chip.right };
  });
  const send = await bounds();
  expect(send.offset).toBeCloseTo(0);
  await page.locator('.composer-send').evaluate(button => {
    button.classList.add('stop');
    button.textContent = '思考中';
  });
  const thinking = await bounds();
  expect(thinking.width).toBe(send.width);
  expect(thinking.left).toBeGreaterThanOrEqual(0);
  expect(thinking.right).toBeGreaterThanOrEqual(0);
});
