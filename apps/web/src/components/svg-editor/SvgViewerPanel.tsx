import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Redo2, Save, Undo2 } from 'lucide-react';
import { ViewModeSwitch } from '@open-design/components';
import { useProjectCollabContext } from '../../collab/collab-context';
import { appendResourceQuery } from '../../collab/workspace-identity';
import { useT } from '../../i18n';
import { fetchProjectFileText, projectFileUrl, writeProjectTextFileDetailed } from '../../providers/registry';
import type { ProjectFile } from '../../types';
import { RemixIcon } from '../RemixIcon';
import { Modal } from '../Modal';
import { ImagePreview } from '../ImagePreview';
import toolbar from '../FileViewerToolbar.module.css';
import type { LayerTransition } from './layer-actions';
import type { Bounds } from './selection-geometry';
import { parseSvg, svgDeclaration, withSvgDeclaration } from './parse-svg';
import type { ObjectSession } from './svg-masks';
import { applyPatch, editIndex, preparePatch, type LayerPatch, type PatchLayers } from './svg-patches';
import { defaultAids } from './drawing-aids';
import styles from './SvgEditor.module.css';

const SvgCanvas = lazy(() => import('./SvgCanvas'));
type Mode = 'preview' | 'edit' | 'source';
export interface SvgViewerProps {
  projectId: string;
  file: ProjectFile;
  initialMode?: Mode;
  initialSource?: string | null;
  viewerOnly?: boolean;
  onFileSaved?: () => Promise<void> | void;
  onSvgSelectionPrompt?: (prompt: string) => void;
  onRetainActivityChange?: (name: string, retain: boolean) => void;
  onManualEditExitHandlerChange?: (name: string, handler: (() => Promise<boolean>) | null) => void;
}

// Only the current revision owns a live XML tree. Attribute steps store the
// inverse edits. Structural changes and source edits are snapshot boundaries.
type HistoryStep = { value?: string; patch?: LayerPatch[]; sheet?: Bounds; transition?: LayerTransition };
type History = {
  value: string | null | undefined;
  live?: { doc: XMLDocument; declaration: string; patch: LayerPatch[] };
  past: HistoryStep[]; future: HistoryStep[]; group: string; time: number; restore?: number[];
};
function historyFor(value: string | null, restore?: number[]): History {
  return { past: [], value, future: [], group: '', time: 0, restore };
}

function pushStep(past: HistoryStep[], step: HistoryStep) {
  // Apply the history budget to actual retained strings, so a small nudge
  // on a multi-megabyte document doesn't evict all previous nudges.
  const steps = [...past, step].slice(-60);
  let size = 0;
  for (let i = steps.length - 1; i >= 0; i--) {
    const entry = steps[i]!;
    size += entry.value?.length ?? 0;
    for (const edit of entry.patch ?? []) size += (edit.value?.length ?? 0) + 32;
    if (size > 8_000_000) return steps.slice(Math.min(i + 1, steps.length - 1));
  }
  return steps;
}

