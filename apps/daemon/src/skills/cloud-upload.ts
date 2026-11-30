// Skill cloud-upload helper: writes uploaded files (or extracted zip
// contents) to a temp directory so the HDW resource adapter can scan and
// publish them to the cloud WITHOUT touching the local .od/skills root.
//
// The browser sends files as multipart form data. For a .zip archive the
// daemon receives the raw blob, extracts it here, and locates the
// directory that contains SKILL.md. For a folder upload the browser
// sends individual files with their relative paths; the daemon writes
// them verbatim. For a single SKILL.md the browser sends one file.

import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw } from 'node:zlib';
import path from 'node:path';
import { findSingleSkillEntry, SKILL_UPLOAD_MAX_BYTES, SKILL_UPLOAD_MAX_MB } from '@open-design/contracts';
import { parseFrontmatter } from '../design-systems/frontmatter.js';
import { validateProjectPath } from '../projects.js';

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

const sizeLimitMessage = `Skill upload exceeds ${SKILL_UPLOAD_MAX_MB} MB.`;

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
  isDirectory: boolean;
}

export interface PreparedSkillDir {
  /** Absolute path to the directory the HDW adapter should scan. */
  dir: string;
  /** Slug derived from the skill name or folder name. */
  slug: string;
  /** Display title (from SKILL.md frontmatter or fallback). */
  title: string;
  /** Description from SKILL.md frontmatter; omitted when absent or empty. */
  description?: string;
  /** Temp root that should be cleaned up after publish. */
  tempRoot: string;
}

/**
 * Extract a .zip upload to a temp directory and return the subdirectory
 * that contains SKILL.md. If SKILL.md lives at the archive root the
 * temp directory itself is returned.
 */
export async function prepareSkillFromZip(
  input: Buffer | string,
  tempRoot: string,
): Promise<PreparedSkillDir> {
  const zip = await openZipSource(input);
  try {
    if (zip.size > SKILL_UPLOAD_MAX_BYTES) throw new Error(sizeLimitMessage);
    const entries = (await readCentralDirectory(zip)).filter(entry => !entry.isDirectory);
    let declaredBytes = 0;
    for (const entry of entries) {
      entry.name = sanitizeZipPath(entry.name);
      declaredBytes += entry.uncompressedSize;
      if (declaredBytes > SKILL_UPLOAD_MAX_BYTES) throw new Error(sizeLimitMessage);
    }
    const selection = await findSingleSkillEntry(entries.map(entry => entry.name), async index => {
      const entry = entries[index]!;
      const header = await zip.read(entry.localOffset, 30);
      if (header.readUInt32LE(0) !== LOCAL_SIG) throw new Error(`invalid zip local header: ${entry.name}`);
      const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      const chunks: Buffer[] = [];
      let size = 0;
      const source = zip.stream(start, entry.compressedSize);
      const collect = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          size += chunk.length;
          if (size > SKILL_UPLOAD_MAX_BYTES) return callback(new Error(sizeLimitMessage));
          chunks.push(chunk);
          callback();
        },
      });
      await pipeline(entry.method === 8 ? [source, createInflateRaw(), collect] : [source, collect]);
      if (size !== entry.uncompressedSize) throw new Error(`invalid zip entry size: ${entry.name}`);
      return Buffer.concat(chunks).toString('utf8');
    });
    if (!selection.ok) throw new Error(selection.error);
    const skillEntry = entries[selection.index]!;

    // Determine the common prefix (the folder containing SKILL.md).
    const skillDir = path.dirname(skillEntry.name);
    const prefix = skillDir === '.' ? '' : skillDir + '/';

    // Strip the common prefix so files land directly under the temp dir.
    const writeDir = skillDir === '.' ? tempRoot : path.join(tempRoot, path.basename(skillDir));
    await mkdir(writeDir, { recursive: true });

    let totalBytes = 0;
    for (const entry of entries) {
      if (!entry.name.startsWith(prefix)) continue;
      const relPath = entry === skillEntry ? 'SKILL.md' : entry.name.slice(prefix.length);
      if (!relPath) continue;
      const validated = validateProjectPath(relPath);
      const target = safeJoin(writeDir, validated);
      await mkdir(path.dirname(target), { recursive: true });
      const header = await zip.read(entry.localOffset, 30);
      if (header.readUInt32LE(0) !== LOCAL_SIG) throw new Error(`invalid zip local header: ${entry.name}`);
      const start = entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
      let entryBytes = 0;
      const budget = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          entryBytes += chunk.length;
          totalBytes += chunk.length;
          callback(totalBytes > SKILL_UPLOAD_MAX_BYTES ? new Error(sizeLimitMessage) : null, chunk);
        },
      });
      const source = zip.stream(start, entry.compressedSize);
      const output = createWriteStream(target);
      await pipeline(entry.method === 8 ? [source, createInflateRaw(), budget, output] : [source, budget, output]);
      if (entryBytes !== entry.uncompressedSize) throw new Error(`invalid zip entry size: ${entry.name}`);
    }

    const metadata = parseSkillMetadata(await readFile(path.join(writeDir, 'SKILL.md'), 'utf8'), skillDir);
    return {
      dir: writeDir,
      slug: metadata.slug,
      title: metadata.title,
      ...(metadata.description ? { description: metadata.description } : {}),
      tempRoot,
    };
  } finally {
    await zip.close();
  }
}

