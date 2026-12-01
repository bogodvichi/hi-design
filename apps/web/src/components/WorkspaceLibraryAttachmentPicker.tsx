import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatAttachment, WorkspaceCollabContext } from '@open-design/contracts';
import { Button, Input } from '@open-design/components';
import { getStoredUsername } from '../auth/auth';
import { useI18n } from '../i18n';
import { Icon } from './Icon';
import { CenteredLoader } from './Loading';
import { LibraryModal } from './WorkspaceLibraryDialogs';
import { loadWorkspaceLibrary, materializeLibraryReferences } from './workspace-library-api';
import { libraryChildren, readLibrarySort, type WorkspaceLibraryItem } from './workspace-library-model';
import pickerStyles from './PublishDialog.module.css';
import styles from './WorkspaceLibraryAttachmentPicker.module.css';

type Props = { onClose: () => void } & (
  | { taskId: string; workspaceContext: WorkspaceCollabContext; onAttach: (attachments: ChatAttachment[]) => void }
  | { workspaceId: string; onPick: (items: WorkspaceLibraryItem[]) => void }
);

export function WorkspaceLibraryAttachmentPicker(props: Props) {
  const { locale, t } = useI18n();
  const { onClose } = props;
  const workspaceId = 'onPick' in props ? props.workspaceId : props.workspaceContext.workspaceId;
  const lifetime = useRef<AbortController | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<WorkspaceLibraryItem[]>([]);
  const [sort] = useState(() => readLibrarySort(JSON.stringify([getStoredUsername() ?? '', workspaceId])));
  const [query, setQuery] = useState('');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(() => new Set());
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useLayoutEffect(() => {
    const dialog = searchRef.current?.closest<HTMLElement>('[data-dialog-surface]');
    if (!dialog) return;
    const content = document.querySelector('.workspace-shell__body');
    if (!content) {
      dialog.style.maxHeight = '60dvh';
      return;
    }
    // The dialog is portaled to the document, outside the workspace grid.
    const updateHeight = () => {
      dialog.style.maxHeight = `${content.getBoundingClientRect().height * 0.6}px`;
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void loadWorkspaceLibrary(workspaceId, '', controller.signal).then((next) => {
      if (!controller.signal.aborted) setItems(next);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [workspaceId]);

  const available = useMemo(() => items.filter(item => !item.deletedAt
    && (item.kind === 'folder' || (!item.url && item.permissions?.reference))), [items]);
  const { children, paths } = useMemo(() => {
    const folders = new Map(available.filter(item => item.kind === 'folder').map(item => [item.id, item]));
    const paths = new Map(available.map(item => {
      const path = [item.name];
      let parent = folders.get(item.parentId ?? '');
      while (parent) {
        path.unshift(parent.name);
        parent = folders.get(parent.parentId ?? '');
      }
      return [item.id, path.join(' / ')];
    }));
    const term = query.trim().toLocaleLowerCase();
    const visible = available.filter(item => paths.get(item.id)?.toLocaleLowerCase().includes(term));
    return { children: libraryChildren(available, visible, locale, sort), paths };
  }, [available, query, locale, sort]);

  function changeQuery(value: string) {
    setQuery(value);
    setCollapsedFolders(new Set());
  }

  function renderBranch(parentId: string | null) {
    return (
      <ul className={parentId === null ? styles.files : styles.branch}>
        {(children.get(parentId) ?? []).map(item => {
          const path = paths.get(item.id) ?? item.name;
          if (item.kind === 'folder') {
            const hasChildren = children.has(item.id);
            const expanded = hasChildren && !collapsedFolders.has(item.id);
            return (
              <li key={item.id}>
                <button
                  className={`${styles.row} ${styles.folder}`}
                  type="button"
                  disabled={busy || !hasChildren}
                  aria-expanded={hasChildren ? expanded : undefined}
                  aria-label={hasChildren ? t(expanded ? 'workspaceLibrary.collapseFolder' : 'workspaceLibrary.expandFolder', { name: item.name }) : undefined}
                  title={path}
                  onClick={() => setCollapsedFolders(current => {
                    const next = new Set(current);
                    if (!next.delete(item.id)) next.add(item.id);
                    return next;
                  })}
                >
                  {hasChildren ? <Icon name={expanded ? 'chevron-down' : 'chevron-right'} size={14} /> : <span />}
                  <Icon name="folder" size={16} />
                  <span>{item.name}</span>
                </button>
                {expanded && renderBranch(item.id)}
              </li>
            );
          }

          return (
            <li key={item.id}>
              <label className={styles.row} title={path}>
                <input
                  type="checkbox"
                  aria-label={path}
                  checked={selected.includes(item.id)}
                  disabled={busy}
                  onChange={event => {
                    const checked = event.target.checked;
                    setSelected(current => checked ? [...current, item.id] : current.filter(id => id !== item.id));
                  }}
                />
                <Icon name="file" size={16} />
                <span>{item.name}</span>
              </label>
            </li>
          );
        })}
      </ul>
    );
  }

  async function confirm() {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || busy || !selected.length) return;
    const picked = available.filter(item => selected.includes(item.id));
    if ('onPick' in props) {
      props.onPick(picked);
      onClose();
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await materializeLibraryReferences(props.workspaceContext, props.taskId, picked);
      if (signal.aborted) return;
      if (result.attachments.length) props.onAttach(result.attachments);
      if (!result.failed.length) {
        onClose();
        return;
      }
      setSelected(current => current.filter(id => !result.succeeded.includes(id)));
      setError(`${t('workspaceLibrary.partial', { succeeded: result.succeeded.length, failed: result.failed.length })} ${result.failed.join('、')}`);
    } catch {
      if (!signal.aborted) setError(t('workspaceLibrary.requestFailed'));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  return (
    <LibraryModal title={t('chat.plus.attachLibraryFiles')} onClose={() => { if (!busy) onClose(); }} footer={
      <>
        <Button onClick={onClose} disabled={busy}>{t('workspaceLibrary.cancel')}</Button>
        <Button variant="primary" onClick={() => void confirm()} disabled={!selected.length || busy}>
          {t(busy ? 'libraryPicker.loading' : 'workspaceLibrary.add')}
        </Button>
      </>
    }>
      <div className={styles.content}>
        <div className={`${pickerStyles.projectSearchBox} ${styles.search}`}>
          <Icon name="search" size={16} aria-hidden />
          <Input
            ref={searchRef}
            type="search"
            aria-label={t('workspaceLibrary.search')}
            placeholder={t('workspaceLibrary.search')}
            value={query}
            disabled={busy}
            onChange={event => changeQuery(event.target.value)}
          />
          {query ? (
            <button type="button" aria-label={t('workspaceLibrary.clearSearch')} disabled={busy} onClick={() => {
              changeQuery('');
              searchRef.current?.focus();
            }}>
              <Icon name="close" size={14} aria-hidden />
            </button>
          ) : null}
        </div>
        {(loadFailed || error) && <p role="alert" className={styles.error}>{loadFailed ? t('workspaceLibrary.loadError') : error}</p>}
        {loading && <CenteredLoader label={t('libraryPicker.loading')} />}
        {!loading && children.has(null) && renderBranch(null)}
        {!loading && !children.has(null) && !loadFailed && <p role="status">{t('workspaceLibrary.noResults')}</p>}
      </div>
    </LibraryModal>
  );
}
