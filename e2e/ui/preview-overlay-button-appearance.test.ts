import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { clusterTest as test, expect } from '@/playwright/suite';
import { PREVIEW_OVERLAY_BUTTON_CSS } from '../../packages/components/src/preview-overlay-css.ts';
import { COMMENT_APPEARANCE_CSS } from '../../packages/preview-comments/src/document.ts';
import { buildPreviewSelectionBridge } from '../../packages/preview-comments/src/selection.ts';

const root = resolve(import.meta.dirname, '../..');
const css = (path: string) => readFileSync(resolve(root, path), 'utf8').replace(/@import[^;]+;/g, '');
const globalCss = css('apps/web/src/styles/tokens.css')
  + css('packages/components/src/styles.css')
  + css('apps/web/src/styles/primitives.css');
const surfaceCss = css('apps/web/src/styles/shell.css')
  + css('apps/web/src/styles/viewer/composio.css')
  + css('apps/web/src/components/TeamSpaceView.module.css');

test('an open comment pin stays still as the pointer leaves its left edge', async ({ page }) => {
  await page.setContent(`
    <style>${globalCss}${css('apps/web/src/styles/viewer/core.css')}${COMMENT_APPEARANCE_CSS}</style>
    <main style="position:relative;width:600px;height:400px">
      <div class="comment-overlay-layer">
        <div class="comment-saved-marker" style="left:240px;top:160px">
          <button type="button" class="comment-saved-pin" aria-expanded="true">A</button>
        </div>
      </div>
      <div class="comment-popover" style="left:246px;top:160px">Reply</div>
    </main>
  `);
  const pin = page.getByRole('button', { name: 'A', exact: true });
  await pin.evaluate(button => {
    button.addEventListener('pointerenter', () => button.setAttribute('data-comment-hovered', ''));
    button.addEventListener('pointerleave', () => button.removeAttribute('data-comment-hovered'));
  });
  const bounds = (await pin.boundingBox())!;
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  const settledBounds = () => pin.evaluate(async button => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await Promise.all(button.getAnimations().map(animation => animation.finished));
    return button.getBoundingClientRect().toJSON();
  });

  await page.mouse.move(x, y);
  await expect(pin).toHaveAttribute('data-comment-hovered', '');
  const entered = await settledBounds();
  await page.mouse.move(x - 26, y, { steps: 13 });
  await expect(pin).not.toHaveAttribute('data-comment-hovered', '');
  expect(await settledBounds()).toEqual(entered);

  await pin.evaluate(button => button.setAttribute('aria-expanded', 'false'));
  await page.mouse.move(x, y);
  await expect(pin).toHaveCSS('width', '44px');
});

