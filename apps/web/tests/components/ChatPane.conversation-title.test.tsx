// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import { trackRunFailedToastSurfaceView } from '../../src/analytics/events';
import type { AppConfig, ChatMessage, Conversation } from '../../src/types';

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

describe('ChatPane session switcher', () => {
  it('opens the conversation history menu from the icon trigger', () => {
    renderChatPane({
      conversations: [
        conversation({ id: 'conv-1', title: 'Contract review draft' }),
        conversation({ id: 'conv-2', title: 'Pricing page copy' }),
      ],
      activeConversationId: 'conv-1',
    });

    expect(screen.queryByTestId('conversation-history-menu')).toBeNull();
    fireEvent.click(screen.getByTestId('conversation-history-trigger'));

    expect(screen.getByTestId('conversation-history-menu')).toBeTruthy();
    expect(screen.getByTestId('conversation-select-conv-1').textContent).toBe('Contract review draft');
    expect(screen.getByTestId('conversation-select-conv-2').textContent).toBe('Pricing page copy');
  });

  it('selects a conversation from the history menu', () => {
    const onSelectConversation = vi.fn();
    renderChatPane({
      conversations: [
        conversation({ id: 'conv-1', title: 'Contract review draft' }),
        conversation({ id: 'conv-2', title: 'Pricing page copy' }),
      ],
      activeConversationId: 'conv-1',
      onSelectConversation,
    });

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));
    fireEvent.click(screen.getByTestId('conversation-select-conv-2'));

    expect(onSelectConversation).toHaveBeenCalledTimes(1);
    expect(onSelectConversation).toHaveBeenCalledWith('conv-2');
  });

  it('closes the conversation history menu when focus moves into the preview iframe', () => {
    renderChatPane({
      conversations: [conversation({ id: 'conv-1', title: 'Contract review draft' })],
      activeConversationId: 'conv-1',
    });

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));
    expect(screen.getByTestId('conversation-history-menu')).toBeTruthy();

    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      get: () => iframe,
    });
    try {
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
    } finally {
      delete (document as unknown as { activeElement?: Element }).activeElement;
      iframe.remove();
    }

    expect(screen.queryByTestId('conversation-history-menu')).toBeNull();
  });

  it('shows an untitled label for conversations without a title', () => {
    renderChatPane({
      conversations: [conversation({ id: 'conv-1', title: null })],
      activeConversationId: 'conv-1',
    });

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));
    expect(screen.getByTestId('conversation-select-conv-1').textContent).toBe('chat.untitledConversation');
  });

  it('omits rename when the conversation list has no edit capability', () => {
    renderChatPane({
      conversations: [conversation({ id: 'conv-1', title: 'Contract review draft' })],
      activeConversationId: 'conv-1',
    });

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));
    expect(screen.queryByRole('button', { name: /chat\.renameConversationLabel/ })).toBeNull();
  });

  it('edits an inactive conversation without selecting it', async () => {
    const onSelectConversation = vi.fn();
    const onRenameConversation = vi.fn().mockResolvedValue(true);
    renderChatPane({
      conversations: [
        conversation({ id: 'conv-1', title: 'Current' }),
        conversation({ id: 'conv-2', title: 'Contract review' }),
      ],
      activeConversationId: 'conv-1',
      onSelectConversation,
      onRenameConversation,
    });

    fireEvent.click(screen.getByTestId('conversation-history-trigger'));
    const rename = { name: 'chat.renameConversationLabel Contract review' };
    fireEvent.click(screen.getByRole('button', rename));
    const editor = screen.getByRole('textbox', rename);
    fireEvent.change(editor, { target: { value: '  Contract sign-off  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));

    expect(onRenameConversation).toHaveBeenCalledWith('conv-2', 'Contract sign-off');
    await waitFor(() => expect(screen.queryByRole('textbox', rename)).toBeNull());
    expect(onSelectConversation).not.toHaveBeenCalled();
  });

  it('tracks run_failed_toast exposure for AMR balance guidance', async () => {
    render(
      <ChatPane
        messages={[
          failedAssistantMessage({
            id: 'msg-amr-balance',
            runId: 'run-amr-balance',
            code: 'AMR_INSUFFICIENT_BALANCE',
            agentId: 'amr',
          }),
        ]}
        streaming={false}
        error={null}
        projectId="project-1"
        projectKindForTracking="prototype"
        projectFiles={[]}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        onRetry={vi.fn()}
        conversations={[conversation({ id: 'conv-1', title: 'Current' })]}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
      />,
    );

    await waitFor(() => expect(trackRunFailedToastSurfaceView).toHaveBeenCalledTimes(1));
    expect(vi.mocked(trackRunFailedToastSurfaceView).mock.calls[0]![1]).toMatchObject({
      page_name: 'chat_panel',
      area: 'chat_panel',
      element: 'run_failed_toast',
      error_code: 'AMR_INSUFFICIENT_BALANCE',
      project_id: 'project-1',
      project_kind: 'prototype',
      conversation_id: 'conv-1',
      assistant_message_id: 'msg-amr-balance',
      run_id: 'run-amr-balance',
    });
  });

  it('opens the profile-scoped console from the AMR recharge action', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(
      <ChatPane
        messages={[
          failedAssistantMessage({
            id: 'msg-amr-balance',
            runId: 'run-amr-balance',
            code: 'AMR_INSUFFICIENT_BALANCE',
            agentId: 'amr',
          }),
        ]}
        streaming={false}
        error={null}
        projectId="project-1"
        projectFiles={[]}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        onRetry={vi.fn()}
        conversations={[conversation({ id: 'conv-1', title: 'Current' })]}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        config={{ agentCliEnv: { amr: { OPEN_DESIGN_AMR_PROFILE: 'test' } } } as unknown as AppConfig}
      />,
    );

    const rechargeAction = screen.getByText('chat.amrError.rechargeCta');
    const retryAction = screen.getByText('promptTemplates.retry');
    expect(rechargeAction.parentElement).toBe(retryAction.parentElement);
    expect(
      rechargeAction.parentElement?.closest('[data-user-action-footer="true"]'),
    ).toBeTruthy();

    fireEvent.click(rechargeAction);

    const [consoleUrl, target, features] = openSpy.mock.calls[0] ?? [];
    expect(target).toBe('_blank');
    expect(features).toBe('noopener,noreferrer');
    const parsedConsoleUrl = new URL(String(consoleUrl));
    // Top-up reports on the console dashboard now, not a wallet page.
    expect(`${parsedConsoleUrl.origin}${parsedConsoleUrl.pathname}`).toBe(
      'https://vela.powerformer.net/dashboard',
    );
    // The plain top-up entry must NOT carry the upgrade intent — it opens the
    // console to add credit, not the plan catalog.
    expect(parsedConsoleUrl.searchParams.get('billing')).toBeNull();
    expect(parsedConsoleUrl.searchParams.get('od_entry_source')).toBe('chat_error_recharge');
  });

  it('opens public Pricing from the AMR tier upgrade action', () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(
      <ChatPane
        messages={[
          failedAssistantMessage({
            id: 'msg-amr-upgrade',
            runId: 'run-amr-upgrade',
            code: 'AMR_TIER_UPGRADE_REQUIRED',
            agentId: 'amr',
          }),
        ]}
        streaming={false}
        error={null}
        projectId="project-1"
        projectFiles={[]}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        onRetry={vi.fn()}
        conversations={[conversation({ id: 'conv-1', title: 'Current' })]}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        config={{ agentCliEnv: { amr: { OPEN_DESIGN_AMR_PROFILE: 'test' } } } as unknown as AppConfig}
      />,
    );

    fireEvent.click(screen.getByText('chat.amrBalanceGate.plansCta'));

    const [plansUrl, target, features] = openSpy.mock.calls[0] ?? [];
    expect(target).toBe('_blank');
    expect(features).toBe('noopener,noreferrer');
    const parsedPlansUrl = new URL(String(plansUrl));
    expect(`${parsedPlansUrl.origin}${parsedPlansUrl.pathname}`).toBe(
      'https://open-design.ai/pricing/',
    );
    expect(parsedPlansUrl.searchParams.get('billing')).toBeNull();
    expect(parsedPlansUrl.searchParams.get('od_entry_source')).toBe('chat_error_upgrade');
  });
});

