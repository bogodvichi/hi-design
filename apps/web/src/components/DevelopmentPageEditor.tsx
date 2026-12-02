import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, Select } from '@open-design/components';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { PageEditPilot } from '../page-edit-pilot/PageEditPilot';
import { fetchPagePilotPreparation, writeProjectTextFileDetailed } from '../providers/registry';
import { createProjectFileTextPatch } from '../runtime/project-file-text-patch';
import { pagePilotMarkup, readPagePilotStylesheets, resolvePagePilotSource, type PreparedPagePilotSource } from './development-page-source';
import { inlineRelativeAssets } from './project-preview-assets';
import styles from './DevelopmentPageEditor.module.css';

interface Props {
  projectId: string;
  conversationId: string;
  workspaceContext: WorkspaceCollabContext | null;
  pageUrl: string;
  filePaths?: ReadonlySet<string> | undefined;
  disabled: boolean;
  canEditPage: (url: string) => Promise<boolean>;
  onClose: (saved: boolean, requiresBuild: boolean) => void;
  onExitHandlerChange: (handler: (() => Promise<boolean>) | null) => void;
}

export function DevelopmentPageEditor(props: Props) {
  const { projectId, conversationId, pageUrl } = props;
  const t = useT();
  const latest = useRef(props);
  latest.current = props;
  const paths = props.filePaths ?? null;
  const [entries, setEntries] = useState<string[]>([]);
  const [choice, setChoice] = useState('');
  const [entry, setEntry] = useState<string>();
  const [editor, setEditor] = useState<PreparedPagePilotSource | null>(null);
  const [loadFailed, setLoadFailed] = useState<'unavailable' | 'unmapped' | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const dirty = useRef(false);
  const saving = useRef(false);
  const saved = useRef(false);
  const requiresBuild = useRef(false);
  const mounted = useRef(false);
  const allowedFiles = useRef(new Set<string>());
  const discardResolver = useRef<((value: boolean) => void) | null>(null);
  const editorContext = useRef(props.workspaceContext);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; discardResolver.current?.(false); };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const open = async () => {
      try {
        const current = latest.current;
        if (current.disabled) throw new Error();
        editorContext.current = current.workspaceContext;
        const result = await fetchPagePilotPreparation(projectId, {
          kind: 'preview', conversationId, url: pageUrl, ...(entry ? { entryFile: entry } : {}),
        }, current.workspaceContext, signal);
        if (signal.aborted) return;
        if (result.kind === 'choose-entry') {
          setEntries(result.entries);
          setChoice(result.entries[0] ?? '');
          return;
        }
        const source = result.kind === 'ready' ? resolvePagePilotSource(result.document) : null;
        if (!source) {
          setLoadFailed('unmapped');
          return;
        }
        requiresBuild.current = source.requiresBuild;
        allowedFiles.current = new Set(source.writableFiles);
        setEditor(source);
      } catch {
        if (!signal.aborted) setLoadFailed('unavailable');
      }
    };
    void open();
    return () => controller.abort();
  }, [conversationId, entry, pageUrl, projectId]);

  const requestClose = useCallback((): Promise<boolean> => {
    if (saving.current || discardResolver.current) return Promise.resolve(false);
    if (!dirty.current) {
      latest.current.onClose(saved.current, requiresBuild.current);
      return Promise.resolve(true);
    }
    return new Promise(resolve => {
      discardResolver.current = resolve;
      setConfirmDiscard(true);
    });
  }, []);
  const { onExitHandlerChange } = props;
  useEffect(() => {
    onExitHandlerChange(requestClose);
    return () => onExitHandlerChange(null);
  }, [onExitHandlerChange, requestClose]);

  function finishDiscard(discard: boolean) {
    const resolve = discardResolver.current;
    discardResolver.current = null;
    setConfirmDiscard(false);
    if (discard) {
      dirty.current = false;
      latest.current.onClose(saved.current, requiresBuild.current);
    }
    resolve?.(discard);
  }

  const loadStylesheets = useCallback(async (refs: string[], signal: AbortSignal) => {
    const sheets = await readPagePilotStylesheets(projectId, editor?.assetFile ?? '', refs, paths, editorContext.current, signal);
    if (!signal.aborted) for (const sheet of sheets) allowedFiles.current.add(sheet.filePath);
    return sheets;
  }, [editor?.assetFile, paths, projectId]);
  const preparePreview = useCallback((markup: string, stylesheets: ReadonlyMap<string, string>) =>
    inlineRelativeAssets(pagePilotMarkup(editor, markup), projectId, editor?.assetFile ?? '', paths, editorContext.current, { preserveSemantics: true, stylesheets }),
  [editor, paths, projectId]);

  async function save(path: string, before: string, after: string) {
    if (latest.current.disabled || !allowedFiles.current.has(path) || !await latest.current.canEditPage(pageUrl)) return t('pagePilot.saveFailed');
    const textPatch = await createProjectFileTextPatch(before, after);
    if (!mounted.current || latest.current.disabled) return t('pagePilot.saveFailed');
    const result = await writeProjectTextFileDetailed(projectId, path, after, {
      textPatch, versionSource: 'manual', versionLabel: t('pagePilot.title'),
    }, editorContext.current);
    if (!result.ok) return t(result.code === 'FILE_EDIT_CONFLICT' ? 'pagePilot.conflict' : 'pagePilot.saveFailed');
    saved.current = true;
    return null;
  }

  return <div className={styles.editor}>
    {editor ? <PageEditPilot active={!confirmDiscard && !props.disabled} fileName={editor.fileName} source={editor.source} vue={editor.vue}
      baseHref={new URL(editor.vue ? '/' : '.', pageUrl).href}
      initialHash={editor.initialHash}
      preparePreview={preparePreview} loadStylesheets={loadStylesheets} onSave={save}
      onDirtyChange={value => { dirty.current = value; }} onSavingChange={value => { saving.current = value; }} onClose={() => void requestClose()} />
    : <div className={styles.setup}>
      <strong>{t('pagePilot.title')}</strong>
      {loadFailed ? <p role="status">{t(loadFailed === 'unmapped' ? 'designBrowser.pageEdit.unmapped' : 'designBrowser.pageEdit.unavailable')}</p>
        : entry || !entries.length ? <p role="status">{t('fileViewer.loading')}</p>
        : <label>{t('designBrowser.pageEdit.entry')}
          <Select value={choice} onChange={event => setChoice(event.target.value)}>
            {entries.map(path => <option key={path} value={path}>{path}</option>)}
          </Select>
        </label>}
      <div className={styles.actions}>
        <Button variant="ghost" onClick={() => void requestClose()}>{t('common.close')}</Button>
        {!entry && choice ? <Button variant="primary" disabled={props.disabled} onClick={() => setEntry(choice)}>{t('fileViewer.open')}</Button> : null}
      </div>
    </div>}
    {confirmDiscard ? createPortal(
      <Dialog role="alertdialog" ariaLabel={t('pagePilot.discardTitle')} onClose={() => finishDiscard(false)} closeOnEscape>
        <DialogHeader><DialogTitle>{t('pagePilot.discardTitle')}</DialogTitle></DialogHeader>
        <DialogBody>{t('pagePilot.discardDescription')}</DialogBody>
        <DialogFooter>
          <Button autoFocus onClick={() => finishDiscard(false)}>{t('common.cancel')}</Button>
          <Button variant="primary" onClick={() => finishDiscard(true)}>{t('pagePilot.discard')}</Button>
        </DialogFooter>
      </Dialog>, document.body) : null}
  </div>;
}
