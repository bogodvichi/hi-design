// @vitest-environment jsdom

import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TooltipLayer } from '../../src/components/TooltipLayer';
import { DesignFilesToggle } from '../../src/components/DesignFilesToggle';

afterEach(() => cleanup());

describe('TooltipLayer', () => {
  it('limits width only for triggers requesting a compact tooltip', () => {
    render(<>
      <button className="od-tooltip" data-tooltip="Edit page" data-tooltip-size="compact">Edit</button>
      <button className="od-tooltip" data-tooltip="Share page">Share</button>
      <TooltipLayer />
    </>);
    fireEvent.pointerOver(screen.getByText('Edit'));
    expect(screen.getByRole('tooltip').style.maxWidth).toContain('150px');
    fireEvent.pointerOver(screen.getByText('Share'));
    expect(screen.getByRole('tooltip').style.maxWidth).toBe('');
  });

  it('renders a tooltip inside the native fullscreen surface containing its trigger', () => {
    const { container } = render(<><section><button className="od-tooltip" data-tooltip="Complete file name">File</button></section><TooltipLayer /></>);
    const surface = container.querySelector('section')!;
    const descriptor = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: surface });
    try {
      fireEvent.pointerOver(screen.getByRole('button', { name: 'File' }));
      expect(surface.contains(screen.getByRole('tooltip'))).toBe(true);
      expect(screen.getByRole('tooltip').textContent).toBe('Complete file name');
    } finally {
      if (descriptor) Object.defineProperty(document, 'fullscreenElement', descriptor);
      else Reflect.deleteProperty(document, 'fullscreenElement');
    }
  });

  it('shows the design-files action tooltip in both expanded and collapsed layouts', () => {
    const { rerender } = render(<>
      <DesignFilesToggle collapsed={false} onToggle={() => undefined} />
      <TooltipLayer />
    </>);
    const button = screen.getByTestId('design-files-toggle');
    fireEvent.pointerOver(button);
    expect(screen.getByRole('tooltip').textContent).toBe(button.getAttribute('data-tooltip'));
    fireEvent.pointerOut(button, { relatedTarget: document.body });
    rerender(<>
      <DesignFilesToggle collapsed onToggle={() => undefined} />
      <TooltipLayer />
    </>);
    fireEvent.pointerOver(screen.getByTestId('design-files-toggle'));
    expect(screen.getByRole('tooltip').textContent).toBe(
      screen.getByTestId('design-files-toggle').getAttribute('data-tooltip'),
    );
  });

  it('refreshes the visible hint when editing becomes available without moving the pointer', async () => {
    const view = (text: string) => <>
      <button className="od-tooltip" data-tooltip={text}>Edit</button>
      <TooltipLayer />
    </>;
    const { rerender } = render(view('Loading'));
    fireEvent.pointerOver(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('tooltip').textContent).toBe('Loading');
    rerender(view('Edit'));
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('Edit'));
  });

  it('dismisses a hovered icon tooltip when the icon is activated', () => {
    render(
      <>
        <button
          type="button"
          className="od-tooltip"
          data-tooltip="Settings"
          title="Settings"
        >
          Settings
        </button>
        <TooltipLayer />
      </>,
    );

    const button = screen.getByRole('button', { name: 'Settings' });
    fireEvent.pointerOver(button);

    expect(screen.getByRole('tooltip').textContent).toBe('Settings');

    fireEvent.pointerDown(button);
    fireEvent.focusIn(button);

    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('dismisses a tooltip when the trigger expands under the pointer', async () => {
    function ExpandingTrigger() {
      const [open, setOpen] = useState(false);
      return (
        <button
          type="button"
          className="od-tooltip"
          data-tooltip="Design Agent mode"
          title="Design Agent mode"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          Design Agent
        </button>
      );
    }

    render(
      <>
        <ExpandingTrigger />
        <TooltipLayer />
      </>,
    );

    const button = screen.getByRole('button', { name: 'Design Agent' });
    fireEvent.pointerOver(button);
    expect(screen.getByRole('tooltip').textContent).toBe('Design Agent mode');

    fireEvent.click(button);

    await waitFor(() => {
      expect(screen.queryByRole('tooltip')).toBeNull();
    });
  });

  it('aligns a start-aligned tooltip with the trigger left edge', async () => {
    render(
      <>
        <button
          type="button"
          className="od-tooltip"
          data-tooltip="A complete project name"
          data-tooltip-placement="bottom"
          data-tooltip-align="start"
        >
          Project
        </button>
        <TooltipLayer />
      </>,
    );

    const button = screen.getByRole('button', { name: 'Project' });
    button.getBoundingClientRect = () => ({
      x: 120,
      y: 20,
      left: 120,
      right: 240,
      top: 20,
      bottom: 52,
      width: 120,
      height: 32,
      toJSON: () => ({}),
    });

    fireEvent.pointerOver(button);

    const tooltip = screen.getByRole('tooltip');
    tooltip.getBoundingClientRect = () => ({
      x: 0,
      y: 0,
      left: 0,
      right: 200,
      top: 0,
      bottom: 24,
      width: 200,
      height: 24,
      toJSON: () => ({}),
    });
    fireEvent(window, new Event('resize'));

    await waitFor(() => {
      expect(tooltip.style.transform).toBe('translate3d(120px, 59px, 0)');
    });
  });
});
