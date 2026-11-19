import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, Input } from '@open-design/components';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { getStoredUsername } from '../auth/auth';
import { useI18n, useT } from '../i18n';
import { Icon, type IconName } from './Icon';
import { PageEmptyState } from './PageEmptyState';
import { notifyToast } from './toast-context';
import { downloadLibraryItem, WorkspaceLibraryDialog, type LibraryAction } from './WorkspaceLibraryDialogs';
import { createWorkspaceLibraryDemo } from './workspace-library-demo';
import {
  formatLibrarySize, initializeLibrarySession, libraryDescendants, readLibrarySession, writeLibrarySession,
  type LibraryKind, type WorkspaceLibraryItem,
} from './workspace-library-model';
import styles from './WorkspaceLibraryPanel.module.css';
import teamStyles from './TeamSpaceView.module.css';

const KINDS = ['all', 'folder', 'document', 'image', 'website', 'archive', 'other'] as const;
type Category = typeof KINDS[number];
const KIND_ICON: Record<LibraryKind, IconName> = { folder: 'folder-filled', document: 'file-text', image: 'image', website: 'globe', archive: 'file', other: 'file' };

interface Props { workspaceId: string; context: WorkspaceCollabContext | null; headerActionsTarget?: HTMLDivElement | null; controlsTarget?: HTMLDivElement | null }

export function WorkspaceLibraryPanel({ workspaceId, context, headerActionsTarget, controlsTarget }: Props) {
  const account = getStoredUsername() ?? '';
  const scope = JSON.stringify([account, workspaceId]);
  return <LibraryContents key={scope} scope={scope} workspaceId={workspaceId} context={context?.workspaceId === workspaceId ? context : null} account={account} headerActionsTarget={headerActionsTarget} controlsTarget={controlsTarget} />;
}

