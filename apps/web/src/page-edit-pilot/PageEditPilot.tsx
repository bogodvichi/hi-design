import { Button, FieldGroup, Input, Select, Textarea, TreeView, type TreeViewItem } from '@open-design/components';
import { Redo2, Undo2 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useT } from '../i18n';
import { CommentDockResizeHandle } from '../components/CommentDockResizeHandle';
import { RemixIcon } from '../components/RemixIcon';
import { buildSrcdoc } from '../runtime/srcdoc';
import { CanvasControls, viewportPresets, type CanvasSetting, type CanvasSize, type CanvasView } from './CanvasControls';
import { availableCssVariables, bindPilotSelection, pilotElements, selectionCanvas, selectionRevisionAttr } from './canvas';
import { actionFor, fillDimension, hidesOptionalAction, optionalElement, originalStyleValue, sortingGroup, supportsSize } from './layout';
import {
  createPilotSource, emptyDraft, isSizeEditable, isVariantEditable, marker, normalizeStyleValue, renderPilotSource, renderPilotStylesheets,
  resolvedTokenValue, scopedTokens, sizeValues, styleKeys, tokenPrefix, validTokenEdit, variantValues,
  type PilotDraft, type PilotElementEdit, type PilotNode, type PilotSource, type PilotStylesheet, type StyleKey,
} from './source';
import { ValueField } from './ValueField';
import styles from './PageEditPilot.module.css';

const styleLabel = {
  width: 'manualEdit.width', height: 'manualEdit.height', 'font-size': 'manualEdit.fontSize',
  color: 'manualEdit.textColor', 'background-color': 'manualEdit.background',
} as const;
const actionWrapper = 'li,div,span';
const historyLimit = 60;
const dockLimits = {
  layers: { defaultWidth: 280, min: 200, max: 400 },
  inspector: { defaultWidth: 280, min: 280, max: 400 },
};
const minCanvasWidth = 144;

type DockPanel = keyof typeof dockLimits;
type ScrollOffset = { x: number; y: number };
type PreviewMarkup = { markup: string; draft: PilotDraft; revision: string };
type CanvasSnapshot = { from: PreviewMarkup; html: string };
type History = { past: PilotDraft[]; current: PilotDraft; future: PilotDraft[] };
type LoadedSelection = {
  revision: string;
  doc: Document;
  elements: Map<string, HTMLElement>;
  variableNames: string[];
};

function newPreviewId() {
  return globalThis.crypto?.randomUUID?.() ?? String(Math.random());
}

interface Props {
  active: boolean;
  source: string;
  fileName: string;
  baseHref: string;
  viewportWidth?: number;
  viewportHeight?: number;
  preparePreview: (markup: string, stylesheets: ReadonlyMap<string, string>) => Promise<string>;
  loadStylesheets: (refs: string[], signal: AbortSignal) => Promise<PilotStylesheet[]>;
  onSave: (filePath: string, before: string, after: string) => Promise<string | null>;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
}

function elementName(node: PilotNode, el: HTMLElement) {
  const name = el.getAttribute('aria-label') || el.getAttribute('alt') || node.texts[0]?.value
    || (actionFor(el) ? el.textContent : '') || node.attrs.get('id') || node.tag;
  return name.replace(/\s+/g, ' ').trim().slice(0, 100) || node.tag;
}

