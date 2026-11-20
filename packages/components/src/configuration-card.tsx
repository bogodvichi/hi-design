import { createElement, forwardRef } from 'react';
import type { HTMLAttributes } from 'react';
import { joinClassNames } from './class-names';
import styles from './configuration-card.module.css';

export interface ConfigurationCardProps extends HTMLAttributes<HTMLElement> {
  as?: 'div' | 'section';
}

/** A steady, non-interactive surface grouping related configuration controls. */
export const ConfigurationCard = forwardRef<HTMLElement, ConfigurationCardProps>(function ConfigurationCard(
  { as = 'div', className, ...props },
  ref,
) {
  return createElement(as, { ...props, ref, 'data-configuration-card': '', className: joinClassNames(styles.card, className) });
});
