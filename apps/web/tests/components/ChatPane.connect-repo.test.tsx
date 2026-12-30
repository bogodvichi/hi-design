// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { forwardRef, useImperativeHandle } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import type { Conversation, ProjectMetadata } from '../../src/types';

const composerMocks = vi.hoisted(() => ({
  focus: vi.fn(),
  restoreDraft: vi.fn(),
  setDraft: vi.fn(),
}));

vi.mock('../../src/i18n', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => undefined, t: (key: string) => key }),
  useT: () => (key: string) => key,
}));

vi.mock('../../src/components/ChatComposer', () => ({
  ChatComposer: forwardRef<unknown, { placeholderScenarios?: readonly unknown[]; showReuseHint?: boolean }>((props, ref) => {
    useImperativeHandle(ref, () => ({
      focus: composerMocks.focus,
      restoreDraft: composerMocks.restoreDraft,
      setDraft: composerMocks.setDraft,
    }));
    return <output data-testid="composer" data-placeholder-count={props.placeholderScenarios?.length} data-reuse={props.showReuseHint} />;
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const conversations: Conversation[] = [
  { id: 'conv-1', projectId: 'project-1', title: 'Conversation 1', createdAt: 1, updatedAt: 1 },
];

const projectMetadata: ProjectMetadata = { kind: 'prototype' };

function renderPane(extra: Partial<React.ComponentProps<typeof ChatPane>>) {
  return render(
    <ChatPane
      projectKindForTracking="prototype"
      messages={[]}
      streaming={false}
      error={null}
      projectId="project-1"
      projectFiles={[]}
      onEnsureProject={async () => 'project-1'}
      onSend={vi.fn()}
      onStop={vi.fn()}
      conversations={conversations}
      activeConversationId="conv-1"
      onSelectConversation={vi.fn()}
      onDeleteConversation={vi.fn()}
      projectMetadata={projectMetadata}
      {...extra}
    />,
  );
}

it.each([
  ['conv-1', false, 'true'],
  ['conv-1', true, 'false'],
  ['other', false, 'false'],
] as const)('limits reuse guidance to its empty conversation (bound to %s, started %s)', (conversationId, started, expected) => {
  renderPane({
    projectMetadata: {
      kind: 'prototype',
      communityTemplate: { name: 'grid', version: '1', mode: 'reuse', conversationId, snapshotId: 'a'.repeat(64) },
    },
    messages: started ? [{ id: 'first', role: 'user', content: 'Change the title', createdAt: 1 }] : [],
  });
  expect(screen.getByTestId('composer').getAttribute('data-reuse')).toBe(expected);
});

it.each([
  { kind: 'prototype' },
  { kind: 'other', importedFrom: 'design-system' },
] as const)('offers follow-ups only inside the composer for %j conversations', (projectMetadata) => {
  renderPane({
    projectMetadata,
    messages: [
      { id: 'reply', role: 'assistant', content: 'The design system is ready.', createdAt: 1 },
    ],
  });

  expect(screen.getByTestId('composer').getAttribute('data-placeholder-count')).toBe('4');
  expect(screen.queryByTestId('next-step-actions')).toBeNull();
});

describe('ChatPane design-files control', () => {
  it('exposes the same hover tooltip contract on conversation history and back controls', () => {
    renderPane({ onBack: vi.fn(), backLabel: 'Back to tasks' });
    const history = screen.getByTestId('conversation-history-trigger');
    expect(history.getAttribute('data-tooltip')).toBe(history.getAttribute('title'));
    expect(history.getAttribute('data-tooltip')).toContain('chat.conversationsTitle');
    expect(history.getAttribute('data-tooltip-placement')).toBe('bottom');
    const back = screen.getByRole('button', { name: 'Back to tasks' });
    expect(back.getAttribute('data-tooltip')).toBe('Back to tasks');
    expect(back.getAttribute('data-tooltip-placement')).toBe('bottom');
  });

  it('places the restore control beside conversation history without a chat-collapse button', () => {
    renderPane({
      designFilesControl: <button type="button">Expand design files</button>,
      projectHeader: <span>文件路径/ 订单跟踪仪表盘原型</span>,
    });
    const control = screen.getByRole('button', { name: 'Expand design files' });
    const header = control.closest('.chat-project-header');
    expect(header?.querySelector('.chat-session-switcher')?.nextElementSibling).toBe(control);
    expect(screen.queryByTestId('chat-collapse-toggle')).toBeNull();
    expect(screen.getByText('文件路径/ 订单跟踪仪表盘原型')).toBeTruthy();
  });
});

it('never appends an edit request to a different conversation while the chat is opening', () => {
  const onSend = vi.fn();
  const signal = { text: 'Sync these edits', nonce: 10, append: true, conversationId: 'conv-1' };
  renderPane({ activeConversationId: 'conv-2', composerDraftSignal: signal, onSend });
  expect(composerMocks.setDraft).not.toHaveBeenCalled();
  cleanup();
  renderPane({ activeConversationId: 'conv-1', composerDraftSignal: signal, onSend });
  expect(composerMocks.setDraft).toHaveBeenCalledWith(signal.text, { append: true });
  expect(onSend).not.toHaveBeenCalled();
});

it('passes a source-sync draft signal card into the composer', () => {
  renderPane({
    composerDraftSignal: {
      text: 'Sync these edits',
      nonce: 11,
      append: true,
      actionCard: 'source-edit',
    },
  });

  expect(composerMocks.setDraft).toHaveBeenCalledWith('Sync these edits', {
    append: true,
    actionCard: 'source-edit',
  });
});

describe('ChatPane connect-repo CTA', () => {
  it('fires onConnectRepo with the Connect GitHub label when the repo evidence is incomplete', () => {
    const onConnectRepo = vi.fn();
    const { container } = renderPane({ connectRepoNeeded: true, githubConnected: false, onConnectRepo });

    expect(container.querySelector('.chat-connect-repo')).not.toBeNull();
    const connectButton = screen.getByRole('button', { name: /ds\.repoConnectButton/ });
    fireEvent.click(connectButton);

    expect(onConnectRepo).toHaveBeenCalledTimes(1);
  });

  it('shows a disabled pending button until the connector status resolves', () => {
    const onConnectRepo = vi.fn();
    // githubConnected omitted -> undefined -> status still loading.
    renderPane({ connectRepoNeeded: true, onConnectRepo });

    const pendingButton = screen.getByRole('button', { name: /ds\.repoConnectPendingButton/ });
    expect((pendingButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(pendingButton);
    expect(onConnectRepo).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /ds\.repoConnectButton/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /ds\.repoImportButton/ })).toBeNull();
  });

  it('switches to an Import repo action when GitHub is already connected', () => {
    const onConnectRepo = vi.fn();
    const { container } = renderPane({ connectRepoNeeded: true, githubConnected: true, onConnectRepo });

    expect(container.querySelector('.chat-connect-repo')).not.toBeNull();
    expect(screen.getByText('ds.repoConnectedTitle')).toBeTruthy();
    const importButton = screen.getByRole('button', { name: /ds\.repoImportButton/ });
    fireEvent.click(importButton);

    expect(onConnectRepo).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /ds\.repoConnectButton/ })).toBeNull();
  });

  it('prefills the composer when the parent pushes a draft signal', () => {
    renderPane({
      connectRepoNeeded: true,
      githubConnected: true,
      onConnectRepo: vi.fn(),
      composerDraftSignal: { text: 'Pull the linked repo', nonce: 1 },
    });

    expect(composerMocks.setDraft).toHaveBeenCalledWith('Pull the linked repo', {});
  });

  it('hides the CTA when the project does not need a repo connection', () => {
    const { container } = renderPane({ connectRepoNeeded: false, onOpenSettings: vi.fn() });
    expect(container.querySelector('.chat-connect-repo')).toBeNull();
  });

  it('hides the CTA once the conversation has messages', () => {
    const { container } = renderPane({
      connectRepoNeeded: true,
      onOpenSettings: vi.fn(),
      messages: [{ id: 'user-1', role: 'user', content: 'hi', createdAt: 1 }],
    });
    expect(container.querySelector('.chat-connect-repo')).toBeNull();
  });

  it('hides empty terminal assistant rows for brand extraction projects', () => {
    renderPane({
      projectMetadata: {
        kind: 'brand',
        importedFrom: 'brand-extraction',
        brandId: 'brand-1',
      },
      messages: [
        {
          id: 'brand-needs-hand',
          role: 'assistant',
          agentName: 'AMR',
          content: 'The automatic pass needs a hand.',
          events: [{ kind: 'text', text: 'The automatic pass needs a hand.' }],
          runStatus: 'succeeded',
          endedAt: 2,
          createdAt: 1,
        },
        {
          id: 'empty-assistant',
          role: 'assistant',
          agentName: 'Assistant',
          content: '',
          events: [{ kind: 'status', label: 'done' }],
          runStatus: 'succeeded',
          endedAt: 3,
          createdAt: 2,
        },
      ],
    });

    expect(screen.getByText('The automatic pass needs a hand.')).toBeTruthy();
    expect(screen.queryByText('Assistant')).toBeNull();
  });

  it('hides brand extraction terminal rows whose only content is a stripped artifact block', () => {
    renderPane({
      projectMetadata: {
        kind: 'brand',
        importedFrom: 'brand-extraction',
        brandId: 'brand-1',
      },
      messages: [
        {
          id: 'brand-needs-hand',
          role: 'assistant',
          agentName: 'AMR',
          content: 'The automatic pass needs a hand.',
          events: [{ kind: 'text', text: 'The automatic pass needs a hand.' }],
          runStatus: 'succeeded',
          endedAt: 2,
          createdAt: 1,
        },
        {
          id: 'artifact-only-assistant',
          role: 'assistant',
          agentName: 'Assistant',
          content:
            '<artifact type="text/html" identifier="brand.html"><html><body>Brand</body></html></artifact>',
          events: [
            {
              kind: 'text',
              text: '<artifact type="text/html" identifier="brand.html"><html><body>Brand</body></html></artifact>',
            },
            { kind: 'usage', outputTokens: 12 },
          ],
          runStatus: 'succeeded',
          endedAt: 3,
          createdAt: 2,
        },
      ],
    });

    expect(screen.getByText('The automatic pass needs a hand.')).toBeTruthy();
    expect(screen.queryByText('Assistant')).toBeNull();
  });

  it('shows historical browser-assist content without the retired controls', () => {
    renderPane({
      projectMetadata: {
        kind: 'brand',
        importedFrom: 'brand-extraction',
        brandId: 'brand-1',
      },
      messages: [
        {
          id: 'assist-card',
          role: 'assistant',
          agentName: 'Assistant',
          content:
            'chat.brandBrowserAssistMessage\n\n<od-card type="brand-browser-assist">{"brandId":"brand-1","browserTabId":"__browser__:1","url":"https://economist.com/","reason":"Cloudflare"}</od-card>',
          createdAt: 1,
        },
      ],
    });

    expect(screen.getByText('artifact.odCardBrandAssistBody')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'artifact.odCardBrandAssistConfirm' })).toBeNull();
    expect(screen.queryByTestId('next-step-actions')).toBeNull();
    expect(screen.queryByText('Refine extracted design system')).toBeNull();
    expect(screen.queryByText('Create with this design system')).toBeNull();
  });

  it('shows historical brand transcript prose without synthesizing a browser action', () => {
    renderPane({
      projectMetadata: {
        kind: 'brand',
        importedFrom: 'brand-extraction',
        brandId: 'brand-1',
        brandSourceUrl: 'https://economist.com/',
      },
      messages: [
        {
          id: 'assist-copy-only',
          role: 'assistant',
          agentName: 'Assistant',
          content:
            'The automatic pass needs a hand.\n\nI could not finish automatically. Use the browser assist card below to open Browser, click More > Download Page, then Continue extraction.',
          runStatus: 'failed',
          createdAt: 1,
          endedAt: 2,
        },
      ],
    });

    expect(screen.getByText(/I could not finish automatically/)).toBeTruthy();
    expect(screen.queryByText('artifact.odCardBrandAssistBody')).toBeNull();
    expect(screen.queryByRole('button', { name: 'artifact.odCardBrandAssistConfirm' })).toBeNull();
  });

  it('keeps the historical extraction reply without the retired continuation controls', () => {
    renderPane({
      projectMetadata: {
        kind: 'brand',
        importedFrom: 'brand-extraction',
        brandId: 'brand-1',
      },
      messages: [
        {
          id: 'agent-failed',
          role: 'assistant',
          agentName: 'AMR',
          runStatus: 'failed',
          content: 'Task failed\n\nAgent could not finish extracting the brand.',
          createdAt: 1,
          endedAt: 2,
        },
      ],
    });

    expect(screen.getByText('Agent could not finish extracting the brand.')).toBeTruthy();
    expect(screen.queryByTestId('next-step-actions')).toBeNull();
    expect(screen.queryByText('Refine extracted design system')).toBeNull();
    expect(screen.queryByText('Create with this design system')).toBeNull();
  });
});
