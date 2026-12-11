import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { BrowserWindow, nativeImage } from "electron";
import type {
  DesktopExportArtifactInput,
  DesktopExportArtifactResult,
} from "@open-design/sidecar-proto";

import { DECK_PAGE_SIZE, DECK_PRINT_CSS, inferPageSize, waitForPrintableContent } from "./pdf-export.js";

// Headless programmatic exporter for the `od export` CLI (PDF / image).
// The on-screen web Download menu rasterizes client-side; this is the daemon →
// Electron path so the CLI gets the desktop's bundled Chromium for pixel-perfect
// output without a print dialog. Renders into an off-screen BrowserWindow, writes
// the result to a temp file, and returns its path; the daemon streams those bytes
// to the HTTP caller and removes the temp file.

const MAX_IMAGE_EXPORT_HEIGHT_PX = 20_000;

export async function exportArtifact(
  input: DesktopExportArtifactInput,
): Promise<DesktopExportArtifactResult> {
  const width = input.width ?? (input.deck ? 1920 : 1440);
  const height = input.height ?? (input.deck ? 1080 : 900);

  const window = new BrowserWindow({
    height,
    show: false,
    ...(input.viewportOnly ? { useContentSize: true } : {}),
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    width,
  });

  try {
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    if (input.sourceUrl) {
      await window.loadURL(input.sourceUrl);
      // Native PDF rendering continues after navigation completes.
      await window.webContents.executeJavaScript('new Promise(resolve => setTimeout(resolve, 1500))');
    } else {
      // Keep the opaque data origin without putting large documents in a URL
      // (Chromium rejects multi-megabyte data URLs before rendering begins).
      await window.loadURL('data:text/html;charset=utf-8,<!doctype html><html></html>');
      await window.webContents.executeJavaScript(
        `document.open();document.write(${JSON.stringify(buildDocument(input))});document.close();`,
      );
    }
    await window.webContents.executeJavaScript(
      `Promise.race([
        window.__odCoverReady && typeof window.__odCoverReady.then === 'function'
          ? window.__odCoverReady
          : Promise.resolve(),
        new Promise(resolve => setTimeout(resolve, 8000)),
      ])`,
    );
    if (input.format === "pdf") {
      await waitForPrintableContent(window);
      return await renderPdf(window, input);
    }
    return await renderImage(window, input);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error), ok: false };
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }
}

async function renderPdf(
  window: BrowserWindow,
  input: DesktopExportArtifactInput,
): Promise<DesktopExportArtifactResult> {
  const pageSize = input.deck ? DECK_PAGE_SIZE : await inferPageSize(window);
  const pdf = await window.webContents.printToPDF({
    margins: { bottom: 0, left: 0, right: 0, top: 0 },
    pageSize,
    preferCSSPageSize: true,
    printBackground: true,
  });
  const filePath = await writeTemp("pdf", Buffer.from(pdf));
  return { bytes: pdf.length, mime: "application/pdf", ok: true, path: filePath };
}

async function renderImage(
  window: BrowserWindow,
  input: DesktopExportArtifactInput,
): Promise<DesktopExportArtifactResult> {
  // As with deck capture, let the compositor paint without flashing a window
  // or taking focus. A hidden viewport can otherwise retain the blank shell.
  window.setOpacity(0);
  window.showInactive();
  await waitForPrintableContent(window, input.viewportOnly);

  // For a non-deck page, grow the window to the content height so capturePage
  // grabs the full scrollable page rather than just the first viewport.
  if (!input.deck && !input.viewportOnly) {
    const contentHeight = (await window.webContents.executeJavaScript(
      `Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)`,
      true,
    )) as number;
    if (Number.isFinite(contentHeight) && contentHeight > 0) {
      if (contentHeight > MAX_IMAGE_EXPORT_HEIGHT_PX) {
        throw new Error(
          `Image export height exceeds supported image export limit (${Math.ceil(contentHeight)}px > ${MAX_IMAGE_EXPORT_HEIGHT_PX}px).`,
        );
      }
      const [w] = window.getContentSize();
      window.setContentSize(w, Math.ceil(contentHeight));
      await waitForPrintableContent(window);
    }
  }
  const image = await captureFreshImage(window, input.imageFormat === "jpeg");
  // Only PNG and JPEG reach this point: the export contract and the sidecar
  // proto validator both reject any other image format (notably WebP) up front,
  // because Electron's nativeImage encoder supports only these two. Never
  // silently downgrade an unsupported format to PNG here.
  if (input.imageFormat === "jpeg") {
    const buf = image.toJPEG(92);
    return { bytes: buf.length, mime: "image/jpeg", ok: true, path: await writeTemp("jpg", buf) };
  }
  const buf = image.toPNG();
  return { bytes: buf.length, mime: "image/png", ok: true, path: await writeTemp("png", buf) };
}

