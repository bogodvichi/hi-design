// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectFile } from '../../src/types';

const {
  captureHostIframeSnapshotMock,
  downloadImageDataUrlMock,
  exportProjectImageDataUrlMock,
  exportProjectAsPptxMock,
  imageDataUrlToBlobMock,
  isOpenDesignHostAvailableMock,
  prepareImageExportTargetMock,
  requestPreviewSnapshotMock,
  saveImageBlobMock,
} = vi.hoisted(() => ({
  captureHostIframeSnapshotMock: vi.fn(),
  downloadImageDataUrlMock: vi.fn(),
  exportProjectImageDataUrlMock: vi.fn(),
  exportProjectAsPptxMock: vi.fn(),
  imageDataUrlToBlobMock: vi.fn(),
  // Default: no desktop host, so existing tests exercise the host-snapshot
  // fallback path exactly as before. The runtime-deck test flips this on.
  isOpenDesignHostAvailableMock: vi.fn(() => false),
  prepareImageExportTargetMock: vi.fn(),
  requestPreviewSnapshotMock: vi.fn(),
  saveImageBlobMock: vi.fn(),
}));

vi.mock('../../src/runtime/exports', async () => {
  const actual = await vi.importActual<typeof import('../../src/runtime/exports')>(
    '../../src/runtime/exports',
  );
  return {
    ...actual,
    captureHostIframeSnapshot: captureHostIframeSnapshotMock,
    downloadImageDataUrl: downloadImageDataUrlMock,
    exportProjectImageDataUrl: exportProjectImageDataUrlMock,
    exportProjectAsPptx: exportProjectAsPptxMock,
    imageDataUrlToBlob: imageDataUrlToBlobMock,
    isOpenDesignHostAvailable: isOpenDesignHostAvailableMock,
    prepareImageExportTarget: prepareImageExportTargetMock,
    requestPreviewSnapshot: requestPreviewSnapshotMock,
  };
});

import { FileViewer } from '../../src/components/FileViewer';

const CAPTURE_FAILED_TEXT =
  "Image capture failed. Please try again or use your browser's screenshot tool.";

function htmlFile(): ProjectFile {
  return {
    name: 'workspace.html',
    path: 'workspace.html',
    type: 'file',
    size: 1024,
    mtime: 1710000000,
    kind: 'html',
    mime: 'text/html',
    artifactManifest: {
      version: 1,
      kind: 'html',
      title: 'Workspace',
      entry: 'workspace.html',
      renderer: 'html',
      exports: ['html'],
    },
  };
}

function renderHtmlPreview(
  liveHtml = '<html><body><main>Workspace</main></body></html>',
  expectedRenderMode: 'url-load' | 'srcdoc' = 'url-load',
) {
  const view = render(
    <FileViewer
      projectId="project-1"
      projectKind="prototype"
      file={htmlFile()}
      liveHtml={liveHtml}
    />,
  );
  const { container } = view;
  const activeFrame = screen.getByTestId('artifact-preview-frame') as HTMLIFrameElement;
  expect(activeFrame.getAttribute('data-od-render-mode')).toBe(expectedRenderMode);
  const srcDocFrame = container.querySelector<HTMLIFrameElement>('iframe[data-od-render-mode="srcdoc"]');
  expect(srcDocFrame).toBeTruthy();
  fireEvent.load(srcDocFrame as HTMLIFrameElement);
  return { ...view, activeFrame, srcDocFrame: srcDocFrame as HTMLIFrameElement };
}

async function openToolbarSubmenu(name: string | RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name }));
}

async function openImageExportDialog() {
  await openToolbarSubmenu('Export');
  fireEvent.click(screen.getByRole('menuitem', { name: /export as image/i }));
  expect(await screen.findByRole('dialog', { name: /export as image/i })).toBeTruthy();
}

