import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { WORKSPACE_LIBRARY_MAX_BYTES, workspaceLibraryKind, type WorkspaceLibraryBatchResponse, type WorkspaceLibraryMaterial, type WorkspaceLibraryOperation } from '@open-design/contracts';
import type { Locator } from '@playwright/test';
import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { T } from '@/timeouts';

test('[P1] project library uploads, searches and manages materials across reloads', async ({ page, toolsDev }, testInfo) => {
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
    if (window !== window.top) return;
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

  const libraryPath = `/api/hdw/api/workspaces/${workspace.workspaceId}/library`;
  const materialDefaults = {
    workspaceId: workspace.workspaceId,
    ownerId: workspace.workspaceMemberId,
    updatedBy: '设计成员',
    updatedAt: 1_700_000_000_000,
    parentId: null,
    size: 0,
    permissions: { download: true, reference: true, rename: true, move: true, delete: true },
  };
  const revisionText = '# 修改记录\n\n| 时间 | 人员 | 具体事项 |\n| --- | --- | --- |\n| 2026-11-23 08:00:00 | 设计成员 | 创建项目 |\n';
  const taskId = 'library-html-runtime';
  const task = await page.request.post('/api/projects', { data: { id: taskId, name: 'Library HTML runtime' } });
  expect(task.ok()).toBe(true);
  const runtime = '.od-resources/fixture';
  const staged = join(toolsDev.dataDir, 'projects', taskId, runtime);
  await mkdir(staged, { recursive: true });
  await Promise.all([
    writeFile(join(staged, 'runtime.js'), `document.querySelector('h1').textContent = '告警查询';`),
    writeFile(join(staged, 'theme.css'), 'h1 { color: rgb(24, 65, 38); }'),
  ]);
  const bound = await page.request.post(`/api/projects/${taskId}/dependencies`, { data: { root: runtime, files: ['runtime.js', 'theme.css'] } });
  expect(bound.ok()).toBe(true);
  const entry = await page.request.post(`/api/projects/${taskId}/files`, { data: {
    name: 'index.html',
    content: `<!doctype html><link rel="stylesheet" href="${runtime}/theme.css"><h1>{{ title }}</h1><script src="${runtime}/runtime.js"></script>`,
  } });
  expect(entry.ok()).toBe(true);
  const exported = await page.request.post(`/api/projects/${taskId}/export/html`, { data: { fileName: 'index.html' } });
  expect(exported.ok(), await exported.text()).toBe(true);
  const html = await exported.text();
  const moduleEntry = 'prototype/index.html';
  const moduleHtml = '<div id="app"></div><script type="module" src="./src/app.js"></script>';
  const scopePath = `/api/projects/${taskId}/preview/library-test`;
  await page.route(`**/api/projects/${taskId}/collab/status`, route => route.fulfill({ json: { publishedVersion: 2, materializedVersion: 2 } }));
  await page.route(`**/api/projects/${taskId}/preview-url?*`, route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('file') !== moduleEntry || params.get('publishedVersion') !== '2') return route.fallback();
    return route.fulfill({ json: {
      file: moduleEntry, url: `${scopePath}/${moduleEntry}`, iframeSandbox: 'allow-scripts', expiresAt: Date.now() + T.xlong,
    } });
  });
  await page.route(`**${scopePath}/${moduleEntry}`, route => route.fulfill({ body: moduleHtml, contentType: 'text/html; charset=utf-8' }));
  await page.route(`**${scopePath}/prototype/src/app.js`, route => route.fulfill({
    body: `const button = document.createElement('button');
      button.textContent = '打开原型';
      button.addEventListener('click', () => { button.textContent = '原型已打开'; });
      document.querySelector('#app').append(button);`,
    contentType: 'text/javascript; charset=utf-8', headers: { 'access-control-allow-origin': '*' },
  }));
  const materials = new Map<string, { item: WorkspaceLibraryMaterial; content?: string }>([
    ['revision', {
      item: { ...materialDefaults, id: 'revision', name: '修改记录.md', kind: 'document', pinned: true,
        mime: 'text/markdown', size: Buffer.byteLength(revisionText), indexStatus: 'ready',
        permissions: { ...materialDefaults.permissions, rename: false, move: false, delete: false } },
      content: revisionText,
    }],
    ['review', { item: { ...materialDefaults, id: 'review', name: '项目评审', kind: 'folder' } }],
    ['html', { item: { ...materialDefaults, id: 'html', name: 'index.html', kind: workspaceLibraryKind('index.html'), mime: 'text/html', size: Buffer.byteLength(html), taskFile: { taskId, path: 'index.html' } }, content: html }],
    ['module-html', { item: { ...materialDefaults, id: 'module-html', name: '原型入口.html', kind: 'website', mime: 'text/html',
      size: Buffer.byteLength(moduleHtml), taskFile: { taskId, path: moduleEntry } }, content: moduleHtml }],
  ]);
  await page.route(`**${libraryPath}**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const query = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const list = () => [...materials.values()].map(({ item, content }) => ({
      ...item, matchesQuery: [item.name, item.url, content].some(value => value?.toLowerCase().includes(query)),
    }));
    if (url.pathname === libraryPath && request.method() === 'GET') {
      return route.fulfill({ json: { items: list() } });
    }
    if (url.pathname === `${libraryPath}/batch` && request.method() === 'POST') {
      const body = request.postDataBuffer();
      const contentType = request.headers()['content-type'];
      if (!body || !contentType?.startsWith('multipart/form-data;')) {
        return route.fulfill({ status: 400, json: { error: 'INVALID_REQUEST' } });
      }
      const form = await new Request(request.url(), {
        method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(body),
      }).formData();
      const operations = JSON.parse(String(form.get('operations'))) as WorkspaceLibraryOperation[];
      for (const operation of operations) {
        const existing = materials.get(operation.id);
        if (operation.action === 'create') {
          const item = { ...materialDefaults, id: operation.id, name: operation.name, parentId: operation.parentId };
          if (operation.kind === 'folder') materials.set(item.id, { item: { ...item, kind: 'folder' } });
          else if (operation.kind === 'link' && operation.url) {
            materials.set(item.id, { item: { ...item, kind: 'website', url: operation.url } });
          } else {
            const file = form.get(operation.fileKey ?? '');
            if (!(file instanceof File) || file.name !== operation.name) {
              return route.fulfill({ status: 400, json: { error: 'INVALID_REQUEST' } });
            }
            materials.set(item.id, {
              item: { ...item, kind: workspaceLibraryKind(item.name), mime: file.type, size: file.size, indexStatus: 'ready' },
              content: await file.text(),
            });
          }
        } else if (operation.action === 'move' && existing) existing.item.parentId = operation.parentId;
        else if (operation.action === 'delete' && existing) materials.delete(operation.id);
        else return route.fulfill({ status: 400, json: { error: 'INVALID_REQUEST' } });
      }
      return route.fulfill({ json: {
        items: list(), results: operations.map(operation => ({ id: operation.id, ok: true })),
      } satisfies WorkspaceLibraryBatchResponse });
    }
    const contentPath = url.pathname.slice(libraryPath.length).match(/^\/([^/]+)\/content$/);
    if (contentPath && request.method() === 'GET') {
      const material = materials.get(decodeURIComponent(contentPath[1]!));
      if (material?.content !== undefined) return route.fulfill({ body: material.content, contentType: material.item.mime ?? 'text/plain' });
    }
    return route.fulfill({ status: 404, json: { error: 'NOT_FOUND' } });
  });

  function waitForLibraryResponse(method: 'GET' | 'POST', path: string, query?: string) {
    return page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === method && url.pathname === path
        && (query === undefined || url.searchParams.get('q') === query);
    });
  }

  const dialog = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  async function submitBatch(button: Locator, count: number): Promise<WorkspaceLibraryMaterial[]> {
    const saved = waitForLibraryResponse('POST', `${libraryPath}/batch`);
    await button.click();
    const response = await saved;
    expect(response.ok()).toBe(true);
    const { items, results } = await response.json() as WorkspaceLibraryBatchResponse;
    expect(results).toHaveLength(count);
    expect(results.every(result => result.ok)).toBe(true);
    await expect(dialog).toBeHidden();
    return items;
  }

  const errors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 960 });
  const opened = waitForLibraryResponse('GET', libraryPath, '');
  await page.goto(`/team/${workspace.workspaceId}/library`);
  expect((await opened).ok()).toBe(true);
  const panel = page.getByTestId('workspace-library-panel');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'index.html', exact: true }).click();
  const previewHeader = dialog.locator('.ds-modal > header');
  await expect(previewHeader).toHaveCSS('background-color', 'rgb(250, 250, 250)');
  await expect(previewHeader.locator('[data-dialog-part="title"]')).toHaveText('index.html');
  await expect(dialog.locator('iframe[title="index.html"]')).toHaveAttribute('sandbox', 'allow-scripts');
  const htmlPreview = dialog.frameLocator('iframe[title="index.html"]');
  await expect(htmlPreview.getByRole('heading')).toHaveText('告警查询');
  await expect(htmlPreview.getByRole('heading')).toHaveCSS('color', 'rgb(24, 65, 38)');
  await testInfo.attach('library-material-detail', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
  const htmlRow = panel.getByRole('row').filter({ has: page.getByRole('button', { name: 'index.html', exact: true }) });
  await expect(htmlRow.getByRole('img', { name: '设计文件引用' })).toBeVisible();
  await expect(htmlRow.getByText('已更新', { exact: false })).toHaveCount(0);
  const referencedHtml = materials.get('html')!;
  referencedHtml.item.taskFile!.updatedAt = Date.parse('2026-12-01T07:34:30Z');
  referencedHtml.content = '<h1>新版告警查询</h1>';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(htmlRow.getByText('已更新：2026/12/01 15:34:30', { exact: true })).toHaveCSS('color', 'rgb(58, 140, 84)');
  await testInfo.attach('library-reference-update', { body: await page.screenshot(), contentType: 'image/png' });
  await htmlRow.getByRole('button', { name: 'index.html', exact: true }).click();
  await expect(htmlPreview.getByRole('heading')).toHaveText('新版告警查询');
  await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
  const moduleLoaded = page.waitForResponse(response => new URL(response.url()).pathname === `${scopePath}/prototype/src/app.js`);
  await panel.getByRole('button', { name: '原型入口.html', exact: true }).click();
  expect((await moduleLoaded).ok()).toBe(true);
  const modulePreview = dialog.frameLocator('iframe[title="原型入口.html"]');
  const launchPrototype = modulePreview.getByRole('button', { name: '打开原型' });
  await expect(launchPrototype).toBeVisible();
  await launchPrototype.click();
  await expect(modulePreview.getByRole('button', { name: '原型已打开' })).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
  const header = page.locator('section[aria-labelledby="team-space-title"] header');
  await expect(header.getByRole('button', { name: '新建文件夹', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('navigation', { name: '当前位置' })).toHaveCount(0);
  await expect(panel.getByRole('table')).toBeVisible();
  const revisionRow = panel.getByRole('row').filter({ has: page.getByRole('button', { name: '修改记录.md', exact: true }) });
  await expect(revisionRow.getByText('置顶', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '上传资料', exact: true })).toHaveCount(1);
  const uploadStyle = await header.getByRole('button', { name: '上传资料', exact: true }).evaluate(button => {
    const style = getComputedStyle(button);
    return { height: style.height, radius: style.borderRadius, fontSize: style.fontSize };
  });
  await expect(panel.getByRole('columnheader').filter({ has: page.getByRole('button', { name: '按类型筛选' }) })).toBeVisible();

  await page.getByRole('tab', { name: '任务', exact: true }).click();
  await expect(header.getByRole('button', { name: '新建任务', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '上传资料', exact: true })).toHaveCount(0);
  expect(await header.getByRole('button', { name: '新建任务', exact: true }).evaluate(button => {
    const style = getComputedStyle(button);
    return { height: style.height, radius: style.borderRadius, fontSize: style.fontSize };
  })).toEqual(uploadStyle);
  const returnedToLibrary = waitForLibraryResponse('GET', libraryPath, '');
  await page.getByRole('tab', { name: '资料库', exact: true }).click();
  expect((await returnedToLibrary).ok()).toBe(true);
  await header.getByRole('button', { name: '上传资料', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('combobox')).toHaveAttribute('title', '资料库（根目录）');
  await expect(page.getByRole('dialog').locator('[data-dialog-part=header]')).not.toContainText('每次最多');
  await expect(page.getByRole('dialog')).not.toContainText('目录可不选');
  const maxMiB = WORKSPACE_LIBRARY_MAX_BYTES / 1024 ** 2;
  await expect(dialog.getByText(`每次上传合计不超过 ${maxMiB} MB，不限文件数量`, { exact: false })).toBeVisible();
  await expect(page.getByRole('dialog').getByRole('button', { name: '新建文件夹', exact: true })).toHaveCount(0);
  await page.getByRole('dialog').getByRole('combobox', { name: '存放位置', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('tree', { name: '存放位置', exact: true })).toBeVisible();
  await testInfo.attach('library-location-tree', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('dialog').getByRole('button', { name: '在「项目评审」下新建文件夹', exact: true }).click();
  await page.getByRole('dialog').getByLabel('文件夹名称').fill('集成测试资料');
  await page.getByRole('dialog').getByRole('button', { name: '创建并选中', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('tree')).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('combobox')).toHaveAttribute('title', '项目评审 / 集成测试资料');
  const folderItems = await submitBatch(dialog.getByRole('button', { name: '添加', exact: true }), 1);
  const folder = folderItems.find(item => item.name === '集成测试资料');
  expect(folder).toMatchObject({ kind: 'folder', parentId: 'review' });
  await expect(panel.getByRole('button', { name: '集成测试资料', exact: true })).toBeVisible();

  const uploadedName = '评审结论.md';
  const otherName = '项目背景.md';
  const uploadedBody = '# 协作流程\n\n项目结论：以设计评审为阶段依据。';
  const uploadedRow = panel.getByRole('row').filter({ has: page.getByRole('button', { name: uploadedName, exact: true }) });
  const uploadedButton = uploadedRow.getByRole('button', { name: uploadedName, exact: true });
  await header.getByRole('button', { name: '上传资料', exact: true }).click();
  await dialog.getByLabel('选择文件', { exact: true }).setInputFiles([
    { name: uploadedName, mimeType: 'text/markdown', buffer: Buffer.from(uploadedBody) },
    { name: otherName, mimeType: 'text/markdown', buffer: Buffer.from('# 项目背景\n\n保留已确认的项目结论。') },
  ]);
  const files = await submitBatch(dialog.getByRole('button', { name: '添加', exact: true }), 2);
  const uploaded = files.find(item => item.name === uploadedName);
  expect(uploaded).toMatchObject({ kind: 'document', parentId: null, size: Buffer.byteLength(uploadedBody) });
  await expect(uploadedButton).toHaveText('评审结论');
  await expect(panel.getByRole('button', { name: otherName, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '更多操作', exact: true })).toHaveCount(0);
  const search = page.getByRole('searchbox', { name: '搜索资料' });
  const searched = waitForLibraryResponse('GET', libraryPath, '阶段依据');
  await search.fill('阶段依据');
  expect((await searched).ok()).toBe(true);
  await expect(panel.getByRole('button', { name: otherName, exact: true })).toHaveCount(0);
  for (const name of ['添加到任务', '查看', `操作 ${uploadedName}`]) {
    await expect(uploadedRow.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await uploadedRow.getByRole('button', { name: `操作 ${uploadedName}`, exact: true }).click();
  for (const name of ['重命名', '删除', '下载', '移动到']) {
    await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  }
  await page.keyboard.press('Escape');
  const cleared = waitForLibraryResponse('GET', libraryPath, '');
  await search.clear();
  expect((await cleared).ok()).toBe(true);
  await expect(panel.getByRole('button', { name: otherName, exact: true })).toBeVisible();
  const previewed = page.waitForEvent('requestfinished', {
    predicate: request => request.method() === 'GET'
      && new URL(request.url()).pathname === `${libraryPath}/${uploaded!.id}/content`,
  });
  await uploadedRow.getByRole('button', { name: '查看', exact: true }).click();
  const previewResponse = await (await previewed).response();
  expect(previewResponse?.ok()).toBe(true);
  await expect(dialog.getByText(uploadedBody, { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();

  await uploadedRow.getByRole('checkbox').check();
  await panel.getByRole('toolbar', { name: '已选择 1 项' }).getByRole('button', { name: '移动到', exact: true }).click();
  const moveButton = dialog.getByRole('button', { name: '移动', exact: true });
  const moveDialogBounds = await dialog.boundingBox();
  const moveButtonBounds = await moveButton.boundingBox();
  await dialog.getByRole('combobox', { name: /^存放位置/ }).click();
  await expect(dialog.getByRole('listbox')).toBeVisible();
  expect(await dialog.boundingBox()).toEqual(moveDialogBounds);
  expect(await moveButton.boundingBox()).toEqual(moveButtonBounds);
  await testInfo.attach('library-move-dropdown', { body: await page.screenshot(), contentType: 'image/png' });
  await dialog.getByRole('option', { name: '项目评审 / 集成测试资料', exact: true }).click();
  await expect(dialog.getByRole('listbox')).toBeHidden();
  expect(await dialog.boundingBox()).toEqual(moveDialogBounds);
  const moved = await submitBatch(moveButton, 1);
  expect(moved.find(item => item.id === uploaded!.id)?.parentId).toBe(folder!.id);
  const updatedToast = page.getByRole('status').filter({ hasText: '资料已更新' });
  const toastClose = updatedToast.locator('.od-toast-close');
  const successCloseBackground = 'color(srgb 0.176471 0.643137 0.305882 / 0.14)';
  await toastClose.hover();
  await expect(toastClose).toHaveCSS('background-color', successCloseBackground);
  await page.mouse.down();
  try {
    await expect(toastClose).toHaveCSS('background-color', successCloseBackground);
    const bottomInset = await toastClose.evaluate(button => {
      const toastBounds = button.closest('.od-toast')!.getBoundingClientRect();
      return toastBounds.bottom - button.getBoundingClientRect().bottom;
    });
    expect(bottomInset, 'The pressed close button should stay inside the toast').toBeGreaterThanOrEqual(0);
  } finally {
    await page.mouse.up();
  }
  await expect(updatedToast).toBeHidden();
  const reloaded = waitForLibraryResponse('GET', libraryPath, '');
  await page.reload();
  expect((await reloaded).ok()).toBe(true);
  await expect(uploadedButton).toBeVisible();
  await expect(uploadedRow).toHaveAttribute('data-depth', '2');
  await expect(panel.getByRole('navigation', { name: '当前位置' })).toHaveCount(0);
  await uploadedRow.getByRole('checkbox').check();
  await panel.getByRole('toolbar', { name: '已选择 1 项' }).getByRole('button', { name: '删除', exact: true }).click();
  const deleteDialog = page.getByRole('alertdialog', { name: '删除所选资料？' });
  await expect(deleteDialog.getByText(/永久删除 1 项资料/)).toBeVisible();
  const remaining = await submitBatch(deleteDialog.getByRole('button', { name: '删除', exact: true }), 1);
  expect(remaining.map(item => item.id)).not.toContain(uploaded!.id);
  await expect(uploadedButton).toHaveCount(0);
  await expect(page.getByRole('button', { name: '更多操作', exact: true })).toHaveCount(0);
  await page.locator('.od-toast-close').evaluateAll(buttons => buttons.forEach(button => (button as HTMLButtonElement).click()));
  await page.setViewportSize({ width: 720, height: 900 });
  await expect.poll(() => panel.evaluate(element => element.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
  await header.getByRole('button', { name: '上传资料', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: '选择文件夹', exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('button', { name: /拖拽文件或文件夹/ })).toBeInViewport();
  await testInfo.attach('library-upload-dialog', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('dialog').getByLabel('Pixso 地址', { exact: false }).fill('https://pixso.cn/design/library-preview');
  await page.getByRole('dialog').getByLabel('链接名称（选填）', { exact: true }).fill('Pixso 设计稿');
  await testInfo.attach('library-upload-pixso', { body: await page.screenshot(), contentType: 'image/png' });
  const linked = await submitBatch(dialog.getByRole('button', { name: '添加', exact: true }), 1);
  expect(linked.find(item => item.name === 'Pixso 设计稿')).toMatchObject({
    kind: 'website', url: 'https://pixso.cn/design/library-preview', parentId: null,
  });
  const reloadedAfterDelete = waitForLibraryResponse('GET', libraryPath, '');
  await page.reload();
  expect((await reloadedAfterDelete).ok()).toBe(true);
  await expect(panel.getByRole('button', { name: 'Pixso 设计稿', exact: true })).toBeVisible();
  await expect(uploadedButton).toHaveCount(0);
  await testInfo.attach('browser-console', { body: JSON.stringify(consoleErrors), contentType: 'application/json' });
  expect(errors).toEqual([]);
});
