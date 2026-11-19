import { describe, expect, it } from 'vitest';
import { resolveBuiltPreviewHtml } from '../../src/artifacts/built-preview.js';

function reader(files: Record<string, string>) {
  return async (name: string) => {
    if (!(name in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return files[name]!;
  };
}

describe('built HTML preview', () => {
  it('recognizes root module entries and matches the requested page in the build', async () => {
    const html = '<script src="/main.js" type="module"></script>';
    const result = await resolveBuiltPreviewHtml('demo/preview.html', html, reader({
      'demo/package.json': '{"devDependencies":{"vite":"6"}}',
      'demo/dist/index.html': '<h1>Wrong page</h1>',
      'demo/dist/preview.html': '<script type="module" src="/assets/preview.js"></script><h1>Preview</h1>',
    }));
    expect(result).toContain('<h1>Preview</h1>');
    expect(result).toContain('src="dist/assets/preview.js"');
    expect(result).not.toContain('Wrong page');
  });

  it('keeps the source when its own build is missing, even if another page was built', async () => {
    const html = '<script type="module" src="/src/main.ts"></script>';
    expect(await resolveBuiltPreviewHtml('detail.html', html, reader({
      'dist/index.html': '<h1>Different page</h1>',
    }))).toBe(html);
  });

  it('leaves standalone modules and already built HTML alone', async () => {
    for (const name of ['index.html', 'dist/index.html']) {
      const html = '<script type="module" src="/main.js"></script>';
      expect(await resolveBuiltPreviewHtml(name, html, reader({
        'dist/index.html': '<h1>Unrelated build</h1>',
      }))).toBe(html);
    }
  });

  it('resolves nested pages from their application root and leaves inline JavaScript intact', async () => {
    const inline = '<script>const template = \'<img src="/assets/runtime.png">\';</script>';
    const result = await resolveBuiltPreviewHtml('app/pages/detail.html', '<script type="module" src="/src/detail.ts"></script>', reader({
      'app/package.json': '{"scripts":{"build":"vite build"}}',
      'app/dist/pages/detail.html': `<link rel="stylesheet" href="/assets/main.css">${inline}`,
    }));
    expect(result).toContain('href="../dist/assets/main.css"');
    expect(result).toContain(inline);
  });

  it('does not borrow an ancestor build when the nearest package is malformed', async () => {
    const html = '<script type="module" src="./main.js"></script>';
    expect(await resolveBuiltPreviewHtml('apps/widget/index.html', html, reader({
      'apps/widget/package.json': '{"scripts":',
      'apps/package.json': '{"devDependencies":{"vite":"6"}}',
      'apps/dist/widget/index.html': '<h1>Another application</h1>',
    }))).toBe(html);
  });
});
