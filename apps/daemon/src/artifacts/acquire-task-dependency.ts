import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { TaskDependencyBinding, TaskDependencySource } from '@open-design/contracts';
import { runVelaResourceCommand } from '../collab/vela-cli-resource-adapter.js';
import { validateEnterpriseGitSource, type createEnterpriseGitResources } from '../integrations/enterprise-git-resources.js';
import { validateStaticWebSource, type createStaticWebResources } from '../integrations/static-web-resources.js';
import { beginTaskDependencyAccess, bindTaskDependency, TaskDependencyError, validateRuntimeDependencyFiles, verifyDependencyBytes, withTaskDependencyLock, type TaskDependencyAccess } from './task-dependencies.js';
import { runtimeStylesheetReferences } from './runtime-css.js';

export function validateTaskDependencySource(value: TaskDependencySource): TaskDependencySource {
  if (value?.provider === 'enterprise-git') return validateEnterpriseGitSource(value);
  if (value?.provider === 'static-web') return validateStaticWebSource(value);
  const safeId = (id: unknown): id is string => typeof id === 'string'
    && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,255}$/.test(id);
  if (!value || value.provider !== 'vela' || !['skill', 'design_system', 'plugin'].includes(value.resourceKind)
    || !/^[a-f0-9]{64}$/.test(value.authorityId) || !safeId(value.workspaceId) || !safeId(value.resourceId) || !safeId(value.versionId)) {
    throw new TaskDependencyError('INVALID_DEPENDENCY_SOURCE', 'A workspace-scoped immutable Vela resource version is required');
  }
  return { provider: 'vela', authorityId: value.authorityId, workspaceId: value.workspaceId, resourceKind: value.resourceKind, resourceId: value.resourceId, versionId: value.versionId };
}

function versionId(output: string): string {
  const parsed: unknown = JSON.parse(output);
  if (!parsed || typeof parsed !== 'object' || !('versionId' in parsed) || typeof parsed.versionId !== 'string' || !parsed.versionId) {
    throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'The resource transport did not identify an available immutable version');
  }
  return parsed.versionId;
}

export interface AcquireTaskDependencyOptions {
  cwd: string;
  source: TaskDependencySource;
  files: readonly string[];
  readBindings: () => readonly TaskDependencyBinding[];
  /** Check identity inside the task transaction immediately before committing metadata. */
  retain: (binding: TaskDependencyBinding, assertIdentity: () => void) => void | Promise<void>;
  /** Same identity and independent resource authority used by later byte access. */
  access: TaskDependencyAccess;
  signal?: AbortSignal;
  run?: typeof runVelaResourceCommand;
  git?: Pick<ReturnType<typeof createEnterpriseGitResources>, 'materialize'>;
  web?: Pick<ReturnType<typeof createStaticWebResources>, 'materialize'>;
}

// A just-written directory can briefly have an open Windows file handle.
// Retry the atomic rename itself, keeping the task lock and rollback intact.
async function renameResourceDirectory(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { return await rename(from, to); }
    catch (error) {
      if (process.platform !== 'win32' || attempt >= 5 ||
          !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await delay(40 * 2 ** attempt);
    }
  }
}

