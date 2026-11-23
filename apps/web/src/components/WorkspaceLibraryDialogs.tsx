import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog, DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Select, Textarea } from '@open-design/components';
import { workspaceLibraryFilenameParts, workspaceLibraryRenameName, type Conversation, type TeamProject, type WorkspaceCollabContext, type WorkspaceLibraryBatchResponse } from '@open-design/contracts';
import { createProject, createConversation, listConversations } from '../state/projects';
import { navigate } from '../router';
import { libraryContentUrl, materializeLibraryReferences } from './workspace-library-api';
import { queueLibraryAttachments } from './workspace-library-handoff';
import { triggerDownload } from '../runtime/exports';
import { notifyToast } from './toast-context';
import { useI18n, useT } from '../i18n';
import { randomUUID } from '../utils/uuid';
import { Icon } from './Icon';
import { PreviewModal } from './PreviewModal';
import {
  formatLibrarySize, importLibraryFiles, libraryDescendants, libraryFile, libraryNameIssue,
  moveLibraryItems, LIBRARY_ACCEPT, LIBRARY_MAX_BYTES, type LibraryIssue, type WorkspaceLibraryItem,
} from './workspace-library-model';
import { WorkspaceLibraryLocationPicker } from './WorkspaceLibraryLocationPicker';
import { readLibraryDrop } from './workspace-library-drop';
import styles from './WorkspaceLibraryPanel.module.css';

export type LibraryAction =
  | { kind: 'folder' | 'text' | 'link' | 'upload' | 'revision'; files?: File[] }
  | { kind: 'rename' | 'preview'; item: WorkspaceLibraryItem }
  | { kind: 'move' | 'delete' | 'task'; ids: string[] };

type T = ReturnType<typeof useT>;

function useLibraryDialogFocus() {
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = rootRef.current;
    const target = root?.querySelector<HTMLElement>('[role="combobox"], input:not([type="file"]), textarea, select') ?? root?.querySelector<HTMLElement>('button');
    target?.focus();
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || !root) return;
      const nodes = Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not([type="file"]):not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], iframe')).filter(node => !node.hidden);
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    root?.addEventListener('keydown', trap);
    return () => { root?.removeEventListener('keydown', trap); if (previous?.isConnected) previous.focus(); };
  }, []);
  return rootRef;
}

