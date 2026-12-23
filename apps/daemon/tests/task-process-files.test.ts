import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { newTaskProcessFiles, snapshotTaskProcessFiles } from '../src/task-process-files.js';

it('records only new ordinary process files outside generated outputs and dependencies', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'task-process-files-'));
  try {
    await mkdir(path.join(root, 'existing'), { recursive: true });
    await writeFile(path.join(root, 'existing/config.js'), 'module.exports = "before";');
    const before = await snapshotTaskProcessFiles(root);

    await writeFile(path.join(root, 'existing/config.js'), 'module.exports = "after";');
    await mkdir(path.join(root, 'generated'), { recursive: true });
    await mkdir(path.join(root, 'scripts'), { recursive: true });
    await writeFile(path.join(root, 'generated/export.config.js'), 'module.exports = {};');
    await writeFile(path.join(root, 'scripts/mock.cjs'), 'module.exports = {};');

    await mkdir(path.join(root, 'dist'), { recursive: true });
    await writeFile(path.join(root, 'dist/bundle.js'), '');
    await mkdir(path.join(root, 'preview-dist'), { recursive: true });
    await writeFile(path.join(root, 'preview-dist/index.html'), '<main></main>');
    await mkdir(path.join(root, 'coverage'), { recursive: true });
    await writeFile(path.join(root, 'coverage/lcov.info'), '');
    await mkdir(path.join(root, 'node_modules/pkg'), { recursive: true });
    await writeFile(path.join(root, 'node_modules/pkg/index.js'), '');
    await mkdir(path.join(root, '.cache'), { recursive: true });
    await writeFile(path.join(root, '.cache/state.json'), '{}');
    await writeFile(path.join(root, '.env.local'), 'SECRET=hidden');

    await expect(newTaskProcessFiles(root, before)).resolves.toEqual([
      'generated/export.config.js',
      'scripts/mock.cjs',
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
