import { useEffect, useState } from 'react';
import { validOverviewPath, type ProjectPreviewUrlResponse, type WorkspaceCollabContext } from '@open-design/contracts';
import { PREVIEW_URL_GUARD_MAX_HTML_BYTES } from '@open-design/contracts/runtime/preview-guards';
import { getStoredUsername } from '../auth/auth';
import { workspaceIdentityCacheKey, workspaceProjectHeaders } from '../collab/workspace-identity';
import { buildScopedModulePreloadLinks } from '../runtime/preview-module-preloads';
import { htmlNeedsPoweredPreview } from './file-viewer-render-mode';
import { loadOverview } from './workspace-overview-api';

export const PUBLISHED_READONLY_PREVIEW_KEY = ':published-readonly:';

export function publishedPreviewLink(entry: string, fileName: unknown, search: unknown, hash: unknown) {
  if (!validOverviewPath(fileName) || !/\.html?$/i.test(fileName)) return;
  const scope = new URL(entry, window.location.origin).pathname.split('/').slice(0, 6).join('/');
  const target = new URL(`${scope}/${fileName.split('/').map(encodeURIComponent).join('/')}`, window.location.origin);
  if (typeof search === 'string') target.search = search;
  if (typeof hash === 'string') target.hash = hash;
  return target.href;
}

type EntryRevision = NonNullable<ProjectPreviewUrlResponse['publishedEntryRevision']>;
interface PublishedDocument {
  source: string;
  srcDoc: string;
}

interface VerifiedPreview {
  taskId: string;
  url: string;
  cacheKey: string;
  expiresAt: number;
  version: number;
  entryRevision?: EntryRevision;
  document?: PublishedDocument;
}

const verifiedPreviews = new Map<string, VerifiedPreview>();

export function invalidatePublishedReadonlyPreview(taskId: string, cacheKey?: string) {
  for (const [key, preview] of verifiedPreviews) {
    if (preview.taskId === taskId && (!cacheKey || preview.cacheKey === cacheKey)) verifiedPreviews.delete(key);
  }
}

function previewAuthority(context: WorkspaceCollabContext | null | undefined) {
  const account = getStoredUsername();
  return account && context?.workspaceType === 'team' && context.role !== 'guest' && context.memberStatus === 'active'
    ? `${account}\0${workspaceIdentityCacheKey(context)}` : null;
}

function sameEntryRevision(left?: EntryRevision, right?: EntryRevision) {
  return Boolean(left && right && left.mtime === right.mtime && left.size === right.size);
}

