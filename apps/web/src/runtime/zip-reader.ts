// Minimal ZIP reader for the browser. Parses the central directory to
// enumerate entries, then reads local file data. Supports stored
// (method 0) and deflated (method 8) entries via
// DecompressionStream('deflate-raw'), which is available in all modern
// browsers (Chrome 80+, Firefox 113+, Safari 16.4+).

import { findSingleSkillEntry, SKILL_UPLOAD_MAX_BYTES } from '@open-design/contracts';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;

export async function readZipEntries(
  blob: Blob,
): Promise<Map<string, Uint8Array>> {
  const buffer = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(buffer.buffer);

  const eocdOffset = findEocd(buffer, view);
  if (eocdOffset < 0) throw new Error('Invalid ZIP: end-of-central-directory not found');

  const cdEntryCount = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const entries = new Map<string, Uint8Array>();
  let offset = cdOffset;

  for (let i = 0; i < cdEntryCount; i++) {
    if (view.getUint32(offset, true) !== CENTRAL_DIR_SIGNATURE) break;

    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);

    const nameBytes = buffer.subarray(offset + 46, offset + 46 + nameLength);
    const name = new TextDecoder().decode(nameBytes);

    // Skip directory entries (names ending with /).
    if (name.endsWith('/')) {
      offset += 46 + nameLength + extraLength + commentLength;
      continue;
    }

    // Read the local file header to find the actual data offset.
    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    const dataOffset = localHeaderOffset + 30 + localNameLength + localExtraLength;
    const compressedData = buffer.subarray(dataOffset, dataOffset + compressedSize);

    let data: Uint8Array;
    if (method === 0) {
      data = compressedData;
    } else if (method === 8) {
      data = await inflateRaw(compressedData);
    } else {
      offset += 46 + nameLength + extraLength + commentLength;
      continue;
    }

    entries.set(name, data);
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

function findEocd(buffer: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, buffer.length - 22 - 65535);
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === EOCD_SIGNATURE) return i;
  }
  return -1;
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  const DsCtor = (globalThis as { DecompressionStream?: typeof DecompressionStream })
    .DecompressionStream;
  if (!DsCtor) throw new Error('DecompressionStream is not available');

  const ds = new DsCtor('deflate-raw');
  const writer = ds.writable.getWriter();
  // Copy into a fresh ArrayBuffer-backed view so the type matches
  // BufferSource (which excludes SharedArrayBuffer-backed views).
  writer.write(new Uint8Array(compressed));
  writer.close();

  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLength = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLength += value.length;
  }

  const result = new Uint8Array(totalLength);
  let p = 0;
  for (const chunk of chunks) {
    result.set(chunk, p);
    p += chunk.length;
  }
  return result;
}

/** Find and return a Skill Markdown entry inside a ZIP blob. */
export async function findSkillMdInZip(blob: Blob): Promise<string | null> {
  // Read only ZIP metadata and Markdown candidates; large reference assets stay in the Blob.
  const tail = new Uint8Array(await blob.slice(Math.max(0, blob.size - 65557)).arrayBuffer());
  const tailView = new DataView(tail.buffer);
  const eocd = findEocd(tail, tailView);
  if (eocd < 0) throw new Error('Invalid ZIP: end-of-central-directory not found');
  const count = tailView.getUint16(eocd + 10, true);
  const size = tailView.getUint32(eocd + 12, true);
  const start = tailView.getUint32(eocd + 16, true);
  const directory = new Uint8Array(await blob.slice(start, start + size).arrayBuffer());
  const view = new DataView(directory.buffer);
  let offset = 0;
  let totalBytes = 0;
  const entries: { name: string; method: number; flags: number; compressedSize: number; localOffset: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== CENTRAL_DIR_SIGNATURE) throw new Error('Invalid ZIP central directory');
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(directory.subarray(offset + 46, offset + 46 + nameLength));
    if (!name.endsWith('/')) totalBytes += view.getUint32(offset + 24, true);
    if (totalBytes > SKILL_UPLOAD_MAX_BYTES) throw new Error('SKILL_UPLOAD_TOO_LARGE');
    entries.push({ name, method, flags: view.getUint16(offset + 8, true), compressedSize, localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  const texts = new Map<number, string>();
  async function readMarkdown(index: number): Promise<string> {
    const cached = texts.get(index);
    if (cached !== undefined) return cached;
    const entry = entries[index]!;
    if (entry.flags & 1) throw new Error('encrypted zip entries are not supported');
    if (entry.method !== 0 && entry.method !== 8) throw new Error('unsupported zip compression method');
    const header = new DataView(await blob.slice(entry.localOffset, entry.localOffset + 30).arrayBuffer());
    const dataStart = entry.localOffset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    const data = new Uint8Array(await blob.slice(dataStart, dataStart + entry.compressedSize).arrayBuffer());
    const text = new TextDecoder().decode(entry.method === 0 ? data : await inflateRaw(data));
    texts.set(index, text);
    return text;
  }
  const selection = await findSingleSkillEntry(entries.map(entry => entry.name), readMarkdown);
  if (!selection.ok) {
    if (selection.error === 'SKILL_MD_NOT_FOUND') return null;
    throw new Error(selection.error);
  }
  return readMarkdown(selection.index);
}

/** Derive the skill folder name from a ZIP entry path like "my-skill/SKILL.md". */
export function deriveSkillNameFromZipPath(path: string): string {
  const parts = path.split('/');
  // If the path has at least two segments, the first is the folder name.
  if (parts.length >= 2) return parts[0] ?? '';
  // Otherwise, strip the extension from the filename.
  return parts[0]?.replace(/\.md$/i, '') ?? '';
}
