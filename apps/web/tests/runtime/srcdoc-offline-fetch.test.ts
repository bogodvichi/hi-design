import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import { buildSrcdoc } from '../../src/runtime/srcdoc';

const baseHref = 'https://preview.test/api/projects/example/raw/workbench/';
const offline = `<!doctype html><html><head></head><body><script>
  const files = { '/widgets/menu/package.json': 'sidebar' };
  window.fetch = async (request, init) => {
    const url = new URL(typeof request === 'string' ? request : request.url || request, location.href);
    if (url.pathname === '/api/systems') return new Response('devices');
    return new Response(files[url.pathname] || url.href);
  };
</script></body></html>`;

function preview(source = offline) {
  return new JSDOM(buildSrcdoc(source, { baseHref }), {
    url: 'about:srcdoc', runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(window) { window.Response = Response; },
  }).window;
}

it('boots an offline menu which resolves its manifest against the srcdoc location', async () => {
  const frame = preview();
  try {
    const manifest = await frame.fetch('/widgets/menu/package.json');
    expect(await manifest.text()).toBe('sidebar');
  } finally {
    frame.close();
  }
});

it('routes a pre-resolved API request back to the offline router without losing the current directory for assets', async () => {
  const frame = preview();
  try {
    const systems = await frame.fetch(new Request(baseHref + 'api/systems'));
    expect(await systems.text()).toBe('devices');
    expect(await (await frame.fetch('./images/a.png')).text()).toBe(baseHref + 'images/a.png');
  } finally {
    frame.close();
  }
});

it('keeps external, sibling and authored paths intact and follows renewed preview scopes', async () => {
  const frame = preview();
  const authored = preview(offline.replace('<head>', '<head><base href="https://static.test/shared/">'));
  try {
    const href = async (value: string) => (await frame.fetch(value)).text();
    const remote = baseHref.replace('preview.test', 'other.test') + 'api/systems';
    expect(await href(remote)).toBe(remote);
    expect(await href('../other/api/systems')).toBe('https://preview.test/api/projects/example/raw/other/api/systems');
    expect(await href('./api/items?q=x#row')).toBe(baseHref + 'api/items?q=x#row');
    expect(await (await authored.fetch('./api/systems')).text()).toBe('https://static.test/shared/api/systems');
    const renewed = 'https://preview.test/api/projects/example/preview/next/';
    frame.document.querySelector('base')!.href = renewed;
    expect(await href(renewed + 'api/systems')).toBe('devices');
    expect(await href(baseHref + 'api/systems')).toBe(baseHref + 'api/systems');
    expect(new frame.URL('#section', frame.location.href).href).toBe('about:srcdoc#section');
    expect(new frame.URL('./api/systems', renewed).href).toBe(renewed + 'api/systems');
    expect(() => new frame.URL('./a', 'not-a-base')).toThrow();
  } finally {
    frame.close();
    authored.close();
  }
});

it('leaves native URL semantics intact for pages without an offline fetch handler', () => {
  const frame = preview('<script>const here = () => new URL("./api/a", location.href)</script>');
  try {
    expect(() => new frame.URL('./api/a', frame.location.href)).toThrow();
  } finally {
    frame.close();
  }
});
