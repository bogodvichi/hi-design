import { copyFile, lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';

import { isProjectTransferExcludedName } from './project-transfer-exclusions.js';

/** Validate a normalized manifest path and apply task-transfer exclusions. */
export function isAllowedTransferPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll('\\', '/');
  if (
    !normalized
    || normalized.startsWith('/')
    || /^[a-zA-Z]:/.test(normalized)
    || /^[a-z][a-z0-9+.-]*:\/\//i.test(normalized)
    || normalized.includes('\0')
  ) {
    return false;
  }
  return normalized.split('/').every((segment) => (
    Boolean(segment)
    && segment !== '.'
    && segment !== '..'
    && !isProjectTransferExcludedName(segment, true)
  ));
}

async function materializeTree(
  sourceRoot: string,
  destinationRoot: string,
): Promise<void> {
  const queue = [{ absolute: sourceRoot, relative: '' }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = await readdir(current.absolute, { withFileTypes: true });
    for (const entry of entries) {
      const relative = current.relative
        ? `${current.relative}/${entry.name}`
        : entry.name;
      if (!isAllowedTransferPath(relative)) continue;
      if (entry.isSymbolicLink()) {
        throw new Error('pulled resource contains a symbolic link');
      }
      const sourcePath = path.join(current.absolute, entry.name);
      const destinationPath = path.join(
        destinationRoot,
        ...relative.split('/'),
      );
      if (entry.isDirectory()) {
        await mkdir(destinationPath, { recursive: true });
        queue.push({ absolute: sourcePath, relative });
        continue;
      }
      if (entry.isFile()) {
        await mkdir(path.dirname(destinationPath), { recursive: true });
        await copyFile(sourcePath, destinationPath);
        continue;
      }
      throw new Error('pulled resource contains an unsupported entry');
    }
  }
}

/**
 * A CLI transport materializes its full snapshot elsewhere first. Copy only
 * transfer-approved paths into the task root, preserving task-relative paths.
 */
export async function materializeFilteredProjectPull(input: {
  projectRoot: string;
  materializedRoot: string;
}): Promise<void> {
  const rootInfo = await lstat(input.projectRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('project pull destination is not a directory');
  }
  const destinationRoot = await realpath(input.projectRoot);
  await materializeTree(input.materializedRoot, destinationRoot);
}
