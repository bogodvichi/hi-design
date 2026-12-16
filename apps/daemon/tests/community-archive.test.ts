import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import JSZip from 'jszip';
import { c as createTar } from 'tar';

import {
  detectCommunityArchiveFormat,
  extractCommunityArchive,
} from '../src/community-archive.js';

const tempRoots: string[] = [];

async function makeTempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe('community archive extraction', () => {
  it('detects and extracts ZIP archives published by publish-community', async () => {
    const root = await makeTempRoot('od-community-zip-');
    const destination = path.join(root, 'extract');

    const zip = new JSZip();
    zip.file('index.html', '<!doctype html><h1>ZIP preview</h1>');
    zip.file('assets/app.js', 'console.log("zip");');
    const archive = await zip.generateAsync({ type: 'nodebuffer' });

    expect(detectCommunityArchiveFormat(archive)).toBe('zip');
    await expect(extractCommunityArchive(archive, destination)).resolves.toBe('zip');
    await expect(readFile(path.join(destination, 'index.html'), 'utf8'))
      .resolves.toContain('ZIP preview');
    await expect(readFile(path.join(destination, 'assets/app.js'), 'utf8'))
      .resolves.toContain('console.log');
  });

  it('detects and extracts tar.gz archives from legacy / CLI publishing', async () => {
    const root = await makeTempRoot('od-community-tar-');
    const source = path.join(root, 'source');
    const destination = path.join(root, 'extract');
    const archivePath = path.join(root, 'community.tgz');

    await mkdir(source, { recursive: true });
    await writeFile(path.join(source, 'index.html'), '<!doctype html><h1>TAR preview</h1>');
    await createTar({ cwd: source, gzip: true, file: archivePath }, ['index.html']);
    const archive = await readFile(archivePath);

    expect(detectCommunityArchiveFormat(archive)).toBe('tar');
    await expect(extractCommunityArchive(archive, destination)).resolves.toBe('tar');
    await expect(readFile(path.join(destination, 'index.html'), 'utf8'))
      .resolves.toContain('TAR preview');
  });

  it('keeps the previous extraction when the archive is invalid', async () => {
    const root = await makeTempRoot('od-community-invalid-');
    const destination = path.join(root, 'extract');

    await mkdir(destination, { recursive: true });
    await writeFile(path.join(destination, 'index.html'), '<!doctype html><h1>previous</h1>');

    await expect(
      extractCommunityArchive(Buffer.from('not-an-archive'), destination),
    ).rejects.toThrow('unsupported community archive format');

    await expect(readFile(path.join(destination, 'index.html'), 'utf8'))
      .resolves.toContain('previous');
    await expect(readdir(root)).resolves.toEqual(['extract']);
  });

  it('keeps the previous extraction when extraction fails midway', async () => {
    const root = await makeTempRoot('od-community-unsafe-entry-');
    const destination = path.join(root, 'extract');

    await mkdir(destination, { recursive: true });
    await writeFile(path.join(destination, 'index.html'), '<!doctype html><h1>previous</h1>');

    const zip = new JSZip();
    zip.file('partial.txt', 'written before the unsafe entry');
    zip.file('../escape.txt', 'must never be written');
    const archive = await zip.generateAsync({ type: 'nodebuffer' });

    await expect(extractCommunityArchive(archive, destination))
      .rejects.toThrow('archive contains an unsafe path');

    await expect(readFile(path.join(destination, 'index.html'), 'utf8'))
      .resolves.toContain('previous');
    await expect(readdir(root)).resolves.toEqual(['extract']);
  });

  it('replaces the previous extraction wholesale and leaves no staging state', async () => {
    const root = await makeTempRoot('od-community-replace-');
    const destination = path.join(root, 'extract');

    await mkdir(path.join(destination, 'stale'), { recursive: true });
    await writeFile(path.join(destination, 'stale', 'old.html'), '<!doctype html><h1>old</h1>');

    const zip = new JSZip();
    zip.file('index.html', '<!doctype html><h1>fresh</h1>');
    zip.file('assets/app.js', 'console.log("fresh");');
    const archive = await zip.generateAsync({ type: 'nodebuffer' });

    await expect(extractCommunityArchive(archive, destination)).resolves.toBe('zip');

    await expect(readFile(path.join(destination, 'index.html'), 'utf8'))
      .resolves.toContain('fresh');
    await expect(readFile(path.join(destination, 'stale', 'old.html')))
      .rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readdir(root)).resolves.toEqual(['extract']);
  });
});
