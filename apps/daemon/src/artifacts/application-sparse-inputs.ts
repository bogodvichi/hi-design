import { parse } from '@babel/parser';
import { load } from 'cheerio';
import { execFile } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { isIgnoredProjectDirName } from '../project-ignored-dirs.js';

const git = promisify(execFile);
const MODULE = /\.(?:[cm]?[jt]sx?|vue)$/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|vue|css|scss|sass|less|json)$/i;

function imports(file: string, text: string): string[] {
  const refs: string[] = [];
  const scripts = [text];
  if (/\.(?:vue|html?)$/i.test(file)) {
    scripts.length = 0;
    const $ = load(text);
    $('script,style,link[rel="stylesheet"]').each((_, el) => {
      const src = $(el).attr('src') ?? $(el).attr('href');
      if (src) refs.push(src);
      else if (el.tagName === 'script') scripts.push($(el).text());
    });
  }
  for (const script of scripts) {
    try {
      const ast = parse(script, { sourceType: 'module', plugins: ['typescript', 'jsx', 'importAttributes'], createImportExpressions: true });
      const visit = (item: unknown): void => {
        if (!item || typeof item !== 'object') return;
        if (Array.isArray(item)) return item.forEach(visit);
        const node = item as { type?: string; source?: { type: string; value: string } };
        if (!node.type) return;
        if (['ImportDeclaration', 'ExportAllDeclaration', 'ExportNamedDeclaration', 'ImportExpression'].includes(node.type)
          && node.source?.type === 'StringLiteral') refs.push(node.source.value);
        Object.values(item).forEach(visit);
      };
      visit(ast.program);
    } catch { /* Leave syntax diagnostics and non-standard loaders to Vite. */ }
  }
  return refs;
}

/** Read only referenced, skipped regular blobs in this app. Never checkout, fetch or change the index. */
export async function sparseApplicationInputs(task: string, app: string, entry: string,
  files: readonly { path: string; size: number }[], signal?: AbortSignal): Promise<Map<string, Buffer>> {
  const extra = new Map<string, Buffer>();
  const admin = await lstat(path.join(task, '.git')).catch(() => null);
  if (!admin || admin.isSymbolicLink()) return extra;
  // Always resolve the index from the managed root, even for nested applications.
  const prefix = path.relative(task, app).split(path.sep).join('/');
  const base = prefix ? prefix + '/' : '';
  const options = { cwd: task, encoding: 'buffer' as const, windowsHide: true, timeout: 10_000,
    maxBuffer: 8 * 1024 * 1024, signal, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0' } };
  const disk = new Map(files.map(file => [file.path, file.size]));
  const skipped = new Map<string, string>();
  const listing = await git('git', ['--literal-pathspecs', 'ls-files', '-t', '--stage', '-z', '--', base + 'src/'], options);
  for (const line of listing.stdout.toString().split('\0')) {
    const match = /^S 100(?:644|755) ([a-f0-9]{40,64}) 0\t([^\\:\x00-\x1f]+)$/.exec(line);
    if (!match || !match[2]!.startsWith(base + 'src/')) continue;
    const name = match[2]!.slice(base.length);
    if (disk.has(name) || !SOURCE.test(name) || name.endsWith('.artifact.json')
      || name.split('/').some(part => !part || part.startsWith('.') || isIgnoredProjectDirName(part))) continue;
    skipped.set(name, match[1]!);
  }
  if (!skipped.size) return extra;

  const pending = new Set([entry]);
  let total = files.reduce((sum, file) => sum + file.size, 0);
  for (const owner of pending) {
    signal?.throwIfAborted();
    const oid = skipped.get(owner);
    if (oid) {
      const { stdout } = await git('git', ['cat-file', 'blob', oid], options);
      total += stdout.length;
      if (files.length + extra.size >= 10_000 || total > 256 * 1024 * 1024) throw new Error('Application preparation exceeds its file budget');
      extra.set(owner, stdout);
    }
    if (owner !== entry && !MODULE.test(owner)) continue;
    const size = disk.get(owner) ?? extra.get(owner)?.length;
    if (!size || size > 2 * 1024 * 1024) continue;
    const bytes = extra.get(owner) ?? await readFile(path.join(app, owner));
    for (const ref of imports(owner, bytes.toString('utf8'))) {
      if (!/^(?:\.\.?\/|\/(?!\/))/.test(ref) || ref.includes('\\')) continue;
      const name = path.posix.join(ref.startsWith('/') ? '.' : path.posix.dirname(owner), ref.split(/[?#]/)[0]!);
      const suffixes = path.posix.extname(name) ? [''] : ['', '.mjs', '.js', '.mts', '.ts', '.jsx', '.tsx', '.json'];
      const resolved = suffixes.map(suffix => name + suffix).find(candidate => disk.has(candidate) || skipped.has(candidate));
      if (resolved) pending.add(resolved);
    }
  }
  return extra;
}
