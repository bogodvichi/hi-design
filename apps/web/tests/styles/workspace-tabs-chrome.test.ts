import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const shellCss = readFileSync(new URL('../../src/styles/shell.css', import.meta.url), 'utf8');
const routinesCss = readFileSync(new URL('../../src/styles/viewer/routines.css', import.meta.url), 'utf8');
const composioCss = readFileSync(new URL('../../src/styles/viewer/composio.css', import.meta.url), 'utf8');
const entryLayoutCss = readFileSync(new URL('../../src/styles/home/entry-layout.css', import.meta.url), 'utf8');

function cssDeclarations(css: string, selector: string): string {
  const blocks: string[] = [];
  const rulePattern = /([^{}]+)\{([^}]*)\}/g;
  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  let match: RegExpExecArray | null;
  while ((match = rulePattern.exec(cssWithoutComments)) !== null) {
    const selectors = (match[1] ?? '').split(',').map((item) => item.trim());
    if (selectors.includes(selector)) blocks.push(match[2] ?? '');
  }
  if (blocks.length === 0) throw new Error(`Missing CSS block for ${selector}`);
  return blocks.join('\n');
}

function ruleValue(block: string, property: string): string {
  const matches = [...block.matchAll(new RegExp(`(?:^|[;\\n])\\s*${property}:\\s*([^;]+);`, 'g'))];
  const match = matches.at(-1);
  if (!match) throw new Error(`Missing CSS property ${property}`);
  return match[1]!.trim();
}

