import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { classifyOpenCodeExternalDirectoryDenial } from '../../src/runtimes/opencode-permissions.js';

describe('classifyOpenCodeExternalDirectoryDenial', () => {
  const runtimeDataDir = resolve('/platform-data');
  const daemonRuntimeRoot = resolve('/app/resources/app/prebundled/daemon');

  it('classifies the prebundled daemon root and its children as platform runtime', () => {
    expect(classifyOpenCodeExternalDirectoryDenial({
      deniedDirectory: daemonRuntimeRoot,
      runtimeDataDir,
      daemonRuntimeRoot,
    })).toBe('platform-runtime');

    expect(classifyOpenCodeExternalDirectoryDenial({
      deniedDirectory: join(daemonRuntimeRoot, 'dist'),
      runtimeDataDir,
      daemonRuntimeRoot,
    })).toBe('platform-runtime');
  });

  it('classifies linked runtime data separately', () => {
    expect(classifyOpenCodeExternalDirectoryDenial({
      deniedDirectory: join(runtimeDataDir, 'projects', 'task-1'),
      runtimeDataDir,
      daemonRuntimeRoot,
    })).toBe('platform-managed');
  });

  it('keeps unrelated external directories generic and ignores an unknown path', () => {
    expect(classifyOpenCodeExternalDirectoryDenial({
      deniedDirectory: resolve('/unlinked/reference'),
      runtimeDataDir,
      daemonRuntimeRoot,
    })).toBe('external');

    expect(classifyOpenCodeExternalDirectoryDenial({
      deniedDirectory: undefined,
      runtimeDataDir,
      daemonRuntimeRoot,
    })).toBe('external');
  });
});
