import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkHtmlDelivery, requestsStandaloneHtml } from '../../src/artifacts/html-delivery.js';
import {
  classifyHtmlPreviewPath,
  HtmlPreviewStatusCache,
} from '../../src/artifacts/html-preview-status.js';
import {
  isOfflinePreviewableHtml,
  hasModuleScriptHtml,
  hasMultiViewHtml,
  checkOfflinePreviewableHtml,
} from '../../src/artifacts/offline-preview.js';

const temporaryRoots: string[] = [];

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'od-offline-preview-'));
  temporaryRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('direct HTML delivery', () => {
  it.each([
    '<script src="https://cdn.example.org/library.js"></script>',
    '<img srcset="local.jpg 1x, https://cdn.example.org/large.jpg 2x">',
    '<style>@import "https://example.org/theme.css";</style>',
    '<style>@font-face{src:url(https://example.org/font.woff2)}</style>',
    '<div style="background:url(http://localhost:3000/bg.png)"></div>',
  ])('only permits network resources in HTTP preview: %s', async html => {
    expect(isOfflinePreviewableHtml(html)).toBe(true);
    expect(await checkHtmlDelivery(['index.html'], async () => html))
      .toMatchObject({ valid: false, validation: 'html_requires_service' });
  });

  it('allows bundled local resources and data URLs offline', async () => {
    const html = '<script src="./app.js"></script><img src="data:image/png;base64,AAAA"><a href="details.html">More</a>';
    expect(await checkHtmlDelivery(['index.html'], async () => html)).toMatchObject({ valid: true });
  });

  it('keeps a served page previewable when the same file fails direct offline delivery', async () => {
    const html = '<script type="module" src="./app.js"></script>';
    expect(checkOfflinePreviewableHtml(html)).toEqual({ ok: true, moduleHtml: false, multiViewHtml: false });
    expect(await checkHtmlDelivery(['index.html'], async () => html))
      .toMatchObject({ valid: false, validation: 'html_requires_service' });
  });

  it('preserves an explicit HTML request through a navigation choice only', () => {
    const brief = '生成一个宿舍工作台，直接输出HTML成果物，不需要VUE工程。';
    expect(requestsStandaloneHtml(brief)).toBe(true);
    expect(requestsStandaloneHtml('[form answers — dorm-navigation]\n- 导航方式: 顶部悬浮导航 [value: top-floating]', brief)).toBe(true);
    expect(requestsStandaloneHtml('改成 Vue 工程', brief)).toBe(false);
    expect(requestsStandaloneHtml('不需要输出 HTML 成果物')).toBe(false);
    expect(requestsStandaloneHtml('检查一下为什么生成的 HTML 成果物无法打开')).toBe(false);
    expect(requestsStandaloneHtml('生成 HTML 页面，允许依赖本地服务')).toBe(false);
    expect(requestsStandaloneHtml('Deliver a standalone HTML file')).toBe(true);
    expect(requestsStandaloneHtml('Generate an HTML file')).toBe(true);
    expect(requestsStandaloneHtml('输出 HTML，不需要依赖本地服务')).toBe(true);
    expect(requestsStandaloneHtml('[form answers — preview-confirm]\n- 预览: 确认启动 [value: start-preview]', brief)).toBe(false);
  });

  it('distinguishes an offline conversion from routine HTML generation and preview', () => {
    expect(requestsStandaloneHtml('把工作台改造成可离线使用的 HTML，断网双击打开')).toBe(true);
    expect(requestsStandaloneHtml('转成离线 HTML')).toBe(true);
    expect(requestsStandaloneHtml('生成一个 HTML 页面，启动在线预览')).toBe(false);
    expect(requestsStandaloneHtml('生成 HTML 页面')).toBe(false);
    expect(requestsStandaloneHtml('修改 HTML 文件的背景色')).toBe(false);
    expect(requestsStandaloneHtml('生成 HTML 页面，不需要离线，在线预览即可')).toBe(false);
    expect(requestsStandaloneHtml('生成 HTML 页面，支持离线模式切换按钮的设计预览')).toBe(false);
    expect(requestsStandaloneHtml('请将工作台导出成可以双击打开的 HTML')).toBe(true);
    expect(requestsStandaloneHtml('先预览，不用转成离线 HTML')).toBe(false);
    expect(requestsStandaloneHtml('只做在线预览，不需要离线 HTML 成果物')).toBe(false);
  });

  it('checks touched business pages as well as the entry and skips internal files', async () => {
    const read = async (name: string) => name === 'index.html' ? '<main>Home</main>'
      : '<script type="module" src="list.ts"></script>';
    expect(await checkHtmlDelivery(['index.html', 'business/stay.html', 'src/app.html', '.od-process/tmp.html'], read))
      .toEqual({ valid: false, validation: 'html_requires_service', entryFile: 'business/stay.html' });
    expect(await checkHtmlDelivery(['index.html', 'src/app.html', '.od-resources/reference.html'], read))
      .toMatchObject({ valid: true, entryFile: 'index.html' });
    expect(await checkHtmlDelivery(['assets/cover.png'], read)).toBeNull();
    expect(await checkHtmlDelivery(['index.html'], async () => { throw new Error('missing'); }))
      .toMatchObject({ valid: false, validation: 'entry_unreadable' });
  });
});

