import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LinkedFilePreviewResponse } from '@open-design/contracts';
import type { Express } from 'express';
import { compiledArtifactPath } from '../artifacts/compiled-artifact.js';
import { conversationOutputRoots } from '../artifacts/conversation-output-folders.js';
import { openBrowser, openLocalFileInDefaultBrowser } from '../browser/browser-open.js';
import type { AuthorizeProjectRequest } from '../collab/project-request-authority.js';
import { buildDocumentPreview } from '../document-preview.js';
import {
  isLoopbackHostname,
  isLoopbackPeerAddress,
  localOriginFromHeader,
  normalizeLocalAuthority,
  requireLocalDaemonRequest,
} from '../http/local-daemon-request.js';
import { isBlocked, isBlockedWriteGrantDir, isInsideDirectory, validateLinkedDirs } from '../linked-dirs.js';
import { allowedBrowserPorts } from '../origin-validation.js';
import { kindFor, mimeFor } from '../projects.js';
import type { RouteDeps } from '../server-context.js';

const TEXT_LIMIT = 2 * 1024 * 1024;
const DOCUMENT_LIMIT = 10 * 1024 * 1024;
const ASSET_EXTENSIONS = new Set([
  '.css', '.js', '.mjs', '.json', '.png', '.jpg', '.jpeg', '.gif', '.avif', '.webp',
  '.svg', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.mp3', '.wav',
]);

function linkedRoots(dirs: unknown): string[] {
  return Array.isArray(dirs) ? dirs.flatMap(dir => validateLinkedDirs([dir]).dirs ?? []) : [];
}

function safePreviewPath(relative: string): boolean {
  return !/[\\:\0]/.test(relative) && relative.split('/').every(segment =>
    segment && !segment.startsWith('.') && segment !== 'node_modules',
  );
}

function previewKind(name: string): LinkedFilePreviewResponse['kind'] | null {
  const kind = kindFor(name);
  if (kind === 'html' || kind === 'image' || kind === 'audio' || kind === 'video') return kind;
  if (kind === 'pdf' || kind === 'document' || kind === 'presentation' || kind === 'spreadsheet') return 'document';
  const mime = mimeFor(name);
  if (mime.startsWith('image/')) return 'image';
  if (/\.(?:csv|tsv)$/i.test(name)) return 'text';
  if (kind === 'code' || kind === 'text' || kind === 'vue' || /^text\/|^application\/(?:json|xml)/.test(mime)) return 'text';
  return null;
}

type PreviewScope = {
  projectId: string;
  root: string;
  entry: string;
  kind: Exclude<LinkedFilePreviewResponse['kind'], 'document'> | 'download' | 'pdf';
  origin: string;
  expiresAt: number;
};

interface LinkedFilePreviewRouteDeps extends RouteDeps<'db' | 'http' | 'projectStore'> {
  authorizeProjectRequest: AuthorizeProjectRequest;
  daemonUrlRef: { current: string };
}

