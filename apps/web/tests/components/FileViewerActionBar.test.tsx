// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FileViewerActionBar, FileViewerActionsActiveContext } from '../../src/components/FileViewerActionBar';
import { I18nProvider } from '../../src/i18n';
import { FileViewerZoomControls } from '../../src/components/FileViewerZoomControls';

afterEach(cleanup);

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
