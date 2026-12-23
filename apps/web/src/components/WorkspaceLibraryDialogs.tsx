import { Modal } from './Modal';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, Input, Textarea } from '@open-design/components';
import { WORKSPACE_LIBRARY_REVISION_MAX_CHARS, workspaceLibraryFilenameParts, workspaceLibraryKind, workspaceLibraryRenameName, type Conversation, type TeamProject, type WorkspaceCollabContext, type WorkspaceLibraryBatchResponse } from '@open-design/contracts';
import { createProject, createConversation, listConversations } from '../state/projects';
import { navigate } from '../router';
import { appendWorkspaceLibraryRevision, generateWorkspaceLibraryRevision, libraryContentUrl, materializeLibraryReferences } from './workspace-library-api';
import { queueLibraryAttachments } from './workspace-library-handoff';
import { triggerDownload } from '../runtime/exports';
import { buildSrcdoc } from '../runtime/srcdoc';
import { fetchProjectCollabStatus } from '../collab/collab-client';
import { notifyToast } from './toast-context';
import { useI18n, useT } from '../i18n';
import { ImagePreview } from './ImagePreview';
import { randomUUID } from '../utils/uuid';
import { Icon } from './Icon';
import { PreviewModal } from './PreviewModal';
import { usePublishedReadonlyPreview } from './published-readonly-preview';
import { CustomSelect } from './CustomSelect';
import {
  formatLibrarySize, importLibraryFiles, libraryDescendants, libraryFile, libraryNameIssue,
  moveLibraryItems, LIBRARY_ACCEPT, LIBRARY_MAX_BYTES, type LibraryIssue, type WorkspaceLibraryItem,
} from './workspace-library-model';
import { WorkspaceLibraryLocationPicker } from './WorkspaceLibraryLocationPicker';
import { readLibraryDrop } from './workspace-library-drop';
import styles from './WorkspaceLibraryPanel.module.css';

export type LibraryAction =
  | { kind: 'upload' }
  | { kind: 'capture'; taskId: string; paths: string[] }
  | { kind: 'revision'; source?: { taskId: string; conversationId: string } }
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

