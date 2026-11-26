import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { buildOverviewReviewArchive } from '../../../../app/utils/workspace-overview-review-archive.ts';

function fixture() {
  const content: Record<string, string> = {
    'a/pages/main.html': '<link href="/styles/theme.css" rel="stylesheet"><script src="/main.js" type="module"></script><a href="/api/hdw/api/workspaces/workspace/overview/references/second/content/pages/result.html#details">Next</a>',
    'a/main.js': 'import "./nested/helper.js";',
    'a/nested/helper.js': 'export const image = new URL("../images/hero.svg", import.meta.url);',
    'a/images/hero.svg': '<svg xmlns="http://www.w3.org/2000/svg"><image href="./texture.png"/></svg>',
    'a/images/texture.png': 'texture',
    'a/styles/theme.css': '@import "./fonts.css"; .hero { background: url(/images/hero.svg) }',
    'a/styles/fonts.css': '@font-face { src: url(../fonts/font.woff2) }',
    'a/fonts/font.woff2': 'font',
    'a/unrelated.txt': 'unrelated',
    'b/pages/result.html': '<p id="details">second task</p><img srcset="../images/9.png 1x, ../images/18.png 2x">',
    'b/images/9.png': 'small',
    'b/images/18.png': 'large',
  };
  const tasks = ['a', 'b'].map((taskId, index) => ({
    taskId, version: index + 3, manifest: `manifest-${taskId}`,
    files: Object.entries(content).filter(([path]) => path.startsWith(taskId + '/')).map(([digest, bytes]) => ({
      path: digest.slice(2), digest, size: Buffer.byteLength(bytes),
    })),
  }));
  return { content, input: {
    workspaceId: 'workspace', revision: 7, tasks,
    items: [
      { id: 'folder', kind: 'folder', name: '<方案>', parentId: null },
      { id: 'first', kind: 'reference', name: '首页', parentId: 'folder', sourceId: 'first-source', linkedAt: 1 },
      { id: 'second', kind: 'reference', name: '结果页', parentId: null, sourceId: 'second-source', linkedAt: 2 },
    ] as const,
    references: [{ itemId: 'first', taskId: 'a', path: 'pages/main.html' }, { itemId: 'second', taskId: 'b', path: 'pages/result.html' }],
    readBlob: async (key: string) => {
      if (!(key in content)) throw new Error('blob missing');
      return Buffer.from(content[key]!);
    },
  } };
}

test('packages the overview tree and transitive dependencies from distinct published task versions', async () => {
  const { input } = fixture();
  const zip = await JSZip.loadAsync(await buildOverviewReviewArchive({ ...input, items: [...input.items] }));
  const read = (path: string) => zip.file(path)!.async('string');
  assert.match(await read('index.html'), /&lt;方案&gt;.*tasks\/a\/pages\/main\.html.*tasks\/b\/pages\/result\.html/);
  assert.match(await read('tasks/a/pages/main.html'), /\.\.\/\.\.\/b\/pages\/result\.html#details/);
  assert.match(await read('tasks/a/main.js'), /"\.\/nested\/helper\.js"/);
  assert.match(await read('tasks/a/nested/helper.js'), /\.\.\/images\/hero\.svg/);
  assert.match(await read('tasks/a/images/hero.svg'), /\.\/texture\.png/);
  assert.equal(await read('tasks/a/fonts/font.woff2'), 'font');
  assert.equal(await read('tasks/b/images/18.png'), 'large');
  assert.equal(zip.file('tasks/a/unrelated.txt'), null);
  const snapshot = JSON.parse(await read('overview.json'));
  assert.equal(snapshot.revision, 7);
  assert.deepEqual(snapshot.versions.map((task: { version: number }) => task.version), [3, 4]);
});

test('shows the exact path for a missing manifest entry or blob behind a transitive CSS import', async () => {
  const { input, content } = fixture();
  delete content['a/fonts/font.woff2'];
  await assert.rejects(buildOverviewReviewArchive({ ...input, items: [...input.items] }), /缺少评审文件：a\/fonts\/font\.woff2/);
  input.tasks[0]!.files = input.tasks[0]!.files.filter(file => file.path !== 'fonts/font.woff2');
  await assert.rejects(buildOverviewReviewArchive({ ...input, items: [...input.items] }), /缺少评审文件：a\/fonts\/font\.woff2/);
});

test('freezes a public stylesheet, follows its redirected base and includes the font', async () => {
  const { input, content } = fixture();
  content['a/pages/main.html'] = '<link href="https://cdn.example.test" rel="preconnect"><link href="https://cdn.example.test/style?v=1" rel="stylesheet">';
  const requests: string[] = [];
  const archive = await buildOverviewReviewArchive({ ...input, items: [...input.items], readExternal: async url => {
    requests.push(url.href);
    return url.pathname === '/style' ? {
      bytes: Buffer.from('@font-face { src: url(./main.woff2) }'),
      url: new URL('https://cdn.example.test/redirected/font.css'), contentType: 'text/css',
    } : { bytes: Buffer.from('font'), url, contentType: 'font/woff2' };
  } });
  const zip = await JSZip.loadAsync(archive);
  const html = await zip.file('tasks/a/pages/main.html')!.async('string');
  assert.doesNotMatch(html, /cdn\.example/);
  assert.match(html, /external\/[a-f0-9]{64}\.css/);
  assert.equal(zip.file(/external\/[a-f0-9]{64}\.woff2/).length, 1);
  assert.deepEqual(requests, ['https://cdn.example.test/style?v=1', 'https://cdn.example.test/redirected/main.woff2']);
});
