import { isOpenDesignHostAvailable } from '@open-design/host';

/**
 * Capture a PNG screenshot of an HTML document by rendering it in a hidden
 * iframe and rasterizing via SVG <foreignObject>.  The result is uploaded
 * to `POST /api/projects/:id/cover` so the project card can show a static
 * <img> instead of an iframe preview.
 *
 * External resources (images, stylesheets, CSS url() references) are inlined
 * as data URLs before serialization so the SVG foreignObject does not taint
 * the canvas.  Resources that cannot be fetched (cross-origin without CORS)
 * are replaced with transparent placeholders or removed so they cannot taint
 * the canvas either.  If tainting still occurs, toBlob is caught and null is
 * returned.
 */

const COVER_WIDTH = 426;
const COVER_HEIGHT = 284;
const CAPTURE_WIDTH = 1200;
const CAPTURE_HEIGHT = 800;
/** 1×1 transparent PNG used as a placeholder for unfetchable images. */
const TRANSPARENT_PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChw9E8oU7AAAAAElFTkSuQmCC';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Fetch a URL and return it as a data URL, or null on failure. */
async function fetchAsDataURL(url: string): Promise<string | null> {
  try {
    const resp = await fetch(url);
    return await blobDataUrl(await resp.blob());
  } catch {
    return null;
  }
}

/** Matches url(https://…) or url(http://…) references in CSS text. */
const CSS_URL_PATTERN = /url\(\s*['"]?(https?:\/\/[^'")\s]+)['"]?\s*\)/g;

/**
 * Replace every external url() reference in CSS text with a data URL.
 * Unfetchable URLs become `none` so they cannot taint the canvas.
 */
async function inlineCssUrls(text: string): Promise<string> {
  const urls = new Set<string>();
  let match: RegExpExecArray | null;
  CSS_URL_PATTERN.lastIndex = 0;
  while ((match = CSS_URL_PATTERN.exec(text)) !== null) {
    if (match[1]) urls.add(match[1]);
  }
  if (urls.size === 0) return text;

  const fetched = new Map<string, string>();
  await Promise.all(
    Array.from(urls).map(async (url) => {
      const dataUrl = await fetchAsDataURL(url);
      if (dataUrl) fetched.set(url, dataUrl);
    }),
  );

  return text.replace(CSS_URL_PATTERN, (_full, url: string) => {
    const dataUrl = fetched.get(url);
    return dataUrl ? `url(${dataUrl})` : 'none';
  });
}

/**
 * Walk the document and inline external images, stylesheets, and CSS url()
 * references as data URLs so the serialized SVG foreignObject does not taint
 * the canvas.  Resources that cannot be fetched are replaced with
 * placeholders or removed.
 */
async function inlineExternalResources(doc: Document): Promise<void> {
  const tasks: Promise<void>[] = [];

  // Inline <img> src as data URLs; strip srcset so it cannot override.
  for (const img of Array.from(doc.querySelectorAll<HTMLImageElement>('img[src]'))) {
    const src = img.getAttribute('src');
    if (!src || src.startsWith('data:') || src.startsWith('blob:')) continue;
    tasks.push(
      (async () => {
        const dataUrl = await fetchAsDataURL(src);
        img.removeAttribute('srcset');
        img.setAttribute('src', dataUrl ?? TRANSPARENT_PX);
      })(),
    );
  }

  // Inline <link rel="stylesheet"> as <style> blocks.
  for (const link of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'))) {
    const href = link.getAttribute('href');
    if (!href || href.startsWith('data:') || href.startsWith('blob:')) continue;
    tasks.push(
      (async () => {
        try {
          const resp = await fetch(href);
          const css = await resp.text();
          const style = doc.createElement('style');
          style.textContent = await inlineCssUrls(css);
          link.replaceWith(style);
        } catch {
          link.remove();
        }
      })(),
    );
  }

  // Inline url() references in <style> blocks.
  for (const style of Array.from(doc.querySelectorAll('style'))) {
    if (!style.textContent) continue;
    tasks.push(
      (async () => {
        style.textContent = await inlineCssUrls(style.textContent);
      })(),
    );
  }

  // Inline url() references in inline style attributes.
  for (const el of Array.from(doc.querySelectorAll('[style]'))) {
    const css = el.getAttribute('style');
    if (!css) continue;
    tasks.push(
      (async () => {
        el.setAttribute('style', await inlineCssUrls(css));
      })(),
    );
  }

  await Promise.all(tasks);
}

