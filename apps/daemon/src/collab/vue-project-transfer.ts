import { copyFile, lstat, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  copyVueArtifactMetadata,
  isConfirmedVueProjectMetadata,
  isVueArtifactCheckComplete,
  VUE_ARTIFACT_DIRECTORY_NAMES,
} from '../projects/vue-artifact.js';
import { isVueArtifactInspectionRequired } from './project-share-dir.js';
import type { ProjectPublicationFiles } from './publish-scheduler.js';

const TRANSFER_FORBIDDEN_DIRECTORY_NAMES = new Set([
  '.git',
  'node_modules',
]);

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (TRANSFER_FORBIDDEN_DIRECTORY_NAMES.has(entry.name.toLowerCase())) continue;
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Vue transfer source contains a symbolic link: ${entry.name}`);
    }
    if (entry.isDirectory()) {
      await copyTree(sourcePath, destinationPath);
      continue;
    }
    if (entry.isFile()) {
      await copyFile(sourcePath, destinationPath);
      continue;
    }
    throw new Error(`Vue transfer source contains an unsupported entry: ${entry.name}`);
  }
}

async function stageVueArtifactTrees(
  projectRoot: string,
  stagingRoot: string,
): Promise<void> {
  let rootReal = projectRoot;
  const rootInfo = await lstat(projectRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('project root is not a directory');
  }
  rootReal = await realpath(projectRoot);

  const queue = [{ absolute: rootReal, relative: '' }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = await readdir(current.absolute, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        if (VUE_ARTIFACT_DIRECTORY_NAMES.has(entry.name.toLowerCase())) {
          throw new Error(
            `Vue artifact source is a symbolic link: ${entry.name}`,
          );
        }
        continue;
      }
      if (!entry.isDirectory()) continue;
      if (TRANSFER_FORBIDDEN_DIRECTORY_NAMES.has(entry.name.toLowerCase())) continue;
      const relative = current.relative
        ? `${current.relative}/${entry.name}`
        : entry.name;
      const absolute = path.join(current.absolute, entry.name);
      if (VUE_ARTIFACT_DIRECTORY_NAMES.has(entry.name.toLowerCase())) {
        await copyTree(absolute, path.join(stagingRoot, ...relative.split('/')));
        continue;
      }
      queue.push({ absolute, relative });
    }
  }
}

/**
 * Build a temporary upload tree containing only whitelist artifact subtrees.
 * Paths inside the staging root preserve their task-relative paths, so a
 * member receives `projects/<id>/apps/web/dist/...`, not a flattened `dist`.
 */
export async function prepareVueProjectPublicationFiles(input: {
  projectRoot: string;
  metadata: unknown;
  getMetadata?: () => unknown;
}): Promise<ProjectPublicationFiles | null> {
  if (!isConfirmedVueProjectMetadata(input.metadata)) return null;
  const expectedMetadata = copyVueArtifactMetadata(input.metadata);
  const stagingRoot = await mkdtemp(path.join(tmpdir(), 'od-vue-transfer-'));
  try {
    await stageVueArtifactTrees(input.projectRoot, stagingRoot);
  } catch (error) {
    await rm(stagingRoot, { recursive: true, force: true });
    throw error;
  }

  const check = async (): Promise<void> => {
    const currentMetadata = copyVueArtifactMetadata(input.getMetadata?.());
    if (JSON.stringify(currentMetadata) !== JSON.stringify(expectedMetadata)) {
      throw new Error('Vue project inspection metadata changed during publication');
    }
  };
  await check();

  return {
    dir: stagingRoot,
    check,
    dispose: async () => {
      await rm(stagingRoot, { recursive: true, force: true });
    },
  };
}

/** Validate a normalized manifest path and apply the metadata transfer class. */
export function isAllowedTransferPath(
  relativePath: string,
  metadata: unknown,
): boolean {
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
  const segments = normalized.split('/');
  if (
    segments.some((segment) => (
      !segment
      || segment === '.'
      || segment === '..'
      || TRANSFER_FORBIDDEN_DIRECTORY_NAMES.has(segment.toLowerCase())
    ))
  ) {
    return false;
  }
  if (isConfirmedVueProjectMetadata(metadata)) {
    return segments.some((segment) => VUE_ARTIFACT_DIRECTORY_NAMES.has(segment.toLowerCase()));
  }
  return true;
}

async function materializeTree(
  sourceRoot: string,
  destinationRoot: string,
  metadata: unknown,
): Promise<void> {
  const queue = [{ absolute: sourceRoot, relative: '' }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = await readdir(current.absolute, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        throw new Error('pulled resource contains a symbolic link');
      }
      const relative = current.relative
        ? `${current.relative}/${entry.name}`
        : entry.name;
      if (!isAllowedTransferPath(relative, metadata)) {
        if (entry.isDirectory()) {
          // Whitenlisted subtrees may be nested below non-whitelisted parents.
          if (!TRANSFER_FORBIDDEN_DIRECTORY_NAMES.has(entry.name.toLowerCase())) {
            queue.push({ absolute: path.join(current.absolute, entry.name), relative });
          }
        }
        continue;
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
 * metadata-approved paths into the task root, preserving task-relative paths.
 */
export async function materializeFilteredProjectPull(input: {
  projectRoot: string;
  materializedRoot: string;
  metadata: unknown;
}): Promise<void> {
  const rootInfo = await lstat(input.projectRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    throw new Error('project pull destination is not a directory');
  }
  const destinationRoot = await realpath(input.projectRoot);
  if (
    isVueArtifactInspectionRequired(input.metadata)
    && !isVueArtifactCheckComplete(input.metadata)
  ) {
    throw new Error('Vue project inspection metadata is incomplete');
  }
  await materializeTree(input.materializedRoot, destinationRoot, input.metadata);
}
