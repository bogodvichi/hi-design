// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { FileViewerActionBar, FileViewerActionsActiveContext } from '../../src/components/FileViewerActionBar';
import { I18nProvider } from '../../src/i18n';
import { FileViewerZoomControls } from '../../src/components/FileViewerZoomControls';

afterEach(cleanup);

it('shows the comment count and switches its selected state and exit hint with comment mode', () => {
  function Example() {
    const [active, setActive] = useState(false);
    return <I18nProvider initial="zh-CN"><FileViewerActionBar groups={[]}
      comments={{ count: 24, active, onClick: () => setActive(value => !value) }} /></I18nProvider>;
  }
  render(<Example />);
  const button = screen.getByRole('button', { name: '评论 (24)' });
  expect(button).toHaveTextContent('24');
  expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(button).toHaveAttribute('data-tooltip', '评论');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(button).toHaveClass('active');
  expect(button).toHaveAttribute('data-tooltip', '退出评论');
  fireEvent.click(button);
  expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(button).not.toHaveClass('active');
  expect(button).toHaveAttribute('data-tooltip', '评论');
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
  render(<I18nProvider initial="en"><FileViewerZoomControls value={63} label="63%" onChange={onChange} /></I18nProvider>);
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
