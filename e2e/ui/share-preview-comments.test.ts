import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { clusterTest as test, expect } from '@/playwright/suite';
import { SHARE_REVIEW_LOOPBACK } from '@open-design/contracts';
const { makeShareCommentDocument, COMMENT_POINTER_FACTORY, COMMENT_ELEMENT_ANNOTATOR, COMMENT_SOURCE_REVISION } = createRequire(import.meta.url)('../../hidesign-web/app/utils/share-preview-comments.ts') as
  typeof import('../../hidesign-web/app/utils/share-preview-comments.ts');

const { OVERVIEW_SHARE_PAGE_CSP, overviewShareArtifactPolicy } =
  createRequire(import.meta.url)('../../hidesign-web/app/utils/workspace-overview-share.ts') as
  typeof import('../../hidesign-web/app/utils/workspace-overview-share.ts');
const { previewNavigation } = createRequire(import.meta.url)('../../packages/components/src/preview-navigation.ts') as
  typeof import('../../packages/components/src/preview-navigation.ts');

async function shareTemplate() {
  return (await readFile(new URL('../../hidesign-web/app/data/preview_template.html', import.meta.url), 'utf8'))
    .replace('/*SHARE_COMMENT_POINTER*/null', () => COMMENT_POINTER_FACTORY)
    .replace('/*SHARE_COMMENT_ANNOTATOR*/null', () => COMMENT_ELEMENT_ANNOTATOR)
    .replace('/*SHARE_COMMENT_REVISION*/null', () => COMMENT_SOURCE_REVISION);
}

test('share replays a collapsed frame menu and verifies a changed field at the current width', async ({ page }) => {
  const review = makeShareCommentDocument();
  const base = 'http://localhost/bundle/';
  const child = `<!doctype html><table id="orders"><thead><tr><th>ID</th><th>Total</th></tr></thead>
    <tbody><tr data-row-key="alex"><td>Alex</td><td><span></span></td></tr></tbody></table>
    <script>onresize = () => document.querySelector("span").textContent = window.innerWidth > 700 ? "100" : "200"; onresize()</script>`;
  await page.route(base + 'orders.html', route => route.fulfill({
    contentType: 'text/html', body: child, headers: { 'Access-Control-Allow-Origin': '*' },
  }));
  const html = `<!doctype html><head><base href="${base}" data-od-project-root="${base}">${review.nestedBridge}
    <style>body{margin:0;container-type:inline-size}@container (max-width:700px){nav{display:none}}</style></head>
    <body><nav><button onclick="document.querySelector('iframe').src='orders.html'">Show orders</button></nav>
    <iframe id="orders" style="width:100%;border:0"></iframe></body>` + review.selectionBridge
      .replace('__OD_SHARE_SOURCE_REVISION__', '100:abcd').replace('__OD_SHARE_EDITED_REVISION__', '100:abcd');
  await page.setContent('<iframe sandbox="allow-scripts" height="400"></iframe>');
  const outer = page.locator('iframe');
  const portal = outer.contentFrame();
  const field = portal.frameLocator('#orders').getByText(/^(100|200)$/);
  async function load(width: number) {
    await outer.evaluate((frame: HTMLIFrameElement, args) => new Promise<void>(resolve => {
      frame.width = String(args.width);
      frame.onload = () => {
        frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
        resolve();
      };
      frame.srcdoc = args.html;
    }), { width, html });
  }
  const receive = (type: string) => page.evaluate(type => new Promise<Record<string, unknown>>(resolve => {
    function listener(event: MessageEvent) {
      if (event.source !== frames[0] || event.data?.type !== type) return;
      window.removeEventListener('message', listener);
      resolve(event.data);
    }
    window.addEventListener('message', listener);
  }), type);
  await load(900);
  await portal.getByRole('button').click();
  await expect(field).toHaveText('100');
  const target = receive('od:comment-target');
  await field.click({ modifiers: ['Alt'] });
  const saved = await target;
  expect(saved.elementId).toMatch(/^nested-frame:orders@/);
  await load(600);
  await expect(portal.locator('nav')).toBeHidden();
  const result = receive('od:comment-focus-result');
  await outer.evaluate((frame: HTMLIFrameElement, data) => frame.contentWindow!.postMessage({
    ...data, type: 'od:comment-focus', staged: true, commentId: 'one', requestId: 'one',
  }, '*'), saved);
  expect((await result).locationKind).toBe('exact');
  await expect(portal.locator('nav')).toBeHidden();
  await expect(field).toHaveText('200');
});

test('marked share pins follow responsive layout and scroll', async ({ page }) => {
  const shell = await shareTemplate();
  const token = 'responsiveshare0001';
  const url = 'http://localhost/share/' + token;
  const json = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
  const html = shell
    .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
    .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
    .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
    .replace('/*LIVE_REVIEW*/false', 'true')
    .replace('/*SHARED_COMMENTS*/null', () => json(makeShareCommentDocument()))
    .replace('/*HTML_FILES_DATA*/[]', () => json([{ name: 'index.html', filePath: 'index.html', url: '/artifact' }]));
  const first = {
    id: 'banner', selector: '[data-comment-anchor="banner"]', label: 'section', text: 'Banner',
    position: { x: 40, y: 80, width: 1020, height: 200, mx: 510, my: 150, anchorId: 'banner' },
    filePath: 'index.html', elementId: 'marker:banner', note: 'Comment on banner',
    memberId: 'reviewer', displayName: 'Reviewer', status: 'open', createdAt: Date.now(),
  };
  const comments = [
    first,
    { ...first, id: 'coincident', note: 'Second comment on banner' },
    { ...first, id: 'distant', note: 'Other side of banner', position: { ...first.position, mx: 950 } },
    { ...first, id: 'above', note: 'Near upper edge', position: { ...first.position, mx: 800, my: 4 } },
    { ...first, id: 'below', note: 'Near lower edge', position: { ...first.position, mx: 800, my: 196 } },
    {
      id: 'free', filePath: 'index.html', elementId: 'pin-free', note: 'Free pin in the scrolling area',
      memberId: 'reviewer', displayName: 'Reviewer', status: 'open', createdAt: Date.now(),
      position: { x: 320, y: 340, width: 0, height: 0, contentPoint: { x: 320, y: 340, containerSelector: '#content' },
        homePoint: { x: 320, y: 340, view: { hash: '', tabs: [] } } },
    },
  ];
  await page.route('http://localhost/**', async route => {
    if (route.request().url() === url + '/review') {
      return route.fulfill({ json: { comments, actor: { id: 'reviewer', displayName: 'Reviewer' } } });
    }
    return route.fulfill({ contentType: 'text/html', body: route.request().url().startsWith(url) ? html : `
      <!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>
        body{margin:0}
        #content{position:absolute;inset:0;overflow:auto}
        #content > div{height:1400px}
        #banner{position:relative;margin:80px 40px 0;height:200px}
        #navigation{position:fixed;left:0;top:0;width:200px;height:100vh;background:white}
        [data-action=nav-open]{display:none;position:absolute;left:36px}
        @media(max-width:780px) {
          #banner{margin-top:50px;height:120px}
          #navigation{transform:translateX(calc(-100% + 20px))}
          #navigation.open{transform:translateX(0)}
          [data-action=nav-open]{display:block}
        }
      </style></head><body>
        <button data-action="nav-open" onclick="navigationPanel.classList.add('open')">Open navigation</button>
        <main id="content"><div><section id="banner" data-comment-anchor="banner">Banner</section></div></main>
        <aside id="navigation" aria-label="Navigation">Navigation</aside>
        <script>const navigationPanel = document.getElementById('navigation');</script>
      </body></html>` });
  });
  await page.setViewportSize({ width: 1450, height: 760 });
  await page.goto(url);
  await page.getByRole('button', { name: '打开评论' }).click();
  const surface = page.frameLocator('iframe[title="分享预览"]');
  const artifact = surface.frameLocator('iframe#preview');
  await expect(surface.locator('iframe#preview')).toHaveAttribute('sandbox', 'allow-scripts');
  const banner = artifact.locator('#banner');
  const markerBox = async (id: string) => {
    const marker = surface.locator('button[data-comment-id="' + id + '"]');
    return await marker.isVisible() ? marker.boundingBox() : null;
  };
  await expect(banner).toHaveCSS('height', '200px');
  await expect.poll(() => markerBox('banner')).not.toBeNull();
  async function checkIndependentPins() {
    await expect.poll(async () => {
      const [a, b, c] = await Promise.all(['banner', 'coincident', 'distant'].map(markerBox));
      return a && b && c && Math.hypot(a.x - b.x, a.y - b.y) >= a.width && c.x > a.x + a.width;
    }).toBe(true);
  }
  await checkIndependentPins();
  await expect.poll(() => markerBox('free')).not.toBeNull();
  await surface.locator('button[data-comment-id="banner"]').click();
  await expect(surface.locator('#comment-popover')).toBeVisible();
  // A marker can still be in the DOM while the open thread covers its center.
  await expect.poll(() => surface.locator('button[data-comment-id="coincident"]').evaluate(pin => {
    const rect = pin.getBoundingClientRect();
    return pin.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  })).toBe(true);
  await surface.locator('#comment-popover').getByRole('button', { name: '关闭' }).click();
  await surface.locator('button[data-comment-id="distant"]').click();
  await expect(surface.locator('#comment-popover')).toBeVisible();
  for (const id of ['above', 'below']) {
    await surface.locator('button[data-comment-id="' + id + '"]').click({ trial: true, timeout: 2000 });
  }
  await surface.locator('#comment-popover').getByRole('button', { name: '关闭' }).click();
  await page.setViewportSize({ width: 690, height: 760 });
  await expect(banner).toHaveCSS('height', '120px');
  await expect.poll(async () => {
    const [pin, section] = await Promise.all([markerBox('banner'), banner.boundingBox()]);
    return pin && section ? Math.round(pin.y + pin.height / 2 - section.y) : null;
  }).toBe(90);
  const beforeScroll = (await markerBox('banner'))!.y;
  const beforePinScroll = (await markerBox('free'))!.y;
  await artifact.locator('#content').evaluate(node => { node.scrollTop = 70; });
  await expect.poll(async () => Math.round(beforeScroll - ((await markerBox('banner'))?.y ?? beforeScroll))).toBe(70);
  await expect.poll(async () => Math.round(beforePinScroll - ((await markerBox('free'))?.y ?? beforePinScroll))).toBe(70);
  await checkIndependentPins();
  const popover = surface.locator('#comment-popover');
  await surface.locator('button[data-comment-id="banner"]').click();
  const reply = popover.getByRole('textbox');
  await reply.fill('Unsent reply');
  await artifact.locator('#content').evaluate(node => { node.scrollTop = 420; });
  await expect(surface.locator('button[data-comment-id="banner"]')).toBeHidden();
  await expect(popover).toBeHidden();
  await artifact.locator('#content').evaluate(node => { node.scrollTop = 70; });
  await expect.poll(() => markerBox('banner')).not.toBeNull();
  await expect(reply).toBeVisible();
  await expect(reply).toHaveValue('Unsent reply');
  await popover.getByRole('button', { name: '关闭' }).click();
  await banner.evaluate(node => node.remove());
  await expect.poll(() => markerBox('banner')).toBeNull();
  await surface.locator('[data-comment-card][data-comment-id="banner"]').click();
  await expect(popover).toBeVisible();
  await expect(popover).toContainText('Comment on banner');

});