function styleChoice(key: StyleKey, value: string) {
  if (!value || !CSS.supports(key, value) || normalizeStyleValue(key, value) === undefined) return false;
  return key === 'color' || key === 'background-color'
    ? CSS.supports('color', value)
    : /^(?:-?[\d.]|auto$|fit-content$|stretch$|calc\(|clamp\(|min\(|max\()/i.test(value);
}

function EditText({ label, value, original, onChange }: {
  label: string; value: string; original: string; onChange: (value: string) => void;
}) {
  const t = useT();
  const [input, setInput] = useState(value);
  useEffect(() => setInput(value), [value]);
  const invalid = /{{|}}/.test(input);
  return <div className={styles.field}>
    <div className={styles.fieldHeading}>
      <span>{label}</span>
      {(value !== original || input !== value) && <Button variant="link-text" className={styles.reset}
        onClick={() => { setInput(original); onChange(original); }}>{t('pagePilot.restore')}</Button>}
    </div>
    <Textarea className={styles.copyInput} rows={1} aria-label={label} aria-invalid={invalid} maxLength={3000} value={input}
      onChange={event => setInput(event.target.value)} onBlur={() => { if (!invalid && input !== value) onChange(input); }} />
    {invalid && <span role="alert" className={styles.error}>{t('pagePilot.invalidText')}</span>}
  </div>;
}

function PropertyReset({ label, options, value, original, onChange }: {
  label: string; options: readonly ((typeof variantValues)[number] | (typeof sizeValues)[number])[];
  value: string; original: string; onChange: (value: string) => void;
}) {
  const t = useT();
  return <div className={styles.field}>
    <div className={styles.fieldHeading}>
      <span>{label}</span>
      {value !== original && <Button variant="link-text" className={styles.reset} onClick={() => onChange(original)}>{t('pagePilot.restore')}</Button>}
    </div>
    <Select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option} value={option}>{t(`pagePilot.option.${option}`)}</option>)}
    </Select>
  </div>;
}

function VariablesPanel({ model, draft, update, loading }: {
  model: PilotSource; draft: PilotDraft; update: (change: (draft: PilotDraft) => void) => void; loading: boolean;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('');
  const scopeFor = (token: PilotSource['tokens'][number]) => [token.selector, ...token.context].join(' · ');
  const locationFor = (token: PilotSource['tokens'][number]) => [scopeFor(token), token.filePath].filter(Boolean).join(' · ');
  const scopes = [...new Set(model.tokens.map(scopeFor))].sort();
  const match = query.trim().toLowerCase();
  const tokens = model.tokens.filter(token => (!scope || scopeFor(token) === scope)
    && `${token.name} ${draft.tokens[token.id] ?? token.value} ${locationFor(token)}`.toLowerCase().includes(match));
  const groups = new Map<string, typeof model.tokens>();
  for (const token of tokens.sort((a, b) => a.name.localeCompare(b.name))) {
    const prefix = tokenPrefix(token.name);
    const entries = groups.get(prefix);
    if (entries) entries.push(token); else groups.set(prefix, [token]);
  }
  if (!model.tokens.length) return <p className={styles.hint}>{t(loading ? 'fileViewer.loading' : 'pagePilot.noEditableVariables')}</p>;
  return <div className={styles.sections}>
    <Input type="search" aria-label={t('pagePilot.searchVariables')} placeholder={t('pagePilot.searchVariables')}
      value={query} onChange={event => setQuery(event.target.value)} />
    {scopes.length > 1 && <Select aria-label={t('pagePilot.variableScope')} value={scope} onChange={event => setScope(event.target.value)}>
      <option value="">{t('pagePilot.allScopes')}</option>
      {scopes.map(item => <option key={item} value={item}>{item}</option>)}
    </Select>}
    {groups.size === 0 && <p className={styles.hint}>{t('pagePilot.noVariables')}</p>}
    {[...groups].map(([prefix, list]) => <FieldGroup key={prefix} label={`--${prefix}`}>
      {list.map(token => {
        const value = draft.tokens[token.id] ?? token.value;
        const definitions = scopedTokens(model.tokens, token);
        const choices = [...definitions.values()].filter(option => option.name !== token.name)
          .map(option => ({ name: option.name, value: resolvedTokenValue(definitions, draft.tokens, option) }));
        const resolved = resolvedTokenValue(definitions, draft.tokens, token);
        function change(next: string) {
          if (next === token.value) {
            update(state => { delete state.tokens[token.id]; });
            return true;
          }
          if (!validTokenEdit(model.tokens, draft.tokens, token, next)) return false;
          update(state => { state.tokens[token.id] = next; });
          return true;
        }
        return <div key={token.id} className={styles.token}>
          <ValueField label={token.name} value={value} resolved={resolved}
            choices={choices} color={CSS.supports('color', resolved)}
            changed={draft.tokens[token.id] !== undefined} onChange={change} onReset={() => change(token.value)} />
          <span className={styles.hint} title={locationFor(token)}>{locationFor(token)}</span>
        </div>;
      })}
    </FieldGroup>)}
  </div>;
}

export function PageEditPilot({ active, source, fileName, baseHref, viewportWidth, viewportHeight, preparePreview, loadStylesheets, onSave, onDirtyChange, onSavingChange, onClose }: Props) {
  const t = useT();
  const pageSource = useMemo(() => createPilotSource(source), [source]);
  const [stylesheets, setStylesheets] = useState<PilotStylesheet[]>([]);
  const [stylesheetsLoading, setStylesheetsLoading] = useState(Boolean(pageSource.stylesheetRefs.length));
  const model = useMemo(() => stylesheets.length ? createPilotSource(source, stylesheets) : pageSource, [source, stylesheets, pageSource]);
  const originalElements = useMemo(() => new Map([...model.nodes].map(([id, original]) => {
    const element = document.createElement('div');
    element.style.cssText = original.attrs.get('style') ?? '';
    return [id, element];
  })), [model]);
  const [history, setHistory] = useState<History>({ past: [], current: emptyDraft, future: [] });
  const draft = history.current;
  const [savedSource, setSavedSource] = useState(source);
  const [savedStylesheets, setSavedStylesheets] = useState<ReadonlyMap<string, string>>(new Map());
  const [canvasView, setCanvasView] = useState<CanvasView>('fill');
  const [widthSetting, setWidthSetting] = useState<CanvasSetting>({ choice: 'original', custom: null });
  const [ratioSetting, setRatioSetting] = useState<CanvasSetting>({ choice: 'original', custom: null });
  const [manualZoom, setManualZoom] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [layersOpen, setLayersOpen] = useState(false);
  const [dockWidths, setDockWidths] = useState({
    layers: dockLimits.layers.defaultWidth, inspector: dockLimits.inspector.defaultWidth,
  });
  const [dragWidths, setDragWidths] = useState<Partial<Record<DockPanel, number>>>({});
  const layersId = useId();
  const inspectorId = useId();
  const [variables, setVariables] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [prepared, setPrepared] = useState<PreviewMarkup | null>(null);
  const [snapshot, setSnapshot] = useState<CanvasSnapshot | null>(null);
  const [loadedSelection, setLoadedSelection] = useState<LoadedSelection | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const viewportElement = useRef<HTMLDivElement>(null);
  const pilotBody = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0, clientHeight: 0, workspaceWidth: 0 });
  const selectorFrame = useRef<HTMLIFrameElement>(null);
  const runtimeFrame = useRef<HTMLIFrameElement>(null);
  const inspectorPanel = useRef<HTMLElement>(null);
  const previewScroll = useRef<ScrollOffset>({ x: 0, y: 0 });
  const activeControl = useRef(false);
  const controlRef = useRef<(held: boolean) => void>(() => {});
  const snapshotRequest = useRef<{ id: string; from: PreviewMarkup; restoreScroll: boolean } | null>(null);
  const unsubscribeCanvas = useRef<(() => void) | null>(null);
  const written = useMemo(() => renderPilotSource(model, draft), [model, draft]);
  const writtenStylesheets = useMemo(() => renderPilotStylesheets(model, draft), [model, draft]);
  const stylesheetWrites = stylesheets.flatMap(({ filePath, text }) => {
    const before = savedStylesheets.get(filePath) ?? text;
    const after = writtenStylesheets.get(filePath);
    return after !== undefined && before !== after ? [{ filePath, before, after }] : [];
  });
  const dirty = written !== savedSource || stylesheetWrites.length > 0;

  useEffect(() => {
    if (!pageSource.stylesheetRefs.length) return;
    const controller = new AbortController();
    void loadStylesheets(pageSource.stylesheetRefs, controller.signal).then(next => {
      if (controller.signal.aborted) return;
      setStylesheets(current => {
        const added = next.filter(sheet => !current.some(existing => existing.filePath === sheet.filePath));
        return added.length ? [...current, ...added] : current;
      });
    }, () => {}).finally(() => { if (!controller.signal.aborted) setStylesheetsLoading(false); });
    return () => controller.abort();
  }, [pageSource, loadStylesheets]);

  useLayoutEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  const previewMounted = prepared !== null;
  useLayoutEffect(() => {
    const element = canvas.current;
    const body = pilotBody.current;
    if (!element || !body) return;
    const read = () => setCanvasSize({
      width: element.offsetWidth,
      height: element.offsetHeight,
      clientHeight: element.clientHeight,
      workspaceWidth: body.clientWidth,
    });
    const resize = new ResizeObserver(read);
    read();
    resize.observe(element);
    resize.observe(body);
    if (viewportElement.current) resize.observe(viewportElement.current);
    return () => resize.disconnect();
  }, [previewMounted]);
  useEffect(() => {
    if (stylesheetsLoading) return;
    let active = true;
    void preparePreview(renderPilotSource(model, draft, true), writtenStylesheets).then(markup => {
      if (active) setPrepared({ markup, draft, revision: newPreviewId() });
    }, () => {
      if (active) setError(t('fileViewer.previewUnavailable'));
    });
    return () => { active = false; };
  }, [model, draft, preparePreview, writtenStylesheets, stylesheetsLoading, t]);
  useEffect(() => () => unsubscribeCanvas.current?.(), []);

  function requestSnapshot(from: PreviewMarkup | null, restoreScroll = false) {
    if (!from || !runtimeFrame.current?.contentWindow) return;
    const id = newPreviewId();
    snapshotRequest.current = { id, from, restoreScroll };
    runtimeFrame.current.contentWindow.postMessage({ type: 'od:page-pilot-snapshot', id, revision: from.revision }, '*');
  }

  useLayoutEffect(() => {
    function control(on: boolean) {
      if (on && !active) return;
      if (activeControl.current === on) return;
      activeControl.current = on;
      const win = selectorFrame.current?.contentWindow;
      if (on && win) {
        previewScroll.current = { x: win.scrollX, y: win.scrollY };
        runtimeFrame.current?.contentWindow?.postMessage({ type: 'od:page-pilot-scroll', ...previewScroll.current }, '*');
      } else if (!on) {
        requestSnapshot(prepared, true);
      }
      setInteracting(on);
    }
    controlRef.current = control;
    if (!active) { control(false); return; }
    function down(event: KeyboardEvent) {
      if (event.key === 'Control' && !event.repeat) control(true);
    }
    function up(event: KeyboardEvent) { if (event.key === 'Control') control(false); }
    function blur() { if (!document.hasFocus()) control(false); }
    let deferredSnapshot: MessageEvent | null = null;
    function message(event: MessageEvent) {
      if (event.source !== runtimeFrame.current?.contentWindow || event.origin !== 'null') return;
      const data = event.data;
      if (data?.type === 'od:page-pilot-ready' && data.revision === prepared?.revision) {
        requestSnapshot(prepared);
        return;
      }
      if (data?.type === 'od:page-pilot-control-released') control(false);
      const pending = snapshotRequest.current;
      if (data?.type !== 'od:page-pilot-snapshot-result' || !pending || data.id !== pending.id
        || pending.from !== prepared || activeControl.current || typeof data.html !== 'string' || data.html.length > 16_000_000) return;
      const focused = document.activeElement;
      if (data.automatic && focused?.matches('input,textarea,select') && inspectorPanel.current?.contains(focused)) {
        deferredSnapshot = event;
        return;
      }
      deferredSnapshot = null;
      if (pending.restoreScroll && data.automatic === false) {
        previewScroll.current = { x: Number(data.scroll?.x) || 0, y: Number(data.scroll?.y) || 0 };
        pending.restoreScroll = false;
      } else {
        const doc = selectorFrame.current?.contentDocument;
        const win = doc?.defaultView;
        if (win && doc?.readyState === 'complete') previewScroll.current = { x: win.scrollX, y: win.scrollY };
      }
      const html: string = data.html;
      setSnapshot(current => current?.from === prepared && current.html === html ? current : { from: prepared, html });
    }
    function flushAfterFocus() {
      queueMicrotask(() => { if (deferredSnapshot) message(deferredSnapshot); });
    }
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', up);
    document.addEventListener('focusout', flushAfterFocus);
    window.addEventListener('blur', blur);
    window.addEventListener('message', message);
    requestSnapshot(prepared);
    return () => {
      document.removeEventListener('keydown', down);
      document.removeEventListener('keyup', up);
      document.removeEventListener('focusout', flushAfterFocus);
      deferredSnapshot = null;
      window.removeEventListener('blur', blur);
      window.removeEventListener('message', message);
    };
  }, [prepared, active]);

  const interactiveHtml = useMemo(() => prepared ? buildSrcdoc(prepared.markup, {
    baseHref, previewScrollbars: true, previewFocusGuard: true, pagePilotSnapshot: prepared.revision,
  }) : '', [prepared, baseHref]);
  const selectionInput = snapshot && snapshot.from === prepared ? snapshot.html : prepared?.markup;
  const selectionMarkup = useMemo(() => {
    if (!selectionInput) return null;
    const revision = newPreviewId();
    return { revision, html: selectionCanvas(selectionInput, baseHref, revision) };
  }, [selectionInput, baseHref]);
  // A srcDoc navigation can retire its previous Window before the next load event.
  const currentSelection = loadedSelection?.revision === selectionMarkup?.revision
    && loadedSelection?.doc === selectorFrame.current?.contentDocument && loadedSelection?.doc.defaultView
    ? loadedSelection : null;

  function choose(id: string, scroll = false) {
    const el = selectorFrame.current?.contentDocument?.querySelector(`[${marker}="${id}"]`);
    setSelected(id);
    setVariables(false);
    setLayersOpen(false);
    setExpanded(current => {
      const next = new Set(current);
      for (let parent = model.nodes.get(id)?.parentId; parent; parent = model.nodes.get(parent)?.parentId) next.add(parent);
      return next;
    });
    if (scroll) el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function onSelectionLoad() {
    const doc = selectorFrame.current?.contentDocument;
    const revision = doc?.querySelector(`meta[${selectionRevisionAttr}]`)?.getAttribute(selectionRevisionAttr);
    if (!doc?.defaultView || !revision || revision !== selectionMarkup?.revision) return;
    unsubscribeCanvas.current?.();
    const next = pilotElements(doc, model);
    unsubscribeCanvas.current = bindPilotSelection(doc, next, id => choose(id), held => controlRef.current(held));
    doc.defaultView.scrollTo(previewScroll.current.x, previewScroll.current.y);
    setLoadedSelection({ revision, doc, elements: next, variableNames: availableCssVariables(doc, model.tokens.map(token => token.name)) });
    setSelected(current => current || [...next].find(([, element]) => element.matches('h1'))?.[0] || next.keys().next().value || '');
    setExpanded(current => new Set([...current, ...[...model.nodes.values()].filter(node => node.parentId === null).map(node => node.id)]));
  }

  useLayoutEffect(() => {
    const target = currentSelection?.elements.get(selected);
    if (!target?.ownerDocument.defaultView) return;
    const outline = target.style.getPropertyValue('outline');
    const priority = target.style.getPropertyPriority('outline');
    const accent = selectorFrame.current ? getComputedStyle(selectorFrame.current).getPropertyValue('--accent').trim() : '';
    target.style.setProperty('outline', `2px solid ${accent || 'Highlight'}`, 'important');
    return () => {
      if (outline) target.style.setProperty('outline', outline, priority);
      else target.style.removeProperty('outline');
    };
  }, [currentSelection, selected]);

  function update(change: (next: PilotDraft) => void) {
    if (saving) return;
    const win = selectorFrame.current?.contentWindow;
    if (win && !activeControl.current) previewScroll.current = { x: win.scrollX, y: win.scrollY };
    setError(null);
    setHistory(current => {
      const next = structuredClone(current.current);
      change(next);
      if (JSON.stringify(next) === JSON.stringify(current.current)) return current;
      return { past: [...current.past.slice(1 - historyLimit), current.current], current: next, future: [] };
    });
  }

  function editNode(id: string, change: (next: PilotElementEdit) => void) {
    update(next => {
      const patch = next.elements[id] ?? {};
      change(patch);
      if (patch.styles && !Object.keys(patch.styles).length) delete patch.styles;
      if (patch.texts && !Object.keys(patch.texts).length) delete patch.texts;
      if (Object.keys(patch).length) next.elements[id] = patch;
      else delete next.elements[id];
    });
  }

  function travel(direction: 'undo' | 'redo') {
    setError(null);
    setHistory(current => {
      if (direction === 'undo' && current.past.length) return {
        past: current.past.slice(0, -1), current: current.past.at(-1)!, future: [current.current, ...current.future],
      };
      if (direction === 'redo' && current.future.length) return {
        past: [...current.past, current.current], current: current.future[0]!, future: current.future.slice(1),
      };
      return current;
    });
  }

  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    onSavingChange(true);
    setError(null);
    try {
      for (const { filePath, before, after } of stylesheetWrites) {
        const failure = await onSave(filePath, before, after);
        if (failure) { setError(failure); return; }
        setSavedStylesheets(current => new Map(current).set(filePath, after));
      }
      if (written !== savedSource) {
        const failure = await onSave(fileName, savedSource, written);
        if (failure) setError(failure);
        else setSavedSource(written);
      }
    } catch {
      setError(t('pagePilot.saveFailed'));
    } finally {
      setSaving(false);
      onSavingChange(false);
    }
  }

  const layers: TreeViewItem[] = [...(loadedSelection?.elements ?? [])].map(([id, el]) => ({
    id, label: elementName(model.nodes.get(id)!, el),
    parentId: loadedSelection?.elements.has(model.nodes.get(id)?.parentId ?? '') ? model.nodes.get(id)!.parentId : null,
  }));
  const query = search.trim().toLowerCase();
  const shownLayers = query ? layers.filter(item => `${item.label} ${model.nodes.get(item.id)?.tag}`.toLowerCase().includes(query))
    .map(item => ({ ...item, parentId: null })) : layers;
  const selectedNode = model.nodes.get(selected);
  const selectedElement = currentSelection?.elements.get(selected);
  const selectedWindow = currentSelection?.doc.defaultView;
  const selectedLabel = layers.find(layer => layer.id === selected)?.label;
  const arrangementBusy = prepared?.draft !== draft;
  const workspaceWidth = canvasSize.workspaceWidth || Infinity;
  const compactLayers = workspaceWidth < Math.max(560, dockWidths.layers + dockWidths.inspector + minCanvasWidth);
  const stackedInspector = workspaceWidth < Math.max(375, dockWidths.inspector + minCanvasWidth);
  const layersWidth = (compactLayers ? undefined : dragWidths.layers) ?? dockWidths.layers;
  const inspectorWidth = (stackedInspector ? undefined : dragWidths.inspector) ?? dockWidths.inspector;
  const available = { width: canvasSize.width || 1, height: canvasSize.height || 1 };
  const original = { width: Math.round(viewportWidth || available.width), height: Math.round(viewportHeight || available.height) };
  const setting = canvasView === 'width' ? widthSetting : ratioSetting;
  const custom = setting.choice === 'custom' ? setting.custom : null;
  const baseViewport = canvasView === 'fill' ? available
    : canvasView === 'width' ? { width: custom?.width ?? (Number(setting.choice) || original.width), height: available.height }
    : custom ?? viewportPresets.find(preset => preset.id === setting.choice) ?? original;
  const fitScale = Math.min(1, available.width / baseViewport.width, available.height / baseViewport.height);
  const scale = manualZoom === null ? fitScale : manualZoom / 100;
  const scaledWidth = baseViewport.width * scale;
  const clipWidth = manualZoom === null ? Math.min(available.width, scaledWidth) : scaledWidth;
  const fixedWidthHeight = clipWidth > available.width ? canvasSize.clientHeight || available.height : available.height;
  const viewport = canvasView === 'width' ? { ...baseViewport, height: fixedWidthHeight / scale } : baseViewport;
  const clipHeight = canvasView === 'width' ? fixedWidthHeight
    : manualZoom === null ? Math.min(available.height, viewport.height * scale) : viewport.height * scale;

  function changeViewport(choice: string, size?: CanvasSize) {
    const updateSetting = canvasView === 'width' ? setWidthSetting : setRatioSetting;
    updateSetting(previous => ({
      choice,
      custom: choice === 'custom' ? size ?? previous.custom ?? viewport : previous.custom,
    }));
    setManualZoom(null);
  }

  function changeCanvasView(view: CanvasView) {
    if (view === canvasView) return;
    setCanvasView(view);
    setManualZoom(null);
  }

  function dockHandle(panel: DockPanel, label: string, controls: string) {
    const peerWidth = panel === 'layers' ? dockWidths.inspector : compactLayers ? 0 : dockWidths.layers;
    const { min, max } = dockLimits[panel];
    return <CommentDockResizeHandle
      label={label} controls={controls} edge={panel === 'layers' ? 'end' : 'start'}
      width={dragWidths[panel] ?? dockWidths[panel]} minWidth={min}
      maxWidth={Math.max(dockWidths[panel], Math.min(max, workspaceWidth - peerWidth - minCanvasWidth))}
      onPreviewWidth={width => setDragWidths(current => ({ ...current, [panel]: width }))}
      onFinishWidth={width => {
        setDragWidths(current => ({ ...current, [panel]: undefined }));
        if (width !== null) setDockWidths(current => ({ ...current, [panel]: width }));
      }}
    />;
  }

  function inspector(node: PilotNode, el: HTMLElement, window: Window): ReactNode {
    const original = originalElements.get(node.id) ?? el;
    const patch = draft.elements[node.id] ?? {};
    const computed = window.getComputedStyle(el);
    const parent = el.parentElement;
    const item = el.matches('a,button') && parent?.matches(actionWrapper) && actionFor(parent) === el
      && parent.getAttribute(marker) && model.nodes.has(parent.getAttribute(marker)!) ? parent : el;
    const itemId = item.getAttribute(marker)!;
    const hidden = new Set(Object.entries(draft.elements).filter(([, value]) => value.hidden).map(([id]) => id));
    const group = sortingGroup(item, hidden, originalElements);
    const structurallyEditable = (id: string) => {
      const node = model.nodes.get(id);
      return node && !node.conditional;
    };
    const sortable = group.every(id => structurallyEditable(id) && model.nodes.get(id)?.location.endTag) ? group : [];
    const canHide = structurallyEditable(itemId) && !model.nodes.get(itemId)?.boundStyle && (hidden.has(itemId) || (actionFor(item)
      ? sortable.filter(id => !hidden.has(id)).length > 1 && hidesOptionalAction(item)
      : optionalElement(item, sortable.length > 1)));
    function move(offset: number) {
      update(next => {
        const peer = sortable[sortable.indexOf(itemId) + offset];
        const parentId = model.nodes.get(itemId)?.parentId;
        if (!peer || !parentId) return;
        const existing = next.orders[parentId];
        const slots = existing?.slots ?? [...model.nodes.values()]
          .filter(child => child.parentId === parentId && !child.conditional && child.location.endTag)
          .map(child => child.id);
        const order = [...existing?.order ?? slots];
        const from = order.indexOf(itemId);
        const to = order.indexOf(peer);
        if (from < 0 || to < 0) return;
        [order[from], order[to]] = [peer, itemId];
        if (slots.every((id, index) => id === order[index])) delete next.orders[parentId];
        else next.orders[parentId] = { slots, order };
      });
    }

    return <div className={styles.sections}>
      {node.repeated && <p className={styles.hint}>{t('pagePilot.dynamicProtected')}</p>}
      {!node.repeated && !patch.hidden && <>
        {node.texts.length > 0 && <FieldGroup label={t('manualEdit.tabContent')}>
          {node.texts.map((text, index) => <EditText key={text.key}
            label={node.texts.length === 1 ? t('manualEdit.text') : t('pagePilot.textSlot', { number: index + 1 })}
            original={text.value.trim()} value={patch.texts?.[text.key] ?? text.value.trim()}
            onChange={value => editNode(node.id, change => {
              if (value === text.value.trim()) { if (change.texts) delete change.texts[text.key]; }
              else (change.texts ??= {})[text.key] = value;
            })} />)}
        </FieldGroup>}
        {(isVariantEditable(node) || isSizeEditable(node)) && <FieldGroup label={t('pagePilot.component')}>
          {isVariantEditable(node) && <PropertyReset label={t('pagePilot.variant')} options={variantValues}
            value={patch.variant ?? (node.attrs.get('type') || 'default')} original={node.attrs.get('type') || 'default'}
            onChange={value => editNode(node.id, change => {
              if (value === (node.attrs.get('type') || 'default')) delete change.variant; else change.variant = value;
            })} />}
          {isSizeEditable(node) && <PropertyReset label={t('pagePilot.componentSize')} options={sizeValues}
            value={patch.size ?? (node.attrs.get('size') || 'default')} original={node.attrs.get('size') || 'default'}
            onChange={value => editNode(node.id, change => {
              if (value === (node.attrs.get('size') || 'default')) delete change.size; else change.size = value;
            })} />}
        </FieldGroup>}
        {!node.boundStyle && <FieldGroup label={t('manualEdit.tabStyle')}>
          {styleKeys.map(key => {
            const size = key === 'width' || key === 'height';
            if ((size && !supportsSize(el, key)) || (node.tag === 'img' && (key === 'color' || key === 'font-size'))) return null;
            const active = patch.styles?.[key];
            const originalValue = originalStyleValue(el, original, key, active !== undefined);
            const value = active ?? originalValue;
            const resolved = computed.getPropertyValue(key).trim();
            const choices = (currentSelection?.variableNames ?? []).map(name => ({ name, value: computed.getPropertyValue(name).trim() }))
              .filter(choice => styleChoice(key, choice.value));
            return <ValueField key={key} label={t(styleLabel[key])} value={value} resolved={resolved}
              choices={choices} size={size} fill={size ? fillDimension(key, el) : undefined}
              color={key.includes('color')} changed={active !== undefined}
              onChange={input => {
                const next = normalizeStyleValue(key, input);
                if (next === undefined) return false;
                editNode(node.id, change => {
                  if (next === originalValue) { if (change.styles) delete change.styles[key]; }
                  else (change.styles ??= {})[key] = next;
                });
                return true;
              }} onReset={() => editNode(node.id, change => { if (change.styles) delete change.styles[key]; })} />;
          })}
        </FieldGroup>}
      </>}
      <FieldGroup label={t('pagePilot.arrangement')}>
        {canHide || sortable.length > 1 ? <div className={styles.actions}>
          {sortable.length > 1 && <>
            <Button disabled={arrangementBusy || sortable[0] === itemId} onClick={() => move(-1)}>{t('pagePilot.moveBefore')}</Button>
            <Button disabled={arrangementBusy || sortable.at(-1) === itemId} onClick={() => move(1)}>{t('pagePilot.moveAfter')}</Button>
          </>}
          {canHide && <Button disabled={arrangementBusy} onClick={() => editNode(itemId, change => {
            if (change.hidden) delete change.hidden; else change.hidden = true;
          })}>{hidden.has(itemId) ? t('pagePilot.show') : t('pagePilot.hide')}</Button>}
        </div> : <p className={styles.hint}>{t('pagePilot.arrangementProtected')}</p>}
      </FieldGroup>
    </div>;
  }

  return <section className={styles.pilot} aria-label={t('pagePilot.title')} data-testid="page-edit-pilot"
    data-compact-layers={compactLayers}>
    <header className={styles.toolbar}>
      <div className={styles.toolbarTitle}>
        <strong title={t('pagePilot.title')}>{t('pagePilot.title')}</strong>
        <span className={styles.controlHint} title={`Ctrl ${t('pagePilot.interact')}`}><kbd>Ctrl</kbd> <span>{t('pagePilot.interact')}</span></span>
      </div>
      <CanvasControls view={canvasView} setting={setting} size={viewport} zoom={scale * 100} fit={manualZoom === null}
        onView={changeCanvasView} onChoice={changeViewport} onSize={size => changeViewport('custom', size)} onZoom={setManualZoom} />
      <div className={styles.toolbarActions}>
        <Button variant="ghost" size="icon" className={styles.layersToggle} aria-label={t('manualEdit.layers')}
          aria-pressed={layersOpen} onClick={() => setLayersOpen(open => !open)}>
          <RemixIcon name="list-check-2" size={16} />
        </Button>
        <Button variant="ghost" aria-pressed={variables} aria-controls={inspectorId} onClick={() => setVariables(value => !value)}>
          <RemixIcon name="palette-line" size={16} /><span>{t('pagePilot.variables')}</span>
        </Button>
        <Button variant="ghost" size="icon" aria-label={t('manualEdit.undo')} title={t('manualEdit.undo')}
          disabled={saving || !history.past.length} onClick={() => travel('undo')}><Undo2 size={16} aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon" aria-label={t('manualEdit.redo')} title={t('manualEdit.redo')}
          disabled={saving || !history.future.length} onClick={() => travel('redo')}><Redo2 size={16} aria-hidden="true" /></Button>
        <Button variant="primary" disabled={!dirty || saving} onClick={() => void save()}>{saving ? t('manualEdit.autosave.saving') : t('common.save')}</Button>
        <Button variant="ghost" size="icon" disabled={saving} aria-label={t('common.close')} onClick={onClose}>
          <RemixIcon name="close-line" size={16} />
        </Button>
      </div>
    </header>
    {error && <div role="alert" className={styles.status}>{error}</div>}
    <div ref={pilotBody} className={styles.body} data-layers-open={layersOpen} data-stacked-inspector={stackedInspector}
      style={{ '--layers-width': `${layersWidth}px`, '--inspector-width': `${inspectorWidth}px` } as CSSProperties}>
      <div className={`${styles.dock} ${styles.layersDock}`}>
      <aside id={layersId} className={styles.layers} aria-label={t('manualEdit.layers')}>
        <h3>{t('manualEdit.layers')}</h3>
        <Input type="search" aria-label={t('pagePilot.searchElements')} placeholder={t('pagePilot.searchElements')}
          value={search} onChange={event => setSearch(event.target.value)} />
        {shownLayers.length ? <TreeView label={t('manualEdit.layers')} items={shownLayers} value={selected} expanded={expanded}
          onExpandedChange={setExpanded} onSelect={id => choose(id, true)}
          expandLabel={name => t('pagePilot.expand', { name })} collapseLabel={name => t('pagePilot.collapse', { name })}
          renderIcon={item => <RemixIcon name={draft.elements[item.id]?.hidden ? 'eye-off-line' : 'code-s-slash-line'} size={14} />} />
          : <p className={styles.hint}>{t(prepared ? 'manualEdit.noEditableLayers' : 'fileViewer.loading')}</p>}
      </aside>
      {!compactLayers && dockHandle('layers', t('pagePilot.resizeLayers'), layersId)}
      </div>
      <div ref={canvas} className={styles.canvas} data-canvas-view={canvasView} data-interacting={interacting}
        data-selection-ready={Boolean(currentSelection)}>
        {prepared && <div className={styles.viewportClip} style={{
          width: clipWidth,
          height: clipHeight,
        }}><div ref={viewportElement} className={styles.viewport} style={{
          width: viewport.width,
          height: viewport.height,
          transform: `scale(${scale})`,
        }}>
          <iframe key="selection" ref={selectorFrame} title={fileName} srcDoc={selectionMarkup?.html} sandbox="allow-same-origin"
            data-testid="page-pilot-selection-frame" aria-hidden={interacting} tabIndex={interacting ? -1 : 0} onLoad={onSelectionLoad} />
          <iframe key="runtime" ref={runtimeFrame} title={t('pagePilot.interactiveFrame')} srcDoc={interactiveHtml}
            sandbox="allow-scripts allow-downloads" data-testid="page-pilot-runtime-frame" aria-hidden={!interacting}
            tabIndex={interacting ? 0 : -1} onLoad={() => {
              requestSnapshot(prepared);
              if (activeControl.current) runtimeFrame.current?.contentWindow?.postMessage({ type: 'od:page-pilot-scroll', ...previewScroll.current }, '*');
            }} />
        </div></div>}
      </div>
      <div className={`${styles.dock} ${styles.inspectorDock}`}>
      <aside ref={inspectorPanel} id={inspectorId} className={styles.inspector} aria-label={t('manualEdit.parameters')} aria-busy={!variables && !currentSelection}>
        <h3>{variables ? t('pagePilot.variables') : selectedLabel || t('manualEdit.parameters')}</h3>
        {variables ? <VariablesPanel model={model} draft={draft} update={update} loading={stylesheetsLoading} />
          : selectedNode && selectedElement && selectedWindow ? <div key={selectedNode.id}>{inspector(selectedNode, selectedElement, selectedWindow)}</div>
          : <p className={styles.hint}>{t(currentSelection ? 'manualEdit.selectLayer' : 'fileViewer.loading')}</p>}
      </aside>
      {!stackedInspector && dockHandle('inspector', t('pagePilot.resizeInspector'), inspectorId)}
      </div>
    </div>
  </section>;
}
