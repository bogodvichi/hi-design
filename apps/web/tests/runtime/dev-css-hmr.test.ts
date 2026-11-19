// @vitest-environment jsdom
import { createRequire } from 'node:module';
import type { NextConfig } from 'next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../../next.config';

const require = createRequire(import.meta.url);
const MiniCssExtractPlugin = require('next/dist/build/webpack/plugins/mini-css-extract-plugin').default;
type WebpackConfigContext = Parameters<NonNullable<NextConfig['webpack']>>[1];

afterEach(() => {
  document.head.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('development CSS replacement', () => {
  function configure(dev: boolean, isServer: boolean) {
    // Match Next's App Router insertion hook: a cached URL resolves without
    // inserting the replacement link. HMR then removes the original link.
    const insert = (link: HTMLLinkElement) => {
      const load = (globalThis as unknown as { _N_E_STYLE_LOAD: (href: string) => Promise<void> })._N_E_STYLE_LOAD;
      void load(link.href).then(() => link.onload?.(new Event('load')));
    };
    const plugin = new MiniCssExtractPlugin({ insert });
    const config = { plugins: [plugin] };
    nextConfig.webpack?.(config, { dev, isServer } as WebpackConfigContext);
    return { insert, plugin };
  }

  it('keeps replacement CSS attached when App Router already knows its URL', async () => {
    vi.stubGlobal('_N_E_STYLE_LOAD', vi.fn(async () => {}));
    const { plugin } = configure(true, false);
    const oldLink = document.createElement('link');
    oldLink.rel = 'stylesheet';
    oldLink.href = '/login.css';
    document.head.appendChild(oldLink);
    const replacement = oldLink.cloneNode() as HTMLLinkElement;
    const insert = plugin.runtimeOptions.insert;
    if (typeof insert === 'function') insert(replacement);
    else document.querySelector(insert)!.appendChild(replacement);
    await Promise.resolve();
    oldLink.remove();

    expect(replacement.isConnected).toBe(true);
    expect(document.querySelector('link[rel="stylesheet"]')).toBe(replacement);
  });

  it.each([[false, false], [true, true]])('preserves Next insertion for dev=%s server=%s', (dev, isServer) => {
    const { insert, plugin } = configure(dev, isServer);
    expect(plugin.runtimeOptions.insert).toBe(insert);
  });
});
