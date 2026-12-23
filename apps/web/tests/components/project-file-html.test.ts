import { describe, expect, it } from 'vitest';
import type { ProjectFile } from '../../src/types';
import {
  isCompiledOutputHtmlPath,
  isHiddenSourceHtmlPath,
  isProjectHtmlFile,
} from '../../src/components/project-file-html';

describe('isProjectHtmlFile', () => {
  it('uses the path fallback when a file has no mime metadata', () => {
    const file = {
      name: 'index.html',
      kind: 'text',
      size: 1,
      mtime: 1,
    } as unknown as ProjectFile;

    expect(isProjectHtmlFile(file)).toBe(true);
  });

  it('normalizes mime parameters', () => {
    const file = {
      name: 'design',
      path: 'design',
      kind: 'text',
      mime: 'text/html; charset=utf-8',
      size: 1,
      mtime: 1,
    } as ProjectFile;

    expect(isProjectHtmlFile(file)).toBe(true);
  });
});

describe('isCompiledOutputHtmlPath', () => {
  it('accepts HTML deliverables directly under the task root preview-dist', () => {
    expect(isCompiledOutputHtmlPath('preview-dist/index.html')).toBe(true);
    expect(isCompiledOutputHtmlPath('preview-dist\\index.html')).toBe(true);
    expect(isCompiledOutputHtmlPath('preview-dist/pages/about.htm')).toBe(true);
    expect(isCompiledOutputHtmlPath('preview-dist/deck.xhtml')).toBe(true);
  });

  it('rejects output directories the daemon does not treat as deliverables', () => {
    expect(isCompiledOutputHtmlPath('dist/index.html')).toBe(false);
    expect(isCompiledOutputHtmlPath('build/index.html')).toBe(false);
    expect(isCompiledOutputHtmlPath('app/preview-dist/index.html')).toBe(false);
    expect(isCompiledOutputHtmlPath('preview-dist')).toBe(false);
  });

  it('rejects non-HTML files and paths that climb out of the directory', () => {
    expect(isCompiledOutputHtmlPath('preview-dist/app.js')).toBe(false);
    expect(isCompiledOutputHtmlPath('preview-dist/index.html.map')).toBe(false);
    expect(isCompiledOutputHtmlPath('preview-dist/../index.html')).toBe(false);
    expect(isCompiledOutputHtmlPath('./preview-dist/index.html')).toBe(false);
    expect(isCompiledOutputHtmlPath('')).toBe(false);
    expect(isCompiledOutputHtmlPath(null)).toBe(false);
    expect(isCompiledOutputHtmlPath(undefined)).toBe(false);
  });
});

describe('isHiddenSourceHtmlPath', () => {
  it('hides HTML beneath src or source directories', () => {
    expect(isHiddenSourceHtmlPath('src/index.html')).toBe(true);
    expect(isHiddenSourceHtmlPath('source/index.html')).toBe(true);
    expect(isHiddenSourceHtmlPath('pages/src/detail.html')).toBe(true);
    expect(isHiddenSourceHtmlPath('src\\pages\\detail.htm')).toBe(true);
    expect(isHiddenSourceHtmlPath('SRC/Pages/INDEX.XHTML')).toBe(true);
  });

  it('keeps root HTML and non-HTML files visible', () => {
    expect(isHiddenSourceHtmlPath('index.html')).toBe(false);
    expect(isHiddenSourceHtmlPath('src/app.js')).toBe(false);
    expect(isHiddenSourceHtmlPath('src')).toBe(false);
    expect(isHiddenSourceHtmlPath('')).toBe(false);
    expect(isHiddenSourceHtmlPath(null)).toBe(false);
    expect(isHiddenSourceHtmlPath(undefined)).toBe(false);
  });

  it('keeps HTML in compiled output directories even when they contain a source-named subtree', () => {
    expect(isHiddenSourceHtmlPath('dist/src/index.html')).toBe(false);
    expect(isHiddenSourceHtmlPath('preview-dist/source/detail.html')).toBe(false);
    expect(isHiddenSourceHtmlPath('pages/out/src/deck.xhtml')).toBe(false);
  });
});
