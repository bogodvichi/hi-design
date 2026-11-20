// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../../src/i18n';
import { TabLauncherMenu } from '../../../src/components/workspace/TabLauncherMenu';
import { buildLauncherActions } from '../../../src/components/workspace/tab-launcher';
import type { ProjectFile } from '../../../src/types';

const scrollDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  if (scrollDescriptor) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scrollDescriptor);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
});

function renderMenu(files: ProjectFile[] = []) {
  const anchor = document.createElement('button');
  document.body.append(anchor);
  const onClose = vi.fn();
  const createBrowser = vi.fn();
  const launcherContext = { projectId: 'task-1', openTab: vi.fn(), createBrowser };
  render(
    <I18nProvider initial="en">
      <TabLauncherMenu anchor={anchor} files={files} openTabNames={[]} actions={buildLauncherActions(launcherContext)}
        launcherContext={launcherContext}
        onOpenFile={vi.fn()} onClose={onClose} />
      <button onPointerDown={(event) => event.stopPropagation()}>Outside control</button>
    </I18nProvider>,
  );
  return { anchor, onClose, createBrowser };
}

it('dismisses on an outside pointer even when the target stops propagation', () => {
  const { anchor, onClose } = renderMenu();
  fireEvent.pointerDown(screen.getByRole('button', { name: 'New Browser' }));
  fireEvent.pointerDown(anchor);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.pointerDown(screen.getByText('Outside control'));
  expect(onClose).toHaveBeenCalledOnce();
});

it('dismisses when focus enters an outside preview iframe', () => {
  const { onClose } = renderMenu();
  const preview = document.createElement('iframe');
  document.body.append(preview);
  preview.focus();
  expect(document.activeElement).toBe(preview);
  fireEvent.blur(window);
  expect(onClose).toHaveBeenCalled();
});

it('dismisses with Escape', () => {
  const { onClose } = renderMenu();
  fireEvent.keyDown(screen.getByTestId('tab-launcher-menu'), { key: 'Escape' });
  expect(onClose).toHaveBeenCalledOnce();
});

it('shows only create actions for an empty task and focuses the first action', () => {
  const { createBrowser, onClose } = renderMenu();
  expect(screen.queryByTestId('tab-launcher-search')).toBeNull();
  expect(screen.queryByTestId('tab-launcher-empty')).toBeNull();
  expect(screen.queryByText('Design Files')).toBeNull();
  const action = screen.getByRole('button', { name: 'New Browser' });
  expect(document.activeElement).toBe(action);
  fireEvent.click(action);
  expect(createBrowser).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

it('keeps search and its no-match message when the task contains files', () => {
  renderMenu([{ name: 'cover.html', path: 'cover.html', type: 'file', size: 1, mtime: 1, kind: 'html', mime: 'text/html' }]);
  const search = screen.getByTestId('tab-launcher-search');
  expect(document.activeElement).toBe(search);
  expect(screen.getByTestId('tab-launcher-result').textContent).toContain('cover.html');
  expect(screen.queryByTestId('tab-launcher-empty')).toBeNull();
  fireEvent.change(search, { target: { value: 'no-such-file' } });
  expect(screen.queryByTestId('tab-launcher-result')).toBeNull();
  expect(screen.getByTestId('tab-launcher-empty')).toBeTruthy();
});
