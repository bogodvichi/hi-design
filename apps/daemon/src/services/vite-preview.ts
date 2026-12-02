import { load } from 'cheerio';

export const viteEntry = 'node_modules/vite/bin/vite.js';

/** Vite can serve index.html successfully before it discovers a broken import in the application entry. */
export async function verifyViteEntryModules(document: Response, signal: AbortSignal): Promise<void> {
  const reader = document.body?.getReader();
  if (!reader) return;
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (size < 1024 * 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value.subarray(0, 1024 * 1024 - size));
      size += chunk.length;
      chunks.push(chunk);
    }
  } finally {
    await reader.cancel();
  }
  const $ = load(Buffer.concat(chunks).toString('utf8'));
  const origin = new URL(document.url).origin;
  const base = new URL($('base[href]').first().attr('href') ?? '', document.url);
  const entries = new Set($('script[type="module" i][src]').toArray().map(el => new URL($(el).attr('src')!, base).href));
  for (const entry of entries) {
    const url = new URL(entry);
    if (url.origin !== origin || url.pathname === '/@vite/client') continue;
    const transformed = await fetch(url, { redirect: 'manual', signal });
    await transformed.body?.cancel();
    if (!transformed.ok) throw new Error(`Vite could not load the entry module ${url.pathname} (HTTP ${transformed.status})`);
  }
}
