import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { nestedSrcdocInstallerSource } from '../../src/runtime/nested-srcdoc';
import { findHtmlInjectionPoints } from '../../src/runtime/html-injection-points';

describe('findHtmlInjectionPoints', () => {
  it('keeps insertions inside head with attributes and ignores tag-like script content', () => {
    const content = '<script>const html = "<div></head></body>";</script>';
    const html = `<html><head data-label="a > b">${content}</head><body>ok</body></html>`;
    const points = findHtmlInjectionPoints(html);
    expect(html.slice(points.headOpen, points.headEnd)).toBe(content);
    expect(points.bodyEnd).toBe(html.lastIndexOf('</body>'));
  });

  it('installs both srcdoc write paths in an isolated realm without module imports', () => {
    const { window } = new JSDOM('<iframe></iframe>', { runScripts: 'outside-only' });
    try {
      window.eval(`(function () {
        const __name = fn => fn;
        ${nestedSrcdocInstallerSource()}
        install((frame, html, points) => html.slice(0, points.headOpen)
          + '<meta name="injected">' + html.slice(points.headOpen));
      })();`);
      const frame = window.document.querySelector('iframe')!;
      frame.srcdoc = '<head><title>First</title></head>';
      expect(frame.srcdoc).toBe('<head><meta name="injected"><title>First</title></head>');
      frame.setAttribute('srcDoc', '<head></head><body>Second</body>');
      expect(frame.srcdoc).toBe('<head><meta name="injected"></head><body>Second</body>');
      frame.setAttribute('title', 'unchanged');
      expect(frame.title).toBe('unchanged');
    } finally {
      window.close();
    }
  });

  it('finds real head and body tags after lookalikes in raw text and comments', () => {
    const html = `<!doctype html>
<html>
  <script>const literal = '<head>'; const bodyMarker = '</body>';</script>
  <!-- <head> </body> -->
  <head><title>&lt;head&gt;</title></head>
  <body><textarea>&lt;/body&gt;</textarea><main>Preview</main></body>
</html>`;
    const points = findHtmlInjectionPoints(html);

    expect(html.slice(points.headOpen - 6, points.headOpen).toLowerCase()).toBe('<head>');
    expect(html.slice(points.headEnd, points.headEnd + 7).toLowerCase()).toBe('</head>');
    expect(html.slice(points.bodyStart, points.bodyStart + 5).toLowerCase()).toMatch(/^<body/i);
    expect(html.slice(points.bodyEnd, points.bodyEnd + 7).toLowerCase()).toBe('</body>');
    expect(points.doctypeEnd).toBe(15);
  });

  it('ignores a false body terminator after the real body ends', () => {
    const html = `<!doctype html><html><head></head><body><main>Preview</main></body>
<script>const marker = '</body>';</script></html>`;
    const points = findHtmlInjectionPoints(html);

    expect(html.slice(points.bodyEnd, points.bodyEnd + 7).toLowerCase()).toBe('</body>');
    expect(points.bodyEnd).toBeLessThan(html.indexOf('<script>const marker'));
  });

  it('ends raw text at the first valid close tag, including one in a comment-like string', () => {
    const html = `<html><script>const marker = '<!-- </script> --><head>';
</script><head></head><body><main>Preview</main></body></html>`;
    const points = findHtmlInjectionPoints(html);

    expect(html.slice(points.headOpen - 6, points.headOpen).toLowerCase()).toBe('<head>');
    expect(html.slice(points.bodyStart, points.bodyStart + 5).toLowerCase()).toMatch(/^<body/i);
    expect(points.headOpen).toBeGreaterThan(html.indexOf('</script> --><head>'));
  });
});
