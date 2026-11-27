import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import { load } from 'cheerio';
import JSZip from 'jszip';
import { overviewReviewMatchesFile, type WorkspaceOverviewReviewType } from '../../../packages/contracts/src/api/workspace-overview.ts';
import { buildOverviewReviewArchive, ReviewArchiveError } from './workspace-overview-review-archive.ts';
import type { OverviewReviewNavigation } from './workspace-overview-review-navigation.ts';
import { overviewSharePath } from './workspace-overview-share.ts';

const axureAssets = new URL('../../../apps/web/public/axure-prototype/', import.meta.url);
const mb = 1024 * 1024;
const zipType = 'application/zip';
const fileTypes = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': zipType,
} as const;

export async function buildOverviewReviewManuscript(
  input: Parameters<typeof buildOverviewReviewArchive>[0],
  type: WorkspaceOverviewReviewType,
  referenceId?: string,
) {
  if (type === '12' || type === '1') {
    const bytes = await buildOverviewReviewArchive(input, type === '1'
      ? (zip, nav, archivePath) => addAxureRuntime(zip, input, nav, archivePath)
      : undefined);
    return { bytes, filename: type === '1' ? 'overview-interaction.zip' : 'overview-review.zip', contentType: zipType };
  }

  const matching = input.references.filter(ref => overviewReviewMatchesFile(type, ref.path));
  const candidates = referenceId ? matching.filter(ref => ref.itemId === referenceId) : matching;
  if (!candidates.length) {
    const format = { '2': '图片', '3': 'PDF 或 Word 文稿', '4': 'XLSX 表格', '11': 'Pixso-Handoff 导出包' }[type];
    throw new ReviewArchiveError(`成果总览中没有可用于本次评审的${format}`);
  }
  if (type !== '2' && candidates.length !== 1) {
    throw new ReviewArchiveError('成果总览中有多份匹配的稿件，请选择一份成果物');
  }

  const limit = ({ '2': 500, '3': 100, '4': 10, '11': 500 })[type] * mb;
  const entries = new Map(input.tasks.map(task => [task.taskId, new Map(task.files.map(file => [file.path, file]))]));
  const zip = new JSZip();
  let size = 0;
  for (const [index, ref] of candidates.entries()) {
    const entry = entries.get(ref.taskId)?.get(ref.path);
    const missing = () => new ReviewArchiveError(`缺少评审文件：${ref.taskId}/${ref.path}`);
    if (!entry) throw missing();
    const overLimit = () => new ReviewArchiveError(`评审稿必须小于 ${limit / mb} MB`);
    if (size + entry.size >= limit) throw overLimit();
    const bytes = await input.readBlob(entry.digest).catch(() => { throw missing(); });
    size += bytes.length;
    if (size >= limit) throw overLimit();
    if (type === '2') {
      zip.file(`${String(index + 1).padStart(4, '0')}-${posix.basename(ref.path)}`, bytes);
    } else {
      const extension = posix.extname(ref.path).toLowerCase() as keyof typeof fileTypes;
      return { bytes, filename: `overview-review${extension}`, contentType: fileTypes[extension] };
    }
  }
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (bytes.length >= limit) throw new ReviewArchiveError('视觉评审稿必须小于 500 MB');
  return { bytes, filename: 'overview-visual.zip', contentType: zipType };
}

