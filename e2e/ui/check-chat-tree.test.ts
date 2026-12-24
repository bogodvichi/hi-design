import { test, expect } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { T } from '@/timeouts';
import { join } from 'node:path';

test.use({ locale: 'zh-CN', viewport: { width: 1310, height: 960 }, deviceScaleFactor: 2 });
test('image path in a completed conversation', async ({ page }) => {
  test.setTimeout(T.xlong);
  const root = process.env.FRONTEND;
  const label = process.env.CASE || 'installed';
  await applyStandardMocks(page);
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {value: {
    writeText: async (text: string) => sessionStorage.setItem('copied', text),
  }}));
  const id = 'tree-test';
  const api = '/api/projects/' + id;
  const res = await page.request.post('/api/projects', { data: {id, name: '圣诞树', metadata: {kind: 'prototype'}, skillId:null, designSystemId:null} });
  expect(res.ok()).toBeTruthy();
  const {conversationId} = await res.json();
  const detail = await (await page.request.get(api)).json();
  const dir = detail.resolvedDir ?? detail.project?.resolvedDir;
  expect(dir).toBeTruthy();
  const path = dir + '/christmas-tree.png';
  const files = [
    {name:'christmas-tree.png', content:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5W6McAAAAASUVORK5CYII=', encoding:'base64'},
    {name:'christmas-tree.svg', content:'<svg xmlns="http://www.w3.org/2000/svg"/>'},
    {name:'christmas-tree.html', content:'<html><body>Tree</body></html>'},
  ];
  for (const data of files) expect((await page.request.post(api+'/files',{data})).ok()).toBeTruthy();
  const content = process.env.MINIMAL ? '`' + path + '`' : [
    '交付文件（均位于任务目录）：', '',
    '- `christmas-tree.png` — 800×1000 位图图片',
    '- `christmas-tree.svg` — 矢量原图（可无损缩放、二次编辑）',
    '- `christmas-tree.html` — 预览页面', '',
    '完整路径：  ', '`' + path + '`',
  ].join('\n');
  const msg = await page.request.put(api+'/conversations/'+conversationId+'/messages/assistant-img',{data:{
    role:'assistant', content, runStatus:'succeeded', events:[{kind:'text',text:content}], createdAt:Date.now()-1000,
  }});
  expect(msg.ok()).toBeTruthy();
  const url = '/projects/'+id+'/conversations/'+conversationId;
  if (root) {
    await page.route('**/_next/static/**', route=>route.fulfill({path:join(root, new URL(route.request().url()).pathname.slice(7))}));
    await page.route('**'+url, route=>route.fulfill({path:join(root,'server/app/index.html')}));
  }
  await page.goto(url, {waitUntil:'domcontentloaded'});
  const chat = page.locator('.msg.assistant .prose-block').last();
  await expect(chat).toContainText('christmas-tree.png', { timeout:T.long });
  await expect(page.getByTestId('file-workspace')).toBeVisible();
  const later = page.getByRole('button',{name:'稍后再说'});
  if (await later.isVisible()) await later.click();
  await expect(page.getByRole('dialog',{name:'新手引导'})).toBeHidden();
  await chat.screenshot({path:process.env.SHOTS+'/'+label+'-tree.png'});
  const links = chat.getByRole('link', { name: 'christmas-tree.png',exact:true});
  console.log(label, 'absolute path displayed:',(await chat.innerText()).includes(path),'PNG links:',await links.count());
  expect(await chat.innerText()).not.toContain(path);
  await expect(links).toHaveCount(process.env.MINIMAL ? 1 : 2);
  if (!process.env.MINIMAL) {
    for (const name of ['christmas-tree.svg', 'christmas-tree.html']) await expect(chat.getByRole('link',{name,exact:true})).toBeVisible();
  }
  const link=links.last();
  await link.hover();
  await expect(page.getByRole('tooltip')).toHaveText(path);
  await link.locator('..').locator('button').click();
  await expect.poll(()=> page.evaluate(()=>sessionStorage.getItem('copied'))).toBe(path);
  await link.click();
  await expect(page.getByRole('tab',{name:/christmas-tree\.png/i})).toHaveAttribute('aria-selected','true');
  const image = page.locator('.image-viewer img:visible').first();
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
});
