// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUN_STOPPED_BUILD_ERROR, type DeveloperToolsResponse, type DeveloperToolsStatus } from '@open-design/contracts';
import {
  DeveloperToolsMenu,
  type DeveloperToolsActivityHandle,
  type PreviewCommand,
} from '../../src/components/DeveloperToolsMenu';
import { REMIX_ICON_PATHS } from '../../src/components/remix-icon-paths';
import { requestDeveloperTools } from '../../src/providers/developer-tools';
import { resetDeveloperToolsActivities } from '../../src/providers/developer-tools-status';

vi.mock('../../src/providers/developer-tools', () => ({ requestDeveloperTools: vi.fn() }));
const initial = (): DeveloperToolsStatus => ({ preview: {
  state: 'stopped', url: null, pid: null, error: null, output: '', canRestart: false, generation: 0,
}, build: null });
let state: DeveloperToolsStatus;
const onPrompt = vi.fn(), onOpenPreview = vi.fn(), onOpenBuild = vi.fn(), onError = vi.fn();
const settle = () => act(async () => { await Promise.resolve(); });
/** Preparing actions carry a client-generated attempt id, so match the shape only. */
const action = (expected: Record<string, unknown>) => expect.objectContaining(expected);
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
afterEach(() => { cleanup(); resetDeveloperToolsActivities(); vi.useRealTimers(); vi.clearAllMocks(); });
const view = (aiDisabled = false, disabled = false) => render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false} aiDisabled={aiDisabled} disabled={disabled}
  onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
/** Action buttons keep the popup open, so this only opens it when closed. */
function menu() {
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
}

it('routes explicit chat starts through the preview action while leaving ambiguous requests in chat', async () => {
  const command = createRef<PreviewCommand>();
  render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false}
    previewCommandRef={command} onPrompt={onPrompt} onOpenPreview={onOpenPreview}
    onOpenBuild={onOpenBuild} onError={onError} />);
  await settle();
  vi.mocked(requestDeveloperTools).mockClear();
  for (const text of ['看看效果', '怎么启动本地服务？', '不用启动本地服务', '取消', '为什么之前不行']) {
    expect(command.current!(text)).toBeNull();
  }
  expect(requestDeveloperTools).not.toHaveBeenCalled();
  await act(async () => { await command.current!('启动本地服务'); });
  expect(requestDeveloperTools).toHaveBeenCalledWith('task', 'conversation', undefined,
    action({ action: 'prompt-preview' }), expect.any(AbortSignal));
  expect(onPrompt).toHaveBeenCalledExactlyOnceWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));
});

function taskFilesView(names: string[], config = '{"static":true}', html = '<h1>Table</h1>') {
  state.capabilities ??= { preview: true, build: false, service: false, checkoutPending: false };
  return render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false}
    fileNames={new Set(names)} readProjectText={async name => name === 'preview.config.json' ? config : html}
    onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
}

it('hides plain local HTML even with a stopped static launch, but keeps a running service manageable', async () => {
  state.preview.canRestart = true;
  state.preview.state = 'running';
  taskFilesView(['index.html', 'index.html.artifact.json', 'preview.config.json']);
  menu(); await settle();
  expect(screen.getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
  state.preview.state = 'stopped';
  await settle();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.queryByRole('button')).toBeNull();
});

it('hides idle static HTML based on files and capabilities regardless of Git linkage', async () => {
  taskFilesView(['index.html', 'assets/site.css', 'app.js']);
  await settle();
  expect(screen.queryByRole('button')).toBeNull();
});

it('keeps a backend service startable when the task only contains index.html', async () => {
  state.capabilities = { preview: true, build: false, service: true, checkoutPending: false };
  taskFilesView(['index.html']);
  await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));
});

it.each([
  ['package', ['index.html', 'web/package.json'], '', ''],
  ['process preview', ['index.html', 'preview.config.json'], '{"command":"node"}', ''],
  ['browser module', ['index.html', 'app.js'], '', '<script type="module" src="./app.js"></script>'],
  ['compiled output', ['dist/index.html'], '', ''],
] as const)('keeps preview-only %s projects visible', async (_, names, config, html) => {
  taskFilesView([...names], config, html); await settle(); menu();
  expect(screen.getByRole('menuitem', { name: 'Start' })).toBeEnabled();
});

it('keeps existing compiled output accessible for a local HTML task', async () => {
  state.artifactPresent = true;
  state.artifactFile = 'preview-dist/previous.html';
  taskFilesView(['index.html']); await settle(); menu();
  expect(screen.getByRole('menuitem', { name: 'Compiled artifact' })).toBeEnabled();
});

it('updates the directory toolbar when a project appears or is removed', async () => {
  state.capabilities = { preview: false, build: false, service: false, checkoutPending: false };
  const absent = render(<DeveloperToolsMenu taskId="task-absent" conversationId="conversation-absent"
    streaming={false} onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
  expect(screen.queryByRole('button', { name: 'Developer tools' })).toBeNull();
  absent.unmount();
  state.capabilities.preview = true;
  view(); await settle();
  menu();
  expect(screen.getByRole('menuitem', { name: 'Start' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: /^Start compilation/ })).toBeNull();
  state.capabilities.preview = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.queryByRole('button', { name: 'Developer tools' })).toBeNull();
});

it('treats a confirmed Vue project as capable before discovery responds', async () => {
  state.capabilities = { preview: false, build: false, service: false, checkoutPending: false };
  render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false} assumedCapabilities
    onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
  expect((screen.getByRole('button', { name: 'Developer tools' }) as HTMLButtonElement).disabled).toBe(false);
  menu();
  expect((screen.getByRole('menuitem', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByRole('menuitem', { name: /^Start compilation/ })).toBeTruthy();
});

it('keeps preview and build available while the chat is streaming', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming
    onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
  await settle(); menu();
  const preview = within(screen.getByRole('region', { name: 'Live preview' }));
  const build = within(screen.getByRole('region', { name: 'Compiled delivery' }));
  expect(preview.getByRole('status')).toHaveTextContent('Not started');
  expect(build.getByRole('status')).toHaveTextContent('Not compiled');
  expect(preview.getByRole('menuitem', { name: 'Start' })).toBeEnabled();
  expect(build.getByRole('menuitem', { name: 'Start compilation' })).toBeEnabled();
  expect(preview.queryByRole('menuitem', { name: 'Local preview service' })).toBeNull();
  expect(build.queryByRole('menuitem', { name: 'Compiled artifact' })).toBeNull();
});

it('shows tool detection while the checkout is pending', async () => {
  state.capabilities = { preview: false, build: false, service: false, checkoutPending: true };
  view(); await settle();
  menu();
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  expect(trigger).toBeEnabled();
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const popup = screen.getByRole('region', { name: 'Developer tools' });
  expect(popup).toHaveTextContent('Detecting available tools...');
  expect(within(popup).getByRole('status')).toHaveAttribute('data-status', 'checking');
});

