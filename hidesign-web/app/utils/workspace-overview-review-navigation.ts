import { posix } from 'node:path';
import type { WorkspaceOverviewItem } from '../../../packages/contracts/src/api/workspace-overview.ts';
import { renderPreviewArchive } from '../../../packages/components/src/preview-navigation.ts';
import { readPreviewSidebarStyles } from './preview-template.ts';
import { overviewPreviewData, overviewSharePath } from './workspace-overview-share.ts';

export async function loadOverviewReviewNavigation(
  items: WorkspaceOverviewItem[],
  pages: ReadonlyArray<{ itemId: string; path: string; archivePath: string }>,
  interactionPlayer?: string,
) {
  const sources = pages.map(page => ({
    id: page.itemId, name: posix.basename(page.path), path: page.archivePath,
    preview: 'html' as const, updated: false,
  }));
  const pageIds = new Set(pages.map(page => page.itemId));
  const directoryItems = items.flatMap((item): WorkspaceOverviewItem[] => {
    if (item.kind === 'folder') return [item];
    return pageIds.has(item.id) ? [{ ...item, sourceId: item.id }] : [];
  });
  const data = overviewPreviewData('', '', directoryItems, sources, (_item, source) => overviewSharePath(source.path));
  const reviewFiles = data.files.filter(file => file.url);
  const home = reviewFiles.find(file => file.home) ?? reviewFiles[0];
  const player = interactionPlayer?.replace('/* REVIEW_PAGE_URLS */ []', () =>
    JSON.stringify([home?.url, ...reviewFiles.filter(file => file !== home).map(file => file.url)].filter(Boolean))
      .replace(/</g, '\\u003c')) ?? '';
  const sidebar = !interactionPlayer || pages.length > 1 ? await readPreviewSidebarStyles() : '';
  return renderPreviewArchive({ title: '成果总览', data, sidebarStyles: sidebar, player });
}
