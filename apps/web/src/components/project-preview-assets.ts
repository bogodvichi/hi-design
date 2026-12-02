import type { WorkspaceCollabContext } from '@open-design/contracts';
import { projectRawUrl } from '../providers/registry';
import { workspaceProjectHeaders } from '../state/projects';
import {
  normalizeRootRelativeProjectAssetRefs,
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

export async function inlineRelativeAssets(
  html: string,
  projectId: string,
  fileName: string,
  projectFilePaths: ReadonlySet<string> | null = null,
  workspaceContext?: WorkspaceCollabContext | null,
  options?: { preserveSemantics: boolean; stylesheets?: ReadonlyMap<string, string> },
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
    const media = options?.preserveSemantics ? readHtmlAttr(tag, 'media') : null;
    const path = options?.stylesheets && resolveProjectRelativePath(fileName, href.startsWith('/') && !href.startsWith('//') ? `.${href}` : href);
    const draftCss = path ? options?.stylesheets?.get(path) : undefined;
    const stylesheet = path && draftCss !== undefined
      ? Promise.resolve({ filePath: path, text: draftCss })
      : fetchProjectRelativeText(projectId, fileName, href, workspaceContext);
    replacements.push(
      stylesheet.then((asset) =>
        asset == null
          ? null
          : {
              from: tag,
              to:
                `<style data-od-inline-asset="${escapeHtmlAttr(href)}"${options?.stylesheets ? ` data-od-page-pilot-style="${escapeHtmlAttr(asset.filePath)}"` : ''}${media ? ` media="${escapeHtmlAttr(media)}"` : ''}>\n` +
                `${rewriteInlinedCssAssetRefs(asset.text, asset.filePath, projectFilePaths, toRawUrl)
                  .replace(/<\/style/gi, '<\\/style')}\n</style>`,
            },
      ),
    );
  }

  const scripts = normalized.match(/<script\b[^>]*\bsrc\s*=\s*["'][^"']+["'][^>]*>\s*<\/script>/gi) ?? [];
  for (const tag of scripts) {
    const src = readHtmlAttr(tag, 'src');
    if (!src) continue;
    if (options?.preserveSemantics && workspaceContext?.workspaceType !== 'team' && readHtmlAttr(tag, 'type') === 'module') continue;
    replacements.push(
      fetchProjectRelativeText(projectId, fileName, src, workspaceContext).then((asset) => {
        if (asset == null) return null;
        const js = projectFilePaths
          ? rewriteInlinedScriptAssetRefs(asset.text, asset.filePath, projectFilePaths, toRawUrl)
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
  return workspaceContext?.workspaceType === 'team' && projectFilePaths
    ? rewriteProjectAssetRefsToRawUrls(inlined, fileName, projectFilePaths, toRawUrl)
    : inlined;
}

async function fetchProjectRelativeText(
  projectId: string,
  ownerFileName: string,
  assetRef: string,
  workspaceContext?: WorkspaceCollabContext | null,
): Promise<{ filePath: string; text: string } | null> {
  const filePath = resolveProjectRelativePath(ownerFileName, assetRef);
  if (!filePath) return null;
  try {
    const resp = await fetch(
      projectRawUrl(projectId, filePath, workspaceContext),
      workspaceContext
        ? { headers: workspaceProjectHeaders(workspaceContext) }
        : undefined,
    );
    if (!resp.ok) return null;
    return { filePath, text: await resp.text() };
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
