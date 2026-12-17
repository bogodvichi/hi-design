// @vitest-environment jsdom

// Sharing belongs to the development-tools browser alone: it previews the
// task's running service, so it keeps the share entry. An ordinary built-in
// browser tab never offers it, whatever the task directory holds.

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ComponentProps } from 'react';
import { installMockOpenDesignHost } from '@open-design/host/testing';

import { DesignBrowserPanel } from '../../src/components/DesignBrowserPanel';
import { DEVELOPMENT_PREVIEW_TAB_ID } from '../../src/components/design-browser-tools';

let restoreHost: (() => void) | null = null;

beforeEach(() => {
  window.localStorage.clear();
  restoreHost = installMockOpenDesignHost();
});

afterEach(() => {
  cleanup();
  restoreHost?.();
  restoreHost = null;
  window.localStorage.clear();
});

function renderBrowser(
  overrides: Partial<ComponentProps<typeof DesignBrowserPanel>> = {},
) {
  return render(
    <DesignBrowserPanel
      projectId="proj-share-button"
      initialTitle="Example"
      initialUrl="https://example.com"
      onOpenFile={() => {}}
      onRefreshFiles={() => {}}
      {...overrides}
    />,
  );
}

describe('built-in browser share button', () => {
  it('hides the share button on an ordinary browser tab', () => {
    const { container } = renderBrowser({ browserTabId: 'browser-1' });

    expect(container.querySelector('.db-share-button')).toBeNull();
  });

  it('hides the share button on a tab that reports no workspace id', () => {
    const { container } = renderBrowser();

    expect(container.querySelector('.db-share-button')).toBeNull();
  });

  it('keeps the share button on the development-tools browser', () => {
    const { container } = renderBrowser({ browserTabId: DEVELOPMENT_PREVIEW_TAB_ID });

    expect(container.querySelector('.db-share-button')).toBeTruthy();
  });
});
