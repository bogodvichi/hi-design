import { parse } from '@babel/parser';
import type { TaskDependencyBinding, TaskDependencyFile } from '@open-design/contracts';
import { load } from 'cheerio';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { dependencyForPath, verifyDependencyBytes } from './task-dependencies.js';

const MAX_HINT_INPUT_BYTES = 64 * 1024;
const MAX_HINT_MODULES = 8;
const MAX_BUFFERED_RUNTIME_BYTES = 2 * 1024 * 1024;
const SCRIPT_EXTENSION = /\.m?js$/i;

interface PreviewRuntimeFile {
  binding: TaskDependencyBinding;
  file: TaskDependencyFile;
}

export function findBufferedPreviewRuntimeFile(
  name: string,
  bindings: readonly TaskDependencyBinding[] | undefined,
): PreviewRuntimeFile | undefined {
  if (!name.startsWith('.od-resources/') || !/\.(?:m?js|css)$/i.test(name)) return undefined;
  const binding = dependencyForPath(name, bindings);
  if (binding?.kind !== 'runtime') return undefined;
  const file = binding.files.find(entry => name === `${binding.root}/${entry.path}`);
  return file && file.size <= MAX_BUFFERED_RUNTIME_BYTES ? { binding, file } : undefined;
}

async function readSmallFile(filePath: string, limit: number): Promise<Buffer | null> {
  const stat = await lstat(filePath);
  if (!stat.isFile() || stat.size > limit) return null;
  const handle = await open(filePath, 'r');
  try {
    const bytes = Buffer.alloc(stat.size + 1);
    const offset = (await handle.read(bytes, 0, bytes.length, 0)).bytesRead;
    return offset === stat.size ? bytes.subarray(0, offset) : null;
  } finally {
    await handle.close();
  }
}

/** Call after checking task dependency authority, and validate the binding again before serving bytes. */
export async function readPinnedPreviewRuntimeFile(
  taskRoot: string,
  name: string,
  entry: PreviewRuntimeFile,
): Promise<Buffer | null> {
  const expected = path.join(await realpath(taskRoot), name);
  try {
    const filePath = await realpath(expected);
    if (filePath !== expected) return null;
    const bytes = await readSmallFile(filePath, entry.file.size);
    if (bytes) verifyDependencyBytes(name, bytes, [entry.binding]);
    return bytes;
  } catch (error) {
    // The regular asset path can still recover missing bound files.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const PROJECT_MODULE_BASE = 'https://preview.invalid/project/';

function localImport(owner: string, specifier: unknown): string | null {
  if (typeof specifier !== 'string' || !/^\.\.?\//.test(specifier)) return null;
  const base = PROJECT_MODULE_BASE + owner.split('/').map(encodeURIComponent).join('/');
  const url = new URL(specifier, base);
  if (!url.href.startsWith(PROJECT_MODULE_BASE) || url.search || url.hash) return null;
  const name = decodeURIComponent(url.pathname.slice('/project/'.length));
  return SCRIPT_EXTENSION.test(name) ? name : null;
}

/** Find one hop of static imports from authored import-map entries in pinned runtime files. */
export async function findPreviewModulePreloadDependencies(
  taskRoot: string,
  entry: { name: string } & ({ filePath: string; size: number } | { buffer: Buffer }),
  bindings: readonly TaskDependencyBinding[] | undefined,
): Promise<{ module: string; imports: string[] }[]> {
  if (!bindings?.some(binding => binding.kind === 'runtime')) return [];
  const size = 'buffer' in entry ? entry.buffer.length : entry.size;
  if (size > MAX_HINT_INPUT_BYTES) return [];
  const sourceBytes = 'buffer' in entry ? entry.buffer : await readSmallFile(entry.filePath, MAX_HINT_INPUT_BYTES);
  const html = sourceBytes?.toString('utf8');
  if (!html || !/\bimportmap\b/i.test(html)) return [];
  const $ = load(html);
  const maps = $('script[type="importmap" i]');
  if (maps.length !== 1 || !$('script[type="module" i]').length || $('base').length) return [];
  const map = JSON.parse(maps.text());
  if (map?.scopes || map?.integrity || !map?.imports || typeof map.imports !== 'object') return [];
  const mappings = Object.entries(map.imports as Record<string, unknown>);
  if (mappings.length > MAX_HINT_MODULES || mappings.some(([key]) => /^(?:\.{1,2}\/|\/|[a-z][\w+.-]*:)/i.test(key))) return [];

  const roots = new Set(mappings.filter(([key]) => !key.endsWith('/')).map(([, value]) => localImport(entry.name, value)));
  const found: { module: string; imports: string[] }[] = [];
  for (const module of roots) {
    if (!module) continue;
    const bound = findBufferedPreviewRuntimeFile(module, bindings);
    if (!bound || bound.file.size > MAX_HINT_INPUT_BYTES) continue;
    try {
      const bytes = await readPinnedPreviewRuntimeFile(taskRoot, module, bound);
      if (!bytes) continue;
      const imports = new Set<string>();
      for (const statement of parse(bytes.toString('utf8'), { sourceType: 'module' }).program.body) {
        if (statement.type !== 'ImportDeclaration' && statement.type !== 'ExportNamedDeclaration'
          && statement.type !== 'ExportAllDeclaration') continue;
        const imported = localImport(module, statement.source?.value);
        if (imported && imported !== module && findBufferedPreviewRuntimeFile(imported, bindings)) imports.add(imported);
      }
      if (imports.size) found.push({ module, imports: [...imports].slice(0, MAX_HINT_MODULES) });
    } catch {
      // Invalid or changed bytes are still handled by the normal request if needed.
    }
  }
  return found;
}
