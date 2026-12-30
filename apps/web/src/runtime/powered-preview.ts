/**
 * "Powered preview" — render an HTML artifact in a cross-origin-isolated
 * iframe so it can use capabilities the default opaque-origin preview sandbox
 * blocks: same-origin Web Workers (incl. external-file workers), real Web
 * Storage, WASM, and — via `Document-Isolation-Policy` on the daemon response
 * — `SharedArrayBuffer`. This is what real WebGL sites (Gaussian-splat
 * viewers, ffmpeg.wasm, threaded physics/renderers) need. See issue #724.
 *
 * Isolation model: the daemon reports its own directly-reachable http origin
 * (`/api/preview/isolation`). We load the powered iframe from the host-swapped
 * loopback variant of that origin (127.0.0.1 <-> localhost). That reserved
 * origin is cross-origin to the app shell and the daemon treats browser
 * requests from it as preview-only, so granting `allow-same-origin` gives the
 * artifact Workers/storage without exposing the normal daemon API.
 *
 * The daemon `/powered/*` route (apps/daemon/src/routes/project/index.ts)
 * stamps the isolation headers; this module is the browser half that decides
 * WHEN to use it and builds the URL.
 */

import { buildProjectPoweredFileUrl, type ProjectPreviewIsolationResponse, type ProjectPreviewUrlResponse, type WorkspaceCollabContext } from '@open-design/contracts';
import { PREVIEW_URL_GUARD_MAX_HTML_BYTES } from '@open-design/contracts/runtime/preview-guards';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { buildThumbnailSrcDoc } from './thumbnail-ready';
import { projectPreviewDocumentFromResponse, type ProjectPreviewBaseScope } from '../providers/registry';

let isolationProbe: Promise<ProjectPreviewIsolationResponse | null> | null = null;

async function requestPreviewIsolation(): Promise<ProjectPreviewIsolationResponse | null> {
  try {
    const resp = await fetch('/api/preview/isolation', { cache: 'no-store' });
    if (!resp.ok) return null;
    const data = (await resp.json()) as ProjectPreviewIsolationResponse;
    if (!data || typeof data.baseOrigin !== 'string' || !data.baseOrigin) return null;
    return data;
  } catch {
    return null;
  }
}

/** Fetch the daemon's isolation info. Browser handoffs can request the current port. */
export function fetchPreviewIsolation({ fresh = false } = {}): Promise<ProjectPreviewIsolationResponse | null> {
  if (fresh) return requestPreviewIsolation();
  return isolationProbe ??= requestPreviewIsolation();
}

/** Test-only: drop the cached probe so a fresh fetch runs. */
export function __resetPreviewIsolationCache(): void {
  isolationProbe = null;
}

/**
 * Swap 127.0.0.1 <-> localhost so the returned origin resolves to the same
 * loopback server but uses the daemon's preview-only browser host. Any
 * non-loopback host is returned unchanged; callers must reject unchanged
 * values because no preview-only host exists for them.
 */
export function swapLoopbackHost(origin: string): string {
  try {
    const u = new URL(origin);
    if (u.hostname === '127.0.0.1') u.hostname = 'localhost';
    else if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
    return u.origin;
  } catch {
    return origin;
  }
}

function isRemoteHttpOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.hostname !== '127.0.0.1'
      && url.hostname !== 'localhost'
      && url.hostname !== '[::1]'
      && url.hostname !== '::1';
  } catch {
    return false;
  }
}

/**
 * Resolve the origin to load the powered iframe from, given the daemon's
 * reported base. The result must be the loopback host-swapped variant, because
 * the daemon reserves that browser origin for powered file bytes only. Returns
 * null when no safe host swap exists or when the swapped origin still collides
 * with the app shell.
 */
export function resolvePoweredBaseOrigin(baseOrigin: string): string | null {
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  // A loopback URL reported through a reverse proxy points at the browser's
  // machine, not the remote daemon. Fall back to the same-origin raw preview
  // instead of leaking an unreachable localhost iframe URL.
  if (isRemoteHttpOrigin(appOrigin)) return null;
  let normalized: string;
  try {
    normalized = new URL(baseOrigin).origin;
  } catch {
    return null;
  }
  const swapped = swapLoopbackHost(normalized);
  if (swapped === normalized || swapped === appOrigin) return null;
  return swapped;
}

/**
 * Build the absolute powered-preview URL for a project file, or null if
 * powered mode is unavailable (isolation unsupported, or no cross-origin base
 * could be resolved). Async because it consults the (cached) daemon probe.
 */
export async function resolvePoweredPreviewUrl(
  projectId: string,
  filePath: string,
): Promise<string | null> {
  const info = await fetchPreviewIsolation();
  if (!info || !info.supported || !info.baseOrigin) return null;
  const base = resolvePoweredBaseOrigin(info.baseOrigin);
  if (!base) return null;
  return buildProjectPoweredFileUrl(base, projectId, filePath);
}

