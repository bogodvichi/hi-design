import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCombinedPreviewAssetIndex } from '../../src/components/git-context-preview-assets';
import {
  inlinePreviewAssets,
  inlineRelativeAssets,
  type PreviewAssetAccess,
} from '../../src/components/project-preview-assets';

function mixedAccess(options: {
  taskPaths: string[];
  gitContextPaths: string[];
  caseInsensitivePaths?: boolean;
  rewriteAll?: boolean;
  contents?: Record<string, string>;
}): PreviewAssetAccess & { fetched: string[]; urls: string[] } {
  const index = createCombinedPreviewAssetIndex({
    taskPaths: options.taskPaths,
    gitContextPaths: options.gitContextPaths,
    caseInsensitivePaths: options.caseInsensitivePaths ?? false,
  });
  const fetched: string[] = [];
  const urls: string[] = [];
  const access: PreviewAssetAccess & { fetched: string[]; urls: string[] } = {
    paths: index.paths,
    resolve: index.resolve,
    urlFor: (resolution) => {
      const url = `/${resolution.source}/${resolution.path}`;
      urls.push(url);
      return url;
    },
    fetchText: async (resolution) => {
      fetched.push(`${resolution.source}:${resolution.path}`);
      return options.contents?.[`${resolution.source}:${resolution.path}`]
        ?? `${resolution.source} ${resolution.path}`;
    },
    rewriteAll: options.rewriteAll ?? false,
    fetched,
    urls,
  };
  return access;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('inlinePreviewAssets', () => {
  it('mixes task and runner CSS/JS while task paths win', async () => {
    const access = mixedAccess({
      taskPaths: ['assets/app.css', 'assets/app.js'],
      gitContextPaths: ['assets/app.css', 'assets/app.js', 'assets/runner.css', 'assets/runner.js'],
      contents: {
        'task:assets/app.css': '.task { color: black; }',
        'task:assets/app.js': 'window.task = true;',
        'git-context:assets/runner.css': '.runner { color: blue; }',
        'git-context:assets/runner.js': 'window.runner = true;',
      },
    });
    const html = [
      '<link rel="stylesheet" href="../assets/app.css">',
      '<link rel="stylesheet" href="../assets/runner.css">',
      '<script src="../assets/app.js"></script>',
      '<script src="../assets/runner.js"></script>',
    ].join('\n');

    const result = await inlinePreviewAssets(html, 'pages/index.html', access);

    expect(result).toContain('.task { color: black; }');
    expect(result).toContain('.runner { color: blue; }');
    expect(result).toContain('window.task = true;');
    expect(result).toContain('window.runner = true;');
    expect(access.fetched).toEqual([
      'task:assets/app.css',
      'git-context:assets/runner.css',
      'task:assets/app.js',
      'git-context:assets/runner.js',
    ]);
  });

  it('never fetches a runner copy shadowed by a task path', async () => {
    const access = mixedAccess({
      taskPaths: ['assets/App.css', 'assets/App.js'],
      gitContextPaths: ['assets/app.css', 'assets/app.js'],
      caseInsensitivePaths: true,
    });
    const html = [
      '<link rel="stylesheet" href="../assets/app.css">',
      '<script src="../assets/app.js"></script>',
    ].join('\n');

    await inlinePreviewAssets(html, 'pages/index.html', access);

    expect(access.fetched).toEqual(['task:assets/App.css', 'task:assets/App.js']);
    expect(access.fetched.some((path) => path.startsWith('git-context:'))).toBe(false);
  });

  it('resolves root-relative resources against combined membership', async () => {
    const access = mixedAccess({
      taskPaths: ['assets/task.css'],
      gitContextPaths: ['assets/runner.css'],
      contents: {
        'task:assets/task.css': '.task {}',
        'git-context:assets/runner.css': '.runner {}',
      },
    });
    const html = [
      '<link rel="stylesheet" href="/assets/task.css">',
      '<link rel="stylesheet" href="/assets/runner.css">',
    ].join('\n');

    const result = await inlinePreviewAssets(html, 'pages/index.html', access);

    expect(result).toContain('.task {}');
    expect(result).toContain('.runner {}');
    expect(access.fetched).toEqual(['task:assets/task.css', 'git-context:assets/runner.css']);
  });

  it('rewrites every confirmed resource to the winning source URL', async () => {
    const access = mixedAccess({
      taskPaths: ['assets/App.css', 'images/task.png'],
      gitContextPaths: ['assets/app.css', 'images/task.png', 'images/runner.png'],
      caseInsensitivePaths: true,
      rewriteAll: true,
    });
    const html = [
      '<img src="../assets/app.css">',
      '<img src="../images/task.png?v=2">',
      '<img src="/images/runner.png#hero">',
      '<img src="../images/missing.png">',
    ].join('\n');

    const result = await inlinePreviewAssets(html, 'pages/index.html', access);

    expect(result).toContain('src="/task/assets/App.css"');
    expect(result).toContain('src="/task/images/task.png?v=2"');
    expect(result).toContain('src="/git-context/images/runner.png#hero"');
    expect(result).toContain('src="../images/missing.png"');
  });
});

describe('inlineRelativeAssets', () => {
  it('keeps the task-only positional API compatible', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('/api/projects/project-1/raw/assets/app.css');
      return new Response('.task { color: black; }', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await inlineRelativeAssets(
      '<link rel="stylesheet" href="assets/app.css">',
      'project-1',
      'index.html',
      new Set(['index.html', 'assets/app.css']),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toContain('<style data-od-inline-asset="assets/app.css">');
    expect(result).toContain('.task { color: black; }');
  });
});
