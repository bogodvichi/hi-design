import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import type { CommunityTemplateContextRequest, CommunityTemplateContextResponse, CommunityTemplateRef } from '@open-design/contracts';
import { renderCommunityTemplate } from '../prompts/community-template.js';
import { normalizeHdwCommunityImageUrl } from '../http/hdw-community-cover.js';
import { hdwSessionHeaders } from '../http/hdw-session.js';

interface TemplateSnapshot extends CommunityTemplateContextRequest {
  name: string;
  title: string;
  notes: string;
  sources: { name: string; text: string }[];
  screenshot: string | null;
}

const digest = (data: string) => createHash('sha256').update(data).digest('hex');
const clean = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';

async function readPrefix(root: string, name: string, limit: number) {
  const file = await fs.open(path.join(root, name), 'r');
  try {
    const buffer = Buffer.alloc(limit);
    const { bytesRead } = await file.read(buffer, 0, limit, 0);
    return buffer.subarray(0, bytesRead);
  } finally { await file.close(); }
}

function sourceExcerpt(data: Buffer, limit: number) {
  const text = data.toString('utf8').replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, '')
    .replace(/data:[^\s"')]+/gi, '[asset]').trim();
  if (text.length <= limit) return text;
  // Large single-file templates often put all of their CSS before the first visible element.
  const body = text.search(/<(body|template)\b/i);
  if (body <= limit / 2) return text.slice(0, limit);
  const headLength = Math.min(body, Math.max(limit / 2, limit - (text.length - body) - 3));
  return text.slice(0, headLength) + '…\n' + text.slice(body, body + limit - headLength - 2);
}

async function galleryCover(value: unknown): Promise<Buffer | null> {
  if (typeof value !== 'string') return null;
  const match = /^\/api\/hdw\/api\/community\/cover\/([a-f0-9]{64})$/i.exec(normalizeHdwCommunityImageUrl(value, 'cover'));
  if (!match) return null;
  const { HDW_BASE } = await import('../http/hdw.js');
  // Never send credentials to an arbitrary URL supplied by a template.
  const response = await fetch(`${HDW_BASE}/community/cover/${match[1]}`, {
    headers: hdwSessionHeaders(), redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value: bytes } = await reader.read();
    if (done) break;
    size += bytes.length;
    if (size > 5_000_000) { await reader.cancel(); return null; }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

async function thumbnail(bytes: Buffer | null) {
  if (!bytes?.length) return null;
  const image = await sharp(bytes, { limitInputPixels: 32_000_000 })
    .resize(1280, 1280, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 86 }).toBuffer();
  return image.length <= 1024 * 1024 ? image.toString('base64') : null;
}

export async function prepareTemplateContext(input: {
  dataDir: string; request: CommunityTemplateContextRequest; entry: Record<string, unknown>;
  archive: { root: string; files: string[]; primary: string | null } | null;
}): Promise<CommunityTemplateContextResponse | null> {
  const { dataDir, request, entry, archive } = input;
  const name = String(entry.name);
  const title = clean(entry.title, 256) || name;
  const notes = clean(entry.designNotes, 8000) || clean(entry.description, 1500);
  const sources: TemplateSnapshot['sources'] = [];
  let screenshot = await galleryCover(entry.coverUrl).then(thumbnail).catch(() => null);
  if (archive) {
    const { root, files, primary } = archive;
    // Only enumerated regular files are eligible. No directory grant or executable skill.
    const visible = files.filter(file => !file.split('/').some(part => part.startsWith('.') || part === 'node_modules'));
    const picture = visible.find(file => /(^|\/)(cover|preview|screenshot)\.(png|webp|jpe?g)$/i.test(file))
      ?? (primary && visible.includes(primary) && /\.(png|webp|jpe?g)$/i.test(primary) ? primary : null);
    if (!screenshot && picture) screenshot = await readPrefix(root, picture, 5_000_000).then(thumbnail).catch(() => null);
    if (request.mode === 'reference') {
      const priority = (file: string) => file === primary ? 0 : /\.s?css$/i.test(file) ? 1 : 2;
      const candidates = visible.filter(file => /\.(html?|s?css|vue|svelte|jsx|tsx)$/i.test(file))
        .sort((a, b) => priority(a) - priority(b));
      for (const file of candidates.slice(0, 4)) {
        const data = await readPrefix(root, file, file === primary ? 256_000 : 64_000).catch(() => null);
        if (!data || data.includes(0)) continue;
        const text = sourceExcerpt(data, file === primary ? 8000 : 3500);
        if (text) sources.push({ name: file.slice(0, 256), text });
      }
    }
  }
  if (request.mode === 'reference' && !sources.length && !screenshot && !notes) return null;
  const snapshot: TemplateSnapshot = { mode: request.mode, version: request.version, name, title, notes, sources, screenshot };
  const content = JSON.stringify(snapshot);
  const snapshotId = digest(content);
  const directory = path.join(dataDir, 'community-context');
  await fs.mkdir(directory, { recursive: true });
  const tmp = path.join(directory, randomUUID());
  try {
    await fs.writeFile(tmp, content, { flag: 'wx', mode: 0o600 });
    await fs.rename(tmp, path.join(directory, snapshotId + '.json'));
  } finally { await fs.rm(tmp, { force: true }); }
  return {
    template: { name, version: snapshot.version, mode: snapshot.mode, snapshotId },
    title, hasScreenshot: Boolean(screenshot), hasDesignNotes: Boolean(clean(entry.designNotes, 8000)),
    sourceFiles: sources.map(file => file.name),
  };
}

async function readSnapshot(dataDir: string, template: CommunityTemplateRef): Promise<TemplateSnapshot | null> {
  const id = template.snapshotId;
  if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return null;
  const content = await fs.readFile(path.join(dataDir, 'community-context', id + '.json'), 'utf8').catch(() => null);
  if (!content || digest(content) !== id) return null;
  const snapshot = JSON.parse(content) as TemplateSnapshot;
  return snapshot.name === template.name && snapshot.version === template.version && snapshot.mode === template.mode
    ? snapshot : null;
}

export async function bindTemplateConversation(dataDir: string, template: CommunityTemplateRef, conversationId: string) {
  const snapshot = await readSnapshot(dataDir, template);
  if (!snapshot) return null;
  const { name, version, mode } = snapshot;
  return { name, version, mode, snapshotId: template.snapshotId, conversationId };
}

export async function loadTemplateTurn(input: {
  dataDir: string; uploadDir: string; template: CommunityTemplateRef; conversationId: string;
}) {
  const { template, conversationId, dataDir, uploadDir } = input;
  if (!conversationId || template.conversationId !== conversationId) return null;
  const snapshot = await readSnapshot(dataDir, template);
  if (!snapshot) return null;
  let imagePath: string | null = null;
  if (snapshot.screenshot) {
    imagePath = path.join(uploadDir, randomUUID() + '.jpg');
    await fs.writeFile(imagePath, Buffer.from(snapshot.screenshot, 'base64'), { flag: 'wx', mode: 0o600 });
  }
  return renderCommunityTemplate(snapshot, imagePath);
}
