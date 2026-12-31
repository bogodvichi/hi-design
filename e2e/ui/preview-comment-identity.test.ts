import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Page } from '@playwright/test';
import { clusterTest as test, expect } from '@/playwright/suite';
import { normalizePreviewCommentMarker, normalizePreviewCommentContentPoint, normalizePreviewCommentNoticePresentation, type PreviewCommentPosition } from '../../packages/contracts/src/api/comments.ts';
import { createCommentPreviewLifecycle } from '../../packages/preview-comments/src/comment-runtime.ts';
import { buildPreviewSelectionBridge } from '../../packages/preview-comments/src/selection.ts';

type Message = {
  type: string;
  position: PreviewCommentPosition;
  elementId: string;
  selector: string;
  locationKind?: string;
  retryReplay?: 'observed' | 'full';
  hoverPoint?: { x: number; y: number };
};

// Use a new opaque origin and a JSON round trip. No saved DOM marker or browser
// cache may identify the element. Only the test knows the expected business item.
async function preview(page: Page, artifactSourceRevision = '100:abcd', editedSourceRevision?: string) {
  const bridge = buildPreviewSelectionBridge(/^[a-z0-9-]+$/, {
    initialCommentMode: true, artifactSourceRevision, ...(editedSourceRevision && { editedSourceRevision }),
  });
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
  const receive = (type: string, count?: number, savedId?: string) => page.evaluate(({ type, count, savedId }) => new Promise<Message>(resolve => {
    function listener(event: MessageEvent) {
      if (event.source !== frames[0] || event.data?.type !== type) return;
      if (count !== undefined) {
        // Ignore an in-flight report for the previously watched threads and any unsaved draft.
        const visible = event.data.targets.filter((target: { commentId?: string }) => target.commentId);
        if (event.data.hiddenCommentIds?.length + visible.length !== count) return;
      }
      window.removeEventListener('message', listener);
      if (savedId) event.ports[0]?.postMessage(savedId);
      resolve(event.data);
    }
    window.addEventListener('message', listener);
  }), { type, count, savedId });
  async function capture(selector = '.probe', position?: { x: number; y: number }, savedId?: string) {
    const response = receive('od:comment-target', undefined, savedId);
    await frame.locator(selector).click({ modifiers: ['Alt'], ...(position && { position }) });
    const saved = JSON.parse(JSON.stringify(await response)) as Message;
    const { x, y, width, height, pageId, pagePoint, contentPoint } = saved.position;
    const point = normalizePreviewCommentContentPoint(contentPoint);
    const notice = normalizePreviewCommentNoticePresentation(saved.position.noticePresentation);
    saved.position = { x, y, width, height, ...(pageId ? { pageId } : {}), ...(pagePoint ? { pagePoint } : {}),
      ...normalizePreviewCommentMarker(saved.position), ...(notice ? { noticePresentation: notice } : {}), ...(point ? { contentPoint: point } : {}) };
    if (position && saved.hoverPoint) {
      saved.position.mx = saved.hoverPoint.x - x;
      saved.position.my = saved.hoverPoint.y - y;
    }
    return saved;
  }
  let id = 0;
  async function focus(saved: Message, readOnly = false, mountedOnly = false, staged = false, commentId = 'one') {
    const response = receive('od:comment-focus-result');
    await iframe.evaluate((el: HTMLIFrameElement, message) => el.contentWindow!.postMessage(message, '*'),
      { ...saved, type: 'od:comment-focus', requestId: String(++id), commentId, readOnly, mountedOnly, staged });
    return response;
  }
  async function verify(saved: Message, staged = false) {
    const result = await focus(saved, false, false, staged);
    expect(result.locationKind).toBe('exact');
    if (saved.position.anchorId) expect(result.position.anchorId).toBe(saved.position.anchorId);
    const hit = await frame.locator('.probe').evaluate((el, point) => {
      const node = document.elementFromPoint(point!.x, point!.y);
      return el === node || el.contains(node);
    }, result.hoverPoint);
    expect(hit).toBe(true);
  }
  async function watch(comments: (Message & { id: string })[]) {
    const targets = receive('od:comment-targets', comments.length);
    await iframe.evaluate((el: HTMLIFrameElement, comments) => el.contentWindow!.postMessage({
      type: 'od:comment-watch-anchors', targetScope: 'watched', comments,
    }, '*'), comments);
    return targets;
  }
  return { frame, render, capture, focus, verify, iframe, receive, watch };
}

