// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { WorkingDirPicker } from '../../src/components/WorkingDirPicker';
import { I18nProvider } from '../../src/i18n';
import type { Locale } from '../../src/i18n/types';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const LINKED_DIR = '/Users/dev/linked';

function renderPicker(
  overrides: Partial<ComponentProps<typeof WorkingDirPicker>> = {},
  platform = 'Win32',
) {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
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

describe('WorkingDirPicker menu', () => {
  it.each(['MacIntel', 'Win32', 'Linux x86_64'])('only offers folder actions on %s', (platform) => {
    renderPicker({ onClear: vi.fn() }, platform);
    openPanel();

    expect(screen.getAllByRole('menuitem')).toHaveLength(3);
    expect(screen.getByTestId('working-dir-pick')).toBeVisible();
    expect(screen.getByTestId('working-dir-recent')).toBeVisible();
    expect(screen.getByTestId('working-dir-clear')).toBeVisible();
  });

  it('only offers choosing a folder or using recents when no folder is linked', () => {
    renderPicker({ workingDir: null, onClear: vi.fn() });
    openPanel();
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
    expect(screen.getByTestId('working-dir-pick')).toBeVisible();
    expect(screen.getByTestId('working-dir-recent')).toBeVisible();
  });

  it('closes the open panel when focus moves into the preview iframe', () => {
    renderPicker({ recentDirs: ['/Users/dev/other'] });
    openPanel();
    fireEvent.click(screen.getByTestId('working-dir-recent'));
    expect(screen.getByTestId('working-dir-pick')).toBeVisible();
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);
    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      get: () => iframe,
    });
    try {
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
    } finally {
      delete (document as unknown as { activeElement?: Element }).activeElement;
      iframe.remove();
    }
    expect(screen.queryByTestId('working-dir-pick')).toBeNull();
  });
});
