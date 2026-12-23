import type { TaskDependencyBinding } from '@open-design/contracts';
import { acquireTaskDependency, type AcquireTaskDependencyOptions } from './acquire-task-dependency.js';
import { dependencyForPath, TaskDependencyError } from './task-dependencies.js';

/** A missing registered cache may be restored with read authority alone.
 * This does not register resources, update a task, or adopt an author's grant. */
export async function withTaskDependencyRecovery<T>(input: {
  cwd: string;
  name: string;
  dependencies?: readonly TaskDependencyBinding[];
  currentBindings: () => readonly TaskDependencyBinding[] | null;
  access: AcquireTaskDependencyOptions['access'];
  git: AcquireTaskDependencyOptions['git'];
  web?: AcquireTaskDependencyOptions['web'];
  signal?: AbortSignal;
}, read: () => Promise<T>): Promise<T> {
  try { return await read(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const binding = dependencyForPath(input.name, input.dependencies);
    if (binding?.kind !== 'runtime' || !binding.source
      || !binding.files.some(file => `${binding.root}/${file.path}` === input.name)) throw error;
    const unchanged = () => {
      const current = input.currentBindings()?.find(item => item.root === binding.root);
      if (!current || JSON.stringify(current) !== JSON.stringify(binding)) {
        throw new TaskDependencyError('DEPENDENCY_CHANGED', 'The task runtime binding changed during recovery');
      }
    };
    unchanged();
    await acquireTaskDependency({
      cwd: input.cwd, source: binding.source,
      // The original selection determines the directory. Acquisition verifies the full pinned CSS closure.
      files: binding.requestedFiles ?? binding.files.map(file => file.path),
      access: input.access, ...(input.git ? { git: input.git } : {}),
      ...(input.web ? { web: input.web } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      readBindings: () => { unchanged(); return input.currentBindings()!; },
      retain: (_binding, assertIdentity) => { assertIdentity(); unchanged(); },
    });
    return await read();
  }
}
