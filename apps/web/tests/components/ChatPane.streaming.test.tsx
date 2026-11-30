// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { forwardRef, useImperativeHandle } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AppliedPluginSnapshot, SkillSummary } from '@open-design/contracts';
import { CollabProvider } from '../../src/collab/collab-context';
import { workspaceContextFixture } from '../helpers/workspace-context';
import { ChatPane, buildRunErrorDiagnosticText, retryableAssistantMessage } from '../../src/components/ChatPane';
import { DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX } from '../../src/design-system-auto-prompt';
import { readExpandedIndexCss } from '../helpers/read-expanded-css';
import type { ChatMessage, Conversation, ProjectMetadata } from '../../src/types';

const composerMocks = vi.hoisted(() => ({
  focus: vi.fn(),
  restoreDraft: vi.fn(),
  setDraft: vi.fn(),
}));

const clipboardMocks = vi.hoisted(() => ({
  copyToClipboard: vi.fn(async (_text: string) => true),
}));

const translations: Record<string, string> = {
  'chat.mode.chat.label': 'Ask',
  'chat.mode.design.label': 'Design Agent',
  'chat.queuedHeader': 'Queued',
  'chat.queuedToSend': 'to Send',
  'chat.queuedEditQueuedTaskAria': 'Edit queued task',
  'chat.queuedSave': 'Save',
  'chat.queuedCancel': 'Cancel',
  'chat.queuedReorder': 'Drag to reorder',
  'chat.queuedEdit': 'Edit',
  'chat.queuedMore': 'more queued',
  'chat.queuedFollowUpFallback': 'Queued follow-up',
  'avatar.useLocal': 'Use Local CLI',
  'chat.copyErrorDiagnostic': 'Copy error diagnostics',
  'chat.copyDone': 'Copied!',
};

function translate(key: string, vars?: Record<string, unknown>): string {
  if (key === 'brand.appliedToChat') return `Using ${String(vars?.name ?? '')}`;
  return translations[key] ?? key;
}

function skillSummary(id: string): SkillSummary {
  return {
    id,
    name: id,
    description: `${id} test skill`,
    triggers: [],
    mode: 'prototype',
    previewType: 'html',
    designSystemRequired: false,
    defaultFor: [],
    upstream: null,
    hasBody: true,
    examplePrompt: '',
    aggregatesExamples: false,
  };
}

// An OD Next apply — the daemon binds the internal strategy package and stamps
// `strategy` on the snapshot. Ordinary plugin applies leave that field unset.
function odNextStrategySnapshot(): AppliedPluginSnapshot {
  const digest = 'b'.repeat(64);
  return {
    snapshotId: 'snap-od-next',
    pluginId: 'od-next-strategy',
    pluginVersion: '2.0.0',
    manifestSourceDigest: 'a'.repeat(64),
    inputs: {},
    resolvedContext: { items: [] },
    capabilitiesGranted: ['prompt:inject'],
    capabilitiesRequired: ['prompt:inject'],
    assetsStaged: [],
    taskKind: 'new-generation',
    appliedAt: 1,
    connectorsRequired: [],
    connectorsResolved: [],
    mcpServers: [],
    status: 'fresh',
    pluginTitle: 'OD Next Strategy V2',
    strategy: {
      schema: 'open-design.applied-strategy/v2',
      id: 'od-next-strategy',
      version: '2.0.0',
      packageHash: digest,
      assetDigests: [{ path: './assets/task-profiles/prototype.md', sha256: digest }],
      selectedTaskProfile: {
        taskType: 'prototype',
        path: './assets/task-profiles/prototype.md',
        sha256: digest,
        version: '2',
      },
      taskProfileVersions: ['2'],
      promptRecipe: 'od-next-plan-build-v2',
    },
  } as AppliedPluginSnapshot;
}

vi.mock('../../src/i18n', () => ({
  useI18n: () => ({
    locale: 'en',
    setLocale: () => undefined,
    t: translate,
  }),
  useT: () => translate,
}));

vi.mock('../../src/components/AssistantMessage', async (importOriginal) => ({
  hasDeliveredProjectFiles: (await importOriginal<typeof import('../../src/components/AssistantMessage')>()).hasDeliveredProjectFiles,
  AssistantMessage: ({
    streaming,
    message,
    isLast,
    onShareToOpenDesign,
    shareToOpenDesignBusy,
    showConversationTodoCard,
    conversationTodoInput,
    showRole,
  }: {
    streaming: boolean;
    message: ChatMessage;
    isLast?: boolean;
    onShareToOpenDesign?: () => void;
    shareToOpenDesignBusy?: boolean;
    showConversationTodoCard?: boolean;
    conversationTodoInput?: {
      todos?: Array<{ content: string; status?: string }>;
      plan?: Array<{ content?: string; step?: string; status?: string }>;
    } | null;
    showRole?: boolean;
  }) => (
    <>
      <output data-testid={`assistant-role-${message.id}`}>{showRole === false ? 'continued' : 'shown'}</output>
      <output data-testid={`assistant-streaming-${message.id}`}>{streaming ? 'streaming' : 'idle'}</output>
      <output data-testid={`assistant-last-${message.id}`}>{isLast ? 'last' : 'not-last'}</output>
      {showConversationTodoCard && conversationTodoInput ? (
        <div className="op-card op-todo">
          {(conversationTodoInput.todos ?? conversationTodoInput.plan ?? []).map((todo, index) => {
            const content = 'content' in todo ? todo.content : todo.step;
            return (
              <div key={`${content}-${index}`} className={`todo-${todo.status ?? 'pending'}`}>
                <span className="todo-text">{content}</span>
              </div>
            );
          })}
        </div>
      ) : null}
      {onShareToOpenDesign ? (
        <button
          type="button"
          data-testid={`share-to-od-${message.id}`}
          disabled={shareToOpenDesignBusy}
          onClick={onShareToOpenDesign}
        >
          {shareToOpenDesignBusy ? 'Preparing package…' : 'Share to HiDesign'}
        </button>
      ) : null}
    </>
  ),
}));

vi.mock('../../src/lib/copy-to-clipboard', () => ({
  copyToClipboard: clipboardMocks.copyToClipboard,
}));

vi.mock('../../src/components/ChatComposer', () => ({
  ChatComposer: forwardRef(({
    onSend,
    streaming,
  }: {
    onSend?: (
      prompt: string,
      attachments: Array<{ path: string; name: string; kind: 'file' }>,
      commentAttachments: Array<{ id: string; order: number; filePath: string; comment: string }>,
    ) => void;
    streaming: boolean;
  }, ref) => {
    useImperativeHandle(ref, () => ({
      focus: composerMocks.focus,
      restoreDraft: composerMocks.restoreDraft,
      setDraft: composerMocks.setDraft,
    }));
    return (
      <>
        <button type="button" data-testid="composer-compact" onClick={() => onSend?.('/compact Keep layout constraints', [], [])}>compact</button>
        <output data-testid="composer-streaming">{streaming ? 'streaming' : 'idle'}</output>
        <button
          type="button"
          data-testid="composer-submit"
          onClick={() => onSend?.(
            'Use a bolder export button',
            [{ path: 'edited.md', name: 'edited.md', kind: 'file' }],
            [{ id: 'edited-comment', order: 1, filePath: 'preview.html', comment: 'Bolder' }],
          )}
        >
          submit composer
        </button>
      </>
    );
  }),
}));

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  callback: ResizeObserverCallback;
  observed = new Set<Element>();

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe = (target: Element) => {
    this.observed.add(target);
  };

  unobserve = (target: Element) => {
    this.observed.delete(target);
  };

  disconnect = () => {
    this.observed.clear();
  };

  trigger(target: Element, height = 0) {
    const size = [{ blockSize: height, inlineSize: 0 }];
    const entry: ResizeObserverEntry = {
      target,
      contentRect: new DOMRect(0, 0, 0, height),
      borderBoxSize: size,
      contentBoxSize: size,
      devicePixelContentBoxSize: size,
    };
    this.callback([entry], this as unknown as ResizeObserver);
  }

  static triggerObserved(target: Element, height = 0) {
    for (const instance of MockResizeObserver.instances) {
      if (instance.observed.has(target)) instance.trigger(target, height);
    }
  }
}

