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
    vueCompileState?: string;
    onCompileArtifact?: () => void;
  }) => (
    <div
      role="dialog"
      aria-label="Share"
      data-vue-required={String(props.vueCompileRequired)}
      data-vue-state={props.vueCompileState}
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

function previewDistHtmlFile(): ProjectFile {
  return {
    name: 'index.html',
    path: 'preview-dist/index.html',
    type: 'file',
    size: 512,
    mtime: 1710000000,
    kind: 'html',
    mime: 'text/html',
  };
}

function stubProjectFetch() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url.includes('/api/workspace/context')) {
      return new Response(JSON.stringify({ context: null }), { status: 200 });
    }
    return new Response(JSON.stringify({ deployments: [] }), { status: 200 });
  }));
}

afterEach(() => {
  cleanup();
  requestDeveloperToolsMock.mockReset();
  vi.unstubAllGlobals();
});

describe('FileViewer Vue sharing', () => {
  it('applies the Vue compile gate to the HtmlViewer share dialog', async () => {
    requestDeveloperToolsMock.mockImplementation(async (
      _projectId: string,
      _conversationId: string,
      _workspaceContext: unknown,
      action?: unknown,
    ) => action
      ? {
          status: { build: null },
          prompt: 'compile the vue artifact',
        }
      : { status: { build: null } });
    const onDevelopmentPrompt = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/api/workspace/context')) {
        return new Response(JSON.stringify({ context: null }), { status: 200 });
      }
      return new Response(JSON.stringify({ deployments: [] }), { status: 200 });
    }));

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-vue',
      projectKind: 'prototype',
      projectFramework: 'vue',
      file: vueHtmlFile(),
      liveHtml: '<html><body><div id="app"></div></body></html>',
      previewConversationId: 'conversation-vue',
      onDevelopmentPrompt,
    };

    render(
      <I18nProvider initial="en">
        <FileViewer {...props} />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /^share$/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
        'data-vue-state',
        'uncompiled',
      );
    });
    expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
      'data-vue-required',
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'mock-compile' }));
    await waitFor(() => {
      expect(onDevelopmentPrompt).toHaveBeenCalledWith(
        'compile the vue artifact',
        'build',
      );
    });
    expect(requestDeveloperToolsMock).toHaveBeenCalledWith(
      'project-vue',
      'conversation-vue',
      null,
      { action: 'prompt-build' },
    );
  });
});

describe('FileViewer source HTML sharing', () => {
  it('requires compilation for a non-Vue source HTML without an artifact', async () => {
    requestDeveloperToolsMock.mockImplementation(async (
      _projectId: string,
      _conversationId: string,
      _workspaceContext: unknown,
      action?: unknown,
    ) => action
      ? {
          status: { build: null, artifactPresent: false },
          prompt: 'compile the artifact',
        }
      : { status: { build: null, artifactPresent: false } });
    const onDevelopmentPrompt = vi.fn().mockResolvedValue(undefined);
    stubProjectFetch();

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-static-html',
      projectKind: 'prototype',
      projectFramework: 'other',
      file: sourceHtmlFile(),
      liveHtml: '<html><body><h1>Static page</h1></body></html>',
      previewConversationId: 'conversation-static-html',
      onDevelopmentPrompt,
    };

    render(
      <I18nProvider initial="en">
        <FileViewer {...props} />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /^share$/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
        'data-vue-state',
        'uncompiled',
      );
    });
    expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
      'data-vue-required',
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'mock-compile' }));
    await waitFor(() => {
      expect(onDevelopmentPrompt).toHaveBeenCalledWith(
        'compile the artifact',
        'build',
      );
    });
  });

  it('derives non-Vue source HTML sharing from the existing artifact', async () => {
    requestDeveloperToolsMock.mockResolvedValue({
      status: { build: { status: 'stale' }, artifactPresent: true },
    });
    stubProjectFetch();

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-static-html',
      projectKind: 'prototype',
      projectFramework: 'other',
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
    const dialog = await screen.findByRole('dialog', { name: 'Share' });
    expect(dialog).toHaveAttribute('data-vue-required', 'true');
    await waitFor(() => {
      expect(dialog).toHaveAttribute('data-vue-state', 'stale');
    });
  });

  it('blocks sharing while a compiled output build is in progress', async () => {
    requestDeveloperToolsMock.mockResolvedValue({
      status: { build: { status: 'building' }, artifactPresent: true },
    });
    stubProjectFetch();

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-compiled-html',
      projectKind: 'prototype',
      projectFramework: 'other',
      file: previewDistHtmlFile(),
      liveHtml: '<html><body><h1>Compiled page</h1></body></html>',
      previewConversationId: 'conversation-compiled-html',
    };

    render(
      <I18nProvider initial="en">
        <FileViewer {...props} />
      </I18nProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: /^share$/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
        'data-vue-state',
        'building',
      );
    });
    expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
      'data-vue-required',
      'true',
    );
  });

  it('still shares a compiled output when no build is running', async () => {
    requestDeveloperToolsMock.mockResolvedValue({
      status: { build: { status: 'stale' }, artifactPresent: true },
    });
    stubProjectFetch();

    const props: ComponentProps<typeof FileViewer> = {
      projectId: 'project-compiled-html-stale',
      projectKind: 'prototype',
      projectFramework: 'other',
      file: previewDistHtmlFile(),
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

    fireEvent.click(await screen.findByRole('button', { name: /^share$/i }));
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
        'data-vue-state',
        'stale',
      );
    });
    expect(screen.getByRole('dialog', { name: 'Share' })).toHaveAttribute(
      'data-vue-required',
      'false',
    );
  });
});
