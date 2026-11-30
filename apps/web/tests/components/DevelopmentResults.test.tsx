// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage, DeveloperToolsStatus } from '@open-design/contracts';
import { DevelopmentResults } from '../../src/components/DevelopmentResults';
import { requestDeveloperTools } from '../../src/providers/developer-tools';

vi.mock('../../src/providers/developer-tools', () => ({ requestDeveloperTools: vi.fn() }));
let status: DeveloperToolsStatus;
const message: ChatMessage = { id: 'assistant', role: 'assistant', content: 'Normal model answer', runId: 'run',
  developmentResults: [
    { kind: 'preview', url: 'http://127.0.0.1:5173/', generation: 1, ownership: 'external' },
    { kind: 'build', build: { id: 'build', status: 'ready', sourceFile: 'src.html', outputFile: 'review.html',
      sourceDigest: 'source', outputDigest: 'output', startedAt: 1, completedAt: 2, error: null } },
  ] };
const settle = () => act(async () => { await Promise.resolve(); });
beforeEach(() => {
  vi.useFakeTimers();
  status = { preview: { state: 'running', url: 'http://127.0.0.1:5173/', pid: null, error: null, output: '', generation: 1, canRestart: false, ownership: 'external' },
    build: message.developmentResults![1]!.kind === 'build' ? message.developmentResults![1]!.build : null };
  vi.mocked(requestDeveloperTools).mockImplementation(async () => ({ status: structuredClone(status) }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

it('opens registered URL/file results without offering service controls', async () => {
  status.preview.canRestart = true;
  const onOpenFile = vi.fn(), onOpenPreview = vi.fn();
  render(<DevelopmentResults message={message} taskId="task" conversationId="conversation" streaming={false}
    onOpenFile={onOpenFile} onOpenPreview={onOpenPreview} />);
  await settle();
  expect(requestDeveloperTools).toHaveBeenCalledWith('task', 'conversation', null, undefined, expect.any(AbortSignal), 'run');
  expect(screen.getByText('review.html')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open: http://127.0.0.1:5173/' }));
  await settle();
  expect(onOpenPreview).toHaveBeenCalledWith('http://127.0.0.1:5173/');
  fireEvent.click(screen.getByRole('button', { name: 'Open: review.html' }));
  await settle();
  expect(onOpenFile).toHaveBeenCalledWith('review.html');
  expect(screen.getAllByRole('button')).toHaveLength(2);
  expect(vi.mocked(requestDeveloperTools).mock.calls.every(call => call[3] === undefined)).toBe(true);
});

it('disables changed compiled outputs and unavailable previews; cancels polling on unmount', async () => {
  status.build = { ...status.build!, status: 'stale' };
  status.preview.state = 'stopped'; status.preview.url = null;
  const view = render(<DevelopmentResults message={message} taskId="task" conversationId="conversation" streaming={false}
    onOpenFile={vi.fn()} onOpenPreview={vi.fn()} />);
  await settle();
  expect((screen.getByRole('button', { name: 'Open: review.html' }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Open: http://127.0.0.1:5173/' }) as HTMLButtonElement).disabled).toBe(true);
  const signal = vi.mocked(requestDeveloperTools).mock.calls[0]![4]!;
  view.unmount(); expect(signal.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(requestDeveloperTools).toHaveBeenCalledTimes(1);
});
