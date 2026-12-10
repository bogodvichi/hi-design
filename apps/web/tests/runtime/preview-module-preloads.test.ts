// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import { canUseScopedModulePreview } from '../../src/runtime/preview-module-preloads';

describe('canUseScopedModulePreview', () => {
  it('accepts a local module entry without an import map', () => {
    const html = `<!doctype html><html><body>
      <div id="app"></div>
      <script type="module" src="./main.js"></script>
    </body></html>`;

    expect(canUseScopedModulePreview(html)).toBe(true);
  });

  it('accepts query and hash suffixes on the local entry', () => {
    expect(canUseScopedModulePreview('<script type="module" src="./main.mjs?v=1#boot">'))
      .toBe(true);
  });

  it.each([
    '<div>no scripts</div>',
    '<script type="module">import "./main.js";</script>',
    '<script type="module" src="https://cdn.example/main.js"></script>',
    '<script type="module" src="/assets/main.js"></script>',
    '<script type="module" src="#main.js"></script>',
    '<script type="module" src="./main.css"></script>',
  ])('rejects an entry that is not a relative local module script: %s', html => {
    expect(canUseScopedModulePreview(html)).toBe(false);
  });

  it('defers to authored base and CSP request policy', () => {
    expect(canUseScopedModulePreview('<base href="./"><script type="module" src="./main.js">'))
      .toBe(false);
    expect(canUseScopedModulePreview(
      '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'">'
      + '<script type="module" src="./main.js">',
    )).toBe(false);
  });
});
