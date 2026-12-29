// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import type { ChatMessage, ProjectMetadata } from '../../src/types';

const translate = (key: string) => key;

vi.mock('../../src/i18n', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => undefined, t: translate }),
  useT: () => translate,
}));

vi.mock('../../src/components/AssistantMessage', () => ({
  AssistantMessage: ({ message }: { message: ChatMessage }) => (
    <div data-testid={`assistant-${message.id}`}>{message.content}</div>
  ),
}));

let composerProps: Record<string, unknown> = {};

vi.mock('../../src/components/ChatComposer', () => ({
  ChatComposer: forwardRef((props, _ref) => {
    composerProps = { ...props };
    return <div data-testid="composer" />;
  }),
}));

vi.mock('../../src/analytics/events', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/analytics/events')>();
  return {
    ...actual,
    trackChatPanelClick: vi.fn(),
    trackRunFailedToastSurfaceView: vi.fn(),
  };
});

afterEach(() => {
  cleanup();
  composerProps = {};
  vi.clearAllMocks();
});

describe('ChatPane git branch locking', () => {
  it('reports the binding as decided for a project without a linked branch', () => {
    render(chatPaneElement({ projectMetadata: { kind: 'prototype' } }));
    expect(composerProps.conversationStarted).toBe(true);
  });

  it('reports the binding as decided while a new worktree is pending', () => {
    render(chatPaneElement({ projectMetadata: projectMetadata('pending') }));
    expect(composerProps.conversationStarted).toBe(true);
  });

  it('reports the binding as decided once the managed worktree is active', () => {
    render(chatPaneElement({ projectMetadata: projectMetadata('active') }));
    expect(composerProps.conversationStarted).toBe(true);
  });

  it('forwards project metadata loading while the Git binding is unresolved', () => {
    render(chatPaneElement({ projectMetadataLoading: true }));
    expect(composerProps.projectMetadataLoading).toBe(true);
  });

  it('leaves the binding open before a project exists', () => {
    render(chatPaneElement({ projectMetadata: { kind: 'prototype' }, projectId: null }));

    // The pre-creation picker lives in the home composer, not ChatPane, but the
    // nullable prop keeps that boundary honest.
    expect(composerProps.conversationStarted).toBe(false);
  });
});

function chatPaneElement({
  projectId = 'project-1',
  projectMetadata: metadata = projectMetadata(),
  projectMetadataLoading = false,
}: {
  projectId?: string | null;
  projectMetadata?: ProjectMetadata;
  projectMetadataLoading?: boolean;
}) {
  return (
    <ChatPane
      messages={[]}
      streaming={false}
      error={null}
      projectId={projectId}
      projectFiles={[]}
      onEnsureProject={async () => 'project-1'}
      onSend={vi.fn()}
      onStop={vi.fn()}
      projectMetadata={metadata}
      projectMetadataLoading={projectMetadataLoading}
      conversations={[]}
      activeConversationId={null}
      onSelectConversation={vi.fn()}
      onDeleteConversation={vi.fn()}
    />
  );
}

function projectMetadata(
  worktreeState?: 'pending' | 'active',
): ProjectMetadata {
  return {
    kind: 'prototype',
    defaultGitBranch: {
      repositoryUrl: 'https://example.com/team/repo.git',
      branch: 'main',
      gitRefId: '11d8be5b-88b3-4b41-9077-e294ccf3f1b2',
      ...(worktreeState ? { worktreeState } : {}),
    },
  };
}