function mockDataTransfer(): DataTransfer {
  const store = new Map<string, string>();
  return {
    dropEffect: 'none',
    effectAllowed: 'uninitialized',
    files: [] as unknown as FileList,
    items: [] as unknown as DataTransferItemList,
    types: [],
    clearData: vi.fn((type?: string) => {
      if (type) store.delete(type);
      else store.clear();
    }),
    getData: vi.fn((type: string) => store.get(type) ?? ''),
    setData: vi.fn((type: string, data: string) => {
      store.set(type, data);
    }),
    setDragImage: vi.fn(),
  };
}

beforeEach(() => {
  sessionStorage.clear();
  MockResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', MockResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe('ChatPane streaming state', () => {
  it('shows a compact tool request with expandable full instructions while keeping ordinary user messages unchanged', () => {
    const instructions = 'Prepare the project, reuse its mocks, compile and register the actual output.';
    render(<ChatPane messages={[
      { id: 'tool', role: 'user', content: instructions, developmentAction: 'build' },
      { id: 'ordinary', role: 'user', content: 'Please adjust the heading' },
    ]} streaming={false} error={null} projectId="project-1" projectFiles={[]}
      onEnsureProject={async () => 'project-1'} onSend={vi.fn()} onStop={vi.fn()}
      conversations={conversations} activeConversationId="conv-1" onSelectConversation={vi.fn()} onDeleteConversation={vi.fn()} />);
    const details = screen.getByRole('button', { name: 'developerTools.instructions' });
    expect(details.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Please adjust the heading').closest('.user-bubble')).toBeTruthy();
    expect(screen.getByText(instructions).closest('.user-bubble')).toBeTruthy();
    fireEvent.click(details);
    expect(details.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(instructions)).toBeTruthy();
  });
  it('offers project revision capture after completion and keeps it out of personal tasks', () => {
    sessionStorage.setItem('open-design:auth-session', JSON.stringify({ version: 1, username: 'revision-user', loginAt: 1 }));
    const team = workspaceContextFixture({ workspaceId: 'revision-team', workspaceMemberId: 'revision-member' });
    const props = {
      messages: [{ id: 'assistant-revision', role: 'assistant' as const, content: 'Done', createdAt: 1 }],
      error: null, projectId: 'project-1', projectFiles: [],
      onEnsureProject: async () => 'project-1', onSend: vi.fn(), onStop: vi.fn(),
      conversations, activeConversationId: 'conv-1', onSelectConversation: vi.fn(),
      onDeleteConversation: vi.fn(), projectMetadata,
    };
    const collab = {
      workspaceContext: team, workspaceContextLoading: false, enabled: true, member: null,
      present: [], publishedVersion: null, syncState: null, viewerOnly: false,
      writerAuthority: 'allowed' as const, isOwner: true, isEffectiveOwner: true,
      isSharedNonOwner: false, ownerDisplayName: null, ownerRole: null, downloadPending: false,
      reportChange: vi.fn(), requestPublish: vi.fn(), refreshPresence: vi.fn(), checkStatusNow: vi.fn(),
    };
    const view = render(<CollabProvider value={collab}><ChatPane {...props} streaming /></CollabProvider>);
    expect(screen.queryByRole('button', { name: 'workspaceLibrary.revision' })).toBeNull();
    view.rerender(<CollabProvider value={collab}><ChatPane {...props} streaming={false} /></CollabProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'workspaceLibrary.revision' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'workspaceLibrary.cancel' }));
    for (const runStatus of ['queued', 'running', 'failed', 'canceled'] as const) {
      view.rerender(<CollabProvider value={collab}><ChatPane {...props} messages={[{ ...props.messages[0]!, runStatus }]} streaming={false} /></CollabProvider>);
      expect(screen.queryByRole('button', { name: 'workspaceLibrary.revision' })).toBeNull();
    }
    view.rerender(<CollabProvider value={collab}><ChatPane {...props} messages={[...props.messages, { id: 'next-question', role: 'user', content: 'Continue', createdAt: 2 }]} streaming={false} /></CollabProvider>);
    expect(screen.queryByRole('button', { name: 'workspaceLibrary.revision' })).toBeNull();
    view.rerender(<CollabProvider value={{ ...collab, workspaceContext: { ...team, role: 'guest' } }}><ChatPane {...props} streaming={false} /></CollabProvider>);
    expect(screen.queryByRole('button', { name: 'workspaceLibrary.revision' })).toBeNull();
    view.rerender(<CollabProvider value={{ ...collab, workspaceContext: { ...team, workspaceType: 'personal' } }}><ChatPane {...props} streaming={false} /></CollabProvider>);
    expect(screen.queryByRole('button', { name: 'workspaceLibrary.revision' })).toBeNull();
  });

  it('hides the portaled composer with the pane without remounting its draft', () => {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('chat-composer-fixed-layer')) throw new Error('Composer height must come from ResizeObserver');
      return this.classList.contains('chat-composer-slot') ? new DOMRect(8, 500, 480, 200) : new DOMRect();
    });
    try {
      const props = {
        messages: [], streaming: false, error: null, projectId: 'project-1', projectFiles: [],
        onEnsureProject: async () => 'project-1', onSend: vi.fn(), onStop: vi.fn(),
        conversations, activeConversationId: 'conv-1', onSelectConversation: vi.fn(),
        onDeleteConversation: vi.fn(), projectMetadata,
      };
      const view = render(<ChatPane {...props} composerVisible />);
      const layer = document.querySelector<HTMLElement>('.chat-composer-fixed-layer')!;
      expect(layer).not.toBeNull();
      const composer = layer.firstElementChild;
      expect(layer.hidden).toBe(false);
      const slot = view.container.querySelector<HTMLElement>('.chat-composer-slot')!;
      act(() => MockResizeObserver.triggerObserved(layer, 200));
      expect(slot.style.minHeight).toBe('200px');
      view.rerender(<ChatPane {...props} composerVisible={false} />);
      act(() => MockResizeObserver.triggerObserved(layer, 0));
      expect(layer.hidden).toBe(true);
      expect(layer.firstElementChild).toBe(composer);
      expect(slot.style.minHeight).toBe('200px');
      view.rerender(<ChatPane {...props} composerVisible />);
      expect(layer.hidden).toBe(false);
      expect(layer.firstElementChild).toBe(composer);
      act(() => MockResizeObserver.triggerObserved(layer, 240));
      expect(slot.style.minHeight).toBe('240px');
    } finally {
      rect.mockRestore();
    }
  });

  it('finds the nearest mounted user message with one query per scroll frame', () => {
    const frames = new Map<number, FrameRequestCallback>();
    let nextFrame = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    const flushFrame = () => {
      const callbacks = [...frames.values()];
      frames.clear();
      act(() => { callbacks.forEach((callback) => callback(0)); });
    };
    const view = render(<ChatPane
      messages={['first', 'second', 'third'].map((id) => ({ id, role: 'user', content: id }))}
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
    />);
    flushFrame();
    const log = view.container.querySelector<HTMLElement>('.chat-log')!;
    const markers = within(screen.getByTestId('chat-message-rail')).getAllByRole('button');
    const userRows = log.querySelectorAll<HTMLElement>('[data-chat-message-id]');
    expect(userRows).toHaveLength(3);
    const query = vi.spyOn(log, 'querySelectorAll');
    const revealThird = vi.fn();
    Object.defineProperty(userRows[2]!, 'scrollIntoView', { value: revealThird });
    vi.spyOn(log, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 480, 300));
    userRows.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -40 + 120 * index, 480, 120));
    });
    fireEvent.scroll(log);
    fireEvent.scroll(log);
    flushFrame();
    expect(query.mock.calls.filter(([selector]) => selector.includes('data-chat-message-id'))).toHaveLength(1);
    expect(markers[1]?.classList.contains('is-active')).toBe(true);
    fireEvent.click(markers[2]!);
    expect(revealThird).toHaveBeenCalledWith({ block: 'center', behavior: 'smooth' });
  });

  it('keeps queued-send strip styles compact above the composer', () => {
    const css = readExpandedIndexCss();

    expect(css).toContain('.chat-queued-send-strip');
    expect(css).toContain('display: flex;');
    expect(css).toContain('.chat-queued-send-list');
    expect(css).toContain('overflow-y: auto;');
    expect(css).toContain('.chat-queued-send-row');
    expect(css).toContain('display: grid;');
    expect(css).toContain('grid-template-columns: 24px minmax(0, 1fr) max-content;');
    expect(css).toContain('.chat-queued-send-title');
    expect(css).toContain('text-overflow: ellipsis;');
    expect(css).toContain('.chat-queued-send-drag-handle');
    expect(css).toContain('align-self: auto;');
    expect(css).toContain('.pane {');
    expect(css).toContain('--chat-composer-inline-inset: 12px;');
    expect(css).toContain('.app .split-chat-slot > .pane');
    expect(css).toContain('--chat-composer-inline-inset: 10px;');
    expect(css).toContain('width: calc(100% - (var(--chat-composer-inline-inset, 12px) * 2));');
    expect(css).toContain('margin: 0 var(--chat-composer-inline-inset, 12px) 2px;');
    expect(css).toContain('max-width: none;');
    expect(css).toContain('.chat-queued-send-action');
    expect(css).toContain('width: 24px;');
    expect(css).toContain('height: 24px;');
    expect(css).toContain('.chat-queued-send-overflow');
    expect(css).toContain('.chat-log.is-balanced-transcript > .msg:first-of-type');
    expect(css).toContain('margin-top: auto;');
  });

  it('balances finished transcripts near the composer without affecting active turns', () => {
    const baseProps = {
      projectKindForTracking: 'prototype' as const,
      streaming: false,
      error: null,
      projectId: 'project-1',
      projectFiles: [],
      onEnsureProject: async () => 'project-1',
      onSend: vi.fn(),
      onStop: vi.fn(),
      conversations,
      activeConversationId: 'conv-1',
      onSelectConversation: vi.fn(),
      onDeleteConversation: vi.fn(),
      projectMetadata,
    };
    const { container, rerender } = render(
      <ChatPane
        {...baseProps}
        messages={[
          { id: 'user-1', role: 'user', content: 'Make the landing page', createdAt: 1 },
          { id: 'assistant-1', role: 'assistant', content: 'Done', createdAt: 2 },
        ]}
      />,
    );

    expect(container.querySelector('.chat-log')?.className).toContain('is-balanced-transcript');

    rerender(
      <ChatPane
        {...baseProps}
        streaming
        messages={[
          { id: 'user-1', role: 'user', content: 'Make the landing page', createdAt: 1 },
          { id: 'assistant-1', role: 'assistant', content: 'Done', createdAt: 2 },
          {
            id: 'assistant-2',
            role: 'assistant',
            content: '',
            createdAt: 3,
            runStatus: 'running',
          },
        ]}
      />,
    );

    expect(container.querySelector('.chat-log')?.className).not.toContain('is-balanced-transcript');
  });

  it('keeps composer popovers above the chat jump button', () => {
    const css = readExpandedIndexCss();

    expect(css).toContain('.chat-jump-btn');
    expect(css).toContain('z-index: 6;');
    expect(css).toContain('.composer:has(.composer-tools-menu)');
    expect(css).toContain('.composer:has(.composer-design-toolbox-menu)');
    expect(css).toContain('.composer:has(.composer-import-menu)');
    expect(css).toContain('z-index: 80;');
  });

  it('exposes retry only for the last failed assistant when the pane is idle', () => {
    const failed: ChatMessage = {
      id: 'assistant-1',
      role: 'assistant',
      content: 'Generation failed',
      createdAt: 1,
      runStatus: 'failed',
    };
    const messages: ChatMessage[] = [
      { id: 'user-1', role: 'user', content: 'Create a login page', createdAt: 0 },
      failed,
    ];

    expect(retryableAssistantMessage(messages, failed.id, false)).toBe(failed);
    expect(retryableAssistantMessage(messages, failed.id, true)).toBeNull();
    expect(retryableAssistantMessage([...messages, { ...messages[0]!, id: 'user-2' }], failed.id, false))
      .toBeNull();
  });

  it('hides a stale run-recovery card after a later assistant run succeeds', () => {
    const restartError = 'Run interrupted because the daemon restarted.';
    const messages: ChatMessage[] = [
      { id: 'user-1', role: 'user', content: 'Build the report', createdAt: 0 },
      {
        id: 'assistant-failed',
        role: 'assistant',
        content: 'I started the report.',
        createdAt: 1,
        endedAt: 2,
        runStatus: 'failed',
        events: [
          {
            kind: 'status',
            label: 'error',
            detail: restartError,
            code: 'DAEMON_RESTARTED',
          },
        ],
      },
      { id: 'user-2', role: 'user', content: 'Continue', createdAt: 3 },
      {
        id: 'assistant-succeeded',
        role: 'assistant',
        content: 'The report is complete.',
        createdAt: 4,
        endedAt: 5,
        runStatus: 'succeeded',
      },
    ];

    const { container } = render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
        streaming={false}
        error={restartError}
        errorSourceAssistantId="assistant-failed"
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
      />,
    );

    expect(container.querySelector('[data-user-action-card="run-recovery"]')).toBeNull();
  });

  it('keeps a repeated current daemon-restart error visible before its failure is persisted', () => {
    const restartError = 'Run interrupted because the daemon restarted.';
    const messages: ChatMessage[] = [
      { id: 'user-1', role: 'user', content: 'Build the report', createdAt: 0 },
      {
        id: 'assistant-failed',
        role: 'assistant',
        content: 'I started the report.',
        createdAt: 1,
        endedAt: 2,
        runStatus: 'failed',
        events: [
          {
            kind: 'status',
            label: 'error',
            detail: restartError,
            code: 'DAEMON_RESTARTED',
          },
        ],
      },
      { id: 'user-2', role: 'user', content: 'Continue', createdAt: 3 },
      {
        id: 'assistant-succeeded',
        role: 'assistant',
        content: 'The report is complete.',
        createdAt: 4,
        endedAt: 5,
        runStatus: 'succeeded',
      },
      { id: 'user-3', role: 'user', content: 'Make one more change', createdAt: 6 },
    ];

    const { container } = render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
        streaming={false}
        error={restartError}
        errorSourceAssistantId="assistant-current"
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
      />,
    );

    expect(container.querySelector('[data-user-action-card="run-recovery"]')).toBeTruthy();
  });

  it('keeps a current non-run error visible after an assistant run succeeds', () => {
    const messages: ChatMessage[] = [
      { id: 'user-1', role: 'user', content: 'Build the report', createdAt: 0 },
      {
        id: 'assistant-succeeded',
        role: 'assistant',
        content: 'The report is complete.',
        createdAt: 1,
        endedAt: 2,
        runStatus: 'succeeded',
      },
    ];

    const { container } = render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
        streaming={false}
        error="Could not load the conversation."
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
      />,
    );

    expect(container.querySelector('[data-user-action-card="run-recovery"]')).toBeTruthy();
  });

  it('prefers a current non-run error over the latest failed-run detail', () => {
    const currentError = 'Could not load the conversation.';
    const messages: ChatMessage[] = [
      { id: 'user-1', role: 'user', content: 'Build the report', createdAt: 0 },
      {
        id: 'assistant-failed',
        role: 'assistant',
        content: 'I started the report.',
        createdAt: 1,
        endedAt: 2,
        runStatus: 'failed',
        events: [
          {
            kind: 'status',
            label: 'error',
            detail: 'Run interrupted because the daemon restarted.',
            code: 'DAEMON_RESTARTED',
          },
        ],
      },
    ];

    const { container } = render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
        streaming={false}
        error={currentError}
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
      />,
    );

    const recoveryCard = container.querySelector<HTMLElement>(
      '[data-user-action-card="run-recovery"]',
    );
    expect(recoveryCard).toBeTruthy();
    expect(within(recoveryCard!).getByText(currentError)).toBeTruthy();
  });

  it.each(['no_result', 'delivery_failed'] as const)(
    'exposes retry for a %s delivery failure',
    (resultDeliveryState) => {
      const deliveryFailure: ChatMessage = {
        id: `assistant-${resultDeliveryState}`,
        role: 'assistant',
        content: 'The design result was not delivered.',
        createdAt: 1,
        runStatus: 'succeeded',
        resultDeliveryState,
      };
      const messages: ChatMessage[] = [
        { id: 'user-1', role: 'user', content: 'Create a login page', createdAt: 0 },
        deliveryFailure,
      ];

      expect(retryableAssistantMessage(messages, deliveryFailure.id, false)).toBe(deliveryFailure);
    },
  );

  it('copies failed-run diagnostics with the trace id from the error card', async () => {
    const messages: ChatMessage[] = [
      { id: 'user-1', role: 'user', content: 'Create a login page', createdAt: 0 },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: 'Generation failed',
        agentId: 'amr',
        createdAt: 1,
        runId: 'run-trace-123',
        runStatus: 'failed',
        events: [
          {
            kind: 'status',
            label: 'error',
            detail: 'json-rpc id 4: Connection reset by server',
            code: 'AGENT_EXECUTION_FAILED',
          },
        ],
      },
    ];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
    />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'brand.viewDetails' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy error diagnostics' }));

    await waitFor(() => expect(clipboardMocks.copyToClipboard).toHaveBeenCalledTimes(1));
    const copied = clipboardMocks.copyToClipboard.mock.calls[0]?.[0] ?? '';
    expect(copied).toContain('trace_id: run-trace-123');
    expect(copied).toContain('run_id: run-trace-123');
    expect(copied).toContain('error_code: AGENT_EXECUTION_FAILED');
    expect(copied).toContain('project_id: project-1');
    expect(copied).toContain('conversation_id: conv-1');
    expect(copied).toMatch(/^json-rpc id 4: Connection reset by server\n\nHiDesign run error diagnostics/);
    expect(copied).not.toContain('raw_error:');
    expect(copied).not.toContain('\nerror:\n');
  });

  it('formats run error diagnostics with a raw error when guidance copy differs', () => {
    const text = buildRunErrorDiagnosticText({
      message: 'Service unavailable. Try again.',
      rawMessage: 'json-rpc id 4: Connection reset by server',
      errorCode: 'UPSTREAM_UNAVAILABLE',
      traceId: 'run-abc',
      projectId: 'project-1',
      conversationId: 'conv-1',
      assistantMessageId: 'assistant-1',
      agentId: 'amr',
    });

    expect(text).toMatch(/^json-rpc id 4: Connection reset by server\n\nHiDesign run error diagnostics/);
    expect(text).not.toContain('raw_error:');
    expect(text).toContain('error_code: UPSTREAM_UNAVAILABLE');
    expect(text).not.toContain('\nerror:\n');
  });

  it('falls back to the display message when raw error text is unavailable', () => {
    const text = buildRunErrorDiagnosticText({
      message: 'Connection dropped. Try again.',
      rawMessage: '  ',
      errorCode: 'AGENT_CONNECTION_DROPPED',
      traceId: 'run-abc',
      projectId: 'project-1',
      conversationId: 'conv-1',
      assistantMessageId: 'assistant-1',
      agentId: 'amr',
    });

    expect(text).toMatch(/^Connection dropped\. Try again\.\n\nHiDesign run error diagnostics/);
    expect(text).not.toContain('raw_error:');
    expect(text).toContain('error_code: AGENT_CONNECTION_DROPPED');
    expect(text).not.toContain('\nerror:\n');
  });

  it('renders user turns with the chat bubble styling hook', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'Generate a simple sign-in page',
        createdAt: 1,
      },
    ];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
      />,
    );

    const bubble = screen.getByText('Generate a simple sign-in page');
    expect(bubble.classList.contains('user-bubble')).toBe(true);
    expect(bubble.closest('.msg.user')).not.toBeNull();
  });

  it('offers a Local CLI recovery action on BYOK error states', () => {
    const onSwitchToLocalCli = vi.fn();
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'Create a login page',
        createdAt: 1,
      },
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        createdAt: 2,
        runStatus: 'failed',
        events: [
          {
            kind: 'status',
            label: 'error',
            detail: 'Missing API key — open Settings and paste one in.',
          },
        ],
      },
    ];

    render(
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
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        showByokRecoveryAction
        onSwitchToLocalCli={onSwitchToLocalCli}
        projectMetadata={projectMetadata}
      />,
    );

    const action = screen.getByRole('button', { name: 'Use Local CLI' });
    fireEvent.click(action);

    expect(onSwitchToLocalCli).toHaveBeenCalledTimes(1);
  });

  it('shows the sent mode and applied plugin context on user turns', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'Generate the refinement glow-up deck',
        createdAt: 1,
        sessionMode: 'design',
        runContext: {
          skillIds: ['visual-explain'],
          workspaceItems: [
            {
              id: 'browser:tab-1',
              kind: 'browser',
              label: 'Dribbble',
              tabId: 'tab-1',
              url: 'https://dribbble.com/',
            },
          ],
        },
        appliedPluginSnapshot: {
          snapshotId: 'snap-refinement',
          pluginId: 'refinement-plugin',
          pluginVersion: '1.0.0',
          manifestSourceDigest: 'a'.repeat(64),
          inputs: {},
          resolvedContext: {
            items: [
              {
                kind: 'asset',
                path: 'template.json',
                label: 'template.json',
              },
            ],
          },
          capabilitiesGranted: ['prompt:inject'],
          capabilitiesRequired: ['prompt:inject'],
          assetsStaged: [],
          taskKind: 'new-generation',
          appliedAt: 1,
          connectorsRequired: [],
          connectorsResolved: [],
          mcpServers: [],
          status: 'fresh',
          pluginTitle: 'A Decade of Refinement Glow-Up',
        },
      },
    ];

    const onRequestOpenFile = vi.fn();
    const onRequestPluginDetails = vi.fn();
    const onRequestDesignSystemDetails = vi.fn();
    const activeDesignSystem = {
      id: 'neutral-modern',
      title: 'Neutral Modern',
      category: 'Starter',
      source: 'bundled',
      updatedAt: 1,
    } as never;

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
        onRequestOpenFile={onRequestOpenFile}
        onRequestPluginDetails={onRequestPluginDetails}
        onRequestDesignSystemDetails={onRequestDesignSystemDetails}
        activeDesignSystem={activeDesignSystem}
        skills={[skillSummary('visual-explain')]}
      />,
    );

    // Design is the default mode, so it carries no chip — only the opt-outs
    // (Ask / Plan) are labelled.
    expect(screen.queryByTestId('msg-session-mode-chip')).toBeNull();
    expect(screen.getByTestId('msg-workspace-context-chip').textContent).toContain('Dribbble');
    const context = screen.getByTestId('msg-applied-context');
    expect(context.textContent).toContain('A Decade of Refinement Glow-Up');
    expect(context.textContent).toContain('visual-explain');
    expect(context.textContent).toContain('Neutral Modern');
    fireEvent.click(screen.getByTestId('msg-workspace-context-chip'));
    expect(onRequestOpenFile).toHaveBeenCalledWith('tab-1');
    fireEvent.click(within(context).getByRole('button', { name: /Using/ }));
    fireEvent.click(within(context).getByRole('button', { name: /Plugin.*A Decade of Refinement Glow-Up/ }));
    expect(onRequestPluginDetails).toHaveBeenCalledWith('refinement-plugin');
    fireEvent.click(within(context).getByRole('button', { name: /Design System.*Neutral Modern/ }));
    expect(onRequestDesignSystemDetails).toHaveBeenCalledWith(activeDesignSystem);
    // The plugin's resolved context is now collapsed into the single
    // plugin chip — the per-category (asset/design/skill) fan-out is no
    // longer rendered in the bubble, even though the full snapshot still
    // rides the run for the agent.
    expect(screen.queryByText('template.json')).toBeNull();
  });

  it('shows one identity header for consecutive replies from the same assistant', () => {
    const messages: ChatMessage[] = [
      { id: 'assistant-1', role: 'assistant', content: 'First stage', createdAt: 1, agentId: 'claude' },
      { id: 'assistant-2', role: 'assistant', content: 'Second stage', createdAt: 2, agentId: 'claude' },
      { id: 'assistant-3', role: 'assistant', content: 'Different assistant', createdAt: 3, agentId: 'codex' },
      { id: 'user-1', role: 'user', content: 'Continue', createdAt: 4 },
      { id: 'assistant-4', role: 'assistant', content: 'After user turn', createdAt: 5, agentId: 'codex' },
    ] as ChatMessage[];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
      />,
    );

    expect(screen.getByTestId('assistant-role-assistant-1').textContent).toBe('shown');
    expect(screen.getByTestId('assistant-role-assistant-2').textContent).toBe('continued');
    expect(screen.getByTestId('assistant-role-assistant-3').textContent).toBe('shown');
    expect(screen.getByTestId('assistant-role-assistant-4').textContent).toBe('shown');
  });

  it('shows applied context again only when the configuration changes', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'First request',
        createdAt: 1,
        runContext: { skillIds: ['visual-explain'] },
      },
      {
        id: 'user-2',
        role: 'user',
        content: 'Same setup',
        createdAt: 2,
        runContext: { skillIds: ['visual-explain'] },
      },
      {
        id: 'user-3',
        role: 'user',
        content: 'Changed setup',
        createdAt: 3,
        runContext: { skillIds: ['imagegen'] },
      },
    ];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
        skills={[skillSummary('visual-explain'), skillSummary('imagegen')]}
      />,
    );

    const contexts = screen.getAllByTestId('msg-applied-context');
    expect(contexts).toHaveLength(2);
    expect(contexts[0]?.textContent).toContain('visual-explain');
    expect(contexts[1]?.textContent).toContain('imagegen');
  });

  // OD Next is applied by the daemon, not picked by the user: the strategy
  // package (and the version in its title) is internal plumbing, and the
  // "Design Agent" chip only restates what the strategy already is. A
  // strategy-owned design turn therefore opens with the prompt itself.
  it('keeps a strategy-owned design turn free of run-context chrome', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'A minimal reading app with adaptive phone and desktop layouts',
        createdAt: 1,
        sessionMode: 'design',
        runContext: { pluginIds: ['od-next-strategy'] },
        appliedPluginSnapshot: odNextStrategySnapshot(),
      },
    ] as ChatMessage[];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
      />,
    );

    expect(
      screen.getByText('A minimal reading app with adaptive phone and desktop layouts'),
    ).toBeTruthy();
    expect(screen.queryByTestId('msg-run-context-row')).toBeNull();
    expect(screen.queryByTestId('msg-session-mode-chip')).toBeNull();
    expect(screen.queryByTestId('msg-applied-context')).toBeNull();
    expect(screen.queryByText(/OD Next Strategy V2/)).toBeNull();
    expect(screen.queryByText(/od-next-strategy/)).toBeNull();
  });

  it('never flashes the mode chip on a design turn awaiting its strategy binding', () => {
    // The optimistic user message renders before POST /api/runs answers, so it
    // has no appliedPluginSnapshot yet — the state the acceptance run caught
    // showing "Design" for a beat and then dropping it.
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'A minimal reading app',
        createdAt: 1,
        sessionMode: 'design',
      },
    ] as ChatMessage[];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
      />,
    );

    expect(screen.queryByTestId('msg-run-context-row')).toBeNull();
    expect(screen.queryByTestId('msg-session-mode-chip')).toBeNull();
  });

  it('still lists user-chosen context on a strategy-owned turn', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'Same app, softer shelves',
        createdAt: 1,
        sessionMode: 'design',
        runContext: { skillIds: ['visual-explain'] },
        appliedPluginSnapshot: odNextStrategySnapshot(),
      },
    ] as ChatMessage[];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
        skills={[skillSummary('visual-explain')]}
      />,
    );

    const context = screen.getByTestId('msg-applied-context');
    expect(context.textContent).toContain('visual-explain');
    expect(context.textContent).not.toContain('OD Next Strategy V2');
    expect(screen.queryByTestId('msg-session-mode-chip')).toBeNull();
  });

  it('does not render legacy mode labels on a strategy-owned turn', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: 'What changed in the shelf layout?',
        createdAt: 1,
        sessionMode: 'chat',
        appliedPluginSnapshot: odNextStrategySnapshot(),
      },
    ] as ChatMessage[];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
      />,
    );

    expect(screen.queryByTestId('msg-session-mode-chip')).toBeNull();
    expect(screen.queryByTestId('msg-applied-context')).toBeNull();
  });

  it('hides internal path ids from comment attachment chips', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: '',
        createdAt: 1,
        commentAttachments: [
          {
            id: 'comment-1',
            order: 1,
            filePath: 'preview.html',
            elementId: 'path-0-0-0-0-1',
            selector: '[data-od-id="path-0-0-0-0-1"]',
            label: '',
            comment: '222',
            currentText: '',
            pagePosition: { x: 10, y: 20, width: 30, height: 40 },
            htmlHint: '<div>',
          },
        ],
      },
    ];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
      />,
    );

    expect(screen.getByText('Annotation')).toBeTruthy();
    expect(screen.getByText('222')).toBeTruthy();
    expect(screen.queryByText('path-0-0-0-0-1')).toBeNull();
  });

  it('summarizes auto-sent design-system workspace prompts', () => {
    const messages: ChatMessage[] = [
      {
        id: 'user-1',
        role: 'user',
        content: `${DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX}
Use the files in this project as the design system source for future projects.
Expected output:
- A clear DESIGN.md with all generated rules.`,
        createdAt: 1,
      },
    ];

    render(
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
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
      />,
    );

    expect(screen.getByText('Creating design system workspace')).toBeTruthy();
    expect(screen.queryByText(DESIGN_SYSTEM_WORKSPACE_PROMPT_PREFIX, { exact: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'chat.copyPrompt' })).toBeNull();
  });

  it('keeps composer idle while active-run messages still render as streaming', () => {
    const messages: ChatMessage[] = [
      {
        id: 'assistant-1',
        role: 'assistant',
        content: 'still running',
        createdAt: 1,
        runId: 'run-1',
        runStatus: 'running',
      },
    ];

    render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={messages}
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
      />,
    );

    expect(screen.getByTestId('composer-streaming').textContent).toBe('idle');
    expect(screen.getByTestId('assistant-streaming-assistant-1').textContent).toBe('streaming');
  });

  it('keeps Share to HiDesign busy on the assistant turn that started packaging', () => {
    const onShareToOpenDesign = vi.fn();
    const completedAssistant: ChatMessage = {
      id: 'assistant-1',
      role: 'assistant',
      content: 'Done',
      createdAt: 2,
      startedAt: 2,
      endedAt: 3,
      runStatus: 'succeeded',
    };
    const initialMessages: ChatMessage[] = [
      { id: 'user-1', role: 'user', content: 'Make the landing page', createdAt: 1 },
      completedAssistant,
    ];
    const commonProps = {
      projectKindForTracking: 'prototype' as const,
      streaming: false,
      error: null,
      projectId: 'project-1',
      projectFiles: [],
      onEnsureProject: async () => 'project-1',
      onSend: vi.fn(),
      onStop: vi.fn(),
      conversations,
      activeConversationId: 'conv-1',
      onSelectConversation: vi.fn(),
      onDeleteConversation: vi.fn(),
      projectMetadata,
      onShareToOpenDesign,
    };

    const { rerender } = render(
      <ChatPane
        {...commonProps}
        messages={initialMessages}
        shareToOpenDesignBusyMessageId={null}
      />,
    );

    fireEvent.click(screen.getByTestId('share-to-od-assistant-1'));
    expect(onShareToOpenDesign).toHaveBeenCalledWith('assistant-1');

    rerender(
      <ChatPane
        {...commonProps}
        messages={[
          ...initialMessages,
          { id: 'user-2', role: 'user', content: 'Share to HiDesign', createdAt: 4 },
          {
            id: 'assistant-2',
            role: 'assistant',
            content: '',
            createdAt: 5,
            runId: 'run-share-to-od',
            runStatus: 'running',
          },
        ]}
        shareToOpenDesignBusyMessageId="assistant-1"
      />,
    );

    const sourceAction = screen.getByTestId<HTMLButtonElement>('share-to-od-assistant-1');
    expect(screen.getByTestId('assistant-last-assistant-1').textContent).toBe('not-last');
    expect(sourceAction.disabled).toBe(true);
    expect(sourceAction.textContent).toBe('Preparing package…');
  });

  it('clears stale anchor spacer before sending another local turn', () => {
    const onSend = vi.fn();
    const { container } = render(
      <ChatPane
        projectKindForTracking="prototype"
        messages={[
          { id: 'user-1', role: 'user', content: 'Make the landing page', createdAt: 1 },
          { id: 'assistant-1', role: 'assistant', content: 'Done', createdAt: 2 },
        ]}
        streaming={false}
        error={null}
        projectId="project-1"
        projectFiles={[]}
        onEnsureProject={async () => 'project-1'}
        onSend={onSend}
        onStop={vi.fn()}
        conversations={conversations}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
      />,
    );

    const spacer = container.querySelector<HTMLElement>('.chat-log-tail-spacer');
    expect(spacer).not.toBeNull();
    spacer!.style.height = '320px';

    fireEvent.click(screen.getByTestId('composer-submit'));

    expect(onSend).toHaveBeenCalledOnce();
    expect(spacer!.style.height).toBe('0px');
  });

  it.each([
    { contentHeight: 360, userTop: 280, scrollBack: false, gesture: 'scrolling down at the anchored limit' },
    { contentHeight: 900, userTop: 780, scrollBack: true, gesture: 'scrolling back into history' },
  ])('releases the tail spacer when $gesture', async ({ contentHeight, userTop, scrollBack }) => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
    const flushFrames = async () => {
      await act(async () => frames.splice(0).forEach((callback) => callback(0)));
    };
    const props = {
      messages: [{ id: 'old', role: 'assistant' as const, content: 'Previous reply', createdAt: 1 }],
      streaming: false, error: null, projectId: 'project-1', projectFiles: [],
      onEnsureProject: async () => 'project-1', onSend: vi.fn(), onStop: vi.fn(),
      conversations, activeConversationId: 'conv-1',
      onSelectConversation: vi.fn(), onDeleteConversation: vi.fn(), projectMetadata,
    };
    const { container, rerender } = render(<ChatPane {...props} />);
    const log = container.querySelector<HTMLDivElement>('.chat-log')!;
    const spacer = log.querySelector<HTMLElement>('.chat-log-tail-spacer')!;
    const jump = container.querySelector<HTMLButtonElement>('.chat-jump-btn')!;
    const viewportHeight = 400;
    let requestedScrollTop = 0;
    Object.defineProperty(spacer, 'offsetHeight', { get: () => Number.parseFloat(spacer.style.height) || 0 });
    Object.defineProperties(log, {
      clientHeight: { value: viewportHeight },
      scrollHeight: { get: () => Math.max(viewportHeight, contentHeight + spacer.offsetHeight) },
      scrollTop: {
        get: () => Math.min(requestedScrollTop, log.scrollHeight - viewportHeight),
        set: (value: number) => { requestedScrollTop = value; },
      },
      scrollTo: { value: (options: ScrollToOptions) => { log.scrollTop = options.top ?? log.scrollTop; } },
    });
    spacer.getBoundingClientRect = () => new DOMRect(0, contentHeight - log.scrollTop, 0, spacer.offsetHeight);
    await flushFrames();

    fireEvent.click(screen.getByTestId('composer-submit'));
    rerender(<ChatPane {...props} streaming messages={[
      ...props.messages,
      { id: 'new', role: 'user', content: 'A new turn', createdAt: 2 },
    ]} />);
    const user = log.querySelector<HTMLElement>('[data-chat-message-id="new"]')!;
    user.getBoundingClientRect = () => new DOMRect(0, userTop - log.scrollTop, 0, 30);
    await flushFrames();

    expect(log.scrollTop).toBe(userTop - 12);
    expect(spacer.offsetHeight).toBe(viewportHeight + userTop - 12 - contentHeight);
    expect(jump.getAttribute('aria-hidden')).toBe('true');

    if (scrollBack) {
      log.scrollTop = 140;
      fireEvent.scroll(log);
      expect(log.scrollTop).toBe(140);
      expect(spacer.offsetHeight).toBe(0);
      expect(jump.getAttribute('aria-hidden')).toBe('false');
      fireEvent.click(jump);
    } else {
      fireEvent.wheel(log, { deltaY: 100 });
    }
    expect(spacer.offsetHeight).toBe(0);
    expect(log.scrollTop).toBe(Math.max(0, contentHeight - viewportHeight));
    expect(jump.getAttribute('aria-hidden')).toBe('true');
  });

  it('pins a stopped todo after a terminal run without a final TodoWrite', () => {
    const onContinueRemainingTasks = vi.fn();
    const messages: ChatMessage[] = [
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        createdAt: 1,
        startedAt: 1,
        endedAt: 2,
        runStatus: 'failed',
        events: [
          {
            kind: 'tool_use',
            id: 'todo-1',
            name: 'TodoWrite',
            input: {
              todos: [
                {
                  content: 'Build prototype',
                  status: 'in_progress',
                  activeForm: 'Building prototype',
                },
                { content: 'Run QA', status: 'pending' },
              ],
            },
          },
        ],
      },
    ];

    const { container } = render(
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
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
        onContinueRemainingTasks={onContinueRemainingTasks}
      />,
    );

    expect(container.querySelector('.chat-log .op-card.op-todo')).toBeNull();
    expect(container.querySelectorAll('.chat-pinned-todo .op-card.op-todo')).toHaveLength(1);
    expect(container.querySelector('.todo-stopped .todo-text')?.textContent).toBe('Build prototype');
    expect(container.querySelector('.todo-pending .todo-text')?.textContent).toBe('Run QA');
    const continueButton = container.querySelector<HTMLButtonElement>('.op-todo-continue');
    expect(continueButton).not.toBeNull();
    fireEvent.click(continueButton!);
    expect(onContinueRemainingTasks).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'assistant-1' }),
      [
        {
          content: 'Build prototype',
          status: 'in_progress',
          activeForm: 'Building prototype',
        },
        { content: 'Run QA', status: 'pending', activeForm: undefined },
      ],
    );
  });

  it('hides the stale pinned todo after continuing its remaining tasks', async () => {
    const onContinueRemainingTasks = vi.fn(() => true);
    const messages: ChatMessage[] = [
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        createdAt: 1,
        endedAt: 2,
        runStatus: 'failed',
        events: [
          {
            kind: 'tool_use',
            id: 'todo-1',
            name: 'TodoWrite',
            input: {
              todos: [
                { content: 'Build prototype', status: 'completed' },
                { content: 'Run QA', status: 'pending' },
              ],
            },
          },
        ],
      },
    ];

    const { container, rerender } = render(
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
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
        onContinueRemainingTasks={onContinueRemainingTasks}
      />,
    );

    fireEvent.click(container.querySelector<HTMLButtonElement>('.op-todo-continue')!);

    expect(onContinueRemainingTasks).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(container.querySelector('.chat-pinned-todo')).toBeNull();
    });

    rerender(
      <ChatPane
        messages={[
          ...messages,
          {
            id: 'assistant-2',
            role: 'assistant',
            content: '',
            createdAt: 3,
            runStatus: 'running',
            events: [
              {
                kind: 'tool_use',
                id: 'todo-2',
                name: 'TodoWrite',
                input: {
                  todos: [
                    { content: 'Build prototype', status: 'completed' },
                    { content: 'Run QA', status: 'pending' },
                  ],
                },
              },
            ],
          },
        ]}
        streaming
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
        onContinueRemainingTasks={onContinueRemainingTasks}
      />,
    );

    expect(container.querySelector('.chat-pinned-todo')).not.toBeNull();
  });

  it('keeps a continued todo snapshot hidden after the conversation remounts', async () => {
    const messages: ChatMessage[] = [
      {
        id: 'assistant-1',
        role: 'assistant',
        content: '',
        createdAt: 1,
        endedAt: 2,
        runStatus: 'failed',
        events: [
          {
            kind: 'tool_use',
            id: 'todo-1',
            name: 'update_plan',
            input: {
              plan: [
                { step: 'Build prototype', status: 'completed' },
                { step: 'Run QA', status: 'pending' },
              ],
            },
          },
        ],
      },
    ];
    const props = {
      messages,
      streaming: false,
      error: null,
      projectId: 'project-1',
      projectFiles: [],
      onEnsureProject: async () => 'project-1',
      onSend: vi.fn(),
      onStop: vi.fn(),
      conversations,
      activeConversationId: 'conv-1',
      onSelectConversation: vi.fn(),
      onDeleteConversation: vi.fn(),
      projectMetadata,
      onContinueRemainingTasks: vi.fn(() => true),
    };

    const firstMount = render(<ChatPane {...props} />);
    fireEvent.click(firstMount.container.querySelector<HTMLButtonElement>('.op-todo-continue')!);
    await waitFor(() => {
      expect(firstMount.container.querySelector('.chat-pinned-todo')).toBeNull();
    });
    firstMount.unmount();

    const secondMount = render(<ChatPane {...props} />);
    expect(secondMount.container.querySelector('.chat-pinned-todo')).toBeNull();
  });

  it('shows several queued prompts above the composer with compact controls', () => {
    const onRemoveQueuedSend = vi.fn();
    const onSendQueuedNow = vi.fn();
    const onUpdateQueuedSend = vi.fn();
    const onReorderQueuedSends = vi.fn();
    const { container } = render(
      <ChatPane
        messages={[]}
        streaming
        error={null}
        projectId="project-1"
        projectFiles={[]}
        queuedItems={[
          {
            id: 'queued-1',
            prompt: 'Make the export button larger and use a warmer accent',
            attachments: [{ path: 'brief.md', name: 'brief.md', kind: 'file' }],
            commentAttachments: [
              {
                id: 'comment-1',
                order: 1,
                filePath: 'preview.html',
                elementId: 'hero',
                selector: '#hero',
                label: 'Hero',
                comment: 'Use a warmer accent',
                currentText: 'Export',
                pagePosition: { x: 10, y: 20, width: 30, height: 40 },
                htmlHint: '<section id="hero">',
              },
            ],
          },
          { id: 'queued-2', prompt: 'Then adjust the title spacing' },
          { id: 'queued-3', prompt: 'Reduce the subtitle size' },
          { id: 'queued-4', prompt: 'Switch to a lighter font weight' },
          { id: 'queued-5', prompt: 'Add hover polish' },
        ]}
        onRemoveQueuedSend={onRemoveQueuedSend}
        onSendQueuedNow={onSendQueuedNow}
        onUpdateQueuedSend={onUpdateQueuedSend}
        onReorderQueuedSends={onReorderQueuedSends}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        conversations={conversations}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
      />,
    );

    const strip = container.querySelector('.chat-queued-send-strip');
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain('5 Queued');
    expect(strip?.textContent).toContain('to Send');
    expect(strip?.textContent).not.toContain('Start Multitasking');
    expect(container.querySelectorAll('.chat-queued-send-row')).toHaveLength(5);
    expect(strip?.textContent).toContain('Make the export button larger and use a warmer accent');
    expect(strip?.textContent).toContain('Then adjust the title spacing');
    expect(strip?.textContent).toContain('Reduce the subtitle size');
    expect(strip?.textContent).toContain('Switch to a lighter font weight');
    expect(strip?.textContent).toContain('Add hover polish');
    expect(container.querySelector('.chat-queued-send-list')?.className).toContain('is-scrollable');
    expect(container.querySelector('.chat-queued-send-overflow')?.textContent).toContain('+1 more queued');
    expect(screen.getAllByRole('button', { name: 'Drag to reorder' })).toHaveLength(5);

    const sendNowButtons = screen.getAllByRole('button', { name: 'chat.send' });
    fireEvent.click(sendNowButtons[1]!);
    expect(onSendQueuedNow).toHaveBeenCalledWith('queued-2');

    const editButtons = screen.getAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[0]!);
    expect(composerMocks.restoreDraft).toHaveBeenCalledWith({
      text: 'Make the export button larger and use a warmer accent',
      attachments: [{ path: 'brief.md', name: 'brief.md', kind: 'file' }],
      commentAttachments: [
        {
          id: 'comment-1',
          order: 1,
          filePath: 'preview.html',
          elementId: 'hero',
          selector: '#hero',
          label: 'Hero',
          comment: 'Use a warmer accent',
          currentText: 'Export',
          pagePosition: { x: 10, y: 20, width: 30, height: 40 },
          htmlHint: '<section id="hero">',
        },
      ],
    });
    expect(onUpdateQueuedSend).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('composer-submit'));
    expect(onUpdateQueuedSend).toHaveBeenCalledWith('queued-1', {
      prompt: 'Use a bolder export button',
      attachments: [{ path: 'edited.md', name: 'edited.md', kind: 'file' }],
      commentAttachments: [
        { id: 'edited-comment', order: 1, filePath: 'preview.html', comment: 'Bolder' },
      ],
    });

    const removeButtons = screen.getAllByRole('button', { name: 'chat.comments.remove' });
    fireEvent.click(removeButtons[1]!);
    expect(onRemoveQueuedSend).toHaveBeenCalledWith('queued-2');
  });

  it('reorders queued prompts with the drag handle', () => {
    const onReorderQueuedSends = vi.fn();
    const { container } = render(
      <ChatPane
        messages={[]}
        streaming
        error={null}
        projectId="project-1"
        projectFiles={[]}
        queuedItems={[
          { id: 'queued-1', prompt: 'First queued follow-up' },
          { id: 'queued-2', prompt: 'Second queued follow-up' },
          { id: 'queued-3', prompt: 'Third queued follow-up' },
        ]}
        onReorderQueuedSends={onReorderQueuedSends}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        conversations={conversations}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
      />,
    );

    const rows = container.querySelectorAll('.chat-queued-send-row');
    const handles = screen.getAllByRole('button', { name: 'Drag to reorder' });
    const dataTransfer = mockDataTransfer();
    const targetRect = {
      top: 0,
      height: 30,
      bottom: 30,
      left: 0,
      right: 300,
      width: 300,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
    Object.defineProperty(rows[2]!, 'getBoundingClientRect', {
      configurable: true,
      value: () => targetRect,
    });

    fireEvent.dragStart(handles[0]!, { dataTransfer });
    fireEvent.dragOver(rows[2]!, { dataTransfer, clientY: 29 });
    fireEvent.drop(rows[2]!, { dataTransfer, clientY: 29 });

    expect(onReorderQueuedSends).toHaveBeenCalledWith([
      'queued-2',
      'queued-3',
      'queued-1',
    ]);
  });

  it('falls back to the localized queued follow-up label for blank prompts', () => {
    render(
      <ChatPane
        messages={[]}
        streaming
        error={null}
        projectId="project-1"
        projectFiles={[]}
        queuedItems={[{ id: 'queued-1', prompt: '   ' }]}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        conversations={conversations}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
      />,
    );

    expect(screen.getByText('Queued follow-up')).toBeTruthy();
  });

  it('auto-follows when the queued strip resizes while pinned to bottom', () => {
    const { container } = render(
      <ChatPane
        messages={[]}
        streaming
        error={null}
        projectId="project-1"
        projectFiles={[]}
        queuedItems={[{ id: 'queued-1', prompt: 'First queued follow-up' }]}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
        conversations={conversations}
        activeConversationId="conv-1"
        onSelectConversation={vi.fn()}
        onDeleteConversation={vi.fn()}
        projectMetadata={projectMetadata}
      />,
    );

    const log = container.querySelector('.chat-log') as HTMLDivElement | null;
    const strip = screen.getByTestId('chat-queued-send-strip');
    expect(log).not.toBeNull();
    expect(strip).toBeTruthy();

    Object.defineProperty(log!, 'scrollHeight', { configurable: true, get: () => 600 });
    Object.defineProperty(log!, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(log!, 'scrollTop', {
      configurable: true,
      get() {
        return (this as HTMLDivElement).dataset.scrollTop
          ? Number((this as HTMLDivElement).dataset.scrollTop)
          : 400;
      },
      set(value: number) {
        (this as HTMLDivElement).dataset.scrollTop = String(value);
      },
    });

    MockResizeObserver.triggerObserved(strip);

    expect(log!.scrollTop).toBe(600);
  });
});

