import { Modal } from './Modal';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, FieldGroup, FilterChip, FilterChipCount, Input, TreeView, installNativeScrollbars } from '@open-design/components';
import { WORKSPACE_LIBRARY_NAME_MAX_LENGTH, type CollabMemberRole, type CollabSyncStatusResponse, type WorkspaceCollabContext, type WorkspaceKind, type WorkspaceOverviewResponse } from '@open-design/contracts';
import { buildPreviewRedirectGuard, buildPreviewSandboxShim, isPreviewExecutableScriptType, previewHtmlHasLoadTimeLocationNavigation, previewHtmlNeedsDocumentUrl } from '@open-design/contracts/runtime/preview-guards';
import { getStoredUsername } from '../auth/auth';
import { workspaceIdentityCacheKey, workspaceProjectHeaders } from '../collab/workspace-identity';
import { useT } from '../i18n';
import { CustomSelect } from './CustomSelect';
import { ImagePreview } from './ImagePreview';
import { useProjectFileEvents } from '../providers/project-events';
import { requestProjectPreviewDocument } from '../providers/registry';
import { inferProjectFileKind } from '../utils/project-file-kind';
import { randomUUID } from '../utils/uuid';
import {
  categoryLabel, fileCategory, fileSection, fileSubtypeGroups, SECTION_ORDER, sectionLabel, subtypeLabel,
  type FileSection, type FileSubtype,
} from './design-files/fileSection';
import { useServiceThumbnails, type ServiceThumbnails } from './design-files/service-thumbnails';
import { Icon, type IconName } from './Icon';
import { OD_PREVIEW_KEEP_ALIVE, PooledIframe } from './IframeKeepAlivePool';
import { CenteredLoader } from './Loading';
import { OverviewFileComments } from './OverviewFileComments';
import { useInView } from './plugins-home/useInView';
import { projectFallbackVisual } from './project-cover';
import { WorkspaceProjectIcon } from './WorkspaceProjectIcon';
import { loadOverview, loadOverviewFiles, loadOverviewSourceNodes, overviewContentUrl, overviewSourceToView, saveOverview } from './workspace-overview-api';
import { notifyToast } from './toast-context';
import { invalidatePublishedReadonlyPreview, publishedPreviewLink, usePublishedReadonlyPreview } from './published-readonly-preview';
import { addOverviewReferences, filterOverviewItems, moveOverviewItem, overviewDescendants, overviewNameIssue, overviewPath, overviewSourcePath, overviewSourcesAt, overviewTasksAt, ungroupOverviewFolder, type OverviewItem, type OverviewPlacement, type OverviewSession, type OverviewSource, type OverviewSourceKind, type OverviewSourceNode } from './workspace-overview-model';
import styles from './WorkspaceOverviewPanel.module.css';
import pickerStyles from './PublishDialog.module.css';

type Action = { kind: 'reference'; parentId: string | null } | { kind: 'remove' | 'associate'; item: OverviewItem };
type DropTarget = { parentId: string | null; placement?: OverviewPlacement };
const SOURCE_ICONS: Record<OverviewSourceKind, IconName> = { hidesign: 'layout', pixso: 'layers-filled', ai: 'file' };
const SECTION_ICONS: Record<FileSection, IconName> = {
  html: 'layout', sketch: 'draw', image: 'image', document: 'file-text', presentation: 'file',
  spreadsheet: 'file', video: 'file', audio: 'file', code: 'file-code', binary: 'file',
};

interface OverviewPanelProps {
  workspaceId: string;
  workspaceName?: string;
  workspaceKind?: WorkspaceKind;
  workspaceContext?: WorkspaceCollabContext | null;
  active?: boolean;
  commentActionsTarget?: HTMLElement | null;
  fullscreen?: boolean;
  onOpenSource?: (taskId: string, name: string, file?: string) => void | boolean | Promise<void | boolean>;
  onRole?: (role: CollabMemberRole) => void;
}

export function WorkspaceOverviewPanel(props: OverviewPanelProps) {
  const scope = JSON.stringify([getStoredUsername(), props.workspaceId]);
  return <ConnectedOverview key={scope} {...props} />;
}