async function waitForExportButton() {
  const dialog = await screen.findByRole('dialog', { name: 'Export as image' });
  const button = within(dialog).getByRole('button', { name: 'Export' });
  await waitFor(() => {
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
  return button;
}

// The modal no longer renders eagerly on open: the user picks a format, then
// Export closes the modal and runs the capture → download/save behind the portaled
// export toast (unified with the PPTX/PDF flow). Each test drives Export explicitly.
async function clickExport() {
  fireEvent.click(await waitForExportButton());
}

describe('FileViewer image export', () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it('portals the image export dialog above fixed chat composer layers', async () => {
    requestPreviewSnapshotMock.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,ok',
      w: 800,
      h: 600,
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));

    const { container } = renderHtmlPreview();
    await openImageExportDialog();

    const dialog = screen.getByRole('dialog', { name: 'Export as image' });
    expect(dialog).toBeInstanceOf(HTMLDialogElement);
    expect(dialog.parentElement).toBe(document.body);
    expect(container.querySelector('dialog')).toBeNull();

    // Capture runs on Export (not eagerly on open).
    await clickExport();
    await waitFor(() => {
      expect(imageDataUrlToBlobMock).toHaveBeenCalledWith('data:image/png;base64,ok', 'png');
    });
  });

  it('waits for the download menu to close before capturing host pixels', async () => {
    captureHostIframeSnapshotMock.mockImplementationOnce(async () => {
      expect(screen.queryByRole('menu')).toBeNull();
      return {
        dataUrl: 'data:image/png;base64,host',
        w: 800,
        h: 600,
      };
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));

    renderHtmlPreview();
    await openToolbarSubmenu('Export');
    expect(screen.getByRole('menu', { name: 'Export' })).toBeTruthy();

    fireEvent.click(screen.getByRole('menuitem', { name: /export as image/i }));

    expect(screen.queryByRole('menu')).toBeNull();
    // Opening the dialog must not capture; capture is deferred until Export.
    expect(captureHostIframeSnapshotMock).not.toHaveBeenCalled();

    expect(await screen.findByRole('dialog', { name: /export as image/i })).toBeTruthy();
    await clickExport();
    await waitFor(() => {
      expect(captureHostIframeSnapshotMock).toHaveBeenCalledTimes(1);
      expect(imageDataUrlToBlobMock).toHaveBeenCalledWith('data:image/png;base64,host', 'png');
    });
  });

  it('lets users choose an image format before saving URL-loaded HTML previews', async () => {
    const pngBlob = new Blob(['png'], { type: 'image/png' });
    const imageBlob = new Blob(['jpeg'], { type: 'image/jpeg' });
    requestPreviewSnapshotMock.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,ok',
      w: 800,
      h: 600,
    });
    imageDataUrlToBlobMock.mockImplementation(async (_dataUrl: string, format: 'png' | 'jpeg' | 'webp') => {
      if (format === 'jpeg') return imageBlob;
      return pngBlob;
    });
    prepareImageExportTargetMock.mockResolvedValueOnce({
      filename: 'workspace.jpg',
      method: 'picker',
      save: saveImageBlobMock,
    });

    const { activeFrame } = renderHtmlPreview();
    await openImageExportDialog();
    expect(screen.getByRole('radio', { name: 'PNG' })).toBeTruthy();
    expect(within(screen.getByRole('dialog', { name: 'Export as image' })).queryByText('Format')).toBeNull();

    // Pick the format BEFORE saving — the chosen format drives the single capture.
    fireEvent.click(screen.getByRole('radio', { name: 'JPEG' }));
    await clickExport();

    await waitFor(() => {
      expect(requestPreviewSnapshotMock).toHaveBeenCalledWith(activeFrame, 1500, undefined);
      expect(imageDataUrlToBlobMock).toHaveBeenCalledWith('data:image/png;base64,ok', 'jpeg');
      expect(prepareImageExportTargetMock).toHaveBeenCalledWith('workspace', 'jpeg', { useNativePicker: false });
    });
    // Captured exactly once — no eager capture on open or on format change.
    expect(requestPreviewSnapshotMock).toHaveBeenCalledTimes(1);
    expect(saveImageBlobMock).toHaveBeenCalledWith(imageBlob);
    expect(await screen.findByText('Image saved')).toBeTruthy();
  });

  it('does not capture eagerly on open or on format change', async () => {
    // The old modal captured a preview on open and re-rendered it on every format
    // switch (a "preparing" state that disabled Export). The new modal defers all
    // capture work to Export, so switching format keeps Export enabled.
    renderHtmlPreview();
    await openImageExportDialog();

    const exportButton = await waitForExportButton();
    expect((exportButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole('radio', { name: 'JPEG' }));

    expect(requestPreviewSnapshotMock).not.toHaveBeenCalled();
    expect(captureHostIframeSnapshotMock).not.toHaveBeenCalled();
    expect(imageDataUrlToBlobMock).not.toHaveBeenCalled();

    expect((exportButton as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: /saving image/i })).toBeNull();
  });

  it('exports the selected PPTX mode without a visible format heading', async () => {
    exportProjectAsPptxMock.mockResolvedValueOnce({ ok: true });
    renderHtmlPreview('<html><body><div class="deck"><section class="slide">Cover</section></div></body></html>', 'srcdoc');

    await openToolbarSubmenu('Export');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Export as PPTX' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Export as PPTX' }));
    expect(dialog.queryByText('Format')).toBeNull();
    fireEvent.click(dialog.getByRole('radio', { name: /Screenshot PPTX/ }));
    expect(exportProjectAsPptxMock).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Export' }));

    await waitFor(() => expect(exportProjectAsPptxMock).toHaveBeenCalledWith(expect.objectContaining({
      fileName: 'workspace.html',
      editable: false,
    })));
  });

  it('retries the srcDoc snapshot bridge before giving up on URL-loaded previews', async () => {
    const pngBlob = new Blob(['png'], { type: 'image/png' });
    let srcDocAttempts = 0;
    requestPreviewSnapshotMock.mockImplementation(async (iframe: HTMLIFrameElement) => {
      if (iframe.getAttribute('data-od-render-mode') === 'url-load') return null;
      srcDocAttempts += 1;
      if (srcDocAttempts === 1) return null;
      return {
        dataUrl: 'data:image/png;base64,recovered',
        w: 800,
        h: 600,
      };
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(pngBlob);

    const { srcDocFrame } = renderHtmlPreview();
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(requestPreviewSnapshotMock).toHaveBeenCalledWith(srcDocFrame, 1500, undefined);
      expect(requestPreviewSnapshotMock).toHaveBeenCalledWith(srcDocFrame, 3000, undefined);
      expect(imageDataUrlToBlobMock).toHaveBeenCalledWith('data:image/png;base64,recovered', 'png');
    }, { timeout: 4000 });
  });

  it('captures the visible URL-loaded preview before falling back to the hidden srcDoc transport', async () => {
    const pngBlob = new Blob(['png'], { type: 'image/png' });
    requestPreviewSnapshotMock.mockImplementation(async (iframe: HTMLIFrameElement) => {
      if (iframe.getAttribute('data-od-render-mode') === 'url-load') {
        return {
          dataUrl: 'data:image/png;base64,visible',
          w: 800,
          h: 600,
        };
      }
      return null;
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(pngBlob);

    const { activeFrame, srcDocFrame } = renderHtmlPreview();
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(requestPreviewSnapshotMock).toHaveBeenCalledWith(activeFrame, 1500, undefined);
      expect(imageDataUrlToBlobMock).toHaveBeenCalledWith('data:image/png;base64,visible', 'png');
    });
    expect(requestPreviewSnapshotMock).not.toHaveBeenCalledWith(srcDocFrame, 1500, undefined);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('uses the prepared PNG data URL for fallback downloads', async () => {
    const imageBlob = new Blob(['png'], { type: 'image/png' });
    requestPreviewSnapshotMock.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,ok',
      w: 800,
      h: 600,
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(imageBlob);
    prepareImageExportTargetMock.mockResolvedValueOnce({
      filename: 'workspace.png',
      method: 'download',
      save: saveImageBlobMock,
    });

    renderHtmlPreview();
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(prepareImageExportTargetMock).toHaveBeenCalledWith('workspace', 'png', { useNativePicker: false });
      expect(downloadImageDataUrlMock).toHaveBeenCalledWith('data:image/png;base64,ok', 'workspace.png');
    });
    expect(saveImageBlobMock).not.toHaveBeenCalled();
    expect(await screen.findByText('Download started')).toBeTruthy();
  });

  it('passes the selected mobile viewport to the off-screen image exporter', async () => {
    isOpenDesignHostAvailableMock.mockReturnValue(true);
    exportProjectImageDataUrlMock.mockResolvedValueOnce({
      ok: true,
      snapshot: {
        dataUrl: 'data:image/png;base64,mobile',
        w: 390,
        h: 844,
      },
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));
    prepareImageExportTargetMock.mockResolvedValueOnce({
      filename: 'workspace.png',
      method: 'download',
      save: saveImageBlobMock,
    });

    renderHtmlPreview();
    await openToolbarSubmenu(/device preview/i);
    fireEvent.click(screen.getByRole('menuitem', { name: /mobile/i }));
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(exportProjectImageDataUrlMock).toHaveBeenCalledWith(expect.objectContaining({
        projectId: 'project-1',
        fileName: 'workspace.html',
        deck: false,
        width: 390,
        height: 844,
      }));
    });
  });

  it('keeps desktop page exports on the renderer defaults', async () => {
    isOpenDesignHostAvailableMock.mockReturnValue(true);
    exportProjectImageDataUrlMock.mockResolvedValueOnce({
      ok: true,
      snapshot: {
        dataUrl: 'data:image/png;base64,desktop',
        w: 1440,
        h: 900,
      },
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));

    renderHtmlPreview();
    await openToolbarSubmenu(/device preview/i);
    fireEvent.click(screen.getByRole('menuitem', { name: /desktop/i }));
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(exportProjectImageDataUrlMock).toHaveBeenCalled();
    });
    const exportOptions = exportProjectImageDataUrlMock.mock.calls.at(-1)?.[0];
    expect(exportOptions).toEqual(expect.objectContaining({
      projectId: 'project-1',
      fileName: 'workspace.html',
      deck: false,
    }));
    expect(exportOptions).not.toHaveProperty('width');
    expect(exportOptions).not.toHaveProperty('height');
  });

  it('keeps deck exports on the renderer defaults when mobile preview is selected', async () => {
    isOpenDesignHostAvailableMock.mockReturnValue(true);
    exportProjectImageDataUrlMock.mockResolvedValueOnce({
      ok: true,
      snapshot: {
        dataUrl: 'data:image/png;base64,deck',
        w: 1440,
        h: 1800,
      },
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(new Blob(['png'], { type: 'image/png' }));

    renderHtmlPreview(
      '<html><body><div class="deck"><section class="slide">Cover</section></div></body></html>',
      'srcdoc',
    );
    await openToolbarSubmenu(/device preview/i);
    fireEvent.click(screen.getByRole('menuitem', { name: /mobile/i }));
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(exportProjectImageDataUrlMock).toHaveBeenCalled();
    });
    const exportOptions = exportProjectImageDataUrlMock.mock.calls.at(-1)?.[0];
    expect(exportOptions).toEqual(expect.objectContaining({
      projectId: 'project-1',
      fileName: 'workspace.html',
      deck: true,
    }));
    expect(exportOptions).not.toHaveProperty('width');
    expect(exportOptions).not.toHaveProperty('height');
  });

  it('does not create a save target when snapshot capture fails', async () => {
    requestPreviewSnapshotMock.mockResolvedValue(null);
    prepareImageExportTargetMock.mockResolvedValueOnce({
      filename: 'workspace.png',
      method: 'picker',
      save: saveImageBlobMock,
    });

    renderHtmlPreview();
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(CAPTURE_FAILED_TEXT);
    }, { timeout: 4000 });
    expect(prepareImageExportTargetMock).not.toHaveBeenCalled();
    expect(imageDataUrlToBlobMock).not.toHaveBeenCalled();
    expect(saveImageBlobMock).not.toHaveBeenCalled();
  });

  it('does not write the save target when the captured image is empty', async () => {
    requestPreviewSnapshotMock.mockResolvedValueOnce({
      dataUrl: 'data:image/png;base64,ok',
      w: 800,
      h: 600,
    });
    imageDataUrlToBlobMock.mockResolvedValueOnce(new Blob([]));
    prepareImageExportTargetMock.mockResolvedValueOnce({
      filename: 'workspace.png',
      method: 'picker',
      save: saveImageBlobMock,
    });

    renderHtmlPreview();
    await openImageExportDialog();
    await clickExport();

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toBe(CAPTURE_FAILED_TEXT);
    }, { timeout: 4000 });
    expect(imageDataUrlToBlobMock).toHaveBeenCalledWith('data:image/png;base64,ok', 'png');
    expect(prepareImageExportTargetMock).not.toHaveBeenCalled();
    expect(saveImageBlobMock).not.toHaveBeenCalled();
  });

  it('screenshot of a runtime-managed deck uses the visible snapshot, not off-screen slide 0', async () => {
    // A `<deck-stage>` / `data-screen-label` deck is exportable, but the viewer
    // doesn't track its active slide (no `class="slide"` → no slide-state
    // bridge). A current-slide capture must therefore use the visible host
    // snapshot (= the slide on screen), NOT off-screen-render slide 0 — otherwise
    // a screenshot always returns the cover regardless of where the user is.
    //
    // Driven through screenshot-to-chat, which is now the viewer's only capture
    // affordance: the export menu's 截图 row was removed (export produces files
    // and links; a capture is a different job). Both always shared this one
    // `captureExportImageSnapshot` path, which is what this test pins.
    isOpenDesignHostAvailableMock.mockReturnValue(true);
    captureHostIframeSnapshotMock.mockResolvedValue({ dataUrl: 'data:image/png;base64,host', w: 1280, h: 720 });

    render(
      <FileViewer
        projectId="project-1"
        projectKind="prototype"
        file={htmlFile()}
        liveHtml={
          '<deck-stage><section data-screen-label="01 Cover">A</section>' +
          '<section data-screen-label="02 Next">B</section></deck-stage>'
        }
      />,
    );

    await openToolbarSubmenu('Screen tools');
    fireEvent.click(screen.getByTestId('edit-screenshot-to-chat-button'));

    await waitFor(() => {
      expect(captureHostIframeSnapshotMock).toHaveBeenCalled();
    });
    // The untracked deck must NOT be off-screen-rendered (which would grab slide 0).
    expect(exportProjectImageDataUrlMock).not.toHaveBeenCalled();
  });
});
