import { createHash } from 'node:crypto';
import type { TaskDependencyBinding, TaskRuntimeArchiveManifest } from '@open-design/contracts';
import { validateTaskDependencySource } from './acquire-task-dependency.js';
import { bindTaskDependency, TaskDependencyError, validateDependencyRoot, validateRuntimeDependencyFiles } from './task-dependencies.js';

/** Portable declarations exclude Skill context, installation ownership and sessions. */
export function taskRuntimeArchiveManifest(metadata?: {
  applicationPreviewVersion?: 1;
  runtimeDependencies?: TaskDependencyBinding[];
} | null): TaskRuntimeArchiveManifest {
  return { schema: 'open-design.task-runtime.v1',
    ...(metadata?.applicationPreviewVersion === 1 ? { applicationPreviewVersion: 1 } : {}),
    dependencies: (metadata?.runtimeDependencies ?? []).filter(binding => binding.kind === 'runtime').map(binding => ({
      id: binding.id, kind: 'runtime', root: binding.root, digest: binding.digest,
      files: binding.files, boundAt: binding.boundAt, ...(binding.source ? { source: binding.source } : {}),
      ...(binding.requestedFiles ? { requestedFiles: binding.requestedFiles } : {}),
    })),
  };
}

/** Validate content-version declarations without treating them as byte-access grants. */
export function validateTaskRuntimeArchiveDeclaration(value: unknown): TaskRuntimeArchiveManifest {
  const invalid = () => new TaskDependencyError('INVALID_DEPENDENCY_ARCHIVE', 'The runtime archive manifest is invalid');
  if (!value || typeof value !== 'object') throw invalid();
  const manifest = value as TaskRuntimeArchiveManifest;
  if (manifest.schema !== 'open-design.task-runtime.v1' || !Array.isArray(manifest.dependencies)
    || manifest.dependencies.length > 100
    || (manifest.applicationPreviewVersion !== undefined && manifest.applicationPreviewVersion !== 1)) throw invalid();
  const dependencies: TaskDependencyBinding[] = [];
  const roots = new Set<string>();
  for (const item of manifest.dependencies) {
    if (!item || item.kind !== 'runtime' || typeof item.root !== 'string'
      || !item.root.startsWith('.od-resources/') || roots.has(item.root)
      || !Array.isArray(item.files) || item.files.some(file => !file || typeof file.path !== 'string')
      || typeof item.boundAt !== 'string' || !Number.isFinite(Date.parse(item.boundAt))) throw invalid();
    validateDependencyRoot(item.root);
    roots.add(item.root);
    const paths = validateRuntimeDependencyFiles(item.files.map(file => file.path));
    if (JSON.stringify(paths) !== JSON.stringify(item.files.map(file => file.path))) throw invalid();
    let bytes = 0;
    for (const file of item.files) {
      if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > 64 * 1024 * 1024
        || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) throw invalid();
      bytes += file.size;
    }
    const files = item.files.map(file => ({ path: file.path, size: file.size, sha256: file.sha256 }));
    if (bytes > 256 * 1024 * 1024
      || item.id !== `runtime:${item.root.slice('.od-resources/'.length)}`
      || item.digest !== createHash('sha256').update(JSON.stringify(files)).digest('hex')) throw invalid();
    const source = item.source ? validateTaskDependencySource(item.source) : undefined;
    const requestedFiles = item.requestedFiles === undefined ? undefined : validateRuntimeDependencyFiles(item.requestedFiles);
    if (requestedFiles && (!source || source.provider === 'static-web'
      || !requestedFiles.some(file => /\.css$/i.test(file))
      || JSON.stringify(requestedFiles) !== JSON.stringify(item.requestedFiles)
      || !requestedFiles.every(file => paths.includes(file)))) throw invalid();
    if (source || /^\.od-resources\/(?:git|vela|web)-/.test(item.root)) {
      if (!source) throw invalid();
      const prefix = source.provider === 'enterprise-git' ? 'git' : source.provider === 'static-web' ? 'web' : 'vela';
      const key = requestedFiles ? [source, requestedFiles, 'stylesheet-closure-v1'] : [source, paths];
      const identity = createHash('sha256').update(JSON.stringify(key)).digest('hex');
      if (item.root !== `.od-resources/${prefix}-${identity}`) throw invalid();
    }
    dependencies.push({ id: item.id, kind: 'runtime', root: item.root, files,
      digest: item.digest, boundAt: item.boundAt, ...(source ? { source } : {}), ...(requestedFiles ? { requestedFiles } : {}) });
  }
  return { schema: manifest.schema, dependencies,
    ...(manifest.applicationPreviewVersion === 1 ? { applicationPreviewVersion: 1 } : {}) };
}

/** Rebuild locks from extracted bytes. Archive metadata cannot grant resource access. */
export async function restoreTaskRuntimeArchive(cwd: string, value: unknown): Promise<TaskRuntimeArchiveManifest> {
  const manifest = validateTaskRuntimeArchiveDeclaration(value);
  for (const item of manifest.dependencies) {
    const actual = await bindTaskDependency(cwd, item.root, item.files.map(file => file.path));
    if (actual.digest !== item.digest || JSON.stringify(actual.files) !== JSON.stringify(item.files)) {
      throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Imported runtime bytes do not match their locked snapshot');
    }
  }
  return manifest;
}
