import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';

import JSZip from 'jszip';
import { x as extractTar } from 'tar';

export type CommunityArchiveFormat = 'zip' | 'tar';

const RENAME_RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY']);
const RENAME_ATTEMPTS = 5;
const RM_OPTIONS = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const;

function safeArchiveRelativePath(rawPath: string): string {
  if (!rawPath || rawPath.includes('\0')) {
    throw new Error('archive contains an invalid path');
  }
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (
    normalized.startsWith('/')
    || /^[A-Za-z]:\//.test(normalized)
    || normalized.split('/').some((segment) => segment === '..')
  ) {
    throw new Error(`archive contains an unsafe path: ${rawPath}`);
  }
  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) {
    throw new Error('archive contains an invalid path');
  }
  return segments.join('/');
}

export function detectCommunityArchiveFormat(buffer: Buffer): CommunityArchiveFormat {
  const isZip = buffer.length >= 4
    && buffer[0] === 0x50
    && buffer[1] === 0x4b
    && (
      (buffer[2] === 0x03 && buffer[3] === 0x04)
      || (buffer[2] === 0x05 && buffer[3] === 0x06)
      || (buffer[2] === 0x07 && buffer[3] === 0x08)
    );
  if (isZip) return 'zip';

  const isGzip = buffer.length >= 2
    && buffer[0] === 0x1f
    && buffer[1] === 0x8b;
  const isTar = buffer.length >= 262
    && buffer.subarray(257, 262).toString('ascii') === 'ustar';
  if (isGzip || isTar) return 'tar';

  throw new Error('unsupported community archive format');
}

async function extractZip(buffer: Buffer, destination: string): Promise<void> {
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.values(zip.files);
  if (entries.length === 0) throw new Error('ZIP archive contains no files');

  for (const entry of entries) {
    const relativePath = safeArchiveRelativePath(entry.name);
    const unixMode = typeof entry.unixPermissions === 'number' ? entry.unixPermissions : 0;
    if ((unixMode & 0o170000) === 0o120000) {
      throw new Error(`ZIP archive contains a symbolic link: ${entry.name}`);
    }

    const outputPath = path.join(destination, ...relativePath.split('/'));
    if (entry.dir) {
      await fs.mkdir(outputPath, { recursive: true });
      continue;
    }

    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, await entry.async('nodebuffer'));
  }
}

async function extractTarArchive(buffer: Buffer, destination: string): Promise<void> {
  const archivePath = path.join(destination, '.community-archive.tmp');
  await fs.writeFile(archivePath, buffer);
  let unsafeEntry: string | null = null;

  try {
    await pipeline(
      createReadStream(archivePath),
      extractTar({
        cwd: destination,
        strict: true,
        filter: (entryPath, entry) => {
          try {
            safeArchiveRelativePath(entryPath);
          } catch {
            unsafeEntry = entryPath;
            return false;
          }
          const type = (entry as { type?: string }).type;
          if (type === 'SymbolicLink' || type === 'Link') {
            unsafeEntry = entryPath;
            return false;
          }
          return true;
        },
      }) as NodeJS.WritableStream,
    );
    if (unsafeEntry) {
      throw new Error(`tar archive contains an unsafe entry: ${unsafeEntry}`);
    }
  } finally {
    await fs.rm(archivePath, { force: true }).catch(() => {});
  }
}

/**
 * Windows keeps transient handles on freshly written trees (Defender, the
 * indexer, previewers), so a directory rename can fail with EPERM/EBUSY even
 * though nothing is wrong with the tree itself.
 */
async function renameDirectory(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= RENAME_ATTEMPTS || !code || !RENAME_RETRY_CODES.has(code)) throw error;
      await delay(25 * 2 ** (attempt - 1));
    }
  }
}

/**
 * Publish a fully extracted staging directory as `destination`.
 *
 * The previous extraction is moved aside first and only deleted once the new
 * tree is in place, so a failure never leaves `destination` missing or half
 * written.
 */
async function swapDirectoryIntoPlace(staging: string, destination: string): Promise<void> {
  const retired = `${destination}.trash-${randomUUID()}`;
  let movedAside = false;
  try {
    await renameDirectory(destination, retired);
    movedAside = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  try {
    await renameDirectory(staging, destination);
  } catch (error) {
    if (movedAside) await renameDirectory(retired, destination).catch(() => {});
    throw error;
  }

  if (movedAside) await fs.rm(retired, RM_OPTIONS).catch(() => {});
}

export async function extractCommunityArchive(
  buffer: Buffer,
  destination: string,
): Promise<CommunityArchiveFormat> {
  const format = detectCommunityArchiveFormat(buffer);

  // Extract into a private sibling so concurrent callers and readers never see
  // a partially written destination.
  const parent = path.dirname(destination);
  const staging = path.join(parent, `${path.basename(destination)}.staging-${randomUUID()}`);
  await fs.mkdir(staging, { recursive: true });

  try {
    if (format === 'zip') {
      await extractZip(buffer, staging);
    } else {
      await extractTarArchive(buffer, staging);
    }
  } catch (error) {
    await fs.rm(staging, RM_OPTIONS).catch(() => {});
    throw error;
  }

  try {
    await swapDirectoryIntoPlace(staging, destination);
  } catch (error) {
    await fs.rm(staging, RM_OPTIONS).catch(() => {});
    throw error;
  }
  return format;
}
