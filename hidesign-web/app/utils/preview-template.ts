import { readFile } from 'node:fs/promises';

const sidebarStyles = new URL('../../../packages/components/src/preview-page-sidebar.css', import.meta.url);
const previewTemplate = new URL('../data/preview_template.html', import.meta.url);

export async function readPreviewTemplate(path: string | URL = previewTemplate): Promise<string> {
  const [html, css] = await Promise.all([
    readFile(path, 'utf8'),
    readFile(sidebarStyles, 'utf8'),
  ]);
  return html.replace('/*PREVIEW_PAGE_SIDEBAR_STYLES*/', () => css);
}
