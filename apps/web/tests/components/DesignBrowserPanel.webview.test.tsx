// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { act, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMockOpenDesignHost } from '@open-design/host/testing';

import { requestDeveloperToolsMock } from '../helpers/developer-tools-mock';
import { DesignBrowserPanel } from '../../src/components/DesignBrowserPanel';
import { DEVELOPMENT_PREVIEW_TAB_ID } from '../../src/components/design-browser-tools';
import { ToastProvider } from '../../src/components/ToastProvider';
import { I18nProvider } from '../../src/i18n';
import { writeProjectBase64File, writeProjectTextFile } from '../../src/providers/registry';

// The panel imports these writers from the registry at module load; stub them so
// rendering never reaches the network.
vi.mock('../../src/providers/registry', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/registry')>(
    '../../src/providers/registry',
  );
  return {
    ...actual,
    openExternalUrl: vi.fn(async () => true),
    writeProjectTextFile: vi.fn(async () => null),
    writeProjectBase64File: vi.fn(async () => null),
  };
});

vi.mock('../../src/components/UnifiedShareDialog', () => ({
  UnifiedShareDialog: (props: {
    projectName: string;
    entryFile: string | null;
    vueCompileState?: string;
    onCompileArtifact?: () => void;
    onClose: () => void;
  }) => (
    <div
      role="dialog"
      aria-label="Share"
      data-entry-file={props.entryFile ?? ''}
      data-vue-state={props.vueCompileState}
    >
      {props.projectName}
      {props.onCompileArtifact ? (
        <button type="button" onClick={props.onCompileArtifact}>mock-compile</button>
      ) : null}
      <button type="button" onClick={props.onClose}>mock-close</button>
    </div>
  ),
}));

