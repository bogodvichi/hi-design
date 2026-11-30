import { describe, expect, it } from 'vitest';
import { resolveBuiltPreviewDocument, resolveBuiltPreviewHtml } from '../../src/artifacts/built-preview.js';

function reader(files: Record<string, string>) {
  return async (name: string) => {
    if (!(name in files)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return files[name]!;
  };
}

describe('built HTML preview', () => {
  it('carries saved business overrides into native builds without changing their asset paths', async () => {
    const source = '<script type="module" src="/src/main.js"></script>'
      + '<script type="application/json" id="od-manual-edit-runtime-overrides">{"text":{"runtime:#title":"Saved title"}}</script>'
      + '<style data-od-manual-edit-runtime-overrides>#title{color:red}</style>'
      + '<script id="od-manual-edit-runtime-apply">window.applySavedEdits=true</script>';
    const built = '<script type="module" src="./assets/main.js"></script><div id="app"></div>';
    const read = reader({ 'app/index.html': source, 'app/package.json': '{"devDependencies":{"vite":"6"}}', 'app/dist/index.html': built });
    const preview = await resolveBuiltPreviewHtml('app/dist/index.html', built, read);
    expect(preview).toContain('Saved title');
    expect(preview).toContain('#title{color:red}');
    expect(preview).toContain('window.applySavedEdits=true');
    expect(preview).toContain('src="./assets/main.js"');
    expect(await read('app/dist/index.html')).toBe(built);
    const repeated = await resolveBuiltPreviewHtml('app/dist/index.html', preview, read);
    expect(repeated.match(/id="od-manual-edit-runtime-overrides"/g)).toHaveLength(1);
  });

  it('uses a real document URL for built Vite applications even without an explicit router dependency', async () => {
    const result = await resolveBuiltPreviewDocument('index.html', '<script type="module" src="/src/main.js"></script>', reader({
      'package.json': '{"dependencies":{"vue":"3"},"devDependencies":{"vite":"6"}}',
      'dist/index.html': '<script type="module" src="./assets/main.js"></script>',
    }));
    expect(result).toMatchObject({ root: 'dist', entry: 'dist/index.html', requiresDocumentUrl: true });
  });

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