/**
 * Render `html` in a hidden iframe, then serialize the document into an SVG
 * foreignObject and draw it onto a canvas.  Returns a PNG Blob or null when
 * the capture fails (CORS, empty body, etc.).
 */
export async function captureProjectCover(html: string, target: 'task' | 'community' = 'task'): Promise<Blob | null> {
  const width = target === 'community' ? 800 : COVER_WIDTH;
  const height = target === 'community' ? 450 : COVER_HEIGHT;
  const iframe = document.createElement('iframe');
  iframe.style.cssText =
    'position:fixed;left:-9999px;top:0;width:1200px;height:800px;border:0;opacity:0;pointer-events:none;';
  iframe.setAttribute('sandbox', 'allow-same-origin');
  iframe.srcdoc = html;
  document.body.appendChild(iframe);

  let svgUrl: string | null = null;

  try {
    await new Promise<void>((resolve) => {
      iframe.onload = () => resolve();
      setTimeout(resolve, 3000);
    });
    await wait(300);

    const doc = iframe.contentDocument;
    if (!doc) return null;

    // Inline external resources before serialization so the SVG foreignObject
    // does not reference any cross-origin URLs and taint the canvas.
    await inlineExternalResources(doc);

    const serialized = new XMLSerializer().serializeToString(doc.documentElement);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">' +
      '<foreignObject width="100%" height="100%">' +
      serialized +
      '</foreignObject></svg>';

    svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));

    const img = new Image();

    const blob = await new Promise<Blob | null>((resolve) => {
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) { resolve(null); return; }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        const scale = Math.max(width / CAPTURE_WIDTH, height / CAPTURE_HEIGHT);
        const sourceWidth = width / scale;
        const sourceHeight = height / scale;
        const sourceX = (CAPTURE_WIDTH - sourceWidth) / 2;
        const sourceY = target === 'community' ? 0 : (CAPTURE_HEIGHT - sourceHeight) / 2;
        ctx.drawImage(
          img,
          sourceX,
          sourceY,
          sourceWidth,
          sourceHeight,
          0,
          0,
          width,
          height,
        );
        try {
          canvas.toBlob((b) => resolve(b), 'image/png');
        } catch {
          // Tainted canvas — a resource we could not inline is still
          // referenced by the foreignObject.  Degrade to no cover.
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = svgUrl!;
      setTimeout(() => resolve(null), 4000);
    });

    return blob;
  } catch {
    return null;
  } finally {
    if (svgUrl) URL.revokeObjectURL(svgUrl);
    iframe.remove();
  }
}

/** Browser-only publishing has no native exporter. Capture before task-sized downsampling. */
export async function communityCoverFields(projectId: string, entry: string | null | undefined, headers: HeadersInit) {
  if (!entry || !/\.html?$/i.test(entry) || isOpenDesignHostAvailable()) return {};
  try {
    const { projectRawUrl } = await import('../providers/registry');
    const response = await fetch(projectRawUrl(projectId, entry), { headers, cache: 'no-store' });
    if (!response.ok) return {};
    const blob = await captureProjectCover(await response.text(), 'community');
    if (!blob) return {};
    return { coverImage: await blobDataUrl(blob) };
  } catch {
    return {};
  }
}

/**
 * Upload a cover PNG to the daemon for the given project.  The daemon
 * stores it as `.cover.png` in the project directory and updates
 * `projects.cover_digest`.
 */
