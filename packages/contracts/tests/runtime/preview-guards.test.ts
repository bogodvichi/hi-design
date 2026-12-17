import { describe, expect, it } from 'vitest';
import {
  buildPreviewFocusGuard,
  buildPreviewRedirectGuard,
  buildPreviewSandboxShim,
  createPoweredPreviewScanner,
  PREVIEW_URL_GUARD_MAX_HTML_BYTES,
  previewHtmlHasLoadTimeLocationNavigation,
  previewHtmlNeedsDocumentUrl,
  previewHtmlWritesSrcdoc,
} from '../../src/runtime/preview-guards';

describe('preview document guards', () => {
  it('detects dynamic srcdoc writes while leaving ordinary iframe URLs and reads alone', () => {
    expect(previewHtmlWritesSrcdoc('frame.srcdoc = child')).toBe(true);
    expect(previewHtmlWritesSrcdoc('card["srcdoc"]=template')).toBe(true);
    expect(previewHtmlWritesSrcdoc("view.setAttribute('srcDoc', template)")).toBe(true);
    expect(previewHtmlWritesSrcdoc('if (frame.srcdoc === other.srcdoc) frame.src = url')).toBe(false);
    expect(previewHtmlWritesSrcdoc('<iframe src="other.html"></iframe>')).toBe(false);
  });

  it('selects real document URLs for inline and local modules while retaining plain HTML and Babel', () => {
    expect(previewHtmlNeedsDocumentUrl('<script type="module">import "./runtime.js";</script>')).toBe(true);
    expect(previewHtmlNeedsDocumentUrl('<script type=module src="./main.js"></script>')).toBe(true);
    expect(previewHtmlNeedsDocumentUrl('<script type="module" src="https://example.com/main.js"></script>')).toBe(false);
    expect(previewHtmlNeedsDocumentUrl('<h1>Plain HTML</h1>')).toBe(false);
    expect(previewHtmlNeedsDocumentUrl('<script type="text/babel"></script><script type="module">import "./support.js";</script>')).toBe(false);
  });

  it('uses the isolated srcDoc shell for marked standalone Vue 2 templates', () => {
    const html = '<script type="importmap">{"imports":{"vue":"./vendor/vue.esm.browser.js"}}</script>'
      + '<div :data-comment-row-key="row.id" data-comment-col-key="name"></div>'
      + '<script type="module" src="./app.js"></script>';
    const options = { vueCommentSrcdoc: true };
    expect(previewHtmlNeedsDocumentUrl(html)).toBe(true);
    expect(previewHtmlNeedsDocumentUrl(html, options)).toBe(false);
    expect(previewHtmlNeedsDocumentUrl(html.replace('vue.esm.browser', 'vue.esm-browser'), options)).toBe(true);
    expect(previewHtmlNeedsDocumentUrl(html.replace('./vendor', 'https://example.com/vendor'), options)).toBe(true);
    expect(previewHtmlNeedsDocumentUrl(html + '<script>history.pushState({}, "", "/devices");</script>', options)).toBe(true);
  });

  it('builds inert scripts with stable markers for transport-level deduplication', () => {
    expect(buildPreviewSandboxShim()).toContain('<script data-od-sandbox-shim>');
    expect(buildPreviewFocusGuard()).toContain('<script data-od-preview-focus-guard>');
    expect(buildPreviewRedirectGuard()).toContain('<script data-od-preview-redirect-guard>');
  });

  it('embeds the load-time redirect decision in the redirect guard', () => {
    expect(buildPreviewRedirectGuard()).toContain('BLOCK_LOAD_TIME_SCRIPT_REDIRECT = false');
    expect(buildPreviewRedirectGuard({ blockLoadTimeScriptRedirect: true }))
      .toContain('BLOCK_LOAD_TIME_SCRIPT_REDIRECT = true');
  });

  it('detects authored load-time location navigation without matching comparisons', () => {
    expect(previewHtmlHasLoadTimeLocationNavigation('<script>location.reload()</script>')).toBe(true);
    expect(previewHtmlHasLoadTimeLocationNavigation('<script>window.location = "/next"</script>')).toBe(true);
    expect(previewHtmlHasLoadTimeLocationNavigation('<script>if (location.href === expected) ready()</script>')).toBe(false);
  });

  it('keeps the URL injection limit aligned with the streaming boundary', () => {
    expect(PREVIEW_URL_GUARD_MAX_HTML_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe('powered preview scanning', () => {
  it.each([
    ['HTML comment', '<!-- <script>new Worker("demo.js")</script> -->', false],
    ['static text and attributes', '<p title="navigator.gpu">OffscreenCanvas and demo.wasm</p>', false],
    ['raw text and CSS', '<textarea><script>new Worker(a)</script></textarea><style>/* SharedArrayBuffer */</style>', false],
    ['inert template', '<template><script>new Worker(a)</script></template>', false],
    ['script data block', '<script type="application/json">{"name":"SharedArrayBuffer"}</script>', false],
    ['longer identifier', '<script>const canvas = new OffscreenCanvasShim();</script>', false],
    ['classic script', '<script>new Worker("runtime.js")</script>', true],
    ['module after a comment', '<!-- demo.wasm --> <script type="module">const x = navigator.gpu</script>', true],
    ['inline handler', '<button onclick="new&#32;Worker(\'runtime.js\')">Start</button>', true],
    ['iframe load handler', '<iframe onload="new Worker(\'runtime.js\')"></iframe>', true],
    ['WASM preload', '<link rel="preload" href="engine.wasm" as="fetch">', true],
  ])('classifies %s consistently at every chunk boundary', (_name, source, expected) => {
    for (let split = 0; split <= source.length; split++) {
      const scanner = createPoweredPreviewScanner();
      const result = scanner.write(source.slice(0, split)) || scanner.end(source.slice(split));
      expect(result, `split at ${split}`).toBe(expected);
    }
  });
});
