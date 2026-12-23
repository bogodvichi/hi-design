'use strict';

const assert = require('assert');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const blobStore = require('../../../../app/utils/blob-store.js');
const ShareLinkController = require('../../../../app/controller/api/share_link');

function digest(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function legacyFilesTemplate() {
  return '\ufeff<!DOCTYPE html>\r\n<html lang="zh-CN"><script>\r\n'
    + '    var HTML_FILES = /*HTML_FILES_DATA*/[];\r\n'
    + '    var PROJECT_ID = /*PROJECT_ID*/"project-1";\r\n'
    + '    var COMMENTS_DATA = /*COMMENTS_DATA*/[];\r\n'
    + '(function(){})();\r\n</script>';
}

function createViewController({ baseDir, row, k, config = {}, query = {}, origin }) {
  const warnings = [];
  const errors = [];
  const headers = {};
  const controller = Object.create(ShareLinkController.prototype);
  controller.app = { baseDir, config };
  controller._knex = k;
  controller.getKnex = () => k;
  controller.ctx = {
    params: { token: row.token },
    query,
    origin,
    logger: {
      warn(...args) { warnings.push(args); },
      error(...args) { errors.push(args); },
    },
    set(name, value) { headers[name] = value; },
  };
  return { controller, warnings, errors, headers };
}

describe('test/app/controller/api/share_link_compat.test.js', () => {
  it('parses multiline embedded arrays with nested data and raw control characters', () => {
    const files = [{
      name: 'index.html',
      filePath: 'pages/index.html',
      content: 'line 1\nline 2\r"quoted" \\ slash ] tail',
      home: true,
    }];
    const comments = [{
      id: 'comment-1',
      filePath: 'pages/index.html',
      memberId: 'member-a',
      note: 'a ] bracket\nand\rraw controls',
    }];
    const rawFiles = JSON.stringify(files)
      .replace('\\n', '\n')
      .replace('\\r', '\r');
    const rawComments = JSON.stringify(comments)
      .replace('\\n', '\n')
      .replace('\\r', '\r');
    const html = '\ufeff<script>\n'
      + 'var HTML_FILES = /*HTML_FILES_DATA*/' + rawFiles + ';\n'
      + 'var PROJECT_ID = /*PROJECT_ID*/\'project-1\';\n'
      + 'var COMMENTS_DATA = /*COMMENTS_DATA*/' + rawComments + ';\n'
      + '(function(){})();\n</script>';

    const parsed = ShareLinkController.readPreviewData(html);
    assert(parsed);
    assert.deepStrictEqual(parsed.files, files);
    assert.deepStrictEqual(parsed.comments, comments);
  });

  it('recovers embedded files when a legacy template replacement expanded $-patterns', () => {
    const files = [{
      name: 'index.html',
      filePath: 'pages/index.html',
      content: 'const prefix = $`; const match = $&; const suffix = $\'; const marker = {$$typeof: 1};',
      home: true,
    }];
    const prefix = '\ufeff<!DOCTYPE html>\r\n<html lang="zh-CN"><script>\r\n'
      + '    var HTML_FILES = ';
    const template = prefix
      + '/*HTML_FILES_DATA*/[];\r\n'
      + '    var PROJECT_ID = /*PROJECT_ID*/"project-1";\r\n'
      + '    var COMMENTS_DATA = /*COMMENTS_DATA*/[];\r\n'
      + '(function(){})();\r\n</script>';
    const html = template.replace(
      /\/\*HTML_FILES_DATA\*\/\[\]/,
      '/*HTML_FILES_DATA*/' + JSON.stringify(files)
    );

    assert(html.indexOf(prefix, html.indexOf('page')) > 0);
    const parsed = ShareLinkController.readPreviewData(html);
    assert(parsed);
    assert.strictEqual(parsed.repaired, true);
    assert.deepStrictEqual(parsed.files.map(file => file.filePath), [ 'pages/index.html' ]);
    assert(!parsed.files[0].content.includes('<!DOCTYPE html>'));
    assert(parsed.files[0].content.includes('const prefix = $`;'));
    assert(parsed.files[0].content.includes('const match = $&;'));
    assert(parsed.files[0].content.includes("const suffix = $';"));
    assert(parsed.files[0].content.includes('const marker = {$typeof: 1};'));
  });

  it('repairs isolated legacy replacement patterns and leaves an intact shell untouched', () => {
    const template = legacyFilesTemplate();
    const marker = /\/\*HTML_FILES_DATA\*\/\[\]/;

    for (const pattern of [ '$`', '$&', "$'" ]) {
      const content = 'literal ' + pattern + ' only';
      const files = [{
        name: 'index.html',
        filePath: 'pages/index.html',
        content,
        home: true,
      }];
      const html = template.replace(
        marker,
        '/*HTML_FILES_DATA*/' + JSON.stringify(files)
      );
      const parsed = ShareLinkController.readPreviewData(html);

      assert(parsed, 'expected a parsed preview for ' + pattern);
      assert.strictEqual(parsed.repaired, true, 'expected repair for ' + pattern);
      assert.strictEqual(parsed.files[0].content, content);
    }

    const intactContent = "literal $` $& $' $$ $1 only";
    const intactFiles = [{
      name: 'index.html',
      filePath: 'pages/index.html',
      content: intactContent,
      home: true,
    }];
    const intactHtml = template.replace(
      marker,
      () => '/*HTML_FILES_DATA*/' + JSON.stringify(intactFiles)
    );
    const intact = ShareLinkController.readPreviewData(intactHtml);

    assert(intact);
    assert.strictEqual(intact.repaired, undefined);
    assert.strictEqual(intact.files[0].content, intactContent);
  });

  it('repairs legacy comments when the old template has no avatar data anchor', () => {
    const files = [{
      name: 'index.html',
      filePath: 'pages/index.html',
      content: '<main>ok</main>',
      home: true,
    }];
    const comments = [{
      id: 'comment-1',
      filePath: 'pages/index.html',
      memberId: 'member-1',
      note: "tail $' marker",
    }];
    const template = '\ufeff<!DOCTYPE html><script>\n'
      + 'var HTML_FILES = /*HTML_FILES_DATA*/[];\n'
      + 'var PROJECT_ID = /*PROJECT_ID*/"project-1";\n'
      + 'var COMMENTS_DATA = /*COMMENTS_DATA*/[];\n'
      + '(function first(){ var empty = []; })();\n'
      + '(function second(){ var quoted = "tail"; })();\n'
      + '</script>';
    let html = template.replace(
      /\/\*HTML_FILES_DATA\*\/\[\]/,
      () => '/*HTML_FILES_DATA*/' + JSON.stringify(files)
    );
    html = html.replace(
      /\/\*COMMENTS_DATA\*\/\[\]/,
      '/*COMMENTS_DATA*/' + JSON.stringify(comments)
    );

    const parsed = ShareLinkController.readPreviewData(html);

    assert(parsed);
    assert.strictEqual(parsed.repaired, true);
    assert.deepStrictEqual(parsed.comments, comments);
  });

  it('returns null for malformed files while keeping comment parsing independent', () => {
    const html = '<script>\n'
      + 'var HTML_FILES = /*HTML_FILES_DATA*/[{"name":"broken.html",}];\n'
      + 'var COMMENTS_DATA = /*COMMENTS_DATA*/[{"id":"c1","memberId":"member-1"}];\n'
      + '(function(){})();\n</script>';

    assert.strictEqual(ShareLinkController.readPreviewData(html), null);
    assert.deepStrictEqual(ShareLinkController.readPreviewComments(html), [
      { id: 'c1', memberId: 'member-1' },
    ]);
  });

  it('extracts every comment member without truncating on brackets in strings', () => {
    const controller = Object.create(ShareLinkController.prototype);
    const html = '<script>\n'
      + 'var COMMENTS_DATA = /*COMMENTS_DATA*/['
      + '{"id":"one","memberId":"member-a","note":"a ] bracket [ pair"},'
      + '{"id":"two","authorMemberId":"member-b","note":"escaped \\"quote ]\\""},'
      + '{"id":"three","memberId":"member-a"}'
      + '];\n(function(){})();\n</script>';

    assert.deepStrictEqual(
      controller._commentMemberIds(html),
      [ 'member-a', 'member-b' ]
    );
  });

  it('builds a static preview from the current version manifest when the shell cannot be parsed', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-manifest-'));
    const blobDir = path.join(baseDir, 'blobs');
    blobStore.init(blobDir);
    try {
      const html = Buffer.from('<!doctype html><link rel="stylesheet" href="assets/style.css"><main>ok</main>');
      const css = Buffer.from('main { color: #123456; }');
      const secret = Buffer.from('<html>other version</html>');
      const entries = [
        { path: 'pages/index.html', digest: digest(html), size: html.length },
        { path: 'assets/style.css', digest: digest(css), size: css.length },
        { path: 'pages/secret.html', digest: digest(secret), size: secret.length },
      ];
      const manifestBuffer = Buffer.from(JSON.stringify({ entries }));
      const manifestDigest = digest(manifestBuffer);
      await Promise.all([
        blobStore.writeBlob(digest(html), html),
        blobStore.writeBlob(digest(css), css),
        blobStore.writeBlob(digest(secret), secret),
        blobStore.writeBlob(manifestDigest, manifestBuffer),
      ]);

      const allowed = [ entries[0], entries[1] ];
      const k = table => {
        if (table === 'resource_versions') {
          return {
            where() { return this; },
            first() { return Promise.resolve({ manifest_digest: manifestDigest }); },
          };
        }
        if (table === 'resource_version_blobs') {
          return {
            where() { return this; },
            select() {
              return Promise.resolve(allowed.map(entry => ({ digest: entry.digest })));
            },
          };
        }
        throw new Error('unexpected table ' + table);
      };

      const controller = Object.create(ShareLinkController.prototype);
      controller.app = { baseDir };
      const preview = await controller._manifestFallbackPreview(k, {
        workspace_id: 'ws',
        project_id: 'project-1',
        version_id: 'version-1',
      });

      assert(preview);
      assert.deepStrictEqual(preview.files.map(file => file.filePath), [ 'pages/index.html' ]);
      assert(preview.files[0].url.includes('/share-'));
      const bundle = decodeURIComponent(
        preview.files[0].url.split('/').filter(Boolean).slice(-3)[0]
      );
      const projectRoot = path.join(baseDir, 'app/public/webresources/projects', bundle);
      assert.strictEqual(
        await fs.readFile(path.join(projectRoot, 'pages/index.html'), 'utf8'),
        html.toString('utf8')
      );
      await assert.rejects(fs.access(path.join(projectRoot, 'pages/secret.html')));
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('renders an unreadable legacy shell through the new template without returning 500', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-view-'));
    const blobDir = path.join(baseDir, 'blobs');
    blobStore.init(blobDir);
    try {
      await fs.mkdir(path.join(baseDir, 'app/data'), { recursive: true });
      await fs.copyFile(
        path.join(__dirname, '../../../../app/data/preview_template.html'),
        path.join(baseDir, 'app/data/preview_template.html')
      );

      const legacyShell = Buffer.from(
        '<html><body>BROKEN_LEGACY<script>var HTML_FILES = /*HTML_FILES_DATA*/[{"x":]};\n'
        + 'var COMMENTS_DATA = /*COMMENTS_DATA*/[];\n</script></body></html>'
      );
      const html = Buffer.from('<!doctype html><main>recovered from manifest</main>');
      const manifestBuffer = Buffer.from(JSON.stringify({
        entries: [{ path: 'pages/index.html', digest: digest(html), size: html.length }],
      }));
      const manifestDigest = digest(manifestBuffer);
      const htmlDigest = digest(legacyShell);
      await Promise.all([
        blobStore.writeBlob(htmlDigest, legacyShell),
        blobStore.writeBlob(digest(html), html),
        blobStore.writeBlob(manifestDigest, manifestBuffer),
      ]);

      const row = {
        id: 'share-1',
        token: 'legacy-token',
        workspace_id: 'ws',
        project_id: 'project-1',
        version_id: 'version-1',
        html_digest: htmlDigest,
        display_name: 'Legacy share',
      };
      const k = table => {
        if (table === 'share_links') {
          return {
            where() { return this; },
            first() { return Promise.resolve(row); },
          };
        }
        if (table === 'resource_versions') {
          return {
            where() { return this; },
            first() { return Promise.resolve({ manifest_digest: manifestDigest }); },
          };
        }
        if (table === 'resource_version_blobs') {
          return {
            where() { return this; },
            select() {
              return Promise.resolve([{ digest: digest(html) }]);
            },
          };
        }
        throw new Error('unexpected table ' + table);
      };

      const warnings = [];
      const headers = {};
      const controller = Object.create(ShareLinkController.prototype);
      controller.app = { baseDir, config: {} };
      controller._knex = k;
      controller.getKnex = () => k;
      controller.ctx = {
        params: { token: row.token },
        query: {},
        logger: { warn(...args) { warnings.push(args); }, error() {} },
        set(name, value) { headers[name] = value; },
      };

      await controller.view();

      assert.strictEqual(controller.ctx.status, undefined);
      assert(Buffer.isBuffer(controller.ctx.body));
      const rendered = controller.ctx.body.toString('utf8');
      assert(!rendered.includes('BROKEN_LEGACY'));
      const parsed = ShareLinkController.readPreviewData(rendered);
      assert(parsed);
      assert.strictEqual(parsed.files.length, 1);
      assert.strictEqual(parsed.files[0].filePath, 'pages/index.html');
      assert.strictEqual(headers['content-type'], 'text/html; charset=utf-8');
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('uses manifest content when a parseable legacy shell was damaged by replacement expansion', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-repaired-view-'));
    const blobDir = path.join(baseDir, 'blobs');
    blobStore.init(blobDir);
    try {
      await fs.mkdir(path.join(baseDir, 'app/data'), { recursive: true });
      await fs.copyFile(
        path.join(__dirname, '../../../../app/data/preview_template.html'),
        path.join(baseDir, 'app/data/preview_template.html')
      );

      const exactHtml = Buffer.from(
        '<!doctype html><main>{$$typeof: "exact", match: "$&", suffix: "$\'"}</main>'
      );
      const files = [{
        name: 'index.html',
        filePath: 'pages/index.html',
        content: exactHtml.toString('utf8'),
        home: true,
      }];
      const prefix = '\ufeff<!DOCTYPE html>\r\n<html lang="zh-CN"><script>\r\n'
        + '    var HTML_FILES = ';
      const template = prefix
        + '/*HTML_FILES_DATA*/[];\r\n'
        + '    var COMMENTS_DATA = /*COMMENTS_DATA*/[];\r\n'
        + '(function(){})();\r\n</script>';
      const legacyShell = Buffer.from(template.replace(
        /\/\*HTML_FILES_DATA\*\/\[\]/,
        '/*HTML_FILES_DATA*/' + JSON.stringify(files)
      ));
      const legacyDigest = digest(legacyShell);
      const exactDigest = digest(exactHtml);
      const manifestBuffer = Buffer.from(JSON.stringify({
        entries: [{ path: 'pages/index.html', digest: exactDigest, size: exactHtml.length }],
      }));
      const manifestDigest = digest(manifestBuffer);
      await Promise.all([
        blobStore.writeBlob(legacyDigest, legacyShell),
        blobStore.writeBlob(exactDigest, exactHtml),
        blobStore.writeBlob(manifestDigest, manifestBuffer),
      ]);

      const row = {
        id: 'share-repaired',
        token: 'repaired-token',
        workspace_id: 'ws',
        project_id: 'project-1',
        version_id: 'version-1',
        html_digest: legacyDigest,
        display_name: 'Repaired legacy share',
      };
      const k = table => {
        if (table === 'share_links') {
          return {
            where() { return this; },
            first() { return Promise.resolve(row); },
          };
        }
        if (table === 'resource_versions') {
          return {
            where() { return this; },
            first() { return Promise.resolve({ manifest_digest: manifestDigest }); },
          };
        }
        if (table === 'resource_version_blobs') {
          return {
            where() { return this; },
            select() { return Promise.resolve([{ digest: exactDigest }]); },
          };
        }
        throw new Error('unexpected table ' + table);
      };

      const warnings = [];
      const controller = Object.create(ShareLinkController.prototype);
      controller.app = { baseDir, config: {} };
      controller._knex = k;
      controller.getKnex = () => k;
      controller.ctx = {
        params: { token: row.token },
        query: {},
        logger: { warn(...args) { warnings.push(args); }, error() {} },
        set() {},
      };

      await controller.view();

      assert.strictEqual(controller.ctx.status, undefined);
      assert(Buffer.isBuffer(controller.ctx.body));
      const rendered = controller.ctx.body.toString('utf8');
      const parsed = ShareLinkController.readPreviewData(rendered);
      assert(parsed);
      assert.strictEqual(parsed.files.length, 1);
      assert.strictEqual(parsed.files[0].filePath, 'pages/index.html');
      assert.strictEqual(parsed.files[0].content, undefined);
      const bundleUrl = decodeURIComponent(parsed.files[0].url);
      const bundle = bundleUrl.match(/share-[0-9a-f]{64}/)[0];
      const projectRoot = path.join(baseDir, 'app/public/webresources/projects', bundle);
      assert.strictEqual(
        await fs.readFile(path.join(projectRoot, 'pages/index.html'), 'utf8'),
        exactHtml.toString('utf8')
      );
      assert.strictEqual(warnings.length, 0);
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('adds share tokens to blob URLs without duplicating existing tokens or query params', () => {
    const digest = 'a'.repeat(64);
    const controller = Object.create(ShareLinkController.prototype);
    const html = [
      '<img src="../api/workspaces/ws/blobs/' + digest + '">',
      '<link href="/blobs/' + digest + '?page=2&view=raw">',
      '<script src="../api/workspaces/ws/blobs/' + digest + '?share_token=old&raw=1"></script>',
    ].join('');

    const result = controller._appendShareToken(html, 'token/with space');

    assert(result.includes(
      '../api/workspaces/ws/blobs/' + digest + '?share_token=token%2Fwith%20space"'
    ));
    assert(result.includes(
      '/blobs/' + digest + '?share_token=token%2Fwith%20space&page=2&view=raw'
    ));
    assert(result.includes(
      '../api/workspaces/ws/blobs/' + digest + '?share_token=old&raw=1'
    ));
    assert.strictEqual(result.split('share_token=').length - 1, 3);
  });

  it('recovers through the manifest when the stored shell fails digest verification', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-digest-view-'));
    const blobDir = path.join(baseDir, 'blobs');
    blobStore.init(blobDir);
    try {
      await fs.mkdir(path.join(baseDir, 'app/data'), { recursive: true });
      await fs.copyFile(
        path.join(__dirname, '../../../../app/data/preview_template.html'),
        path.join(baseDir, 'app/data/preview_template.html')
      );

      const exactHtml = Buffer.from('<!doctype html><main>manifest recovery</main>');
      const exactDigest = digest(exactHtml);
      const manifestBuffer = Buffer.from(JSON.stringify({
        entries: [{ path: 'pages/index.html', digest: exactDigest, size: exactHtml.length }],
      }));
      const manifestDigest = digest(manifestBuffer);
      const corruptedShellDigest = digest(Buffer.from('declared legacy shell'));
      const corruptedShellPath = blobStore.blobPath(corruptedShellDigest);
      await fs.mkdir(path.dirname(corruptedShellPath), { recursive: true });
      await Promise.all([
        fs.writeFile(corruptedShellPath, Buffer.from('tampered legacy shell')),
        blobStore.writeBlob(exactDigest, exactHtml),
        blobStore.writeBlob(manifestDigest, manifestBuffer),
      ]);

      const row = {
        id: 'share-digest',
        token: 'digest-token',
        workspace_id: 'ws',
        project_id: 'project-1',
        version_id: 'version-1',
        html_digest: corruptedShellDigest,
        display_name: 'Digest fallback share',
      };
      const k = table => {
        if (table === 'share_links') {
          return {
            where() { return this; },
            first() { return Promise.resolve(row); },
          };
        }
        if (table === 'resource_versions') {
          return {
            where() { return this; },
            first() { return Promise.resolve({ manifest_digest: manifestDigest }); },
          };
        }
        if (table === 'resource_version_blobs') {
          return {
            where() { return this; },
            select() { return Promise.resolve([{ digest: exactDigest }]); },
          };
        }
        throw new Error('unexpected table ' + table);
      };

      const warnings = [];
      const controller = Object.create(ShareLinkController.prototype);
      controller.app = { baseDir, config: {} };
      controller._knex = k;
      controller.getKnex = () => k;
      controller.ctx = {
        params: { token: row.token },
        query: {},
        logger: { warn(...args) { warnings.push(args); }, error() {} },
        set() {},
      };

      await controller.view();

      assert.strictEqual(controller.ctx.status, undefined);
      assert(Buffer.isBuffer(controller.ctx.body));
      const rendered = controller.ctx.body.toString('utf8');
      assert(rendered.includes('pages/index.html'));
      assert.strictEqual(warnings.length, 1);
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('returns a controlled 404 when neither the shell nor its manifest can be read', async () => {
    const row = {
      id: 'share-missing',
      token: 'missing-token',
      workspace_id: 'ws',
      project_id: 'project-1',
      version_id: 'missing-version',
      html_digest: null,
      display_name: 'Missing share',
    };
    const k = table => {
      if (table === 'share_links') {
        return {
          where() { return this; },
          first() { return Promise.resolve(row); },
        };
      }
      if (table === 'resource_versions') {
        return {
          where() { return this; },
          first() { return Promise.resolve(null); },
        };
      }
      throw new Error('unexpected table ' + table);
    };
    const controller = Object.create(ShareLinkController.prototype);
    controller.app = { baseDir: os.tmpdir(), config: {} };
    controller._knex = k;
    controller.getKnex = () => k;
    controller.ctx = {
      params: { token: row.token },
      query: {},
      logger: { warn() {}, error() {} },
      set() {},
    };

    await controller.view();

    assert.strictEqual(controller.ctx.status, 404);
    assert.strictEqual(controller.ctx.body.error, 'not_found');
    assert.strictEqual(controller.ctx.body.message, 'Share content not found on disk');
  });

  it('renders a repaired legacy shell when its manifest is unavailable', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-repaired-fallback-'));
    const blobDir = path.join(baseDir, 'blobs');
    blobStore.init(blobDir);
    try {
      await fs.mkdir(path.join(baseDir, 'app/data'), { recursive: true });
      await fs.copyFile(
        path.join(__dirname, '../../../../app/data/preview_template.html'),
        path.join(baseDir, 'app/data/preview_template.html')
      );

      const content = 'literal $& only';
      const files = [{
        name: 'index.html',
        filePath: 'pages/index.html',
        content,
        home: true,
      }];
      const legacyShell = Buffer.from(legacyFilesTemplate().replace(
        /\/\*HTML_FILES_DATA\*\/\[\]/,
        '/*HTML_FILES_DATA*/' + JSON.stringify(files)
      ));
      const htmlDigest = digest(legacyShell);
      await blobStore.writeBlob(htmlDigest, legacyShell);

      const row = {
        id: 'share-repaired-fallback',
        token: 'repaired-fallback-token',
        workspace_id: 'ws',
        project_id: 'project-1',
        version_id: 'version-1',
        html_digest: htmlDigest,
        display_name: 'Repaired fallback share',
      };
      const k = table => {
        if (table === 'share_links') {
          return {
            where() { return this; },
            first() { return Promise.resolve(row); },
          };
        }
        if (table === 'resource_versions') {
          return {
            where() { return this; },
            first() { return Promise.resolve(null); },
          };
        }
        throw new Error('unexpected table ' + table);
      };
      const { controller, warnings } = createViewController({
        baseDir, row, k,
      });

      await controller.view();

      assert.strictEqual(controller.ctx.status, undefined);
      assert(Buffer.isBuffer(controller.ctx.body));
      const parsed = ShareLinkController.readPreviewData(
        controller.ctx.body.toString('utf8')
      );
      assert(parsed);
      assert.strictEqual(parsed.files[0].content, content);
      assert.strictEqual(warnings.length, 0);
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('returns a controlled 404 for an unreadable shell without a manifest', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-broken-fallback-'));
    const blobDir = path.join(baseDir, 'blobs');
    blobStore.init(blobDir);
    try {
      const legacyShell = Buffer.from(
        '<html><body>BROKEN_LEGACY<script>var HTML_FILES = /*HTML_FILES_DATA*/[{"x":]};\n'
        + 'var COMMENTS_DATA = /*COMMENTS_DATA*/[];\n</script></body></html>'
      );
      const htmlDigest = digest(legacyShell);
      await blobStore.writeBlob(htmlDigest, legacyShell);

      const row = {
        id: 'share-broken-fallback',
        token: 'broken-fallback-token',
        workspace_id: 'ws',
        project_id: 'project-1',
        version_id: 'version-1',
        html_digest: htmlDigest,
        display_name: 'Broken fallback share',
      };
      const k = table => {
        if (table === 'share_links') {
          return {
            where() { return this; },
            first() { return Promise.resolve(row); },
          };
        }
        if (table === 'resource_versions') {
          return {
            where() { return this; },
            first() { return Promise.resolve(null); },
          };
        }
        throw new Error('unexpected table ' + table);
      };
      const { controller, headers } = createViewController({
        baseDir, row, k,
      });

      await controller.view();

      assert.strictEqual(controller.ctx.status, 404);
      assert.strictEqual(headers['Cache-Control'], 'no-store');
      assert.deepStrictEqual(controller.ctx.body, {
        error: 'not_found',
        message: 'Share content not found on disk',
      });
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('redirects an unreadable local shell when a published fallback is available', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-broken-redirect-'));
    const blobDir = path.join(baseDir, 'blobs');
    blobStore.init(blobDir);
    const originalFetch = global.fetch;
    let fetchCall;
    try {
      const legacyShell = Buffer.from(
        '<html><body>BROKEN_LEGACY<script>var HTML_FILES = /*HTML_FILES_DATA*/[{"x":]};\n'
        + 'var COMMENTS_DATA = /*COMMENTS_DATA*/[];\n</script></body></html>'
      );
      const htmlDigest = digest(legacyShell);
      await blobStore.writeBlob(htmlDigest, legacyShell);
      global.fetch = async (url, options) => {
        fetchCall = { url: String(url), options };
        return {
          ok: true,
          headers: {
            get(name) {
              return name.toLowerCase() === 'content-type'
                ? 'text/html; charset=utf-8'
                : null;
            },
          },
        };
      };

      const row = {
        id: 'share-broken-redirect',
        token: 'broken/redirect token',
        workspace_id: 'ws',
        project_id: 'project-1',
        version_id: 'version-1',
        html_digest: htmlDigest,
        display_name: 'Broken redirect share',
      };
      const k = table => {
        if (table === 'share_links') {
          return {
            where() { return this; },
            first() { return Promise.resolve(row); },
          };
        }
        if (table === 'resource_versions') {
          return {
            where() { return this; },
            first() { return Promise.resolve(null); },
          };
        }
        throw new Error('unexpected table ' + table);
      };
      const { controller, headers } = createViewController({
        baseDir,
        row,
        k,
        origin: 'https://local.example.test',
        query: { page: '2' },
        config: {
          env: 'local',
          community: {
            sharePreviewFallbackBase: 'https://published.example.test/base/',
          },
        },
      });

      await controller.view();

      assert.strictEqual(controller.ctx.status, 302);
      assert.strictEqual(
        headers.Location,
        'https://published.example.test/base/hdw/share/broken%2Fredirect%20token?page=2'
      );
      assert.strictEqual(fetchCall.options.method, 'HEAD');
      assert.strictEqual(fetchCall.options.redirect, 'manual');
    } finally {
      global.fetch = originalFetch;
      if (originalFetch === undefined) delete global.fetch;
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });
});
