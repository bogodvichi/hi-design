// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatComposer, type ChatComposerHandle } from '../../src/components/ChatComposer';
import { flushMounts } from '../helpers/lexical-composer';

afterEach(cleanup);

describe('ChatComposer standalone plugins panel', () => {
  it('closes the panel when focus moves into the preview iframe without stealing focus back', async () => {
    const ref = createRef<ChatComposerHandle>();
    render(
      <ChatComposer
        ref={ref}
        projectId="project-1"
        projectFiles={[]}
        streaming={false}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    await flushMounts();
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    const iframe = document.createElement('iframe');
    document.body.appendChild(iframe);

    try {
      opener.focus();
      act(() => {
        ref.current?.openPluginsPanel();
      });
      await waitFor(() => {
        expect(document.querySelector('.composer-plugins-standalone-popup')).toBeTruthy();
      });
      const focusSpy = vi.spyOn(opener, 'focus');
      Object.defineProperty(document, 'activeElement', {
        configurable: true,
        get: () => iframe,
      });

      act(() => {
        window.dispatchEvent(new Event('blur'));
      });

      expect(document.querySelector('.composer-plugins-standalone-popup')).toBeNull();
      expect(focusSpy).not.toHaveBeenCalled();
    } finally {
      delete (document as unknown as { activeElement?: Element }).activeElement;
      opener.remove();
      iframe.remove();
    }
  });

  it('returns focus to the active opener when an imperative caller omits it', async () => {
    const ref = createRef<ChatComposerHandle>();
    render(
      <ChatComposer
        ref={ref}
        projectId="project-1"
        projectFiles={[]}
        streaming={false}
        onEnsureProject={async () => 'project-1'}
        onSend={vi.fn()}
        onStop={vi.fn()}
      />,
    );
    await flushMounts();
    const opener = document.createElement('button');
    document.body.appendChild(opener);

    try {
      opener.focus();
      act(() => {
        ref.current?.openPluginsPanel();
      });

      const search = await waitFor(() => {
        const input = document.querySelector<HTMLInputElement>(
          '.composer-plugins-standalone-popup input',
        );
        expect(input).toBeTruthy();
        return input!;
      });
      search.focus();
      expect(document.activeElement).toBe(search);

      act(() => {
        fireEvent.keyDown(document, { key: 'Escape' });
      });

      expect(document.querySelector('.composer-plugins-standalone-popup')).toBeNull();
      expect(document.activeElement).toBe(opener);
    } finally {
      opener.remove();
    }
  });
});