export function LibraryModal({ title, hint, children, footer, onClose }: {
  title: string; hint?: string; children: ReactNode; footer?: ReactNode; onClose: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const hintId = useId();
  const rootRef = useLibraryDialogFocus();
  return createPortal(
    <div ref={rootRef}>
      <Dialog backdropClassName={styles.backdrop} className={styles.dialog} ariaLabelledBy={titleId} ariaDescribedBy={hint ? hintId : undefined} onClose={onClose} closeOnEscape>
        <DialogHeader>
          <div><DialogTitle id={titleId}>{title}</DialogTitle>{hint && <DialogDescription id={hintId}>{hint}</DialogDescription>}</div>
          <Button size="icon" variant="ghost" data-dialog-part="close" aria-label={t('workspaceLibrary.close')} onClick={onClose}><Icon name="close" size={18} /></Button>
        </DialogHeader>
        <DialogBody>{children}</DialogBody>
        {footer && <DialogFooter>{footer}</DialogFooter>}
      </Dialog>
    </div>, document.body,
  );
}

export async function downloadLibraryItem(item: WorkspaceLibraryItem, t: T): Promise<void> {
  const key = `workspace-library:download:${item.workspaceId ?? ''}:${item.id}`;
  try {
    const picker = (window as Window & { showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle> }).showSaveFilePicker;
    const handle = picker ? await picker.call(window, { suggestedName: item.name }).catch(error => {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      throw error;
    }) : null;
    if (picker && !handle) return;
    let file: Blob;
    if (item.workspaceId) {
      const response = await fetch(libraryContentUrl(item.workspaceId, item.id, true), { cache: 'no-store' });
      if (!response.ok) throw new Error('Download failed');
      file = await response.blob();
    } else file = libraryFile(item);
    if (handle) {
      const writable = await handle.createWritable();
      try { await writable.write(file); await writable.close(); }
      catch (error) { await writable.abort().catch(() => {}); throw error; }
    } else triggerDownload(file, item.name);
    notifyToast({ key, message: t(handle ? 'workspaceLibrary.downloadSuccess' : 'workspaceLibrary.downloadStarted', { name: item.name }), tone: 'success' });
  } catch {
    notifyToast({ key, message: t('workspaceLibrary.downloadFailed', { name: item.name }), tone: 'error' });
  }
}

function MaterialPreview({ item }: { item: WorkspaceLibraryItem }) {
  const t = useT();
  const [preview, setPreview] = useState<{ url?: string; text?: string; error?: boolean }>({});
  const ext = item.name.split('.').pop()?.toLowerCase();
  const office = ['docx', 'pptx', 'xlsx'].includes(ext ?? '');
  const textual = ['md', 'txt', 'csv', 'json', 'html', 'htm'].includes(ext ?? '') || item.text !== undefined;
  useEffect(() => {
    let cancelled = false;
    if (item.url) return;
    if (item.workspaceId) {
      let objectUrl: string | undefined;
      const controller = new AbortController();
      const source = office ? `${libraryContentUrl(item.workspaceId, item.id).replace(/\/content$/, '')}/preview` : libraryContentUrl(item.workspaceId, item.id);
      void fetch(source, { signal: controller.signal, cache: 'no-store' }).then(async response => {
        if (!response.ok) throw new Error();
        if (office) { const body = await response.json() as { text: string }; if (!controller.signal.aborted) setPreview({ text: body.text }); return; }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        if (textual) setPreview({ text: await blob.text() });
        else { objectUrl = URL.createObjectURL(blob); setPreview({ url: objectUrl }); }
      }).catch(() => { if (!controller.signal.aborted) setPreview({ error: true }); });
      return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
    }
    const url = URL.createObjectURL(libraryFile(item));
    setPreview({ url, text: item.text });
    if (textual && item.text === undefined && item.file) {
      void item.file.text().then(text => { if (!cancelled) setPreview({ url, text }); })
        .catch(() => { if (!cancelled) setPreview({ error: true }); });
    }
    return () => { cancelled = true; URL.revokeObjectURL(url); };
  }, [item, textual, office]);
  if (item.url) return <div className={styles.linkPreview}><Icon name="link" size={40} /><h3>{t('workspaceLibrary.linkPreview')}</h3><p>{item.url}</p><a href={item.url} target="_blank" rel="noopener noreferrer">{t('workspaceLibrary.openLink')} <Icon name="external-link" size={14} /></a></div>;
  if (preview.error) return <p role="alert">{t('workspaceLibrary.issue.read')}</p>;
  if (item.kind === 'image' && preview.url) return <img className={styles.imagePreview} src={preview.url} alt={item.name} />;
  if (['html', 'htm'].includes(ext ?? '') && preview.text !== undefined) return <iframe className={styles.framePreview} title={item.name} sandbox="" referrerPolicy="no-referrer" srcDoc={preview.text} />;
  if (textual || office) return <pre className={styles.textPreview}>{preview.text ?? '…'}</pre>;
  if (ext === 'pdf' && preview.url) return <iframe className={styles.framePreview} title={item.name} sandbox="" src={preview.url} />;
  return <div className={styles.linkPreview}><Icon name="file" size={40} /><p>{t('workspaceLibrary.previewUnsupported')}</p>{item.permissions?.download !== false && <Button onClick={() => void downloadLibraryItem(item, t)}><Icon name="download" size={16} />{t('workspaceLibrary.download')}</Button>}</div>;
}

function LibraryMaterialPreview({ item, onClose }: { item: WorkspaceLibraryItem; onClose: () => void }) {
  const { t, locale } = useI18n();
  const rootRef = useLibraryDialogFocus();
  const type = item.url ? t('workspaceLibrary.website') : item.name.split('.').pop()?.toUpperCase() ?? t(`workspaceLibrary.${item.kind}`);
  const facts = [
    [t('workspaceLibrary.name'), item.name],
    [t('workspaceLibrary.type'), type],
    [t('workspaceLibrary.updatedBy'), item.updatedBy],
    [t('workspaceLibrary.updatedAt'), new Date(item.updatedAt).toLocaleString(locale)],
    [t('workspaceLibrary.size'), item.url ? '—' : formatLibrarySize(item.size)],
  ];
  return createPortal(<div ref={rootRef}>
    <PreviewModal compact title={item.name} subtitle={`${type} · ${item.updatedBy}`} onClose={onClose}
      views={[{ id: item.id, label: t('workspaceLibrary.preview'), custom: <div className={styles.previewStage}><MaterialPreview item={item} /></div> }]}
      exportTitleFor={() => item.name}
      primaryAction={item.permissions?.download === false ? undefined : { label: t('workspaceLibrary.download'), onClick: () => void downloadLibraryItem(item, t) }}
      sidebar={{ label: t('workspaceLibrary.details'), contentKey: item.id, content: <dl className={styles.previewFacts}>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> }}
    />
  </div>, document.body);
}

function FolderOptions({ items, excluded }: { items: WorkspaceLibraryItem[]; excluded: Set<string> }) {
  function path(item: WorkspaceLibraryItem): string {
    const parent = items.find(candidate => candidate.id === item.parentId);
    return parent ? `${path(parent)} / ${item.name}` : item.name;
  }
  return <>{items.filter(item => item.kind === 'folder' && !item.deletedAt && !excluded.has(item.id)).map(item => <option key={item.id} value={item.id}>{path(item)}</option>)}</>;
}

function titleFor(action: LibraryAction, t: T): string {
  switch (action.kind) {
    case 'folder': return t('workspaceLibrary.newFolder');
    case 'text': return t('workspaceLibrary.newText');
    case 'link': return t('workspaceLibrary.newLink');
    case 'upload': return t('workspaceLibrary.upload');
    case 'revision': return t('workspaceLibrary.revision');
    case 'preview': return action.item.name;
    case 'delete': return t('workspaceLibrary.deleteTitle');
    case 'task': return t('workspaceLibrary.addToTask');
    case 'move': return t('workspaceLibrary.move');
    case 'rename': return t('workspaceLibrary.rename');
  }
}

export function WorkspaceLibraryDialog({ action, items, parentId, ownerId, displayName, workspaceId, workspaceContext, onCommit, onClose }: {
  action: LibraryAction; items: WorkspaceLibraryItem[]; parentId: string | null; ownerId: string; displayName: string; workspaceId: string;
  workspaceContext?: WorkspaceCollabContext | null;
  onCommit: (items: WorkspaceLibraryItem[], message: string) => void | Promise<WorkspaceLibraryBatchResponse | void>; onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const [name, setName] = useState(action.kind === 'rename' ? workspaceLibraryFilenameParts(action.item).baseName : '');
  const [content, setContent] = useState('');
  const [url, setUrl] = useState('');
  const [destination, setDestination] = useState(parentId ?? '');
  const [pendingFolders, setPendingFolders] = useState<WorkspaceLibraryItem[]>([]);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const folderItems = [...items, ...pendingFolders];
  const [files, setFiles] = useState<File[]>(action.kind === 'upload' ? action.files ?? [] : []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [tasks, setTasks] = useState<TeamProject[]>([]);
  const [tasksLoading, setTasksLoading] = useState(action.kind === 'task');
  const [taskId, setTaskId] = useState('');
  const [targetConversations, setTargetConversations] = useState<Conversation[]>([]);
  const [targetConversationId, setTargetConversationId] = useState('');
  const [targetLoading, setTargetLoading] = useState(false);
  const [conversationName, setConversationName] = useState('');
  const referenceTarget = useRef<{ projectId: string; conversationId: string } | null>(null);
  const referenced = useRef(new Set<string>());
  const inputRef = useRef<HTMLInputElement>(null);
  const ids = 'ids' in action ? action.ids : [];
  const excluded = libraryDescendants(items, ids);
  const selected = items.filter(item => ids.includes(item.id));
  const hint = action.kind === 'move' ? t('workspaceLibrary.moveHint')
    : action.kind === 'revision' ? t('workspaceLibrary.revisionHint')
    : action.kind === 'task' ? t('workspaceLibrary.taskHint') : undefined;

  useEffect(() => {
    if (action.kind !== 'task') return;
    const controller = new AbortController();
    void fetch('/api/workspace/projects/team', { headers: { 'x-od-workspace-id': workspaceId }, cache: 'no-store', signal: controller.signal })
      .then(async response => { if (!response.ok) throw new Error(); return await response.json() as { projects: TeamProject[] }; })
      .then(body => { if (!controller.signal.aborted) setTasks(body.projects); })
      .catch(() => { if (!controller.signal.aborted) setError(t('workspaceLibrary.taskError')); })
      .finally(() => { if (!controller.signal.aborted) setTasksLoading(false); });
    return () => controller.abort();
  }, [action.kind, workspaceId, t]);

  useEffect(() => {
    if (action.kind !== 'task' || !workspaceContext || !taskId || taskId === '__new__') { setTargetLoading(false); return; }
    let cancelled = false;
    setTargetLoading(true);
    setTargetConversations([]);
    setTargetConversationId('');
    void listConversations(taskId, { workspaceContext, throwOnError: true }).then(conversations => {
      if (cancelled) return;
      setTargetConversations(conversations);
      setTargetConversationId(conversations[0]?.id ?? '');
    }).catch(() => { if (!cancelled) { setTaskId(''); setError(t('workspaceLibrary.taskError')); } })
      .finally(() => { if (!cancelled) setTargetLoading(false); });
    return () => { cancelled = true; };
  }, [action.kind, taskId, workspaceContext, t]);

  function showIssue(issue: LibraryIssue) { setError(t(`workspaceLibrary.issue.${issue}`)); }
  function addFiles(incoming: File[]) {
    if (busy) return;
    const next = [...files, ...incoming];
    if (next.reduce((sum, file) => sum + file.size, 0) > LIBRARY_MAX_BYTES) { showIssue('sizeLimit'); return; }
    setFiles(next);
    setError('');
  }
  function createFolder(folderParentId: string, folderName: string): WorkspaceLibraryItem | LibraryIssue {
    const issue = libraryNameIssue(folderItems, folderParentId || null, folderName);
    if (issue) return issue;
    const folder: WorkspaceLibraryItem = {
      id: randomUUID(), parentId: folderParentId || null, name: folderName.trim(), kind: 'folder',
      ownerId, updatedBy: displayName, updatedAt: Date.now(), size: 0,
    };
    setPendingFolders([...pendingFolders, folder]);
    return folder;
  }
  async function commit(next: WorkspaceLibraryItem[], message: string) {
    const result = await onCommit(next, message);
    const failures = result?.results.filter(result => !result.ok) ?? [];
    if (failures.length) {
      const succeeded = new Set(result!.results.filter(result => result.ok).map(result => result.id));
      setFiles(current => current.filter(file => !next.some(item => item.file === file && succeeded.has(item.id))));
      setPendingFolders(current => current.filter(folder => !succeeded.has(folder.id)));
      if (next.some(item => item.url === url && succeeded.has(item.id))) setUrl('');
      setError(`${t('workspaceLibrary.partial', { succeeded: result!.results.length - failures.length, failed: failures.length })} ${failures.map(result => `${next.find(item => item.id === result.id)?.name ?? result.id}: ${t(result.error === 'DUPLICATE_NAME' ? 'workspaceLibrary.issue.duplicate' : result.error === 'FORBIDDEN' ? 'workspaceLibrary.readOnly' : 'workspaceLibrary.requestFailed')}`).join('；')}`);
    }
  }
  async function submit() {
    if (busy) return;
    setBusy(true);
    try { await performSubmit(); }
    catch { setError(t('workspaceLibrary.requestFailed')); }
    finally { setBusy(false); }
  }
  async function performSubmit() {
    setError('');
    const now = Date.now();
    if (action.kind === 'delete') {
      await commit(items.map(item => excluded.has(item.id) && !item.deletedAt ? { ...item, deletedAt: now } : item), t('workspaceLibrary.deleted'));
      return;
    }
    if (action.kind === 'move') {
      const next = moveLibraryItems(items, ids, destination || null);
      if (typeof next === 'string') { showIssue(next); return; }
      await commit(next.map(item => ids.includes(item.id) ? { ...item, updatedBy: displayName, updatedAt: now } : item), t('workspaceLibrary.changed'));
      return;
    }
    if (action.kind === 'upload') {
      const next = importLibraryFiles(folderItems, files, destination || null, ownerId, displayName);
      if (typeof next === 'string') { showIssue(next); return; }
      if (url.trim()) {
        let parsed: URL;
        try { parsed = new URL(url); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(); }
        catch { setError(t('workspaceLibrary.issue.invalidUrl')); return; }
        const linkName = name.trim() || parsed.hostname;
        const issue = libraryNameIssue(next, destination || null, linkName);
        if (issue && issue !== 'duplicate') { showIssue(issue); return; }
        next.push({
          id: randomUUID(), parentId: destination || null, name: linkName, kind: 'website',
          ownerId, updatedBy: displayName, updatedAt: now, size: new Blob([url.trim()]).size, url: url.trim(),
        });
      }
      setBusy(true);
      try {
        // Index text attachments locally. Office/PDF extraction belongs to the server.
        const indexed = await Promise.all(next.map(async item => {
          if (items.some(existing => existing.id === item.id) || !item.file || !/\.(md|txt|csv|json|html?)$/i.test(item.name)) return item;
          return { ...item, text: await item.file.text() };
        }));
        await commit(indexed, t('workspaceLibrary.added'));
      } catch { setError(t('workspaceLibrary.issue.read')); }
      finally { setBusy(false); }
      return;
    }
    if (action.kind === 'task') {
      if (!workspaceContext || !taskId) return;
      if (!referenceTarget.current || (taskId !== '__new__' && referenceTarget.current.projectId !== taskId)) {
        if (taskId === '__new__') {
          const created = await createProject({ name: conversationName.trim() || t('workspaceLibrary.newConversation'), skillId: null, designSystemId: null, workspaceContext });
          referenceTarget.current = { projectId: created.project.id, conversationId: created.conversationId };
        } else {
          const conversation = targetConversations.find(conversation => conversation.id === targetConversationId) ?? await createConversation(taskId, undefined, { workspaceContext });
          if (!conversation) throw new Error();
          referenceTarget.current = { projectId: taskId, conversationId: conversation.id };
        }
      }
      const target = referenceTarget.current;
      const result = await materializeLibraryReferences(workspaceContext, target.projectId, selected.filter(item => !referenced.current.has(item.id)));
      result.succeeded.forEach(id => referenced.current.add(id));
      queueLibraryAttachments(target.projectId, target.conversationId, result.attachments);
      if (result.failed.length) { setError(`${t('workspaceLibrary.requestFailed')} ${result.failed.join('、')}`); return; }
      onClose();
      navigate({ kind: 'project', projectId: target.projectId, conversationId: target.conversationId, fileName: null });
      return;
    }
    if (action.kind === 'preview') return;
    let itemName = name.trim();
    if (action.kind === 'rename') itemName = workspaceLibraryRenameName(action.item, itemName);
    if (action.kind === 'text' && !/\.md$/i.test(itemName)) itemName += '.md';
    if (action.kind === 'revision') itemName = t('workspaceLibrary.revisionName');
    const target = action.kind === 'rename' ? action.item.parentId : action.kind === 'revision' ? null : action.kind === 'folder' ? destination || null : parentId;
    const revision = action.kind === 'revision' ? items.find(item => item.pinned) : undefined;
    const issue = libraryNameIssue(items, target, itemName, action.kind === 'rename' ? action.item.id : revision?.id);
    if (issue) { showIssue(issue); return; }
    if ((action.kind === 'text' || action.kind === 'revision') && !content.trim()) { setError(t('workspaceLibrary.issue.empty')); return; }
    if (action.kind === 'link') {
      try { const parsed = new URL(url); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error(); }
      catch { setError(t('workspaceLibrary.issue.invalidUrl')); return; }
    }
    if (action.kind === 'rename') {
      await commit(items.map(item => item.id === action.item.id ? { ...item, name: itemName, updatedBy: displayName, updatedAt: now } : item), t('workspaceLibrary.changed'));
      return;
    }
    const text = action.kind === 'revision' ? `${revision?.text ?? ''}${revision?.text ? '\n\n---\n\n' : ''}## ${new Date(now).toLocaleString(locale)} · ${displayName}\n\n${content.trim()}\n` : action.kind === 'text' ? content : undefined;
    const item: WorkspaceLibraryItem = {
      id: revision?.id ?? randomUUID(), parentId: target, name: itemName,
      kind: action.kind === 'folder' ? 'folder' : action.kind === 'link' ? 'website' : 'document',
      ownerId: revision?.ownerId ?? ownerId, updatedBy: displayName, updatedAt: now,
      size: new Blob([text ?? url]).size, text, url: action.kind === 'link' ? url.trim() : undefined,
      pinned: action.kind === 'revision' || undefined,
    };
    await commit(revision ? items.map(existing => existing.id === revision.id ? item : existing) : [...items, item], t('workspaceLibrary.added'));
  }

  const saveDisabled = busy || (action.kind === 'upload' && (creatingFolder || (!files.length && !url.trim() && !pendingFolders.length))) || (['folder', 'text', 'link', 'rename'].includes(action.kind) && !name.trim()) || (action.kind === 'revision' && !content.trim());
  if (action.kind === 'preview') return <LibraryMaterialPreview item={action.item} onClose={onClose} />;
  return <LibraryModal title={titleFor(action, t)} hint={hint} onClose={busy ? () => {} : onClose} footer={<>
    <Button onClick={onClose} disabled={busy}>{t('workspaceLibrary.cancel')}</Button>
    {action.kind === 'task' ? <Button variant="primary" disabled={busy || targetLoading || !taskId} onClick={() => void submit()}>{t('workspaceLibrary.addToTask')}</Button> : <Button variant="primary" disabled={saveDisabled} className={action.kind === 'delete' ? styles.danger : undefined} onClick={() => void submit()}>{busy ? <Icon name="spinner" size={16} /> : null}{t(action.kind === 'delete' ? 'workspaceLibrary.delete' : action.kind === 'upload' ? 'workspaceLibrary.add' : 'workspaceLibrary.save')}</Button>}
  </>}>
    <div className={styles.form}>
      {['folder', 'text', 'link', 'rename'].includes(action.kind) ? <label className={styles.field}>{t(action.kind === 'folder' ? 'workspaceLibrary.folderName' : 'workspaceLibrary.nameLabel')}<Input value={name} maxLength={action.kind === 'rename' ? 200 - workspaceLibraryFilenameParts(action.item).extension.length : 200} onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && ['folder', 'rename'].includes(action.kind) && !saveDisabled) { event.preventDefault(); void submit(); } }} /></label> : null}
      {action.kind === 'text' || action.kind === 'revision' ? <label className={styles.field}>{t(action.kind === 'revision' ? 'workspaceLibrary.revisionContent' : 'workspaceLibrary.content')}<Textarea rows={8} value={content} onChange={event => setContent(event.target.value)} /></label> : null}
      {action.kind === 'link' ? <label className={styles.field}>{t('workspaceLibrary.url')}<Input type="url" placeholder="https://pixso.cn/…" value={url} onChange={event => setUrl(event.target.value)} /><span className={styles.hint}>{t('workspaceLibrary.urlHint')}</span></label> : null}
      {action.kind === 'move' || action.kind === 'folder' ? <label className={styles.field}>{t('workspaceLibrary.uploadLocation')}<Select value={destination} onChange={event => setDestination(event.target.value)}><option value="">{t('workspaceLibrary.root')}</option><FolderOptions items={items} excluded={action.kind === 'move' ? excluded : new Set()} /></Select></label> : null}
      {action.kind === 'delete' ? <p className={styles.hint}>{t('workspaceLibrary.deleteHint', { count: selected.length })}</p> : null}
      {action.kind === 'upload' ? <>
        <WorkspaceLibraryLocationPicker items={folderItems} value={destination} disabled={busy} onChange={setDestination} onCreate={createFolder} onEditingChange={setCreatingFolder} />
        <fieldset disabled={busy} className={styles.uploadFields}>
          <div className={`${styles.dropzone} ${dragging ? styles.dragging : ''}`} onDragOver={event => { event.preventDefault(); if (!busy) setDragging(true); }} onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false); }} onDrop={event => {
            event.preventDefault();
            setDragging(false);
            if (busy) return;
            const incoming = readLibraryDrop(event.dataTransfer);
            setBusy(true);
            void incoming.then(result => {
              if (typeof result === 'string') { showIssue(result); return; }
              const next = [...files, ...result];
              if (next.reduce((sum, file) => sum + file.size, 0) > LIBRARY_MAX_BYTES) { showIssue('sizeLimit'); return; }
              setFiles(next);
              setError('');
            }).catch(() => setError(t('workspaceLibrary.issue.read'))).finally(() => setBusy(false));
          }}>
            <button type="button" className={styles.dropTarget} aria-label={t('workspaceLibrary.dropHint')} disabled={busy} onClick={() => inputRef.current?.click()}>
              <Icon name="upload" size={28} />
              <span className={styles.dropFormats}>{t('workspaceLibrary.uploadSummary', { size: LIBRARY_MAX_BYTES / 1024 / 1024 })}</span>
            </button>
          </div>
          <input ref={inputRef} type="file" hidden multiple accept={LIBRARY_ACCEPT} aria-label={t('workspaceLibrary.chooseFiles')} onChange={event => { addFiles(Array.from(event.target.files ?? [])); event.target.value = ''; }} />
          {files.length > 0 && <div><p className={styles.hint}>{t('workspaceLibrary.pendingFiles', { count: files.length })}</p><ul className={styles.fileList}>{files.map((file, index) => <li key={`${file.name}-${index}`}><Icon name="file" size={18} /><span title={file.webkitRelativePath || file.name}>{file.webkitRelativePath || file.name}</span><small>{formatLibrarySize(file.size)}</small><Button size="icon" variant="ghost" aria-label={t('workspaceLibrary.removeFile', { name: file.name })} onClick={() => setFiles(files.filter((_, i) => i !== index))}><Icon name="close" size={14} /></Button></li>)}</ul></div>}
          <div className={styles.pixsoSection}>
            <label className={styles.field}>{t('workspaceLibrary.pixsoUrl')}
              <div className={styles.linkInput}><Icon name="link" size={16} /><Input type="url" placeholder="https://pixso.cn/…" value={url} onChange={event => { setUrl(event.target.value); setError(''); }} /></div>
            </label>
            {url.trim() && <label className={styles.field}>{t('workspaceLibrary.linkName')}<Input value={name} maxLength={200} placeholder={t('workspaceLibrary.linkNamePlaceholder')} onChange={event => setName(event.target.value)} /></label>}
          </div>
        </fieldset>
      </> : null}
      {action.kind === 'task' ? <>
        <label className={styles.field}>{t('workspaceLibrary.taskLabel')}<Select value={taskId} disabled={tasksLoading || referenced.current.size > 0} onChange={event => { setTaskId(event.target.value); referenceTarget.current = null; }}><option value="">{t(tasksLoading ? 'workspaceLibrary.taskLoading' : 'workspaceLibrary.taskPlaceholder')}</option><option value="__new__">{t('workspaceLibrary.newConversation')}</option>{tasks.map(task => <option key={task.projectId} value={task.projectId}>{task.name || task.projectId}</option>)}</Select></label>
        {taskId === '__new__' && <label className={styles.field}>{t('workspaceLibrary.conversationName')}<Input value={conversationName} maxLength={200} onChange={event => setConversationName(event.target.value)} /></label>}
        {taskId && taskId !== '__new__' && <label className={styles.field}>{t('workspaceLibrary.chooseConversation')}<Select value={targetConversationId} disabled={targetLoading || referenced.current.size > 0} onChange={event => { setTargetConversationId(event.target.value); referenceTarget.current = null; }}>{targetConversations.length ? targetConversations.map(conversation => <option key={conversation.id} value={conversation.id}>{conversation.title || t('workspaceLibrary.newConversation')}</option>) : <option value="">{t(targetLoading ? 'workspaceLibrary.taskLoading' : 'workspaceLibrary.newConversation')}</option>}</Select></label>}
        <div className={styles.field}>{t('workspaceLibrary.references')}<ul className={styles.fileList}>{selected.map(item => <li key={item.id}><Icon name="file-text" size={18} /><span>{item.name}</span><small>{formatLibrarySize(item.size)}</small></li>)}</ul></div>
      </> : null}
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
    </div>
  </LibraryModal>;
}
