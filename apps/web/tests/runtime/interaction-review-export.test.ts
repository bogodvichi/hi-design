import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportProjectAsAxureZip } from '../../src/runtime/axure-export';
import { fetchProjectFiles, fetchProjectFileText } from '../../src/providers/registry';
import { readZipEntries } from '../../src/runtime/zip-reader';
import type { ProjectFile } from '../../src/types';
import { GET as getPreviewNavigationStyles } from '../../app/review-navigation.css/route';

vi.mock('../../src/providers/registry', () => ({
  fetchProjectFiles: vi.fn(),
  fetchProjectFileText: vi.fn(),
  fetchProjectFileBase64: vi.fn(),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const publicAssets = new URL('../../public/', import.meta.url);

describe('task interaction review export', () => {
  it.each([false, true])('packages intact HTML with navigation only when there are multiple pages (%s)', async (multiPage) => {
    const files: Record<string, string> = {
      'design/index.html': '<link rel="stylesheet" href="../style.css"><button id="local">Try it</button>',
      'style.css': 'button { color: red }',
    };
    if (multiPage) files['design/details.html'] = '<a href="./index.html#local">Home</a>';
    vi.mocked(fetchProjectFiles).mockResolvedValue(Object.keys(files).map(path => ({
      name: path, path, mime: 'text/plain', type: 'file',
    } as ProjectFile)));
    vi.mocked(fetchProjectFileText).mockImplementation(async (_project, path) => files[path] ?? null);

    const fetchAsset = vi.fn(async (path: string) => {
      if (path === '/review-navigation.css') {
        return getPreviewNavigationStyles();
      }
      if (!['/axure-prototype/interaction-player.html', '/axure-prototype/data/document.js'].includes(path)) {
        return new Response(null, { status: 404 });
      }
      return new Response(await readFile(new URL(path.slice(1), publicAssets), 'utf8'));
    });
    vi.stubGlobal('fetch', fetchAsset);
    const result = await exportProjectAsAxureZip({
      projectId: 'task', returnBlob: true, interactionReview: { entryFile: 'design/index.html' },
    });
    expect(result.ok).toBe(true);
    if (!result.ok || !result.blob) throw new Error('Missing review archive');
    const zip = await readZipEntries(result.blob);
    const read = (path: string) => new TextDecoder().decode(zip.get(path));
    expect(read('index.html')).toContain('id="mainFrame"');
    expect(read('start.html')).toBe(read('index.html'));
    expect(read('data/document.js')).toContain('webresources/design/');
    expect([...zip.keys()]).not.toContain('webresources/design/index.html');
    const entry = [...zip.keys()].find(path => path.startsWith('webresources/design/index'))!;
    expect(read(entry)).toBe(files['design/index.html']);
    expect(read('webresources/style.css')).toBe(files['style.css']);
    expect(read('index.html').includes('id="sidebarList"')).toBe(multiPage);
    if (multiPage) {
      expect(read('index.html')).toMatch(/\[data-preview-page-sidebar\] \{[^}]*background: #000/);
      expect(read('index.html')).toContain('mountPreviewNavigation(data.files, data.overview, select, false)');
      expect(read('webresources/design/details.html')).toContain(`./${entry.split('/').pop()}#local`);
    }
    expect(fetchAsset).toHaveBeenCalledTimes(multiPage ? 3 : 2);
  });
});
