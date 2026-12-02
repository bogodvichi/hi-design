import { describe, expect, it, vi } from 'vitest';
import { embeddedTemplateRange, pagePilotMarkup, readPagePilotStylesheets, resolvePagePilotSource } from '../../src/components/development-page-source';
import { inlineRelativeAssets } from '../../src/components/project-preview-assets';

describe('development page editor source', () => {
  it('maps an edited template back into its compiled shell without replacing the runtime', () => {
    const fragment = '<main id="app">Before</main>\n<script type="text/x-template" id="detail"><button>Open</button></script>';
    const html = `<html><head></head><body>${fragment}\n<script>boot()</script></body></html>`;
    const draft = fragment.replace('Before', 'After');
    for (const source of [fragment, draft]) {
      const range = embeddedTemplateRange(html, source)!;
      expect(html.slice(range.start, range.end)).toBe(fragment);
      expect(html.slice(range.end)).toMatch(/^\n<script>boot\(\)<\/script>/);
    }
    const prepared = resolvePagePilotSource({ source: fragment, embeddedHtml: html, fileName: 'source/template.html',
      assetFile: 'index.html', writableFiles: ['source/template.html'], requiresBuild: true });
    expect(pagePilotMarkup(prepared, draft)).toBe(html.replace(fragment, draft));
  });

  it('refuses to map ambiguous or separated anchors in a stale template', () => {
    const fragment = '<main id="app">After</main><script type="text/x-template" id="detail"></script>';
    expect(embeddedTemplateRange('<html><body><main id="app">Before</main><script>boot()</script><script type="text/x-template" id="detail"></script></body></html>', fragment)).toBeNull();
    expect(embeddedTemplateRange('<html><body><main id="app">Before</main><script type="text/x-template" id="detail"></script><main id="app">Duplicate</main></body></html>', fragment)).toBeNull();
  });

  it('uses the same source file for a nested app stylesheet and its editable preview', async () => {
    const paths = new Set(['app/styles/theme.css']);
    const rules = ':root { --surface: white; }';
    const read = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(rules));
    try {
      const [theme] = await readPagePilotStylesheets('task', 'app/index.html', ['/styles/theme.css'], paths, null, new AbortController().signal);
      expect(theme).toEqual({ filePath: 'app/styles/theme.css', hrefs: ['/styles/theme.css'], text: rules });
      const html = await inlineRelativeAssets('<link rel="stylesheet" href="/styles/theme.css">', 'task', 'app/index.html', paths, null,
        { preserveSemantics: true, stylesheets: new Map([[theme!.filePath, theme!.text]]) });
      expect(html).toContain('data-od-page-pilot-style="app/styles/theme.css"');
      expect(read).toHaveBeenCalledTimes(1);
    } finally { read.mockRestore(); }
  });
});