export function LibraryModal({ title, children, footer, onClose }: {
  title: string; children: ReactNode; footer?: ReactNode; onClose: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const rootRef = useLibraryDialogFocus();
  return createPortal(
    <div ref={rootRef}>
      <Dialog backdropClassName={styles.backdrop} className={styles.dialog} ariaLabelledBy={titleId} onClose={onClose} closeOnEscape>
        <DialogHeader>
          <DialogTitle id={titleId}>{title}</DialogTitle>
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

function hasTaskRelativeAssets(html: string): boolean {
  const template = document.createElement('template');
  template.innerHTML = html;
  return Array.from(template.content.querySelectorAll(
    'script[src], link[rel~="stylesheet"][href], link[rel~="modulepreload"][href], img[src], source[src]',
  )).some(element => {
    const value = (element.getAttribute('src') ?? element.getAttribute('href'))?.trim();
    return Boolean(value && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value));
  });
}

function MaterialPreview({ item, context }: { item: WorkspaceLibraryItem; context?: WorkspaceCollabContext | null }) {
  const t = useT();
  const [preview, setPreview] = useState<{ url?: string; text?: string; error?: boolean; needsTaskRuntime?: boolean; publishedVersion?: number }>({});
  const ext = item.name.split('.').pop()?.toLowerCase();
  const html = ext === 'html' || ext === 'htm';
  const office = ['docx', 'pptx', 'xlsx'].includes(ext ?? '');
  const textual = html || ['md', 'txt', 'csv', 'json'].includes(ext ?? '') || item.text !== undefined;
  const workspaceContext = context?.workspaceId === item.workspaceId && context?.workspaceType === 'team'
    && context.memberStatus === 'active' && context.role !== 'guest' ? context : undefined;
  const published = usePublishedReadonlyPreview({
    taskId: item.taskFile?.taskId, file: item.taskFile?.path, version: preview.publishedVersion, context: workspaceContext,
    enabled: Boolean(html && preview.needsTaskRuntime && !item.taskFile?.unavailable),
  });
  useEffect(() => {
    let cancelled = false;
    if (item.url || item.taskFile?.unavailable) return;
    if (item.workspaceId) {
      let objectUrl: string | undefined;
      const controller = new AbortController();
      const source = office ? `${libraryContentUrl(item.workspaceId, item.id).replace(/\/content$/, '')}/preview` : libraryContentUrl(item.workspaceId, item.id);
      void fetch(source, { signal: controller.signal, cache: 'no-store' }).then(async response => {
        if (!response.ok) throw new Error();
        if (office) { const body = await response.json() as { text: string }; if (!controller.signal.aborted) setPreview({ text: body.text }); return; }
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        if (textual) {
          const text = await blob.text();
          if (controller.signal.aborted) return;
          const taskFile = html ? item.taskFile : undefined;
          if (taskFile && hasTaskRelativeAssets(text)) {
            const status = workspaceContext
              ? await fetchProjectCollabStatus(taskFile.taskId, { workspaceContext }).catch(() => null)
              : null;
            const version = status?.publishedVersion ?? status?.materializedVersion;
            const publishedVersion = typeof version === 'number' && Number.isSafeInteger(version) && version > 0 ? version : undefined;
            if (!controller.signal.aborted) setPreview({ needsTaskRuntime: true, publishedVersion });
          } else {
            setPreview({ text });
          }
        } else { objectUrl = URL.createObjectURL(blob); setPreview({ url: objectUrl }); }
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
  }, [item, textual, office, html, workspaceContext]);
  if (item.url) return <div className={styles.linkPreview}><Icon name="link" size={40} /><h3>{t('workspaceLibrary.linkPreview')}</h3><p>{item.url}</p><a href={item.url} target="_blank" rel="noopener noreferrer">{t('workspaceLibrary.openLink')} <Icon name="external-link" size={14} /></a></div>;
  if (item.taskFile?.unavailable) return <p role="alert">{t('workspaceOverview.sourceUnavailable')}</p>;
  if (published.pending) return <p role="status">{t('common.loading')}</p>;
  if (published.preview) {
    const { document, url } = published.preview;
    return <iframe className={styles.framePreview} title={item.name} sandbox="allow-scripts" referrerPolicy="no-referrer"
      src={document ? undefined : url} srcDoc={document?.srcDoc} />;
  }
  if (preview.needsTaskRuntime) return <p role="alert">{t('workspaceOverview.runtimePreviewUnavailable')}</p>;
  if (preview.error) return <p role="alert">{t('workspaceLibrary.issue.read')}</p>;
  if (item.kind === 'image' && preview.url) return <ImagePreview src={preview.url} name={item.name}/>;
  if (html && preview.text !== undefined) return <iframe className={styles.framePreview} title={item.name} sandbox="allow-scripts" referrerPolicy="no-referrer" srcDoc={buildSrcdoc(preview.text)} />;
  if (textual || office) return <pre className={styles.textPreview}>{preview.text ?? '…'}</pre>;
  if (ext === 'pdf' && preview.url) return <iframe className={styles.framePreview} title={item.name} sandbox="" src={preview.url} />;
  return <div className={styles.linkPreview}><Icon name="file" size={40} /><p>{t('workspaceLibrary.previewUnsupported')}</p>{item.permissions?.download !== false && <Button onClick={() => void downloadLibraryItem(item, t)}><Icon name="download" size={16} />{t('workspaceLibrary.download')}</Button>}</div>;
}

function LibraryMaterialPreview({ item, context, onClose }: { item: WorkspaceLibraryItem; context?: WorkspaceCollabContext | null; onClose: () => void }) {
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
      views={[{ id: item.id, label: t('workspaceLibrary.preview'), custom: <div className={styles.previewStage}><MaterialPreview item={item} context={context} /></div> }]}
      exportTitleFor={() => item.name}
      primaryAction={item.permissions?.download === false ? undefined : { label: t('workspaceLibrary.download'), onClick: () => void downloadLibraryItem(item, t) }}
      sidebar={{ label: t('workspaceLibrary.details'), contentKey: item.id, content: <dl className={styles.previewFacts}>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> }}
    />
  </div>, document.body);
}

function folderOptions(items: WorkspaceLibraryItem[], excluded: Set<string>) {
  function path(item: WorkspaceLibraryItem): string {
    const parent = items.find(candidate => candidate.id === item.parentId);
    return parent ? `${path(parent)} / ${item.name}` : item.name;
  }
  return items
    .filter(item => item.kind === 'folder' && !item.deletedAt && !excluded.has(item.id))
    .map(item => ({ value: item.id, label: path(item) }));
}

function titleFor(kind: Exclude<LibraryAction['kind'], 'preview'>, t: T): string {
  switch (kind) {
    case 'upload': return t('workspaceLibrary.upload');
    case 'capture': return t('workspaceLibrary.saveToLibrary');
    case 'revision': return t('workspaceLibrary.revision');
    case 'delete': return t('workspaceLibrary.deleteTitle');
    case 'task': return t('workspaceLibrary.addToTask');
    case 'move': return t('workspaceLibrary.move');
    case 'rename': return t('workspaceLibrary.rename');
  }
}

export function WorkspaceLibraryDialog({ action, items, ownerId, displayName, workspaceId, workspaceContext, onCommit, onClose }: {
  action: LibraryAction; items: WorkspaceLibraryItem[]; ownerId: string; displayName: string; workspaceId: string;
  workspaceContext?: WorkspaceCollabContext | null;
  onCommit: (items: WorkspaceLibraryItem[], message: string) => void | Promise<WorkspaceLibraryBatchResponse | void>; onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(action.kind === 'rename' ? workspaceLibraryFilenameParts(action.item).baseName : '');
  const [content, setContent] = useState('');
  const revisionContentId = useId();
  const [generating, setGenerating] = useState(false);
  const generation = useRef<AbortController | null>(null);
  useEffect(() => () => generation.current?.abort(), []);
  const [url, setUrl] = useState('');
  const [destination, setDestination] = useState('');
  const [pendingFolders, setPendingFolders] = useState<WorkspaceLibraryItem[]>([]);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const folderItems = [...items, ...pendingFolders];
  const [files, setFiles] = useState<File[]>([]);
  const [taskFiles, setTaskFiles] = useState(() => action.kind === 'capture' ? action.paths.map(path => ({
    id: randomUUID(), name: path.split('/').at(-1)!, taskFile: { taskId: action.taskId, path },
  })) : []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [tasks, setTasks] = useState<TeamProject[]>([]);
  const [tasksLoading, setTasksLoading] = useState(action.kind === 'task');
  const [taskId, setTaskId] = useState('');
  const [targetConversation, setTargetConversation] = useState<Conversation | null>(null);
  const [targetLoading, setTargetLoading] = useState(false);
  const [conversationName, setConversationName] = useState('');
  const referenceTarget = useRef<{ projectId: string; conversationId: string } | null>(null);
  const referenced = useRef(new Set<string>());
  const inputRef = useRef<HTMLInputElement>(null);
  const ids = 'ids' in action ? action.ids : [];
  const excluded = libraryDescendants(items, ids);
  const selected = items.filter(item => ids.includes(item.id));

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
    setTargetConversation(null);
    void listConversations(taskId, { workspaceContext, throwOnError: true }).then(conversations => {
      if (cancelled) return;
      setTargetConversation(conversations[0] ?? null);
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
    if (!result) return;
    const failures = result.results.filter(item => !item.ok);
    if (!failures.length) return;
    const succeeded = new Set(result.results.filter(item => item.ok).map(item => item.id));
    setFiles(current => current.filter(file => !next.some(item => item.file === file && succeeded.has(item.id))));
    setTaskFiles(current => current.filter(file => !succeeded.has(file.id)));
    setPendingFolders(current => current.filter(folder => !succeeded.has(folder.id)));
    if (next.some(item => item.url === url && succeeded.has(item.id))) setUrl('');
    if (!succeeded.size && failures.every(item => item.error === 'DUPLICATE_SOURCE')) {
      setError(t('workspaceLibrary.issue.duplicateSource'));
      return;
    }
    const details = failures.map(({ id, error }) => {
      let key: Parameters<T>[0];
      switch (error) {
        case 'DUPLICATE_SOURCE': key = 'workspaceLibrary.issue.duplicateSource'; break;
        case 'DUPLICATE_NAME': key = 'workspaceLibrary.issue.duplicate'; break;
        case 'FORBIDDEN': key = 'workspaceLibrary.readOnly'; break;
        case 'SOURCE_UNAVAILABLE': key = 'workspaceLibrary.taskFileUnavailable'; break;
        default: key = 'workspaceLibrary.requestFailed';
      }
      return `${next.find(item => item.id === id)?.name ?? id}: ${t(key)}`;
    });
    setError(`${t('workspaceLibrary.partial', { succeeded: succeeded.size, failed: failures.length })} ${details.join('；')}`);
  }
  async function submit() {
    if (busy || generating) return;
    setBusy(true);
    try { await performSubmit(); }
    catch (error) { setError(t(action.kind === 'revision' && error instanceof Error && error.message === 'SIZE_LIMIT' ? 'workspaceLibrary.revisionLimit' : 'workspaceLibrary.requestFailed', { count: WORKSPACE_LIBRARY_REVISION_MAX_CHARS })); }
    finally { setBusy(false); }
  }
  async function generateRevision() {
    if (action.kind !== 'revision' || !action.source || busy || generating) return;
    const request = new AbortController();
    generation.current = request;
    setGenerating(true);
    setError('');
    try {
      const draft = await generateWorkspaceLibraryRevision(action.source.taskId, { workspaceId, conversationId: action.source.conversationId }, workspaceContext, request.signal);
      if (!request.signal.aborted) setContent(draft.slice(0, WORKSPACE_LIBRARY_REVISION_MAX_CHARS));
    } catch {
      if (!request.signal.aborted) setError(t('workspaceLibrary.revisionGenerateFailed'));
    } finally {
      if (!request.signal.aborted) setGenerating(false);
      if (generation.current === request) generation.current = null;
    }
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
      await commit(next, t('workspaceLibrary.added'));
      return;
    }
    if (action.kind === 'capture') {
      const references = taskFiles.map(file => ({ ...file, parentId: destination || null,
        kind: workspaceLibraryKind(file.name), ownerId, updatedBy: displayName, updatedAt: now, size: 0,
      }));
      await commit([...folderItems, ...references], t('workspaceLibrary.added'));
      return;
    }
    if (action.kind === 'task') {
      if (!workspaceContext || !taskId) return;
      if (!referenceTarget.current || (taskId !== '__new__' && referenceTarget.current.projectId !== taskId)) {
        if (taskId === '__new__') {
          const created = await createProject({ name: conversationName.trim() || t('workspaceLibrary.newConversation'), skillId: null, designSystemId: null, workspaceContext });
          referenceTarget.current = { projectId: created.project.id, conversationId: created.conversationId };
        } else {
          const conversation = targetConversation ?? await createConversation(taskId, undefined, { workspaceContext });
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
      navigate({ kind: 'project', projectId: target.projectId, conversationId: target.conversationId, fileName: result.attachments[0]?.path ?? null });
      return;
    }
    if (action.kind === 'preview') return;
    if (action.kind === 'revision') {
      if (!content.trim()) { setError(t('workspaceLibrary.issue.empty')); return; }
      if (content.length > WORKSPACE_LIBRARY_REVISION_MAX_CHARS) { setError(t('workspaceLibrary.revisionLimit', { count: WORKSPACE_LIBRARY_REVISION_MAX_CHARS })); return; }
      const { item } = await appendWorkspaceLibraryRevision(workspaceId, content.trim(), action.source?.taskId);
      await commit([...items.filter(existing => existing.id !== item.id), item], t('workspaceLibrary.revisionSaved'));
      return;
    }
    if (action.kind === 'rename') {
      const itemName = workspaceLibraryRenameName(action.item, name);
      const issue = libraryNameIssue(items, action.item.parentId, itemName, action.item.id);
      if (issue) { showIssue(issue); return; }
      await commit(items.map(item => item.id === action.item.id ? { ...item, name: itemName, updatedBy: displayName, updatedAt: now } : item), t('workspaceLibrary.changed'));
    }
  }

  const saveDisabled = busy || generating || (action.kind === 'upload' && (creatingFolder || (!files.length && !url.trim() && !pendingFolders.length))) || (action.kind === 'capture' && (creatingFolder || !taskFiles.length)) || (action.kind === 'rename' && !name.trim()) || (action.kind === 'revision' && (!content.trim() || content.length > WORKSPACE_LIBRARY_REVISION_MAX_CHARS));
  if (action.kind === 'preview') return <LibraryMaterialPreview item={action.item} context={workspaceContext} onClose={onClose} />;
  if (action.kind === 'rename' || action.kind === 'delete') {
    const deleting = action.kind === 'delete';
    return (
      <Modal
        alert={deleting}
        title={titleFor(action.kind, t)}
        description={deleting ? t('workspaceLibrary.deleteHint', { count: selected.length }) : undefined}
        cancelLabel={t('workspaceLibrary.cancel')}
        confirmLabel={t(deleting ? 'workspaceLibrary.delete' : 'workspaceLibrary.save')}
        busy={busy}
        confirmDisabled={saveDisabled}
        onCancel={onClose}
        onConfirm={submit}
      >
        {action.kind === 'rename' ? (
          <label className={styles.field}>
            {t('workspaceLibrary.nameLabel')}
            <Input
              value={name}
              disabled={busy}
              maxLength={200 - workspaceLibraryFilenameParts(action.item).extension.length}
              onChange={event => setName(event.target.value)}
            />
          </label>
        ) : null}
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
      </Modal>
    );
  }
  if (action.kind === 'move') {
    return (
      <Modal title={titleFor(action.kind, t)}
        cancelLabel={t('workspaceLibrary.cancel')} confirmLabel={t('designFiles.move')}
        busy={busy} onCancel={onClose} onConfirm={submit}>
        <div className={styles.field}>
          <span>{t('workspaceLibrary.uploadLocation')}</span>
          <CustomSelect
            ariaLabel={t('workspaceLibrary.uploadLocation')}
            value={destination}
            options={[{ value: '', label: t('workspaceLibrary.root') }, ...folderOptions(items, excluded)]}
            onChange={setDestination}
            disabled={busy}
            triggerClassName={styles.selectTrigger}
            menuClassName={styles.selectMenu}
          />
        </div>
        {error ? <p className={styles.error} role="alert">{error}</p> : null}
      </Modal>
    );
  }
  return <LibraryModal title={titleFor(action.kind, t)} onClose={busy ? () => {} : onClose} footer={<>
    <Button onClick={onClose} disabled={busy}>{t('workspaceLibrary.cancel')}</Button>
    {action.kind === 'task' ? <Button variant="primary" disabled={busy || targetLoading || !taskId} onClick={() => void submit()}>{t('workspaceLibrary.add')}</Button> : <Button variant="primary" disabled={saveDisabled} onClick={() => void submit()}>{busy ? <Icon name="spinner" size={16} /> : null}{t(action.kind === 'upload' || action.kind === 'capture' ? 'workspaceLibrary.add' : 'workspaceLibrary.save')}</Button>}
  </>}>
    <div className={styles.form}>

      {action.kind === 'revision' ? <div className={styles.field}>
        <div className={styles.revisionTools}>
          <label htmlFor={revisionContentId}>{t('workspaceLibrary.revisionContent')}</label>
          {action.source ? <Button disabled={busy || generating} onClick={() => void generateRevision()}><Icon name={generating ? 'spinner' : 'sparkles'} size={14} />{t(generating ? 'workspaceLibrary.revisionGenerating' : 'workspaceLibrary.revisionGenerate')}</Button> : null}
        </div>
        <Textarea id={revisionContentId} rows={8} maxLength={WORKSPACE_LIBRARY_REVISION_MAX_CHARS} disabled={busy || generating} value={content} onChange={event => setContent(event.target.value)} />
        <span className={styles.revisionCount} aria-live="polite">{content.length} / {WORKSPACE_LIBRARY_REVISION_MAX_CHARS}</span>
      </div> : null}

      {action.kind === 'capture' ? <>
        <WorkspaceLibraryLocationPicker items={folderItems} value={destination} disabled={busy} onChange={setDestination} onCreate={createFolder} onEditingChange={setCreatingFolder} />
        <div className={styles.field}>
          <span>{t('workspaceLibrary.pendingFiles', { count: taskFiles.length })}</span>
          <ul className={`${styles.fileList} ${styles.captureFileList}`}>{taskFiles.map(file => <li key={file.id}>
            <Icon name="link" size={18} /><span title={file.taskFile.path}>{file.name}</span>
          </li>)}</ul>
        </div>
      </> : null}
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
        <div className={styles.field}><span>{t('workspaceLibrary.taskLabel')}</span><CustomSelect ariaLabel={t('workspaceLibrary.taskLabel')} value={taskId}
          placeholder={t(tasksLoading ? 'workspaceLibrary.taskLoading' : 'workspaceLibrary.taskPlaceholder')}
          disabled={tasksLoading || referenced.current.size > 0} triggerClassName={styles.selectTrigger} menuClassName={styles.selectMenu}
          options={[{ value: '__new__', label: t('workspaceLibrary.newConversation') }, ...tasks.map(task => ({ value: task.projectId, label: task.name || task.projectId }))]}
          onChange={value => { setTaskId(value); referenceTarget.current = null; }} /></div>
        {taskId === '__new__' && <label className={styles.field}>{t('workspaceLibrary.conversationName')}<Input value={conversationName} maxLength={200} onChange={event => setConversationName(event.target.value)} /></label>}
        <div className={styles.field}>{t('workspaceLibrary.references')}<ul className={styles.fileList}>{selected.map(item => <li key={item.id}><Icon name="file-text" size={18} /><span>{item.name}</span><small>{formatLibrarySize(item.size)}</small></li>)}</ul></div>
      </> : null}
      {error ? <p className={styles.error} role="alert">{error}</p> : null}
    </div>
  </LibraryModal>;
}
