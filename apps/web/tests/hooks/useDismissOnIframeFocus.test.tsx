// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useDismissOnIframeFocus } from '../../src/hooks/useDismissOnIframeFocus';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Menu({ onDismissed }: { onDismissed?: () => void } = {}) {
  const [open, setOpen] = useState(false);
  useDismissOnIframeFocus(open, () => {
    setOpen(false);
    onDismissed?.();
  });
  return (
    <div>
      <button type="button" onClick={() => setOpen((value) => !value)}>
        toggle
      </button>
      {open ? <div role="menu">menu</div> : null}
    </div>
  );
}

function withActiveElement(element: Element, run: () => void) {
  Object.defineProperty(document, 'activeElement', {
    configurable: true,
    get: () => element,
  });
  try {
    run();
  } finally {
    delete (document as unknown as { activeElement?: Element }).activeElement;
  }
}

function openMenu() {
  fireEvent.click(screen.getByText('toggle'));
  expect(screen.getByRole('menu')).toBeTruthy();
}

describe('useDismissOnIframeFocus', () => {
  it('dismisses when the window blurs with a preview iframe holding focus', () => {
    render(<Menu />);
    openMenu();
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);

    withActiveElement(iframe, () => {
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
    });

    expect(screen.queryByRole('menu')).toBeNull();
    iframe.remove();
  });

  it('stays open when the window blurs away from the iframe', () => {
    render(<Menu />);
    openMenu();

    withActiveElement(document.body, () => {
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
    });

    expect(screen.queryByRole('menu')).toBeTruthy();
  });

  it('detaches its blur listener once closed', () => {
    let dismissals = 0;
    render(<Menu onDismissed={() => { dismissals += 1; }} />);
    openMenu();
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);

    withActiveElement(iframe, () => {
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
    });

    expect(dismissals).toBe(1);
    iframe.remove();
  });
});
