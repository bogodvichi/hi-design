import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import styles from './action-menu.module.css';

export interface ActionMenuEntry {
  id: string;
  label: string;
  icon?: ReactNode;
  value?: ReactNode;
  disabled?: boolean;
  title?: string;
  selected?: boolean;
  onSelect?: () => void;
  submenu?: ReactNode;
  content?: ReactNode;
}

export interface ActionMenuProps {
  label: string;
  className?: string;
  groups: readonly (readonly ActionMenuEntry[])[];
  anchorRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onClose: () => void;
  submenuId: string | null;
  onSubmenuChange: (id: string | null) => void;
  submenuIndicator?: ReactNode;
}

/** A controlled, anchored action list with adjacent, independently positioned submenus. */
export function ActionMenu({ label, className, groups, anchorRef, open, onClose, submenuId, onSubmenuChange, submenuIndicator = '›' }: ActionMenuProps) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const entries = groups.flat();
  const activeEntry = entries.find(entry => entry.id === submenuId && !entry.disabled && entry.submenu);
  const [position, setPosition] = useState<CSSProperties>({ visibility: 'hidden' });
  const [subPosition, setSubPosition] = useState<CSSProperties>({ visibility: 'hidden' });
  const callbacks = useRef({ onClose, onSubmenuChange });
  callbacks.current = { onClose, onSubmenuChange };

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const rect = anchor.getBoundingClientRect();
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      const top = rect.bottom + 6 + height <= window.innerHeight - 8
        ? rect.bottom + 6 : Math.max(8, rect.top - height - 6);
      setPosition({ left, top });
      const parent = panel.querySelector<HTMLElement>(`[data-action-menu-id="${submenuId}"]`);
      const sub = submenuRef.current;
      if (!activeEntry || !parent || !sub) return;
      const parentRect = parent.getBoundingClientRect();
      const right = left + width + 4;
      const subLeft = right + sub.offsetWidth <= window.innerWidth - 8
        ? right : Math.max(8, left - sub.offsetWidth - 4);
      setSubPosition({
        left: subLeft,
        top: Math.max(8, Math.min(parentRect.top, window.innerHeight - sub.offsetHeight - 8)),
      });
    };
    place();
    // Root placement may move a parent row before the submenu is measured.
    const frame = requestAnimationFrame(place);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (panelRef.current) observer?.observe(panelRef.current);
    if (submenuRef.current) observer?.observe(submenuRef.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      observer?.disconnect();
    };
  }, [open, anchorRef, activeEntry?.id, submenuId]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (panelRef.current?.contains(event.target as Node) || anchorRef.current?.contains(event.target as Node)) return;
      callbacks.current.onClose();
    };
    const blur = () => {
      if (document.activeElement instanceof HTMLIFrameElement) callbacks.current.onClose();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      callbacks.current.onClose();
      anchorRef.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    window.addEventListener('blur', blur);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('blur', blur);
    };
  }, [open, anchorRef]);

  if (!open) return null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const menu = target.closest('[role="menu"]');
    if (!menu) return;
    const inSubmenu = menu === submenuRef.current;
    if ((event.key === 'Escape' || event.key === 'ArrowLeft') && inSubmenu) {
      event.preventDefault(); event.stopPropagation();
      onSubmenuChange(null);
      panelRef.current?.querySelector<HTMLElement>(`[data-action-menu-id="${submenuId}"]`)?.focus();
      return;
    }
    if (event.key === 'ArrowRight') {
      const entry = entries.find(item => item.id === target.dataset.actionMenuId);
      if (!entry?.submenu || entry.disabled) return;
      event.preventDefault();
      onSubmenuChange(entry.id);
      requestAnimationFrame(() => submenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus());
      return;
    }
    if (target instanceof HTMLInputElement) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'))
      .filter(item => item.closest('[role="menu"]') === menu);
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(target);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div ref={panelRef} className={className ? `${styles.menu} ${className}` : styles.menu}
      style={position} role="menu" aria-label={label} onKeyDown={onKeyDown}>
      {groups.filter(group => group.length).map((group, index) => (
        <div key={index} role="group" className={styles.group}>
          {group.map(entry => entry.content ? (
            <div key={entry.id} className={styles.custom} onMouseEnter={() => onSubmenuChange(null)} onClick={event => {
              if (!event.defaultPrevented && (event.target as HTMLElement).closest('a[role="menuitem"], button[role="menuitem"]:not(:disabled)')) onClose();
            }}>{entry.content}</div>
          ) : (
            <button key={entry.id} type="button" role="menuitem" className={styles.item}
              data-action-menu-id={entry.id} disabled={entry.disabled} title={entry.title}
              aria-haspopup={entry.submenu ? 'menu' : undefined}
              aria-expanded={entry.submenu ? activeEntry?.id === entry.id : undefined}
              aria-controls={entry.submenu && activeEntry?.id === entry.id ? `${id}-submenu` : undefined}
              data-selected={entry.selected || undefined}
              onMouseEnter={() => {
                if (!entry.disabled) onSubmenuChange(entry.submenu ? entry.id : null);
              }}
              onClick={event => {
                event.currentTarget.focus();
                if (entry.submenu) onSubmenuChange(entry.id);
                else { onClose(); entry.onSelect?.(); }
              }}>
              {entry.icon}<span className={styles.label}>{entry.label}</span>
              {entry.value ? <span className={styles.value}>{entry.value}</span> : null}
              {entry.submenu ? <span className={styles.arrow} aria-hidden>{submenuIndicator}</span> : null}
            </button>
          ))}
        </div>
      ))}
      {activeEntry ? (
        <div ref={submenuRef} id={`${id}-submenu`} role="menu" aria-label={activeEntry.label}
          className={`${styles.menu} ${styles.submenu}`} style={subPosition}
          onMouseLeave={() => onSubmenuChange(null)}
          onClick={event => {
            const target = (event.target as HTMLElement).closest('button[role="menuitem"]');
            if (!event.defaultPrevented && target && !(target as HTMLButtonElement).disabled) onClose();
          }}>
          {activeEntry.submenu}
        </div>
      ) : null}
    </div>
  );
}
