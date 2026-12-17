import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import { clusterTest as test, expect } from '@/playwright/suite';
import { normalizePreviewCommentMarker, normalizePreviewCommentContentPoint, type PreviewCommentPosition } from '../../packages/contracts/src/api/comments.ts';
import { buildPreviewSelectionBridge } from '../../packages/preview-comments/src/selection.ts';

type Message = {
  type: string;
  position: PreviewCommentPosition;
  elementId: string;
  selector: string;
  locationKind?: string;
  hoverPoint?: { x: number; y: number };
};

// Use a new opaque origin and a JSON round trip. No saved DOM marker or browser
// cache may identify the element. Only the test knows the expected business item.
async function preview(page: Page) {
  const bridge = buildPreviewSelectionBridge(/^[a-z0-9-]+$/, { initialCommentMode: true, artifactSourceRevision: '100:abcd' });
  await page.setContent('<iframe sandbox="allow-scripts" width="900" height="600"></iframe>');
  const iframe = page.locator('iframe');
  const frame = page.frameLocator('iframe');
  async function render(markup: string, script = '') {
    const html = '<!doctype html><head><style>body{margin:12px}.probe{display:block;width:120px;height:48px}</style>'
      + bridge.style + '</head><body><main id="scope">' + markup + '</main>' + script + bridge.script + '</body>';
    await iframe.evaluate((el: HTMLIFrameElement, source) => new Promise<void>(resolve => {
      el.onload = () => resolve();
      el.srcdoc = source;
    }), html);
  }
  const receive = (type: string) => page.evaluate(type => new Promise<Message>(resolve => {
    function listener(event: MessageEvent) {
      if (event.source !== frames[0] || event.data?.type !== type) return;
      window.removeEventListener('message', listener);
      resolve(event.data);
    }
    window.addEventListener('message', listener);
  }), type);
  async function capture() {
    const response = receive('od:comment-target');
    await frame.locator('.probe').click({ modifiers: ['Alt'] });
    const saved = JSON.parse(JSON.stringify(await response)) as Message;
    const { x, y, width, height, pageId, pagePoint, contentPoint } = saved.position;
    const point = normalizePreviewCommentContentPoint(contentPoint);
    saved.position = { x, y, width, height, ...(pageId ? { pageId } : {}), ...(pagePoint ? { pagePoint } : {}),
      ...normalizePreviewCommentMarker(saved.position), ...(point ? { contentPoint: point } : {}) };
    return saved;
  }
  let id = 0;
  async function focus(saved: Message, readOnly = false, mountedOnly = false) {
    const response = receive('od:comment-focus-result');
    await iframe.evaluate((el: HTMLIFrameElement, message) => el.contentWindow!.postMessage(message, '*'),
      { ...saved, type: 'od:comment-focus', requestId: String(++id), commentId: 'one', readOnly, mountedOnly });
    return response;
  }
  async function verify(saved: Message) {
    const result = await focus(saved);
    expect(result.locationKind).toBe('exact');
    if (saved.position.anchorId) expect(result.position.anchorId).toBe(saved.position.anchorId);
    const hit = await frame.locator('.probe').evaluate((el, point) => {
      const node = document.elementFromPoint(point!.x, point!.y);
      return el === node || el.contains(node);
    }, result.hoverPoint);
    expect(hit).toBe(true);
  }
  return { frame, render, capture, focus, verify, iframe };
}