test('comment anchors follow a drawer during its slide and settle with the content', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="510" height="320"></iframe><div id="marker"></div>');
  await page.locator('iframe').evaluate((iframe: HTMLIFrameElement, doc) => {
    const marker = document.getElementById('marker')!;
    window.addEventListener('message', ({ data, source }) => {
      if (source !== iframe.contentWindow || data?.type !== 'od:comment-content-origins') return;
      const origin = data.origins.find((entry: { selector: string }) => entry.selector === '#drawer');
      if (origin) marker.dataset.x = String(origin.x + 60 * origin.scaleX);
    });
    iframe.addEventListener('load', () => {
      iframe.contentWindow!.postMessage({ type: 'od:comment-watch-anchors', comments: [{
        id: 'drawer-comment', elementId: 'target', selector: '[data-od-id="target"]',
        contentPoint: { x: 60, y: 60, containerSelector: '#drawer' },
      }] }, '*');
      iframe.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    iframe.srcdoc = doc;
  }, `<!doctype html><html><body><style>
    #drawer { position:fixed; top:0; right:0; width:200px; height:100%; overflow:auto; }
    #drawer.sliding { animation: slide 420ms linear; }
    @keyframes slide { from { transform:translateX(40px); } to { transform:translateX(0); } }
    </style>${style}<aside id="drawer" role="dialog"><h1 data-od-id="target">Details</h1></aside>${script}</body></html>`);

  const marker = page.locator('#marker');
  await expect(marker).toHaveAttribute('data-x', '370');
  const result = await page.locator('iframe').evaluate(async (iframe: HTMLIFrameElement) => {
    const drawer = iframe.contentDocument!.getElementById('drawer')!;
    const marker = document.getElementById('marker')!;
    drawer.classList.add('sliding');
    const [motion] = drawer.getAnimations();
    const movingPositions = new Set<number>();
    while (motion!.pending || motion!.playState === 'running') {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      const x = Number(marker.dataset.x);
      if (x > 371) movingPositions.add(Math.round(x));
    }
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { movingPositions: movingPositions.size, finalX: Number(marker.dataset.x) };
  });
  expect(result.movingPositions).toBeGreaterThanOrEqual(3);
  expect(result.finalX).toBe(370);
});

test('a saved pin moves with its drawer without waiting for the bridge', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="510" height="320"></iframe>');
  const iframe = page.locator('iframe');
  await iframe.evaluate((frame: HTMLIFrameElement, doc) => {
    function mountPin({ data, source }: MessageEvent) {
      if (source !== frame.contentWindow || data?.type !== 'od:comment-content-origins') return;
      window.removeEventListener('message', mountPin);
      frame.contentWindow!.postMessage({
        type: 'od:comment-pin-layer', pinSession: data.pinSession, scale: 1,
        markers: [{
          id: 'annotation', testId: 'drawer-pin', label: 'Open comment', expanded: true,
          point: { x: 80, y: 140, containerSelector: '#drawer' },
        }],
      }, '*');
    }
    window.addEventListener('message', mountPin);
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body><style>
    #drawer-slot { position:fixed; top:0; right:40px; }
    #drawer { width:200px; height:260px; border:4px solid; overflow:auto; }
    </style>${style}<div id="drawer-slot"><aside id="drawer" role="dialog">
      <div style="height:500px;padding:140px 0 0 80px"><div id="anchor">Details</div></div>
    </aside></div>${script}</body></html>`);
  await expect(page.frameLocator('iframe').getByTestId('drawer-pin')).toBeVisible();

  const offsets = await iframe.evaluate((frame: HTMLIFrameElement) => {
    const doc = frame.contentDocument!;
    const drawer = doc.getElementById('drawer')!;
    const anchor = doc.getElementById('anchor')!;
    const pin = doc.querySelector('[data-od-comment-pin-layer]')!.shadowRoot!.querySelector('button')!;
    const motion = drawer.animate([{ transform: 'translateX(40px)' }, { transform: 'none' }], 420);
    motion.pause();
    return [0, 105, 210, 315, 420].map(time => {
      // Read the same paint position with no RAF, scroll event or bridge message in between.
      motion.currentTime = time;
      drawer.scrollTop = time / 5;
      const point = anchor.getBoundingClientRect();
      const rect = pin.getBoundingClientRect();
      return [rect.left + rect.width / 2 - point.left, rect.top + rect.height / 2 - point.top];
    });
  });
  expect(offsets).toEqual(Array.from({ length: 5 }, () => [0, 0]));
});

test('sidebar comment focus restores a dynamically mounted drawer', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  const contentKey = [...'Text file'].reduce((hash, ch) => Math.imul(hash ^ ch.charCodeAt(0), 16777619), 2166136261);
  await page.setContent('<iframe width="720" height="420"></iframe><output></output>');
  const iframe = page.locator('iframe');
  await iframe.evaluate((frame: HTMLIFrameElement, doc) => {
    window.addEventListener('message', ({ data, source }) => {
      if (source === frame.contentWindow && data?.type === 'od:comment-focus-result') {
        document.querySelector('output')!.textContent = String(data.hidden);
      }
    });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body>${style}<main>
    <button type="button" data-action="open" data-id="other" aria-label="View Other details">Other</button>
    <button type="button" data-action="open" data-id="text" aria-label="View Text file details">Text file</button>
    </main><script>
      document.querySelector('main').addEventListener('click', event => {
        const button = event.target.closest('button[data-action="open"]');
        if (!button) return;
        document.querySelector('#drawer')?.remove();
        const drawer = document.createElement('aside');
        drawer.id = 'drawer';
        drawer.setAttribute('role', 'dialog');
        drawer.setAttribute('aria-modal', 'true');
        drawer.innerHTML = '<h2>' + button.textContent + '</h2><h4 id="scene">Upload area</h4>';
        document.body.append(drawer);
      });
    </script>${script}</body></html>`);
  const frame = page.frameLocator('iframe');
  await frame.getByRole('button', { name: 'View Other details' }).click();
  await expect(frame.getByRole('heading', { name: 'Other' })).toBeVisible();
  await iframe.evaluate((frame: HTMLIFrameElement, key) => {
    frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    frame.contentWindow!.postMessage({
      type: 'od:comment-focus', requestId: 'legacy-unmounted-drawer', elementId: 'dom:#scene',
      selector: '#scene', text: 'Upload area', label: 'h4', htmlHint: '<h4 id="scene">',
      interactionSteps: [{ kind: 'dialog', selector: '#drawer', contentKey: key }],
      contentPoint: { x: 120, y: 75 },
    }, '*');
  }, (contentKey >>> 0).toString(36));
  await expect(page.locator('output')).toHaveText('false');
  await expect(frame.getByRole('heading', { name: 'Text file' })).toBeVisible();
});

test('sidebar comment focus restores the saved navigation view after switching away', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  const key = ([...'Asset library'].reduce((hash, ch) => Math.imul(hash, 31) + ch.charCodeAt(0), 0) >>> 0).toString(36);
  await page.setContent('<iframe width="680" height="360"></iframe><output></output>');
  const iframe = page.locator('iframe');
  await iframe.evaluate((frame: HTMLIFrameElement, doc) => {
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    window.addEventListener('message', ({ data, source }) => {
      if (source === frame.contentWindow && data?.type === 'od:comment-focus-result') {
        document.querySelector('output')!.textContent = String(data.hidden);
      }
    });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body>${style}
    <nav><button type="button" data-action="section" data-section="all" aria-current="page">Browse</button>
      <button type="button" data-action="section" data-section="saved">Saved</button></nav>
    <main id="view"><h1>Asset library</h1><p id="annotated">Original view</p></main>
    <script>
      document.querySelector('nav').addEventListener('click', event => {
        const control = event.target.closest('button[data-section]');
        if (!control) return;
        document.querySelector('[aria-current]').removeAttribute('aria-current');
        control.setAttribute('aria-current', 'page');
        document.querySelector('main').innerHTML = control.dataset.section === 'all'
          ? '<h1>Asset library</h1><p id="annotated">Original view</p>' : '<h1>Saved assets</h1>';
      });
    </script>${script}</body></html>`);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  await frame.getByRole('button', { name: 'Saved', exact: true }).click();
  await expect(frame.getByRole('heading', { name: 'Saved assets' })).toBeVisible();
  await iframe.evaluate((frame: HTMLIFrameElement, contentKey) => {
    frame.contentWindow!.postMessage({
      type: 'od:comment-focus', requestId: 'restore-view', elementId: 'dom:#annotated',
      selector: '#annotated', htmlHint: '<p id="annotated">', label: 'p', text: 'Original view',
      interactionSteps: [{ kind: 'view', selector: '#view', contentKey }],
      contentPoint: { x: 30, y: 95 },
    }, '*');
  }, key);
  await expect(page.locator('output')).toHaveText('false');
  await expect(frame.getByRole('heading', { name: 'Asset library' })).toBeVisible();
});

for (const shareReview of [false, true]) {
  test(`restores comment anchors after a hash route or preview dialog changes (${shareReview ? 'share' : 'preview'})`, async ({ page }) => {
    const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/, { shareReview });
    const src = 'http://localhost/fixture/comment-state';
    const html = `<!doctype html><html><head>${shareReview ? '' : `<base href="${src}">`}</head><body>${style}
      <nav><a href="#">Home</a><a href="#/detail">Detail</a></nav>
      <main id="view"></main><dialog id="asset"></dialog>
      <script>
        const main = document.querySelector('main');
        const dialog = document.querySelector('dialog');
        function render(){
          main.innerHTML = location.hash === '#/detail'
            ? '<h1>Detail</h1><button type="button" aria-label="预览暮色涌动">暮色涌动</button>'
              + '<button type="button" aria-label="预览极光边界">极光边界</button>'
            : location.hash === '#/another' ? '<h1>Another</h1><p id="another">Another saved text</p>'
            : '<h1>Library</h1><p id="commented">Saved text</p>'
              + '<button type="button" aria-label="预览银色引力">银色引力</button>';
        }
        main.addEventListener('click', event => {
          if (!event.target.matches('button')) return;
          const title = event.target.textContent;
          dialog.innerHTML = '<h2>' + title + '</h2><img id="image" width="150" height="100"><button type="button">Close</button>';
          dialog.showModal();
        });
        dialog.addEventListener('click', event => {
          if (event.target.matches('button')) { dialog.close(); dialog.replaceChildren(); }
        });
        document.querySelector('nav').addEventListener('click', event => {
          if (location.protocol !== 'blob:' || !event.target.matches('a')) return;
          event.preventDefault();
          const oldURL = location.href;
          history.replaceState(null, '', oldURL.split('#')[0] + event.target.getAttribute('href'));
          dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
        });
        addEventListener('hashchange', render);
        render();
      </script>${script}</body></html>`;
    await page.route(src + '**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
    const host = 'http://localhost/fixture/comment-host';
    await page.route(host, route => route.fulfill({
      contentType: 'text/html',
      body: '<iframe sandbox="allow-scripts" width="680" height="360"></iframe><output></output>',
    }));
    await page.goto(host);
    const iframe = page.locator('iframe');
    await iframe.evaluate((frame: HTMLIFrameElement, { sharedUrl, documentHtml }) => {
      frame.src = sharedUrl ?? URL.createObjectURL(new Blob([documentHtml], { type: 'text/html; charset=utf-8' }));
    }, { sharedUrl: shareReview ? src : null, documentHtml: html });
    const artifact = page.frameLocator('iframe');
    await expect(artifact.getByRole('heading', { name: 'Library' })).toBeVisible();
    await artifact.getByRole('link', { name: 'Detail' }).click();
    await expect(artifact.getByRole('heading', { name: 'Detail' })).toBeVisible();
    await iframe.evaluate((frame: HTMLIFrameElement) => {
      window.addEventListener('message', ({ data, source }) => {
        if (source === frame.contentWindow && data?.type === 'od:comment-focus-result') {
          const output = document.querySelector('output')!;
          output.dataset.request = data.requestId;
          output.textContent = data.selector || 'unavailable';
        }
      });
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    });
    const focus = (data: object) => iframe.evaluate((frame: HTMLIFrameElement, anchor) => {
      frame.contentWindow!.postMessage({ type: 'od:comment-focus', ...anchor }, '*');
    }, data);
    const viewKey = (title: string) => ([...title].reduce((hash, ch) => Math.imul(hash, 31) + ch.charCodeAt(0), 0) >>> 0).toString(36);
    const expectAnchor = async (requestId: string, targetId: string) => {
      const output = page.locator('output');
      await expect(output).toHaveAttribute('data-request', requestId);
      await expect(output).not.toHaveText('unavailable');
      await expect(artifact.locator((await output.textContent())!)).toHaveAttribute('id', targetId);
    };
    const homeView = { kind: 'view', selector: '#view', contentKey: viewKey('Library') };
    const homeTarget = { elementId: 'dom:#commented', selector: '#commented' };
    await focus({ ...homeTarget, requestId: 'unknown-route', interactionSteps: [homeView] });
    await expect(page.locator('output')).toHaveAttribute('data-request', 'unknown-route');
    await expect(page.locator('output')).toHaveText('unavailable');
    await expect(artifact.getByRole('heading', { name: 'Detail' })).toBeVisible();

    await focus({ ...homeTarget, requestId: 'home', interactionSteps: [{ ...homeView, routeHash: '' }] });
    await expectAnchor('home', 'commented');
    await expect(artifact.getByRole('heading', { name: 'Library' })).toBeVisible();

    await focus({
      requestId: 'another', elementId: 'dom:#another', selector: '#another',
      interactionSteps: [{ kind: 'view', selector: '#view', contentKey: viewKey('Another'), routeHash: '#/another' }],
    });
    await expectAnchor('another', 'another');
    await artifact.getByRole('link', { name: 'Home' }).click();
    await expect(artifact.getByRole('heading', { name: 'Library' })).toBeVisible();

    const dialogKey = (title: string) => ([...title].reduce((hash, ch) => Math.imul(hash ^ ch.charCodeAt(0), 16777619), 2166136261) >>> 0).toString(36);
    const legacyDialog = { kind: 'dialog', selector: '#asset', contentKey: dialogKey('银色引力') };
    await focus({
      requestId: 'dialog', elementId: 'dom:#image', selector: '#image',
      interactionSteps: [legacyDialog],
    });
    await expectAnchor('dialog', 'image');
    await expect(artifact.getByRole('dialog').getByRole('heading', { name: '银色引力' })).toBeVisible();

    const detailView = { kind: 'view', selector: '#view', contentKey: viewKey('Detail'), routeHash: '#/detail' };
    await focus({
      requestId: 'detail-dialog', elementId: 'dom:#image', selector: '#image',
      interactionSteps: [
        detailView,
        { kind: 'dialog', selector: '#asset', contentKey: dialogKey('暮色涌动') },
      ],
    });
    await expectAnchor('detail-dialog', 'image');
    await expect(artifact.getByRole('dialog').getByRole('heading', { name: '暮色涌动' })).toBeVisible();

    await focus({
      requestId: 'another-detail-dialog', elementId: 'dom:#image', selector: '#image',
      interactionSteps: [
        detailView,
        { kind: 'dialog', selector: '#asset', contentKey: dialogKey('极光边界') },
      ],
    });
    await expectAnchor('another-detail-dialog', 'image');
    await expect(artifact.getByRole('dialog').getByRole('heading', { name: '极光边界' })).toBeVisible();

    await focus({
      requestId: 'back-to-home-dialog', elementId: 'dom:#image', selector: '#image',
      interactionSteps: [{ ...homeView, routeHash: '' }, legacyDialog],
    });
    await expectAnchor('back-to-home-dialog', 'image');
    await expect(artifact.getByRole('dialog').getByRole('heading', { name: '银色引力' })).toBeVisible();
  });
}

test('saved HTML points follow their section through responsive reflow and keep their coordinates after an edit', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="800" height="420"></iframe>');
  const iframe = page.locator('iframe');
  await iframe.evaluate((frame: HTMLIFrameElement, doc) => {
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-watch-anchors', comments: [{
        id: 'hero-comment', elementId: 'dom:#hero', selector: '#hero', label: 'section.hero',
        htmlHint: '<section id="hero">', text: 'Banner',
        position: { x: 240, y: 80, width: 520, height: 240, mx: 260, my: 180 },
        contentPoint: { x: 500, y: 260, documentPoint: { x: 500, y: 260 }, viewportWidth: 800 },
      }] }, '*');
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    window.addEventListener('message', function mountPin({ data, source }) {
      if (source !== frame.contentWindow || data?.type !== 'od:comment-content-origins') return;
      window.removeEventListener('message', mountPin);
      frame.contentWindow!.postMessage({ type: 'od:comment-pin-layer', pinSession: data.pinSession, scale: 1,
        markers: [{ id: 'hero-comment', testId: 'responsive-pin', label: 'Open comment', point: {
          x: 500, y: 260, documentPoint: { x: 500, y: 260 }, viewportWidth: 800,
        } }],
      }, '*');
    });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body><style>
    #hero { position:absolute; left:240px; top:80px; right:40px; height:240px; }
    @media (max-width: 680px) { #hero { left:20px; top:40px; right:20px; height:160px; } }
    </style>${style}<section id="hero">Banner</section>${script}</body></html>`);
  const frame = page.frameLocator('iframe');
  const pin = frame.getByTestId('responsive-pin').getByRole('button');
  const point = () => pin.evaluate(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return [x + width / 2, y + height / 2];
  });
  await expect.poll(point).toEqual([500, 260]);
  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.width = '620'; });
  await expect.poll(point).toEqual([310, 160]);
  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.width = '800'; });
  await expect.poll(point).toEqual([500, 260]);
  await frame.locator('#hero').evaluate(node => { node.style.top = '125px'; });
  await expect.poll(point).toEqual([500, 260]);
});

