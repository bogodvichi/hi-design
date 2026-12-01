// @vitest-environment jsdom

// Regression coverage for the shared composer "+" menu (replaces the deleted
// ChatComposer.tools-menu-caret.test.tsx, #3195): the Skill and MCP
// pick rows must cancel `mousedown` so the editor keeps focus and the caller's
// insertMention lands at the caret instead of the draft end.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { ComposerPlusMenu } from '../../src/components/ComposerPlusMenu';
import { I18nProvider } from '../../src/i18n';
import type { Locale } from '../../src/i18n/types';

afterEach(() => {
  cleanup();
});

const SKILL = { id: 's1', name: 'Wireframe Kit', triggers: [] } as never;
const MCP_SERVER = { id: 'm1', label: 'Linear', enabled: true } as never;

function renderMenu(
  overrides: Partial<ComponentProps<typeof ComposerPlusMenu>> = {},
  options: { chatBoundary?: Pick<DOMRect, 'left' | 'right'> } = {},
) {
  const props: ComponentProps<typeof ComposerPlusMenu> = {
    connectors: [],
    onPickConnector: vi.fn(),
    plugins: [],
    onPickPlugin: vi.fn(),
    skills: [SKILL],
    onPickSkill: vi.fn(),
    mcpServers: [MCP_SERVER],
    onPickMcp: vi.fn(),
    onAttachFiles: vi.fn(),
    triggerTestId: 'plus-trigger',
    ...overrides,
  };
  const view = render(
    <I18nProvider initial={'en' as Locale}>
      <div className={options.chatBoundary ? 'split-chat-slot' : undefined} data-testid="menu-host">
        <ComposerPlusMenu {...props} />
      </div>
    </I18nProvider>,
  );
  if (options.chatBoundary) {
    const host = screen.getByTestId('menu-host');
    host.getBoundingClientRect = () =>
      ({
        x: options.chatBoundary?.left ?? 0,
        y: 0,
        top: 0,
        left: options.chatBoundary?.left ?? 0,
        right: options.chatBoundary?.right ?? 0,
        bottom: 420,
        width: (options.chatBoundary?.right ?? 0) - (options.chatBoundary?.left ?? 0),
        height: 420,
        toJSON: () => ({}),
      }) as DOMRect;
  }
  return { props, ...view };
}

// A pick row cancels mousedown so focus stays on the editor; assert the
// dispatched mousedown event is defaultPrevented.
function expectPickRowPreventsMousedown(name: RegExp) {
  const row = screen.getByRole('menuitem', { name });
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
  row.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
}