function ConnectedOverview({ workspaceId, workspaceName, workspaceKind, workspaceContext, active, commentActionsTarget, fullscreen, onOpenSource, onRole }: OverviewPanelProps) {
  const t = useT();
  const [state, setState] = useState<WorkspaceOverviewResponse | null>(null);
  const [error, setError] = useState(false);
  const [reload, setReload] = useState(0);
  const saving = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    let reading = false;
    async function refresh() {
      if (saving.current || reading) return;
      reading = true;
      try {
        const result = await loadOverview(workspaceId, controller.signal);
        if (!controller.signal.aborted && !saving.current) {
          setState(current => current && current.revision > result.revision ? current : result);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted && !saving.current) setError(true);
      } finally {
        reading = false;
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [workspaceId, reload]);

  const role = state?.role;
  useEffect(() => { if (role) onRole?.(role); }, [role, onRole]);

  const persist = useCallback(async (next: OverviewSession) => {
    if (!state || saving.current) throw new Error('UNAVAILABLE');
    saving.current = true;
    try {
      const result = await saveOverview(workspaceId, {
        revision: state.revision, requestId: randomUUID(), items: next.items, folderSequence: next.folderSequence ?? 0,
      });
      setState(result);
    } catch (failure) {
      setReload(value => value + 1);
      throw failure;
    } finally { saving.current = false; }
  }, [state, workspaceId]);

  if (!state || error) return <div className={styles.empty} data-testid="workspace-overview-panel">
    <p role={error ? 'alert' : 'status'}>{t(error ? 'workspaceOverview.loadFailed' : 'common.loading')}</p>
    {error && <Button onClick={() => { setError(false); setReload(value => value + 1); }}>{t('workspaceOverview.retry')}</Button>}
  </div>;

  return <OverviewContent
    workspaceId={workspaceId} workspaceName={workspaceName} workspaceKind={workspaceKind}
    commentActionsTarget={commentActionsTarget} fullscreen={fullscreen}
    active={active} workspaceContext={workspaceContext?.workspaceId === workspaceId && workspaceContext.role === state.role ? workspaceContext : null}
    data={{ items: state.items, folderSequence: state.folderSequence, sources: state.sources.map(overviewSourceToView), sourceNodes: [] }}
    canEdit={state.canEdit} canOpenSource={state.role !== 'guest'} onOpenSource={onOpenSource}
    onCommit={persist} loadCatalog
  />;
}

export function OverviewContent({ workspaceId, workspaceName, workspaceKind, workspaceContext, active = true, commentActionsTarget, fullscreen, data, canEdit, canOpenSource, onOpenSource, onCommit, loadCatalog }: OverviewPanelProps & {
  data: OverviewSession;
  canEdit: boolean;
  canOpenSource?: boolean;
  onCommit: (next: OverviewSession) => void | Promise<void>;
  loadCatalog?: boolean;
}) {
  const t = useT();
  const [optimistic, setOptimistic] = useState<OverviewSession | null>(null);
  const pending = useRef(false);
  const session = optimistic ?? data;
  const { items, sources } = session;
  const [selectedId, setSelectedId] = useState(items.find(item => item.kind === 'reference')?.id ?? '');
  const [lastPreviewId, setLastPreviewId] = useState('');
  const [expanded, setExpanded] = useState(new Set(items.filter(item => item.kind === 'folder').map(item => item.id)));
  const [query, setQuery] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string; error: string } | null>(null);
  const renameInput = useRef<HTMLInputElement>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [interactionError, setInteractionError] = useState('');
  const [menu, setMenu] = useState<{ item: OverviewItem; left: number; top: number } | null>(null);
  const [retainedPreview, setRetainedPreview] = useState<{ itemId: string; key: string; expiresAt: number } | null>(null);
  const [previewGeneration, setPreviewGeneration] = useState(0);
  const [localCommentActions, setLocalCommentActions] = useState<HTMLDivElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);
  const selected = items.find(item => item.id === selectedId);
  const folderSelected = selected?.kind === 'folder';
  const previewItem = folderSelected ? items.find(item => item.id === lastPreviewId) : selected;
  const source = sources.find(candidate => candidate.id === previewItem?.sourceId);
  const sourcePending = loadCatalog && optimistic !== null && previewItem?.kind === 'reference'
    && !data.items.some(item => item.id === previewItem.id && item.sourceId === previewItem.sourceId);
  const canPreview = source && source.preview !== 'unsupported' && !sourcePending;
  const showPreview = !folderSelected || canPreview;
  const displayedReferenceId = selected?.kind === 'reference' && canPreview ? selected.id : undefined;
  useEffect(() => {
    if (displayedReferenceId) setLastPreviewId(displayedReferenceId);
  }, [displayedReferenceId]);

  const previewFor = (item?: OverviewItem, file?: OverviewSource) => {
    if (item?.kind !== 'reference' || !file?.preview || !file.path) return null;
    return { itemId: item.id, source: file, path: file.path,
      key: JSON.stringify([item.id, file.id, file.path, file.updatedAt, file.publishedVersion, canEdit, canOpenSource, previewGeneration]) };
  };
  const activePreview = showPreview && !sourcePending ? previewFor(previewItem, source) : null;
  const retainedItem = retainedPreview && items.find(item => item.id === retainedPreview.itemId);
  const cachedPreview = retainedItem && previewFor(retainedItem, sources.find(file => file.id === retainedItem.sourceId));
  const warmPreview = cachedPreview?.key === retainedPreview?.key ? cachedPreview : null;
  const previews = warmPreview?.key === activePreview?.key ? [activePreview] : [warmPreview, activePreview];
  const warmTaskId = warmPreview?.source.taskId;

  useProjectFileEvents(warmTaskId, Boolean(warmTaskId), event => {
    if (event.type !== 'file-changed' && event.type !== 'project-metadata-changed') return;
    if (warmTaskId) invalidatePublishedReadonlyPreview(warmTaskId);
    setRetainedPreview(null);
    if (activePreview?.source.taskId === warmTaskId) setPreviewGeneration(value => value + 1);
  });
  useEffect(() => {
    if (!retainedPreview) return;
    if (!warmPreview?.key) {
      setRetainedPreview(null);
      return;
    }
    const timer = window.setTimeout(() => setRetainedPreview(null), Math.max(0, retainedPreview.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [retainedPreview, warmPreview?.key]);

  const filtered = filterOverviewItems(items, sources, query, 'all');
  const filtering = Boolean(query.trim());
  const treeExpanded = filtering ? new Set(filtered.filter(item => item.kind === 'folder').map(item => item.id)) : expanded;
  const sourceName = (value: OverviewSourceKind) => t(`workspaceOverview.source.${value}`);
  const updated = (item: OverviewItem) => {
    const source = sources.find(candidate => candidate.id === item.sourceId);
    return source?.updated ?? (source ? source.updatedAt > (item.linkedAt ?? 0) : false);
  };
  const formatDate = (value: number) => {
    const date = new Date(value);
    const pad = (part: number) => String(part).padStart(2, '0');
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  };
  function openSource(file?: string) {
    if (!source?.taskId || !onOpenSource) return;
    if (canOpenSource) onOpenSource(source.taskId, source.conversation, file);
    else notifyToast({ message: t('workspaceOverview.memberRequired'), tone: 'error' });
  }
  const parentId = selected?.kind === 'folder' ? selected.id : selected?.parentId ?? null;
  const portalTarget = root.current?.closest<HTMLElement>('[data-overview-surface]') ?? root.current;

  useEffect(() => { renameInput.current?.focus(); renameInput.current?.select(); }, [editing?.id]);

  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const close = (event: Event) => {
      if (event.target instanceof Node && (menuRef.current?.contains(event.target) || menuTrigger.current?.contains(event.target))) return;
      setMenu(null);
    };
    document.addEventListener('pointerdown', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => { document.removeEventListener('pointerdown', close, true); window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [menu]);

  function allowEdit() {
    if (!canEdit) {
      notifyToast({ message: t('workspaceOverview.adminRequired'), tone: 'error' });
      return false;
    }
    return !pending.current;
  }

  function commit(next: OverviewSession) {
    setOptimistic(next);
    setInteractionError('');
    const result = onCommit(next);
    if (!result) return;
    pending.current = true;
    void result.catch(error => {
      const message = error instanceof Error ? error.message : '';
      setInteractionError(t(message === 'ADMIN_REQUIRED' ? 'workspaceOverview.adminRequired'
        : message === 'REVISION_CONFLICT' ? 'workspaceOverview.conflict'
        : message === 'SOURCE_CHANGED' ? 'workspaceOverview.sourceChanged' : 'workspaceOverview.saveFailed'));
    }).finally(() => { pending.current = false; setOptimistic(null); });
  }
  function revealItem(id: string, nextItems: OverviewItem[]) {
    const ancestors = new Set(expanded);
    let item = nextItems.find(candidate => candidate.id === id);
    while (item?.parentId) { ancestors.add(item.parentId); item = nextItems.find(candidate => candidate.id === item?.parentId); }
    setExpanded(ancestors);
  }
  function finishRename(save = true) {
    if (!editing) return items;
    if (!allowEdit()) return null;
    const item = items.find(candidate => candidate.id === editing.id);
    if (!item) { setEditing(null); return items; }
    const issue = overviewNameIssue(items, item.parentId, editing.name, item.id);
    if (issue) { setEditing({ ...editing, error: t(`workspaceOverview.issue.${issue}`) }); return null; }
    const renamed = items.map(candidate => candidate.id === item.id ? { ...candidate, name: editing.name.trim() } : candidate);
    if (save) commit({ ...session, items: renamed });
    setEditing(null);
    return renamed;
  }
  function startRename(item: OverviewItem) {
    if (!allowEdit() || !finishRename()) return;
    setMenu(null); setQuery(''); setSelectedId(item.id);
    revealItem(item.id, items);
    setEditing({ id: item.id, name: item.name, error: '' });
  }
  function createFolder(targetId: string | null) {
    if (!allowEdit()) return;
    const currentItems = finishRename(false);
    if (!currentItems) return;
    const target = currentItems.find(item => item.id === targetId);
    const destination = target?.parentId ?? null;
    let number = (session.folderSequence ?? 0) + 1;
    while (overviewNameIssue(currentItems, destination, t('workspaceOverview.defaultFolderName', { n: number }), target?.id)) number++;
    const folder: OverviewItem = { id: randomUUID(), parentId: destination, name: t('workspaceOverview.defaultFolderName', { n: number }), kind: 'folder' };
    const nextItems = target
      ? currentItems.flatMap(item => item.id === target.id ? [folder, { ...item, parentId: folder.id }] : [item])
      : [...currentItems, folder];
    commit({ ...session, items: nextItems, folderSequence: number });
    setSelectedId(folder.id); setMenu(null); setQuery(''); setInteractionError('');
    revealItem(target?.id ?? folder.id, nextItems);
  }
  function ungroupFolder(folder: OverviewItem) {
    if (!allowEdit()) return;
    const currentItems = finishRename(false);
    if (!currentItems) return;
    const nextItems = ungroupOverviewFolder(currentItems, folder.id);
    setMenu(null);
    if (typeof nextItems === 'string') { setInteractionError(t('workspaceOverview.issue.duplicate')); return; }
    const nextSelectedId = selectedId === folder.id
      ? currentItems.find(item => item.parentId === folder.id)?.id ?? folder.parentId ?? nextItems[0]?.id ?? ''
      : selectedId;
    commit({ ...session, items: nextItems });
    setSelectedId(nextSelectedId); setQuery(''); setInteractionError('');
    revealItem(nextSelectedId, nextItems);
  }
  function rowDropTarget(event: DragEvent<HTMLDivElement>, item: OverviewItem): DropTarget {
    const rect = event.currentTarget.getBoundingClientRect();
    const offset = rect.height ? (event.clientY - rect.top) / rect.height : 0.5;
    if (item.kind === 'folder' && offset > 0.25 && offset < 0.75) return { parentId: item.id };
    return { parentId: item.parentId, placement: { id: item.id, position: offset < 0.5 ? 'before' : 'after' } };
  }
  function dragOver(event: DragEvent, destination: DropTarget) {
    event.stopPropagation();
    if (!draggingId) return;
    const moving = items.find(item => item.id === draggingId);
    const result = moveOverviewItem(items, draggingId, destination.parentId, destination.placement);
    if ((!destination.placement && moving?.parentId === destination.parentId) || result === 'invalidMove') { event.dataTransfer.dropEffect = 'none'; setDropTarget(null); return; }
    event.preventDefault(); event.dataTransfer.dropEffect = 'move'; setDropTarget(destination);
  }
  function drop(event: DragEvent, destination: DropTarget) {
    event.stopPropagation();
    if (!draggingId || !allowEdit()) return;
    event.preventDefault();
    const result = moveOverviewItem(items, draggingId, destination.parentId, destination.placement);
    if (typeof result === 'string') setInteractionError(t(`workspaceOverview.issue.${result}`));
    else {
      commit({ ...session, items: result }); setSelectedId(draggingId); setInteractionError(''); setQuery('');
      revealItem(draggingId, result);
    }
    setDraggingId(null); setDropTarget(null);
  }
  function openMenu(item: OverviewItem, trigger: HTMLElement, position?: { left: number; top: number }) {
    menuTrigger.current = trigger;
    const rect = trigger.getBoundingClientRect();
    setMenu({ item, left: Math.max(8, Math.min(position?.left ?? rect.right - 144, window.innerWidth - 152)), top: Math.max(8, Math.min(position?.top ?? rect.bottom + 4, window.innerHeight - 190)) });
  }
  function begin(next: Action) {
    if (!allowEdit() || !finishRename()) return;
    if (menu) {
      const trigger = menuTrigger.current;
      (trigger?.matches('button') ? trigger : trigger?.closest<HTMLElement>('[role="treeitem"]'))?.focus();
    }
    setMenu(null); setAction(next);
  }
  function status(item: OverviewItem, includeTime = false) {
    if (item.kind !== 'reference') return null;
    const itemSource = sources.find(candidate => candidate.id === item.sourceId);
    if (!itemSource && loadCatalog && !optimistic) {
      return <span className={styles.unavailable} title={t('workspaceOverview.sourceUnavailable')}>{t('workspaceOverview.unavailable')}</span>;
    }
    if (!updated(item)) return null;
    const time = itemSource ? t('workspaceOverview.updatedAt', { time: formatDate(itemSource.updatedAt) }) : '';
    return <span className={styles.updated} title={`${t('workspaceOverview.updated')}${time}`}>{t('workspaceOverview.updated')}{includeTime && itemSource && <time dateTime={new Date(itemSource.updatedAt).toISOString()}>{time}</time>}</span>;
  }
  return <div ref={root} className={styles.overview} data-testid="workspace-overview-panel">
    <div className={styles.workspace}>
      <aside className={styles.sidebar} aria-label={t('workspaceOverview.directory')} onDragOver={event => dragOver(event, { parentId: null })} onDrop={event => drop(event, { parentId: null })}
        onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropTarget(null); }}>
        <div className={styles.directoryHeader}><strong>{t('workspaceOverview.directory')}</strong><div>
          <Button variant="ghost" size="icon" className="od-tooltip" data-tooltip={t('workspaceOverview.newFolder')} data-tooltip-placement="bottom" title={t('workspaceOverview.newFolder')} aria-label={t('workspaceOverview.newFolder')} aria-disabled={!canEdit} onClick={() => createFolder(selectedId || null)}><Icon name="folder" size={16} /></Button>
          <Button variant="ghost" size="icon" className="od-tooltip" data-tooltip={t('workspaceOverview.newReference')} data-tooltip-placement="bottom" title={t('workspaceOverview.newReference')} aria-label={t('workspaceOverview.newReference')} aria-disabled={!canEdit} onClick={() => begin({ kind: 'reference', parentId })}><Icon name="plus" size={16} /></Button>
        </div></div>
        <div className={styles.search}><Icon name="search" size={16} /><Input type="search" aria-label={t('workspaceOverview.search')} placeholder={t('workspaceOverview.search')} value={query} onChange={event => setQuery(event.target.value)} /></div>
        <div className={styles.tree}>
          <TreeView label={t('workspaceOverview.directory')} items={filtered.map(item => ({ ...item, label: item.name }))} value={selectedId} expanded={treeExpanded} onExpandedChange={setExpanded} onSelect={setSelectedId}
            expandLabel={name => t('workspaceOverview.expand', { name })} collapseLabel={name => t('workspaceOverview.collapse', { name })}
            getRowProps={node => {
              const item = items.find(candidate => candidate.id === node.id)!;
              return {
                draggable: canEdit && !editing,
                'data-dragging': draggingId === item.id || undefined,
                'data-drop-target': dropTarget && !dropTarget.placement && dropTarget.parentId === item.id || undefined,
                'data-drop-position': dropTarget?.placement?.id === item.id ? dropTarget.placement.position : undefined,
                onContextMenu: event => {
                  if (event.target instanceof Element && event.target.closest('input')) return;
                  event.preventDefault(); event.stopPropagation(); setSelectedId(item.id);
                  openMenu(item, event.currentTarget, { left: event.clientX, top: event.clientY });
                },
                onDoubleClick: event => { if (!(event.target instanceof Element) || event.target.closest('button, input')) return; event.stopPropagation(); startRename(item); },
                onDragStart: event => {
                  if (!canEdit || pending.current || editing || (event.target instanceof Element && event.target.closest('button, input'))) { event.preventDefault(); return; }
                  event.stopPropagation(); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', item.id);
                  setDraggingId(item.id); setMenu(null); setInteractionError('');
                },
                onDragOver: event => dragOver(event, rowDropTarget(event, item)), onDrop: event => drop(event, rowDropTarget(event, item)),
                onDragEnd: () => { setDraggingId(null); setDropTarget(null); },
              };
            }}
            renderLabel={node => editing?.id === node.id ? <Input ref={renameInput} className={styles.renameInput} aria-label={t('workspaceOverview.rename')} aria-invalid={Boolean(editing.error)} aria-describedby={editing.error ? 'overview-rename-error' : undefined} value={editing.name} maxLength={WORKSPACE_LIBRARY_NAME_MAX_LENGTH}
              onClick={event => event.stopPropagation()} onChange={event => setEditing({ ...editing, name: event.target.value, error: '' })} onBlur={() => finishRename()}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); finishRename(); }
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setEditing(null); }
              }} /> : <span className={`${styles.itemName} od-tooltip`} data-tooltip-placement="bottom" data-tooltip-align="start" onPointerOverCapture={event => {
                const label = event.currentTarget;
                if (!draggingId && label.scrollWidth > label.clientWidth) label.dataset.tooltip = node.label;
                else delete label.dataset.tooltip;
              }}>{node.label}</span>}
            renderIcon={node => { const item = items.find(candidate => candidate.id === node.id)!; return <Icon name={item.kind === 'folder' ? 'folder' : 'file'} size={16} />; }}
            renderActions={node => { const item = items.find(candidate => candidate.id === node.id)!; return <>{status(item)}<Button variant="ghost" size="icon" className={`${styles.more} od-tooltip`} data-tooltip={t('nextStep.more')} data-tooltip-placement="bottom" aria-haspopup="menu" aria-expanded={menu?.item.id === item.id} aria-label={t('workspaceOverview.more', { name: item.name })} onClick={event => openMenu(item, event.currentTarget)}><Icon name="more-horizontal" size={16} /></Button></>; }} />
          {filtered.length === 0 && <p className={styles.noResults}>{t(items.length === 0 ? 'workspaceOverview.directoryEmpty' : 'workspaceOverview.directoryNoMatches')}</p>}
        </div>
        {editing?.error && <p id="overview-rename-error" className={styles.error} role="alert">{editing.error}</p>}
        {interactionError && <p className={styles.error} role="alert">{interactionError}</p>}
        <div className={styles.directoryFooter} data-root-drop-target={dropTarget && !dropTarget.placement && dropTarget.parentId === null || undefined}>{draggingId ? t('workspaceOverview.rootDropHint') : t('workspaceOverview.count', { n: items.filter(item => item.kind === 'reference').length })}</div>
      </aside>
      <section className={styles.preview} aria-label={t('workspaceOverview.preview')}>
        {showPreview && previewItem && <header className={styles.previewHeader}>
          <div className={styles.previewHeading}><h2>{previewItem.name}</h2>{status(previewItem, true)}</div>
          {source && <div className={styles.metadata}>
            <span className={styles.metadataEntry}><span>{t('workspaceOverview.owningTask')}</span><Button variant="link-text" className={styles.metadataLink} aria-disabled={source.taskId && !canOpenSource ? true : undefined} onClick={() => openSource()}>{source.conversation}</Button></span>
            <span className={styles.metadataEntry}><span>{t('workspaceOverview.originalFileName')}</span><Button variant="link-text" className={styles.metadataLink} aria-disabled={source.taskId && !canOpenSource ? true : undefined} onClick={() => openSource(source.path)}>{source.name}</Button></span>
          </div>}
          <div className={styles.previewActions}>
            <div ref={setLocalCommentActions} />
            <Button variant="ghost" size="icon" className="od-tooltip" aria-label={t('workspaceOverview.more', { name: previewItem.name })} title={t('nextStep.more')} data-tooltip={t('nextStep.more')} data-tooltip-placement="bottom" aria-haspopup="menu" onClick={event => openMenu(previewItem, event.currentTarget)}><Icon name="more-horizontal" size={18} /></Button>
          </div>
        </header>}
        <div className={styles.stage}>
          {previews.map(preview => {
            if (!preview) return null;
            const previewActive = preview.key === activePreview?.key;
            const onRuntimeLoaded = (expiresAt: number) => setRetainedPreview({ itemId: preview.itemId, key: preview.key, expiresAt });
            const content = <OverviewLivePreview source={preview.source} url={overviewContentUrl(workspaceId, preview.itemId, preview.path)}
              context={workspaceContext} active={active && preview.key === activePreview?.key} generation={previewGeneration}
              onRuntimeLoaded={onRuntimeLoaded} />;
            const taskId = preview.source.taskId;
            const commentTarget = commentActionsTarget ?? localCommentActions;
            return <div key={preview.key} className={styles.livePreview} hidden={!previewActive}>
              {preview.source.preview === 'html' && taskId && canOpenSource
                && workspaceContext?.workspaceId === workspaceId && workspaceContext.memberStatus === 'active'
                && workspaceContext.lifecycleState === 'active' && workspaceContext.role !== 'guest'
                ? <OverviewFileComments key={workspaceIdentityCacheKey(workspaceContext)} taskId={taskId} path={preview.path}
                    version={preview.source.publishedVersion} context={workspaceContext} actionsTarget={commentTarget}
                    fullscreen={fullscreen} onRuntimeLoaded={onRuntimeLoaded} onOpenTask={onOpenSource
                      ? () => onOpenSource(taskId, preview.source.conversation, preview.path)
                      : undefined}
                    active={active && previewActive}>{content}</OverviewFileComments>
                : content}
            </div>;
          })}
          {showPreview && !activePreview && (sourcePending ? <OverviewPreviewLoading />
            : source?.html ? <OverviewHtmlPreview key={source.id} html={source.html} name={source.name} />
            : source ? <div className={styles.document}><div className={styles.documentType}><Icon name={SOURCE_ICONS[source.kind]} size={22} />{sourceName(source.kind)}</div><h3>{source.name}</h3><pre>{source.text}</pre></div>
              : <div className={styles.empty}><div className={styles.emptyIcon}><Icon name="file" size={28} /></div><h3>{t(loadCatalog && previewItem?.kind === 'reference' ? 'workspaceOverview.sourceUnavailable' : 'workspaceOverview.emptyTitle')}</h3><p>{t(loadCatalog && previewItem?.kind === 'reference' ? 'workspaceOverview.sourceUnavailableHint' : 'workspaceOverview.emptyHint')}</p>
                <Button aria-disabled={!canEdit} onClick={() => previewItem?.kind === 'reference' ? begin({ kind: 'associate', item: previewItem }) : begin({ kind: 'reference', parentId: null })}><Icon name="link" size={16} />{t('workspaceOverview.associate')}</Button>
              </div>)}
        </div>
      </section>
    </div>
    {menu && portalTarget && createPortal(<div ref={menuRef} className={`recent-projects__card-menu ${styles.menu}`} role="menu" aria-label={menu.item.name} style={{ left: menu.left, top: menu.top }} onKeyDown={event => {
      const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape' || event.key === 'Tab') { setMenu(null); if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); const trigger = menuTrigger.current; (trigger?.matches('button') ? trigger : trigger?.closest<HTMLElement>('[role="treeitem"]'))?.focus(); } }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); buttons[(index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }
    }}>
      {menu.item.kind === 'reference' ? <button role="menuitem" aria-disabled={!canEdit} onClick={() => begin({ kind: 'associate', item: menu.item })}><Icon name="link" size={16} />{t('workspaceOverview.replace')}</button>
        : <button role="menuitem" aria-disabled={!canEdit} onClick={() => createFolder(menu.item.id)}><Icon name="folder" size={16} />{t('workspaceOverview.newFolder')}</button>}
      <button role="menuitem" aria-disabled={!canEdit} onClick={() => startRename(menu.item)}><Icon name="pencil" size={16} />{t('workspaceOverview.rename')}</button>
      {menu.item.kind === 'folder' && <button role="menuitem" aria-disabled={!canEdit} onClick={() => ungroupFolder(menu.item)}><Icon name="minus-circle" size={16} />{t('workspaceOverview.ungroupFolder')}</button>}
      <button role="menuitem" aria-disabled={!canEdit} onClick={() => begin({ kind: 'remove', item: menu.item })}><Icon name="trash" size={16} />{t(menu.item.kind === 'folder' ? 'workspaceOverview.removeFolder' : 'workspaceOverview.removeReference')}</button>
    </div>, portalTarget)}
    {action && portalTarget && createPortal(<OverviewActionDialog key={JSON.stringify(action)} action={action} session={session} loadCatalog={loadCatalog} workspaceId={workspaceId} workspaceName={workspaceName} workspaceKind={workspaceKind} workspaceContext={workspaceContext} onClose={() => setAction(null)} onSave={(next, id) => {
      if (!allowEdit()) return;
      commit(next); setAction(null); setQuery('');
      if (id) { setSelectedId(id); setExpanded(new Set(next.items.filter(item => item.kind === 'folder').map(item => item.id))); }
      else if (!next.items.some(item => item.id === selectedId)) setSelectedId(next.items.find(item => item.kind === 'reference')?.id ?? next.items[0]?.id ?? '');
    }} />, portalTarget)}
  </div>;
}