it('keeps a known capability answer available while Git preparation continues', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: true };
  view(); await settle();
  const trigger = screen.getByRole('button', { name: 'Developer tools' }) as HTMLButtonElement;
  expect(trigger.disabled).toBe(false);
  expect(trigger.title).toContain('Git checkout');
  fireEvent.click(trigger);
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(screen.getByRole('region', { name: 'Live preview' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Compiled delivery' })).toBeTruthy();
});

it('shows tool detection in the popup without closing it', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  view(); await settle(); menu();
  expect(screen.getByRole('region', { name: 'Live preview' })).toBeTruthy();
  state.capabilities = { preview: false, build: false, service: false, checkoutPending: true };
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  expect(trigger).toBeEnabled();
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const popup = screen.getByRole('region', { name: 'Developer tools' });
  expect(popup).toHaveTextContent('Detecting available tools...');
  expect(screen.queryByRole('region', { name: 'Live preview' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Compiled delivery' })).toBeNull();
});

it('keeps the popup open when an action button is clicked', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  view(); await settle(); menu();
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  // The panel stays up so the user can watch the state change and use Stop.
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const preview = within(screen.getByRole('region', { name: 'Live preview' }));
  expect(preview.getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
  fireEvent.click(preview.getByRole('menuitem', { name: 'Stop' })); await settle();
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(within(screen.getByRole('region', { name: 'Live preview' })).getByRole('menuitem', { name: 'Start' })).toBeEnabled();
  fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  expect(within(screen.getByRole('region', { name: 'Compiled delivery' })).getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
});

it('serializes preparations so a second prompt cannot overtake the first', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  let finishHandoff!: () => void;
  onPrompt.mockImplementationOnce(() => new Promise<void>((resolve) => { finishHandoff = resolve; }));
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
  const trigger = screen.getByRole('button', { name: 'Developer tools' }) as HTMLButtonElement;
  // The popup stays reachable while a preparation is pending; only the entries inside it lock.
  expect(trigger.disabled).toBe(false);
  expect(trigger.title).not.toContain('Preparing');
  menu();
  // The first start of the task always goes through the agent, so the chat
  // locks from the click until the prompt has been handed over. Stop replaces
  // Start for that whole window; there is nothing left to start.
  expect(screen.queryByRole('menuitem', { name: 'Start' })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
  const compile = screen.getByRole('menuitem', { name: /^Start compilation/ });
  expect(compile).toBeDisabled();
  fireEvent.click(compile);
  expect(requestDeveloperTools).not.toHaveBeenCalledWith('task', 'conversation', undefined,
    action({ action: 'prompt-build' }), expect.any(AbortSignal));
  await settle();
  expect(onPrompt).toHaveBeenNthCalledWith(1, 'AI:prompt-preview', 'preview', expect.any(AbortSignal));
  expect(compile).toBeDisabled();
  await act(async () => { finishHandoff(); });
  await settle();
  expect(compile).toBeEnabled();
  fireEvent.click(compile);
  await settle();
  expect(onPrompt).toHaveBeenNthCalledWith(2, 'AI:prompt-build', 'build', expect.any(AbortSignal));
});

it('offers compilation independently and explains when Git preparation blocks it', async () => {
  state.capabilities = { preview: false, build: true, service: false, checkoutPending: true };
  view(); await settle();
  const trigger = screen.getByRole('button', { name: 'Developer tools' }) as HTMLButtonElement;
  expect(trigger.disabled).toBe(false);
  expect(trigger.title).toContain('Git checkout');
  fireEvent.click(trigger);
  expect(screen.queryByRole('menuitem', { name: 'Start' })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: /^Start compilation/ })).not.toBeNull();
  expect(screen.getByRole('menuitem', { name: /^Start compilation/ })).toBeDisabled();
});

it('keeps an active preview and ready artifact accessible when discovery finds no sources', async () => {
  state.capabilities = { preview: false, build: false, service: false, checkoutPending: false };
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/' });
  state.build = { id: 'build', status: 'ready', sourceFile: 'source', outputFile: 'review.html',
    sourceDigest: 'source', outputDigest: 'output', startedAt: 1, completedAt: 2, error: null };
  view(true, true); await settle(); menu();
  expect(screen.queryByRole('menuitem', { name: /^Start compilation/ })).toBeNull();
  expect((screen.getByRole('menuitem', { name: 'Stop' }) as HTMLButtonElement).disabled).toBe(true);
  const openPreview = screen.getByRole('menuitem', { name: 'Local preview service' });
  expect(openPreview).toHaveAccessibleDescription('http://127.0.0.1:5173/');
  expect(openPreview.querySelector('path')).toHaveAttribute('d', REMIX_ICON_PATHS['computer-line']);
  fireEvent.click(openPreview);
  expect(onOpenPreview).toHaveBeenCalledWith(state.preview.url);
  menu();
  const openBuild = screen.getByRole('menuitem', { name: 'Compiled artifact' });
  expect(openBuild).toHaveAccessibleDescription('review.html');
  fireEvent.click(openBuild);
  expect(onOpenBuild).toHaveBeenCalledWith('review.html');
});

it('disables repeat compilation while a registered build is in progress', async () => {
  state.capabilities = { preview: false, build: true, service: false, checkoutPending: false };
  state.build = { id: 'build', status: 'building', sourceFile: 'main.ts', outputFile: 'review.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
  view(); await settle(); menu();
  const build = within(screen.getByRole('region', { name: 'Compiled delivery' }));
  expect(build.queryByRole('menuitem', { name: 'Start compilation' })).toBeNull();
  expect(build.getByRole('menuitem', { name: /^Stop$/ })).toBeEnabled();
});

it('opens an existing compiled artifact even when the last build failed', async () => {
  state.capabilities = { preview: false, build: true, service: false, checkoutPending: false };
  state.build = { id: 'build', status: 'failed', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: 'exit code 1' };
  state.artifactPresent = true;
  state.artifactFile = 'preview-dist/previous.html';
  view(); await settle(); menu();
  const open = screen.getByRole('menuitem', { name: 'Compiled artifact' }) as HTMLButtonElement;
  expect(open.disabled).toBe(false);
  expect(open).toHaveAccessibleDescription('preview-dist/previous.html Previous build');
  fireEvent.click(open);
  expect(onOpenBuild).toHaveBeenCalledWith('preview-dist/previous.html');
});

it('shows an error icon and retry action when the build failed without producing a file', async () => {
  state.capabilities = { preview: false, build: true, service: false, checkoutPending: false };
  state.build = { id: 'build', status: 'failed', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: 'exit code 1' };
  state.artifactPresent = false;
  view(); await settle(); menu();
  expect(screen.queryByRole('menuitem', { name: 'Compiled artifact' })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Retry compilation' })).toBeEnabled();
  const notice = screen.getByText('exit code 1').closest('p');
  expect(notice).toHaveAttribute('title', 'exit code 1');
  expect(notice).toHaveAttribute('data-tooltip', 'exit code 1');
  expect(notice).toHaveAttribute('data-error', 'true');
  expect(notice?.querySelector('path')).toHaveAttribute('d', REMIX_ICON_PATHS['error-warning-line']);
});

it('stops an active build directly without sending an AI message', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/' });
  state.build = { id: 'build', status: 'building', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
  view(); await settle(); menu();
  const build = within(screen.getByRole('region', { name: 'Compiled delivery' }));
  const stop = build.getByRole('menuitem', { name: /^Stop$/ });
  expect(stop.querySelector('path')).toHaveAttribute('d', REMIX_ICON_PATHS['stop-circle-line']);
  fireEvent.click(stop); await settle();
  expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
    action({ action: 'stop-build', buildId: 'build' }), expect.any(AbortSignal));
  expect(onPrompt).not.toHaveBeenCalled();
  menu();
  expect(screen.getByRole('region', { name: 'Compiled delivery' })).toHaveTextContent('Build stopped');
  const preview = within(screen.getByRole('region', { name: 'Live preview' }));
  expect(preview.getByRole('status')).toHaveTextContent('Running');
});

it.each([
  ['ready', 'ready'], ['stale', 'stale'], ['failed', 'failed'], ['building', 'building'], [null, 'none'],
] as const)('mirrors build state %s in the trigger and read-only section status', async (status, expected) => {
  state.capabilities = { preview: false, build: true, service: false, checkoutPending: false };
  if (status) state.build = { id: 'build', status, sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: null };
  view(); await settle();
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  expect(trigger.querySelector('[data-status]')?.getAttribute('data-status')).toBe(expected);
  menu();
  expect(screen.getByRole('status')).toHaveAttribute('data-status', expected);
});

it('shows a checking dot before discovery responds for an assumed project', () => {
  vi.mocked(requestDeveloperTools).mockImplementation(() => new Promise<DeveloperToolsResponse>(() => {}));
  render(<DeveloperToolsMenu taskId="checking-task" conversationId="checking-conversation" streaming={false} assumedCapabilities
    onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  expect(trigger.querySelector('[data-status]')?.getAttribute('data-status')).toBe('checking');
});

it.each([
  ['green when the preview runs without a build', { state: 'running', url: 'http://127.0.0.1:5173/' }, null, 'running'],
  ['green when the preview runs and the build is ready',
    { state: 'running', url: 'http://127.0.0.1:5173/' }, 'ready', 'running'],
  ['blue when the build has an update',
    { state: 'running', url: 'http://127.0.0.1:5173/' }, 'stale', 'stale'],
  ['red when the preview fails', { state: 'failed', error: 'startup failed' }, 'ready', 'failed'],
  ['red when the build fails', { state: 'running', url: 'http://127.0.0.1:5173/' }, 'failed', 'failed'],
  ['in-progress preview wins over a failed build', { state: 'starting' }, 'failed', 'starting'],
  ['in-progress build wins over a failed preview', { state: 'failed', error: 'startup failed' }, 'building', 'building'],
  ['in-progress preview wins over a stale build', { state: 'starting' }, 'stale', 'starting'],
] as const)('shows %s in the trigger dot', async (_, preview, status, expected) => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  Object.assign(state.preview, preview);
  if (status) state.build = { id: 'build', status, sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: null };
  view(); await settle();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', expected);
});

it.each([
  ['Start', { state: 'stopped', canRestart: false }, 'starting'],
  ['Stop', { state: 'running', url: 'http://127.0.0.1:5173/' }, 'stopping'],
  ['Restart', { state: 'running', url: 'http://127.0.0.1:5173/', canRestart: true }, 'restarting'],
] as const)('shows the in-progress dot while preview action %s is pending', async (label, preview, expected) => {
  state.capabilities = { preview: true, build: false, service: false, checkoutPending: false };
  Object.assign(state.preview, preview);
  view(); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action, signal) => {
    if (!action) return { status: structuredClone(state) };
    return await new Promise<DeveloperToolsResponse>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  });
  fireEvent.click(screen.getByRole('menuitem', { name: label }));
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  expect(trigger.querySelector('[data-status]')?.getAttribute('data-status')).toBe(expected);
});

it('keeps the build dot in progress while stopping compilation', async () => {
  state.capabilities = { preview: false, build: true, service: false, checkoutPending: false };
  state.build = { id: 'build', status: 'building', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
  view(); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action, signal) => {
    if (!action) return { status: structuredClone(state) };
    return await new Promise<DeveloperToolsResponse>((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
  });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Stop' }));
  const trigger = screen.getByRole('button', { name: 'Developer tools' });
  expect(trigger.querySelector('[data-status]')?.getAttribute('data-status')).toBe('building');
});

it('omits the build dot when the project cannot compile', async () => {
  state.capabilities = { preview: true, build: false, service: false, checkoutPending: false };
  view(); await settle();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]')).toBeNull();
});

it('offers compilation for a branch that can only start a local service', async () => {
  state.capabilities = { preview: false, build: false, service: true, checkoutPending: false };
  view(); await settle(); menu();
  const preview = within(screen.getByRole('region', { name: 'Live preview' }));
  const build = within(screen.getByRole('region', { name: 'Compiled delivery' }));
  expect(preview.getByRole('menuitem', { name: 'Start' })).toBeEnabled();
  const compile = build.getByRole('menuitem', { name: 'Start compilation' });
  expect(compile).toBeEnabled();
  fireEvent.click(compile); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));
  // Losing the service entry removes both entries again; neither preview nor
  // build alone can stand in for service evidence.
  state.capabilities.service = false;
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.queryByRole('menuitem', { name: 'Start' })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: /^Start compilation/ })).toBeNull();
});

