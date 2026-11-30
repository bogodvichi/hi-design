// @vitest-environment jsdom
import { createRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FilterChip, FilterChipCount } from '../src/filter-chip';

afterEach(cleanup);

it('preserves controlled selection, zero counts, refs and caller pointer handling', () => {
  const ref = createRef<HTMLButtonElement>();
  const onMouseDown = vi.fn((event: { preventDefault(): void }) => event.preventDefault());
  const onClick = vi.fn();
  const { rerender } = render(<FilterChip ref={ref} role="tab" aria-selected={false}
    size="compact" onMouseDown={onMouseDown} onClick={onClick}>
    All <FilterChipCount>0</FilterChipCount>
  </FilterChip>);
  const chip = screen.getByRole('tab', { name: 'All 0' });
  expect(ref.current).toBe(chip);
  expect(chip.getAttribute('type')).toBe('button');
  expect(chip.getAttribute('data-size')).toBe('compact');
  expect(fireEvent.mouseDown(chip)).toBe(false);
  fireEvent.click(chip);
  expect(onMouseDown).toHaveBeenCalledTimes(1);
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(chip.getAttribute('aria-selected')).toBe('false');
  rerender(<FilterChip ref={ref} role="tab" aria-selected={true}>All</FilterChip>);
  expect(chip.getAttribute('aria-selected')).toBe('true');
});

it('supports pressed filters and disabled native buttons without changing their selection', () => {
  const onClick = vi.fn();
  render(<FilterChip aria-pressed={true} disabled onClick={onClick}>Images</FilterChip>);
  const chip = screen.getByRole('button', { name: 'Images' });
  fireEvent.click(chip);
  expect(onClick).not.toHaveBeenCalled();
  expect(chip.getAttribute('aria-pressed')).toBe('true');
});
