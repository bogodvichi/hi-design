import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACT_OUTPUT_DIRECTORY_NAMES } from './artifact-output-dirs.js';
import { isIgnoredProjectDirName } from './project-ignored-dirs.js';

function isExcludedProcessDirectory(name: string): boolean {
  const normalized = name.toLowerCase();
  return name.startsWith('.')
    || isIgnoredProjectDirName(normalized)
    || ARTIFACT_OUTPUT_DIRECTORY_NAMES.has(normalized)
    || normalized === 'coverage';
}

function isExcludedProcessFile(name: string): boolean {
  return name.startsWith('.') || isIgnoredProjectDirName(name);
}

/**
 * List the regular files a preview or build process could create. Dependency
 * installs, VCS state, logs, credentials, and compiled outputs are excluded so
 * only ordinary helper files (configs, scripts, adapters) are ever candidates.
 */
export async function snapshotTaskProcessFiles(sourceRoot: string): Promise<Set<string>> {
  const files = new Set<string>();
  async function walk(directory: string, prefix: string) {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (isExcludedProcessDirectory(entry.name)) continue;
        await walk(path.join(directory, entry.name), relative);
        continue;
      }
      if (!entry.isFile() || isExcludedProcessFile(entry.name)) continue;
      files.add(relative);
    }
  }
  await walk(sourceRoot, '');
  return files;
}

/** Files that appeared since `before`; modifications to existing files are not new. */
export async function newTaskProcessFiles(
  sourceRoot: string,
  before: ReadonlySet<string>,
): Promise<string[]> {
  const after = await snapshotTaskProcessFiles(sourceRoot);
  return [...after].filter(relative => !before.has(relative)).sort();
}