it('never compiles automatically after a service-only preview has started', async () => {
  state.capabilities = { preview: false, build: false, service: true, checkoutPending: false };
  view(); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({
    status: { ...state, preview: { ...state.preview, state: 'stopped', generation: 0 } },
    prompt: 'AI:prompt-preview',
  });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onPrompt).toHaveBeenNthCalledWith(1, 'AI:prompt-preview', 'preview', expect.any(AbortSignal));

  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/', generation: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  const buildRequests = vi.mocked(requestDeveloperTools).mock.calls
    .filter(([, , , action]) => action?.action === 'prompt-build');
  // A running preview only reports itself; compilation stays a manual action.
  expect(buildRequests).toHaveLength(0);
  expect(onPrompt).not.toHaveBeenCalledWith('AI:prompt-build', 'build');
});

it('does not compile automatically after restarting a service-only preview', async () => {
  state.capabilities = { preview: false, build: false, service: true, checkoutPending: false };
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/',
    canRestart: true, generation: 1 });
  view(); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({
    status: { ...state, preview: { ...state.preview, state: 'running',
      url: 'http://127.0.0.1:5174/', generation: 2 } },
  });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Restart' })); await settle();
  const restartRequests = vi.mocked(requestDeveloperTools).mock.calls
    .filter(([, , , action]) => action?.action === 'restart');
  expect(restartRequests).toHaveLength(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  const buildRequests = vi.mocked(requestDeveloperTools).mock.calls
    .filter(([, , , action]) => action?.action === 'prompt-build');
  expect(buildRequests).toHaveLength(0);
  expect(onPrompt).not.toHaveBeenCalled();
});

it('does not compile automatically after an ordinary preview has started', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  view(); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({
    status: { ...state, preview: { ...state.preview, state: 'starting', generation: 1 } },
    prompt: 'AI:prompt-preview',
  });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onPrompt).toHaveBeenNthCalledWith(1, 'AI:prompt-preview', 'preview', expect.any(AbortSignal));

  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5175/', generation: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(onPrompt).toHaveBeenCalledOnce();
});

it('sends initial preparation to chat and opens only a newly ready managed preview once', async () => {
  state.preview.state = 'failed'; state.preview.error = 'previous attempt failed';
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Retry starting preview' })); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(onError).not.toHaveBeenCalled();
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/', generation: 1 });
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:5173/');
});

