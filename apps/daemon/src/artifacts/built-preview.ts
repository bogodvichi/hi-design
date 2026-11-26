import path from 'node:path';
import { load } from 'cheerio';

/** Resolve a preview copy only; the source file and build tree remain untouched. */
export async function resolveBuiltPreviewHtml(
  name: string,
  html: string,
  readText: (name: string) => Promise<string>,
): Promise<string> {
  const parts = name.split('/');
  const snapshotIndex = parts.indexOf('.od-preview');
  if (snapshotIndex >= 0 && /^[a-f0-9]{64}$/.test(parts[snapshotIndex + 1] ?? '')) {
    const sourceName = [...parts.slice(0, snapshotIndex), ...parts.slice(snapshotIndex + 2)].join('/');
    return withSavedBusinessOverrides(html, await readText(sourceName));
  }
  const builtIndex = parts.lastIndexOf('dist');
  if (builtIndex >= 0) {
    const sourceName = [...parts.slice(0, builtIndex), ...parts.slice(builtIndex + 1)].join('/');
    let source: string;
    try { source = await readText(sourceName); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return html; throw error; }
    const owner = await resolveBuiltPreviewDocument(sourceName, source, readText);
    return owner?.entry === name ? withSavedBusinessOverrides(html, source) : html;
  }
  const built = await resolveBuiltPreviewDocument(name, html, readText);
  if (!built?.html) return html;
  const ownerDir = path.posix.dirname(name);
  const buildRoot = built.root;
  const builtName = built.entry;
  const output = load(built.html);
  const prefix = path.posix.relative(ownerDir, buildRoot);
  // Rewrite actual markup attributes only. Inline JS may contain tag-shaped strings.
  output('script[src],link[href],img[src],source[src],video[poster],iframe[src]').each((_index, element) => {
    for (const attr of ['src', 'href', 'poster']) {
      const value = output(element).attr(attr);
      if (value?.startsWith('/') && !value.startsWith('//')) {
        output(element).attr(attr, `${prefix}/${value.slice(1)}`);
      } else if (value && !/^(?:[a-z][a-z\d+.-]*:|#)/i.test(value)) {
        const builtDir = path.posix.dirname(builtName);
        output(element).attr(attr, path.posix.relative(ownerDir, path.posix.join(builtDir, value)));
      }
    }
  });
  return output.html();
}

/** Saved business edits belong to the source HTML, including runtime-rendered elements. */
export function withSavedBusinessOverrides(html: string, source: string): string {
  const original = load(source);
  const selectors = ['script#od-manual-edit-runtime-overrides[type="application/json"]',
    'style[data-od-manual-edit-runtime-overrides]', 'script#od-manual-edit-runtime-apply'];
  if (!selectors.some(selector => original(selector).length)) return html;
  const output = load(html);
  for (const selector of selectors) {
    const element = original(selector).first();
    if (!element.length) continue;
    output(selector).remove();
    output(selector.endsWith('runtime-apply') ? 'body' : 'head').append(original.html(element));
  }
  return output.html();
}

/** Discover a conventional Vite build without running project scripts. */
export async function resolveBuiltPreviewDocument(
  name: string,
  html: string,
  readText: (name: string) => Promise<string>,
  prepare?: (appRoot: string, entry: string) => Promise<{ root: string; entry: string; html: string; requiresDocumentUrl: true }>,
): Promise<{ root: string; entry: string; html: string | null; requiresDocumentUrl: boolean } | null> {
  if (name.split('/').includes('dist')) return null;
  const $ = load(html);
  const modules = $('script[type="module"][src]').toArray()
    .map((element) => $(element).attr('src')!)
    .filter((src) => !/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src));
  if (modules.length === 0) return null;

  const ownerDir = path.posix.dirname(name);
  let appRoot = ownerDir;
  let vitePackage = false;
  for (let dir = ownerDir; ; dir = path.posix.dirname(dir)) {
    try {
      const pkg = JSON.parse(await readText(path.posix.join(dir, 'package.json')));
      if (pkg?.dependencies?.vite || pkg?.devDependencies?.vite
        || Object.values(pkg?.scripts ?? {}).some((command) => typeof command === 'string' && /\bvite\b/.test(command))) {
        appRoot = dir;
        vitePackage = true;
      }
      // A nearest package owns this file; do not borrow a parent app's build.
      break;
    } catch (error) {
      // A malformed nearest package still owns this file. Keep its original
      // preview instead of silently displaying an ancestor application's build.
      if (error instanceof SyntaxError) return null;
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (dir === '.') break;
  }
  if (!vitePackage && !modules.some((src) => src.startsWith('/src/'))) return null;
  if (prepare && vitePackage) {
    const built = await prepare(appRoot, path.posix.relative(appRoot, name));
    return { ...built, html: withSavedBusinessOverrides(built.html, html) };
  }
  const buildRoot = path.posix.join(appRoot, 'dist');
  const builtName = path.posix.join(buildRoot, path.posix.relative(appRoot, name));
  let built: string;
  try {
    built = await readText(builtName);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { root: buildRoot, entry: builtName, html: null, requiresDocumentUrl: true };
  }
  // Built applications can resolve URLs inside bundled libraries, beyond what
  // their entry HTML or declared router dependencies reveal.
  return { root: buildRoot, entry: builtName, html: withSavedBusinessOverrides(built, html), requiresDocumentUrl: true };
}