describe('ComposerPlusMenu pick-row caret protection', () => {
  it('shows acquired Skills without source tabs, excludes examples, and searches the list', () => {
    const parent = { id: 'acquired', name: 'Acquired Skill', workspaceId: 'old-team', triggers: [] };
    renderMenu({ skills: [parent, { ...parent, id: 'acquired:report', name: 'Example', parentSkillId: parent.id }] as never });
    fireEvent.click(screen.getByTestId('plus-trigger'));
    fireEvent.click(screen.getByTestId('composer-plus-skills'));
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByRole('menuitem', { name: parent.name })).toBeTruthy();
    expect(screen.queryByText('Example')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Skills' }), { target: { value: 'missing' } });
    expect(screen.queryByText(parent.name)).toBeNull();
  });

  it('shows only enabled account MCPs without source or history tabs', () => {
    renderMenu({ mcpServers: [MCP_SERVER, { id: 'disabled', label: 'Disabled MCP', enabled: false }] as never });
    fireEvent.click(screen.getByTestId('plus-trigger'));
    fireEvent.click(screen.getByTestId('composer-plus-mcp'));
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Linear' })).toBeTruthy();
    expect(screen.queryByText('Disabled MCP')).toBeNull();
  });

  it('opens Community from the Skill picker and refreshes acquisitions on opening', () => {
    const refresh = vi.fn(); const community = vi.fn();
    renderMenu({ onSkillsOpen: refresh, onManageSkills: community });
    fireEvent.click(screen.getByTestId('plus-trigger'));
    fireEvent.click(screen.getByTestId('composer-plus-skills'));
    expect(refresh).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browse Community' }));
    expect(community).toHaveBeenCalledOnce();
  });

  it('cancels mousedown on the Skill and MCP pick rows', () => {
    renderMenu();
    fireEvent.click(screen.getByTestId('plus-trigger'));

    fireEvent.click(screen.getByRole('menuitem', { name: 'Select Skill' }));
    expectPickRowPreventsMousedown(/Wireframe Kit/i);

    fireEvent.click(screen.getByRole('menuitem', { name: /^Select MCP/i }));
    expectPickRowPreventsMousedown(/Linear/i);
  });

  it('keeps the Skill flyout open when filtering reflows fire a mouseleave mid-search', () => {
    vi.useFakeTimers();
    try {
      renderMenu({
        skills: [
          SKILL,
          { id: 's2', name: 'Slide Builder', triggers: [] } as never,
        ],
      });
      fireEvent.click(screen.getByTestId('plus-trigger'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Select Skill' }));

      // The user clicks into the search box (focus enters the flyout) and types,
      // pruning the list. In a real browser the shrinking list reflows rows out
      // from under the stationary cursor, so Chromium synthesizes a `mouseleave`
      // on the flyout even though the pointer never moved.
      const search = screen.getByRole('textbox', { name: 'Skills' });
      search.focus();
      fireEvent.change(search, { target: { value: 'wireframe' } });
      expect(screen.queryByRole('menuitem', { name: 'Slide Builder' })).not.toBeInTheDocument();
      const flyout = screen.getAllByRole('menu')[1]!;
      fireEvent.mouseLeave(flyout);

      // The hover-close grace period elapses; the panel must survive because the
      // search box still owns focus — yanking it away would make the Skill
      // impossible to pick.
      act(() => {
        vi.advanceTimersByTime(400);
      });

      expect(search).toHaveFocus();
      expect(screen.getByRole('menuitem', { name: 'Wireframe Kit' })).toBeVisible();

      search.blur();
      fireEvent.mouseLeave(flyout);
      act(() => {
        vi.advanceTimersByTime(199);
      });
      expect(search).toBeVisible();
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(search).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('resets the shared search query when switching submenus', () => {
    renderMenu();
    fireEvent.click(screen.getByTestId('plus-trigger'));

    fireEvent.click(screen.getByRole('menuitem', { name: 'Select Skill' }));
    const skillSearch = screen.getByRole('textbox', { name: 'Skills' });
    fireEvent.change(skillSearch, { target: { value: 'wireframe' } });
    expect(skillSearch).toHaveValue('wireframe');

    // Moving to the MCP submenu must clear the query so it doesn't cross-filter.
    fireEvent.click(screen.getByRole('menuitem', { name: /^Select MCP/i }));
    const mcpSearch = screen.getByRole('textbox', { name: 'MCP' });
    expect(mcpSearch).toHaveValue('');
    expect(screen.getByRole('menuitem', { name: 'Linear' })).toBeVisible();
  });

  it('portals the menu and constrains it to the available viewport height', async () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 280 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 });

    try {
      renderMenu();
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 8,
          y: 376,
          top: 376,
          left: 8,
          right: 36,
          bottom: 404,
          width: 28,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);

      const menu = screen.getByRole('menu');
      expect(menu.parentElement).toBe(document.body);
      expect(menu.style.left).toBe('12px');
      expect(menu.style.width).toBe('190px');
      expect(menu.style.maxHeight).toBe('356px');
      expect(menu.style.top).toBe('auto');
      expect(menu.style.bottom).toBe('52px');
      expect(screen.getByRole('menuitem', { name: 'Select Skill' })).toBeVisible();
      expect(screen.getByRole('menuitem', { name: 'Select MCP' })).toBeVisible();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('can open downward for the home surface even when there is enough room above', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1000 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 });

    try {
      renderMenu({ placementPreference: 'down' });
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 280,
          y: 320,
          top: 320,
          left: 280,
          right: 312,
          bottom: 352,
          width: 32,
          height: 32,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);

      const menu = screen.getByRole('menu');
      expect(menu.style.top).toBe('360px');
      expect(menu.style.bottom).toBe('auto');
      expect(menu.style.width).toBe('190px');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('opens flyouts to the left when the right edge would overflow', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 });

    try {
      renderMenu();
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 620,
          y: 376,
          top: 376,
          left: 620,
          right: 648,
          bottom: 404,
          width: 28,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);
      const menu = screen.getByRole('menu');

      fireEvent.click(screen.getByRole('menuitem', { name: 'Select Skill' }));
      expect(menu).toHaveClass('plus-menu__popup--flyout-left');
      expect(screen.getByRole('menuitem', { name: 'Wireframe Kit' })).toBeVisible();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('contains flyouts inside the menu when neither side has enough room', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 });

    try {
      renderMenu();
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 220,
          y: 376,
          top: 376,
          left: 220,
          right: 248,
          bottom: 404,
          width: 28,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);
      const menu = screen.getByRole('menu');

      fireEvent.click(screen.getByRole('menuitem', { name: 'Select Skill' }));
      expect(menu).toHaveClass('plus-menu__popup--flyout-contained');
      expect(screen.getByRole('menuitem', { name: 'Wireframe Kit' })).toBeVisible();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('contains flyouts inside the menu when the chat pane clips the right side', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 640 });

    try {
      renderMenu({}, { chatBoundary: { left: 0, right: 460 } });
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 24,
          y: 576,
          top: 576,
          left: 24,
          right: 52,
          bottom: 604,
          width: 28,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);
      const menu = screen.getByRole('menu');

      fireEvent.click(screen.getByRole('menuitem', { name: 'Select Skill' }));
      expect(menu).toHaveClass('plus-menu__popup--flyout-contained');
      expect(screen.getByRole('menuitem', { name: 'Wireframe Kit' })).toBeVisible();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('limits flyout height to the visible viewport below the hovered row', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 520 });

    try {
      renderMenu();
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 24,
          y: 468,
          top: 468,
          left: 24,
          right: 52,
          bottom: 496,
          width: 28,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);
      const skillParent = screen.getByRole('menuitem', { name: 'Select Skill' });
      const skillRow = skillParent.closest('.plus-menu__submenu-row') as HTMLDivElement;
      skillRow.getBoundingClientRect = () =>
        ({
          x: 24,
          y: 210,
          top: 210,
          left: 24,
          right: 214,
          bottom: 242,
          width: 190,
          height: 32,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(skillParent);

      const menu = screen.getAllByRole('menu')[0];
      expect(menu).toBeDefined();
      expect(menu?.className).toContain('plus-menu__popup--flyout-y-down');
      expect(menu?.style.getPropertyValue('--plus-menu-flyout-max-height')).toBe('303px');
      expect(screen.getByRole('menuitem', { name: 'Wireframe Kit' })).toBeVisible();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('opens low flyouts upward when the hovered row is near the viewport bottom', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 520 });

    try {
      renderMenu({
        toolboxLabel: 'Design toolbox',
        renderToolbox: () => <div>Toolbox content</div>,
      });
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 24,
          y: 468,
          top: 468,
          left: 24,
          right: 52,
          bottom: 496,
          width: 28,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);
      const toolboxParent = screen.getByRole('menuitem', { name: /Design toolbox/i });
      const toolboxRow = toolboxParent.closest('.plus-menu__submenu-row') as HTMLDivElement;
      toolboxRow.getBoundingClientRect = () =>
        ({
          x: 24,
          y: 330,
          top: 330,
          left: 24,
          right: 214,
          bottom: 362,
          width: 190,
          height: 32,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(toolboxParent);

      const menu = screen.getAllByRole('menu')[0];
      expect(menu).toBeDefined();
      expect(menu?.className).toContain('plus-menu__popup--flyout-y-up');
      expect(menu?.style.getPropertyValue('--plus-menu-flyout-max-height')).toBe('320px');
      expect(screen.getByText('Toolbox content')).toBeTruthy();
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  // Acceptance #50, part 2: hovering a submenu row must open its flyout right
  // next to that row. Writing viewport coordinates into the flyout's inline
  // style is the bug — the stylesheet positions it `position: absolute;
  // left: 100%` inside the row, so a viewport-space `left` is re-anchored to
  // the row's own left edge and throws the panel across the screen.
  it('leaves submenu flyout placement to the stylesheet instead of viewport-space inline coords', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });

    try {
      renderMenu({ placementPreference: 'down', onManageMcp: vi.fn() });
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 369,
          y: 548,
          top: 548,
          left: 369,
          right: 405,
          bottom: 584,
          width: 36,
          height: 36,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);

      const mcpParent = screen.getByRole('menuitem', { name: /^Select MCP/i });
      const mcpRow = mcpParent.closest('.plus-menu__submenu-row') as HTMLDivElement;
      mcpRow.getBoundingClientRect = () =>
        ({
          x: 375,
          y: 800,
          top: 800,
          left: 375,
          right: 571,
          bottom: 828,
          width: 196,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(mcpParent);

      const menu = screen.getAllByRole('menu')[0];
      expect(menu?.className).toContain('plus-menu__popup--flyout-right');

      const flyout = document.querySelector<HTMLElement>('.plus-menu__flyout');
      expect(flyout).not.toBeNull();
      // No inline geometry at all: side, offset and width all come from
      // plus-menu.css, which anchors the flyout to its parent row.
      expect(flyout?.style.left).toBe('');
      expect(flyout?.style.right).toBe('');
      expect(flyout?.style.top).toBe('');
      expect(flyout?.style.bottom).toBe('');
      expect(flyout?.style.width).toBe('');

      const css = readFileSync(join(process.cwd(), 'src/styles/home/plus-menu.css'), 'utf8');
      expect(css).toContain('.plus-menu__submenu-row {\n  position: relative;\n}');
      expect(css).toContain('.plus-menu__flyout {\n  position: absolute;\n  left: 100%;');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  // Acceptance #50, part 1: the popup uses `overflow: visible` so its side
  // flyouts can escape, which means a stack taller than the room under the
  // trigger spills off the viewport with no way to scroll it back. The
  // surface's `down` preference must therefore yield to the measured height.
  it('flips a down-preferred menu upward when the measured stack cannot fit below', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    const scrollHeightDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      'scrollHeight',
    );
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 });
    // jsdom never lays out, so stand in for a real 9-row stack.
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true,
      get() {
        return (this as Element).classList.contains('plus-menu__popup') ? 418 : 0;
      },
    });

    try {
      renderMenu({ placementPreference: 'down' });
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      // The real 1440x900 home composer: 296px below, 528px above.
      trigger.getBoundingClientRect = () =>
        ({
          x: 369,
          y: 548,
          top: 548,
          left: 369,
          right: 405,
          bottom: 584,
          width: 36,
          height: 36,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);

      const menu = screen.getAllByRole('menu')[0] as HTMLElement;
      expect(menu.style.top).toBe('auto');
      expect(menu.style.bottom).toBe('360px');
      // 528px of headroom — the whole stack is reachable without scrolling.
      expect(menu.style.maxHeight).toBe('528px');
    } finally {
      if (scrollHeightDescriptor) {
        Object.defineProperty(Element.prototype, 'scrollHeight', scrollHeightDescriptor);
      }
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });

  it('keeps contained design toolbox flyouts within the popup width', () => {
    const originalInnerWidth = window.innerWidth;
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 });

    try {
      renderMenu({
        toolboxLabel: 'Design toolbox',
        renderToolbox: () => (
          <div className="composer-design-toolbox-menu">Contained toolbox</div>
        ),
      });
      const trigger = screen.getByTestId('plus-trigger') as HTMLButtonElement;
      trigger.getBoundingClientRect = () =>
        ({
          x: 220,
          y: 376,
          top: 376,
          left: 220,
          right: 248,
          bottom: 404,
          width: 28,
          height: 28,
          toJSON: () => ({}),
        }) as DOMRect;

      fireEvent.click(trigger);
      const menu = screen.getByRole('menu');
      expect(menu.className).toContain('plus-menu__popup--flyout-contained');

      fireEvent.click(screen.getByRole('menuitem', { name: /Design toolbox/i }));
      expect(screen.getByText('Contained toolbox')).toBeTruthy();

      const css = readFileSync(join(process.cwd(), 'src/styles/home/plus-menu.css'), 'utf8');
      expect(css).toContain('.plus-menu__popup--flyout-contained .plus-menu__flyout .composer-design-toolbox-menu');
      expect(css).toContain('width: 100%;');
      expect(css).toContain('max-width: 100%;');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalInnerHeight });
    }
  });
});

