// @vitest-environment jsdom

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatPane } from '../../src/components/ChatPane';
import { I18nProvider } from '../../src/i18n';
import { VISUAL_STABILITY_STORAGE_KEY } from '../../src/utils/visualStability';
import { composerText, pressEnter, typeInComposer } from '../helpers/lexical-composer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

function renderPane(extra: Partial<React.ComponentProps<typeof ChatPane>> = {}) {
  localStorage.setItem(VISUAL_STABILITY_STORAGE_KEY, '1');
  const onSend = vi.fn();
  const pane = (extra: Partial<React.ComponentProps<typeof ChatPane>>) => (
    <I18nProvider initial="zh-CN">
      <ChatPane taskName="门禁" projectId="task" projectFiles={[]} onEnsureProject={async () => 'task'}
        streaming={false} error={null} messages={[]} conversations={[]} activeConversationId="one"
        onSend={onSend} onStop={vi.fn()} onSelectConversation={vi.fn()} onDeleteConversation={vi.fn()} {...extra} />
    </I18nProvider>
  );
  return { ...render(pane(extra)), pane, onSend };
}

it('updates suggestions on task and conversation changes without sending ghost text', () => {
  const { rerender, pane, onSend } = renderPane();
  const suggestion = () => screen.queryByTestId('home-hero-carousel');
  expect(suggestion()).toHaveTextContent('【门禁】');
  const messages = [{ id: 'reply', role: 'assistant' as const, content: '已完成竞品调研' }];
  rerender(pane({ messages, streaming: true }));
  expect(suggestion()).toBeNull();
  rerender(pane({ messages }));
  expect(suggestion()).toHaveTextContent('竞品功能对比表');
  pressEnter();
  expect(onSend).not.toHaveBeenCalled();
  rerender(pane({ messages, activeConversationId: 'two', messagesConversationId: 'one' }));
  expect(suggestion()).toBeNull();
  rerender(pane({ taskName: '新建任务 1', activeConversationId: 'two' }));
  expect(suggestion()).toHaveTextContent('视频巡检');
  rerender(pane({ taskName: '新建任务 1', irdmsProjectName: 'huiV2.6.1', activeConversationId: 'two' }));
  expect(suggestion()).toHaveTextContent('【huiV2.6.1】');
});

const completed = {
  messagesConversationId: 'one',
  messages: [
    { id: 'goal', role: 'user' as const, content: '分析门禁竞品' },
    { id: 'result', role: 'assistant' as const, content: '已完成竞品调研', runStatus: 'succeeded' as const },
  ],
};
const ai = ['设计断网时的开门流程', '补充离线记录同步规则', '制作重连异常状态图'];

it('shows local suggestions first, then the current turn’s AI suggestions without enabling empty send', async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn(async (url: RequestInfo | URL) => String(url).endsWith('/suggestions')
    ? Response.json({ suggestions: ai }) : new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetchMock);
  const { onSend } = renderPane(completed);
  expect(screen.getByTestId('home-hero-carousel')).toHaveTextContent('竞品功能对比表');
  await act(async () => { await vi.advanceTimersByTimeAsync(349); });
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/suggestions'))).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(screen.getByTestId('home-hero-carousel')).toHaveTextContent(ai[0]!);
  expect(fetchMock).toHaveBeenCalledWith('/api/projects/task/conversations/one/suggestions',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ locale: 'zh-CN', latestMessageId: 'result' }) }));
  pressEnter();
  expect(onSend).not.toHaveBeenCalled();
});

it('discards a late answer after switching conversations and keeps the new local fallback on failure', async () => {
  vi.useFakeTimers();
  let resolveFirst!: (response: Response) => void;
  const first = new Promise<Response>(resolve => { resolveFirst = resolve; });
  const requests: RequestInit[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!url.endsWith('/suggestions')) return new Response(null, { status: 404 });
    requests.push(init);
    return requests.length === 1 ? first : Response.json({ suggestions: [] });
  });
  const { pane, rerender } = renderPane(completed);
  await act(async () => { await vi.advanceTimersByTimeAsync(350); });
  rerender(pane({ ...completed, activeConversationId: 'two', messagesConversationId: 'two' }));
  expect(requests[0]?.signal?.aborted).toBe(true);
  await act(async () => {
    resolveFirst(Response.json({ suggestions: ai }));
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(requests).toHaveLength(2);
  expect(screen.getByTestId('home-hero-carousel')).toHaveTextContent('竞品功能对比表');
});

it('does not request AI for an empty, streaming, read-only or drafted conversation', async () => {
  vi.useFakeTimers();
  const fetchMock = vi.fn(async (_url: string) => new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetchMock);
  const { pane, rerender } = renderPane({ messagesConversationId: 'one' });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  rerender(pane({ ...completed, streaming: true }));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  rerender(pane({ ...completed, viewerOnly: true }));
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  rerender(pane(completed));
  typeInComposer('我自己的草稿');
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(composerText()).toBe('我自己的草稿');
  expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/suggestions'))).toBe(false);
});

it('keeps rotating local suggestions and cancels a stalled request after 18 seconds', async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!url.endsWith('/suggestions')) return new Response(null, { status: 404 });
    signal = init.signal!;
    return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(new Error('timeout'))));
  });
  renderPane(completed);
  await act(async () => { await vi.advanceTimersByTimeAsync(350 + 17_999); });
  expect(signal?.aborted).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(signal?.aborted).toBe(true);
  expect(screen.getByTestId('home-hero-carousel')).toHaveTextContent('竞品功能对比表');
});
