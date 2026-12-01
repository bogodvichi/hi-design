import { expect, test } from '@/playwright/suite';
import { AMR_PERSONAL_WORKSPACE_CONTEXT, mockAmrPersonalWorkspace } from '@/playwright/amr';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { T } from '@/timeouts';

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test('[P2] collection headers stay in place while their content scrolls', async ({ page }) => {
  test.setTimeout(T.xlong);
  await applyStandardMocks(page);
  await mockAmrPersonalWorkspace(page);
  const personal = { ...AMR_PERSONAL_WORKSPACE_CONTEXT, isDefaultTeam: true };
  const project = {
    ...AMR_PERSONAL_WORKSPACE_CONTEXT,
    workspaceId: 'scroll-test-project',
    workspaceMemberId: 'scroll-test-member',
    workspaceType: 'team',
    workspaceName: '滚动测试项目',
  };
  await page.route('**/api/workspace/directory', route => route.fulfill({
    json: { items: [personal, project], activeWorkspaceId: personal.workspaceId },
  }));
  await page.route('**/api/workspace/context', route => {
    if (route.request().headers()['x-od-workspace-id'] !== project.workspaceId) return route.fallback();
    return route.fulfill({ json: { context: project } });
  });
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  for (const [path, title, nextTab] of [
    ['/square', '社区', 'Skill'],
    [`/team/${project.workspaceId}`, project.workspaceName, '成员'],
    ['/personal-all', '个人所有', 'Skill'],
    ['/share-me', '分享给我的', 'Skill'],
  ] as const) {
    await test.step(title, async () => {
      await page.setViewportSize({ width: path === '/square' ? 2048 : 880, height: 660 });
      await page.goto(path);
      const heading = page.getByRole('heading', { name: title, exact: true });
      await expect(heading).toBeVisible();
      const section = heading.locator('xpath=ancestor::section[1]');
      const tabs = section.getByRole('tablist');
      const panel = section.getByRole('tabpanel');
      await expect(panel).toHaveCSS('overflow-y', 'auto');
      await expect(panel).toHaveCSS('scrollbar-width', 'thin');
      expect(await panel.evaluate(element => {
        const bounds = element.getBoundingClientRect();
        const frame = element.closest('main')!.getBoundingClientRect();
        return { rightInset: frame.right - bounds.right, bottomInset: frame.bottom - bounds.bottom };
      })).toEqual({ rightInset: 0, bottomInset: 10 });
      await panel.evaluate(element => {
        // Supply overflow independently of the resource data returned on each route.
        const spacer = document.createElement('div');
        spacer.style.paddingTop = '100vh';
        const tail = document.createElement('span');
        tail.textContent = '列表末尾';
        spacer.append(tail);
        element.append(spacer);
      });
      const headerTop = await heading.evaluate(element => element.getBoundingClientRect().top);
      const tabsTop = await tabs.evaluate(element => element.getBoundingClientRect().top);
      const search = section.getByTestId('community-resource-filters');
      const searchTop = path === '/square' ? (await search.boundingBox())?.y : undefined;

      await panel.hover();
      await page.mouse.wheel(0, 240);
      await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      expect(await heading.evaluate(element => element.getBoundingClientRect().top)).toBe(headerTop);
      expect(await tabs.evaluate(element => element.getBoundingClientRect().top)).toBe(tabsTop);
      if (path === '/square') expect((await search.boundingBox())?.y).toBe(searchTop);
      expect(await page.locator('.entry-main--scroll').evaluate(element => element.scrollTop)).toBe(0);

      await panel.press('End');
      await expect(panel.getByText('列表末尾', { exact: true })).toBeInViewport();
      await tabs.getByRole('tab', { name: nextTab, exact: true }).click();
      await expect(panel.getByText('列表末尾', { exact: true })).toHaveCount(0);
      expect(await panel.evaluate(element => element.scrollTop)).toBe(0);
    });
  }
});