const image = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22120%22 height=%2248%22%3E%3Crect width=%22120%22 height=%2248%22 fill=%22blue%22/%3E%3C/svg%3E';
const row = '<article data-id="A"><button class="probe">View</button></article>';
const other = '<article data-id="B"><button>View</button></article>';
const card = '<div id="board" class="probe"></div>';
const media = '<img class="probe" alt="Sea" src="' + image + '">';
const button = '<button class="probe" aria-label="View">View</button>';
const pad = '<div style="height:125px"></div>';
const scenarios: ReadonlyArray<readonly [string, string, string?, string?]> = [
  ['E01 stable id', '<p class="probe" id="greeting">Welcome</p>'],
  ['E02 M01 alt and embedded image', media],
  ['M05 base64 image', media.replace(image, 'data:image/svg+xml;base64,' + Buffer.from(decodeURIComponent(image.split(',')[1]!)).toString('base64'))],
  ['E03 title only', '<button class="probe" title="Back"></button>'],
  ['E04 aria label', '<button class="probe" aria-label="Close"></button>'],
  ['E05 aria labelledby', '<b id="caption">Close</b><button aria-labelledby="caption" class="probe"></button>'],
  ['E06 label', '<label>Search<input class="probe"></label>'],
  ['E07 placeholder', '<input placeholder="Find" class="probe">'],
  ['E08 different destinations', '<a href="/a" class="probe">Open</a><a href="/b">Open</a>',
    '<a href="/b">Open</a><a href="/a" class="probe">Open</a>'],
  ['E09 svg', '<svg class="probe"><title>Sound</title><rect width="120" height="48"/></svg>'],
  ['E10 nested icon', '<button class="probe" aria-label="Sound"><span><svg width="76" height="25"><rect width="72" height="25"/></svg></span></button>'],
  ['E11 chart area', '<div id="chart"><canvas class="probe"></canvas></div>'],
  ['E12 video', '<video poster="' + image + '" class="probe"></video>'],
  ['E13 background resource', '<div class="probe" style="background-image:url(' + image.replaceAll(' ', '%20') + ')"></div>'],
  ['E14 nested content', '<section><div class="probe"><div><span>Inside</span></div></div></section>'],
  ['E15 long selector', '<div>'.repeat(60) + button + '</div>'.repeat(60)],
  ['E16 G09 blank area', card, pad + card],
  ['R01 R02 R05 identical controls reordered', row + other, other + row],
  ['R03 insert', row, other + row],
  ['R04 remove preceding', other + row, row],
  ['R06 P14 deleted record', row + other, other, 'reject'],
  ['R07 duplicate local keys', '<div data-key="first">' + row + '</div><div data-key="last">' + row.replace('probe','peer') + '</div>',
    '<div data-key="last">' + row.replace('probe','peer') + '</div><div data-key="first">' + row + '</div>'],
  ['R08 same row and column in distinct tables',
    '<table id="a"><tr data-row-key="1"><td class="probe">View</td></tr></table><table id="b"><tr data-row-key="1"><td>View</td></tr></table>',
    '<table id="b"><tr data-row-key="1"><td>View</td></tr></table><table id="a"><tr data-row-key="1"><td class="probe">View</td></tr></table>'],
  ['R08 missing table with identical surviving peer',
    '<table id="a"><tr data-row-key="1"><td class="probe">View</td></tr></table>',
    '<table id="b"><tr data-row-key="1"><td>View</td></tr></table>', 'reject'],
  ['R12 ambiguous', '<button class="probe">Open</button><button>Open</button>', '', 'ambiguous'],
  ['F13 counter', '<button id="count" class="probe">Inbox 1</button>', '<button id="count" class="probe">Inbox 8</button>'],
  ['F13 price and time in a keyed record', row.replace('<button', '<span>10.00 10:00</span><button'),
    row.replace('<button', '<span>29.00 13:04</span><button')],
  ['M02 replaced image', media, media.replace('blue', 'green'), 'reject'],
  ['M03 repeated name', media + media.replace('probe', 'peer').replace('blue', 'green')],
  ['M04 same image in two products', row.replace('<button class="probe">View</button>', media) + other.replace('<button>View</button>', media.replace('probe','peer'))],
  ['M07 responsive source', media.replace('<img ', '<img srcset="' + image + ' 1x" ')],
  ['M08 lazy media', media.replace('<img ', '<img loading="lazy" ')],
  ['M09 failed resource', '<img class="probe" alt="Broken" src="data:image/png;base64,AA==">', '', 'reject'],
  ['M10 S10 rotating token', '<a class="probe" href="/view?id=2&token=PRIVATE">View</a>', '<a class="probe" href="/view?id=2&token=new">View</a>'],
  ['G03 grid', '<div style="display:grid;grid-template-columns:1fr 1fr">' + other + row + '</div>', '<div style="display:grid">' + other + row + '</div>'],
  ['G04 flex', '<div style="display:flex">' + other + row + '</div>', '<div style="display:flex;flex-wrap:wrap;width:120px">' + other + row + '</div>'],
  ['G05 insertion before', card, pad + card],
  ['G06 nested scroll', '<div style="height:200px;overflow:auto"><div style="height:120px;overflow:auto">' + pad + pad + row + '</div></div>'],
  ['G07 sticky header', '<div style="position:sticky;top:0;height:35px">Header</div>' + row],
  ['G08 zoom', row, '<div style="zoom:1.5">' + row + '</div>'],
  ['G10 missing region', card, '<div id="other" class="probe"></div>', 'reject'],
  ['P13 replacement object', '<a class="probe" href="/a">Open</a>', '<a class="probe" href="/b">Open</a>', 'reject'],
] as const;

test('[P1] comment identity survives serialization and responsive reflow without cross-object matches', async ({ page }) => {
  const ui = await preview(page);
  for (const [name, before, after, mode] of scenarios) {
    await test.step(name, async () => {
      await ui.render(before);
      const saved = await ui.capture();
      expect(JSON.stringify(saved)).not.toContain('PRIVATE');
      if (mode === 'ambiguous') {
        expect(saved.position.anchorId).toBeUndefined();
        return;
      }
      await ui.render(after || before);
      if (mode === 'reject') expect.soft((await ui.focus(saved, true)).locationKind, name).not.toBe('exact');
      else await ui.verify(saved);
    });
  }
});

