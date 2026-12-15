// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RUN_STOPPED_BUILD_ERROR, type DeveloperToolsStatus } from '@open-design/contracts';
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
    if (action?.action === 'stop-build') state.build = { id: 'build', status: 'failed', sourceFile: 'index.html',
      outputFile: 'preview-dist/index.html', sourceDigest: null, outputDigest: null, startedAt: Date.now(),
      completedAt: Date.now(), error: RUN_STOPPED_BUILD_ERROR };
    return { status: structuredClone(state), ...(action?.action.startsWith('prompt-') ? { prompt: `AI:${action.action}` } : {}) };
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });
const view = (aiDisabled = false, disabled = false) => render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false} aiDisabled={aiDisabled} disabled={disabled}
  onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
function menu() { fireEvent.click(screen.getByRole('button', { name: 'Developer tools' })); }

it('updates the directory toolbar when a project appears or is removed', async () => {
  state.capabilities = { preview: false, build: false, checkoutPending: false };
  view(); await settle();
  expect(screen.queryByRole('button', { name: 'Developer tools' })).toBeNull();
  state.capabilities.preview = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); menu();
  expect(screen.getByRole('menuitem', { name: 'Start preview service' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: /^Compile artifact/ })).toBeNull();
  state.capabilities.preview = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.queryByRole('button', { name: 'Developer tools' })).toBeNull();
});

