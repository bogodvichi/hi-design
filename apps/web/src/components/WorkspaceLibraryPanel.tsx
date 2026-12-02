import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@open-design/components';
import { formatWorkspaceLibraryRevisionTime, workspaceLibraryFilenameParts, type WorkspaceCollabContext } from '@open-design/contracts';
import { getStoredUsername } from '../auth/auth';
import { useI18n, useT } from '../i18n';
import { Icon, type IconName } from './Icon';
import { PageEmptyState } from './PageEmptyState';
import { notifyToast } from './toast-context';
import { downloadLibraryItem, WorkspaceLibraryDialog, type LibraryAction } from './WorkspaceLibraryDialogs';
import { loadWorkspaceLibrary, saveWorkspaceLibrary } from './workspace-library-api';
import {
  formatLibrarySize, libraryChildren, libraryDescendants, readLibrarySession, readLibrarySort,
  writeLibrarySession, writeLibrarySort, type LibraryKind, type LibrarySort, type WorkspaceLibraryItem,
} from './workspace-library-model';
import styles from './WorkspaceLibraryPanel.module.css';
import overviewStyles from './WorkspaceOverviewPanel.module.css';
import teamStyles from './TeamSpaceView.module.css';

const KINDS = ['all', 'folder', 'document', 'image', 'website', 'archive', 'other'] as const;
type Category = typeof KINDS[number];
const KIND_ICON: Record<LibraryKind, IconName> = { folder: 'folder', document: 'file-text', image: 'image', website: 'globe', archive: 'file-zip', other: 'file' };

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
  const [loadError, setLoadError] = useState(false);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category>('all');
  const [selection, setSelection] = useState<string[]>([]);
  const [sort, setSort] = useState(() => readLibrarySort(scope));
  const [action, setAction] = useState<LibraryAction | null>(null);
  const [menu, setMenu] = useState<{ item: WorkspaceLibraryItem; left: number; top: number } | null>(null);
  const [filterMenu, setFilterMenu] = useState<{ left: number; top: number } | null>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const checkRef = useRef<HTMLInputElement>(null);
  const loadVersion = useRef(0);
  const saving = useRef(false);
  const ownerId = context?.workspaceMemberId ?? '';
  const canWrite = Boolean(account && context?.memberStatus === 'active' && context.lifecycleState === 'active' && ['owner', 'admin', 'member'].includes(context.role));
  const isAdmin = context?.role === 'owner' || context?.role === 'admin';
  const canEdit = (item: WorkspaceLibraryItem) => canWrite && (item.permissions?.rename ?? (!item.pinned && (isAdmin || item.ownerId === ownerId)));
  const canDelete = (item: WorkspaceLibraryItem) => canEdit(item) && [...libraryDescendants(items, [item.id])].every(id => {
    const descendant = items.find(candidate => candidate.id === id);
    return !descendant || canEdit(descendant);
  });
  const q = query.trim().toLocaleLowerCase();
  const matches = (item: WorkspaceLibraryItem) => !q || item.matchesQuery === true || [item.name, item.text, item.url].some(value => value?.toLocaleLowerCase().includes(q));
  const scopedItems = context?.memberStatus === 'active' && context.lifecycleState === 'active' ? items.filter(item => !item.deletedAt) : [];
  const candidates = scopedItems.filter(matches);
  const filtered = candidates.filter(item => category === 'all' || item.kind === category);
  const children = libraryChildren(scopedItems, filtered, locale, sort);
  const rows: { item: WorkspaceLibraryItem; depth: number }[] = [];
  function appendRows(parent: string | null, depth: number) {
    for (const item of children.get(parent) ?? []) {
      rows.push({ item, depth });
      if (!collapsedFolders.has(item.id)) appendRows(item.id, depth + 1);
    }
  }
  appendRows(null, 0);
  const visible = rows.map(row => row.item);
  const chosen = items.filter(item => selection.includes(item.id));
  const allChecked = visible.length > 0 && visible.every(item => selection.includes(item.id));
  const canDeleteSelection = chosen.some(canDelete);
  const canMoveSelection = canWrite && chosen.some(item => !item.pinned && item.permissions?.move !== false);
  useEffect(() => {
    if (!account || !ownerId || context?.memberStatus !== 'active' || context.lifecycleState !== 'active') return;
    const controller = new AbortController();
    let loading = false;
    setLoadError(false);
    async function refresh(initial = false) {
      if (loading || (!initial && (saving.current || !readLibrarySession(scope).some(item => item.taskFile)))) return;
      const version = ++loadVersion.current;
      loading = true;
      try {
        const next = await loadWorkspaceLibrary(workspaceId, query, controller.signal);
        if (controller.signal.aborted || version !== loadVersion.current || saving.current) return;
        writeLibrarySession(scope, next);
        setItems(next);
        setLoadError(false);
      } catch {
        if (initial && !controller.signal.aborted && version === loadVersion.current) { setItems([]); writeLibrarySession(scope, []); setLoadError(true); }
      } finally {
        loading = false;
      }
    }
    const refreshReferences = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    void refresh(true);
    const timer = window.setInterval(refreshReferences, 15000);
    window.addEventListener('focus', refreshReferences);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', refreshReferences); };
  }, [scope, workspaceId, query, account, ownerId, context?.memberStatus, context?.lifecycleState, context?.role]);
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

  async function commit(next: WorkspaceLibraryItem[], message: string) {
    ++loadVersion.current;
    saving.current = true;
    const result = await saveWorkspaceLibrary(workspaceId, items, next, query).finally(() => { saving.current = false; });
    writeLibrarySession(scope, result.items);
    setItems(result.items);
    setSelection([]);
    const failed = result.results.filter(result => !result.ok);
    if (!failed.length) setAction(null);
    notifyToast({ key: `workspace-library:${scope}`, message: failed.length ? t('workspaceLibrary.partial', { succeeded: result.results.length - failed.length, failed: failed.length }) : message, tone: failed.length ? 'error' : 'success' });
    return result;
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
  function sortBy(key: LibrarySort['key']) {
    const next = { key, descending: sort.key === key ? !sort.descending : key === 'updatedAt' };
    writeLibrarySort(scope, next);
    setSort(next);
  }
  function openAction(next: LibraryAction) { if (menu) menuTrigger.current?.focus(); setMenu(null); setAction(next); }
  function typeLabel(item: WorkspaceLibraryItem) {
    if (item.kind === 'folder') return t('workspaceLibrary.folder');
    const ext = item.name.split('.').pop()?.toLowerCase() ?? '';
    const formats: Record<string, string> = { md: 'Markdown', pdf: 'PDF', doc: 'Word', docx: 'Word', ppt: 'PowerPoint', pptx: 'PowerPoint', xls: 'Excel', xlsx: 'Excel', html: 'HTML', htm: 'HTML', txt: 'TXT', csv: 'CSV', json: 'JSON' };
    return item.url ? t('workspaceLibrary.website') : formats[ext] ?? t(`workspaceLibrary.${item.kind}`);
  }
  function fileRow(item: WorkspaceLibraryItem, depth: number) {
    const folder = item.kind === 'folder';
    const expanded = !collapsedFolders.has(item.id);
    const sourceUpdatedAt = item.taskFile?.updatedAt;
    return <tr key={item.id} className={selection.includes(item.id) ? styles.selectedRow : undefined} data-depth={depth}>
      <td className={styles.checkboxCell}><input type="checkbox" checked={selection.includes(item.id)} aria-label={t('workspaceLibrary.select', { name: item.name })} onChange={() => toggle(item.id)} /></td>
      <td><div className={styles.nameCell} style={{ paddingInlineStart: depth * 20 }}>
        {folder && children.has(item.id) ? <button type="button" className={styles.folderToggle} aria-label={t(expanded ? 'workspaceLibrary.collapseFolder' : 'workspaceLibrary.expandFolder', { name: item.name })} aria-expanded={expanded} onClick={() => toggleFolder(item.id)}><Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} /></button> : <span className={styles.treeSpacer} />}
        <span className={styles.fileIcon}><Icon name={KIND_ICON[item.kind]} size={16} /></span>
        <button type="button" className={`${styles.fileName} ${folder ? styles.folderName : ''}`} aria-label={item.name} title={item.name} onClick={() => { if (folder) toggleFolder(item.id); else openAction({ kind: 'preview', item }); }}>{workspaceLibraryFilenameParts(item).baseName}</button>{item.pinned ? <span className={styles.pinned}>{t('workspaceLibrary.pinned')}</span> : null}
        {item.taskFile && <span className={styles.referenceIcon} role="img" aria-label={t('workspaceLibrary.taskFileReference')} title={t('workspaceLibrary.taskFileReference')}><Icon name="link" size={14} aria-hidden /></span>}
        {item.taskFile?.unavailable ? <span className={overviewStyles.unavailable} title={t('workspaceOverview.sourceUnavailable')}>{t('workspaceOverview.unavailable')}</span>
          : sourceUpdatedAt !== undefined && <span className={overviewStyles.updated}>{t('workspaceOverview.updated')}<time dateTime={new Date(sourceUpdatedAt).toISOString()}>{t('workspaceOverview.updatedAt', { time: formatWorkspaceLibraryRevisionTime(sourceUpdatedAt).replaceAll('-', '/') })}</time></span>}
      </div></td>
      <td>{typeLabel(item)}</td><td title={item.updatedBy}>{item.updatedBy}</td><td><time dateTime={new Date(item.updatedAt).toISOString()} title={new Date(item.updatedAt).toLocaleString(locale)}>{new Date(item.updatedAt).toLocaleDateString(locale)}</time></td><td>{folder || item.url ? '—' : formatLibrarySize(item.size)}</td>
      <td className={styles.actionCell}>{!folder ? <div className={styles.rowActions}>
        <button type="button" className="od-tooltip" aria-label={t('workspaceLibrary.view')} title={t('workspaceLibrary.view')} data-tooltip={t('workspaceLibrary.view')} data-tooltip-placement="bottom" onClick={() => openAction({ kind: 'preview', item })}><Icon name="eye" size={18} aria-hidden /></button>
        {canWrite && item.permissions?.reference !== false && <button type="button" className="od-tooltip" aria-label={t('workspaceLibrary.addToTask')} title={t('workspaceLibrary.addToTask')} data-tooltip={t('workspaceLibrary.addToTask')} data-tooltip-placement="bottom" onClick={() => openAction({ kind: 'task', ids: [item.id] })}><Icon name="chat-ai" size={18} aria-hidden /></button>}
        {canWrite && <button type="button" className="od-tooltip" aria-label={t('workspaceLibrary.actions', { name: item.name })} title={t('workspaceLibrary.rowMore')} data-tooltip={t('workspaceLibrary.rowMore')} data-tooltip-placement="bottom" aria-haspopup="menu" aria-expanded={menu?.item.id === item.id} onClick={event => {
          if (menu?.item.id === item.id) { setMenu(null); return; }
          const rect = event.currentTarget.getBoundingClientRect();
          menuTrigger.current = event.currentTarget;
          setFilterMenu(null);
          setMenu({ item, left: Math.max(8, Math.min(rect.right - 144, window.innerWidth - 152)), top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 190)) });
        }}><Icon name="more-horizontal" size={18} aria-hidden /></button>}
      </div> : null}</td>
    </tr>;
  }
  function menuButton(label: string, icon: IconName, onClick: () => void) { return <button type="button" role="menuitem" onClick={onClick}><Icon name={icon} size={16} />{label}</button>; }
  const selectedTaskFiles = canWrite && chosen.length > 0 && chosen.every(item => item.kind !== 'folder' && item.permissions?.reference !== false);

  const primaryActions = canWrite ? <>
    <button type="button" className={teamStyles.solidBtn} onClick={() => openAction({ kind: 'upload' })}><Icon name="import" size={16} />{t('workspaceLibrary.upload')}</button>
  </> : null;

  const controls = (
    <div className="recent-projects__search">
      <Icon name="search" size={14} />
      <input type="text" role="searchbox" aria-label={t('workspaceLibrary.search')} placeholder={t('workspaceLibrary.search')} value={query} onChange={event => { setQuery(event.target.value); setCollapsedFolders(new Set()); setSelection([]); }} />
      {query ? <button type="button" className="recent-projects__search-clear" aria-label={t('recentProjects.clearFilters')} onClick={() => { setQuery(''); setCollapsedFolders(new Set()); setSelection([]); }}><Icon name="close" size={12} /></button> : null}
    </div>
  );

  return <>
    {primaryActions && (headerActionsTarget === undefined
      ? <div className={teamStyles.headerActions}>{primaryActions}</div>
      : headerActionsTarget ? createPortal(primaryActions, headerActionsTarget) : null)}
    {controlsTarget === undefined ? controls : controlsTarget ? createPortal(controls, controlsTarget) : null}
    <div className={styles.library} data-testid="workspace-library-panel">
    {loadError && <p role="alert">{t('workspaceLibrary.loadError')}</p>}
    {selection.length > 0 ? <div className={styles.bulkbar} role="toolbar" aria-label={t('workspaceLibrary.selected', { count: selection.length })}><strong>{t('workspaceLibrary.selected', { count: selection.length })}</strong><div className={styles.inlineActions}>
      {selectedTaskFiles && <Button variant="ghost" onClick={() => openAction({ kind: 'task', ids: selection })}><Icon name="chat-ai" size={16} />{t('workspaceLibrary.addToTask')}</Button>}
      {canMoveSelection && <Button variant="ghost" onClick={() => openAction({ kind: 'move', ids: selection })}><Icon name="move" size={16} />{t('workspaceLibrary.move')}</Button>}
      {canDeleteSelection && <Button variant="ghost" className={styles.dangerText} onClick={() => openAction({ kind: 'delete', ids: selection })}>{t('workspaceLibrary.delete')}</Button>}
      <Button variant="ghost" onClick={() => setSelection([])}>{t('workspaceLibrary.clear')}</Button>
    </div></div> : null}
    {scopedItems.length > 0 || q || category !== 'all' ? <div className={styles.tableScroll}>
      <table className={styles.table}><colgroup><col className={styles.checkColumn} /><col /><col className={styles.typeColumn} /><col className={styles.personColumn} /><col className={styles.dateColumn} /><col className={styles.sizeColumn} /><col className={styles.actionsColumn} /></colgroup><thead><tr>
        <th className={styles.checkboxCell}><input ref={checkRef} type="checkbox" aria-label={t('workspaceLibrary.selectAll')} checked={allChecked} disabled={!visible.length} onChange={() => setSelection(allChecked ? [] : visible.map(item => item.id))} /></th>
        <th aria-sort={sort.key === 'name' ? sort.descending ? 'descending' : 'ascending' : 'none'}><button onClick={() => sortBy('name')}>{t('workspaceLibrary.name')}<Icon name="arrow-down-up" size={14} /></button></th>
        <th><button ref={filterTrigger} type="button" className={`${styles.typeFilter} ${category !== 'all' ? styles.filterActive : ''}`} aria-label={t('workspaceLibrary.typeFilter')} aria-haspopup="menu" aria-expanded={Boolean(filterMenu)} onClick={event => {
          if (filterMenu) { setFilterMenu(null); return; }
          const rect = event.currentTarget.getBoundingClientRect();
          setMenu(null);
          setFilterMenu({ left: Math.max(8, Math.min(rect.left, window.innerWidth - 168)), top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 270)) });
        }}><span>{t('workspaceLibrary.type')}{category !== 'all' ? ` · ${t(`workspaceLibrary.${category}`)}` : ''}</span><Icon name="sliders" size={14} /></button></th><th>{t('workspaceLibrary.updatedBy')}</th><th aria-sort={sort.key === 'updatedAt' ? sort.descending ? 'descending' : 'ascending' : 'none'}><button onClick={() => sortBy('updatedAt')}>{t('workspaceLibrary.updatedAt')}<Icon name="arrow-down-up" size={14} /></button></th><th>{t('workspaceLibrary.size')}</th><th>{t('workspaceLibrary.operations')}</th>
      </tr></thead><tbody>
        {rows.map(({ item, depth }) => fileRow(item, depth))}
        {rows.length === 0 && <tr className={styles.emptyRow}><td colSpan={7} className={styles.emptyCell}><PageEmptyState title={t('workspaceLibrary.noResults')} search /></td></tr>}
      </tbody></table>
    </div> : <PageEmptyState title={t(q || category !== 'all' ? 'workspaceLibrary.noResults' : 'workspaceLibrary.emptyTitle')} search={Boolean(q || category !== 'all')} />}
    {action && <WorkspaceLibraryDialog action={action} items={items} ownerId={ownerId} displayName={context?.displayName?.trim() || account} workspaceId={workspaceId} workspaceContext={context} onClose={() => setAction(null)} onCommit={commit} />}
    {filterMenu && createPortal(<div ref={filterMenuRef} className={`recent-projects__filter-menu ${styles.filterMenu}`} role="menu" aria-label={t('workspaceLibrary.typeFilter')} style={filterMenu} onKeyDown={event => menuKeyDown(event, filterTrigger.current)}>
      {KINDS.map(kind => <button key={kind} type="button" role="menuitemradio" aria-checked={category === kind} className={category === kind ? 'is-active' : undefined} onClick={() => changeCategory(kind)}>{t(`workspaceLibrary.${kind}`)} ({candidates.filter(item => kind === 'all' || item.kind === kind).length})</button>)}
    </div>, document.body)}
    {menu && createPortal(<div ref={menuRef} className={`recent-projects__card-menu ${styles.rowMenu}`} role="menu" aria-label={menu.item.name} style={{ left: menu.left, top: menu.top }} onKeyDown={event => menuKeyDown(event, menuTrigger.current)}>
      {canEdit(menu.item) && menuButton(t('workspaceLibrary.rename'), 'pencil', () => openAction({ kind: 'rename', item: menu.item }))}
      {canWrite && menu.item.permissions?.download !== false && menu.item.kind !== 'folder' && menuButton(t('workspaceLibrary.download'), 'download', () => { void downloadLibraryItem(menu.item, t); setMenu(null); menuTrigger.current?.focus(); })}
      {canWrite && !menu.item.pinned && menuButton(t('workspaceLibrary.move'), 'move', () => openAction({ kind: 'move', ids: [menu.item.id] }))}
      {canDelete(menu.item) && menuButton(t('workspaceLibrary.delete'), 'trash', () => openAction({ kind: 'delete', ids: [menu.item.id] }))}
    </div>, document.body)}
  </div></>;
}
