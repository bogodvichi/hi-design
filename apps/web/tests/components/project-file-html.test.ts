import { describe, expect, it } from 'vitest';
import type { ProjectFile } from '../../src/types';
import {
  isCompiledOutputHtmlPath,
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