async function captureFreshImage(
  window: BrowserWindow,
  jpeg: boolean,
): Promise<Electron.NativeImage> {
  const dbg = window.webContents.debugger;
  let attachedHere = false;
  try {
    if (!dbg.isAttached()) {
      dbg.attach("1.3");
      attachedHere = true;
    }
    await dbg.sendCommand("Page.enable");
    const [width, height] = window.getContentSize();
    const screenshot = (await dbg.sendCommand("Page.captureScreenshot", {
      clip: { height, scale: 1, width, x: 0, y: 0 },
      format: jpeg ? "jpeg" : "png",
      fromSurface: true,
      ...(jpeg ? { quality: 92 } : {}),
    })) as { data?: string };
    if (!screenshot.data) throw new Error("Chromium returned no image capture");
    return nativeImage.createFromBuffer(Buffer.from(screenshot.data, "base64"));
  } catch {
    // capturePage is the compatibility fallback for environments where the
    // debugger is unavailable or already owned by another consumer.
    return await window.webContents.capturePage();
  } finally {
    if (attachedHere) {
      try {
        dbg.detach();
      } catch {
        // The render window is throwaway; cleanup failures do not affect export.
      }
    }
  }
}

function buildDocument(input: DesktopExportArtifactInput): string {
  let doc = injectBaseHref(input.html, input.baseHref);
  doc = injectTitle(doc, input.title);
  if (input.deck && input.format === "pdf") doc = injectStyle(doc, DECK_PRINT_CSS);
  return doc;
}

function injectBaseHref(doc: string, baseHref: string | undefined): string {
  if (!baseHref) return doc;
  const tag = `<base href="${escapeAttr(baseHref)}">`;
  if (/<head[^>]*>/i.test(doc)) return doc.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  if (/<html[^>]*>/i.test(doc)) return doc.replace(/<html[^>]*>/i, (m) => `${m}<head>${tag}</head>`);
  return `<!doctype html><html><head>${tag}</head><body>${doc}</body></html>`;
}

function injectTitle(doc: string, title: string): string {
  const tag = `<title>${escapeText(title)}</title>`;
  // Function replacement: a string replacement would expand `$$`, `$&`, `$``,
  // and `$'` inside the (user-derived) title via String.prototype.replace's
  // GetSubstitution, corrupting titles that contain them (#6795).
  if (/<title[^>]*>.*?<\/title>/is.test(doc)) return doc.replace(/<title[^>]*>.*?<\/title>/is, () => tag);
  if (/<head[^>]*>/i.test(doc)) return doc.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  return doc;
}

function injectStyle(doc: string, css: string): string {
  const tag = `<style data-od-artifact-export>${css}</style>`;
  if (/<\/head>/i.test(doc)) return doc.replace(/<\/head>/i, `${tag}</head>`);
  if (/<head[^>]*>/i.test(doc)) return doc.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  return `${tag}${doc}`;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function writeTemp(extension: string, data: Buffer): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "od-export-"));
  const filePath = path.join(dir, `artifact.${extension}`);
  await writeFile(filePath, data);
  return filePath;
}
