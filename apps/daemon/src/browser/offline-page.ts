import { EventEmitter, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { assertStandaloneHtml } from '../artifacts/compiled-artifact.js';
import type { BrowserSessionService } from '../browser-sessions.js';

const READY_TIMEOUT_MS = 30_000;
const QUIET_TIMEOUT_MS = 15_000;
const QUIET_WINDOW_MS = 800;
const SETTLE_MS = 400;
const CAPTURE_TIMEOUT_MS = 180_000;
const CHUNK_CHARS = 256 * 1024;
const MAX_CHUNKS = 512;

/** Same ceiling as a registered compiled artifact. */
export const OFFLINE_PAGE_MAX_BYTES = 64 * 1024 * 1024;

// Executed in the isolated preview page. It rewrites every resource the
// rendered document still references into data: URLs so the result opens from
// file:// without a server, and removes everything that would re-run against a
// dead origin. The page is a snapshot of rendered DOM, never a live app.
const serializePage = String.raw`(async () => {
  const MAX_ASSET = 16 * 1024 * 1024;
  const MAX_TOTAL = 40 * 1024 * 1024;
  const state = { inlined: 0, bytes: 0, skipped: [] };
  const note = function (value) {
    if (typeof value !== 'string' || !value) return;
    if (state.skipped.length < 200) state.skipped.push(value.slice(0, 200));
  };
  const absolute = function (ref, base) {
    try { return new URL(ref, base).href; } catch (error) { return null; }
  };
  const mimeOf = function (header, fallback) {
    const clean = String(header || '').split(';')[0].trim().toLowerCase();
    return clean || fallback;
  };
  const asset = async function (url, fallbackMime, label) {
    if (typeof url !== 'string' || !url) { note(label); return null; }
    const raw = url.trim();
    if (!raw) { note(label); return null; }
    if (/^data:/i.test(raw)) return raw;
    if (/^(?:blob|javascript|about):/i.test(raw)) { note(label || raw); return null; }
    let response;
    try { response = await fetch(raw, { credentials: 'include' }); }
    catch (error) { note(label || raw); return null; }
    if (!response.ok) { note(label || raw); return null; }
    let buffer;
    try { buffer = await response.arrayBuffer(); }
    catch (error) { note(label || raw); return null; }
    if (buffer.byteLength > MAX_ASSET || state.bytes + buffer.byteLength > MAX_TOTAL) {
      note(label || raw);
      return null;
    }
    state.bytes += buffer.byteLength;
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    }
    state.inlined += 1;
    return 'data:' + mimeOf(response.headers.get('content-type'), fallbackMime) + ';base64,' + btoa(binary);
  };
  const rewriteCss = async function (css, base, depth) {
    let text = String(css == null ? '' : css);
    const importPattern = /@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)/gi;
    const imports = Array.from(text.matchAll(importPattern));
    for (let index = imports.length - 1; index >= 0; index--) {
      const match = imports[index];
      const ref = String(match[2] || match[4] || '').trim();
      const start = match.index;
      const end = start + match[0].length;
      let replacement = '';
      if (!ref) { replacement = ''; }
      else if (/^data:/i.test(ref)) { replacement = match[0]; }
      else if (depth >= 4) { note(ref); }
      else {
        const target = absolute(ref, base);
        if (!target) { note(ref); }
        else {
          try {
            const response = await fetch(target, { credentials: 'include' });
            if (response.ok) replacement = await rewriteCss(await response.text(), target, depth + 1);
            else note(ref);
          } catch (error) { note(ref); }
        }
      }
      text = text.slice(0, start) + replacement + text.slice(end);
    }
    const urlPattern = /url\(\s*(['"]?)([^'")]*)\1\s*\)/gi;
    const urls = Array.from(text.matchAll(urlPattern));
    for (let index = urls.length - 1; index >= 0; index--) {
      const match = urls[index];
      const ref = String(match[2] || '').trim();
      const start = match.index;
      const end = start + match[0].length;
      let replacement = match[0];
      if (ref && ref.charAt(0) !== '#' && !/^data:/i.test(ref)) {
        const target = absolute(ref, base);
        const data = target ? await asset(target, 'application/octet-stream', ref) : null;
        replacement = data ? 'url("' + data + '")' : 'url("data:,")';
      }
      text = text.slice(0, start) + replacement + text.slice(end);
    }
    return text;
  };
  const serialize = async function (doc, depth) {
    const base = doc.baseURI || doc.location.href;
    for (const input of Array.from(doc.querySelectorAll('input'))) {
      const type = String(input.getAttribute('type') || 'text').toLowerCase();
      if (type === 'password') { note('input[type=password]'); continue; }
      if (type === 'checkbox' || type === 'radio') {
        if (input.checked) input.setAttribute('checked', 'checked');
        else input.removeAttribute('checked');
        continue;
      }
      if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'reset' || type === 'image' || type === 'file') continue;
      input.setAttribute('value', input.value == null ? '' : String(input.value));
    }
    for (const area of Array.from(doc.querySelectorAll('textarea'))) {
      area.textContent = area.value == null ? '' : String(area.value);
    }
    for (const select of Array.from(doc.querySelectorAll('select'))) {
      for (const option of Array.from(select.options)) {
        if (option.selected) option.setAttribute('selected', 'selected');
        else option.removeAttribute('selected');
      }
    }
    for (const link of Array.from(doc.querySelectorAll('link'))) {
      const rel = String(link.getAttribute('rel') || '').toLowerCase().split(/\s+/);
      const href = link.getAttribute('href');
      let css = null;
      const target = rel.indexOf('stylesheet') >= 0 && href ? absolute(href, base) : null;
      if (target) {
        try {
          const response = await fetch(target, { credentials: 'include' });
          if (response.ok) css = await response.text();
          else note(href);
        } catch (error) { note(href); }
      }
      if (css == null) { link.remove(); continue; }
      const style = doc.createElement('style');
      const media = link.getAttribute('media');
      if (media) style.setAttribute('media', media);
      style.textContent = await rewriteCss(css, target, 0);
      link.replaceWith(style);
    }
    for (const style of Array.from(doc.querySelectorAll('style'))) {
      style.textContent = await rewriteCss(style.textContent, base, 0);
    }
    for (const element of Array.from(doc.querySelectorAll('[style]'))) {
      const value = element.getAttribute('style');
      if (!value || value.indexOf('url(') < 0) continue;
      element.setAttribute('style', await rewriteCss(value, base, 0));
    }
    const media = Array.from(doc.querySelectorAll('img[src],input[type="image" i][src],video[src],video[poster],audio[src],source[src],track[src],embed[src],object[data],image[href]'));
    for (const node of media) {
      const names = ['src', 'poster', 'data', 'href'];
      for (const name of names) {
        const value = node.getAttribute(name);
        if (value == null || value === '' || /^data:/i.test(value)) continue;
        const fallback = name === 'poster' ? 'image/png' : 'application/octet-stream';
        const data = await asset(absolute(value, base) || value, fallback, value);
        if (data) node.setAttribute(name, data);
        else node.removeAttribute(name);
      }
      const xlink = node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (xlink && !/^data:/i.test(xlink)) {
        const data = await asset(absolute(xlink, base) || xlink, 'application/octet-stream', xlink);
        if (data) node.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', data);
        else node.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
      }
    }
    for (const node of Array.from(doc.querySelectorAll('[srcset]'))) node.removeAttribute('srcset');
    for (const canvas of Array.from(doc.querySelectorAll('canvas'))) {
      let data = null;
      try { data = canvas.toDataURL('image/png'); } catch (error) { data = null; }
      if (!data) { note('canvas'); continue; }
      const image = doc.createElement('img');
      image.setAttribute('src', data);
      for (const name of ['width', 'height', 'class', 'style']) {
        const value = canvas.getAttribute(name);
        if (value) image.setAttribute(name, value);
      }
      canvas.replaceWith(image);
      state.inlined += 1;
    }
    for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
      const src = frame.getAttribute('src');
      let inner = null;
      if (depth < 2) {
        try {
          const child = frame.contentDocument;
          if (child && child.documentElement) inner = await serialize(child, depth + 1);
        } catch (error) { inner = null; }
      }
      if (inner == null) {
        note(src || 'iframe');
        frame.removeAttribute('src');
      } else {
        frame.setAttribute('srcdoc', inner);
        frame.removeAttribute('src');
        state.inlined += 1;
      }
    }
    for (const script of Array.from(doc.querySelectorAll('script'))) {
      const type = String(script.getAttribute('type') || '').trim().toLowerCase();
      if (!script.getAttribute('src') && (type === 'application/json' || type === 'application/ld+json')) continue;
      script.remove();
    }
    for (const node of Array.from(doc.querySelectorAll('base'))) node.remove();
    for (const node of Array.from(doc.querySelectorAll('meta[http-equiv]'))) {
      const value = String(node.getAttribute('http-equiv') || '').toLowerCase();
      if (value === 'refresh' || value === 'content-security-policy') node.remove();
    }
    for (const anchor of Array.from(doc.querySelectorAll('a[href]'))) {
      const href = anchor.getAttribute('href');
      if (href == null) continue;
      anchor.setAttribute('data-od-offline-href', href);
      anchor.setAttribute('href', '#');
    }
    for (const form of Array.from(doc.querySelectorAll('form'))) {
      const action = form.getAttribute('action');
      if (action != null) form.setAttribute('data-od-offline-action', action);
      form.removeAttribute('action');
    }
    for (const element of Array.from(doc.querySelectorAll('*'))) {
      if (element.shadowRoot) note('shadow-root:' + String(element.tagName || '').toLowerCase());
      for (const attribute of Array.from(element.attributes)) {
        if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
      }
    }
    return (doc.compatMode === 'BackCompat' ? '' : '<!doctype html>\n') + doc.documentElement.outerHTML;
  };
  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([
        document.fonts.ready,
        new Promise(function (resolve) { setTimeout(resolve, 3000); }),
      ]);
    }
  } catch (error) { /* Web font loading is best effort. */ }
  const html = await serialize(document, 0);
  window.__odOffline = { html: html, inlined: state.inlined, skipped: state.skipped };
  return { ok: true, inlined: state.inlined, skipped: state.skipped };
})()`;

/**
 * Validate and normalize a serialized page into a deliverable offline
 * document. The standalone check is the same gate a registered compiled
 * artifact must pass, so an offline capture can never deliver a page that
 * still needs a server.
 */
export function toOfflineHtmlDocument(raw: string): Buffer {
  const text = raw.trimStart();
  const html = /^(?:<!doctype|<html)/i.test(text) ? text : `<!doctype html>\n${text}`;
  const buffer = Buffer.from(html, 'utf8');
  if (buffer.byteLength > OFFLINE_PAGE_MAX_BYTES) throw new Error('Offline page is larger than 64 MiB');
  assertStandaloneHtml(buffer);
  return buffer;
}

export interface OfflinePageCapture {
  html: Buffer;
  inlined: number;
  skipped: string[];
}

/**
 * Render a running local preview page in an isolated browser and convert it
 * into a standalone document. Callers own starting and verifying the preview;
 * this only reads the page that service already rendered.
 */
export async function captureOfflinePage(browser: BrowserSessionService, url: string): Promise<OfflinePageCapture> {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
    throw new Error('Offline capture requires a local preview URL');
  }
  let sessionId: string | undefined;
  let socket: WebSocket | undefined;
  try {
    const session = await browser.create();
    sessionId = session.id;
    const endpoint = new URL(session.websocketUrl);
    const disconnect = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(CAPTURE_TIMEOUT_MS), disconnect.signal]);
    const pages = await fetch(`http://${endpoint.host}/json/list`, { signal, redirect: 'error' }).then(response => response.json());
    if (!Array.isArray(pages)) throw new Error('No isolated page');
    const page = pages.find(item => item?.type === 'page' && item.url === 'about:blank');
    if (typeof page?.webSocketDebuggerUrl !== 'string' || new URL(page.webSocketDebuggerUrl).host !== endpoint.host) throw new Error('No isolated page');
    const ws = socket = new WebSocket(page.webSocketDebuggerUrl);
    const replies = new EventEmitter();
    let serial = 0;
    let inFlight = 0;
    let lastActivity = Date.now();
    ws.onclose = ws.onerror = () => disconnect.abort();
    ws.onmessage = event => {
      const message = JSON.parse(String(event.data));
      if (message.method === 'Network.requestWillBeSent') {
        inFlight += 1;
        lastActivity = Date.now();
      } else if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') {
        inFlight = Math.max(0, inFlight - 1);
        lastActivity = Date.now();
      }
      if (message.id) replies.emit(String(message.id), message);
    };
    await once(ws, 'open', { signal });
    async function command(method: string, params: Record<string, unknown> = {}) {
      const id = ++serial;
      const reply = once(replies, String(id), { signal });
      ws.send(JSON.stringify({ id, method, params }));
      const [message] = await reply;
      if (message.error) throw new Error('Browser command failed');
      return message.result;
    }
    async function evaluate<T>(expression: string, awaitPromise = false): Promise<T | undefined> {
      const result = await command('Runtime.evaluate', {
        expression, returnByValue: true, ...(awaitPromise ? { awaitPromise: true } : {}),
      });
      if (result.exceptionDetails) throw new Error('Offline page serialization failed');
      return result.result?.value as T | undefined;
    }
    await command('Page.enable');
    await command('Runtime.enable');
    await command('Network.enable');
    const navigation = await command('Page.navigate', { url });
    if (navigation.errorText) throw new Error('Preview navigation failed');
    const readyDeadline = Date.now() + READY_TIMEOUT_MS;
    const probe = `(() => { if (location.href === 'about:blank') return 'pending';`
      + ` return location.origin === ${JSON.stringify(target.origin)} ? document.readyState : 'drift'; })()`;
    let ready = false;
    let drifted = false;
    while (Date.now() < readyDeadline) {
      let state: string | undefined;
      // A navigation in flight destroys the execution context; retry until it settles.
      try { state = await evaluate<string>(probe); } catch { state = undefined; }
      if (state === 'drift') { drifted = true; break; }
      if (state && state !== 'loading' && state !== 'pending') { ready = true; break; }
      await delay(150, undefined, { signal });
    }
    if (drifted) throw new Error('Preview redirected away from its local origin; capture the page on the preview origin');
    if (!ready) throw new Error('Preview page did not finish loading');
    const quietDeadline = Date.now() + QUIET_TIMEOUT_MS;
    while (Date.now() < quietDeadline) {
      if (inFlight === 0 && Date.now() - lastActivity >= QUIET_WINDOW_MS) break;
      await delay(150, undefined, { signal });
    }
    await delay(SETTLE_MS, undefined, { signal });
    await evaluate(serializePage, true);
    let html = '';
    let inlined = 0;
    let skipped: string[] = [];
    for (let index = 0; index < MAX_CHUNKS; index++) {
      const chunk = await evaluate<{ chunk: string; inlined: number; skipped: string[]; done: boolean } | null>(
        `(() => { const state = window.__odOffline; if (!state) return null;`
        + ` const part = state.html.slice(0, ${CHUNK_CHARS}); state.html = state.html.slice(part.length);`
        + ` return { chunk: part, inlined: state.inlined, skipped: state.skipped, done: state.html.length === 0 }; })()`,
      );
      if (!chunk || typeof chunk.chunk !== 'string') throw new Error('Offline page serialization produced no document');
      html += chunk.chunk;
      inlined = typeof chunk.inlined === 'number' ? chunk.inlined : inlined;
      skipped = Array.isArray(chunk.skipped) ? chunk.skipped.map(String) : skipped;
      if (chunk.done) break;
      if (index === MAX_CHUNKS - 1) throw new Error('Offline page is larger than 64 MiB');
    }
    return { html: toOfflineHtmlDocument(html), inlined, skipped };
  } finally {
    socket?.close();
    if (sessionId) await browser.close(sessionId).catch(() => {});
  }
}
