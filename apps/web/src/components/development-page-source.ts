import { parse, parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { baseDirFor, resolveProjectRelativePath } from './project-preview-assets';

export function developmentPageHash(url: string) {
  const page = new URL(url);
  return page.hash.startsWith('#/') ? page.hash : '#' + page.pathname + page.search;
}

export function developmentPageEntries(paths: ReadonlySet<string>, pageUrl: string) {
  const components = [...paths].filter(path => /\.vue$/i.test(path));
  const vue = [...paths].filter(path => {
    if (!isEditableHtmlPath(path)) return false;
    const dir = baseDirFor(path);
    return paths.has(`${dir}package.json`) && components.some(component => component.startsWith(dir));
  }).sort();
  const pathname = new URL(pageUrl).pathname;
  const route = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
  const html = resolveProjectRelativePath('', route.slice(1));
  // An unambiguous URL-to-file match only takes precedence for HTML served
  // directly. A Vite route can use the root index from a nested task folder.
  if (html && paths.has(html) && isEditableHtmlPath(html)) {
    return { entries: [html], vue: new Set(vue) };
  }
  return { entries: vue, vue: new Set(vue) };
}

function isEditableHtmlPath(path: string) {
  return /\.html?$/i.test(path) && !/(?:^|\/)(?:\.[^/]+|dist|node_modules)\//.test(path);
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
