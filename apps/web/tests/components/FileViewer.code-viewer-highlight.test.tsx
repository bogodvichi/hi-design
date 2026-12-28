// @vitest-environment jsdom

import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { CodeWithLines, codeViewerLanguageForFile } from '../../src/components/FileViewer';

afterEach(cleanup);

describe('code viewer syntax highlighting', () => {
  it('highlights css source with shiki tokens', { timeout: 10000 }, async () => {
    const source = '.hero {\n  color: red;\n}';
    const { container } = render(<CodeWithLines text={source} lang="css" />);
    await waitFor(() => {
      expect(container.querySelector('.lines span')).toBeTruthy();
    }, { timeout: 10000 });
    expect(container.querySelector('.lines')?.textContent).toBe(source);
  });

  it('highlights vue single-file components including embedded sections', async () => {
    const source = [
      '<template>',
      '  <button class="btn">{{ label }}</button>',
      '</template>',
      '',
      '<script setup lang="ts">',
      'const label = "Save"',
      '</script>',
      '',
      '<style scoped>',
      '.btn { color: red; }',
      '</style>',
    ].join('\n');
    const { container } = render(<CodeWithLines text={source} lang="vue" />);
    await waitFor(() => {
      expect(container.querySelector('.lines span')).toBeTruthy();
    }, { timeout: 4500 });
    expect(container.querySelector('.lines')?.textContent).toBe(source);
  });

  it('highlights TypeScript source with shiki tokens', async () => {
    const source = 'const label: string = "Save";';
    const { container } = render(<CodeWithLines text={source} lang="typescript" />);
    await waitFor(() => {
      expect(container.querySelector('.lines span')).toBeTruthy();
    }, { timeout: 4500 });
    expect(container.querySelector('.lines')?.textContent).toBe(source);
  });

  it('highlights YAML from the expanded Shiki bundle', async () => {
    const source = 'service:\n  port: 7002\n  enabled: true';
    const { container } = render(<CodeWithLines text={source} lang="yaml" />);
    await waitFor(() => {
      expect(container.querySelector('.lines span')).toBeTruthy();
    }, { timeout: 4500 });
    expect(container.querySelector('.lines')?.textContent).toBe(source);
  });

  it('keeps plain rendering when no language is provided', () => {
    const { container } = render(<CodeWithLines text="plain text" />);
    expect(container.querySelector('.lines span')).toBeNull();
    expect(container.querySelector('.lines')?.textContent).toBe('plain text');
  });

  it('maps viewer file extensions to shiki languages', () => {
    expect(codeViewerLanguageForFile('page.html')).toBe('html');
    expect(codeViewerLanguageForFile('page.htm')).toBe('html');
    expect(codeViewerLanguageForFile('main.css')).toBe('css');
    expect(codeViewerLanguageForFile('tokens.SCSS')).toBe('scss');
    expect(codeViewerLanguageForFile('theme.sass')).toBe('sass');
    expect(codeViewerLanguageForFile('theme.less')).toBe('less');
    expect(codeViewerLanguageForFile('App.vue')).toBe('vue');
    expect(codeViewerLanguageForFile('index.js')).toBe('javascript');
    expect(codeViewerLanguageForFile('main.mjs')).toBe('javascript');
    expect(codeViewerLanguageForFile('legacy.cjs')).toBe('javascript');
    expect(codeViewerLanguageForFile('runtime.ts')).toBe('typescript');
    expect(codeViewerLanguageForFile('module.mts')).toBe('typescript');
    expect(codeViewerLanguageForFile('runtime.cts')).toBe('typescript');
    expect(codeViewerLanguageForFile('Button.jsx')).toBe('jsx');
    expect(codeViewerLanguageForFile('Button.tsx')).toBe('tsx');
    expect(codeViewerLanguageForFile('config.json')).toBe('json');
    expect(codeViewerLanguageForFile('service.yaml')).toBe('yaml');
    expect(codeViewerLanguageForFile('service.yml')).toBe('yaml');
    expect(codeViewerLanguageForFile('config.toml')).toBe('toml');
    expect(codeViewerLanguageForFile('.editorconfig')).toBe('ini');
    expect(codeViewerLanguageForFile('.env')).toBe('dotenv');
    expect(codeViewerLanguageForFile('.env.production')).toBe('dotenv');
    expect(codeViewerLanguageForFile('Dockerfile.dev')).toBe('dockerfile');
    expect(codeViewerLanguageForFile('GNUmakefile')).toBe('makefile');
    expect(codeViewerLanguageForFile('CMakeLists.txt')).toBe('cmake');
    expect(codeViewerLanguageForFile('.gitignore')).toBe('properties');
    expect(codeViewerLanguageForFile('.gitattributes')).toBe('properties');
    expect(codeViewerLanguageForFile('CODEOWNERS')).toBe('codeowners');
    expect(codeViewerLanguageForFile('post.mdx')).toBe('mdx');
    expect(codeViewerLanguageForFile('page.astro')).toBe('astro');
    expect(codeViewerLanguageForFile('Widget.svelte')).toBe('svelte');
    expect(codeViewerLanguageForFile('template.pug')).toBe('pug');
    expect(codeViewerLanguageForFile('template.hbs')).toBe('handlebars');
    expect(codeViewerLanguageForFile('schema.graphql')).toBe('graphql');
    expect(codeViewerLanguageForFile('schema.prisma')).toBe('prisma');
    expect(codeViewerLanguageForFile('service.proto')).toBe('proto');
    expect(codeViewerLanguageForFile('bundle.js.map')).toBe('json');
    expect(codeViewerLanguageForFile('events.ndjson')).toBe('jsonl');
    expect(codeViewerLanguageForFile('yarn.lock')).toBe('yaml');
    expect(codeViewerLanguageForFile('bun.lock')).toBe('jsonc');
    expect(codeViewerLanguageForFile('deno.lock')).toBe('json');
    expect(codeViewerLanguageForFile('app.log')).toBeNull();
  });
});
