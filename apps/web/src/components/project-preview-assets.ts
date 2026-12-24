import type { WorkspaceCollabContext } from '@open-design/contracts';
import { projectRawUrl } from '../providers/registry';
import { workspaceProjectHeaders } from '../state/projects';
import {
  normalizeRootRelativeProjectAssetRefs,
  resolveRelativeAssetPath,
  rewriteInlinedCssAssetRefs,
  rewriteInlinedScriptAssetRefs,
  rewriteProjectAssetRefsToRawUrls,
} from './file-viewer-preview-assets';

export function baseDirFor(fileName: string): string {
  const idx = fileName.lastIndexOf('/');
  return idx >= 0 ? fileName.slice(0, idx + 1) : '';
}

function isBlockedPreviewAssetScheme(assetRef: string): boolean {
  const clean = assetRef.replace(/[\s\u0000-\u001F\u007F-\u009F]/g, '');
  return /^(?:javascript|data):/i.test(clean);
}

export interface PreviewAssetAccess {
  /**
   * `null` keeps the historical conservative lane used while an authoritative
   * task file list is unavailable: no membership-confirmed rewrites happen.
   */
  paths: ReadonlySet<string> | null;
  /** Resolve a canonical member to the exact path and source that own it. */
  resolve(path: string): { path: string; source: 'task' | 'git-context' } | null;
  /** URL for the winning source, never for a shadowed path spelling. */
  urlFor(resolution: { path: string; source: 'task' | 'git-context' }): string;
  /** Read the winning source, never a shadowed runner copy. */
  fetchText(resolution: { path: string; source: 'task' | 'git-context' }): Promise<string | null>;
  /** Rewrite every confirmed HTML subresource to its winning explicit URL. */
  rewriteAll: boolean;
}

