// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ValueField } from '../../src/page-edit-pilot/ValueField';

afterEach(cleanup);

it('keeps the original variable reachable through mode changes and draft values', () => {
  const openOriginal = vi.fn();
  const openCurrent = vi.fn();
  const props = {
    label: 'Width',
    originalValue: 'var(--original)',
    resolved: '48px',
    choices: [{ name: '--original', value: '48px' }, { name: '--current', value: '64px' }],
    resolveVariableLink: (name: string) => name === '--original' ? openOriginal : openCurrent,
    onChange: vi.fn(() => true),
    onReset: vi.fn(),
  };
  const jump = (name: string) => screen.getByRole('button', { name });
  const view = render(<ValueField {...props} value={props.originalValue} changed={false} />);
  expect(screen.getAllByRole('button', { name: /^Go to/ })).toHaveLength(1);
  expect(jump('Go to variable --original')).toBeVisible();

  fireEvent.change(screen.getByRole('combobox', { name: 'Width mode' }), { target: { value: 'direct' } });
  expect(jump('Go to variable --original')).toBeVisible();
  expect(jump('Restore original').querySelector('svg path')).toBeInTheDocument();

  view.rerender(<ValueField {...props} value="52px" changed />);
  fireEvent.click(jump('Go to original variable --original'));
  expect(openOriginal).toHaveBeenCalledTimes(1);
  expect(jump('Restore original')).toBeVisible();

  view.rerender(<ValueField {...props} value="var(--current)" changed />);
  fireEvent.click(jump('Go to original variable --original'));
  fireEvent.click(jump('Go to variable --current'));
  expect(jump('Go to original variable --original').querySelector('svg path')).toBeInTheDocument();
  fireEvent.click(jump('Restore original'));
  expect(props.onReset).toHaveBeenCalledTimes(1);
  expect(openOriginal).toHaveBeenCalledTimes(2);
  expect(openCurrent).toHaveBeenCalledTimes(1);
});
