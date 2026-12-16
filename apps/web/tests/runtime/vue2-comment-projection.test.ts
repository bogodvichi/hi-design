// @vitest-environment jsdom

import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { semanticAnchorId } from '@open-design/preview-comments/selection';
import { buildSrcdoc } from '../../src/runtime/srcdoc';

it('binds local Vue 2 comment targets before mount and projects updated business keys', async () => {
  const html = `<!doctype html><html><head>
    <script src="./vendor/vue.min.js"></script>
  </head><body><section data-comment-table-key="inventory">
    <span :data-comment-row-key="row.code" :data-comment-col-key="column.key"></span>
  </section></body></html>`;
  const preview = new JSDOM(buildSrcdoc(html, { selectionBridge: true }), { runScripts: 'outside-only' });
  try {
    const doc = preview.window.document;
    const bridge = doc.querySelector('script[data-od-vue-comment-projection]');
    expect(bridge?.previousElementSibling?.getAttribute('src')).toBe('./vendor/vue.min.js');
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
