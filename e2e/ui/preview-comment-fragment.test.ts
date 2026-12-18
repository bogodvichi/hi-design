import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { Locator, Page } from '@playwright/test';
import { clusterTest as test, expect } from '@/playwright/suite';
import { normalizePreviewCommentMarker, type PreviewCommentArtifactAnchor } from '../../packages/contracts/src/api/comments.ts';
import { buildPreviewSandboxShim } from '../../packages/contracts/src/runtime/preview-sandbox-shim.ts';
import { buildPreviewSelectionBridge } from '../../packages/preview-comments/src/selection.ts';

for (const version of [2, 3]) for (const shareReview of [false, true]) {
  async function setup(page: Page, template: string, beforeBridge = '') {
    const runtime = version === 2 ? createRequire(import.meta.url).resolve('vue2/dist/vue.min.js')
      : createRequire(new URL('../../apps/daemon/package.json', import.meta.url)).resolve('vue/dist/vue.global.prod.js');
    const { script, style } = buildPreviewSelectionBridge(/^[a-z0-9-]+$/, {
      initialCommentMode: true, shareReview, artifactSourceRevision: '100:abcd',
    });
    const doc = `<!doctype html><head>${buildPreviewSandboxShim()}${style}</head><body>
      <div id="app">
        ${template}
      </div>
      <script>${await readFile(runtime, 'utf8')}</script>
      <script>
        const options = {
          data() { return { detail: false, ready: false }; },
          methods: {
            openResource() {
              this.detail = true;
              requestAnimationFrame(() => { this.ready = true; });
            }
          }
        };
        const app = ${version === 2 ? "new Vue(options).$mount('#app')" : "Vue.createApp(options).mount('#app')"};
        ${beforeBridge}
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
    async function capture(item: string | Locator) {
      const element = typeof item === 'string' ? frame.getByText(item, { exact: true }) : item;
      const target = receive('od:comment-target');
      await element.click({ modifiers: ['Alt'] });
      const comment = await target as { position: unknown };
      const position = normalizePreviewCommentMarker(comment.position);
      expect(position.anchorId).toBeDefined();
      return { ...comment, position: position as { anchorId: string; artifactAnchor: PreviewCommentArtifactAnchor & Required<Pick<PreviewCommentArtifactAnchor, 'display'>> } };
    }
    async function focus(comment: Awaited<ReturnType<typeof capture>>, homeOnly = false) {
      const result = receive('od:comment-focus-result');
      await iframe.evaluate((el: HTMLIFrameElement, data) => el.contentWindow!.postMessage({
        ...data, type: 'od:comment-focus', requestId: data.position.anchorId, commentId: data.position.anchorId,
      }, '*'), { ...comment, homeOnly });
      return result;
    }

    return { frame, reload, capture, focus, receive };
  }

  for (const action of ['click', 'pointerdown']) {
    test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} attributes document navigation to ${action}`, async ({ page }) => {
      const { frame, reload, capture, focus } = await setup(page, `
        <a href="#records" @click.prevent>Records</a>
        <main v-if="detail"><p>Selected record</p></main>`, `
        document.addEventListener('${action}', event => {
          if (!event.target.closest('a')) return;
          event.preventDefault();
          app.detail = true;
          location.hash = '#records';
        }, true);`);
      await reload();
      await frame.getByText('Records').click();
      const record = await capture('Selected record');
      expect(record.position.artifactAnchor.display.steps).toMatchObject([{ action, view: { hash: '#records' } }]);
      await reload();
      await expect(focus(record)).resolves.toMatchObject({ locationKind: 'exact' });
      await expect(frame.locator('main p')).toHaveAttribute('data-comment-anchor', record.position.anchorId);
      if (action === 'click') {
        // Older captures attributed the same link navigation to pointerdown.
        record.position.artifactAnchor.display.steps[0]!.action = 'pointerdown';
        await reload();
        const start = Date.now();
        await expect(focus(record)).resolves.toMatchObject({ locationKind: 'exact' });
        await expect(frame.locator('main p')).toHaveAttribute('data-comment-anchor', record.position.anchorId);
        const elapsed = Date.now() - start;
        const repeated = await capture('Selected record');
        expect(repeated.position.artifactAnchor.display.steps[0]!.action).toBe('click');
        expect(elapsed).toBeLessThan(1200);
      }
    });
  }

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} matches rendered targets within a boxless scope`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <ul><li style="display:contents">
        <button style="display:contents">Support</button>
        <button style="content-visibility:hidden">Support</button>
        <button>Support</button>
        <div style="opacity:0"><button>Support</button></div>
      </li></ul>`);
    await reload();
    const target = frame.locator('li > button').last();
    const comment = await capture(target);
    expect(comment.position.artifactAnchor.scope?.tag).toBe('li');
    await reload();
    await expect(focus(comment)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(target).toHaveAttribute('data-comment-anchor', comment.position.anchorId);
    await expect(frame.locator('[data-comment-anchor]')).toHaveCount(1);
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} cold replays a newly tagged drawer without cache`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <button @click="detail = true">Show image</button>
      <aside v-if="detail" role="dialog"><p>Image details</p></aside>`);
    await reload();
    await frame.getByText('Show image').click();
    const captured = await capture('Image details');
    expect(captured.position.artifactAnchor.display.steps[0]?.trigger.text).toBe('Show image');
    await reload();
    await expect(focus(JSON.parse(JSON.stringify(captured)))).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('aside p')).toHaveAttribute('data-comment-anchor', captured.position.anchorId);
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} verifies the rendered opener and popup field without checkVisibility`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <button @click="$refs.popup.showModal()">Inspect</button>
      <dialog ref="popup"><h2>Report</h2><p>Selected field</p></dialog>`,
      'Object.defineProperty(Element.prototype, "checkVisibility", { value: undefined });');
    await reload();
    await frame.getByText('Inspect').click();
    const field = await capture('Selected field');
    await reload();
    await frame.locator('#app').evaluate(root => {
      root.insertAdjacentHTML('beforeend', '<button style="display:contents">Inspect</button>');
      root.querySelector('dialog')!.insertAdjacentHTML('afterbegin', '<p style="display:contents">Selected field</p>');
    });
    await expect(focus(field)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('dialog p').last()).toHaveAttribute('data-comment-anchor', field.position.anchorId);
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} restores a collapsed branch beside native filters`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <aside>
        <button aria-label="Expand team" aria-controls="team" :aria-expanded="String(detail)" @click="detail = !detail">Team</button>
        <div style="display:contents">
          <ul id="team" :hidden="!detail"><li><button @click="ready = true">Support</button></li></ul>
        </div>
      </aside>
      <select><option>All</option><option>Active</option></select>
      <p v-if="ready">Unexpected selection</p>`);
    await reload();
    await frame.getByRole('button', { name: 'Expand team' }).click();
    const comment = await capture('Support');
    expect(comment.position.artifactAnchor.display?.steps).toMatchObject([
      { action: 'click', trigger: { text: 'Expand team' }, container: { tag: 'ul', text: 'Support' } },
    ]);
    for (const mode of ['new', 'legacy', 'legacy home']) {
      if (mode === 'legacy') delete (comment.position.artifactAnchor as PreviewCommentArtifactAnchor).display;
      await reload();
      await expect(focus(comment, mode === 'legacy home')).resolves.toMatchObject({ locationKind: 'exact' });
      await expect(frame.getByText('Support')).toHaveAttribute('data-comment-anchor', comment.position.anchorId);
      await expect(frame.locator('p')).toHaveCount(0);
    }
    await reload();
    await frame.locator('aside').evaluate(aside => {
      aside.insertAdjacentHTML('beforeend', '<button aria-controls="team" aria-expanded="false">Other</button>');
      aside.addEventListener('click', () => aside.dataset.clicked = 'true', true);
    });
    await expect(focus(comment)).resolves.not.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('aside')).not.toHaveAttribute('data-clicked', 'true');
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} restores a native table opener from a different page`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <main v-if="ready"><h1>Report</h1><p>Report content</p></main>
      <section v-else>
        <table><tbody><tr><td>
          <span v-if="detail">Other record</span>
          <a v-else href="#report" @click="ready = true">Open report</a>
        </td></tr></tbody></table>
        <nav>
          <button :aria-current="!detail ? 'page' : null" @click="detail = false">1</button>
          <button :aria-current="detail ? 'page' : null" @click="detail = true">2</button>
        </nav>
      </section>`);
    await reload();
    await frame.getByText('Open report').click();
    const report = await capture('Report content');
    const step = report.position.artifactAnchor.display.steps[0]!;
    expect(step.table?.row).toMatchObject({ page: 1, cells: ['Open report'] });
    for (const legacy of [false, true]) {
      if (legacy) delete step.table;
      await reload();
      await frame.getByText('2', { exact: true }).click();
      await expect(focus(report)).resolves.toMatchObject({ locationKind: 'exact' });
      await expect(frame.locator('main p')).toHaveAttribute('data-comment-anchor', report.position.anchorId);
      const repeated = await capture('Report content');
      expect(repeated.position.artifactAnchor.display.steps[0]!.table?.row.page).toBe(1);
    }
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} restores native table rows and cells on their own page`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <section>
        <table><tbody>
          <tr style="cursor:pointer" @click="ready = true"><td>{{ detail ? 'Library' : 'Team' }}</td><td>12</td></tr>
          <tr><td><time>{{ detail ? 'Tuesday' : 'Monday' }}</time></td><td>15</td></tr>
        </tbody></table>
        <nav aria-label="Pages">
          <button data-page="1" :aria-current="!detail ? 'page' : null" @click="detail = false">1</button>
          <button data-page="2" :aria-current="detail ? 'page' : null" @click="detail = true">2</button>
        </nav>
      </section>
      <aside v-if="ready">Unexpected row click</aside>`);
    await reload();
    await frame.getByText('2', { exact: true }).click();
    const row = await capture('Library');
    expect(row.position.artifactAnchor).toMatchObject({
      target: { tag: 'tr' }, row: { cells: ['Library', '12'], page: 2 },
    });
    const cell = await capture('Tuesday');
    expect(cell.position.artifactAnchor).toMatchObject({ target: { tag: 'time' }, row: { column: 0, page: 2 } });
    for (const comment of [row, cell]) {
      await reload();
      await frame.locator('nav').evaluate(nav => {
        nav.insertAdjacentHTML('beforeend', '<button style="display:contents">2</button>');
      });
      await expect(focus(comment)).resolves.toMatchObject({ locationKind: 'exact' });
      await expect(frame.locator('nav [aria-current]')).toHaveText('2');
      await expect(frame.locator(comment.position.artifactAnchor.target.tag + '[data-comment-anchor]'))
        .toHaveAttribute('data-comment-anchor', comment.position.anchorId);
      await expect(frame.locator('aside')).toHaveCount(0);
    }
    // Identical unkeyed rows on different pages must not be interchangeable.
    await reload();
    await frame.locator('td').first().evaluate(el => { el.textContent = 'Library'; });
    await expect(focus(row)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('nav [aria-current]')).toHaveText('2');
    await reload();
    await frame.locator('nav').evaluate(nav => {
      nav.after(nav.cloneNode(true));
      document.addEventListener('click', () => document.body.dataset.clicked = 'true', true);
    });
    await expect(focus(row)).resolves.not.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('body')).not.toHaveAttribute('data-clicked', 'true');
    delete row.position.artifactAnchor.row;
    await reload();
    await expect(focus(row)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('tr[data-comment-anchor]')).toContainText('Library');
    const repeated = await capture('Library');
    expect(repeated.position.anchorId).toBe(row.position.anchorId);
    expect(repeated.position.artifactAnchor.row).toMatchObject({ cells: ['Library', '12'], page: 2 });
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} replays comments with missing or stale section fragments`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
        <header><a href="#gallery" @click.prevent="detail = false">Browse</a></header>
        <main>
          <section v-if="!detail" key="list" id="gallery">
            <h1>Gallery</h1>
            <a href="#/item" @click.prevent="detail = true">Details</a>
            <button @click="$refs.preview.showModal()">Inspect</button>
          </section>
          <section v-else key="item"><h1>Item</h1><p>Item details</p></section>
        </main>
        <dialog ref="preview"><h2>Image</h2><p>Preview result</p></dialog>`);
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

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} shows saved pins when the default tab gains its fragment`, async ({ page }) => {
    const { frame, reload, capture, receive } = await setup(page, `
      <main><h1>Device details</h1>
        <div role="tablist">
          <button role="tab" id="summary" data-route="overview" aria-controls="metrics"
            :aria-selected="!detail" @click="detail = false">Overview</button>
          <button role="tab" id="network" data-route="network" aria-controls="addresses"
            :aria-selected="detail" @click="detail = true">Network</button>
        </div>
        <section role="tabpanel" id="metrics" aria-labelledby="summary" v-show="!detail"><p>CPU usage</p></section>
        <section role="tabpanel" id="addresses" aria-labelledby="network" v-show="detail"><p>IP address</p></section>
      </main>`, `for (const tab of document.querySelectorAll('[role="tab"]')) {
        tab.addEventListener('click', () => { location.hash = tab.dataset.route; });
      }`);
    await reload();
    const saved = await capture('CPU usage');
    expect(saved.position.artifactAnchor.view.hash).toBe('');
    await reload();
    await frame.getByText('Network').click();
    await expect(frame.getByText('IP address')).toBeVisible();
    await frame.getByText('Overview').click();
    await expect(frame.getByText('CPU usage')).toBeVisible();
    await expect(frame.locator('body').evaluate(() => location.hash)).resolves.toBe('#overview');

    const reopened = receive('od:comment-visibility');
    await page.locator('iframe').evaluate((el: HTMLIFrameElement, comment) => el.contentWindow!.postMessage({
      type: 'od:comment-watch-anchors', targetScope: 'watched', comments: [{ ...comment, id: 'cpu' }],
    }, '*'), saved);
    await expect(reopened).resolves.toMatchObject({ hiddenCommentIds: [] });
    await expect(frame.getByText('CPU usage')).toHaveAttribute('data-comment-anchor', saved.position.anchorId);

    const unrelated = receive('od:comment-visibility');
    await frame.locator('body').evaluate(() => { location.hash = '#other'; });
    await expect(unrelated).resolves.toMatchObject({ hiddenCommentIds: ['cpu'] });
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} captures the rendered home before hashless navigation`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <div v-if="!ready" @mouseenter="ready = true">Loading</div>
      <div v-else>
        <nav>
          <a href="#/events" :aria-current="!detail ? 'page' : null" @click.prevent="detail = false">Events</a>
          <button :aria-current="detail ? 'page' : null" @click="detail = true">Resources</button>
        </nav>
        <main>
          <p v-if="detail">Resource row</p>
          <button v-else @click="$refs.preview.showModal()">Filter</button>
        </main>
        <dialog ref="preview"><h2>Filter</h2><p>Event options</p></dialog>
      </div>`);
    await reload();
    await frame.getByText('Loading').hover();
    await frame.getByText('Resources').click();
    const resource = await capture('Resource row');
    expect(resource.position).toMatchObject({
      homePoint: { view: { hash: '', landmark: 'Events' } },
      artifactAnchor: { display: { view: { hash: '', landmark: 'Resources' } } },
    });

    await reload();
    await frame.getByText('Loading').hover();
    await frame.getByRole('button', { name: 'Filter' }).click();
    const filter = await capture('Event options');
    expect(filter.position.artifactAnchor.display).toMatchObject({
      steps: [
        { kind: 'view', action: 'click', trigger: { text: 'Events' } },
        { kind: 'dialog', action: 'click', trigger: { text: 'Filter' } },
      ],
    });
    await reload();
    await frame.getByText('Loading').hover();
    await expect(focus(resource)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(focus(filter)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('dialog[open] p')).toHaveAttribute('data-comment-anchor', filter.position.anchorId);
    await expect(frame.locator('body').evaluate(() => location.hash)).resolves.toBe('');
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} keeps the hashless navigation step through an empty render`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <nav><button :aria-current="!detail ? 'page' : null" @click="detail = false">Events</button></nav>
      <main>
        <button v-if="!detail" @click="openResource">Open resource</button>
        <section v-else-if="ready"><h1>Resources</h1><p>Resource row</p></section>
      </main>`);
    await reload();
    await frame.getByText('Open resource').click();
    const resource = await capture('Resource row');
    expect(resource.position).toMatchObject({
      homePoint: { view: { landmark: 'Events' } },
      artifactAnchor: { display: { steps: [
        { kind: 'view', trigger: { text: 'Events' }, view: { hash: '', landmark: 'Events' } },
        { kind: 'view', trigger: { text: 'Open resource' }, view: { hash: '', landmark: 'Resources' } },
      ] } },
    });
    await reload();
    await expect(focus(resource)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.locator('main p')).toHaveAttribute('data-comment-anchor', resource.position.anchorId);
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} resolves remounted filter fields after hashless navigation`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <nav>
        <button :aria-current="!detail ? 'page' : null" @click="detail = false">Events</button>
        <button :aria-current="detail ? 'page' : null" @click="detail = true">Resources</button>
      </nav>
      <button v-if="!detail" @click="$refs.preview.showModal()">Filter</button>
      <dialog ref="preview"><h2>Filter</h2><input id="h-id-201-1" placeholder="Event name"></dialog>`);
    await reload();
    await frame.getByRole('button', { name: 'Filter' }).click();
    const field = frame.getByPlaceholder('Event name');
    const saved = await capture(field);
    expect(saved.position.artifactAnchor).toMatchObject({ target: { tag: 'input', placeholder: 'Event name' } });
    expect(JSON.stringify(saved.position.artifactAnchor)).not.toContain('h-id-201-1');
    for (const scenario of ['new', 'legacy', 'ambiguous']) {
      await reload();
      await field.evaluate(el => { el.id = 'h-id-933-9'; });
      if (scenario === 'ambiguous') {
        await field.evaluate(el => el.insertAdjacentHTML('afterend', '<input id="h-id-933-10" placeholder="Other">'));
      }
      await frame.getByText('Resources').click();
      const comment = structuredClone(saved);
      if (scenario !== 'new') {
        const target = comment.position.artifactAnchor.target;
        target.key = { attribute: 'id', value: 'h-id-201-1' };
      }
      if (scenario === 'ambiguous') {
        await expect(focus(comment)).resolves.not.toMatchObject({ locationKind: 'exact' });
        await expect(frame.locator('dialog input[data-comment-anchor]')).toHaveCount(0);
        continue;
      }
      await expect(focus(comment)).resolves.toMatchObject({ locationKind: 'exact' });
      await expect(field).toHaveAttribute('data-comment-anchor', saved.position.anchorId);
    }
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} records hashless navigation when tabs update an external table`, async ({ page }) => {
    const { frame, reload, capture, focus } = await setup(page, `
      <nav><button aria-current="page" @click="detail = false">Records</button></nav>
      <div role="tablist">
        <button id="tab-a" role="tab" :tabindex="detail ? -1 : 0" :class="{'is-active': !detail}" @click="detail = false">A</button>
        <button id="tab-b" role="tab" :tabindex="detail ? 0 : -1" :class="{'is-active': detail}" @click="detail = true">B</button>
      </div>
      <div style="display:none">
        <div id="pane-a" role="tabpanel" v-show="!detail"></div>
        <div id="pane-b" role="tabpanel" v-show="detail"></div>
      </div>
      <table><tbody><tr data-row-key="item"><td><span>{{ detail ? 'Second row' : 'First row' }}</span></td></tr></tbody></table>`);
    await reload();
    await frame.locator('#tab-b').click();
    const item = await capture('Second row');
    expect(item.position.artifactAnchor.display).toMatchObject({
      view: { tabs: ['tab-b'] }, steps: [{ trigger: { text: 'Records' } }, { trigger: { text: 'B' } }],
    });
    await reload();
    await expect(focus(item)).resolves.toMatchObject({ locationKind: 'exact' });
    await expect(frame.getByText('Second row')).toHaveAttribute('data-comment-anchor', item.position.anchorId);
  });

  test(`[P1] Vue ${version} ${shareReview ? 'share' : 'client'} rejects ambiguous hashless navigation entries`, async ({ page }) => {
    const { frame, reload, capture } = await setup(page, `
      <nav><button aria-current="page">Events</button><button aria-current="page">Resources</button></nav>
      <button @click="$refs.preview.showModal()">Filter</button>
      <dialog ref="preview"><h2>Filter</h2><p>Event options</p></dialog>`);
    await reload();
    await frame.getByRole('button', { name: 'Filter' }).click();
    const filter = await capture('Event options');
    expect(filter.position.artifactAnchor.display).toMatchObject({
      steps: [{ kind: 'dialog', trigger: { text: 'Filter' } }],
    });
  });
}
