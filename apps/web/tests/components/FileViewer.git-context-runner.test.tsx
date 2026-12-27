// @vitest-environment jsdom

// A repository page is an ordinary HtmlViewer page whose bytes live in the
// task's Git runner. These regressions pin the four things that make it
// ordinary (read, asset ownership, base href, editing) and the one thing that
// makes it different (nothing is written to the task directory by the viewer;
// the daemon writes the runner/task pair).

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileViewer } from '../../src/components/FileViewer';
import { gitContextFileToWorkspaceFile } from '../../src/components/design-files/gitContextFiles';
import { emptyManualEditStyles, type ManualEditTarget } from '../../src/edit-mode/types';
import type { ProjectFile } from '../../src/types';

const PAGE = 'docs/home.html';
const RUNNER_HTML = [
  '<!doctype html><html><head>',
  '<link rel="stylesheet" href="theme.css">',
  '<script src="app.js"></script>',
  '</head><body>',
  '<main data-od-id="hero">Hero</main>',
  '<img src="logo.png" alt="">',
  '</body></html>',
].join('');
const RUNNER_ASSET_PATHS = [PAGE, 'docs/theme.css', 'docs/app.js', 'docs/logo.png'];

interface FetchCall {
  url: string;
  method: string;
  body: string | null;
}

function runnerPage() {
  return gitContextFileToWorkspaceFile({
    relativePath: PAGE,
    name: 'home.html',
    size: RUNNER_HTML.length,
    mtime: 1710000000,
  });
}

function taskFile(name: string): ProjectFile {
  return {
    name,
    path: name,
    type: 'file',
    size: 12,
    mtime: 1710000000,
    kind: 'text',
    mime: 'text/css',
  };
}

function heroTarget(): ManualEditTarget {
  return {
    id: 'hero',
    kind: 'text',
    label: 'Hero',
    tagName: 'main',
    className: '',
    text: 'Hero',
    rect: { x: 24, y: 24, width: 160, height: 48 },
    fields: { text: 'Hero' },
    attributes: { 'data-od-id': 'hero' },
    styles: emptyManualEditStyles(),
    isLayoutContainer: false,
    outerHtml: '<main data-od-id="hero">Hero</main>',
  };
}