vi.mock('../../src/providers/developer-tools', () => ({
  requestDeveloperTools: requestDeveloperToolsMock,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let restoreHost: (() => void) | null = null;

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(writeProjectBase64File).mockReset().mockResolvedValue(null);
  vi.mocked(writeProjectTextFile).mockResolvedValue(null);
  requestDeveloperToolsMock.mockReset();
  // Makes isOpenDesignHostAvailable() true so the panel renders the desktop
  // <webview> branch (rather than the iframe fallback).
  restoreHost = installMockOpenDesignHost();
});

afterEach(() => {
  cleanup();
  restoreHost?.();
  restoreHost = null;
  vi.useRealTimers();
  window.localStorage.clear();
});

function dispatchWebviewNavigate(webview: HTMLElement, url: string, httpResponseCode?: number) {
  act(() => {
    if (httpResponseCode !== undefined) {
      webview.dispatchEvent(Object.assign(new Event('did-frame-navigate'), {
        url, isMainFrame: true, httpResponseCode,
      }));
    }
    webview.dispatchEvent(Object.assign(new Event('did-navigate'), { url }));
  });
}

function dispatchWebviewTitle(webview: HTMLElement, title: string) {
  act(() => {
    const event = new Event('page-title-updated') as Event & { title?: string };
    event.title = title;
    webview.dispatchEvent(event);
  });
}

function getAddressDisplay(container: HTMLElement) {
  return {
    title: container.querySelector('.db-address-title')?.textContent ?? '',
    url: container.querySelector('.db-address-url')?.textContent ?? '',
  };
}

describe('DesignBrowserPanel <webview> navigation', () => {
  it.each(['task restore', 'reload', 'task restore before service status'] as const)(
    'restores the original local preview route on %s', async (trigger) => {
      const entry = 'http://127.0.0.1:54533/app/';
      const subpage = new URL('super/users?filter=active#table', entry).href;
      const onPageInfoChange = vi.fn();
      const panel = (previewServiceUrl: string | null) => (
        <DesignBrowserPanel projectId="local-preview-recovery"
          initialUrl={trigger === 'reload' ? entry : subpage}
          previewServiceUrl={previewServiceUrl}
          onPageInfoChange={onPageInfoChange}
          onOpenFile={() => {}} onRefreshFiles={() => {}} />
      );
      const { container, rerender } = render(panel(trigger === 'task restore before service status' ? null : entry));
      const webview = container.querySelector<HTMLElement>('webview.db-webview')!;
      const location = new URL(trigger === 'reload' ? entry : subpage);
      const replace = vi.fn((url: string) => { location.href = url; });
      const guestWindow = new EventTarget();
      let renderedPage = '/app/';
      guestWindow.addEventListener('popstate', () => { renderedPage = location.pathname; });
      const history = {
        state: { routerIndex: 1 },
        replaceState: vi.fn((_state: unknown, _title: string, url: string) => { location.href = url; }),
      };
      const executeJavaScript = vi.fn(async (source: string) => {
        const run = new Function('window', 'location', 'history', 'PopStateEvent', `return ${source}`);
        return run(guestWindow, Object.assign(location, { replace }), history, PopStateEvent);
      });
      const reload = vi.fn();
      Object.assign(webview, { executeJavaScript, getURL: () => location.href, reload });

      if (trigger === 'reload') {
        dispatchWebviewNavigate(webview, entry, 200);
        location.href = subpage;
        act(() => {
          webview.dispatchEvent(Object.assign(new Event('did-navigate-in-page'), { url: subpage, isMainFrame: true }));
        });
        fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
        expect(reload).toHaveBeenCalledOnce();
      }
      onPageInfoChange.mockClear();
      await act(async () => dispatchWebviewNavigate(webview, subpage, 400));
      if (trigger === 'task restore before service status') {
        expect(replace).not.toHaveBeenCalled();
        await act(async () => rerender(panel(entry)));
      }
      expect(replace).toHaveBeenCalledExactlyOnceWith(entry);
      dispatchWebviewNavigate(webview, entry, 200);
      expect(getAddressDisplay(container).url).toContain('/super/users');
      expect(webview.style.visibility).toBe('hidden');
      expect(history.replaceState).not.toHaveBeenCalled();

      await act(async () => { webview.dispatchEvent(new Event('did-finish-load')); });

      expect(history.replaceState).toHaveBeenCalledExactlyOnceWith(history.state, '', subpage);
      expect(location.href).toBe(subpage);
      expect(renderedPage).toBe('/app/super/users');
      expect(getAddressDisplay(container).url).toContain('/super/users');
      expect(webview.style.visibility).toBe('');
      expect(onPageInfoChange).not.toHaveBeenCalledWith(expect.objectContaining({ url: entry }));
    },
  );

  it.each([
    ['http://127.0.0.1:54533/super/users', 200],
    ['http://127.0.0.1:54533/', 400],
    ['https://example.com/super/users', 400],
  ] as const)('keeps the restored page %s with HTTP %s', (url, code) => {
    const { container } = render(
      <DesignBrowserPanel projectId="restored-preview-page" initialUrl={url}
        previewServiceUrl="http://127.0.0.1:54533/"
        onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );
    const webview = container.querySelector<HTMLElement>('webview.db-webview')!;
    const executeJavaScript = vi.fn();
    Object.assign(webview, { executeJavaScript });
    dispatchWebviewNavigate(webview, url, code);
    expect(executeJavaScript).not.toHaveBeenCalled();
  });

  it('leaves an entry page redirect to another origin to the browser', async () => {
    const entry = 'http://127.0.0.1:54533/';
    const route = new URL('/super/users', entry).href;
    const redirect = 'https://example.com/sign-in';
    const { container } = render(
      <DesignBrowserPanel projectId="local-preview-redirect" initialUrl={route} previewServiceUrl={entry}
        onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );
    const webview = container.querySelector<HTMLElement>('webview.db-webview')!;
    const executeJavaScript = vi.fn(async () => true);
    Object.assign(webview, { executeJavaScript });

    await act(async () => dispatchWebviewNavigate(webview, route, 400));
    expect(webview.style.visibility).toBe('hidden');
    dispatchWebviewNavigate(webview, redirect, 200);
    await act(async () => { webview.dispatchEvent(new Event('did-finish-load')); });

    expect(executeJavaScript).toHaveBeenCalledWith(expect.stringContaining('location.replace('));
    expect(executeJavaScript).not.toHaveBeenCalledWith(expect.stringContaining('new PopStateEvent('));
    expect(getAddressDisplay(container).url).toContain('example.com/sign-in');
    expect(webview.style.visibility).toBe('');
  });

  it.each([
    { original: 'data:image/webp;base64,b3JpZ2luYWw=', extension: 'webp', contents: 'b3JpZ2luYWw=' },
    { original: null, extension: 'png', contents: 'c2NyZWVuc2hvdA==' },
    { original: 'data:image/svg+xml;base64,PHN2Zy8+', extension: 'png', contents: 'c2NyZWVuc2hvdA==' },
  ])('adds a $extension image attachment from the preview', async ({ original, extension, contents }) => {
    restoreHost?.();
    const capture = vi.fn(async () => ({
      ok: true as const, dataUrl: 'data:image/png;base64,c2NyZWVuc2hvdA==', w: 96, h: 64,
    }));
    restoreHost = installMockOpenDesignHost({ host: { capture: { page: capture } } });
    const path = `browser/added.${extension}`;
    vi.mocked(writeProjectBase64File).mockResolvedValue({
      name: path, path, size: 8, mtime: 0, kind: 'image', mime: `image/${extension}`,
    });
    const onAddImageToChat = vi.fn();
    const url = 'http://localhost:5173/';
    const { container } = render(
      <DesignBrowserPanel projectId="preview-image" initialUrl={url}
        onAddImageToChat={onAddImageToChat} onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );
    const webview = container.querySelector('webview')!;
    Object.assign(webview, {
      getURL: () => url,
      getBoundingClientRect: () => new DOMRect(50, 60, 400, 240),
      executeJavaScript: vi.fn(async () => ({
        dataUrl: original, bounds: { x: 20, y: 30, width: 96, height: 64 },
      })),
    });
    act(() => {
      webview.dispatchEvent(Object.assign(new Event('console-message'), {
        message: '__open_design_add_image_to_chat__:' + JSON.stringify({
          imageId: 1, alt: 'Preview image',
        }),
      }));
    });

    await waitFor(() => expect(onAddImageToChat).toHaveBeenCalledWith({
      path, name: 'Preview image', kind: 'image', size: 8,
    }));
    expect(writeProjectBase64File).toHaveBeenCalledExactlyOnceWith(
      'preview-image', expect.stringMatching(new RegExp(`\\.${extension}$`)), contents, null,
    );
    if (extension === 'png') {
      expect(capture).toHaveBeenCalledExactlyOnceWith({ clip: { x: 70, y: 90, width: 96, height: 64 } });
    } else {
      expect(capture).not.toHaveBeenCalled();
    }
  });

  it('shows foreground page load failures in the global error toast for four seconds', () => {
    vi.useFakeTimers();
    const panel = (browserActive: boolean) => (
      <ToastProvider>
        <DesignBrowserPanel projectId="browser-load-failure" initialUrl="http://localhost:5173/" browserActive={browserActive}
          onOpenFile={() => {}} onRefreshFiles={() => {}} />
      </ToastProvider>
    );
    const { container, rerender } = render(panel(true));
    const webview = container.querySelector('webview.db-webview')!;
    const fail = (errorCode: number, isMainFrame: boolean) => act(() => {
      webview.dispatchEvent(Object.assign(new Event('did-fail-load'), {
        errorCode, isMainFrame, errorDescription: 'ERR_CONNECTION_REFUSED',
        validatedURL: 'http://localhost:5173/',
      }));
    });
    fail(-3, true);
    fail(-102, false);
    expect(screen.queryByText(/Could not open/)).toBeNull();
    fail(-102, true);
    const toast = screen.getByRole('alert');
    expect(toast).toHaveTextContent('Could not open http://localhost:5173/ (ERR_CONNECTION_REFUSED)');
    expect(toast).toHaveClass('placement-top');
    expect(toast.closest('[data-toast-viewport]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    act(() => vi.advanceTimersByTime(3999));
    expect(screen.getByRole('alert')).toBe(toast);
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(panel(false));
    fail(-102, true);
    expect(screen.queryByText(/Could not open/)).toBeNull();
  });

  it.each(['http://localhost:5173/', 'https://example.com/'])(
    'uses the desktop-approved session partition when opening %s', (url) => {
      const { container } = render(
        <DesignBrowserPanel projectId="browser-partition" initialUrl={url}
          onOpenFile={() => {}} onRefreshFiles={() => {}} />,
      );
      const webview = container.querySelector('webview.db-webview');
      expect(webview?.getAttribute('partition')).toBe('persist:hi-design-team-design-browser');
      expect(webview?.getAttribute('src')).toBe(url);
    },
  );

  it('keeps external browser mutation and annotation tools hidden', () => {
    render(
      <DesignBrowserPanel
        projectId="proj-webview-more-tools"
        initialTitle="Example"
        initialUrl="https://example.com"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Tune element' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit live DOM' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'AI edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'In-place editing' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Inspiration' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save Page Brief' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Screenshot' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));

    expect(screen.queryByRole('menuitem', { name: /Tune Element/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Edit Live DOM/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Edit HTML/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Mark' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Comment' })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Copy Screenshot' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Inspiration' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Save Page Brief' })).toBeTruthy();
  });

  it('sends a selected development-preview element with the author’s instruction', async () => {
    const url = 'http://127.0.0.1:5173/orders';
    const target = {
      elementId: 'approve', selector: '#approve', label: 'button', text: 'Approve',
      position: { x: 10, y: 10, width: 100, height: 30 }, htmlHint: '<button>',
    };
    const canEditPage = vi.fn(async () => true);
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { container } = render(
      <DesignBrowserPanel projectId="ai-edit" initialUrl={url} developmentPreviewEditing={{ disabled: false, canEditPage, send }}
        onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );
    const webview = container.querySelector('webview')!;
    Object.assign(webview, {
      getURL: () => url,
      executeJavaScript: vi.fn(async (script: string) => script.includes('const expectedPageUrl') ? target : []),
    });

    fireEvent.click(screen.getByRole('button', { name: 'AI edit' }));
    const prompt = await screen.findByRole('textbox', { name: 'What should change about this element?' });
    expect(canEditPage).toHaveBeenCalledWith(url);
    expect(screen.getByRole('button', { name: /^Send$/ })).toBeDisabled();
    fireEvent.change(prompt, { target: { value: 'Rename it to Submit for approval' } });
    fireEvent.click(screen.getByRole('button', { name: /^Send$/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not send');
    expect(prompt).toHaveValue('Rename it to Submit for approval');
    expect(send).toHaveBeenCalledWith(url, expect.objectContaining(target), 'Rename it to Submit for approval');

    fireEvent.click(screen.getByRole('button', { name: /^Send$/ }));
    expect(await screen.findByText('Edit request sent to this chat.')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'What should change about this element?' })).toBeNull();
  });

  it('does not pick elements after a development-preview tab navigates to an unregistered page', async () => {
    const url = 'https://example.com';
    const canEditPage = vi.fn(async () => false);
    const send = vi.fn();
    const { container } = render(
      <DesignBrowserPanel projectId="ai-edit-unregistered" initialUrl={url} developmentPreviewEditing={{ disabled: false, canEditPage, send }}
        onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );
    const executeJavaScript = vi.fn();
    Object.assign(container.querySelector('webview')!, { getURL: () => url, executeJavaScript });
    fireEvent.click(screen.getByRole('button', { name: 'AI edit' }));
    expect(await screen.findByText(/AI editing is available on the running development preview/)).toBeVisible();
    expect(canEditPage).toHaveBeenCalledWith(url);
    expect(executeJavaScript.mock.calls.some(([script]) => script.includes('const expectedPageUrl'))).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('opens the browser menu and highlights Download Page for attention requests', async () => {
    const navigateRequest = { url: 'https://example.com', nonce: 1 };
    const attentionRequest = { action: 'download-page' as const, nonce: 1 };
    const view = render(
      <DesignBrowserPanel
        projectId="proj-webview-download-attention"
        initialTitle="Example"
        initialUrl="https://example.com"
        navigateRequest={navigateRequest}
        attentionRequest={attentionRequest}
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );

    const downloadItem = await screen.findByRole('menuitem', { name: 'Download Page' });
    expect(downloadItem.classList.contains('is-attention')).toBe(true);
    const assistGuide = view.container.querySelector('.db-download-assist');
    expect(assistGuide).toBeTruthy();
    expect(assistGuide?.textContent).toContain('When the page is ready, click Download Page');
    expect(view.container.querySelector('.db-status')).toBeNull();

    view.rerender(
      <DesignBrowserPanel
        projectId="proj-webview-download-attention"
        initialTitle="Example"
        initialUrl="https://example.com"
        navigateRequest={{ ...navigateRequest }}
        attentionRequest={attentionRequest}
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('menuitem', { name: 'Download Page' })).toBeTruthy();
  });

  it('closes the browser menu and uses the status toast while downloading a page snapshot', async () => {
    let resolveCapture: (value: unknown) => void = () => {};
    const capturePromise = new Promise<unknown>((resolve) => {
      resolveCapture = resolve;
    });
    vi.mocked(writeProjectTextFile).mockImplementation(async (_projectId, name) => ({
      kind: 'code',
      mime: 'application/json',
      mtime: 1,
      name,
      size: 1,
      type: 'file',
    }));
    const onOpenFile = vi.fn();
    const { container } = render(
      <DesignBrowserPanel
        projectId="proj-webview-download-toast"
        initialTitle="Example"
        initialUrl="https://example.com"
        onOpenFile={onOpenFile}
        onRefreshFiles={() => {}}
      />,
    );
    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
    };
    webview.executeJavaScript = vi.fn(() => capturePromise);

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    const downloadItem = screen.getByRole('menuitem', { name: 'Download Page' });
    expect(downloadItem.classList.contains('is-loading')).toBe(false);

    fireEvent.click(downloadItem);

    expect(screen.queryByRole('menuitem', { name: 'Download Page' })).toBeNull();
    expect(screen.getByText(/Saving page snapshot/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    expect((screen.getByRole('menuitem', { name: 'Copy Screenshot' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('menuitem', { name: 'Save Page Brief' }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('menuitem', { name: 'Download Page' }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      resolveCapture({
        title: 'Example',
        url: 'https://example.com',
        html: '<!doctype html><html><body>Example</body></html>',
        css: '',
        resources: [],
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText(/Saved page snapshot/)).toBeTruthy();
    });
    expect(onOpenFile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Design Files' }));

    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onOpenFile.mock.calls[0]?.[0]).toMatch(/^browser\/snapshots\/example\.com-/);
    expect(onOpenFile.mock.calls[0]?.[0]).toMatch(/\/manifest\.json$/);
  });

  it('shows elapsed snapshot time and cancels a pending page snapshot', async () => {
    vi.useFakeTimers();
    let resolveCapture: (value: unknown) => void = () => {};
    const capturePromise = new Promise<unknown>((resolve) => {
      resolveCapture = resolve;
    });
    vi.mocked(writeProjectTextFile).mockImplementation(async (_projectId, name) => ({
      kind: 'code',
      mime: 'application/json',
      mtime: 1,
      name,
      size: 1,
      type: 'file',
    }));
    const onPageSnapshotToast = vi.fn();
    const { container } = render(
      <DesignBrowserPanel
        projectId="proj-webview-download-cancel"
        initialTitle="Example"
        initialUrl="https://example.com"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
        onPageSnapshotToast={onPageSnapshotToast}
      />,
    );
    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
    };
    webview.executeJavaScript = vi.fn(() => capturePromise);

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download Page' }));

    expect(container.querySelector('.db-status')).toBeNull();
    expect(onPageSnapshotToast).toHaveBeenLastCalledWith(expect.objectContaining({
      elapsedSeconds: 0,
      status: 'loading',
    }));

    act(() => {
      vi.advanceTimersByTime(2100);
    });

    expect(container.querySelector('.db-status')).toBeNull();
    expect(onPageSnapshotToast).toHaveBeenLastCalledWith(expect.objectContaining({
      elapsedSeconds: 2,
      status: 'loading',
    }));

    const latestToast = onPageSnapshotToast.mock.calls.at(-1)?.[0];
    expect(latestToast?.onCancel).toEqual(expect.any(Function));
    act(() => {
      latestToast?.onCancel?.();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelector('.db-status')).toBeNull();
    expect(onPageSnapshotToast).toHaveBeenLastCalledWith(expect.objectContaining({
      elapsedSeconds: 2,
      status: 'canceled',
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    expect((screen.getByRole('menuitem', { name: 'Download Page' }) as HTMLButtonElement).disabled).toBe(false);

    await act(async () => {
      resolveCapture({
        title: 'Example',
        url: 'https://example.com',
        html: '<!doctype html><html><body>Example</body></html>',
        css: '',
        resources: [],
      });
      await Promise.resolve();
    });
  });

  it('does not restart the snapshot progress effect when the parent toast callback changes identity', async () => {
    function UnstableToastCallbackHarness() {
      const [toastEventCount, setToastEventCount] = useState(0);
      return (
        <>
          <span data-testid="toast-event-count">{toastEventCount}</span>
          <DesignBrowserPanel
            projectId="proj-webview-download-unstable-toast"
            initialTitle="Example"
            initialUrl="https://example.com"
            onOpenFile={() => {}}
            onRefreshFiles={() => {}}
            onPageSnapshotToast={() => setToastEventCount((count) => count + 1)}
          />
        </>
      );
    }

    const capturePromise = new Promise<unknown>(() => {});
    const { container } = render(<UnstableToastCallbackHarness />);
    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
    };
    webview.executeJavaScript = vi.fn(() => capturePromise);

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download Page' }));

    await waitFor(() => {
      expect(screen.getByTestId('toast-event-count').textContent).toBe('1');
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('toast-event-count').textContent).toBe('1');
  });

  it('saves only HTML + CSS and never fetches page assets', async () => {
    // Design-system extraction reads back nothing but page.html + styles.css
    // (ProjectView.readLocalBrowserPageArchiveSnapshot → extract-from-html posts
    // only { html, css, baseUrl }), so Download Page must not fan out to the
    // page's images/fonts/scripts even when the capture lists them.
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('should not fetch assets'));
    const writes: Array<{ name: string; content: string }> = [];
    vi.mocked(writeProjectTextFile).mockImplementation(async (_projectId, name, content) => {
      writes.push({ name, content: String(content ?? '') });
      return { kind: 'code', mime: 'application/json', mtime: 1, name, size: 1, type: 'file' };
    });
    const { container } = render(
      <DesignBrowserPanel
        projectId="proj-webview-download-essentials"
        initialTitle="Example"
        initialUrl="https://example.com"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );
    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
    };
    webview.executeJavaScript = vi.fn().mockResolvedValue({
      title: 'Example',
      url: 'https://example.com',
      html: '<!doctype html><html><body>Example</body></html>',
      css: 'body{color:#111}',
      resources: [{ kind: 'image', url: 'https://cdn.example.test/hero.png' }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download Page' }));

    await waitFor(() => {
      expect(screen.getByText(/Saved page snapshot/)).toBeTruthy();
    });

    // The listed image is never fetched, and the manifest records no resources.
    // (`/api/workspace/context` is the unrelated workspace-identity read every
    // mounted DesignBrowserPanel now fires via useWorkspaceContext — filtered
    // out here since it isn't a page asset.)
    const assetFetchCalls = fetchMock.mock.calls.filter(
      ([url]) => url !== '/api/workspace/context',
    );
    expect(assetFetchCalls).toEqual([]);
    expect(writes.find((w) => w.name.endsWith('/page.html'))?.content).toContain('Example');
    expect(writes.find((w) => w.name.endsWith('/styles.css'))?.content).toContain('#111');
    const manifestWrite = writes.find((w) => w.name.endsWith('/manifest.json'));
    expect(manifestWrite).toBeTruthy();
    expect(JSON.parse(manifestWrite!.content).resources).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    expect((screen.getByRole('menuitem', { name: 'Download Page' }) as HTMLButtonElement).disabled).toBe(false);

    fetchMock.mockRestore();
  });

  it('does not re-fire the snapshot ticker when the parent recreates onPageSnapshotToast', async () => {
    // Regression for "Maximum update depth exceeded": the 1s progress ticker's
    // publish() emits a toast → the parent's setState re-renders and hands back a
    // fresh onPageSnapshotToast identity. While that identity was an effect dep,
    // every such render tore down and re-ran the effect, whose immediate publish()
    // looped the cycle. The effect must subscribe to `archiveSaving` only.
    let resolveCapture: (value: unknown) => void = () => {};
    const capturePromise = new Promise<unknown>((resolve) => {
      resolveCapture = resolve;
    });
    vi.mocked(writeProjectTextFile).mockResolvedValue({
      kind: 'code',
      mime: 'application/json',
      mtime: 1,
      name: 'x',
      size: 1,
      type: 'file',
    });
    const toastSpy = vi.fn();
    // Mirrors FileWorkspace: a brand-new onPageSnapshotToast on every render.
    function Harness({ nonce }: { nonce: number }) {
      void nonce;
      return (
        <DesignBrowserPanel
          projectId="proj-snapshot-ticker-stable"
          initialTitle="Example"
          initialUrl="https://example.com"
          onOpenFile={() => {}}
          onRefreshFiles={() => {}}
          onPageSnapshotToast={(event) => toastSpy(event)}
        />
      );
    }
    const view = render(<Harness nonce={0} />);
    const webview = view.container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
    };
    // Leave the capture pending so the snapshot stays in-progress (archiveSaving
    // true) across the parent re-renders below.
    webview.executeJavaScript = vi.fn(() => capturePromise);

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download Page' }));

    const baseline = toastSpy.mock.calls.length;
    for (let i = 1; i <= 5; i += 1) {
      view.rerender(<Harness nonce={i} />);
    }

    // No timer advanced, so any growth here means the effect re-ran per render —
    // the regressed behavior. The fixed effect ignores onPageSnapshotToast churn.
    expect(toastSpy.mock.calls.length).toBe(baseline);

    resolveCapture({
      title: 'Example',
      url: 'https://example.com',
      html: '<!doctype html><html><body>Example</body></html>',
      css: '',
      resources: [],
    });
    await act(async () => {
      await Promise.resolve();
    });
  });

  it('searches inspiration actions and adds an operation prompt for the current browser tab', () => {
    const onRequestBrowserUsePrompt = vi.fn();

    render(
      <I18nProvider initial="zh-CN">
        <DesignBrowserPanel
          projectId="proj-webview-browser-use"
          initialTitle="Example"
          initialUrl="https://example.com"
          onOpenFile={() => {}}
          onRefreshFiles={() => {}}
          onRequestBrowserUsePrompt={onRequestBrowserUsePrompt}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '浏览器菜单' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '灵感' }));
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索灵感' }), {
      target: { value: '字体' },
    });
    expect(screen.queryByRole('menuitem', { name: /validate_view/ })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /extract_fonts/ }));

    expect(onRequestBrowserUsePrompt).toHaveBeenCalledTimes(1);
    const prompt = onRequestBrowserUsePrompt.mock.calls[0]?.[0] as string;
    expect(prompt).toContain('@agent-browser');
    expect(prompt).toContain('Operation: extract_fonts');
    expect(prompt).toContain('- title: Example');
    expect(prompt).toContain('- url: https://example.com');
    expect(prompt).toContain('browser-use / browser-harness style evidence');
  });

  it('opens the project share dialog from the development-tools browser action', () => {
    render(
      <I18nProvider initial="zh-CN">
        <DesignBrowserPanel
          projectId="proj-webview-share"
          projectName="分享项目"
          browserTabId={DEVELOPMENT_PREVIEW_TAB_ID}
          initialUrl="https://example.com"
          onOpenFile={() => {}}
          onRefreshFiles={() => {}}
        />
      </I18nProvider>,
    );

    const shareButton = screen.getByRole('button', { name: '分享' });
    expect(shareButton).toHaveClass('db-share-button');
    expect(shareButton).toHaveClass('primary');
    fireEvent.click(shareButton);

    const dialog = screen.getByRole('dialog', { name: 'Share' });
    expect(dialog).toHaveTextContent('分享项目');
    expect(dialog.getAttribute('data-entry-file')).toBe('');
  });

  it('gates Vue browser sharing on compiled artifact state', async () => {
    const developerToolsStatus = (buildStatus: 'building' | 'ready' | null) => ({
      preview: {
        state: 'stopped',
        url: null,
        pid: null,
        error: null,
        output: '',
        canRestart: false,
        generation: 0,
      },
      build: buildStatus ? {
        id: 'build-1',
        status: buildStatus,
        sourceFile: 'index.html',
        outputFile: 'preview-dist/index.html',
        sourceDigest: null,
        outputDigest: null,
        startedAt: 1,
        completedAt: null,
        error: null,
      } : null,
    });
    requestDeveloperToolsMock
      .mockResolvedValueOnce({ status: developerToolsStatus(null) })
      .mockResolvedValueOnce({
        status: developerToolsStatus('building'),
        prompt: 'AI:prompt-build',
      })
      .mockResolvedValue({ status: developerToolsStatus('building') });
    const onDevelopmentPrompt = vi.fn(async () => undefined);

    render(
      <I18nProvider initial="zh-CN">
        <DesignBrowserPanel
          projectId="proj-webview-vue-share"
          projectName="Vue 项目"
          projectFramework="vue"
          browserTabId={DEVELOPMENT_PREVIEW_TAB_ID}
          activeConversationId="conversation-1"
          onDevelopmentPrompt={onDevelopmentPrompt}
          initialUrl="https://example.com"
          onOpenFile={() => {}}
          onRefreshFiles={() => {}}
        />
      </I18nProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '分享' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Share' }).getAttribute('data-vue-state')).toBe('uncompiled');
    });
    expect(requestDeveloperToolsMock).toHaveBeenCalledWith(
      'proj-webview-vue-share',
      'conversation-1',
      null,
      undefined,
      expect.any(AbortSignal),
    );

    fireEvent.click(screen.getByRole('button', { name: 'mock-compile' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Share' }).getAttribute('data-vue-state')).toBe('building');
    });
    expect(requestDeveloperToolsMock).toHaveBeenCalledWith(
      'proj-webview-vue-share',
      'conversation-1',
      null,
      { action: 'prompt-build' },
    );
    expect(onDevelopmentPrompt).toHaveBeenCalledWith('AI:prompt-build', 'build');

    requestDeveloperToolsMock.mockResolvedValue({ status: developerToolsStatus('ready') });
    fireEvent.click(screen.getByRole('button', { name: 'mock-close' }));
    fireEvent.click(screen.getByRole('button', { name: '分享' }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Share' }).getAttribute('data-vue-state')).toBe('ready');
    });
  });

  it('pins the webview src to the load target when the guest commits a redirected URL', () => {
    // Regression guard for the blank-page bug: the embedded <webview> rendered
    // but never painted because did-navigate fed the committed (trailing-slash)
    // URL straight back into the src prop, so Electron re-navigated and aborted
    // the in-flight load (ERR_ABORTED -3). The load target (src) must stay put
    // while only the address bar follows the committed URL.
    const { container } = render(
      <DesignBrowserPanel projectId="proj-webview" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'example.com' } });
    fireEvent.submit(input.closest('form')!);

    const webview = container.querySelector('webview.db-webview') as HTMLElement | null;
    expect(webview).not.toBeNull();
    // The bare domain is normalized to https and becomes the load target.
    expect(webview!.getAttribute('src')).toBe('https://example.com');
    expect(getAddressDisplay(container).url).toBe('https://example.com');

    // The guest commits a redirect that appends a trailing slash.
    dispatchWebviewNavigate(webview!, 'https://example.com/');

    // The address bar follows the committed URL...
    expect(getAddressDisplay(container).url).toBe('https://example.com/');
    // ...but the src remains the original target, so no abort/reload loop.
    expect(webview!.getAttribute('src')).toBe('https://example.com');
  });

  it('changes the src only when the user navigates to a new target', () => {
    const { container } = render(
      <DesignBrowserPanel projectId="proj-webview-2" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://gsap.com' } });
    fireEvent.submit(input.closest('form')!);

    const webview = container.querySelector('webview.db-webview') as HTMLElement;
    expect(webview.getAttribute('src')).toBe('https://gsap.com');

    // An in-page navigation event must not move the load target.
    dispatchWebviewNavigate(webview, 'https://gsap.com/docs/');
    expect(webview.getAttribute('src')).toBe('https://gsap.com');
    expect(getAddressDisplay(container).url).toBe('https://gsap.com/docs/');

    // A fresh user navigation does move it.
    fireEvent.change(input, { target: { value: 'unsplash.com' } });
    fireEvent.submit(input.closest('form')!);
    expect(webview.getAttribute('src')).toBe('https://unsplash.com');
  });

  it('swallows benign Electron webview ERR_ABORTED loadURL rejections', async () => {
    const { container } = render(
      <DesignBrowserPanel
        projectId="proj-webview-aborted-load"
        initialUrl="https://example.com"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );

    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      loadURL?: (url: string) => Promise<void>;
    };
    const loadURL = vi.fn().mockRejectedValue(
      new Error("ERR_ABORTED (-3) loading 'https://mobbin.com/'"),
    );
    webview.loadURL = loadURL;

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'mobbin.com' } });
    fireEvent.submit(input.closest('form')!);

    await waitFor(() => expect(loadURL).toHaveBeenCalledWith('https://mobbin.com'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(webview.getAttribute('src')).toBe('https://example.com');
    expect(getAddressDisplay(container).url).toBe('https://mobbin.com');
  });

  it('derives back and forward availability from the committed navigation stack', () => {
    const { container } = render(
      <DesignBrowserPanel projectId="proj-webview-3" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'example.com' } });
    fireEvent.submit(input.closest('form')!);

    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      loadURL?: (url: string) => void;
    };
    const loadURL = vi.fn();
    webview.loadURL = loadURL;

    const backButton = screen.getByRole('button', { name: 'Go Back' }) as HTMLButtonElement;
    const forwardButton = screen.getByRole('button', { name: 'Go Forward' }) as HTMLButtonElement;
    expect(backButton.disabled).toBe(false);
    expect(backButton.parentElement?.getAttribute('data-tooltip')).toBe('Go Back');

    dispatchWebviewNavigate(webview, 'https://example.com/');
    expect(backButton.disabled).toBe(false);

    dispatchWebviewNavigate(webview, 'https://example.com/docs/');
    expect(getAddressDisplay(container).url).toBe('https://example.com/docs/');
    expect(backButton.disabled).toBe(false);
    expect(forwardButton.disabled).toBe(true);

    fireEvent.click(backButton);
    expect(loadURL).toHaveBeenCalledWith('https://example.com/');
    expect(forwardButton.disabled).toBe(false);
  });

  it('treats the start page as the previous browser step after the first address navigation', () => {
    const { container } = render(
      <DesignBrowserPanel projectId="proj-webview-home-back" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    expect(screen.getByText('Reference Board')).toBeTruthy();

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://dribbble.com/' } });
    fireEvent.submit(input.closest('form')!);

    const webview = container.querySelector('webview.db-webview') as HTMLElement | null;
    expect(webview?.getAttribute('src')).toBe('https://dribbble.com/');

    const backButton = screen.getByRole('button', { name: 'Go Back' }) as HTMLButtonElement;
    const forwardButton = screen.getByRole('button', { name: 'Go Forward' }) as HTMLButtonElement;
    expect(backButton.disabled).toBe(false);
    expect(forwardButton.disabled).toBe(true);

    fireEvent.click(backButton);

    expect(screen.getByText('Reference Board')).toBeTruthy();
    expect(container.querySelector('webview.db-webview')).toBeNull();
    expect((screen.getByLabelText('Browser address') as HTMLInputElement).value).toBe('');
    expect(backButton.disabled).toBe(true);
    expect(forwardButton.disabled).toBe(false);

    fireEvent.click(forwardButton);

    expect(container.querySelector('webview.db-webview')?.getAttribute('src')).toBe('https://dribbble.com/');
  });

  it('uses native webview history for back navigation when Chromium has it cached', () => {
    const { container } = render(
      <DesignBrowserPanel projectId="proj-webview-native" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'example.com' } });
    fireEvent.submit(input.closest('form')!);

    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      canGoBack?: () => boolean;
      goBack?: () => void;
      loadURL?: (url: string) => void;
    };
    dispatchWebviewNavigate(webview, 'https://example.com/');
    dispatchWebviewNavigate(webview, 'https://example.com/docs/');

    const goBack = vi.fn();
    const loadURL = vi.fn();
    webview.canGoBack = () => true;
    webview.goBack = goBack;
    webview.loadURL = loadURL;

    fireEvent.click(screen.getByRole('button', { name: 'Go Back' }));

    expect(goBack).toHaveBeenCalledTimes(1);
    expect(loadURL).not.toHaveBeenCalled();
  });

  it('shows extracted page titles in the passive address display and history suggestions', () => {
    const { container } = render(
      <DesignBrowserPanel projectId="proj-webview-title" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://www.baidu.com' } });
    fireEvent.submit(input.closest('form')!);

    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      getTitle?: () => string;
      getURL?: () => string;
    };
    webview.getURL = () => 'https://www.baidu.com/';
    webview.getTitle = () => '百度一下，你就知道';
    dispatchWebviewNavigate(webview, 'https://www.baidu.com/');
    dispatchWebviewTitle(webview, '百度一下，你就知道');
    fireEvent.blur(input);

    expect(getAddressDisplay(container)).toMatchObject({
      title: '百度一下，你就知道',
      url: 'https://www.baidu.com',
    });

    fireEvent.focus(input);
    expect(input.value).toBe('https://www.baidu.com/');
    expect(screen.getByRole('option', { name: /百度一下，你就知道/ })).toBeTruthy();
  });

  it('opens all reference suggestions by default from the address bar', () => {
    render(
      <DesignBrowserPanel projectId="proj-webview-suggestions" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    fireEvent.focus(screen.getByLabelText('Browser address'));

    expect(screen.getByRole('option', { name: /Whirrls/ })).toBeTruthy();
    expect(screen.getByRole('option', { name: /Startups Gallery/ })).toBeTruthy();
  });

  it('closes address suggestions when the address input blurs outside the address bar', () => {
    render(
      <DesignBrowserPanel projectId="proj-webview-suggestions-blur" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    const input = screen.getByLabelText('Browser address');
    fireEvent.focus(input);

    expect(screen.getByRole('listbox')).toBeTruthy();

    fireEvent.blur(input, { relatedTarget: null });

    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('keeps the browser fallback content free of desktop-only overlay banners', () => {
    restoreHost?.();
    restoreHost = null;

    const { container } = render(
      <DesignBrowserPanel projectId="proj-browser-fallback" onOpenFile={() => {}} onRefreshFiles={() => {}} />,
    );

    const input = screen.getByLabelText('Browser address') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://example.com' } });
    fireEvent.submit(input.closest('form')!);

    expect(container.querySelector('iframe')).not.toBeNull();
    expect(screen.queryByText('Embedded browser controls are available in the desktop app.')).toBeNull();
  });

  it('does not render saved comment markers in the browser fallback iframe', () => {
    restoreHost?.();
    restoreHost = null;

    const previewComments = [{
      id: 'comment-fallback-1',
      projectId: 'proj-browser-fallback-comments',
      conversationId: 'conv-1',
      filePath: 'browser:https://example.com',
      elementId: 'dom:#card',
      selector: '#card',
      label: 'article.card',
      note: 'Review this card',
      text: 'Card',
      position: { x: 24, y: 32, width: 240, height: 160 },
      htmlHint: '<article id="card">',
      status: 'open' as const,
      createdAt: 1,
      updatedAt: 1,
    }];

    const { container } = render(
      <DesignBrowserPanel
        initialUrl="https://example.com"
        projectId="proj-browser-fallback-comments"
        previewComments={previewComments}
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );

    expect(container.querySelector('iframe')).not.toBeNull();
    expect(container.querySelector('.db-comment-layer')).toBeNull();
    expect(container.querySelector('.db-comment-marker')).toBeNull();
  });

  it('does not expose page annotation controls in the external browser', () => {
    const { container } = render(
      <I18nProvider initial="zh-CN">
        <DesignBrowserPanel
          initialUrl="https://example.com"
          projectId="proj-webview-mark-i18n"
          onOpenFile={() => {}}
          onRefreshFiles={() => {}}
        />
      </I18nProvider>,
    );

    expect(screen.queryByRole('button', { name: '标记' })).toBeNull();
    expect(screen.queryByRole('button', { name: '评论' })).toBeNull();
    expect(container.querySelector('.ri-pencil-line')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Annotate page' })).toBeNull();
  });

  it('does not start browser element comments from the external browser toolbar', () => {
    const onSendBoardCommentAttachments = vi.fn(async (_attachments: unknown[], _images?: File[]) => ({
      status: 'queued' as const,
      commentIds: [],
    }));
    const { container } = render(
      <DesignBrowserPanel
        initialUrl="https://example.com"
        projectId="proj-webview-comment-queue"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
        onSendBoardCommentAttachments={onSendBoardCommentAttachments}
        sendDisabled
      />,
    );

    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
    };
    webview.executeJavaScript = vi.fn();

    expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Comment' })).toBeNull();
    expect(screen.queryByTestId('comment-popover-input')).toBeNull();
    expect(onSendBoardCommentAttachments).not.toHaveBeenCalled();
    expect(webview.executeJavaScript).not.toHaveBeenCalled();
  });

  it('keeps Download Page guidance inside the Browser panel when the workspace owns snapshot toasts', async () => {
    const attentionRequest = { action: 'download-page' as const, nonce: 1 };
    const { container } = render(
      <DesignBrowserPanel
        projectId="proj-webview-download-attention-parent-toast"
        initialTitle="Example"
        initialUrl="https://example.com"
        attentionRequest={attentionRequest}
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
        onPageSnapshotToast={() => {}}
      />,
    );

    const downloadItem = await screen.findByRole('menuitem', { name: 'Download Page' });
    expect(downloadItem.classList.contains('is-attention')).toBe(true);
    expect(container.querySelector('.db-download-assist')).toBeTruthy();
    expect(container.querySelector('.db-status')).toBeNull();
  });

  it('does not render saved browser comment markers in the external browser', async () => {
    const previewComments = [{
      id: 'comment-1',
      projectId: 'proj-webview-live-comment-marker',
      conversationId: 'conv-1',
      filePath: 'browser:https://example.com',
      elementId: 'dom:#card',
      selector: '#card',
      label: 'article.card',
      note: 'Review this card',
      text: 'Card',
      position: { x: 24, y: 32, width: 240, height: 160 },
      htmlHint: '<article id="card">',
      status: 'open' as const,
      createdAt: 1,
      updatedAt: 1,
    }];
    const { container } = render(
      <DesignBrowserPanel
        initialUrl="https://example.com"
        projectId="proj-webview-live-comment-marker"
        previewComments={previewComments}
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );

    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
    };
    webview.executeJavaScript = vi.fn(async () => []);

    await act(async () => {
      await Promise.resolve();
    });

    expect(webview.executeJavaScript).not.toHaveBeenCalled();
    expect(container.querySelector('.db-comment-layer')).toBeNull();
    expect(container.querySelector('.db-comment-marker')).toBeNull();
  });

  it('keeps browser screenshot capture available after hiding annotation tools', async () => {
    restoreHost?.();
    const capturePage = vi.fn(async () => {
      expect(document.querySelector('.preview-draw-toolbar')).toBeNull();
      return { ok: true as const, dataUrl: 'data:image/png;base64,cG5n', w: 10, h: 10 };
    });
    restoreHost = installMockOpenDesignHost({
      host: { capture: { page: capturePage } },
    });

    const { container } = render(
      <DesignBrowserPanel
        initialUrl="https://example.com"
        projectId="proj-webview-screenshot-hides-tools"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Mark' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Comment' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Screenshot' }));

    await waitFor(() => expect(capturePage).toHaveBeenCalledTimes(1));
  });

  it('turns the reload button into a stop control while the page is loading', () => {
    const { container } = render(
      <DesignBrowserPanel
        projectId="proj-webview-stop-loading"
        initialTitle="Example"
        initialUrl="https://example.com"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );
    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      stop?: ReturnType<typeof vi.fn>;
    };
    const stop = vi.fn();
    webview.stop = stop;

    // Idle: the control reloads.
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stop loading' })).toBeNull();

    // While loading, the same control becomes a Chrome-style stop affordance.
    act(() => {
      webview.dispatchEvent(new Event('did-start-loading'));
    });
    const stopButton = screen.getByRole('button', { name: 'Stop loading' });
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();

    fireEvent.click(stopButton);

    // Clicking halts the in-flight navigation and returns to the reload control.
    expect(stop).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });

  it('stops a stuck load before capturing the page snapshot', async () => {
    vi.mocked(writeProjectTextFile).mockImplementation(async (_projectId, name) => ({
      kind: 'code',
      mime: 'application/json',
      mtime: 1,
      name,
      size: 1,
      type: 'file',
    }));
    const { container } = render(
      <DesignBrowserPanel
        projectId="proj-webview-download-stops-load"
        initialTitle="Example"
        initialUrl="https://example.com"
        onOpenFile={() => {}}
        onRefreshFiles={() => {}}
      />,
    );
    const webview = container.querySelector('webview.db-webview') as HTMLElement & {
      executeJavaScript?: ReturnType<typeof vi.fn>;
      stop?: ReturnType<typeof vi.fn>;
    };
    const stop = vi.fn();
    webview.stop = stop;
    webview.executeJavaScript = vi.fn().mockResolvedValue({
      title: 'Example',
      url: 'https://example.com',
      html: '<!doctype html><html><body>Example</body></html>',
      css: '',
      resources: [],
    });

    // The page is wedged mid-load (perpetual top-left spinner), which is exactly
    // when Download Page would otherwise hang waiting on a load that never ends.
    act(() => {
      webview.dispatchEvent(new Event('did-start-loading'));
    });

    fireEvent.click(screen.getByRole('button', { name: 'Browser menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Download Page' }));

    // The download halts the in-flight load first, then captures the current DOM.
    expect(stop).toHaveBeenCalledTimes(1);
    expect(webview.executeJavaScript).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(screen.getByText(/Saved page snapshot/)).toBeTruthy();
    });
  });
});