export type ApplicationPreview = {
  url: string;
  baseHref: string;
  source: string;
  scopeHref: string;
  expiresAt: number;
  transport?: 'document-url';
  compiled?: boolean;
  assetRevision?: number;
};

export type ApplicationPreviewResolution =
  | { status: 'unsupported'; previewBase?: ProjectPreviewBaseScope }
  | { status: 'failed'; buildRequired: boolean; retainPrevious?: boolean }
  | { status: 'ready'; preview: ApplicationPreview; refreshing?: boolean; stale?: boolean };

/** Resolve an isolated srcDoc transport without loading a second app instance. */
export async function resolveApplicationPreview(taskId: string, file: string, previous?: ApplicationPreview,
  workspaceContext?: WorkspaceCollabContext | null, signal?: AbortSignal,
  runtime: 'application' | 'thumbnail' | { nestedSource: string } = 'application'): Promise<ApplicationPreviewResolution> {
  const isolation = await fetchPreviewIsolation();
  const remoteOrigin = isolation?.applicationOrigin;
  if (!remoteOrigin && (!isolation?.supported || !isolation.baseOrigin || !resolvePoweredBaseOrigin(isolation.baseOrigin))) {
    return { status: 'unsupported' };
  }
  try {
    const params = new URLSearchParams({ file, runtime: typeof runtime === 'string' ? runtime : 'nested' });
    const scope = previous ? new URL(previous.url).searchParams.get('scope') : null;
    if (scope) params.set('scope', scope);
    const response = await fetch(`/api/projects/${encodeURIComponent(taskId)}/preview-url?${params}`, {
      cache: 'no-store',
      ...(signal ? { signal } : {}),
      ...(scope || workspaceContext ? { headers: {
        ...(workspaceContext ? workspaceProjectHeaders(workspaceContext) : {}),
        ...(scope ? { 'x-od-preview-scope-renewal': '1' } : {}),
      } } : {}),
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      const code = error?.code ?? error?.error?.code;
      return { status: 'failed', buildRequired: code === 'PREVIEW_BUILD_REQUIRED',
        ...(typeof code === 'string' && code.startsWith('PREVIEW_') ? { retainPrevious: true } : {}) };
    }
    const body = await response.json() as ProjectPreviewUrlResponse;
    if (!body.application) {
      const scoped = projectPreviewDocumentFromResponse(taskId, body);
      if (!scoped) return { status: 'unsupported' };
      const { documentUrl: _documentUrl, ...previewBase } = scoped;
      return { status: 'unsupported', previewBase };
    }
    const { url, baseHref, documentUrl } = body.application;
    const transport = new URL(url);
    const daemon = new URL(remoteOrigin ?? isolation!.baseOrigin!);
    const suffix = remoteOrigin ? daemon.hostname : 'localhost';
    const expectedHost = new RegExp(`^od-preview-[a-f0-9]{32}\\.${suffix.replaceAll('.', '\\.')}$`, 'u');
    if (!expectedHost.test(transport.hostname)
      || (remoteOrigin && daemon.protocol !== 'https:')
      || transport.origin === window.location.origin
      || transport.protocol !== daemon.protocol || transport.port !== daemon.port
      || new URL(baseHref).origin !== transport.origin
      || !documentUrl.startsWith(`/api/projects/${encodeURIComponent(taskId)}/preview/`)) {
      return { status: 'failed', buildRequired: false };
    }
    const scopeHref = new URL(documentUrl, window.location.href).href;
    if (typeof runtime !== 'string') {
      // The viewer already holds the complete, authorized file. Only acquire
      // an isolated shell here, without fetching a second large copy.
      return { status: 'ready', preview: {
        url, baseHref, source: runtime.nestedSource, scopeHref, expiresAt: body.expiresAt,
      } };
    }
    if (runtime === 'thumbnail') {
      // Keep the real pathname for pages that choose their data or router
      // from location. Only the observing wrapper lives in about:srcdoc.
      const entry = new URL(encodeURIComponent(file.slice(file.lastIndexOf('/') + 1)), baseHref);
      return { status: 'ready', preview: {
        url, baseHref, source: buildThumbnailSrcDoc(entry.href), scopeHref, expiresAt: body.expiresAt,
      } };
    }
    const document = await fetch(documentUrl, { cache: 'no-store', ...(signal ? { signal } : {}) });
    if (!document.ok) return { status: 'failed', buildRequired: false };
    if (Number(document.headers.get('content-length')) > PREVIEW_URL_GUARD_MAX_HTML_BYTES) {
      await document.body?.cancel();
      return { status: 'unsupported' };
    }
    return { status: 'ready', preview: {
      url, baseHref, source: await document.text(),
      scopeHref,
      expiresAt: body.expiresAt,
      compiled: /\/\.od-preview\/[a-f0-9]{64}\//.test(documentUrl),
      ...(body.application.transport === 'document-url' ? { transport: 'document-url' as const } : {}),
    } };
  } catch {
    return { status: 'failed', buildRequired: false };
  }
}
