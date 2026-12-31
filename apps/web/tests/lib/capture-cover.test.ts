// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@open-design/host', () => ({
  isOpenDesignHostAvailable: () => true,
}));

import { captureCoverForEditedHtml, captureProjectCover, communityCoverFields } from '../../src/lib/capture-cover';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('community covers', () => {
  it('leaves capture to the desktop exporter when available', async () => {
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    expect(await communityCoverFields('task', 'index.html', {})).toEqual({});
    expect(request).not.toHaveBeenCalled();
  });

  it('captures the top 675 source rows directly into an 800 × 450 canvas', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:preview', revokeObjectURL: vi.fn() });
    vi.stubGlobal('Image', class {
      onload?: () => void;
      set src(_url: string) { this.onload?.(); }
    });
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      { drawImage, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D,
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(callback => callback(new Blob()));
    const result = captureProjectCover('<h1>Page</h1>', 'community');
    document.querySelector('iframe')!.dispatchEvent(new Event('load'));
    await vi.advanceTimersByTimeAsync(300);
    expect(await result).toBeInstanceOf(Blob);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1200, 675, 0, 0, 800, 450);
  });
});

describe('captureCoverForEditedHtml', () => {
  it('asks the daemon to render the exact HTML file that was edited', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: { coverDigest: 'digest-1' } }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const digest = await captureCoverForEditedHtml(
      'project-1',
      '<h1>edited</h1>',
      'pages/edited.html',
    );

    expect(digest).toBe('digest-1');
    // Without ?file=, the daemon falls back to metadata.entryFile (or the
    // first HTML alphabetically), which can be a different page than the one
    // the user just edited.
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects/project-1/cover/generate?file=pages%2Fedited.html',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('keeps workspace identity headers on the regenerate request', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ data: { coverDigest: 'digest-2' } }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await captureCoverForEditedHtml('project-1', '<h1>edited</h1>', 'index.html', {
      headers: { 'x-od-workspace-id': 'workspace-1' },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/projects/project-1/cover/generate?file=index.html',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-od-workspace-id': 'workspace-1' }),
      }),
    );
  });
});
