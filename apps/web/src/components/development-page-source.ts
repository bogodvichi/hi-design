import { parse, parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5';
import type { PagePilotDocument, WorkspaceCollabContext } from '@open-design/contracts';
import { fetchProjectFileText } from '../providers/registry';
import { resolveProjectRelativePath } from './project-preview-assets';

export type PreparedPagePilotSource = PagePilotDocument & { embeddedRange?: { start: number; end: number } };

export function resolvePagePilotSource(document: PagePilotDocument): PreparedPagePilotSource | null {
  if (document.embeddedHtml === undefined) return document;
  const embeddedRange = embeddedTemplateRange(document.embeddedHtml, document.source);
  return embeddedRange ? { ...document, embeddedRange } : null;
}

export function pagePilotMarkup(source: PreparedPagePilotSource | null, markup: string) {
  const range = source?.embeddedRange;
  if (!range || source.embeddedHtml === undefined) return markup;
  return source.embeddedHtml.slice(0, range.start) + markup + source.embeddedHtml.slice(range.end);
}

export async function readPagePilotStylesheets(projectId: string, assetFile: string, refs: string[],
  knownFiles: ReadonlySet<string> | null, workspaceContext: WorkspaceCollabContext | null | undefined, signal: AbortSignal) {
  const byPath = new Map<string, string[]>();
  for (const href of refs) {
    const rootRelative = href.startsWith('/') && !href.startsWith('//');
    const local = resolveProjectRelativePath(assetFile, rootRelative ? `.${href}` : href);
    const taskRoot = rootRelative ? resolveProjectRelativePath('', href.slice(1)) : null;
    const candidates = [taskRoot, local].filter((file): file is string => !!file && /\.css$/i.test(file));
    const file = knownFiles ? candidates.find(path => knownFiles.has(path)) : candidates[0];
    if (file) byPath.set(file, [...(byPath.get(file) ?? []), href]);
  }
  const sheets = await Promise.all([...byPath].map(async ([filePath, hrefs]) => ({
    filePath, hrefs, text: await fetchProjectFileText(projectId, filePath, { cache: 'no-store', workspaceContext, signal }),
  })));
  return sheets.flatMap(({ filePath, hrefs, text }) => signal.aborted || text === null ? [] : [{ filePath, hrefs, text }]);
}

function elements(node: Html.ParentNode) {
  return node.childNodes.filter((child): child is Html.Element => 'tagName' in child);
}

function anchor(node: Html.Element) {
  if (node.tagName === 'script' && !node.attrs.some(attr => attr.name === 'type' && attr.value.toLowerCase() === 'text/x-template')) return null;
  const id = node.attrs.find(attr => attr.name === 'id')?.value;
  return id ? `${node.tagName}:${id}` : null;
}

/** Match the editable fragment inside the compiled page without running its builder. */
export function embeddedTemplateRange(html: string, fragment: string): { start: number; end: number } | null {
  if (!fragment.trim()) return null;
  const document = parse(html, { sourceCodeLocationInfo: true });
  const root = elements(document).find(node => node.tagName === 'html');
  const body = root && elements(root).find(node => node.tagName === 'body');
  const bodyLocation = body?.sourceCodeLocation;
  if (!body || !bodyLocation?.startTag || !bodyLocation.endTag) return null;
  const first = html.indexOf(fragment, bodyLocation.startTag.endOffset);
  if (first >= 0 && first + fragment.length <= bodyLocation.endTag.startOffset && html.lastIndexOf(fragment) === first) {
    return { start: first, end: first + fragment.length };
  }

  // Source edits can make the compiled copy stale. Match contiguous, uniquely
  // identified top-level elements so a later edit can still use the old shell.
  // Inline executable scripts never participate in this fallback.
  const editable = elements(parseFragment(fragment)).filter(node => node.tagName !== 'style');
  const anchors = editable.map(anchor);
  if (!anchors.length || anchors.some(key => key === null) || new Set(anchors).size !== anchors.length) return null;
  const children = elements(body);
  const indexes = anchors.map(key => children.findIndex(node => anchor(node) === key));
  if (indexes[0] === -1 || indexes.some((index, i) => index !== indexes[0]! + i)
    || anchors.some(key => children.filter(node => anchor(node) === key).length !== 1)) return null;
  const start = children[indexes[0]!]?.sourceCodeLocation?.startOffset;
  const end = children[indexes.at(-1)!]?.sourceCodeLocation?.endOffset;
  return start !== undefined && end !== undefined ? { start, end } : null;
}
