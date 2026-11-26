import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { x as extract } from 'tar';
import { TaskDependencyError, withTaskDependencyLock } from './task-dependencies.js';

// Fixed public npm distributions, verified against registry integrity metadata.
// These run only when the host has no package manager; task scripts stay disabled.
const MANAGERS = {
  npm: { version: '11.16.0', entry: 'bin/npm-cli.js', integrity: 'A74XL8OxmcegZDMWPkWb5bEQppg8HdYwW3rBD2sPoS4UQHVajfaxBkqyzLeJ3wR0kZ+5xoTjItxXaF7eIXUsyw==' },
  pnpm: { version: '10.33.2', entry: 'bin/pnpm.cjs', integrity: 'qQ+vb+6rca1sblf5Tg/hoS9dzCLNdU20CulZPraj4LaxLjVAIYuzeuCDQEsfLObbKkEh6XmCm0r/lLmfSdoc+A==' },
} as const;

/** Task-owned preparation tools are hidden, versioned and never transferred with business source. */
export async function ensureApplicationPackageManager(kind: keyof typeof MANAGERS, cacheRoot: string, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const manager = MANAGERS[kind], target = path.join(cacheRoot, `${kind}-${manager.version}`);
  const entry = path.join(target, manager.entry);
  await mkdir(path.dirname(cacheRoot), { recursive: true });
  if ((await lstat(path.dirname(cacheRoot))).isSymbolicLink()) throw new TaskDependencyError('PREVIEW_BUILD_UNSAFE', 'Preparation tools must stay in their managed directory');
  await mkdir(cacheRoot, { recursive: true });
  for (const directory of [path.dirname(cacheRoot), cacheRoot]) {
    if ((await lstat(directory)).isSymbolicLink()) throw new TaskDependencyError('PREVIEW_BUILD_UNSAFE', 'Preparation tools must stay in their managed directory');
  }
  return withTaskDependencyLock(cacheRoot, async () => {
    signal.throwIfAborted();
    try {
      const info = await lstat(target);
      if (info.isDirectory() && !info.isSymbolicLink()
        && await readFile(path.join(target, '.integrity'), 'utf8') === manager.integrity
        && (await lstat(entry)).isFile()) return entry;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const staging = await mkdtemp(path.join(cacheRoot, 'pending-'));
    try {
      const response = await fetch(`https://registry.npmjs.org/${kind}/-/${kind}-${manager.version}.tgz`, { signal, redirect: 'error' });
      if (!response.ok || !response.body) throw new TaskDependencyError('PREVIEW_BUILD_FAILED', 'The application preparation tool could not be downloaded');
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of response.body) {
        bytes += chunk.length;
        if (bytes > 32 * 1024 * 1024) { await response.body.cancel().catch(() => {}); throw new Error('Preparation tool exceeds its download budget'); }
        chunks.push(Buffer.from(chunk));
      }
      const content = Buffer.concat(chunks);
      if (createHash('sha512').update(content).digest('base64') !== manager.integrity) {
        throw new TaskDependencyError('PREVIEW_BUILD_UNSAFE', 'Application preparation tool integrity check failed');
      }
      const archive = path.join(staging, 'archive.tgz'), output = path.join(staging, 'tool');
      await mkdir(output); await writeFile(archive, content);
      let count = 0, expanded = 0;
      await extract({ file: archive, cwd: output, strip: 1, strict: true, filter: (name, item) => {
        const parts = name.split('/');
        if (!name.startsWith('package/') || parts.some(part => part === '..' || part.includes('\\'))
          || !('type' in item) || !['File', 'Directory'].includes(item.type)) throw new Error('Invalid preparation tool archive');
        expanded += item.size; count++;
        if (count > 5000 || expanded > 64 * 1024 * 1024) throw new Error('Preparation tool exceeds its extraction budget');
        signal.throwIfAborted();
        return true;
      } });
      signal.throwIfAborted();
      if (!(await lstat(path.join(output, manager.entry))).isFile()) throw new Error('Preparation tool entry is missing');
      await writeFile(path.join(output, '.integrity'), manager.integrity);
      await rm(target, { recursive: true, force: true }); await rename(output, target);
      return entry;
    } finally { await rm(staging, { recursive: true, force: true }); }
  });
}
