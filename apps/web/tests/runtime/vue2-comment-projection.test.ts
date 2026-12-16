// @vitest-environment jsdom

import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { semanticAnchorId } from '@open-design/preview-comments/selection';
import { buildSrcdoc } from '../../src/runtime/srcdoc';

it('projects the fixed cell only in the mounted copy when the column and wrappers are renamed', async () => {
  const html = `<script src="./vendor/vue.min.js"></script><section data-comment-table-key="books">
    <custom-column fixed="right"><span data-comment-row-key="b42" data-comment-col-key="title"></span></custom-column>
    <table><tbody><tr><td></td></tr></tbody></table><table><tbody><tr><td></td></tr></tbody></table>
  </section>`;
  const { window } = new JSDOM(buildSrcdoc(html, { selectionBridge: true }), { runScripts: 'outside-only' });
  try {
    const doc = window.document;
    const directive = vi.fn();
    window.Vue = { version: '2.7.16', directive };
    window.eval(doc.querySelector('script[data-od-vue-comment-projection]')!.textContent!);
    const span = doc.querySelector('span')!;
    expect(span.getAttribute('v-od-preview-comment-anchor')).toBe('"right"');
    const cells = Array.from(doc.querySelectorAll('td'), (td, i) => {
      const body = td.closest('table')!;
      Object.assign(body, { __vue__: { $el: body, $props: { fixed: i ? 'right' : undefined } } });
      const cell = td.appendChild(span.cloneNode(true)) as HTMLElement;
      directive.mock.calls[0]![1].inserted(cell, { value: 'right' });
      return cell;
    });
    await Promise.resolve();
    expect(cells[0]!.hasAttribute('data-comment-anchor')).toBe(false);
    expect(cells[1]!.getAttribute('data-comment-anchor')).toBe(semanticAnchorId({
      tableKey: 'books', rowKey: 'b42', colKey: 'title',
    }));
  } finally { window.close(); }
});

it.each(['vue.min.js', 'vue.2.7.min.js', 'bundle.min.js'])('binds local Vue 2 comment targets before mount in %s', async filename => {
  const html = `<!doctype html><html><head>
    <script src="./vendor/${filename}"></script>
  </head><body><section data-comment-table-key="inventory">
    <span :data-comment-row-key="row.code" :data-comment-col-key="column.key"></span>
  </section></body></html>`;
  const preview = new JSDOM(buildSrcdoc(html, { selectionBridge: true }), { runScripts: 'outside-only' });
  try {
    const doc = preview.window.document;
    const bridge = doc.querySelector('script[data-od-vue-comment-projection]');
    expect(bridge?.previousElementSibling?.getAttribute('src')).toBe('./vendor/' + filename);
    const span = doc.querySelector('span')!;
    expect(span.getAttribute('v-od-preview-comment-anchor')).toBe('');
    const directive = vi.fn();
    preview.window.Vue = { version: '3.5.0', directive };
    preview.window.eval(bridge!.textContent!);
    expect(directive).not.toHaveBeenCalled();
    preview.window.Vue.version = '2.7.16';
    preview.window.eval(bridge!.textContent!);
    expect(directive).toHaveBeenCalledWith('od-preview-comment-anchor', expect.objectContaining({
      inserted: expect.any(Function), componentUpdated: expect.any(Function),
    }));
    const hooks = directive.mock.calls[0]![1];
    span.setAttribute('data-comment-row-key', 'B-19');
    span.setAttribute('data-comment-col-key', 'capacity');
    hooks.inserted(span, {});
    await Promise.resolve();
    expect(span.getAttribute('data-comment-anchor')).toBe(semanticAnchorId({
      tableKey: 'inventory', rowKey: 'B-19', colKey: 'capacity',
    }));
    span.setAttribute('data-comment-row-key', 'B-21');
    hooks.componentUpdated(span, {});
    await Promise.resolve();
    expect(span.getAttribute('data-comment-anchor')).toBe(semanticAnchorId({
      tableKey: 'inventory', rowKey: 'B-21', colKey: 'capacity',
    }));
    span.removeAttribute('data-comment-row-key');
    hooks.componentUpdated(span, {});
    await Promise.resolve();
    expect(span.hasAttribute('data-comment-anchor')).toBe(false);

    span.removeAttribute('data-comment-project-anchor');
    span.setAttribute('data-comment-row-key', 'B-21');
    hooks.componentUpdated(span, {}, { data: { directives: [{ name: 'comment-cell' }] } });
    await Promise.resolve();
    expect(span.hasAttribute('data-comment-anchor')).toBe(false);
  } finally {
    preview.window.close();
  }
});
