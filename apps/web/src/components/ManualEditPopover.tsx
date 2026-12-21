import { Button } from '@open-design/components';
import { useEffect, useRef, useState, type KeyboardEventHandler, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { fillSwatch } from '../edit-mode/fill';
import { displayVariableValue, type EditVariable } from '../edit-mode/variables';
import { useT } from '../i18n';
import { Icon } from './Icon';
import css from './ManualEditControls.module.css';

export type Anchor = Pick<DOMRect, 'left' | 'top' | 'bottom'> & Partial<Pick<DOMRect, 'right'>>;

export function ManualEditPopover({ anchor, button, label, alignRight, side, close, children }: {
  anchor: Anchor;
  button: HTMLButtonElement | null;
  label: string;
  alignRight: boolean;
  side?: boolean | 'right';
  close: () => void;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    function outside(event: Event) {
      const el = event.target;
      if (!(el instanceof Element) || menu.current?.contains(el) || button?.contains(el)) return;
      // A scroll that brought the button into view can arrive after its click.
      if (event.type === 'scroll' && alignRight && button) {
        const rect = button.getBoundingClientRect();
        if (rect.left === anchor.left && rect.top === anchor.top) return;
      }
      // A document capture listener fires before the input's native blur.
      // Commit an unfinished color value before the popup leaves the tree.
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && menu.current?.contains(focused)) focused.blur();
      close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
      button?.focus({ preventScroll: true });
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [anchor, button, alignRight, close]);

  const above = window.innerHeight - anchor.bottom < 300 && anchor.top > window.innerHeight / 2;
  const left = side === 'right' ? (anchor.right ?? anchor.left) + 10
    : side ? anchor.left - 298 : alignRight ? (anchor.right ?? anchor.left) - 288 : anchor.left;
  return createPortal(
    <div ref={menu} className={css.menu} role="dialog" aria-label={label}
      style={{
        left: Math.max(8, Math.min(window.innerWidth - 296, left)),
        ...(side ? { top: Math.max(8, Math.min(anchor.top - 8, window.innerHeight - 510)) } : above ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }),
        maxHeight: side ? window.innerHeight - 16 : Math.min(370, (above ? anchor.top : window.innerHeight - anchor.bottom) - 12),
      }}>
      {children}
    </div>, document.body);
}

export function VariableSearch({ query, onChange, autoFocus, onKeyDown }: {
  query: string;
  onChange: (query: string) => void;
  autoFocus?: boolean;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className={css.variableSearch}>
      <input ref={input} autoFocus={autoFocus} className={css.search} aria-label={t('manualEdit.searchVariables')}
        placeholder={t('manualEdit.searchVariables')} value={query} onChange={event => onChange(event.currentTarget.value)}
        onKeyDown={onKeyDown} />
      {query && <Button variant="ghost" size="icon" aria-label={t('manualEdit.clearSearch')}
        title={t('manualEdit.clearSearch')} onClick={() => {
          onChange('');
          input.current?.focus({ preventScroll: true });
        }}>
        <Icon name="close" size={14} />
      </Button>}
    </div>
  );
}

export function VariableSwatch({ value }: { value: string }) {
  const style = fillSwatch(value);
  return style ? <i aria-hidden style={style} /> : null;
}

export function VariableOptions({ groups, current, detach, choose, configure }: {
  groups: { label: string; items: EditVariable[] }[];
  current?: EditVariable;
  detach?: () => void;
  choose: (item: EditVariable) => void;
  configure?: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const search = query.trim().toLowerCase();
  const filtered = groups.map(({ label, items }) => ({
    label,
    items: search ? items.filter(({ name, value, source, scope }) =>
      [label, name, value, displayVariableValue(value), source, scope].join(' ').toLowerCase().includes(search)) : items,
  })).filter(group => group.items.length > 0);

  return <>
    <div className={css.toolbar}>
      <VariableSearch autoFocus query={query} onChange={next => {
        if (list.current) list.current.scrollTop = 0;
        setQuery(next);
      }} onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        const first = filtered[0]?.items[0];
        if (first) choose(first);
      }} />
      {configure && <button type="button" className={css.layers} title={t('manualEdit.configureVariables')}
        aria-label={t('manualEdit.configureVariables')} onClick={configure}><Icon name="settings" size={16} /></button>}
    </div>
    <div className={css.options} ref={list}>
      {detach && !search && <button type="button" className={css.option} onClick={detach}>
        {t('manualEdit.detachVariable')}<small>{displayVariableValue(current?.value ?? '')}</small>
      </button>}
      {filtered.map(({ label, items }) => (
        <div key={label}>
          <div className={css.heading}>{label}</div>
          {items.map(item => (
            <button type="button" className={css.option} key={JSON.stringify([item.source, item.scope, item.name])}
              title={[item.source, item.scope, item.name, item.value].filter(Boolean).join(' · ')}
              aria-pressed={item === current} onClick={() => choose(item)}>
              <VariableSwatch value={item.value} />
              <span>{item.name}</span><small>{displayVariableValue(item.value)}</small>
            </button>
          ))}
        </div>
      ))}
      {!filtered.length && <div className={css.heading}>{t('manualEdit.referenceValuesEmpty')}</div>}
    </div>
  </>;
}
