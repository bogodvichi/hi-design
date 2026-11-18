import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes } from 'react';

import { joinClassNames } from './class-names';
import styles from './filter-chip.module.css';

export interface FilterChipProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'default' | 'compact';
  selected?: boolean;
}

/** A list filter; callers retain their existing selection and event handling. */
export const FilterChip = forwardRef<HTMLButtonElement, FilterChipProps>(function FilterChip(
  { size = 'default', selected, className, type = 'button', ...props }, ref,
) {
  return <button {...props} ref={ref} type={type} data-filter-chip="" data-size={size} data-selected={selected}
    className={joinClassNames(styles.chip, className)} />;
});

export function FilterChipCount({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span {...props} data-filter-count="" className={joinClassNames(styles.count, className)} />;
}
