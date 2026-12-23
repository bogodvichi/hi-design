// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { requestDeveloperToolsMock } from '../helpers/developer-tools-mock';

vi.mock('../../src/providers/developer-tools', () => ({
  requestDeveloperTools: requestDeveloperToolsMock,
}));

vi.mock('../../src/components/UnifiedShareDialog', () => ({
  UnifiedShareDialog: (props: {
    vueCompileRequired?: boolean;
    onCompileArtifact?: () => void;
  }) => (
    <div
      role="dialog"
      aria-label="Share"
      data-vue-required={String(props.vueCompileRequired ?? false)}
    >
      {props.onCompileArtifact ? (
        <button type="button" onClick={props.onCompileArtifact}>mock-compile</button>
      ) : null}
    </div>
  ),
}));

import { FileViewer } from '../../src/components/FileViewer';
import { I18nProvider } from '../../src/i18n';
import type { ProjectFile } from '../../src/types';

function vueHtmlFile(): ProjectFile {
  return {
    name: 'index.html',
    path: 'index.html',
    type: 'file',
    size: 128,
    mtime: 1710000000,
    kind: 'html',
    mime: 'text/html',
    artifactManifest: {
      version: 1,
      kind: 'html',
      title: 'Vue app',
      entry: 'index.html',
      renderer: 'html',
      exports: ['html'],
    },
  };
}

function sourceHtmlFile(): ProjectFile {
  return {
    name: 'page.html',
    path: 'pages/page.html',
    type: 'file',
    size: 96,
    mtime: 1710000000,
    kind: 'html',
    mime: 'text/html',
  };
}

function stubProjectFetch() {
  vi.stubGlobal('fetch', vi.fn(async () => (
    new Response(JSON.stringify({ deployments: [] }), { status: 200 })
  )));
}

afterEach(() => {
  cleanup();
  requestDeveloperToolsMock.mockReset();
  vi.unstubAllGlobals();
});

describe('FileViewer HTML sharing', () => {
  it('shares a Vue source HTML without querying compile state', async () => {
    requestDeveloperToolsMock.mockResolvedValue({ status: { build: null } });
    stubProjectFetch();

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-vue',
      projectKind: 'prototype',
      file: vueHtmlFile(),
      liveHtml: '<html><body><div id="app"></div></body></html>',
      previewConversationId: 'conversation-vue',
    };

    render(
      <I18nProvider initial="en">
        <FileViewer {...props} />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /^share$/i }));
    const dialog = screen.getByRole('dialog', { name: 'Share' });
    expect(dialog).toHaveAttribute('data-vue-required', 'false');
    expect(screen.queryByRole('button', { name: 'mock-compile' })).toBeNull();
    expect(requestDeveloperToolsMock).not.toHaveBeenCalled();
  });

  it('shares a static source HTML without a compile gate', async () => {
    requestDeveloperToolsMock.mockResolvedValue({
      status: { build: null, artifactPresent: false },
    });
    stubProjectFetch();

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-static-html',
      projectKind: 'prototype',
      file: sourceHtmlFile(),
      liveHtml: '<html><body><h1>Static page</h1></body></html>',
      previewConversationId: 'conversation-static-html',
    };

    render(
      <I18nProvider initial="en">
        <FileViewer {...props} />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /^share$/i }));
    const dialog = screen.getByRole('dialog', { name: 'Share' });
    expect(dialog).toHaveAttribute('data-vue-required', 'false');
    expect(screen.queryByRole('button', { name: 'mock-compile' })).toBeNull();
    expect(requestDeveloperToolsMock).not.toHaveBeenCalled();
  });

  it('warns before editing stale compiled output without blocking editing or sharing', async () => {
    requestDeveloperToolsMock.mockResolvedValue({
      status: { build: { status: 'stale' }, artifactPresent: true },
    });
    stubProjectFetch();

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-compiled-html-stale',
      projectKind: 'prototype',
      file: { ...vueHtmlFile(), name: 'preview-dist/index.html', path: 'preview-dist/index.html' },
      liveHtml: '<html><body><h1>Compiled page</h1></body></html>',
      previewConversationId: 'conversation-compiled-html-stale',
    };

    render(
      <I18nProvider initial="en">
        <FileViewer {...props} />
      </I18nProvider>,
    );

    const edit = screen.getByTestId('manual-edit-mode-toggle');
    await waitFor(() => expect(edit).toHaveAttribute(
      'data-tooltip', 'The source code has changed. We recommend rebuilding before editing.',
    ));
    expect(edit).toBeEnabled();
    expect(edit).not.toHaveAttribute('aria-disabled');

    fireEvent.click(screen.getByRole('button', { name: /^share$/i }));
    expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute('data-vue-required', 'false');
    expect(screen.queryByRole('button', { name: 'mock-compile' })).toBeNull();
  });
});