export function SvgViewerPanel({
  projectId, file, initialMode = 'preview', initialSource, viewerOnly, actions,
  onFileSaved, onSvgSelectionPrompt, onRetainActivityChange, onManualEditExitHandlerChange,
}: SvgViewerProps & { actions: ReactNode }) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [cropping, setCropping] = useState(false);
  // Undefined lets the first fit/alignment change reveal its effect. Keep an
  // explicit close across mode switches for the rest of this editing session.
  const [outputOpen, setOutputOpen] = useState<boolean>();
  // Only the open editing session needs context outside a cropped viewport.
  const [sheet, setSheet] = useState<Bounds>();
  const [aids, setAids] = useState(defaultAids);
  const [base, setBase] = useState(initialSource ?? null);
  const [history, setHistory] = useState(() => historyFor(base));
  const [session, setSession] = useState<{ edit: ObjectSession; original: History; xml: string }>();
  const [applying, setApplying] = useState(false);
  const [sessionError, setSessionError] = useState(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'failure' | 'conflict' | 'loadFailed'>('idle');
  const [revision, setRevision] = useState(file.mtime);
  const savedRevision = useRef<number>();
  const [reload, setReload] = useState(0);
  const { value, past, future } = history;
  const dirty = session ? session.original.value !== base || value !== session.edit.source : value !== base;
  const saving = status === 'saving';
  const editable = !viewerOnly && !saving && !applying;
  const visibleMode = viewerOnly && mode === 'edit' ? 'preview' : mode;
  const document = useMemo(() => history.live?.doc ??
    (value != null && typeof DOMParser !== 'undefined' ? parseSvg(value) : null), [value, history.live]);
  const declaration = history.live?.declaration ?? svgDeclaration(value ?? '');
  function source() {
    return value ?? withSvgDeclaration(new XMLSerializer().serializeToString(document!), declaration);
  }
  function enter(edit: ObjectSession) {
    setSession({ edit, original: history, xml: source() });
    setSessionError(false);
    setHistory(historyFor(edit.source, edit.selection));
  }

  async function leave(apply: boolean, persist = false) {
    if (!session || !document || applying) return;
    const { original, edit, xml } = session;
    const selection = [edit.index];
    if (!apply || source() === edit.source) {
      setHistory({ ...original, restore: selection });
      setSession(undefined);
      if (persist && xml !== base) await save(xml);
      return;
    }
    setApplying(true);
    try {
      const next = await edit.complete(document);
      const completed = withSvgDeclaration(next, svgDeclaration(xml));
      if (!parseSvg(completed)) throw new Error('Invalid SVG');
      const transition = { before: selection, after: selection };
      setHistory({ ...historyFor(completed, selection),
        past: pushStep(original.past, { value: xml, sheet, transition }) });
      setSession(undefined);
      if (persist) await save(completed);
    } catch {
      setSessionError(true);
    } finally { setApplying(false); }
  }
  const loadNeeded = !session && visibleMode !== 'preview' && !dirty &&
    (base === null || (revision !== file.mtime && savedRevision.current !== file.mtime));
  const name = file.name;
  const pendingSave = useRef(false);
  const pendingDiscard = useRef<(discard: boolean) => void>();
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const confirmDiscard = useCallback(() => {
    if (pendingSave.current || pendingDiscard.current) return Promise.resolve(false);
    return new Promise<boolean>(resolve => {
      pendingDiscard.current = resolve;
      setConfirmingDiscard(true);
    });
  }, []);

  function settleDiscard(discard: boolean) {
    pendingDiscard.current?.(discard);
    pendingDiscard.current = undefined;
    setConfirmingDiscard(false);
  }

  useEffect(() => () => { pendingDiscard.current?.(false); }, []);

  // The file list can echo our own write after the request resolves. Keep
  // the mounted canvas and selection, but still reload a later external edit.
  useEffect(() => {
    if (savedRevision.current !== file.mtime) return;
    savedRevision.current = undefined;
    setRevision(file.mtime);
  }, [file.mtime, reload]);

  useEffect(() => {
    if (!loadNeeded) return;
    const controller = new AbortController();
    void fetchProjectFileText(projectId, name, {
      workspaceContext, signal: controller.signal, cache: 'no-store', cacheBustKey: file.mtime + '-' + reload,
    }).then(source => {
      if (controller.signal.aborted) return;
      if (source === null) { setStatus('loadFailed'); return; }
      savedRevision.current = undefined;
      if (source !== base) {
        setSheet(undefined);
        setBase(source);
        setHistory(historyFor(source));
        setStatus('idle');
      }
      setRevision(file.mtime);
    });
    return () => controller.abort();
  }, [loadNeeded, file.mtime, projectId, name, reload, workspaceContext, base]);

  useEffect(() => {
    if (!dirty) return;
    onRetainActivityChange?.(name, true);
    onManualEditExitHandlerChange?.(name, async () => {
      if (!await confirmDiscard()) return false;
      setSheet(undefined);
      setSession(undefined);
      setHistory(historyFor(base));
      setStatus('idle');
      return true;
    });
    return () => {
      onRetainActivityChange?.(name, false);
      onManualEditExitHandlerChange?.(name, null);
    };
  }, [base, dirty, name, onManualEditExitHandlerChange, onRetainActivityChange, confirmDiscard]);

  function record(next: string | undefined, group: string, transition?: LayerTransition, patch?: LayerPatch[]) {
    if (!editable || value === null || (!patch && value === next)) return;
    if (group === 'source') setSheet(undefined);
    const time = Date.now();
    const previous = past.at(-1)?.patch;
    const sameKeys = patch ? previous?.length === patch.length &&
      patch.every(({ index, key }, i) => previous[i]?.index === index && previous[i]?.key === key) : !previous;
    const merge = group && sameKeys && group === history.group && time - history.time < 700 && !future.length;
    const inverse = patch && applyPatch(editIndex(document!).layers, patch);
    const step = { value: patch ? value : source(), patch: inverse, sheet, transition };
    setHistory({ value: next, live: patch && { doc: document!, declaration, patch },
      past: merge ? past : pushStep(past, step), future: [], group, time });
    setStatus('idle');
  }

  function change(next: string, group = '', transition?: LayerTransition) {
    record(next, group, transition);
  }

  const patchLayers: PatchLayers = (edits, group = '', transition) => {
    if (!document || !editable) return;
    const patch = preparePatch(document, edits);
    if (patch.length) record(undefined, group, transition, patch);
  };

  function step(undo: boolean) {
    const next = (undo ? past : future).at(-1);
    if (!editable || value === null || next === undefined) return;
    const reverse = { value: next.patch ? value : source(), sheet, transition: next.transition,
      patch: next.patch && applyPatch(editIndex(document!).layers, next.patch) };
    setSheet(next.sheet);
    setHistory({ ...historyFor(next.value ?? null, undo ? next.transition?.before : next.transition?.after),
      value: next.value, live: next.patch && { doc: document!, declaration, patch: next.patch },
      past: undo ? past.slice(0, -1) : pushStep(past, reverse),
      future: undo ? pushStep(future, reverse) : future.slice(0, -1) });
    setStatus('idle');
  }

  async function save(completed?: string) {
    if (!editable || pendingSave.current || !dirty || !document || base === null || value === null || (session && !completed)) return;
    pendingSave.current = true;
    setStatus('saving');
    const xml = completed ?? source();
    const result = await writeProjectTextFileDetailed(projectId, name, xml, {
      baseSource: base, artifactManifest: file.artifactManifest,
    }, workspaceContext);
    pendingSave.current = false;
    if (!result.ok) {
      setStatus(result.code === 'FILE_EDIT_CONFLICT' || result.status === 409 ? 'conflict' : 'failure');
      return;
    }
    savedRevision.current = result.file.mtime;
    setBase(xml);
    setHistory(current => ({ ...current, value: xml, group: '' }));
    setStatus('saved');
    setReload(count => count + 1);
    await onFileSaved?.();
    return true;
  }

  async function askAI(targets: string, count: number) {
    if (!editable || !onSvgSelectionPrompt || loadNeeded || pendingSave.current) return;
    if (dirty && !await save()) return;
    onSvgSelectionPrompt(t('svgEditor.askPrompt', { name: JSON.stringify(name), count, targets }));
  }

  async function refresh() {
    if (dirty && !await confirmDiscard()) return;
    setBase(null);
    setHistory(historyFor(null));
    setStatus('idle');
    setReload(count => count + 1);
    if (visibleMode === 'preview') setMode('source');
  }

  const url = appendResourceQuery(projectFileUrl(projectId, name, workspaceContext), 'v=' + file.mtime + '&r=' + reload);
  const preview = useMemo(() => visibleMode === 'preview' && document && dirty
    ? 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source()) : null, [visibleMode, document, dirty, history]);
  const loading = <div className="viewer-empty">{t('fileViewer.loading')}</div>;
  const error = status === 'conflict' || status === 'failure' || status === 'loadFailed' ? status : null;
  const invalid = value !== null && !document && typeof DOMParser !== 'undefined';
  return <div className="viewer svg-viewer" onKeyDown={event => {
    if (confirmingDiscard || viewerOnly || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return;
    const key = event.key.toLowerCase();
    if (!['z', 's', 'y'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (cropping) return;
    if (key === 's') { if (session) void leave(true, true); else void save(); }
    else step(key === 'z' && !event.shiftKey);
  }}>
    {confirmingDiscard && <Modal alert title={t('svgEditor.discard')}
      description={t('svgEditor.discardDescription', { name })}
      cancelLabel={t('common.cancel')} confirmLabel={t('svgEditor.discardAction')}
      onCancel={() => settleDiscard(false)} onConfirm={() => settleDiscard(true)}/>}
    <div className={'viewer-toolbar ' + toolbar.toolbar}>
      <div className="viewer-toolbar-left">
        <ViewModeSwitch<Mode> label={t('fileViewer.viewMode')} value={visibleMode} onChange={setMode}
          options={[
            { value: 'preview', label: t('fileViewer.preview'), icon: <RemixIcon name="eye-line" />, disabled: cropping || !!session },
            { value: 'edit', label: t('fileViewer.edit'), icon: <RemixIcon name="edit-line" />,
              disabled: viewerOnly, title: viewerOnly ? t('developerTools.readOnly') : undefined },
            { value: 'source', label: t('svgEditor.source'), icon: <RemixIcon name="code-s-slash-line" />, disabled: cropping || !!session },
          ]} />
      </div>
      <div className={styles.actions}>
        {!viewerOnly && <>
          <span role="status" className={styles.status}>{saving ? t('fileViewer.savingConfig') :
            dirty ? t('svgEditor.unsaved') : status === 'saved' ? t('svgEditor.saved') : ''}</span>
          <button type="button" className="viewer-action-icon" title={t('manualEdit.undo')} aria-label={t('manualEdit.undo')}
            disabled={!past.length || saving || cropping} onClick={() => step(true)}><Undo2 /></button>
          <button type="button" className="viewer-action-icon" title={t('manualEdit.redo')} aria-label={t('manualEdit.redo')}
            disabled={!future.length || saving || cropping} onClick={() => step(false)}><Redo2 /></button>
          <button type="button" title={t('fileViewer.save')} aria-label={t('fileViewer.save')}
            disabled={!dirty || !editable || !document || cropping} onClick={() => void (session ? leave(true, true) : save())}><Save /><span>{t('fileViewer.save')}</span></button>
        </>}
        {actions}
      </div>
    </div>
    {(error || invalid) && <div className={styles.error} role="alert">
      {error ? t(`svgEditor.${error}`) : t('svgEditor.invalid')}
      {(error === 'conflict' || error === 'loadFailed') && <button type="button" onClick={refresh}>{t('svgEditor.reload')}</button>}
    </div>}
    {session && sessionError && <div className={styles.error} role="alert">{t('svgEditor.maskFailed')}</div>}
    <div className={visibleMode === 'preview' ? 'viewer-body' : 'viewer-body ' + styles.body}>
      {visibleMode === 'preview' ? (invalid && dirty ? null : <ImagePreview name={name} src={preview ?? url}/>)
        : loadNeeded || value === null ? (error ? null : loading)
        : visibleMode === 'source' ? <textarea className="viewer-source" aria-label={t('svgEditor.source')}
          spellCheck={false} readOnly={!editable} value={source()} onChange={event => change(event.target.value, 'source')} />
        : !document ? null : <Suspense fallback={loading}>
          <SvgCanvas doc={document} sheet={sheet} onSheet={setSheet} aids={aids} onAids={setAids}
            session={session?.edit.mode} enter={enter} leave={leave}
            outputOpen={session ? false : outputOpen} onOutputOpen={setOutputOpen}
            patch={history.live?.patch} onPatch={patchLayers}
            dirty={dirty} askAI={onSvgSelectionPrompt ? askAI : undefined}
            restore={history.restore} onCropping={setCropping} onChange={(xml, group, transition) => {
            change(withSvgDeclaration(xml, declaration), group, transition);
          }} disabled={!editable} />
        </Suspense>}
    </div>
  </div>;
}
