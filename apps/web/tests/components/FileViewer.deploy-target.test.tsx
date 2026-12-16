// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { FileViewer } from '../../src/components/FileViewer';
import { CLOUDFLARE_PAGES_PROVIDER_ID, deployProjectFile } from '../../src/providers/registry';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('HTML sharing and deployment targets', () => {
  it('opens project sharing without offering third-party deployment or deploying on open', async () => {
    const requests = vi.fn(async () => Response.json({ deployments: [], publication: null }));
    vi.stubGlobal('fetch', requests);
    render(<FileViewer projectId="project-1" projectKind="prototype"
      file={{ name: 'index.html', path: 'index.html', type: 'file', size: 1024, mtime: 1, kind: 'html', mime: 'text/html' }}
      liveHtml="<html><body><h1>Hello</h1></body></html>" />);
    fireEvent.click(screen.getByRole('button', { name: 'Share' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('tab', { name: 'Share Link' })).toBeTruthy();
    expect(within(dialog).queryByText(/deploy to cloudflare pages/i)).toBeNull();
    expect(requests).not.toHaveBeenCalledWith('/api/projects/project-1/deploy', expect.anything());
  });

  // The daemon owns the production default. The transport must forward
  // explicit choices unchanged and leave the target absent otherwise.
  it.each([undefined, 'preview', 'production'] as const)('forwards target %s to Cloudflare Pages', async target => {
    const request = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ target: target ?? 'production', status: 'ready' }));
    vi.stubGlobal('fetch', request);
    await deployProjectFile('project-1', 'index.html', CLOUDFLARE_PAGES_PROVIDER_ID, undefined, target);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe('/api/projects/project-1/deploy');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      fileName: 'index.html', providerId: 'cloudflare-pages', ...(target ? { target } : {}),
    });
  });
});
