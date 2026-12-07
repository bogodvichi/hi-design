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
