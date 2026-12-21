import { realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LinkedFileChange } from '@open-design/contracts';
import type { SqliteDb } from '../db.js';
import { isBlocked, isBlockedWriteGrantDir, isInsideDirectory } from '../linked-dirs.js';

export type ConversationOutputTarget = { root: string; file?: string };

function explicitlyRequestedLocations(prompt: string): Map<string, boolean> {
  const paths = /`([^`\r\n]+)`|"([^"\r\n]+)"|“([^”\r\n]+)”|'([^'\r\n]+)'|(?:file:\/\/|~\/|\.{1,2}[\\/]|\/(?!\/)|[A-Z]:[\\/])[^\s"'“”`<>，。；、！？,;!]+/gi;
  const outputBefore = /(?:输出目录|生成目录|产出物目录|保存(?:位置|路径|目录)|(?:生成|输出|保存|写入|放置|导出|写|放)(?:[到至在入]|[^。！？\n]{0,36}?[到至在])|\b(?:output|destination|target)\s+(?:folder|directory|path)|\b(?:generate|create|save|write|export|output)\b[^.!?\n]{0,70}\b(?:to|into|in|under))\s*[：:]?\s*$/iu;
  const outputAfter = /^(?:目录|文件夹)?\s*(?:下|里|中|内)?\s*(?:生成|输出|保存|写入|导出)/u;
  const negative = /(?:不要|别(?:把|将|在|写)|不[要应许]|禁止|\b(?:do not|don't|never)\b)/iu;
  const results = new Map<string, boolean>();
  for (const match of prompt.matchAll(paths)) {
    const preceding = prompt.slice(Math.max(0, match.index - 100), match.index);
    const boundary = preceding.split(/[。！？;；\n]/).at(-1) ?? '';
    if (negative.test(boundary)) continue;
    const following = prompt.slice(match.index + match[0].length, match.index + match[0].length + 20);
    if (!outputBefore.test(boundary) && !(/在\s*$/u.test(boundary) && outputAfter.test(following))) continue;
    const location = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[0]).trim();
    const directory = /(?:目录|文件夹|\bfolder|\bdirectory)\s*[：:]?\s*$/iu.test(boundary)
      || /^(?:目录|文件夹)/u.test(following.trimStart());
    results.set(location, directory || results.get(location) === true);
    if (results.size >= 8) break;
  }
  return results;
}

async function canonicalProspectivePath(input: string): Promise<string> {
  try {
    return await realpath(input);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw error;
    const parent = path.dirname(input);
    if (parent === input) throw error;
    return path.join(await canonicalProspectivePath(parent), path.basename(input));
  }
}

/** Only explicit output destinations in the user's prompt are eligible for
 * observing generated files. Directory declarations do not grant writes. */
export async function resolveConversationOutputTargets(prompt: string, taskDirectory?: string | null): Promise<ConversationOutputTarget[]> {
  const targets: ConversationOutputTarget[] = [];
  for (const [location, directory] of explicitlyRequestedLocations(prompt)) {
    try {
      const url = /^file:\/\//i.test(location) ? new URL(location) : null;
      if (url?.hostname) continue;
      const candidate = url ? fileURLToPath(url)
        : location.startsWith('~/') ? path.join(os.homedir(), location.slice(2))
          : taskDirectory && /^\.{1,2}[\\/]/.test(location) ? path.resolve(taskDirectory, location) : location;
      if (!path.isAbsolute(candidate) || candidate.startsWith('\\\\') || candidate.startsWith('//')) continue;
      const canonical = await canonicalProspectivePath(path.normalize(candidate));
      const info = await stat(canonical).catch(error => {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
        throw error;
      });
      if (info && !info.isDirectory() && !info.isFile()) continue;
      const isFile = info?.isFile() ?? (!directory && !/[\\/]$/.test(location) && Boolean(path.extname(canonical)));
      const root = isFile ? path.dirname(canonical) : canonical;
      if (isBlocked(root) || isBlockedWriteGrantDir(root)) continue;
      targets.push(isFile ? { root, file: canonical } : { root });
    } catch {
      // An inaccessible or unsupported file path cannot establish a destination.
    }
  }
  return targets;
}

export function matchesConversationOutput(target: ConversationOutputTarget, filePath: string): boolean {
  return target.file ? target.file === filePath : isInsideDirectory(target.root, filePath);
}

export function rememberConversationOutputFiles(
  db: SqliteDb,
  projectId: string,
  conversationId: string,
  targets: readonly ConversationOutputTarget[],
  files: readonly LinkedFileChange[],
): void {
  if (targets.length === 0 || files.length === 0) return;
  const insert = db.prepare(`
    INSERT INTO conversation_external_outputs (project_id, conversation_id, file_path, root)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (project_id, conversation_id, file_path) DO UPDATE SET root = excluded.root
  `);
  db.transaction(() => {
    for (const file of files) {
      const matching = targets.filter(target => matchesConversationOutput(target, file.path));
      const root = matching.sort((a, b) => b.root.length - a.root.length)[0]?.root;
      if (root) insert.run(projectId, conversationId, file.path, root);
    }
  })();
}

export function conversationOutputRoots(db: SqliteDb, projectId: string, filePath: string): string[] {
  return (db.prepare(`
    SELECT DISTINCT root FROM conversation_external_outputs WHERE project_id = ? AND file_path = ?
  `).all(projectId, filePath) as Array<{ root: string }>).map(row => row.root);
}