export async function uploadProjectCover(
  projectId: string,
  blob: Blob,
  workspaceContext?: { headers?: Record<string, string> } | null,
): Promise<string | null> {
  try {
    const resp = await fetch(`/api/projects/${encodeURIComponent(projectId)}/cover`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/png',
        ...(workspaceContext?.headers ?? {}),
      },
      body: blob,
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as { data?: { coverDigest?: string } };
    return json.data?.coverDigest ?? null;
  } catch {
    return null;
  }
}

/**
 * Capture a cover from HTML and upload it.  Returns the new cover digest.
 *
 * `fileName` is the cover source the daemon should render. It is required
 * whenever the caller knows which HTML file was just written: in the desktop
 * runtime `html` is intentionally ignored (the daemon's native renderer
 * reads the saved file from disk), and without `?file=` the daemon picks
 * `metadata.entryFile` or the first HTML alphabetically — which may be a
 * different page than the one the user edited.
 */
export async function captureAndUploadCover(
  projectId: string,
  html: string,
  workspaceContext?: { headers?: Record<string, string> } | null,
  fileName?: string,
): Promise<string | null> {
  // In the desktop environment, the daemon's generateProjectCover handles
  // cover capture natively via Electron's webContents.capturePage() — skip
  // the browser-side SVG foreignObject fallback to avoid tainted-canvas
  // errors and redundant work.  Instead, ask the daemon to generate the
  // cover natively and return the digest.
  if (isOpenDesignHostAvailable()) {
    try {
      const query = fileName ? `?file=${encodeURIComponent(fileName)}` : '';
      const resp = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/cover/generate${query}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(workspaceContext?.headers ?? {}),
          },
        },
      );
      if (!resp.ok) return null;
      const json = (await resp.json()) as { data?: { coverDigest?: string } };
      return json.data?.coverDigest ?? null;
    } catch {
      return null;
    }
  }
  const blob = await captureProjectCover(html);
  if (!blob) return null;
  return uploadProjectCover(projectId, blob, workspaceContext);
}

type WebCoverQueue = {
  active?: Promise<string | null>;
  cancelPending?: () => void;
};
const webCoverQueues = new Map<string, WebCoverQueue>();

function scheduleWebCover(
  projectId: string,
  html: string,
  workspaceContext?: { headers?: Record<string, string> } | null,
): Promise<string | null> {
  const queue = webCoverQueues.get(projectId) ?? {};
  webCoverQueues.set(projectId, queue);
  queue.cancelPending?.();
  return new Promise((resolve) => {
    const timer = setTimeout(async () => {
      await queue.active;
      if (queue.cancelPending !== cancel) return;
      queue.cancelPending = undefined;
      const capture = async () => {
        const blob = await captureProjectCover(html);
        return blob && !queue.cancelPending ? uploadProjectCover(projectId, blob, workspaceContext) : null;
      };
      queue.active = capture().catch(() => null);
      resolve(await queue.active);
      queue.active = undefined;
      if (!queue.cancelPending) webCoverQueues.delete(projectId);
    }, 350);
    const cancel = () => {
      clearTimeout(timer);
      resolve(null);
    };
    queue.cancelPending = cancel;
  });
}

/**
 * Update the project cover after an HTML file was edited and saved.
 *
 * The just-saved file is the new cover source: desktop asks the daemon to
 * render that exact file (`?file=`), while pure-web renders the exact saved
 * source through the browser-side fallback. Keeping the file name mandatory
 * here prevents an edit to a secondary page from leaving the project card
 * showing a screenshot of the original entry page.
 */
export function captureCoverForEditedHtml(
  projectId: string,
  html: string,
  fileName: string,
  workspaceContext?: { headers?: Record<string, string> } | null,
): Promise<string | null> {
  return isOpenDesignHostAvailable()
    ? captureAndUploadCover(projectId, html, workspaceContext, fileName)
    : scheduleWebCover(projectId, html, workspaceContext);
}
