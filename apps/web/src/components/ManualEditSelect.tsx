import { Select, type SelectProps } from '@open-design/components';
import { Icon } from './Icon';
import css from './ManualEditControls.module.css';

/** Keep native keyboard and menu behaviour with the same arrow in both inspectors. */
export function ManualEditSelect({ inline, ...props }: SelectProps & { inline?: boolean }) {
  return (
    <span className={inline ? `cc-value ${css.select} ${css.inline}` : css.select}>
      {/* Suppress the shared select's theme-specific background chevron. */}
      <Select {...props} style={{ ...props.style, backgroundImage: 'none' }} />
      <Icon name="chevron-down" size={18} />
    </span>
  );
}