async function loadPublishedSrcDoc(preview: ProjectPreviewUrlResponse, epoch: string, signal: AbortSignal) {
  if (!preview.csp || !preview.publishedEntryRevision || preview.publishedEntryRevision.size > PREVIEW_URL_GUARD_MAX_HTML_BYTES) return;
  const url = new URL(preview.url, window.location.origin);
  let source = preview.publishedSource;
  if (typeof source !== 'string') {
    const response = await fetch(`${url.pathname}?document=source`, { cache: 'no-store', signal });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/plain')) return;
    source = await response.text();
  }
  // Relative modules resolve under the snapshot base. Browser routers still need a real document URL.
  if (signal.aborted || htmlNeedsPoweredPreview(source)
    || /\bhistory\s*\.\s*(?:pushState|replaceState)\s*\(|\b(?:BrowserRouter|createBrowserRouter|createWebHistory)\b/.test(source)) return;
  const parsed = new DOMParser().parseFromString(source, 'text/html');
  parsed.querySelectorAll('base').forEach(node => node.remove());
  const entryPath = preview.file.split('/').map(encodeURIComponent).join('/');
  const scopePath = url.pathname.slice(0, -entryPath.length);
  // The scoped asset route supports anonymous requests from an opaque srcDoc.
  // Load its stylesheets with CORS so the hover observer can read their rules.
  for (const link of parsed.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet" i][href]:not([crossorigin])')) {
    try {
      const stylesheet = new URL(link.getAttribute('href')!, url);
      if (stylesheet.origin === url.origin && stylesheet.pathname.startsWith(scopePath)) link.crossOrigin = 'anonymous';
    } catch {
      // Leave malformed author URLs for the browser to handle.
    }
  }
  const policy = parsed.createElement('meta');
  policy.httpEquiv = 'Content-Security-Policy';
  // srcDoc uses the iframe's sandbox attribute and needs a scoped base URL to resolve assets.
  policy.content = preview.csp.split(';')
    .map(value => value.trim())
    .filter(value => !value.startsWith('sandbox ') && !value.startsWith('base-uri '))
    .join('; ')
    .replaceAll("'self'", url.origin) + `; base-uri ${url.href}`;
  parsed.head.prepend(policy);
  const { buildSrcdoc } = await import('../runtime/srcdoc');
  if (signal.aborted) return;
  const document = buildSrcdoc(`${parsed.doctype ? '<!doctype html>' : ''}${parsed.documentElement.outerHTML}`, {
    baseHref: url.href,
    previewScrollbars: true,
    selectionBridge: true,
    commentArtifactSource: source,
    editBridge: true,
    previewFocusGuard: true,
    previewObservability: true,
    previewMeasurementEpoch: epoch,
  });
  // The srcDoc builder prepends some of its own scripts. Apply the policy before any of them.
  const secured = new DOMParser().parseFromString(document, 'text/html');
  const meta = secured.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
  if (meta) {
    secured.head.prepend(meta);
    // Inspect the authored source before the platform policy and base are injected.
    const dependencies = Array.isArray(preview.modulePreloadDependencies) ? preview.modulePreloadDependencies : undefined;
    const preloads = buildScopedModulePreloadLinks(source, url.href, dependencies);
    if (preloads) meta.insertAdjacentHTML('afterend', preloads);
  }
  return { source, srcDoc: `<!doctype html>${secured.documentElement.outerHTML}` };
}

/** Both surfaces acquire the same server-verified snapshot and scope. */
export function usePublishedReadonlyPreview(input: {
  taskId?: string;
  file?: string;
  context?: WorkspaceCollabContext | null;
  version?: number;
  findReference?: boolean;
  enabled: boolean;
  refresh?: string | number;
  entryRevision?: EntryRevision;
  requireSrcDoc?: boolean;
}) {
  const { taskId, file, context, version, findReference, enabled, refresh, entryRevision, requireSrcDoc } = input;
  const [leaseGeneration, setLeaseGeneration] = useState(0);
  const authority = previewAuthority(context);
  const eligibleKey = enabled && authority && taskId && file && (version || findReference)
    ? JSON.stringify([authority, taskId, file, version, refresh, leaseGeneration]) : null;
  const handoffKey = eligibleKey && JSON.stringify([authority, taskId, file]);
  const [state, setState] = useState<{ requestKey: string; preview: VerifiedPreview } | null>(null);
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const confirmed = state?.requestKey === eligibleKey && state.preview.expiresAt > Date.now()
    && (!requireSrcDoc || state.preview.document) ? state.preview : null;
  const candidate = handoffKey ? verifiedPreviews.get(handoffKey) : undefined;
  const handoff = candidate && candidate.expiresAt > Date.now()
    && (!requireSrcDoc || candidate.document)
    && (findReference ? sameEntryRevision(entryRevision, candidate.entryRevision) : candidate.version === version) ? candidate : null;
  const requestKey = !requireSrcDoc || handoff || confirmed ? eligibleKey : null;
  const preview = confirmed ?? (settledKey !== requestKey ? handoff : null);

  useEffect(() => {
    if (!requestKey || !handoffKey || !context || !taskId || !file) return;
    if (confirmed) return;
    const controller = new AbortController();
    let verified = false;
    async function acquire(current: WorkspaceCollabContext, id: string, name: string, key: string, cacheId: string) {
      let publishedVersion = version;
      if (findReference) {
        const overview = await loadOverview(current.workspaceId, controller.signal);
        if (overview.role !== current.role) return;
        publishedVersion = overview.sources.find(source => source.taskId === id && source.path === name && source.preview === 'html')?.publishedVersion;
      }
      if (!publishedVersion || controller.signal.aborted) return;
      const params = new URLSearchParams({ file: name, publishedVersion: String(publishedVersion) });
      if (!findReference && !candidate?.document) params.set('document', 'source');
      const response = await fetch(`/api/projects/${encodeURIComponent(id)}/preview-url?${params}`, {
        cache: 'no-store', headers: workspaceProjectHeaders(current), signal: controller.signal,
      });
      if (!response.ok || controller.signal.aborted) return;
      const body = await response.json() as ProjectPreviewUrlResponse;
      const prefix = `/api/projects/${encodeURIComponent(id)}/preview/`;
      const rest = typeof body.url === 'string' && body.url.startsWith(prefix) ? body.url.slice(prefix.length) : '';
      const scope = rest.split('/')[0];
      if (!scope || !/^[A-Za-z0-9_-]+$/u.test(scope) || body.file !== name || body.iframeSandbox !== 'allow-scripts'
        || rest !== `${scope}/${name.split('/').map(encodeURIComponent).join('/')}` || !(body.expiresAt > Date.now())
        || controller.signal.aborted) return;
      const baseKey = `${id}\0${name}${PUBLISHED_READONLY_PREVIEW_KEY}${scope}`;
      const retainedDoc = candidate?.url === body.url && sameEntryRevision(candidate.entryRevision, body.publishedEntryRevision)
        ? candidate.document : undefined;
      const srcDocKey = `${baseKey}:srcdoc`;
      const document = retainedDoc ?? (!findReference
        ? await loadPublishedSrcDoc(body, srcDocKey, controller.signal).catch(() => undefined)
        : undefined);
      if (controller.signal.aborted || (requireSrcDoc && !document)) return;
      const result: VerifiedPreview = {
        taskId: id, url: body.url, expiresAt: body.expiresAt, version: publishedVersion,
        entryRevision: body.publishedEntryRevision,
        cacheKey: document ? srcDocKey : baseKey,
        document,
      };
      setState({ requestKey: key, preview: result });
      verified = true;
      verifiedPreviews.delete(cacheId);
      verifiedPreviews.set(cacheId, result);
      if (verifiedPreviews.size > 4) verifiedPreviews.delete(verifiedPreviews.keys().next().value!);
    }
    void acquire(context, taskId, file, requestKey, handoffKey).catch(() => {}).finally(() => {
      if (!controller.signal.aborted) {
        if (!verified && verifiedPreviews.get(handoffKey) === candidate) verifiedPreviews.delete(handoffKey);
        setSettledKey(requestKey);
      }
    });
    return () => controller.abort();
    // requestKey contains the complete wire authority and source identity.
  }, [requestKey, findReference]);

  useEffect(() => {
    if (!state || state.requestKey !== requestKey) return;
    const timer = window.setTimeout(() => setLeaseGeneration(value => value + 1), Math.max(0, state.preview.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [state, requestKey]);

  return {
    preview,
    pending: requestKey !== null && settledKey !== requestKey && preview === null,
  };
}