describe('isOfflinePreviewableHtml', () => {
  it('allows classic scripts, relative assets, data and http(s) references', () => {
    expect(isOfflinePreviewableHtml(`<!doctype html>
      <html><head>
        <link rel="stylesheet" href="./styles/main.css">
        <script src="assets/app.js"></script>
        <script src="https://cdn.example.com/library.js"></script>
        <script src="data:application/javascript,void 0"></script>
        <script src="#"></script>
        <script src="?"></script>
      </head>
      <body>
        <img src="images/cover.png" srcset="images/cover.png 1x, https://cdn.example.com/a.png 2x, data:image/png;base64,AAAA 3x">
        <video src="media/demo.mp4" poster="media/poster.jpg"></video>
        <div style="background-image: url('./bg.png')"></div>
      </body></html>`)).toBe(true);
  });

  it('rejects ES module scripts for the static check but hides only .ts module entries', () => {
    expect(isOfflinePreviewableHtml('<script type="module" src="app.js"></script>')).toBe(true);
    expect(isOfflinePreviewableHtml('<script type="MODULE">import "./app.js"</script>')).toBe(true);
    expect(isOfflinePreviewableHtml('<script type="module" src="app.ts"></script>')).toBe(false);
    expect(hasModuleScriptHtml('<script type="MODULE">import "./app.js"</script>')).toBe(false);
    expect(hasModuleScriptHtml('<script type="module" src="app.ts"></script>')).toBe(true);
    expect(hasModuleScriptHtml('<script type="module" src="./src/main.ts?v=1"></script>')).toBe(true);
    expect(hasModuleScriptHtml('<script type="module" src="app.js"></script>')).toBe(false);
    expect(hasModuleScriptHtml('<script type="module" src="app.jsx"></script>')).toBe(false);
    expect(hasModuleScriptHtml('<script type="module">import "./app.ts"</script>')).toBe(false);
    expect(checkOfflinePreviewableHtml('<script type="module" src="app.js"></script>')).toEqual({
      ok: true,
      moduleHtml: false,
      multiViewHtml: false,
    });
    expect(checkOfflinePreviewableHtml('<script type="module" src="src/main.ts"></script>')).toEqual({
      ok: false,
      moduleHtml: true,
      multiViewHtml: false,
    });
    expect(checkOfflinePreviewableHtml('<script type="MODULE">import "./app.js"</script>')).toEqual({
      ok: true,
      moduleHtml: false,
      multiViewHtml: false,
    });
    expect(checkOfflinePreviewableHtml('<img src="/app.png">')).toEqual({
      ok: false,
      moduleHtml: false,
      multiViewHtml: false,
    });
  });

  it('rejects root-absolute, backslash, drive and file references', () => {
    expect(isOfflinePreviewableHtml('<script src="/assets/app.js"></script>')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="\\\\server\\share\\a.png">')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="C:/work/a.png">')).toBe(false);
    expect(isOfflinePreviewableHtml('<link href="file:///tmp/a.css" rel="stylesheet">')).toBe(false);
    expect(isOfflinePreviewableHtml('<iframe src="blob:https://example.com/id"></iframe>')).toBe(false);
    expect(isOfflinePreviewableHtml('<img srcset="/assets/a.png 1x">')).toBe(false);
  });

  it('rejects protocol-relative and unknown protocol references', () => {
    expect(isOfflinePreviewableHtml('<script src="//cdn.example.com/app.js"></script>')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="ftp://example.com/a.png">')).toBe(false);
    expect(isOfflinePreviewableHtml('<img src="%2Fassets/a.png">')).toBe(false);
  });

  it('checks inline CSS url() and @import references', () => {
    expect(isOfflinePreviewableHtml('<style>body{background:url(/assets/bg.png)}</style>')).toBe(false);
    expect(isOfflinePreviewableHtml('<style>@import "/assets/theme.css";</style>')).toBe(false);
    expect(isOfflinePreviewableHtml('<style>body{background:url(./bg.png)}</style>')).toBe(true);
    expect(isOfflinePreviewableHtml('<style>@import "https://fonts.example.com/a.css";</style>')).toBe(true);
  });

  it('checks SVG image references', () => {
    expect(isOfflinePreviewableHtml('<svg><image href="/assets/a.png"></image></svg>')).toBe(false);
    expect(isOfflinePreviewableHtml('<svg><feImage href="./a.png"></feImage></svg>')).toBe(true);
  });
});