/** Internal acquisition step. Callers must also enforce resource authority on later reads/delivery. */
export async function acquireTaskDependency(input: AcquireTaskDependencyOptions): Promise<TaskDependencyBinding> {
  const source = validateTaskDependencySource(input.source);
  let files = validateRuntimeDependencyFiles(input.files);
  const requestedFiles = source.provider !== 'static-web' && files.some(file => /\.css$/i.test(file)) ? files : undefined;
  const prefix = source.provider === 'vela' ? 'vela' : source.provider === 'static-web' ? 'web' : 'git';
  // A closure-aware acquisition must not reuse an older incomplete CSS snapshot.
  const key = requestedFiles
    ? [source, files, 'stylesheet-closure-v1'] : [source, files];
  const root = `.od-resources/${prefix}-${createHash('sha256').update(JSON.stringify(key)).digest('hex')}`;
  const expectedVersion = source.provider === 'vela' ? source.versionId : source.revision;
  const run = input.run ?? runVelaResourceCommand;
  const checkCanceled = () => {
    if (input.signal?.aborted) throw new TaskDependencyError('DEPENDENCY_CANCELED', 'Resource preparation canceled');
  };
  const head = async () => source.provider !== 'vela' ? source.revision
    : versionId(await run(['head', source.resourceId, '--ref', 'published', '--json'], source.workspaceId, input.signal));
  return withTaskDependencyLock(input.cwd, async () => {
    let rawDir: string | undefined;
    let selectedDir: string | undefined;
    let previousDir: string | undefined;
    let previousMoved = false;
    let ownsFinal = false;
    let retained = false;
    try {
      checkCanceled();
      const authority = beginTaskDependencyAccess([{ source }], input.access, input.signal);
      const prior = input.readBindings().find((binding) => binding.root === root);
      const finalDir = path.join(input.cwd, root);
      const existing = await lstat(finalDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      const verifyRemaining = async (binding: TaskDependencyBinding) => {
        for (const file of binding.files) {
          try {
            const actual = await bindTaskDependency(input.cwd, root, [file.path]);
            if (JSON.stringify(actual.files[0]) !== JSON.stringify(file)) {
              throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Remaining pinned runtime bytes were modified');
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          }
        }
      };
      if (prior) {
        if (prior.kind !== 'runtime' || !prior.source || JSON.stringify(validateTaskDependencySource(prior.source)) !== JSON.stringify(source)
          || !files.every(file => prior.files.some(entry => entry.path === file))) {
          throw new TaskDependencyError('DEPENDENCY_CHANGED', 'The registered resource identity does not match the requested version');
        }
        files = validateRuntimeDependencyFiles(prior.files.map(file => file.path));
        if (existing) {
          try {
            const actual = await bindTaskDependency(input.cwd, root, files);
            if (actual.digest !== prior.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Pinned runtime bytes were modified');
            // Byte-serving routes enforce their own fresh grants.
            await authority.recheck();
            checkCanceled();
            if (requestedFiles && !prior.requestedFiles) {
              const upgraded = { ...prior, requestedFiles };
              await input.retain(upgraded, authority.assertIdentity);
              return upgraded;
            }
            return prior;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            // Repair missing files only. Existing modified bytes are evidence,
            // and must never be replaced by an automatic cache repair.
            await verifyRemaining(prior);
          }
        }
      } else if (existing) {
        throw new TaskDependencyError('DEPENDENCY_ROOT_CONFLICT', 'An unregistered directory already occupies the resource location');
      }
      await authority.recheck();
      checkCanceled();
      const currentVersion = await head();
      // The installed transport resolves refs, not version IDs. Never move a
      // shared ref or substitute a newer version to recover an older task.
      if (currentVersion !== expectedVersion) throw new TaskDependencyError('DEPENDENCY_VERSION_UNAVAILABLE', 'The pinned resource version cannot be obtained from the current published ref');
      const namespace = path.join(input.cwd, '.od-resources');
      await mkdir(namespace, { recursive: true });
      const namespaceInfo = await lstat(namespace);
      if (!namespaceInfo.isDirectory() || namespaceInfo.isSymbolicLink()) throw new TaskDependencyError('DEPENDENCY_SYMLINK', 'Resource staging must be a real task directory');
      rawDir = await mkdtemp(path.join(namespace, 'pull-'));
      let pulledVersion: string;
      if (source.provider === 'static-web') {
        if (!input.web) throw new TaskDependencyError('DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Static resource preparation is unavailable');
        await input.web.materialize(source, rawDir, files, input.signal);
        pulledVersion = source.revision;
      } else if (source.provider === 'enterprise-git') {
        if (!input.git) throw new TaskDependencyError('DEPENDENCY_AUTHORITY_UNAVAILABLE', 'Enterprise Git resource preparation is unavailable');
        await input.git.materialize(source, rawDir, files, input.signal);
        pulledVersion = source.revision;
      } else {
        pulledVersion = versionId(await run(['pull', source.resourceKind, source.resourceId, rawDir, '--ref', 'published', '--json'], source.workspaceId, input.signal));
      }
      checkCanceled();
      if (pulledVersion !== expectedVersion) throw new TaskDependencyError('DEPENDENCY_VERSION_UNAVAILABLE', 'The published resource changed during acquisition');
      const rawRoot = `.od-resources/${path.basename(rawDir)}`;
      const selected = new Set(files);
      const stylesheets = files.filter(file => /\.css$/i.test(file));
      for (let index = 0; index < stylesheets.length; index++) {
        const file = stylesheets[index]!;
        checkCanceled();
        // Validate the staged path before reading a transport-provided stylesheet.
        await bindTaskDependency(input.cwd, rawRoot, [file]);
        const extra: string[] = [];
        for (const reference of runtimeStylesheetReferences(await readFile(path.join(rawDir, file), 'utf8'))) {
          const url = new URL(reference, `https://runtime.invalid/${file.split('/').map(encodeURIComponent).join('/')}`);
          if (url.origin !== 'https://runtime.invalid' || url.search) throw new TaskDependencyError('INVALID_DEPENDENCY_FILES', 'A stylesheet dependency is outside its fixed source');
          const relative = decodeURIComponent(url.pathname.slice(1));
          validateRuntimeDependencyFiles([relative]);
          if (!selected.has(relative)) { selected.add(relative); extra.push(relative); }
        }
        if (!extra.length) continue;
        files = validateRuntimeDependencyFiles([...files, ...extra]);
        stylesheets.push(...extra.filter(file => /\.css$/i.test(file)));
        if (source.provider === 'enterprise-git') await input.git!.materialize(source, rawDir, extra, input.signal);
        else if (source.provider === 'static-web') await input.web!.materialize(source, rawDir, extra, input.signal);
        // Vela pulls the complete fixed package; only the closure is retained.
      }
      const acquired = await bindTaskDependency(input.cwd, rawRoot, files);
      if (prior && acquired.digest !== prior.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Recovered resource bytes do not match the task lock');
      selectedDir = await mkdtemp(path.join(namespace, 'selected-'));
      for (const file of acquired.files) {
        checkCanceled();
        const from = path.join(rawDir, file.path);
        const bytes = await readFile(from);
        verifyDependencyBytes(`${rawRoot}/${file.path}`, bytes, [acquired]);
        const target = path.join(selectedDir, file.path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, bytes, { flag: 'wx', mode: (await stat(from)).mode & 0o777 });
      }
      if (prior && existing) {
        await verifyRemaining(prior);
        previousDir = await mkdtemp(path.join(namespace, 'repair-'));
        await renameResourceDirectory(finalDir, path.join(previousDir, 'previous'));
        previousMoved = true;
      }
      await renameResourceDirectory(selectedDir, finalDir);
      ownsFinal = true;
      selectedDir = undefined;
      const bound = await bindTaskDependency(input.cwd, root, files);
      if (bound.digest !== acquired.digest) throw new TaskDependencyError('DEPENDENCY_CHANGED', 'Resource changed while committing its snapshot');
      await head();
      await authority.recheck();
      checkCanceled();
      const binding: TaskDependencyBinding = prior
        ? requestedFiles && !prior.requestedFiles ? { ...prior, requestedFiles } : prior
        : { ...bound, source, ...(requestedFiles ? { requestedFiles } : {}) };
      await input.retain(binding, authority.assertIdentity);
      retained = true;
      return binding;
    } catch (error) {
      checkCanceled();
      if (error instanceof TaskDependencyError) throw error;
      throw new TaskDependencyError('DEPENDENCY_SOURCE_UNAVAILABLE', 'The authorized resource could not be prepared; task source files were retained');
    } finally {
      if (rawDir) await rm(rawDir, { recursive: true, force: true });
      if (selectedDir) await rm(selectedDir, { recursive: true, force: true });
      if (ownsFinal && !retained) await rm(path.join(input.cwd, root), { recursive: true, force: true });
      if (previousDir) {
        if (previousMoved && !retained) await renameResourceDirectory(path.join(previousDir, 'previous'), path.join(input.cwd, root));
        await rm(previousDir, { recursive: true, force: true });
      }
    }
  });
}
