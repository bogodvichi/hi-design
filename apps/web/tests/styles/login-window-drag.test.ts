import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the login and session-check drag bands clear of the desktop caption buttons', () => {
  const css = readFileSync(new URL('../../src/auth/LoginGate.module.css', import.meta.url), 'utf8');
  const dragBand = css.match(/\.bootSurface::before,\s*\.backdrop::before\s*\{([^}]+)\}/)?.[1];

  expect(dragBand).toContain('-webkit-app-region: drag;');
  expect(dragBand).toContain('right: var(--window-controls-right-inset, 0px);');
});
