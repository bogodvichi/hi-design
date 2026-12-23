'use strict';

const assert = require('assert');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { previewCommentSourceRevision } = require('../../../../packages/contracts/src/api/comments.ts');
const blobStore = require('../../../../app/utils/blob-store.js');
const ShareLinkController = require('../../../../app/controller/api/share_link');
const { workspaceOverviewPreparedHtmlPath } = require('../../../../packages/contracts/src/api/workspace-overview.ts');

describe('test/app/controller/api/share_link_static.test.js', () => {
  it('uses the original page revision for comment capture on each shared page', async () => {
    const controller = Object.create(ShareLinkController.prototype);
    controller.app = { baseDir: path.join(__dirname, '../../../..') };
    const html = await controller._livePreview({ files: [] });
    const context = { bundle: undefined, doctype: '', parsed: { documentElement: { outerHTML: '<html></html>' } } };
    vm.runInNewContext(html.slice(html.indexOf('var annotateCommentElements ='), html.indexOf('var PREVIEW_TITLE =')), context);
    const assemble = html.match(/var servedRevision = [^;]+;\s+var sourceRevision = [^;]+;\s+observedDocument = doctype [^;]+;/)[0];
    for (const source of [ '<main>Room 1</main>', '<main>Room 2</main>' ]) {
      context.source = source;
      vm.runInNewContext(assemble, context);
      assert.equal(context.sourceRevision, previewCommentSourceRevision(source));
      assert(context.observedDocument.includes(context.sourceRevision));
      assert(!context.observedDocument.includes(source));
    }
    context.bundle = { sourceRevision: previewCommentSourceRevision('<main>Original</main>') };
    vm.runInNewContext(assemble, context);
    assert.equal(context.sourceRevision, context.bundle.sourceRevision);
    assert(context.observedDocument.includes(context.bundle.sourceRevision));
  });

  function digest(content) {
    return crypto.createHash('sha256').update(content).digest('hex');
  }

  function knex(rows, insertedRows) {
    const query = {
      join() { return query; },
      where() { return query; },
      select() { return query; },
      first() { return Promise.resolve(query.result || null); },
      insert(row) {
        insertedRows.push(row);
        return query;
      },
      onConflict() { return query; },
      ignore() { return Promise.resolve(); },
    };
    return table => {
      query.result = rows[table] || null;
      return query;
    };
  }

  it('materializes static pages and uses the published runtime bundle at the original page URL', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-static-'));
    try {
      await fs.mkdir(path.join(baseDir, 'app/data'), { recursive: true });
      await fs.mkdir(path.join(baseDir, 'data/blobs'), { recursive: true });
      await fs.copyFile(
        path.join(__dirname, '../../../../app/data/preview_template.html'),
        path.join(baseDir, 'app/data/preview_template.html')
      );
      blobStore.init(path.join(baseDir, 'data/blobs'));

      const png = Buffer.from('png');
      const font = Buffer.from('font');
      const imageDigest = digest(png);
      const runtimePagePath = 'pages/runtime.html';
      const preparedPath = workspaceOverviewPreparedHtmlPath(runtimePagePath);
      const preparedHtml = '<script>document.body.textContent = "runtime ready";</script>';
      const assets = new Map([
        // Output pages stay shareable even with absolute asset references;
        // the static rebuild is what rewrites them for the public tree.
        [ 'preview-dist/index.html', '<link rel="stylesheet" href="/assets/style.css">'
          + `<img src="/hdw/api/workspaces/ws/blobs/${imageDigest}">`
          + '<img src="/assets/receipt%20copy.png?size=2#code">'
          + '<script src="app.js"></script>' ],
        [ runtimePagePath, '<script src="../.od-resources/fixture/app.js"></script>' ],
        [ preparedPath, preparedHtml ],
        [ 'assets/style.css', '@import url("/fonts/font.woff2");' ],
        [ 'assets/app.js', 'export const data = "./data.json";' ],
        [ 'assets/data.json', '{"asset":"./image.png"}' ],
        [ 'assets/image.png', png ],
        [ 'preview-dist/assets/receipt copy.png', Buffer.from('receipt') ],
        [ 'fonts/font.woff2', font ],
      ]);
      for (const content of assets.values()) {
        const value = Buffer.isBuffer(content) ? content : Buffer.from(content);
        await blobStore.writeBlob(digest(value), value);
      }

      const entries = Array.from(assets, ([ itemPath, content ]) => ({
        path: itemPath,
        digest: digest(Buffer.isBuffer(content) ? content : Buffer.from(content)),
        size: Buffer.byteLength(content),
      }));
      const manifest = Buffer.from(JSON.stringify({ entries }));
      await blobStore.writeBlob(digest(manifest), manifest);
      const rows = {
        'team_projects as tp': {
          id: 'tp-1', resource_id: 'resource-1', display_name: 'Project',
          last_synced_version_id: 'version-1', workspace_id: 'ws',
        },
        resource_versions: { id: 'version-1', version: 1, manifest_digest: digest(manifest) },
      };
      const insertedRows = [];

      const instance = Object.create(ShareLinkController.prototype);
      instance.app = { baseDir, config: {} };
      instance._knex = knex(rows, insertedRows);
      instance.getKnex = () => instance._knex;
      instance.ctx = {
        origin: 'https://hdw.example.test',
        request: { body: { project_id: 'project-1', workspace_id: 'ws' } },
        logger: { error() {} },
      };

      const legacyRoot = path.join(baseDir, 'app/public/webresources/projects/project-1');
      await fs.mkdir(path.join(legacyRoot, 'pages'), { recursive: true });
      await fs.writeFile(path.join(legacyRoot, 'pages/index.html'), 'Earlier share snapshot');
      await instance.generate();
      assert.strictEqual(instance.ctx.body.code, 0);
      assert.strictEqual(await fs.readFile(path.join(legacyRoot, 'pages/index.html'), 'utf8'), 'Earlier share snapshot');

      const shell = (await readShareShell(insertedRows)).replace(/\r\n/g, '\n');
      assert(shell.includes('[data-preview-page-sidebar].expanded { width: 260px;'));
      assert(!shell.includes('/*PREVIEW_PAGE_SIDEBAR_STYLES*/'));
      assert(shell.includes('.od-tooltip-layer,\n[data-od-tooltip]::after {'));
      assert(!shell.includes('/*PREVIEW_TOOLTIP_STYLES*/'));
      assert(shell.includes('.od-toast.tone-success {'));
      assert(!shell.includes('/*PREVIEW_TOAST_STYLES*/'));
      const files = ShareLinkController.readPreviewData(shell).files;
      const prefix = '../../public/webresources/projects/';
      const bundle = files[0].url.slice(prefix.length).split('/')[0];
      const projectRoot = path.join(baseDir, 'app/public/webresources/projects', bundle);
      assert.strictEqual(await fs.readFile(path.join(projectRoot, runtimePagePath), 'utf8'), preparedHtml);
      await assert.rejects(fs.access(path.join(projectRoot, preparedPath)), { code: 'ENOENT' });
      const index = await fs.readFile(path.join(projectRoot, 'preview-dist/index.html'), 'utf8');
      const css = await fs.readFile(path.join(projectRoot, 'assets/style.css'), 'utf8');
      assert.strictEqual(index.includes('../assets/style.css'), true);
      assert.strictEqual(index.includes('../assets/image.png'), true);
      assert.strictEqual(index.includes('src="assets/receipt%20copy.png?size=2#code"'), true);
      assert.strictEqual(index.includes('src="app.js"'), true);
      assert.strictEqual(css.includes('../fonts/font.woff2'), true);

      assert.deepStrictEqual(files.map(file => [ file.filePath, file.url ]), [
        [ 'preview-dist/index.html', prefix + bundle + '/preview-dist/index.html' ],
        [ runtimePagePath, prefix + bundle + '/' + runtimePagePath ],
      ]);
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  it('replaces a locked project tree in place without swapping its root', async () => {
    const baseDir = await fs.mkdtemp(path.join(os.tmpdir(), 'share-link-install-'));
    try {
      const sourceRoot = path.join(baseDir, 'source');
      const projectRoot = path.join(baseDir, 'project');
      const instance = Object.create(ShareLinkController.prototype);
      const entries = [
        { path: 'index.html' },
        { path: 'assets/style.css' },
      ];

      await fs.mkdir(path.join(sourceRoot, 'assets'), { recursive: true });
      await fs.mkdir(path.join(projectRoot, 'assets'), { recursive: true });
      await fs.writeFile(path.join(sourceRoot, 'index.html'), 'new page');
      await fs.writeFile(path.join(sourceRoot, 'assets/style.css'), 'body {}');
      await fs.writeFile(path.join(projectRoot, 'index.html'), 'old page');
      await fs.writeFile(path.join(projectRoot, 'assets/obsolete.css'), 'old style');

      await instance._installStaticProject(sourceRoot, projectRoot, entries);

      assert.strictEqual(
        await fs.readFile(path.join(projectRoot, 'index.html'), 'utf8'),
        'new page'
      );
      assert.strictEqual(
        await fs.readFile(path.join(projectRoot, 'assets/style.css'), 'utf8'),
        'body {}'
      );
      await assert.rejects(fs.access(path.join(projectRoot, 'assets/obsolete.css')));
      await assert.rejects(fs.access(sourceRoot));
    } finally {
      await fs.rm(baseDir, { recursive: true, force: true });
    }
  });

  async function readShareShell(insertedRows) {
    const shellRow = insertedRows.find(row => row.storage_path === 'blob/' + row.digest);
    const shell = await blobStore.readBlob(shellRow.digest);
    return shell.toString('utf8');
  }
});
