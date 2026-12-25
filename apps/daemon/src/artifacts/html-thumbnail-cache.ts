import { createHash } from 'node:crypto';
import type { HtmlThumbnailsResponse } from '@open-design/contracts';

type Images = HtmlThumbnailsResponse['thumbnails'];
type Asset = { buffer: Buffer; mime: string } | null;
type Read = (name: string) => Promise<Asset>;
type Entry = { images: Images; inputs: Map<string, string>; expires: number };

/** Cache pixels only. Each read still goes through the caller's live grants.
 * Revalidate the actual dependency graph including missing files, not just
 * the entry HTML. Bound both retained results and concurrent browsers. */
export function createHtmlThumbnailCache() {
  const entries = new Map<string, Entry>();
  const active = new Map<string, Promise<Images>>();
  let tail = Promise.resolve();
  return function render(key: string, read: Read, capture: (read: Read) => Promise<Images>): Promise<Images> {
    const pending = active.get(key);
    if (pending) return pending;
    if (active.size >= 8) return Promise.resolve({});
    const job = tail.then(async () => {
      const cached = entries.get(key);
      const inputs = new Map<string, string>();
      const tracked: Read = async name => {
        const asset = await read(name);
        inputs.set(name, asset ? createHash('sha256').update(asset.buffer).digest('hex') : '');
        return asset;
      };
      if (cached && cached.expires > Date.now()) {
        for (const [name, digest] of cached.inputs) {
          await tracked(name);
          if (inputs.get(name) !== digest) break;
        }
        if (inputs.size === cached.inputs.size && [...inputs].every(([name, hash]) => cached.inputs.get(name) === hash)) {
          entries.delete(key);
          entries.set(key, cached);
          return cached.images;
        }
      }
      inputs.clear();
      entries.delete(key);
      const images = await capture(tracked);
      if (Object.keys(images).length && JSON.stringify(images).length <= 1_500_000) {
        if (entries.size >= 16) entries.delete(entries.keys().next().value!);
        entries.set(key, { images, inputs, expires: Date.now() + 5 * 60_000 });
      }
      return images;
    }).finally(() => active.delete(key));
    active.set(key, job);
    tail = job.then(() => {}, () => {});
    return job;
  };
}