for (const framework of ['Vue 2', 'Vue 3', 'React']) {
  test('[P1] remounts and recycles ' + framework + ' objects without exchanging anchors', async ({ page }) => {
    const ui = await preview(page);
    const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
    const daemon = createRequire(new URL('../../apps/daemon/package.json', import.meta.url));
    const files = framework === 'React'
      ? [web.resolve('react/package.json').replace('package.json', 'umd/react.production.min.js'),
        web.resolve('react-dom/package.json').replace('package.json', 'umd/react-dom.production.min.js')]
      : [framework === 'Vue 2' ? createRequire(import.meta.url).resolve('vue2/dist/vue.min.js') : daemon.resolve('vue/dist/vue.global.prod.js')];
    const libs = (await Promise.all(files.map(file => readFile(file, 'utf8')))).map(code => '<script>' + code + '</script>').join('');
    const setup = framework === 'React'
      ? `const root = ReactDOM.createRoot(document.getElementById('app'));
         window.show = (ids, generation) => ReactDOM.flushSync(() => root.render(
           React.createElement('section', {key:generation}, ids.map((id, i) =>
             React.createElement('article', {key:i, 'data-id':id}, React.createElement('button',
               {className:id === 'A' ? 'probe' : 'other'}, 'View'))))));`
      : `const options = { data(){return {ids:[], shown:true}} };
         const vm = ${framework === 'Vue 2' ? "new Vue(options).$mount('#app')" : "Vue.createApp(options).mount('#app')"};
         window.show = ids => {vm.shown = !!ids.length; vm.ids = ids};`;
    const view = framework === 'React' ? '' : `<section v-if="shown"><article v-for="(id,i) in ids" :key="i" :data-id="id">
      <button :class="id === 'A' ? 'probe' : 'other'">View</button></article></section>`;
    const render = () => ui.render('<div id="app">' + view + '</div>', libs + '<script>' + setup + ';show(["A","B"],1)</script>');
    const show = (ids: string[]) => ui.frame.locator('body').evaluate((el, value) => {
      (el.ownerDocument.defaultView as unknown as { show(ids: string[], generation: number): void }).show(value, 2);
    }, ids);
    await render();
    const saved = await ui.capture();
    await render();
    await show([]);
    await expect(ui.frame.locator('.probe')).toHaveCount(0);
    await show(['B', 'A']);
    await ui.verify(saved);
    await show(['A', 'B']);
    await ui.verify(saved);
    await show(['B', 'C']);
    expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');

    if (framework === 'Vue 2') return;
    await test.step('F08 F09 portalled content remounts outside its original component', async () => {
      const portal = framework === 'React'
        ? `const root=ReactDOM.createRoot(document.getElementById('app'));
           window.toggle=shown=>ReactDOM.flushSync(()=>root.render(shown ? ReactDOM.createPortal(
             React.createElement('button',{className:'probe'},'Details'),document.getElementById('dest')) : null));
           toggle(true)`
        : `const vm=Vue.createApp({data:()=>({shown:true}),
           template:'<teleport to="#dest"><button v-show="shown" class="probe">Details</button></teleport>'}).mount('#app');
           window.toggle=shown=>{vm.shown=shown}`;
      await ui.render('<div id="app"></div><div id="dest"></div>', libs + '<script>' + portal + '</script>');
      const stored = await ui.capture();
      const toggle = (visible: boolean) => ui.frame.locator('#app').evaluate((el, show) => {
        (el.ownerDocument.defaultView as unknown as { toggle(value: boolean): void }).toggle(show);
      }, visible);
      await toggle(false);
      await expect(ui.frame.locator('#dest .probe')).toBeHidden();
      expect((await ui.focus(stored, true)).locationKind).not.toBe('exact');
      await toggle(true);
      await ui.verify(stored);
    });
  });
}

test('[P1] replay settles its own popup without changing unrelated motion or invoking a second action', async ({ page }) => {
  const ui = await preview(page);
  const body = '<button aria-controls="dialog" onclick="document.querySelector(\'dialog\').showModal()">Details</button>'
    + '<dialog id="dialog"><h2>Details</h2><button class="probe">View</button></dialog>'
    + '<aside>Unrelated motion</aside>';
  await ui.render(body);
  await ui.frame.locator('button[aria-controls]').click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.steps[0]?.kind).toBe('dialog');
  await ui.render(body, `<style>
    @keyframes slideIn { from {transform:translateX(-80px)} to {transform:translateX(0)} }
    dialog[open] {animation:slideIn 2s both}
    aside {animation:slideIn 15s both}
  </style>`);
  await ui.verify(saved);
  expect(await ui.frame.locator('aside').evaluate(el => el.getAnimations()[0]?.playbackRate)).toBe(1);
  expect((await ui.focus(saved, false, true)).locationKind).toBe('exact');
  await ui.frame.locator('dialog').evaluate((el: HTMLDialogElement) => el.close());
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('dialog')).toBeHidden();
});