test('[P1] saved live picks distinguish duplicate buttons, text and images in the current document', async ({ page }) => {
  const ui = await preview(page);
  for (const markup of ['<button>View</button>', '<p>Same</p>', '<img alt="Sea" src="' + image + '">']) {
    await ui.render(markup.repeat(2), '<style>main>*{display:block;width:130px;height:50px}</style>');
    const first = await ui.capture('main > :first-child', undefined, 'one');
    const second = await ui.capture('main > :last-child', undefined, 'two');
    await ui.frame.locator('main').evaluate(el => { el.style.paddingTop = '80px'; });
    await expect(ui.watch([{ ...first, id:'one' }, { ...second, id:'two' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
    for (const [saved, id, index] of [[second, 'two', 1], [first, 'one', 0]] as const) {
      for (const result of [await ui.focus(saved, true, false, false, id), await ui.focus(saved, false, true, false, id)]) {
        expect(result.locationKind).toBe('exact');
        expect(await ui.frame.locator('main > *').nth(index).evaluate((el, pt) =>
          document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
      }
    }
  }
});

test('[P1] a live pick rejects replacement, record reuse and obstruction and expires with the document', async ({ page }) => {
  const ui = await preview(page);
  const markup = '<article data-id="A"><button>View</button><button>View</button></article>';
  await ui.render(markup);
  const saved = await ui.capture('button:last-child', undefined, 'one');
  const target = ui.frame.locator('button').last();
  const exact = async () => (await ui.focus(saved, true)).locationKind === 'exact';
  expect(await exact()).toBe(true);
  expect((await ui.focus(saved, true, false, false, 'unrelated')).locationKind).not.toBe('exact');
  await target.evaluate(el => { el.parentElement!.dataset.id = 'B'; });
  expect(await exact()).toBe(false);
  await target.evaluate(el => { el.parentElement!.dataset.id = 'A'; });
  expect(await exact()).toBe(true);
  await target.evaluate(el => el.ownerDocument.body.insertAdjacentHTML('beforeend',
    '<div id="cover" style="position:fixed;inset:0;background:white"></div>'));
  expect(await exact()).toBe(false);
  await ui.frame.locator('#cover').evaluate(el => el.remove());
  expect(await exact()).toBe(true);
  await target.evaluate(el => el.replaceWith(el.cloneNode(true)));
  expect(await exact()).toBe(false);
  await ui.render(markup);
  expect(await exact()).toBe(false);
});

test('[P1] a live pick follows a moved button and falls back to its verified anchor after replacement', async ({ page }) => {
  const ui = await preview(page);
  await ui.render('<button class="probe">View</button>');
  const saved = await ui.capture('.probe', undefined, 'one');
  const target = ui.frame.locator('.probe');
  await target.evaluate(el => el.insertAdjacentHTML('beforebegin', '<button>View</button>'));
  await ui.verify(saved);
  await ui.frame.locator('button').first().evaluate(el => el.remove());
  await target.evaluate(el => el.replaceWith(el.cloneNode(true)));
  await ui.verify(saved);
});

test('[P1] a live pick can reveal the original scrolled-out sibling without moving the page during observation', async ({ page }) => {
  const ui = await preview(page);
  await ui.render('<div style="height:80px;overflow:auto"><button>View</button><div style="height:220px"></div><button class="probe">View</button></div>');
  const saved = await ui.capture('.probe', undefined, 'one');
  const scroller = ui.frame.locator('main > div');
  await scroller.evaluate(el => { el.scrollTop = 0; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  expect(await scroller.evaluate(el => el.scrollTop)).toBe(0);
  expect((await ui.focus(saved, false, true)).locationKind).toBe('exact');
  expect(await scroller.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
});

test('[P1] a live pick survives save without a persistent anchor or a replay plan', async ({ page }) => {
  const ui = await preview(page, '');
  await ui.render('<button>View</button><button class="probe">View</button>');
  const saved = await ui.capture('.probe', undefined, 'one');
  expect(saved.position.anchorId).toBeUndefined();
  expect(saved.position.replay).toBeUndefined();
  await ui.verify(saved);
  await ui.watch([{ ...saved, id: 'one' }]);
  await ui.watch([]);
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] plain click selects overflow tooltip text but preserves table actions', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(`<table><tr><td><div class="cell el-tooltip"><span>Monday</span></div></td>
    <td><div class="cell el-tooltip"><button onclick="this.textContent='Opened'">Details</button></div></td></tr></table>`);
  const action = ui.frame.getByRole('button');
  await action.click();
  await expect(action).toHaveText('Opened');
  expect((await ui.capture('button')).position.replay?.target.tag).toBe('button');
  await expect(action).toHaveText('Opened');
  const picked = ui.receive('od:comment-target');
  await ui.frame.getByText('Monday').click();
  expect((await picked).position.replay?.target.tag).toBe('span');
});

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

test('[P1] one shortcut navigates and opens a delayed dialog that stays interactive after replay', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<section id="start"><h1>Home</h1><button id="shortcut">Check in</button></section>'
    + '<section id="people" hidden><h1>Residents</h1><button id="other">Check in</button></section>'
    + '<dialog id="details"><h2>Check in</h2><form id="booking"><label>Date<input class="probe" name="date"></label></form></dialog>',
    `<script>
      document.querySelector('#shortcut').onclick = () => {
        location.hash = '#/residents';
        document.querySelector('#start').hidden = true;
        document.querySelector('#people').hidden = false;
        requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector('dialog').showModal()));
      };
      document.querySelector('#other').onclick = () => document.querySelector('dialog').remove();
    </script>`,
  );
  await render();
  await ui.frame.locator('#shortcut').click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display).toMatchObject({
    version: 1, steps: [{ kind: 'dialog', trigger: { key: { value: 'shortcut' } },
      fromView: { landmark: 'Home' }, view: { hash: '#/residents' }, form: { key: { value: 'booking' } } }],
  });
  await render();
  await ui.verify(saved, true);
  await ui.frame.locator('.probe').fill('Friday');
  await expect(ui.frame.locator('.probe')).toHaveValue('Friday');
});

test('[P1] an autofocus dialog may open before its router updates and removes the opener', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render('<main><h1>Catalogue</h1><button id="loan" aria-controls="details">Borrow</button></main>'
    + '<dialog id="details"><h2>Borrow</h2><input autofocus name="date" class="probe"></dialog>',
    `<script>document.querySelector('#loan').onclick = () => {
      document.querySelector('dialog').showModal();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        location.hash = '#/loans';
        document.querySelector('#loan').remove();
        document.querySelector('h1').textContent = 'Loans';
      }));
    }</script>`);
  await render();
  await ui.frame.locator('#loan').click();
  await expect(ui.frame.locator('h1')).toHaveText('Loans');
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.steps).toMatchObject([
    { kind: 'dialog', action: 'click', fromView: { hash: '' }, view: { hash: '#/loans' } },
  ]);
  await render();
  await ui.verify(saved, true);
});

test('[P1] records pointer and keyboard changes before revealing a point in a portalled menu', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button id="filters" aria-haspopup="listbox" aria-expanded="false">Filters</button>'
    + '<div role="listbox" id="menu" aria-label="Filters" hidden>'
    + '<button role="option" id="advanced" aria-expanded="false">Advanced</button>'
    + '<section id="details" hidden><p class="probe">Priority</p></section></div>',
    `<script>
      const filter = document.querySelector('#filters');
      const advanced = document.querySelector('#advanced');
      filter.onpointerdown = () => {
        document.querySelector('#menu').hidden = false;
        filter.setAttribute('aria-expanded', 'true');
      };
      advanced.onkeydown = event => {
        if (event.key === 'ArrowRight') {
          document.querySelector('#details').hidden = false;
          advanced.setAttribute('aria-expanded', 'true');
        }
      };
    </script>`,
  );
  await render();
  await ui.frame.locator('#filters').click();
  await ui.frame.locator('#advanced').press('ArrowRight');
  await expect(ui.frame.locator('.probe')).toBeVisible();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps.map(step => step.action)).toEqual(['pointerdown', 'ArrowRight']);
  expect(saved.position.replay?.steps.every(step => step.before !== step.effect)).toBe(true);
  await render();
  await expect(ui.frame.locator('.probe')).toBeHidden();
  await ui.verify(saved, true);
  await render();
  await ui.frame.locator('#filters').click();
  await expect(ui.frame.locator('#menu')).toBeVisible();
  await ui.verify(saved, true);
});

test('[P1] captures a newly visible inline branch when the route and selections stay the same', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<section><button type="button" id="open">Show details</button>'
    + '<section id="detail" hidden><p class="probe">Version history</p></section></section>',
    `<script>document.querySelector('#open').onclick = () => {
      const detail = document.querySelector('#detail');
      detail.hidden = !detail.hidden;
    };</script>`,
  );
  await render();
  await ui.frame.locator('#open').click();
  await expect(ui.frame.locator('.probe')).toBeVisible();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toMatchObject([{ action: 'click', reveals: { tag: 'section' } }]);
  const [step] = saved.position.replay!.steps;
  expect(step!.before).toBe(step!.effect);
  await render();
  await expect(ui.frame.locator('.probe')).toBeHidden();
  await ui.verify(saved, true);
});

test('[P1] keeps layout gaps as points even when a parent inherits its only child’s text', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render('<div><div class="probe" style="display:grid;grid-template-columns:40px 40px;gap:40px">'
    + '<article>A</article><article>B</article></div></div>');
  await render();
  const saved = await ui.capture();
  expect(saved.position.replay).toMatchObject({ kind: 'point', target: { tag: 'div' } });
  await render();
  await ui.verify(saved, true);
});

test('[P1] card padding follows the card while its child and the gap stay distinct', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<div class="probe" style="display:grid;padding:16px;grid-template-rows:16px 16px;gap:16px">'
    + '<i></i><div>Load 26%</div></div>',
  );
  await render();
  const gap = await ui.capture('.probe', { x: 60, y: 40 });
  expect(gap.position.replay?.kind).toBe('point');
  const child = await ui.capture('.probe > div');
  expect(child.position.replay?.kind).toBe('element');
  const card = await ui.capture('.probe', { x: 8, y: 40 });
  expect(card.position.replay?.kind).toBe('element');
  expect(card.position.anchorId).toBeTruthy();
  expect(card.position.anchorId).not.toBe(child.position.anchorId);
  await render();
  await ui.verify(card);
  await expect(ui.frame.locator('.probe')).toHaveAttribute('data-comment-anchor', card.position.anchorId!);
});

test('[P1] a static target and a live reading stay visible together across reload, focus changes and ticks', async ({ page }) => {
  const ui = await preview(page);
  async function render(value: string) {
    await ui.render(
      '<div><aside><div><strong class="probe">Usage</strong></div><button>Export</button></aside>'
      + '<section><h2>Meter A7</h2><dl><div><dt>Energy</dt><dd>' + value + ' kWh</dd></div></dl></section>'
      + '<footer>' + 'Meter history '.repeat(20) + '</footer></div>',
    );
    // No explicit owner. Both comments must recover from their saved ancestry.
    await ui.frame.locator('main').evaluate(el => el.removeAttribute('id'));
  }
  await render('46.00');
  const title = await ui.capture();
  const reading = await ui.capture('dd');
  expect(title.position.artifactAnchor?.target.text).toBe('Usage');
  const watch = () => ui.watch([{ ...title, id: 'one' }, { ...reading, id: 'reading' }]);
  await render('47.32');
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.verify(title, true);
  await expect(ui.focus(reading, false, false, true, 'reading')).resolves.toMatchObject({ locationKind: 'exact' });
  await ui.frame.locator('dd').evaluate(el => { el.textContent = '48.51 kWh'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await expect(ui.focus(title, true)).resolves.toMatchObject({ locationKind: 'exact' });
  await ui.frame.locator('aside').evaluate(el => el.after(el.cloneNode(true)));
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
});

test('[P1] a live metric follows the labelled value through updates but rejects a reused slot', async ({ page }) => {
  const ui = await preview(page);
  const render = (label: string, value: string) => ui.render(
    '<div><b>' + label + '</b> <strong id="reading" class="probe">' + value + '</strong><small>Last hour</small></div>',
  );
  const tick = (value: string) => ui.frame.locator('strong').evaluate((node, text) => { node.textContent = text; }, value);
  await render('Shipments', '998');
  const saved = await ui.capture();
  await render('Shipments', '999');
  await tick('1,000');
  await ui.verify(saved, true);
  await tick('1,004');
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact' });
  const observed = await ui.capture();
  await render('Shipments', '1,016');
  await expect(ui.watch([{ ...observed, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.verify(observed, true);
  await render('Returns', '1,004');
  await tick('1,005');
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
  expect((await ui.focus(observed, false, true)).locationKind).not.toBe('exact');
});

test('[P1] a live surface verifies a changing child, the other numbers and the actual blank hit', async ({ page }) => {
  const ui = await preview(page);
  const render = (value: string, label = 'Capacity 51') => ui.render(
    '<div class="probe"><b>' + label + '</b><div id="percentage">' + value + '</div><small>Goal 95%</small></div>',
    '<style>.probe{width:320px;height:150px}</style>',
  );
  await render('70.1%');
  await ui.frame.locator('#percentage').evaluate(el => { el.textContent = '70.2%'; });
  const saved = await ui.capture('.probe', { x: 220, y: 100 });
  expect(saved.position.replay?.kind).toBe('point');
  await render('71.5%');
  await ui.verify(saved, true);
  await ui.frame.locator('#percentage').evaluate(el => { el.textContent = '79.3%'; });
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact' });
  await ui.frame.locator('.probe').evaluate(el => el.replaceWith(el.cloneNode(true)));
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact' });
  await ui.frame.locator('.probe').evaluate(el => el.after(el.cloneNode(true)));
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await ui.frame.locator('.probe').last().evaluate(el => el.remove());
  await ui.frame.locator('small').evaluate(el => { el.textContent = 'Goal 90%'; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render('71.5%', 'Capacity 52');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a live metric must not treat a changing record number as a counter', async ({ page }) => {
  const ui = await preview(page);
  await ui.render('<div><b>Order ID</b> <span class="probe" id="order-id">125</span></div>');
  const saved = await ui.capture();
  await ui.frame.locator('span').evaluate(el => { el.textContent = '126'; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

for (const keyed of [true, false]) test(`[P1] an observed switch with ${keyed ? 'keys' : 'labels'} restores a live metric in a reused slot`, async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    `<div><button class="active" ${keyed ? 'data-mode="in"' : ''}>Inbound</button><button ${keyed ? 'data-mode="out"' : ''}>Outbound</button></div>`
    + '<div><b>Arrivals</b> <div class="probe" id="reading">17</div></div>',
    `<script>document.querySelectorAll('button').forEach(b => b.onclick = () => {
      document.querySelector('button.active').classList.remove('active');
      b.classList.add('active');
      document.querySelector('b').textContent = b.textContent === 'Outbound' ? 'Departures' : 'Arrivals';
      document.querySelector('#reading').textContent = '23';
    })</script>`,
  );
  await render();
  await ui.frame.getByText('Outbound').click();
  await ui.frame.locator('#reading').evaluate(el => { el.textContent = '25'; });
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toHaveLength(1);
  await render();
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('b')).toHaveText('Arrivals');
  await ui.verify(saved, true);
  await expect(ui.frame.locator('b')).toHaveText('Departures');
  await expect(ui.frame.locator('#reading')).toHaveText('23');
  await ui.frame.locator('#reading').evaluate(el => { el.textContent = '26'; });
  expect((await ui.focus(saved, true)).locationKind).toBe('exact');
});

test('[P1] an observed editor copy change preserves the adjacent target but not a changed record', async ({ page }) => {
  const markup = '<section><h2>Device 27</h2><div><strong class="probe">Location</strong><span>Office</span></div></section>';
  const original = await preview(page);
  await original.render(markup);
  await original.frame.locator('main').evaluate(el => el.removeAttribute('id'));
  const saved = await original.capture();
  const edited = await preview(page, '100:abcd', '200:abcd');
  await edited.render(markup, '<script id="od-manual-edit-runtime-overrides" type="application/json">'
    + '{"text":{"runtime:body > main:nth-of-type(1) > section:nth-of-type(1) > div:nth-of-type(1) > span:nth-of-type(1)":"Office West"}}</script>');
  await edited.frame.locator('main').evaluate(el => {
    el.removeAttribute('id');
    el.querySelector('span')!.textContent = 'Office West';
  });
  const watch = () => edited.watch([{ ...saved, id: 'one' }]);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await edited.verify(saved, true);
  await edited.frame.locator('h2').evaluate(el => { el.textContent = 'Device 28'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  expect((await edited.focus(saved, false, true)).locationKind).not.toBe('exact');
});

test('[P1] local ancestry rejects a reused target during passive and staged focus', async ({ page }) => {
  const ui = await preview(page);
  async function render(record: string, clock: string) {
    await ui.render('<div><figure><b>' + record + '</b><p><span class="probe">Balance</span></p></figure>'
      + '<time>' + clock + '</time></div>');
    await ui.frame.locator('main').evaluate(el => el.removeAttribute('id'));
  }
  await render('Account A', '10:12:13');
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target.text).toBe('Balance');
  await render('Account A', '10:12:14');
  await ui.verify(saved, true);
  await ui.frame.locator('b').evaluate(el => { el.textContent = 'Account B'; });
  await expect(ui.watch([{ ...saved, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  await expect(ui.focus(saved, true)).resolves.toMatchObject({ hidden: true });
  await render('Account B', '10:12:15');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
});

test('[P1] local ancestry survives a renderer replacing nodes that receive marker attributes', async ({ page }) => {
  const ui = await preview(page);
  const render = async (value: string) => {
    await ui.render('<div><div><em class="probe">Summary</em><button>Share</button></div>'
      + '<output>' + value + '</output></div>', `<script>
      const original = document.querySelector('.probe').cloneNode(true);
      new MutationObserver(() => {
        const node = document.querySelector('.probe');
        if (node.hasAttribute('data-comment-anchor')) node.replaceWith(original.cloneNode(true));
      }).observe(document.body, { subtree: true, attributes: true });
    </script>`);
    await ui.frame.locator('main').evaluate(el => el.removeAttribute('id'));
  };
  await render('17');
  const saved = await ui.capture();
  expect(saved.position.anchorId).toBeDefined();
  await render('23');
  await expect(ui.watch([{ ...saved, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.verify(saved, true);
  await expect(ui.focus(saved, false, true)).resolves.toMatchObject({ locationKind: 'exact' });
});

test('[P1] locating a thread in another panel keeps independent points and hides the previous panel content', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<div id="report"><div class="sheet"><h1>Summary</h1>'
    + '<section class="summary" data-od-id="path-1"><h2>Meter A</h2><span>Online</span><div class="probe" aria-hidden="true" data-od-id="path-2"></div></section>'
    + '<section class="reports" data-od-id="path-3"><h2>Reports</h2><div><button aria-pressed="true">Daily</button><button aria-pressed="false">Monthly</button></div>'
    + '<strong>Daily total</strong><table></table></section><hr><footer>Archive</footer></div></div>',
    `<style>.sheet{width:650px;height:400px}section{width:450px;height:120px;position:relative;isolation:isolate}
      .probe{position:absolute;right:0;bottom:0;z-index:-1}</style>
    <script>for (const button of document.querySelectorAll('button')) button.onclick = () => {
      for (const item of document.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
      document.querySelector('strong').textContent = button.textContent + ' total';
    }</script>`,
  );
  await render();
  const gap = await ui.capture('.sheet', { x: 600, y: 90 });
  const decoration = await ui.capture();
  const daily = await ui.capture('.reports', { x: 370, y: 100 });
  await ui.frame.getByText('Monthly', { exact: true }).click();
  const thread = await ui.capture('strong');
  await ui.frame.getByText('Daily', { exact: true }).click();
  const summary = await ui.capture('.summary', { x: 320, y: 58 });
  const other = [gap, decoration, daily, summary].map((item, i) => ({ ...item, id: String(i) }));
  expect(other.map(c => c.position.replay?.kind)).toEqual(['point', 'point', 'point', 'point']);
  await render();
  await expect(ui.watch(other)).resolves.toMatchObject({ hiddenCommentIds: [] });
  await expect(ui.focus(thread, false, false, true)).resolves.toMatchObject({ locationKind: 'exact' });
  await expect(ui.frame.getByText('Monthly total')).toBeVisible();
  await expect(ui.watch(other)).resolves.toMatchObject({ hiddenCommentIds: ['2'] });
  for (const point of [gap, decoration, summary]) {
    await expect(ui.focus(point, false, true)).resolves.toMatchObject({ locationKind: 'exact', hoverPoint: point.hoverPoint });
    await expect(ui.frame.getByText('Monthly total')).toBeVisible();
    await expect(ui.watch(other)).resolves.toMatchObject({ hiddenCommentIds: ['2'] });
  }
  const active = ui.frame.locator('[aria-pressed="true"]');
  await active.evaluate(el => el.setAttribute('aria-controls', 'report'));
  await expect(ui.watch(other)).resolves.toMatchObject({ hiddenCommentIds: ['0', '1', '2', '3'] });
  await active.evaluate(el => el.removeAttribute('aria-controls'));
  await expect(ui.watch(other)).resolves.toMatchObject({ hiddenCommentIds: ['2'] });
  await ui.frame.locator('.summary h2').evaluate(el => { el.textContent = 'Meter B'; });
  await expect(ui.watch(other)).resolves.toMatchObject({ hiddenCommentIds: ['0', '1', '2', '3'] });
});

test('[P1] form margins and independent gaps survive switching forms without keeping form content', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render('<div id="layout"></div>', `
    <style>#layout{display:flex}section{width:360px;height:320px}form{margin-top:70px}</style>
    <script>
      function show(register) {
        document.querySelector('#layout').innerHTML =
          '<section class="story"><h2>Portal</h2><p>Welcome</p>' +
          '<div class="probe"><span>First</span><span>Second</span></div></section>' +
          '<section class="account"><form id="account"><button type="button" onclick="show(false)">Login</button>' +
          '<button type="button" onclick="show(true)">Register</button>' +
          (register ? '<h3>Create account</h3><select id="org"><option>Choose</option><option>Team</option></select>'
                    : '<h3>Sign in</h3><input type="checkbox" checked>Remember') + '</form></section>';
      }
      show(true);
    </script>`);
  await render();
  const margin = await ui.capture('.account', { x: 150, y: 30 });
  const story = await ui.capture('.story', { x: 150, y: 260 });
  const nested = await ui.capture('.probe', { x: 100, y: 40 });
  const heading = await ui.capture('h3');
  expect([margin, story, nested].map(c => c.position.replay?.kind)).toEqual(['point', 'point', 'point']);
  // Before margin detection the same click saved the whole section's text.
  const legacy = structuredClone(margin);
  Object.assign(legacy.position, { x: 372, y: 12, width: 360, height: 320, mx: 150, my: 30 });
  legacy.position.replay!.kind = 'element';
  delete legacy.position.contentPoint!.region;
  legacy.position.anchorId = 'auto_d53cebae45274abf';
  legacy.selector = '[data-comment-anchor="' + legacy.position.anchorId + '"]';
  legacy.position.artifactAnchor = {
    sourceRevision: '100:abcd', view: { hash: '', tabs: [] },
    target: { tag: 'section', selector: 'body > main:nth-of-type(1) > div:nth-of-type(1) > section:nth-of-type(2)',
      text: 'LoginRegisterCreate accountChooseTeam' },
  };
  legacy.elementId = 'dom:' + legacy.position.artifactAnchor.target.selector;
  const comments = [margin, story, legacy, heading, nested].map((item, i) => ({ ...item, id: String(i) }));
  await render();
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.getByText('Login', { exact: true }).click();
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['3'] });
  for (const gap of comments.slice(0, 3)) {
    await expect(ui.focus(gap, false, true, false, gap.id)).resolves.toMatchObject({ locationKind: 'exact', hoverPoint: gap.hoverPoint });
  }
  const loginMargin = await ui.capture('.account', { x: 180, y: 20 });
  comments.push({ ...loginMargin, id: 'login' });
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['3'] });
  await ui.frame.locator('form').evaluate(form => { form.style.marginTop = '0'; });
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['0', '2', '3', 'login'] });
  await ui.frame.getByText('Register', { exact: true }).click();
  await ui.frame.locator('#org').selectOption('Team');
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.locator('form').evaluate(form => { form.id = 'other'; });
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: expect.arrayContaining(['0', '1', '4', 'login']) });
  // The original view still identifies the story without a matching sibling form.
  await ui.frame.locator('#org').selectOption('Choose');
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: expect.not.arrayContaining(['1']) });
});

test('[P1] the first projection verifies a form margin and neighboring gaps before switching the form', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<article><h2>Summary</h2><div class="probe"><span>Open</span><span>Paid</span></div></article>'
    + '<section><form id="period"><button type="button" onclick="show()">Year</button>'
    + '<h3>Month</h3><input type="checkbox"></form></section>',
    '<style>article,section{height:180px;width:360px}form{margin:0 60px}</style>'
    + '<script>function show(){document.querySelector("input").checked=true;document.querySelector("h3").textContent="Annual"}</script>',
  );
  await render();
  await ui.frame.getByText('Year').click();
  const comments = [
    await ui.capture('section', { x: 12, y: 25 }),
    await ui.capture('article', { x: 180, y: 150 }),
    await ui.capture('.probe', { x: 100, y: 40 }),
    await ui.capture('h3'),
  ].map((saved, i) => ({ ...saved, id: String(i) }));
  expect(comments.map(c => c.position.replay?.steps.length)).toEqual([1, 1, 1, 1]);
  await render();
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['3'] });
  await expect(ui.frame.getByText('Month')).toBeVisible();
  await ui.frame.locator('form').evaluate(form => { form.style.margin = '0'; });
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['0', '3'] });
  await ui.frame.locator('form').evaluate(form => { form.id = 'other'; });
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['0', '1', '2', '3'] });
});

test('[P1] repeated form toggles do not own a gap in another region', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<main><article><h2>Overview</h2><div class="probe"><span>A</span><span>B</span></div></article>'
    + '<article><form id="filters"><button type="button" onclick="this.form.detail.checked=true">More</button>'
    + '<button type="button" onclick="this.form.detail.checked=false">Less</button>'
    + '<p>Filters</p><input name="detail" type="checkbox"></form></article></main>',
  );
  await render();
  const more = ui.frame.getByText('More', { exact: true });
  const less = ui.frame.getByText('Less', { exact: true });
  await more.click();
  await less.click();
  const steps = (await ui.capture('p')).position.replay!.steps;
  expect(steps).toHaveLength(2);
  const gap = await ui.capture('.probe', { x: 100, y: 38 });
  expect(gap.position.replay?.kind).toBe('point');
  await more.click();
  const switched = await ui.capture('.probe', { x: 100, y: 38 });
  expect(switched.position.replay?.steps).toEqual(steps.slice(0, 1));
  const legacy = structuredClone(gap);
  legacy.position.replay!.steps = [...steps, ...steps];
  const watch = () => ui.watch([{ ...legacy, id: 'one' }]);
  await render();
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await more.click();
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await expect(ui.focus(legacy, false, true)).resolves.toMatchObject({ locationKind: 'exact', hoverPoint: gap.hoverPoint });
  await expect(ui.frame.locator('input')).toBeChecked();
  expect(gap.position.replay?.steps).toEqual([]);
  await ui.frame.locator('form').evaluate(form => { form.id = 'other'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
});

async function animatedSurface(page: Page) {
  const ui = await preview(page);
  const render = () => ui.render(
    '<section><h2>Overview</h2><div class="probe" aria-hidden="true"><span>A</span><b>B</b>'
    + '<button hidden>Details</button><i></i></div></section>',
    '<style>.probe{position:relative;width:340px;height:160px}button,i{position:absolute;top:50px;width:50px;height:50px}'
    + 'button{left:130px}i{left:10px;border:1px solid;border-radius:50%;animation:travel 8s linear infinite paused}'
    + '@keyframes travel{to{transform:translateX(240px)}}</style>',
  );
  await render();
  return { ui, render };
}

test('[P1] a blank point stays visible through an animated decoration but respects real obstructions', async ({ page }) => {
  const { ui, render } = await animatedSurface(page);
  const saved = await ui.capture('.probe', { x: 155, y: 75 });
  expect(saved.position.replay?.kind).toBe('point');
  await render();
  const watch = () => ui.watch([{ ...saved, id: 'one' }]);
  const decoration = ui.frame.locator('i');
  const move = (time: number) => decoration.evaluate((el, { time, point }) => {
    el.getAnimations()[0]!.currentTime = time;
    return document.elementFromPoint(point.x, point.y) === el;
  }, { time, point: saved.hoverPoint! });
  for (const time of [4000, 8000, 12000]) {
    expect(await move(time)).toBe(time !== 8000);
    await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
    await expect(ui.focus(saved, true)).resolves.toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
  }
  await decoration.evaluate(el => { el.style.backgroundColor = 'black'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  await decoration.evaluate(el => { el.style.backgroundColor = ''; el.onclick = () => {}; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  await decoration.evaluate(el => { el.onclick = null; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.locator('button').evaluate(el => el.removeAttribute('hidden'));
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a point captured on an animated decoration remains on the surface after it moves', async ({ page }) => {
  const { ui, render } = await animatedSurface(page);
  await ui.frame.locator('i').evaluate(el => { el.getAnimations()[0]!.currentTime = 4000; });
  const saved = await ui.capture('i');
  expect(saved.position.replay?.kind).toBe('point');
  await render();
  await expect(ui.focus(saved, false, false, true)).resolves.toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
});

test('[P1] a blank layout point survives changing readings but not an overlay or another region', async ({ page }) => {
  const ui = await preview(page);
  const render = (heading = 'Overview') => ui.render(
    '<div id="app"><div class="probe"><header><h1>' + heading + '</h1></header>'
    + '<article><span>41.60 kW</span></article><footer>History</footer></div></div>',
    '<style>.probe{width:600px;height:300px}h1{margin:0}</style>',
  );
  const update = (value: string) => ui.frame.locator('span').evaluate((el, text) => { el.textContent = text; }, value);
  await render();
  const saved = await ui.capture();
  expect(saved.position.replay?.kind).toBe('point');
  expect(saved.position.contentPoint?.region?.heading).toBe('Overview');
  await render();
  await update('39.20 kW');
  await ui.verify(saved, true);
  await update('40.05 kW');
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
  await ui.frame.locator('.probe').evaluate(el => el.insertAdjacentHTML('beforeend',
    '<button style="position:fixed;inset:0">Panel</button>'));
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render('Other');
  await update('39.20 kW');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render();
  await update('Different static content');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a legacy layout point after a dialog round trip waits for a reading without opening the dialog', async ({ page }) => {
  const ui = await preview(page);
  const render = (reading: string) => ui.render(
    '<div id="app"><div class="probe"><header><h1>Overview</h1></header><article><h2>Flow</h2>'
    + '<table><tr><td>' + reading + '</td><td><button id="open">Inspect</button></td></tr></table></article>'
    + '<dialog><button>Close</button></dialog></div></div>',
    `<style>.probe{width:600px;height:300px}h1{margin:0}</style>
    <script>
      const modal = document.querySelector('dialog');
      document.querySelector('#open').onclick = () => { document.body.dataset.opened = 'yes'; modal.showModal(); };
      modal.querySelector('button').onclick = () => modal.close();
    </script>`,
  );
  await render('13.50');
  await ui.frame.locator('#open').click();
  await ui.frame.getByText('Close').click();
  const history = (await ui.capture('#open')).position.replay!.steps;
  expect(history).toHaveLength(2);
  const saved = await ui.capture('.probe', { x: 20, y: 250 });
  expect(saved.position.replay).toMatchObject({ kind: 'point', steps: [], layoutHash: expect.any(String) });
  // Old points retained the same observed actions as elements, without a layout digest.
  const legacy = structuredClone(saved);
  delete legacy.position.replay!.layoutHash;
  legacy.position.replay!.steps = history;
  await render('17.00');
  const reading = ui.frame.locator('td').first();
  await reading.evaluate(cell => {
    window.addEventListener('message', event => {
      if (event.data?.type === 'od:comment-focus') cell.setAttribute('data-replaying', '');
    });
  });
  const result = ui.focus(legacy, false, false, true);
  await expect(reading).toHaveAttribute('data-replaying', '');
  await reading.evaluate(cell => { cell.textContent = '17.25'; });
  expect(await result).toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
  await reading.evaluate(cell => { cell.textContent = '17.50'; });
  await expect(ui.watch([{ ...legacy, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-opened', 'yes');
  await ui.frame.locator('tr').evaluate(row => row.setAttribute('data-record-id', 'other'));
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

for (const side of ['left', 'right']) test(`[P1] a layout point follows a narrower ${side} margin but never crosses an overlay`, async ({ page }) => {
  const ui = await preview(page);
  await ui.render(
    '<div id="app"><div class="probe"><header><h1>Overview</h1></header>'
    + '<article><h2>Usage</h2><section>History</section></article></div></div>',
    `<style>
      .probe{width:100%;height:300px}h1,h2{margin:0}
      article{width:84%;margin:auto}section{height:180px}
      @media(max-width:700px){article{width:90%}}
    </style>`,
  );
  const saved = await ui.capture('.probe', { x: side === 'left' ? 52 : 824, y: 130 });
  const resize = (width: number) => ui.iframe.evaluate((el, w) => el.setAttribute('width', String(w)), width);
  await resize(600);
  const result = await ui.focus(saved, true);
  expect(result.locationKind).toBe('exact');
  expect(result.hoverPoint!.y).toBe(saved.hoverPoint!.y);
  expect(await ui.frame.locator('.probe').evaluate((el, point) => {
    const inner = el.querySelector('article')!.getBoundingClientRect();
    if (document.elementFromPoint(point.x, point.y) !== el) return 'wrong target';
    return point.x < inner.left ? 'left' : point.x >= inner.right ? 'right' : 'inside';
  }, result.hoverPoint!)).toBe(side);
  await expect(ui.watch([{ ...saved, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
  await resize(900);
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
  await resize(600);
  await ui.frame.locator('section').evaluate(el => {
    el.style.cssText = 'position:fixed;inset:0 4%;height:100%';
  });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a layout point keeps its required page change before a dialog round trip', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<div id="app"><div class="probe" style="height:300px"><header><h1>Home</h1></header>'
    + '<button>Reports</button><button hidden>Inspect</button><dialog><button>Close</button></dialog></div></div>',
    `<script>
      const [reports, inspect, closeDialog] = document.querySelectorAll('button');
      const modal = document.querySelector('dialog');
      reports.onclick = () => { document.querySelector('h1').textContent = 'Summary'; inspect.hidden = false; };
      inspect.onclick = () => modal.showModal();
      closeDialog.onclick = () => modal.close();
    </script>`,
  );
  await render();
  for (const name of ['Reports', 'Inspect', 'Close']) await ui.frame.getByRole('button', { name }).click();
  const saved = await ui.capture('.probe', { x: 20, y: 250 });
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.locator('h1')).toHaveText('Summary');
});

test('[P1] a revised page preserves a live layout pin across title, copy and size changes only in the original detail', async ({ page }) => {
  const detail = (title: string, caption: string, width: number) =>
    `<div id="root" style="width:${width}px"><div class="probe" style="width:100%;height:280px">
      <h1 style="margin:0">${title}</h1><section><h2>Meter 47</h2><span>45.00 kW</span></section>
      <article><div role="radiogroup"><button role="radio" aria-checked="true">Chart</button>
        <button role="radio" aria-checked="false">List</button></div></article>
      <footer>${caption}</footer></div></div>`;
  const original = await preview(page);
  await original.render(detail('Energy', 'Last hour', 500));
  const saved = await original.capture('.probe', { x: 400, y: 210 });
  expect(saved.position.replay).toMatchObject({ kind: 'point', steps: [] });
  expect(saved.position.contentPoint?.region?.heading).toBe('Energy');
  // Legacy pins only have the view digest, original title and two relative offsets.
  delete saved.position.replay!.layoutHash;

  const current = await preview(page, '200:feed');
  await current.render(detail('Consumption', 'Last 60 minutes', 650));
  const watch = () => current.watch([{ ...saved, id: 'one' }]);
  const update = (value: string) => current.frame.locator('span').evaluate((el, text) => { el.textContent = text; }, value);
  await update('46.20 kW');
  const point = { x: saved.hoverPoint!.x + 120, y: saved.hoverPoint!.y };
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [], targets: [{ commentId: 'one', hoverPoint: point }] });
  await expect(current.focus(saved, false, false, true)).resolves.toMatchObject({ locationKind: 'exact', hoverPoint: point });
  await update('48.03 kW');
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await current.frame.locator('article button').evaluateAll(buttons => {
    buttons.forEach((button, i) => button.setAttribute('aria-checked', String(i === 1)));
  });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [], targets: [{ commentId: 'one', hoverPoint: point }] });
  await expect(current.focus(saved, false, true)).resolves.toMatchObject({ locationKind: 'exact', hoverPoint: point });
  await current.frame.locator('h2').evaluate(el => { el.textContent = 'Meter 48'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  await expect(current.focus(saved, true)).resolves.toMatchObject({ hidden: true });
});

test('[P1] a revised layout needs the same unique surface and record, even after focus', async ({ page }) => {
  const surface = (name: string, description: string) =>
    `<div id="panel"><div class="probe" style="width:100%;height:280px">
      <h1 style="margin:0">${name}</h1><article data-record-id="A7"><h3>Invoice A7</h3><p>${description}</p></article>
    </div></div>`;
  const original = await preview(page);
  await original.render(surface('Review', 'Previous total'));
  const saved = await original.capture('.probe', { x: 620, y: 230 });
  expect(saved.position.replay?.kind).toBe('point');
  const current = await preview(page, '230:abca');
  const revised = surface('Summary', 'Total including tax');
  await current.render(revised);
  await current.verify(saved, true);
  const watch = () => current.watch([{ ...saved, id: 'one' }]);
  await current.frame.locator('article').evaluate(el => el.setAttribute('data-record-id', 'A8'));
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  for (const html of [
    revised + revised,
    revised.replace('<article', '<aside').replace('</article>', '</aside>'),
    revised + '<button style="position:fixed;inset:0">Cover</button>',
    '<h1>Summary</h1>',
  ]) {
    await current.render(html);
    expect((await current.focus(saved, true)).locationKind).not.toBe('exact');
  }
});

test('[P1] a revised source keeps a local background but rejects duplicate regions and stale gestures', async ({ page }) => {
  const card = '<div><div><section style="position:relative;height:240px;isolation:isolate"><h2>Order 49</h2><span>Open</span>'
    + '<div class="probe" aria-hidden="true" style="position:absolute;right:0;bottom:0;z-index:-1"></div></section><footer>History</footer></div></div>';
  const original = await preview(page);
  await original.render('<h1>Orders</h1>' + card);
  const saved = await original.capture();
  expect(saved.position.replay?.kind).toBe('point');
  const current = await preview(page, '300:bcee');
  await current.render('<h1>Sales</h1>' + card);
  await current.verify(saved, true);
  await current.render('<h1>Sales</h1>' + card + card);
  expect((await current.focus(saved, true)).locationKind).not.toBe('exact');

  const action = '<button>Run</button><div hidden>' + card + '</div>';
  const script = `<script>document.querySelector('button').onclick = () => {
    document.body.dataset.clicked = 'yes';
    document.querySelector('[hidden]').hidden = false;
  }</script>`;
  await original.render(action, script);
  await original.frame.getByRole('button').click();
  const behindAction = await original.capture();
  expect(behindAction.position.replay?.steps.length).toBeGreaterThan(0);
  await current.render(action, script);
  expect((await current.focus(behindAction, false, false, true)).locationKind).not.toBe('exact');
  await expect(current.frame.locator('body')).not.toHaveAttribute('data-clicked', 'yes');
});

test('[P1] elements and a linked menu still verify their owner across revisions', async ({ page }) => {
  const markup = '<h1>Assets</h1><article data-record-id="device-46"><button aria-controls="choices" aria-haspopup="listbox">Type</button>'
    + '<ul id="choices" role="listbox" hidden><li role="option" class="probe">Sensor</li></ul></article>';
  const script = `<script>document.querySelector('button').onclick = () => { document.querySelector('ul').hidden = false; }</script>`;
  const original = await preview(page);
  await original.render(markup, script);
  const control = await original.capture('button');
  await original.frame.getByRole('button').click();
  const option = await original.capture();
  const current = await preview(page, '300:abcd');
  await current.render(markup + '<footer>Updated</footer>', script);
  expect((await current.focus(control, false, false, true)).locationKind).toBe('exact');
  await current.verify(option, true);
  await current.render(markup.replace('device-46', 'device-47'), script);
  for (const pin of [control, option]) {
    expect((await current.focus(pin, false, false, true)).locationKind).not.toBe('exact');
  }
  await expect(current.frame.getByRole('listbox')).toBeHidden();
});

test('[P1] a decorative background keeps its point in the same live record after reflow', async ({ page }) => {
  const ui = await preview(page);
  const render = (width: number, power: string, record = 'B2-086') => ui.render(
    '<div id="app"><div><section><h2>' + record + '</h2><span>Power ' + power + ' kW</span>'
      + '<div class="probe" aria-hidden="true"></div></section><footer><div></div>History</footer></div></div>',
    `<style>section { position:relative; isolation:isolate; width:${width}px; height:100px }
      .probe { position:absolute; right:0; bottom:0; z-index:-1 }
      footer div { width:24px; height:24px }</style>`,
  );
  await render(300, '41.60');
  const saved = await ui.capture();
  expect(saved.position.replay?.kind).toBe('point');
  expect(saved.position.contentPoint?.region?.heading).toBe('B2-086');
  await render(400, '38.25');
  // The click was 80% across the section, which grew by 100px.
  const point = { x: saved.hoverPoint!.x + 80, y: saved.hoverPoint!.y };
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact', hoverPoint: point });
  expect(await ui.focus(saved, false, false, true)).toMatchObject({ locationKind: 'exact', hoverPoint: point });

  await ui.frame.locator('section').evaluate(el => {
    const button = document.createElement('button');
    button.style.cssText = 'position:absolute;inset:0';
    el.append(button);
  });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render(400, '38.25', 'B2-087');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] an older decorative background hit on the app wrapper verifies the local record', async ({ page }) => {
  const ui = await preview(page);
  const render = (power: string, record = 'B2-086') => ui.render(
    '<div id="app"><div><section><h2>' + record + '</h2><span>Power ' + power + ' kW</span>'
      + '<div class="probe" aria-hidden="true"></div></section><footer>' + 'History '.repeat(30) + power + '</footer></div></div>',
    `<style>section { position:relative; isolation:isolate; width:300px; height:100px }
      .probe { position:absolute; right:0; bottom:0; z-index:-1 }</style>
      <script>document.querySelector('main').replaceWith(document.getElementById('app'))</script>`,
  );
  await render('41.60');
  // Reproduce an older capture that climbed past the empty hit to the app wrapper.
  await ui.frame.locator('.probe').evaluate(el => el.removeAttribute('aria-hidden'));
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target.key?.value).toBe('app');
  expect(saved.position.replay?.hit).toBeDefined();
  await render('39.55');
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
  // A visible pin must also pass the mounted-frame check. A miss here
  // replaces the preview and loses the live readings for neighboring pins.
  expect(await ui.focus(saved, false, true)).toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
  expect(await ui.focus(saved, false, false, true)).toMatchObject({ locationKind: 'exact', hoverPoint: saved.hoverPoint });
  await ui.frame.locator('.probe').evaluate(el => { el.onclick = () => {}; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
  await render('39.55', 'B2-087');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
});

test('[P1] a Vue 2 static header retains its blank point across a component update and cold load', async ({ page }) => {
  const ui = await preview(page);
  const vue = await readFile(createRequire(import.meta.url).resolve('vue2/dist/vue.min.js'), 'utf8');
  const render = () => ui.render('<div id="app"></div><footer>Footer</footer>', `<script>${vue}</script><script>
    const view = { data: () => ({ n: 0 }), template: '<section><header class="probe"><span>A</span><b>B</b></header>'
      + '<button @click="n++">Refresh {{n}}</button></section>' };
    new Vue({ render: h => h(view) }).$mount('#app');
  </script>`);
  await render();
  await ui.frame.getByRole('button').click();
  await expect(ui.frame.getByRole('button')).toHaveText('Refresh 1');
  const saved = await ui.capture();
  expect(saved.position.replay?.kind).toBe('point');
  await render();
  await ui.verify(saved, true);
});

test('[P1] a Vue static key cannot replace the enclosing scope or a real record key', async ({ page }) => {
  const ui = await preview(page);
  const render = (contents: string) => ui.render('<section id="intro">' + contents + '</section>');
  const title = '<p class="probe">Device overview</p>';
  await render(title);
  const saved = await ui.capture();
  const owner = saved.position.artifactAnchor!.owner!;
  owner.itemKey = 'vue:__static__0';
  owner.parentKeys = [];
  await render(title);
  expect((await ui.focus(saved, false, true)).locationKind).toBe('exact');
  await render('<article data-id="new-record">' + title + '</article>');
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
  await ui.render('<section id="intro"></section>' + title);
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
});

test('[P1] header points verify the page and hit without restoring unrelated filters, menus or pagination', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string) => ui.render(
    `<section data-od-page-id="${id}" data-od-page-active>`
    + '<header class="probe"><span>A</span><b>B</b></header>'
    + '<button aria-pressed="false">Filter</button><button aria-current="page">1</button>'
    + '<ul role="listbox" hidden><li role="option">Important</li></ul></section><footer>Footer</footer>',
    `<script>
      const [filter, pager] = document.querySelectorAll('button');
      filter.onclick = () => filter.setAttribute('aria-pressed', 'true');
      pager.onclick = () => pager.textContent = '3';
    </script>`,
  );
  await render('events');
  await ui.frame.getByText('Filter').click();
  await ui.frame.getByText('1').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.kind).toBe('point');
  const menu = ui.frame.getByRole('listbox', { includeHidden: true });
  await menu.evaluate(el => el.removeAttribute('hidden'));
  const withMenu = await ui.capture();
  await render('events');
  await ui.verify(withMenu, true);
  await expect(menu).toBeHidden();
  await menu.evaluate(el => el.removeAttribute('hidden'));
  await ui.verify(saved);
  await ui.verify(saved, true);
  await expect(menu).toBeVisible();
  await expect(ui.frame.getByText('Filter')).toHaveAttribute('aria-pressed', 'false');
  await expect(ui.frame.getByText('1')).toBeVisible();
  await menu.evaluate(el => { el.style.cssText = 'position:fixed;inset:0;margin:0'; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render('devices');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a verified search field does not replay unrelated table pagination', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string) => ui.render(
    `<section data-od-page-id="${id}" data-od-page-active><input class="probe" placeholder="Search alarms">`
    + '<button aria-current="page" onclick="this.textContent=3">1</button></section>',
  );
  await render('events');
  await ui.frame.getByRole('button').click();
  const saved = await ui.capture();
  await render('events');
  await ui.verify(saved, true);
  expect(await ui.frame.getByRole('button').innerText()).toBe('1');
  await render('devices');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a page title region with no header tag ignores an unrelated selection', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string) => ui.render(
    `<section data-od-page-id="${id}" data-od-page-active>`
    + '<div class="probe" style="width:400px"><h1 style="font:12px sans-serif">Devices</h1><span></span></div>'
    + '<button aria-pressed="false" onclick="this.setAttribute(\'aria-pressed\', \'true\')">Filter</button></section>',
  );
  await render('devices');
  await ui.frame.getByRole('button').click();
  const saved = await ui.capture();
  delete saved.position.artifactAnchor;
  delete saved.position.anchorId;
  await render('devices');
  expect((await ui.focus(saved, false, true)).locationKind).toBe('exact');
  await expect(ui.frame.getByRole('button')).toHaveAttribute('aria-pressed', 'false');
  await render('events');
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
});

for (const layer of ['menu', 'dialog']) {
  test('[P1] restores only the verified ' + layer + ' without changing background pagination', async ({ page }) => {
    const ui = await preview(page);
    const render = (owner = 'alarm-A') => ui.render(
      '<button id="pager" aria-current="page">1</button>'
      + `<article data-id="${owner}"><button id="open" aria-controls="layer">Severity</button></article>`
      + (layer === 'menu'
        ? '<ul id="layer" role="listbox" hidden><li class="probe" role="option">Important</li></ul>'
        : '<div id="layer" role="dialog" aria-label="Details" hidden><button class="probe">Details</button></div>'),
      `<script>
        const pager = document.querySelector('#pager');
        pager.onclick = () => pager.textContent = '3';
        document.querySelector('#open').onclick = () => document.querySelector('#layer').hidden = false;
      </script>`,
    );
    await render();
    const pager = ui.frame.locator('#pager');
    const trigger = ui.frame.locator('#open');
    await pager.click();
    await trigger.click();
    const saved = await ui.capture();
    expect(saved.position.artifactAnchor?.display?.steps.at(-1)?.kind).toBe(layer);
    await render();
    await ui.verify(saved, true);
    expect(await pager.innerText()).toBe('1');
    await render('alarm-B');
    await pager.click();
    await trigger.click();
    expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
    if (layer === 'menu') {
      await render();
      await pager.click();
      await trigger.evaluate(el => {
        el.setAttribute('aria-controls', 'other');
        el.insertAdjacentHTML('afterend', '<ul role="listbox" id="other" hidden></ul>'
          + '<button aria-controls="layer" onclick="document.getElementById(\'layer\').hidden=false">Status</button>');
      });
      await ui.frame.getByText('Status').click();
      expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
    }
  });
}

test('[P1] keeps a form pin when locating an option moves its menu to the document body', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<h1>Equipment</h1><p>' + 'Equipment details. '.repeat(10) + '</p>'
    + '<section data-od-id="area" style="height:320px">'
    + '<div class="el-select" role="combobox" aria-label="Department" aria-controls="departments">Department'
    + '<ul role="listbox" id="departments" hidden><li class="probe" role="option">IT</li></ul></div>'
    + '<footer>Save</footer></section>',
    `<script>
      const menu = document.querySelector('ul');
      document.querySelector('.el-select').onclick = () => {
        document.body.append(menu);
        menu.hidden = false;
      };
    </script>`,
  );
  await render();
  const area = await ui.capture('section');
  expect(area.position.artifactAnchor?.target.tag).toBe('section');
  await ui.frame.getByRole('combobox').click();
  const option = await ui.capture();
  await render();
  const watch = () => ui.watch([{ ...area, id: 'area' }, { ...option, id: 'one' }]);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  await ui.verify(option, true);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await expect(ui.frame.locator('section')).toHaveAttribute('data-comment-anchor', area.position.anchorId!);
  const footer = ui.frame.locator('footer');
  await footer.evaluate(el => { el.textContent = 'Delete'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['area'] });
  await footer.evaluate(el => { el.textContent = 'Save'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.getByRole('listbox').evaluate(el => { el.style.cssText = 'position:fixed;inset:0'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['area'] });
});

test('[P1] keeps pins captured with different sets of inline menus across a cold replay', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<header>Dashboard</header><article data-od-id="report" style="height:320px">Report'
    + '<div role="combobox" aria-controls="regions" aria-label="Region" aria-errormessage="error">Region<span id="error"></span>'
    + '<ul id="regions" role="listbox" hidden><li class="probe" role="option"> West </li></ul></div>'
    + '<div role="combobox" aria-controls="teams" aria-label="Team">Team<ul id="teams" role="listbox" hidden><li role="option">IT</li></ul></div>'
    + '<div role="combobox" aria-controls="years" aria-label="Year">Year<ul id="years" role="listbox" hidden><li role="option">2026</li></ul></div>'
    + '</article>', `<script>
      for (const field of document.querySelectorAll('[role=combobox]')) {
        const menu = field.querySelector('ul');
        field.onclick = () => { document.body.append(menu); menu.hidden = !menu.hidden; };
      }
    </script>`,
  );
  await render();
  const first = await ui.capture('article', { x: 60, y: 200 });
  const region = ui.frame.getByRole('combobox', { name: 'Region' });
  const team = ui.frame.getByRole('combobox', { name: 'Team' });
  await team.click();
  await team.click();
  await region.click();
  const option = await ui.capture();
  await region.click();
  const second = await ui.capture('article', { x: 360, y: 200 });
  expect(second.position.artifactAnchor?.target.text).toBe('ReportRegionTeamYear');
  expect(first.position.artifactAnchor?.target).toEqual(second.position.artifactAnchor?.target);

  // Older comments included only the options still inside the report at capture.
  function legacy(saved: Message, caption: string) {
    const copy = structuredClone(saved);
    copy.position.artifactAnchor!.target.text = caption;
    copy.position.reference!.fingerprint!.text = caption;
    copy.position.reference!.ancestorChain[0]!.identity.text = 'Dashboard' + caption;
    return copy;
  }
  const comments = [
    { ...legacy(first, 'ReportRegion West TeamITYear2026'), id: 'left' },
    { ...legacy(second, 'ReportRegionTeamYear2026'), id: 'right' },
    { ...await ui.capture('article', { x: 200, y: 200 }), id: 'new' },
  ];
  await render();
  // A staged preview receives the other threads only after it restores the selected one.
  await ui.watch([{ ...option, id: 'one' }]);
  await ui.verify(option, true);
  await ui.frame.locator('#error').evaluate(el => { el.textContent = 'Choose region'; });
  await expect(ui.watch(comments)).resolves.toMatchObject({
    hiddenCommentIds: [],
    targets: expect.arrayContaining(comments.map(({ id, hoverPoint }) => expect.objectContaining({ commentId: id, hoverPoint }))),
  });
  await ui.frame.locator('article').evaluate(el => { el.firstChild!.textContent = 'Invoices'; });
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['left', 'right', 'new'] });
});

test('[P1] a filter pin replays the click when its tooltip appears before or during the press', async ({ page }) => {
  const ui = await preview(page);
  const render = (show: string) => ui.render(
    '<button aria-expanded="false">Filters</button>'
    + '<div id="hint" class="el-tooltip__popper" hidden>Expand filters</div>'
    + '<section hidden><input class="probe" placeholder="Object code"></section>',
    `<script>
      const button = document.querySelector('button'), hint = document.querySelector('#hint');
      button.__vue__ = { $el: button, popperElm: hint };
      button.addEventListener('${show}', () => hint.hidden = false);
      button.onmouseleave = () => hint.hidden = true;
      button.onclick = () => {
        const panel = document.querySelector('section');
        panel.hidden = !panel.hidden;
        button.setAttribute('aria-expanded', String(!panel.hidden));
        hint.textContent = panel.hidden ? 'Expand filters' : 'Collapse filters';
      };
    </script>`,
  );
  const button = ui.frame.getByRole('button', { name: 'Filters' });
  for (const show of ['pointerdown', 'mouseenter']) {
    await render(show);
    await button.click();
    await expect(ui.frame.locator('#hint')).toBeVisible();
    const saved = await ui.capture();
    expect(saved.position.replay?.steps.map(step => step.action)).toEqual(['click']);
    await button.click();
    await expect(ui.frame.locator('.probe')).toBeHidden();
    await render(show);
    await ui.verify(saved, true);
  }
});

test('[P1] pins inside a toggle tooltip keep their hover path across consecutive picks', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button aria-expanded="false" aria-describedby="hint">Filters</button>'
    + '<div role="tooltip" id="hint" hidden><span class="probe">Show fields</span></div>',
    `<script>document.querySelector('button').onmouseenter = () => document.querySelector('#hint').hidden = false;</script>`,
  );
  await render();
  await ui.frame.getByRole('button').hover();
  const first = await ui.capture();
  const second = await ui.capture();
  expect(second.position.replay?.view).toBe(first.position.replay?.view);
  for (const saved of [first, second]) {
    expect(saved.position.replay?.steps.map(step => step.action)).toEqual(['hover']);
    await render();
    await ui.verify(saved, true);
  }
});

test('[P1] a toggle with an interactive tooltip retains the hover that enables its click', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button id="filters" aria-expanded="false" aria-describedby="hint">Filters</button>'
    + '<div role="tooltip" id="hint" hidden><button>Reset filters</button></div>'
    + '<section hidden><input class="probe" placeholder="Object code"></section>',
    `<script>
      const button = document.querySelector('#filters'), hint = document.querySelector('#hint');
      button.onmouseenter = () => hint.hidden = false;
      button.onclick = () => {
        if (hint.hidden) return;
        hint.hidden = true;
        button.setAttribute('aria-expanded', 'true');
        document.querySelector('section').hidden = false;
      };
    </script>`,
  );
  await render();
  await ui.frame.locator('#filters').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps.map(step => step.action)).toEqual(['hover', 'click']);
  await render();
  await ui.verify(saved, true);
});

test('[P1] a sidebar pin ignores temporary panel text but still verifies the page and heading', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string) => ui.render(
    `<section data-od-page-id="${id}" data-od-page-active><aside data-od-id="sidebar" style="height:300px">`
    + '<h2>Accounts</h2><button>Help</button></aside></section>',
    `<script>document.querySelector('button').onclick = () => {
      document.querySelector('aside').insertAdjacentHTML('beforeend', '<div role="tooltip">Account settings</div>');
    }</script>`,
  );
  await render('billing');
  const sidebar = await ui.capture('aside');
  const watch = () => ui.watch([{ ...sidebar, id: 'sidebar' }]);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.getByRole('button').click();
  await expect(ui.frame.getByRole('tooltip', { name: 'Account settings' })).toBeVisible();
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.getByRole('heading').evaluate(el => { el.textContent = 'Orders'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['sidebar'] });
  await render('inventory');
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['sidebar'] });
});

test('[P1] form pins survive submission, validation updates and reset without masking a changed field', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<h2>Profile</h2><section data-od-id="profile" style="height:360px"><form>'
    + '<label>Name<input aria-errormessage="name-error"></label><span id="name-error"></span>'
    + '<label>Team<input></label><button type="button">Submit</button><button type="reset">Reset</button></form></section>',
    `<script>
      const form = document.querySelector('form');
      form.querySelector('button').onclick = () => {
        document.querySelector('#name-error').textContent = 'Enter name';
        form.insertAdjacentHTML('beforeend', '<div class="el-form-item__error">Choose team</div><p role="alert">Review fields</p>');
      };
      form.onreset = () => {
        document.querySelector('#name-error').textContent = '';
        form.querySelectorAll('.el-form-item__error,[role=alert]').forEach(el => el.remove());
      };
    </script>`,
  );
  await render();
  const first = await ui.capture('section', { x: 40, y: 260 });
  const comments = [{ ...first, id: 'before' }];
  expect(first.position.artifactAnchor?.target.tag).toBe('section');
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.getByRole('button', { name: 'Submit' }).click();
  await expect(ui.frame.getByRole('alert')).toBeVisible();
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: [] });
  const second = await ui.capture('section', { x: 440, y: 260 });
  expect(second.position.artifactAnchor?.target).toEqual(first.position.artifactAnchor?.target);
  comments.push({ ...second, id: 'after' });
  const onError = { ...await ui.capture('.el-form-item__error'), id: 'error' };
  await ui.frame.locator('#name-error').evaluate(el => { el.textContent = 'Name too short'; });
  await expect(ui.watch([...comments, onError])).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.getByRole('button', { name: 'Reset' }).click();
  await expect(ui.frame.getByRole('alert')).toHaveCount(0);
  await expect(ui.watch([...comments, onError])).resolves.toMatchObject({ hiddenCommentIds: ['error'] });
  await render();
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.locator('label').last().evaluate(el => { el.firstChild!.textContent = 'Office'; });
  await expect(ui.watch(comments)).resolves.toMatchObject({ hiddenCommentIds: ['before', 'after'] });
});

test('[P1] a dialog hides only pins under its panel or an opaque backdrop', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button aria-controls="review">Review</button><section data-od-id="work" style="height:400px">Work</section>'
    + '<div id="review" role="dialog" aria-modal="true" aria-label="Review" hidden style="position:fixed;inset:0;background:rgba(0,0,0,.3)">'
    + '<article style="position:absolute;left:300px;top:80px;width:300px;height:250px;background:white">Loading</article></div>',
    `<script>document.querySelector('button').onclick = () => {
      const dialog = document.querySelector('#review');
      document.body.append(dialog);
      dialog.querySelector('article').innerHTML = '<p class="probe">Review details</p>';
      dialog.hidden = false;
    }</script>`,
  );
  await render();
  const edge = await ui.capture('section', { x: 40, y: 150 });
  const center = await ui.capture('section', { x: 440, y: 150 });
  edge.position.reference!.ancestorChain[0]!.identity.text = 'ReviewWorkLoading';
  await ui.frame.getByRole('button').click();
  const details = await ui.capture();
  await render();
  const watch = () => ui.watch([{ ...edge, id: 'edge' }, { ...center, id: 'center' }, { ...details, id: 'one' }]);
  await ui.watch([{ ...details, id: 'one' }]);
  await ui.verify(details, true);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['center'] });
  await ui.frame.getByRole('dialog').evaluate(el => { el.style.background = 'white'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['edge', 'center'] });
});

test('[P1] a revealed element skips a menu and a page round trip before its own entry', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button aria-controls="level" aria-haspopup="listbox">Level</button><ul role="listbox" id="level" hidden><li>High</li></ul>'
    + '<nav><button aria-current="page">Events</button><button>Devices</button></nav>'
    + '<button id="more" aria-expanded="false">Details</button><section hidden><input class="probe" placeholder="Serial"></section>',
    `<script>
      const menu = document.querySelector('ul');
      document.querySelector('[aria-controls]').onclick = () => {
        document.body.dataset.detour = 'menu';
        menu.hidden = !menu.hidden;
      };
      for (const link of document.querySelectorAll('nav button')) link.onclick = () => {
        document.body.dataset.detour = 'page';
        document.querySelector('[aria-current]').removeAttribute('aria-current');
        link.setAttribute('aria-current', 'page');
      };
      document.querySelector('#more').onclick = event => {
        event.target.setAttribute('aria-expanded', 'true');
        document.querySelector('section').hidden = false;
      };
    </script>`,
  );
  await render();
  for (const name of ['Level', 'Level', 'Devices', 'Events', 'Details', 'Level']) await ui.frame.getByText(name).click();
  const saved = await ui.capture();
  expect(saved.position.replay?.kind).toBe('element');
  await render();
  await ui.verify(saved, true);
  expect(await ui.frame.locator('body').getAttribute('data-detour')).toBeNull();
  await expect(ui.frame.getByRole('listbox')).toBeHidden();
});

test('[P1] the same payment button in two groups resolves on arrival without replaying a dialog round trip', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<h1>December</h1><button id="month">September</button><section hidden>'
    + '<div>Invoiced<button class="probe">Alipay</button></div>'
    + '<div>Pending<button>Alipay</button></div>'
    + '<button id="code">Show code</button><dialog><button>Close</button></dialog></section>',
    `<script>
      const dialog = document.querySelector('dialog');
      document.querySelector('#month').onclick = () => {
        document.querySelector('h1').textContent = 'September';
        document.querySelector('section').hidden = false;
      };
      document.querySelector('#code').onclick = () => {
        document.body.dataset.opened = 'yes';
        dialog.showModal();
      };
      dialog.querySelector('button').onclick = () => dialog.close();
    </script>`,
  );
  await render();
  for (const name of ['September', 'Show code', 'Close']) await ui.frame.getByText(name).click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.scope?.text).toContain('Invoiced');
  expect(saved.position.replay?.steps).toHaveLength(3);
  for (const replayAttempt of [undefined, 'full'] as const) {
    await render();
    await ui.frame.locator('.probe').evaluate(button => {
      const group = button.parentElement!;
      group.parentElement!.append(group);
    });
    const request = { ...saved, replayAttempt };
    await ui.verify(request, true);
    await expect(ui.frame.locator('body')).not.toHaveAttribute('data-opened');
    expect((await ui.focus(saved, true)).locationKind).toBe('exact');
  }
  await render();
  await ui.frame.locator('.probe').evaluate(button => {
    const group = button.parentElement!;
    group.after(group.cloneNode(true));
  });
  const ambiguous = await ui.focus(saved, false, false, true);
  expect(ambiguous.locationKind).not.toBe('exact');
  expect(ambiguous.retryReplay).toBe('full');
});

test('[P1] a failed shortcut retries the recorded route in a clean preview and ignores stale results', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button aria-pressed="false">Load</button><button aria-expanded="false">Show</button><section hidden><b class="probe">Report</b></section>',
    `<script>
      const [load, show] = document.querySelectorAll('button');
      let ready = false, attempted = false;
      load.onclick = () => {
        ready = !attempted;
        load.setAttribute('aria-pressed', String(load.getAttribute('aria-pressed') !== 'true'));
      };
      show.onclick = () => {
        attempted = true;
        show.setAttribute('aria-expanded', 'true');
        if (ready) document.querySelector('section').hidden = false;
      };
    </script>`,
  );
  await render();
  for (const name of ['Load', 'Load', 'Show']) await ui.frame.getByText(name).click();
  const saved = { ...await ui.capture(), id: 'one' };
  let serial = 0;
  const lifecycle = createCommentPreviewLifecycle<typeof saved>({
    requestId: () => String(++serial), canReplay: () => true, abort() {}, timedOut() {}, render() {},
  });
  async function attempt() {
    await render();
    const response = ui.receive('od:comment-focus-result');
    const focus = lifecycle.focus!;
    await ui.iframe.evaluate((el: HTMLIFrameElement, message) => el.contentWindow!.postMessage(message, '*'), {
      ...saved, type: 'od:comment-focus', commentId: saved.id, staged: !focus.mountedOnly, homeOnly: focus.homeOnly,
      mountedOnly: focus.mountedOnly,
      requestId: focus.id, replayAttempt: focus.replayAttempt,
    });
    return response;
  }
  try {
    lifecycle.start(saved);
    expect(lifecycle.focus?.mountedOnly).toBe(true);
    const probe = await attempt();
    expect(probe.locationKind).not.toBe('exact');
    expect(lifecycle.result('1', saved.id, probe, false)).toBe(false);
    const first = await attempt();
    expect(first.locationKind).not.toBe('exact');
    expect(lifecycle.result('2', saved.id, first, false)).toBe(false);
    expect(lifecycle.focus?.id).toBe('3');
    expect(lifecycle.result('2', saved.id, first, false)).toBe(false);
    const second = await attempt();
    expect(second.locationKind).toBe('exact');
    expect(lifecycle.result('3', saved.id, second, true)).toBe(true);
    await expect(ui.frame.getByText('Report')).toBeVisible();
  } finally { lifecycle.reset(); }
});

async function paginatedPreview(page: Page) {
  const ui = await preview(page);
  const render = (count: number, options: { legacyPage?: number; gap?: boolean } = {}) => ui.render(
    `<main class="probe" style="width:420px;height:${options.gap ? 600 : 360}px">`
    + '<div class="el-table"><table style="width:100%"><tbody></tbody></table></div>'
    + '<div class="el-pagination"></div></main>'
    + '<button aria-haspopup="listbox" aria-controls="level">Level</button><button aria-haspopup="listbox" aria-controls="status">Status</button>'
    + '<div id="level" role="listbox" hidden>Important</div><div id="status" role="listbox" hidden>Pending</div>',
    `<script>
      for (const field of document.querySelectorAll('[aria-controls]')) {
        field.onclick = () => {
          const menu = document.getElementById(field.getAttribute('aria-controls'));
          for (const other of document.querySelectorAll('[role=listbox]')) if (other !== menu) other.hidden = true;
          menu.hidden = !menu.hidden;
          for (const trigger of document.querySelectorAll('[aria-controls]')) {
            trigger.setAttribute('aria-expanded', String(!document.getElementById(trigger.getAttribute('aria-controls')).hidden));
          }
          document.body.dataset.opened = 'yes';
        };
      }
      const grid = document.querySelector('.el-table'), pager = document.querySelector('.el-pagination');
      const owner = {}, count = ${count};
      grid.__vue__ = { $parent:owner, $el:grid, store:{ states:{ columns:[{id:'name'}] } } };
      const binding = { $parent:owner, $el:pager, $nextTick:fn => queueMicrotask(fn), internalPageCount:count,
        internalPageSize:4, total:count * 4 - 3, handleCurrentChange:go };
      if (!${!!options.legacyPage}) pager.__vue__ = binding;
      function go(page) {
        binding.internalCurrentPage = page;
        pager.dataset.current = String(page);
        pager.dataset.moves = String(Number(pager.dataset.moves || 0) + 1);
        const rows = page === count ? 1 : 4;
        grid.__vue__.data = Array.from({length:rows}, (_, i) => ({ id:i }));
        grid.querySelector('tbody').innerHTML = '<tr><td style="height:60px">Device</td></tr>'.repeat(rows);
        pager.replaceChildren();
        for (const n of new Set([1, page, Math.min(page + 1, count), count])) {
          const b = document.createElement('button');
          b.textContent = n;
          b.onclick = () => go(n);
          pager.append(b);
        }
      }
      go(${options.legacyPage ?? 1});
      pager.dataset.moves = '0';
    </script>`,
  );
  const pager = ui.frame.locator('.el-pagination');
  return { ...ui, render, pager };
}

test('[P1] a late pager can satisfy an incidental hover before replay opens a dialog', async ({ page }) => {
  const ui = await paginatedPreview(page);
  async function render(phase: 'manual' | 'together' | 'later' | 'hover') {
    await ui.render(2);
    await ui.pager.evaluate((pager: HTMLElement, phase) => {
      pager.hidden = true;
      pager.closest('main')!.classList.remove('probe');
      const section = document.createElement('section');
      pager.before(section);
      section.innerHTML = '<button>Reports</button><h2 hidden>Results</h2>'
        + '<div hidden><button aria-haspopup="true">Sort</button><button aria-haspopup="true">Sort</button></div>'
        + '<button>Details</button><dialog><button class="probe" data-comment-anchor="detail">Export</button></dialog>';
      const sort = section.querySelector('div')!;
      if (phase === 'hover') sort.lastElementChild!.remove();
      sort.onmouseover = () => {
        document.body.dataset.hovered = 'yes';
        if (phase === 'hover') pager.hidden = false;
      };
      section.querySelector('button')!.onclick = () => {
        section.querySelector('h2')!.hidden = false;
        sort.hidden = phase === 'together';
        if (phase === 'together' || phase === 'later') requestAnimationFrame(() => {
          sort.hidden = false;
          pager.hidden = false;
        });
      };
      section.querySelector<HTMLButtonElement>('div + button')!.onclick = () => section.querySelector('dialog')!.showModal();
    }, phase);
  }
  await render('manual');
  await ui.frame.getByText('Reports').click();
  // During capture the cursor crossed the header while pagination was still mounting.
  await ui.frame.getByText('Sort').first().hover();
  await ui.pager.evaluate((pager: HTMLElement) => { pager.hidden = false; });
  await ui.pager.getByText('2').click();
  await ui.frame.getByText('Details').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toMatchObject([
    { action: 'click' }, { action: 'hover' }, { pagination: { page: 2 } }, { action: 'click' },
  ]);

  for (const phase of ['together', 'later'] as const) {
    await render(phase);
    await ui.verify(saved, true);
    await expect(ui.pager).toHaveAttribute('data-current', '2');
    await expect(ui.frame.locator('body')).not.toHaveAttribute('data-hovered');
  }
  await render('hover');
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).toHaveAttribute('data-hovered', 'yes');

  await render('manual');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-hovered');
  await expect(ui.frame.locator('dialog')).not.toBeVisible();
});

test('[P1] pagination records a blank point and restores it without scanning even on 100 pages', async ({ page }) => {
  const ui = await paginatedPreview(page);
  const { render, pager } = ui;
  // The same gap is exposed on every page. Neither an unobstructed hit nor
  // fewer rows on the last page can identify an unrecorded destination.
  for (const gap of [true, false]) {
    await render(100, { legacyPage: gap ? 73 : 100, gap });
    const legacy = await ui.capture();
    expect(legacy.position.replay).toMatchObject({ kind: 'point', steps: [] });
    await render(100, { gap });
    for (const staged of [false, true]) {
      const result = await ui.focus(legacy, false, false, staged);
      expect(result.locationKind).toBe('text');
      expect(result.hoverPoint).toBeUndefined();
    }
    await expect(pager).toHaveAttribute('data-current', '1');
    await expect(pager).toHaveAttribute('data-moves', '0');
  }

  // Repeated clicks should still produce a single destination, even past the
  // replay limit and when the destination button is collapsed on cold load.
  await render(100, { gap: true });
  for (let n = 2; n <= 73; n++) await ui.frame.getByRole('button', { name: String(n), exact: true }).click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toMatchObject([{ pagination: { page: 73, size: 4 } }]);
  await render(100, { gap: true });
  await ui.verify(saved, true);
  await expect(pager).toHaveAttribute('data-current', '73');
  await expect(pager).toHaveAttribute('data-moves', '1');
});

test('[P1] a paginated blank point ignores unrelated dropdowns unless they cover the hit', async ({ page }) => {
  const ui = await paginatedPreview(page);
  const { render, pager } = ui;
  await render(3);
  await ui.frame.getByText('Level').click();
  await ui.frame.getByText('Status').click();
  await ui.frame.getByText('Status').click();
  await pager.getByText('3').click();
  const afterMenus = await ui.capture();
  await render(3);
  await ui.verify(afterMenus, true);
  await expect(pager).toHaveAttribute('data-current', '3');
  expect(await ui.frame.locator('body').getAttribute('data-opened')).toBeNull();

  await ui.frame.getByText('Level').click();
  const withMenu = await ui.capture();
  await render(3);
  await ui.verify(withMenu, true);
  await expect(pager).toHaveAttribute('data-current', '3');
  expect(await ui.frame.locator('body').getAttribute('data-opened')).toBeNull();
  await ui.frame.getByText('Status').click();
  await ui.verify(withMenu);
  await ui.verify(afterMenus);
  const menu = ui.frame.getByRole('listbox');
  await expect(menu).toBeVisible();
  await menu.evaluate(el => { el.style.cssText = 'position:fixed;inset:0'; });
  expect((await ui.focus(withMenu, true)).locationKind).not.toBe('exact');
  await render(3);
  await ui.frame.getByText('Status').click();
  await ui.verify(afterMenus, true);
  await expect(pager).toHaveAttribute('data-current', '3');
  await expect(menu).toHaveText('Pending');
  const anotherPoint = await ui.capture();
  await render(3);
  await ui.verify(anotherPoint, true);
  await expect(pager).toHaveAttribute('data-current', '3');

  await render(3);
  await ui.frame.getByText('Level').click();
  await pager.getByText('3').click();
  await expect(menu).toHaveText('Important');
  const acrossPages = await ui.capture();
  await render(3);
  await ui.verify(acrossPages, true);
  await expect(pager).toHaveAttribute('data-current', '3');
  expect(await ui.frame.locator('body').getAttribute('data-opened')).toBeNull();
});

test('[P1] chart layout pins ignore ECharts tooltip text but still verify the surrounding legend', async ({ page }) => {
  const ui = await preview(page);
  const render = (tip: string, legend = 'Late') => ui.render(
    '<div class="probe" data-od-id="path-1"><div _echarts_instance_="ec_1">'
    + '<div><canvas data-zr-dom-id="zr_0" width="20" height="10"></canvas></div>'
    + '<div style="position: absolute; visibility: hidden">' + tip + '</div></div>'
    + '<span>' + legend + '</span></div>',
  );
  await render('Late 58');
  const saved = await ui.capture('.probe', { x: 100, y: 40 });
  expect(saved.position.replay?.kind).toBe('point');
  await render('');
  await ui.verify(saved, true);
  await render('Early 21');
  await ui.verify(saved);
  await render('Late 58', 'Other');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] chart surfaces keep their host and relative hit across redraws', async ({ page }) => {
  const ui = await preview(page);
  const render = (host: string, tick: string, cursor = '') => ui.render(
    '<article id="' + host + '"><h2>Trend ' + tick + '</h2><div class="recharts-wrapper">'
    + '<svg class="probe recharts-surface" role="application"><rect width="120" height="48"/>'
    + '<text y="12">' + tick + '</text>' + cursor + '</svg></div></article>'
    + '<article id="other"><svg class="recharts-surface" role="application"><rect width="120" height="48"/></svg></article>',
  );
  await render('sales', 'Monday', '<path class="recharts-tooltip-cursor" d="M0 10h80" />');
  const saved = await ui.capture('.probe', { x: 90, y: 32 });
  await render('sales', 'Tuesday');
  await ui.verify(saved, true);
  expect(saved.position.replay).toMatchObject({ kind: 'point', target: { tag: 'svg' } });
  expect(saved.position.replay?.target.region).toBeTruthy();
  await ui.frame.locator('.probe').evaluate(node => node.insertAdjacentHTML('beforeend', '<circle cx="90" cy="32" r="8"/>'));
  await ui.verify(saved);
  await render('returns', 'Monday');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] chart labels can change on either renderer without swapping keyed surfaces', async ({ page }) => {
  const ui = await preview(page);
  for (const tag of ['canvas', 'svg']) {
    const render = (label: string, key: string) => ui.render(
      '<article id="report"><div><' + tag + ' class="probe" role="graphics-document" aria-label="' + label
      + '" data-comment-key="' + key + '"></' + tag + '></div></article>',
    );
    await render('Monday 55', 'sales');
    const saved = await ui.capture();
    await render('Tuesday 42', 'sales');
    await ui.verify(saved, true);
    await render('Monday 55', 'returns');
    expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  }
});

test('[P1] legacy SVG chart anchors tolerate a missing hover path only inside their recorded card', async ({ page }) => {
  const ui = await preview(page);
  // Use the ordinary SVG picker to produce the old geometry-based element record.
  const render = (id: string, chart: boolean, cursor: boolean) => ui.render(
    '<article id="' + id + '"><h2>Trend</h2><div><svg role="application" class="probe ' + (chart ? 'recharts-surface' : '') + '">'
    + '<text y="15">Sales</text>' + (cursor ? '<path d="M0 10h80"/>' : '') + '</svg></div></article>',
  );
  await render('sales', false, true);
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target.resourceHash).toBeTruthy();
  await render('sales', true, false);
  await ui.verify(saved, true);
  await render('other', true, false);
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render('sales', false, false);
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] nested repeated controls follow a unique ancestor after the cards reorder', async ({ page }) => {
  const ui = await preview(page);
  const render = (ids: string[]) => ui.render(ids.map(id =>
    '<article id="' + id + '"><div aria-label="Period"><section><div role="radiogroup" aria-label="Period">'
    + '<button role="radio" aria-checked="true">Month</button><button role="radio" aria-checked="false">Week</button>'
    + '</div></section></div></article>').join('') + '<p class="probe" style="display:none">Weekly result</p>',
    `<script>for (const group of document.querySelectorAll('[role=radiogroup]')) group.lastChild.onclick = () => {
      document.body.dataset.clicked = group.closest('article').id;
      document.querySelector('.probe').setAttribute('aria-current', 'page');
      document.querySelector('.probe').style.display = 'block';
    }</script>`);
  await render(['users', 'sales']);
  await ui.frame.locator('#sales').getByText('Week').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps[0]?.control.region).toBeTruthy();
  await render(['sales', 'users']);
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).toHaveAttribute('data-clicked', 'sales');
  for (const ids of [['users'], ['sales', 'sales']]) {
    await render(ids);
    expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
    await expect(ui.frame.locator('body')).not.toHaveAttribute('data-clicked');
  }
});

test('[P1] legacy repeated radios require the recorded path and selection outcome to agree', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(['users', 'sales'].map(id =>
    '<article id="' + id + '"><div role="radiogroup" aria-label="Period">'
    + '<button role="radio" aria-checked="true" class="selected">Month</button><button role="radio" aria-checked="false">Week</button>'
    + '</div></article>').join('') + '<p class="probe">Monthly</p>',
    `<script>for (const group of document.querySelectorAll('[role=radiogroup]')) group.lastChild.onclick = () => {
      document.body.dataset.clicked = group.closest('article').id;
      group.firstChild.setAttribute('aria-checked', 'false');
      group.firstChild.className = '';
      group.lastChild.setAttribute('aria-checked', 'true');
      group.lastChild.className = 'selected';
      document.querySelector('.probe').textContent = 'Weekly';
    }</script>`);
  await render();
  await ui.frame.locator('#sales').getByText('Week').click();
  const saved = await ui.capture();
  const step = saved.position.replay!.steps[0]!;
  delete step.control.region;
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).toHaveAttribute('data-clicked', 'sales');
  await render();
  const wrongEffect = structuredClone(saved);
  wrongEffect.position.replay!.steps[0]!.effect = wrongEffect.position.replay!.view = 'ffffffffffffffff';
  expect((await ui.focus(wrongEffect, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-clicked');
  await render();
  step.control.path = '0000000000000000';
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-clicked');
});

test('[P1] canvas pins belong to the chart container across remounts', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string, instance: string, title = 'Trend') => ui.render(
    '<section><h2>' + title + '</h2><div id="' + id + '" aria-label="' + title + '" _echarts_instance_="' + instance + '">'
    + '<div><canvas class="probe" data-zr-dom-id="zr_0"></canvas></div></div></section>'
    + '<section><div id="distribution" _echarts_instance_="ec_2"><div><canvas data-zr-dom-id="zr_0"></canvas></div></div></section>',
  );
  await render('trend', 'ec_1');
  const saved = await ui.capture();
  expect(saved.position.replay).toMatchObject({ kind: 'point', target: { tag: 'canvas' } });
  await render('trend', 'ec_3', 'Updated');
  await ui.verify(saved, true);
  await ui.frame.locator('h2').evaluate(el => el.remove());
  await ui.verify(saved);
  await ui.frame.locator('#trend').evaluate(el => { el.id = 'other'; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render('unrelated', 'ec_1');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] replay opens the recorded chart panel even when its caption changes', async ({ page }) => {
  const ui = await preview(page);
  const render = (title: string) => ui.render(
    '<button aria-expanded="false">Report</button><section hidden><h2>' + title + '</h2>'
    + '<div _echarts_instance_="ec_1"><div><canvas class="probe"></canvas></div></div></section>',
    `<script>document.querySelector('button').onclick = function(){
      this.setAttribute('aria-expanded', 'true');
      document.querySelector('section').hidden = false;
    };</script>`,
  );
  await render('June');
  await ui.frame.getByRole('button').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toHaveLength(1);
  await render('July');
  await ui.verify(saved, true);
});

test('[P1] a legacy canvas pin needs both its original renderer path and a corroborating point', async ({ page }) => {
  const ui = await preview(page);
  const chart = '<div _echarts_instance_="ec_1"><div><canvas class="probe" data-zr-dom-id="zr_0"></canvas></div></div>';
  const markup = chart + chart.replace('probe', 'peer').replace('ec_1', 'ec_2');
  await ui.render(markup);
  const legacy = await ui.capture();
  // The pre-container capture stored the plain canvas fingerprint.
  delete legacy.position.replay!.target.region;
  await ui.render(markup);
  await ui.verify(legacy, true);
  await ui.render('<p>Shifted</p>' + markup);
  expect((await ui.focus(legacy, true)).locationKind).not.toBe('exact');
});

test('[P1] blank document points ignore the transient picker overlay on cold replay', async ({ page }) => {
  const ui = await preview(page);
  await ui.render('<button>Controls</button>');
  await ui.frame.locator('html').evaluate(el => el.append(document.createElement('od-comment-pins')));
  const response = ui.receive('od:comment-target');
  const box = await ui.iframe.boundingBox();
  await page.keyboard.down('Alt');
  await page.mouse.click(box!.x + 400, box!.y + 400);
  await page.keyboard.up('Alt');
  const saved = await response;
  expect(saved.position.replay).toMatchObject({ kind: 'point', target: { tag: 'html' } });
  await ui.render('<button>Controls</button>');
  expect(await ui.focus(saved, false, false, true)).toMatchObject({ locationKind: 'exact' });
});

test('[P1] keeps a layout target distinct from its nested content when a clock advances', async ({ page }) => {
  const ui = await preview(page);
  const render = (clock: string) => ui.render(
    '<div data-od-id="layout" class="probe"><div><span>Overview</span><time>' + clock + '</time></div></div>',
  );
  await render('15:17');
  const saved = await ui.capture();
  await render('15:18');
  await ui.verify(saved);
  await expect(ui.focus(saved, true)).resolves.toMatchObject({ locationKind: 'exact' });
  await render('15:19');
  await ui.frame.locator('span').evaluate(el => { el.textContent = 'Other record'; });
  expect((await ui.focus(saved)).locationKind).not.toBe('exact');
});

for (const pager of ['HUI', 'native']) {
  test(`[P1] comment 55 restores a keyed category and retains navigation after ${pager} pagination`, async ({ page }) => {
    const ui = await preview(page);
    const render = (capture: boolean) => ui.render(
      '<nav><a href="#/event" aria-current="page">Events</a><a href="#/resource">Resources</a></nav>'
      + '<section hidden><aside><div title="Device">Device</div><div title="Alarm">Alarm</div></aside>'
      + '<div role="tablist"><div role="tab" aria-selected="true"></div></div>'
      + `<div><table ${pager === 'HUI' ? 'class="h-table__body"' : 'id="attributes"'}><tbody>`
      + '<tr><td class="code"></td><td><span class="probe"></span></td></tr></tbody></table></div>'
      + '<nav><button>1</button><button>4</button></nav></section>',
      `<script>
        const [events, resources] = document.links;
        const panel = document.querySelector('section'), tab = document.querySelector('[role=tab]');
        const row = document.querySelector('tr'), pages = [...document.querySelectorAll('button')];
        const owner = {};
        const pagination = { parent:owner, vnode:{ el:pages[0].parentNode }, props:{} };
        const columns = [{ id:'code', property:'code' }, { id:'name', property:'name' }];
        const table = { parent:owner, vnode:{ el:row.closest('div') }, props:{ rowKey:'code' },
          setupState:{ store:{ states:{ columns:{ value:columns } } } } };
        function go(page) {
          pagination.props.currentPage = Number(page);
          if ('${pager}' === 'native') pages.forEach(b => b.setAttribute('aria-current', b.textContent === page ? 'page' : 'false'));
          const code = page === '4' ? 'status' : 'name';
          if ('${pager}' === 'native') row.dataset.rowKey = code;
          row.querySelector('.code').textContent = code;
          row.querySelector('span').textContent = page === '4' ? 'Enabled' : 'Name';
        }
        pages.forEach(b => b.onclick = () => go(b.textContent));
        const children = [...document.querySelectorAll('aside div')].map(el => {
          const key = el.title.toLowerCase();
          el.style.cursor = 'pointer';
          el.onclick = () => { tab.id = 'tab-' + key; tab.textContent = el.title; go('1'); };
          return { type:'div', el, key, props:{ onClick:el.onclick } };
        });
        if ('${pager}' === 'HUI') {
          pagination.vnode.el.className = 'h-pagination';
          table.vnode.el.className = 'h-table';
          children.push({ component:table }, { component:pagination });
        }
        panel._vnode = { children };
        resources.onclick = e => {
          e.preventDefault();
          events.removeAttribute('aria-current');
          resources.setAttribute('aria-current', 'page');
          panel.hidden = false;
          children[0].el.click();
        };
        if (${capture}) { resources.click(); children[1].el.click(); go('4'); }
      </script>`,
    );
    await render(true);
    const saved = await ui.capture();
    expect(saved.position.replay?.steps).toEqual([]);
    expect(saved.position.artifactAnchor?.row).toMatchObject({ page: 4, key: { value: 'status' } });
    await render(false);
    await ui.verify(saved, true);
    await expect(ui.frame.locator('[role=tab]')).toHaveText('Alarm');
    await expect(ui.frame.locator('.code')).toHaveText('status');
    await ui.verify(saved);

    const next = await ui.capture();
    expect(next.position.artifactAnchor?.row?.page).toBe(4);
    expect(next.position.artifactAnchor?.display?.steps.map(step => step.trigger.text)).toEqual(['Resources', 'Alarm']);
    expect(next.position.replay?.steps.map(step => step.control.tag)).toEqual(['a', 'div', 'button']);
    expect(next.position.replay?.steps.at(-1)?.effect).toBe(next.position.replay?.view);
    await render(false);
    await ui.verify(next, true);
    const recaptured = await ui.capture();
    expect(recaptured.position.replay?.steps).toEqual(next.position.replay?.steps);
    expect(recaptured.position.artifactAnchor?.display).toEqual(next.position.artifactAnchor?.display);
    await render(false);
    await ui.verify(recaptured, true);

    // The row still belongs to the same category, table and column with a filter menu open.
    await render(true);
    await ui.frame.locator('main').evaluate(el => {
      el.insertAdjacentHTML('beforeend', '<ul role="listbox"><li role="option">Important</li></ul>');
    });
    await ui.verify(saved, true);
    await expect(ui.frame.getByRole('listbox')).toBeVisible();
  });
}

test('[P1] reopens a verified destination without replaying a detour on the home page', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<nav><a aria-current="page" href="#events">Events</a><a href="#models">Models</a></nav>'
    + '<button aria-pressed="false">Filter events</button><section hidden><input class="probe" placeholder="Model"></section>',
    `<script>
      const filter = document.querySelector('button');
      filter.onclick = () => {
        filter.dataset.clicked = 'yes';
        filter.setAttribute('aria-pressed', String(filter.getAttribute('aria-pressed') !== 'true'));
      };
      const [events, models] = document.links;
      models.onclick = event => {
        event.preventDefault();
        events.removeAttribute('aria-current');
        models.setAttribute('aria-current', 'page');
        document.querySelector('section').hidden = false;
      };
    </script>`,
  );
  await render();
  const filter = ui.frame.getByText('Filter events');
  await filter.click();
  await filter.click();
  await ui.frame.getByText('Models').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toHaveLength(3);
  expect(saved.position.artifactAnchor?.display?.steps.at(-1)?.trigger.text).toBe('Models');
  await render();
  await ui.verify(saved, true);
  expect(await filter.getAttribute('data-clicked')).toBeNull();
});

test('[P1] comment 9 keeps the route to a remounted input after an unobserved dismissal', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string, placeholder = 'Model name') => ui.render(
    '<nav><a aria-current="page" href="#events">Events</a><a href="#models">Models</a></nav>'
    + '<input placeholder="Event name"><aside hidden><button aria-expanded="false">Options</button>'
    + `<input type="text" class="probe" id="${id}" placeholder="${placeholder}"></aside>`,
    `<script>
      const [events, models] = document.links;
      const options = document.querySelector('button');
      models.onclick = event => {
        event.preventDefault();
        events.removeAttribute('aria-current');
        models.setAttribute('aria-current', 'page');
        document.querySelector('aside').hidden = false;
      };
      options.onclick = () => options.setAttribute('aria-expanded', 'true');
      document.onkeydown = event => {
        if (event.key === 'Escape') options.setAttribute('aria-expanded', 'false');
      };
    </script>`,
  );
  await render('h-id-8777-26');
  await ui.frame.getByText('Models').click();
  const options = ui.frame.getByText('Options');
  await options.click();
  const opened = await ui.capture();
  expect(opened.position.replay?.steps).toHaveLength(2);
  await options.press('Escape');
  await options.click();
  await ui.capture();
  await options.press('Escape');
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toEqual(opened.position.replay?.steps.slice(0, 1));
  expect(saved.position.artifactAnchor?.target.placeholder).toBe('Model name');
  expect(saved.position.artifactAnchor?.target.key).toBeUndefined();
  await render('h-id-3321-26');
  await ui.verify(saved, true);

  // Older records include both opens, but no matching dismissals.
  const legacy = structuredClone(saved);
  const steps = opened.position.replay!.steps;
  legacy.position.replay!.steps = [...steps, steps[1]!];
  legacy.position.artifactAnchor!.target.key = { attribute: 'id', value: 'h-id-8777-26' };
  await render('h-id-5261-26');
  await ui.verify(legacy, true);
  expect((await ui.focus(legacy, false, true)).locationKind).toBe('exact');
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await render('h-id-5261-26', 'Another field');
  expect((await ui.focus(legacy, false, false, true)).locationKind).not.toBe('exact');
});

test('[P1] replays the outer tab header when nested wrappers share its identity', async ({ page }) => {
  const ui = await preview(page);
  const header = '<div class="probe" style="width:520px"><div style="width:180px"><div><div role="tablist">'
    + '<button role="tab" aria-selected="true">Devices</button><button role="tab">Alarms</button>'
    + '</div></div></div></div>';
  const render = (markup = header) => ui.render(
    '<button aria-controls="resources" aria-expanded="false">Resources</button><section id="resources" hidden>'
    + markup + '</section>',
    '<script>document.querySelector("button").onclick = function(){ this.setAttribute("aria-expanded","true"); document.querySelector("section").hidden=false; }</script>',
  );
  await render();
  await ui.frame.getByRole('button', { name: 'Resources' }).click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toHaveLength(1);
  // An unresolved layout comment has replay evidence but no projected anchor.
  delete saved.position.anchorId;
  delete saved.position.artifactAnchor;
  await render();
  await ui.verify(saved, true);
  await ui.verify(saved);
  await render(header + header);
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
});

test('[P1] distinguishes composite controls and nested dialog wrappers with identical text', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<div class="el-select"><input placeholder="Region" readonly></div>'
    + '<div class="el-select"><input placeholder="Building" readonly></div>'
    + '<dialog aria-label="Buildings"><div><div class="probe"><form>Choose</form></div></div></dialog>',
    `<script>
      document.querySelector('[placeholder="Building"]').parentNode.onclick = () => document.querySelector('dialog').showModal();
    </script>`,
  );
  await render();
  await ui.frame.getByPlaceholder('Building').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toMatchObject([{ control: { tag: 'div' } }]);
  await render();
  await ui.verify(saved, true);
  await expect(ui.focus(saved, true)).resolves.toMatchObject({ locationKind: 'exact' });
});

test('[P1] a calendar day label keeps its full date and reopens on its declared page', async ({ page }) => {
  const ui = await preview(page);
  const render = (initial: string, month = 8) => ui.render(
    '<section data-od-page-id="home">Home</section><section data-od-page-id="booking">'
    + '<button class="el-date-editor" aria-controls="dates" aria-expanded="false">Arrival</button></section>'
    + '<div class="el-date-picker el-picker-panel" id="dates" hidden><table>'
    + '<tr><td><span class="probe">25</span></td></tr></table></div>',
    `<script>
      const editor = document.querySelector('button'), popup = document.querySelector('#dates');
      const active = () => document.querySelector('[data-od-page-active]').dataset.odPageId;
      function show(id) {
        for (const el of document.querySelectorAll('section')) {
          el.hidden = el.dataset.odPageId !== id;
          el.toggleAttribute('data-od-page-active', !el.hidden);
        }
      }
      show('${initial}');
      window.odCommentPresentation = {
        describe: () => ({ entry: 'hotel', pageKey: active(), dependencies: [{ key: 'page', value: active() }] }),
        entries: { hotel: { page: { sideEffect: 'display', read: active, set: show,
          verify: (id, context, current) => id === current } } }
      };
      const picker = popup.__vue__ = { $el: popup, date: new Date(2025, ${month}, 1),
        getDateOfCell() { return new Date(2025, this.date.getMonth(), 25); } };
      editor.__vue__ = { $el: editor, picker, get pickerVisible() { return !popup.hidden; },
        set pickerVisible(value) { popup.hidden = !value; editor.setAttribute('aria-expanded', String(value)); } };
      editor.onclick = () => { editor.__vue__.pickerVisible = true; };
      popup.onclick = () => { document.body.dataset.selected = 'yes'; };
    </script>`,
  );
  await render('booking');
  await ui.frame.locator('button').click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.optionValue).toBe('2025-09-25');
  await render('home', 9);
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-selected');
  await expect(ui.frame.locator('#dates').evaluate(el =>
    (el as HTMLElement & { __vue__: { date: Date } }).__vue__.date.getMonth())).resolves.toBe(8);

  // Older captures retained the observed gesture and a candidate, but no anchor.
  const legacy = structuredClone(saved);
  legacy.position.reference!.unresolved = { sourceRevision: '100:abcd', reason: 'targetInsufficient',
    candidate: legacy.position.artifactAnchor!.display! };
  delete legacy.position.anchorId;
  delete legacy.position.artifactAnchor;
  await render('home');
  await ui.verify(legacy, true);
  await render('home', 9);
  expect((await ui.focus(legacy, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-selected');
});

for (const target of ['subtitle', 'row', 'menu'] as const) {
  test('[P1] cold replay restores the declared page after ambiguous actions for a ' + target, async ({ page }) => {
    const ui = await preview(page);
    const render = () => ui.render(
      '<section data-od-page-id="home" data-od-page-active><button>Attendance</button></section>'
      + '<section data-od-page-id="attendance" hidden><button>Review</button><button>Review</button></section>'
      + '<section data-od-page-id="checkin" hidden>'
      + {
        row: '<table><tr><td>A12</td><td><span class="probe">Idle</span></td></tr></table>',
        subtitle: '<p class="probe">Recent check-ins</p>',
        menu: '<button id="building" aria-haspopup="listbox" aria-controls="options" aria-expanded="false">Building</button>'
          + '<ul role="listbox" id="options" hidden><li role="option">A</li><li role="option" class="probe">B</li></ul>',
      }[target] + '</section>',
      `<script>
        document.querySelector('main').removeAttribute('id');
        const active = () => document.querySelector('[data-od-page-active]').dataset.odPageId;
        function show(id) {
          for (const el of document.querySelectorAll('section')) {
            el.hidden = el.dataset.odPageId !== id;
            el.toggleAttribute('data-od-page-active', !el.hidden);
          }
        }
        document.querySelector('button').onclick = () => {
          document.body.dataset.visitedAttendance = 'yes';
          show('attendance');
        };
        const building = document.querySelector('#building');
        if (building) building.onclick = () => {
          document.querySelector('#options').hidden = false;
          building.setAttribute('aria-expanded', 'true');
        };
        for (const button of document.querySelectorAll('[data-od-page-id="attendance"] button')) {
          button.onclick = () => { document.body.dataset.reviewed = 'yes'; show('checkin'); };
        }
        window.odCommentPresentation = {
          describe: () => ({ entry: 'school', pageKey: active(), dependencies: [{ key: 'page', value: active() }] }),
          entries: { school: { page: { sideEffect: 'display', read: active, set: show,
            verify: (id, context, current) => id === current } } }
        };
      </script>`,
    );
    await render();
    await ui.frame.getByText('Attendance').click();
    await ui.frame.getByText('Review').first().click();
    if (target === 'menu') await ui.frame.getByText('Building').click();
    const saved = await ui.capture();
    expect(saved.position.replay?.steps).toHaveLength(target === 'menu' ? 3 : 2);
    expect(saved.position.artifactAnchor?.view.pageId).toBe('checkin');
    if (target === 'row') {
      expect(saved.position.artifactAnchor?.row?.cells).toEqual(['A12', 'Idle']);
      // A table can have a declared page and row but no separate shortcut to the view.
      delete saved.position.artifactAnchor!.display;
    }
    async function reopen(position: PreviewCommentPosition) {
      await render();
      await ui.frame.locator('main').evaluate(main => {
        main.insertAdjacentHTML('beforeend', `<style>
          @keyframes enter { from { transform: translateY(12px) } to { transform: translateY(0) } }
          [data-od-page-id="checkin"][data-od-page-active] { animation: enter 2s both }
        </style>`);
      });
      let staged = false;
      let serial = 0;
      const lifecycle = createCommentPreviewLifecycle({
        requestId: () => 'cold-' + ++serial, canReplay: () => true, abort() {}, timedOut() {},
        render(state) { staged = state.pending === state.focus?.id; },
      });
      lifecycle.start({ id: 'one', position });
      try {
        if (lifecycle.focus?.mountedOnly) {
          const probe = await ui.focus({ ...saved, position }, false, true);
          expect(probe.locationKind).not.toBe('exact');
          lifecycle.result(lifecycle.focus.id, 'one', probe, false);
        }
        const response = ui.receive('od:comment-focus-result');
        const { id, homeOnly } = lifecycle.focus!;
        await ui.iframe.evaluate((el: HTMLIFrameElement, message) => el.contentWindow!.postMessage(message, '*'), {
          ...saved, position, type: 'od:comment-focus', commentId: 'one', requestId: id, homeOnly, staged,
        });
        return await response;
      } finally { lifecycle.cancel(); }
    }
    const result = await reopen(saved.position);
    expect(result.locationKind).toBe('exact');
    await expect(ui.frame.locator('body')).not.toHaveAttribute('data-reviewed', 'yes');
    expect(await ui.frame.locator('body').getAttribute('data-visited-attendance')).toBeNull();
    expect(await ui.frame.locator('.probe').evaluate((el, p) =>
      el === document.elementFromPoint(p!.x, p!.y), result.hoverPoint)).toBe(true);
    if (target === 'row') {
      const stale = await reopen({ ...saved.position,
        replay: { ...saved.position.replay!, sourceRevision: '200:1234' },
        artifactAnchor: { ...saved.position.artifactAnchor!, sourceRevision: '200:1234' },
      });
      expect(stale).toMatchObject({ locationKind: 'text', hidden: true });
      await expect(ui.frame.locator('[data-od-page-active]')).toHaveAttribute('data-od-page-id', 'home');
    }
  });
}

test('[P1] a legacy row click can match the second live refresh without using a candidate path', async ({ page }) => {
  await page.clock.install();
  const ui = await preview(page);
  const render = (time: string) => ui.render(
    '<table><thead><tr><th>Order ID</th><th>Clock</th><th>Action</th></tr></thead>'
    + '<tbody><tr><td>ABC123</td><td>' + time + '</td><td><button>Details</button></td></tr></tbody></table>'
    + '<dialog aria-label="Order"><dl><dt>Order ID</dt><dd>ABC123</dd><dt>Start</dt><dd class="probe">14:00</dd></dl></dialog>',
    '<script>document.querySelector("button").onclick = () => document.querySelector("dialog").showModal()</script>',
  );
  await render('00:00:02');
  await ui.frame.getByRole('button').click();
  const saved = await ui.capture();
  // Older captures kept only the observed click and the visible dialog text.
  delete saved.position.anchorId;
  delete saved.position.artifactAnchor;
  saved.position.reference!.unresolved = { sourceRevision: '100:abcd', reason: 'missingEntry' };
  await render('00:00:00');
  await ui.frame.locator('td').nth(1).evaluate(cell => {
    window.addEventListener('message', event => {
      if (event.data?.type !== 'od:comment-focus') return;
      cell.setAttribute('data-replaying', '');
      let tick = 0;
      setInterval(() => { cell.textContent = '00:00:0' + ++tick; }, 1000);
    });
  });
  const focus = ui.focus(saved, false, false, true);
  await expect(ui.frame.locator('[data-replaying]')).toHaveCount(1);
  await page.clock.runFor(2300);
  expect(await focus).toMatchObject({ locationKind: 'exact' });
  await expect(ui.frame.locator('.probe')).toBeVisible();
  await ui.frame.locator('dd').first().evaluate(el => { el.textContent = 'DEF456'; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a legacy live row replays the recorded button even when readings never repeat', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  const ui = await preview(page);
  const render = (id = 'ABC123', action = 'Details') => ui.render(
    '<table><thead><tr><th>Order ID</th><th>Duration</th><th>Fee</th><th>Action</th></tr></thead>'
    + '<tbody><tr><td>' + id + '</td><td>00:42:27</td><td>35.38</td><td><button>' + action + '</button></td></tr></tbody></table>'
    + '<dialog aria-label="Order"><dl><dt>Order ID</dt><dd>' + id + '</dd><dt>Plate</dt><dd class="probe">XYZ</dd></dl></dialog>',
    '<script>document.querySelector("button").onclick = () => document.querySelector("dialog").showModal()</script>',
  );
  await render();
  await ui.frame.getByRole('button').click();
  const saved = await ui.capture();
  const candidate = saved.position.artifactAnchor!.display!;
  expect(candidate.steps[0]?.owner?.tag).toBe('tr');
  delete saved.position.anchorId;
  delete saved.position.artifactAnchor;
  saved.position.reference!.unresolved = { sourceRevision: '100:abcd', reason: 'missingEntry', candidate };
  async function reload(id?: string, action?: string) {
    await render(id, action);
    await ui.frame.locator('tbody tr').evaluate((row: HTMLTableRowElement) => {
      row.cells[1]!.textContent = '00:43:12';
      row.cells[2]!.textContent = '35.94';
    });
  }
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'));
  await reload();
  await ui.frame.locator('body').evaluate(body => {
    window.addEventListener('message', event => {
      if (event.data?.type === 'od:comment-focus') body.setAttribute('data-replaying', '');
    });
  });
  const replay = ui.verify(saved, true);
  await expect(ui.frame.locator('[data-replaying]')).toHaveCount(1);
  await page.clock.runFor(500);
  const opened = await ui.frame.locator('dialog').isVisible();
  await page.clock.resume();
  await replay;
  expect(opened).toBe(true);
  for (const [id, action] of [['DEF456', 'Details'], ['ABC123', 'Cancel']]) {
    await reload(id, action);
    expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
    await expect(ui.frame.locator('dialog')).not.toBeVisible();
  }
});

test('[P1] a live row dialog follows the verified record across ticks and reordering', async ({ page }) => {
  const ui = await preview(page);
  const render = (ids: string[], time: string, detail?: string) => ui.render(
    '<table><thead><tr><th>Order ID</th><th>Duration</th><th>Action</th></tr></thead><tbody>'
    + ids.map(id => '<tr><td>' + id + '</td><td>' + time + '</td><td><button>Details</button></td></tr>').join('')
    + '</tbody></table><dialog aria-label="Order"><dl><dt>Order ID</dt><dd></dd>'
    + '<dt>Start</dt><dd class="probe">14:00</dd></dl></dialog>',
    `<script>document.querySelectorAll('button').forEach(button => button.onclick = () => {
      document.querySelector('dd').textContent = ${JSON.stringify(detail)} || button.closest('tr').cells[0].textContent;
      document.querySelector('dialog').showModal();
    })</script>`,
  );
  await render(['ABC123', 'DEF456'], '00:01:03');
  await ui.frame.getByRole('button').first().click();
  await ui.frame.locator('td').nth(1).evaluate(el => { el.firstChild!.nodeValue = '00:01:04'; });
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.steps[0]?.table?.row.key?.value).toBe('ABC123');
  await render(['DEF456', 'ABC123'], '00:02:15');
  await ui.verify(saved, true);
  await expect(ui.frame.locator('dd').first()).toHaveText('ABC123');
  await ui.frame.locator('dd').first().evaluate(el => { el.textContent = 'DEF456'; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render(['ABC123', 'ABC123'], '00:02:15');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('dialog')).not.toBeVisible();
  await render(['ABC123'], '00:02:15', 'DEF456');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
});

function fixedGrid(ids: string[]) {
  const header = '<thead><tr><th class="code">ID</th><th class="team"><div><div class="label">Team</div></div></th><th class="actions">Actions</th></tr></thead>';
  return `<div class="el-table">
    <table>${header}</table>
    <div class="el-table__body-wrapper"><table><tbody>${ids.map(id =>
      `<tr><td class="code">${id}</td><td class="team">Design</td><td class="actions">View</td></tr>`).join('')}</tbody></table></div>
    <div class="el-table__fixed-right"><div style="height:0;overflow:hidden"><table>${header}</table></div>
    <table><tbody>${ids.map(id => `<tr><td class="actions"><button data-open="${id}">View</button></td></tr>`).join('')}</tbody></table>
    </div></div>`;
}

function fixedTable(ids: string[], other: string[] = []) {
  return `<section id="list">${fixedGrid(ids)}${other.length ? fixedGrid(other) : ''}</section>
    <div role="dialog" aria-label="Details" hidden><strong></strong> · <div class="el-table">
    <table><thead><tr><th>Record</th></tr></thead></table><span class="probe">Empty</span></div></div>`;
}

const fixedScript = `<script>
  for (const grid of document.querySelectorAll('#list .el-table')) {
    grid.__vue__ = { $el:grid, store:{ states:{ columns:[
      {id:'code', property:'id'}, {id:'team', property:'team'}, {id:'actions', fixed:'right'}
    ] } } };
  }
  const panel = document.querySelector('[role=dialog]');
  for (const button of document.querySelectorAll('#list button')) button.onclick = () => {
    panel.querySelector('strong').textContent = button.dataset.open;
    panel.hidden = false;
  };
</script>`;

test('[P1] changing field values in a native table respect the row key and heading', async ({ page }) => {
  const ui = await preview(page);
  const table = (key: string, label: string, value: string) => `<table id="orders">
    <thead><tr><th>Name</th><th>${label}</th></tr></thead>
    <tbody><tr data-row-key="${key}"><td>Alex</td><td><span class="probe">${value}</span></td></tr></tbody></table>`;
  await ui.render(table('a', 'Amount', '10'));
  const saved = await ui.capture();
  await ui.render(table('a', 'Amount', '20'));
  await ui.verify(saved, true);
  for (const conflict of [table('b', 'Amount', '20'), table('a', 'Balance', '20')]) {
    await ui.render(conflict);
    expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  }
});

test('[P1] changing field values keep the original row and column across reloads', async ({ page }) => {
  const ui = await preview(page);
  const grid = (ids: string[], value: string) => fixedTable(ids).replace('Design', `<span class="probe">${value}</span>`)
    .replace('<span class="probe">Empty</span>', '');
  await ui.render(grid(['R101', 'R102'], 'Monday'), fixedScript);
  const saved = await ui.capture();
  await ui.render(grid(['R101', 'R102'], 'Tuesday'), fixedScript);
  await ui.verify(saved, true);
  for (const ids of [['R102', 'R103'], ['R101', 'R101']]) {
    await ui.render(grid(ids, 'Tuesday'), fixedScript);
    expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  }
});

test('[P1] changing field values preserve a fixed opener and its labelled dialog field', async ({ page }) => {
  const ui = await preview(page);
  const panel = (label: string, value: string) => fixedTable(['R101', 'R102']).replace('Design', value)
    .replace('<span class="probe">Empty</span>', `<dl><dt>${label}</dt><dd class="probe">${value}</dd></dl>`);
  await ui.render(panel('Total', '10'), fixedScript);
  await ui.frame.locator('button').first().click();
  const saved = await ui.capture();
  await ui.render(panel('Total', '20'), fixedScript);
  await ui.verify(saved, true);
  await ui.render(panel('Balance', '20'), fixedScript);
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
});

test('[P1] HUI fixed opener keeps its own table when the dialog mounts another table', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(fixedTable(['R101', 'R102']), fixedScript);
  await ui.frame.locator('button').first().click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.steps[0]?.table?.row.cells[0]).toBe('R101');
  await ui.render(fixedTable(['R102', 'R101']), fixedScript);
  await ui.verify(saved, true);
  await expect(ui.frame.locator('strong')).toHaveText('R101');
  await ui.render(fixedTable(['R101', 'R101']), fixedScript);
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('[role=dialog]')).toBeHidden();
});

test('[P1] HUI fixed legacy click requires a unique record shared with the dialog', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(fixedTable(['R101', 'R102']), fixedScript);
  await ui.frame.locator('button').first().click();
  const saved = await ui.capture();
  const { artifactAnchor, reference } = saved.position;
  if (!reference?.fingerprint || !artifactAnchor?.owner || !artifactAnchor.display?.steps[0]?.table) {
    throw new Error('Missing row opener or owner in the captured dialog');
  }
  delete artifactAnchor.display.steps[0].table.scope;
  reference.unresolved = { sourceRevision: artifactAnchor.sourceRevision, owner: artifactAnchor.owner,
    reason: 'entryAmbiguous', candidate: artifactAnchor.display };
  delete saved.position.anchorId;
  delete saved.position.artifactAnchor;
  saved.selector = reference.fingerprint.selector;
  await ui.render(fixedTable(['R101', 'R102']), fixedScript);
  await ui.verify(saved, true);
  await expect(ui.frame.locator('strong')).toHaveText('R101');
  for (const ids of [['R102', 'R103'], ['R101', 'R101']]) {
    await ui.render(fixedTable(ids), fixedScript);
    expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
    await expect(ui.frame.locator('[role=dialog]')).toBeHidden();
  }
});

test('[P1] HUI mirrored headers bind to the main column independently of data rows', async ({ page }) => {
  const ui = await preview(page);
  const label = '#list .el-table > table .label';
  const pager = (page: number) => `<div class="el-pagination"><button aria-current="page">${page}</button></div>`;
  await ui.render(fixedTable(['R101', 'R102']) + pager(1), fixedScript);
  const saved = await ui.capture(label);
  const { artifactAnchor, reference } = saved.position;
  expect(artifactAnchor?.row?.columnKey).toBe('team');
  expect(artifactAnchor?.row?.page).toBeUndefined();
  const legacy = structuredClone(saved);
  if (!reference?.fingerprint || !artifactAnchor?.owner) throw new Error('Missing header owner or fingerprint');
  legacy.position.reference!.unresolved = { sourceRevision: artifactAnchor.sourceRevision,
    owner: artifactAnchor.owner, reason: 'targetInsufficient' };
  delete legacy.position.anchorId;
  delete legacy.position.artifactAnchor;
  legacy.selector = reference.fingerprint.selector;
  for (const comment of [saved, legacy]) {
    await ui.render(fixedTable([]) + pager(2), fixedScript);
    const result = await ui.focus(comment, false, true);
    expect(result.locationKind, comment === legacy ? 'legacy' : 'new').toBe('exact');
    expect(await ui.frame.locator(label).evaluate((el, pt) => document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
    await ui.render(fixedTable(['R103']).replaceAll('>Team<', '>Office<'), fixedScript);
    expect((await ui.focus(comment)).locationKind).not.toBe('exact');
  }
});

test('[P1] HUI fixed openers remain scoped when another table contains the same actions', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string) => ui.render(fixedTable(['R101', 'R102'], [id]), fixedScript);
  await render('R103');
  await ui.frame.locator('button').first().click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.steps[0]?.table?.row.cells[0]).toBe('R101');
  await render('R104');
  await ui.verify(saved, true);
  await render('R101');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('[role=dialog]')).toBeHidden();
});

test('[P1] HUI mirrored shortened header uses the displayed fixed cell', async ({ page }) => {
  const ui = await preview(page);
  const markup = fixedTable(['R101']).replace(/<div style="height:0;overflow:hidden">.*?<\/div>\s*<table><tbody>/,
    '<table><thead><tr><th class="actions">Actions</th></tr></thead></table><table><tbody>');
  const fixed = '.el-table__fixed-right th';
  await ui.render(markup, fixedScript);
  const saved = await ui.capture(fixed);
  expect(saved.position.artifactAnchor?.row?.headerRow).toBe(true);
  await ui.render(markup, fixedScript);
  const result = await ui.focus(saved, false, true);
  expect(result.locationKind).toBe('exact');
  expect(await ui.frame.locator(fixed).evaluate((el, pt) => document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
});

test('[P1] HUI fixed actions leave the marked data column visible after narrowing', async ({ page }) => {
  const ui = await preview(page);
  const render = (width: number) => ui.render(`<style>
    .el-table { position:relative; width:${width}px }
    .el-table__body-wrapper { overflow:auto }
    .el-table__body-wrapper table { width:620px; table-layout:fixed }
    .el-table__fixed-right { position:absolute; top:0; bottom:0; right:0; width:140px; background:white }
  </style>` + fixedTable(['R101']), fixedScript);
  const field = '.el-table__body-wrapper td.team';
  await render(800);
  const saved = await ui.capture(field);
  await render(380);
  const result = await ui.focus(saved, false, true);
  expect(result.locationKind).toBe('exact');
  expect(await ui.frame.locator(field).evaluate((el, pt) => document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
});

test('[P1] a hidden table on an unidentified view takes the witnessed route on the first attempt', async ({ page }) => {
  const ui = await preview(page);
  const render = (item = 'Record A') => ui.render(`
    <button type="button">Browse records</button>
    <section hidden><h2>Records</h2><table><tbody><tr data-row-key="A"><td>${item}</td>
      <td><button type="button">Show details</button></td></tr></tbody></table>
      <nav aria-label="Pages"><button data-page="1" aria-current="page">1</button><button data-page="2">2</button></nav></section>
    <dialog aria-label="Details"><p class="probe">Owner</p></dialog>`,
    `<script>
      document.querySelector('button').onclick = () => document.querySelector('section').hidden = false;
      document.querySelector('td button').onclick = () => document.querySelector('dialog').showModal();
    </script>`);
  await render();
  await ui.frame.getByText('Browse records').click();
  await ui.frame.getByText('Show details').click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.steps).toMatchObject([{ kind: 'dialog', table: { row: { cells: ['Record A', 'Show details'] } } }]);
  expect(saved.position.replay?.steps).toHaveLength(2);
  await render();
  await ui.verify(saved, true);
  await render('Record B');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('dialog')).not.toBeVisible();
});

test('[P1] cold replays a row dialog reached from a shortcut that moved after capture', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<nav><button type="button">Browse records</button></nav>'
    + '<section hidden><table><tbody><tr data-row-key="B"><td>Record B</td>'
    + '<td><button type="button">Show details</button></td></tr></tbody></table>'
    + '<nav aria-label="Pages"><button data-page="1" aria-current="page">1</button><button data-page="2">2</button></nav></section>'
    + '<dialog aria-label="Record B details"><p class="probe">Owner of Record B</p></dialog>',
    `<script>
      document.querySelector('main > nav').addEventListener('click', event => {
        if (event.target.textContent !== 'Browse records') return;
        document.querySelector('section').hidden = false;
        location.hash = '#/records';
      });
      document.querySelector('td button').onclick = () => document.querySelector('dialog').showModal();
    </script>`,
  );
  await render();
  await ui.frame.getByRole('button', { name: 'Browse records' }).click();
  await ui.frame.getByRole('button', { name: 'Show details' }).click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.display?.steps).toMatchObject([
    { kind: 'view' }, { kind: 'dialog', table: { row: { cells: ['Record B', 'Show details'] } } },
  ]);
  expect(saved.position.replay?.steps.map(step => step.action)).toEqual(['click', 'click']);
  async function reloadAfterLayoutChange() {
    await render();
    await ui.frame.locator('main > nav').evaluate(nav => {
      nav.insertAdjacentHTML('afterbegin', '<button type="button">Open dashboard</button>');
    });
  }
  await reloadAfterLayoutChange();
  const withoutObservedPath = { ...saved, position: { ...saved.position } };
  delete withoutObservedPath.position.replay;
  await expect(ui.focus(withoutObservedPath, false, false, true)).resolves.not.toMatchObject({ locationKind: 'exact' });
  await reloadAfterLayoutChange();
  await page.evaluate(saved => {
    document.body.dataset.closed = '';
    window.addEventListener('message', event => {
      if (event.data?.closedDisplayCommentId) document.body.dataset.closed = event.data.closedDisplayCommentId;
    });
    frames[0]!.postMessage({ type: 'od:comment-watch-anchors', targetScope: 'watched',
      comments: [{ ...saved, id: 'one' }] }, '*');
  }, saved);
  await ui.verify(saved, true);
  await expect(ui.frame.getByRole('dialog', { name: 'Record B details' })).toBeVisible();
  await expect(ui.focus(saved, true)).resolves.toMatchObject({ locationKind: 'exact' });
  await expect(page.locator('body')).toHaveAttribute('data-closed', '');
  await ui.frame.locator('dialog').evaluate((el: HTMLDialogElement) => el.close());
  await expect(page.locator('body')).toHaveAttribute('data-closed', 'one');
});

test('[P1] a legacy background resolved against the page can follow its deferred bundle only within the same record', async ({ page }) => {
  const ui = await preview(page);
  const base = 'https://app.test/api/projects/demo/preview/lease/reports/';
  await page.route('https://app.test/**', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  const render = (path: string, record = 'A', extra = '') => ui.render(`
    <base data-od-project-preview-base href="${base}">
    <script defer src="./bundle/runtime.js"></script>${extra}
    <article>Account ${record}<div class="probe" style="background-image:url('${path}')">
      ${'Sales report '.repeat(18)}
    </div></article>`, '<script>document.getElementById("scope").removeAttribute("id")</script>');
  await render(base + 'art/paper.png?size=1');
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target.resourceHash).toBeTruthy();
  await render(base + 'bundle/art/paper.png?size=1');
  expect((await ui.focus(saved, true)).locationKind).toBe('exact');
  await ui.verify(saved);
  for (const other of ['other/art/paper.png?size=1', 'bundle/other/paper.png?size=1', 'bundle/art/paper.png?size=2',
    'bundle/art/tile.png?size=1']) {
    await render(base + other);
    expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  }
  await render(base + 'bundle/art/paper.png?size=1', 'B');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render(base.replace('/demo/', '/other/') + 'bundle/art/paper.png?size=1');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render(base + 'bundle/art/paper.png?size=1', 'A', '<script defer src="other/runtime.js"></script>');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] a dialog image retains its project identity across task and share URLs', async ({ page }) => {
  const ui = await preview(page);
  await page.route('**/*.svg*', route => route.fulfill({
    contentType: 'image/svg+xml', body: decodeURIComponent(image.split(',')[1]!),
  }));
  const task = '<base data-od-project-preview-base href="https://app.test/api/projects/demo/preview/lease/preview-dist/">';
  const share = '<base data-od-project-root="https://share.test/content/bundle/" href="https://share.test/content/bundle/preview-dist/manager.html">';
  const render = (base: string, src: string) => ui.render(base
    + '<button aria-controls="code" onclick="document.querySelector(\'dialog\').showModal()">查看收款码</button>'
    + '<dialog id="code"><h2>收款码</h2><img class="probe" alt="收款码" src="' + src + '"></dialog>');
  const capture = async () => {
    await ui.frame.getByRole('button').click();
    return ui.capture();
  };
  const raw = '/api/projects/demo/raw/preview-dist/assets/code.svg?size=2';
  await render(share, './assets/code.svg?asset_key=temporary&size=2');
  const shared = await capture();
  await render(task, raw);
  await ui.verify(shared, true);
  await render(task, './assets/code.svg?size=2');
  const local = await capture();
  expect(local.position.artifactAnchor?.imageRevision).toBeDefined();
  expect(local.position.artifactAnchor?.imageRevision).toBe(shared.position.artifactAnchor?.imageRevision);
  expect(local.position.replay?.target.identity).toBe(shared.position.replay?.target.identity);
  await render(share, './assets/code.svg?size=2');
  await ui.verify(local, true);

  for (const other of [raw.replace('assets/', 'other/'), raw.replace('size=2', 'size=3'),
    raw.replace('/demo/', '/another/'), 'https://external.test' + raw]) {
    await render(task, other);
    const unrelated = await capture();
    expect(unrelated.position.artifactAnchor?.target.resourceHash).not.toBe(shared.position.artifactAnchor?.target.resourceHash);
    expect(unrelated.position.artifactAnchor?.imageRevision).not.toBe(shared.position.artifactAnchor?.imageRevision);
  }
});

test('[P1] restores a blank point after choosing a payment filter shared by two invoice sections', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<h1>9 月</h1><button id="july">7 月</button>'
    + '<section><h2>有发票</h2><button type="button">支付宝收款</button></section>'
    + '<section><h2>无发票</h2><button type="button">支付宝收款</button></section>'
    + '<div class="probe"></div>',
    `<script>
      for (const button of document.querySelectorAll('section button')) button.onclick = () => {
        document.body.dataset.filter = button.previousElementSibling.textContent;
        button.setAttribute('aria-pressed', 'true');
      };
      document.querySelector('#july').onclick = () => document.querySelector('h1').textContent = '7 月';
    </script>`,
  );
  await render();
  await ui.frame.getByRole('button', { name: '支付宝收款' }).last().click();
  await ui.frame.locator('#july').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.kind).toBe('point');
  expect(saved.position.replay?.steps).toHaveLength(2);
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).toHaveAttribute('data-filter', '无发票');
  await expect(ui.frame.locator('h1')).toHaveText('7 月');
  await render();
  await ui.frame.locator('section').last().locator('button').evaluate(el => el.remove());
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-filter');
});

test('[P1] replays demo form and link handlers that change the view', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<form><button type="submit">提交</button></form>'
    + '<a hidden href="/report" download>下载记录</a><h2>填写</h2><div class="probe"></div>',
    `<script>
      const title = document.querySelector('h2');
      const link = document.querySelector('a');
      document.querySelector('button').onclick = event => {
        event.preventDefault();
        link.hidden = false;
        title.textContent = '完成';
      };
      link.onclick = event => {
        event.preventDefault();
        title.textContent = '历史记录';
      };
    </script>`,
  );
  await render();
  await ui.frame.getByText('提交').click();
  await ui.frame.getByText('下载记录').click();
  const saved = await ui.capture();
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.locator('h2')).toHaveText('历史记录');
});

test('[P1] replays the demo handler that opens a linked confirmation', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button type="button" id="remove" aria-controls="confirm">Remove device</button>'
    + '<dialog id="confirm" role="alertdialog"><p class="probe">Confirm removal</p></dialog>',
    `<script>document.querySelector('#remove').onclick = () => {
      document.body.dataset.actionCalled = 'true';
      document.querySelector('#confirm').showModal();
    };</script>`,
  );
  await render();
  await ui.frame.locator('#remove').click();
  const saved = await ui.capture();
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).toHaveAttribute('data-action-called', 'true');
});

test('[P1] a keyed hover dialog survives storage that kept the click but dropped the hover metadata', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<style>article button {opacity:0} article:hover button {opacity:1}</style>'
    + '<h1>December</h1><article><button aria-label="Remove November">×</button></article>'
    + '<article><button aria-label="Remove October">×</button></article><div id="modals"></div>',
    `<script>
      document.addEventListener('click', event => {
        if (!event.target.matches('article button')) return;
        const label = event.target.getAttribute('aria-label');
        document.querySelector('#modals').innerHTML = '<section role="dialog" aria-label="Confirm">'
          + '<p class="probe">' + label + '?</p></section>';
      });
    </script>`,
  );
  await render();
  const opener = ui.frame.getByRole('button', { name: 'Remove October' });
  await opener.hover();
  await opener.click();
  await ui.frame.locator('.probe').hover();
  const saved = await ui.capture();
  const step = saved.position.artifactAnchor!.display!.steps[0]!;
  expect(step.hoverOwnerHash).toBeTruthy();
  delete step.hoverOwnerHash;
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.getByRole('dialog')).toHaveText('Remove October?');
  await expect(opener).toHaveCSS('opacity', '0');
  expect((await ui.focus(saved, true)).locationKind).toBe('exact');
  expect((await ui.focus(saved, false, true)).locationKind).toBe('exact');

  await render();
  await opener.evaluate(button => button.after(button.cloneNode(true)));
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.getByRole('dialog')).toHaveCount(0);
  await render();
  saved.position.replay!.steps[0]!.control.identity = '0000000000000000';
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.getByRole('dialog')).toHaveCount(0);
});

test('[P1] a transient caption on a recorded descendant must not become the identity of the whole region', async ({ page }) => {
  const ui = await preview(page);
  const render = (label = 'Team A', caption = 'Demand 42') => ui.render(`
    <div>${label}<section><main aria-label="Totals">
      <h2>${'Time series '.repeat(18)}</h2><button aria-pressed="false">Quarter</button>
      <div class="series" style="position:relative"><div class="column"><i class="probe"></i></div>
        <strong>Revenue</strong><strong>Demand</strong></div>
    </main></section></div>`, `<script>
    document.getElementById('scope').removeAttribute('id');
    const series = document.querySelector('.series');
    document.querySelector('button').onclick = e => e.target.setAttribute('aria-pressed', 'true');
    document.querySelector('.column').onmouseenter = () => {
      series.dataset.entered = 'true';
      if (series.querySelector('output')) return;
      const tip = document.createElement('output');
      tip.style.cssText = 'position:absolute;top:0;left:160px;pointer-events:none';
      tip.textContent = '${caption}';
      series.append(tip);
    };
    series.onmouseleave = () => series.querySelector('output')?.remove();
    </script>`);
  await render();
  await ui.frame.locator('button').click();
  const saved = await ui.capture();
  expect(saved.position.replay?.hit).toBeTruthy();
  expect(saved.position.artifactAnchor?.target).toMatchObject({ tag: 'div', text: 'RevenueDemand' });
  expect(saved.position.replay?.captionHash).toMatch(/^[0-9a-f]{16}$/);
  expect(saved.position.replay?.steps).toHaveLength(1);
  await page.mouse.move(1, 1);
  await render();
  await ui.watch([{ ...saved, id: 'one' }]);
  await ui.verify(saved, true);
  await expect(ui.frame.locator('output')).toHaveCount(0);
  expect((await ui.focus(saved, true)).locationKind).toBe('exact');
  await ui.frame.locator('strong').last().evaluate(node => { node.textContent = 'Changed'; });
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render('Team B');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  expect(await ui.frame.locator('.series').getAttribute('data-entered')).toBeNull();
  await render('Team A', 'Demand 52');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
});

test('[P1] a chart column pin only replays its own hover, even when adjacent values match', async ({ page }) => {
  const ui = await preview(page);
  const render = (reversed = false) => ui.render(
    '<article><h2>Energy</h2><div class="series"><span>kWh</span>'
    + '<div><i></i></div><div><i class="probe"></i></div></div></article>',
    `<style>.series{display:flex;position:relative;width:300px;flex-direction:${reversed ? 'row-reverse' : 'row'}}
      .series i{display:block;width:120px;height:48px}output{position:absolute;pointer-events:none}</style>
    <script>
      const series = document.querySelector('.series');
      for (const bar of series.querySelectorAll('div')) bar.onmouseenter = () => {
        series.dataset.entered = 'true';
        series.insertAdjacentHTML('beforeend', '<output>2100</output>');
      };
      series.onmouseleave = () => series.querySelector('output')?.remove();
    </script>`,
  );
  await render();
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toEqual([]);
  await page.mouse.move(1, 1);
  await render();
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('.series')).not.toHaveAttribute('data-entered');
  await ui.verify(saved, true);
  await expect(ui.frame.locator('output')).toHaveCount(0);
  await expect(ui.watch([{ ...saved, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
  await render(true);
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('.series')).not.toHaveAttribute('data-entered');
});

test('[P1] a trend bar keeps its own date when its caption belongs to the parent chart', async ({ page }) => {
  const ui = await preview(page);
  const render = (value = '158') => ui.render(
    '<section><h3>Trend</h3><div class="chart" style="position:relative">'
    + '<div>12th</div><div class="bar"><div><i class="probe"></i><i></i></div><span>13th</span></div>'
    + '<div>14th</div></div></section>',
    `<script>
      document.getElementById('scope').removeAttribute('id');
      const chart = document.querySelector('.chart');
      chart.querySelector('.bar').onmouseenter = () => {
        chart.insertAdjacentHTML('beforeend', '<div class="hint" style="position:absolute;pointer-events:none">13th Amount ${value}</div>');
      };
      chart.onmouseleave = () => chart.querySelector('.hint')?.remove();
    </script>`,
  );
  await render();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target).toMatchObject({ tag: 'div', text: '13th' });
  await page.mouse.move(1, 1);
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.locator('.hint')).toHaveCount(0);
  await render('159');
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('.hint')).toHaveCount(0);
});

test('[P1] a label that outlives a hover stays part of the selected region', async ({ page }) => {
  const ui = await preview(page);
  await ui.render('<div class="series" style="position:relative"><div><i class="probe"></i></div><strong>Revenue</strong></div>',
    `<script>
      document.querySelector('.series').addEventListener('mouseenter', event => {
        event.target.insertAdjacentHTML('beforeend', '<output style="position:absolute;pointer-events:none">Annual</output>');
      }, { once:true });
    </script>`);
  await ui.frame.locator('.probe').hover();
  await page.mouse.move(1, 1);
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target.text).toBe('RevenueAnnual');
  expect(saved.position.replay?.captionHash).toBeUndefined();
});

test('[P1] an unidentified view cannot substitute its coordinates for a missing home element', async ({ page }) => {
  const ui = await preview(page);
  const home = '<section>Portfolio A<span class="probe">Sales</span></section>';
  const render = (markup: string) => ui.render(markup, '<script>document.getElementById("scope").removeAttribute("id")</script>');
  await render(home);
  const saved = await ui.capture();
  expect(saved.position.replay?.steps).toHaveLength(0);
  expect(saved.position.homePoint?.view).toMatchObject({ hash: '', tabs: [] });
  await ui.verify(saved);
  await render('<section>Accounts<span class="probe">Fees</span></section>');
  await ui.watch([{ ...saved, id: 'one' }]);
  const miss = await ui.focus(saved);
  expect(miss).toMatchObject({ hidden: true, homeRequired: true });
  const startup = { ...saved, homeOnly: true };
  expect(await ui.focus(startup, false, false, true)).toMatchObject({ hidden: true, homeRequired: false });
  await render(home);
  await ui.verify(startup, true);
  await render('<section>Portfolio B<span class="probe">Sales</span></section>');
  const wrong = await ui.focus(startup, false, false, true);
  expect(wrong.locationKind).not.toBe('exact');
  expect(wrong).toMatchObject({ hidden: true, homeRequired: false });
});

test('[P1] a date picked inside a replayed dialog inherits the same opener as a manually opened dialog', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button id="open">Add event</button>'
    + '<div role="dialog" aria-label="Add event" hidden>'
    + '<button data-comment-anchor="title">Title</button>'
    + '<div class="el-form-item"><label>Day</label><div class="el-date-editor"><input placeholder="Day"></div></div></div>'
    + '<div class="el-picker-panel el-date-picker" hidden><table><tbody>'
    + '<tr><td class="probe">4</td><td>4</td></tr></tbody></table></div>',
    `<script>
      const editor = document.querySelector('.el-date-editor'), picker = document.querySelector('.el-date-picker');
      const table = document.querySelector('table');
      table.__vue__ = { $el: table, getDateOfCell: (row, column) => new Date(2026, 1 + column, 4) };
      editor.__vue__ = { $el: editor, picker: { $el: picker, date: new Date(2026, 1, 1) },
        get pickerVisible() { return !picker.hidden; }, set pickerVisible(v) { picker.hidden = !v; } };
      document.querySelector('#open').onclick = () => document.querySelector('[role=dialog]').hidden = false;
      editor.onclick = () => picker.hidden = false;
    </script>`,
  );
  await render();
  await ui.frame.locator('#open').click();
  const first = await ui.capture('button[data-comment-anchor]');
  expect(first.position.anchorId).toBe('title');
  await ui.frame.locator('input').click();
  const manual = await ui.capture();
  expect(manual.position.artifactAnchor?.display?.optionValue).toBe('2026-02-04');

  await render();
  expect((await ui.focus(first, false, false, true)).locationKind).toBe('exact');
  await ui.frame.locator('input').click();
  const followUp = await ui.capture();
  expect(followUp.position.artifactAnchor?.display).toEqual(manual.position.artifactAnchor?.display);
  await ui.iframe.evaluate(frame => frame.setAttribute('width', '620'));
  await render();
  await ui.verify(followUp, true);
  expect((await ui.focus(followUp, true)).locationKind).toBe('exact');
});

test('[P1] a follow-up pin after dialog replay reopens a hover-only action on the right month', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<style>article button {opacity:0} article:hover button {opacity:1}</style>'
    + '<h1>December</h1><button id="month">November</button><button id="create">New</button>'
    + '<article>November <button>Remove</button></article>'
    + '<article>October <button>Remove</button></article>'
    + '<div id="modals"></div>',
    `<script>
      const root = document.querySelector('#modals');
      function show(title, content) {
        root.innerHTML = '<section role="dialog" aria-modal="true" aria-label="' + title + '">'
          + '<button onclick="this.parentNode.remove()">Close</button>' + content + '</section>';
      }
      document.querySelector('#month').onclick = () => document.querySelector('h1').textContent = 'November';
      document.querySelector('#create').onclick = () => show('New', '<input name="deadline" class="probe">');
      for (const button of document.querySelectorAll('article button')) button.onclick = () => {
        const month = button.parentNode.firstChild.textContent.trim();
        document.body.dataset.opened = month;
        show('Confirm', '<p class="probe">Remove ' + month + '?</p>');
      };
    </script>`,
  );
  await render();
  await ui.frame.locator('#month').click();
  await ui.frame.locator('#create').click();
  const first = await ui.capture();
  expect(first.position.artifactAnchor?.display?.steps.map(step => step.kind)).toEqual(['view', 'dialog']);
  const route = first.position.replay!.steps;
  // Restore through the declared view and popup, without a raw input replay.
  delete first.position.replay;
  await render();
  await ui.verify(first, true);
  await ui.frame.getByText('Close').click();
  const opener = ui.frame.locator('article button').first();
  await ui.frame.locator('article').first().hover();
  await opener.click();
  await ui.frame.locator('.probe').hover();
  await expect(opener).toHaveCSS('opacity', '0');
  const follow = await ui.capture();
  expect(follow.position.replay?.steps.slice(0, 2)).toEqual(route);
  expect(follow.position.replay?.steps).toHaveLength(4);
  expect(follow.position.artifactAnchor?.display?.steps.map(step => step.kind)).toEqual(['view', 'dialog']);
  await render();
  await ui.verify(follow, true);
  await expect(ui.frame.locator('h1')).toHaveText('November');
  await expect(ui.frame.getByRole('dialog')).toContainText('Remove November?');
  await expect(opener).toHaveCSS('opacity', '0');

  for (const change of ['different owner', 'duplicate', 'disabled', 'hidden ancestor', 'hidden button', 'wrong view']) {
    await render();
    await ui.frame.locator('article button').first().evaluate((button, change) => {
      const parent = button.parentElement!;
      if (change === 'different owner') parent.firstChild!.textContent = 'October ';
      if (change === 'duplicate') parent.after(parent.cloneNode(true));
      if (change === 'disabled') button.setAttribute('disabled', '');
      if (change === 'hidden ancestor') parent.style.opacity = '0';
      if (change === 'hidden button') button.style.visibility = 'hidden';
      if (change === 'wrong view') document.querySelector<HTMLElement>('#month')!.onclick = () => {
        document.querySelector('h1')!.textContent = 'October';
      };
    }, change);
    expect((await ui.focus(follow, false, false, true)).locationKind, change).not.toBe('exact');
    await expect(ui.frame.locator('body'), change).not.toHaveAttribute('data-opened');
  }
});

test('[P1] reopens a demo confirmation with its interactive controls', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render('<button type="button" id="apply">Delete subscription</button>'
    + '<dialog role="alertdialog"><p class="probe">End subscription?</p>'
    + '<button>Cancel</button><button>Confirm</button></dialog>',
    `<script>document.querySelector('#apply').onclick = () => {
      document.body.dataset.invoked = 'yes'; document.querySelector('dialog').showModal();
    }</script>`);
  await render();
  await ui.frame.locator('#apply').click();
  const saved = await ui.capture();
  expect(saved.position.noticePresentation).toBeUndefined();
  await render();
  await ui.verify(saved, true);
  await expect(ui.frame.getByRole('button', { name: 'Confirm' })).toBeVisible();
  await expect(ui.frame.locator('body')).toHaveAttribute('data-invoked', 'yes');
});

test('[P1] replays a demo action only in the staged preview when locating its result', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render('<button id="apply">Delete record</button>'
    + '<dialog id="status"><h2>Deleted</h2><p class="probe">Complete</p></dialog>',
    `<script>document.querySelector('button').onclick = () => {
      document.body.dataset.mutated = 'true'; document.querySelector('dialog').showModal();
    }</script>`);
  await render();
  await ui.frame.locator('#apply').click();
  const saved = await ui.capture();
  await render();
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-mutated', 'true');
  await ui.verify(saved, true);
  await expect(ui.frame.locator('body')).toHaveAttribute('data-mutated', 'true');
});

for (const action of ['dblclick', 'contextmenu']) {
  test('[P1] records and replays a ' + action + ' before comment mode starts', async ({ page }) => {
    const ui = await preview(page);
    const render = () => ui.render('<button id="show" aria-controls="menu">Options</button>'
      + '<dialog id="menu"><h2>Options</h2><button class="probe">Zoom</button></dialog>',
      `<script>document.querySelector('#show').on${action} = e => {
        e.preventDefault(); document.querySelector('dialog').showModal();
      }</script>`);
    await render();
    const mode = (enabled: boolean) => ui.iframe.evaluate((el: HTMLIFrameElement, enabled) =>
      el.contentWindow!.postMessage({ type: 'od:comment-mode', enabled }, '*'), enabled);
    await mode(false);
    const button = ui.frame.locator('#show');
    if (action === 'dblclick') await button.dblclick();
    else await button.click({ button: 'right' });
    await mode(true);
    const saved = await ui.capture();
    expect(saved.position.artifactAnchor?.display?.steps[0]?.action).toBe(action);
    await render();
    await ui.verify(saved);
  });
}

test('[P1] first focus scrolls a transparent section into view and verifies its revealed text', async ({ page }) => {
  const ui = await preview(page);
  const render = (fadeSection = false) => ui.render(
    '<div style="height:1100px"></div><section id="about"' + (fadeSection ? ' class="reveal"' : '') + '>'
      + '<div class="reveal"><p class="probe">Reply hours</p></div></section>',
    `<style>
      .reveal { opacity:0; transform:translateY(22px); transition:opacity .2s, transform .2s }
      .reveal.shown { opacity:1; transform:none }
    </style><script>
      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) entry.target.classList.add('shown');
      });
      document.querySelectorAll('.reveal').forEach(node => observer.observe(node));
    </script>`,
  );
  const note = ui.frame.locator('.probe');
  await render();
  await note.scrollIntoViewIfNeeded();
  await expect(ui.frame.locator('.reveal')).toHaveCSS('opacity', '1');
  const saved = await ui.capture();
  expect(saved.position.anchorId).toBeTruthy();
  for (const staged of [false, true]) {
    await render();
    await expect(note).not.toBeInViewport();
    await expect(ui.frame.locator('.reveal')).toHaveCSS('opacity', '0');
    await ui.verify(saved, staged);
    await expect(ui.frame.locator('.reveal')).toHaveCSS('opacity', '1');
  }
  await render(true);
  await ui.verify(saved);
  for (const change of ['duplicate', 'hidden', 'permanent']) {
    await render();
    await note.evaluate((el, change) => {
      if (change === 'duplicate') el.after(el.cloneNode(true));
      if (change === 'hidden') el.style.visibility = 'hidden';
      if (change === 'permanent') el.style.opacity = '0';
    }, change);
    expect((await ui.focus(saved)).locationKind).not.toBe('exact');
    if (change !== 'permanent') expect(await ui.frame.locator('body').evaluate(() => scrollY)).toBe(0);
  }
});

test('[P1] a decorative gradient preserves the image hit without piercing a control or dialog', async ({ page }) => {
  const ui = await preview(page);
  const render = (extra = '') => ui.render(
    '<section class="probe"><img id="cover" alt="Landscape" src="' + image + '">' + extra + '</section>',
    `<style>
      section {position:relative}
      img,section::after,button,dialog {position:absolute;inset:0;width:100%;height:100%;margin:0}
      section::after {content:"";background:linear-gradient(transparent,rgba(0,0,0,.4))}
    </style>`,
  );
  await render();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target.tag).toBe('img');
  await render();
  const result = await ui.focus(saved, false, false, true);
  expect(result.locationKind).toBe('exact');
  expect(result.position.anchorId).toBe(saved.position.anchorId);
  expect(await ui.frame.locator('#cover').evaluate((el, point) =>
    document.elementsFromPoint(point!.x, point!.y)[1] === el, result.hoverPoint)).toBe(true);
  expect((await ui.focus(saved, true)).locationKind).toBe('exact');
  for (const blocker of ['<button>Open</button>', '<dialog open>Confirm</dialog>']) {
    await render(blocker);
    expect((await ui.focus(saved)).locationKind).not.toBe('exact');
  }
});

test('[P1] an image pin survives a transparent gap in a sibling row after reflow', async ({ page }) => {
  const ui = await preview(page);
  const render = (top: number) => ui.render(
    '<section>' + media + '<div class="location">Lot <span>A</span></div></section>',
    `<style>
      section {position:relative;isolation:isolate;height:100px}
      img {position:absolute;z-index:-1;left:200px}
      .location {display:flex;position:relative;top:${top}px;height:24px}
    </style>`,
  );
  await render(60);
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.target.tag).toBe('img');
  await render(12);
  const point = saved.hoverPoint!;
  expect(await ui.frame.locator('section').evaluate((_, p) =>
    document.elementsFromPoint(p.x, p.y).slice(0, 2).map(el => el.localName), point)).toEqual(['div', 'img']);
  expect(await ui.focus(saved, true)).toMatchObject({ locationKind: 'exact', hoverPoint: point });
  expect(await ui.focus(saved, false, false, true)).toMatchObject({ locationKind: 'exact', hoverPoint: point });
  await render(12);
  const picked = ui.receive('od:comment-target');
  await ui.frame.locator('.location').click({ position: { x: 260, y: 12 }, modifiers: ['Alt'] });
  expect((await picked).position.artifactAnchor?.target.tag).toBe('img');

  for (const blocker of ['text', 'background', 'button', 'dialog', 'click handler', 'pointer handler']) {
    await render(12);
    await ui.frame.locator('.location').evaluate((row, kind) => {
      if (kind === 'text') row.style.paddingLeft = '250px';
      if (kind === 'background') row.style.background = 'rgba(0,0,0,.2)';
      if (kind === 'button' || kind === 'dialog') row.setAttribute('role', kind);
      if (kind === 'click handler') row.onclick = () => {};
      if (kind === 'pointer handler') row.onpointerup = () => {};
    }, blocker);
    expect((await ui.focus(saved, true)).locationKind, blocker).not.toBe('exact');
  }
});

test('[P1] a decorative ticker freezes only the verified repeating text while its comment is open', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<h1 id="home">Studio</h1><a href="#contact">Contact</a><div style="height:700px"></div>'
    + '<div aria-hidden="true" style="overflow:hidden"><div class="track">'
    + '<div>Welcome<span class="probe">Hello</span></div><div>Welcome<span>Hello</span></div>'
    + '</div></div><section id="contact">Contact us</section>',
    `<style>
      .track {display:flex;width:1800px;animation:slide 30s linear infinite}
      .track div {width:900px}
      .track span {display:block;width:120px;height:48px}
      @keyframes slide {to {transform:translateX(-50%)}}
    </style><script>
      document.querySelector('a').onclick = event => { event.preventDefault(); location.hash = 'contact'; };
    </script>`,
  );
  const track = ui.frame.locator('.track');
  const state = () => track.evaluate(el => el.getAnimations()[0]!.playState);
  const close = () => ui.iframe.evaluate((el: HTMLIFrameElement) => el.contentWindow!.postMessage({ type: 'od:comment-active-target' }, '*'));
  await render();
  await ui.frame.locator('a').click();
  await track.evaluate(el => el.getAnimations()[0]!.pause());
  const saved = await ui.capture();
  expect(saved.position.reference?.unresolved?.reason).toBe('targetInsufficient');
  const legacy = { ...saved, position: { ...saved.position } };
  delete legacy.position.replay;
  for (const comment of [legacy, saved]) {
    await render();
    if (comment === legacy) await ui.frame.locator('h1').evaluate(el => {
      el.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 120, duration: 100, fill: 'backwards' });
    });
    await ui.verify(comment, true);
    expect(await state()).toBe('paused');
    expect((await ui.focus(comment, true)).locationKind).toBe('exact');
    if (comment === legacy) await close();
    else await ui.iframe.evaluate((el: HTMLIFrameElement) =>
      el.contentWindow!.postMessage({ type: 'od:comment-projection', paused: true }, '*'));
    await expect.poll(state).toBe('running');
  }
  await render();
  await track.evaluate(el => {
    // Both copies are clipped. Only the second can scroll into this narrow view.
    el.parentElement!.style.width = '300px';
    const animation = el.getAnimations()[0]!;
    animation.pause();
    animation.currentTime = 12000;
  });
  const result = await ui.focus(saved);
  expect(result.locationKind).toBe('exact');
  expect(await track.locator('span').last().evaluate((el, point) =>
    document.elementFromPoint(point!.x, point!.y) === el, result.hoverPoint)).toBe(true);
  await close();
  await expect.poll(() => track.evaluate(el => el.parentElement!.scrollLeft)).toBe(0);
  expect(await state()).toBe('paused');

  for (const change of ['interactive', 'different', 'ordinary']) {
    await render();
    await track.evaluate((el, change) => {
      if (change === 'interactive') el.lastElementChild!.setAttribute('tabindex', '0');
      if (change === 'different') el.lastElementChild!.prepend('Other');
      if (change === 'ordinary') el.parentElement!.removeAttribute('aria-hidden');
    }, change);
    expect((await ui.focus(legacy)).locationKind).not.toBe('exact');
    expect(await state()).toBe('running');
  }
});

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

test('[P1] an inline menu moving to a portal preserves separate hits on the same wrapper', async ({ page }) => {
  const ui = await preview(page);
  const markup = '<div><div><form style="height:200px"><span>Name</span>'
    + '<button type="button" aria-haspopup="listbox" aria-controls="options">Mode</button>'
    + '<div id="options" role="listbox" hidden><span role="option">Direct</span></div>'
    + '<input placeholder="Notes"></form></div></div>';
  const script = `<script>
    document.querySelector('main').removeAttribute('id');
    const menu = document.querySelector('[role=listbox]');
    document.querySelector('button').onclick = () => { document.body.append(menu); menu.hidden = false; };
    document.querySelector('input').onclick = () => menu.hidden = true;
  </script>`;
  await ui.render(markup, script);
  const gap = await ui.capture('form', { x: 300, y: 100 });
  await ui.frame.locator('button').click();
  await ui.frame.locator('input').click();
  const label = await ui.capture('form > span');
  expect(gap.position.anchorId).toBeUndefined();
  expect(label.position.anchorId).toBeUndefined();
  expect(gap.position.replay?.hit).toBeTruthy();
  expect(label.position.replay?.hit).toBeTruthy();
  expect(label.position.replay?.target).toEqual(gap.position.replay?.target);
  expect(label.position.replay?.steps).toEqual([]);

  // The old wrapper digest included the option while it was still inline.
  await ui.render(markup.replace(' role="listbox"', ''));
  const legacy = structuredClone(gap);
  legacy.position.replay!.target = (await ui.capture('form', { x: 300, y: 100 })).position.replay!.target;
  expect(legacy.position.replay!.target.identity).not.toBe(gap.position.replay!.target.identity);
  await ui.render(markup, script);
  const watch = () => ui.watch([{ ...legacy, id: 'gap' }, { ...label, id: 'label' }]);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await expect(ui.focus(label, false, true, false, 'label')).resolves.toMatchObject({ locationKind: 'exact' });
  await expect(ui.frame.getByRole('listbox')).toBeHidden();
  await ui.frame.locator('button').click();
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.locator('input').click();
  await expect(ui.focus(legacy, false, true, false, 'gap')).resolves.toMatchObject({ locationKind: 'exact' });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.locator('form > span').evaluate(el => { el.textContent = 'Other'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['gap', 'label'] });

  // Moving just one menu must not make two otherwise identical regions unique.
  await ui.render(markup + markup.replace('Direct', 'Other'), script);
  await ui.frame.locator('button').first().click();
  await ui.frame.locator('input').first().click();
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['gap', 'label'] });
});

test('[P1] dismissing a dropdown keeps the path to a newly revealed target', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button aria-haspopup="listbox" aria-controls="options">Choose</button>'
    + '<div id="options" role="listbox" hidden><div role="option">Direct</div></div>'
    + '<input placeholder="Notes"><p hidden>More information</p>',
    `<script>
      const menu = document.querySelector('[role=listbox]');
      document.querySelector('button').onclick = () => menu.hidden = false;
      document.querySelector('input').onclick = () => {
        if (!menu.hidden) document.querySelector('p').hidden = false;
        menu.hidden = true;
      };
    </script>`,
  );
  await render();
  await ui.frame.locator('button').click();
  await ui.frame.locator('input').click();
  const details = await ui.capture('p');
  expect(details.position.replay?.steps).toHaveLength(2);
});

test('[P1] a direct wrapper margin survives a portaled menu and wider controls', async ({ page }) => {
  const ui = await preview(page);
  const render = (title = 'Amount') => ui.render(
    '<div><div class="surface"><form style="margin:0 60px;height:200px"><span>' + title + '</span>'
    + '<button type="button">Mode</button><ul hidden role="listbox"><li role="option">Direct</li></ul>'
    + '<input style="width:100%;height:110px" placeholder="Notes"></form></div></div>',
    '<script>document.querySelector("main").removeAttribute("id");'
    + 'document.querySelector("button").onclick=()=>document.body.append(document.querySelector("ul"))</script>',
  );
  const resize = (width: number) => ui.iframe.evaluate((el, w) => el.setAttribute('width', String(w)), width);
  await resize(500);
  await render();
  await ui.frame.locator('button').click();
  const saved = await ui.capture('.surface', { x: 435, y: 90 });
  expect(saved.position.replay?.kind).toBe('element');
  expect(saved.position.replay?.hit).toBeUndefined();
  expect(saved.position.anchorId).toBeUndefined();
  const watch = () => ui.watch([{ ...saved, id: 'one' }]);
  for (const width of [500, 1100]) {
    await resize(width);
    await render();
    await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
    const result = await ui.focus(saved, true);
    expect(result.locationKind).toBe('exact');
    expect(await ui.frame.locator('.surface').evaluate((el, p) =>
      document.elementFromPoint(p!.x, p!.y) === el, result.hoverPoint)).toBe(true);
  }
  await ui.frame.locator('form').evaluate(el => { el.style.margin = '0'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  await render('Other');
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
});

test('[P1] a blank grid point stays in a real row gap when fields wrap into more columns', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<section><h2>Details</h2><div class="fields">'
    + ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot'].map(name =>
      '<div><label>' + name + '</label><input></div>').join('') + '</div></section>',
    '<style>.fields{display:grid;gap:24px;grid-template-columns:min(100%,400px)}'
    + '.fields>div{height:60px}label{display:block;height:24px}input{width:100px}'
    + '@media(min-width:960px){.fields{grid-template-columns:repeat(3,1fr)}}</style>',
  );
  await render();
  const saved = await ui.capture('.fields', { x: 680, y: 256 });
  expect(saved.position.replay?.kind).toBe('point');
  const watch = () => ui.watch([{ ...saved, id: 'one' }]);
  for (const width of [1024, 390]) {
    await ui.iframe.evaluate((el, w) => el.setAttribute('width', String(w)), width);
    await render();
    await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
    const result = await ui.focus(saved, true);
    expect(result.locationKind).toBe('exact');
    expect(await ui.frame.locator('.fields').evaluate((el, p) =>
      document.elementFromPoint(p!.x, p!.y) === el, result.hoverPoint)).toBe(true);
    await ui.frame.locator('section').evaluate(el => el.insertAdjacentHTML('beforeend',
      '<button style="position:fixed;inset:0">Cover</button>'));
    await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  }
});

test('[P1] a blank grid point follows an offscreen row gap when a long layout stacks', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(
    '<section><h2>Workspace</h2><div class="grid"><div>Records</div><div>Actions</div></div></section>',
    '<style>.grid{display:grid;grid-template-columns:2fr 1fr;align-items:start;gap:16px}'
    + '.grid>div:first-child{height:1600px}.grid>div:last-child{height:320px}'
    + '@media(max-width:700px){.grid{grid-template-columns:1fr}}</style>',
  );
  const grid = ui.frame.locator('.grid');
  const saved = await ui.capture('.grid', { x: 720, y: 460 });
  const originalY = await grid.evaluate((el, pt) => pt!.y - el.getBoundingClientRect().top, saved.hoverPoint);
  expect(saved.position.replay?.kind).toBe('point');
  const watch = () => ui.watch([{ ...saved, id: 'one' }]);
  for (const width of [520, 900, 480]) {
    if (width === 480) {
      await ui.frame.locator('section').evaluate(el => { el.style.cssText = 'overflow:auto;height:360px'; });
    }
    await ui.iframe.evaluate((el, w) => el.setAttribute('width', String(w)), width);
    if (width < 700) {
      await grid.evaluate(el => el.ownerDocument.defaultView!.scrollTo(0, 0));
      await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
      expect(await grid.evaluate(el => el.ownerDocument.defaultView!.scrollY)).toBe(0);
    }
    const result = await ui.focus(saved, false, false, true);
    expect(result.locationKind).toBe('exact');
    expect(await grid.evaluate((el, pt) => {
      const rect = el.getBoundingClientRect();
      return el.ownerDocument.elementFromPoint(pt!.x, pt!.y) === el && pt!.y - rect.top;
    }, result.hoverPoint)).toBeCloseTo(width < 700 ? 1608 : originalY);
    await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  }
  // The projected row is now offscreen. Geometry alone cannot accept a covered gap.
  await grid.evaluate(el => {
    const cover = el.ownerDocument.createElement('button');
    cover.style.cssText = 'position:fixed;inset-inline:0;height:16px;top:' + el.firstElementChild!.getBoundingClientRect().bottom + 'px';
    el.ownerDocument.body.append(cover);
  });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
});

test('[P1] responsive reflow keeps a wrapper gap and a moved label on their original descendants', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(`
    <style>
      form{margin:0 60px;display:grid;gap:24px}
      section{height:120px;position:relative}section:first-child{height:190px}
      span{position:absolute;left:0;top:125px}h2{margin:0;height:36px}
      @media(min-width:960px){section:first-child{height:110px}span{top:55px;left:300px}}
    </style>
    <div><div><form>
      <section><span>Name</span><input placeholder="Email"><button type="button">Options</button>
        <ul role="listbox" hidden><li role="option">Direct</li></ul></section>
      <section><h2>Details</h2></section>
    </form></div></div>`, '<script>document.querySelector("main").removeAttribute("id")</script>');
  await render();
  const gap = await ui.capture('form', { x: 740, y: 210 });
  const label = await ui.capture('span');
  expect(gap.position.replay?.hit).toBeTruthy();
  expect(label.position.replay?.target).toEqual(gap.position.replay?.target);
  const watch = () => ui.watch([{ ...gap, id: 'gap' }, { ...label, id: 'label' }]);
  const resize = (width: number) => ui.iframe.evaluate((el, w) => el.setAttribute('width', String(w)), width);
  await resize(1024);
  await render();
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  for (const [id, saved, selector] of [['gap', gap, 'form'], ['label', label, 'span']] as const) {
    const result = await ui.focus(saved, false, true, false, id);
    expect(result.locationKind).toBe('exact');
    expect(await ui.frame.locator(selector).evaluate((el, p) =>
      document.elementFromPoint(p!.x, p!.y) === el, result.hoverPoint)).toBe(true);
  }
  await ui.frame.locator('span').evaluate(el => {
    const r = el.getBoundingClientRect();
    document.body.insertAdjacentHTML('beforeend', '<button style="position:fixed;left:' + r.left
      + 'px;top:' + r.top + 'px;width:80px;height:32px">Cover</button>');
  });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['label'] });
  await resize(740);
  await render();
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await resize(1024);
  await ui.frame.locator('span').evaluate(el => el.replaceWith(el.cloneNode(true)));
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await ui.frame.locator('span').evaluate(el => { el.textContent = 'Changed'; });
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['gap', 'label'] });
});

function detailMarkup(columns: number) {
  const fields = [['Team', 'North'], ['Role', 'Editor'], ['Site', 'Harbor']];
  let rows = '';
  for (let i = 0; i < fields.length; i += columns) {
    const group = fields.slice(i, i + columns);
    rows += '<tr>' + group.map(([label]) => '<th>' + label + '</th>').join('') + '</tr>'
      + '<tr>' + group.map(([, value]) => '<td>' + value + '</td>').join('') + '</tr>';
  }
  return '<script>document.querySelector("main").removeAttribute("id")</script>'
    + '<section aria-labelledby="details"><h3 id="details">Profile</h3><table><tbody>' + rows + '</tbody></table></section>';
}

test('[P1] regrouped detail fields keep their heading only in the same section context', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(detailMarkup(1));
  const heading = await ui.capture('#details');
  await ui.render(detailMarkup(3));
  expect((await ui.focus(heading)).locationKind).toBe('exact');
  await ui.render(detailMarkup(3).replace('North', 'South'));
  expect((await ui.focus(heading, true)).locationKind).not.toBe('exact');
});

test('[P1] regrouped detail fields follow the original label and value between one, two and three columns', async ({ page }) => {
  const ui = await preview(page);
  for (const from of [1, 2, 3]) {
    await ui.render(detailMarkup(from));
    const field = await ui.capture('td:text-is("Harbor")');
    expect(field.position.anchorId).toBeTruthy();
    for (const to of [1, 2, 3]) {
      if (to === from) continue;
      await ui.render(detailMarkup(to));
      await expect(ui.watch([{ ...field, id: 'site' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
      const result = await ui.focus(field, false, false, true, 'site');
      expect(result.locationKind, from + ' to ' + to).toBe('exact');
      expect(await ui.frame.locator('td:text-is("Harbor")').evaluate((cell, point) =>
        document.elementFromPoint(point!.x, point!.y) === cell, result.hoverPoint)).toBe(true);
    }
  }
});

test('[P1] regrouped detail fields reject a reused value under another label or record', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(detailMarkup(1));
  const field = await ui.capture('td:text-is("Harbor")');
  // The last value still forms a one-cell row and would pass a row-only check.
  for (const changed of [
    detailMarkup(2).replace('Site', 'Office'),
    detailMarkup(2).replace('Site', 'Team'),
    detailMarkup(2).replace('Profile', 'Different profile'),
  ]) {
    await ui.render(changed);
    expect.soft((await ui.focus(field, true)).locationKind).not.toBe('exact');
  }
});

// Earlier clients only saved the ordered text and its optional digest.
function historicalDetails(saved: Message): Message {
  return JSON.parse(JSON.stringify(saved, (key, value) =>
    key === 'detail' || key === 'detailField' || key === 'detailHash' ? undefined : value));
}

test('[P1] detail fields survive regrouping across row groups and merged columns', async ({ page }) => {
  const ui = await preview(page);
  const render = (columns: number) => {
    const fields = [['Team', 'North'], ['Role', 'Editor'], ['Status', 'Active'], ['Site', 'Harbor'],
      ['Manager', 'Kim'], ['Employment', 'Full time'], ['Notes', 'None']];
    let rows = '';
    for (let i = 0; i < fields.length; i += columns) {
      const group = fields.slice(i, i + columns);
      const row = (tag: string, index: number) => '<tr>' + group.map((field, j) => {
        const span = j === group.length - 1 ? columns - j : 1;
        return '<' + tag + ' colspan="' + span + '">' + field[index] + '</' + tag + '>';
      }).join('') + '</tr>';
      rows += '<tbody>' + row('th', 0) + row('td', 1) + '</tbody>';
    }
    return ui.render('<section><h3>Job</h3><table>' + rows + '</table></section>');
  };
  for (const from of [3, 1, 2, 4]) {
    await render(from);
    const saved = await ui.capture('td:text-is("Full time")');
    expect(saved.position.anchorId).toBeTruthy();
    for (const to of [1, 2, 3, 4]) {
      if (to === from) continue;
      await render(to);
      const comments = [saved, historicalDetails(saved)];
      await expect(ui.watch(comments.map((item, id) => ({ ...item, id: String(id) }))))
        .resolves.toMatchObject({ hiddenCommentIds: [] });
      for (const item of comments) {
        const result = await ui.focus(item);
        expect(result.locationKind, from + ' to ' + to).toBe('exact');
        expect(await ui.frame.locator('td:text-is("Full time")').evaluate((el, pt) =>
          document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
      }
    }
  }
});

test('[P1] detail fields follow the same labelled value between tables, lists and cards', async ({ page }) => {
  const ui = await preview(page);
  const pairs = [['Team', 'North'], ['Role', 'Editor'], ['Site', 'North']];
  const views = [
    '<table><tr><th>Team</th><th>Role</th><th>Site</th></tr>'
      + '<tr><td>North</td><td>Editor</td><td class="probe">North</td></tr></table>',
    '<dl>' + pairs.map(([name, value]) =>
      '<div><dt>' + name + '</dt><dd class="' + (name === 'Site' ? 'probe' : '') + '">' + value + '</dd></div>').join('') + '</dl>',
    '<div style="display:grid">' + pairs.map(([name, value]) =>
      '<div><strong>' + name + '</strong><div class="' + (name === 'Site' ? 'probe' : '') + '">' + value + '</div></div>').join('') + '</div>',
    '<table>' + pairs.map(([name, value]) =>
      '<tr><th>' + name + '</th><td class="' + (name === 'Site' ? 'probe' : '') + '">' + value + '</td></tr>').join('') + '</table>',
  ];
  const render = (body: string) => ui.render('<section><h3>Staff 486</h3>' + body + '</section>');
  for (const view of views) {
    await render(view);
    const field = await ui.capture();
    expect(field.position.anchorId).toBeTruthy();
    for (const next of views) {
      if (next === view) continue;
      await render('<div>' + next + '</div>');
      await expect(ui.watch([{ ...field, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: [] });
      await ui.verify(field);
    }
    for (const other of [views[1]!.replace('Site', 'Team'), views[2]!.replace('Site', 'Office'),
      views[0]!.replace('Editor', 'Manager')]) {
      await render(other);
      expect((await ui.focus(field, true)).locationKind).not.toBe('exact');
    }
  }
});

test('[P1] legacy single-column detail values survive a switch to flex without accepting a second record', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(detailMarkup(1));
  const saved = historicalDetails(await ui.capture('td:text-is("Harbor")'));
  const card = '<section aria-labelledby="details"><h3 id="details">Profile</h3><div style="display:flex">'
    + '<div><b>Team</b> <span>North</span></div><div><b>Role</b> <span>Editor</span></div>'
    + '<div><b>Site</b> <span class="probe">Harbor</span></div></div></section>';
  await ui.render(card);
  await ui.verify(saved);
  await ui.render(card + card);
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] historic definition values require their original term when the list becomes a table', async ({ page }) => {
  const ui = await preview(page);
  await ui.render('<script>document.querySelector("main").removeAttribute("id")</script>'
    + '<section aria-labelledby="details"><h3 id="details">Profile</h3><dl>'
    + '<div><dt>Team</dt><dd>North</dd></div><div><dt>Role</dt><dd>Editor</dd></div>'
    + '<div><dt>Site</dt><dd>Harbor</dd></div></dl></section>');
  const saved = historicalDetails(await ui.capture('dd:text-is("Harbor")'));
  expect(saved.position.anchorId).toBeTruthy();
  await ui.render(detailMarkup(3).replace('<td>Harbor', '<td class="probe">Harbor'));
  await ui.verify(saved);
  await ui.render(detailMarkup(2).replace('Site', 'Office'));
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] regrouped detail fields resolve descendants only inside the original cell', async ({ page }) => {
  const ui = await preview(page);
  const render = (columns: number, field = '<a><em class="probe">Harbor</em></a>') =>
    ui.render(detailMarkup(columns).replace('North', '<em>Harbor</em>').replace('>Harbor</td>', '>' + field + '</td>'));
  await render(3);
  const saved = historicalDetails(await ui.capture());
  expect(saved.position.anchorId).toBeTruthy();
  await render(1);
  await ui.verify(saved);
  await render(2, '<em>Harbor</em><em>Harbor</em>');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

function groupedProfile(columns: number, otherColumns = columns) {
  const first = detailMarkup(columns);
  const second = detailMarkup(otherColumns).replaceAll('details', 'office').replace('Profile', 'Office')
    .replace('North', 'West').replace('Editor', 'Admin');
  return '<article aria-labelledby="person"><header><h2 id="person">Mira</h2>Staff 486</header>'
    + first + second + '</article>';
}

test('[P1] regrouped details keep a profile target across multiple tables without accepting changed records', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(groupedProfile(3));
  const name = await ui.capture('#person');
  for (const columns of [2, 1]) {
    await ui.render(groupedProfile(columns));
    expect((await ui.focus(historicalDetails(name))).locationKind).toBe('exact');
    await ui.render(groupedProfile(columns, 3));
    expect((await ui.focus(name)).locationKind).toBe('exact');
  }
  for (const changed of [
    groupedProfile(1).replace('486', '487'),
    groupedProfile(2).replace('West', 'East'),
    groupedProfile(3).replace('Team</th><th>Role', 'TeamR</th><th>ole'),
  ]) {
    await ui.render(changed);
    expect((await ui.focus(name, true)).locationKind).not.toBe('exact');
  }
});

test('[P1] regrouped details preserve both container margins and reject a second matching card', async ({ page }) => {
  const ui = await preview(page);
  const render = (columns: number, duplicate = false) => ui.render(
    groupedProfile(columns).repeat(duplicate ? 2 : 1),
    '<style>main{padding:18px}article{padding:24px}h2{margin:0}</style>',
  );
  await render(3);
  const card = historicalDetails(await ui.capture('article', { x: 7, y: 84 }));
  const outside = await ui.capture('main', { x: 4, y: 120 });
  for (const columns of [2, 1]) {
    await render(columns);
    await expect(ui.watch([{ ...card, id: 'card' }, { ...outside, id: 'outside' }]))
      .resolves.toMatchObject({ hiddenCommentIds: [] });
    for (const [selector, comment] of [['article', card], ['main', outside]] as const) {
      const result = await ui.focus(comment);
      expect(result.locationKind).toBe('exact');
      expect(await ui.frame.locator(selector).evaluate((el, point) =>
        document.elementFromPoint(point!.x, point!.y) === el, result.hoverPoint)).toBe(true);
    }
  }
  await render(1, true);
  expect((await ui.focus(card, true)).locationKind).not.toBe('exact');
});

test('[P1] regrouped detail fields distinguish equal values by label and reject exchanged associations', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(detailMarkup(1).replace('North', 'Harbor'));
  const saved = await ui.capture('tr:last-child td');
  expect(saved.position.anchorId).toBeTruthy();
  await ui.render(detailMarkup(3).replace('North', 'Harbor'));
  const result = await ui.focus(saved);
  expect(result.locationKind).toBe('exact');
  expect(await ui.frame.locator('td').last().evaluate((el, pt) =>
    document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
  await ui.render(detailMarkup(2).replace('North', 'Harbor').replace(/Site|Role/g, label => label === 'Role' ? 'Site' : 'Role'));
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] regrouped details never move a saved margin onto a control', async ({ page }) => {
  const ui = await preview(page);
  const render = (columns: number, left: number) => ui.render(
    groupedProfile(columns).replace('<header>', '<button aria-label="more"></button><header>'),
    '<style>article{position:relative;padding:32px}button{position:absolute;top:0;left:' + left + 'px;width:32px;height:32px}</style>',
  );
  await render(3, 80);
  const margin = await ui.capture('article', { x: 8, y: 8 });
  await render(1, 0);
  const result = await ui.focus(margin, true);
  expect(result.locationKind).not.toBe('exact');
});

test('[P1] regrouped details keep the same inner padding when its content reflows', async ({ page }) => {
  const ui = await preview(page);
  const render = (columns: number) => ui.render(
    groupedProfile(columns).replaceAll(/<script>.*?<\/script>/g, '')
      .replace('<header>', '<div><header>').replace('</article>', '</div></article>'),
    '<style>main{padding:18px}article > div{padding:32px}</style>',
  );
  await render(1);
  const margin = await ui.capture('article > div', { x: 8, y: 8 });
  expect(margin.position.replay?.hit).toBeTruthy();
  await render(2);
  const result = await ui.focus(margin);
  expect(result.locationKind).toBe('exact');
  expect(await ui.frame.locator('article > div').evaluate((el, pt) =>
    document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
});

for (const kind of ['native', 'custom', 'aria']) {
  test('[P1] observed local choice restores the period before accepting a reused cell ' + kind, async ({ page }) => {
    const ui = await preview(page);
    const options = ['Month', 'Year'].map((label, index) => kind === 'native'
      ? '<label><input type="radio" name="range" style="opacity:0" ' + (index ? '' : 'checked') + '>' + label + '</label>'
      : '<button>' + label + '</button>').join('');
    const markup = '<section><h2>Revenue</h2><div id="period">' + options + '</div>'
      + '<table><thead><tr><th>Zone</th><th>Total</th></tr></thead><tbody>'
      + '<tr data-row-key="A"><td>North</td><td><div id="amount">149.30</div></td></tr></tbody></table></section>';
    const script = `<script>
      const options = Array.from(document.querySelector('#period').children);
      function select(index) {
        options.forEach((option, i) => {
          if ('${kind}' === 'aria') option.setAttribute('aria-pressed', String(index === i));
          if ('${kind}' === 'custom') option.classList.toggle('chosen-example', index === i);
        });
        requestAnimationFrame(() => document.querySelector('#amount').textContent = index ? '976.25' : '149.30');
      }
      options.forEach((option, i) => option.addEventListener('${kind === 'native' ? 'change' : 'click'}', () => select(i)));
      select(0);
    </script>`;
    await ui.render(markup, script);
    await ui.frame.getByText('Year').click();
    await expect(ui.frame.locator('#amount')).toHaveText('976.25');
    const saved = await ui.capture('#amount', { x: 5, y: 6 });
    await ui.render(markup, script);
    expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
    await expect(ui.frame.locator('#amount')).toHaveText('149.30');
    expect((await ui.focus(saved, false, false, true)).locationKind).toBe('exact');
    await expect(ui.frame.locator('#amount')).toHaveText('976.25');
    await ui.frame.locator('#amount').evaluate(el => { el.textContent = '981.75'; });
    expect((await ui.focus(saved, false, true)).locationKind).toBe('exact');
    // A slow response may commit the selected tab before replacing the cell.
    // A separate read of the current page must not promote that stale row either.
    if (kind === 'aria') {
      await ui.render(markup, script.replace('requestAnimationFrame(', 'if (!index) requestAnimationFrame('));
      expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
      await expect(ui.frame.locator('[aria-pressed=true]')).toHaveText('Year');
      await expect(ui.frame.locator('#amount')).toHaveText('149.30');
      expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
    }
  });
}

test('[P1] observed local cell keeps its identity when a hover tooltip copies its text', async ({ page }) => {
  const ui = await preview(page);
  const markup = '<table><thead><tr><th>Zone</th><th>Total</th></tr></thead><tbody>'
    + '<tr><td>North</td><td><div class="probe" onmouseenter="this.title=this.textContent">149.30</div></td></tr></tbody></table>';
  await ui.render(markup);
  await ui.frame.locator('.probe').hover();
  await expect(ui.frame.locator('.probe')).toHaveAttribute('title', '149.30');
  const saved = await ui.capture();
  await page.mouse.move(0, 0);
  await ui.render(markup);
  await expect(ui.frame.locator('.probe')).not.toHaveAttribute('title');
  await ui.verify(saved, true);
  await ui.render(markup.replace('North', 'South'));
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
});

test('[P1] observed local choice restores a table when the picked point belongs to its scroller', async ({ page }) => {
  const ui = await preview(page);
  const markup = '<section><h2>Revenue</h2><div><label><input type="radio" name="range" checked>Month</label>'
    + '<label><input type="radio" name="range" onchange="document.querySelector(\'td\').textContent=976">Year</label></div>'
    + '<div class="probe" style="height:100px;overflow:auto"><table><tr><td>149</td></tr></table></div></section>';
  await ui.render(markup);
  await ui.frame.getByText('Year').click();
  await expect(ui.frame.locator('td')).toHaveText('976');
  const saved = await ui.capture('.probe', { x: 20, y: 94 });
  expect(saved.position.replay?.steps.at(-1)?.choice).toBeDefined();
  await ui.render(markup);
  const result = await ui.focus(saved, false, false, true);
  expect(result.locationKind).toBe('exact');
  await expect(ui.frame.locator('td')).toHaveText('976');
  expect(await ui.frame.locator('.probe').evaluate((el, pt) =>
    document.elementFromPoint(pt!.x, pt!.y) === el, result.hoverPoint)).toBe(true);
});

test('[P1] observed local navigation waits for rows that mount after the table', async ({ page }) => {
  const ui = await preview(page);
  const markup = '<button>Reports</button><section hidden><h2>Reports</h2><table>'
    + '<thead><tr><th>Zone</th><th>Total</th></tr></thead><tbody></tbody></table></section>';
  const script = `<script>
    document.querySelector('button').onclick = () => {
      document.querySelector('section').hidden = false;
      setTimeout(() => document.querySelector('tbody').innerHTML =
        '<tr><td>North</td><td><div class="probe">149.30</div></td></tr>', 180);
    };
  </script>`;
  await ui.render(markup, script);
  await ui.frame.locator('button').click();
  const saved = await ui.capture();
  expect(saved.position.artifactAnchor?.row).toBeTruthy();
  expect(saved.position.replay?.steps).toHaveLength(1);
  await ui.render(markup, script);
  expect(saved.position.artifactAnchor?.display?.steps[0]?.container?.text).toContain('149.30');
  const cold = { ...saved, homeOnly: true, replayAttempt: 'full' };
  await ui.verify(cold, true);
});

function surfaceCard(heading: string, count = 1) {
  const surface = '<div><div class="surface" style="width:240px;height:120px">'
    + '<img style="pointer-events:none"><img style="pointer-events:none"><i></i></div></div>';
  return '<article><header><h3 style="margin:0;line-height:24px">' + heading + '</h3></header>' + surface.repeat(count) + '<footer>Compare</footer></article>';
}

function readingPanel(name = 'Meter 12', sample = '14:03 · 22.00 kW') {
  return `<section><h2 style="margin:0;line-height:24px">Readings</h2><div>Energy</div>
    <div class="probe" tabindex="0" aria-label="${name}, current 41.85 kW" style="position:relative;width:360px;height:100px">
      <svg aria-hidden="true" style="pointer-events:none;height:20px"><path d="M0 0 L10 5"/></svg>
      <span style="pointer-events:none">14:42</span>
    </div></section>
    <script>
      const plot = document.querySelector('.probe');
      plot.onpointermove = event => {
        if (!event.isTrusted) document.body.dataset.probed = 'yes';
        const tip = plot.querySelector('output') || document.createElement('output');
        tip.style.cssText = 'pointer-events:none;position:absolute;left:10px;top:0';
        tip.textContent = event.clientX - plot.getBoundingClientRect().left < 50 ? '${sample}' : '14:33 · 35 kW';
        if (!tip.parentNode) plot.append(tip);
      };
      plot.onpointerleave = () => plot.querySelector('output')?.remove();
    </script>`;
}

test('[P1] direct hover caption keeps the selected element across live labels, ticks and pointer leave', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(readingPanel());
  const plot = ui.frame.locator('.probe');
  const point = { x: 27, y: 27 };
  await plot.hover({ position: point });
  await expect(plot.locator('output')).toHaveText('14:03 · 22.00 kW');
  const saved = await ui.capture('.probe', point, 'one');
  expect(saved.position.replay).toMatchObject({ kind: 'element', target: { tag: 'div' } });
  await page.mouse.move(2, 2);
  await plot.evaluate(el => {
    el.setAttribute('aria-label', 'Meter 12, current 40.76 kW');
    el.querySelector('span')!.textContent = '14:43';
    el.querySelector('path')!.setAttribute('d', 'M0 0 L20 7');
  });
  expect(await ui.watch([{ ...saved, id: 'one' }])).toMatchObject({ hiddenCommentIds: [] });
  await ui.render(readingPanel().replace('41.85', '43.25').replace('14:42', '14:45'));
  expect((await ui.focus(saved, true, true)).locationKind).not.toBe('exact');
  await expect(ui.frame.locator('body')).not.toHaveAttribute('data-probed');
  await ui.verify(saved, true);
  await expect(plot.locator('output')).toHaveCount(0);
  const current = await ui.focus(saved, true, true);
  expect(current).toMatchObject({ locationKind: 'exact', position: { width: 360, height: 100, mx: 27, my: 27 } });
  await plot.hover({ position: { x: 160, y: 27 } });
  await expect(plot.locator('output')).toHaveText('14:33 · 35 kW');
  expect((await ui.focus(saved, true, true)).locationKind).toBe('exact');
  await expect(plot.locator('output')).toHaveText('14:33 · 35 kW');
});

test('[P1] direct hover caption after a switch verifies the new sample even when the axis stays still', async ({ page }) => {
  const ui = await preview(page);
  const markup = `<nav><button aria-pressed="true">Daily</button><button aria-pressed="false">Weekly</button></nav>
    <div id="summary">Day</div><script>
      document.querySelector('nav').lastChild.onclick = function () {
        this.previousSibling.setAttribute('aria-pressed','false');
        this.setAttribute('aria-pressed','true');
        document.querySelector('#summary').textContent = 'Week';
      };
    </script>` + readingPanel();
  await ui.render(markup);
  await ui.frame.getByText('Weekly').click();
  const point = { x: 30, y: 30 };
  await ui.frame.locator('.probe').hover({ position: point });
  const saved = await ui.capture('.probe', point);
  await page.mouse.move(1, 1);
  await ui.render(markup);
  await ui.verify(saved, true);
  await expect(ui.frame.locator('[aria-pressed=true]')).toHaveText('Weekly');
  await ui.render(markup.replace('22.00 kW', '16.00 kW'));
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
});

test('[P1] direct hover caption requires the saved reading, owner, unique target and unobstructed point', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(readingPanel());
  const point = { x: 27, y: 27 };
  await ui.frame.locator('.probe').hover({ position: point });
  const saved = await ui.capture('.probe', point);
  await page.mouse.move(2, 2);
  for (const html of [
    readingPanel('Meter 12', '14:03 · 23.00 kW'), readingPanel('Meter 13'),
    readingPanel().replace('Readings', 'Other'),
    readingPanel() + '<script>plot.after(plot.cloneNode(true))</script>',
    readingPanel() + '<div style="position:fixed;inset:0;background:white;z-index:100"></div>',
  ]) {
    await ui.render(html);
    expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  }
});

test('[P1] scoped surface point on a form margin uses the form identity across heading changes', async ({ page }) => {
  const ui = await preview(page);
  const render = (id: string, heading: string) => ui.render(
    '<section style="height:160px"><form id="' + id + '" style="margin:0 60px"><h3>' + heading + '</h3></form></section>',
  );
  await render('profile', 'Details');
  const saved = await ui.capture('section', { x: 10, y: 20 });
  expect(saved.position.replay?.kind).toBe('point');
  await render('billing', 'Details');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
  await render('profile', 'Edit profile');
  expect((await ui.focus(saved, true)).locationKind).toBe('exact');
});

test('[P1] scoped surface point follows its card across reordering and scrolling', async ({ page }) => {
  const ui = await preview(page);
  const render = (cards: string) => ui.render('<div style="height:180px;overflow:auto">' + cards + '</div>');
  await render(surfaceCard('North') + surfaceCard('South'));
  const saved = await ui.capture('article:first-child .surface', { x: 173, y: 85 });
  expect(saved.position.replay?.kind).toBe('point');
  expect(saved.position.contentPoint?.region?.heading).toBe('North');
  await render(surfaceCard('South') + surfaceCard('North'));
  const watch = () => ui.watch([{ ...saved, id: 'one' }]);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  const result = await ui.focus(saved, false, false, true);
  expect(result.locationKind).toBe('exact');
  const target = ui.frame.locator('article:last-child .surface');
  expect(await target.evaluate((el, point) => {
    const box = el.getBoundingClientRect();
    return [document.elementFromPoint(point!.x, point!.y) === el, point!.x - box.left, point!.y - box.top];
  }, result.hoverPoint)).toEqual([true, 173, 85]);
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: [] });
  await target.evaluate(el => el.ownerDocument.body.insertAdjacentHTML('beforeend',
    '<div style="position:fixed;inset:0;background:white"></div>'));
  await expect(watch()).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  expect((await ui.focus(saved, false, true)).locationKind).not.toBe('exact');
});

test('[P1] scoped surface point rejects a missing or ambiguous owner and siblings within one owner', async ({ page }) => {
  const ui = await preview(page);
  await ui.render(surfaceCard('North') + surfaceCard('South'));
  const saved = await ui.capture('article:first-child .surface', { x: 160, y: 88 });
  for (const cards of [surfaceCard('South'), surfaceCard('North') + surfaceCard('North', 0), surfaceCard('North', 2)]) {
    await ui.render(cards);
    expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
    await expect(ui.watch([{ ...saved, id: 'one' }])).resolves.toMatchObject({ hiddenCommentIds: ['one'] });
  }
});

test('[P1] observed local group follows a gap between bars when groups move', async ({ page }) => {
  const ui = await preview(page);
  const group = (day: string) => '<div><div class="bars" style="display:flex;gap:20px;width:60px;height:80px">'
    + '<i style="background:blue;width:20px"></i><i style="background:red;width:20px"></i></div><span>' + day + '</span></div>';
  const render = (...days: string[]) => ui.render('<section style="display:flex">' + days.map(group).join('') + '</section>');
  await render('10th', '11th');
  const saved = await ui.capture('section > :last-child .bars', { x: 30, y: 40 });
  await render('11th', '10th');
  const result = await ui.focus(saved);
  expect(result.locationKind).toBe('exact');
  expect(await ui.frame.locator('section > :first-child .bars').evaluate((el, point) =>
    el === document.elementFromPoint(point!.x, point!.y), result.hoverPoint)).toBe(true);
  await render('11th', '11th');
  expect((await ui.focus(saved)).locationKind).not.toBe('exact');
});

test('[P1] observed local opener changes page and opens a dialog with repeated time readings', async ({ page }) => {
  const ui = await preview(page);
  const markup = '<section data-od-page-id="list"><table><thead><tr><th>Name</th><th>Action</th></tr></thead><tbody>'
    + ['North', 'South'].map(name => '<tr data-row-key="' + name + '"><td>' + name + '</td><td><button>Details</button></td></tr>').join('')
    + '</tbody></table></section>';
  const script = `<script>document.querySelectorAll('button').forEach(button => button.onclick = () => {
    const name = button.closest('tr').cells[0].textContent;
    document.querySelector('section').dataset.odPageId = 'detail-' + name;
    document.body.insertAdjacentHTML('beforeend','<dialog><h2>Details</h2><p>' + name +
      '</p><dl><dt>First</dt><dd>10:12:23</dd><dt>Last</dt><dd>10:12:23</dd></dl></dialog>');
    document.querySelector('dialog').showModal();
  })</script>`;
  await ui.render(markup, script);
  await ui.frame.getByText('Details').last().click();
  const saved = await ui.capture('dd:last-child', { x: 5, y: 5 });
  await ui.render(markup, script);
  const result = await ui.focus(saved, false, false, true);
  expect(result.locationKind).toBe('exact');
  await expect(ui.frame.locator('dialog p')).toHaveText('South');
  expect(await ui.frame.locator('dd:last-child').evaluate((el, point) =>
    el === document.elementFromPoint(point!.x, point!.y), result.hoverPoint)).toBe(true);
});

test('[P1] observed local route cannot silently lose a required step and then claim an exact cell', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render('<table><tbody><tr data-row-key="A"><td id="value">Same</td></tr></tbody></table>');
  await render();
  const saved = await ui.capture('#value');
  const dropped = normalizePreviewCommentMarker({ ...saved.position, replay: { ...saved.position.replay, view: 'truncated' } });
  delete saved.position.replay;
  Object.assign(saved.position, dropped);
  await render();
  expect((await ui.focus(saved, false, false, true)).locationKind).not.toBe('exact');
  expect((await ui.focus(saved, true)).locationKind).not.toBe('exact');
});

test('[P1] observed local dialog opens from a second view and selects the right duplicate cell', async ({ page }) => {
  const ui = await preview(page);
  const render = () => ui.render(
    '<button id="list">List</button><section hidden><h2>Available</h2><button id="inspect">Inspect</button></section>'
    + '<dialog><h2>Records</h2><table><thead><tr><th>ID</th><th>Zone</th></tr></thead><tbody>'
    + '<tr data-row-key="A1"><td>A1</td><td>East</td></tr><tr data-row-key="A2"><td>A2</td><td>East</td></tr>'
    + '</tbody></table></dialog>',
    `<script>
      document.querySelector('#list').onclick = () => document.querySelector('section').hidden = false;
      document.querySelector('#inspect').onclick = () => document.querySelector('dialog').showModal();
    </script>`,
  );
  await render();
  await ui.frame.getByText('List').click();
  await ui.frame.getByText('Inspect').click();
  const cell = 'tr[data-row-key="A1"] td:last-child';
  const saved = await ui.capture(cell, { x: 4, y: 5 });
  await render();
  const result = await ui.focus(saved, false, false, true);
  expect(result.locationKind).toBe('exact');
  expect(await ui.frame.locator(cell).evaluate((el, point) =>
    el === document.elementFromPoint(point!.x, point!.y), result.hoverPoint)).toBe(true);
});
