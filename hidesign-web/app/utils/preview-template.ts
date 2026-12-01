import { readFile } from 'node:fs/promises';
import { SHARE_REVIEW_LOOPBACK } from '../../../packages/contracts/src/api/auth.ts';
import { previewNavigation } from '../../../packages/components/src/preview-navigation.ts';

const sidebarStyles = new URL('../../../packages/components/src/preview-page-sidebar.css', import.meta.url);
const dialogStyles = new URL('../../../packages/components/src/dialog-chrome.css', import.meta.url);
const previewTemplate = new URL('../data/preview_template.html', import.meta.url);

export async function readPreviewTemplate(path: string | URL = previewTemplate): Promise<string> {
  const [html, sidebar, dialog] = await Promise.all([
    readFile(path, 'utf8'),
    readPreviewSidebarStyles(),
    readFile(dialogStyles, 'utf8'),
  ]);
  return html.replace('/* PREVIEW_NAV_CSS */', () => sidebar + '\n' + previewNavigation.styles)
    .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
    .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
    .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
    .replace('/*PREVIEW_DIALOG_STYLES*/', () => dialog)
    .replace("/*DESKTOP_REVIEW_BRIDGE*/''", () => JSON.stringify(SHARE_REVIEW_LOOPBACK));
}

export function readPreviewSidebarStyles(): Promise<string> {
  return readFile(sidebarStyles, 'utf8');
}
