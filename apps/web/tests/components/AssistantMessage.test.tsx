// @vitest-environment jsdom

/**
 * Visibility-gate coverage for the assistant feedback widget. It should
 * appear after any successfully completed turn, and stay hidden for
 * streaming turns, failed runs, and empty responses.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMockOpenDesignHost } from '@open-design/host/testing';
import type { DeveloperToolsStatus } from '@open-design/contracts';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { ToastProvider } from '../../src/components/ToastProvider';
import { CollabProvider } from '../../src/collab/collab-context';
import { I18nProvider } from '../../src/i18n';
import * as developerTools from '../../src/providers/developer-tools';
import * as registry from '../../src/providers/registry';
import type { ChatMessage, ProjectFile } from '../../src/types';
import { workspaceContextFixture } from '../helpers/workspace-context';

beforeAll(() => {
  const store = new Map<string, string>();
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, value),
    },
  });
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

function baseMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    role: 'assistant',
    content: 'Done.',
    runStatus: 'succeeded',
    startedAt: 1700000000,
    endedAt: 1700000005,
    events: [{ kind: 'text', text: 'Done.' } as ChatMessage['events'][number]],
    producedFiles: [],
    ...overrides,
  } as ChatMessage;
}

function producedFile(name: string): ProjectFile {
  return {
    name,
    path: name,
    size: 100,
    mtime: 1700000005,
    kind: 'html',
    mime: 'text/html',
  } as ProjectFile;
}

const PROJECT_A_CONTEXT = workspaceContextFixture({
  workspaceId: 'workspace-a',
  workspaceMemberId: 'member-a',
});

function projectCollabValue(workspaceContext = PROJECT_A_CONTEXT) {
  return {
    workspaceContext,
    workspaceContextLoading: false,
    enabled: false,
    member: null,
    present: [],
    publishedVersion: null,
    syncState: null,
    viewerOnly: false,
    isOwner: false,
    ownerDisplayName: null,
    ownerRole: null,
    downloadPending: false,
    reportChange: vi.fn(),
    requestPublish: vi.fn(),
    refreshPresence: vi.fn(),
    checkStatusNow: vi.fn(),
  };
}

describe('assistant reply metadata', () => {
  it('places completion time and the saved provider/model after the actions without token statistics', () => {
    const { container } = render(
      <AssistantMessage
        message={baseMessage({
          agentId: 'openai-api', agentName: 'lanz · EB-DeepSeek-Flash',
          endedAt: 1_700_000_005_000,
          events: [
            { kind: 'text', text: 'Done.' },
            { kind: 'usage', inputTokens: 1_000_000, outputTokens: 250_000 },
          ],
        })}
        streaming={false}
        projectId="proj-1"
      />,
    );
    expect(container.querySelector('.role')).toBeNull();
    const footer = container.querySelector('.assistant-footer')!;
    expect(footer.firstElementChild?.classList.contains('assistant-footer-controls')).toBe(true);
    expect(footer.children).toHaveLength(3);
    expect(footer.children[1]?.tagName).toBe('TIME');
    expect(footer.children[1]?.getAttribute('datetime')).toBe('2023-11-14T22:13:25.000Z');
    expect(footer.children[2]?.textContent).toBe('lanz · EB-DeepSeek-Flash');
    expect(footer.textContent).not.toContain('tokens');
    expect(footer.textContent).not.toContain('Done');
    expect(container.querySelector('.assistant-flow')?.firstElementChild).toHaveClass('prose-block');
    expect(container.querySelector('[role="status"]')).toBeNull();
  });
});

describe('internal control markers', () => {
  // Acceptance: a resumed CLI repeated the daemon's internal title directive on
  // a later turn, and `<od-title>LV奢侈品电商原型</od-title>` rendered as body text.
  it('never renders a leaked title marker as prose', () => {
    const content = [
      '我会使用 Hi Design 技能把已确认的电商流程整理为可执行的原型计划。',
      '<od-title>LV奢侈品电商原型</od-title>',
      '目标已锁定为响应式 LV 奢侈品电商概念原型。',
    ].join('\n\n');

    render(
      <AssistantMessage
        message={baseMessage({
          content,
          events: [{ kind: 'text', text: content } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
      />,
    );

    expect(document.body.textContent).not.toContain('od-title');
    expect(document.body.textContent).toContain('目标已锁定为响应式');
  });

  it('never renders OD Next machine protocol blocks as prose', () => {
    const content = [
      'Plan is frozen.',
      '<open-design-plan-contract>{"schema":"open-design.plan-contract/v2"}</open-design-plan-contract>',
      '<open-design-runtime-state>{"schema":"open-design.strategy-state/v2"}</open-design-runtime-state>',
    ].join('\n\n');

    render(
      <AssistantMessage
        message={baseMessage({
          content,
          events: [{ kind: 'text', text: content } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
      />,
    );

    expect(document.body.textContent).not.toContain('open-design-plan-contract');
    expect(document.body.textContent).not.toContain('open-design-runtime-state');
    expect(document.body.textContent).toContain('Plan is frozen.');
  });
});

describe('AssistantMessage feedback gate', () => {
  it('opens a produced file when the user clicks the filename row', () => {
    const onRequestOpenFile = vi.fn();
    render(
      <AssistantMessage
        message={baseMessage({ producedFiles: [producedFile('poster.png')] })}
        streaming={false}
        projectId="proj-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    fireEvent.click(screen.getByText('poster.png'));
    expect(onRequestOpenFile).toHaveBeenCalledWith('poster.png');
  });

  it.each([
    { desktop: true, message: '正在打开保存窗口' },
    { desktop: false, message: '正在开始下载' },
  ])('immediately shows "$message" when a produced file is downloaded', ({ desktop, message }) => {
    const restoreHost = desktop ? installMockOpenDesignHost() : undefined;
    const onRequestOpenFile = vi.fn();
    try {
      render(
        <I18nProvider initial="zh-CN">
          <ToastProvider>
            <AssistantMessage
              message={baseMessage({ producedFiles: [producedFile('index.html')] })}
              streaming={false}
              projectId="proj-1"
              onRequestOpenFile={onRequestOpenFile}
            />
          </ToastProvider>
        </I18nProvider>,
      );

      const download = screen.getByRole('link', { name: '下载' });
      expect(download.getAttribute('href')).toBe('/api/projects/proj-1/raw/index.html');
      expect(download.getAttribute('download')).toBe('index.html');
      expect(screen.queryByText(message)).toBeNull();

      expect(fireEvent.click(download)).toBe(true);

      expect(screen.getByRole('status').textContent).toContain(message);
      expect(onRequestOpenFile).not.toHaveBeenCalled();
    } finally {
      restoreHost?.();
    }
  });

  it('uses a native button for opening a produced file by keyboard', () => {
    const onRequestOpenFile = vi.fn();
    render(
      <AssistantMessage
        message={baseMessage({ producedFiles: [producedFile('poster.png')] })}
        streaming={false}
        projectId="proj-1"
        onRequestOpenFile={onRequestOpenFile}
      />,
    );

    const row = screen.getByTestId('file-ops-row-poster.png');
    const open = within(row).getByRole('button', { name: 'poster.png' });
    expect(open.tagName).toBe('BUTTON');
    expect(within(row).getAllByRole('button')).toEqual([open]);
    expect(within(row).getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'poster.png');
    fireEvent.click(open);
    expect(onRequestOpenFile).toHaveBeenCalledWith('poster.png');
  });

  it('renders plugin suggestions as compact user decisions with secondary actions in details', () => {
    const message = baseMessage({
      content: '',
      events: [
        {
          kind: 'plugin_candidate',
          candidateId: 'candidate-1',
          title: 'Design review helper',
          description: 'Turn this repository workflow into a reusable helper.',
        } as ChatMessage['events'][number],
      ],
    });

    const { container } = render(
      <AssistantMessage
        message={message}
        streaming={false}
        projectId="proj-1"
      />,
    );

    expect(container.querySelector('[data-user-action-card="plugin-suggestion"]')).toBeTruthy();
    const contribute = screen.getByRole('button', { name: 'Contribute to open-design' });
    expect(contribute).toBeTruthy();
    expect(contribute.classList.contains('plugin-action-button--primary')).toBe(false);
    const toggle = screen.getByRole('button', { name: 'View details' });
    const disclosure = container.querySelector('[data-user-action-card="plugin-suggestion"] .accordion-collapsible');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(disclosure?.classList.contains('open')).toBe(false);

    fireEvent.click(toggle);
    expect(disclosure?.classList.contains('open')).toBe(true);
    expect(screen.getByRole('button', { name: 'Create plugin/template' })).toBeTruthy();
  });

  it('omits the repeated identity header for a consecutive assistant reply', () => {
    const { container } = render(
      <AssistantMessage
        message={baseMessage()}
        streaming={false}
        projectId="proj-1"
        showRole={false}
      />,
    );

    expect(container.querySelector('.msg.assistant-continuation')).toBeTruthy();
    expect(container.querySelector('.msg .role')).toBeNull();
    expect(container.textContent).toContain('Done.');
  });

  it('copies the raw assistant markdown from the completion footer', async () => {
    const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText,
      },
    });
    try {
      const message = baseMessage({
        content: '**Done.**\n\n- Keep the markdown',
        events: [
          {
            kind: 'text',
            text: '**Done.**\n\n- Keep the markdown',
          } as ChatMessage['events'][number],
        ],
      });
      render(
        <AssistantMessage
          message={message}
          streaming={false}
          projectId="proj-1"
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Copy response markdown' }));

      await waitFor(() => {
        expect(writeText).toHaveBeenCalledWith(message.content);
      });
      expect(screen.getByRole('button', { name: 'Copied!' })).toBeTruthy();
    } finally {
      if (originalClipboard) {
        Object.defineProperty(navigator, 'clipboard', originalClipboard);
      } else {
        delete (navigator as { clipboard?: Clipboard }).clipboard;
      }
    }
  });

  it('recvqacy887jsF — shows the copy button mid-stream once there is partial text', () => {
    // The copy affordance is gated on "is there any non-whitespace text yet"
    // (copyMarkdown in AssistantMessage.tsx), not on the turn having ended —
    // so a user can copy what has streamed in so far instead of waiting for
    // the whole reply. The footer's own CSS backs this: `.assistant-footer`
    // is opacity:0/hover-revealed at rest, but `[data-streaming="true"]`
    // forces it to full opacity so a mid-stream reader doesn't ALSO need to
    // hover to see it.
    const message = baseMessage({
      content: 'Partial answer so far',
      runStatus: undefined,
      endedAt: undefined,
      events: [{ kind: 'text', text: 'Partial answer so far' } as ChatMessage['events'][number]],
    });
    render(
      <AssistantMessage
        message={message}
        streaming
        projectId="proj-1"
      />,
    );
    expect(screen.getByRole('button', { name: 'Copy response markdown' })).toBeTruthy();
  });

  it('recvqacy887jsF — hides the copy button while streaming has not produced any text yet', () => {
    // The inverse of the above: before the first token lands there is
    // nothing to copy, so the button correctly stays absent (not merely
    // faded out) rather than rendering with an empty payload.
    const message = baseMessage({
      content: '',
      runStatus: undefined,
      endedAt: undefined,
      events: [{ kind: 'status', label: 'thinking' } as ChatMessage['events'][number]],
    });
    render(
      <AssistantMessage
        message={message}
        streaming
        projectId="proj-1"
      />,
    );
    expect(screen.queryByRole('button', { name: 'Copy response markdown' })).toBeNull();
  });

  it('calls the fork handler from completed assistant turns', () => {
    const onForkFromMessage = vi.fn();
    render(
      <AssistantMessage
        message={baseMessage()}
        streaming={false}
        projectId="proj-1"
        onForkFromMessage={onForkFromMessage}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Fork from here' }));

    expect(onForkFromMessage).toHaveBeenCalledTimes(1);
  });

  it('does not show the fork action while the assistant is streaming', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          runStatus: 'running',
          endedAt: undefined,
        })}
        streaming
        projectId="proj-1"
        onForkFromMessage={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Fork from here' })).toBeNull();
  });

  it('shows the feedback widget after a successful turn that produced files', () => {
    render(
      <AssistantMessage
        message={baseMessage({ producedFiles: [producedFile('index.html')] })}
        streaming={false}
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );
    expect(screen.getByRole('group', { name: 'Feedback' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Helpful' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Not helpful' })).toBeTruthy();
  });

  it('shows the feedback widget for a successful text-only turn with no producedFiles', () => {
    render(
      <AssistantMessage
        message={baseMessage({ producedFiles: [] })}
        streaming={false}
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );
    expect(screen.getByRole('group', { name: 'Feedback' })).toBeTruthy();
  });

  it('hides the feedback widget while the turn is still streaming', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          producedFiles: [producedFile('index.html')],
          runStatus: 'running',
          endedAt: undefined,
        })}
        streaming
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );
    expect(screen.queryByRole('group', { name: 'Feedback' })).toBeNull();
  });

  it('shows the feedback widget when the run failed', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          producedFiles: [producedFile('index.html')],
          runStatus: 'failed',
        })}
        streaming={false}
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );
    // A failed turn is a settled outcome worth rating — it's exactly the case a
    // user most wants to thumbs-down, so the feedback row must be present.
    expect(screen.getByRole('group', { name: 'Feedback' })).toBeTruthy();
  });

  it('hides the feedback widget when the run ended with an empty_response status', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          producedFiles: [producedFile('index.html')],
          events: [
            { kind: 'status', label: 'empty_response' } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );
    expect(screen.queryByRole('group', { name: 'Feedback' })).toBeNull();
  });
});

describe('AssistantMessage status badge updates (Bug A)', () => {
  // Regression coverage for the model-badge stale-detail bug. ACP agents
  // emit two `status: 'model'` events per turn:
  //   1. After session/new returns — the agent's initial default model
  //      (e.g. `swe-1-6-fast` for Devin for Terminal)
  //   2. After session/set_config_option (or legacy session/set_model)
  //      succeeds — the user-selected model (e.g. `claude-opus-4-7-max`)
  //
  // The previous `buildBlocks` dedupe SKIPPED the second event and the
  // badge stayed stuck on the initial default, even though the running
  // model and the conversation header were already correct. The fix
  // updates the existing block's detail to the latest value so the badge
  // tracks the most recent model the daemon reported.
  it('renders the most recent detail when multiple status events share a label', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            { kind: 'status', label: 'model', detail: 'swe-1-6-fast' } as ChatMessage['events'][number],
            { kind: 'status', label: 'model', detail: 'claude-opus-4-7-max' } as ChatMessage['events'][number],
            { kind: 'text', text: 'Done.' } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );

    // The footer retains the latest model after its status badge is removed.
    expect(screen.getByText('Assistant · claude-opus-4-7-max').closest('.assistant-footer')).toBeTruthy();

    // The initial default must not be present — if it is, the stale-detail
    // bug is back.
    expect(screen.queryByText('swe-1-6-fast')).toBeNull();
  });

  it('still collapses repeated status events with the same label and detail into a single badge', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            { kind: 'status', label: 'model', detail: 'claude-opus-4-7-max' } as ChatMessage['events'][number],
            { kind: 'status', label: 'model', detail: 'claude-opus-4-7-max' } as ChatMessage['events'][number],
            { kind: 'text', text: 'Done.' } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );

    const matches = screen.queryAllByText('Assistant · claude-opus-4-7-max');
    expect(matches.length).toBe(1);
  });

  it('renders bare URLs in status details as links', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          runStatus: 'failed',
          events: [
            {
              kind: 'status',
              label: 'error',
              detail:
                'AMR Cloud reported insufficient balance. Top up at https://open-design.ai/amr/dashboard, then retry.',
            } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
        onFeedback={vi.fn()}
      />,
    );

    const link = screen.getByRole('link', { name: 'https://open-design.ai/amr/dashboard' });
    expect(link.getAttribute('href')).toBe('https://open-design.ai/amr/dashboard');
    expect(link.classList.contains('md-link')).toBe(true);
  });

  it('renders context compaction status with a readable label and detail', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            {
              kind: 'status',
              label: 'context_compaction',
              detail: 'Compacting conversation history after a context-length error',
            } as ChatMessage['events'][number],
          ],
        })}
        streaming
        projectId="proj-1"
      />,
    );

    expect(screen.getByText('compacting context')).toBeTruthy();
    expect(screen.getByText('Compacting conversation history after a context-length error')).toBeTruthy();
  });
});

describe('AssistantMessage thinking blocks', () => {
  it('does not render an empty thinking block for whitespace-only thinking deltas', () => {
    const { container } = render(
      <AssistantMessage
        message={baseMessage({
          content: '',
          events: [
            { kind: 'status', label: 'thinking' } as ChatMessage['events'][number],
            { kind: 'thinking', text: '\n  \t' } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
      />,
    );

    expect(container.querySelector('.thinking-block')).toBeNull();
  });

  it('discloses non-empty thinking content after leading whitespace deltas', () => {
    const { container } = render(
      <AssistantMessage
        message={baseMessage({
          content: '',
          events: [
            { kind: 'thinking', text: '\n  ' } as ChatMessage['events'][number],
            { kind: 'thinking', text: 'Reading the directory listing.' } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
      />,
    );

    fireEvent.click(screen.getByTestId('task-activity-toggle'));
    const toggle = container.querySelector<HTMLButtonElement>('.thinking-toggle')!;
    expect(toggle).toBeTruthy();
    expect(screen.queryByText('Reading the directory listing.')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Reading the directory listing.')).toBeTruthy();
  });
});

describe('AssistantMessage question forms', () => {
  it('renders repeated question forms once as an interactive inline form', () => {
    const firstForm = [
      '<question-form id="discovery" title="Quick brief — tailored">',
      JSON.stringify({
        questions: [
          {
            id: 'audience',
            label: 'Who is this for?',
            type: 'text',
          },
        ],
      }),
      '</question-form>',
    ].join('\n');
    const duplicateForm = [
      '<question-form id="discovery" title="Quick brief — 30 seconds">',
      JSON.stringify({
        questions: [
          {
            id: 'output',
            label: 'What are we making?',
            type: 'radio',
            required: true,
            options: ['Slide deck / pitch', 'Dashboard / tool UI'],
          },
        ],
      }),
      '</question-form>',
    ].join('\n');
    const onSubmitQuestionForm = vi.fn();

    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            {
              kind: 'text',
              text: `${firstForm}\n\nFirst answer the tailored brief:\n\n${duplicateForm}`,
            } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
        isLast
        onSubmitQuestionForm={onSubmitQuestionForm}
      />,
    );

    expect(screen.getByText('Quick brief — tailored')).toBeTruthy();
    const audienceInput = document.querySelector('.qf-input');
    if (!(audienceInput instanceof HTMLInputElement)) throw new Error('expected audience input');
    fireEvent.change(audienceInput, {
      target: { value: 'Product evaluators' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));
    expect(onSubmitQuestionForm).toHaveBeenCalledWith(
      expect.stringContaining('- Who is this for?: Product evaluators'),
    );
    expect(screen.queryByText('Quick brief — 30 seconds')).toBeNull();
    expect(screen.queryByText('What are we making?')).toBeNull();
  });

  it('restores an inline form draft after remounting the conversation', () => {
    const form = [
      '<question-form id="draft" title="Quick brief">',
      JSON.stringify({
        questions: [{ id: 'audience', label: 'Audience', type: 'text' }],
      }),
      '</question-form>',
    ].join('\n');
    const props = {
      message: baseMessage({
        content: form,
        events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
      }),
      streaming: false,
      projectId: 'proj-1',
      conversationId: 'conv-1',
      isLast: true,
      onSubmitQuestionForm: vi.fn(),
    };
    const first = render(<AssistantMessage {...props} />);
    const draftInput = first.container.querySelector('.qf-input');
    if (!(draftInput instanceof HTMLInputElement)) throw new Error('expected draft input');
    fireEvent.change(draftInput, {
      target: { value: 'Product leaders' },
    });
    first.unmount();

    const restored = render(<AssistantMessage {...props} />);
    const restoredInput = restored.container.querySelector('.qf-input');
    if (!(restoredInput instanceof HTMLInputElement)) throw new Error('expected restored input');
    expect(restoredInput.value).toBe('Product leaders');
  });

  it('submits one answer when the send action is triggered twice', () => {
    const form = [
      '<question-form id="single-submit" title="Quick brief">',
      JSON.stringify({
        questions: [{ id: 'audience', label: 'Audience', type: 'text', required: true }],
      }),
      '</question-form>',
    ].join('\n');
    const onSubmitQuestionForm = vi.fn();
    render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        conversationId="conv-1"
        isLast
        onSubmitQuestionForm={onSubmitQuestionForm}
      />,
    );
    const audienceInput = document.querySelector('.qf-input');
    if (!(audienceInput instanceof HTMLInputElement)) throw new Error('expected audience input');
    fireEvent.change(audienceInput, {
      target: { value: 'Product leaders' },
    });
    const send = screen.getByRole('button', { name: 'Send answers' });
    fireEvent.click(send);
    fireEvent.click(send);

    expect(onSubmitQuestionForm).toHaveBeenCalledTimes(1);
  });

  it('re-enables an inline form when the host blocks its submit before a run starts', async () => {
    let resolveSubmit: (started: boolean) => void = () => {};
    const onSubmitQuestionForm = vi.fn(
      () => new Promise<boolean>((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    const form = [
      '<question-form id="single-submit" title="Quick brief">',
      JSON.stringify({
        questions: [{ id: 'audience', label: 'Audience', type: 'text', required: true }],
      }),
      '</question-form>',
    ].join('\n');
    const { container } = render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        conversationId="conv-1"
        isLast
        onSubmitQuestionForm={onSubmitQuestionForm}
      />,
    );
    const audienceInput = container.querySelector('.qf-input');
    if (!(audienceInput instanceof HTMLInputElement)) throw new Error('expected audience input');
    fireEvent.change(audienceInput, {
      target: { value: 'Product leaders' },
    });
    const send = screen.getByRole('button', { name: 'Send answers' }) as HTMLButtonElement;
    fireEvent.click(send);

    await waitFor(() => {
      expect(onSubmitQuestionForm).toHaveBeenCalledTimes(1);
    });
    expect(send.disabled).toBe(true);

    await act(async () => {
      resolveSubmit(false);
    });

    await waitFor(() => {
      expect(send.disabled).toBe(false);
    });
    expect(audienceInput.value).toBe('Product leaders');
  });

  it('uploads file answers before sending their attachment context', async () => {
    vi.spyOn(registry, 'uploadProjectFiles').mockResolvedValue({
      uploaded: [
        {
          name: 'mood.png',
          path: 'uploads/mood.png',
          kind: 'image',
          size: 4,
        },
      ],
      failed: [],
    });
    const form = [
      '<question-form id="references" title="References">',
      JSON.stringify({
        questions: [
          {
            id: 'assets',
            label: 'Reference assets',
            type: 'file',
            required: true,
            accept: 'image/*',
          },
        ],
      }),
      '</question-form>',
    ].join('\n');
    const onSubmitQuestionForm = vi.fn();
    const { container } = render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        conversationId="conv-1"
        isLast
        onSubmitQuestionForm={onSubmitQuestionForm}
      />,
    );
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('expected file input');
    const file = new File(['mood'], 'mood.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }));

    await waitFor(() => {
      expect(onSubmitQuestionForm).toHaveBeenCalledWith(
        expect.stringContaining('Uploaded file 1: mood.png -> uploads/mood.png (for: Reference assets)'),
        [expect.objectContaining({ name: 'mood.png', path: 'uploads/mood.png', order: 0 })],
        {
          workspaceItems: [
            {
              id: 'file:uploads/mood.png',
              kind: 'file',
              label: 'mood.png',
              path: 'uploads/mood.png',
            },
          ],
        },
      );
    });
  });

  it('rolls back successful inline uploads when the host rejects a send before it starts', async () => {
    const uploadProjectFilesMock = vi
      .spyOn(registry, 'uploadProjectFiles')
      .mockResolvedValue({
        uploaded: [
          {
            name: 'mood.png',
            path: 'uploads/mood.png',
            kind: 'image' as const,
            size: 4,
          },
        ],
        failed: [],
      });
    const deleteProjectFileMock = vi.spyOn(registry, 'deleteProjectFile').mockResolvedValue(true);
    const form = [
      '<question-form id="references" title="References">',
      JSON.stringify({
        questions: [
          {
            id: 'assets',
            label: 'Reference assets',
            type: 'file',
            required: true,
            accept: 'image/*',
          },
        ],
      }),
      '</question-form>',
    ].join('\n');
    const onSubmitQuestionForm = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { container } = render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        conversationId="conv-1"
        isLast
        onSubmitQuestionForm={onSubmitQuestionForm}
      />,
    );
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('expected file input');
    const file = new File(['mood'], 'mood.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });
    const send = screen.getByRole('button', { name: 'Send answers' }) as HTMLButtonElement;
    fireEvent.click(send);

    await waitFor(() => {
      expect(onSubmitQuestionForm).toHaveBeenCalledTimes(1);
      expect(deleteProjectFileMock).toHaveBeenCalledWith(
        'proj-1',
        'uploads/mood.png',
        null,
      );
    });
    expect(send.disabled).toBe(false);

    fireEvent.click(send);

    await waitFor(() => {
      expect(uploadProjectFilesMock).toHaveBeenCalledTimes(2);
      expect(onSubmitQuestionForm).toHaveBeenCalledTimes(2);
    });
    expect(deleteProjectFileMock).toHaveBeenCalledTimes(1);
  });

  it('cleans up partial file uploads before retrying an inline answer', async () => {
    const uploadProjectFilesMock = vi
      .spyOn(registry, 'uploadProjectFiles')
      .mockResolvedValueOnce({
        uploaded: [
          {
            name: 'mood.png',
            path: 'uploads/mood.png',
            kind: 'image' as const,
            size: 4,
          },
        ],
        failed: [{ name: 'brief.png', error: 'storage unavailable' }],
        error: 'storage unavailable',
      })
      .mockResolvedValueOnce({
        uploaded: [
          {
            name: 'mood.png',
            path: 'uploads/mood.png',
            kind: 'image' as const,
            size: 4,
          },
          {
            name: 'brief.png',
            path: 'uploads/brief.png',
            kind: 'image' as const,
            size: 5,
          },
        ],
        failed: [],
      });
    const deleteProjectFileMock = vi.spyOn(registry, 'deleteProjectFile').mockResolvedValue(true);
    const form = [
      '<question-form id="references" title="References">',
      JSON.stringify({
        questions: [
          {
            id: 'assets',
            label: 'Reference assets',
            type: 'file',
            required: true,
            accept: 'image/*',
            multiple: true,
          },
        ],
      }),
      '</question-form>',
    ].join('\n');
    const onSubmitQuestionForm = vi.fn();
    const { container } = render(
      <CollabProvider value={projectCollabValue()}>
        <AssistantMessage
          message={baseMessage({
            content: form,
            events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
          })}
          streaming={false}
          projectId="proj-1"
          conversationId="conv-1"
          isLast
          onSubmitQuestionForm={onSubmitQuestionForm}
        />
      </CollabProvider>,
    );
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error('expected file input');
    const mood = new File(['mood'], 'mood.png', { type: 'image/png' });
    const brief = new File(['brief'], 'brief.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [mood, brief] } });

    const send = screen.getByRole('button', { name: 'Send answers' });
    fireEvent.click(send);

    await waitFor(() => {
      expect(uploadProjectFilesMock).toHaveBeenNthCalledWith(
        1,
        'proj-1',
        [mood, brief],
        undefined,
        PROJECT_A_CONTEXT,
      );
      expect(deleteProjectFileMock).toHaveBeenCalledWith(
        'proj-1',
        'uploads/mood.png',
        PROJECT_A_CONTEXT,
      );
    });
    expect(onSubmitQuestionForm).not.toHaveBeenCalled();

    fireEvent.click(send);

    await waitFor(() => {
      expect(uploadProjectFilesMock).toHaveBeenCalledTimes(2);
      expect(onSubmitQuestionForm).toHaveBeenCalledWith(
        expect.any(String),
        [
          expect.objectContaining({ path: 'uploads/mood.png' }),
          expect.objectContaining({ path: 'uploads/brief.png' }),
        ],
        expect.any(Object),
      );
    });
    expect(deleteProjectFileMock).toHaveBeenCalledTimes(1);
  });

  it('collapses answered questions into a readable inline summary', () => {
    const form = [
      '<question-form id="discovery" title="Quick brief — tailored">',
      JSON.stringify({
        questions: [
          {
            id: 'audience',
            label: 'Who is this for?',
            type: 'text',
          },
        ],
      }),
      '</question-form>',
    ].join('\n');

    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            {
              kind: 'text',
              text: form,
            } as ChatMessage['events'][number],
          ],
        })}
        streaming={false}
        projectId="proj-1"
        nextUserContent={'[form answers for discovery]\n- Who is this for?: Product evaluators'}
      />,
    );

    expect(screen.getByTestId('question-form-summary')).toBeTruthy();
    expect(screen.getByText('Questions answered')).toBeTruthy();
    expect(screen.getByText('Who is this for?')).toBeTruthy();
    expect(screen.getByText('Product evaluators')).toBeTruthy();
    expect(screen.queryByText('Quick brief — tailored')).toBeNull();
  });

  it('keeps file names in the answered summary when an upload appendix repeats a question label', () => {
    const form = [
      '<question-form id="references" title="References">',
      JSON.stringify({
        questions: [
          {
            id: 'assets',
            label: 'Reference assets',
            type: 'file',
          },
        ],
      }),
      '</question-form>',
    ].join('\n');

    render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        nextUserContent={[
          '[form answers for references]',
          '- Reference assets: mood.png',
          '',
          '[uploaded design files]',
          '- Reference assets: mood.png -> uploads/mood.png',
        ].join('\n')}
      />,
    );

    expect(screen.getByTestId('question-form-summary')).toBeTruthy();
    expect(screen.getByText('mood.png')).toBeTruthy();
  });

  it('keeps selected visual style previews in the answered summary', () => {
    const form = [
      '<question-form id="discovery" title="Quick brief">',
      JSON.stringify({
        questions: [
          {
            id: 'tone',
            label: 'Visual tone',
            type: 'checkbox',
            options: ['Editorial / magazine', 'Modern minimal'],
          },
        ],
      }),
      '</question-form>',
    ].join('\n');

    render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        projectKind="slide_deck"
        nextUserContent={'[form answers for discovery]\n- Visual tone: Editorial / magazine'}
      />,
    );

    expect(screen.getByText('Visual tone')).toBeTruthy();
    expect(screen.getByText('Editorial narrative')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Visual tone: Editorial narrative' })).toHaveAttribute(
      'src',
      'https://repo-assets.open-design.ai/style-catalog/v1/deck-editorial-narrative-v1.webp',
    );
  });

  it.each([
    {
      projectKind: 'web_clone' as const,
      title: 'Quiet SaaS',
      src: 'https://repo-assets.open-design.ai/style-catalog/v1/prototype-quiet-saas-v1.webp',
    },
    {
      projectKind: 'wireframe' as const,
      title: 'Quiet SaaS',
      src: 'https://repo-assets.open-design.ai/style-catalog/v1/prototype-quiet-saas-v1.webp',
    },
    {
      projectKind: 'live_artifact' as const,
      title: 'Quiet SaaS',
      src: 'https://repo-assets.open-design.ai/style-catalog/v1/prototype-quiet-saas-v1.webp',
    },
    {
      projectKind: 'document' as const,
      title: 'Docs reference',
      src: 'https://repo-assets.open-design.ai/style-catalog/v1/document-docs-reference-v1.webp',
    },
    {
      projectKind: 'image' as const,
      title: 'Editorial photo',
      src: 'https://repo-assets.open-design.ai/style-catalog/v1/image-photo-editorial-v1.webp',
    },
    {
      projectKind: 'video' as const,
      title: 'Swiss Pulse',
      src: 'https://repo-assets.open-design.ai/style-catalog/v1/video-swiss-pulse-v1.webp',
    },
    {
      projectKind: 'hyperframes' as const,
      title: 'Swiss Pulse',
      src: 'https://repo-assets.open-design.ai/style-catalog/v1/video-swiss-pulse-v1.webp',
    },
  ])('keeps selected $projectKind style previews in the answered summary', ({
    projectKind,
    title,
    src,
  }) => {
    const form = [
      '<question-form id="discovery" title="Quick brief">',
      JSON.stringify({
        questions: [
          {
            id: 'tone',
            label: 'Visual tone',
            type: 'checkbox',
            options: [title],
          },
        ],
      }),
      '</question-form>',
    ].join('\n');

    render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        projectKind={projectKind}
        nextUserContent={`[form answers for discovery]\n- Visual tone: ${title}`}
      />,
    );

    expect(screen.getByRole('img', { name: `Visual tone: ${title}` })).toHaveAttribute('src', src);
  });

  it('normalizes every selected legacy visual style to its preview card', () => {
    const form = [
      '<question-form id="discovery" title="Quick brief">',
      JSON.stringify({
        questions: [
          {
            id: 'tone',
            label: 'Visual tone',
            type: 'checkbox',
            options: ['Editorial / magazine', 'Luxury / refined'],
          },
        ],
      }),
      '</question-form>',
    ].join('\n');

    render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        projectKind="slide_deck"
        nextUserContent={[
          '[form answers for discovery]',
          '- Visual tone: Editorial / magazine, Luxury / refined',
        ].join('\n')}
      />,
    );

    expect(screen.getByRole('img', { name: 'Visual tone: Editorial narrative' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Visual tone: Premium pitch' })).toHaveAttribute(
      'src',
      'https://repo-assets.open-design.ai/style-catalog/v1/deck-premium-pitch-v1.webp',
    );
  });

  it('keeps a custom visual style selection alongside preview cards', () => {
    const form = [
      '<question-form id="discovery" title="Quick brief">',
      JSON.stringify({
        questions: [
          {
            id: 'tone',
            label: 'Visual tone',
            type: 'checkbox',
            options: ['Editorial / magazine'],
          },
        ],
      }),
      '</question-form>',
    ].join('\n');

    render(
      <AssistantMessage
        message={baseMessage({
          content: form,
          events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
        })}
        streaming={false}
        projectId="proj-1"
        projectKind="slide_deck"
        nextUserContent={[
          '[form answers for discovery]',
          '- Visual tone: Editorial / magazine, Warm Japanese editorial',
        ].join('\n')}
      />,
    );

    expect(screen.getByRole('img', { name: 'Visual tone: Editorial narrative' })).toBeTruthy();
    expect(screen.getByText('Warm Japanese editorial')).toBeTruthy();
  });

  it('renders an answered summary for a question-only turn', () => {
    const form = [
      '<question-form id="discovery" title="Quick brief — tailored">',
      JSON.stringify({
        questions: [
          {
            id: 'audience',
            label: 'Who is this for?',
            type: 'text',
          },
        ],
      }),
      '</question-form>',
    ].join('\n');
    const questionMessage = baseMessage({
      content: form,
      events: [{ kind: 'text', text: form } as ChatMessage['events'][number]],
    });
    const { rerender } = render(
      <AssistantMessage
        message={questionMessage}
        streaming={false}
        projectId="proj-1"
        isLast
      />,
    );

    expect(screen.queryByTestId('next-step-actions')).toBeNull();

    rerender(
      <AssistantMessage
        message={questionMessage}
        streaming={false}
        projectId="proj-1"
        isLast
        nextUserContent={'[form answers for discovery]\n- Who is this for?: Product evaluators'}
      />,
    );
    expect(screen.getByTestId('question-form-summary')).toBeTruthy();
    expect(screen.queryByTestId('next-step-actions')).toBeNull();

    rerender(
      <AssistantMessage
        message={baseMessage()}
        streaming={false}
        projectId="proj-1"
        isLast
      />,
    );
    expect(screen.queryByTestId('next-step-actions')).toBeNull();
  });

  it('shows an inline loading frame while a form is streaming', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            {
              kind: 'text',
              text: 'One quick check:\n<question-form id="discovery" title="Quick brief">\n{"questions":[',
            } as ChatMessage['events'][number],
          ],
        })}
        streaming
        projectId="proj-1"
        isLast
      />,
    );

    expect(screen.getByTestId('question-form-loading')).toBeTruthy();
    expect(screen.getByText('One quick check:')).toBeTruthy();
  });

  it('renders a prose-bodied open tag as text instead of a loading frame', () => {
    // Production repro: a strategy turn that needed no clarification narrated
    // its decision into an open <question-form> tag. The tail can never parse
    // as a form body, so the skeleton must not appear and no character after
    // the tag may be dropped from the view.
    const text =
      '策略判断信息充足，将直接进入生产。\n\n<question-form> 无需提出——所有决策都可通过场景推断安全默认。';
    render(
      <AssistantMessage
        message={baseMessage({
          content: text,
          events: [{ kind: 'text', text } as ChatMessage['events'][number]],
        })}
        streaming
        projectId="proj-1"
        isLast
      />,
    );

    expect(screen.queryByTestId('question-form-loading')).toBeNull();
    expect(
      screen.getByText(/无需提出——所有决策都可通过场景推断安全默认。/),
    ).toBeTruthy();
  });
});

describe('AssistantMessage recovered produced files', () => {
  const compiledBuild: NonNullable<DeveloperToolsStatus['build']> = {
    id: 'build', status: 'ready', outputFile: 'preview-dist/index.html', sourceFile: 'src/index.html',
    sourceDigest: 'source', outputDigest: 'output', startedAt: 1, completedAt: 2, error: null,
  };
  const stoppedPreview: DeveloperToolsStatus['preview'] = {
    state: 'stopped', url: null, pid: null, error: null, output: '', generation: 1, canRestart: false,
  };

  it('keeps the compiled output in the titled result card and preserves the download and other paths', async () => {
    const registeredFile = producedFile(compiledBuild.outputFile);
    const refreshedFile = producedFile('export/index.html');
    const otherFile = producedFile('docs/index.html');
    const files = [registeredFile, refreshedFile, otherFile];
    vi.spyOn(developerTools, 'requestDeveloperTools').mockResolvedValue({
      status: { preview: stoppedPreview, build: { ...compiledBuild, outputFile: refreshedFile.name } },
    });

    render(<AssistantMessage
      message={baseMessage({ runId: 'run', producedFiles: files, developmentResults: [{ kind: 'build', build: compiledBuild }] })}
      streaming={false}
      projectId="proj-1"
      conversationId="conv-1"
      projectFiles={files}
      onRequestOpenFile={vi.fn()}
    />);

    const results = screen.getByTestId('development-results');
    await within(results).findByText(refreshedFile.name);
    const resultsRow = within(results).getByTestId(`file-ops-row-${refreshedFile.name}`);
    const heading = within(resultsRow).getByRole('button', { name: refreshedFile.name });
    expect(heading).toHaveClass('file-ops-head');
    expect(within(heading).getByText('Compiled')).toBeVisible();
    expect(within(results).queryByRole('list')).toBeNull();
    expect(resultsRow.querySelector('.file-ops-row-path')).toHaveTextContent(refreshedFile.name);
    expect(within(resultsRow).getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/api/projects/proj-1/raw/export/index.html');
    const editedFiles = screen.getByTestId('file-ops-summary');
    expect(within(editedFiles).queryByText(refreshedFile.name)).toBeNull();
    expect(within(editedFiles).getByText(registeredFile.name)).toBeTruthy();
    expect(within(editedFiles).getByText(otherFile.name)).toBeTruthy();
  });

  it('omits the edited-files card when the only file operation matches the compiled path', async () => {
    vi.spyOn(developerTools, 'requestDeveloperTools').mockResolvedValue({
      status: { preview: stoppedPreview, build: compiledBuild },
    });

    render(<AssistantMessage
      message={baseMessage({
        runId: 'run',
        developmentResults: [{ kind: 'build', build: compiledBuild }],
        events: [{ kind: 'tool_use', id: 'edit', name: 'Edit', input: { file_path: 'C:\\project\\preview-dist\\index.html' } }],
      })}
      streaming={false}
      projectId="proj-1"
      conversationId="conv-1"
      projectResolvedDir="C:\project"
      onRequestOpenFile={vi.fn()}
    />);

    const results = screen.getByTestId('development-results');
    await waitFor(() => expect(within(results).getByRole('button', { name: compiledBuild.outputFile })).toBeEnabled());
    expect(screen.queryByTestId('file-ops-summary')).toBeNull();
    expect(within(results).queryByRole('link', { name: 'Download' })).toBeNull();
  });

  it('excludes a read-only input uploaded immediately before the turn even if the reply mentions it', () => {
    const content = '输入文件 `source.jpg` 用于提取。已生成 [report.md](report.md)。';
    const input = { name: 'source.jpg', path: 'source.jpg', size: 100, mtime: 9_536, kind: 'image', mime: 'image/jpeg' } satisfies ProjectFile;
    const report = { name: 'report.md', path: 'report.md', size: 75, mtime: 10_500, kind: 'text', mime: 'text/markdown' } satisfies ProjectFile;
    render(<AssistantMessage
      message={baseMessage({ content, startedAt: 10_000, endedAt: 11_000, producedFiles: [input, report], events: [{ kind: 'text', text: content }] })}
      inputPaths={[input.path]}
      streaming={false}
      projectId="proj-1"
      projectFiles={[input, report]}
    />);
    const panel = screen.getByTestId('file-ops-summary');
    expect(panel?.textContent).toContain('report.md');
    expect(panel?.textContent).not.toContain('source.jpg');
  });

  it('uses the run start rather than an output-sounding reference when legacy input metadata is missing', () => {
    const content = '成果：[source.jpg](source.jpg)';
    render(<AssistantMessage
      message={baseMessage({ content, startedAt: 10_000, endedAt: 11_000, events: [{ kind: 'text', text: content }] })}
      streaming={false}
      projectId="proj-1"
      projectFiles={[{ name: 'source.jpg', size: 100, mtime: 9_536, kind: 'image', mime: 'image/jpeg' }]}
    />);
    expect(screen.queryByTestId('file-ops-summary')).toBeNull();
  });

  it('shows linked project files from the assistant summary as files this turn', () => {
    const content = '已创建计划文档：[browser-war-deck-outline.md](browser-war-deck-outline.md)。';
    render(
      <CollabProvider value={projectCollabValue()}>
        <AssistantMessage
          message={baseMessage({
            content,
            events: [{ kind: 'text', text: content } as ChatMessage['events'][number]],
            producedFiles: [],
          })}
          streaming={false}
          projectId="proj-1"
          projectFiles={[
            {
              name: 'browser-war-deck-outline.md',
              path: 'browser-war-deck-outline.md',
              size: 4096,
              mtime: 1700000005,
              kind: 'text',
              mime: 'text/markdown',
            } as ProjectFile,
          ]}
        />
      </CollabProvider>,
    );

    const produced = screen.getByTestId('file-ops-summary');
    expect(produced).toBeTruthy();
    expect(produced?.textContent).toContain('browser-war-deck-outline.md');
    const download = produced?.querySelector('a[download]');
    expect(download).toBeTruthy();
    expect(download?.getAttribute('href')).toBe(
      '/api/projects/proj-1/raw/browser-war-deck-outline.md',
    );
    expect(within(produced).queryByText('Write')).toBeNull();
  });

  it('omits older prose references from an operation summary when run timestamps are missing', () => {
    const content = '已创建 index.html，基于更早的 [logo.svg](logo.svg)。';
    render(
      <AssistantMessage
        message={baseMessage({
          content,
          startedAt: undefined,
          endedAt: undefined,
          events: [
            { kind: 'text', text: content } as ChatMessage['events'][number],
            {
              kind: 'tool_use',
              id: 'tool-1',
              name: 'Write',
              input: { file_path: 'index.html' },
            } as ChatMessage['events'][number],
          ],
          producedFiles: [],
        })}
        streaming={false}
        projectId="proj-1"
        projectFiles={[
          {
            name: 'logo.svg',
            path: 'logo.svg',
            size: 2048,
            mtime: 1700000005,
            kind: 'image',
            mime: 'image/svg+xml',
          } as ProjectFile,
        ]}
      />,
    );

    expect(screen.getAllByTestId('file-ops-summary')).toHaveLength(1);
    expect(screen.getByTestId('file-ops-row-index.html')).toBeTruthy();
    expect(screen.queryByTestId('file-ops-row-logo.svg')).toBeNull();
  });

  it('opens external HTML and resources in the browser only on request, keeping task files distinct', () => {
    const openInProject = vi.fn();
    const openExternal = vi.spyOn(registry, 'openLinkedFileInBrowser').mockResolvedValue(undefined);
    const linkedPath = '/linked/package/index.html';
    const externalResources = ['/linked/package/theme.css', '/delivery/交付 #1.js', '/delivery/图片.jpg'];
    const page = producedFile('index.html');
    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            { kind: 'tool_use', id: 'write', name: 'Edit', input: { file_path: linkedPath } },
            { kind: 'tool_result', toolUseId: 'write', content: '', isError: false },
            { kind: 'linked_files_changed', files: [
              { path: linkedPath, change: 'updated' },
              ...externalResources.map(path => ({ path, change: 'created' as const })),
            ] },
          ],
          producedFiles: [page],
        })}
        streaming={false}
        projectId="proj-1"
        projectMetadata={{ kind: 'prototype', linkedDirs: ['/linked/package'] }}
        projectFiles={[page]}
        onRequestOpenFile={openInProject}
      />,
    );

    fireEvent.click(screen.getByTestId('file-ops-toggle'));
    const rows = screen.getAllByTestId('file-ops-row-index.html');
    expect(rows).toHaveLength(2);
    const externalRow = rows.find((row) => row.querySelector('[aria-label="File in an external folder"]'))!;
    expect(externalRow.querySelector('a[download]')).toBeNull();
    expect(openInProject).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    fireEvent.click(within(externalRow).getByRole('button', { name: 'Open index.html in the browser' }));
    for (const filePath of externalResources) {
      const name = filePath.split('/').at(-1);
      fireEvent.click(screen.getByRole('button', { name: `Open ${name} in the browser` }));
    }
    expect(openExternal.mock.calls).toEqual([linkedPath, ...externalResources].map(path => ['proj-1', path, null]));
    expect(openInProject).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'index.html' }));
    expect(openInProject).toHaveBeenCalledWith('index.html');
  });

  it('lists recorded operations and script outputs together without counting an output twice', () => {
    const page = producedFile('src/index.html');
    const builtPage = producedFile('index.html');
    const stylesheet = { ...producedFile('theme.css'), kind: 'code', mime: 'text/css' } satisfies ProjectFile;
    const config = { ...stylesheet, name: 'config.json', path: 'config.json', mime: 'application/json' };
    render(
      <AssistantMessage
        message={baseMessage({
          events: [{ kind: 'tool_use', id: 'tool-1', name: 'Edit', input: { file_path: '/project/src/index.html' } }],
          preTurnFileNames: [page.name, config.name],
          producedFiles: [config, page, stylesheet, builtPage],
        })}
        streaming={false}
        projectId="proj-1"
        projectFiles={[config, page, stylesheet, builtPage]}
      />,
    );

    const panel = screen.getByTestId('file-ops-summary');
    expect(screen.getAllByTestId('file-ops-row-src/index.html')).toHaveLength(1);
    expect(panel.querySelectorAll('a[download]')).toHaveLength(3);
    expect(within(panel).getAllByRole('listitem').map((row) => row.querySelector('code')?.textContent)).toEqual([
      'index.html', 'src/index.html', 'theme.css',
    ]);
    expect(within(panel).queryByText('Edit 1')).toBeNull();
    expect(within(screen.getByTestId('file-ops-row-index.html')).queryByText('Edit')).toBeNull();
    expect(within(screen.getByTestId('file-ops-row-src/index.html')).getByText('Edit')).toBeTruthy();
    expect(panel.querySelectorAll('.file-ops-badge svg')[0]?.innerHTML)
      .toBe(panel.querySelectorAll('.file-ops-badge svg')[1]?.innerHTML);
    fireEvent.click(screen.getByTestId('file-ops-toggle'));
    expect(within(panel).getAllByRole('listitem').at(-1)).toHaveTextContent('config.json');
  });

  it('lists only the authoritative artifact when an earlier edit targeted a wrong project path', () => {
    const fileName = 'opendesign-b2b-sales-deck.html';
    const failedPath = `/workspace/projects/wrong-project/${fileName}`;
    const deliveredPath = `/workspace/projects/project-1/${fileName}`;
    const file = producedFile(fileName);

    render(
      <AssistantMessage
        message={baseMessage({
          events: [
            {
              kind: 'tool_use',
              id: 'failed-edit',
              name: 'Edit',
              input: { file_path: failedPath },
            } as ChatMessage['events'][number],
            {
              kind: 'tool_result',
              toolUseId: 'failed-edit',
              content: `File ${failedPath} not found`,
              isError: true,
            } as ChatMessage['events'][number],
            {
              kind: 'tool_use',
              id: 'successful-edit',
              name: 'Edit',
              input: { file_path: deliveredPath },
            } as ChatMessage['events'][number],
            {
              kind: 'tool_result',
              toolUseId: 'successful-edit',
              content: 'Updated successfully.',
              isError: false,
            } as ChatMessage['events'][number],
          ],
          producedFiles: [file],
        })}
        streaming={false}
        projectId="project-1"
        projectFiles={[file]}
      />,
    );

    expect(screen.getAllByTestId(`file-ops-row-${fileName}`)).toHaveLength(1);
    expect(screen.queryByTestId('file-ops-toggle')).toBeNull();
  });

  it('shows project files mentioned as plain filenames in the assistant summary', () => {
    const content = '文件列表：\n- browser-war-deck-outline.md';
    render(
      <AssistantMessage
        message={baseMessage({
          content,
          events: [{ kind: 'text', text: content } as ChatMessage['events'][number]],
          producedFiles: [],
        })}
        streaming={false}
        projectId="proj-1"
        projectFiles={[
          {
            name: 'browser-war-deck-outline.md',
            path: 'browser-war-deck-outline.md',
            size: 4096,
            mtime: 1700000004,
            kind: 'text',
            mime: 'text/markdown',
          } as ProjectFile,
        ]}
      />,
    );

    const produced = screen.getByTestId('file-ops-summary');
    expect(produced).toBeTruthy();
    expect(produced?.textContent).toContain('browser-war-deck-outline.md');
  });

  it('does not recover old reference files as produced files', () => {
    const content = '参考 `README.md` 的内容。';
    render(
      <AssistantMessage
        message={baseMessage({
          content,
          events: [{ kind: 'text', text: content } as ChatMessage['events'][number]],
          producedFiles: [],
        })}
        streaming={false}
        projectId="proj-1"
        projectFiles={[
          {
            name: 'README.md',
            path: 'README.md',
            size: 2048,
            mtime: 1699990000,
            kind: 'text',
            mime: 'text/markdown',
          } as ProjectFile,
        ]}
      />,
    );

    expect(screen.queryByTestId('file-ops-summary')).toBeNull();
  });

  it('shows files modified during a sparse completed assistant turn', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          content: '',
          events: [
            { kind: 'status', label: 'starting', detail: 'Claude' } as ChatMessage['events'][number],
            { kind: 'status', label: 'initializing', detail: 'claude-opus' } as ChatMessage['events'][number],
          ],
          producedFiles: [],
        })}
        streaming={false}
        projectId="proj-1"
        projectFiles={[
          {
            name: 'iphone-device-reveal.mp4',
            path: 'iphone-device-reveal.mp4',
            size: 2328155,
            mtime: 1700000004,
            kind: 'video',
            mime: 'video/mp4',
          } as ProjectFile,
        ]}
      />,
    );

    expect(screen.getByText('iphone-device-reveal.mp4')).toBeTruthy();
  });


  it('does not infer user sketches as turn output files', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          content: '',
          events: [
            { kind: 'status', label: 'starting', detail: 'Claude' } as ChatMessage['events'][number],
            { kind: 'status', label: 'initializing', detail: 'claude-opus' } as ChatMessage['events'][number],
          ],
          producedFiles: [],
        })}
        streaming={false}
        projectId="proj-1"
        projectFiles={[
          {
            name: 'board.sketch.json',
            path: 'board.sketch.json',
            size: 2048,
            mtime: 1700000004,
            kind: 'sketch',
            mime: 'application/json',
          } as ProjectFile,
        ]}
      />,
    );

    expect(screen.queryByText('board.sketch.json')).toBeNull();
  });

  it('still infers generated svg files classified as sketches', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          content: '',
          events: [
            { kind: 'status', label: 'starting', detail: 'Claude' } as ChatMessage['events'][number],
            { kind: 'status', label: 'initializing', detail: 'claude-opus' } as ChatMessage['events'][number],
          ],
          producedFiles: [],
        })}
        streaming={false}
        projectId="proj-1"
        projectFiles={[
          {
            name: 'diagram.svg',
            path: 'diagram.svg',
            size: 2048,
            mtime: 1700000004,
            kind: 'sketch',
            mime: 'image/svg+xml',
          } as ProjectFile,
          {
            name: 'board.sketch.json',
            path: 'board.sketch.json',
            size: 2048,
            mtime: 1700000004,
            kind: 'sketch',
            mime: 'application/json',
          } as ProjectFile,
        ]}
      />,
    );

    expect(screen.getByText('diagram.svg')).toBeTruthy();
    expect(screen.queryByText('board.sketch.json')).toBeNull();
  });

  it('keeps explicitly recorded sketch outputs visible', () => {
    render(
      <AssistantMessage
        message={baseMessage({
          producedFiles: [
            {
              name: 'agent-sketch.sketch.json',
              path: 'agent-sketch.sketch.json',
              size: 2048,
              mtime: 1700000004,
              kind: 'sketch',
              mime: 'application/json',
            } as ProjectFile,
          ],
        })}
        streaming={false}
        projectId="proj-1"
      />,
    );

    expect(screen.getByText('agent-sketch.sketch.json')).toBeTruthy();
  });
});
