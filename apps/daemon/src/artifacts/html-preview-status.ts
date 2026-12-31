import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from '../artifact-output-dirs.js';
import {
  checkOfflinePreviewableHtml,
  hasMultiViewHtml,
  isHtmlPath,
  type OfflinePreviewHtmlCheck,
} from './offline-preview.js';

/** Above this size a static parse costs more than the page is worth; keep it visible. */
const MAX_CHECKED_HTML_BYTES = 5 * 1024 * 1024;
const MAX_CHECKED_SCRIPT_BYTES = 1.5 * 1024 * 1024;
const MAX_CHECKED_SCRIPTS = 8;
const MAX_TOTAL_SCRIPT_BYTES = 4 * 1024 * 1024;
const MAX_TRACKED_ENTRIES = 5000;

/** Local `<script src>` references as decoded paths; network and data URLs are skipped. */
export function referencedScriptPaths(html: string): string[] {
  const $ = load(html);
  const references: string[] = [];
  $('script[src]').each((_, el) => {
    if (references.length >= MAX_CHECKED_SCRIPTS) return false;
    const raw = ($(el).attr('src') ?? '').trim();
    if (!raw || /^[#?]/.test(raw) || /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(raw)) return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return;
    let decoded = raw.split(/[?#]/, 1)[0] ?? '';
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return;
    }
    if (!decoded || decoded.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) return;
    references.push(decoded);
    return undefined;
  });
  return references;
}

/** Resolves a script reference against its page; root-absolute paths mean the project root. */
function resolveScriptReference(pagePath: string, reference: string): string | null {
  if (reference.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(reference)) return null;
  const base = reference.startsWith('/')
    ? reference.slice(1)
    : path.posix.join(path.posix.dirname(pagePath), reference);
  const normalized = path.posix.normalize(base);
  if (!normalized || normalized === '..' || normalized.startsWith('../') || path.posix.isAbsolute(normalized)) {
    return null;
  }
  return normalized;
}

/**
 * Sources of the local scripts a page loads, read through the caller's
 * project-safe reader. A script that cannot be read is skipped so one missing
 * bundle never hides the rest of the evidence.
 */
export async function readHtmlScriptSources(
  html: string,
  pagePath: string,
  readScript: (projectPath: string) => Promise<Buffer | null>,
): Promise<string[]> {
  const sources: string[] = [];
  let total = 0;
  for (const reference of referencedScriptPaths(html)) {
    const scriptPath = resolveScriptReference(pagePath, reference);
    if (!scriptPath) continue;
    const bytes = await readScript(scriptPath).catch(() => null);
    if (!bytes) continue;
    const source = bytes.subarray(0, MAX_CHECKED_SCRIPT_BYTES).toString('utf8');
    if (total + source.length > MAX_TOTAL_SCRIPT_BYTES) break;
    total += source.length;
    sources.push(source);
  }
  return sources;
}

// Only the active file requests filesystem checks. Keep the directory listing
// cheap, and never cache absence against the HTML mtime: assets change separately.
export async function firstMissingHtmlAsset(
  name: string,
  size: number,
  read: () => Promise<Buffer>,
  resolve: (file: string) => Promise<unknown>,
): Promise<string | undefined> {
  if (size > MAX_CHECKED_HTML_BYTES) return;
  const $ = load((await read()).toString('utf8'));
  if ($('base[href]').length) return;
  const assets = new Set<string>();
  $('script[src],link[rel~="stylesheet"][href],iframe[src]:not([srcdoc])').each((_, el) => {
    const value = ($(el).attr('src') ?? $(el).attr('href'))?.trim();
    if (!value || /^[#?/]|^[a-z][a-z\d+.-]*:/i.test(value)) return;
    const file = path.posix.join(path.posix.dirname(name), decodeURIComponent(value.split(/[?#]/, 1)[0]!));
    if (file.includes('\\') || file.split('/').some(part => part.startsWith('.'))) return;
    assets.add(file);
    if (assets.size >= 32) return false;
  });
  for (const asset of assets) {
    try {
      await resolve(asset);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return asset;
      throw err;
    }
  }
}

/**
 * Deliverable directories whose HTML is shown and shared without a static
 * check: build results may reference absolute paths on purpose. `out` is a
 * common output name that artifact discovery does not track.
 */
const PREVIEW_OUTPUT_DIRECTORY_SEGMENTS = new Set([
  ...ARTIFACT_OUTPUT_DIRECTORY_NAMES,
  'out',
]);

export type HtmlPreviewPathClass = 'output' | 'check';

export interface HtmlMultiViewCliDecision {
  /** Only the active single-page check may spend a local-agent call. */
  enabled: boolean;
  /** Project-relative page path, used to resolve the scripts it references. */
  pagePath: string;
  detect: ((
    source: { html: string; scripts: readonly string[] },
    options?: { signal?: AbortSignal },
  ) => Promise<boolean>) | undefined;
  readHtml: () => Promise<Buffer | null>;
  /** Reads a project-relative script the page references, or null when absent. */
  readScript?: (projectPath: string) => Promise<Buffer | null>;
  signal: AbortSignal | undefined;
}

/**
 * Static rules answer first. A page they classified as a single view is
 * re-read together with its local scripts, checked again (a mount shell can
 * hide its views in a bundle), and only then handed to the configured local
 * agent. Every failure keeps the page on the single-view path so a review is
 * never blocked.
 */
export async function resolveHtmlMultiView(
  result: Pick<OfflinePreviewHtmlCheck, 'multiViewHtml'>,
  decision: HtmlMultiViewCliDecision,
): Promise<boolean> {
  if (result.multiViewHtml) return true;
  if (!decision.enabled || !decision.detect) return false;
  const bytes = await decision.readHtml().catch(() => null);
  if (!bytes || decision.signal?.aborted) return false;
  const html = bytes.toString('utf8');
  const scripts = decision.readScript
    ? await readHtmlScriptSources(html, decision.pagePath, decision.readScript)
    : [];
  if (decision.signal?.aborted) return false;
  if (hasMultiViewHtml(html, scripts)) return true;
  const options: { signal?: AbortSignal } = {};
  if (decision.signal) options.signal = decision.signal;
  return decision.detect({ html, scripts }, options).catch(() => false);
}

/**
 * Cheap path-only classification. A deliverable bypasses the share-side static
 * check, while any other HTML page is checked on demand.
 */
export function classifyHtmlPreviewPath(filePath: string): HtmlPreviewPathClass | null {
  if (!isHtmlPath(filePath)) return null;
  const segments = filePath.replace(/\\/gu, '/').split('/').filter(Boolean);
  if (segments.slice(0, -1).some(segment => (
    PREVIEW_OUTPUT_DIRECTORY_SEGMENTS.has(segment.toLowerCase())
  ))) return 'output';
  return 'check';
}

interface HtmlPreviewStatusRecord {
  size: number;
  mtime: number;
  ok: boolean;
  moduleHtml: boolean;
  multiViewHtml: boolean;
}

interface HtmlPreviewStatusFile {
  version: 3;
  entries: Record<string, HtmlPreviewStatusRecord>;
}

/**
 * On-demand static results for HTML preview cards.
 *
 * Nothing is scanned up front: a page is checked only when a caller asks about
 * it, and the answer is keyed by size + mtime so polling, folder navigation and
 * share requests reuse it until the file actually changes. Results persist under
 * the daemon data root, so a restart does not repeat the work either.
 */
export class HtmlPreviewStatusCache {
  private readonly scopes = new Map<string, Map<string, HtmlPreviewStatusRecord>>();
  private readonly dirtyScopes = new Set<string>();

  constructor(private readonly dataDir: string) {}

  /**
   * `load` returns the current bytes, or null when they cannot be read. An
   * unreadable page stays visible instead of disappearing on a transient error.
   * `fresh` skips the cached answer and re-reads the page, for callers that
   * must judge the current bytes rather than an earlier classification.
   */
  async check(
    scope: string,
    key: string,
    identity: { size: number; mtime: number },
    load: () => Promise<Buffer | null>,
    options?: { fresh?: boolean },
  ): Promise<OfflinePreviewHtmlCheck> {
    const records = await this.recordsFor(scope);
    const cached = options?.fresh ? undefined : records.get(key);
    if (cached && cached.size === identity.size && cached.mtime === identity.mtime) {
      return {
        ok: cached.ok,
        moduleHtml: cached.moduleHtml,
        multiViewHtml: cached.multiViewHtml,
      };
    }
    const bytes = identity.size > MAX_CHECKED_HTML_BYTES ? null : await load().catch(() => null);
    const result: OfflinePreviewHtmlCheck = bytes === null
      ? { ok: true, moduleHtml: false, multiViewHtml: false }
      : checkOfflinePreviewableHtml(bytes.toString('utf8'));
    if (records.size >= MAX_TRACKED_ENTRIES) records.clear();
    records.set(key, { size: identity.size, mtime: identity.mtime, ...result });
    this.dirtyScopes.add(scope);
    return result;
  }

  async flush(): Promise<void> {
    for (const scope of this.dirtyScopes) {
      const records = this.scopes.get(scope);
      if (!records) continue;
      const entries: Record<string, HtmlPreviewStatusRecord> = {};
      for (const [key, record] of records) entries[key] = record;
      const file = this.filePathFor(scope);
      await mkdir(path.dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify({ version: 3, entries } satisfies HtmlPreviewStatusFile), 'utf8');
        await rename(temporary, file);
      } catch {
        // A cache that cannot be written still answers from memory.
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
    }
    this.dirtyScopes.clear();
  }

  private filePathFor(scope: string): string {
    const digest = createHash('sha256').update(scope).digest('hex').slice(0, 32);
    return path.join(this.dataDir, 'html-preview-status', `${digest}.json`);
  }

  private async recordsFor(scope: string): Promise<Map<string, HtmlPreviewStatusRecord>> {
    const existing = this.scopes.get(scope);
    if (existing) return existing;
    const records = new Map<string, HtmlPreviewStatusRecord>();
    try {
      const parsed = JSON.parse(await readFile(this.filePathFor(scope), 'utf8')) as Partial<HtmlPreviewStatusFile>;
      if (parsed.version === 3 && parsed.entries && typeof parsed.entries === 'object') {
        for (const [key, record] of Object.entries(parsed.entries)) {
          if (
            record
            && Number.isFinite(record.size)
            && Number.isFinite(record.mtime)
            && typeof record.ok === 'boolean'
            && typeof record.moduleHtml === 'boolean'
            && typeof record.multiViewHtml === 'boolean'
          ) {
            records.set(key, record);
          }
        }
      }
    } catch {
      // Missing or unreadable cache files start empty.
    }
    this.scopes.set(scope, records);
    return records;
  }
}
