// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import { buildSrcdoc } from '../../src/runtime/srcdoc';

const baseHref = 'http://localhost:3000/api/projects/task/preview/verified-scope/pages/';
const preview = { baseHref, previewObservability: true };
const html = `<!doctype html><html><head>
  <link rel="stylesheet" href="./app.css">
  <script type="importmap">{"imports":{"hui":"../.od-resources/hui/hui.js","locale":"../.od-resources/hui/locale/index.js","remote":"https://cdn.example/mod.js","escape":"../../../outside.js"}}</script>
</head><body><script type="module" src="./app.js"></script></body></html>`;

function parse(source: string) {
  return new DOMParser().parseFromString(source, 'text/html');
}

function preloads(doc: Document) {
  return Array.from(doc.querySelectorAll<HTMLLinkElement>('link[data-od-preview-module-preload]'));
}

describe('scoped HTML module preloads', () => {
  it('starts the entry and local import-map modules before CSS without moving authored scripts', () => {
    const before = parse(html);
    const doc = parse(buildSrcdoc(html, preview));
    const links = preloads(doc);
    expect(links.map(link => link.getAttribute('href'))).toEqual([
      new URL('./app.js', baseHref).href,
      new URL('../.od-resources/hui/hui.js', baseHref).href,
      new URL('../.od-resources/hui/locale/index.js', baseHref).href,
    ]);
    expect(links.every(link => link.matches('[rel="preload"][as="script"][crossorigin="anonymous"]'))).toBe(true);
    const stylesheet = doc.querySelector('link[rel=stylesheet]')!;
    expect(links.every(link => Boolean(link.compareDocumentPosition(stylesheet) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    expect(doc.querySelector('script[type=importmap]')?.textContent).toBe(before.querySelector('script[type=importmap]')?.textContent);
    expect(doc.querySelector('script[type=module]')?.getAttribute('src')).toBe('./app.js');
  });

  it('skips duplicate hints and can hint import-map resources for an inlined module', () => {
    const source = html
      .replace('<head>', '<head><link rel="modulepreload" href="../.od-resources/hui/hui.js">')
      .replace('<script type="module" src="./app.js"></script>', '<script type="module">import HUI from "hui";</script>');
    expect(preloads(parse(buildSrcdoc(source, preview))).map(link => link.getAttribute('href')))
      .toEqual([new URL('../.od-resources/hui/locale/index.js', baseHref).href]);
  });

  it('preloads imports of authored modules within the same scope at lower priority', () => {
    const module = new URL('../.od-resources/hui/locale/index.js', baseHref).pathname;
    const deepmerge = new URL('./deepmerge.js', baseHref).href;
    const format = new URL('./format.js', baseHref).href;
    const doc = parse(buildSrcdoc(html, {
      ...preview,
      modulePreloadDependencies: [
        { module, imports: [deepmerge, format, deepmerge, 'https://cdn.example/untrusted.js'] },
        { module: './unrelated.js', imports: ['./never.js'] },
      ],
    }));
    expect(preloads(doc).filter(link => link.getAttribute('fetchpriority') === 'low')
      .map(link => link.getAttribute('href'))).toEqual([deepmerge, format]);
    expect(preloads(doc)).toHaveLength(5);
  });

  it.each([
    '<base href="https://example.com/">',
    '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'">',
    '<meta name="referrer" content="no-referrer">',
    '<script type="module" crossorigin="use-credentials" src="./other.js"></script>',
  ])('defers to authored request policy %s', policy => {
    expect(preloads(parse(buildSrcdoc(html.replace('<head>', '<head>' + policy), preview)))).toHaveLength(0);
  });

  it('limits speculation to live previews with a scoped project base', () => {
    expect(preloads(parse(buildSrcdoc(html, { baseHref })))).toHaveLength(0);
    expect(preloads(parse(buildSrcdoc(html, { ...preview, baseHref: 'http://localhost:3000/api/projects/task/raw/' })))).toHaveLength(0);
  });
});