function LibraryContents({ scope, workspaceId, context, account, headerActionsTarget, controlsTarget }: Props & { scope: string; account: string }) {
  const t = useT();
  const { locale } = useI18n();
  const [items, setItems] = useState<WorkspaceLibraryItem[]>(() => readLibrarySession(scope));
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category>('all');
  const [selection, setSelection] = useState<string[]>([]);
  const [sort, setSort] = useState<{ key: 'name' | 'updatedAt'; descending: boolean }>({ key: 'updatedAt', descending: true });
  const [action, setAction] = useState<LibraryAction | null>(null);
  const [menu, setMenu] = useState<{ item: WorkspaceLibraryItem; left: number; top: number } | null>(null);
  const [filterMenu, setFilterMenu] = useState<{ left: number; top: number } | null>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const checkRef = useRef<HTMLInputElement>(null);
  const ownerId = context?.workspaceMemberId ?? '';
  const displayName = context?.displayName?.trim() || account;
  const revisionName = t('workspaceLibrary.revisionName');
  const canWrite = Boolean(account && context?.memberStatus === 'active' && context.lifecycleState === 'active' && ['owner', 'admin', 'member'].includes(context.role));
  const isAdmin = context?.role === 'owner' || context?.role === 'admin';
  const canEdit = (item: WorkspaceLibraryItem) => canWrite && !item.pinned && (isAdmin || item.ownerId === ownerId);
  const canDelete = (item: WorkspaceLibraryItem) => canEdit(item) && [...libraryDescendants(items, [item.id])].every(id => {
    const descendant = items.find(candidate => candidate.id === id);
    return !descendant || canEdit(descendant);
  });
  const q = query.trim().toLocaleLowerCase();
  const matches = (item: WorkspaceLibraryItem) => !q || [item.name, item.text, item.url].some(value => value?.toLocaleLowerCase().includes(q));
  const scopedItems = items.filter(item => !item.deletedAt);
  const candidates = scopedItems.filter(matches);
  const filtered = candidates.filter(item => category === 'all' || item.kind === category);
  const compare = (a: WorkspaceLibraryItem, b: WorkspaceLibraryItem) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
    || Number(b.kind === 'folder') - Number(a.kind === 'folder')
    || (sort.key === 'name' ? a.name.localeCompare(b.name, locale) : a.updatedAt - b.updatedAt) * (sort.descending ? -1 : 1);
  // Keep matching files beside their ancestors so search/category results retain their location.
  const rowItems = new Map(filtered.map(item => [item.id, item]));
  for (const item of filtered) {
    let parent = scopedItems.find(candidate => candidate.id === item.parentId);
    while (parent) {
      rowItems.set(parent.id, parent);
      parent = scopedItems.find(candidate => candidate.id === parent?.parentId);
    }
  }
  const children = new Map<string | null, WorkspaceLibraryItem[]>();
  for (const item of rowItems.values()) {
    const parent = item.parentId && rowItems.has(item.parentId) ? item.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(item);
    children.set(parent, siblings);
  }
  const rows: { item: WorkspaceLibraryItem; depth: number }[] = [];
  function appendRows(parent: string | null, depth: number) {
    for (const item of (children.get(parent) ?? []).sort(compare)) {
      rows.push({ item, depth });
      if (!collapsedFolders.has(item.id)) appendRows(item.id, depth + 1);
    }
  }
  appendRows(null, 0);
  const visible = rows.map(row => row.item);
  const chosen = items.filter(item => selection.includes(item.id));
  const allChecked = visible.length > 0 && visible.every(item => selection.includes(item.id));
  const canDeleteSelection = chosen.length > 0 && [...libraryDescendants(items, selection)].every(id => {
    const item = items.find(candidate => candidate.id === id);
    return !item || canEdit(item);
  });
  const canMoveSelection = chosen.length > 0 && chosen.every(item => canWrite && !item.pinned);
  useEffect(() => {
    if (!account || !ownerId || context?.memberStatus !== 'active' || context.lifecycleState !== 'active') return;
    setItems(initializeLibrarySession(scope, () => createWorkspaceLibraryDemo(ownerId, displayName, revisionName)));
  }, [scope, account, ownerId, displayName, revisionName, context?.memberStatus, context?.lifecycleState]);
  useEffect(() => { if (checkRef.current) checkRef.current.indeterminate = selection.length > 0 && !allChecked; }, [selection, allChecked]);
  useEffect(() => {
    if (!menu && !filterMenu) return;
    const root = menu ? menuRef.current : filterMenuRef.current;
    const trigger = menu ? menuTrigger.current : filterTrigger.current;
    (root?.querySelector<HTMLElement>('[aria-checked="true"]') ?? root?.querySelector<HTMLElement>('button'))?.focus();
    const close = (event: Event) => {
      if (event.target instanceof Node && (root?.contains(event.target) || trigger?.contains(event.target))) return;
      setMenu(null);
      setFilterMenu(null);
    };
    document.addEventListener('pointerdown', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => { document.removeEventListener('pointerdown', close, true); window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [menu, filterMenu]);

  useEffect(() => {
    if (!moreOpen) return;
    moreRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const close = (event: PointerEvent) => {
      if (event.target instanceof Node && !moreRef.current?.contains(event.target)) setMoreOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [moreOpen]);

  function commit(next: WorkspaceLibraryItem[], message: string) {
    writeLibrarySession(scope, next);
    setItems(next);
    setSelection([]);
    setAction(null);
    notifyToast({ key: `workspace-library:${scope}`, message, tone: 'success' });
  }
  function changeCategory(next: Category) { setCategory(next); setCollapsedFolders(new Set()); setSelection([]); setFilterMenu(null); filterTrigger.current?.focus(); }
  function toggleFolder(id: string) {
    setCollapsedFolders(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
    setSelection([]);
  }
  function menuKeyDown(event: KeyboardEvent<HTMLDivElement>, trigger: HTMLElement | null) {
    if (event.key === 'Escape' || event.key === 'Tab') { setMenu(null); setFilterMenu(null); trigger?.focus(); }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault();
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  }
  function toggle(id: string) { setSelection(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]); }
  function sortBy(key: 'name' | 'updatedAt') { setSort(current => ({ key, descending: current.key === key ? !current.descending : key === 'updatedAt' })); }
  function openAction(next: LibraryAction) { if (menu) menuTrigger.current?.focus(); setMenu(null); if (moreOpen) moreRef.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus(); setMoreOpen(false); setAction(next); }
  function typeLabel(item: WorkspaceLibraryItem) {
    if (item.kind === 'folder') return t('workspaceLibrary.folder');
    const ext = item.name.split('.').pop()?.toLowerCase() ?? '';
    const formats: Record<string, string> = { md: 'Markdown', pdf: 'PDF', doc: 'Word', docx: 'Word', ppt: 'PowerPoint', pptx: 'PowerPoint', xls: 'Excel', xlsx: 'Excel', html: 'HTML', htm: 'HTML', txt: 'TXT', csv: 'CSV', json: 'JSON' };
    return item.url ? t('workspaceLibrary.website') : formats[ext] ?? t(`workspaceLibrary.${item.kind}`);
  }
  function fileRow(item: WorkspaceLibraryItem, depth: number) {
    const folder = item.kind === 'folder';
    const expanded = !collapsedFolders.has(item.id);
    return <tr key={item.id} className={selection.includes(item.id) ? styles.selectedRow : undefined} data-depth={depth}>
      <td className={styles.checkboxCell}><input type="checkbox" checked={selection.includes(item.id)} aria-label={t('workspaceLibrary.select', { name: item.name })} onChange={() => toggle(item.id)} /></td>
      <td><div className={styles.nameCell} style={{ paddingInlineStart: depth * 20 }}>
        {folder && children.has(item.id) ? <button type="button" className={styles.folderToggle} aria-label={t(expanded ? 'workspaceLibrary.collapseFolder' : 'workspaceLibrary.expandFolder', { name: item.name })} aria-expanded={expanded} onClick={() => toggleFolder(item.id)}><Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} /></button> : <span className={styles.treeSpacer} />}
        <span className={`${styles.fileIcon} ${styles[item.kind]}`}><Icon name={KIND_ICON[item.kind]} size={16} /></span>
        <button type="button" className={`${styles.fileName} ${folder ? styles.folderName : ''}`} title={item.name} onClick={() => { if (folder) toggleFolder(item.id); else openAction({ kind: 'preview', item }); }}>{item.name}</button>{item.pinned ? <span className={styles.pinned}>{t('workspaceLibrary.pinned')}</span> : null}
      </div></td>
      <td>{typeLabel(item)}</td><td title={item.updatedBy}>{item.updatedBy}</td><td><time dateTime={new Date(item.updatedAt).toISOString()} title={new Date(item.updatedAt).toLocaleString(locale)}>{new Date(item.updatedAt).toLocaleDateString(locale)}</time></td><td>{folder || item.url ? '—' : formatLibrarySize(item.size)}</td>
      <td className={styles.actionCell}>{!folder ? <div className={styles.rowActions}>
        <button type="button" className="od-tooltip" aria-label={t('workspaceLibrary.view')} title={t('workspaceLibrary.view')} data-tooltip={t('workspaceLibrary.view')} data-tooltip-placement="bottom" onClick={() => openAction({ kind: 'preview', item })}><Icon name="eye" size={18} aria-hidden /></button>
        <button type="button" className="od-tooltip" aria-label={t('workspaceLibrary.addToTask')} title={t('workspaceLibrary.addToTask')} data-tooltip={t('workspaceLibrary.addToTask')} data-tooltip-placement="bottom" onClick={() => openAction({ kind: 'task', ids: [item.id] })}><Icon name="message-circle-plus" size={18} aria-hidden /></button>
        <button type="button" className="od-tooltip" aria-label={t('workspaceLibrary.actions', { name: item.name })} title={t('workspaceLibrary.rowMore')} data-tooltip={t('workspaceLibrary.rowMore')} data-tooltip-placement="bottom" aria-haspopup="menu" aria-expanded={menu?.item.id === item.id} onClick={event => {
          if (menu?.item.id === item.id) { setMenu(null); return; }
          const rect = event.currentTarget.getBoundingClientRect();
          menuTrigger.current = event.currentTarget;
          setMoreOpen(false); setFilterMenu(null);
          setMenu({ item, left: Math.max(8, Math.min(rect.right - 180, window.innerWidth - 188)), top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 190)) });
        }}><Icon name="more-horizontal" size={18} aria-hidden /></button>
      </div> : null}</td>
    </tr>;
  }
  function menuButton(label: string, icon: IconName, onClick: () => void, danger = false) { return <button type="button" role="menuitem" className={danger ? styles.dangerText : undefined} onClick={onClick}><Icon name={icon} size={16} />{label}</button>; }
  const selectedTaskFiles = chosen.length > 0 && chosen.every(item => item.kind !== 'folder');

  const primaryActions = canWrite ? <>
    <button type="button" className={teamStyles.solidBtn} onClick={() => openAction({ kind: 'upload' })}><Icon name="import" size={16} />{t('workspaceLibrary.upload')}</button>
    <button type="button" className={teamStyles.outlineBtn} onClick={() => openAction({ kind: 'folder' })}><Icon name="folder" size={16} />{t('workspaceLibrary.newFolder')}</button>
  </> : null;

  const controls = (
    <div className={styles.libraryControls}>
      <div className={styles.search}><Icon name="search" size={16} /><Input type="search" aria-label={t('workspaceLibrary.search')} placeholder={t('workspaceLibrary.search')} value={query} onChange={event => { setQuery(event.target.value); setCollapsedFolders(new Set()); setSelection([]); }} /></div>
      {canWrite && <div ref={moreRef} className={styles.moreAnchor}>
        <Button size="icon" variant="ghost" aria-label={t('workspaceLibrary.more')} aria-haspopup="menu" aria-expanded={moreOpen} onClick={() => { setMenu(null); setFilterMenu(null); setMoreOpen(value => !value); }}><Icon name="more-horizontal" size={18} /></Button>
        {moreOpen && <div className={styles.moreMenu} role="menu" aria-label={t('workspaceLibrary.more')} onKeyDown={event => {
          if (event.key === 'Escape' || event.key === 'Tab') { setMoreOpen(false); moreRef.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus(); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
          }
        }}>
          {menuButton(t('workspaceLibrary.newText'), 'file-text', () => openAction({ kind: 'text' }))}
          {menuButton(t('workspaceLibrary.newLink'), 'link', () => openAction({ kind: 'link' }))}
          {menuButton(t('workspaceLibrary.revision'), 'history', () => openAction({ kind: 'revision' }))}
        </div>}
      </div>}
    </div>
  );

  return <>
    {primaryActions && (headerActionsTarget === undefined
      ? <div className={teamStyles.headerActions}>{primaryActions}</div>
      : headerActionsTarget ? createPortal(primaryActions, headerActionsTarget) : null)}
    {controlsTarget === undefined ? controls : controlsTarget ? createPortal(controls, controlsTarget) : null}
    <div className={styles.library} data-testid="workspace-library-panel">
    {selection.length > 0 ? <div className={styles.bulkbar} role="toolbar" aria-label={t('workspaceLibrary.selected', { count: selection.length })}><strong>{t('workspaceLibrary.selected', { count: selection.length })}</strong><div className={styles.inlineActions}>
      {selectedTaskFiles && <Button variant="ghost" onClick={() => openAction({ kind: 'task', ids: selection })}><Icon name="message-circle-plus" size={16} />{t('workspaceLibrary.addToTask')}</Button>}
      {canMoveSelection && <Button variant="ghost" onClick={() => openAction({ kind: 'move', ids: selection })}><Icon name="move" size={15} />{t('workspaceLibrary.move')}</Button>}
      {canDeleteSelection && <Button variant="ghost" className={styles.dangerText} onClick={() => openAction({ kind: 'delete', ids: selection })}>{t('workspaceLibrary.delete')}</Button>}
      <Button variant="ghost" onClick={() => setSelection([])}>{t('workspaceLibrary.clear')}</Button>
    </div></div> : null}
    {scopedItems.length > 0 || q || category !== 'all' ? <div className={styles.tableScroll}>
      <table className={styles.table}><colgroup><col className={styles.checkColumn} /><col /><col className={styles.typeColumn} /><col className={styles.personColumn} /><col className={styles.dateColumn} /><col className={styles.sizeColumn} /><col className={styles.actionsColumn} /></colgroup><thead><tr>
        <th className={styles.checkboxCell}><input ref={checkRef} type="checkbox" aria-label={t('workspaceLibrary.selectAll')} checked={allChecked} disabled={!visible.length} onChange={() => setSelection(allChecked ? [] : visible.map(item => item.id))} /></th>
        <th aria-sort={sort.key === 'name' ? sort.descending ? 'descending' : 'ascending' : 'none'}><button onClick={() => sortBy('name')}>{t('workspaceLibrary.name')}<Icon name="arrow-down-up" size={13} /></button></th>
        <th><button ref={filterTrigger} type="button" className={`${styles.typeFilter} ${category !== 'all' ? styles.filterActive : ''}`} aria-label={t('workspaceLibrary.typeFilter')} aria-haspopup="menu" aria-expanded={Boolean(filterMenu)} onClick={event => {
          if (filterMenu) { setFilterMenu(null); return; }
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu(null); setMoreOpen(false);
          setFilterMenu({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 168)), top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 270)) });
        }}><span>{t('workspaceLibrary.type')}{category !== 'all' ? ` · ${t(`workspaceLibrary.${category}`)}` : ''}</span><Icon name="sliders" size={14} /></button></th><th>{t('workspaceLibrary.updatedBy')}</th><th aria-sort={sort.key === 'updatedAt' ? sort.descending ? 'descending' : 'ascending' : 'none'}><button onClick={() => sortBy('updatedAt')}>{t('workspaceLibrary.updatedAt')}<Icon name="arrow-down-up" size={13} /></button></th><th>{t('workspaceLibrary.size')}</th><th>{t('workspaceLibrary.operations')}</th>
      </tr></thead><tbody>
        {rows.map(({ item, depth }) => fileRow(item, depth))}
        {rows.length === 0 && <tr className={styles.emptyRow}><td colSpan={7} className={styles.emptyCell}><PageEmptyState title={t('workspaceLibrary.noResults')} search /></td></tr>}
      </tbody></table>
    </div> : <PageEmptyState title={t(q || category !== 'all' ? 'workspaceLibrary.noResults' : 'workspaceLibrary.emptyTitle')} search={Boolean(q || category !== 'all')} />}
    {action && <WorkspaceLibraryDialog action={action} items={items} parentId={null} ownerId={ownerId} displayName={context?.displayName?.trim() || account} workspaceId={workspaceId} onClose={() => setAction(null)} onCommit={commit} />}
    {filterMenu && createPortal(<div ref={filterMenuRef} className={`recent-projects__filter-menu ${styles.filterMenu}`} role="menu" aria-label={t('workspaceLibrary.typeFilter')} style={filterMenu} onKeyDown={event => menuKeyDown(event, filterTrigger.current)}>
      {KINDS.map(kind => <button key={kind} type="button" role="menuitemradio" aria-checked={category === kind} className={category === kind ? 'is-active' : undefined} onClick={() => changeCategory(kind)}>{t(`workspaceLibrary.${kind}`)} ({candidates.filter(item => kind === 'all' || item.kind === kind).length})</button>)}
    </div>, document.body)}
    {menu && createPortal(<div ref={menuRef} className={styles.rowMenu} role="menu" aria-label={menu.item.name} style={{ left: menu.left, top: menu.top }} onKeyDown={event => menuKeyDown(event, menuTrigger.current)}>
      {canEdit(menu.item) && menuButton(t('workspaceLibrary.rename'), 'pencil', () => openAction({ kind: 'rename', item: menu.item }))}
      {menu.item.kind !== 'folder' && menuButton(t('workspaceLibrary.download'), 'download', () => { downloadLibraryItem(menu.item); setMenu(null); menuTrigger.current?.focus(); })}
      {canWrite && !menu.item.pinned && menuButton(t('workspaceLibrary.move'), 'move', () => openAction({ kind: 'move', ids: [menu.item.id] }))}
      {canDelete(menu.item) && <><div role="separator" />{menuButton(t('workspaceLibrary.delete'), 'trash', () => openAction({ kind: 'delete', ids: [menu.item.id] }), true)}</>}
    </div>, document.body)}
  </div></>;
}