test('[P1] restores the original point above a fixed action bar after a viewport change', async ({ page }) => {
  const ui = await preview(page);
  const body = '<div style="height:510px"></div>' + button + '<div style="height:500px"></div>';
  await ui.render(body);
  const saved = await ui.capture();
  await ui.render(body + '<footer style="position:fixed;inset:auto 0 0;height:78px"><button>Save</button></footer>');
  await ui.verify(saved);
  await expect(ui.frame.locator('footer')).toBeVisible();
});

test('[P1] F10 a scrolled virtual list must revalidate its recycled DOM row', async ({ page }) => {
  const ui = await preview(page);
  await ui.render('<div id="list" style="height:80px;overflow:auto"><div style="height:420px"><article style="position:sticky;top:0" data-id="A">'
    + button + '</article></div></div>', `<script>
    const list=document.getElementById('list');
    list.onscroll=()=>list.querySelector('article').dataset.id=list.scrollTop>100?'B':'A';
    </script>`);
  const saved = await ui.capture();
  expect(saved.position.anchorId).toBeDefined();
  for (const offset of [180, 0]) {
    await ui.frame.locator('#list').evaluate((el, y) => { el.scrollTop = y; }, offset);
    await expect(ui.frame.locator('article')).toHaveAttribute('data-id', offset ? 'B' : 'A');
    if (offset) expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
    else await ui.verify(saved);
  }
});

test('[P1] handles lazy content, viewport changes and recycled resources', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(row);
  const saved = await ui.capture();
  await ui.render('<div role="status">Loading</div>');
  await ui.iframe.evaluate((el: HTMLIFrameElement) => { el.width = '390'; });
  const pending = ui.verify(saved);
  await ui.frame.locator('main').evaluate((el, html) => {
    requestAnimationFrame(() => { el.innerHTML = html; });
  }, row);
  await pending;
  await ui.iframe.evaluate((el: HTMLIFrameElement) => { el.width = '840'; });
  await ui.verify(saved);
  const blob = '<article data-resource-id="cover"><img alt="Sea" class="probe"></article>';
  const source = `<script>document.querySelector("img").src=URL.createObjectURL(new Blob(["<svg xmlns='http://www.w3.org/2000/svg' width='12' height='8'/>"],{type:"image/svg+xml"}))</script>`;
  await ui.render(blob, source);
  const first = await ui.capture();
  await ui.render(blob, source);
  await ui.verify(first);
});

test('[P1] P02 P03 S06 an independent browser context restores a serialized target at another width', async ({ page, browser }) => {
  const ui = await preview(page);
  await ui.render(row + other);
  const saved = await ui.capture();
  expect(saved.position.anchorId).toBeDefined();
  const context = await browser.newContext({ viewport: { width: 440, height: 780 }, deviceScaleFactor: 2 });
  try {
    const fresh = await preview(await context.newPage());
    await fresh.iframe.evaluate((el: HTMLIFrameElement) => { el.width = '390'; });
    await fresh.render(other + row);
    await fresh.verify(saved);
  } finally {
    await context.close();
  }
});

test('[P1] N05 History API navigation cannot transfer an anchor to another route or expose a token', async ({ page }) => {
  const bridge = buildPreviewSelectionBridge(/^[a-z0-9-]+$/, {
    applicationDocument: true, initialCommentMode: true, artifactSourceRevision: '100:abcd',
  });
  await page.route('https://preview.test/**', route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><body><main id="catalog">' + button + '</main>' + bridge.script + '</body>' }));
  await page.goto('https://preview.test/items/1?token=PRIVATE');
  const receive = (type: string) => page.evaluate(type => new Promise<Message>(resolve => {
    function listener(event: MessageEvent) {
      if (event.data?.type !== type) return;
      removeEventListener('message', listener);
      resolve(event.data);
    }
    addEventListener('message', listener);
  }), type);
  const result = receive('od:comment-target');
  await page.locator('.probe').click({ modifiers: ['Alt'] });
  const saved = await result;
  expect(JSON.stringify(saved)).not.toContain('PRIVATE');
  const position = normalizePreviewCommentMarker(saved.position);
  expect(position.anchorId).toBeDefined();
  for (const id of ['2', '1']) {
    const focused = receive('od:comment-focus-result');
    await page.evaluate(({ id, position }) => {
      history.pushState({}, '', '/items/' + id + '?token=rotated');
      postMessage({ type: 'od:comment-focus', requestId: id, readOnly: true, position }, '*');
    }, { id, position });
    expect((await focused).locationKind === 'exact').toBe(id === '1');
  }
});
