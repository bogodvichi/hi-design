import { describe, expect, it } from 'vitest';

import { createCombinedPreviewAssetIndex } from '../../src/components/git-context-preview-assets';

describe('createCombinedPreviewAssetIndex', () => {
  it('prefers a task path over the same runner path', () => {
    const index = createCombinedPreviewAssetIndex({
      taskPaths: ['pages/index.html', 'assets/app.css'],
      gitContextPaths: ['pages/index.html', 'assets/app.css', 'assets/logo.svg'],
      caseInsensitivePaths: false,
    });

    expect(index.resolve('assets/app.css')).toEqual({ path: 'assets/app.css', source: 'task' });
    expect(index.resolve('assets/logo.svg')).toEqual({ path: 'assets/logo.svg', source: 'git-context' });
    expect([...index.paths]).toEqual(['pages/index.html', 'assets/app.css', 'assets/logo.svg']);
  });

  it('keeps distinct paths when matching is case-sensitive', () => {
    const index = createCombinedPreviewAssetIndex({
      taskPaths: ['assets/App.css'],
      gitContextPaths: ['assets/app.css'],
      caseInsensitivePaths: false,
    });

    expect(index.resolve('assets/app.css')).toEqual({ path: 'assets/app.css', source: 'git-context' });
    expect(index.paths.has('assets/App.css')).toBe(true);
    expect(index.paths.has('assets/app.css')).toBe(true);
  });

  it('lets the task path win across casing on case-insensitive filesystems', () => {
    const index = createCombinedPreviewAssetIndex({
      taskPaths: ['assets/App.css'],
      gitContextPaths: ['assets/app.css', 'assets/Runner.css'],
      caseInsensitivePaths: true,
    });

    expect(index.resolve('assets/app.css')).toEqual({ path: 'assets/App.css', source: 'task' });
    expect(index.resolve('ASSETS/RUNNER.CSS')).toEqual({
      path: 'assets/Runner.css',
      source: 'git-context',
    });
    expect([...index.paths]).toEqual(['assets/App.css', 'assets/Runner.css']);
    expect(index.paths.size).toBe(2);
  });

  it('normalizes Windows separators for membership and resolution', () => {
    const index = createCombinedPreviewAssetIndex({
      taskPaths: ['pages\\index.html'],
      gitContextPaths: ['pages/index.html', 'assets\\logo.svg'],
      caseInsensitivePaths: true,
    });

    expect(index.resolve('pages/index.html')).toEqual({ path: 'pages\\index.html', source: 'task' });
    expect(index.paths.has('assets/logo.svg')).toBe(true);
  });

  it('never resolves preview-dist repository pages from repository context', () => {
    const index = createCombinedPreviewAssetIndex({
      taskPaths: ['preview-dist/task-copy.html'],
      gitContextPaths: [
        'preview-dist/index.html',
        'pages/preview-dist/detail.HTM',
        'preview-dist/assets/app.js',
        'pages/home.html',
      ],
      caseInsensitivePaths: false,
    });

    expect(index.resolve('preview-dist/index.html')).toBeNull();
    expect(index.resolve('pages/preview-dist/detail.HTM')).toBeNull();
    expect(index.resolve('preview-dist/assets/app.js')).toEqual({
      path: 'preview-dist/assets/app.js',
      source: 'git-context',
    });
    expect(index.resolve('pages/home.html')).toEqual({
      path: 'pages/home.html',
      source: 'git-context',
    });
    expect(index.resolve('preview-dist/task-copy.html')).toEqual({
      path: 'preview-dist/task-copy.html',
      source: 'task',
    });
  });
});