describe('FileViewer repository (runner) pages', () => {
  let calls: FetchCall[];
  let putResponder: (() => Response) | null;

  beforeEach(() => {
    calls = [];
    putResponder = null;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? init.body : null,
      });
      if (method === 'PUT' && url.includes('/git-context/files/')) {
        return putResponder?.() ?? Response.json({
          relativePath: PAGE,
          size: RUNNER_HTML.length,
          mtime: 1710000001,
          revision: 'rev-2',
        });
      }
      if (url.includes('/git-context/raw/docs/home.html')) {
        return new Response(RUNNER_HTML, {
          status: 200,
          headers: { 'Content-Type': 'text/html', 'X-OD-Git-Context-Revision': 'rev-1' },
        });
      }
      if (url.includes('/git-context/raw/docs/theme.css')) {
        return new Response('/* runner-theme */', { status: 200, headers: { 'Content-Type': 'text/css' } });
      }
      if (url.includes('/git-context/raw/docs/app.js')) {
        return new Response('/* runner-app */', { status: 200, headers: { 'Content-Type': 'text/javascript' } });
      }
      if (url.includes('/raw/docs/theme.css')) {
        return new Response('/* task-theme */', { status: 200, headers: { 'Content-Type': 'text/css' } });
      }
      if (/\/api\/projects\/[^/]+\/files$/u.test(url)) {
        return Response.json({ files: [taskFile('docs/theme.css')] });
      }
      return Response.json({ deployments: [], versions: [] });
    }));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function renderRunnerPage(overrides: { onFileSaved?: () => void } = {}) {
    return render(
      <FileViewer
        projectId="project-1"
        projectKind="prototype"
        file={runnerPage()}
        gitContextAssetPaths={RUNNER_ASSET_PATHS}
        gitContextCaseInsensitivePaths={false}
        onFileSaved={overrides.onFileSaved}
      />,
    );
  }

  async function previewFrame(): Promise<HTMLIFrameElement> {
    return waitFor(() => {
      const node = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      if (!node.contentWindow) throw new Error('Preview frame not ready');
      return node;
    });
  }

  async function enterManualEditMode() {
    const initialFrame = await previewFrame();
    const postMessageSpy = vi.spyOn(initialFrame.contentWindow!, 'postMessage');
    fireEvent.click(screen.getByTestId('manual-edit-mode-toggle'));
    const captureRequest = postMessageSpy.mock.calls
      .map(([value]) => value)
      .find((value) => (
        typeof value === 'object'
        && value !== null
        && (value as { type?: unknown }).type === 'od:preview-runtime-state-capture'
      )) as { type: string; id: string } | undefined;
    if (captureRequest) {
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          data: {
            type: 'od:preview-runtime-state-captured',
            id: captureRequest.id,
            state: { version: 1, hash: '', htmlAttrs: {}, bodyAttrs: {}, entries: [] },
          },
          source: initialFrame.contentWindow,
        }));
      });
    }
    await waitFor(() => {
      expect(screen.getByTestId('manual-edit-mode-toggle').getAttribute('aria-pressed')).toBe('true');
    });
  }

  async function selectHeroTarget() {
    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'od-edit-select', target: heroTarget() },
        source: frame.contentWindow,
      }));
    });
    await waitFor(() => {
      expect(document.querySelector('.manual-edit-right')).not.toBeNull();
    });
    return document.querySelector<HTMLTextAreaElement>('.manual-edit-right textarea')!;
  }

  it('reads the page from the runner route and never from the task raw route', async () => {
    renderRunnerPage();
    const frame = await previewFrame();

    await waitFor(() => {
      expect(frame.srcdoc).toContain('data-od-id="hero"');
    });

    expect(calls.some((call) => call.url.includes('/git-context/raw/docs/home.html'))).toBe(true);
    expect(calls.some((call) => call.url.includes('/api/projects/project-1/raw/docs/home.html'))).toBe(false);
    // The srcDoc base resolves relative assets against the runner directory.
    expect(frame.srcdoc).toContain('/api/projects/project-1/git-context/raw/docs/');
  });

  it('opens a loaded repository page fullscreen without enabling task-only actions', async () => {
    render(<FileViewer projectId="project-1" projectKind="prototype" file={runnerPage()}
      gitContextAssetPaths={RUNNER_ASSET_PATHS} onManualEditExitHandlerChange={() => {}} />);
    const present = screen.getByRole('button', { name: 'Fullscreen preview' });
    expect(present).toBeDisabled();
    const frame = await previewFrame();
    await waitFor(() => expect(frame.srcdoc).toContain('data-od-id="hero"'));
    expect(present).toBeEnabled();
    fireEvent.click(present);

    const dialog = screen.getByRole('dialog');
    const fullscreen = within(dialog).getByTitle('present') as HTMLIFrameElement;
    expect(fullscreen.srcdoc).toContain('data-od-id="hero"');
    expect(fullscreen.srcdoc).toContain('/git-context/raw/docs/');
    expect(within(dialog).getByRole('button', { name: 'Share' })).toBeDisabled();
    fireEvent.click(within(dialog).getByTestId('present-exit'));
    expect(dialog).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: 'Fullscreen preview' })).toBeEnabled();
    for (const name of ['Open in browser', 'Export', 'Review', 'Push to Pixso', 'Version history']) {
      expect(screen.queryByRole('menuitem', { name })).toBeNull();
    }
  });

  it('lets a task-directory asset win and fills the gaps from the runner', async () => {
    renderRunnerPage();
    const frame = await previewFrame();

    await waitFor(() => {
      expect(frame.srcdoc).toContain('/* task-theme */');
    });

    // The shadowed runner stylesheet is never requested.
    expect(calls.some((call) => call.url.includes('/git-context/raw/docs/theme.css'))).toBe(false);
    expect(frame.srcdoc).not.toContain('/* runner-theme */');
    // A path only the runner owns still resolves through the runner.
    expect(frame.srcdoc).toContain('/* runner-app */');
    expect(frame.srcdoc).toContain('/api/projects/project-1/git-context/raw/docs/logo.png');
  });

  it('saves a manual edit through the runner pair write and refreshes the workspace', async () => {
    const onFileSaved = vi.fn();
    renderRunnerPage({ onFileSaved });
    await enterManualEditMode();
    const textarea = await selectHeroTarget();

    vi.useFakeTimers();
    try {
      fireEvent.change(textarea, { target: { value: 'Updated hero' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    } finally {
      vi.useRealTimers();
    }

    const put = calls.find((call) => call.method === 'PUT' && call.url.includes('/git-context/files/docs/home.html'));
    expect(put).toBeTruthy();
    const request = JSON.parse(put!.body!) as { content: string; expectedRevision?: string };
    expect(request.content).toContain('Updated hero');
    // The page is edited against the state it was opened with, so the write
    // carries no revision for the daemon to reject.
    expect(request.expectedRevision).toBeUndefined();
    // The viewer never writes the task directory itself; the daemon pairs it.
    expect(calls.some((call) => call.method === 'POST' && /\/api\/projects\/project-1\/files$/u.test(call.url))).toBe(false);
    await waitFor(() => {
      expect(onFileSaved).toHaveBeenCalled();
    });
  });

  it('never reports a repository change as an edit conflict', async () => {
    putResponder = () => new Response(
      JSON.stringify({ error: { code: 'GIT_CONTEXT_FILE_CHANGED' } }),
      { status: 409, headers: { 'Content-Type': 'application/json' } },
    );
    renderRunnerPage();
    await enterManualEditMode();
    const textarea = await selectHeroTarget();

    vi.useFakeTimers();
    try {
      fireEvent.change(textarea, { target: { value: 'Updated hero' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    } finally {
      vi.useRealTimers();
    }

    const put = calls.find((call) => call.method === 'PUT' && call.url.includes('/git-context/files/docs/home.html'));
    expect(put).toBeTruthy();
    expect(JSON.parse(put!.body!) as { expectedRevision?: string }).not.toHaveProperty('expectedRevision');
    // Even a daemon that still answers a revision conflict cannot surface the
    // "the repository changed while you were editing" copy.
    expect(screen.queryByText(/changed while you were editing/i)).toBeNull();
    expect(textarea.value).toBe('Updated hero');
  });
});
