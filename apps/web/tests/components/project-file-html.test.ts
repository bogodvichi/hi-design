import { describe, expect, it } from 'vitest';
import type { ProjectFile } from '../../src/types';
import { isProjectHtmlFile } from '../../src/components/project-file-html';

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