it('opens, stops and restarts existing services directly without sending AI messages', async () => {
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/', canRestart: true, generation: 1 });
  view(); await settle(); menu();
  expect(screen.queryByRole('menuitem', { name: 'Start' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Local preview service' }));
  expect(onOpenPreview).toHaveBeenCalledOnce();
  menu();
  const stop = screen.getByRole('menuitem', { name: 'Stop' });
  expect(stop.querySelector('path')).toHaveAttribute('d', REMIX_ICON_PATHS['stop-circle-line']);
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({ status: { ...state,
    preview: { ...state.preview, state: 'stopped', url: null } } });
  fireEvent.click(stop); await settle();
  expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined, { action: 'stop' }, expect.any(AbortSignal));
  menu();
  // A stopped service is started again with Start; Restart is not offered
  // until something is running again.
  expect(screen.getByRole('menuitem', { name: 'Start' })).toBeEnabled();
  expect(screen.queryByRole('menuitem', { name: 'Restart' })).toBeNull();
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({ status: { ...state,
    preview: { ...state.preview, state: 'running', url: 'http://127.0.0.1:5173/', generation: 2 } } });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onOpenPreview).toHaveBeenCalledTimes(2);
  menu();
  const restart = screen.getByRole('menuitem', { name: 'Restart' });
  expect(restart.querySelector('path')).toHaveAttribute('d', REMIX_ICON_PATHS['restart-line']);
  fireEvent.click(restart); await settle();
  expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
    action({ action: 'restart' }), expect.any(AbortSignal));
  expect(onPrompt).not.toHaveBeenCalled();
});

it('offers Stop but not Restart while the first start command is still being prepared', async () => {
  // The daemon reports an attempt without a replayable launch yet.
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));
  menu();
  expect(screen.queryByRole('menuitem', { name: 'Restart' })).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
});

it('offers only Stop while a replayable launch is starting, and keeps Restart for a failed one', async () => {
  // The daemon is starting the recorded command itself: nothing can be
  // started or restarted until it is up.
  Object.assign(state.preview, { state: 'starting', canRestart: true, generation: 2 });
  view(); await settle(); menu();
  expect(screen.getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
  expect(screen.queryByRole('menuitem', { name: 'Start' })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: 'Restart' })).toBeNull();
  // A failed launch still has a command to replay without the agent.
  Object.assign(state.preview, { state: 'failed', error: 'boom' });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.getByRole('menuitem', { name: 'Retry starting preview' })).toBeEnabled();
  expect(screen.getByRole('menuitem', { name: 'Restart' })).toBeEnabled();
});

it('locks every entry except Stop while an interrupting compile prompt is still awaiting the daemon', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  const reopen = () => {
    if (screen.getByRole('button', { name: 'Developer tools' }).getAttribute('aria-expanded') !== 'true') menu();
  };
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  reopen();
  let answer!: (value: DeveloperToolsResponse) => void;
  const respond = vi.mocked(requestDeveloperTools).getMockImplementation()!;
  vi.mocked(requestDeveloperTools).mockImplementation(async (...args) => {
    // Only the compile prompt waits; the interrupted preview's stop, status
    // reads and everything else keep answering normally.
    if (args[3]?.action !== 'prompt-build') return respond(...args);
    return await new Promise<DeveloperToolsResponse>(resolve => { answer = resolve; });
  });
  const compile = screen.getByRole('menuitem', { name: /^Start compilation/ }) as HTMLButtonElement;
  fireEvent.click(compile); await settle();
  expect(compile.disabled).toBe(false);
  expect(answer).toBeTypeOf('function');
  reopen();
  const preview = within(screen.getByRole('region', { name: 'Live preview' }));
  expect(preview.queryByRole('menuitem', { name: 'Stop' })).toBeNull();
  // The interrupted preview is back to "not started", so Start remains, locked
  // by the compile preparation in flight.
  expect(preview.getByRole('menuitem', { name: 'Start' })).toBeDisabled();
  expect(preview.queryByRole('menuitem', { name: 'Restart' })).toBeNull();
  const build = within(screen.getByRole('region', { name: 'Compiled delivery' }));
  expect(build.queryByRole('menuitem', { name: /^Start compilation/ })).toBeNull();
  expect(build.getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
  await act(async () => { answer({ status: structuredClone(state), prompt: 'AI:prompt-build' }); });
  await settle();
  expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));
});

it('sends the build prompt and opens the registered HTML after completion', async () => {
  view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
  expect(onPrompt).toHaveBeenCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));
  state.build = { id: 'build', status: 'ready', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: 'source', outputDigest: 'output', startedAt: Date.now(), completedAt: Date.now() + 1, error: null };
  menu();
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(onOpenBuild).toHaveBeenCalledExactlyOnceWith('preview-dist/index.html');
});

it.each([true, false])('opens a ready preview from Start without a chat turn, prior launch = %s', async priorLaunch => {
  state.preview.canRestart = priorLaunch;
  view(true); await settle(); menu();
  vi.mocked(requestDeveloperTools).mockResolvedValueOnce({ status: { ...state,
    preview: { ...state.preview, state: 'running', url: 'http://127.0.0.1:5555/', generation: 1 } } });
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onOpenPreview).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:5555/');
  expect(onPrompt).not.toHaveBeenCalled();
});

it('explains why a missing configuration needs an agent when chat is unavailable', async () => {
  view(true); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onPrompt).not.toHaveBeenCalled();
  expect(onError).toHaveBeenCalledWith(expect.stringContaining('available agent'));
});

it('shows the sampled representative page state before the running preview address', async () => {
  Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5123/', generation: 1,
    representativePage: { runId: 'run', state: 'empty', checkedAt: 1, nextCheck: 'Check the page' } });
  view(); await settle(); menu();
  const preview = within(screen.getByRole('region', { name: 'Live preview' }));
  expect(preview.getByRole('status')).toHaveTextContent('Running');
  const notice = preview.getByText('Representative page appeared empty');
  expect(notice).toBeVisible();
  expect(notice.closest('p')).toHaveAttribute('data-tooltip', 'Representative page appeared empty');
  expect(notice.closest('p')).not.toHaveAttribute('data-error');
  expect(notice.closest('p')?.nextElementSibling).toBe(preview.getByRole('menuitem', { name: 'Local preview service' }));
  expect(notice.previousElementSibling?.querySelector('path'))
    .toHaveAttribute('d', REMIX_ICON_PATHS['error-warning-line']);
});

it('cancels pending polling on unmount so another conversation cannot receive the result', async () => {
  const mounted = view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  const signal = vi.mocked(requestDeveloperTools).mock.calls
    .find(([, , , action]) => action?.action === 'prompt-preview')![4]!;
  mounted.unmount();
  expect(signal.aborted).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(onOpenPreview).not.toHaveBeenCalled();
});

it('does not cancel a compile when its menu unmounts for navigation', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  const mounted = view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
  expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));

  vi.mocked(requestDeveloperTools).mockClear();
  mounted.unmount();
  await settle();

  expect(requestDeveloperTools).not.toHaveBeenCalled();
});

it('does not cancel a compile whose prompt handoff is still pending on navigation', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  const mounted = view(); await settle(); menu();
  onPrompt.mockImplementationOnce(() => new Promise<void>(() => {}));
  fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ }));
  await settle();
  expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));

  vi.mocked(requestDeveloperTools).mockClear();
  mounted.unmount();
  await settle();

  expect(requestDeveloperTools).not.toHaveBeenCalled();
});

it('does not cancel an observed preview start when its menu unmounts for navigation', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
    if (!action) return { status: structuredClone(state) };
    if (action.action === 'prompt-preview') {
      return {
        status: {
          ...structuredClone(state),
          preview: {
            ...state.preview, state: 'starting', generation: 1,
            attemptId: (action as { attemptId?: string }).attemptId,
          },
        },
        prompt: 'AI:prompt-preview',
      };
    }
    return { status: structuredClone(state) };
  });
  const mounted = view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));

  vi.mocked(requestDeveloperTools).mockClear();
  mounted.unmount();
  await settle();

  expect(requestDeveloperTools).not.toHaveBeenCalled();
});

