import { readFile } from 'node:fs/promises';
import { SHARE_REVIEW_LOOPBACK } from '../../../packages/contracts/src/api/auth.ts';
import { previewNavigation } from '../../../packages/components/src/preview-navigation.ts';

const sidebarStyles = new URL('../../../packages/components/src/preview-page-sidebar.css', import.meta.url);
const dialogStyles = new URL('../../../packages/components/src/dialog-chrome.css', import.meta.url);
const tooltipStyles = new URL('../../../packages/components/src/tooltip.css', import.meta.url);
const toastStyles = new URL('../../../packages/components/src/operation-toast.css', import.meta.url);
const previewTemplate = new URL('../data/preview_template.html', import.meta.url);

export async function readPreviewTemplate(path: string | URL = previewTemplate): Promise<string> {
  const [html, sidebar, dialog, tooltip, toast] = await Promise.all([
    readFile(path, 'utf8'),
    readPreviewSidebarStyles(),
    readFile(dialogStyles, 'utf8'),
    readFile(tooltipStyles, 'utf8'),
    readFile(toastStyles, 'utf8'),
  ]);
  return html.replace('/* PREVIEW_NAV_CSS */', () => sidebar + '\n' + previewNavigation.styles)
    .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
    .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
    .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
    .replace('/*PREVIEW_DIALOG_STYLES*/', () => dialog)
    .replace('/*PREVIEW_TOOLTIP_STYLES*/', () => tooltip)
    .replace('/*PREVIEW_TOAST_STYLES*/', () => toast)
    .replace("/*DESKTOP_REVIEW_BRIDGE*/''", () => JSON.stringify(SHARE_REVIEW_LOOPBACK));
}

export function readPreviewSidebarStyles(): Promise<string> {
  return readFile(sidebarStyles, 'utf8');
}
