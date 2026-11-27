import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import type { WorkspaceOverviewItem } from '../../../packages/contracts/src/api/workspace-overview.ts';
import { overviewPreviewData, overviewSharePath } from './workspace-overview-share.ts';

const previewTemplate = new URL('../data/preview_template.html', import.meta.url);
export type OverviewReviewNavigation = Awaited<ReturnType<typeof loadOverviewReviewNavigation>>;

export async function loadOverviewReviewNavigation(
  items: WorkspaceOverviewItem[],
  pages: ReadonlyArray<{ itemId: string; taskId: string; path: string }>,
) {
  const template = await readFile(previewTemplate, 'utf8');
  function fragment(name: string): string {
    // The share template keeps these fragments inline for the hosted page.
    const match = new RegExp(`PREVIEW_NAV_${name}_START (?:\\*/|-->)([\\s\\S]*?)(?:/\\*|<!--) PREVIEW_NAV_${name}_END`).exec(template);
    if (!match) throw new Error(`Missing preview navigation fragment: ${name}`);
    return match[1]!.trim();
  }

  const sources = pages.map(page => ({
    id: page.itemId, name: posix.basename(page.path), path: `tasks/${page.taskId}/${page.path}`,
    preview: 'html' as const, updated: false,
  }));
  const pageIds = new Set(pages.map(page => page.itemId));
  const directoryItems = items.flatMap((item): WorkspaceOverviewItem[] => {
    if (item.kind === 'folder') return [item];
    return pageIds.has(item.id) ? [{ ...item, sourceId: item.id }] : [];
  });
  const data = overviewPreviewData('', '', directoryItems, sources, (_item, source) => overviewSharePath(source.path));
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  const sidebar = fragment('SIDEBAR');
  const openButton = fragment('OPEN');
  const css = fragment('CSS');
  const sharedScript = fragment('SCRIPT');

  function script(axure: boolean) {
    return `<script>(function() {
      ${sharedScript}
      var data = ${json};
      function init() {
        var frame = document.getElementById('mainFrame');
        var active = null;
        function highlight(file, item) {
          if (active && active !== item) {
            active.classList.remove('active');
            active.removeAttribute('aria-current');
          }
          active = item;
          active.classList.add('active');
          active.setAttribute('aria-current', 'page');
          frame.title = file.name;
        }
        function select(file, item) {
          highlight(file, item);
          ${axure ? 'window.$axure.page.navigate(file.url, true);' : 'frame.src = file.url;'}
        }
        var navigation = mountPreviewNavigation(data.files, data.overview, select, false);
        frame.addEventListener('load', function() {
          try {
            var path = frame.contentWindow.location.pathname;
            var selection = navigation.pages.find(function(page) {
              return page.item === active && new URL(page.file.url, location.href).pathname === path;
            }) || navigation.pages.find(function(page) {
              return new URL(page.file.url, location.href).pathname === path;
            });
            if (selection) highlight(selection.file, selection.item);
          } catch (error) {
            // An artifact can navigate its frame to an external origin.
          }
        });
        if (navigation.initial${axure ? " && (new URL(location.href).searchParams.has('reference') || !/(?:^#|&)(?:p|id)=/.test(location.hash))" : ''}) {
          select(navigation.initial.file, navigation.initial.item);
        }
      }
      ${axure ? 'window.jQuery(init);' : 'init();'}
    })();</script>`;
  }

  return {
    html: `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>成果总览</title>
      <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { display: flex; height: 100vh; overflow: hidden; }
        .archive-content { flex: 1; min-width: 0; position: relative; }
        .archive-content iframe { width: 100%; height: 100%; border: 0; }
        ${css}
      </style></head>
      <body>${sidebar}<main class="archive-content">${openButton}
        <iframe id="mainFrame" title="成果预览" allowfullscreen></iframe>
      </main>${script(false)}</body></html>`,
    axureStyle: `<style>
      ${css}
      #outerContainer > .sidebar { height: 100%; position: relative; z-index: 2; }
      #outerContainer > .fab-btn { z-index: 1001; }
      #sitemapControlFrameContainer, #sitemapHost, #lsplitbar { display: none !important; }
    </style>`,
    axureControls: sidebar + openButton,
    axureScript: script(true),
  };
}
