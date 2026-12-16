import { describe, expect, it } from 'vitest';
import { findHtmlInjectionPoints } from '../../src/runtime/html-injection-points';

describe('findHtmlInjectionPoints', () => {
  it('finds real head and body tags after lookalikes in raw text and comments', () => {
    const html = `<!doctype html>
<html>
  <script>const literal = '<head>'; const bodyMarker = '</body>';</script>
  <!-- <head> </body> -->
  <head><title>&lt;head&gt;</title></head>
  <body><textarea>&lt;/body&gt;</textarea><main>Preview</main></body>
</html>`;
    const points = findHtmlInjectionPoints(html);

    expect(html.slice(points.headOpen, points.headOpen + 5).toLowerCase()).toMatch(/^<head/i);
    expect(html.slice(points.headEnd - 7, points.headEnd).toLowerCase()).toBe('</head>');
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

    expect(html.slice(points.headOpen, points.headOpen + 5).toLowerCase()).toMatch(/^<head/i);
    expect(html.slice(points.bodyStart, points.bodyStart + 5).toLowerCase()).toMatch(/^<body/i);
    expect(points.headOpen).toBeGreaterThan(html.indexOf('</script> --><head>'));
  });
});
