import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Input, TreeView, type TreeViewItem } from '@open-design/components';
import { useT } from '../i18n';
import { Icon } from './Icon';
import type { LibraryIssue, WorkspaceLibraryItem } from './workspace-library-model';
import styles from './WorkspaceLibraryLocationPicker.module.css';

export function WorkspaceLibraryLocationPicker({ items, value, disabled, onChange, onCreate, onEditingChange }: {
  items: WorkspaceLibraryItem[]; value: string; disabled: boolean;
  onChange: (id: string) => void;
  onCreate: (parentId: string, name: string) => WorkspaceLibraryItem | LibraryIssue;
  onEditingChange: (editing: boolean) => void;
}) {
  const t = useT();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(new Set(['']));
  const [editing, setEditing] = useState<{ parentId: string; name: string; error: string } | null>(null);
  const [position, setPosition] = useState({ left: 0, top: 0, width: 0, maxHeight: 320 });
  const folders = items.filter(item => item.kind === 'folder' && !item.deletedAt);
  const treeItems: TreeViewItem[] = [{ id: '', parentId: null, label: t('workspaceLibrary.libraryRoot') }, ...folders.map(item => ({ id: item.id, parentId: item.parentId ?? '', label: item.name }))];
  function path(folderId: string): string {
    const folder = folders.find(item => item.id === folderId);
    return folder ? `${folder.parentId ? `${path(folder.parentId)} / ` : ''}${folder.name}` : t('workspaceLibrary.libraryRoot');
  }
  function cancelEditing() { setEditing(null); onEditingChange(false); }
  function close(restoreFocus = false) { setOpen(false); cancelEditing(); if (restoreFocus) trigger.current?.focus(); }
  function show() {
    const rect = trigger.current!.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 24;
    const height = Math.min(320, Math.max(below, rect.top - 24));
    setPosition({ left: rect.left, width: rect.width, top: below >= Math.min(240, height) ? rect.bottom + 6 : rect.top - height - 6, maxHeight: height });
    const ancestors = new Set(['']);
    let parent = folders.find(item => item.id === value)?.parentId;
    while (parent) { ancestors.add(parent); parent = folders.find(item => item.id === parent)?.parentId; }
    setExpanded(ancestors);
    setOpen(true);
  }
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !trigger.current?.contains(event.target)) close();
    };
    const resize = () => close();
    const scroll = (event: Event) => { if (event.target instanceof Node && !panel.current?.contains(event.target)) close(); };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', resize);
    window.addEventListener('scroll', scroll, true);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', resize); window.removeEventListener('scroll', scroll, true); };
  }, [open]);
  useEffect(() => { if (disabled && open) close(); }, [disabled, open]);

  function startCreate(parentId: string) {
    setExpanded(current => new Set([...current, parentId]));
    setEditing({ parentId, name: '', error: '' });
    onEditingChange(true);
  }
  function create() {
    if (!editing?.name.trim()) return;
    const result = onCreate(editing.parentId, editing.name.trim());
    if (typeof result === 'string') { setEditing({ ...editing, error: t(`workspaceLibrary.issue.${result}`) }); return; }
    onChange(result.id);
    close(true);
  }
  const portalTarget = open ? trigger.current?.closest('[role="dialog"]') ?? document.body : null;
  return <div className={styles.field}>
    <span id={`${id}-label`} className={styles.fieldLabel}>{t('workspaceLibrary.uploadLocation')}</span>
    <Button ref={trigger} role="combobox" aria-labelledby={`${id}-label`} aria-haspopup="tree" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled}
      className={styles.trigger} title={path(value)} onClick={() => { if (open) close(true); else show(); }}
      onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); if (!open) show(); } }}>
      <Icon name="folder" size={16} /><span>{path(value)}</span><Icon name="chevron-down" size={14} />
    </Button>
    {open && portalTarget && createPortal(<div ref={panel} id={id} className={styles.panel} style={position} onKeyDown={event => {
      if (event.key !== 'Escape') return;
      event.preventDefault(); event.stopPropagation();
      if (editing) { cancelEditing(); panel.current?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus(); }
      else close(true);
    }}>
      <TreeView label={t('workspaceLibrary.uploadLocation')} items={treeItems} value={value} expanded={expanded} onExpandedChange={next => { setExpanded(next); cancelEditing(); }}
        onSelect={selected => { onChange(selected); close(true); }} expandLabel={name => t('workspaceLibrary.expandFolder', { name })} collapseLabel={name => t('workspaceLibrary.collapseFolder', { name })}
        renderIcon={() => <Icon name="folder" size={16} />} autoFocus
        renderActions={item => <Button size="icon" variant="ghost" className={styles.rowAction} aria-label={t('workspaceLibrary.newFolderIn', { name: path(item.id) })} title={t('workspaceLibrary.newFolderIn', { name: path(item.id) })} onClick={() => startCreate(item.id)}><Icon name="plus" size={15} /></Button>}
        renderChild={item => editing?.parentId === item.id ? <div className={styles.editor}>
          <div className={styles.editorRow}><Input autoFocus aria-label={t('workspaceLibrary.folderName')} placeholder={t('workspaceLibrary.folderName')} maxLength={200} value={editing.name}
            onChange={event => setEditing({ ...editing, name: event.target.value, error: '' })} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); create(); } }} />
            <Button size="icon" variant="ghost" className={styles.rowAction} disabled={!editing.name.trim()} aria-label={t('workspaceLibrary.createFolder')} onClick={create}><Icon name="check" size={16} /></Button>
            <Button size="icon" variant="ghost" className={styles.rowAction} aria-label={t('workspaceLibrary.cancelFolder')} onClick={cancelEditing}><Icon name="close" size={16} /></Button>
          </div>{editing.error && <p className={styles.error} role="alert">{editing.error}</p>}
        </div> : null} />
    </div>, portalTarget)}
  </div>;
}
