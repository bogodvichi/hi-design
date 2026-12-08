import { parseSignedOaAvatarUrl, type CommentAvatarThumbnailRequest } from '@open-design/contracts';

type Thumbnail = { dataUrl: string; pending?: Promise<void> };

const thumbnails = new Map<string, Thumbnail>();

function localHdwAvatarPath(src: string | undefined): string | null {
  if (!src || typeof window === 'undefined') return null;
  try {
    const url = new URL(src, window.location.href);
    if (url.origin === window.location.origin && !url.username && !url.password && !url.search && !url.hash
      && /^\/api\/hdw\/api\/community\/avatar\/[a-f0-9]{64}$/.test(url.pathname)) {
      return url.pathname;
    }
  } catch { /* An invalid URL is handled by the caller's fallback. */ }
  return null;
}

async function fetchOaThumbnail(avatarUrl: string): Promise<string> {
  const body: CommentAvatarThumbnailRequest = { avatarUrl };
  const response = await fetch('/api/auth/avatar/thumbnail', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok || response.headers.get('content-type') !== 'image/png') return '';
  const bytes = new Uint8Array(await response.arrayBuffer());
  return bytes.length && bytes.length <= 32 * 1024
    ? 'data:image/png;base64,' + btoa(String.fromCharCode(...bytes))
    : '';
}

async function renderHdwThumbnail(path: string): Promise<string> {
  // Opaque preview frames cannot fetch the loopback proxy directly.
  const response = await fetch(path);
  if (!response.ok) return '';
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 80;
    canvas.height = 80;
    const context = canvas.getContext('2d');
    if (!context) return '';
    const size = Math.min(bitmap.width, bitmap.height);
    context.drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 80, 80);
    return canvas.toDataURL('image/png');
  } finally {
    bitmap.close();
  }
}

export function loadCommentPinAvatarThumbnail(src: string | undefined): Thumbnail | undefined {
  const oaUrl = parseSignedOaAvatarUrl(src)?.href;
  const hdwPath = localHdwAvatarPath(src);
  const key = oaUrl ?? hdwPath;
  if (!key) return undefined;
  const cached = thumbnails.get(key);
  if (cached) return cached;

  const entry: Thumbnail = { dataUrl: '' };
  entry.pending = (oaUrl ? fetchOaThumbnail(oaUrl) : renderHdwThumbnail(key))
    .then((dataUrl) => { entry.dataUrl = dataUrl; })
    .catch(() => {
      // The pin falls back to the author's initial.
    })
    .finally(() => {
      delete entry.pending;
    });

  if (thumbnails.size >= 128) {
    const oldest = thumbnails.keys().next().value;
    if (oldest !== undefined) thumbnails.delete(oldest);
  }
  thumbnails.set(key, entry);
  return entry;
}
