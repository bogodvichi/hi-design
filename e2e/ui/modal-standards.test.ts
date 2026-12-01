import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { AMR_PERSONAL_WORKSPACE_ITEM, mockAmrPersonalWorkspace } from '@/playwright/amr';
import type { Locator } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await applyStandardMocks(page);
  await mockAmrPersonalWorkspace(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
});

async function expectSmallModal(modal: Locator) {
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('button')).toHaveCount(2);
  await expect(modal).toHaveCSS('width', '360px');
  const style = await modal.evaluate((element) => {
    const buttons = Array.from(element.querySelectorAll('button'));
    const result = buttons.map((button) => {
      const css = getComputedStyle(button);
      return [css.width, css.height, css.borderRadius];
    });
    const form = element.querySelector('form')!;
    return {
      equalButtons: result[0]?.every((value, index) => value === result[1]?.[index]),
      height: result[0]?.[1],
      radius: parseFloat(result[0]?.[2] ?? '0'),
      dividers: Array.from(form.children).some((part) => {
        const css = getComputedStyle(part);
        return parseFloat(css.borderTopWidth) > 0 || parseFloat(css.borderBottomWidth) > 0;
      }),
      backdrop: getComputedStyle(element, '::backdrop').backdropFilter,
    };
  });
  expect(style).toMatchObject({ equalButtons: true, height: '36px', dividers: false, backdrop: 'none' });
  expect(style.radius).toBeGreaterThanOrEqual(18);
}

test('[P2] personal folders use the same compact Modal for create and delete', async ({ page }, testInfo) => {
  await page.route('**/api/workspace/directory', (route) => route.fulfill({ json: {
    items: [{ ...AMR_PERSONAL_WORKSPACE_ITEM, isDefaultTeam: true }],
    activeWorkspaceId: AMR_PERSONAL_WORKSPACE_ITEM.workspaceId,
  } }));
  const folder = { folder_id: 'modal-fixture', folder_name: '示例文件夹', project_count: 0, subfolder_count: 0 };
  await page.route('**/api/folders?*', (route) => route.fulfill({ json: { code: 0, data: { folders: [folder] } } }));
  await page.route('**/api/folders/root/projects?*', (route) => route.fulfill({ json: { code: 0, data: { projects: [] } } }));
  await page.route('**/api/folders/modal-fixture?*', (route) => {
    expect(route.request().method()).toBe('PATCH');
    folder.folder_name = route.request().postDataJSON().folder_name;
    return route.fulfill({ json: { code: 0, data: folder } });
  });
  await page.goto('/personal-all');

  const trigger = page.getByRole('button', { name: '新建文件夹', exact: true });
  await trigger.click();
  const create = page.getByRole('dialog', { name: '新建文件夹', exact: true });
  await expectSmallModal(create);
  const input = create.getByRole('textbox', { name: '名称' });
  const submit = create.getByRole('button', { name: '创建', exact: true });
  await expect(input).toBeFocused();
  await expect(submit).toBeDisabled();
  await input.fill('新文件夹');
  await expect(submit).toBeEnabled();
  await expect(submit).toHaveCSS('background-color', 'rgb(32, 32, 32)');
  await page.screenshot({ path: testInfo.outputPath('modal-create-folder.png') });
  await page.mouse.click(12, 12);
  await expect(create).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(create).toBeHidden();
  await expect(trigger).toBeFocused();

  const card = page.locator('article[title="示例文件夹"]');
  await card.hover();
  await card.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: /^删除/ }).click();
  const remove = page.getByRole('alertdialog', { name: '删除文件夹' });
  await expectSmallModal(remove);
  await expect(remove).toContainText('示例文件夹');
  await expect(remove.getByRole('button', { name: '取消' })).toBeFocused();
  await expect(remove.getByRole('button', { name: '删除', exact: true })).toHaveCSS('background-color', 'rgb(32, 32, 32)');
  await page.screenshot({ path: testInfo.outputPath('modal-delete-folder.png') });
  await remove.getByRole('button', { name: '取消' }).click();
  await expect(remove).toBeHidden();
  await expect(card).toBeVisible();

  await card.hover();
  await card.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: '重命名' }).click();
  const rename = page.getByRole('dialog', { name: /重命名/ });
  await expectSmallModal(rename);
  await expect(rename.getByRole('button', { name: '保存' })).toBeDisabled();
  await rename.getByRole('textbox', { name: '名称' }).fill('改名后的文件夹');
  await rename.getByRole('textbox', { name: '名称' }).press('Enter');
  await expect(rename).toBeHidden();
  await expect(page.locator('article[title="改名后的文件夹"]')).toBeVisible();
});

test('[P2] a published template opens the compact unpublish Modal', async ({ page }, testInfo) => {
  const name = 'modal-template';
  let unpublished = false;
  await page.route('**/api/marketplaces/hdw-community/plugins**', (route) => route.fulfill({
    json: { plugins: [{ name, title: '公共组件文案数据', description: '示例模板', version: '1.0.0',
      ...(unpublished ? { deletedAt: '2026-01-01T00:00:00Z' } : {}),
    }] },
  }));
  await page.route(`**/api/marketplaces/hdw-community/plugins/${name}/unpublish`, async (route) => {
    expect(route.request().method()).toBe('POST');
    unpublished = true;
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/my-publishes');
  const card = page.locator(`[data-plugin-name="${name}"]`);
  async function openUnpublish() {
    await card.hover();
    await card.getByRole('button', { name: '更多操作' }).click();
    await page.getByRole('menuitem', { name: '取消发布', exact: true }).click();
  }
  await openUnpublish();

  const modal = page.getByRole('alertdialog', { name: '取消发布' });
  await expectSmallModal(modal);
  await expect(modal).toContainText('可重新发布');
  await expect(modal.getByRole('button', { name: '下架' })).toHaveCSS('color', 'rgb(255, 255, 255)');
  await page.screenshot({ path: testInfo.outputPath('modal-unpublish-template.png') });
  await modal.getByRole('button', { name: '返回' }).click();
  await expect(modal).toBeHidden();
  expect(unpublished).toBe(false);

  await openUnpublish();
  const result = page.waitForResponse(response => response.url().endsWith(`/${name}/unpublish`));
  await modal.getByRole('button', { name: '下架' }).click();
  expect((await result).ok()).toBe(true);
  await expect(modal).toBeHidden();
  await expect(card.getByText('未发布', { exact: true })).toBeVisible();
});
