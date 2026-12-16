import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { clusterTest as test, expect } from '@/playwright/suite';
import { buildPreviewSandboxShim } from '../../packages/contracts/src/runtime/preview-sandbox-shim.ts';
import { buildPreviewSelectionBridge } from '../../packages/preview-comments/src/selection.ts';

for (const version of [2, 3]) for (const shareReview of [false, true]) {
  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} replays comments with missing or stale section fragments`, async ({ page }) => {
    const runtime = version === 2 ? createRequire(import.meta.url).resolve('vue2/dist/vue.min.js')
      : createRequire(new URL('../../apps/daemon/package.json', import.meta.url)).resolve('vue/dist/vue.global.prod.js');
    const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/, {
      initialCommentMode: true, shareReview, artifactSourceRevision: '100:abcd',
    });
    const doc = `<!doctype html><head>${buildPreviewSandboxShim()}${style}</head><body>
      <div id="app">
        <header><a href="#gallery" @click.prevent="detail = false">Browse</a></header>
        <main>
          <section v-if="!detail" key="list" id="gallery">
            <h1>Gallery</h1>
            <a href="#/item" @click.prevent="detail = true">Details</a>
            <button @click="$refs.preview.showModal()">Inspect</button>
          </section>
          <section v-else key="item"><h1>Item</h1><p>Item details</p></section>
        </main>
        <dialog ref="preview"><h2>Image</h2><p>Preview result</p></dialog>
      </div>
      <script>${await readFile(runtime, 'utf8')}</script>
      <script>
        const options = { data() { return { detail: false }; } };
        ${version === 2 ? "new Vue(options).$mount('#app')" : "Vue.createApp(options).mount('#app')"}
      </script>${script}`;
    await page.setContent('<iframe sandbox="allow-scripts" width="600" height="400"></iframe>');
    const iframe = page.locator('iframe');
    const frame = page.frameLocator('iframe');
    const reload = () => iframe.evaluate((el: HTMLIFrameElement, html) => new Promise<void>(resolve => {
      el.onload = () => resolve();
      el.srcdoc = html;
    }), doc);
    const receive = (type: string) => page.evaluate(type => new Promise(resolve => {
      function listener(event: MessageEvent) {
        if (event.data?.type !== type) return;
        window.removeEventListener('message', listener);
        resolve(event.data);
      }
      window.addEventListener('message', listener);
    }), type);
    async function capture(text: string) {
      const target = receive('od:comment-target');
      await frame.getByText(text, { exact: true }).click({ modifiers: ['Alt'] });
      return await target as { position: { anchorId: string; artifactAnchor: { display: { view: { hash: string } } } } };
    }
    async function focus(comment: Awaited<ReturnType<typeof capture>>) {
      const result = receive('od:comment-focus-result');
      await iframe.evaluate((el: HTMLIFrameElement, data) => el.contentWindow!.postMessage({
        ...data, type: 'od:comment-focus', requestId: data.position.anchorId, commentId: data.position.anchorId,
      }, '*'), comment);
      return result;
    }

    await reload();
    await frame.getByText('Details', { exact: true }).click();
    const item = await capture('Item details');
    expect(item.position.artifactAnchor.display.view.hash).toBe('');
    await reload();
    await frame.getByText('Browse').click();
    await frame.getByText('Inspect').click();
    const preview = await capture('Preview result');
    expect(preview.position.artifactAnchor.display.view.hash).toBe('#gallery');

    await reload();
    await expect(focus(item)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(focus(preview)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('dialog[open] p')).toHaveAttribute('data-comment-anchor', preview.position.anchorId);

    await reload();
    await frame.getByText('Browse').click();
    await expect(focus(item)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('main p')).toHaveAttribute('data-comment-anchor', item.position.anchorId);
    await expect(frame.locator('body').evaluate(() => location.hash)).resolves.toBe('#gallery');

    await reload();
    await frame.locator('body').evaluate(() => { location.hash = '#/other'; });
    await expect(focus(item)).resolves.toMatchObject({ hidden: true });
    await expect(frame.locator('main p')).toHaveText('Item details');
    await expect(frame.locator('main p')).not.toHaveAttribute('data-comment-anchor', item.position.anchorId);
  });
}