it('does not cancel a preview whose prompt handoff is still pending on navigation', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  const mounted = view(); await settle(); menu();
  onPrompt.mockImplementationOnce(() => new Promise<void>(() => {}));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
  await settle();
  expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));

  vi.mocked(requestDeveloperTools).mockClear();
  mounted.unmount();
  await settle();

  expect(requestDeveloperTools).not.toHaveBeenCalled();
});

it('restores an observed preview start after its menu unmounts for navigation', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  // The agent has not executed the start command yet, so only the panel's own
  // activity can keep the "starting" state across the unmount.
  vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
    if (!action) return { status: structuredClone(state) };
    if (action.action === 'prompt-preview') return { status: structuredClone(state), prompt: 'AI:prompt-preview' };
    return { status: structuredClone(state) };
  });
  const mounted = view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', 'starting');
  vi.mocked(requestDeveloperTools).mockClear();
  mounted.unmount();
  await settle();
  expect(requestDeveloperTools).not.toHaveBeenCalled();

  view(); await settle(); menu();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', 'starting');
  expect(within(screen.getByRole('region', { name: 'Live preview' }))
    .getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
});

it('restores an in-flight restart and settles it once the daemon reports the new attempt', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  Object.assign(state.preview, {
    state: 'running', url: 'http://127.0.0.1:5173/', canRestart: true,
    generation: 1, instanceId: 'preview-1',
  });
  vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action, signal) => {
    if (!action) return { status: structuredClone(state) };
    if (action.action === 'restart') {
      return await new Promise<DeveloperToolsResponse>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }
    return { status: structuredClone(state) };
  });
  const mounted = view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Restart' })); await settle();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', 'restarting');
  mounted.unmount();
  await settle();

  view(); await settle(); menu();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', 'restarting');
  expect(within(screen.getByRole('region', { name: 'Live preview' }))
    .getByRole('menuitem', { name: 'Stop' })).toBeEnabled();

  Object.assign(state.preview, { generation: 2, instanceId: 'preview-2' });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', 'running');
});

it('restores a pending compile after its menu unmounts for navigation', async () => {
  state.capabilities = { preview: true, build: true, service: false, checkoutPending: false };
  vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
    if (!action) return { status: structuredClone(state) };
    if (action.action === 'prompt-build') return { status: structuredClone(state), prompt: 'AI:prompt-build' };
    return { status: structuredClone(state) };
  });
  const mounted = view(); await settle(); menu();
  fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', 'building');
  mounted.unmount();
  await settle();

  view(); await settle(); menu();
  expect(screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]'))
    .toHaveAttribute('data-status', 'building');
  expect(within(screen.getByRole('region', { name: 'Compiled delivery' }))
    .getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
});

it('shows the output location declared by an in-progress build after polling', async () => {
  state.capabilities = { preview: false, build: true, service: false, checkoutPending: false };
  state.build = { id: 'build', status: 'building', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
    sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null };
  view(); await settle(); menu();
  const record = screen.getByRole('region', { name: 'Compiled delivery' });
  expect(record).toHaveTextContent('Output location: preview-dist/index.html');
  state.build = { ...state.build!, outputFile: 'apps/web/dist/index.html' };
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(record).toHaveTextContent('Output location: apps/web/dist/index.html');
  expect(screen.queryByRole('menuitem', { name: 'Compiled artifact' })).toBeNull();
  expect(record).not.toHaveTextContent('preview-dist/index.html');
});

