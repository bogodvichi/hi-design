// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileViewerActionBar, FileViewerActionsActiveContext } from '../../src/components/FileViewerActionBar';
import { I18nProvider } from '../../src/i18n';
import { FileViewerZoomControls } from '../../src/components/FileViewerZoomControls';

afterEach(cleanup);

it.each([0, 24])('shows only a positive comment count (%i) and switches the selected state and exit hint', count => {
  function Example() {
    const [active, setActive] = useState(false);
    return <I18nProvider initial="zh-CN"><FileViewerActionBar groups={[]}
      comments={{ count, active, onClick: () => setActive(value => !value) }} /></I18nProvider>;
  }
  render(<Example />);
  const button = screen.getByRole('button', { name: count > 0 ? `评论 (${count})` : '评论' });
  expect(button.textContent).toBe(count > 0 ? String(count) : '');
  expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(button).toHaveAttribute('data-tooltip', '打开评论');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(button).toHaveClass('active');
  expect(button).toHaveAttribute('data-tooltip', '关闭评论');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(button).not.toHaveClass('active');
  expect(button).toHaveAttribute('data-tooltip', '打开评论');
});

it('keeps More selected only while its panel is open', () => {
  render(<I18nProvider initial="en"><FileViewerActionBar groups={[[{ id: 'history', label: 'History' }]]} /></I18nProvider>);
  const button = screen.getByRole('button', { name: 'More' });
  fireEvent.click(button);
  expect(button).toHaveClass('active');
  expect(button).toHaveAttribute('aria-expanded', 'true');
  fireEvent.keyDown(button, { key: 'Escape' });
  expect(button).not.toHaveClass('active');
  expect(button).toHaveAttribute('aria-expanded', 'false');
});

it('keeps available opening methods accessible when export is not offered', () => {
  render(<I18nProvider initial="en"><FileViewerActionBar
    groups={[[{ id: 'review', label: 'Review', onSelect: () => {} }]]}
    openWith={() => <button role="menuitem">Visual Studio Code</button>} />
  </I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Open with' }));
  expect(screen.getByRole('menuitem', { name: 'Visual Studio Code' })).toBeInTheDocument();
});

it('preserves automatic zoom when an unchanged percentage field loses focus', () => {
  const onChange = vi.fn();
  render(<I18nProvider initial="en"><FileViewerZoomControls value={63} label="63%" onChange={onChange} onReset={undefined} /></I18nProvider>);
  expect(screen.getByRole('button', { name: 'Reset zoom' })).toBeDisabled();
  const input = screen.getByRole('textbox', { name: 'Zoom' });
  fireEvent.focus(input);
  fireEvent.blur(input);
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '125%' } });
  fireEvent.blur(input);
  expect(onChange).toHaveBeenLastCalledWith(125);
  fireEvent.change(input, { target: { value: 'invalid' } });
  fireEvent.blur(input);
  expect(onChange).toHaveBeenCalledTimes(1);
});

it('dismisses portaled menus when a retained viewer becomes inactive and keeps them closed on return', () => {
  const example = (active: boolean) => <I18nProvider initial="en">
    <FileViewerActionsActiveContext.Provider value={active}>
      <FileViewerActionBar groups={[[{ id: 'copy', label: 'Copy', onSelect: () => {} }]]} />
    </FileViewerActionsActiveContext.Provider>
  </I18nProvider>;
  const { rerender } = render(example(true));
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  expect(screen.getByRole('menu', { name: 'More' })).toBeInTheDocument();
  rerender(example(false));
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  rerender(example(true));
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
});

describe('FileViewerActionBar edit action', () => {
  it('keeps a blocked edit hoverable, readable and inert', () => {
    const onClick = vi.fn();
    render(<I18nProvider initial="en"><FileViewerActionBar groups={[]}
      edit={{ hoverDisabled: true, title: 'Compile the deliverable to the latest first', onClick }} /></I18nProvider>);

    const button = screen.getByTestId('manual-edit-mode-toggle') as HTMLButtonElement;
    // A native `disabled` button never receives hover, so the reason the user
    // has to read must survive on an aria-disabled button.
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.getAttribute('data-tooltip')).toBe('Compile the deliverable to the latest first');
    expect(button.classList.contains('od-tooltip')).toBe(true);

    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('runs the edit action when it is not blocked', () => {
    const onClick = vi.fn();
    render(<I18nProvider initial="en"><FileViewerActionBar groups={[]} edit={{ onClick }} /></I18nProvider>);

    const button = screen.getByTestId('manual-edit-mode-toggle') as HTMLButtonElement;
    expect(button.hasAttribute('aria-disabled')).toBe(false);
    expect(button.getAttribute('data-tooltip')).toBe('Edit');

    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]![0]).toBe(button);
  });

  it('keeps a natively disabled edit unreachable', () => {
    const onClick = vi.fn();
    render(<I18nProvider initial="en"><FileViewerActionBar groups={[]} edit={{ disabled: true, onClick }} /></I18nProvider>);

    const button = screen.getByTestId('manual-edit-mode-toggle') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