const conversations: Conversation[] = [
  {
    id: 'conv-1',
    projectId: 'project-1',
    title: 'Conversation 1',
    createdAt: 1,
    updatedAt: 1,
  },
];

const projectMetadata: ProjectMetadata = {
  kind: 'prototype',
};


describe('context size recovery shortcuts', () => {
  function renderFailure(error = 'maximum context length exceeded', agentId = 'claude', legacyRequestSize = false, fileMtime?: number) {
    const onNewConversation = vi.fn();
    const onNativeCommandComplete = vi.fn();
    const onSend = vi.fn();
    const props = {
      projectKindForTracking: 'prototype' as const,
      messages: [{ id: 'failed', role: 'assistant' as const, content: fileMtime ? 'Referenced [report.md](report.md).' : error,
        agentId, createdAt: 1, startedAt: 1000, endedAt: 3000, runStatus: 'failed' as const,
        events: [{ kind: 'status' as const, label: 'error', detail: error, code: 'AGENT_EXECUTION_FAILED',
          ...(legacyRequestSize ? { failureCategory: 'prompt_too_large' as const, failureDetail: 'request_too_large' as const } : {}) }] }],
      streaming: false, error: null, projectId: 'project-1', projectFiles: fileMtime
        ? [{ name: 'report.md', path: 'report.md', size: 24, mtime: fileMtime, type: 'file' as const, kind: 'text' as const, mime: 'text/markdown' }]
        : [],
      onEnsureProject: async () => 'project-1', onSend, onStop: vi.fn(), conversations,
      activeConversationId: 'conv-1', onSelectConversation: vi.fn(), onDeleteConversation: vi.fn(),
      onNewConversation, onNativeCommandComplete, projectMetadata,
      config: { mode: 'daemon', agentId } as NonNullable<Parameters<typeof ChatPane>[0]['config']>,
    };
    const view = render(<ChatPane {...props} />);
    return { ...view, onNewConversation, onNativeCommandComplete, onSend };
  }
  it('shows the saved request-size failure inline without context actions or a dialog', () => {
    const { container } = renderFailure('Request Entity Too Large', 'openai-api', true);
    const card = container.querySelector('[data-user-action-card="run-recovery"]') as HTMLElement;
    expect(within(card).getByText('chat.runError.title.requestTooLarge')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'brand.viewDetails' }));
    expect(within(card).getByText('chat.runError.requestTooLargeMessage')).toBeTruthy();
    expect(screen.queryByTestId('context-recovery-actions')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('acknowledges a written report while preserving the terminal size failure in details', () => {
    const { container } = renderFailure('Request Entity Too Large', 'byok-opencode', true, 2500);
    const card = container.querySelector('[data-user-action-card="run-recovery"]') as HTMLElement;
    expect(within(card).getByText('chat.runError.title.partialDelivery')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'brand.viewDetails' }));
    expect(within(card).getByText('chat.runError.requestTooLargeMessage')).toBeTruthy();
  });
  it('does not mistake a referenced input uploaded just before the run for a deliverable', () => {
    const { container } = renderFailure('Request Entity Too Large', 'byok-opencode', true, 950);
    const card = container.querySelector('[data-user-action-card="run-recovery"]') as HTMLElement;
    expect(within(card).getByText('chat.runError.title.requestTooLarge')).toBeTruthy();
  });
  it('places exactly two actions after the failure card and creates a blank conversation through the existing handler', () => {
    const { onNewConversation, container } = renderFailure();
    const actions = screen.getByTestId('context-recovery-actions');
    expect(within(actions).getAllByRole('button')).toHaveLength(2);
    const errorCard = container.querySelector('[data-user-action-card="run-recovery"]')!;
    expect(errorCard.textContent).toContain('chat.runError.title.promptTooLarge');
    expect(errorCard.compareDocumentPosition(actions) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(actions).getByRole('button', { name: 'chat.newConversation' }));
    expect(onNewConversation).toHaveBeenCalledOnce();
  });
  it('runs the native command against the current conversation and records the returned message', async () => {
    const message = { id: 'compacted', role: 'assistant', content: 'Context compacted', createdAt: 2 };
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ compacted: true, message })));
    vi.stubGlobal('fetch', fetch);
    const { onNativeCommandComplete, onSend } = renderFailure();
    fireEvent.click(within(screen.getByTestId('context-recovery-actions')).getByRole('button', { name: 'chat.compact.action' }));
    await waitFor(() => expect(onNativeCommandComplete).toHaveBeenCalledWith('conv-1', message));
    expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/conversations/conv-1/compact'))).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
  });
  it('routes a typed /compact command without the ordinary prompt pipeline', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ compacted: true, message: { id: 'native', role: 'assistant', content: 'Compacted', createdAt: 2 } })));
    vi.stubGlobal('fetch', fetch);
    const { onSend, onNativeCommandComplete } = renderFailure();
    fireEvent.click(screen.getByTestId('composer-compact'));
    await waitFor(() => expect(onNativeCommandComplete).toHaveBeenCalledOnce());
    expect(JSON.parse(String((fetch.mock.calls.find(([url]) => String(url).endsWith('/compact'))?.[1] as RequestInit).body))).toMatchObject({ instructions: 'Keep layout constraints' });
    expect(onSend).not.toHaveBeenCalled();
  });
  it('keeps new conversation available and shows the actual error when compaction fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'request body so large (1000)' } }), { status: 422 })));
    const { onNativeCommandComplete } = renderFailure();
    fireEvent.click(within(screen.getByTestId('context-recovery-actions')).getByRole('button', { name: 'chat.compact.action' }));
    await waitFor(() => expect(screen.getByTestId('compact-command-status').textContent).toContain('request body so large (1000)'));
    expect(onNativeCommandComplete).not.toHaveBeenCalled();
    expect(within(screen.getByTestId('context-recovery-actions')).getByRole('button', { name: 'chat.newConversation' }).hasAttribute('disabled')).toBe(false);
  });
  it('does not show context recovery for unrelated failures', () => {
    renderFailure('API Error: 400 invalid tool schema');
    expect(screen.queryByTestId('context-recovery-actions')).toBeNull();
  });
  it('does not offer executable Claude compaction for another runtime', () => {
    renderFailure('Prompt is too long', 'codex');
    expect(within(screen.getByTestId('context-recovery-actions')).getByRole('button', { name: 'chat.compact.action' }).hasAttribute('disabled')).toBe(true);
  });
});