export async function inlineRelativeAssets(
  html: string,
  projectId: string,
  fileName: string,
  projectFilePaths: ReadonlySet<string> | null = null,
  workspaceContext?: WorkspaceCollabContext | null,
  hasScopedBase = false,
): Promise<string> {
  const toRawUrl = (projectPath: string) =>
    projectRawUrl(projectId, projectPath, workspaceContext);
  // Root-relative project asset refs (confirmed against the real file list)
  // become owner-relative first, so the stylesheet/script inlining below and
  // the srcDoc <base href> rebasing treat them like any other relative ref.
  const normalized = projectFilePaths
    ? normalizeRootRelativeProjectAssetRefs(html, fileName, projectFilePaths)
    : html;

  const replacements: Array<Promise<{ from: string; to: string } | null>> = [];
  const links = normalized.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of links) {
    const rel = readHtmlAttr(tag, 'rel');
    const href = readHtmlAttr(tag, 'href');
    if (!rel || !/\bstylesheet\b/i.test(rel) || !href) continue;
    replacements.push(
      fetchTaskRelativeText(projectId, fileName, href, workspaceContext).then((asset) =>
        asset == null
          ? null
          : {
              from: tag,
              to:
                `<style data-od-inline-asset="${escapeHtmlAttr(href)}">\n` +
                `${rewriteInlinedCssAssetRefs(asset.text, asset.filePath, projectFilePaths, toRawUrl)
                  .replace(/<\/style/gi, '<\\/style')}\n</style>`,
            },
      ),
    );
  }

  const scripts = normalized.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script>/gi) ?? [];
  const scopedScripts = new Map<string, string>();
  for (const tag of scripts) {
    const src = readHtmlAttr(tag, 'src');
    if (!src) continue;
    const open = tag.match(/^<script\b[^>]*>/i)?.[0] ?? '<script>';
    const attrs = open
      .replace(/^<script/i, '')
      .replace(/>$/i, '')
      .replace(/\ssrc\s*=\s*(['"])[\s\S]*?\1/i, '');
    const deferred = /\sdefer(?:\s|=|$)/i.test(attrs) && !/\sasync(?:\s|=|$)/i.test(attrs)
      && /^(?:(?:application|text)\/javascript)?$/i.test(readHtmlAttr(open, 'type') ?? '');
    // Let the browser preserve both execution order and the bundle's own
    // resource base only when the scoped preview can serve this member.
    const path = deferred && hasScopedBase && resolveRelativeAssetPath(fileName, src);
    if (path && projectFilePaths?.has(path)) {
      scopedScripts.set(path, src.split(/[?#]/)[0]!);
      continue;
    }
    replacements.push(
      fetchTaskRelativeText(projectId, fileName, src, workspaceContext).then((asset) => {
        if (asset == null) return null;
        const js = projectFilePaths
          ? rewriteInlinedScriptAssetRefs(asset.text, asset.filePath, projectFilePaths, toRawUrl)
          : asset.text;
        if (deferred) {
          // The parser has already queued the data script. Restore its URL
          // before execution without changing the bundle or fetching it again.
          const restore = js.includes('currentScript')
            ? `<script>document.currentScript.previousElementSibling.src=${JSON.stringify(src).replace(/</g, '\\u003c')}</script>`
            : '';
          return { from: tag, to: `<script${attrs} src="data:text/javascript;charset=utf-8,${encodeURIComponent(js)}"></script>${restore}` };
        }
        return {
          from: tag,
          to: `<script${attrs}>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`,
        };
      }),
    );
  }

  const resolved = (await Promise.all(replacements)).filter(
    (item): item is { from: string; to: string } => item !== null,
  );
  const inlined = resolved.reduce(
    (next, { from, to }) => next.replace(from, () => to),
    normalized,
  );
  return workspaceContext?.workspaceType === 'team' && projectFilePaths
    ? rewriteProjectAssetRefsToRawUrls(inlined, fileName, projectFilePaths, path => scopedScripts.get(path) ?? toRawUrl(path))
    : inlined;
}

/**
 * URL a task-directory asset is served from inside a srcDoc preview. The
 * task route stays exactly as the ordinary task preview serves it: the daemon
 * owns project authority, so no Workspace identifier is ever duplicated into
 * an iframe URL.
 */
export function taskPreviewAssetUrl(
  projectId: string,
  projectPath: string,
  workspaceContext?: WorkspaceCollabContext | null,
): string {
  return projectRawUrl(projectId, projectPath, workspaceContext);
}

/** Read one asset through the preview's own authorization headers. */
export function fetchPreviewAssetText(
  url: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<string | null> {
  return fetchText(url, workspaceContext);
}

/**
 * Inline linked CSS/JS and rewrite confirmed subresources through one asset
 * authority. The ordinary task-only caller keeps its positional API above;
 * mixed task/runner previews pass a combined index where task paths win.
 */
export async function inlinePreviewAssets(
  html: string,
  fileName: string,
  access: PreviewAssetAccess,
): Promise<string> {
  const toRawUrl = (projectPath: string) => {
    const resolved = access.resolve(projectPath);
    return access.urlFor(resolved ?? { path: projectPath, source: 'task' });
  };
  // Root-relative project asset refs (confirmed against the real file list)
  // become owner-relative first, so the stylesheet/script inlining below and
  // the srcDoc <base href> rebasing treat them like any other relative ref.
  const normalized = access.paths
    ? normalizeRootRelativeProjectAssetRefs(html, fileName, access.paths)
    : html;

  const replacements: Array<Promise<{ from: string; to: string } | null>> = [];
  const links = normalized.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of links) {
    const rel = readHtmlAttr(tag, 'rel');
    const href = readHtmlAttr(tag, 'href');
    if (!rel || !/\bstylesheet\b/i.test(rel) || !href) continue;
    replacements.push(
      fetchConfirmedRelativeText(fileName, href, access).then((asset) =>
        asset == null
          ? null
          : {
              from: tag,
              to:
                `<style data-od-inline-asset="${escapeHtmlAttr(href)}">\n` +
                `${rewriteInlinedCssAssetRefs(asset.text, asset.filePath, access.paths, toRawUrl, {
                  requireMembership: true,
                })
                  .replace(/<\/style/gi, '<\\/style')}\n</style>`,
            },
      ),
    );
  }

  const scripts = normalized.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script>/gi) ?? [];
  for (const tag of scripts) {
    const src = readHtmlAttr(tag, 'src');
    if (!src) continue;
    replacements.push(
      fetchConfirmedRelativeText(fileName, src, access).then((asset) => {
        if (asset == null) return null;
        const js = access.paths
          ? rewriteInlinedScriptAssetRefs(asset.text, asset.filePath, access.paths, toRawUrl)
          : asset.text;
        const open = tag.match(/^<script\b[^>]*>/i)?.[0] ?? '<script>';
        const attrs = open
          .replace(/^<script/i, '')
          .replace(/>$/i, '')
          .replace(/\ssrc\s*=\s*(['"])[\s\S]*?\1/i, '');
        return {
          from: tag,
          to: `<script${attrs}>\n${js.replace(/<\/script/gi, '<\\/script')}\n</script>`,
        };
      }),
    );
  }

  const resolved = (await Promise.all(replacements)).filter(
    (item): item is { from: string; to: string } => item !== null,
  );
  const inlined = resolved.reduce(
    (next, { from, to }) => next.replace(from, () => to),
    normalized,
  );
  return access.rewriteAll && access.paths
    ? rewriteProjectAssetRefsToRawUrls(inlined, fileName, access.paths, toRawUrl)
    : inlined;
}

async function fetchConfirmedRelativeText(
  ownerFileName: string,
  assetRef: string,
  access: PreviewAssetAccess,
): Promise<{ filePath: string; text: string } | null> {
  const filePath = resolveProjectRelativePath(ownerFileName, assetRef);
  if (!filePath) return null;
  const resolved = access.paths === null
    ? { path: filePath, source: 'task' as const }
    : access.resolve(filePath);
  if (!resolved) return null;
  const text = await access.fetchText(resolved);
  return text == null ? null : { filePath: resolved.path, text };
}

async function fetchTaskRelativeText(
  projectId: string,
  ownerFileName: string,
  assetRef: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<{ filePath: string; text: string } | null> {
  const filePath = resolveProjectRelativePath(ownerFileName, assetRef);
  if (!filePath) return null;
  const text = await fetchText(
    projectRawUrl(projectId, filePath, workspaceContext),
    workspaceContext,
  );
  return text == null ? null : { filePath, text };
}

async function fetchText(
  url: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<string | null> {
  try {
    const resp = await fetch(
      url,
      workspaceContext
        ? { headers: workspaceProjectHeaders(workspaceContext) }
        : undefined,
    );
    if (!resp.ok) return null;
    return await resp.text();
  } catch {
    return null;
  }
}

export function resolveProjectRelativePath(ownerFileName: string, assetRef: string): string | null {
  if (isBlockedPreviewAssetScheme(assetRef)) return null;
  if (/^(?:https?:|data:|blob:|mailto:|tel:|#|\/)/i.test(assetRef)) return null;
  try {
    const url = new URL(assetRef, `https://od.local/${baseDirFor(ownerFileName)}`);
    if (url.origin !== 'https://od.local') return null;
    const decodedPath = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
    const parts = decodedPath.split(/[/\\]/);
    if (parts.some((part) => part === '..' || part.trim() === '..')) return null;
    return decodedPath;
  } catch {
    return null;
  }
}

function readHtmlAttr(tag: string, name: string): string | null {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(['"])([\\s\\S]*?)\\1`, 'i'));
  return match?.[2] ?? null;
}

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
