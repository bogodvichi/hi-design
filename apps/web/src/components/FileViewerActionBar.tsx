import { createContext, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { FlaskConical } from 'lucide-react';
import { ActionMenu, type ActionMenuEntry } from '@open-design/components';
import { useT } from '../i18n';
import { RemixIcon } from './RemixIcon';
import { FileViewerCommentButton } from './FileViewerCommentButton';
import styles from './FileViewerToolbar.module.css';

/** Kept-alive viewers must never leave an action popup over another file. */
export const FileViewerActionsActiveContext = createContext(true);

interface ToolbarAction {
  active?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: (button: HTMLButtonElement) => void;
}

export interface FileViewerActionBarProps {
  pagePilot?: ToolbarAction & { hidden?: boolean };
  edit?: ToolbarAction;
  present?: ToolbarAction;
  comments?: ToolbarAction & { count: number; reserveCountSpace?: boolean; ref?: RefObject<HTMLButtonElement> };
  share?: ToolbarAction & { label: string; panel?: ReactNode; ref?: RefObject<HTMLDivElement> };
  openWith?: (onComplete: () => void) => ReactNode;
  groups: ActionMenuEntry[][];
  moreLabel?: string;
  moreDisabled?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  submenuId?: string | null;
  onSubmenuChange?: (id: string | null) => void;
  triggerRef?: RefObject<HTMLButtonElement>;
}

export function FileViewerActionBar({ pagePilot, edit, present, comments, share, openWith, groups, moreLabel, moreDisabled, open: controlledOpen, onOpenChange: controlledOnOpenChange, submenuId: controlledSubmenuId, onSubmenuChange: controlledOnSubmenuChange, triggerRef }: FileViewerActionBarProps) {
  const t = useT();
  const menuLabel = moreLabel ?? t('nextStep.more');
  const active = useContext(FileViewerActionsActiveContext);
  const ownRef = useRef<HTMLButtonElement>(null);
  const [ownOpen, setOwnOpen] = useState(false);
  const [ownSubmenuId, setOwnSubmenuId] = useState<string | null>(null);
  const open = controlledOpen ?? ownOpen;
  const onOpenChange = controlledOnOpenChange ?? setOwnOpen;
  const submenuId = controlledSubmenuId === undefined ? ownSubmenuId : controlledSubmenuId;
  const onSubmenuChange = controlledOnSubmenuChange ?? setOwnSubmenuId;
  const anchorRef = triggerRef ?? ownRef;
  const close = () => { onOpenChange(false); onSubmenuChange(null); };
  const openWithEntry: ActionMenuEntry | null = openWith ? {
    id: 'open-with', label: t('fileViewer.openWith'),
    icon: <RemixIcon name="external-link-line" size={15} />, submenu: openWith(close),
  } : null;
  const hasExport = groups.some(group => group.some(entry => entry.id === 'export'));
  const menuGroups = openWithEntry
    ? hasExport
      ? groups.map(group => group.flatMap(entry => entry.id === 'export' ? [entry, openWithEntry] : [entry]))
      : [[...(groups[0] ?? []), openWithEntry], ...groups.slice(1)]
    : groups;
  useEffect(() => {
    if (!active) { onOpenChange(false); onSubmenuChange(null); }
  }, [active]);
  return <div className="viewer-toolbar-actions">
    {present ? <button type="button" data-testid="present-in-tab-button"
      className="viewer-action viewer-action-icon od-tooltip"
      aria-label={t('fileViewer.presentInCurrentTab')} disabled={present.disabled}
      data-tooltip={present.title ?? t('fileViewer.presentInCurrentTab')} data-tooltip-placement="bottom"
      onClick={event => { close(); present.onClick(event.currentTarget); }}><RemixIcon name="slideshow-3-line" size={16} /></button> : null}
    {pagePilot ? <button type="button" data-testid="page-pilot-mode-toggle"
      className={`viewer-action viewer-action-icon od-tooltip${pagePilot.active ? ' active' : ''}`}
      aria-hidden={pagePilot.hidden || undefined} style={pagePilot.hidden ? { visibility: 'hidden' } : undefined}
      aria-label={t('pagePilot.title')} aria-pressed={Boolean(pagePilot.active)} disabled={pagePilot.disabled}
      data-tooltip={pagePilot.active ? t('pagePilot.exit') : pagePilot.title ?? t('pagePilot.title')} data-tooltip-placement="bottom"
      onClick={event => { close(); pagePilot.onClick(event.currentTarget); }}><FlaskConical size={16} aria-hidden="true" /></button> : null}
    {edit ? <button type="button" data-testid="manual-edit-mode-toggle"
      className={`viewer-action viewer-action-icon od-tooltip${edit.active ? ' active' : ''}`}
      aria-label={t('fileViewer.edit')} aria-pressed={Boolean(edit.active)} disabled={edit.disabled}
      data-tooltip={edit.active ? t('fileViewer.exitEdit') : edit.title ?? t('fileViewer.edit')} data-tooltip-placement="bottom"
      onClick={event => { close(); edit.onClick(event.currentTarget); }}><RemixIcon name="edit-line" size={16} /></button> : null}
    {comments ? <FileViewerCommentButton ref={comments.ref} data-testid="chrome-comment-panel-toggle"
      className={`viewer-action viewer-comment-toggle od-tooltip ${comments.reserveCountSpace ? styles.stableComment : comments.count > 0 ? '' : 'viewer-action-icon'}`}
      count={comments.count} compactCount={comments.reserveCountSpace}
      active={comments.active} disabled={comments.disabled} tooltip={comments.title}
      onClick={event => { close(); comments.onClick(event.currentTarget); }} /> : null}
    <button type="button" ref={anchorRef} className={`viewer-action viewer-action-icon od-tooltip${open ? ' active' : ''}`}
      aria-label={menuLabel} aria-haspopup="menu" aria-expanded={open} disabled={moreDisabled}
      data-tooltip={menuLabel} data-tooltip-placement="bottom"
      onClick={event => { event.currentTarget.focus(); onSubmenuChange(null); onOpenChange(!open); }}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown') return;
        event.preventDefault(); onOpenChange(true);
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-action-menu-id]')?.focus());
      }}><svg width={16} height={16} viewBox="0 0 48 48" fill="none" aria-hidden="true" focusable="false">
        <path d="M24 44C35.0457 44 44 35.0457 44 24C44 12.9543 35.0457 4 24 4C12.9543 4 4 12.9543 4 24C4 35.0457 12.9543 44 24 44Z"
          stroke="currentColor" strokeWidth={4} strokeLinejoin="round" />
        <circle cx={14} cy={24} r={3} fill="currentColor" />
        <circle cx={24} cy={24} r={3} fill="currentColor" />
        <circle cx={34} cy={24} r={3} fill="currentColor" />
      </svg></button>
    {share ? <div className="share-menu" ref={share.ref}><button type="button" className={`viewer-action ${styles.primary}`} aria-label={share.label}
      disabled={share.disabled} title={share.title}
      onClick={event => { close(); share.onClick(event.currentTarget); }}>
      <RemixIcon name="share-forward-line" size={16} /><span>{share.label}</span>
    </button>{share.panel}</div> : null}
    {active && open && typeof document !== 'undefined' ? createPortal(<ActionMenu label={menuLabel}
      groups={menuGroups} anchorRef={anchorRef} open={open} onClose={close}
      submenuIndicator={<RemixIcon name="arrow-right-s-line" size={14} />}
      submenuId={submenuId} onSubmenuChange={onSubmenuChange} />, document.body) : null}
  </div>;
}
