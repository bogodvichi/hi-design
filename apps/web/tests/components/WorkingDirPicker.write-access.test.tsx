// @vitest-environment jsdom

// Designating a working directory is the user asking the agent to work in it,
// so the picker exposes write access as an explicit toggle: "allow writes"
// for a linked folder that is still read-only, and "read-only again" for one
// that is writable. Hosts that cannot change access (the Home composer, which
// picks a folder before a project exists) omit the callbacks and get neither
// row.

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { WorkingDirPicker } from '../../src/components/WorkingDirPicker';
import { I18nProvider } from '../../src/i18n';
import type { Locale } from '../../src/i18n/types';

afterEach(() => {
  cleanup();
});

const LINKED_DIR = '/Users/dev/linked';

function renderPicker(overrides: Partial<ComponentProps<typeof WorkingDirPicker>> = {}) {
  const props: ComponentProps<typeof WorkingDirPicker> = {
    workingDir: LINKED_DIR,
    recentDirs: [],
    onPickDirectory: vi.fn(),
    onSelectRecent: vi.fn(),
    ...overrides,
  };
  const view = render(
    <I18nProvider initial={'en' as Locale}>
      <WorkingDirPicker {...props} />
    </I18nProvider>,
  );
  return { props, ...view };
}

function openPanel() {
  fireEvent.click(screen.getByTestId('working-dir-trigger'));
}

describe('WorkingDirPicker write access', () => {
  it('offers to allow writes only for a linked folder that is still read-only', () => {
    renderPicker({ onAuthorizeWrite: vi.fn(), onRevokeWrite: vi.fn() });
    openPanel();
    expect(screen.getByTestId('working-dir-write-allow')).toHaveTextContent(
      'Let the agent write in this folder',
    );
    expect(screen.queryByTestId('working-dir-write-revoke')).toBeNull();
    expect(screen.getByTestId('working-dir-picker')).not.toHaveAttribute('data-writable');
  });

  it('offers to return a writable linked folder to read-only', () => {
    renderPicker({ writable: true, onAuthorizeWrite: vi.fn(), onRevokeWrite: vi.fn() });
    openPanel();
    expect(screen.getByTestId('working-dir-write-revoke')).toHaveTextContent(
      'Make this folder read-only again',
    );
    expect(screen.queryByTestId('working-dir-write-allow')).toBeNull();
    expect(screen.getByTestId('working-dir-picker')).toHaveAttribute('data-writable', 'true');
  });

  it('asks the host to authorize writes and closes the panel', () => {
    const onAuthorizeWrite = vi.fn();
    renderPicker({ onAuthorizeWrite });
    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-write-allow'));
    expect(onAuthorizeWrite).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('working-dir-panel')).toBeNull();
  });

  it('asks the host to revoke writes and closes the panel', () => {
    const onRevokeWrite = vi.fn();
    renderPicker({ writable: true, onRevokeWrite });
    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-write-revoke'));
    expect(onRevokeWrite).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('working-dir-panel')).toBeNull();
  });

  it('offers no access rows when the host cannot change access', () => {
    renderPicker();
    openPanel();
    expect(screen.queryByTestId('working-dir-write-allow')).toBeNull();
    expect(screen.queryByTestId('working-dir-write-revoke')).toBeNull();
  });

  it('offers no access rows when no folder is linked', () => {
    renderPicker({ workingDir: null, onAuthorizeWrite: vi.fn(), onRevokeWrite: vi.fn() });
    openPanel();
    expect(screen.queryByTestId('working-dir-write-allow')).toBeNull();
    expect(screen.queryByTestId('working-dir-write-revoke')).toBeNull();
  });
});