describe('chat lock around a preparation', () => {
  const PREPARATION_TIMEOUT_MS = 3 * 60_000;
  const capable = () => { state.capabilities = { preview: true, build: true, service: false, checkoutPending: false }; };
  const viewWithLock = (
    onPrepare: (action: 'preview' | 'build', cancel: () => void) => () => void,
    onStopDevelopmentConversation?: (action: 'preview' | 'build') => void,
  ) => render(
    <DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false} onPrepare={onPrepare}
      onStopDevelopmentConversation={onStopDevelopmentConversation}
      onPrompt={onPrompt} onOpenPreview={onOpenPreview} onOpenBuild={onOpenBuild} onError={onError} />);
  /** A preparation the daemon never answers; the returned function settles it late.
   *  Status polling keeps the base behaviour, so only the action hangs. */
  const hang = () => {
    let settle!: (value: DeveloperToolsResponse) => void;
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action, signal) => {
      if (!action) return { status: structuredClone(state) };
      return await new Promise<DeveloperToolsResponse>((resolve, reject) => {
        settle = resolve;
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    return (value: DeveloperToolsResponse) => settle(value);
  };

  it('locks the chat before a compile request and releases only once the prompt reaches the agent', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const answer = hang();
    let finishHandoff!: () => void;
    onPrompt.mockImplementationOnce(() => new Promise<void>((resolve) => { finishHandoff = resolve; }));
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ }));
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      action({ action: 'prompt-build' }), expect.any(AbortSignal));
    expect(onPrepare).toHaveBeenCalledWith('build', expect.any(Function));
    expect(release).not.toHaveBeenCalled();
    await act(async () => { answer({ status: structuredClone(state), prompt: 'AI:prompt-build' }); });
    expect(onPrompt).toHaveBeenCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));
    expect(release).not.toHaveBeenCalled();
    await act(async () => { finishHandoff(); });
    expect(release).toHaveBeenCalledOnce();
  });

  it('locks the chat from the click on the first start of the task', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const answer = hang();
    let finishHandoff!: () => void;
    onPrompt.mockImplementationOnce(() => new Promise<void>((resolve) => { finishHandoff = resolve; }));
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      action({ action: 'prompt-preview' }), expect.any(AbortSignal));
    // "Not started" means no launch recipe exists yet, so the agent is always
    // needed: the chat locks before the request, not after the daemon answers.
    expect(onPrepare).toHaveBeenCalledWith('preview', expect.any(Function));
    expect(release).not.toHaveBeenCalled();
    await act(async () => {
      answer({
        status: { ...structuredClone(state), preview: { ...state.preview, state: 'starting', generation: 1 } },
        prompt: 'AI:prompt-preview',
      });
    });
    expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));
    expect(release).not.toHaveBeenCalled();
    await act(async () => { finishHandoff(); });
    expect(release).toHaveBeenCalledOnce();
  });

  it('keeps the chat free when the daemon restarts a preview it already knows', async () => {
    capable();
    Object.assign(state.preview, { generation: 1, canRestart: true });
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => ({
      status: action
        ? { ...state, preview: { ...state.preview, state: 'running', url: 'http://127.0.0.1:5555/', generation: 2 } }
        : structuredClone(state),
    }));
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
    expect(onPrompt).not.toHaveBeenCalled();
    expect(onOpenPreview).toHaveBeenCalledWith('http://127.0.0.1:5555/');
    expect(onPrepare).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();
  });

  it('leaves a pending compile and the chat alone when the daemon starts a preview it already knows', async () => {
    capable();
    Object.assign(state.preview, { generation: 1, canRestart: true });
    const onPrepare = vi.fn(() => vi.fn());
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
    expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));
    vi.mocked(requestDeveloperTools).mockClear();
    // The daemon replays the recorded launch itself; the status reads that
    // follow the click keep the default behaviour.
    const respond = vi.mocked(requestDeveloperTools).getMockImplementation()!;
    vi.mocked(requestDeveloperTools).mockImplementation(async (...args) => args[3]?.action === 'prompt-preview'
      ? { status: { ...state, preview: { ...state.preview, state: 'running', url: 'http://127.0.0.1:5555/', generation: 2 } } }
      : respond(...args));
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
    expect(onOpenPreview).toHaveBeenCalledWith('http://127.0.0.1:5555/');
    // A recorded launch is replayed as a plain command: nothing is sent for
    // the compile, its Stop stays available, and the chat is never locked.
    expect(vi.mocked(requestDeveloperTools).mock.calls.some(([, , , action]) => action?.action === 'stop-build')).toBe(false);
    menu();
    const build = within(screen.getByRole('region', { name: 'Compiled delivery' }));
    expect(build.getByRole('menuitem', { name: 'Stop' })).toBeEnabled();
    expect(onPrepare).not.toHaveBeenCalledWith('preview', expect.any(Function));
  });

  it('still takes over a pending compile on the first start of the task', async () => {
    capable();
    const onPrepare = vi.fn(() => vi.fn());
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
    expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));
    vi.mocked(requestDeveloperTools).mockClear();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
    expect(vi.mocked(requestDeveloperTools).mock.calls
      .some(([, , , action]) => action?.action === 'stop-build')).toBe(true);
    expect(onPrepare).toHaveBeenCalledWith('preview', expect.any(Function));
    expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));
  });

  it.each([
    ['Start', { state: 'stopped', canRestart: true, generation: 1 }],
    ['Restart', { state: 'running', url: 'http://127.0.0.1:5173/', canRestart: true, generation: 1 }],
    ['Stop', { state: 'running', url: 'http://127.0.0.1:5173/', canRestart: true, generation: 1 }],
  ] as const)('keeps compilation usable while the command-based preview action %s is in flight', async (label, preview) => {
    capable();
    Object.assign(state.preview, preview);
    const onPrepare = vi.fn(() => vi.fn());
    const respond = vi.mocked(requestDeveloperTools).getMockImplementation()!;
    vi.mocked(requestDeveloperTools).mockImplementation(async (...args) => {
      const current = args[3]?.action;
      if (current === 'prompt-preview' || current === 'restart' || current === 'stop') {
        return await new Promise<DeveloperToolsResponse>(() => {});
      }
      return respond(...args);
    });
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
    const compile = screen.getByRole('menuitem', { name: /^Start compilation/ }) as HTMLButtonElement;
    expect(compile.disabled).toBe(false);
    fireEvent.click(compile); await settle();
    expect(requestDeveloperTools).toHaveBeenCalledWith('task', 'conversation', undefined,
      action({ action: 'prompt-build' }), expect.any(AbortSignal));
    expect(onPrompt).toHaveBeenLastCalledWith('AI:prompt-build', 'build', expect.any(AbortSignal));
    expect(onPrepare).not.toHaveBeenCalledWith('preview', expect.any(Function));
  });

  it('locks a restart only if the daemon turns out to need the agent after all', async () => {
    capable();
    Object.assign(state.preview, { generation: 1, canRestart: true });
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const answer = hang();
    let finishHandoff!: () => void;
    onPrompt.mockImplementationOnce(() => new Promise<void>((resolve) => { finishHandoff = resolve; }));
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      action({ action: 'prompt-preview' }), expect.any(AbortSignal));
    expect(onPrepare).not.toHaveBeenCalled();
    await act(async () => { answer({ status: structuredClone(state), prompt: 'AI:prompt-preview' }); });
    expect(onPrepare).toHaveBeenCalledWith('preview', expect.any(Function));
    expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview', expect.any(AbortSignal));
    expect(release).not.toHaveBeenCalled();
    await act(async () => { finishHandoff(); });
    expect(release).toHaveBeenCalledOnce();
  });

  it('releases the lock when the agent restores the draft', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    onPrompt.mockResolvedValueOnce('restore-draft');
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
    expect(onPrompt).toHaveBeenCalledOnce();
    expect(onPrepare).toHaveBeenCalledWith('preview', expect.any(Function));
    expect(release).toHaveBeenCalledOnce();
  });

  it('aborts a preparation that never answers so no late prompt reaches the agent', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const answer = hang();
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    expect(onPrepare).toHaveBeenCalledWith('preview', expect.any(Function));
    await act(async () => { await vi.advanceTimersByTimeAsync(PREPARATION_TIMEOUT_MS - 1); });
    expect(release).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(release).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith('Preparation has not completed. Check the conversation before trying again.');
    await act(async () => { answer({ status: structuredClone(state), prompt: 'AI:prompt-preview' }); });
    expect(onPrompt).not.toHaveBeenCalled();
  });

  it('restores the previous preview state when the conversation stops an unanswered start', async () => {
    capable();
    const release = vi.fn();
    let cancelStart!: () => void;
    const onPrepare = vi.fn((_action, cancel: () => void) => {
      cancelStart = cancel;
      return release;
    });
    const answer = hang();
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    expect(onPrepare).toHaveBeenCalledOnce();
    const trigger = screen.getByRole('button', { name: 'Developer tools' });
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'starting');

    await act(async () => { cancelStart(); });
    await settle();
    expect(requestDeveloperTools).toHaveBeenCalledWith('task', 'conversation', undefined,
      action({ action: 'prompt-preview' }), expect.objectContaining({ aborted: true }));
    expect(release).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(onPrompt).not.toHaveBeenCalled();
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'none');
  });

  it('stops a pending first preview by naming its own attempt and ending the chat turn', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const onStopDevelopmentConversation = vi.fn();
    // The preparation never answers, but the fenced Stop does: the daemon can
    // drop an attempt it has not accepted yet.
    let answer!: (value: DeveloperToolsResponse) => void;
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action, signal) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'stop') {
        return { status: { ...structuredClone(state), preview: { ...state.preview, state: 'stopped', generation: 0 } } };
      }
      return await new Promise<DeveloperToolsResponse>((resolve, reject) => {
        answer = resolve;
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    viewWithLock(onPrepare, onStopDevelopmentConversation); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    menu();
    const stop = screen.getByRole('menuitem', { name: 'Stop' });
    expect(stop).toBeEnabled();

    fireEvent.click(stop);
    await settle();
    const request = vi.mocked(requestDeveloperTools).mock.calls
      .find(([, , , action]) => action?.action === 'prompt-preview')![4]!;
    expect(request.aborted).toBe(true);
    const prepared = vi.mocked(requestDeveloperTools).mock.calls
      .find(([, , , action]) => action?.action === 'prompt-preview')![3]!;
    const attemptId = (prepared as { attemptId?: string }).attemptId;
    expect(attemptId).toEqual(expect.any(String));
    // The Stop names the attempt the client created, so the daemon can drop
    // exactly this pending start and leave any other attempt alone.
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      { action: 'stop', attemptId }, expect.any(AbortSignal));
    expect(onStopDevelopmentConversation).toHaveBeenCalledWith('preview');
    expect(release).toHaveBeenCalledOnce();
    expect(onPrompt).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
    // The Stop request is in flight, so the dot passes through "stopping"
    // before the restored state settles.
    await settle();
    await settle();
    const trigger = screen.getByRole('button', { name: 'Developer tools' });
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'none');
    await act(async () => { answer({ status: structuredClone(state), prompt: 'AI:prompt-preview' }); });
    expect(onPrompt).not.toHaveBeenCalled();
  });

  it('ends the initiating conversation when Stop arrives after the preview prompt but before handoff', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const onStopDevelopmentConversation = vi.fn();
    let handoffSignal!: AbortSignal;
    let finishHandoff!: () => void;
    onPrompt.mockImplementationOnce((_prompt, _action, signal) => {
      handoffSignal = signal!;
      return new Promise<void>((resolve) => { finishHandoff = resolve; });
    });
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'prompt-preview') {
        Object.assign(state.preview, { state: 'starting', generation: 1, instanceId: 'preview-1' });
        return { status: structuredClone(state), prompt: 'AI:prompt-preview' };
      }
      if (action.action === 'stop') {
        Object.assign(state.preview, {
          state: 'stopped', url: null, pid: null, error: null, canRestart: false, generation: 0, instanceId: undefined,
        });
      }
      return { status: structuredClone(state) };
    });
    viewWithLock(onPrepare, onStopDevelopmentConversation); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
    expect(onPrompt).toHaveBeenCalledOnce();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stop' })); await settle();
    expect(handoffSignal.aborted).toBe(true);
    expect(onStopDevelopmentConversation).toHaveBeenCalledExactlyOnceWith('preview');
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      action({ action: 'stop', instanceId: 'preview-1' }), expect.any(AbortSignal));
    expect(release).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    await act(async () => { finishHandoff(); });
    await settle();
    expect(onError).not.toHaveBeenCalled();
    const trigger = screen.getByRole('button', { name: 'Developer tools' });
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'none');
  });

  it('ends the initiating conversation when Stop arrives after a compile prompt', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const onStopDevelopmentConversation = vi.fn();
    let handoffSignal!: AbortSignal;
    let finishHandoff!: () => void;
    onPrompt.mockImplementationOnce((_prompt, _action, signal) => {
      handoffSignal = signal!;
      return new Promise<void>((resolve) => { finishHandoff = resolve; });
    });
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'prompt-build') {
        state.build = {
          id: 'build', status: 'building', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
          sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null,
        };
        return { status: structuredClone(state), prompt: 'AI:prompt-build' };
      }
      if (action.action === 'stop-build') state.build = null;
      return { status: structuredClone(state) };
    });
    viewWithLock(onPrepare, onStopDevelopmentConversation); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
    expect(onPrompt).toHaveBeenCalledOnce();
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stop' })); await settle();
    expect(handoffSignal.aborted).toBe(true);
    expect(onStopDevelopmentConversation).toHaveBeenCalledExactlyOnceWith('build');
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      action({ action: 'stop-build' }), expect.any(AbortSignal));
    expect(release).toHaveBeenCalledOnce();
    await act(async () => { finishHandoff(); });
    await settle();
    menu();
    expect(screen.getByRole('menuitem', { name: /^Start compilation/ })).toBeEnabled();
  });

  it('does not let an explicit Stop poison the next preparation', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    const onStopDevelopmentConversation = vi.fn();
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'stop') {
        return { status: { ...structuredClone(state), preview: { ...state.preview, state: 'stopped', generation: 0 } } };
      }
      return await new Promise<DeveloperToolsResponse>(() => {});
    });
    viewWithLock(onPrepare, onStopDevelopmentConversation); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Stop' })); await settle();
    // Stopping a pending preparation also ends the chat turn that is waiting
    // for its prompt, so the agent never receives a start it cannot own.
    expect(onStopDevelopmentConversation).toHaveBeenCalledExactlyOnceWith('preview');
    expect(release).toHaveBeenCalledOnce();

    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'prompt-preview') {
        Object.assign(state.preview, { state: 'running', url: 'http://127.0.0.1:5173/', generation: 1 });
        return { status: structuredClone(state), prompt: 'AI:prompt-preview' };
      }
      return { status: structuredClone(state) };
    });
    onPrompt.mockResolvedValueOnce(undefined);
    menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
    expect(onPrompt).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('restores the previous preview state when the conversation stops a handoff before the run starts', async () => {
    capable();
    const release = vi.fn();
    let cancelStart!: () => void;
    let handoffSignal!: AbortSignal;
    let finishHandoff!: () => void;
    const onPrepare = vi.fn((_action, cancel: () => void) => {
      cancelStart = cancel;
      return release;
    });
    const answer = hang();
    onPrompt.mockImplementationOnce((_prompt, _action, signal) => {
      handoffSignal = signal!;
      return new Promise<void>((resolve) => { finishHandoff = resolve; });
    });
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    await act(async () => { answer({ status: structuredClone(state), prompt: 'AI:prompt-preview' }); });
    expect(onPrompt).toHaveBeenCalledWith('AI:prompt-preview', 'preview', handoffSignal);
    const trigger = screen.getByRole('button', { name: 'Developer tools' });
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'starting');

    await act(async () => { cancelStart(); });
    await settle();
    expect(handoffSignal.aborted).toBe(true);
    expect(release).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'none');

    await act(async () => { finishHandoff(); });
    await settle();
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'none');
  });

  it('cancels an observed start when Stop arrives after the handoff has resolved', async () => {
    capable();
    const release = vi.fn();
    let cancelStart!: () => void;
    let finishHandoff!: () => void;
    const onPrepare = vi.fn((_action, cancel: () => void) => {
      cancelStart = cancel;
      return release;
    });
    onPrompt.mockImplementationOnce(() => new Promise<void>((resolve) => { finishHandoff = resolve; }));
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'prompt-preview') {
        Object.assign(state.preview, { state: 'starting', generation: 1, instanceId: 'preview-1' });
        return { status: structuredClone(state), prompt: 'AI:prompt-preview' };
      }
      Object.assign(state.preview, {
        state: 'stopped', url: null, pid: null, error: null, canRestart: false, generation: 0, instanceId: undefined,
      });
      return { status: structuredClone(state) };
    });
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' })); await settle();
    expect(onPrompt).toHaveBeenCalledOnce();
    const trigger = screen.getByRole('button', { name: 'Developer tools' });
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'starting');

    await act(async () => { finishHandoff(); });
    await act(async () => { cancelStart(); });
    await settle();
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      action({ action: 'stop', instanceId: 'preview-1', conversationStop: true }), expect.any(AbortSignal));
    expect(release).toHaveBeenCalledOnce();
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'none');
  });

  it('cancels an observed compile when Stop arrives after the handoff has resolved', async () => {
    capable();
    const release = vi.fn();
    let cancelCompile!: () => void;
    let finishHandoff!: () => void;
    const onPrepare = vi.fn((_action, cancel: () => void) => {
      cancelCompile = cancel;
      return release;
    });
    onPrompt.mockImplementationOnce(() => new Promise<void>((resolve) => { finishHandoff = resolve; }));
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'prompt-build') {
        state.build = {
          id: 'build', status: 'building', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
          sourceDigest: null, outputDigest: null, startedAt: Date.now(), completedAt: null, error: null,
        };
        return { status: structuredClone(state), prompt: 'AI:prompt-build' };
      }
      state.build = null;
      return { status: structuredClone(state) };
    });
    viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ })); await settle();
    expect(onPrompt).toHaveBeenCalledOnce();
    const trigger = screen.getByRole('button', { name: 'Developer tools' });
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'building');

    await act(async () => { finishHandoff(); });
    await act(async () => { cancelCompile(); });
    await settle();
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      action({ action: 'stop-build', conversationStop: true }), expect.any(AbortSignal));
    expect(release).toHaveBeenCalledOnce();
    expect(trigger.querySelector('[data-status]')).toHaveAttribute('data-status', 'none');
  });

  it('releases the lock when the conversation changes mid-preparation', async () => {
    capable();
    const release = vi.fn();
    const onPrepare = vi.fn(() => release);
    hang();
    const mounted = viewWithLock(onPrepare); await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    expect(onPrepare).toHaveBeenCalledWith('preview', expect.any(Function));
    mounted.unmount();
    await settle();
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('Vue preview from an agent turn', () => {
  function agentView(streaming: boolean, vue = true) {
    return <DeveloperToolsMenu taskId="task" conversationId="agent-preview" streaming={streaming}
      assumedCapabilities={vue} onPrompt={onPrompt} onOpenPreview={onOpenPreview}
      onOpenBuild={onOpenBuild} onError={onError} />;
  }
  const ready = () => Object.assign(state.preview, {
    state: 'running', url: 'http://localhost:5173/spaces/B2-086', generation: 1,
  });

  it('opens a newly running service once while the agent is working, without a menu click', async () => {
    const ui = render(agentView(false));
    await settle();
    ui.rerender(agentView(true));
    await settle();
    Object.assign(state.preview, { state: 'starting', generation: 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(onOpenPreview).not.toHaveBeenCalled();
    ready();
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(onOpenPreview).toHaveBeenCalledWith(state.preview.url);
    ui.rerender(agentView(false));
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(onOpenPreview).toHaveBeenCalledTimes(1);
  });

  it('checks for a fast launch on completion but leaves old previews and non-Vue tasks alone', async () => {
    const ui = render(agentView(false));
    await settle();
    ui.rerender(agentView(true));
    await settle();
    ready();
    ui.rerender(agentView(false));
    await settle();
    expect(onOpenPreview).toHaveBeenCalledWith(state.preview.url);
    ui.unmount();
    const reopened = render(agentView(true));
    await settle();
    reopened.rerender(agentView(false));
    await settle();
    reopened.rerender(agentView(true, false));
    state.preview.generation++;
    await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
    expect(onOpenPreview).toHaveBeenCalledTimes(1);
  });
});

describe('a new turn taking over a preparation', () => {
  const capable = () => { state.capabilities = { preview: true, build: true, service: false, checkoutPending: false }; };

  /** A preparation that never answers; a fenced Stop does answer. */
  function hangPreparation() {
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action, signal) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'stop' || action.action === 'stop-build') {
        return { status: structuredClone(state) };
      }
      return await new Promise<DeveloperToolsResponse>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
  }

  function mount(onPrepare?: (action: 'preview' | 'build', cancel: () => void) => () => void) {
    const activity = createRef<DeveloperToolsActivityHandle>();
    render(<DeveloperToolsMenu taskId="task" conversationId="conversation" streaming={false}
      activityRef={activity} onPrepare={onPrepare} onPrompt={onPrompt} onOpenPreview={onOpenPreview}
      onOpenBuild={onOpenBuild} onError={onError} />);
    return activity;
  }

  const dot = () => screen.getByRole('button', { name: 'Developer tools' }).querySelector('[data-status]');

  it('cancels a preview that has not started and names the attempt it withdraws', async () => {
    capable();
    const release = vi.fn();
    hangPreparation();
    const activity = mount(() => release);
    await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    expect(dot()).toHaveAttribute('data-status', 'starting');
    const prepared = vi.mocked(requestDeveloperTools).mock.calls
      .find(([, , , action]) => action?.action === 'prompt-preview')![3]!;
    const attemptId = (prepared as { attemptId?: string }).attemptId;

    await act(async () => { activity.current!.cancel(); });
    await settle();

    const request = vi.mocked(requestDeveloperTools).mock.calls
      .find(([, , , action]) => action?.action === 'prompt-preview')![4]!;
    expect(request.aborted).toBe(true);
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      { action: 'stop', attemptId, conversationStop: true }, expect.any(AbortSignal));
    expect(release).toHaveBeenCalledOnce();
    expect(onPrompt).not.toHaveBeenCalled();
    expect(dot()).toHaveAttribute('data-status', 'none');
  });

  it('leaves a preview alone once the daemon reports it past the spawn boundary', async () => {
    capable();
    const release = vi.fn();
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'prompt-preview') {
        return {
          status: {
            ...structuredClone(state),
            preview: {
              ...state.preview, state: 'starting', generation: 1,
              attemptId: (action as { attemptId?: string }).attemptId, launchStarted: true,
            },
          },
          prompt: 'AI:prompt-preview',
        };
      }
      return { status: structuredClone(state) };
    });
    const activity = mount(() => release);
    await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    await settle();
    expect(onPrompt).toHaveBeenCalledOnce();

    await act(async () => { activity.current!.cancel(); });
    await settle();

    expect(vi.mocked(requestDeveloperTools).mock.calls
      .some(([, , , action]) => action?.action === 'stop' || action?.action === 'stop-build')).toBe(false);
    expect(dot()).toHaveAttribute('data-status', 'starting');
  });

  it('always cancels a pending compile before the daemon has named a build', async () => {
    capable();
    const release = vi.fn();
    hangPreparation();
    const activity = mount(() => release);
    await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: /^Start compilation/ }));
    expect(dot()).toHaveAttribute('data-status', 'building');
    const prepared = vi.mocked(requestDeveloperTools).mock.calls
      .find(([, , , action]) => action?.action === 'prompt-build')![3]!;
    // A compile has no client-owned id: its receipt is the daemon's build id,
    // which this hanging request has not reported yet.
    expect(prepared).not.toHaveProperty('buildId');

    await act(async () => { activity.current!.cancel(); });
    await settle();

    const request = vi.mocked(requestDeveloperTools).mock.calls
      .find(([, , , action]) => action?.action === 'prompt-build')![4]!;
    expect(request.aborted).toBe(true);
    expect(requestDeveloperTools).toHaveBeenLastCalledWith('task', 'conversation', undefined,
      { action: 'stop-build', conversationStop: true }, expect.any(AbortSignal));
    expect(release).toHaveBeenCalledOnce();
    expect(onPrompt).not.toHaveBeenCalled();
    expect(dot()).toHaveAttribute('data-status', 'none');
  });

  it('keeps the build slot when a preview action answers without build data', async () => {
    capable();
    state.build = {
      id: 'build', status: 'ready', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
      sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: null,
    };
    state.buildOutput = 'ready';
    state.artifactPresent = true;
    state.artifactFile = 'preview-dist/index.html';
    vi.mocked(requestDeveloperTools).mockImplementation(async (_task, _conversation, _workspace, action) => {
      if (!action) return { status: structuredClone(state) };
      if (action.action === 'prompt-preview') {
        return {
          status: {
            ...structuredClone(state),
            build: null,
            preview: { ...state.preview, state: 'running', url: 'http://127.0.0.1:5173/', generation: 1 },
          },
        };
      }
      return { status: structuredClone(state) };
    });
    mount();
    await settle(); menu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Start' }));
    await settle();

    menu();
    const build = within(screen.getByRole('region', { name: 'Compiled delivery' }));
    expect(build.getByRole('menuitem', { name: 'Compiled artifact' })).toBeEnabled();
    expect(build.getByRole('status')).toHaveTextContent('Compiled');
  });

  it('lets an in-progress action win the status dot over a failure', async () => {
    const blinking = ['starting', 'building'];
    capable();
    state.build = {
      id: 'build', status: 'failed', sourceFile: 'index.html', outputFile: 'preview-dist/index.html',
      sourceDigest: null, outputDigest: null, startedAt: 1, completedAt: 2, error: 'boom',
    };
    Object.assign(state.preview, { state: 'starting', generation: 1 });
    mount();
    await settle();
    expect(blinking).toContain(dot()?.getAttribute('data-status'));

    state.preview.state = 'failed';
    state.build = { ...state.build!, status: 'building', completedAt: null, error: null };
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(blinking).toContain(dot()?.getAttribute('data-status'));
  });
});