function OverviewPreviewLoading({ preparing = false }: { preparing?: boolean }) {
  const t = useT();
  return <div className={styles.previewLoading} aria-busy="true"><CenteredLoader label={t(preparing ? 'workspaceOverview.preparingPreview' : 'fileViewer.loading')} /></div>;
}

const PREVIEW_SYNC_STALL_MS = 60_000;

// A team reference can be readable before the local task exists. The scoped
// status read starts first-open synchronization and reports ongoing transfers.
function OverviewSyncWait({ taskId, context, onReady }: {
  taskId: string; context: WorkspaceCollabContext; onReady: () => void;
}) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const stop = () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
    const fail = () => {
      if (controller.signal.aborted) return;
      stop();
      setFailed(true);
    };
    let deadline = window.setTimeout(fail, PREVIEW_SYNC_STALL_MS);
    async function check() {
      const response = await fetch(`/api/projects/${encodeURIComponent(taskId)}/collab/status`, {
        cache: 'no-store', headers: workspaceProjectHeaders(context), signal: controller.signal,
      });
      if (!response.ok) return fail();
      const status: CollabSyncStatusResponse = await response.json();
      if (controller.signal.aborted) return;
      const downloading = status.contentTransferState?.status === 'downloading';
      // Bound an unanswered request or empty placeholder, not a live transfer.
      if (downloading) {
        window.clearTimeout(deadline);
        deadline = window.setTimeout(fail, PREVIEW_SYNC_STALL_MS);
      }
      if (status.awaitingFirstMaterialization || downloading) {
        timer = window.setTimeout(() => { void check().catch(fail); }, 1000);
        return;
      }
      // Sync may already have completed between the failed preview and this read.
      stop();
      onReady();
    }
    void check().catch(fail);
    return stop;
  }, [taskId, context, onReady]);

  return failed ? <p className={styles.noResults}>{t('workspaceOverview.runtimePreviewUnavailable')}</p>
    : <OverviewPreviewLoading preparing />;
}