export function registerLinkedFilePreviewRoutes(app: Express, ctx: LinkedFilePreviewRouteDeps) {
  const scopes = new Map<string, PreviewScope>();
  const { isLocalSameOrigin, resolvedPortRef, sendApiError } = ctx.http;
  const { getProject } = ctx.projectStore;

  async function resolveLinkedFile(projectId: string, input: string, dirs: unknown) {
    const file = await realpath(input);
    const root = [...linkedRoots(dirs), ...conversationOutputRoots(ctx.db, projectId, file)]
      .filter(dir => isInsideDirectory(dir, file) && !isBlocked(dir) && !isBlockedWriteGrantDir(dir))
      .sort((a, b) => b.length - a.length)[0];
    if (!root) return null;
    const entry = path.relative(root, file).split(path.sep).join('/');
    if (!safePreviewPath(entry)) return null;
    const info = await stat(file);
    return info.isFile() ? { file, root, entry, size: info.size } : null;
  }

  function openScope(scope: Omit<PreviewScope, 'expiresAt'>, lifetimeMs: number) {
    const token = randomUUID();
    const now = Date.now();
    for (const [id, existing] of scopes) {
      if (existing.expiresAt <= now || scopes.size >= 128) scopes.delete(id);
    }
    scopes.set(token, { ...scope, expiresAt: now + lifetimeMs });
    const entry = scope.entry.split('/').map(encodeURIComponent).join('/');
    const url = `/api/projects/${encodeURIComponent(scope.projectId)}/preview/linked/${token}/${entry}`;
    return { url, close: () => scopes.delete(token) };
  }

  app.post('/api/projects/:id/linked-file-preview', requireLocalDaemonRequest, async (req, res) => {
    if (!isLocalSameOrigin(req, resolvedPortRef.current)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Linked files can only be previewed on the local host');
    }
    const body = req.body as { filePath?: unknown; fileUrl?: unknown; checkOnly?: unknown; openInBrowser?: unknown } | undefined;
    const input = body?.filePath;
    const fileUrl = body?.checkOnly === true && typeof body.fileUrl === 'string' ? body.fileUrl : null;
    if (!req.is('application/json') || (!fileUrl && (typeof input !== 'string' || !path.isAbsolute(input)))) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'An absolute linked file path is required');
    }
    const project = getProject(ctx.db, req.params.id);
    if (!project || project.metadata?.teamMirrorRevokedAt) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found');
    }
    if (!await ctx.authorizeProjectRequest(req, res, project.id, { mode: 'read' })) return;

    try {
      if (fileUrl) {
        const url = URL.parse(fileUrl);
        if (!url || url.protocol !== 'file:' || url.hostname) {
          return sendApiError(res, 400, 'BAD_REQUEST', 'A local file URL is required');
        }
        const file = fileURLToPath(url);
        if (!path.isAbsolute(file) || file.startsWith('\\\\') || isBlocked(file) || isBlockedWriteGrantDir(file)) {
          return sendApiError(res, 403, 'FORBIDDEN', 'This file path cannot be checked');
        }
        const canonical = await realpath(file);
        if (isBlocked(canonical) || isBlockedWriteGrantDir(canonical)) {
          return sendApiError(res, 403, 'FORBIDDEN', 'This file path cannot be checked');
        }
        if (!(await stat(canonical)).isFile()) return sendApiError(res, 404, 'FILE_NOT_FOUND', 'Preview file not found');
        return res.status(204).end();
      }
      const source = await resolveLinkedFile(project.id, input as string, project.metadata?.linkedDirs);
      if (!source) return sendApiError(res, 404, 'LINKED_PREVIEW_UNAVAILABLE', 'The linked file could not be previewed');
      if (body?.checkOnly === true) return res.status(204).end();
      const { file, root, entry, size } = source;
      const name = path.basename(file);
      const kind = previewKind(name);
      if (body?.openInBrowser === true) {
        const fileUrl = pathToFileURL(file);
        if (await openLocalFileInDefaultBrowser(fileUrl)) return res.status(204).end();
        let browserUrl: string;
        let close: (() => void) | undefined;
        if (kind === 'html' && process.platform !== 'darwin') {
          if (fileUrl.hostname) return sendApiError(res, 403, 'FORBIDDEN', 'Only local HTML files can be opened');
          browserUrl = fileUrl.href;
        } else {
          // If an explicit browser launch is unavailable, keep the handoff
          // browser-only. Never dispatch executable extensions to the OS.
          const origin = new URL(ctx.daemonUrlRef.current).origin;
          const browserKind = kind === 'document'
            ? (/\.pdf$/iu.test(name) ? 'pdf' : 'download')
            : kind ?? 'download';
          const scope = openScope({ projectId: project.id, root, entry, kind: browserKind, origin }, 60 * 60 * 1000);
          browserUrl = new URL(scope.url, origin).href;
          close = scope.close;
        }
        try {
          const child = openBrowser(browserUrl);
          if (!child) throw new Error('Browser launcher unavailable');
          const timeout = { signal: AbortSignal.timeout(5_000) };
          if (process.platform === 'linux') {
            // xdg-open may stay attached to the browser until it closes.
            await once(child, 'spawn', timeout);
          } else {
            const [code] = await once(child, 'exit', timeout);
            if (code !== 0) throw new Error('Browser launcher failed');
          }
          return res.status(204).end();
        } catch {
          close?.();
          return sendApiError(res, 409, 'EXTERNAL_FILE_OPEN_FAILED', 'The system browser could not be opened');
        }
      }
      if (!kind) return sendApiError(res, 415, 'LINKED_PREVIEW_UNAVAILABLE', 'This file type cannot be previewed');
      if (kind === 'document') {
        if (size > DOCUMENT_LIMIT) return sendApiError(res, 413, 'LINKED_PREVIEW_TOO_LARGE', 'File is too large to preview');
        const preview = await buildDocumentPreview({ name, buffer: await readFile(file) });
        const response: LinkedFilePreviewResponse = { kind, name, preview };
        return res.json(response);
      }
      if ((kind === 'text' || kind === 'html') && size > TEXT_LIMIT) {
        return sendApiError(res, 413, 'LINKED_PREVIEW_TOO_LARGE', 'File is too large to preview');
      }

      const origin = localOriginFromHeader(req.get('origin')) ?? `http://${req.get('host')}`;
      const { url } = openScope({ projectId: project.id, root, entry, kind, origin }, 60 * 60 * 1000);
      const response: LinkedFilePreviewResponse = { kind, name, url };
      return res.json(response);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return sendApiError(res, 404, 'FILE_NOT_FOUND', 'Linked file not found');
      }
      return sendApiError(res, 404, 'LINKED_PREVIEW_UNAVAILABLE', 'The linked file could not be previewed');
    }
  });

  app.get('/api/projects/:id/preview/linked/:token/*splat', async (req, res) => {
    const host = normalizeLocalAuthority(req.get('host'));
    if (!isLoopbackPeerAddress(req.socket.remoteAddress) || !host || !isLoopbackHostname(host.hostname)) return res.sendStatus(403);
    const scope = scopes.get(req.params.token);
    if (!scope || scope.projectId !== req.params.id || scope.expiresAt <= Date.now()) return res.sendStatus(404);
    const project = getProject(ctx.db, scope.projectId);
    const entryPath = path.join(scope.root, ...scope.entry.split('/'));
    if (!project || project.metadata?.teamMirrorRevokedAt
      || (!linkedRoots(project.metadata?.linkedDirs).includes(scope.root)
        && !conversationOutputRoots(ctx.db, project.id, entryPath).includes(scope.root))) {
      return res.sendStatus(404);
    }
    const splat = req.params.splat;
    const asset = Array.isArray(splat) ? splat.join('/') : splat;
    const isEntry = asset === scope.entry;
    if (!safePreviewPath(asset) || (!isEntry && (scope.kind !== 'html' || !ASSET_EXTENSIONS.has(path.extname(asset).toLowerCase())))) {
      return res.sendStatus(404);
    }
    try {
      const target = await compiledArtifactPath(scope.root, asset);
      const info = await stat(target);
      if (!info.isFile() || path.relative(scope.root, target).split(path.sep).join('/') !== asset) return res.sendStatus(404);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (req.get('origin') === 'null') res.setHeader('Access-Control-Allow-Origin', 'null');
      if (scope.kind === 'html') {
        const proxyOrigin = localOriginFromHeader(`http://${req.get('x-forwarded-host') ?? ''}`);
        const frontPort = proxyOrigin ? Number(new URL(proxyOrigin).port) : 0;
        const origin = proxyOrigin && allowedBrowserPorts(resolvedPortRef.current).includes(frontPort)
          ? proxyOrigin
          : scope.origin;
        const base = `${origin}/api/projects/${encodeURIComponent(scope.projectId)}/preview/linked/${req.params.token}/`;
        res.setHeader('Content-Security-Policy', [
          'sandbox allow-scripts', "default-src 'none'", "base-uri 'none'", "form-action 'none'",
          `style-src 'unsafe-inline' ${base}`, `script-src 'unsafe-inline' ${base}`,
          `img-src data: ${base}`, `font-src data: ${base}`, `media-src ${base}`, `connect-src ${base}`,
        ].join('; '));
      } else if (scope.kind === 'pdf') {
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      } else {
        res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
      }
      const extension = path.extname(asset).toLowerCase();
      const mime = extension === '.mjs' ? 'text/javascript' : mimeFor(asset);
      if (scope.kind === 'download') res.attachment(path.basename(target));
      res.type(scope.kind === 'download' ? 'application/octet-stream' : isEntry && scope.kind === 'text' ? 'text/plain; charset=utf-8' : mime);
      return res.sendFile(target, { cacheControl: false }, error => {
        if (error && !res.headersSent) res.sendStatus(404);
        else if (error) res.destroy();
      });
    } catch {
      return res.sendStatus(404);
    }
  });

  return async (projectId: string, filePath: string, daemonUrl: string) => {
    const project = getProject(ctx.db, projectId);
    if (!project || project.metadata?.teamMirrorRevokedAt) return null;
    const source = await resolveLinkedFile(projectId, filePath, project.metadata?.linkedDirs);
    if (!source || !/\.html?$/i.test(source.file) || source.size > TEXT_LIMIT) return null;
    const origin = new URL(daemonUrl).origin;
    const scope = openScope({ projectId, root: source.root, entry: source.entry, kind: 'html', origin }, 60_000);
    return { url: new URL(scope.url, origin).href, close: scope.close };
  };
}
