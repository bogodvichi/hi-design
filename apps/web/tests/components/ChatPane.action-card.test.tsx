// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import type { ChatActionCard } from '@open-design/contracts';
import type { AppConfig, ChatMessage } from '../../src/types';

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

vi.mock('../../src/components/ChatComposer', () => ({
  ChatComposer: forwardRef((_props, _ref) => <div data-testid="composer" />),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function gitUserMessage(actionCard: ChatActionCard): ChatMessage {
  return {
    id: `msg-${actionCard}`,
    role: 'user',
    content: 'Sync the selected branch for project-1.',
    createdAt: 1,
    actionCard,
  };
}

function renderChat(messages: ChatMessage[]) {
  return render(
    <ChatPane
      messages={messages}
      streaming={false}
      error={null}
      projectId="project-1"
      projectFiles={[]}
      onEnsureProject={async () => 'project-1'}
      onSend={vi.fn()}
      onStop={vi.fn()}
      onRetry={vi.fn()}
      conversations={[
        { projectId: 'project-1', id: 'conv-1', title: 'Current', createdAt: 1, updatedAt: 1 },
      ]}
      activeConversationId="conv-1"
      onSelectConversation={vi.fn()}
      onDeleteConversation={vi.fn()}
      config={{ agentId: 'claude', agentCliEnv: {} } as unknown as AppConfig}
    />,
  );
}

describe('ChatPane git action cards', () => {
  it.each([
    ['git-pull', 'homeGitBranch.pullTitle'],
    ['git-commit', 'homeGitBranch.commitTitle'],
    ['git-push', 'homeGitBranch.pushTitle'],
  ] as const)('renders %s as a titled card with the prompt collapsed', (actionCard, title) => {
    const { container } = renderChat([gitUserMessage(actionCard)]);
    const card = container.querySelector(`[data-user-action-card="${actionCard}"]`);
    expect(card).toBeTruthy();
    expect(card?.textContent).toContain(title);

    const toggle = screen.getByRole('button', { name: 'developerTools.instructions' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const details = document.getElementById(toggle.getAttribute('aria-controls')!);
    expect(details?.hidden).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(details?.hidden).toBe(false);
    expect(details?.textContent).toContain('Sync the selected branch');
  });

  it('keeps a plain user message as regular text', () => {
    const { container } = renderChat([{ id: 'msg-plain', role: 'user', content: 'just chat', createdAt: 1 }]);
    expect(container.querySelector('[data-user-action-card]')).toBeNull();
    expect(container.textContent).toContain('just chat');
  });

  it('renders the manual source-sync prompt as a collapsed source-edit card', () => {
    const { container } = renderChat([gitUserMessage('source-edit')]);
    const card = container.querySelector('[data-user-action-card="source-edit"]');
    expect(card?.textContent).toContain('manualEdit.sourceSync.cardTitle');

    const toggle = screen.getByRole('button', { name: 'developerTools.instructions' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const details = document.getElementById(toggle.getAttribute('aria-controls')!);
    expect(details?.hidden).toBe(true);

    fireEvent.click(toggle);
    expect(details?.hidden).toBe(false);
    expect(details?.textContent).toContain('Sync the selected branch');
  });

  it('renders the multi-page split prompt as a collapsed html-split card', () => {
    const { container } = renderChat([gitUserMessage('html-split')]);
    const card = container.querySelector('[data-user-action-card="html-split"]');
    expect(card?.textContent).toContain('htmlReviewSplit.cardTitle');

    const toggle = screen.getByRole('button', { name: 'developerTools.instructions' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const details = document.getElementById(toggle.getAttribute('aria-controls')!);
    expect(details?.hidden).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(details?.hidden).toBe(false);
    expect(details?.textContent).toContain('Sync the selected branch');
  });
});
