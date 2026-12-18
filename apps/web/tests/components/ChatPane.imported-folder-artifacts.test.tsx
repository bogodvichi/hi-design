// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { forwardRef, useImperativeHandle } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatPane } from '../../src/components/ChatPane';
import type { Conversation } from '../../src/types';

const composerMocks = vi.hoisted(() => ({
  focus: vi.fn(),
  restoreDraft: vi.fn(),
  setDraft: vi.fn(),
}));

const translate = (key: string) => {
  if (key === 'chat.workspaceWelcome') return 'Let’s make something together in {name}';
  return key;
};

vi.mock('../../src/i18n', () => ({
  useI18n: () => ({ locale: 'en', setLocale: () => undefined, t: translate }),
  useT: () => translate,
}));

vi.mock('../../src/components/ChatComposer', () => ({
  ChatComposer: forwardRef((_props, ref) => {
    useImperativeHandle(ref, () => ({
      focus: composerMocks.focus,
      restoreDraft: composerMocks.restoreDraft,
      setDraft: composerMocks.setDraft,
    }));
    return <output data-testid="composer" />;
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const conversations: Conversation[] = [
  { id: 'conv-1', projectId: 'project-1', title: 'Conversation 1', createdAt: 1, updatedAt: 1 },
];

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
      projectMetadata={{ kind: 'prototype' }}
      {...extra}
    />,
  );
}

describe('ChatPane starter prompts', () => {
  // #5517: an empty conversation renders a clean pane — no 开始一个对话 title
  // and no starter template cards.
  it('renders no starter title or example cards in an empty conversation', () => {
    renderPane({});

    expect(screen.queryByText('chat.startTitle')).toBeNull();
    expect(screen.queryByText('chat.example1Title')).toBeNull();
    expect(document.querySelector('.chat-examples')).toBeNull();
  });
});

describe('ChatPane imported folder artifacts', () => {
  it('shows the workspace welcome without preview cards for files in an imported folder', () => {
    renderPane({
      workspaceName: 'Lighting designs',
      projectMetadata: {
        kind: 'prototype',
        importedFrom: 'folder',
        entryFile: 'index.html',
      },
      projectFiles: [
        { name: 'index.html', size: 128, mtime: 20, kind: 'html', mime: 'text/html' },
        { name: 'lamp-hero.jpg', size: 128, mtime: 10, kind: 'image', mime: 'image/jpeg' },
      ],
    });

    expect(screen.queryByText('index.html')).toBeNull();
    expect(screen.queryByText('lamp-hero.jpg')).toBeNull();
    expect(screen.getByRole('img', { name: 'HiDesign' })).toBeTruthy();
    expect(screen.getByText('Lighting designs').parentElement?.textContent).toBe(
      'Let’s make something together in Lighting designs',
    );
  });
});