// Usability guard (user request): every module offered by the "+" menu must be
// wired to a working handler, not just rendered. These tests open the menu and
// click direct items, resource picks and community links, then
// assert the corresponding callback fires. A row that renders but no longer
// calls its handler (a refactor dropping the onClick, a mis-wired prop) turns
// this red.
describe('ComposerPlusMenu module wiring', () => {
  function openMenu() {
    fireEvent.click(screen.getByTestId('plus-trigger'));
  }

  it('invokes each direct row handler', () => {
    const { props } = renderMenu({
      onReferenceProject: vi.fn(),
      onLinkLocalCode: vi.fn(),
    });

    // Each row closes the menu, so re-open before clicking the next one.
    const clickRow = (testId: string) => {
      openMenu();
      fireEvent.click(screen.getByTestId(testId));
    };

    clickRow('composer-plus-attach');
    expect(props.onAttachFiles).toHaveBeenCalledTimes(1);

    clickRow('composer-plus-reference-project');
    expect(props.onReferenceProject).toHaveBeenCalledTimes(1);

    clickRow('composer-plus-local-code');
    expect(props.onLinkLocalCode).toHaveBeenCalledTimes(1);

  });

  it('omits the removed Figma rows', () => {
    renderMenu();
    openMenu();
    expect(screen.queryByTestId('composer-plus-figma')).toBeNull();
    expect(screen.queryByTestId('composer-plus-figma-help')).toBeNull();
  });

  it('offers Skill and MCP without the connector, plugin or design-system shortcuts', () => {
    renderMenu({
      connectors: [{ id: 'c1', name: 'Notion', status: 'connected' } as never],
      plugins: [{ id: 'p1', title: 'Deck Maker', manifest: {} } as never],
      onOpenDesignSystems: vi.fn(),
    });
    openMenu();
    expect(screen.getByRole('menuitem', { name: 'Select Skill' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Select MCP' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: /Connectors|Plugins/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('composer-plus-design-system')).toBeNull();
  });

  it('invokes the Skill and MCP pick and community handlers', () => {
    const { props } = renderMenu({
      onManageSkills: vi.fn(),
      onManageMcp: vi.fn(),
    });

    // Picking a resource or browsing Community closes the menu.
    const openSubmenu = (rowName: string) => {
      openMenu();
      fireEvent.click(screen.getByRole('menuitem', { name: rowName }));
    };

    openSubmenu('Select Skill');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Wireframe Kit' }));
    expect(props.onPickSkill).toHaveBeenCalledExactlyOnceWith(SKILL);
    openSubmenu('Select Skill');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browse Community' }));
    expect(props.onManageSkills).toHaveBeenCalledOnce();

    openSubmenu('Select MCP');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Linear' }));
    expect(props.onPickMcp).toHaveBeenCalledExactlyOnceWith(MCP_SERVER);
    openSubmenu('Select MCP');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Browse Community' }));
    expect(props.onManageMcp).toHaveBeenCalledOnce();
  });

  it('renders the Design toolbox submenu when a toolbox renderer is provided', () => {
    renderMenu({ renderToolbox: () => <div>Toolbox contents</div> });
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: /Design toolbox/i }));
    expect(screen.getByText('Toolbox contents')).toBeTruthy();
  });
});
