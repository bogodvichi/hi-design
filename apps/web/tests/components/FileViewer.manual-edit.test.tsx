// @vitest-environment jsdom

import { projectFileWriteContent } from '../helpers/project-file-write';
import { readFileSync } from 'node:fs';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { JSDOM } from 'jsdom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  FileViewer,
  cancelManualEditPendingStyleSnapshot,
} from '../../src/components/FileViewer';
import { buildManualEditBridge } from '../../src/edit-mode/bridge';
import { emptyManualEditStyles, type ManualEditTarget } from '../../src/edit-mode/types';
import type { ProjectFile } from '../../src/types';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('FileViewer manual edit regressions', () => {
  function clickManualTool(testId: string) {
    fireEvent.click(screen.getByTestId(testId));
  }

  async function previewFrame() {
    return waitFor(() => {
      const node = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      if (!node.contentWindow) throw new Error('Preview frame not ready');
      return node;
    });
  }

  async function enterManualEditMode() {
    const initialFrame = await previewFrame();
    const postMessageSpy = vi.spyOn(initialFrame.contentWindow!, 'postMessage');

    clickManualTool('manual-edit-mode-toggle');
    expect(document.querySelector('.manual-edit-right')).not.toBeNull();

    const captureRequest = postMessageSpy.mock.calls
      .map(([value]) => value)
      .find((value) => (
        typeof value === 'object' &&
        value !== null &&
        (value as { type?: unknown }).type === 'od:preview-runtime-state-capture'
      )) as { type: string; id: string } | undefined;
    if (captureRequest) {
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          data: {
            type: 'od:preview-runtime-state-captured',
            id: captureRequest.id,
            state: {
              version: 1,
              hash: '',
              htmlAttrs: {},
              bodyAttrs: {},
              entries: [],
            },
          },
          source: initialFrame.contentWindow,
        }));
      });
    }

    await waitFor(() => {
      expect(screen.getByTestId('manual-edit-mode-toggle').getAttribute('aria-pressed')).toBe('true');
      const activeFrame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      expect(activeFrame.getAttribute('data-od-active')).toBe('true');
      expect(activeFrame.getAttribute('data-od-render-mode')).toBe('srcdoc');
    });
  }

  async function hoverManualEditTarget(target = heroTarget()) {
    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'od-edit-hover', target },
        source: frame.contentWindow,
      }));
    });
    // Hover only surfaces the affordance; it must not select the target.
    await waitFor(() => {
      expect(screen.getByTestId('manual-edit-hover-open')).toBeTruthy();
    });
  }

  // Clicking the empty canvas is the gesture that opens the compact page card.
  async function clickManualEditBackground() {
    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'od-edit-background' },
        source: frame.contentWindow,
      }));
    });
    await waitFor(() => {
      expect(document.querySelector('.manual-edit-right')).not.toBeNull();
    });
  }

  // Hover only surfaces the "edit params" affordance; pinning the inspector to
  // a target now requires an explicit click (mirrors clicking that affordance
  // or a container/image body in the bridge).
  async function selectManualEditTarget(target = heroTarget()) {
    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'od-edit-select', target },
        source: frame.contentWindow,
      }));
    });
    await waitFor(() => {
      expect(document.querySelector('.manual-edit-right')).not.toBeNull();
    });
  }

  // Parameter rows are addressed by their localized `.cc-label`, matching the
  // rewritten panel's single "Parameters" list (the old hardcoded TYPOGRAPHY /
  // SIZE / LAYOUT / BOX group headers are gone).
  async function findStyleInput(label: string) {
    return waitFor(() => {
      const input = Array.from(document.querySelectorAll('.cc-row'))
        .find((row) => row.querySelector('.cc-label')?.textContent === label)
        ?.querySelector('input') as HTMLInputElement | null;
      if (!input) throw new Error(`${label} input not found`);
      return input;
    });
  }

  const FONT_SIZE_ROW = 'Font size';

  it('uses a flush canvas and inspector without card borders', () => {
    const css = readFileSync('src/components/ManualEditPanel.module.css', 'utf-8');
    const layout = readFileSync('src/styles/viewer/core.css', 'utf-8');
    expect(layout).toMatch(/\.comment-preview-layer-with-side-dock \{[^}]*gap: 0;\s+padding: 0;/);
    expect(layout).toMatch(/\.comment-side-dock \{[^}]*border-inline-start: 1px solid var\(--content-divider\);/);
    for (const selector of ['.canvas:global', '.panel .surface']) {
      const rule = css.split(selector)[1]?.split('}')[0];
      expect(rule).toMatch(/border: 0;\s+border-radius: 0;/);
      expect(rule).toContain('box-shadow: none;');
    }
  });

  it('keeps the preview scale and sizes the desktop frame relative to the docked canvas', async () => {
    const originalRect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('viewer-body')) {
        return { x: 0, y: 0, width: 1200, height: 800, top: 0, left: 0,
          right: 1200, bottom: 800, toJSON: () => ({}) } as DOMRect;
      }
      return originalRect.call(this);
    });
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('viewer-body') ? 1200 : 0;
    });
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ));

    render(<FileViewer projectId="project-1" projectKind="prototype"
      file={htmlPreviewFile()} liveHtml={source} />);
    await enterManualEditMode();
    const workspace = document.querySelector<HTMLElement>('.manual-edit-workspace')!;
    const shell = workspace.querySelector<HTMLElement>('.manual-edit-canvas > div > div')!;
    expect(workspace.querySelector('.manual-edit-right')).not.toBeNull();
    expect(shell.style.width).toBe('100%');

    await selectManualEditTarget();
    const panel = workspace.querySelector<HTMLElement>('.manual-edit-right')!;
    const canvas = workspace.querySelector<HTMLElement>('.manual-edit-canvas')!;
    expect(workspace.classList.contains('comment-preview-layer-with-side-dock')).toBe(true);
    expect(panel.parentElement).toBe(screen.getByTestId('comment-side-dock'));
    expect(panel.parentElement?.parentElement).toBe(workspace);
    expect(canvas.parentElement).toBe(workspace);
    expect(shell.style.width).toBe('100%');
    expect(shell.style.height).toBe('100%');
    const visualScale = Number(shell.style.transform.slice('scale('.length, -1));
    expect(visualScale).toBe(1);
  });

  it('keeps the preview document while autosaving successive edits to a generated tab', async () => {
    const initial = '<!doctype html><html><body><div id="app"></div></body></html>';
    const id = 'runtime:body > div:nth-of-type(1) > span:nth-of-type(1)';
    let persisted = initial;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/files') && init?.method === 'POST') {
        persisted = projectFileWriteContent(init.body, persisted);
        return Response.json({ file: htmlPreviewFile() });
      }
      if (String(input).includes('/raw/')) return new Response(persisted);
      return Response.json({ deployments: [], versions: [] });
    }));
    render(<FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()} liveHtml={initial} />);
    await enterManualEditMode();
    await selectManualEditTarget({ ...heroTarget(), kind: 'container', id, outerHtml: '<span><i></i>园区</span>' });
    const input = document.querySelector<HTMLTextAreaElement>('.manual-edit-code')!;
    const frame = await previewFrame();
    const transport = frame.srcdoc;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    vi.useFakeTimers();
    try {
      for (const label of ['园区东', '园区东门']) {
        const html = '<span><i></i>' + label + '</span>';
        fireEvent.change(input, { target: { value: html } });
        expect(post).toHaveBeenCalledWith({ type: 'od-edit-preview-content', patch: { kind: 'set-outer-html', id, html } }, '*');
        await act(async () => { await vi.advanceTimersByTimeAsync(520); });
        expect(persisted).toContain(label);
        expect(input.value).toBe(html);
        expect(frame.isConnected).toBe(true);
        expect(frame.srcdoc).toBe(transport);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('previews text immediately and autosaves without closing or remounting the inspector', async () => {
    const initial = '<!doctype html><html><body><h1 data-od-id="hero">Hero</h1><p data-od-id="other">Other</p></body></html>';
    let persisted = initial;
    const writes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/files') && init?.method === 'POST') {
        persisted = projectFileWriteContent(init.body, persisted);
        writes.push(persisted);
        return Response.json({ file: htmlPreviewFile() });
      }
      if (url.includes('/raw/')) return new Response(persisted);
      return Response.json({ deployments: [], versions: [] });
    }));
    render(<FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()} liveHtml={initial} />);
    await enterManualEditMode();
    await selectManualEditTarget();
    const panel = document.querySelector('.manual-edit-right')!;
    const textarea = panel.querySelector('textarea')!;
    const frame = await previewFrame();
    const transport = frame.srcdoc;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    expect(panel.classList.contains('manual-edit-floating')).toBe(false);
    expect(screen.queryByRole('button', { name: /^Save$/ })).toBeNull();
    vi.useFakeTimers();
    try {
      fireEvent.change(textarea, { target: { value: 'Updated hero' } });
      expect(post).toHaveBeenCalledWith({ type: 'od-edit-preview-text', id: 'hero', value: 'Updated hero' }, '*');
      expect(writes).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(399); });
      expect(writes).toHaveLength(0);
      await act(async () => { await vi.advanceTimersByTimeAsync(121); });
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain('Updated hero');
      expect(document.querySelector('.manual-edit-right')).toBe(panel);
      expect(panel.querySelector('textarea')).toBe(textarea);
      expect(frame.srcdoc).toBe(transport);
      vi.useRealTimers();
      await selectManualEditTarget({ ...heroTarget(), id: 'other', text: 'Other', fields: { text: 'Other' } });
      expect(panel.querySelector('textarea')).toBe(textarea);
      expect(textarea.value).toBe('Other');
    } finally {
      vi.useRealTimers();
    }
  });

  it('drafts merged compiled edits only on click, including the last pending edit, without sending', async () => {
    const initial = '<!doctype html><html><body><h1 data-od-id="hero">Hero</h1></body></html>';
    const name = 'preview-dist/index.html';
    const file = { ...htmlPreviewFile(), name, path: name };
    const append = vi.fn();
    let saved = initial;
    const sends: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/files') && init?.method === 'POST') {
        saved = projectFileWriteContent(init.body, saved);
        return Response.json({ file });
      }
      if (String(input).includes('/raw/')) return new Response(saved);
      if (/\/(chat|source-sync)\b/.test(String(input))) sends.push(String(input));
      return Response.json({ deployments: [], versions: [] });
    }));
    render(<FileViewer projectId="draft-sync" projectKind="prototype" file={file} liveHtml={initial}
      onAppendEditPrompt={append} />);
    const edit = screen.getByTestId('manual-edit-mode-toggle');
    expect(edit.getAttribute('data-tooltip')).toBe('Edits affect only this page. Send them in chat to update the source code.');
    expect(edit.dataset.tooltipSize).toBe('compact');
    await enterManualEditMode();
    expect(edit.dataset.tooltipSize).toBeUndefined();
    expect(edit.getAttribute('data-tooltip')).toBe('Exit editing');
    await selectManualEditTarget();
    const footer = document.querySelector('.manual-edit-footer')!;
    const button = footer.querySelector<HTMLButtonElement>('button[aria-label="Add to chat"]')!;
    expect(button.disabled).toBe(true);
    const textarea = document.querySelector<HTMLTextAreaElement>('.manual-edit-right textarea')!;
    vi.useFakeTimers();
    fireEvent.change(textarea, { target: { value: 'Intermediate' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(520); });
    expect(saved).toContain('Intermediate');
    const notice = screen.getByTestId('manual-edit-source-sync-notice');
    expect(notice.textContent).toBe('Rebuilding may overwrite edits. Add them to chat.');
    expect(footer.textContent).toContain('Saved to this page');
    expect(append).not.toHaveBeenCalled();
    fireEvent.change(textarea, { target: { value: 'Final title' } });
    vi.useRealTimers();
    fireEvent.click(button);
    await waitFor(() => expect(append).toHaveBeenCalledTimes(1));
    expect(saved).toContain('Final title');
    const prompt = append.mock.calls[0]![0];
    expect(prompt).toContain('source code');
    expect(prompt).toContain('preview-dist/index.html');
    expect(prompt).toContain('`Hero` → `Final title`');
    expect(prompt).not.toContain('Intermediate');
    expect(sends).toEqual([]);
    expect(notice.textContent).toBe('Added to chat. Review and send.');
  });

  it('retains both element drafts and newer input while an earlier save is in flight', async () => {
    const initial = '<!doctype html><html><body><h1 data-od-id="hero">Hero</h1><p data-od-id="other">Other</p></body></html>';
    let persisted = initial;
    const writes: string[] = [];
    let release!: (response: Response) => void;
    const firstWrite = new Promise<Response>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/files') && init?.method === 'POST') {
        persisted = projectFileWriteContent(init.body, persisted);
        writes.push(persisted);
        return writes.length === 1 ? firstWrite : Response.json({ file: htmlPreviewFile() });
      }
      if (String(input).includes('/raw/')) return new Response(persisted);
      return Response.json({ deployments: [], versions: [] });
    }));
    render(<FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()} liveHtml={initial} />);
    await enterManualEditMode();
    await selectManualEditTarget();
    const frame = await previewFrame();
    const textarea = document.querySelector<HTMLTextAreaElement>('.manual-edit-right textarea')!;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    vi.useFakeTimers();
    try {
      fireEvent.change(textarea, { target: { value: 'First edit' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(520); });
      expect(writes).toHaveLength(1);
      const select = (target: ManualEditTarget) => act(() => {
        window.dispatchEvent(new MessageEvent('message', { source: frame.contentWindow, data: { type: 'od-edit-select', target } }));
      });
      select({ ...heroTarget(), id: 'other', text: 'Other', fields: { text: 'Other' } });
      fireEvent.change(textarea, { target: { value: 'Other edited' } });
      select(heroTarget());
      expect(textarea.value).toBe('First edit');
      fireEvent.change(textarea, { target: { value: 'Newest hero' } });
      await act(async () => {
        release(Response.json({ file: htmlPreviewFile() }));
        await firstWrite;
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(writes).toHaveLength(3);
      expect(persisted).toContain('Newest hero');
      expect(persisted).toContain('Other edited');
      expect(textarea.value).toBe('Newest hero');
      const textPreviews = post.mock.calls.map(([message]) => message as { type?: string; id?: string; value?: string })
        .filter((message) => message.type === 'od-edit-preview-text' && message.id === 'hero');
      expect(textPreviews.at(-1)?.value).toBe('Newest hero');
    } finally { vi.useRealTimers(); }
  });

  it('removes invalid fields from pending manual edit style saves without dropping unrelated fields', () => {
    expect(cancelManualEditPendingStyleSnapshot({
      id: 'hero',
      label: 'Style: Hero',
      version: 1,
      styles: { fontSize: '4px', color: '#111111' },
    }, 'hero', ['fontSize'])).toEqual({
      id: 'hero',
      label: 'Style: Hero',
      version: 1,
      styles: { color: '#111111' },
    });

    expect(cancelManualEditPendingStyleSnapshot({
      id: 'hero',
      label: 'Style: Hero',
      version: 1,
      styles: { fontSize: '4px' },
    }, 'hero', ['fontSize'])).toBeNull();

    const otherTargetPending = {
      id: 'hero',
      label: 'Style: Hero',
      version: 1,
      styles: { fontSize: '4px' },
    };
    expect(cancelManualEditPendingStyleSnapshot(otherTargetPending, 'cta', ['fontSize'])).toBe(otherTargetPending);
  });

  it('filters variable choices by property and ignores messages for a previous selection', async () => {
    const source = '<!doctype html><html><body><h1 data-od-id="hero">Hero</h1></body></html>';
    vi.stubGlobal('fetch', vi.fn(async () => new Response(source, { headers: { 'Content-Type': 'text/html' } })));
    vi.stubGlobal('CSS', { ...CSS, supports: (key: string, value: string) => key === 'color' && value.startsWith('#') });
    render(<FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()} liveHtml={source} />);
    await enterManualEditMode();
    await selectManualEditTarget();
    const frame = await previewFrame();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const broadcast = (id: string) => act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od-edit-variables', id, values: { '--Brand': '#003366', '--space': '8px' } },
      }));
    });
    broadcast('other');
    expect(screen.queryByTitle('Bind variable')).toBeNull();
    broadcast('hero');
    fireEvent.click(screen.getByTitle('Bind variable'));
    expect(screen.queryByText('--space')).toBeNull();
    fireEvent.click(screen.getByText('--Brand'));
    expect(post).toHaveBeenCalledWith(expect.objectContaining({
      type: 'od-edit-preview-style', id: 'hero', styles: { color: 'var(--Brand)' },
    }), '*');
    fireEvent.click(screen.getByTitle('Bind variable · --Brand'));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Bind variable' })).toBeNull();
    expect(screen.getByTestId('manual-edit-mode-toggle').getAttribute('aria-pressed')).toBe('true');
  });

  it('opens the inspector immediately and keeps page properties until explicit selection', async () => {
    const source = '<!doctype html><html><body><h1 data-od-id="hero">Hero</h1><p data-od-id="other">Other</p></body></html>';
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ));

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    const panel = document.querySelector('.manual-edit-right');
    expect(panel).not.toBeNull();
    const frame = await previewFrame();
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const first = heroTarget();
    const other = { ...first, id: 'other', text: 'Other', fields: { text: 'Other' } };
    const broadcastTargets = (targets: ManualEditTarget[]) => {
      // Reopening Edit can replace the preview. A real broadcast always comes
      // from the currently mounted frame, never the detached first one.
      const activeFrame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      act(() => {
        window.dispatchEvent(new MessageEvent('message', {
          data: { type: 'od-edit-targets', targets },
          source: activeFrame.contentWindow,
        }));
      });
    };

    broadcastTargets([]);
    broadcastTargets([{ ...first, id: 'hidden', isHidden: true }]);
    expect(screen.queryByLabelText('Text')).toBeNull();
    broadcastTargets([{ ...first, id: 'hidden', isHidden: true }, first, other]);
    expect(screen.queryByLabelText('Text')).toBeNull();
    expect(post).not.toHaveBeenCalledWith({ type: 'od-edit-selected-target', id: 'hero' }, '*');
    expect(document.querySelector('.manual-edit-right')).toBe(panel);
    expect(screen.getByText('PAGE')).toBeTruthy();

    await selectManualEditTarget(other);
    broadcastTargets([first, other]);
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toBe('Other');
    await clickManualEditBackground();
    broadcastTargets([first, other]);
    expect(screen.queryByLabelText('Text')).toBeNull();
    expect(screen.getByText('PAGE')).toBeTruthy();
    expect(document.querySelector('.manual-edit-right')).toBe(panel);

    fireEvent.click(screen.getByRole('button', { name: 'Close edit panel' }));
    await waitFor(() => expect(document.querySelector('.manual-edit-right')).toBeNull());
    await enterManualEditMode();
    broadcastTargets([first, other]);
    expect(screen.queryByLabelText('Text')).toBeNull();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('opens the compact page-styles card when the empty canvas is clicked', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ));

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await clickManualEditBackground();

    expect(screen.getByText('PAGE')).toBeTruthy();
    expect(document.querySelector('.manual-edit-floating')).toBeNull();
  });

  it('updates the open inspector after clicking the hover affordance', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ));

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await hoverManualEditTarget();
    const panel = document.querySelector('.manual-edit-right');
    expect(panel).not.toBeNull();

    fireEvent.click(screen.getByTestId('manual-edit-hover-open'));

    // Selected target inspector exposes the localized font-size control.
    await findStyleInput(FONT_SIZE_ROW);
    expect(document.querySelector('.manual-edit-right')).toBe(panel);
    expect(screen.queryByText('PAGE')).toBeNull();
    // A pinned inspector makes the hover shortcut redundant, including over
    // neighboring elements while the selection stays in place.
    expect(screen.queryByTestId('manual-edit-hover-open')).toBeNull();
    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'od-edit-hover', target: { ...heroTarget(), id: 'neighbor', label: 'Neighbor' } },
        source: frame.contentWindow,
      }));
    });
    expect(screen.queryByTestId('manual-edit-hover-open')).toBeNull();
    expect(document.querySelector('.manual-edit-right')).not.toBeNull();
  });

  it('does not let a pending manual edit style save survive a file switch', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('<!doctype html><html><body></body></html>', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const first = htmlPreviewFile();
    const second = { ...htmlPreviewFile(), name: 'second.html', path: 'second.html' };
    const { rerender } = render(
      <FileViewer projectId="project-1" projectKind="prototype" file={first}
        liveHtml='<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>'
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();
    const baseSizeInput = await findStyleInput(FONT_SIZE_ROW);
    fireEvent.change(baseSizeInput, { target: { value: '18' } });

    rerender(
      <FileViewer projectId="project-1" projectKind="prototype" file={second}
        liveHtml='<!doctype html><html><body><main data-od-id="second">Second</main></body></html>'
      />,
    );

    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/projects/project-1/files',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('clears loaded source immediately on file switch without liveHtml before manual edit can save', async () => {
    let secondResolve!: (value: Response) => void;
    const secondFetch = new Promise<Response>((resolve) => {
      secondResolve = resolve;
    });
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/projects/project-1/raw/second.html')) return secondFetch;
      return new Response('<!doctype html><html><body><main data-od-id="hero">First</main></body></html>', { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const first = htmlPreviewFile();
      const second = { ...htmlPreviewFile(), name: 'second.html', path: 'second.html' };
      const { rerender } = render(<FileViewer projectId="project-1" projectKind="prototype" file={first} />);

      // The raw fetch is cache-busted on every mtime / reload / files-refresh
      // bump so srcDoc-mode previews see fresh HTML after agent edits.
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(/^\/api\/projects\/project-1\/raw\/preview\.html(\?|$)/),
        { cache: 'no-store' },
      ));
      await enterManualEditMode();
      await selectManualEditTarget();
      const baseSizeInput = await findStyleInput(FONT_SIZE_ROW);
      fireEvent.change(baseSizeInput, { target: { value: '18' } });

      rerender(<FileViewer projectId="project-1" projectKind="prototype" file={second} />);
      fireEvent.click(screen.getByTestId('manual-edit-mode-toggle'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 1100));
      });

      expect(fetchMock).not.toHaveBeenCalledWith(
        '/api/projects/project-1/files',
        expect.objectContaining({ method: 'POST' }),
      );
      secondResolve(new Response('<!doctype html><html><body><main data-od-id="second">Second</main></body></html>', { status: 200 }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears a prior manual edit save error after a later successful save', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    let saveAttempts = 0;
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        saveAttempts += 1;
        if (saveAttempts === 1) {
          return new Response(JSON.stringify({
            error: { code: 'FORBIDDEN', message: 'Request failed (403).' },
          }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/api/projects/project-1/raw/preview.html')) {
        return new Response(source, { status: 200 });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();
    const baseSizeInput = await findStyleInput(FONT_SIZE_ROW);

    fireEvent.change(baseSizeInput, { target: { value: '18' } });
    await waitFor(() => {
      expect(screen.getByText('Could not save your changes. Try again.')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(saveAttempts).toBe(2);
      expect(screen.queryByText('Could not save your changes. Try again.')).toBeNull();
      expect(screen.getByText('All changes saved')).toBeTruthy();
    });
  });

  it.each([200, 403])('closes the inspector and exits edit mode only after saving succeeds (HTTP %i)', async (status) => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    const writes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/files') && init?.method === 'POST') {
        writes.push(String(init.body));
        return status === 200
          ? Response.json({ file: htmlPreviewFile() })
          : Response.json({ error: { code: 'FORBIDDEN', message: 'Save rejected.' } }, { status });
      }
      return new Response(source);
    }));
    render(<FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()} liveHtml={source} />);
    await enterManualEditMode();
    await selectManualEditTarget();
    fireEvent.change(await findStyleInput(FONT_SIZE_ROW), { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close edit panel' }));
    if (status === 200) {
      await waitFor(() => {
        expect(document.querySelector('.manual-edit-right')).toBeNull();
        expect(screen.getByTestId('manual-edit-mode-toggle').getAttribute('aria-pressed')).toBe('false');
      });
      expect(document.querySelector('.manual-edit-workspace')).toBeNull();
    } else {
      await waitFor(() => expect(screen.getByText('Could not save your changes. Try again.')).toBeTruthy());
      expect(document.querySelector('.manual-edit-right')).not.toBeNull();
      expect(screen.getByTestId('manual-edit-mode-toggle').getAttribute('aria-pressed')).toBe('true');
    }
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain('18px');
  });

  it('closes the inspector after the preview document loses an already saved inline session', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    let persisted = source;
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/files') && init?.method === 'POST') {
        persisted = projectFileWriteContent(init.body, persisted);
        return Response.json({ file: htmlPreviewFile() });
      }
      return new Response(persisted);
    }));
    render(<FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()} liveHtml={source} />);
    await enterManualEditMode();
    await selectManualEditTarget();
    const frameWindow = (await previewFrame()).contentWindow!;
    const receiveFromPreview = (data: unknown) => {
      window.dispatchEvent(new MessageEvent('message', { data, source: frameWindow }));
    };
    act(() => {
      receiveFromPreview({ type: 'od-edit-text-session', id: 'hero', active: true });
      receiveFromPreview({ type: 'od-edit-text-draft', id: 'hero', value: 'Saved text' });
    });
    await screen.findByText('All changes saved');
    expect(persisted).toContain('<main data-od-id="hero">Saved text</main>');

    // The browsing context survives a document refresh, but its new bridge has no inline session.
    const refreshedPreview = new JSDOM(persisted + buildManualEditBridge(true), { runScripts: 'dangerously' });
    try {
      vi.spyOn(refreshedPreview.window.parent, 'postMessage').mockImplementation((data) => {
        if (data.type === 'od-edit-text-session') queueMicrotask(() => receiveFromPreview(data));
      });
      vi.spyOn(frameWindow, 'postMessage').mockImplementation((data) => {
        if (data.type === 'od-edit-text-finish') {
          refreshedPreview.window.dispatchEvent(new refreshedPreview.window.MessageEvent('message', { data }));
        }
      });
      fireEvent.click(screen.getByRole('button', { name: 'Close edit panel' }));
      await waitFor(() => expect(document.querySelector('.manual-edit-right')).toBeNull());
      expect(screen.getByTestId('manual-edit-mode-toggle').getAttribute('aria-pressed')).toBe('false');
    } finally {
      refreshedPreview.window.close();
    }
  });

  it('keeps the inspector open after automatic saving', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();
    const baseSizeInput = await findStyleInput(FONT_SIZE_ROW);

    fireEvent.change(baseSizeInput, { target: { value: '18' } });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/projects/project-1/files',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(document.querySelector('.manual-edit-right')).not.toBeNull();
    });
    expect(document.querySelector('.manual-edit-workspace')).not.toBeNull();
  });

  it('replies to the reloaded preview with the pre-save scroll position after a panel save (#92)', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();

    // The host cannot read a sandboxed iframe's scroll directly; the bridge
    // reports it via od:preview-scroll while the user works. Dispatch from
    // every mounted preview frame — only the active one passes the host's
    // source filter, mirroring production.
    const previewFrames = ['artifact-preview-frame', 'artifact-preview-frame-srcdoc']
      .map((testId) => screen.queryByTestId(testId) as HTMLIFrameElement | null)
      .filter((frame): frame is HTMLIFrameElement => Boolean(frame?.contentWindow));
    expect(previewFrames.length).toBeGreaterThan(0);
    act(() => {
      for (const frame of previewFrames) {
        window.dispatchEvent(new MessageEvent('message', {
          data: { type: 'od:preview-scroll', frameLeft: 0, frameTop: 1234, canvasLeft: 0, canvasTop: 1234 },
          source: frame.contentWindow,
        }));
      }
    });

    // A TEXT change is a content patch: saving it rewrites the frozen source,
    // which rebuilds the srcDoc and reloads the iframe from the top (a style
    // change streams live and never reloads, so it would not cover this bug).
    const textarea = document.querySelector('.manual-edit-right textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    fireEvent.change(textarea, { target: { value: 'Hero edited' } });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/projects/project-1/files',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(document.querySelector('.manual-edit-right')).not.toBeNull();
    });

    // The reloaded document's bridge asks where to scroll back to. The reply
    // must carry the pre-save position — not the long-stale edit-entry
    // snapshot and not a zeroed fallback (#92: preview jumped to the top).
    const restoreMessages: Array<{ frameTop?: number; canvasTop?: number }> = [];
    const spies = previewFrames.map((frame) =>
      vi.spyOn(frame.contentWindow as Window, 'postMessage').mockImplementation(((message: unknown) => {
        const data = message as { type?: string; frameTop?: number; canvasTop?: number } | null;
        if (data && data.type === 'od:preview-scroll-restore') restoreMessages.push(data);
      }) as never),
    );
    try {
      act(() => {
        for (const frame of previewFrames) {
          window.dispatchEvent(new MessageEvent('message', {
            data: { type: 'od:preview-scroll-request' },
            source: frame.contentWindow,
          }));
        }
      });
      await waitFor(() => {
        expect(restoreMessages.length).toBeGreaterThan(0);
      });
      expect(restoreMessages.some((data) => data.frameTop === 1234 && data.canvasTop === 1234)).toBe(true);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('applies a saved panel text edit to the retained iframe without waiting for a style change', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();
    const frame = await previewFrame();
    const postMessage = vi.spyOn(frame.contentWindow!, 'postMessage');
    const textarea = document.querySelector('.manual-edit-right textarea') as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: 'Hero edited' } });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/projects/project-1/files',
        expect.objectContaining({ method: 'POST' }),
      );
      expect(postMessage).toHaveBeenCalledWith({
        type: 'od-edit-preview-text',
        id: 'hero',
        value: 'Hero edited',
      }, '*');
    });
  });

  it('persists the structural insertion on drop', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main><aside>Side</aside></body></html>';
    const savedBodies: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        savedBodies.push(String(init.body));
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();
    await findStyleInput(FONT_SIZE_ROW);
    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od-edit-drag-commit', id: 'hero', from: '__body__', parent: '__body__', before: null },
      }));
    });
    await waitFor(() => expect(savedBodies).toHaveLength(1));
    const updated = projectFileWriteContent(savedBodies[0], source);
    expect(updated).toContain('<aside>Side</aside><main data-od-id="hero">Hero</main>');
    expect(updated).not.toContain('translate(');
  });

  it('ignores obsolete free-position drag messages', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main><aside data-od-id="side">Side</aside></body></html>';
    const fetchMock = vi.fn(async () =>
      new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } }),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();
    await findStyleInput(FONT_SIZE_ROW);

    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        source: frame.contentWindow,
        data: { type: 'od-edit-drag-commit', id: 'hero', transform: 'translate(40px, 0px)' },
      }));
    });
    fireEvent.click(screen.getByTestId('manual-edit-mode-toggle'));
    await waitFor(() => expect(screen.getByTestId('manual-edit-mode-toggle').getAttribute('aria-pressed')).toBe('false'));
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/projects/project-1/files',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  it('saves text typed in the inspector while an inline text session is active', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main></body></html>';
    const savedBodies: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        savedBodies.push(String(init.body));
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget();
    const frame = await previewFrame();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'od-edit-text-session', id: 'hero', active: true },
        source: frame.contentWindow,
      }));
    });

    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Edited from panel' } });
    act(() => {
      window.dispatchEvent(new MessageEvent('message', {
        data: {
          type: 'od-edit-text-session',
          id: 'hero',
          active: false,
          changed: false,
          committed: false,
        },
        source: frame.contentWindow,
      }));
    });

    await waitFor(() => {
      expect(savedBodies.length).toBe(1);
    });
    const payload = { content: projectFileWriteContent(savedBodies[0], source) };
    expect(payload.content).toContain('<main data-od-id="hero">Edited from panel</main>');
    expect(payload.content).not.toContain('<main data-od-id="hero">Hero</main>');
  });

  it('allows undo and redo after deleting the selected element without picking another one', async () => {
    const source = '<!doctype html><html><body><main data-od-id="hero">Hero</main><p>Body</p></body></html>';
    const name = 'preview-dist/index.html';
    const file = { ...htmlPreviewFile(), name, path: name };
    const writes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/files') && init?.method === 'POST') {
        writes.push(projectFileWriteContent(init.body, writes.at(-1) ?? source));
        return Response.json({ file });
      }
      if (String(input).includes('/raw/')) return new Response(writes.at(-1) ?? source);
      return Response.json({ deployments: [], versions: [] });
    }));

    render(<FileViewer projectId="project-1" projectKind="prototype" file={file} liveHtml={source}
      onAppendEditPrompt={vi.fn()} />);
    const visibleHero = () => (screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement)
      .srcdoc.includes('data-od-id="hero"');
    await enterManualEditMode();
    await selectManualEditTarget();
    fireEvent.click(screen.getByLabelText('Delete element'));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).not.toContain('data-od-id="hero"');
    await waitFor(() => expect(visibleHero()).toBe(false));
    await waitFor(() => expect(screen.queryByLabelText('Undo')?.hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByLabelText('Undo'));
    await waitFor(() => expect(writes[1]).toBe(source));
    await waitFor(() => expect(visibleHero()).toBe(true));
    await waitFor(() => expect(screen.queryByLabelText('Redo')?.hasAttribute('disabled')).toBe(false));
    fireEvent.click(screen.getByLabelText('Redo'));
    await waitFor(() => expect(writes[2]).toBe(writes[0]));
    await waitFor(() => expect(visibleHero()).toBe(false));
  });

  it('deletes, restores and re-deletes a runtime heading without restarting the compiled app', async () => {
    const source = '<!doctype html><html><head></head><body><div id="app"></div><script src="./assets/app.js"></script></body></html>';
    const name = 'preview-dist/index.html';
    const file = { ...htmlPreviewFile(), name, path: name };
    const writes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/files') && init?.method === 'POST') {
        writes.push(projectFileWriteContent(init.body, writes.at(-1) ?? source));
        return Response.json({ file });
      }
      if (String(input).includes('/raw/')) return new Response(writes.at(-1) ?? source);
      return Response.json({ deployments: [], versions: [] });
    }));
    // Only the initial boot mounts the app. A second load cannot rely on the bundle being available.
    const dom = new JSDOM('<style>h2{display:flex}</style><div id="app"><h2>Hero</h2></div>' + buildManualEditBridge(true), { runScripts: 'dangerously' });
    try {
      render(<FileViewer projectId="project-1" projectKind="prototype" file={file} liveHtml={source} />);
      const frame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
      const win = dom.window;
      const heading = win.document.querySelector('h2')!;
      vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation((data) => {
        if (data.type === 'od:srcdoc-transport-ready-probe') {
          window.dispatchEvent(new MessageEvent('message', {
            source: frame.contentWindow,
            data: { ...data, type: 'od:srcdoc-transport-activated', bodyComplete: true },
          }));
        } else if (data.type === 'od-edit-runtime-css') {
          win.dispatchEvent(new win.MessageEvent('message', { data, source: win.parent }));
        }
      });
      fireEvent.load(frame);
      await enterManualEditMode();
      await selectManualEditTarget({ ...heroTarget(), id: 'runtime:body > div:nth-of-type(1) > h2:nth-of-type(1)', tagName: 'h2' });
      const initial = frame.srcdoc;
      expect(frame.dataset.odVerifiedPreviewGeneration).toBeTruthy();
      for (const [index, action] of ['Delete element', 'Undo', 'Redo'].entries()) {
        await waitFor(() => expect(screen.getByLabelText(action).hasAttribute('disabled')).toBe(false));
        fireEvent.click(screen.getByLabelText(action));
        await waitFor(() => expect(writes).toHaveLength(index + 1));
        expect(frame.isConnected).toBe(true);
        await waitFor(() => expect(win.getComputedStyle(heading).display).toBe(action === 'Undo' ? 'flex' : 'none'));
        expect(await previewFrame()).toBe(frame);
        expect(frame.srcdoc === initial).toBe(true);
      }
      expect(writes[0]).toContain('display: none !important');
      expect(writes[1]).toBe(source);
      expect(writes[2]).toBe(writes[0]);
    } finally {
      dom.window.close();
    }
  });

  it('keeps the preview mounted and does not save when deleting the only rendered root', async () => {
    const source = '<!doctype html><html><body><main data-od-id="app-root">App</main><script>window.bootApp && window.bootApp();</script></body></html>';
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
      if (url.includes('/api/projects/project-1/files') && init?.method === 'POST') {
        return new Response(JSON.stringify({ file: htmlPreviewFile() }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(source, { status: 200, headers: { 'Content-Type': 'text/html' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <FileViewer projectId="project-1" projectKind="prototype" file={htmlPreviewFile()}
        liveHtml={source}
      />,
    );

    await enterManualEditMode();
    await selectManualEditTarget({
      ...heroTarget(),
      id: 'app-root',
      label: 'App root',
      text: 'App',
      outerHtml: '<main data-od-id="app-root">App</main>',
    });

    fireEvent.click(screen.getByLabelText('Delete element'));

    await waitFor(() => {
      expect(screen.getByText('Keep at least one visible element in the page.')).toBeTruthy();
    });
    expect((screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement).srcdoc).toContain('data-od-id="app-root"');
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/api/projects/project-1/files',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});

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

function htmlPreviewFile(): ProjectFile {
  return {
    name: 'preview.html',
    path: 'preview.html',
    type: 'file',
    size: 1024,
    mtime: 1710000000,
    mime: 'text/html',
    kind: 'html',
    artifactManifest: {
      version: 1,
      kind: 'html',
      title: 'Preview',
      entry: 'preview.html',
      renderer: 'html',
      exports: ['html'],
    },
  };
}
