import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, Select } from '@open-design/components';
import type { PagePilotVuePreview, WorkspaceCollabContext } from '@open-design/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { PageEditPilot } from '../page-edit-pilot/PageEditPilot';
import { fetchPagePilotVue, fetchProjectFileText, writeProjectTextFileDetailed } from '../providers/registry';
import { createProjectFileTextPatch } from '../runtime/project-file-text-patch';
import { developmentPageEntries, developmentPageHash, embeddedTemplateRange } from './development-page-source';
import { baseDirFor, inlineRelativeAssets, resolveProjectRelativePath } from './project-preview-assets';
import styles from './DevelopmentPageEditor.module.css';

interface Props {
  projectId: string;
  workspaceContext: WorkspaceCollabContext | null;
  pageUrl: string;
  filePaths: ReadonlySet<string>;
  disabled: boolean;
  canEditPage: (url: string) => Promise<boolean>;
  onClose: (saved: boolean, requiresBuild: boolean) => void;
  onExitHandlerChange: (handler: (() => Promise<boolean>) | null) => void;
}

type EditorSource = {
  fileName: string;
  source: string;
  vue?: PagePilotVuePreview;
  embedded?: { html: string; start: number; end: number };
};

export function DevelopmentPageEditor(props: Props) {
  const { projectId, pageUrl } = props;
  const t = useT();
  const latest = useRef(props);
  latest.current = props;
  const [paths] = useState(props.filePaths);
  const [{ entries, vue: vueEntries }] = useState(() => developmentPageEntries(paths, pageUrl));
  const [choice, setChoice] = useState(entries[0] ?? '');
  const [entry, setEntry] = useState(entries.length === 1 ? entries[0]! : '');
  const [editor, setEditor] = useState<EditorSource | null>(null);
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
    if (!entry) return;
    let cancelled = false;
    const controller = new AbortController();
    const { signal } = controller;
    const open = async () => {
      try {
        const current = latest.current;
        if (current.disabled || !await current.canEditPage(pageUrl)) throw new Error();
        if (cancelled) return;
        editorContext.current = current.workspaceContext;
        if (vueEntries.has(entry)) {
          const lightweight = await fetchPagePilotVue(projectId, entry, current.workspaceContext, { signal }).catch(() => null);
          if (cancelled) return;
          const bundle = lightweight ?? await fetchPagePilotVue(projectId, entry, current.workspaceContext, { build: true, signal });
          if (cancelled) return;
          if (!bundle) throw new Error();
          allowedFiles.current = new Set([entry, ...bundle.components.map(file => file.filePath), ...bundle.stylesheets.map(file => file.filePath)]);
          setEditor({ fileName: entry, source: bundle.entrySource, vue: bundle });
          return;
        }

        const read = (file: string) => fetchProjectFileText(projectId, file, { cache: 'no-store', workspaceContext: current.workspaceContext });
        const template = `${baseDirFor(entry)}source/template.html`;
        const [html, source] = await Promise.all([read(entry), paths.has(template) ? read(template) : null]);
        if (cancelled) return;
        if (!html) throw new Error();
        if (paths.has(template)) {
          const range = source && embeddedTemplateRange(html, source);
          if (!range || source === null) {
            setLoadFailed('unmapped');
            return;
          }
          requiresBuild.current = true;
          allowedFiles.current = new Set([template]);
          setEditor({ fileName: template, source, embedded: { html, ...range } });
          return;
        }
        allowedFiles.current = new Set([entry]);
        setEditor({ fileName: entry, source: html });
      } catch {
        if (!cancelled) setLoadFailed('unavailable');
      }
    };
    void open();
    return () => { cancelled = true; controller.abort(); };
  }, [entry, pageUrl, paths, projectId, vueEntries]);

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
    const byPath = new Map<string, string[]>();
    for (const href of refs) {
      const ref = href.startsWith('/') && !href.startsWith('//') ? `.${href}` : href;
      const path = resolveProjectRelativePath(entry, ref);
      if (!path || !paths.has(path) || !/\.css$/i.test(path)) continue;
      byPath.set(path, [...(byPath.get(path) ?? []), href]);
    }
    const sheets = await Promise.all([...byPath].map(async ([filePath, hrefs]) => ({
      filePath, hrefs, text: await fetchProjectFileText(projectId, filePath, { cache: 'no-store', workspaceContext: editorContext.current, signal }),
    })));
    return sheets.flatMap(({ filePath, hrefs, text }) => {
      if (signal.aborted || text === null) return [];
      allowedFiles.current.add(filePath);
      return [{ filePath, hrefs, text }];
    });
  }, [entry, paths, projectId]);
  const preparePreview = useCallback((markup: string, stylesheets: ReadonlyMap<string, string>) => {
    const embedded = editor?.embedded;
    const html = embedded ? embedded.html.slice(0, embedded.start) + markup + embedded.html.slice(embedded.end) : markup;
    return inlineRelativeAssets(html, projectId, entry, paths, editorContext.current, { preserveSemantics: true, stylesheets });
  }, [editor, entry, paths, projectId]);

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
      initialHash={editor.vue?.instrumentedHtml ? developmentPageHash(pageUrl) : undefined}
      preparePreview={preparePreview} loadStylesheets={loadStylesheets} onSave={save}
      onDirtyChange={value => { dirty.current = value; }} onSavingChange={value => { saving.current = value; }} onClose={() => void requestClose()} />
    : <div className={styles.setup}>
      <strong>{t('pagePilot.title')}</strong>
      {entries.length === 0 || loadFailed ? <p role="status">{t(loadFailed === 'unmapped' ? 'designBrowser.pageEdit.unmapped' : 'designBrowser.pageEdit.unavailable')}</p>
        : entry ? <p role="status">{t('fileViewer.loading')}</p>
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
