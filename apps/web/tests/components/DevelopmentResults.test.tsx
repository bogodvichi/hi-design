// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ChatMessage, DeveloperToolsResponse, DeveloperToolsStatus } from '@open-design/contracts';
import { DevelopmentResults } from '../../src/components/DevelopmentResults';
import { OPERATION_TOAST_EVENT } from '../../src/components/toast-context';
import { requestDeveloperTools } from '../../src/providers/developer-tools';
import { adoptDeveloperToolsStatus } from '../../src/providers/developer-tools-status';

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
  expect(screen.getByText('Preview and compiled results from this turn')).toBeVisible();
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'http://127.0.0.1:5173/' }));
  await settle();
  expect(onOpenPreview).toHaveBeenCalledWith('http://127.0.0.1:5173/');
  fireEvent.click(screen.getByRole('button', { name: 'review.html' }));
  await settle();
  expect(onOpenFile).toHaveBeenCalledWith('review.html');
  expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
    'http://127.0.0.1:5173/', 'review.html',
  ]);
  expect(vi.mocked(requestDeveloperTools).mock.calls.every(call => call[3] === undefined)).toBe(true);
});

it.each([
  ['preview', 'Local preview', 'http://127.0.0.1:5173/'],
  ['build', 'Compiled', 'review.html'],
] as const)('puts a single %s directly in the title row', async (kind, title, name) => {
  const onOpen = vi.fn();
  const results = message.developmentResults?.filter(result => result.kind === kind) ?? [];
  render(<DevelopmentResults message={{ ...message, developmentResults: results }} taskId="task"
    conversationId="conversation" streaming={false} onOpenFile={onOpen} onOpenPreview={onOpen} />);
  await settle();
  const heading = screen.getByRole('button', { name });
  expect(heading).toHaveClass('file-ops-head');
  expect(heading.querySelector('.file-ops-label')?.textContent).toBe(title);
  expect(screen.getAllByText(title, { exact: true })).toHaveLength(1);
  expect(heading).toHaveAccessibleDescription(title);
  expect(screen.queryByRole('list')).toBeNull();
  fireEvent.click(heading);
  await settle();
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(name);
});

it.each([
  ['the response finishes streaming', { streaming: true, active: true }, { streaming: false, active: true }],
  ['a newer response becomes active', { streaming: false, active: true }, { streaming: false, active: false }],
] as const)('keeps the running preview openable when %s', async (_reason, before, after) => {
  const onOpenPreview = vi.fn();
  const props = { message, taskId: 'task', conversationId: 'conversation', onOpenPreview };
  const view = render(<DevelopmentResults {...props} {...before} />);
  await settle();

  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'http://127.0.0.1:5173/' });
  expect(button.disabled).toBe(false);
  // Hold the status refresh triggered by the message change.
  let resolveRefresh!: (result: DeveloperToolsResponse) => void;
  const refresh = new Promise<DeveloperToolsResponse>(resolve => { resolveRefresh = resolve; });
  vi.mocked(requestDeveloperTools).mockReturnValueOnce(refresh);
  view.rerender(<DevelopmentResults {...props} {...after} />);

  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await settle();
  expect(onOpenPreview).toHaveBeenCalledWith('http://127.0.0.1:5173/');

  await act(async () => { resolveRefresh({ status }); });
});

it('lets the user retry opening a preview after a background status check fails', async () => {
  const onOpenPreview = vi.fn();
  render(<DevelopmentResults message={message} taskId="task" conversationId="conversation" streaming={false}
    onOpenPreview={onOpenPreview} />);
  await settle();

  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'http://127.0.0.1:5173/' });
  expect(button.disabled).toBe(false);
  vi.mocked(requestDeveloperTools).mockRejectedValueOnce(new TypeError('Status request failed'));
  fireEvent(window, new Event('focus'));
  await settle();
  expect(screen.getByRole('alert')).toBeTruthy();

  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await settle();
  expect(onOpenPreview).toHaveBeenCalledWith('http://127.0.0.1:5173/');
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  ['http://127.0.0.1:5173/', 'review.html'],
  ['review.html', 'http://127.0.0.1:5173/'],
])('shows progress only on the requested result %s and coalesces repeated clicks', async (target, other) => {
  const onOpen = vi.fn();
  render(<DevelopmentResults message={message} taskId="task" conversationId="conversation" streaming={false}
    onOpenPreview={onOpen} onOpenFile={onOpen} />);
  await settle();

  let resolveOpen!: (result: DeveloperToolsResponse) => void;
  vi.mocked(requestDeveloperTools).mockReturnValueOnce(new Promise(resolve => { resolveOpen = resolve; }));
  const button = screen.getByRole('button', { name: target });
  fireEvent.click(button);
  expect(button).toBeEnabled();
  expect(button).toHaveAttribute('aria-busy', 'true');
  expect(screen.getByRole('button', { name: other })).toBeEnabled();
  expect(screen.getByRole('button', { name: other })).not.toHaveAttribute('aria-busy');
  expect(screen.queryByText('Checking')).toBeNull();
  fireEvent.click(button);
  expect(requestDeveloperTools).toHaveBeenCalledTimes(2);
  expect(onOpen).not.toHaveBeenCalled();

  await act(async () => { resolveOpen({ status }); });
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(target);
  expect(button).not.toHaveAttribute('aria-busy');
});