/**
 * Write individual files (from a folder pick or single SKILL.md) to a
 * temp directory.
 */
export async function prepareSkillFromFiles(
  files: ({ path: string; body: Buffer } | { path: string; sourcePath: string })[],
  tempRoot: string,
): Promise<PreparedSkillDir> {
  if (files.length === 0) throw new Error('no files provided');

  const selection = await findSingleSkillEntry(files.map(file => file.path), async index => {
    const file = files[index]!;
    return 'body' in file ? file.body.toString('utf8') : readFile(file.sourcePath, 'utf8');
  });
  if (!selection.ok) throw new Error(selection.error);
  const skillEntry = files[selection.index]!;

  // Determine the common prefix (the folder containing SKILL.md).
  const skillDir = path.posix.dirname(skillEntry.path.replace(/\\/g, '/'));
  const prefix = skillDir === '.' ? '' : skillDir + '/';

  const writeDir = skillDir === '.' ? tempRoot : path.join(tempRoot, path.basename(skillDir));
  await mkdir(writeDir, { recursive: true });

  let totalBytes = 0;
  for (const file of files) {
    const filePath = file.path.replace(/\\/g, '/');
    if (!filePath.startsWith(prefix)) continue;
    const relPath = file === skillEntry ? 'SKILL.md' : filePath.slice(prefix.length);
    if (!relPath) continue;
    const validated = validateProjectPath(relPath);
    const target = safeJoin(writeDir, validated);
    await mkdir(path.dirname(target), { recursive: true });
    totalBytes += 'body' in file ? file.body.length : (await stat(file.sourcePath)).size;
    if (totalBytes > SKILL_UPLOAD_MAX_BYTES) {
      throw new Error(sizeLimitMessage);
    }
    if ('body' in file) await writeFile(target, file.body);
    else await copyFile(file.sourcePath, target);
  }

  const metadata = parseSkillMetadata(await readFile(path.join(writeDir, 'SKILL.md'), 'utf8'), skillDir);
  return {
    dir: writeDir,
    slug: metadata.slug,
    title: metadata.title,
    ...(metadata.description ? { description: metadata.description } : {}),
    tempRoot,
  };
}

/** Clean up the temp directory after publish (best-effort). */
export async function cleanupSkillTempDir(tempRoot: string): Promise<void> {
  await rm(tempRoot, { recursive: true, force: true });
}

// --- internals ---