async function addAxureRuntime(
  zip: JSZip,
  { items, references }: Parameters<typeof buildOverviewReviewArchive>[0],
  navigation: OverviewReviewNavigation,
  archivePath: (taskId: string, path: string) => string,
) {
  const asset = (path: string) => readFile(new URL(path, axureAssets));
  const manifest = JSON.parse((await asset('skeleton-manifest.json')).toString()) as string[];
  const prototypeFiles = manifest.filter(path => /^(?:resources|plugins|data)\//.test(path));
  for (const path of prototypeFiles) zip.file(path, await asset(path));
  for (const path of ['index.html', 'start.html']) {
    const $ = load((await asset(path)).toString());
    $('head').append(navigation.axureStyle);
    $('#outerContainer').prepend(navigation.axureControls);
    $('body').append(navigation.axureScript);
    zip.file(path, $.html());
  }

  const referencesByItem = new Map(references.map(ref => [ref.itemId, ref]));
  const nodesByParent = new Map<string | null, typeof items>();
  for (const item of items) {
    const siblings = nodesByParent.get(item.parentId) ?? [];
    siblings.push(item);
    nodesByParent.set(item.parentId, siblings);
  }
  interface Page { id: string; pageName: string; type: 'Folder' | 'Wireframe'; url: string; children?: Page[] }
  const prepared = new Map<string, Page>();
  async function pages(parent: string | null): Promise<Page[]> {
    const result: Page[] = [];
    for (const item of nodesByParent.get(parent) ?? []) {
      if (item.kind === 'folder') {
        const children = await pages(item.id);
        if (children.length) result.push({ id: '', pageName: item.name, type: 'Folder', url: '', children });
        continue;
      }
      const ref = referencesByItem.get(item.id);
      if (!ref || !overviewReviewMatchesFile('1', ref.path)) continue;
      const path = archivePath(ref.taskId, ref.path);
      const existing = prepared.get(path);
      if (existing) {
        result.push({ ...existing, pageName: item.name });
        continue;
      }
      const page: Page = { id: item.id, pageName: item.name, type: 'Wireframe', url: overviewSharePath(path) };
      const entry = zip.file(path);
      if (!entry) throw new ReviewArchiveError(`缺少评审文件：${ref.taskId}/${ref.path}`);
      const metadataPath = `files/${item.id}/data.js`;
      const $ = load(await entry.async('string'));
      const relative = (target: string) => overviewSharePath(posix.relative(posix.dirname(path), target));
      const scripts = [
        'jquery-3.2.1.min.js', 'axure/axQuery.js', 'axure/globals.js', 'axutils.js',
        'axure/annotation.js', 'axure/axQuery.std.js', 'axure/doc.js', 'messagecenter.js',
        'axure/events.js', 'axure/recording.js', 'axure/action.js', 'axure/expr.js',
        'axure/geometry.js', 'axure/flyout.js', 'axure/model.js', 'axure/repeater.js',
        'axure/sto.js', 'axure/utils.temp.js', 'axure/variables.js', 'axure/drag.js',
        'axure/move.js', 'axure/visibility.js', 'axure/style.js', 'axure/adaptive.js',
        'axure/tree.js', 'axure/init.temp.js', 'axure/legacy.js', 'axure/viewer.js',
        'axure/math.js', 'axure/jquery.nicescroll.min.js',
      ].map(script => `resources/scripts/${script}`);
      for (const script of [...scripts, 'data/document.js', metadataPath]) {
        $('head').append($('<script>').attr('src', relative(script)));
      }
      const axurePaths = {
        getTransparentGifPath: 'resources/images/transparent.gif',
        getOtherPath: 'resources/Other.html',
        getReloadPath: 'resources/reload.html',
      };
      $('head').append($('<script>').text(Object.entries(axurePaths)
        .map(([method, path]) => `$axure.utils.${method} = () => ${JSON.stringify(relative(path))};`).join('\n')));
      for (const stylesheet of ['resources/css/axure_rp_page.css', 'data/styles.css']) {
        $('head').append($('<link>').attr({ rel: 'stylesheet', href: relative(stylesheet) }));
      }
      if (!$('#base').length) $('body').contents().wrapAll('<div id="base"></div>');
      zip.file(path, $.html());
      zip.file(metadataPath, `$axure.loadCurrentPage(${JSON.stringify({
        url: page.url, pageName: page.pageName,
        defaultAdaptiveView: { id: '', size: { width: 0, height: 0 } },
        adaptiveViews: [], size: { width: 0, height: 0 },
        variables: ['OnLoadVariable'], sketchKeys: ['s0'], masters: {}, objectPaths: {},
        page: { packageId: page.id, type: 'Axure:Page', name: '', pageName: page.pageName,
          notes: { widgetNotes: [], ownerToFns: {} }, annotations: [], diagram: { objects: [] }, style: { pageAlignment: 'center' } },
      })});`);
      prepared.set(path, page);
      result.push(page);
    }
    return result;
  }
  const nodes = await pages(null);
  const template = (await asset('data/document.js')).toString();
  zip.file('data/document.js', template.replace(/var PAGES = \[[\s\S]*?\];(?=\s*\/\/ ===== PAGES END)/,
    () => `var PAGES = ${JSON.stringify(nodes)};`).replaceAll('__AXURE_PROJECT_NAME__', '成果总览').replaceAll('__AXURE_ROOT_FOLDER__', '成果总览'));
}