function OverviewHtmlFrame({ name, src, srcDoc, cacheKey, publishedUrl, allowScripts, onLoad }: {
  name: string; src?: string; srcDoc?: string; cacheKey?: string; publishedUrl?: string; allowScripts?: boolean; onLoad?: () => void;
}) {
  const [loadedContent, setLoadedContent] = useState<string>();
  const [linkedSrc, setLinkedSrc] = useState<string>();
  const frame = useRef<HTMLIFrameElement | null>(null);
  const content = linkedSrc ?? srcDoc ?? src;
  const loading = !content || loadedContent !== content;
  useEffect(() => {
    if (!srcDoc || !publishedUrl || linkedSrc) return;
    const entry = publishedUrl;
    function followLink(event: MessageEvent) {
      if (event.source !== frame.current?.contentWindow || event.data?.type !== 'od:preview-open-file') return;
      const { fileName, search, hash } = event.data;
      // The preview bridge intercepts local links before the frame navigates.
      // Keep the original entry parked while browsing the linked snapshot page.
      const target = publishedPreviewLink(entry, fileName, search, hash);
      if (target) setLinkedSrc(target);
    }
    window.addEventListener('message', followLink);
    return () => window.removeEventListener('message', followLink);
  }, [linkedSrc, publishedUrl, srcDoc]);

  const handleLoad = () => {
    if (frame.current && src) frame.current.dataset.odLoadedSrc = src;
    if (srcDoc && !linkedSrc) {
      const child = frame.current?.contentWindow;
      child?.postMessage({ type: 'od-edit-mode', enabled: false }, '*');
      child?.postMessage({ type: 'od:comment-mode', enabled: false }, '*');
      child?.postMessage({ type: 'od:inspect-mode', enabled: false }, '*');
    }
    setLoadedContent(content);
    if (loading) onLoad?.();
  };
  if (cacheKey && content && !linkedSrc && OD_PREVIEW_KEEP_ALIVE) return <>
    <PooledIframe ref={frame} cacheKey={cacheKey} title={name} className={styles.frame} sandbox="allow-scripts" referrerPolicy="no-referrer"
      src={src ?? 'about:blank'} srcDoc={srcDoc} aria-busy={loading} aria-hidden={loading ? true : undefined} tabIndex={loading ? -1 : 0}
      data-od-active="true" onLoad={handleLoad} />
    {loading && <OverviewPreviewLoading />}
  </>;
  return <>
    {content && <iframe ref={frame} title={name} className={styles.frame} sandbox={src || cacheKey || allowScripts ? 'allow-scripts' : ''} referrerPolicy="no-referrer"
      src={linkedSrc ?? src} srcDoc={linkedSrc ? undefined : srcDoc} aria-busy={loading} onLoad={handleLoad} />}
    {loading && <OverviewPreviewLoading />}
  </>;
}

