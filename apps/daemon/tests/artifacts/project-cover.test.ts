import { mkdtemp, writeFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DesktopExportArtifactInput } from '@open-design/sidecar-proto';
import {
  PROJECT_COVER_HEIGHT,
  PROJECT_COVER_WIDTH,
  normalizeProjectCover,
  renderProjectCover,
  selectProjectCoverEntry,
} from '../../src/artifacts/project-cover.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function usableCoverBuffer(): Promise<Buffer> {
  const pixels = Buffer.alloc(8 * 8 * 3);
  for (let offset = 0; offset < pixels.length; offset += 3) {
    const pixel = offset / 3;
    const x = pixel % 8;
    const y = Math.floor(pixel / 8);
    pixels[offset] = 24 + y * 24;
    pixels[offset + 1] = 64 + x * 24;
    pixels[offset + 2] = (x + y) % 2 === 0 ? 48 : 208;
  }
  return sharp(pixels, { raw: { width: 8, height: 8, channels: 3 } }).png().toBuffer();
}

async function blankCoverBuffer(): Promise<Buffer> {
  const pixels = Buffer.alloc(16 * 24 * 3, 240);
  return sharp(pixels, { raw: { width: 16, height: 24, channels: 3 } }).png().toBuffer();
}

async function renderer(check: (input: DesktopExportArtifactInput) => void | Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), 'od-cover-test-'));
  roots.push(root);
  const output = path.join(root, 'cover.png');
  return { output, render: vi.fn(async (input: DesktopExportArtifactInput) => {
    await check(input);
    await writeFile(output, await usableCoverBuffer());
    return { ok: true, path: output };
  }) };
}

