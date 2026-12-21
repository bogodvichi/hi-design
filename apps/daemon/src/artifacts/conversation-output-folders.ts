import { realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LinkedFileChange } from '@open-design/contracts';
import type { SqliteDb } from '../db.js';
import { isBlocked, isBlockedWriteGrantDir, isInsideDirectory } from '../linked-dirs.js';

export type ConversationOutputTarget = { root: string; file?: string };

const negative = /(?:不要|(?<![分特识])别|无需|不(?:需要|用|应|许|能|可)|禁止|避免|只读|\b(?:do not|don't|never)\b)/iu;

function explicitlyRequestedLocations(prompt: string): Map<string, boolean> {
  const paths = /`([^`\r\n]+)`|"([^"\r\n]+)"|“([^”\r\n]+)”|'([^'\r\n]+)'|(?:file:\/\/|~\/|\.{1,2}[\\/]|\/(?!\/)|[A-Z]:[\\/])[^\s"'“”`<>，。；、！？,;!]+/gi;
  const outputBefore = /(?:输出目录|生成目录|产出物目录|保存(?:位置|路径|目录)|(?:生成|输出|保存|写入|放置|导出|写|放)(?:[到至在入]|[^。！？\n]{0,36}?[到至在])|\b(?:output|destination|target)\s+(?:folder|directory|path)|\b(?:generate|create|save|write|export|output)\b[^.!?\n]{0,70}\b(?:to|into|in|under))\s*[：:]?\s*$/iu;
  const mutationBefore = /(?:修改|更改|更新|编辑|新建|创建|替换|覆盖|删除|移除|重命名|写入|改写|追加|保存|生成|清空|复制到|移动到|拷贝到|同步到|迁移到|下载到|解压到|\b(?:edit|modify|update|replace|overwrite|delete|remove|rename|create|write|save|generate|append to|copy to|move to|download to)\b)\s*(?:文件夹|文件|目录|路径|(?:the\s+)?(?:file|folder|directory))?\s*[：:]?\s*$/iu;
  const outputAfter = /^(?:目录|文件夹)?\s*(?:下|里|中|内)?\s*(?:生成|输出|保存|写入|导出|修改|更改|更新|编辑|新建|创建|删除|替换|追加|添加|放置|新增|写个|做个|做一个)/u;
  const results = new Map<string, boolean>();
  let lastTargetEnd = -1;
  for (const match of prompt.matchAll(paths)) {
    const preceding = prompt.slice(Math.max(0, match.index - 100), match.index);
    const boundary = preceding.split(/[。！？;；，,\n]/).at(-1) ?? '';
    if (negative.test(boundary)) continue;
    // Chinese often has no space between an unquoted path and “里生成…”.
    const suffix = match[0].match(/(?:目录|文件夹)?(?:下|里|中|内)(?:生成|创建|新建|写入|更新|修改|保存|添加|删除).+$/u)?.[0];
    const end = match.index + match[0].length - (match[1] || match[2] || match[3] || match[4] ? 0 : suffix?.length ?? 0);
    const following = prompt.slice(end, end + 20);
    const nextInList = lastTargetEnd >= 0 && /^\s*(?:、|和|与|以及|及|,|，|and)\s*$/iu.test(prompt.slice(lastTargetEnd, match.index));
    if (!outputBefore.test(boundary) && !mutationBefore.test(boundary) && !nextInList
      && !(/(?:在|到|往|向)\s*$/u.test(boundary) && outputAfter.test(following))) continue;
    lastTargetEnd = end;
    const location = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? prompt.slice(match.index, end)).trim();
    const directory = /(?:目录|文件夹|\bfolder|\bdirectory)\s*[：:]?\s*$/iu.test(boundary)
      || /^(?:目录|文件夹|里|下|中|内)/u.test(following.trimStart());
    results.set(location, directory || results.get(location) === true);
  }
  return results;
}

// Only infer an unnamed linked folder when there is one unambiguous destination.
export function requestsLinkedFolderWrite(prompt: string): boolean {
  return prompt.split(/[。！？;；，,\n]/).some(clause =>
    !negative.test(clause)
    && /(?:(?:生成|保存|输出|写入|导出|修改|更新|编辑|创建|删除|放|移动|复制)(?:到|在|至|进)?(?:这个|该)?关联(?:的)?(?:文件夹|目录)|关联(?:的)?(?:文件夹|目录)(?:下|里|中|内)?\s*(?:生成|保存|输出|写入|导出|修改|更新|编辑|创建|删除|添加|新增|做个|写个)|\b(?:edit|modify|update|write|save|create|export|delete)\b(?:.{0,40}\b(?:to|in|into|under))?\s+(?:the\s+)?linked (?:folder|directory)\b)/iu.test(clause),
  );
}

export function continuesPreviousWrite(prompt: string): boolean {
  return !negative.test(prompt) && !/(?:任务目录|仓库|[\\/])/u.test(prompt)
    && /^\s*(?:(?:请|帮我)?(?:继续|接着|再)(?:修改|编辑|更新|改|完善|生成|保存|写入|添加|调整|优化)|(?:修改|更新|编辑)(?:刚才|上次|之前|那个|这个)|(?:continue|resume) (?:editing|updating|writing)\b)/iu.test(prompt);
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
