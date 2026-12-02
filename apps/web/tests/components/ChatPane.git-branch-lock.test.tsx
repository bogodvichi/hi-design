// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import type { ChatMessage, Conversation, ProjectMetadata } from '../../src/types';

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
  it('leaves the branch editable while a new worktree is pending', () => {
    render(chatPaneElement({
      messages: [],
      conversations: [conversation({ id: 'conv-1', messageCount: 0 })],
      activeConversationId: 'conv-1',
      messagesConversationId: 'conv-1',
      projectMetadata: projectMetadata('pending'),
    }));

    expect(composerProps.conversationStarted).toBe(false);
  });

  it('locks the branch once the live conversation has messages', () => {
    render(chatPaneElement({
      messages: [userMessage('m1')],
      conversations: [conversation({ id: 'conv-1', messageCount: 0 })],
      activeConversationId: 'conv-1',
      messagesConversationId: 'conv-1',
    }));

    expect(composerProps.conversationStarted).toBe(true);
  });

  it('locks the branch for persisted history before its messages finish loading', () => {
    render(chatPaneElement({
      messages: [],
      conversations: [conversation({ id: 'conv-1', messageCount: 4 })],
      activeConversationId: 'conv-1',
      messagesConversationId: null,
    }));

    expect(composerProps.conversationStarted).toBe(true);
  });

  it('locks the branch while a turn is streaming', () => {
    render(chatPaneElement({
      messages: [],
      conversations: [conversation({ id: 'conv-1', messageCount: 0 })],
      activeConversationId: 'conv-1',
      messagesConversationId: 'conv-1',
      streaming: true,
    }));

    expect(composerProps.conversationStarted).toBe(true);
  });

  it('locks the branch after the managed worktree is active', () => {
    render(chatPaneElement({
      messages: [],
      conversations: [conversation({ id: 'conv-1', messageCount: 0 })],
      activeConversationId: 'conv-1',
      messagesConversationId: 'conv-1',
      projectMetadata: projectMetadata('active'),
    }));

    expect(composerProps.conversationStarted).toBe(true);
  });

  it('locks the branch for legacy active worktree metadata without an explicit state', () => {
    render(chatPaneElement({
      messages: [],
      conversations: [conversation({ id: 'conv-1', messageCount: 0 })],
      activeConversationId: 'conv-1',
      messagesConversationId: 'conv-1',
      projectMetadata: projectMetadata(),
    }));

    expect(composerProps.conversationStarted).toBe(true);
  });
});

function chatPaneElement({
  messages,
  conversations,
  activeConversationId,
  messagesConversationId,
  streaming = false,
  projectMetadata: metadata = projectMetadata(),
}: {
  messages: ChatMessage[];
  conversations: Conversation[];
  activeConversationId: string | null;
  messagesConversationId: string | null;
  streaming?: boolean;
  projectMetadata?: ProjectMetadata;
}) {
  return (
    <ChatPane
      messages={messages}
      streaming={streaming}
      error={null}
      projectId="project-1"
      projectFiles={[]}
      onEnsureProject={async () => 'project-1'}
      onSend={vi.fn()}
      onStop={vi.fn()}
      projectMetadata={metadata}
      conversations={conversations}
      activeConversationId={activeConversationId}
      messagesConversationId={messagesConversationId}
      onSelectConversation={vi.fn()}
      onDeleteConversation={vi.fn()}
    />
  );
}

function conversation(
  overrides: Partial<Conversation> & { id: string },
): Conversation {
  return {
    projectId: 'project-1',
    title: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function userMessage(id: string): ChatMessage {
  return { id, role: 'user', content: 'hello', createdAt: 1 };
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