test('share URL fallback shows an unmarked discussion without creating a pin', async ({ page }) => {
  const shell = await shareTemplate();
  const url = 'http://localhost/share/fallbacksidebar0001';
  const json = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
  const html = shell
    .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
    .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
    .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
    .replace('/*LIVE_REVIEW*/false', 'true')
    .replace('/*SHARED_COMMENTS*/null', () => json(makeShareCommentDocument()))
    .replace('/*HTML_FILES_DATA*/[]', () => json([{ name: 'index.html', filePath: 'index.html', url: '/artifact' }]));
  await page.route('http://localhost/**', async route => {
    if (route.request().url() === url + '/review') {
      return route.fulfill({ json: {
        actor: { id: 'reviewer', displayName: 'Reviewer' },
        comments: [{
          id: 'navigation', filePath: 'index.html', elementId: 'dom:button.nav-item.active',
          selector: 'button.nav-item.active', label: 'button.nav-item.active', note: 'Navigation thread',
          position: { x: 0, y: 40, width: 180, height: 40, mx: 90, my: 20 },
          memberId: 'reviewer', displayName: 'Reviewer', status: 'open', createdAt: Date.now(),
        }],
      } });
    }
    if (route.request().resourceType() === 'fetch') return route.abort();
    return route.fulfill({ contentType: 'text/html', body: route.request().url().startsWith(url) ? html : `
      <!doctype html><style>
        aside { position:fixed; inset:0 auto 0 0; width:200px; padding-top:40px }
        button { width:180px; height:40px }
        @media(max-width:780px) { aside { transform:translateX(-100%) } }
        @media(max-width:500px) { aside { display:none } }
      </style><aside><button class="nav-item active">Assets</button></aside>` });
  });
  await page.setViewportSize({ width: 1450, height: 760 });
  await page.goto(url);
  await page.getByRole('button', { name: '打开评论' }).click();
  const surface = page.frameLocator('iframe[title="分享预览"]');
  await expect(surface.locator('iframe#preview')).toHaveAttribute('sandbox', 'allow-same-origin');
  const pin = surface.locator('button[data-comment-id="navigation"]');
  const popover = surface.locator('#comment-popover');
  await expect(pin).toHaveCount(0);
  await surface.locator('[data-comment-card][data-comment-id="navigation"]').click();
  await expect(popover).toContainText('Navigation thread');
  await page.setViewportSize({ width: 490, height: 760 });
  await expect(pin).toHaveCount(0);
  await expect(popover).toBeVisible();

});