function renderChatPane(props: {
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation?: (id: string) => void;
  onRenameConversation?: (id: string, title: string) => Promise<boolean>;
}) {
  return render(chatPaneElement(props));
}

function chatPaneElement({
  conversations,
  activeConversationId,
  onSelectConversation,
  onRenameConversation,
}: {
  conversations: Conversation[];
  activeConversationId: string | null;
  onSelectConversation?: (id: string) => void;
  onRenameConversation?: (id: string, title: string) => Promise<boolean>;
}) {
  return (
    <ChatPane
      messages={[]}
      streaming={false}
      error={null}
      projectId="project-1"
      projectFiles={[]}
      onEnsureProject={async () => 'project-1'}
      onSend={vi.fn()}
      onStop={vi.fn()}
      conversations={conversations}
      activeConversationId={activeConversationId}
      onSelectConversation={onSelectConversation ?? vi.fn()}
      onRenameConversation={onRenameConversation}
      onDeleteConversation={vi.fn()}
    />
  );
}

function conversation(overrides: Partial<Conversation> & { id: string }): Conversation {
  return {
    projectId: 'project-1',
    title: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function failedAssistantMessage({
  id,
  runId,
  code,
  agentId,
}: {
  id: string;
  runId: string;
  code: string;
  agentId: string;
}): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: '',
    createdAt: 1,
    runId,
    runStatus: 'failed',
    agentId,
    events: [
      {
        kind: 'status',
        label: 'error',
        detail: 'AMR balance empty',
        code,
      },
    ],
  };
}
