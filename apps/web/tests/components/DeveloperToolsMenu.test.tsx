// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeveloperToolsStatus } from '@open-design/contracts';
import { DeveloperToolsMenu } from '../../src/components/DeveloperToolsMenu';
import { requestDeveloperTools } from '../../src/providers/developer-tools';

vi.mock('../../src/providers/developer-tools', () => ({ requestDeveloperTools: vi.fn() }));
const initial = (): DeveloperToolsStatus => ({ preview: {
  state: 'stopped', url: null, pid: null, error: null, output: '', canRestart: false, generation: 0,
}, build: null });
let state: DeveloperToolsStatus;
const onPrompt = vi.fn(), onOpenPreview = vi.fn(), onOpenBuild = vi.fn(), onError = vi.fn();
const settle = () => act(async () => { await Promise.resolve(); });
beforeEach(() => {
  vi.useFakeTimers(); state = initial();
  vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
    if (action?.action === 'prompt-build') state.build = { id: 'build', status: 'building', sourceFile: 'index.html',
      outputFile: 'preview-dist/index.html', sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
    return { status: structuredClone(state), ...(action?.action.startsWith('prompt-') ? { prompt: `AI:${action.action}` } : {}) };
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });
const view = () => render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false}
  onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
function menu() { fireEvent.click(screen.getByRole('button', { name: 'Developer tools' })); }

it('sends initial preparation to chat and opens only a newly ready managed preview once', async () => {
  state.preview.state = 'failed'; state.preview.error = 'previous attempt failed';
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start preview service' })); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview');
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(onError).not.toHaveBeenCalled();
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/', generation: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:5173/');
});

it('opens, stops and restarts existing services directly without sending AI messages', async () => {
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/', canRestart: true, generation: 1 });
  view(); await settle(); menu();
  expect(screen.queryByRole('menuitem', { name: 'Start preview service' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open preview' }));
  expect(onOpenPreview).toHaveBeenCalledOnce();
  menu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Stop preview service' })); await settle();
  expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined, { action: 'stop' }, expect.any(AbortSignal));
  menu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Restart preview service' })); await settle();
  expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined, { action: 'restart' }, expect.any(AbortSignal));
  expect(onPrompt).not.toHaveBeenCalled();
});

it('sends the build prompt and opens the registered HTML after completion', async () => {
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: /^Compile artifact/ })); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-build', 'build');
  state.build = { id: 'build', status: 'ready', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: 'source', outputDigest: 'output', startedAt: Date.now(), completedAt: Date.now() + 1, error: null };
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(onOpenBuild).toHaveBeenCalledExactlyOnceWith('preview-dist/index.html');
});

it('opens a restored managed preview from Start without a chat turn', async () => {
  state.preview.canRestart = true;
  view(); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({ status: { ...state,
    preview: { ...state.preview, state: 'running', url: 'http://127.0.0.1:5555/', generation: 1 } } });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start preview service' })); await settle();
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:5555/');
  expect(onPrompt).not.toHaveBeenCalled();
});

it('cancels pending polling on unmount so another conversation cannot receive the result', async () => {
  const mounted = view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start preview service' })); await settle();
  const signal = vi.mocked(requestDeveloperTools).mock.calls[0]![4]!;
  mounted.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(onOpenPreview).not.toHaveBeenCalled();
});
