import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { buildOverviewReviewArchive } from '../../../../app/utils/workspace-overview-review-archive.ts';
import { buildOverviewReviewManuscript } from '../../../../app/utils/workspace-overview-review-manuscript.ts';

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
  const index = await read('index.html');
  assert.match(index, /id="sidebarList"/);
  assert.match(index, /id="mainFrame"/);
  assert.match(index, /\[data-preview-page-sidebar\] \{[^}]*background: #000/);
  const navigation = JSON.parse(index.match(/var data = (\{[^\n]+\});/)![1]!);
  assert.deepEqual(navigation.overview.directory, [
    { id: 'folder', parentId: null, name: '<方案>', kind: 'folder' },
    { id: 'first', parentId: 'folder', kind: 'reference' },
    { id: 'second', parentId: null, kind: 'reference' },
  ]);
  assert.deepEqual(navigation.files.map((file: { url: string }) => file.url), [
    'tasks/a/pages/main.html', 'tasks/b/pages/result.html',
  ]);
  assert.match(index, /\\u003c方案>/);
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

test('packages images assigned to src by runtime data relative to the reviewed HTML', async () => {
  const { input, content } = fixture();
  content['a/nested/helper.js'] = `export const previews = [
    { src: 'hui-media/cover.png?size=2#preview' },
    { 'src': \`/images/texture.png\` },
    { title: 'hui-media/unused.png', src: 'video.mp4' },
  ];`;
  const digest = 'a/pages/hui-media/cover.png';
  content[digest] = 'cover';
  input.tasks[0]!.files.push({ path: 'pages/hui-media/cover.png', digest, size: 5 });
  const manuscript = await buildOverviewReviewManuscript({ ...input, items: [...input.items] }, '1');
  const zip = await JSZip.loadAsync(manuscript.bytes);
  assert.equal(await zip.file('tasks/a/pages/hui-media/cover.png')?.async('string'), 'cover');
  assert.equal(await zip.file('tasks/a/images/texture.png')?.async('string'), 'texture');
  const script = await zip.file('tasks/a/nested/helper.js')!.async('string');
  assert.match(script, /src: "\.\/hui-media\/cover\.png\?size=2#preview"/);
  assert.match(script, /'src': "\.\.\/images\/texture\.png"/);
  assert.match(script, /title: 'hui-media\/unused\.png', src: 'video\.mp4'/);

  input.tasks[0]!.files.pop();
  await assert.rejects(buildOverviewReviewArchive({ ...input, items: [...input.items] }),
    /缺少评审文件：a\/pages\/hui-media\/cover\.png/);
});

test('a removed HTML reference is absent from the next overview manuscript and its navigation', async () => {
  const { content, input } = fixture();
  content['a/pages/main.html'] = '<p>Remaining page</p>';
  const first = await buildOverviewReviewManuscript({ ...input, items: [...input.items] }, '12');
  assert.ok((await JSZip.loadAsync(first.bytes)).file('tasks/b/pages/result.html'));

  const revised = await buildOverviewReviewManuscript({
    ...input, revision: 8,
    items: input.items.filter(item => item.id !== 'second'),
    references: input.references.filter(reference => reference.itemId !== 'second'),
  }, '12');
  const zip = await JSZip.loadAsync(revised.bytes);
  const index = await zip.file('index.html')!.async('string');
  const { files } = JSON.parse(index.match(/var data = (\{[^\n]+\});/)![1]!);
  assert.deepEqual(files.map((file: { url: string }) => file.url), ['tasks/a/pages/main.html']);
  assert.equal(zip.file('tasks/b/pages/result.html'), null);
});

test('generates an interaction manuscript with only the overview navigation and original page dependencies', async () => {
  const { input } = fixture();
  const manuscript = await buildOverviewReviewManuscript({ ...input, items: [...input.items] }, '1');
  const zip = await JSZip.loadAsync(manuscript.bytes);
  const get = (path: string) => zip.file(path)!.async('string');
  assert.equal(manuscript.filename, 'overview-interaction.zip');
  for (const path of ['index.html', 'start.html']) {
    const player = await get(path);
    assert.match(player, /id="sidebarList"/);
    assert.match(player, /id="mainFrame"/);
    assert.match(player, /\[data-preview-page-sidebar\] \{[^}]*background: #000/);
    assert.match(player, /window\.reviewPlayer\.navigate\(file\.url\)/);
    assert.doesNotMatch(player, /resources\/scripts\/player|overflowMenu|axureLogo/);
  }
  assert.match(await get('data/document.js'), /方案.*首页.*tasks\/a\/pages\/main\.html.*结果页/);
  const page = await get('tasks/a/pages/main.html');
  assert.doesNotMatch(page, /resources\/scripts|files\/first\/data\.js|id="base"/);
  assert.match(page, /\.\.\/styles\/theme\.css/);
  assert.match(page, /\.\.\/\.\.\/b\/pages\/result\.html#details/);
  assert.equal(await get('tasks/a/fonts/font.woff2'), 'font');
  assert.equal(zip.file('resources/scripts/player/init.js'), null);
});

test('omits the navigation when a single artifact is selected for interaction review', async () => {
  const { input, content } = fixture();
  content['a/pages/main.html'] = '<button id="local">Try it</button>';
  const manuscript = await buildOverviewReviewManuscript({
    ...input, items: [...input.items], references: input.references.slice(0, 1),
  }, '1');
  const zip = await JSZip.loadAsync(manuscript.bytes);
  const index = await zip.file('index.html')!.async('string');
  assert.doesNotMatch(index, /id="sidebarList"|id="fabBtn"/);
  assert.match(index, /id="mainFrame"/);
  assert.match(index, /var paths = \["tasks\/a\/pages\/main.html"\]/);
});

test('reserves the Axure player entry names when task pages use index or start filenames', async () => {
  const { input, content } = fixture();
  const files = {
    'a/pages/index.html': '<link rel="stylesheet" href="../styles/theme.css"><a href="./start.html#details">Next</a>',
    'a/pages/start.html': '<a href="./index.html">Home</a><iframe src="./index-review.html"></iframe>',
    'a/pages/index-review.html': '<p>Unrelated to the player</p>',
  };
  Object.assign(content, files);
  for (const [digest, html] of Object.entries(files)) {
    input.tasks[0]!.files.push({ path: digest.slice(2), digest, size: Buffer.byteLength(html) });
  }
  input.references[0]!.path = 'pages/index.html';
  const snapshot = { ...input, items: [...input.items] };
  const zip = await JSZip.loadAsync((await buildOverviewReviewManuscript(snapshot, '1')).bytes);
  const read = (path: string) => zip.file(path)!.async('string');

  assert.deepEqual(Object.keys(zip.files).filter(path => /(?:^|\/)(?:index|start)\.html?$/i.test(path)),
    ['index.html', 'start.html']);
  assert.match(await read('index.html'), /"url":"tasks\/a\/pages\/index-review-review\.html","interactive":true,"home":true/);
  assert.match(await read('data/document.js'), /tasks\/a\/pages\/index-review-review\.html/);
  assert.match(await read('tasks/a/pages/index-review-review.html'), /href="\.\/start-review\.html#details"/);
  assert.match(await read('tasks/a/pages/index-review-review.html'), /href="\.\.\/styles\/theme\.css"/);
  assert.match(await read('tasks/a/pages/start-review.html'), /href="\.\/index-review-review\.html"/);
  assert.match(await read('tasks/a/pages/start-review.html'), /src="\.\/index-review\.html"/);

  const html = await JSZip.loadAsync((await buildOverviewReviewManuscript(snapshot, '12')).bytes);
  assert.ok(html.file('tasks/a/pages/index.html'));
  assert.ok(html.file('tasks/a/pages/start.html'));
});

test('packages only referenced visual assets and uses original file formats for single-file reviews', async () => {
  const { input, content } = fixture();
  const variants = ['cover.PNG', 'summary.pdf', 'notes.docx', 'schedule.xlsx', 'handoff.zip'];
  for (const path of variants) {
    const digest = `a/${path}`;
    content[digest] = `data for ${path}`;
    input.tasks[0]!.files.push({ path, digest, size: Buffer.byteLength(content[digest]!) });
    input.references.push({ itemId: path, taskId: 'a', path });
  }
  const snapshot = { ...input, items: [...input.items] };
  const visual = await buildOverviewReviewManuscript(snapshot, '2');
  const files = await JSZip.loadAsync(visual.bytes);
  assert.deepEqual(Object.keys(files.files), ['0001-cover.PNG']);
  await assert.rejects(buildOverviewReviewManuscript(snapshot, '3'), /请选择一份成果物/);
  const doc = await buildOverviewReviewManuscript(snapshot, '3', 'notes.docx');
  assert.equal(doc.filename, 'overview-review.docx');
  assert.match(doc.contentType, /wordprocessingml/);
  assert.equal(doc.bytes.toString(), content['a/notes.docx']);
  const sheet = await buildOverviewReviewManuscript(snapshot, '4');
  assert.equal(sheet.filename, 'overview-review.xlsx');
  assert.equal(sheet.bytes.toString(), content['a/schedule.xlsx']);
  const handoff = await buildOverviewReviewManuscript(snapshot, '11');
  assert.equal(handoff.filename, 'overview-review.zip');
  assert.equal(handoff.bytes.toString(), content['a/handoff.zip']);
  await assert.rejects(buildOverviewReviewManuscript(snapshot, '4', 'notes.docx'), /没有可用于本次评审/);
});

test('HTML and interaction archives omit unused icon fonts and keep available formats of used fonts', async () => {
  const { input, content } = fixture();
  content['a/pages/main.html'] = '<link rel="stylesheet" href="/styles/theme.css"><i class="icon-add"></i>';
  content['a/styles/fonts.css'] = `
    @font-face { font-family: "Animation"; src: url(motion.eot); src: url(motion.ttf), url(motion.svg#icons) }
    [class^=anim-], [class*=" anim-"] * { font-family: "Animation", sans-serif }
    @font-face { font-family: Icons; src: url(legacy.eot);
      src: url(legacy.eot?#iefix) format("embedded-opentype"), url(../fonts/font.woff2) format("woff2"), url(icons.svg#icons) }
    .icon-add::before { font-family: Icons }`;
  for (const type of ['12', '1'] as const) {
    const manuscript = await buildOverviewReviewManuscript({ ...input, items: [...input.items] }, type);
    const zip = await JSZip.loadAsync(manuscript.bytes);
    const css = await zip.file('tasks/a/styles/fonts.css')!.async('string');
    assert.doesNotMatch(css, /motion\.|legacy\.eot|icons\.svg/);
    assert.match(css, /url\("\.\.\/fonts\/font\.woff2"\) format\("woff2"\)/);
    assert.equal(await zip.file('tasks/a/fonts/font.woff2')!.async('string'), 'font');
  }
});

test('a matched icon rule still requires a packaged font, including hover and pseudo-elements', async () => {
  const { input, content } = fixture();
  content['a/pages/main.html'] = '<style>@font-face { font-family: Menu; src: url(missing.woff2) }</style>'
    + '<link rel="stylesheet" href="/styles/theme.css"><button class="menu">Menu</button>';
  content['a/styles/theme.css'] = '.menu:hover::before { font: 16px "Menu" }';
  await assert.rejects(buildOverviewReviewArchive({ ...input, items: [...input.items] }),
    /缺少评审文件：a\/pages\/missing\.woff2/);
});

test('an unused font name inside another family is not a match, but an inline use still blocks', async () => {
  const { input, content } = fixture();
  content['a/styles/fonts.css'] = '@font-face { font-family: Icons; src: url(missing.woff) } body { font-family: OtherIcons }';
  const snapshot = { ...input, items: [...input.items] };
  await buildOverviewReviewArchive(snapshot);
  content['a/pages/main.html'] += '<span style="font-family: ICONS, sans-serif"></span>';
  await assert.rejects(buildOverviewReviewArchive(snapshot), /缺少评审文件：a\/styles\/missing\.woff/);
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

test('identifies a timed-out review asset separately from other download failures', async () => {
  const { input, content } = fixture();
  content['a/pages/main.html'] = '<img src="https://cdn.example.test/cover.png?v=1">';
  const build = (error: Error) => buildOverviewReviewArchive({
    ...input, items: [...input.items], readExternal: async () => { throw error; },
  });
  await assert.rejects(build(new DOMException('Timed out', 'TimeoutError')), {
    message: '下载评审稿所需资源超时，请重试：https://cdn.example.test/cover.png',
  });
  await assert.rejects(build(new Error('External asset HTTP 404')), {
    message: '无法读取评审依赖：https://cdn.example.test/cover.png',
  });
});
