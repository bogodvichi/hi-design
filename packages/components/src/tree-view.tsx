import { useEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactNode } from 'react';
import styles from './tree-view.module.css';

export interface TreeViewItem {
  id: string;
  parentId: string | null;
  label: string;
}

export interface TreeViewProps {
  label: string;
  items: TreeViewItem[];
  value: string;
  expanded: ReadonlySet<string>;
  onExpandedChange: (expanded: Set<string>) => void;
  onSelect: (id: string) => void;
  expandLabel: (name: string) => string;
  collapseLabel: (name: string) => string;
  renderIcon?: (item: TreeViewItem) => ReactNode;
  renderLabel?: (item: TreeViewItem) => ReactNode;
  /** Pointer/drag behavior belongs to the caller; selection and layout stay with the tree. */
  getRowProps?: (item: TreeViewItem) => Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'className' | 'style' | 'onClick'>;
  renderActions?: (item: TreeViewItem) => ReactNode;
  renderChild?: (item: TreeViewItem) => ReactNode;
  autoFocus?: boolean;
}

/** Controlled single-selection tree. Business actions and inline editors stay with the caller. */
export function TreeView({ label, items, value, expanded, onExpandedChange, onSelect, expandLabel, collapseLabel, renderIcon, renderLabel, getRowProps, renderActions, renderChild, autoFocus = false }: TreeViewProps) {
  const [focused, setFocused] = useState(value);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const children = new Map<string | null, TreeViewItem[]>();
  for (const item of items) children.set(item.parentId, [...children.get(item.parentId) ?? [], item]);
  const visible: TreeViewItem[] = [];
  function append(parent: string | null) {
    for (const item of children.get(parent) ?? []) {
      visible.push(item);
      if (expanded.has(item.id)) append(item.id);
    }
  }
  append(null);
  useEffect(() => { if (autoFocus) nodes.current.get(value)?.focus({ preventScroll: true }); }, [autoFocus, value]);

  function focus(id: string) { setFocused(id); nodes.current.get(id)?.focus({ preventScroll: true }); nodes.current.get(id)?.scrollIntoView?.({ block: 'nearest' }); }
  function toggle(id: string) {
    const next = new Set(expanded);
    if (next.has(id)) next.delete(id); else next.add(id);
    onExpandedChange(next);
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>, item: TreeViewItem) {
    if (event.target !== event.currentTarget) return;
    const index = visible.findIndex(candidate => candidate.id === item.id);
    switch (event.key) {
      case 'ArrowDown': focus(visible[Math.min(index + 1, visible.length - 1)]!.id); break;
      case 'ArrowUp': focus(visible[Math.max(index - 1, 0)]!.id); break;
      case 'Home': focus(visible[0]!.id); break;
      case 'End': focus(visible[visible.length - 1]!.id); break;
      case 'ArrowRight':
        if (children.get(item.id)?.length) {
          if (!expanded.has(item.id)) toggle(item.id); else focus(children.get(item.id)![0]!.id);
        }
        break;
      case 'ArrowLeft':
        if (expanded.has(item.id)) toggle(item.id);
        else if (item.parentId !== null) focus(item.parentId);
        break;
      case 'Enter': case ' ': onSelect(item.id); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  }
  function renderItem(item: TreeViewItem, level: number): ReactNode {
    const extra = renderChild?.(item);
    const hasChildren = Boolean(children.get(item.id)?.length || extra);
    return <div key={item.id} role="treeitem" aria-label={item.label} aria-level={level + 1} aria-selected={item.id === value}
      aria-expanded={hasChildren ? expanded.has(item.id) : undefined} tabIndex={focused === item.id ? 0 : -1}
      ref={node => { if (node) nodes.current.set(item.id, node); else nodes.current.delete(item.id); }}
      onFocus={event => { if (event.target === event.currentTarget) setFocused(item.id); }} onKeyDown={event => keyDown(event, item)} className={styles.item}>
      <div {...getRowProps?.(item)} data-tree-row="" className={styles.row} style={{ paddingInlineStart: 8 + level * 16 }} onClick={() => onSelect(item.id)}>
        {hasChildren ? <button type="button" className={styles.toggle} tabIndex={-1} aria-label={expanded.has(item.id) ? collapseLabel(item.label) : expandLabel(item.label)}
          onClick={event => { event.stopPropagation(); focus(item.id); toggle(item.id); }}><span className={`${styles.caret} ${expanded.has(item.id) ? styles.expanded : ''}`} /></button> : <span className={styles.spacer} />}
        {renderIcon && <span className={styles.icon} aria-hidden>{renderIcon(item)}</span>}
        <span data-tree-label="" className={styles.label}>{renderLabel ? renderLabel(item) : item.label}</span>
        {renderActions && <span className={styles.actions} data-root={level === 0 || undefined} onClick={event => event.stopPropagation()}>{renderActions(item)}</span>}
      </div>
      {hasChildren && expanded.has(item.id) && <div role="group">
        {extra && <div style={{ paddingInlineStart: 32 + (level + 1) * 16 }} className={styles.inline}>{extra}</div>}
        {children.get(item.id)?.map(child => renderItem(child, level + 1))}
      </div>}
    </div>;
  }
  return <div role="tree" aria-label={label} className={styles.tree}>{children.get(null)?.map(item => renderItem(item, 0))}</div>;
}
