// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import type { ChatMessage, Conversation } from '../../src/types';

const translate = (key: string, vars?: Record<string, string | number>) => {
  if (vars && Object.keys(vars).length > 0) {
    return `${key} ${Object.values(vars).join(' ')}`;
  }
  return key;
};

vi.mock('../../src/i18n', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => undefined, t: translate }),
  useT: () => translate,
}));

vi.mock('../../src/components/AssistantMessage', () => ({
  AssistantMessage: ({ message }: { message: ChatMessage }) => (
    <div data-testid={`assistant-${message.id}`}>{message.content}</div>
  ),
}));

vi.mock('../../src/components/ChatComposer', () => ({
  ChatComposer: forwardRef((_props, _ref) => <div data-testid="composer" />),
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
  vi.clearAllMocks();
});

describe('ChatPane conversation user message count', () => {
  it('shows the persisted count for the active conversation while its messages are still loading', () => {
    render(
      chatPaneElement({
        // Switch just happened: activeConversationId is conv-2 but the loaded
        // messages still belong to nothing yet (messagesConversationId !== active).
        messages: [],
        conversations: [
          conversation({ id: 'conv-1', title: 'Older chat', userMessageCount: 4 }),
          conversation({ id: 'conv-2', title: 'Just switched', userMessageCount: 18 }),
        ],
        activeConversationId: 'conv-2',
        messagesConversationId: null,
      }),
    );

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));

    const activeRow = screen.getByTestId('conversation-item-conv-2');
    expect(within(activeRow).getByText(/^chat\.conversationChatCount 18 · /)).toBeTruthy();
  });

  it('counts only user messages in the loaded active conversation', () => {
    render(
      chatPaneElement({
        messages: [
          userMessage('m1'),
          { id: 'a1', role: 'assistant', content: 'reply', createdAt: 1 },
          userMessage('m2'),
        ],
        conversations: [
          conversation({ id: 'conv-2', title: 'Loaded chat', userMessageCount: 1 }),
        ],
        activeConversationId: 'conv-2',
        // Messages array now reflects the active conversation's loaded history.
        messagesConversationId: 'conv-2',
      }),
    );

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));

    const activeRow = screen.getByTestId('conversation-item-conv-2');
    expect(within(activeRow).getByText(/^chat\.conversationChatCount 2 · /)).toBeTruthy();
  });

  it('falls back to the persisted count when the caller does not track messagesConversationId', () => {
    // Secondary mounts omit the prop while their loaders reset messages asynchronously.
    render(
      <ChatPane
        messages={[]}
        streaming={false}
        error={null}
        projectId="project-1"
        projectFiles={[]}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        conversations={[conversation({ id: 'conv-1', title: 'Active', userMessageCount: 12 })]}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));

    const activeRow = screen.getByTestId('conversation-item-conv-1');
    expect(within(activeRow).getByText(/^chat\.conversationChatCount 12 · /)).toBeTruthy();
  });

  it('shows the persisted count for non-active conversations', () => {
    render(
      chatPaneElement({
        messages: [userMessage('m1')],
        conversations: [
          conversation({ id: 'conv-1', title: 'Active', userMessageCount: 99 }),
          conversation({ id: 'conv-2', title: 'Background', messageCount: 15, userMessageCount: 7 }),
          conversation({ id: 'conv-3', title: 'Older API response', messageCount: 15 }),
        ],
        activeConversationId: 'conv-1',
        messagesConversationId: 'conv-1',
      }),
    );

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));

    const bgRow = screen.getByTestId('conversation-item-conv-2');
    expect(within(bgRow).getByText(/^chat\.conversationChatCount 7 · /)).toBeTruthy();
    expect(screen.getByTestId('conversation-meta-conv-3').textContent).not.toContain(' · ');
  });
});

function chatPaneElement({
  messages,
  conversations,
  activeConversationId,
  messagesConversationId,
}: {
  messages: ChatMessage[];
  conversations: Conversation[];
  activeConversationId: string | null;
  messagesConversationId: string | null;
}) {
  return (
    <ChatPane
      messages={messages}
      streaming={false}
      error={null}
      projectId="project-1"
      projectFiles={[]}
      onEnsureProject={async () => 'project-1'}
      onSend={vi.fn()}
      onStop={vi.fn()}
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
