// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import { ToastProvider } from '../../src/components/ToastProvider';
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

describe('ChatPane conversation activity', () => {
  it('renders the largest elapsed unit and orders conversations by their latest activity', () => {
    const now = Date.now();
    const conversation = (id: string, elapsed: number): Conversation => ({
      id,
      projectId: 'project-1',
      title: id,
      createdAt: now - elapsed,
      updatedAt: now - elapsed,
      userMessageCount: 99,
      totalDurationMs: 10_000,
      latestRun: { status: 'succeeded' },
    });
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
        conversations={[
          conversation('days', (2 * 24 + 3) * 3_600_000),
          conversation('now', 2_000),
          conversation('hours', (2 * 60 + 3) * 60_000),
          conversation('minutes', (17 * 60 + 26) * 1_000),
        ]}
        activeConversationId="now"
        onSelectConversation={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));

    expect(screen.getAllByTestId(/^conversation-meta-/).map((time) => time.textContent))
      .toEqual(['common.now', '17m', '2h', '2d']);
  });

  it('keeps fork progress in the panel and places the source link at the branch point', () => {
    const source = { id: 'source', projectId: 'project-1', title: 'Source', createdAt: 1, updatedAt: 1 };
    const onSelectConversation = vi.fn();
    render(
      <ChatPane
        messages={[
          { id: 'copied-answer', role: 'assistant', content: 'Inherited reply' },
          { id: 'new-answer', role: 'assistant', content: 'New reply' },
        ]}
        streaming={false}
        error={null}
        projectId="project-1"
        projectFiles={[]}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        conversations={[
          source,
          {
            ...source,
            id: 'branch',
            forkOrigin: { sourceConversationId: source.id, lastCopiedMessageId: 'copied-answer' },
          },
        ]}
        activeConversationId="branch"
        forkingMessageId="new-answer"
        onSelectConversation={onSelectConversation}
      />,
      { wrapper: ToastProvider },
    );

    const toast = screen.getByText('assistant.forkingConversation').closest('.od-toast');
    expect(toast?.closest('.chat-log-wrap')).toBeTruthy();
    expect(toast?.getAttribute('role')).toBe('status');
    expect(toast?.querySelector('.od-toast-icon .icon-spin')).toBeTruthy();

    const link = screen.getByText('chat.continuedFromConversation', { selector: 'a' });
    expect(link.getAttribute('href')).toBe('/projects/project-1/conversations/source');
    expect(link.parentElement?.classList.contains('link-text-content')).toBe(true);
    expect(screen.getByText('Inherited reply').compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(screen.getByText('New reply')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(link);
    expect(onSelectConversation).toHaveBeenCalledWith(source.id);
  });
});