it('treats a confirmed Vue project as capable before discovery responds', async () => {
  state.capabilities = { preview: false, build: false, checkoutPending: false };
  render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false} assumedCapabilities
    onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
  expect((screen.getByRole('button', { name: 'Developer tools' }) as HTMLButtonElement).disabled).toBe(false);
  menu();
  expect((screen.getByRole('menuitem', { name: 'Start preview service' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByRole('menuitem', { name: /^Compile artifact/ })).toBeTruthy();
});

it('keeps preview and build available while the chat is streaming', async () => {
  state.capabilities = { preview: true, build: true, checkoutPending: false };
  render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming
    onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
  await settle(); menu();
  expect((screen.getByRole('menuitem', { name: 'Start preview service' }) as HTMLButtonElement).disabled).toBe(false);
  expect((screen.getByRole('menuitem', { name: /^Compile artifact/ }) as HTMLButtonElement).disabled).toBe(false);
});

it('prepares a preview and a build in the same turn without blocking either', async () => {
  state.capabilities = { preview: true, build: true, checkoutPending: false };
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start preview service' }));
  menu();
  fireEvent.click(screen.getByRole('menuitem', { name: /^Compile artifact/ }));
  await settle(); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview');
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-build', 'build');
});

it('offers compilation independently and explains when Git preparation blocks it', async () => {
  state.capabilities = { preview: false, build: true, checkoutPending: true };
  view(); await settle(); menu();
  expect(screen.queryByRole('menuitem', { name: 'Start preview service' })).toBeNull();
  const build = screen.getByRole('menuitem', { name: /^Compile artifact/ }) as HTMLButtonElement;
  expect(build.disabled).toBe(true);
  expect(build.title).toContain('Git checkout');
});

it('keeps an active preview and ready artifact accessible when discovery finds no sources', async () => {
  state.capabilities = { preview: false, build: false, checkoutPending: false };
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/' });
  state.build = { id: 'build', status: 'ready', sourceFile: 'source', outputFile: 'review.html',
    sourceDigest: 'source', outputDigest: 'output', startedAt: 1, completedAt: 2, error: null };
  view(true, true); await settle(); menu();
  expect(screen.queryByRole('menuitem', { name: /^Compile artifact/ })).toBeNull();
  expect((screen.getByRole('menuitem', { name: 'Stop preview service' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open preview' }));
  expect(onOpenPreview).toHaveBeenCalledWith(state.preview.url);
  menu(); fireEvent.click(screen.getByRole('menuitem', { name: 'Open compiled artifact' }));
  expect(onOpenBuild).toHaveBeenCalledWith('review.html');
});

it('disables repeat compilation while a registered build is in progress', async () => {
  state.capabilities = { preview: false, build: true, checkoutPending: false };
  state.build = { id: 'build', status: 'building', sourceFile: 'main.ts', outputFile: 'review.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
  view(); await settle(); menu();
  expect((screen.getByRole('menuitem', { name: /^Compile artifact/ }) as HTMLButtonElement).disabled).toBe(true);
});

it('opens an existing compiled artifact even when the last build failed', async () => {
  state.capabilities = { preview: false, build: true, checkoutPending: false };
  state.build = { id: 'build', status: 'failed', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: 'exit code 1' };
  state.artifactPresent = true;
  view(); await settle(); menu();
  const open = screen.getByRole('menuitem', { name: 'Open compiled artifact' }) as HTMLButtonElement;
  expect(open.disabled).toBe(false);
  fireEvent.click(open);
  expect(onOpenBuild).toHaveBeenCalledWith('preview-dist/index.html');
});

it('disables opening a compiled artifact when no output exists', async () => {
  state.capabilities = { preview: false, build: true, checkoutPending: false };
  state.build = { id: 'build', status: 'failed', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: 'exit code 1' };
  state.artifactPresent = false;
  view(); await settle(); menu();
  const open = screen.getByRole('menuitem', { name: 'Open compiled artifact' }) as HTMLButtonElement;
  expect(open.disabled).toBe(true);
});

it('stops an active build directly without sending an AI message', async () => {
  state.capabilities = { preview: false, build: true, checkoutPending: false };
  state.build = { id: 'build', status: 'building', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Stop build operation' })); await settle();
  expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined, { action: 'stop-build' }, expect.any(AbortSignal));
  expect(onPrompt).not.toHaveBeenCalled();
  menu();
  expect(screen.getByTestId('compiled-artifact-record').textContent).toContain('Build stopped');
});

it.each([
  ['ready', 'ready'], ['stale', 'stale'], ['failed', 'failed'], [null, 'none'],
] as const)('mirrors build state %s in the trigger and compile entry dots', async (status, expected) => {
  state.capabilities = { preview: false, build: true, checkoutPending: false };
  if (status) state.build = { id: 'build', status, sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: null };
  view(); await settle();
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  expect(trigger.querySelector('[data-status]')?.getAttribute('data-status')).toBe(expected);
  menu();
  const entry = screen.getByRole('menuitem', { name: /^Compile artifact/ });
  expect(entry.querySelector('[data-status]')?.getAttribute('data-status')).toBe(expected);
});

it('omits the build dot when the project cannot compile', async () => {
  state.capabilities = { preview: true, build: false, checkoutPending: false };
  view(); await settle();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]')).toBeNull();
});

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

it.each([true, false])('opens a ready preview from Start without a chat turn, prior launch = %s', async priorLaunch => {
  state.preview.canRestart = priorLaunch;
  view(true); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({ status: { ...state,
    preview: { ...state.preview, state: 'running', url: 'http://127.0.0.1:5555/', generation: 1 } } });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start preview service' })); await settle();
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:5555/');
  expect(onPrompt).not.toHaveBeenCalled();
});

it('explains why a missing configuration needs an agent when chat is unavailable', async () => {
  view(true); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start preview service' })); await settle();
  expect(onPrompt).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith(expect.stringContaining('available agent'));
});

it('shows the sampled representative page state alongside a running preview', async () => {
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5123/', generation: 1,
    representativePage: { runId: 'run', state: 'empty', checkedAt: 1, nextCheck: 'Check the page' } });
  view(); await settle(); menu();
  expect(screen.getByRole('status').textContent).toBe('Representative page appeared empty');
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

it('shows the output location declared by an in-progress build after polling', async () => {
  state.capabilities = { preview: false, build: true, checkoutPending: false };
  state.build = { id: 'build', status: 'building', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
  view(); await settle(); menu();
  expect(screen.getByTestId('compiled-artifact-record')).toHaveTextContent('preview-dist/index.html');
  state.build = { ...state.build!, outputFile: 'apps/web/dist/index.html' };
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  const record = screen.getByTestId('compiled-artifact-record');
  expect(record).toHaveTextContent('apps/web/dist/index.html');
  expect(record).not.toHaveTextContent('preview-dist/index.html');
});