for (const overview of [false, true]) {
  const title = overview ? 'Overview share' : 'Task share';
  test(title + ' restores navigation, Tabs and a ' + (overview ? 'React Portal' : 'Vue Teleport') + ' after reload', async ({ page }) => {
    const token = 'observedshare00001';
    const origin = 'http://localhost';
    const share = origin + '/share/' + token;
    const review = share + '/review' + (overview ? '?reference=reference' : '');
    const assetPath = overview ? '/references/reference/content' : '/public/webresources/projects/fixture';
    const json = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
    const shell = (await shareTemplate())
      .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
      .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
      .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
      .replace('/*LIVE_REVIEW*/false', 'true')
      .replace('/*SHARED_COMMENTS*/null', () => json(makeShareCommentDocument()))
      .replace('/*HTML_FILES_DATA*/[]', () => json([{
        name: 'Fixture', filePath: 'index.html', url: assetPath + '/index.html', referenceId: 'reference', interactive: true,
      }]))
      .replace('/*OVERVIEW_DATA*/null', () => json(overview ? {
        title: 'Fixture', directory: [{ kind: 'reference', id: 'reference', parentId: null }],
      } : null));
    const framework = overview ? 'React' : 'Vue';
    const webRequire = createRequire(new URL('../../apps/web/package.json', import.meta.url));
    const daemonRequire = createRequire(new URL('../../apps/daemon/package.json', import.meta.url));
    const frameworkSources = overview
      ? await Promise.all([
        readFile(join(dirname(webRequire.resolve('react/package.json')), 'umd/react.production.min.js'), 'utf8'),
        readFile(join(dirname(webRequire.resolve('react-dom/package.json')), 'umd/react-dom.production.min.js'), 'utf8'),
      ])
      : [await readFile(daemonRequire.resolve('vue/dist/vue.global.prod.js'), 'utf8')];
    const asset = `<!doctype html><head>
      <script src="./framework.js?asset_key=framework"></script>
      <link rel="stylesheet" href="./styles.css?asset_key=style">
      <script type="module" src="./controls.js?asset_key=module"></script>
      </head><body><nav><a href="#/detail">Go to detail</a> <a href="#/settings">Go to settings</a> <a href="#/home">Go home</a></nav><main>
      <h1>Review home</h1>
      <section id="settings" hidden>
      <div role="tablist"><button type="button" role="tab" id="dates-tab" aria-controls="dates-panel" aria-selected="false">Date filters</button></div>
      <div role="tabpanel" id="dates-panel" aria-labelledby="dates-tab" hidden>
      <button type="button" id="menu-button" aria-controls="menu" aria-expanded="false">Dates</button>
      <button type="button" id="other-menu">Dates</button>
      <div id="framework-mount"></div>
      </div></section>
      <section id="home-controls"><div id="help"><button type="button" id="help-trigger">Help</button><span id="tip" role="tooltip">Original hint</span></div>
      <button id="show-image" aria-controls="image-dialog">View image</button>
      </section>
      </main><div id="inventory" data-v-app>
        <aside><div title="Items (a)"><span>Items</span><span>a</span></div>
          <div title="Items (b)"><span>Items</span><span>b</span></div></aside>
        <main><section><h2>Items</h2><span>a</span>
          <div class="h-table"><table class="h-table__body"><tbody>
            <tr><td class="code"></td><td class="action"><button aria-controls="detail-dialog">Inspect</button></td></tr>
          </tbody></table></div>
          <div class="h-pagination"><ul class="h-pager"><li class="number">1</li><li class="number">2</li></ul></div>
        </section></main>
      </div><dialog id="image-dialog">Image details<img alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==" width="60" height="40"></dialog><dialog id="detail-dialog"><p>Shared detail</p></dialog></body>`;
    const css = `body { font: 16px sans-serif }
      main { padding: 36px; display: grid; gap: 64px; justify-items: start }
      #menu { position: absolute; top: 240px; left: 44px }
      #tip { display: none; background: rgb(91, 60, 173); color: white; padding: 12px }
      #help:hover #tip { display: inline-block }`;
    const module = `
      const inventory = document.querySelector('#inventory');
      const lookup = selector => inventory.querySelector(selector);
      const detailDialog = document.querySelector('#detail-dialog');
      const owner = {};
      const pagination = { type: { name: 'HPagination' }, parent: owner, vnode: { el: lookup('.h-pagination') }, props: {} };
      const columns = ['code', 'action'].map(id => ({ id, property: id }));
      const table = { type: { name: 'HTable' }, parent: owner, vnode: { el: lookup('.h-table') },
        setupState: { store: { states: { columns: { value: columns } } } }, props: { rowKey: 'code' } };
      inventory._vnode = { children: [{ component: table }, { component: pagination }] };
      function renderInventory(key, page) {
        lookup('h2 + span').textContent = key;
        for (const item of inventory.querySelectorAll('aside div')) {
          item.classList.toggle('active', item.lastElementChild.textContent === key);
          item.onclick = () => renderInventory(item.lastElementChild.textContent, 1);
        }
        pagination.props.currentPage = page;
        lookup('.code').textContent = 'R' + page;
        lookup('li:last-child').onclick = () => renderInventory(key, 2);
        lookup('button').onclick = () => {
          detailDialog.dataset.source = key + page;
          detailDialog.showModal();
        };
      }
      renderInventory('a', 2);
      document.querySelector('#show-image').onclick = () => document.querySelector('#image-dialog').showModal();
      const trigger = document.querySelector('#menu-button');
      const tab = document.querySelector('#dates-tab');
      const panel = document.querySelector('#dates-panel');
      const mount = document.querySelector('#framework-mount');
      const choose = () => document.body.dataset.selected = 'true';
      let setMenu;
      let waitForMenu;
      if (${JSON.stringify(framework)} === 'React') {
        const h = React.createElement;
        function App() {
          const [open, setOpen] = React.useState(false);
          setMenu = setOpen;
          return open && ReactDOM.createPortal(h('div', { id: 'menu', role: 'menu', 'data-comment-container': 'dates' },
            h('button', { type: 'button', id: 'option', role: 'menuitem', onClick: choose }, 'Last 30 days'),
            h('p', { 'data-comment-anchor': 'dates:description' }, 'Date range information')), document.body);
        }
        ReactDOM.flushSync(() => ReactDOM.createRoot(mount).render(h(App)));
        waitForMenu = () => ReactDOM.flushSync(() => showMenu(true));
      } else {
        const { createApp, h, ref, Teleport } = Vue;
        const open = ref(false);
        setMenu = value => { open.value = value; };
        createApp({ setup: () => () => open.value && h(Teleport, { to: 'body' },
          h('div', { id: 'menu', role: 'menu', 'data-comment-container': 'dates' }, [
            h('button', { type: 'button', id: 'option', role: 'menuitem', onClick: choose }, 'Last 30 days'),
            h('p', { 'data-comment-anchor': 'dates:description' }, 'Date range information'),
          ])) }).mount(mount);
        waitForMenu = () => { showMenu(true); return Vue.nextTick(); };
      }
      function showMenu(open) {
        trigger.setAttribute('aria-expanded', String(open));
        setMenu(open);
      }
      function renderPage() {
        const settings = location.hash === '#/settings';
        const detail = location.hash === '#/detail';
        const route = settings ? '#/settings' : detail ? '#/detail' : '#/home';
        document.querySelector('main').setAttribute('data-od-route-key', route);
        for (const link of document.querySelectorAll('nav a')) {
          if (link.getAttribute('href') === route) link.setAttribute('aria-current', 'page');
          else link.removeAttribute('aria-current');
        }
        document.querySelector('h1').textContent = settings ? 'Review settings' : detail ? 'Review detail' : 'Review home';
        document.querySelector('#settings').hidden = !settings;
        document.querySelector('#home-controls').hidden = settings || detail;
        tab.setAttribute('aria-selected', 'false');
        panel.hidden = true;
        showMenu(false);
      }
      document.querySelector('nav').addEventListener('click', event => {
        const link = event.target.closest('a');
        if (!link) return;
        event.preventDefault();
        location.hash = link.getAttribute('href');
      });
      addEventListener('hashchange', renderPage);
      renderPage();
      tab.addEventListener('click', () => {
        tab.setAttribute('aria-selected', 'true');
        panel.hidden = false;
      });
      trigger.addEventListener('click', () => showMenu(trigger.getAttribute('aria-expanded') !== 'true'));
      document.querySelector('#other-menu').addEventListener('click', () => document.body.dataset.wrongMenu = 'true');
      window.odCommentPresentation = {
        async reveal({ anchorId, signal }) {
          if (anchorId !== 'dates:description') return;
          if (location.hash !== '#/settings') await new Promise(resolve => {
            addEventListener('hashchange', resolve, { once: true });
            location.hash = '#/settings';
          });
          if (signal.aborted) return;
          tab.setAttribute('aria-selected', 'true');
          panel.hidden = false;
          await waitForMenu();
        },
        dismiss({ containerId }) {
          if (containerId === 'dates') showMenu(false);
        },
      };
      document.body.dataset.ready = 'true';
    `;
    const member = { id: 'member', displayName: 'Review Member', isGuest: false };
    const guest = { id: 'guest', displayName: 'Review Guest', isGuest: true };
    let actor: typeof member | null = member;
    const comments: Array<Record<string, unknown>> = [];
    const writes: string[] = [];
    await page.route(origin + '/**', async route => {
      const request = route.request();
      if (request.url() === review) {
        if (request.method() === 'GET') {
          return route.fulfill({ json: { comments, actor, guestAvailable: true, accountLoginAvailable: true } });
        }
        const body = request.postDataJSON();
        if (body.action === 'logout') {
          actor = null;
          return route.fulfill({ json: { ok: true } });
        }
        if (body.action === 'guest') {
          expect(body.nickname).toBe(guest.displayName);
          actor = guest;
          return route.fulfill({ json: { ok: true } });
        }
        expect(body.action).toBe('create');
        if (!actor) return route.fulfill({ status: 401 });
        writes.push(actor.id);
        // The review API stores blank points with zero size and no DOM selector.
        const point = body.elementId.startsWith('pin-');
        if (point) Object.assign(body.position, { width: 0, height: 0 });
        const id = actor.id + (point ? '-point' : body.note === 'Fresh image comment' ? '-image'
          : body.note === 'Heading' ? '-heading' : '-comment');
        comments.push({ ...body, id, memberId: actor.id, displayName: actor.displayName, status: 'open', createdAt: Date.now() });
        return route.fulfill({ json: { id, seq: comments.length } });
      }
      const path = new URL(request.url()).pathname;
      if (path === '/share/' + token) {
        return route.fulfill({ contentType: 'text/html', body: shell,
          headers: overview ? { 'content-security-policy': OVERVIEW_SHARE_PAGE_CSP } : {} });
      }
      const cors = { 'access-control-allow-origin': '*' };
      if (path === assetPath + '/styles.css') return route.fulfill({ contentType: 'text/css', body: css, headers: cors });
      if (path === assetPath + '/framework.js') return route.fulfill({ contentType: 'text/javascript', body: frameworkSources.join(';\n'), headers: cors });
      if (path === assetPath + '/controls.js') return route.fulfill({ contentType: 'text/javascript', body: module, headers: cors });
      if (path === assetPath + '/index.html') {
        return route.fulfill({ contentType: 'text/html', body: asset,
          headers: overview ? { 'content-security-policy': overviewShareArtifactPolicy(true) } : {} });
      }
      return route.fulfill({ status: 404 });
    });
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto(share);
    const open = page.getByRole('button', { name: '打开评论' });
    await open.click();
    const surface = page.frameLocator('iframe[title="分享预览"]');
    const artifact = surface.frameLocator('iframe#preview');
    const popover = surface.locator('#comment-popover');
    const cardFor = (id: string) => surface.locator('[data-comment-card][data-comment-id="' + id + '"]');
    await expect(surface.locator('iframe#preview')).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(surface.locator('iframe#preview')).toHaveAttribute('srcdoc', /__odScheduleCommentTargets/);
    await expect(artifact.locator('body')).toHaveAttribute('data-ready', 'true');

    comments.push({
      id: 'marked-dates', filePath: 'index.html', elementId: 'marker:dates:description',
      selector: '[data-comment-anchor="dates:description"]', note: 'Marked dates discussion', status: 'open',
      createdAt: Date.now(), taskPinNumber: 9,
      authorAvatarUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
      position: { x: 17, y: 26, width: 120, height: 18, anchorId: 'dates:description', containerId: 'dates', homePoint: { x: 17, y: 26 } },
    });
    const view = { hash: '', tabs: [] };
    const fingerprint = { tag: 'dialog', text: 'Image details', selector: 'body > dialog:nth-of-type(1)', key: { attribute: 'id', value: 'image-dialog' } };
    comments.push({
      id: 'legacy-image', authoredByViewer: !overview, filePath: 'index.html', elementId: 'image', selector: '#image-dialog',
      note: 'Legacy image', status: 'open', createdAt: Date.now(),
      position: { x: 20, y: 30, width: 90, height: 30, homePoint: { x: 20, y: 30, view },
        reference: { fingerprint, view, ancestorChain: [], viewportOffset: { x: 0.5, y: 0.5 } } },
    });
    comments.push({
      id: 'legacy-child', authoredByViewer: !overview, filePath: 'index.html', elementId: 'dom:img',
      selector: fingerprint.selector + ' > img:nth-of-type(1)', note: 'Legacy child image', status: 'open', createdAt: Date.now(),
      position: { x: 20, y: 30, width: 60, height: 40, homePoint: { x: 20, y: 30, view },
        reference: { view, ancestorChain: [{ identity: fingerprint, anchorOffset: { x: 0.5, y: 0.5 } }],
          viewportOffset: { x: 0.5, y: 0.5 } } },
    });
    await page.reload();
    await open.click();
    // A previous discussion left an unrelated modal that cannot safely be dismissed.
    await artifact.locator('body[data-ready="true"]').evaluate(body => {
      const dialog = body.ownerDocument.createElement('dialog');
      dialog.innerHTML = '<input value="unsaved">';
      body.append(dialog);
      dialog.showModal();
    });
    // The first painted frame must already be at the restored target, even
    // when the bridge has to switch previews to preserve an open form.
    const [firstPosition] = await Promise.all([
      popover.evaluate(async node => {
        do {
          await new Promise(requestAnimationFrame);
        } while (!node.getClientRects().length);
        const { x, y } = node.getBoundingClientRect();
        return [x, y];
      }),
      cardFor('marked-dates').click(),
    ]);
    await expect(popover).toContainText('Marked dates discussion');
    await expect(artifact.getByRole('heading', { name: 'Review settings' })).toBeVisible();
    await expect(artifact.getByRole('tab', { name: 'Date filters' })).toHaveAttribute('aria-selected', 'true');
    await expect(artifact.getByText('Date range information')).toBeVisible();
    const pin = surface.locator('button[data-comment-id="marked-dates"]');
    await expect(pin.locator('img')).toBeVisible();
    expect(await popover.evaluate(node => {
      const { x, y } = node.getBoundingClientRect();
      return [x, y];
    })).toEqual(firstPosition);
    await expect(pin).not.toHaveText(/^#\d+$/);
    await expect(artifact.locator('body')).not.toHaveAttribute('data-selected');
    await page.getByRole('button', { name: '关闭评论', exact: true }).first().click();
    const original = surface.frameLocator('iframe#original-preview');
    await expect(original.locator('dialog[open] input')).toHaveValue('unsaved');
    await expect(artifact.getByText('Date range information')).toBeVisible();
    await artifact.getByRole('link', { name: 'Go home' }).click();
    await artifact.getByRole('button', { name: 'View image' }).click();
    await expect(artifact.locator('#image-dialog')).toBeVisible();
    await artifact.locator('#image-dialog').evaluate(dialog => (dialog as HTMLDialogElement).close());
    await expect(original.locator('dialog[open] input')).toHaveValue('unsaved');
    await page.reload();
    await open.click();
    await expect(cardFor('legacy-image')).toBeVisible();
    await artifact.getByRole('button', { name: 'View image' }).click();
    const image = artifact.locator('#image-dialog img');
    await expect(image).toBeVisible();
    await image.click({ modifiers: ['Alt'] });
    await popover.getByRole('textbox').fill('Fresh image comment');
    const savedImage = page.waitForResponse(response => response.url() === review && response.request().method() === 'POST');
    await popover.getByRole('button', { name: '评论', exact: true }).click();
    expect((await savedImage).ok()).toBe(true);
    expect(comments.find(comment => comment.id === 'legacy-image')?.position).toMatchObject({ reference: { fingerprint, view } });
    expect(comments.find(comment => comment.id === 'legacy-image')?.position).not.toHaveProperty('artifactAnchor');
    expect(comments.find(comment => comment.id === 'legacy-child')?.position).not.toHaveProperty('artifactAnchor');
    await page.reload();
    await open.click();
    await cardFor('member-image').click();
    await expect(image).toBeVisible();
    await expect(popover).toContainText('Fresh image comment');

    // Both categories reuse the same row key, DOM button and dialog contents.
    await artifact.locator('#image-dialog').evaluate(dialog => (dialog as HTMLDialogElement).close());
    await artifact.locator('#inventory aside div').last().click({ modifiers: ['Shift'] });
    await expect(artifact.locator('#inventory .code')).toHaveText('R1');
    await artifact.locator('#inventory li').last().click({ modifiers: ['Shift'] });
    await expect(artifact.locator('#inventory .code')).toHaveText('R2');
    await artifact.getByRole('button', { name: 'Inspect' }).click();
    await artifact.locator('#detail-dialog p').click({ modifiers: ['Alt'] });
    await popover.getByRole('textbox').fill('Row details');
    await popover.getByRole('button', { name: '评论', exact: true }).click();
    await expect(cardFor('member-comment')).toBeVisible();
    expect(comments.at(-1)?.position).toMatchObject({ artifactAnchor: { display: { steps: [
      { kind: 'view', action: 'click', trigger: { text: 'Go home' }, view: { hash: '', landmark: 'Go home' } },
      { kind: 'dialog', table: { row: { category: { key: 'b' }, page: 2, key: { value: 'R2' } } } },
    ] } } });
    await page.reload();
    await open.click();
    await cardFor('member-comment').click();
    await expect(artifact.locator('#detail-dialog[open]')).toHaveAttribute('data-source', 'b2');
    await expect(surface.locator('button[data-comment-id="member-comment"]')).toBeVisible();

    await test.step('return to a blank point after locating a comment on another page', async () => {
      await page.reload();
      await open.click();
      await expect(artifact.locator('body')).toHaveAttribute('data-ready', 'true');
      await artifact.getByRole('link', { name: 'Go to settings' }).click();
      await expect(artifact.getByText('Review settings')).toBeVisible();
      await artifact.getByRole('link', { name: 'Go home' }).click();
      await expect(artifact.getByText('Review home')).toBeVisible();
      const pageHeight = () => artifact.locator('html').evaluate(el => Math.max(innerHeight, el.getBoundingClientRect().height));
      const captureHeight = await pageHeight();
      await artifact.locator('html').click({ position: { x: 3, y: 380 }, modifiers: ['Alt'] });
      await popover.getByRole('textbox').fill('5');
      await popover.getByRole('button', { name: '评论', exact: true }).click();
      await expect(cardFor('member-point')).toBeVisible();
      expect(comments.at(-1)?.position).toMatchObject({ replay: { kind: 'point', steps: [expect.anything(), expect.anything()] } });
      await popover.getByRole('button', { name: '关闭' }).click();
      await artifact.getByRole('heading', { name: 'Review home' }).click({ modifiers: ['Alt'] });
      await popover.getByRole('textbox').fill('Heading');
      await popover.getByRole('button', { name: '评论', exact: true }).click();
      await expect(cardFor('member-heading')).toBeVisible();
      await page.reload();
      await open.click();
      const point = surface.locator('button[data-comment-id="member-point"]');
      async function locatePoint() {
        await cardFor('member-point').click();
        await expect(artifact.getByText('Review home')).toBeVisible();
        await expect(popover.getByText('5', { exact: true })).toBeVisible();
        await expect(point).toBeVisible();
        await expect(point).toHaveAttribute('data-comment-location', 'exact');
        await expect(surface.getByText('评论无法确认位置')).toBeHidden();
      }
      await locatePoint();
      const home = await artifact.locator('body').elementHandle();
      const headingPin = surface.locator('button[data-comment-id="member-heading"]');
      await expect(headingPin).toHaveAttribute('data-comment-location', 'exact');
      await cardFor('member-comment').click();
      await expect(artifact.locator('#detail-dialog[open]')).toHaveAttribute('data-source', 'b2');
      const frameCount = await surface.locator('iframe').count();
      await locatePoint();
      expect(await artifact.locator('body').evaluate((body, previous) => body === previous, home)).toBe(true);
      expect(await surface.locator('iframe').count()).toBe(frameCount);
      await expect(headingPin).toHaveAttribute('data-comment-location', 'exact');
      await cardFor('marked-dates').click();
      await expect(artifact.getByText('Date range information')).toBeVisible();
      await locatePoint();
      await page.setViewportSize({ width: page.viewportSize()!.width - 160, height: page.viewportSize()!.height });
      await page.reload();
      await open.click();
      await expect(artifact.locator('body')).toHaveAttribute('data-ready', 'true');
      const viewport = () => surface.locator('iframe#preview').evaluate(frame => {
        const rect = frame.getBoundingClientRect();
        return [frame.clientWidth, frame.clientHeight, rect.width, rect.height];
      });
      const currentSize = await viewport();
      await locatePoint();
      expect(await viewport()).toEqual(currentSize);
      const rect = (await surface.locator('iframe#preview').boundingBox())!;
      const pin = (await point.boundingBox())!;
      const expectedY = rect.y + 380 * (await pageHeight()) / captureHeight;
      expect(Math.abs(pin.y + pin.height / 2 - expectedY)).toBeLessThan(2);
      await cardFor('member-heading').click();
      await expect(popover).toContainText('Heading');
      await expect(surface.locator('button[data-comment-id="member-heading"]')).toHaveAttribute('data-comment-location', 'exact');
      expect(await viewport()).toEqual(currentSize);
      await locatePoint();
      expect(await viewport()).toEqual(currentSize);
      await cardFor('member-comment').click();
      await expect(artifact.locator('#detail-dialog[open]')).toHaveAttribute('data-source', 'b2');
      expect(await viewport()).toEqual(currentSize);
    });
  });

  test(title + ' links comments and pins, saves replies, and stacks the narrow dock', async ({ page }) => {
    await page.addInitScript((windows) => {
      Object.defineProperty(navigator, 'platform', { value: windows ? 'Win32' : 'MacIntel' });
      Object.defineProperty(navigator, 'userAgentData', { value: windows ? { platform: 'Windows' } : undefined });
      if (navigator.clipboard) {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          value: async (text: string) => { document.documentElement.dataset.copiedUrl = text; },
        });
      }
    }, overview);
    const [shellTemplate, loginCss, primaryCss, sidebarCss, tooltipCss, toastCss] = await Promise.all([
      shareTemplate(),
      readFile(new URL('../../packages/components/src/login-card.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/primary-button.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/preview-page-sidebar.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/tooltip.css', import.meta.url), 'utf8'),
      readFile(new URL('../../packages/components/src/operation-toast.css', import.meta.url), 'utf8'),
    ]);
    const shareToken = 'testsharecomment0001';
    const share = 'http://localhost/share/' + shareToken;
    const review = share + '/review' + (overview ? '?reference=reference' : '');
    const scriptJson = (value: unknown) => JSON.stringify(value).replaceAll('<', '\\u003c');
    const member = { id: 'reviewer', displayName: 'Alice', isGuest: false };
    let guest = { id: 'guest', displayName: '体验访客', isGuest: true };
    let lastGuestName: string | null = null;
    const renamedGuest = '修改后的游客';
    let actor: typeof member | null = overview ? { id: 'previous-reviewer', displayName: 'Previous account', isGuest: false } : null;
    let autoDesktopAvailable = true;
    let signedOut = false;
    let reviewReadOnly = false;
    let manualDesktopRequested = false;
    let releaseArtifact = () => {};
    const artifactReady = new Promise<void>(resolve => { releaseArtifact = resolve; });
    const longNote = 'Existing thread\n第二行\n' + '温湿度传感器说明 <文本> '.repeat(90);
    const comments = [{
      id: 'thread', filePath: 'index.html', selector: '[data-comment-anchor="detail-target"]', elementId: 'marker:detail-target',
      position: { x: 70, y: 720, width: 100, height: 45, mx: 12, my: 12, pageId: 'detail', anchorId: 'detail-target' },
      note: longNote, createdAt: Date.now(), memberId: 'reviewer', displayName: 'Alice',
      status: 'open', authoredByViewer: true, canChangeStatus: true, parentId: undefined as string | undefined,
    }];
    if (!overview) {
      comments.push({
        ...comments[0]!, id: 'second-thread', filePath: 'detail.html', note: 'Other page comment',
        createdAt: comments[0]!.createdAt + 1, memberId: 'another-reviewer', authoredByViewer: false,
      });
    }
    const html = shellTemplate
      .replace('/* PREVIEW_NAV_CSS */', () => sidebarCss + '\n' + previewNavigation.styles)
      .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
      .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
      .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
      .replace('/*PREVIEW_LOGIN_STYLES*/', () => loginCss + '\n' + primaryCss)
      .replace('/*PREVIEW_TOOLTIP_STYLES*/', () => tooltipCss)
      .replace('/*PREVIEW_TOAST_STYLES*/', () => toastCss)
      .replace('/*LIVE_REVIEW*/false', 'true')
      .replace("/*DESKTOP_REVIEW_BRIDGE*/''", () => scriptJson(SHARE_REVIEW_LOOPBACK))
      .replace('/*SHARED_COMMENTS*/null', () => scriptJson(makeShareCommentDocument()))
      .replace('/*HTML_FILES_DATA*/[]', () => scriptJson([{
        name: 'index.html', filePath: 'index.html', url: '/asset', referenceId: 'reference', interactive: overview,
      }, ...(overview ? [{
        name: 'Read-only notes', filePath: 'notes.txt', url: '/notes', referenceId: 'notes', interactive: false,
      }] : [{
        name: 'detail.html', filePath: 'detail.html', url: '/detail',
      }])]))
      .replace('/*OVERVIEW_DATA*/null', () => scriptJson(overview ? {
        title: 'Fixture', directory: ['reference', 'notes'].map(id => ({ kind: 'reference', id, parentId: null })),
      } : null));
    const target = `<div style="height:1600px">
      <button id="target" data-comment-anchor="detail-target" style="position:absolute;top:720px;left:70px;width:100px;height:45px"
        onpointerdown="this.dataset.pressed = Number(this.dataset.pressed || 0) + 1"
        onclick="this.dataset.activated = Number(this.dataset.activated || 0) + 1"><span>Target</span></button>
    </div>`;
    const asset = `
      <style>@media (max-width: 780px) { #target { transform:translateX(-200%); } }</style>
      <nav><button type="button" data-od-page-link="home" onclick="odShowPage('home')">Go home</button></nav>
      <main data-od-page-id="home" data-od-page-active>Home</main>
      <main data-od-page-id="detail" hidden>${target}</main>
      <script>
        window.odShowPage = async id => {
          await new Promise(requestAnimationFrame);
          document.querySelectorAll('[data-od-page-id]').forEach(screen => {
            const active = screen.dataset.odPageId === id;
            screen.hidden = !active;
            screen.toggleAttribute('data-od-page-active', active);
          });
          document.dispatchEvent(new Event('od:preview-page-change'));
          return true;
        };
        window.odCommentPresentation = {
          reveal({anchorId, signal}) {
            if (anchorId === 'detail-target' && !signal.aborted) return window.odShowPage('detail');
          }
        };
      </script>`;
    await page.route(SHARE_REVIEW_LOOPBACK, async route => {
      if (!overview && !manualDesktopRequested) return route.abort('connectionrefused');
      const cors = {
        'access-control-allow-origin': 'http://localhost',
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type',
      };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      expect(route.request().postDataJSON()).toEqual(overview
        ? { token: shareToken, challenge: 'fixture-challenge', page: 1, reference: 'reference' }
        : { token: shareToken, challenge: 'manual-challenge', page: 1 });
      await route.fulfill({ headers: cors, json: { ticket: overview ? 'automatic-ticket' : 'manual-ticket' } });
    });
    await page.route('http://localhost/**', async route => {
      const request = route.request();
      if (request.url() === review) {
        if (request.method() === 'POST') {
          const operation = request.postDataJSON();
          if (operation.action === 'create') {
            expect(operation).toMatchObject({
              filePath: 'index.html', position: { pageId: 'detail', contentPoint: {
                x: expect.any(Number), y: expect.any(Number), viewportWidth: expect.any(Number), viewportHeight: expect.any(Number),
              } }, note: 'New detail comment',
            });
            const { filePath, selector, elementId, position, note } = operation;
            comments.push({ ...comments[0]!, id: 'new', filePath, selector, elementId, position, note });
            await route.fulfill({ json: { id: 'new', seq: 3 } });
          } else if (operation.action === 'guest') {
            expect(operation).toMatchObject({ nickname: lastGuestName ? renamedGuest : '体验访客' });
            lastGuestName = operation.nickname;
            guest = { ...guest, displayName: operation.nickname };
            actor = guest;
            autoDesktopAvailable = false;
            await route.fulfill({ json: { ok: true } });
          } else if (operation.action === 'login') {
            expect(operation).toMatchObject({ username: 'alice', password: 'fixture-password' });
            await route.fulfill({ status: 401, json: { error: 'INVALID_CREDENTIALS' } });
          } else if (operation.action === 'logout') {
            expect(actor).toBe(member);
            actor = null;
            signedOut = true;
            autoDesktopAvailable = false;
            await route.fulfill({ json: { ok: true } });
          } else if (operation.action === 'desktopStart') {
            manualDesktopRequested = operation.automatic === false;
            await route.fulfill({ json: { challenge: manualDesktopRequested ? 'manual-challenge' : 'fixture-challenge' } });
          } else if (operation.action === 'desktopFinish') {
            expect(operation.ticket).toBe(operation.automatic ? 'automatic-ticket' : overview ? 'fixture-ticket' : 'manual-ticket');
            if (!operation.automatic) autoDesktopAvailable = false;
            actor = member;
            await route.fulfill({ json: { ok: true } });
          } else if (operation.action === 'resolve') {
            expect(actor).toBe(member);
            expect(operation.id).toBe('thread');
            comments[0]!.status = 'resolved';
            await route.fulfill({ json: { seq: 4 } });
          } else {
            expect(operation).toMatchObject({ action: 'reply', id: 'thread', note: 'A shared reply' });
            expect(actor).not.toBeNull();
            comments.push({ ...comments[0]!, id: 'reply', parentId: 'thread', displayName: actor!.displayName, note: operation.note });
            await route.fulfill({ json: { id: 'reply', seq: 2 } });
          }
        } else {
          if (signedOut && request.headers()['x-hdw-share-open'] === '1') {
            signedOut = false;
            autoDesktopAvailable = true;
          }
          await route.fulfill({ json: {
            comments: comments.map(comment => ({ ...comment, canChangeStatus: actor === member && !comment.parentId })),
            actor, guestDisplayName: lastGuestName, reviewReadOnly, guestAvailable: !reviewReadOnly, accountLoginAvailable: !reviewReadOnly,
            desktopLoginAvailable: !reviewReadOnly, autoDesktopLoginAvailable: autoDesktopAvailable && !reviewReadOnly,
          } });
        }
        return;
      }
      const shell = request.url().startsWith(share);
      if (overview && request.url() === 'http://localhost/asset') await artifactReady;
      await route.fulfill({
        contentType: 'text/html',
        headers: overview ? { 'content-security-policy': shell ? OVERVIEW_SHARE_PAGE_CSP : overviewShareArtifactPolicy(true) } : {},
        body: shell ? html : asset,
      });
    });
    await page.setViewportSize({ width: 1024, height: 740 });
    if (overview) {
      const now = Date.now();
      await page.clock.install({ time: now });
      await page.clock.pauseAt(now + 60_000);
    }
    try {
      await page.goto(share, { waitUntil: 'domcontentloaded' });
      if (overview) await expect(page.getByRole('button', { name: member.displayName, exact: true })).toBeVisible();
    } finally {
      releaseArtifact();
      if (overview) await page.clock.resume();
    }
    const surface = page.frameLocator('iframe[title="分享预览"]');
    const panel = surface.locator('[data-comment-panel]');
    const popover = surface.locator('#comment-popover');
    const card = panel.locator('[data-comment-card][data-comment-id="thread"]');
    const identity = page.getByRole('dialog');
    const actions = page.locator('.preview-header-actions');
    const openComments = actions.getByRole('button', { name: '打开评论' });
    const readAppearance = (element: typeof openComments, pseudo?: string) => element.evaluate((node, pseudo) => {
      const css = getComputedStyle(node, pseudo);
      return [css.backgroundColor, css.color, css.border, css.borderRadius, css.backdropFilter, css.boxShadow, css.padding];
    }, pseudo);
    const assertTip = async (button: typeof openComments, label: string) => {
      await button.hover();
      await expect.poll(() => button.evaluate(node => getComputedStyle(node, '::after').content)).toBe(JSON.stringify(label));
      const appearance = await readAppearance(button, '::after');
      expect(appearance).toEqual([
        'rgba(250, 250, 250, 0.85)', 'rgba(32, 32, 32, 0.92)', '1px solid rgba(73, 73, 73, 0.18)', '4px',
        'blur(40px) saturate(1.6)', 'rgba(28, 27, 26, 0.05) 0px 1px 2px 0px, rgba(28, 27, 26, 0.04) 0px 1px 3px 0px',
        '5px 8px',
      ]);
    };
    expect(await actions.locator(':scope > *').evaluateAll(elements => elements.map(element =>
      element.getAttribute('aria-label') ?? element.getAttribute('role') ?? element.id,
    ))).toEqual(['打开评论', '分享', 'separator', '全屏', 'separator', 'previewAccountArea']);
    await expect(actions.getByRole('separator')).toHaveCount(2);
    await assertTip(openComments, '打开评论');
    const shareAction = actions.getByRole('button', { name: '分享', exact: true });
    await assertTip(shareAction, '分享');
    await shareAction.click();
    const copyStatus = page.locator('#previewCopyStatus');
    await expect(copyStatus).toHaveText('已复制分享链接');
    await expect(copyStatus).toHaveCSS('border-radius', '20px');
    await expect(copyStatus).toHaveCSS('background-color', 'color(srgb 0.884706 0.950039 0.902824)');
    await expect(copyStatus.locator('.od-toast-icon svg:visible')).toHaveCount(1);
    const toast = (await copyStatus.boundingBox())!;
    expect(toast.x + toast.width / 2).toBeCloseTo(1024 / 2, 0);
    expect(toast.y).toBe(64);
    await expect(page.locator('html')).toHaveAttribute('data-copied-url', page.url());
    await assertTip(openComments, '打开评论');
    const fullscreen = actions.getByRole('button', { name: '全屏', exact: true });
    await assertTip(fullscreen, '全屏');
    await fullscreen.click();
    const exitFullscreen = actions.getByRole('button', { name: '退出全屏', exact: true });
    await assertTip(exitFullscreen, '退出全屏');
    await exitFullscreen.click();
    if (overview) {
      await expect(page.getByRole('button', { name: '收起菜单', exact: true })).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: '展开菜单', exact: true })).toBeVisible();
    }
    await openComments.click();
    const closeComments = actions.getByRole('button', { name: '关闭评论' });
    await expect(closeComments).toHaveAttribute('aria-expanded', 'true');
    await assertTip(closeComments, '关闭评论');
    await expect(panel.locator('[data-comment-list]')).toHaveCSS('scrollbar-width', 'thin');
    await expect(panel.locator('.panel-head')).toHaveCSS('cursor', 'auto');
    const copy = card.locator('.comment-card-copy');
    await expect.poll(() => copy.evaluate(node =>
      node.clientHeight / parseFloat(getComputedStyle(node).lineHeight),
    )).toBeCloseTo(2, 1);
    await copy.hover();
    const fullNote = surface.getByRole('tooltip');
    await expect(fullNote).toHaveText(longNote);
    expect(await readAppearance(fullNote)).toEqual(await readAppearance(closeComments, '::after'));
    await expect(fullNote).toBeInViewport({ ratio: 1 });
    await panel.getByRole('searchbox').hover();
    await expect(fullNote).toHaveCount(0);
    const count = panel.locator('#visible-comment-count');
    const countRightGap = () => count.evaluate(node => {
      const row = node.parentElement!;
      return row.getBoundingClientRect().right - node.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
    });
    await expect(count).toHaveText(/\d+ 条评论/);
    await expect.poll(countRightGap).toBeCloseTo(0, 0);
    await expect(panel.getByRole('separator')).toHaveCount(0);
    await expect(panel.getByText('点击预览中的位置添加批注', { exact: true })).toHaveCount(0);
    await expect(identity).toBeHidden();
    if (!overview) {
      await card.hover();
      await card.getByRole('button', { name: '解决' }).click();
      await expect(page.getByRole('dialog', { name: 'HiDesign 登录' })).toBeVisible();
      await expect(identity.getByRole('textbox', { name: '用户名', exact: true })).toBeFocused();
      const closeLogin = identity.getByRole('button', { name: '关闭登录弹窗' });
      await expect(closeLogin).toHaveCSS('width', '36px');
      await expect(closeLogin).toHaveCSS('height', '36px');
      await expect(closeLogin.locator('svg')).toHaveCSS('width', '18px');
      await closeLogin.click();
      await expect(identity).toBeHidden();
    } else {
      await expect(actions.getByRole('button', { name: 'Alice', exact: true })).toBeVisible();
    }
    const search = panel.getByRole('searchbox');
    await search.fill('index.html');
    await expect(card).toBeVisible();
    const timestamp = card.locator('.comment-card-time');
    await expect(timestamp.locator('time')).toHaveText(/\d/);
    await expect(timestamp).not.toContainText(/#\d+|·/);
    await search.fill('#1');
    await expect(card).toBeVisible();
    await search.fill('#999');
    await expect(card).toBeHidden();
    await search.clear();
    const sortAndFilter = panel.getByRole('button', { name: '排序与筛选' });
    await sortAndFilter.click();
    await expect(panel.getByRole('menuitemradio', { name: '按时间倒序排列' })).toBeChecked();
    await expect(panel.getByRole('menuitemradio', { name: '按时间正序排列' })).toBeEnabled();
    const currentPage = panel.getByRole('menuitemcheckbox', { name: '显示当前页面的' });
    await expect(currentPage).toBeChecked();
    if (overview) await expect(currentPage).toBeDisabled();
    else await expect(currentPage).toBeEnabled();
    const related = panel.getByRole('menuitemcheckbox', { name: '仅显示与我有关的' });
    if (overview) await expect(related).toBeEnabled();
    else await expect(related).toBeDisabled();
    await panel.getByRole('menuitemcheckbox', { name: '仅显示已解决的评论' }).click();
    await expect(card).toBeHidden();
    await sortAndFilter.click();
    await panel.getByRole('menuitemcheckbox', { name: '仅显示已解决的评论' }).click();
    if (!overview) {
      const otherPage = panel.getByText('Other page comment');
      await expect(otherPage).toBeHidden();
      await sortAndFilter.click();
      await currentPage.click();
      await expect(panel.getByText('多页面 · 2 条未解决')).toBeVisible();
      await expect(otherPage).toBeVisible();
      await sortAndFilter.click();
      await currentPage.click();
      await expect(otherPage).toBeHidden();
    }
    if (overview) await expect(page.getByRole('button', { name: '展开菜单', exact: true })).toBeVisible();
    await card.click();
    const artifact = surface.frameLocator('iframe#preview');
    await expect(surface.locator('iframe#preview')).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(artifact.locator('[data-od-page-id="detail"]')).toHaveAttribute('data-od-page-active', '');
    await expect(artifact.getByRole('button', { name: 'Target' })).toBeInViewport();
    await expect(popover).toBeVisible();
    await expect(card).toHaveAttribute('aria-current', 'true');

    const reply = popover.getByRole('textbox', { name: '回复' });
    await reply.fill('A shared reply');
    const saved = page.waitForResponse(response => response.url() === review
      && response.request().method() === 'POST' && response.request().postDataJSON().action === 'reply');
    await popover.getByRole('button', { name: '回复' }).click();
    if (!overview) {
      await expect(page.getByRole('dialog', { name: 'HiDesign 登录' })).toBeVisible();
      await identity.getByRole('button', { name: '通过游客登录', exact: true }).click();
      await expect(page.getByRole('dialog', { name: '游客登录' })).toBeVisible();
      const nickname = identity.getByRole('textbox', { name: '游客用户名' });
      await expect(nickname).toBeFocused();
      await nickname.press('Enter');
      await expect(identity.getByText('请输入用户名', { exact: true })).toBeVisible();
      await nickname.fill('体验访客');
      await nickname.press('Enter');
    }
    expect((await saved).ok()).toBe(true);
    await expect(popover.getByText('A shared reply')).toBeVisible();
    await expect(surface.locator('#comment-save-toast')).toHaveText('评论已保存');
    await expect(panel.getByText('评论已保存', { exact: true })).toHaveCount(0);

    await popover.getByRole('button', { name: '关闭' }).click();
    await surface.locator('button.comment-saved-pin[data-comment-id="thread"]').click();
    await expect(popover).toBeVisible();
    await expect(card).toHaveAttribute('aria-current', 'true');
    await expect(surface.getByRole('button', { name: /发送到/ })).toHaveCount(0);
    await popover.getByRole('button', { name: '关闭' }).click();
    const targetButton = artifact.getByRole('button', { name: 'Target' });
    const targetLabel = targetButton.getByText('Target');
    const modifier = overview ? 'Alt' : '⌥ Option';
    const hint = artifact.getByText(`按住 ${modifier} 可评论`, { exact: true });
    await targetLabel.hover();
    await expect(targetLabel).toHaveCSS('cursor', 'pointer');
    await expect(hint).toBeVisible();
    await page.keyboard.down('Alt');
    await expect(targetLabel).toHaveCSS('cursor', 'crosshair');
    await expect(hint).toBeHidden();
    await page.keyboard.up('Alt');
    await expect(targetLabel).toHaveCSS('cursor', 'pointer');
    await expect(hint).toBeVisible();
    await targetLabel.click();
    await expect(targetButton).toHaveAttribute('data-activated', '1');
    await expect(popover).toBeHidden();
    await targetLabel.click({ modifiers: ['Alt'] });
    await expect(targetButton).toHaveAttribute('data-pressed', '1');
    await expect(targetButton).toHaveAttribute('data-activated', '1');
    await popover.getByRole('textbox').fill('New detail comment');
    // Capture the handoff itself. Waiting for the saved pin would miss a
    // transient jump while the preview is still projecting the new comment.
    const handoff = popover.evaluate(node => new Promise<number[][]>(resolve => {
      const position = () => {
        const { x, y } = node.getBoundingClientRect();
        return [x, y];
      };
      const draft = position();
      const observer = new MutationObserver(() => {
        if (!node.hasAttribute('data-comment-thread')) return;
        observer.disconnect();
        resolve([draft, position()]);
      });
      observer.observe(node, { attributes: true, attributeFilter: ['data-comment-thread'] });
    }));
    const created = page.waitForResponse(response => response.url() === review
      && response.request().method() === 'POST');
    await popover.getByRole('button', { name: '评论', exact: true }).click();
    expect((await created).ok()).toBe(true);
    const savedComment = panel.locator('[data-comment-card][data-comment-id="new"]');
    await expect(savedComment).toBeVisible();
    await savedComment.locator('.comment-card-copy').hover();
    await expect(fullNote).toHaveCount(0);
    const [draftPosition, savedPosition] = await handoff;
    expect(savedPosition).toEqual(draftPosition);
    await artifact.getByRole('button', { name: 'Go home' }).click();
    await expect(surface.locator('.comment-saved-pin[data-comment-id="new"]')).toHaveCount(0);
    // With enough room for the tree, keep the responsive target in view as well.
    if (overview) {
      await page.setViewportSize({ width: 1280, height: 740 });
      await page.getByRole('button', { name: '展开菜单', exact: true }).click();
      await expect(page.getByRole('button', { name: '收起菜单', exact: true })).toBeVisible();
    }
    await savedComment.click();
    await expect(popover.getByText('New detail comment')).toBeVisible();
    await expect(targetButton).toBeInViewport();

    await page.setViewportSize({ width: 500, height: 740 });
    await expect(panel).toHaveCSS('position', 'relative');
    await expect.poll(countRightGap).toBeCloseTo(0, 0);
    await expect.poll(async () => {
      const stageBox = await surface.locator('#stage').boundingBox();
      const panelBox = await panel.boundingBox();
      return Boolean(stageBox && panelBox && panelBox.y >= stageBox.y + stageBox.height - 1);
    }).toBe(true);

    if (!overview) {
      const guestAccount = actions.getByRole('button', { name: guest.displayName, exact: true });
      const switchToAccount = actions.getByRole('menuitem', { name: '使用 Hi Design 登录' });
      await guestAccount.click();
      await expect(actions.getByRole('menu', { name: '登录选项' })).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await switchToAccount.press('Escape');
      await expect(guestAccount).toBeFocused();
      await expect(switchToAccount).toBeHidden();
      await guestAccount.click();
      await switchToAccount.click();
      await expect(page.getByRole('dialog', { name: 'HiDesign 登录' })).toBeVisible();
      await page.setViewportSize({ width: 500, height: 460 });
      const loginContent = identity.locator('.review-identity-scroll');
      await expect.poll(() => loginContent.evaluate(element => element.scrollHeight - element.clientHeight)).toBe(0);
      await page.setViewportSize({ width: 500, height: 365 });
      const guestOption = identity.getByRole('button', { name: '通过游客登录' });
      await expect(guestOption).toBeInViewport({ ratio: 1 });
      await guestOption.click();
      const nickname = identity.getByRole('textbox', { name: '游客用户名' });
      await expect(nickname).toHaveValue(guest.displayName);
      await nickname.fill(renamedGuest);
      await identity.getByRole('button', { name: '登录', exact: true }).click();
      await expect(identity).toBeHidden();
      const renamedAccount = actions.getByRole('button', { name: renamedGuest, exact: true });
      await expect(renamedAccount).toBeVisible();

      await page.setViewportSize({ width: 500, height: 740 });
      await renamedAccount.click();
      await switchToAccount.click();
      const desktopLogin = identity.getByRole('button', { name: '使用已登录的 HiDesign 客户端' });
      await expect(desktopLogin).toBeHidden();
      await identity.getByRole('textbox', { name: '用户名', exact: true }).fill('alice');
      const password = identity.getByLabel('密码', { exact: true });
      await password.fill('fixture-password');
      await identity.getByRole('button', { name: '显示密码' }).click();
      await expect(password).toHaveAttribute('type', 'text');
      await identity.getByRole('button', { name: '隐藏密码' }).click();
      await expect(password).toHaveAttribute('type', 'password');
      await identity.getByRole('button', { name: '登录', exact: true }).click();
      await expect(identity.getByText('请检查 HiDesign 账号和密码')).toBeVisible();
      const manualFinish = page.waitForResponse(response => response.url() === review
        && response.request().method() === 'POST' && response.request().postDataJSON().action === 'desktopFinish');
      const pageUrl = page.url();
      await desktopLogin.click();
      expect((await manualFinish).ok()).toBe(true);
      await expect(page.getByRole('dialog')).toBeHidden();
      await expect(page).toHaveURL(pageUrl);
    }
    const memberAccount = actions.getByRole('button', { name: member.displayName, exact: true });
    await memberAccount.click();
    await actions.getByRole('menuitem', { name: '退出登录' }).click();
    const signIn = actions.getByRole('button', { name: '登录', exact: true });
    await expect(signIn).toBeEnabled();
    if (!overview) lastGuestName = null;
    await page.reload();
    if (overview) {
      await expect(memberAccount).toBeVisible();
      await memberAccount.click();
      await actions.getByRole('menuitem', { name: '退出登录' }).click();
    }
    await openComments.click();
    await expect(signIn).toBeEnabled();
    if (overview) {
      await card.hover();
      await card.getByRole('button', { name: '解决' }).click();
      await expect(identity).toBeVisible();
      const marked = page.waitForResponse(response => response.url() === review
        && response.request().method() === 'POST' && response.request().postDataJSON().action === 'resolve');
      await page.goto(share + '?reference=reference#review_ticket=fixture-ticket');
      await expect(page).toHaveURL(share + '?reference=reference');
      expect((await marked).ok()).toBe(true);
      await expect(identity).toBeHidden();
      await page.getByRole('button', { name: '展开菜单', exact: true }).click();
      await page.getByRole('button', { name: 'Read-only notes', exact: true }).click();
      await expect(page).toHaveURL(share + '?reference=notes');
      await expect(panel).toBeVisible();
      await memberAccount.click();
      await expect(actions.getByRole('menuitem', { name: '退出登录' })).toBeVisible();
    } else {
      await signIn.click();
      await identity.getByRole('button', { name: '通过游客登录' }).click();
      await expect(identity.getByRole('textbox', { name: '游客用户名' })).toHaveValue(renamedGuest);
      await identity.getByRole('button', { name: '关闭登录弹窗' }).click();
      // A read-only review must override any remaining actor and per-comment grants.
      actor = member;
      reviewReadOnly = true;
      await page.reload();
      await expect(page.getByText('此分享链接仅供查看。请使用当前项目生成的分享链接参与评论。')).toBeVisible();
      await openComments.click();
      await expect(signIn).toBeHidden();
      await card.click();
      await expect(popover.getByText('Existing thread')).toHaveText(longNote);
      await expect(popover.getByRole('button', { name: '回复' })).toHaveCount(0);
      await expect(popover.getByRole('button', { name: /编辑|删除|解决/ })).toHaveCount(0);
      await expect(card.getByRole('button', { name: /删除|解决/ })).toHaveCount(0);
    }
  });
}
