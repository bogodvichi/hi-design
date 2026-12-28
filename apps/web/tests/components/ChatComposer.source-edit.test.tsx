// @vitest-environment jsdom

import { createRef, act } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { ChatComposer, type ChatComposerHandle } from '../../src/components/ChatComposer';
import { I18nProvider } from '../../src/i18n';
import { flushMounts } from '../helpers/lexical-composer';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderComposer(onSend = vi.fn()) {
  const composerRef = createRef<ChatComposerHandle>();
  render(
    <I18nProvider initial="zh-CN">
      <ChatComposer
        ref={composerRef}
        projectId="project-1"
        projectFiles={[]}
        streaming={false}
        onEnsureProject={async () => 'project-1'}
        onSend={onSend}
        onStop={vi.fn()}
        draftStorageKey="test:source-edit-composer"
      />
    </I18nProvider>,
  );
  return composerRef;
}

it('consumes the source-sync presentation card on the next send only', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  const onSend = vi.fn();
  const composerRef = renderComposer(onSend);
  await flushMounts();

  act(() => {
    composerRef.current?.setDraft('Sync manual preview edits', {
      actionCard: 'source-edit',
    });
  });
  await flushMounts();
  fireEvent.click(screen.getByTestId('chat-send'));

  await act(async () => {
    await Promise.resolve();
  });
  expect(onSend).toHaveBeenCalledTimes(1);
  expect(onSend.mock.calls[0]?.[0]).toBe('Sync manual preview edits');
  expect(onSend.mock.calls[0]?.[3]).toMatchObject({ actionCard: 'source-edit' });

  await flushMounts();
  await act(async () => {
    composerRef.current?.setDraft('Follow-up message');
  });
  await flushMounts();
  fireEvent.click(screen.getByTestId('chat-send'));

  await act(async () => {
    await Promise.resolve();
  });
  expect(onSend).toHaveBeenCalledTimes(2);
  expect(onSend.mock.calls[1]?.[3]?.actionCard).toBeUndefined();
});
