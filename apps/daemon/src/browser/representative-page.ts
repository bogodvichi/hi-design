import { EventEmitter, once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { RepresentativePageObservation } from '@open-design/contracts';
import type { BrowserSessionService } from '../browser-sessions.js';

type Counters = Required<Pick<RepresentativePageObservation,
  'visibleTextChars' | 'visibleControls' | 'visibleMedia' | 'inspectedFrames' | 'unreadableFrames'>>;
type Sample = Counters & { ready: boolean; overlay: boolean; emptyFrames: number; truncated: boolean };

// Executed in a fresh browser profile. Return only bounded measurements, including
// same-origin content frames. Page-authored text never enters host instructions.
const readViewport = `(() => {
  const sample = { ready: document.readyState !== 'loading', visibleTextChars: 0,
    visibleControls: 0, visibleMedia: 0, inspectedFrames: 0, unreadableFrames: 0, emptyFrames: 0, overlay: false };
  let remaining = 4000;
  function inspect(doc, left, top, right, bottom) {
    if (!doc.body || remaining <= 0) return;
    sample.inspectedFrames++;
    if (doc.querySelector('vite-error-overlay')) sample.overlay = true;
    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node; remaining > 0 && (node = walk.nextNode());) {
      remaining--;
      const text = node.nodeType === Node.TEXT_NODE;
      const el = text ? node.parentElement : node;
      if (!el || !el.matches || el.closest('script, style, noscript, template')) continue;
      if (text && !node.textContent.trim()) continue;
      if (!text && !el.matches('iframe, input:not([type=hidden]), select, button, textarea, a[href], [role=button], img, svg, canvas, video')) continue;
      if (!el.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) continue;
      let rect = el.getBoundingClientRect();
      if (text) {
        const range = doc.createRange(); range.selectNodeContents(node); rect = range.getBoundingClientRect();
      }
      if (!(rect.width > 0 && rect.height > 0 && rect.right > left && rect.bottom > top && rect.left < right && rect.top < bottom)) continue;
      if (text) sample.visibleTextChars += Math.min(node.textContent.trim().length, 512);
      else if (el.matches('iframe')) {
        const child = el.contentDocument;
        if (child && sample.inspectedFrames < 8) {
          const before = sample.visibleTextChars + sample.visibleControls + sample.visibleMedia;
          inspect(child, Math.max(0,left-rect.left), Math.max(0,top-rect.top), Math.min(rect.width,right-rect.left), Math.min(rect.height,bottom-rect.top));
          if (before === sample.visibleTextChars + sample.visibleControls + sample.visibleMedia) sample.emptyFrames++;
        } else sample.unreadableFrames++;
      } else if (el.matches('img, svg, canvas, video')) sample.visibleMedia++;
      else sample.visibleControls++;
    }
  }
  inspect(document, 0, 0, innerWidth, innerHeight);
  return { ...sample, truncated: remaining === 0 };
})()`;

/** Read the locally registered preview in an isolated system browser without
 * requiring a browser automation package in the generated application. */
export async function observeRepresentativePage(browser: BrowserSessionService, url: string): Promise<RepresentativePageObservation> {
  const target = new URL(url);
  const unavailable = (nextCheck: string): RepresentativePageObservation => ({ state: 'unverified', checkedAt: Date.now(), nextCheck });
  if (!['http:', 'https:'].includes(target.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
    return unavailable('Open the registered local preview to verify the representative page.');
  }
  let sessionId: string | undefined;
  let socket: WebSocket | undefined;
  try {
    const session = await browser.create();
    sessionId = session.id;
    const endpoint = new URL(session.websocketUrl);
    const disconnect = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(15_000), disconnect.signal]);
    const pages = await fetch(`http://${endpoint.host}/json/list`, { signal, redirect: 'error' }).then(response => response.json());
    if (!Array.isArray(pages)) throw new Error('No isolated page');
    const page = pages.find(item => item?.type === 'page' && item.url === 'about:blank');
    if (typeof page?.webSocketDebuggerUrl !== 'string' || new URL(page.webSocketDebuggerUrl).host !== endpoint.host) throw new Error('No isolated page');
    const ws = socket = new WebSocket(page.webSocketDebuggerUrl);
    const replies = new EventEmitter();
    let serial = 0;
    let runtimeErrors = 0;
    ws.onclose = ws.onerror = () => disconnect.abort();
    ws.onmessage = event => {
      const message = JSON.parse(String(event.data));
      if (message.method === 'Runtime.exceptionThrown') runtimeErrors++;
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
    await command('Runtime.enable');
    const navigation = await command('Page.navigate', { url });
    if (navigation.errorText) throw new Error('Preview navigation failed');
    const until = Date.now() + 5500;
    let firstDocumentAt = 0;
    let sample: Sample | undefined;
    do {
      const result = await command('Runtime.evaluate', { returnByValue: true,
        expression: `location.origin === ${JSON.stringify(target.origin)} ? ${readViewport} : null` });
      sample = result.result?.value ?? undefined;
      if (sample?.ready) {
        firstDocumentAt ||= Date.now();
        if (sample.overlay || runtimeErrors || (!sample.emptyFrames && (sample.visibleTextChars || sample.visibleControls || sample.visibleMedia))) break;
        // A loaded, still empty document gets a brief grace period for an async mount.
        if (Date.now() - firstDocumentAt >= 1500) break;
      }
      if (Date.now() >= until) break;
      await delay(150, undefined, { signal });
    } while (true);
    if (!sample?.ready) return unavailable('Open the preview and check the intended page; the local document could not be sampled.');
    const { ready: _ready, overlay, emptyFrames, truncated, ...counters } = sample;
    const visible = counters.visibleTextChars || counters.visibleControls || counters.visibleMedia;
    const incomplete = counters.unreadableFrames || (visible ? emptyFrames : truncated);
    const state = runtimeErrors || overlay ? 'render-error' : incomplete ? 'unverified' : visible ? 'observed' : 'empty';
    return { state, checkedAt: Date.now(), ...counters, emptyFrames, runtimeErrors,
      nextCheck: state === 'observed'
        ? 'Exercise the representative business action and compare the shared layout with the applicable rules.'
        : 'Inspect the representative page in the client. After fixing the render, rerun dev-tools prompt-preview, then verify the business action and layout.' };
  } catch (error) {
    if (!sessionId && error instanceof Error) {
      if (error.message.startsWith('No compatible')) return unavailable('No supported system browser was found. Check the representative page in the client.');
      if (error.message.includes('startup timed out')) return unavailable('The system browser startup timed out. Check the representative page in the client or rerun dev-tools prompt-preview.');
    }
    return unavailable('Check the representative page in the client; the isolated system browser could not observe it.');
  } finally {
    socket?.close();
    if (sessionId) await browser.close(sessionId).catch(() => {});
  }
}

/** Capture the observed preview as a project cover. Fire-and-forget; callers
 * must handle null for when the preview is not rendering or no browser is
 * available. Uses the same isolated-browser workflow as page observation. */
export async function capturePreviewCover(
  browser: BrowserSessionService,
  url: string,
  { exactTarget = false } = {},
): Promise<string | null> {
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) return null;
  let sessionId: string | undefined;
  let socket: WebSocket | undefined;
  try {
    const session = await browser.create();
    sessionId = session.id;
    const endpoint = new URL(session.websocketUrl);
    const disconnect = new AbortController();
    const signal = AbortSignal.any([AbortSignal.timeout(15_000), disconnect.signal]);
    const pages = await fetch(`http://${endpoint.host}/json/list`, { signal, redirect: 'error' }).then(response => response.json());
    if (!Array.isArray(pages)) throw new Error('No isolated page');
    const page = pages.find(item => item?.type === 'page' && item.url === 'about:blank');
    if (typeof page?.webSocketDebuggerUrl !== 'string' || new URL(page.webSocketDebuggerUrl).host !== endpoint.host) throw new Error('No isolated page');
    const ws = socket = new WebSocket(page.webSocketDebuggerUrl);
    const replies = new EventEmitter();
    let serial = 0;
    ws.onclose = ws.onerror = () => disconnect.abort();
    ws.onmessage = event => {
      const message = JSON.parse(String(event.data));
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
    await command('Runtime.enable');
    // A 3:2 viewport matches the cover dimensions and avoids an aggressive crop.
    await command('Emulation.setDeviceMetricsOverride', { width: 1280, height: 854, deviceScaleFactor: 1, mobile: false });
    const navigation = await command('Page.navigate', { url });
    if (navigation.errorText) throw new Error('Preview navigation failed');
    const until = Date.now() + 5500;
    let firstDocumentAt = 0;
    let ready = false;
    do {
      const result = await command('Runtime.evaluate', { returnByValue: true, expression: 'document.readyState !== "loading"' });
      ready = result.result?.value === true;
      if (ready) {
        firstDocumentAt ||= Date.now();
        if (Date.now() - firstDocumentAt >= 1000) break;
      }
      if (Date.now() >= until) break;
      await delay(150, undefined, { signal });
    } while (true);
    if (!ready) return null;
    // Brief settle for async mounts and CSS transitions before capturing.
    await delay(500, undefined, { signal });
    const isStillTarget = async () => (await command('Page.getFrameTree')).frameTree?.frame?.url === target.href;
    if (exactTarget && !await isStillTarget()) return null;
    const { data } = await command('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    if (exactTarget && !await isStillTarget()) return null;
    return typeof data === 'string' && data.length > 0 && data.length <= 4_000_000 ? data : null;
  } catch {
    return null;
  } finally {
    socket?.close();
    if (sessionId) await browser.close(sessionId).catch(() => {});
  }
}
