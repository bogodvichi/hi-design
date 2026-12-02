import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import JSZip from 'jszip';
import { overviewReviewMatchesFile, type WorkspaceOverviewReviewType } from '../../../packages/contracts/src/api/workspace-overview.ts';
import { buildOverviewReviewArchive, ReviewArchiveError } from './workspace-overview-review-archive.ts';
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
    const interaction = type === '1' ? await loadInteractionPlayer(input) : undefined;
    const bytes = await buildOverviewReviewArchive(input, interaction);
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

async function loadInteractionPlayer({ items, references }: Parameters<typeof buildOverviewReviewArchive>[0]) {
  const [player, document] = await Promise.all([
    readFile(new URL('interaction-player.html', axureAssets), 'utf8'),
    readFile(new URL('data/document.js', axureAssets), 'utf8'),
  ]);
  const referencesByItem = new Map(references.map(ref => [ref.itemId, ref]));
  const nodesByParent = new Map<string | null, typeof items>();
  for (const item of items) {
    const siblings = nodesByParent.get(item.parentId) ?? [];
    siblings.push(item);
    nodesByParent.set(item.parentId, siblings);
  }
  interface Page { id: string; pageName: string; type: 'Folder' | 'Wireframe'; url: string; children?: Page[] }
  return {
    player,
    addMetadata(zip: JSZip, archivePath: (taskId: string, path: string) => string) {
      function pages(parent: string | null): Page[] {
        return (nodesByParent.get(parent) ?? []).flatMap((item): Page[] => {
          if (item.kind === 'folder') {
            const children = pages(item.id);
            return children.length ? [{ id: '', pageName: item.name, type: 'Folder', url: '', children }] : [];
          }
          const ref = referencesByItem.get(item.id);
          if (!ref || !overviewReviewMatchesFile('1', ref.path)) return [];
          return [{
            id: item.id, pageName: item.name, type: 'Wireframe', url: overviewSharePath(archivePath(ref.taskId, ref.path)),
          }];
        });
      }
      // 羽点从 ZIP 读取站点地图识别交互稿，成果页面本身无需加载它。
      zip.file('data/document.js', document.replace(/var PAGES = \[[\s\S]*?\];(?=\s*\/\/ ===== PAGES END)/,
        () => `var PAGES = ${JSON.stringify(pages(null))};`).replaceAll('__AXURE_PROJECT_NAME__', '成果总览').replaceAll('__AXURE_ROOT_FOLDER__', '成果总览'));
    },
  };
}