function OverviewLivePreview({ source, url, context, active, generation, onRuntimeLoaded }: {
  source: OverviewSource; url: string; context?: WorkspaceCollabContext | null; active: boolean; generation: number; onRuntimeLoaded: (expiresAt: number) => void;
}) {
  const t = useT();
  const { preview, taskId, path, name, fileKind } = source;
  const [retried, setRetried] = useState(false);
  const published = usePublishedReadonlyPreview({ taskId, file: path, context, version: source.publishedVersion,
    refresh: retried ? `${generation}:synced` : generation,
    enabled: active && preview === 'html' });
  const parkedPublishedSource = !active && preview === 'html' && Boolean(context && source.publishedVersion);
  const hasPublishedPreview = Boolean(published.preview);
  const [content, setContent] = useState<{ text: string; runtime?: { url: string; expiresAt: number } | null; missing?: boolean } | null>(null);
  const [error, setError] = useState(false);
  const retryAfterSync = useCallback(() => {
    setContent(null);
    setRetried(true);
  }, []);
  useEffect(() => {
    if (parkedPublishedSource || hasPublishedPreview || published.pending || (preview !== 'text' && preview !== 'html')) return;
    const controller = new AbortController();
    void fetch(url, { cache: 'no-store', signal: controller.signal })
      .then(response => {
        if (!response.ok) throw new Error('Preview unavailable');
        return response.text();
      })
      .then(async text => {
        if (controller.signal.aborted) return;
        if (preview === 'html' && taskId && path && previewHtmlNeedsDocumentUrl(text)) {
          const { scope, missing } = await requestProjectPreviewDocument(taskId, path, controller.signal, context);
          if (!controller.signal.aborted) setContent({ text, missing, runtime: scope && { url: scope.documentUrl, expiresAt: scope.expiresAt } });
        } else setContent({ text });
      })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [url, preview, taskId, path, context, parkedPublishedSource, hasPublishedPreview, published.pending, retried]);

  if (parkedPublishedSource) return null;
  if (published.preview) {
    const { url: src, document, cacheKey, expiresAt } = published.preview;
    const srcDoc = document?.srcDoc;
    return <OverviewHtmlFrame key={cacheKey} name={name} src={srcDoc ? undefined : src} srcDoc={srcDoc} cacheKey={cacheKey} publishedUrl={src}
      onLoad={() => onRuntimeLoaded(expiresAt)} />;
  }
  if (published.pending) return <OverviewPreviewLoading />;
  if (error || preview === 'unsupported') return <p className={styles.noResults}>{t('workspaceOverview.previewUnavailable')}</p>;
  if (preview === 'html') {
    if (!content) return <OverviewPreviewLoading />;
    if (content.runtime === null) {
      if (content.missing && !retried && active && taskId && context?.workspaceType === 'team' && context.memberStatus === 'active'
        && context.lifecycleState === 'active' && context.role !== 'guest') {
        return <OverviewSyncWait taskId={taskId} context={context} onReady={retryAfterSync} />;
      }
      return <p className={styles.noResults}>{t('workspaceOverview.runtimePreviewUnavailable')}</p>;
    }
    if (content.runtime) {
      const { url: runtimeUrl, expiresAt } = content.runtime;
      return <OverviewHtmlFrame name={name} src={runtimeUrl} onLoad={() => onRuntimeLoaded(expiresAt)} />;
    }
    return <OverviewHtmlPreview html={content.text} name={name} baseUrl={url} />;
  }
  if (preview === 'text') return <div className={styles.document}><h3>{name}</h3>{!content
    ? <p role="status">{t('common.loading')}</p> : <pre>{content.text}</pre>}</div>;
  if (fileKind === 'image') return <ImagePreview src={url} name={name} onError={() => setError(true)}/>;
  if (fileKind === 'video') return <video className={styles.previewMedia} src={url} controls onError={() => setError(true)} />;
  if (fileKind === 'audio') return <audio className={styles.previewMedia} src={url} controls onError={() => setError(true)} />;
  return <iframe title={name} className={styles.frame} sandbox="" referrerPolicy="no-referrer" src={url} />;
}

function OverviewHtmlPreview({ html, name, baseUrl }: {
  html: string; name: string; baseUrl?: string;
}) {
  const [previewDocument, setPreviewDocument] = useState({ srcDoc: '', allowScripts: false });
  useEffect(() => {
    const preview = new DOMParser().parseFromString(html, 'text/html');
    const allowScripts = Array.from(preview.scripts).some(script => isPreviewExecutableScriptType(script.getAttribute('type')));
    installNativeScrollbars(preview.documentElement);
    if (baseUrl) {
      preview.querySelectorAll('base, meta[http-equiv]').forEach(node => node.remove());
      const base = preview.createElement('base');
      base.href = new URL(baseUrl, window.location.origin).href;
      const policy = preview.createElement('meta');
      policy.httpEquiv = 'Content-Security-Policy';
      const origin = new URL(base.href).origin;
      policy.content = `default-src 'none'; base-uri ${origin}; style-src ${origin} 'unsafe-inline'; img-src ${origin} data:; font-src ${origin} data:; media-src ${origin}; form-action 'none'`;
      if (allowScripts) {
        const assets = new URL('./', base.href).href;
        policy.content += `; script-src 'unsafe-inline' 'unsafe-eval' ${assets} data: blob:`;
        preview.head.insertAdjacentHTML('afterbegin', buildPreviewSandboxShim() + buildPreviewRedirectGuard({
          blockLoadTimeScriptRedirect: previewHtmlHasLoadTimeLocationNavigation(html),
        }));
      }
      preview.head.prepend(policy, base);
    }
    setPreviewDocument({ srcDoc: `<!doctype html>${preview.documentElement.outerHTML}`, allowScripts });
  }, [html, baseUrl]);
  return <OverviewHtmlFrame name={name} srcDoc={previewDocument.srcDoc} allowScripts={previewDocument.allowScripts} />;
}

function OverviewActionDialog({ action, session, loadCatalog, workspaceId, workspaceName, workspaceKind, workspaceContext, onClose, onSave }: { action: Action; session: OverviewSession; loadCatalog?: boolean; workspaceId: string; workspaceName?: string; workspaceKind?: WorkspaceKind; workspaceContext?: WorkspaceCollabContext | null; onClose: () => void; onSave: (next: OverviewSession, selectedId?: string) => void }) {
  const t = useT();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const item = 'item' in action ? action.item : undefined;
  const [destination, setDestination] = useState(item?.parentId ?? ('parentId' in action ? action.parentId : null) ?? '');
  const [catalog, setCatalog] = useState<OverviewSourceNode[] | null>(loadCatalog ? null : session.sourceNodes);
  const [pickedSources, setPickedSources] = useState<OverviewSource[]>(session.sources);
  const [catalogError, setCatalogError] = useState(false);
  const [sourceIds, setSourceIds] = useState<string[]>(item?.sourceId ? [item.sourceId] : []);
  const [error, setError] = useState('');
  const excluded = item ? overviewDescendants(session.items, item.id) : new Set<string>();
  const folders = session.items.filter(candidate => candidate.kind === 'folder');
  const title = action.kind === 'remove' ? t(item?.kind === 'folder' ? 'workspaceOverview.removeFolder' : 'workspaceOverview.removeReference') : t(`workspaceOverview.action.${action.kind}`);
  const sourceSelection = action.kind === 'associate' || action.kind === 'reference';
  const multiple = action.kind === 'reference';
  useEffect(() => {
    if (!sourceSelection || !loadCatalog) return;
    const controller = new AbortController();
    void loadOverviewSourceNodes(workspaceId, controller.signal)
      .then(result => { if (!controller.signal.aborted) setCatalog(result.nodes); })
      .catch(() => { if (!controller.signal.aborted) setCatalogError(true); });
    return () => controller.abort();
  }, [workspaceId, sourceSelection, loadCatalog]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = root.current;
    (node?.querySelector<HTMLElement>('input[type="search"]') ?? node?.querySelector<HTMLElement>('[role="combobox"]') ?? node?.querySelector<HTMLElement>('button'))?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  function save() {
    let items = session.items;
    const sourceId = sourceIds[0];
    if (action.kind === 'remove' && item) items = items.filter(candidate => !excluded.has(candidate.id));
    else if (action.kind === 'associate' && item) {
      if (!sourceId) return;
      items = items.map(candidate => candidate.kind === 'reference' && candidate.id === item.id ? { ...candidate, sourceId, linkedAt: Date.now() } : candidate);
    } else {
      if (!sourceIds.length) return;
      const next = addOverviewReferences(items, sourceIds.map(id => pickedSources.find(source => source.id === id)!), destination || null, Date.now());
      if (typeof next === 'string') { setError(t(`workspaceOverview.issue.${next}`)); return; }
      onSave({ ...session, items: next, sources: pickedSources }, next[items.length]?.id); return;
    }
    onSave({ ...session, items, sources: pickedSources }, action.kind === 'remove' ? undefined : item?.id);
  }
  if (action.kind === 'remove') {
    return (
      <Modal
        alert
        title={title}
        description={t(item?.kind === 'folder' ? 'workspaceOverview.removeFolderHint' : 'workspaceOverview.removeReferenceHint', { name: item?.name ?? '', n: excluded.size - 1 })}
        cancelLabel={t('common.cancel')}
        confirmLabel={t('common.delete')}
        onCancel={onClose}
        onConfirm={save}
      />
    );
  }
  return <div ref={root} onKeyDown={event => {
    if (event.key !== 'Tab') return;
    const nodes = Array.from(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input, select, [role="treeitem"][tabindex="0"]') ?? []);
    if (event.shiftKey && document.activeElement === nodes[0]) { event.preventDefault(); nodes.at(-1)?.focus(); }
    else if (!event.shiftKey && document.activeElement === nodes.at(-1)) { event.preventDefault(); nodes[0]?.focus(); }
  }}><Dialog as="form" ariaLabelledBy={id} className={`${styles.dialog}${sourceSelection ? ` ${styles.sourceDialog}` : ''}`} backdropClassName={styles.dialogBackdrop} onClose={onClose} closeOnEscape onSubmit={event => { event.preventDefault(); save(); }}>
    <DialogHeader><DialogTitle id={id}>{title}</DialogTitle><Button variant="ghost" size="icon" data-dialog-part="close" aria-label={t('common.close')} onClick={onClose}><Icon name="close" size={18} /></Button></DialogHeader>
    <DialogBody><div className={styles.form}>
      {action.kind === 'reference' && <FieldGroup label={t('workspaceOverview.location')}>
        <div className={styles.location}>
          <CustomSelect
            ariaLabel={t('workspaceOverview.location')}
            triggerClassName={styles.locationTrigger}
            menuClassName={styles.locationMenu}
            value={destination}
            onChange={value => { setDestination(value); setError(''); }}
            options={[
              { value: '', label: t('workspaceOverview.root'), icon: <Icon name="folder-project" size={16} /> },
              ...folders.map(folder => ({ value: folder.id, label: overviewPath(session.items, folder), icon: <Icon name="folder" size={16} /> })),
            ]}
          />
          <Icon name={destination ? 'folder' : 'folder-project'} size={16} />
        </div>
      </FieldGroup>}
      {sourceSelection && (catalog === null ? <p role={catalogError ? 'alert' : 'status'}>{t(catalogError ? 'workspaceOverview.loadFailed' : 'common.loading')}</p> : <OverviewSourcePicker session={{ ...session, sources: pickedSources, sourceNodes: catalog }} loadCatalog={loadCatalog} onFiles={files => setPickedSources(current => [...new Map([...current, ...files].map(file => [file.id, file])).values()])} workspaceId={workspaceId} workspaceName={workspaceName} workspaceKind={workspaceKind} workspaceContext={workspaceContext} sourceIds={sourceIds} multiple={multiple} onChange={values => {
        setSourceIds(values); setError('');
      }} />)}

      {error && <p className={styles.error} role="alert">{error}</p>}
    </div></DialogBody>
    <DialogFooter><Button onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" variant="primary" disabled={sourceSelection && (!sourceIds.length || catalog === null)}>{t('common.save')}</Button></DialogFooter>
  </Dialog></div>;
}

function OverviewSourceIcon({ node }: { node: OverviewSourceNode }) {
  const [failedCoverUrl, setFailedCoverUrl] = useState<string>();
  if (node.kind === 'folder') return <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true">
    <path d="M1.5 1L7.11362 1C7.75952 1 8.36567 1.31193 8.74109 1.83752L11 5L0 5L0 2.5C0 1.67157 0.671573 1 1.5 1Z" fill="rgb(253,153,52)" fillRule="evenodd" />
    <path d="M0 3L14 3C15.1046 3 16 3.89543 16 5L16 13C16 14.1046 15.1046 15 14 15L2 15C0.89543 15 0 14.1046 0 13L0 3Z" fill="rgb(255,197,15)" fillRule="evenodd" />
  </svg>;
  const coverUrl = node.coverUrl;
  if (coverUrl && coverUrl !== failedCoverUrl) {
    return <img className={styles.sourceTaskCover} src={coverUrl} alt="" loading="lazy" onError={() => setFailedCoverUrl(coverUrl)} />;
  }
  const { style, initial } = projectFallbackVisual(node.id, node.name);
  return <span className={styles.sourceTaskCover} style={style} aria-hidden="true">{initial}</span>;
}

// Published file kinds drive preview handling. Classify the original path separately for display.
function pickerFile(source: OverviewSource) {
  const name = source.path ?? source.name;
  const file = { name, kind: inferProjectFileKind(name) };
  const section = fileSection(file);
  const rowType = section === 'image' ? section : fileCategory(file);
  const searchText = `${source.name} ${name}`.toLocaleLowerCase();
  return { source, ...file, section, rowType, searchText };
}

function OverviewPageCover({ path, thumbnails }: { path: string; thumbnails: ServiceThumbnails }) {
  const { ref, inView } = useInView<HTMLSpanElement>({ rootMargin: '0px' });
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    if (!inView) return;
    let active = true;
    void thumbnails.get(path).then(url => { if (active) setImage(url); });
    return () => { active = false; };
  }, [inView, path, thumbnails]);

  return <span ref={ref} className={pickerStyles.projectOptionCover}>
    {image ? <img src={image} alt="" onError={() => setImage(null)} /> : <Icon name={SECTION_ICONS.html} size={20} />}
  </span>;
}

function OverviewSourcePicker({ session, workspaceId, workspaceName, workspaceKind, workspaceContext, sourceIds, multiple, onChange, loadCatalog, onFiles }: { session: OverviewSession; workspaceId: string; workspaceName?: string; workspaceKind?: WorkspaceKind; workspaceContext?: WorkspaceCollabContext | null; sourceIds: string[]; multiple: boolean; onChange: (ids: string[]) => void; loadCatalog?: boolean; onFiles: (files: OverviewSource[]) => void }) {
  const t = useT();
  const id = useId();
  const rootId = `${id}-root`;
  const { sources, sourceNodes } = session;
  const first = sources.find(source => source.id === sourceIds[0]);
  const initialTaskId = first?.conversationId ?? null;
  const [query, setQuery] = useState('');
  const [locationId, setLocationId] = useState<string | null>(initialTaskId);
  const [category, setCategory] = useState<FileSection | 'all'>(() => first ? pickerFile(first).section : 'all');
  const [subFilter, setSubFilter] = useState<FileSubtype | 'all'>('all');
  const [expanded, setExpanded] = useState(() => {
    const ids = new Set([rootId]);
    let node = sourceNodes.find(node => node.id === initialTaskId);
    while (node?.parentId) { ids.add(node.parentId); node = sourceNodes.find(candidate => candidate.id === node?.parentId); }
    return ids;
  });
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const task = sourceNodes.find(node => node.id === locationId && node.kind === 'conversation');
  const [loadedFiles, setLoadedFiles] = useState<{ taskId: string; files: OverviewSource[]; error?: boolean } | null>(null);
  const onFilesRef = useRef(onFiles);
  useEffect(() => { onFilesRef.current = onFiles; }, [onFiles]);
  const taskId = task?.id;
  const thumbnails = useServiceThumbnails(taskId ?? '', null, workspaceContext, []);
  useEffect(() => {
    if (!loadCatalog || !taskId) return;
    const controller = new AbortController();
    setLoadedFiles(null);
    void loadOverviewFiles(workspaceId, taskId, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const files = result.sources.map(overviewSourceToView);
      setLoadedFiles({ taskId, files });
      onFilesRef.current(files);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadedFiles({ taskId, files: [], error: true });
    });
    return () => controller.abort();
  }, [loadCatalog, workspaceId, taskId]);
  const currentFiles = loadedFiles?.taskId === taskId ? loadedFiles : null;
  const scoped = loadCatalog ? currentFiles?.files ?? [] : overviewSourcesAt(session, locationId);
  const files = useMemo(() => scoped.map(pickerFile), [scoped]);
  const searchTerm = query.trim().toLocaleLowerCase();
  // Keep the task's filters available during search, including those with zero matches.
  const matches = (file: ReturnType<typeof pickerFile>) => file.searchText.includes(searchTerm);
  const matching = searchTerm ? files.filter(matches) : files;
  const counts = new Map<FileSection, number>();
  for (const file of files) counts.set(file.section, 0);
  for (const file of matching) counts.set(file.section, (counts.get(file.section) ?? 0) + 1);
  const categories = SECTION_ORDER.filter(section => counts.has(section));
  const sectionFiles = category === 'all' ? files : files.filter(file => file.section === category);
  const filters = category === 'all' ? [] : fileSubtypeGroups(category, sectionFiles);
  const selectedSubtype = filters.length > 1 ? filters.find(group => group.type === subFilter) : undefined;
  const visible = category === 'all' ? matching : (selectedSubtype?.files ?? sectionFiles).filter(matches);
  const tasks = overviewTasksAt(session, locationId).filter(node => overviewSourcePath(sourceNodes, node.id).toLocaleLowerCase().includes(searchTerm));
  const projectName = workspaceName || t('workspaceOverview.currentProject');

  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [locationId, category, subFilter, query]);

  function selectCategory(section: FileSection | 'all') {
    setCategory(section);
    setSubFilter('all');
  }

  function selectLocation(value: string) {
    setLocationId(value === rootId ? null : value);
    setQuery(''); selectCategory('all');
    setExpanded(current => {
      const next = new Set([...current, rootId, value]);
      let node = sourceNodes.find(node => node.id === value);
      while (node?.parentId) { next.add(node.parentId); node = sourceNodes.find(candidate => candidate.id === node?.parentId); }
      return next;
    });
  }

  return <FieldGroup className={styles.sourcePicker} label={<>{t('workspaceOverview.selectSource')}{' '}<span className={styles.selectedCount} aria-live="polite">{t('workspaceOverview.selectedCount', { n: sourceIds.length })}</span></>}>
    <div className={`${pickerStyles.projectBrowser} ${styles.sourceBrowser}`}>
      <div className={`${pickerStyles.projectWorkspaceTree} ${styles.sourceTree}`}>
        <TreeView label={t('workspaceOverview.sourceLocations')}
          items={[{ id: rootId, parentId: null, label: projectName }, ...sourceNodes.map(node => ({ id: node.id, parentId: node.parentId ?? rootId, label: node.name }))]}
          value={locationId ?? rootId} expanded={expanded} onExpandedChange={setExpanded} onSelect={selectLocation}
          expandLabel={name => t('workspaceOverview.expand', { name })} collapseLabel={name => t('workspaceOverview.collapse', { name })}
          renderIcon={node => {
            const source = sourceNodes.find(candidate => candidate.id === node.id);
            return source
              ? <OverviewSourceIcon node={source} />
              : <WorkspaceProjectIcon workspaceId={workspaceId} workspaceKind={workspaceKind} />;
          }}
          renderLabel={node => <span className={`${styles.itemName} od-tooltip`} data-tooltip-placement="bottom" onPointerOverCapture={event => {
            const label = event.currentTarget;
            if (label.scrollWidth > label.clientWidth) label.dataset.tooltip = node.label;
            else delete label.dataset.tooltip;
          }}>{node.label}</span>} />
      </div>
      <div className={pickerStyles.projectBrowserMain}>
        <div className={`${pickerStyles.projectSearchBox} ${styles.sourceSearchBox}`}><Icon name="search" size={16} aria-hidden /><Input ref={search} type="search" aria-label={t(task ? 'workspaceOverview.searchSource' : 'workspaceOverview.searchTasks')} value={query} onChange={event => setQuery(event.target.value)} placeholder={t(task ? 'workspaceOverview.searchSource' : 'workspaceOverview.searchTasks')} />
          {query && <button type="button" aria-label={t('workspaceOverview.clearSearch')} onClick={() => { setQuery(''); search.current?.focus(); }}><Icon name="close" size={14} /></button>}
        </div>
        {task ? <><div className={styles.sourceFilters} role="group" aria-label={t('workspaceOverview.fileCategories')}>
          <FilterChip size="compact" selected={category === 'all'} aria-pressed={category === 'all'} onClick={() => selectCategory('all')}>{t('workspaceOverview.allTypes')}{' '}<FilterChipCount>{matching.length}</FilterChipCount></FilterChip>
          {categories.map(section => (
            <FilterChip key={section} size="compact" selected={category === section} aria-pressed={category === section} onClick={() => selectCategory(section)}>
              {sectionLabel(section, t)}{' '}<FilterChipCount>{counts.get(section)}</FilterChipCount>
            </FilterChip>
          ))}
        </div>
        {category !== 'all' && filters.length > 1 && (
          <div className={styles.sourceFilters} role="group" aria-label={sectionLabel(category, t)}>
            <FilterChip size="compact" selected={!selectedSubtype} aria-pressed={!selectedSubtype} onClick={() => setSubFilter('all')}>
              {t('designFiles.all')}{' '}<FilterChipCount>{counts.get(category)}</FilterChipCount>
            </FilterChip>
            {filters.map(({ type, files }) => (
              <FilterChip key={type} size="compact" selected={subFilter === type} aria-pressed={subFilter === type} onClick={() => setSubFilter(type)}>
                {subtypeLabel(type, t)}{' '}<FilterChipCount>{files.filter(matches).length}</FilterChipCount>
              </FilterChip>
            ))}
          </div>
        )}
        <div ref={list} className={`${pickerStyles.projectOptions} ${styles.sourceList}`} role={multiple ? 'group' : 'radiogroup'} aria-label={t('workspaceOverview.selectSource')}>
            {visible.map(({ source, name, section, rowType }) => <label key={source.id} className={`${pickerStyles.projectOption} ${sourceIds.includes(source.id) ? pickerStyles.projectOptionActive : ''} ${styles.sourceOption}`}>
              {section === 'html' && workspaceContext
                ? <OverviewPageCover key={workspaceIdentityCacheKey(workspaceContext)} path={name} thumbnails={thumbnails} />
                : <span className={pickerStyles.projectOptionCover}><Icon name={SECTION_ICONS[section]} size={20} /></span>}
              <span className={styles.sourceDetails}><strong>{source.name}</strong>{' '}<small>{categoryLabel(rowType, t)} · {name}</small></span>
              <input type={multiple ? 'checkbox' : 'radio'} name={`${id}-source`} value={source.id} checked={sourceIds.includes(source.id)} onChange={() => onChange(multiple ? sourceIds.includes(source.id) ? sourceIds.filter(id => id !== source.id) : [...sourceIds, source.id] : [source.id])} />
            </label>)}
          {!visible.length && <p className={styles.noResults}>{t(loadCatalog && !currentFiles ? 'common.loading' : currentFiles?.error ? 'workspaceOverview.loadFailed' : scoped.length ? 'workspaceOverview.noResults' : 'workspaceOverview.noFiles')}</p>}
        </div></> : <div className={`${pickerStyles.projectOptions} ${styles.sourceList}`} role="list" aria-label={t('workspaceOverview.chooseTask')}>
          {tasks.map(node => <div role="listitem" key={node.id}><Button variant="ghost" className={`${pickerStyles.projectOption} ${styles.sourceTask}`} onClick={() => { selectLocation(node.id); search.current?.focus(); }}>
            <OverviewSourceIcon node={node} /><span><strong>{node.name}</strong><small>{overviewSourcePath(sourceNodes, node.id)}{!loadCatalog && ` · ${t('workspaceOverview.fileCount', { n: overviewSourcesAt(session, node.id).length })}`}</small></span><Icon name="chevron-right" size={14} />
          </Button></div>)}
          {!tasks.length && <p className={styles.noResults}>{t(query ? 'workspaceOverview.noResults' : 'workspaceOverview.noTasks')}</p>}
        </div>}
      </div>
    </div>
  </FieldGroup>;
}
