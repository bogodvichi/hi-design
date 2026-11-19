import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { T } from '@/timeouts';

test('[P1] project library supports local materials and responsive file operations', async ({ page }, testInfo) => {
  test.setTimeout(T.xlong);
  await applyStandardMocks(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const workspace = {
    workspaceId: 'library-preview-workspace', workspaceName: '设计协作项目', workspaceType: 'team',
    workspaceMemberId: 'library-preview-member', role: 'owner', memberStatus: 'active', lifecycleState: 'active',
    billingState: 'active', planId: 'team_plus',
    seatSummary: { seatLimit: 5, usedSeats: 2, availableSeats: 3, isSeatFull: false },
    permissions: { canInviteMembers: true, canManageBilling: true, canViewWorkspaceSettings: true, canManageSharedResources: true, canShareProjects: true, canWriteSyncedFiles: true },
  };
  await page.addInitScript(({ workspaceId, workspaceMemberId }) => {
    sessionStorage.setItem('od.workspaceSelection.v1', JSON.stringify({ workspaceId, workspaceMemberId }));
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  }, workspace);
  await page.route('**/api/integrations/vela/status*', route => route.fulfill({ json: {
    loggedIn: true, loginInFlight: false, profile: 'test',
    user: { id: 'library-preview-user', email: 'library@example.test', name: '设计成员', plan: 'team_plus' },
    account: { plan: 'team_plus', balanceUsd: '0.00' },
  } }));
  await page.route('**/api/workspace/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/workspace/directory') return route.fulfill({ json: { items: [workspace], activeWorkspaceId: null } });
    if (path === '/api/workspace/context' || path === '/api/workspace/active') return route.fulfill({ json: { context: workspace } });
    if (path === '/api/workspace/projects/team') return route.fulfill({ json: { projects: [] } });
    if (path === '/api/workspace/billing') return route.fulfill({ json: { summary: null, workspaceBalance: null } });
    return route.fallback();
  });
  await page.route('**/api/hdw/api/team/**/member/*', route => route.fulfill({ json: { code: 0, data: { workspace_member_id: workspace.workspaceMemberId, role: 'owner' } } }));
  await page.route('**/api/hdw/api/folder/list?**', route => route.fulfill({ json: { code: 0, data: { folders: [] } } }));
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(`/team/${workspace.workspaceId}/library`);
  const panel = page.getByTestId('workspace-library-panel');
  await expect(panel).toBeVisible();
  const header = page.locator('section[aria-labelledby="team-space-title"] header');
  await expect(header.getByRole('button', { name: '新建文件夹', exact: true })).toBeEnabled();
  await expect(panel.getByRole('navigation', { name: '当前位置' })).toHaveCount(0);
  await expect(panel.getByRole('table')).toBeVisible();
  await expect(panel.getByRole('button', { name: '项目协作流程.svg', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '上传资料', exact: true })).toHaveCount(1);
  const uploadStyle = await header.getByRole('button', { name: '上传资料', exact: true }).evaluate(button => {
    const style = getComputedStyle(button);
    return { height: style.height, radius: style.borderRadius, fontSize: style.fontSize };
  });
  await expect(panel.getByRole('columnheader').filter({ has: panel.getByRole('button', { name: '按类型筛选' }) })).toBeVisible();

  await page.getByRole('tab', { name: '任务', exact: true }).click();
  await expect(header.getByRole('button', { name: '新建任务', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '上传资料', exact: true })).toHaveCount(0);
  expect(await header.getByRole('button', { name: '新建任务', exact: true }).evaluate(button => {
    const style = getComputedStyle(button);
    return { height: style.height, radius: style.borderRadius, fontSize: style.fontSize };
  })).toEqual(uploadStyle);
  await page.getByRole('tab', { name: '资料库', exact: true }).click();
  await header.getByRole('button', { name: '新建文件夹', exact: true }).click();
  await page.getByRole('dialog').getByLabel('文件夹名称').fill('集成测试资料');
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
  await expect(panel.getByRole('button', { name: '集成测试资料', exact: true })).toBeVisible();

  await header.getByRole('button', { name: '上传资料', exact: true }).click();
  await page.getByRole('dialog').getByLabel('选择文件', { exact: true }).setInputFiles([
    { name: 'uploaded-role-collaboration-and-flow.md', mimeType: 'text/markdown', buffer: Buffer.from('# 协作流程\n\n项目结论：以设计评审为阶段依据。') },
    { name: 'uploaded-memory-management-analysis.md', mimeType: 'text/markdown', buffer: Buffer.from('# 上下文管理\n\n保留已确认的项目结论。') },
    { name: 'platform-knowledge-layer.md', mimeType: 'text/markdown', buffer: Buffer.from('# 设计资料\n\n项目级资料集中管理。') },
    { name: 'uploaded-component-mapping-system.md', mimeType: 'text/markdown', buffer: Buffer.from('# 组件映射\n\n组件命名与使用约定。') },
    { name: 'product-workflow-skill.zip', mimeType: 'application/zip', buffer: Buffer.from('preview file') },
  ]);
  await page.getByRole('dialog').getByRole('button', { name: '添加', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'uploaded-role-collaboration-and-flow.md', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '添加链接', exact: true }).click();
  await page.getByRole('dialog').getByLabel('资料名称').fill('Pixso · 项目设计稿');
  await page.getByRole('dialog').getByRole('textbox', { name: '链接地址' }).fill('https://pixso.cn/');
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '生成修改记录', exact: true }).click();
  await page.getByRole('dialog').getByLabel('本次修改与结论').fill('完成项目资料库的文件分类与操作设计，统一项目设计资料的沉淀入口。');
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
  await expect(panel.getByText('置顶', { exact: true })).toBeVisible();
  await page.locator('.od-toast-close').evaluateAll(buttons => buttons.forEach(button => (button as HTMLButtonElement).click()));
  const uploadedRow = panel.getByRole('row').filter({ has: panel.getByRole('button', { name: 'uploaded-role-collaboration-and-flow.md', exact: true }) });
  for (const name of ['添加到任务', '查看', '操作 uploaded-role-collaboration-and-flow.md']) {
    await expect(uploadedRow.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await uploadedRow.getByRole('button', { name: '操作 uploaded-role-collaboration-and-flow.md', exact: true }).click();
  for (const name of ['重命名', '删除', '下载', '移动到']) {
    await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await page.getByRole('searchbox').fill('阶段依据');
  await expect(panel.getByRole('button', { name: 'uploaded-role-collaboration-and-flow.md', exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'uploaded-memory-management-analysis.md', exact: true })).toHaveCount(0);
  await page.getByRole('searchbox').clear();
  await uploadedRow.getByRole('button', { name: '查看', exact: true }).click();
  await expect(page.getByRole('dialog').getByText(/项目结论：以设计评审/)).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click();

  await panel.getByRole('checkbox', { name: '选择 uploaded-role-collaboration-and-flow.md', exact: true }).check();
  await panel.getByRole('toolbar', { name: '已选择 1 项' }).getByRole('button', { name: '移动到', exact: true }).click();
  await page.getByRole('dialog').getByRole('combobox').selectOption({ label: '集成测试资料' });
  await page.getByRole('dialog').getByRole('button', { name: '保存', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'uploaded-role-collaboration-and-flow.md', exact: true })).toBeVisible();
  await expect(uploadedRow).toHaveAttribute('data-depth', '1');
  await expect(panel.getByRole('navigation', { name: '当前位置' })).toHaveCount(0);
  await panel.getByRole('checkbox', { name: '选择 uploaded-role-collaboration-and-flow.md', exact: true }).check();
  await panel.getByRole('toolbar', { name: '已选择 1 项' }).getByRole('button', { name: '删除', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: '删除', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'uploaded-role-collaboration-and-flow.md', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: '回收站', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('.od-toast-close').evaluateAll(buttons => buttons.forEach(button => (button as HTMLButtonElement).click()));
  await page.setViewportSize({ width: 720, height: 900 });
  await expect.poll(() => panel.evaluate(element => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
  await header.getByRole('button', { name: '上传资料', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: '选择文件夹', exact: true })).toBeInViewport();
  await testInfo.attach('browser-console', { body: JSON.stringify(consoleErrors), contentType: 'application/json' });
  expect(errors).toEqual([]);
});
