// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { ChatComposer } from '../../src/components/ChatComposer';
import { composerText, flushMounts, pressEnter, typeInComposer } from '../helpers/lexical-composer';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const composer = (props: Partial<ComponentProps<typeof ChatComposer>>) => (
  <ChatComposer
    projectId="project-1"
    projectFiles={[]}
    streaming={false}
    onEnsureProject={async () => 'project-1'}
    onSend={vi.fn()}
    onStop={vi.fn()}
    {...props}
  />
);

it('shows the reuse hint over the open file without seeding a draft', async () => {
  const activeWorkspaceContext = { id: 'file:index.html', kind: 'file', label: 'index.html', path: 'index.html' } as const;
  const { container, rerender } = render(composer({ activeWorkspaceContext, showReuseHint: true }));
  await flushMounts();
  const hint = () => container.querySelector('.composer-input-placeholder')?.textContent;
  expect(hint()).toMatch(/What would you like to change in this template|想在这个模板上做哪些修改/);
  expect(composerText().trim()).toBe('');
  rerender(composer({ activeWorkspaceContext }));
  expect(hint()).toContain('index.html');
});

it('overlays the preparation status on the editor and blocks sending', async () => {
  const onSend = vi.fn();
  const { container } = render(composer({
    initialDraft: 'Keep this follow-up',
    sendDisabled: true,
    composerStatus: '正在准备启动预览服务...',
    onSend,
  }));
  await flushMounts();

  const status = screen.getByTestId('composer-status');
  expect(status.textContent).toBe('正在准备启动预览服务...');
  expect(status.getAttribute('role')).toBe('status');
  // The status takes over the editor's own origin instead of pushing it down.
  expect(container.querySelector('[data-composer-surface-part="editor"]')?.contains(status)).toBe(true);
  expect((screen.getByTestId('chat-send') as HTMLButtonElement).disabled).toBe(true);

  pressEnter();
  expect(onSend).not.toHaveBeenCalled();
});

it('locks the editor and hides the draft behind the preparation status', async () => {
  const { container } = render(composer({
    initialDraft: 'Keep this follow-up',
    sendDisabled: true,
    composerStatus: '正在准备编译成果物...',
  }));
  await flushMounts();

  expect(container.querySelector('.composer-input-editor')?.getAttribute('aria-disabled')).toBe('true');
  expect(container.querySelector('.composer-editable')?.getAttribute('contenteditable')).toBe('false');
  // The wrapper modifier hides the editor's text (CSS-module rules are not
  // applied under jsdom, so the class is what the test can see).
  expect(screen.getByTestId('composer-status').parentElement?.className).toContain('preparing');
  // Locking never touches the draft itself.
  expect(composerText()).toBe('Keep this follow-up');
});

it('hides the empty-state placeholder while preparing', async () => {
  const { container } = render(composer({
    sendDisabled: true,
    composerStatus: '正在准备启动预览服务...',
  }));
  await flushMounts();

  const placeholder = container.querySelector('.composer-input-editor .composer-input-placeholder');
  const editable = screen.getByTestId('chat-composer-input');
  expect(placeholder?.textContent).toBe(editable.getAttribute('aria-placeholder'));
  expect(placeholder?.textContent).toBeTruthy();
  expect(screen.getByTestId('composer-status').parentElement?.className).toContain('preparing');
});

it('renders no status row when nothing is being prepared', async () => {
  render(composer({ initialDraft: 'Keep this follow-up' }));
  await flushMounts();

  expect(screen.queryByTestId('composer-status')).toBeNull();
});

it('closes an open mention listbox when a preparation starts and restores the editor afterwards', async () => {
  const props = { initialDraft: 'Keep this follow-up', sendDisabled: true };
  const { container, rerender } = render(composer(props));
  await flushMounts();

  typeInComposer('Keep this follow-up @');
  expect(screen.getByTestId('mention-popover')).toBeTruthy();
  expect(document.getElementById('mention-listbox')).toBeTruthy();

  rerender(composer({ ...props, composerStatus: '正在准备启动预览服务...' }));
  await flushMounts();
  expect(screen.queryByTestId('mention-popover')).toBeNull();
  expect(screen.getByTestId('composer-status')).toBeTruthy();
  expect(container.querySelector('.composer-editable')?.getAttribute('contenteditable')).toBe('false');

  // Leaving the preparation restores the editor; the stale trigger must not
  // reopen the listbox on its own.
  rerender(composer(props));
  await flushMounts();
  expect(screen.queryByTestId('composer-status')).toBeNull();
  expect(screen.queryByTestId('mention-popover')).toBeNull();
  expect(container.querySelector('.composer-editable')?.getAttribute('contenteditable')).toBe('true');
  expect(composerText()).toBe('Keep this follow-up @');
});