test('a scroll surface comment follows block height changes as well as width and scroll', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="620" height="320"></iframe><output></output>');
  const iframe = page.locator('iframe');
  await iframe.evaluate((frame: HTMLIFrameElement, doc) => {
    const comment = {
      id: 'surface-comment', elementId: 'dom:#workbench', selector: '#workbench', label: 'main',
      htmlHint: '<main id="workbench">', text: 'Assets 423',
      position: { x: 200, y: 0, width: 760, height: 320, mx: 456, my: 140 },
      contentPoint: { x: 456, y: 320, containerSelector: '#content', documentPoint: { x: 656, y: 140 } },
    };
    const sectionComment = {
      id: 'section-comment', elementId: 'dom:#hero', selector: '#hero', label: 'section',
      htmlHint: '<section id="hero">', text: 'Assets 423',
      position: { x: 200, y: -180, width: 760, height: 300, mx: 456, my: 240 },
      contentPoint: { x: 456, y: 240, containerSelector: '#content' },
    };
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-watch-anchors', comments: [comment, sectionComment] }, '*');
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    window.addEventListener('message', function mountPin({ data, source }) {
      if (source !== frame.contentWindow || data?.type !== 'od:comment-content-origins') return;
      window.removeEventListener('message', mountPin);
      frame.contentWindow!.postMessage({
        type: 'od:comment-pin-layer', pinSession: data.pinSession, scale: 1,
        markers: [{ id: comment.id, testId: 'surface-pin', label: 'Open comment', point: comment.contentPoint }],
      }, '*');
    });
    window.addEventListener('message', ({ data, source }) => {
      if (source === frame.contentWindow && data?.type === 'od:comment-target') {
        document.querySelector('output')!.textContent = JSON.stringify(data.position.contentPoint);
      }
    });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body><style>
    #workbench { position:absolute; left:200px; right:40px; top:0; bottom:0; }
    #content { height:100%; overflow:auto; overflow-anchor:none; }
    #hero { height:300px; margin-bottom:40px; }
    #content > div { height:980px; }
    @media (max-width: 680px) { #workbench { left:0; right:0; } #hero { height:220px; } }
    @media (max-height: 280px) { #hero { height:240px; } }
    </style>${style}<main id="workbench"><div id="content" aria-label="Scrollable content"><section id="hero">Assets <span>422</span></section><div></div></div></main>
    <script>document.getElementById('content').scrollTop = 180;</script>${script}</body></html>`);
  const frame = page.frameLocator('iframe');
  const pin = frame.getByTestId('surface-pin').getByRole('button');
  const point = () => pin.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return [rect.x + rect.width / 2, rect.y + rect.height / 2];
  });
  // The legacy comment must recover the gap even when the first layout is already narrow.
  await expect.poll(point).toEqual([372, 60]);
  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.width = '1000'; });
  await expect.poll(point).toEqual([656, 140]);
  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.width = '620'; });
  await expect.poll(point).toEqual([372, 60]);
  await frame.locator('#content').evaluate(node => { node.scrollTop = 220; });
  await expect.poll(point).toEqual([372, 20]);
  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.width = '1000'; });
  await expect.poll(point).toEqual([656, 100]);
  await frame.locator('#content').click({ position: { x: 390, y: 100 } });
  await expect.poll(async () => JSON.parse(await page.locator('output').textContent() || '{}')).toMatchObject({
    y: 320, viewportHeight: 320, flowAnchor: { selector: '#hero', y: 0, height: 300 },
  });
  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.height = '260'; });
  await expect.poll(point).toEqual([656, 40]);
  await frame.locator('#hero').evaluate(node => node.remove());
  await expect.poll(point).toEqual([656, 100]);
});

test('responsive navigation hides its comments and can reopen from comment focus', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="960" height="380"></iframe><output></output>');
  const iframe = page.locator('iframe');
  const outerPosition = { x: 0, y: 0, width: 236, height: 380, mx: 133, my: 150 };
  const comment = {
    id: 'navigation-comment', elementId: 'dom:#sidebar', selector: '#sidebar', label: 'aside.sidebar',
    htmlHint: '<aside id="sidebar" aria-label="Main navigation">', text: 'Close navigation Browse',
    position: outerPosition, contentPoint: { x: 133, y: 150, documentPoint: { x: 133, y: 150 } },
  };
  await iframe.evaluate((frame: HTMLIFrameElement, { doc, comment }) => {
    const child = {
      id: 'navigation-item-comment', elementId: 'dom:#browse', selector: '#browse', label: 'button',
      htmlHint: '<button id="browse">', text: 'Browse',
      position: { x: 12, y: 70, width: 212, height: 40, mx: 130, my: 18 },
      contentPoint: { x: 142, y: 88, containerSelector: '#navigation-items' },
    };
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-watch-anchors', comments: [comment, child] }, '*');
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    window.addEventListener('message', function mountPins({ data, source }) {
      if (source !== frame.contentWindow || data?.type !== 'od:comment-content-origins') return;
      window.removeEventListener('message', mountPins);
      frame.contentWindow!.postMessage({
        type: 'od:comment-pin-layer', pinSession: data.pinSession, scale: 1,
        markers: [comment, child].map(({ id, contentPoint }) => ({
          id, testId: id, label: 'Open comment', point: contentPoint,
        })),
      }, '*');
    });
    window.addEventListener('message', ({ data, source }) => {
      if (source === frame.contentWindow && data?.type === 'od:comment-focus-result') {
        document.querySelector('output')!.textContent = String(data.hidden);
      }
    });
    frame.srcdoc = doc;
  }, { comment, doc: `<!doctype html><html><body><style>
    #sidebar { position:sticky; top:0; width:236px; height:100vh; background:white; }
    #navigation-items { position:absolute; inset:0; overflow:auto; }
    #browse { position:absolute; left:12px; top:70px; width:212px; height:40px; }
    [data-action=nav-open] { display:none; }
    [data-action=nav-close] { position:relative; z-index:1; }
    @media (max-width: 740px) {
      #sidebar { position:fixed; left:0; z-index:10; transform:translateX(calc(-100% + 24px)); transition:transform 160ms; }
      #sidebar.open { transform:translateX(0); }
      [data-action=nav-open] { display:block; margin-left:40px; }
    }
    </style>${style}
    <button type="button" data-action="nav-open" onclick="document.getElementById('sidebar').classList.add('open')">Open navigation</button>
    <aside id="sidebar" aria-label="Main navigation">
      <button type="button" data-action="nav-close" onclick="document.getElementById('sidebar').classList.remove('open')">Close navigation</button>
      <div id="navigation-items"><button id="browse">Browse</button></div>
    </aside>${script}</body></html>` });
  const preview = page.frameLocator('iframe');
  const panelPin = preview.getByTestId('navigation-comment').getByRole('button');
  const itemPin = preview.getByTestId('navigation-item-comment').getByRole('button');
  await expect(panelPin).toBeVisible();
  await expect(itemPin).toBeVisible();

  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.width = '620'; });
  await expect(panelPin).toBeHidden();
  await expect(itemPin).toBeHidden();

  await iframe.evaluate((frame: HTMLIFrameElement, comment) => {
    frame.contentWindow!.postMessage({ ...comment, type: 'od:comment-focus', requestId: 'open-nav-from-comment',
      anchorOffset: { x: comment.position.mx, y: comment.position.my } }, '*');
  }, comment);
  await expect(preview.locator('#sidebar')).toHaveClass('open');
  await expect(page.locator('output')).toHaveText('false');
  await expect(panelPin).toBeVisible();
  await expect(itemPin).toBeVisible();

  await preview.getByRole('button', { name: 'Close navigation' }).click();
  await expect(panelPin).toBeHidden();
  await expect(itemPin).toBeHidden();
  await iframe.evaluate((frame: HTMLIFrameElement) => { frame.width = '960'; });
  await expect(panelPin).toBeVisible();
  await expect(itemPin).toBeVisible();
});

test('comment pins line up with the preview content on each viewport resize', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="680" height="320"></iframe>');
  const iframe = page.locator('iframe');
  await iframe.evaluate((frame: HTMLIFrameElement, doc) => {
    function mountPins({ data, source }: MessageEvent) {
      if (source !== frame.contentWindow || data?.type !== 'od:comment-content-origins') return;
      window.removeEventListener('message', mountPins);
      frame.contentWindow!.postMessage({
        type: 'od:comment-pin-layer', pinSession: data.pinSession, scale: 1,
        markers: [
          { id: 'legacy', testId: 'resize-legacy-pin', label: 'Legacy comment',
            elementId: 'reference', selector: '#reference', mx: 12, my: 14 },
          { id: 'scoped', testId: 'resize-scoped-pin', label: 'Scoped comment',
            point: { x: 32, y: 85, containerSelector: '#panel' } },
        ],
      }, '*');
    }
    window.addEventListener('message', mountPins);
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body><style>
    #reference {position:absolute; right:24px; top:20px; width:40px; height:32px;}
    #panel {position:absolute; left:50%; top:30vh; width:170px; height:175px; overflow:auto;}
    </style>${style}<div id="reference" data-od-id="reference"></div>
    <section id="panel"><div style="height:400px">Panel</div></section>${script}</body></html>`);
  await expect(page.frameLocator('iframe').getByTestId('resize-scoped-pin')).toBeVisible();

  const measurements = await iframe.evaluate(async (frame: HTMLIFrameElement) => {
    const preview = frame.contentWindow!;
    const doc = frame.contentDocument!;
    const root = doc.querySelector('[data-od-comment-pin-layer]')!.shadowRoot!;
    const measure = (id: string, targetId: string, x: number, y: number) => {
      const marker = root.querySelector(`button[data-comment-id="${id}"]`)!.getBoundingClientRect();
      const target = doc.getElementById(targetId)!.getBoundingClientRect();
      return [marker.left + marker.width / 2 - target.left - x,
        marker.top + marker.height / 2 - target.top - y];
    };
    const results = [];
    for (const [width, height] of [[550, 360], [430, 280], [620, 420]]) {
      const resized = new Promise<number[][]>(resolve => {
        preview.addEventListener('resize', () => resolve([
          measure('legacy', 'reference', 12, 14),
          measure('scoped', 'panel', 32, 85),
        ]), { once: true });
      });
      frame.width = String(width);
      frame.height = String(height);
      results.push(await resized);
    }
    return results;
  });
  expect(measurements).toEqual(Array.from({ length: 3 }, () => [[0, 0], [0, 0]]));
});

test('background comments keep their scroll coordinates when a viewport narrows and pins are redrawn', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="680" height="320"></iframe>');
  const iframe = page.locator('iframe');
  await iframe.evaluate((frame: HTMLIFrameElement, doc) => {
    function mountPins({ data, source }: MessageEvent) {
      if (source !== frame.contentWindow || data?.type !== 'od:comment-content-origins') return;
      window.removeEventListener('message', mountPins);
      const base = { elementId: 'dom:#main', selector: '#main' };
      const markers = [
        { ...base, id: 'old-left', testId: 'old-left', mx: 180, my: 170, x: 280, y: 170,
          elementPoint: { x: 180 / 580, y: 170 / 320 } },
        { ...base, id: 'old-right', testId: 'old-right', mx: 470, my: 210, x: 570, y: 210,
          elementPoint: { x: 470 / 580, y: 210 / 320 } },
        { ...base, id: 'unscoped', testId: 'unscoped', mx: 200, my: 220, x: 300, y: 220,
          point: { x: 300, y: 220 } },
        { id: 'free', testId: 'free', point: { x: 220, y: 240, containerSelector: '#pane' } },
      ];
      function redraw(expanded = false) {
        frame.contentWindow!.postMessage({
          type: 'od:comment-pin-layer', pinSession: data.pinSession, scale: 1,
          markers: markers.map(marker => ({ ...marker, expanded })),
        }, '*');
      }
      frame.addEventListener('redraw-pins', () => redraw(true));
      redraw();
    }
    window.addEventListener('message', mountPins);
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body style="margin:0"><main id="main" style="margin-left:100px">
    <div id="pane" style="height:100vh;overflow:auto"><div id="content" style="height:800px">Content</div></div>
    </main>${style}${script}</body></html>`);
  const frame = page.frameLocator('iframe');
  await expect(frame.getByTestId('old-right')).toBeVisible();
  await iframe.evaluate((node: HTMLIFrameElement) => { node.width = '430'; });
  await expect(frame.getByTestId('old-right')).toBeHidden();
  await iframe.evaluate((node: HTMLIFrameElement) => {
    node.contentDocument!.getElementById('pane')!.scrollTop = 80;
    node.dispatchEvent(new Event('redraw-pins'));
  });
  await expect(frame.getByTestId('old-left').getByRole('button')).toHaveAttribute('aria-expanded', 'true');
  const point = (id: string) => frame.getByTestId(id).getByRole('button').evaluate(pin => {
    const rect = pin.getBoundingClientRect();
    const content = document.getElementById('content')!.getBoundingClientRect();
    return [rect.left + rect.width / 2 - content.left, rect.top + rect.height / 2 - content.top];
  });
  await expect.poll(async () => [await point('old-left'), await point('unscoped'), await point('free')])
    .toEqual([[180, 170], [200, 220], [220, 240]]);
  await expect(frame.getByTestId('old-right')).toBeHidden();
  await iframe.evaluate((node: HTMLIFrameElement) => { node.width = '680'; });
  await expect(frame.getByTestId('old-right')).toBeVisible();
  await expect.poll(() => point('old-right')).toEqual([470, 210]);
});

for (const [kind, action] of [
  ['dialog', 'click'], ['dialog', 'focus'], ['menu', 'click'], ['inline', 'click'],
  ['inline', 'focus'], ['page', 'click'], ['tab', 'click'], ['lazy tab', 'click'],
  ['nested disclosure', 'click'], ['linked menu', 'focus'], ['linked inline', 'focus'], ['late page', 'click'],
] as const) {
  test(`[P1] comments reopen a fading ${kind} triggered by ${action} despite focus moving inside`, async ({ page }) => {
    const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/, {
      initialCommentMode: true, artifactSourceRevision: '100:abcd',
    });
    const tab = kind === 'tab' || kind === 'lazy tab';
    const linked = kind.startsWith('linked');
    const trigger = '<button id="entry">Details</button>';
    const controls = tab ? `<div role="tablist">
        <button role="tab" id="first" aria-controls="home" aria-selected="true">Home</button>
        <button role="tab" id="entry" aria-controls="panel">Details</button>
      </div><div id="home" role="tabpanel">Welcome</div>`
      : kind === 'nested disclosure' ? `<button id="open">Open</button>
        <aside role="dialog" hidden>${trigger}<main></main></aside>`
      : linked ? '<button id="shift">Move focus</button><button id="entry" aria-controls="panel">Details</button>'
      : trigger;
    await page.setContent('<iframe width="500" height="320"></iframe><output></output>');
    await page.locator('iframe').evaluate((frame: HTMLIFrameElement, doc) => {
      window.addEventListener('message', ({ source, data }) => {
        if (source !== frame.contentWindow) return;
        const output = document.querySelector('output')!;
        if (data?.type === 'od:comment-target') {
          const steps: { action: string; trigger: { text: string } }[] = data.position.artifactAnchor?.display?.steps || [];
          output.value = steps.map(step => step.action + ':' + step.trigger.text).join('>') || 'missing opener';
          frame.addEventListener('load', () => {
            frame.contentWindow!.postMessage({ ...data, type: 'od:comment-focus', requestId: 'reopen' }, '*');
          }, { once: true });
          frame.srcdoc = doc;
        } else if (data?.type === 'od:comment-focus-result') {
          output.value += ':' + data.locationKind;
        }
      });
      frame.srcdoc = doc;
    }, `<!doctype html><body>
      ${controls}${kind === 'nested disclosure' ? '' : '<main></main>'}${style}
      <script>
        const main = document.querySelector('main');
        const entry = document.querySelector('#entry');
        const kind = '${kind}';
        if (kind === 'nested disclosure') document.querySelector('#open').onclick = () => document.querySelector('aside').hidden = false;
        if (${linked}) document.querySelector('#shift').onclick = () => entry.focus();
        const panel = document.createElement('section');
        panel.id = 'panel';
        panel.hidden = true;
        panel.innerHTML = '<button>Close</button><button>Next</button><p>Asset description</p>';
        if (${tab}) panel.role = 'tabpanel';
        if (kind === 'dialog') panel.role = 'dialog';
        if (kind.endsWith('menu')) panel.role = 'menu';
        if (kind === 'tab') main.append(panel);
        entry.on${action} = () => {
          panel.style.opacity = kind === 'late page' ? '1' : '0';
          panel.hidden = false;
          if (!panel.isConnected) main.append(panel);
          if (${tab}) {
            document.querySelector('#home').hidden = true;
            document.querySelector('#first').ariaSelected = 'false';
            entry.ariaSelected = 'true';
          }
          panel.querySelector('button').focus();
          panel.querySelectorAll('button')[1].focus();
          requestAnimationFrame(() => {
            panel.style.opacity = '1';
            if (kind.endsWith('page')) {
              panel.setAttribute('data-od-page-id', 'detail');
              panel.setAttribute('data-od-page-active', '');
              document.dispatchEvent(new Event('od:preview-page-change'));
            }
          });
        };
      </script>${script}</body>`);
    const frame = page.frameLocator('iframe');
    if (kind === 'nested disclosure') await frame.getByRole('button', { name: 'Open' }).click();
    const entry = frame.locator('#entry');
    await expect(entry).toBeVisible();
    if (action === 'click') await entry.click();
    else if (linked) await frame.locator('#shift').click();
    else await page.keyboard.press('Tab');
    await expect(frame.getByRole('button', { name: 'Next' })).toBeFocused();
    await expect(frame.locator('#panel')).toHaveCSS('opacity', '1');
    if (kind.endsWith('page')) await expect(frame.locator('#panel')).toHaveAttribute('data-od-page-active', '');
    await frame.locator('p').click({ modifiers: ['Alt'] });
    const prefix = kind === 'nested disclosure' ? 'click:Open>' : '';
    await expect(page.locator('output')).toHaveText(prefix + action + ':Details:exact');
    await expect(frame.locator('p')).toHaveAttribute('data-comment-anchor', /^auto_/);
  });
}

test('a free comment records its scroll area before that area overflows', async ({ page }) => {
  const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/);
  await page.setContent('<iframe width="500" height="320"></iframe><output></output>');
  await page.locator('iframe').evaluate((frame: HTMLIFrameElement, doc) => {
    window.addEventListener('message', ({ data, source }) => {
      if (source !== frame.contentWindow || data?.type !== 'od:comment-target') return;
      document.querySelector('output')!.value = JSON.stringify(data.position.contentPoint);
    });
    frame.addEventListener('load', () => {
      frame.contentWindow!.postMessage({ type: 'od:comment-mode', enabled: true }, '*');
    }, { once: true });
    frame.srcdoc = doc;
  }, `<!doctype html><html><body style="margin:0">
    <div id="pane" style="margin:30px 0 0 80px;width:300px;height:220px;overflow:auto;background:#e4e9ef">
      <div style="height:100px"></div>
    </div>${style}${script}</body></html>`);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('html[data-od-comment-mode]')).toHaveCount(1);
  await frame.locator('#pane').click({ position: { x: 70, y: 140 } });
  await expect(page.locator('output')).toHaveText(JSON.stringify({
    x: 70, y: 140, containerSelector: '#pane', documentPoint: { x: 150, y: 170 },
  }));
});

test('comment cards reveal their checkboxes on hover or keyboard focus and keep checked boxes visible', async ({ page }) => {
  await page.setContent(`
    <style>${COMMENT_APPEARANCE_CSS} .comment-card { position: relative; width: 240px; }</style>
    <button type="button" id="outside">Outside</button>
    ${['first', 'second'].map(id => `
      <article id="${id}" class="comment-card" data-comment-card>
        <p class="comment-card-copy">Comment</p>
        <span data-comment-card-actions data-comment-hover-actions>
          <input type="checkbox" aria-label="Select comment">
        </span>
      </article>
    `).join('')}
  `);
  const outside = page.locator('#outside');
  const first = page.locator('#first');
  const checkbox = first.getByRole('checkbox');
  const otherCheckbox = page.locator('#second').getByRole('checkbox');
  await outside.hover();
  await expect(checkbox).toHaveCSS('opacity', '0');
  await expect(checkbox).toHaveCSS('pointer-events', 'none');

  await first.hover();
  await expect(checkbox).toHaveCSS('opacity', '1');
  await expect(checkbox).toHaveCSS('pointer-events', 'auto');
  await expect(otherCheckbox).toHaveCSS('opacity', '0');
  await checkbox.click({ position: { x: 18, y: 6 } });
  await expect(checkbox).toBeChecked();
  await outside.click();
  await expect(checkbox).toHaveCSS('opacity', '1');

  await outside.press('Tab');
  await expect(checkbox).toBeFocused();
  await checkbox.press('Space');
  await expect(checkbox).not.toBeChecked();
  await expect(checkbox).toHaveCSS('opacity', '1');
  await checkbox.press('Tab');
  await expect(otherCheckbox).toBeFocused();
  await expect(otherCheckbox).toHaveCSS('opacity', '1');
  await expect(checkbox).toHaveCSS('opacity', '0');
});

test('presentation uses the comment panel surface behind its divider', async ({ page }) => {
  await page.setContent(`
    <style>${globalCss}${css('apps/web/src/styles/viewer/core.css')}${surfaceCss}</style>
    <section class="present-overlay">
      <div class="present-stage"><iframe title="Preview"></iframe></div>
      <div class="comment-side-dock">
        <aside class="comment-side-panel"><header class="comment-side-header">Comments</header></aside>
      </div>
    </section>
  `);

  const dock = page.locator('.comment-side-dock');
  const header = page.locator('.comment-side-header');
  const pixel = ({ data, width }: PNG, x: number, y: number) => {
    const offset = (y * width + x) * 4;
    return Array.from(data.subarray(offset, offset + 4));
  };
  for (const stacked of [false, true]) {
    await page.locator('.present-overlay').evaluate((overlay, narrow) => {
      overlay.classList.toggle('comment-preview-layer-side-dock-stacked', narrow);
    }, stacked);
    const divider = PNG.sync.read(await dock.screenshot({ scale: 'css' }));
    const panelHeader = PNG.sync.read(await header.screenshot({ scale: 'css' }));
    const dockEdge = stacked
      ? pixel(divider, Math.floor(divider.width / 2), 0)
      : pixel(divider, 0, Math.floor(divider.height / 2));
    expect(dockEdge).toEqual(pixel(panelHeader, Math.floor(panelHeader.width / 2), panelHeader.height - 1));
  }
});

test('excluding preview controls preserves ordinary button appearance and interactions', async ({ page }) => {
  const beforeExclusion = globalCss.replaceAll(':not(:where([data-preview-overlay-button]))', '');
  const variants = ['', 'ghost', 'subtle', 'primary-ghost', 'icon-btn'];
  const snapshots: unknown[][] = [];
  for (const stylesheet of [beforeExclusion, globalCss]) {
    await page.setContent(`<style>${stylesheet}</style><div id="outside" style="height:40px">Outside</div>
      ${variants.map((variant, index) => `<button type="button" id="ordinary-${index}" class="${variant}">Action</button>`).join('')}`);
    const values: unknown[] = [];
    for (let index = 0; index < variants.length; index++) {
      const button = page.locator(`#ordinary-${index}`);
      const capture = () => button.evaluate(async element => {
        getComputedStyle(element).backgroundColor;
        await Promise.all(element.getAnimations().map(animation => animation.finished));
        const style = getComputedStyle(element);
        return Object.fromEntries(['backgroundColor', 'color', 'borderTopColor', 'borderTopWidth',
          'height', 'paddingLeft', 'fontSize', 'fontWeight', 'transform'].map(property =>
          [property, style[property as keyof CSSStyleDeclaration]]));
      });
      await page.locator('#outside').hover();
      values.push(await capture());
      await button.hover();
      values.push(await capture());
      await page.mouse.down();
      values.push(await capture());
      await page.mouse.up();
      await page.locator('#outside').hover();
      await page.keyboard.press('Tab');
      await button.focus();
      values.push(await capture());
      await button.blur();
    }
    snapshots.push(values);
  }
  expect(snapshots[1]).toEqual(snapshots[0]);
});

// This bug needs Chromium's real :hover/:active cascade; jsdom click tests
// never enter those states. Load the real global and surface styles together.
for (const lateGlobals of [false, true]) {
  test(`preview controls keep their appearance through mouse and keyboard states (late globals: ${lateGlobals})`, async ({ page }, testInfo) => {
    await page.setContent(`
      ${lateGlobals ? `<style>${PREVIEW_OVERLAY_BUTTON_CSS}</style>` : ''}
      <style id="ordinary-button-rules">${globalCss}</style>
      ${lateGlobals ? '' : `<style>${PREVIEW_OVERLAY_BUTTON_CSS}</style>`}
      <style>${surfaceCss}
        body { margin: 0; padding: 40px; }
        .sample { display: block; height: 140px; width: 400px; margin-bottom: 20px; }
        .sample:not(.live-artifact-viewer) { position: relative; }
        .sample .present-stage { height: 100%; }
      </style>
      <div id="outside" style="width:30px;height:30px">Outside</div>
      <button id="ordinary" type="button">Ordinary button</button>
      <section class="sample present-overlay"><div class="present-stage"><div class="present-toolbar" data-preview-overlay-toolbar>
        <button id="presentation-exit" type="button" class="present-exit-btn" data-preview-overlay-button aria-label="Exit"></button>
        <button id="presentation" type="button" class="present-comment-toggle" data-preview-overlay-button aria-pressed="false">Comments 12</button>
      </div></div><aside class="comment-side-dock" hidden></aside></section>
      <section class="sample deliverablesSurface"><div data-preview-overlay-toolbar><button id="project" type="button" class="fullscreenExitButton" data-preview-overlay-button aria-pressed="false">Exit project</button></div></section>
      <section class="sample viewer live-artifact-viewer is-tab-present"><div data-preview-overlay-toolbar><button id="live" type="button" class="present-exit-btn" data-preview-overlay-button aria-pressed="false">Exit live</button></div></section>
      <section class="sample"><div class="toolbar" data-preview-overlay-toolbar><button id="new-tab" type="button" data-preview-overlay-button aria-pressed="false">New tab comments</button></div></section>
      <section class="sample ds-modal-stage-iframe"><div id="modal-controls" data-preview-overlay-toolbar>
        <button id="modal" type="button" class="ds-modal-stage-fullscreen" data-preview-overlay-button aria-label="Fullscreen"></button>
      </div></section>
    `);

    for (const id of ['presentation-exit', 'project', 'live', 'new-tab']) {
      const insets = await page.locator(`#${id}`).evaluate(button => {
        const control = button.getBoundingClientRect();
        const stage = button.parentElement!.parentElement!.getBoundingClientRect();
        return { top: control.top - stage.top, right: stage.right - control.right };
      });
      expect(insets).toEqual({ top: 40, right: 30 });
    }
    const exit = (await page.locator('#presentation-exit').boundingBox())!;
    const comment = (await page.locator('#presentation').boundingBox())!;
    expect(comment.y - (exit.y + exit.height)).toBe(8);
    expect(comment.x + comment.width).toBe(exit.x + exit.width);
    const modalInsets = await page.locator('#modal-controls').evaluate(controls => {
      const group = controls.getBoundingClientRect();
      const stage = controls.parentElement!.getBoundingClientRect();
      return { top: group.top - stage.top, right: stage.right - group.right };
    });
    expect(modalInsets).toEqual({ top: 40, right: 30 });

    await page.locator('#ordinary').hover();
    await expect(page.locator('#ordinary')).toHaveCSS('background-color', 'rgb(237, 237, 237)');

    for (const id of ['presentation', 'project', 'live', 'new-tab', 'modal']) {
      const button = page.locator(`#${id}`);
      await page.locator('#outside').hover();
      if (id === 'modal') {
        await page.locator('.ds-modal-stage-iframe').hover({ position: { x: 100, y: 70 } });
        await expect(page.locator('#modal-controls')).toHaveCSS('opacity', '1');
      }
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(button).toHaveCSS('border-top-width', '0px');
      await button.hover();
      expect(await button.evaluate(element => {
        const sheet = (document.querySelector('#ordinary-button-rules') as HTMLStyleElement).sheet!;
        return Array.from(sheet.cssRules)
          .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
          .filter(rule => rule.selectorText.includes('button') && element.matches(rule.selectorText))
          .map(rule => rule.selectorText);
      })).toEqual([]);
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await page.mouse.down();
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(button).toHaveCSS('transform', 'none');
      await page.mouse.up();
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await button.evaluate(element => element.setAttribute('aria-pressed', 'true'));
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await page.locator('#outside').hover();
      await expect(button).toHaveCSS('background-color', 'rgb(53, 53, 53)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      await button.evaluate(element => element.setAttribute('aria-pressed', 'false'));
      await page.keyboard.press('Tab');
      await button.focus();
      await expect(button).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
      await expect(button).toHaveCSS('color', 'rgb(255, 255, 255)');
      if (id === 'modal') await expect(page.locator('#modal-controls')).toHaveCSS('opacity', '1');
      await button.blur();
    }
    await page.locator('.present-stage').hover({ position: { x: 100, y: 70 } });
    await expect(page.locator('#presentation')).toHaveCSS('background-color', 'rgba(53, 53, 53, 0.7)');
    await page.screenshot({ path: testInfo.outputPath('preview-controls-default.png') });

    if (!lateGlobals) {
      await page.setViewportSize({ width: 640, height: 640 });
      const dock = page.locator('.present-overlay .comment-side-dock');
      await dock.evaluate(element => {
        const overlay = element.parentElement!;
        overlay.classList.add('comment-preview-layer-side-dock-stacked');
        overlay.style.height = '420px';
        overlay.style.display = 'flex';
        element.style.height = '220px';
        element.removeAttribute('hidden');
      });
      await expect(dock).toHaveCSS('border-top-width', '1px');
      const dockBounds = (await dock.boundingBox())!;
      const stageBounds = (await page.locator('.present-stage').boundingBox())!;
      expect(dockBounds.y).toBe(stageBounds.y + stageBounds.height);
    }
  });
}