describe('html preview path classification', () => {
  it('classifies output pages separately from checked pages regardless of source paths', () => {
    expect(classifyHtmlPreviewPath('preview-dist/index.html')).toBe('output');
    expect(classifyHtmlPreviewPath('dist/index.html')).toBe('output');
    expect(classifyHtmlPreviewPath('out/index.html')).toBe('output');
    expect(classifyHtmlPreviewPath('src/index.html')).toBe('check');
    expect(classifyHtmlPreviewPath('source/index.html')).toBe('check');
    expect(classifyHtmlPreviewPath('index.html')).toBe('check');
    expect(classifyHtmlPreviewPath('style.css')).toBeNull();
  });
});

describe('HtmlPreviewStatusCache', () => {
  it('checks a page once and reuses the answer until its size or mtime changes', async () => {
    const root = await temporaryRoot();
    const cache = new HtmlPreviewStatusCache(root);
    let reads = 0;
    const load = async () => {
      reads += 1;
      return Buffer.from('<script type="module" src="app.ts"></script>');
    };

    await expect(cache.check('task:1', 'index.html', { size: 10, mtime: 1 }, load)).resolves.toEqual({
      ok: false,
      moduleHtml: true,
      multiViewHtml: false,
    });
    await expect(cache.check('task:1', 'index.html', { size: 10, mtime: 1 }, load)).resolves.toEqual({
      ok: false,
      moduleHtml: true,
      multiViewHtml: false,
    });
    expect(reads).toBe(1);
    await expect(cache.check('task:1', 'index.html', { size: 11, mtime: 1 }, load)).resolves.toEqual({
      ok: false,
      moduleHtml: true,
      multiViewHtml: false,
    });
    expect(reads).toBe(2);
  });

  it('persists results and fails open when a page cannot be read', async () => {
    const root = await temporaryRoot();
    const cache = new HtmlPreviewStatusCache(root);
    await cache.check('task:2', 'ok.html', { size: 3, mtime: 5 }, async () => Buffer.from('abc'));
    await cache.flush();

    const restored = new HtmlPreviewStatusCache(root);
    await expect(restored.check('task:2', 'ok.html', { size: 3, mtime: 5 }, async () => {
      throw new Error('must use the cache');
    })).resolves.toEqual({ ok: true, moduleHtml: false, multiViewHtml: false });
    await expect(restored.check('task:2', 'missing.html', { size: 3, mtime: 5 }, async () => null))
      .resolves.toEqual({ ok: true, moduleHtml: false, multiViewHtml: false });
  });
});