it.each([
  ['preview', 'http://127.0.0.1:5173/', 'Local preview unavailable'],
  ['build', 'review.html', 'File removed'],
] as const)('focuses an existing result (%s) before checking it and reports a later failure', async (kind, target, warning) => {
  const onFocusExistingResult = vi.fn(() => true);
  const onOpen = vi.fn();
  render(<DevelopmentResults message={message} taskId="task" conversationId="conversation" streaming={false}
    onFocusExistingResult={onFocusExistingResult} onOpenPreview={onOpen} onOpenFile={onOpen} />);
  await settle();

  let resolveOpen!: (result: DeveloperToolsResponse) => void;
  vi.mocked(requestDeveloperTools).mockReturnValueOnce(new Promise(resolve => { resolveOpen = resolve; }));
  const button = screen.getByRole('button', { name: target });
  const onToast = vi.fn();
  window.addEventListener(OPERATION_TOAST_EVENT, onToast, { once: true });
  try {
    fireEvent.click(button);
    expect(onFocusExistingResult).toHaveBeenCalledExactlyOnceWith(kind, target, 'conversation');
    expect(button).not.toHaveAttribute('aria-busy');
    expect(onOpen).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();

    const unavailable: DeveloperToolsStatus = kind === 'preview'
      ? { ...status, preview: { ...status.preview, state: 'stopped', url: null } }
      : { ...status, buildOutput: 'missing' };
    await act(async () => { resolveOpen({ status: unavailable }); });
    expect(onOpen).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith(expect.objectContaining({
      detail: expect.objectContaining({ message: warning }),
    }));
    expect(button).toBeDisabled();
  } finally {
    window.removeEventListener(OPERATION_TOAST_EVENT, onToast);
  }
});

it.each(['stopped', 'running'] as const)('opens the restarted preview from a historical card previously marked %s', async previousState => {
  const taskId = `preview-restart-${previousState}`, conversationId = 'conversation';
  const onOpenPreview = vi.fn();
  const previewOnly = { ...message, developmentResults: message.developmentResults?.filter(result => result.kind === 'preview') ?? [] };
  const recordedUrl = 'http://127.0.0.1:5173/';
  const currentUrl = 'http://127.0.0.1:5180/';
  status.preview = { ...status.preview, state: previousState, url: previousState === 'running' ? recordedUrl : null };
  const input = { projectId: taskId, conversationId };
  adoptDeveloperToolsStatus(input, { ...status });
  render(<DevelopmentResults message={previewOnly} taskId={taskId} conversationId={conversationId}
    streaming={false} onOpenPreview={onOpenPreview} />);
  await settle();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: recordedUrl }).disabled).toBe(previousState === 'stopped');

  status.preview = { ...status.preview, state: 'running', url: currentUrl, generation: 2, instanceId: 'restarted' };
  await act(async () => {
    adoptDeveloperToolsStatus(input, status);
  });
  const button = screen.getByRole('button', { name: currentUrl });
  expect(button).toBeEnabled();
  fireEvent.click(button);
  await settle();
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith(currentUrl);
});

it('checks the preview on demand while the initial status request is pending', async () => {
  let resolveInitialStatus!: (result: DeveloperToolsResponse) => void;
  const initialStatus = new Promise<DeveloperToolsResponse>(resolve => { resolveInitialStatus = resolve; });
  vi.mocked(requestDeveloperTools).mockReturnValueOnce(initialStatus);
  const onOpenPreview = vi.fn();
  render(<DevelopmentResults message={message} taskId="task" conversationId="conversation" streaming={false}
    onOpenPreview={onOpenPreview} />);

  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'http://127.0.0.1:5173/' });
  expect(button.disabled).toBe(false);
  const earlierStatus = structuredClone(status);
  status.preview.state = 'stopped';
  status.preview.url = null;
  fireEvent.click(button);
  await settle();
  expect(requestDeveloperTools).toHaveBeenCalledTimes(2);
  expect(onOpenPreview).not.toHaveBeenCalled();
  expect(button.disabled).toBe(true);
  await act(async () => { resolveInitialStatus({ status: earlierStatus }); });
  expect(button.disabled).toBe(true);
});

it('disables changed compiled outputs and unavailable previews; cancels polling on unmount', async () => {
  status.build = { ...status.build!, status: 'stale' };
  status.preview.state = 'stopped'; status.preview.url = null;
  const view = render(<DevelopmentResults message={message} taskId="task" conversationId="conversation" streaming={false}
    onOpenFile={vi.fn()} onOpenPreview={vi.fn()} />);
  await settle();
  expect(screen.getByText('Update available')).toBeVisible();
  expect(screen.getByRole('button', { name: 'review.html' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'http://127.0.0.1:5173/' })).toBeDisabled();
  const signal = vi.mocked(requestDeveloperTools).mock.calls[0]![4]!;
  view.unmount(); expect(signal.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
  expect(requestDeveloperTools).toHaveBeenCalledTimes(1);
});

it.each([
  ['updated', 'Updated'],
  ['stale', 'Update available'],
  ['missing', 'File removed'],
] as const)('keeps the compiled artifact title when the historical file is %s', async (availability, label) => {
  status.build = { ...status.build!, status: 'stale' };
  status.buildOutput = availability;
  const onOpenFile = vi.fn();
  const results = message.developmentResults?.filter(result => result.kind === 'build') ?? [];
  render(<DevelopmentResults message={{ ...message, developmentResults: results }} taskId="task" conversationId="conversation" streaming={false}
    onOpenFile={onOpenFile} />);
  await settle();
  const file = screen.getByRole('button', { name: 'review.html' });
  expect(file.querySelector('.file-ops-label')).toHaveTextContent(/^Compiled$/);
  expect(screen.getByText(label, { exact: true })).toBeVisible();
  expect(file).toHaveAccessibleDescription(label);
  if (availability === 'missing') {
    expect(file).toBeDisabled();
    expect(screen.queryByRole('link', { name: 'Download' })).toBeNull();
  } else {
    expect(file).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Download' })).toHaveAttribute('href', '/api/projects/task/raw/review.html');
    fireEvent.click(file);
    await settle();
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith('review.html');
  }
});
