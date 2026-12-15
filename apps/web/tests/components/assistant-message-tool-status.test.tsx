// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantMessage } from '../../src/components/AssistantMessage';
import { createTaskActivityExpansion, TaskActivityExpansionContext } from '../../src/components/TaskActivityExpansion';
import type { AgentEvent, ChatMessage } from '../../src/types';

function messageWithEvents(events: AgentEvent[]): ChatMessage {
  return {
    id: 'assistant-1',
    role: 'assistant',
    content: '',
    events,
    startedAt: 1_000,
    endedAt: 3_000,
    runStatus: 'succeeded',
  };
}

function openActionGroup(scope = document.body) {
  fireEvent.click(within(scope).getByTestId('task-activity-actions-toggle'));
}

describe('AssistantMessage tool status', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('shows Done for a completed run tool use that has no tool result', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          {
            kind: 'tool_use',
            id: 'tool-1',
            name: 'Bash',
            input: { command: 'pnpm guard', description: 'Run guard' },
          },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.textContent).toContain('Done');
    expect(activity.getAttribute('data-run-state')).toBe('completed');
    expect(activity.querySelector('.task-activity-complete-icon')).toBeNull();
    fireEvent.click(activity);
    openActionGroup();
    expect(container.querySelector('[data-tool-category="run"]')).not.toBeNull();
    expect(container.querySelector('.op-status-error')).toBeNull();
    expect(container.querySelector('.op-status-done')).toBeNull();
  });

  it('keeps legacy completed messages without runStatus as Done', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            {
              kind: 'tool_use',
              id: 'tool-1',
              name: 'Bash',
              input: { command: 'pnpm guard', description: 'Execute guard' },
            },
          ]),
          runStatus: undefined,
        }}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(screen.getByTestId('task-activity-toggle').textContent).toContain('Done');
    fireEvent.click(screen.getByTestId('task-activity-toggle'));
    openActionGroup();
    expect(container.querySelector('[data-tool-category="run"]')).not.toBeNull();
    expect(container.querySelector('.op-status-error')).toBeNull();
  });

  it('shows an incomplete outcome for a denied OpenCode write even after a clean exit', () => {
    const message = messageWithEvents([
      { kind: 'tool_use', id: 'fix-script', name: 'write', input: { filePath: 'fix.js' } },
      {
        kind: 'tool_result',
        toolUseId: 'fix-script',
        content: 'The user rejected permission to use this specific tool call.',
        isError: true,
      },
      { kind: 'text', text: 'I will write the repair script to a file.' },
    ]);
    render(<AssistantMessage message={message} streaming={false} projectId="project-1" />);

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.getAttribute('data-run-state')).toBe('incomplete');
    expect(activity.textContent).toContain('File change failed');
  });

  it('keeps legacy messages with a failed tool result marked as Run failed', () => {
    render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            {
              kind: 'tool_use',
              id: 'tool-1',
              name: 'Read',
              input: { file_path: '/repo/missing.ts' },
            },
            {
              kind: 'tool_result',
              toolUseId: 'tool-1',
              content: 'File not found',
              isError: true,
            },
          ]),
          runStatus: undefined,
        }}
        streaming={false}
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.textContent).toContain('Run failed');
    expect(activity.getAttribute('data-run-state')).toBe('error');
  });

  it('keeps a succeeded run Done after a tool error is recovered by a retry', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          {
            kind: 'tool_use',
            id: 'failed-read',
            name: 'Read',
            input: { file_path: '/repo/missing.ts' },
          },
          {
            kind: 'tool_result',
            toolUseId: 'failed-read',
            content: 'File not found',
            isError: true,
          },
          {
            kind: 'tool_use',
            id: 'successful-read',
            name: 'Read',
            input: { file_path: '/repo/source.ts' },
          },
          {
            kind: 'tool_result',
            toolUseId: 'successful-read',
            content: 'source',
            isError: false,
          },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.textContent).toContain('Done');
    expect(activity.getAttribute('data-run-state')).toBe('completed');

    fireEvent.click(activity);
    expect(activity.getAttribute('aria-expanded')).toBe('true');
    openActionGroup();
    const failedRead = container.querySelector(
      '[data-tool-category="read"][data-tool-state="error"]',
    );
    expect(failedRead).not.toBeNull();
    expect(failedRead?.getAttribute('title')).toBe('File not found');
    expect(failedRead?.closest('.op-card')?.textContent).toContain('missing.ts');
  });

  it('shows Done in a grouped completed run when tool results are missing', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          {
            kind: 'tool_use',
            id: 'tool-1',
            name: 'Bash',
            input: { command: 'pnpm guard', description: 'Execute guard' },
          },
          {
            kind: 'tool_use',
            id: 'tool-2',
            name: 'Bash',
            input: { command: 'pnpm typecheck', description: 'Execute typecheck' },
          },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(container.querySelector('.action-card-toggle.running')).toBeNull();
    expect(screen.getByTestId('task-activity-toggle').textContent).toContain('Done');
    fireEvent.click(screen.getByTestId('task-activity-toggle'));
    openActionGroup();
    expect(container.querySelectorAll('[data-tool-category="run"]')).toHaveLength(2);
  });

  it('does not group duplicate tool_use records with the same id', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          {
            kind: 'tool_use',
            id: 'tool-1',
            name: 'Write',
            input: { file_path: '/repo/index.html', content: '<main />' },
          },
          {
            kind: 'tool_use',
            id: 'tool-1',
            name: 'Write',
            input: { file_path: '/repo/index.html', content: '<main />' },
          },
          {
            kind: 'tool_result',
            toolUseId: 'tool-1',
            content: 'ok',
            isError: false,
          },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity).toBeTruthy();
    expect(activity.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(activity);
    expect(activity.getAttribute('aria-expanded')).toBe('true');
    openActionGroup();
    expect(container.querySelectorAll('.op-card.op-file')).toHaveLength(1);
    expect(screen.getByTestId('file-ops-row-index.html')).toBeTruthy();
    expect(container.querySelector('[data-testid="file-ops-toggle"]')).toBeNull();
    expect(container.textContent).not.toContain('×2');
  });

  it('keeps read-only files in execution history instead of labeling them as output', () => {
    render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          { kind: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/repo/source.ts' } },
          { kind: 'tool_result', toolUseId: 'tool-1', content: 'source', isError: false },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(screen.getByTestId('task-activity-toggle')).toBeTruthy();
    expect(screen.queryByTestId('file-ops-summary')).toBeNull();
  });

  it('collapses mixed tool families into one execution record', () => {
    const source = 'C:\\repo\\source.ts';
    const command = 'pwsh -NoProfile -Command "Get-Content -LiteralPath \'input.ts\'; pnpm --filter @open-design/web typecheck"';
    const output = 'Typecheck output\n' + 'x'.repeat(4_001) + '\nTypecheck passed';
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          { kind: 'tool_use', id: 'tool-1', name: 'read_file', input: { filePath: source, command: 'Set-Content other.ts' } },
          { kind: 'tool_result', toolUseId: 'tool-1', content: 'source', isError: false },
          { kind: 'tool_use', id: 'tool-2', name: 'Write', input: { file_path: '/repo/result.ts', content: 'export {}' } },
          { kind: 'tool_result', toolUseId: 'tool-2', content: 'ok', isError: false },
          { kind: 'tool_use', id: 'tool-3', name: 'exec_command', input: { command } },
          { kind: 'tool_result', toolUseId: 'tool-3', content: output, isError: false },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity).toBeTruthy();
    expect(activity.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(activity);
    expect(activity.getAttribute('aria-expanded')).toBe('true');
    const summary = screen.getByTestId('task-activity-actions-toggle');
    expect(summary.getAttribute('aria-expanded')).toBe('false');
    expect(summary.textContent).toBe('Read file, Write file, and Check types · 3 actions');
    expect(container.querySelector('.op-card')).toBeNull();
    fireEvent.click(summary);
    expect(container.querySelectorAll('.op-card')).toHaveLength(3);
    expect(container.querySelector('[data-tool-category="read"]')).not.toBeNull();
    expect(container.querySelector('[data-tool-category="write"]')).not.toBeNull();
    expect(container.querySelector('[data-tool-category="run"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Read file source.ts' }));
    expect(container.querySelector('.op-path')?.textContent).toBe(source);
    fireEvent.click(screen.getByRole('button', { name: 'Run PowerShell script Read file input.ts and Check types @open-design/web' }));
    expect(container.querySelector('.op-command')?.textContent).toBe(command);
    expect(container.querySelector('.op-bash .op-output')?.textContent).toBe(output);
  });

  it('does not show Done when a failed run is missing a tool result', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            {
              kind: 'tool_use',
              id: 'tool-1',
              name: 'Bash',
              input: { command: 'pnpm guard', description: 'Execute guard' },
            },
          ]),
          runStatus: 'failed',
        }}
        streaming={false}
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.textContent).toContain('Run failed');
    expect(activity.getAttribute('data-run-state')).toBe('error');
    expect(activity.querySelector('.task-activity-status')).toBeNull();
    fireEvent.click(activity);
    openActionGroup();
    expect(container.querySelector('[data-tool-category="run"][data-tool-state="error"]')).not.toBeNull();
    expect(container.querySelector('.op-status-done')).toBeNull();
  });

  it('shows Canceled when a canceled run is missing a tool result', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            {
              kind: 'tool_use',
              id: 'tool-1',
              name: 'Bash',
              input: { command: 'pnpm guard', description: 'Execute guard' },
            },
          ]),
          runStatus: 'canceled',
        }}
        streaming={false}
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.textContent).toContain('Canceled');
    expect(activity.getAttribute('data-run-state')).toBe('canceled');
    fireEvent.click(activity);
    openActionGroup();
    expect(container.querySelector('[data-tool-category="run"][data-tool-state="error"]')).not.toBeNull();
    expect(container.querySelector('.op-status-done')).toBeNull();
  });

  it('omits the status row when a canceled run has no reasoning or execution record', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([{ kind: 'text', text: 'Partial response.' }]),
          content: 'Partial response.',
          runStatus: 'canceled',
        }}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(container.querySelector('.assistant-flow')?.firstElementChild?.className).toBe('prose-block');
    expect(screen.queryByText('Canceled')).toBeNull();
    expect(container.querySelector('.assistant-footer')?.textContent).not.toContain('Canceled');
  });

  it.each(['no_result', 'delivery_failed'] as const)(
    'keeps a succeeded run with %s delivery failure marked as Run failed',
    (resultDeliveryState) => {
      render(
        <AssistantMessage
          projectKind="prototype"
          conversationId="conv-1"
          message={{
            ...messageWithEvents([
              {
                kind: 'tool_use',
                id: 'tool-1',
                name: 'Write',
                input: { file_path: '/repo/index.html', content: '<main />' },
              },
              {
                kind: 'tool_result',
                toolUseId: 'tool-1',
                content: 'ok',
                isError: false,
              },
            ]),
            resultDeliveryState,
          }}
          streaming={false}
          projectId="project-1"
        />,
      );

      const activity = screen.getByTestId('task-activity-toggle');
      expect(activity.textContent).toContain('Run failed');
      expect(activity.getAttribute('data-run-state')).toBe('error');
    },
  );

  it('keeps Running for a streaming tool use that has no tool result', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            {
              kind: 'tool_use',
              id: 'tool-1',
              name: 'Bash',
              input: { command: 'pnpm guard', description: 'Run guard' },
            },
          ]),
          endedAt: undefined,
          runStatus: 'running',
        }}
        streaming
        projectId="project-1"
      />,
    );

    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.textContent).toContain('Working');
    expect(screen.getByText('Run command')).toBeTruthy();
    expect(activity.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(activity);
    openActionGroup();
    expect(screen.getByRole('button', { name: 'Run command', expanded: false })).toBeTruthy();
    expect(activity.getAttribute('data-run-state')).toBe('running');
    expect(activity.getAttribute('aria-expanded')).toBe('true');
    expect(activity.querySelector('.task-activity-complete-icon')).toBeNull();
    expect(container.querySelector('[data-tool-category="run"][data-tool-state="running"]')).not.toBeNull();
    expect(container.querySelector('.op-status-done')).toBeNull();
  });

  it('keeps a manually expanded task disclosure open when live code settles', () => {
    const streamingEvents = [
      {
        kind: 'tool_use' as const,
        id: 'tool-1',
        name: 'Write',
        input: { file_path: '/repo/result.ts', content: 'export const value = 1;' },
      },
      { kind: 'text' as const, text: 'Writing the result now.' },
    ];
    const { container, rerender } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents(streamingEvents),
          endedAt: undefined,
          runStatus: 'running',
        }}
        streaming
        liveToolInput={{
          'live-write': {
            name: 'Write',
            text: '{"file_path":"/repo/result.ts","content":"export const value = 1;"}',
          },
        }}
        projectId="project-1"
      />,
    );

    const liveActivity = screen.getByTestId('task-activity-toggle');
    expect(liveActivity.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(liveActivity);
    const step = screen.getByRole('group', { name: 'Writing the result now.' });
    openActionGroup(step);
    fireEvent.click(within(step).getByRole('button', { name: 'Write file result.ts' }));
    expect(container.querySelector('.live-code-box')?.textContent).toContain('export const value = 1;');

    rerender(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            ...streamingEvents,
            { kind: 'tool_result', toolUseId: 'tool-1', content: 'ok', isError: false },
          ]),
          runStatus: 'succeeded',
        }}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(screen.getByTestId('task-activity-toggle').getAttribute('aria-expanded')).toBe('true');
  });

  it('remembers each reply disclosure across task switches and clears it on close', () => {
    const store = createTaskActivityExpansion();
    const message = messageWithEvents([{ kind: 'thinking', text: 'Reviewing the request.' }]);
    const view = (taskId: string | null, replyId = message.id) => (
      <TaskActivityExpansionContext.Provider value={store}>
        {taskId && (
          <AssistantMessage
            key={taskId}
            projectId={taskId}
            conversationId="conv-1"
            message={{ ...message, id: replyId }}
            streaming={false}
          />
        )}
      </TaskActivityExpansionContext.Provider>
    );
    const { rerender } = render(view('task-a'));
    const toggle = () => screen.getByTestId('task-activity-toggle');

    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle());
    rerender(view('task-a', 'assistant-2'));
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');

    rerender(view('task-b'));
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle());
    rerender(view('task-a'));
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle());

    rerender(view('task-b'));
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    rerender(view('task-a'));
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');

    store.clearTask('task-b');
    rerender(view('task-b'));
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the stream cursor on prose after task activity is split out', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            {
              kind: 'tool_use',
              id: 'tool-1',
              name: 'Bash',
              input: { command: 'pnpm guard', description: 'Run guard' },
            },
            { kind: 'text', text: 'The answer is still streaming.' },
          ]),
          endedAt: undefined,
          runStatus: 'running',
        }}
        streaming
        projectId="project-1"
      />,
    );

    const prose = container.querySelector('.prose-block[data-stream-cursor="true"]');
    expect(prose?.textContent).toContain('The answer is still streaming.');
  });

  it('streams a chat reply without tool activity directly in the message body', () => {
    const { container } = render(
      <AssistantMessage
        message={{
          ...messageWithEvents([{ kind: 'text', text: 'The chat reply is streaming.' }]),
          sessionMode: 'chat',
          endedAt: undefined,
          runStatus: 'running',
        }}
        streaming
        projectId="project-1"
      />,
    );

    const prose = container.querySelector('.assistant-flow > .prose-block[data-stream-cursor="true"]');
    expect(prose?.textContent).toBe('The chat reply is streaming.');
  });

  it('keeps the same live header and elapsed time from startup through tool-only activity', () => {
    vi.useFakeTimers();
    vi.setSystemTime(6000);
    const renderMessage = (
      events: AgentEvent[],
      options: { streaming: boolean; runStatus: ChatMessage['runStatus']; endedAt?: number },
    ) => (
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents(events),
          endedAt: options.endedAt,
          runStatus: options.runStatus,
        }}
        streaming={options.streaming}
        projectId="project-1"
      />
    );
    const thinking = { kind: 'thinking', text: 'Reviewing the request.' } satisfies AgentEvent;
    const read = {
      kind: 'tool_use',
      id: 'tool-1',
      name: 'Read',
      input: { file_path: '/repo/source.ts' },
    } satisfies AgentEvent;

    const { rerender } = render(renderMessage(
      [],
      { streaming: true, runStatus: 'running' },
    ));
    const header = screen.getByTestId<HTMLButtonElement>('task-activity-toggle');
    const elapsed = header.querySelector('.task-activity-elapsed');
    expect(header.textContent).toContain('Working');
    expect(header.disabled).toBe(true);
    expect(elapsed?.textContent).toBe('5.0s');

    rerender(renderMessage(
      [thinking, read],
      { streaming: true, runStatus: 'running' },
    ));
    expect(screen.getByTestId('task-activity-toggle')).toBe(header);
    expect(header.disabled).toBe(false);
    expect(header.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(header);
    openActionGroup();
    expect(screen.getByText('source.ts')).toBeTruthy();
    fireEvent.click(header);
    act(() => vi.advanceTimersByTime(600));
    expect(elapsed?.textContent).toBe('5.6s');

    rerender(renderMessage(
      [thinking, read, { kind: 'text', text: 'Here is the conclusion.' }],
      { streaming: true, runStatus: 'running' },
    ));
    expect(screen.getByTestId('task-activity-toggle')).toBe(header);
    expect(header.getAttribute('aria-expanded')).toBe('false');
    expect(header.textContent).toContain('Working');

    rerender(renderMessage(
      [
        thinking,
        read,
        { kind: 'tool_result', toolUseId: 'tool-1', content: 'source', isError: false },
        { kind: 'text', text: 'Here is the conclusion.' },
      ],
      { streaming: false, runStatus: 'succeeded', endedAt: 3_000 },
    ));
    const completedActivity = screen.getByTestId('task-activity-toggle');
    expect(completedActivity.getAttribute('aria-expanded')).toBe('false');
    expect(completedActivity.textContent).toContain('Done');
    expect(completedActivity.querySelector('.task-activity-complete-icon')).toBeNull();
  });

  it('keeps streamed thinking expandable inside the running activity timeline (recvqgLmAkUM6G)', () => {
    render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            { kind: 'thinking', text: 'Reviewing the request.' },
          ]),
          endedAt: undefined,
          runStatus: 'running',
        }}
        streaming
        projectId="project-1"
      />,
    );

    const timeline = screen.getByTestId('task-activity-toggle');
    expect(timeline.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(timeline);
    const activity = document.getElementById(timeline.getAttribute('aria-controls')!)!;
    const toggle = activity.querySelector<HTMLButtonElement>('.thinking-toggle');
    expect(toggle).not.toBeNull();
    expect(activity.querySelector('.accordion-collapsible')?.classList.contains('open')).toBe(false);

    fireEvent.click(toggle!);
    const body = activity.querySelector('.accordion-collapsible');
    expect(body?.classList.contains('open')).toBe(true);
    expect(body?.textContent).toContain('Reviewing the request.');
  });

  it('keeps measured thinking durations after regrouping and reopening the execution timeline', () => {
    vi.useFakeTimers();
    const thinking = { kind: 'thinking', text: 'Reviewing the request.' } satisfies AgentEvent;
    const read = { kind: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/repo/source.ts' } } satisfies AgentEvent;
    const view = (events: AgentEvent[], streaming: boolean) => (
      <AssistantMessage message={messageWithEvents(events)} streaming={streaming} projectId="project-1" />
    );
    const { rerender } = render(view([thinking], true));
    const timeline = screen.getByTestId('task-activity-toggle');
    const panel = document.getElementById(timeline.getAttribute('aria-controls')!)!;
    fireEvent.click(timeline);
    act(() => vi.advanceTimersByTime(2_000));
    rerender(view([thinking, read], false));

    openActionGroup(panel);
    expect(within(panel).getByRole('button', { name: 'Thought for 2s' })).toBeTruthy();
    fireEvent.click(within(panel).getByTestId('task-activity-actions-toggle'));
    act(() => vi.advanceTimersByTime(300));
    expect(within(panel).queryByRole('button', { name: 'Thought for 2s' })).toBeNull();
    openActionGroup(panel);
    expect(within(panel).getByRole('button', { name: 'Thought for 2s' })).toBeTruthy();

    fireEvent.click(timeline);
    act(() => vi.advanceTimersByTime(300));
    fireEvent.click(timeline);
    openActionGroup(panel);
    expect(within(panel).getByRole('button', { name: 'Thought for 2s' })).toBeTruthy();
  });

  it('keeps the run state above the answer and groups thinking into the timeline', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          { kind: 'thinking', text: 'Reviewing the request.' },
          { kind: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/repo/source.ts' } },
          { kind: 'tool_result', toolUseId: 'tool-1', content: 'source', isError: false },
          { kind: 'text', text: 'Here is the finished answer.' },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    const flow = container.querySelector('.assistant-flow');
    const activity = screen.getByTestId('task-activity-toggle');
    expect(flow?.firstElementChild?.classList.contains('task-activity')).toBe(true);
    expect(activity.textContent).toContain('Done');
    expect(flow?.textContent).toContain('Here is the finished answer.');

    fireEvent.click(activity);
    openActionGroup();
    const activityCard = activity.closest('.task-activity');
    expect(activityCard?.querySelector('.thinking-block')).not.toBeNull();
    expect(activityCard?.querySelector('[data-tool-category="read"]')).not.toBeNull();
    expect(screen.queryByTestId('task-activity-terminal')).toBeNull();
  });

  it('groups interleaved thinking and tools under each narration in chronological order', () => {
    const { container } = render(
      <AssistantMessage
        message={messageWithEvents([
          { kind: 'text', text: 'I’ll read the current colors first.' },
          { kind: 'thinking', text: 'Find the original colors.' },
          { kind: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/repo/index.html' } },
          { kind: 'tool_result', toolUseId: 'read-1', content: 'Current colors', isError: false },
          { kind: 'thinking', text: 'Check the theme overrides.' },
          { kind: 'tool_use', id: 'read-2', name: 'Read', input: { file_path: '/repo/theme.css' } },
          { kind: 'text', text: 'I’ll verify the updated theme.' },
          { kind: 'tool_use', id: 'run-1', name: 'Bash', input: { command: 'pnpm test', description: 'Verify theme' } },
          { kind: 'text', text: '暗色模式已适配，切换测试通过。' },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    const toggle = screen.getByTestId('task-activity-toggle');
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    const finalReply = container.querySelector('.assistant-flow > .prose-block');
    expect(finalReply?.textContent).toBe('暗色模式已适配，切换测试通过。');
    expect(container.querySelectorAll('.assistant-flow > .prose-block')).toHaveLength(1);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hasAttribute('inert')).toBe(true);
    expect(panel.querySelector('.action-card-body')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hasAttribute('inert')).toBe(false);
    const body = panel.querySelector<HTMLElement>('.action-card-body')!;
    const steps = within(body).getAllByRole('group');
    expect(steps).toHaveLength(2);
    expect(within(steps[0]!).getByText('I’ll read the current colors first.')).toBeTruthy();
    expect(steps[0]!.querySelector('.op-card')).toBeNull();
    expect(steps[0]!.querySelector('.thinking-toggle')).toBeNull();
    expect(within(steps[0]!).getByTestId('task-activity-actions-toggle').textContent)
      .toBe('Read file · 2 actions · Thinking ×2');
    openActionGroup(steps[0]);
    const details = steps[0]!.querySelectorAll('.thinking-toggle, [data-tool-category="read"]');
    expect(details).toHaveLength(4);
    fireEvent.click(details[0]!);
    expect(within(steps[0]!).getByText('Find the original colors.')).toBeTruthy();
    expect(details[1]?.closest('.op-card')).toHaveTextContent('index.html');
    fireEvent.click(details[2]!);
    expect(within(steps[0]!).getByText('Check the theme overrides.')).toBeTruthy();
    expect(details[3]?.closest('.op-card')).toHaveTextContent('theme.css');
    expect(within(steps[1]!).getByText('I’ll verify the updated theme.')).toBeTruthy();
    openActionGroup(steps[1]);
    expect(steps[1]!.querySelectorAll('[data-tool-category="run"]')).toHaveLength(1);
    expect(within(body).queryByText('暗色模式已适配，切换测试通过。')).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(panel.hasAttribute('inert')).toBe(true);
    expect(body.isConnected).toBe(true);
    fireEvent(panel, Object.assign(new Event('transitionend', { bubbles: true }), { propertyName: 'grid-template-rows' }));
    expect(body.isConnected).toBe(false);
    fireEvent.click(toggle);
    expect(within(panel).getAllByRole('group')).toHaveLength(2);
    expect(finalReply?.textContent).toBe('暗色模式已适配，切换测试通过。');
  });

  it('keeps folded narration visible as the latest operation changes and restores the timeline on expand', () => {
    const first = { kind: 'text', text: 'Checking the stylesheet.' } satisfies AgentEvent;
    const read = { kind: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/repo/theme.css' } } satisfies AgentEvent;
    const thinking = { kind: 'thinking', text: 'Choose the verification command.' } satisfies AgentEvent;
    const check = { kind: 'tool_use', id: 'check', name: 'Bash', input: { command: 'pnpm test:theme' } } satisfies AgentEvent;
    const second = { kind: 'text', text: 'Checking the header.' } satisfies AgentEvent;
    const readHeader = { kind: 'tool_use', id: 'header', name: 'Read', input: { file_path: '/repo/header.html' } } satisfies AgentEvent;
    const answer = { kind: 'text', text: 'Theme verification passed.' } satisfies AgentEvent;
    const view = (events: AgentEvent[], streaming = true) => (
      <AssistantMessage
        message={{
          ...messageWithEvents(events),
          endedAt: streaming ? undefined : 3_000,
          runStatus: streaming ? 'running' : 'succeeded',
        }}
        streaming={streaming}
        projectId="project-1"
      />
    );

    const { container, rerender } = render(view([first]));
    const toggle = screen.getByTestId('task-activity-toggle');
    const timeline = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.assistant-flow > .prose-block')).toBeNull();
    expect(within(timeline).queryByText(first.text)).toBeNull();
    const preview = screen.getByTestId('task-activity-preview');
    const narration = within(preview).getByText(first.text);
    expect(narration.closest('.prose-block')?.querySelector('svg')).toBeNull();
    rerender(view([first, read]));
    expect(within(preview).getByText(first.text)).toBe(narration);
    const summary = within(preview).getByTestId('task-activity-actions-toggle');
    expect(summary.textContent).toBe('Read file');
    expect(summary.getAttribute('aria-expanded')).toBe('false');

    rerender(view([first, read, thinking, check]));
    expect(within(preview).getByText(first.text)).toBe(narration);
    expect(within(preview).getByTestId('task-activity-actions-toggle')).toBe(summary);
    expect(summary.textContent).toBe('Read file and Run tests · 2 actions · Thinking ×1');
    expect(preview.querySelector('.op-card')).toBeNull();
    fireEvent.click(summary);
    expect(preview.querySelector('[data-tool-category="read"]')).not.toBeNull();
    expect(preview.querySelector('[data-tool-category="run"]')).not.toBeNull();

    rerender(view([first, read, thinking, check, second]));
    expect(within(preview).queryByText(first.text)).toBeNull();
    expect(within(preview).getByText(second.text)).toBeTruthy();
    expect(preview.querySelector('[data-tool-category]')).toBeNull();

    rerender(view([first, read, thinking, check, second, readHeader]));
    expect(within(preview).getByTestId('task-activity-actions-toggle').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.queryByTestId('task-activity-preview')).toBeNull();
    const groups = within(timeline).getAllByTestId('task-activity-actions-toggle');
    expect(groups).toHaveLength(2);
    for (const group of groups) fireEvent.click(group);
    expect(timeline.querySelectorAll('[data-tool-category]')).toHaveLength(3);
    expect(within(timeline).getByText(first.text)).toBeTruthy();
    expect(within(timeline).getByText(second.text)).toBeTruthy();

    rerender(view([first, read, thinking, check, second, readHeader, answer]));
    expect(container.querySelector('.assistant-flow > .prose-block')).toBeNull();
    expect(within(timeline).getByText(answer.text)).toBeTruthy();
    fireEvent.click(toggle);
    rerender(view([first, read, thinking, check, second, readHeader, answer], false));
    expect(screen.queryByTestId('task-activity-preview')).toBeNull();
    expect(container.querySelector('.assistant-flow > .prose-block')?.textContent).toBe(answer.text);
  });

  it('keeps the running state and latest activity visible during long waits without a silence notice', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    const read = { kind: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/repo/theme.css' } } satisfies AgentEvent;
    const result = { kind: 'tool_result', toolUseId: 'read', content: 'Theme file read', isError: false } satisfies AgentEvent;
    const check = { kind: 'tool_use', id: 'check', name: 'Bash', input: { command: 'pnpm test:theme' } } satisfies AgentEvent;
    const narration = { kind: 'text', text: 'The theme is ready for verification.' } satisfies AgentEvent;
    const view = (events: AgentEvent[], streaming = true) => (
      <AssistantMessage
        projectId="project-1"
        streaming={streaming}
        message={{ ...messageWithEvents(events), startedAt, endedAt: streaming ? undefined : Date.now(), runStatus: streaming ? 'running' : 'succeeded' }}
      />
    );
    const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const { container, rerender } = render(view([]));
    const toggle = screen.getByTestId('task-activity-toggle');
    await advance(120_000);
    expect(toggle).toBeDisabled();
    expect(screen.queryByTestId('task-activity-preview')).toBeNull();

    rerender(view([read]));
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    fireEvent.click(toggle);
    await advance(120_000);
    expect(within(panel).queryByRole('status')).toBeNull();
    expect(screen.queryByTestId('task-activity-preview')).toBeNull();

    fireEvent.click(toggle);
    const preview = screen.getByTestId('task-activity-preview');
    expect(within(preview).queryByRole('status')).toBeNull();
    await advance(120_000);
    expect(within(preview).getByTestId('task-activity-actions-toggle')).toBeTruthy();
    expect(within(preview).queryByRole('status')).toBeNull();
    rerender(view([read, result, check]));
    expect(within(preview).getByTestId('task-activity-actions-toggle').textContent).toContain('Run tests');
    expect(within(preview).queryByRole('status')).toBeNull();

    rerender(view([read, result, check, narration]));
    expect(within(preview).getByText(narration.text)).toBeTruthy();
    expect(within(preview).queryByRole('status')).toBeNull();
    await advance(120_000);
    expect(within(preview).getByText(narration.text)).toBeTruthy();
    expect(within(preview).queryByRole('status')).toBeNull();
    rerender(view([read, result, check, narration], false));
    expect(screen.queryByTestId('task-activity-preview')).toBeNull();
    expect(container.querySelector('.assistant-flow > .prose-block')?.textContent).toBe(narration.text);
  });

  it('shows a tool-loop warning immediately in either disclosure state and reserves stopped for a failed run', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    const read = { kind: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/repo/theme.css' } } satisfies AgentEvent;
    const warning = {
      kind: 'status', label: 'warning',
      toolLoop: { action: 'warn', reason: 'consecutive-errors', toolName: 'Read', count: 8 },
    } satisfies AgentEvent;
    const halted = { ...warning, toolLoop: { ...warning.toolLoop, action: 'halt' as const, count: 10 } };
    const view = (events: AgentEvent[], streaming = true) => (
      <AssistantMessage
        projectId="project-1"
        streaming={streaming}
        message={{ ...messageWithEvents(events), startedAt, endedAt: streaming ? undefined : Date.now(), runStatus: streaming ? 'running' : 'failed' }}
      />
    );
    const { rerender } = render(view([read]));
    const toggle = screen.getByTestId('task-activity-toggle');
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
    rerender(view([read, warning, warning]));
    const notice = 'Detected 8 consecutive tool failures · Latest action: Read file';
    expect(within(screen.getByTestId('task-activity-preview')).getByText(notice)).toBeTruthy();
    fireEvent.click(toggle);
    expect(within(panel).getAllByText(notice)).toHaveLength(1);
    fireEvent.click(toggle);

    rerender(view([read, warning, halted]));
    const preview = screen.getByTestId('task-activity-preview');
    expect(within(preview).getByText('Detected 10 consecutive tool failures · Latest action: Read file')).toBeTruthy();
    expect(within(preview).queryByText('Stopped after repeated tool failures')).toBeNull();
    rerender(view([read, warning, halted], false));
    expect(screen.queryByTestId('task-activity-preview')).toBeNull();
    fireEvent.click(toggle);
    expect(within(panel).getByText('Stopped after repeated tool failures')).toBeTruthy();
  });

  it('keeps warning status pills collapsed to an icon and resets expansion on remount', () => {
    const detail = 'The model echoed a system reminder';
    const view = () => (
      <AssistantMessage
        message={messageWithEvents([
          { kind: 'status', label: 'warning', detail },
        ])}
        streaming={false}
        projectId="project-1"
      />
    );

    const first = render(view());
    const firstPill = first.container.querySelector('[data-status="warning"]') as HTMLElement;
    const firstToggle = within(firstPill).getByRole('button', {
      name: `warning: ${detail}`,
    });
    expect(firstToggle.getAttribute('aria-expanded')).toBe('false');
    expect(firstToggle.querySelector('svg.od-icon')).not.toBeNull();
    expect(firstPill.querySelector('.status-label')).toBeNull();
    expect(within(firstPill).queryByText(detail)).toBeNull();

    fireEvent.click(firstToggle);
    expect(firstToggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(firstPill).getByText('warning')).toBeTruthy();
    expect(within(firstPill).getByText(detail)).toBeTruthy();

    first.unmount();
    const second = render(view());
    const secondPill = second.container.querySelector('[data-status="warning"]') as HTMLElement;
    const secondToggle = within(secondPill).getByRole('button', {
      name: `warning: ${detail}`,
    });
    expect(secondToggle.getAttribute('aria-expanded')).toBe('false');
    expect(secondToggle.querySelector('svg.od-icon')).not.toBeNull();
    expect(secondPill.querySelector('.status-label')).toBeNull();
  });

  it('keeps distinct, collapsed compaction nodes in their original timeline positions', () => {
    const before: AgentEvent = { kind: 'text', text: 'Starting verification.' };
    const tool: AgentEvent = { kind: 'tool_use', id: 'read', name: 'Read', input: { file_path: '/repo/theme.css' } };
    const started: AgentEvent = { kind: 'context_compaction', id: 'first', phase: 'started' };
    const completed: AgentEvent = { kind: 'context_compaction', id: 'first', phase: 'completed', summary: '## Objective\nPreserve the theme.' };
    const second: AgentEvent = { kind: 'context_compaction', id: 'second', phase: 'completed', summary: '## Next Move\nVerify the delivery.' };
    const after: AgentEvent = { kind: 'text', text: 'Verification passed.' };
    const view = (events: AgentEvent[], streaming: boolean) => (
      <AssistantMessage message={messageWithEvents(events)} streaming={streaming} projectId="project-1" />
    );
    const { rerender, unmount } = render(view([before, tool, started], true));
    fireEvent.click(screen.getByTestId('task-activity-toggle'));
    expect(screen.getByText('Compacting context…')).toBeTruthy();
    rerender(view([before, tool, started, completed], true));
    const current = screen.getByRole('button', { name: 'Context compacted' });
    expect(current.getAttribute('aria-expanded')).toBe('false');

    const history = [before, tool, started, completed, after, second];
    unmount();
    const { container } = render(view(history, false));
    const finalReply = container.querySelector('.assistant-flow > .prose-block');
    expect(finalReply?.textContent).toBe('Verification passed.');
    fireEvent.click(screen.getByTestId('task-activity-toggle'));
    const [firstNode, secondNode] = screen.getAllByRole('button', { name: /Context compacted/ });
    expect(firstNode!.textContent).toContain('Resumed execution');
    expect(secondNode!.textContent).not.toContain('Resumed execution');
    expect(screen.queryByText('Preserve the theme.')).toBeNull();
    fireEvent.click(firstNode!);
    expect(screen.getByRole('group', { name: 'Resume summary' }).textContent).toContain('Preserve the theme.');
    expect(screen.queryByText('Verify the delivery.')).toBeNull();
    fireEvent.click(firstNode!);
    expect(firstNode!.getAttribute('aria-expanded')).toBe('false');
    expect(finalReply?.textContent).toBe('Verification passed.');
  });

  it('folds an OpenCode image-task handoff while keeping the partial reply visible', () => {
    const handoff: AgentEvent = {
      kind: 'text',
      text: [
        '## Objective\nExtract text from a long image.',
        '## Important Details\nKeep the original order.',
        '## Work State\n### Completed\nSplit the image into crops.',
        '### Active\nRead the next crop.',
        '### Blocked\nNone.',
        '## Next Move\nContinue with the remaining crops.',
        '## Relevant Files\n- crop-2.png',
      ].join('\n\n'),
    };
    const first: AgentEvent = { kind: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'crop-1.png' } };
    const second: AgentEvent = { kind: 'tool_use', id: 'read-2', name: 'Read', input: { file_path: 'crop-2.png' } };
    const reply: AgentEvent = { kind: 'text', text: 'The first crop contains three entries.' };
    const view = (events: AgentEvent[], agentId: string) => (
      <AssistantMessage
        message={{ ...messageWithEvents(events), agentId, content: handoff.text + '\n' + reply.text, runStatus: 'failed' }}
        streaming={false}
        projectId="project-1"
      />
    );
    const { rerender } = render(view([first, handoff, second, reply], 'openai-api'));
    expect(screen.getByText(reply.text)).toBeTruthy();
    fireEvent.click(screen.getByTestId('task-activity-toggle'));
    const node = screen.getByRole('button', { name: /Context compacted/ });
    expect(node.className).toBe(screen.getAllByTestId('task-activity-actions-toggle')[0]?.className);
    expect(node.getAttribute('aria-expanded')).toBe('false');
    expect(node.textContent).toContain('Resumed execution');
    expect(screen.queryByText('Extract text from a long image.')).toBeNull();
    fireEvent.click(node);
    expect(screen.getByRole('group', { name: 'Resume summary' }).textContent).toContain('Extract text from a long image.');

    rerender(view([first, second, handoff], 'openai-api'));
    expect(screen.queryByRole('button', { name: /Context compacted/ })).toBeNull();
    expect(screen.getByText('Extract text from a long image.')).toBeTruthy();

    rerender(view([first, handoff, second, reply], 'claude'));
    expect(screen.queryByRole('button', { name: /Context compacted/ })).toBeNull();
  });

  it('keeps a recovered size error in the completed activity instead of the answer', () => {
    const { container } = render(<AssistantMessage
      message={messageWithEvents([
        { kind: 'text', text: 'The report is ready.' },
        { kind: 'status', label: 'request_size_recovered' },
      ])}
      streaming={false}
      projectId="project-1"
    />);
    expect(container.querySelector('.assistant-flow > .prose-block')?.textContent).toBe('The report is ready.');
    const activity = screen.getByTestId('task-activity-toggle');
    expect(activity.getAttribute('data-run-state')).toBe('completed');
    fireEvent.click(activity);
    expect(screen.getByTestId('task-activity-size-recovery').textContent).toBe('Resumed after a request size error');
  });

  it('keeps a clarifying form visible when a later tool call follows it', () => {
    const form = [
      '<question-form id="theme" title="Theme preferences">',
      '{"questions":[{"id":"audience","label":"Audience","type":"text"}]}',
      '</question-form>',
    ].join('\n');
    const { container } = render(
      <AssistantMessage
        message={messageWithEvents([
          { kind: 'text', text: form },
          { kind: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: '/repo/theme.css' } },
        ])}
        streaming={false}
        isLast
        projectId="project-1"
      />,
    );

    expect(screen.getByTestId('task-activity-toggle').getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.assistant-flow > .prose-block .qf-input')).not.toBeNull();
  });

  it('hides empty tool_call / tool_call_update status rows (no displayable detail) (#4618)', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          { kind: 'status', label: 'tool_call' },
          { kind: 'status', label: 'tool_call_update' },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    // These persisted ACP markers carry no tool name/input/output, so they must
    // not surface as empty, expandable status pills.
    expect(container.querySelector('[data-status="tool_call"]')).toBeNull();
    expect(container.querySelector('[data-status="tool_call_update"]')).toBeNull();
    expect(container.querySelector('.status-pill')).toBeNull();
  });

  it('hides persisted lifecycle status rows after a run reaches a terminal state', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={{
          ...messageWithEvents([
            { kind: 'status', label: 'working' },
            { kind: 'status', label: 'completed' },
          ]),
          runStatus: 'canceled',
          endedAt: 2,
        }}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(container.querySelector('[data-status="working"]')).toBeNull();
    expect(container.querySelector('[data-status="completed"]')).toBeNull();
    expect(container.querySelector('.status-pill')).toBeNull();
  });

  it('keeps workflow details in the flow and moves the model into the footer', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          { kind: 'status', label: 'working', detail: 'Publishing plugin' },
          { kind: 'status', label: 'done', detail: 'CLI command finished' },
          { kind: 'status', label: 'model', detail: 'claude-opus-4-7-high' },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    expect(container.querySelector('[data-status="working"]')).not.toBeNull();
    expect(container.querySelector('[data-status="done"]')).not.toBeNull();
    expect(container.textContent).toContain('Publishing plugin');
    expect(container.textContent).toContain('CLI command finished');
    const modelStatus = container.querySelector('[data-status="model"]');
    expect(modelStatus).toBeNull();
    expect(container.querySelector('.assistant-footer')?.textContent).toContain('claude-opus-4-7-high');
  });

  it('renders URLs in JSON-like status details without trailing structural characters', () => {
    const { container } = render(
      <AssistantMessage
        projectKind="prototype"
        conversationId="conv-1"
        message={messageWithEvents([
          {
            kind: 'status',
            label: 'publish repo',
            detail: '{"url":"https://github.com/nexu-io/example-plugin","nameWithOwner":"nexu-io/example-plugin"}',
          },
        ])}
        streaming={false}
        projectId="project-1"
      />,
    );

    const link = container.querySelector('.status-detail a.md-link');
    expect(link?.getAttribute('href')).toBe('https://github.com/nexu-io/example-plugin');
    expect(link?.textContent).toBe('https://github.com/nexu-io/example-plugin');
    expect(container.querySelector('.status-detail')?.textContent).toContain('"}');
  });
});
