import { describe, expect, it } from 'vitest';

import { inferProjectFileKind } from '../../src/utils/project-file-kind';

describe('inferProjectFileKind', () => {
  it('keeps documents in the text bucket except build files', () => {
    expect(inferProjectFileKind('README.md')).toBe('text');
    expect(inferProjectFileKind('notes.txt')).toBe('text');
    expect(inferProjectFileKind('CMakeLists.txt')).toBe('code');
  });

  it('classifies common frontend source and config files as code', () => {
    const names = [
      'app.js',
      'module.mts',
      'runtime.cts',
      'styles.scss',
      'theme.less',
      'page.astro',
      'widget.svelte',
      'schema.prisma',
      'bundle.js.map',
      'events.ndjson',
      'yarn.lock',
      'bun.lock',
      'deno.lock',
      'service.proto',
      'service.yaml',
      'config.toml',
      '.editorconfig',
      '.env.local',
      'Dockerfile.dev',
      'Makefile',
      '.gitignore',
      'CODEOWNERS',
    ];

    for (const name of names) {
      expect(inferProjectFileKind(name), name).toBe('code');
    }

    expect(inferProjectFileKind('component.vue')).toBe('vue');
  });

  it('does not promote ordinary binaries to code', () => {
    expect(inferProjectFileKind('app.exe')).toBe('binary');
    expect(inferProjectFileKind('archive.tar.gz')).toBe('binary');
  });
});
