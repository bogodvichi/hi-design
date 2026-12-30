// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatPane } from '../../src/components/ChatPane';
import { I18nProvider } from '../../src/i18n';
import { VISUAL_STABILITY_STORAGE_KEY } from '../../src/utils/visualStability';
import { pressEnter } from '../helpers/lexical-composer';

afterEach(() => {
  cleanup();
  localStorage.removeItem(VISUAL_STABILITY_STORAGE_KEY);
});

it('updates suggestions on task and conversation changes without sending ghost text', () => {
  localStorage.setItem(VISUAL_STABILITY_STORAGE_KEY, '1');
  const onSend = vi.fn();
  const pane = (extra: Partial<React.ComponentProps<typeof ChatPane>>) => (
    <I18nProvider initial="zh-CN">
      <ChatPane taskName="门禁" projectId="task" projectFiles={[]} onEnsureProject={async () => 'task'}
        streaming={false} error={null} messages={[]} conversations={[]} activeConversationId="one"
        onSend={onSend} onStop={vi.fn()} onSelectConversation={vi.fn()} onDeleteConversation={vi.fn()} {...extra} />
    </I18nProvider>
  );
  const { rerender } = render(pane({}));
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
