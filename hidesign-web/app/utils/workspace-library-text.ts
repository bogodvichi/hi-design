import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const JSZip = require('jszip');
const MAX_INDEX_BYTES = 100 * 1024 * 1024;
const TEXT_EXTENSIONS = ['md', 'txt', 'csv', 'json', 'html', 'htm'];
const DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'pptx', 'xlsx'];
export function workspaceLibraryCanIndex(name: string): boolean {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  return TEXT_EXTENSIONS.includes(extension) || DOCUMENT_EXTENSIONS.includes(extension);
}
export interface LibraryTextIndex { text?: string; indexStatus: 'ready' | 'unsupported' | 'failed' }
interface IndexEntry { name: string; dir: boolean; _data?: { uncompressedSize?: number }; async(type: 'string'): Promise<string> }

function xmlText(xml: string): string {
  return xml.replace(/<[^<>]*>/g, ' ').replace(/&#(x[\da-f]+|\d+);/gi, (_, value: string) => {
    const code = value.startsWith('x') ? parseInt(value.slice(1), 16) : Number(value);
    return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  }).replace(/&(amp|lt|gt|quot|apos);/g, (_, entity: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity] || '').replace(/\s+/g, ' ').trim();
}
export async function extractWorkspaceLibraryText(name: string, bytes: Buffer): Promise<LibraryTextIndex> {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (TEXT_EXTENSIONS.includes(extension)) return { text: bytes.toString('utf8'), indexStatus: 'ready' };
  if (!DOCUMENT_EXTENSIONS.includes(extension)) return { indexStatus: 'unsupported' };
  try {
    if (extension === 'pdf') {
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useSystemFonts: true });
      try {
        const pdf = await task.promise;
        const pages: string[] = [];
        let size = 0;
        for (let page = 1; page <= pdf.numPages; page++) {
          const content = await (await pdf.getPage(page)).getTextContent();
          const text = content.items.map(item => 'str' in item ? item.str : '').join(' ');
          size += Buffer.byteLength(text);
          if (size > MAX_INDEX_BYTES) return { indexStatus: 'failed' };
          pages.push(text);
        }
        return { text: pages.join('\n'), indexStatus: 'ready' };
      } finally { await task.destroy(); }
    }
    const zip = await JSZip.loadAsync(bytes);
    const entries = (Object.values(zip.files) as IndexEntry[]).filter(file => !file.dir && /^(word\/(document|header\d*|footer\d*|footnotes|endnotes)|ppt\/slides\/slide\d+|xl\/(sharedStrings|worksheets\/sheet\d+))\.xml$/i.test(file.name));
    const expanded = entries.reduce((sum, file) => sum + (file._data?.uncompressedSize ?? MAX_INDEX_BYTES + 1), 0);
    if (!entries.length || expanded > MAX_INDEX_BYTES) return { indexStatus: 'failed' };
    const texts: string[] = [];
    for (const file of entries) texts.push(xmlText(await file.async('string')));
    return { text: texts.join('\n'), indexStatus: 'ready' };
  } catch { return { indexStatus: 'failed' }; }
}