describe('project community covers', () => {
  it('keeps the selected entry and discovers non-HTML entries without selecting generated manifests', () => {
    const files = ['SKILL.md', 'open-design.json', 'trip.pdf', 'notes.txt'].map((name) => ({ name }));
    expect(selectProjectCoverEntry(files)).toBe('trip.pdf');
    expect(selectProjectCoverEntry(files, 'notes.txt')).toBe('notes.txt');
    expect(selectProjectCoverEntry(files, 'missing.html')).toBe('trip.pdf');
    expect(selectProjectCoverEntry([{ name: 'SKILL.md' }])).toBeNull();
  });

  it('keeps a large HTML document and its asset base while limiting the cover to a viewport', async () => {
    const source = '<html><head></head><body>' + 'x'.repeat(7_000_000) + '</body></html>';
    const capture = await renderer((input) => {
      expect(input.html).toContain('x'.repeat(7_000_000));
      expect(input.viewportOnly).toBe(true);
      expect(input.baseHref).toBe('http://127.0.0.1:1234/raw/');
    });
    const cover = await normalizeProjectCover(await usableCoverBuffer());
    expect(await renderProjectCover({ file: { name: 'index.html', buffer: Buffer.from(source) }, title: 'Demo', baseHref: 'http://127.0.0.1:1234/raw/', exporter: capture.render })).toEqual(cover);
    await expect(access(capture.output)).rejects.toThrow();
  });

  it.each(['pdf', 'png', 'svg', 'mp4', 'mp3'])('serves %s bytes to the renderer without decoding them as HTML or exposing project paths', async (extension) => {
    const pdf = await PDFDocument.create();
    pdf.addPage([1200, 675]);
    const data = extension === 'pdf' ? Buffer.from(await pdf.save()) : Buffer.from([0, 255, 200, 1]);
    let sourceUrl = '';
    const capture = await renderer(async (input) => {
      sourceUrl = (input.sourceUrl ?? input.html.match(/(?:src)="(http:[^"]+)"/)![1]!).replace(/#.*$/, '');
      expect(input.html).not.toContain('file://');
      expect(input.baseHref).toBeUndefined();
      expect(Buffer.from(await (await fetch(sourceUrl)).arrayBuffer())).toEqual(data);
      expect((await fetch(sourceUrl, { headers: { Range: 'bytes=1-2' } })).status).toBe(206);
      expect((await fetch(new URL('/other-file', sourceUrl))).status).toBe(404);
      if (extension === 'pdf') expect(input.sourceUrl).toContain('#page=1&toolbar=0');
    });
    await renderProjectCover({ file: { name: `file.${extension}`, buffer: data }, title: 'Media', exporter: capture.render });
    await expect(fetch(sourceUrl)).rejects.toThrow();
  });

  it.each([
    ['docx', 'word/document.xml', '<w:document><w:p><w:r><w:t>Document content</w:t></w:r></w:p></w:document>', 'Document content'],
    ['pptx', 'ppt/slides/slide1.xml', '<p:sld><a:t>First slide</a:t></p:sld>', 'First slide'],
    ['xlsx', 'xl/worksheets/sheet1.xml', '<worksheet><row><c><v>42</v></c></row></worksheet>', '42'],
  ])('uses the existing %s content preview', async (extension, entry, xml, text) => {
    const zip = new JSZip();
    zip.file(entry, xml);
    const capture = await renderer((input) => { expect(input.html).toContain(text); });
    await renderProjectCover({ file: { name: `file.${extension}`, buffer: await zip.generateAsync({ type: 'nodebuffer' }) }, title: 'Office', exporter: capture.render });
  });

  it.each(['md', 'txt', 'ts', 'zip', 'sketch.json'])('generates a cover for %s with escaped content and file metadata', async (extension) => {
    const capture = await renderer((input) => {
      expect(input.html).toContain('Project &lt;title&gt;');
      expect(input.html).toContain(`file.${extension}`);
      if (['md', 'txt', 'ts'].includes(extension)) expect(input.html).toContain('&lt;script&gt;');
    });
    await renderProjectCover({ file: { name: `file.${extension}`, buffer: Buffer.from('<script>') }, title: 'Project <title>', exporter: capture.render });
  });

  it('discards an HTML cover instead of falling back to a file cover', async () => {
    const capture = await renderer(() => {});
    capture.render.mockImplementationOnce(async () => ({ ok: false, path: '' }));
    const result = await renderProjectCover({
      file: { name: 'index.html', buffer: Buffer.from('<h1>Broken</h1>') },
      title: 'Fallback',
      exporter: capture.render,
    });
    expect(result).toBeNull();
    expect(capture.render).toHaveBeenCalledTimes(1);
    expect(capture.render.mock.calls[0]![0].html).not.toContain('file-icon');
  });

  it('retries a blank capture before accepting a usable image', async () => {
    const source = '<html><body><h1>Ready</h1></body></html>';
    const blank = await blankCoverBuffer();
    const capture = await renderer(() => {});
    capture.render.mockImplementationOnce(async (input) => {
      expect(input.html).toContain('Ready');
      await writeFile(capture.output, blank);
      return { ok: true, path: capture.output };
    });
    capture.render.mockImplementationOnce(async () => {
      await writeFile(capture.output, blank);
      return { ok: true, path: capture.output };
    });
    const cover = await renderProjectCover({
      file: { name: 'index.html', buffer: Buffer.from(source) },
      title: 'Retry',
      exporter: capture.render,
    });
    expect(capture.render).toHaveBeenCalledTimes(3);
    expect(cover).not.toBeNull();
    expect(await sharp(cover!).metadata()).toMatchObject({
      width: PROJECT_COVER_WIDTH,
      height: PROJECT_COVER_HEIGHT,
    });
    await expect(access(capture.output)).rejects.toThrow();
  });

  it('discards a cover after every capture attempt stays blank or monochrome', async () => {
    const blank = await blankCoverBuffer();
    const capture = await renderer(() => {});
    capture.render.mockImplementation(async () => {
      const output = capture.output;
      await writeFile(output, blank);
      return { ok: true, path: output };
    });
    const result = await renderProjectCover({
      file: { name: 'index.html', buffer: Buffer.from('<h1>Loading</h1>') },
      title: 'Loading',
      exporter: capture.render,
    });
    expect(result).toBeNull();
    expect(capture.render).toHaveBeenCalledTimes(4);
    await expect(access(capture.output)).rejects.toThrow();
  });
});