describe('page-level multi-view detection', () => {
  const multiView = (html: string): boolean => checkOfflinePreviewableHtml(html).multiViewHtml;

  it('hits a page shell that swaps whole views from a top navigation', () => {
    expect(multiView(`<!doctype html><html><body>
      <header><nav>
        <a href="#home" data-page="home">Home</a>
        <a href="#settings" data-page="settings">Settings</a>
      </nav></header>
      <main>
        <section id="page-home" class="page"><h1>Home</h1></section>
        <section id="page-settings" class="page hidden"><h1>Settings</h1></section>
      </main>
      <script>
        function showPage(id) {
          document.querySelectorAll('.page').forEach(p => p.classList.add('hidden'));
          document.getElementById('page-' + id).classList.remove('hidden');
        }
        document.querySelectorAll('nav a').forEach(a =>
          a.addEventListener('click', () => showPage(a.dataset.page)));
      </script></body></html>`)).toBe(true);
  });

  it('hits a side navigation that toggles named view roots', () => {
    expect(multiView(`<!doctype html><html><body>
      <aside class="sidebar">
        <a href="#dashboard" data-view="dashboard">Dashboard</a>
        <a href="#reports" data-view="reports">Reports</a>
      </aside>
      <div id="view-dashboard" class="view">Dashboard</div>
      <div id="view-reports" class="view" hidden>Reports</div>
      <script>
        const views = {
          dashboard: document.getElementById('view-dashboard'),
          reports: document.getElementById('view-reports'),
        };
        function switchView(name) {
          Object.values(views).forEach(v => { v.hidden = true; });
          views[name].hidden = false;
        }
      </script></body></html>`)).toBe(true);
  });

  it('hits hash and history routers that re-render the page content', () => {
    expect(multiView(`<!doctype html><html><body><div id="app"></div>
      <script>
        const routes = { '#/': '<h1>Home</h1>', '#/about': '<h1>About</h1>' };
        function render() {
          document.getElementById('app').innerHTML = routes[location.hash] ?? routes['#/'];
        }
        window.addEventListener('hashchange', render);
        render();
      </script></body></html>`)).toBe(true);
    expect(multiView(`<!doctype html><html><body><main id="content"></main>
      <script>
        history.replaceState({}, '', '/users');
        function renderRoute() {
          const page = location.pathname === '/users' ? 'users' : 'roles';
          document.querySelector('main').innerHTML = templates[page];
        }
      </script></body></html>`)).toBe(true);
  });

  it('ignores anchors, long pages and scroll tracking', () => {
    expect(multiView(`<!doctype html><html><body>
      <nav><a href="#intro">Intro</a><a href="#usage">Usage</a></nav>
      <main>
        <section id="intro">Intro</section>
        <section id="usage">Usage</section>
      </main>
      <script>
        const links = document.querySelectorAll('nav a');
        window.addEventListener('scroll', () => {
          links.forEach(link => link.classList.toggle('active', link.hash === location.hash));
          document.querySelector('#usage').scrollIntoView({ behavior: 'smooth' });
        });
      </script></body></html>`)).toBe(false);
  });

  it('ignores ordinary tabs and local tab panels', () => {
    expect(multiView(`<!doctype html><html><body>
      <div role="tablist" class="tabs">
        <button role="tab" data-tab="a">A</button>
        <button role="tab" data-tab="b">B</button>
      </div>
      <div role="tabpanel" id="panel-a">A</div>
      <div role="tabpanel" id="panel-b" hidden>B</div>
      <script>
        document.querySelectorAll('[role=tab]').forEach(tab => tab.addEventListener('click', () => {
          document.querySelectorAll('[role=tabpanel]').forEach(p => { p.hidden = true; });
          document.getElementById('panel-' + tab.dataset.tab).hidden = false;
        }));
      </script></body></html>`)).toBe(false);
  });

  it('ignores a standalone detail drawer without page-level navigation', () => {
    expect(multiView(`<!doctype html><html><body>
      <main><h1>Orders</h1><button id="open-detail">Detail</button></main>
      <aside id="detail-drawer" class="detail-drawer" hidden><h2>Order detail</h2></aside>
      <script>
        document.getElementById('open-detail').addEventListener('click', () => {
          document.getElementById('detail-drawer').hidden = false;
        });
      </script></body></html>`)).toBe(false);
  });

  it('ignores page markers and active-class changes without real switching', () => {
    expect(multiView(`<!doctype html><html><body>
      <nav><a href="#" data-target="a">A</a><a href="#" data-target="b">B</a></nav>
      <main>
        <section data-od-page-id="a" class="active">A</section>
        <section data-od-page-id="b">B</section>
      </main>
      <script>
        document.querySelectorAll('nav a').forEach(link => link.addEventListener('click', () => {
          document.querySelectorAll('[data-od-page-id]').forEach(page => page.classList.toggle('active'));
        }));
      </script></body></html>`)).toBe(false);
  });

  it('keeps a plain single page on the single-view path', () => {
    expect(multiView('<!doctype html><html><body><h1>ok</h1></body></html>')).toBe(false);
  });

  it('reads a mount shell through the bundled script it references', () => {
    const shell = `<!doctype html><html><head>
      <script defer src="./assets/app.js"></script></head>
      <body><div id="app"></div></body></html>`;
    expect(hasMultiViewHtml(shell)).toBe(false);
    expect(hasMultiViewHtml(shell, [`
      const pages = {
        home: '<section id="page-home" class="page active"><h1>Home</h1></section>',
        stations: '<section id="page-stations" class="page"><h1>Stations</h1></section>',
        settings: '<section id="page-settings" class="page"><h1>Settings</h1></section>'
      };
      function showPage(id) {
        document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
        document.getElementById('page-' + id).classList.add('active');
      }
      document.getElementById('app').innerHTML =
        '<nav class="topnav">' + Object.keys(pages).map(id =>
          '<a data-page="' + id + '">' + id + '</a>').join('') + '</nav>' +
        Object.values(pages).join('');
    `])).toBe(true);
  });

  it('keeps a shell whose script only renders one view on the single-view path', () => {
    const shell = `<!doctype html><html><head>
      <script defer src="./assets/app.js"></script></head>
      <body><div id="app"></div></body></html>`;
    expect(hasMultiViewHtml(shell, [`
      document.getElementById('app').innerHTML = '<h1>Stations</h1><ul id="station-list"></ul>';
      fetch('./stations.json').then(r => r.json()).then(rows => {
        const list = document.getElementById('station-list');
        rows.forEach(row => { const li = document.createElement('li'); li.textContent = row.name; list.appendChild(li); });
      });
    `])).toBe(false);
  });
});