function parseSkillMetadata(
  content: string,
  fallbackFolder: string,
): { slug: string; title: string; description?: string } {
  let name = '';
  let description: string | undefined;
  try {
    const { data } = parseFrontmatter(content);
    if (typeof data.name === 'string') {
      name = data.name.trim();
    }
    if (typeof data.description === 'string') {
      const parsedDescription = data.description.trim();
      if (parsedDescription) description = parsedDescription;
    }
  } catch {
    // A malformed frontmatter block should not block publishing; keep the
    // folder-derived title and omit the optional description.
  }
  const title = name || fallbackFolder || 'skill';
  const slug = slugify(title);
  return { slug, title, ...(description ? { description } : {}) };
}

function slugify(name: string): string {
  const lowered = name.trim().toLowerCase();
  const cleaned = lowered
    .replace(/[^a-z0-9\-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
  return cleaned.slice(0, 64) || 'skill';
}

interface ZipSource {
  size: number;
  read(offset: number, length: number): Promise<Buffer>;
  stream(offset: number, length: number): Readable;
  close(): Promise<void>;
}

async function openZipSource(input: Buffer | string): Promise<ZipSource> {
  const handle = typeof input === 'string' ? await open(input, 'r') : null;
  const size = handle ? (await handle.stat()).size : (input as Buffer).length;
  function checkRange(offset: number, length: number) {
    if (offset < 0 || length < 0 || offset + length > size) throw new Error('zip entry exceeds archive');
  }
  return {
    size,
    async read(offset, length) {
      checkRange(offset, length);
      if (!handle) return (input as Buffer).subarray(offset, offset + length);
      const buffer = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const result = await handle.read(buffer, read, length - read, offset + read);
        if (!result.bytesRead) throw new Error('zip entry exceeds archive');
        read += result.bytesRead;
      }
      return buffer;
    },
    stream(offset, length) {
      checkRange(offset, length);
      if (!length) return Readable.from([]);
      return typeof input === 'string'
        ? createReadStream(input, { start: offset, end: offset + length - 1 })
        : Readable.from([input.subarray(offset, offset + length)]);
    },
    async close() { await handle?.close(); },
  };
}

async function readCentralDirectory(source: ZipSource): Promise<ZipEntry[]> {
  const tail = await source.read(Math.max(0, source.size - 0xffff - 22), Math.min(source.size, 0xffff + 22));
  const eocdOffset = findEocd(tail);
  const entryCount = tail.readUInt16LE(eocdOffset + 10);
  const centralSize = tail.readUInt32LE(eocdOffset + 12);
  const centralOffset = tail.readUInt32LE(eocdOffset + 16);
  const zip = await source.read(centralOffset, centralSize);

  const entries: ZipEntry[] = [];
  let offset = 0;
  for (let i = 0; i < entryCount; i++) {
    if (zip.readUInt32LE(offset) !== CENTRAL_SIG) {
      throw new Error('invalid zip central directory entry');
    }
    const flags = zip.readUInt16LE(offset + 8);
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const uncompressedSize = zip.readUInt32LE(offset + 24);
    const nameLen = zip.readUInt16LE(offset + 28);
    const extraLen = zip.readUInt16LE(offset + 30);
    const commentLen = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.subarray(offset + 46, offset + 46 + nameLen).toString('utf8');
    if ((flags & 1) !== 0) throw new Error('encrypted zip entries are not supported');
    if (method !== 0 && method !== 8) {
      throw new Error(`unsupported zip compression method: ${method}`);
    }
    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      localOffset,
      isDirectory: name.endsWith('/'),
    });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function findEocd(zip: Buffer): number {
  const min = Math.max(0, zip.length - 0xffff - 22);
  for (let i = zip.length - 22; i >= min; i--) {
    if (zip.readUInt32LE(i) === EOCD_SIG) return i;
  }
  throw new Error('invalid zip: missing central directory');
}

function sanitizeZipPath(name: string): string {
  if (name.includes('\0')) throw new Error('invalid zip file name');
  const normalized = name.replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(normalized) || normalized.startsWith('/')) {
    throw new Error('absolute zip paths are not allowed');
  }
  return validateProjectPath(normalized);
}

function safeJoin(root: string, relPath: string): string {
  const target = path.resolve(root, relPath);
  if (!target.startsWith(root + path.sep) && target !== root) {
    throw new Error('path escapes temp dir');
  }
  return target;
}
