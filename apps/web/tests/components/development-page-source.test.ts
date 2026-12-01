import { describe, expect, it } from 'vitest';
import { developmentPageEntries, developmentPageHash, embeddedTemplateRange } from '../../src/components/development-page-source';

describe('development page editor source', () => {
  it('opens a directly served HTML file in a task without a package manifest', () => {
    const paths = new Set(['index.html', 'source/template.html', 'source/app.css']);
    expect(developmentPageEntries(paths, 'http://127.0.0.1:13080/?demo=1').entries).toEqual(['index.html']);
    expect(developmentPageEntries(paths, 'http://127.0.0.1:13080/some-other-page').entries).toEqual([]);
  });

  it('keeps the Vue entry in a nested app when the current URL is a client route', () => {
    const paths = new Set(['app/index.html', 'app/package.json', 'app/src/App.vue']);
    const result = developmentPageEntries(paths, 'http://127.0.0.1:13080/orders');
    expect(result.entries).toEqual(['app/index.html']);
    expect(result.vue.has('app/index.html')).toBe(true);
  });

  it('opens the live service route in the standalone editor preview', () => {
    expect(developmentPageHash('http://127.0.0.1:13080/charging-spaces?station=7')).toBe('#/charging-spaces?station=7');
    expect(developmentPageHash('http://127.0.0.1:13080/app/#/charging-stations')).toBe('#/charging-stations');
  });

  it('maps an edited template back into its compiled shell without replacing the runtime', () => {
    const fragment = '<main id="app">Before</main>\n<script type="text/x-template" id="detail"><button>Open</button></script>';
    const html = `<html><head></head><body>${fragment}\n<script>boot()</script></body></html>`;
    const draft = fragment.replace('Before', 'After');
    for (const source of [fragment, draft]) {
      const range = embeddedTemplateRange(html, source)!;
      expect(html.slice(range.start, range.end)).toBe(fragment);
      expect(html.slice(range.end)).toMatch(/^\n<script>boot\(\)<\/script>/);
    }
  });

  it('refuses to map ambiguous or separated anchors in a stale template', () => {
    const fragment = '<main id="app">After</main><script type="text/x-template" id="detail"></script>';
    expect(embeddedTemplateRange('<html><body><main id="app">Before</main><script>boot()</script><script type="text/x-template" id="detail"></script></body></html>', fragment)).toBeNull();
    expect(embeddedTemplateRange('<html><body><main id="app">Before</main><script type="text/x-template" id="detail"></script><main id="app">Duplicate</main></body></html>', fragment)).toBeNull();
  });
});