describe('workspace tabs chrome styles', () => {
  it('keeps the leading inset small and reserves the live top-right controls', () => {
    const chrome = cssDeclarations(shellCss, '.workspace-tabs-chrome.app-chrome-header');
    const traffic = cssDeclarations(shellCss, '.workspace-tabs-chrome .workspace-tabs-traffic');
    const projectChrome = cssDeclarations(
      routinesCss,
      '.workspace-shell .workspace-tabs-chrome.app-chrome-header',
    );
    const projectStrip = cssDeclarations(routinesCss, '.workspace-shell .workspace-tabs-strip');

    expect(ruleValue(chrome, 'padding')).toBe('0 10px 0 8px');
    expect(ruleValue(traffic, 'margin-right')).toBe('var(--app-chrome-traffic-margin)');
    expect(ruleValue(projectChrome, 'padding')).toBe(
      '0 max(16px, calc(var(--workspace-tabs-right-safe-area, 16px) - var(--window-controls-right-inset, 0px))) 0 0',
    );
    expect(ruleValue(projectChrome, 'margin-right')).toBe('var(--window-controls-right-inset, 0px)');
    expect(ruleValue(projectStrip, 'align-items')).toBe('center');
  });

  it('keeps a stale tab indicator out of the strip layout during hot reload', () => {
    const legacyIndicator = cssDeclarations(shellCss, '.workspace-tabs-strip > .workspace-tabs-glide');

    expect(ruleValue(legacyIndicator, 'display')).toBe('none');
  });

  it('keeps the project composer input inset and focus ring polished', () => {
    const composerShell = cssDeclarations(routinesCss, '.app .composer-shell');
    const focusedComposerShell = cssDeclarations(routinesCss, '.app .composer-shell:focus-within');

    expect(ruleValue(composerShell, 'padding')).toBe('7px');
    expect(ruleValue(composerShell, 'border-color')).toBe('color-mix(in srgb, var(--border) 84%, var(--border-strong))');
    expect(ruleValue(composerShell, 'box-shadow')).toBe('var(--shadow-sm)');
    expect(ruleValue(focusedComposerShell, 'border-color')).toBe('color-mix(in srgb, var(--accent) 34%, var(--border-strong))');
    expect(ruleValue(focusedComposerShell, 'box-shadow')).toContain('0 0 0 1px');
  });

  it('keeps the tab chrome and entry rail borderless for the floating-panel redesign', () => {
    const chrome = cssDeclarations(shellCss, '.workspace-tabs-chrome.app-chrome-header');
    const projectChrome = cssDeclarations(
      routinesCss,
      '.workspace-shell .workspace-tabs-chrome.app-chrome-header',
    );
    const rail = cssDeclarations(entryLayoutCss, '.entry-nav-rail');

    // The #5517 redesign drops the hairline `::after` dividers in favor of
    // floating panels, so the chrome and rail carry no border of their own.
    expect(ruleValue(chrome, 'border-bottom')).toBe('0');
    expect(ruleValue(projectChrome, 'border-bottom')).toBe('0');
    expect(ruleValue(rail, 'border-right')).toBe('0');
    expect(shellCss).not.toContain('.workspace-tabs-chrome.app-chrome-header::after');
    expect(entryLayoutCss).not.toContain('.entry-nav-rail::after');
  });

  it('keeps workspace tabs compact and centered in the top chrome', () => {
    const projectTab = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab');
    const activeProjectTab = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab.is-active');
    const tabSeparator = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab + .workspace-tab::before');
    const main = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab__main');
    const popover = cssDeclarations(shellCss, '.workspace-tabs-popover');
    const presentOverlay = cssDeclarations(composioCss, '.present-overlay');
    const projectChrome = cssDeclarations(
      routinesCss,
      '.workspace-shell .workspace-tabs-chrome.app-chrome-header',
    );
    const projectStrip = cssDeclarations(routinesCss, '.workspace-shell .workspace-tabs-strip');
    const sharedStrip = cssDeclarations(shellCss, '.workspace-tabs-strip');

    expect(ruleValue(projectTab, 'height')).toBe('var(--workspace-tab-height)');
    expect(ruleValue(projectChrome, '--workspace-chrome-tab-height')).toBe('36px');
    expect(ruleValue(projectStrip, '--workspace-tab-height')).toBe('var(--workspace-chrome-tab-height, 36px)');
    expect(ruleValue(projectTab, 'align-self')).toBe('center');
    expect(ruleValue(projectTab, 'border-radius')).toBe('8px');
    // Tabs auto-shrink: flex-grow 0 (never balloon), flex-shrink 1 (squeeze to
    // fit) down to --workspace-tab-min-width before excess tabs enter the ··· menu.
    expect(ruleValue(projectTab, 'flex')).toBe('0 1 156px');
    expect(ruleValue(projectTab, 'min-width')).toBe('var(--workspace-tab-min-width, 56px)');
    expect(ruleValue(activeProjectTab, 'background')).toBe('light-dark(#ffffff, var(--bg-panel))');
    expect(ruleValue(activeProjectTab, 'border-color')).toBe('var(--workspace-active-tab-border)');
    expect(ruleValue(activeProjectTab, 'box-shadow')).toContain('0 1px 2px');
    expect(ruleValue(activeProjectTab, 'box-shadow')).toContain('inset');
    expect(projectChrome).not.toContain('overflow:');
    expect(projectStrip).not.toContain('overflow:');
    expect(projectStrip).not.toContain('overflow-x:');
    expect(ruleValue(sharedStrip, 'overflow-x')).toBe('hidden');
    expect(ruleValue(sharedStrip, 'overflow-y')).toBe('hidden');
    expect(ruleValue(main, 'gap')).toBe('4px');
    expect(ruleValue(main, 'padding-inline')).toBe('8px 4px');
    // Chrome-style hairline separators, matching #5517: drawn between tabs,
    // faded out on the active/hover/dragging tab so its pill reads as one
    // uninterrupted shape rather than a display:none removal.
    expect(ruleValue(tabSeparator, 'display')).toBe('block');
    expect(ruleValue(tabSeparator, 'width')).toBe('1px');
    expect(cssDeclarations(routinesCss, '.workspace-shell .workspace-tab.is-active::before')).toContain(
      'opacity: 0',
    );
    expect(ruleValue(main, 'z-index')).toBe('2');
    expect(Number(ruleValue(popover, 'z-index'))).toBeGreaterThan(
      Number(ruleValue(presentOverlay, 'z-index')),
    );
    // #5517 drops the 380ms tab hover-preview card entirely — no component, no
    // stylesheet block. Guard the removal so it cannot creep back in.
    expect(shellCss).not.toContain('.workspace-tab-preview');
    expect(routinesCss).not.toContain('.workspace-shell .workspace-tab.is-active::after');
  });

  it('pins the Home tab fixed and stuck to the left edge', () => {
    const pinnedShared = cssDeclarations(shellCss, '.workspace-tab.is-pinned');
    const pinnedProject = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab.is-pinned');

    // Home never shrinks (flex-shrink 0) in either chrome…
    expect(ruleValue(pinnedShared, 'flex')).toBe('0 0 var(--workspace-home-tab-width)');
    expect(ruleValue(pinnedProject, 'flex')).toBe('0 0 var(--workspace-home-tab-width)');
    // …and stays stuck to the left edge with an opaque background so scrolled
    // project tabs pass behind it instead of squeezing it.
    expect(ruleValue(pinnedShared, 'position')).toBe('sticky');
    expect(ruleValue(pinnedShared, 'left')).toBe('var(--workspace-tabs-edge-inset)');
    expect(ruleValue(pinnedProject, 'position')).toBe('sticky');
    expect(ruleValue(pinnedProject, 'left')).toBe('0');
    expect(ruleValue(pinnedProject, 'background')).toBe('var(--workspace-tab-bar-bg)');
  });

  it('uses a soft highlight for inactive workspace tabs', () => {
    const hoverTab = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab:not(.is-active):hover');

    expect(ruleValue(hoverTab, 'background')).toContain('color-mix(in srgb, var(--bg-panel) 78%, transparent)');
    expect(ruleValue(hoverTab, 'border-color')).toBe('transparent');
    expect(ruleValue(hoverTab, 'box-shadow')).toContain('0 1px 2px');
    expect(ruleValue(hoverTab, 'box-shadow')).not.toContain('inset');
  });

  it('keeps the Home divider visible before the first visible tab', () => {
    const separator = cssDeclarations(
      routinesCss,
      '.workspace-shell .workspace-tab.is-pinned ~ .workspace-tab:nth-child(2 of .workspace-tab:not(.is-overflow-hidden))::before',
    );
    expect(ruleValue(separator, 'opacity')).toBe('1');
  });

  it('uses the full Home slot width and a 36px hit area on macOS and Windows', () => {
    const shell = cssDeclarations(shellCss, '.workspace-shell');
    const macShell = cssDeclarations(shellCss, ".workspace-shell--desktop[data-host-platform='darwin']");
    const windowsChrome = cssDeclarations(
      routinesCss,
      ".workspace-shell--desktop[data-host-platform='win32'] .workspace-tabs-chrome.app-chrome-header",
    );
    const pinnedButton = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab.is-pinned > button');
    const dockedButton = cssDeclarations(routinesCss, '.workspace-tabs-home-chrome');

    expect(ruleValue(shell, '--workspace-home-tab-width')).toBe('40px');
    expect(ruleValue(macShell, '--workspace-home-button-width')).toBe('var(--workspace-home-tab-width)');
    expect(ruleValue(macShell, '--workspace-home-button-height')).toBe('36px');
    expect(ruleValue(windowsChrome, '--workspace-home-button-width')).toBe('var(--workspace-home-tab-width)');
    expect(ruleValue(windowsChrome, '--workspace-home-button-height')).toBe('var(--workspace-chrome-tab-height)');
    expect(ruleValue(pinnedButton, 'flex')).toBe('0 0 auto');
    for (const button of [pinnedButton, dockedButton]) {
      expect(ruleValue(button, 'width')).toBe('var(--workspace-home-button-width)');
      expect(ruleValue(button, 'height')).toBe('var(--workspace-home-button-height)');
    }
  });

  it('puts Home hover and focus on the icon button and keeps the tab slot opaque', () => {
    for (const state of ['hover', 'focus-within']) {
      const slot = cssDeclarations(routinesCss, `.workspace-shell .workspace-tab.is-pinned:${state}`);
      expect(ruleValue(slot, 'background')).toBe('var(--workspace-tab-bar-bg)');
      expect(ruleValue(slot, 'box-shadow')).toBe('none');
    }

    for (const selector of ['.workspace-tab.is-pinned > button', '.workspace-tabs-home-chrome']) {
      for (const state of ['hover', 'focus-visible']) {
        const button = cssDeclarations(routinesCss, `.workspace-shell ${selector}:${state}`);
        expect(ruleValue(button, 'background')).toBe('var(--bg-subtle)');
        expect(ruleValue(button, 'box-shadow')).toBe('none');
      }
    }
  });

  it('gives dragged tabs physical collision feedback', () => {
    const tab = cssDeclarations(shellCss, '.workspace-tab');
    const dragging = cssDeclarations(shellCss, '.workspace-tab.is-dragging');
    const dragOverBefore = cssDeclarations(shellCss, '.workspace-tab.is-drag-over-before');
    const dragOverAfter = cssDeclarations(shellCss, '.workspace-tab.is-drag-over-after');
    const projectDragging = cssDeclarations(routinesCss, '.workspace-shell .workspace-tab.is-dragging');

    expect(ruleValue(tab, 'cursor')).toBe('default');
    expect(ruleValue(tab, 'transition')).toBe('transform 150ms var(--ease-out)');
    expect(ruleValue(dragging, 'transform')).toBe('translateY(-2px) scale(1.015)');
    expect(ruleValue(dragging, 'z-index')).toBe('3');
    expect(ruleValue(dragOverBefore, 'border-color')).not.toContain('var(--accent)');
    // #5517 swaps the neighbor translateX shift for a quiet drop-target
    // highlight (border-strong wash) on the tab the drop would land beside.
    expect(ruleValue(dragOverBefore, 'border-color')).toContain('var(--border-strong)');
    expect(ruleValue(dragOverAfter, 'border-color')).toContain('var(--border-strong)');
    expect(ruleValue(projectDragging, 'box-shadow')).toContain('0 14px 30px');
    expect(shellCss).not.toContain('.workspace-tab.is-drag-over-before::after');
    expect(shellCss).not.toContain('.workspace-tab.is-drag-over-after::after');
  });

  it('caps the docked tab dropdown at six rows and scrolls the rest', () => {
    const menu = cssDeclarations(routinesCss, '.workspace-tabs-dropdown__menu');
    const row = cssDeclarations(routinesCss, '.workspace-tabs-dropdown__row-main');

    // Six 32px rows plus the menu's own 6px paddings and 1px borders.
    expect(ruleValue(row, 'height')).toBe('32px');
    expect(ruleValue(menu, 'max-height')).toBe('calc(6 * 32px + 2 * 6px + 2 * 1px)');
    expect(ruleValue(menu, 'overflow-y')).toBe('auto');
    expect(ruleValue(menu, 'overscroll-behavior')).toBe('contain');
  });
});
