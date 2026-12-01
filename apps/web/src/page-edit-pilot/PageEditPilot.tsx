import { Button, FieldGroup, Input, Select, Textarea, TreeView, type TreeViewItem } from '@open-design/components';
import type { PagePilotVuePreview } from '@open-design/contracts';
import { Redo2, Undo2 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useT } from '../i18n';
import { CommentDockResizeHandle } from '../components/CommentDockResizeHandle';
import toolbarStyles from '../components/FileViewerToolbar.module.css';
import { RemixIcon } from '../components/RemixIcon';
import { buildSrcdoc } from '../runtime/srcdoc';
import { CanvasControls, PageToolbarIcon, viewportPresets, type CanvasSetting, type CanvasSize, type CanvasView } from './CanvasControls';
import type { PilotInspection, PilotNavigationState, PilotRuntimeCommand, PilotRuntimeConfig, PilotRuntimeEvent, PilotRuntimeLayer, PilotTextAttribute } from './protocol';
import { pilotInteractionStates } from './protocol';
import {
  addPilotVueSources, createPilotSource, editableInteractionStates, editableTextAttributes, emptyDraft, isSizeEditable, isVariantEditable, normalizeStyleValue,
  pilotVariableTarget, renderPilotSource, renderPilotStylesheets, resolvedTokenValue, sizeValues, styleKeys,
  tableProjectionSelector, tokenPrefix, validTokenEdit, variantValues,
  type PilotDraft, type PilotElementEdit, type PilotNode, type PilotSource, type PilotStylesheet, type StyleKey,
} from './source';
import { FieldAction, ValueField } from './ValueField';
import styles from './PageEditPilot.module.css';

const styleLabel = {
  width: 'manualEdit.width', height: 'manualEdit.height', 'font-size': 'manualEdit.fontSize',
  color: 'manualEdit.textColor', 'background-color': 'manualEdit.background',
} as const;
const attributeLabel: Record<PilotTextAttribute, 'pagePilot.placeholder' | 'pagePilot.overlayTitle' | 'pagePilot.columnLabel' | 'pagePilot.emptyText'> = {
  placeholder: 'pagePilot.placeholder', title: 'pagePilot.overlayTitle', label: 'pagePilot.columnLabel', 'empty-text': 'pagePilot.emptyText',
};
const historyLimit = 60;
const dockLimits = {
  layers: { defaultWidth: 280, min: 200, max: 400 },
  inspector: { defaultWidth: 280, min: 280, max: 400 },
};
const minCanvasWidth = 144;
const variablePageSize = 40;

type DockPanel = keyof typeof dockLimits;
type PreviewMarkup = { markup: string; revision: string; baseHref: string };
type History = { past: PilotDraft[]; current: PilotDraft; future: PilotDraft[] };
type VariableTarget = NonNullable<ReturnType<typeof pilotVariableTarget>>;

function newPreviewId() {
  return globalThis.crypto?.randomUUID?.() ?? String(Math.random());
}

interface Props {
  active: boolean;
  source: string;
  vue?: PagePilotVuePreview | null;
  fileName: string;
  baseHref: string;
  initialHash?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  preparePreview: (markup: string, stylesheets: ReadonlyMap<string, string>) => Promise<string>;
  loadStylesheets: (refs: string[], signal: AbortSignal) => Promise<PilotStylesheet[]>;
  onSave: (filePath: string, before: string, after: string) => Promise<string | null>;
  onDirtyChange: (dirty: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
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
      {(value !== original || input !== value) && <FieldAction icon="reset-left-line" label={t('pagePilot.restore')}
        onClick={() => { setInput(original); onChange(original); }} />}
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
      {value !== original && <FieldAction icon="reset-left-line" label={t('pagePilot.restore')} onClick={() => onChange(original)} />}
    </div>
    <Select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
      {options.map(option => <option key={option} value={option}>{t(`pagePilot.option.${option}`)}</option>)}
    </Select>
  </div>;
}

function VariablesPanel({ model, draft, update, loading, target, onNavigate }: {
  model: PilotSource; draft: PilotDraft; update: (change: (draft: PilotDraft) => void) => void; loading: boolean;
  target?: VariableTarget; onNavigate: (target: VariableTarget) => void;
}) {
  const t = useT();
  const [query, setQuery] = useState(target?.token.name ?? '');
  const [themeId, setThemeId] = useState(target?.themeId ?? '');
  const [limit, setLimit] = useState(variablePageSize);
  const [targetId, setTargetId] = useState(target?.token.id);
  const targetRow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = targetRow.current;
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    row.focus({ preventScroll: true });
  }, [target]);
  const theme = model.themes.find(item => item.id === themeId) ?? model.themes[0];
  const definitions = theme?.definitions;
  const choices = useMemo(() => definitions ? [...definitions.values()].map(token => ({
    name: token.name, value: resolvedTokenValue(definitions, draft.tokens, token),
  })).sort((a, b) => a.name.localeCompare(b.name)) : [], [definitions, draft.tokens]);
  const resolvedValues = useMemo(() => new Map(choices.map(choice => [choice.name, choice.value])), [choices]);
  function themeLabel(id: string) {
    if (id === 'base') return t(model.themes.length > 1 ? 'pagePilot.sharedVariables' : 'pagePilot.defaultTheme');
    if (id === 'blue-light') return t('pagePilot.blueLight');
    if (id === 'blue-dark') return t('pagePilot.blueDark');
    if (id === 'light') return t('pagePilot.lightTheme');
    if (id === 'dark') return t('pagePilot.darkTheme');
    return id;
  }
  if (!theme) return <p className={styles.hint}>{t(loading ? 'fileViewer.loading' : 'pagePilot.noEditableVariables')}</p>;
  const resolveVariableLink = (name: string) => {
    const destination = theme.definitions.has(name) ? pilotVariableTarget(model.themes, name, [theme.id]) : undefined;
    return destination ? () => onNavigate(destination) : undefined;
  };
  const locationFor = (token: PilotSource['tokens'][number]) => [token.filePath, token.selector, ...token.context].filter(Boolean).join(' · ');
  const match = query.trim().toLowerCase();
  const tokens = match ? theme.tokens.filter(token => `${token.name} ${draft.tokens[token.id] ?? token.value} ${locationFor(token)}`.toLowerCase().includes(match)) : theme.tokens;
  const groups = new Map<string, typeof model.tokens>();
  const visibleTokens = targetId ? [...tokens.filter(token => token.id === targetId), ...tokens.filter(token => token.id !== targetId)] : tokens;
  for (const token of visibleTokens.slice(0, limit)) {
    const prefix = tokenPrefix(token.name);
    const entries = groups.get(prefix);
    if (entries) entries.push(token); else groups.set(prefix, [token]);
  }
  return <>
    <div className={styles.panelControls}>
    {model.themes.length > 1 && <Select aria-label={t('pagePilot.variableTheme')} value={theme.id}
      onChange={event => { setThemeId(event.target.value); setLimit(variablePageSize); setTargetId(undefined); }}>
      {model.themes.map(item => <option key={item.id} value={item.id}>{themeLabel(item.id)}</option>)}
    </Select>}
    <Input type="search" aria-label={t('pagePilot.searchVariables')} placeholder={t('pagePilot.searchVariables')}
      value={query} onChange={event => { setQuery(event.target.value); setLimit(variablePageSize); setTargetId(undefined); }} />
    </div>
    <div className={`${styles.panelScroll} ${styles.sections}`}>
    {groups.size === 0 && <p className={styles.hint}>{t('pagePilot.noVariables')}</p>}
    {[...groups].map(([prefix, list]) => <FieldGroup key={prefix} label={`--${prefix}`}>
      {list.map(token => {
        const value = draft.tokens[token.id] ?? token.value;
        const resolved = resolvedValues.get(token.name) ?? '';
        function change(next: string) {
          if (next === token.value) {
            update(state => { delete state.tokens[token.id]; });
            return true;
          }
          if (!validTokenEdit(model.themes, draft.tokens, token, next)) return false;
          update(state => { state.tokens[token.id] = next; });
          return true;
        }
        return <div key={token.id} ref={token.id === targetId ? targetRow : undefined} tabIndex={token.id === targetId ? -1 : undefined}
          className={styles.token} data-variable-target={token.id === targetId || undefined}>
          <ValueField label={token.name} value={value} originalValue={token.value} resolved={resolved}
            choices={choices} excludeVariable={token.name} color={CSS.supports('color', resolved)}
            changed={draft.tokens[token.id] !== undefined} onChange={change} onReset={() => change(token.value)}
            resolveVariableLink={resolveVariableLink} />
          <span className={styles.hint} title={locationFor(token)}>{locationFor(token)}</span>
        </div>;
      })}
    </FieldGroup>)}
    {tokens.length > limit && <Button variant="ghost" onClick={() => setLimit(current => current + variablePageSize)}>
      {t('pagePilot.moreVariables', { count: tokens.length - limit })}
    </Button>}
    </div>
  </>;
}

export function PageEditPilot({ active, source, vue, fileName, baseHref, initialHash, viewportWidth, viewportHeight, preparePreview, loadStylesheets, onSave, onDirtyChange, onSavingChange, onClose }: Props) {
  const t = useT();
  const pageSource = useMemo(() => createPilotSource(source), [source]);
  const [stylesheets, setStylesheets] = useState<PilotStylesheet[]>(() => vue?.stylesheets ?? []);
  const [stylesheetsLoading, setStylesheetsLoading] = useState(Boolean(pageSource.stylesheetRefs.length));
  const htmlModel = useMemo(() => stylesheets.length ? createPilotSource(source, stylesheets) : pageSource, [source, stylesheets, pageSource]);
  const { model, files } = useMemo(() => addPilotVueSources(fileName, htmlModel, vue), [fileName, htmlModel, vue]);
  const [history, setHistory] = useState<History>({ past: [], current: emptyDraft, future: [] });
  const draft = history.current;
  const [savedFiles, setSavedFiles] = useState<ReadonlyMap<string, { source: string; signature: string }>>(new Map());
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
  const [variableVisit, setVariableVisit] = useState<{ target: VariableTarget; count: number }>();
  const [interacting, setInteracting] = useState(false);
  const [navigation, setNavigation] = useState<PilotNavigationState>({ back: false, forward: false });
  const [prepared, setPrepared] = useState<PreviewMarkup | null>(null);
  const [runtimeLayers, setRuntimeLayers] = useState<PilotRuntimeLayer[] | null>(null);
  const [inspection, setInspection] = useState<PilotInspection | null>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const viewportElement = useRef<HTMLDivElement>(null);
  const pilotBody = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0, clientHeight: 0, workspaceWidth: 0 });
  const runtimeFrame = useRef<HTMLIFrameElement>(null);
  const currentSelection = useRef('');
  const activeControl = useRef(false);
  const runningRevision = useRef('');
  const browse = useRef({ expanded: [] as string[], search: '' });
  const sentDraft = useRef({ draft: emptyDraft, version: 0 });
  const latest = useRef({ draft, active });
  const initialFiles = useMemo(() => new Map([
    ...[...files].map(([path, document]) => [path, document.source] as const),
    ...stylesheets.map(sheet => [sheet.filePath, sheet.text] as const),
  ]), [files, stylesheets]);
  const signatures = useMemo(() => {
    const tokens = new Map<string, [string, string][]>();
    for (const token of model.tokens) {
      const value = draft.tokens[token.id];
      if (value === undefined) continue;
      const path = token.filePath ?? fileName;
      const list = tokens.get(path) ?? [];
      list.push([token.id, value]);
      tokens.set(path, list);
    }
    const sort = (value: Record<string, unknown>) => Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
    return new Map([...initialFiles.keys()].map(path => [path, JSON.stringify([
      sort(draft.elements).filter(([id]) => files.get(path)?.nodes.has(id)),
      sort(draft.orders).filter(([id]) => files.get(path)?.nodes.has(id)),
      tokens.get(path) ?? [],
    ])]));
  }, [draft, fileName, files, initialFiles, model]);
  const dirty = [...signatures].some(([path, signature]) => signature !== (savedFiles.get(path)?.signature ?? '[[],[],[]]'));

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
    const read = () => {
      const { width, height } = element.getBoundingClientRect();
      setCanvasSize({ width, height, clientHeight: element.clientHeight, workspaceWidth: body.clientWidth });
    };
    const resize = new ResizeObserver(read);
    read();
    resize.observe(element);
    resize.observe(body);
    if (viewportElement.current) resize.observe(viewportElement.current);
    return () => resize.disconnect();
  }, [previewMounted]);
  useEffect(() => {
    if (stylesheetsLoading || prepared) return;
    let running = true;
    const previewModel = vue ? { ...htmlModel, source: vue.html } : htmlModel;
    const source = vue?.instrumentedHtml ? vue.html : renderPilotSource(previewModel, emptyDraft, true);
    void preparePreview(source, new Map(stylesheets.map(sheet => [sheet.filePath, sheet.text]))).then(markup => {
      if (initialHash?.startsWith('#/')) {
        const value = JSON.stringify(initialHash).replace(/</g, '\\u003c');
        markup = markup.replace(/<head\b[^>]*>/i, head => head + '<script>location.hash=' + value + '</script>');
      }
      if (running) setPrepared({ markup, revision: newPreviewId(), baseHref });
    }, () => {
      if (running) setError(t('fileViewer.previewUnavailable'));
    });
    return () => { running = false; };
  }, [htmlModel, vue, stylesheets, preparePreview, stylesheetsLoading, prepared, baseHref, initialHash, t]);

  const interactiveHtml = useMemo(() => prepared ? buildSrcdoc(prepared.markup, {
    baseHref: prepared.baseHref, previewScrollbars: true, previewFocusGuard: true, pagePilotRuntime: prepared.revision,
  }) : '', [prepared]);
  const runtimeConfig = useMemo<Omit<PilotRuntimeConfig, 'accent'>>(() => ({
    nodes: Object.fromEntries([...model.nodes].map(([id, node]) => [id, {
      tag: node.tag,
      interactionStates: editableInteractionStates(node),
      label: node.tag === 'table-rows' ? t('pagePilot.tableRows')
        : ['aria-label', 'label', 'title', 'placeholder', 'id'].map(key => node.attrs.get(key)).find(Boolean),
      style: node.attrs.get('style') ?? '',
      texts: node.texts.map(({key, value}) => ({key, value})),
      attributes: editableTextAttributes(node),
      repeated: node.repeated,
      projection: node.projection,
      projectionSelector: node.projection && tableProjectionSelector(node.projection),
      protected: node.conditional || ['dialog', 'el-dialog', 'el-drawer', 'el-table', 'el-table-column'].includes(node.tag),
      sortable: !node.conditional && !!node.location.endTag && !node.projection,
      boundStyle: node.boundStyle,
      variant: isVariantEditable(node),
      size: isSizeEditable(node),
      parentId: node.parentId,
    }])),
    tokens: Object.fromEntries(model.tokens.map(token => [token.id, {
      name: token.name, value: token.value, selector: token.selector, context: token.context,
      important: token.important, sheet: String(token.sheet),
    }])),
  }), [model, t]);

  function post(command: PilotRuntimeCommand) {
    if (!prepared || runningRevision.current !== prepared.revision) return;
    runtimeFrame.current?.contentWindow?.postMessage({ ...command, channel: 'od:page-pilot', revision: prepared.revision }, '*');
  }

  function sendDraft() {
    const previous = sentDraft.current;
    const next = latest.current.draft;
    const version = previous.draft === next ? previous.version : previous.version + 1;
    sentDraft.current = { draft: next, version };
    post({ type: 'draft', draft: next, version });
  }

  function initializeRuntime() {
    if (!prepared) return;
    runningRevision.current = prepared.revision;
    const accent = runtimeFrame.current ? getComputedStyle(runtimeFrame.current).getPropertyValue('--accent').trim() : '';
    post({ type: 'init', config: { ...runtimeConfig, accent } });
    sendDraft();
    post({ type: 'select', id: currentSelection.current, scroll: false });
    post({ type: 'browse', ...browse.current });
    post({ type: 'mode', interacting: activeControl.current, active: latest.current.active });
  }

  function choose(id: string, scroll = false, ancestors?: string[]) {
    currentSelection.current = id;
    setSelected(id);
    setVariables(false);
    setLayersOpen(false);
    setExpanded(current => {
      const next = new Set(current);
      if (ancestors) ancestors.forEach(parent => next.add(parent));
      else for (let parent = model.nodes.get(id)?.parentId; parent; parent = model.nodes.get(parent)?.parentId) next.add(parent);
      return next;
    });
    post({ type: 'select', id, scroll });
  }

  function goToVariable(target: VariableTarget) {
    setVariableVisit(current => ({ target, count: (current?.count ?? 0) + 1 }));
    setVariables(true);
  }

  useLayoutEffect(() => {
    browse.current = { expanded: [...expanded], search: search.trim().toLowerCase() };
    post({ type: 'browse', ...browse.current });
  }, [expanded, prepared, search]);

  useLayoutEffect(() => {
    latest.current = { draft, active };
    if (runningRevision.current !== prepared?.revision) return;
    if (!active) {
      activeControl.current = false;
      setInteracting(false);
    }
    post({ type: 'mode', active, interacting: activeControl.current });
    if (sentDraft.current.draft !== draft) sendDraft();
  }, [draft, active, prepared]);

  useLayoutEffect(() => {
    if (!prepared) return;
    function control(held: boolean) {
      if (!latest.current.active || activeControl.current === held) return;
      activeControl.current = held;
      setInteracting(held);
      post({ type: 'mode', interacting: held, active: true });
    }
    function down(event: KeyboardEvent) {
      if (event.key === 'Control' && !event.repeat) control(true);
    }
    function up(event: KeyboardEvent) {
      if (event.key === 'Control') control(false);
    }
    function blur() {
      if (!document.hasFocus()) control(false);
    }
    function message(event: MessageEvent) {
      if (event.source !== runtimeFrame.current?.contentWindow || event.origin !== 'null'
        || event.data?.channel !== 'od:page-pilot' || event.data.revision !== prepared?.revision) return;
      const data = event.data as PilotRuntimeEvent;
      if (data.type === 'ready') initializeRuntime();
      else if (data.type === 'control' && typeof data.held === 'boolean') control(data.held);
      else if (data.type === 'navigation' && typeof data.state?.back === 'boolean' && typeof data.state.forward === 'boolean') {
        setNavigation(data.state);
      }
      else if (data.type === 'selected' && latest.current.active && !activeControl.current && model.nodes.has(data.id)) {
        choose(data.id, false, Array.isArray(data.ancestors) ? data.ancestors.filter(id => model.nodes.has(id)) : undefined);
      }
      else if (data.type === 'layers' && Array.isArray(data.items) && data.items.length <= model.nodes.size) {
        const items = data.items.filter(item => item && model.nodes.has(item.id) && typeof item.label === 'string' && item.label.length <= 100);
        setRuntimeLayers(items);
        if (!currentSelection.current) {
          const id = data.initialId && model.nodes.has(data.initialId) ? data.initialId : items[0]?.id;
          if (id) choose(id);
        }
      } else if (data.type === 'inspection') {
        const value = data.value;
        if (value === null || (value?.id === currentSelection.current && model.nodes.has(value.itemId)
          && (value.styleState === 'normal' || runtimeConfig.nodes[value.id]?.interactionStates?.includes(value.styleState))
          && Number.isSafeInteger(value.version) && value.version === sentDraft.current.version
          && Array.isArray(value.sortable) && value.sortable.length <= model.nodes.size
          && Array.isArray(value.texts) && Array.isArray(value.attributes) && Array.isArray(value.theme)
          && value.theme.length <= 100 && value.theme.every(hint => typeof hint === 'string' && hint.length <= 200)
          && Array.isArray(value.variables) && value.variables.length <= 1800
          && value.fields && typeof value.fields === 'object')) setInspection(value);
      }
    }
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    window.addEventListener('message', message);
    return () => {
      document.removeEventListener('keydown', down);
      document.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      window.removeEventListener('message', message);
    };
  }, [prepared, model, runtimeConfig]);

  function update(change: (next: PilotDraft) => void) {
    if (saving) return;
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
      if (patch.stateStyles) {
        for (const state of pilotInteractionStates) {
          const styles = patch.stateStyles[state];
          if (styles && !Object.keys(styles).length) delete patch.stateStyles[state];
        }
        if (!Object.keys(patch.stateStyles).length) delete patch.stateStyles;
      }
      if (patch.texts && !Object.keys(patch.texts).length) delete patch.texts;
      if (patch.attributes && !Object.keys(patch.attributes).length) delete patch.attributes;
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
      const outputs = renderPilotStylesheets(model, draft);
      for (const [path, document] of files) outputs.set(path, renderPilotSource(document, draft));
      for (const [path, after] of outputs) {
        const signature = signatures.get(path);
        if (signature === undefined || signature === (savedFiles.get(path)?.signature ?? '[[],[],[]]')) continue;
        const before = savedFiles.get(path)?.source ?? initialFiles.get(path)!;
        if (before !== after) {
          const failure = await onSave(path, before, after);
          if (failure) { setError(failure); return; }
        }
        setSavedFiles(current => new Map(current).set(path, { signature, source: after }));
      }
    } catch {
      setError(t('pagePilot.saveFailed'));
    } finally {
      setSaving(false);
      onSavingChange(false);
    }
  }

  const layers: TreeViewItem[] = useMemo(() => {
    const rows = runtimeLayers ?? [];
    const available = new Set(rows.map(row => row.id));
    const shown = new Set<string>();
    return rows.flatMap(({ id, label, parentId }) => {
      if (shown.has(id)) return [];
      const item = { id, label, parentId: parentId !== id && parentId && available.has(parentId) ? parentId : null };
      shown.add(id);
      return [item];
    });
  }, [runtimeLayers]);
  const selectedNode = model.nodes.get(selected);
  const selectedInspection = inspection?.id === selected ? inspection : null;
  const selectedLabel = layers.find(layer => layer.id === selected)?.label ?? runtimeConfig.nodes[selected]?.label ?? selectedNode?.tag;
  const arrangementBusy = sentDraft.current.draft !== draft || selectedInspection?.version !== sentDraft.current.version;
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
  const clipWidth = canvasView === 'fill' ? available.width
    : manualZoom === null ? Math.min(available.width, scaledWidth) : scaledWidth;
  const fixedWidthHeight = clipWidth > available.width ? canvasSize.clientHeight || available.height : available.height;
  const viewport = canvasView === 'fill' ? { width: available.width / scale, height: available.height / scale }
    : canvasView === 'width' ? { ...baseViewport, height: fixedWidthHeight / scale } : baseViewport;
  const clipHeight = canvasView === 'fill' ? available.height : canvasView === 'width' ? fixedWidthHeight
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

  function inspector(node: PilotNode, details: PilotInspection): ReactNode {
    const patch = draft.elements[node.id] ?? {};
    const { styleState } = details;
    const interactionStates = runtimeConfig.nodes[node.id]?.interactionStates;
    const styleEdits = styleState === 'normal' ? patch.styles : patch.stateStyles?.[styleState];
    function changeStyle(key: StyleKey, value?: string) {
      editNode(node.id, change => {
        const styles = styleState === 'normal' ? (change.styles ??= {}) : ((change.stateStyles ??= {})[styleState] ??= {});
        if (value === undefined) delete styles[key]; else styles[key] = value;
      });
    }
    const { itemId, canHide } = details;
    const sortable = details.sortable.filter(id => {
      const peer = model.nodes.get(id);
      return peer && !peer.conditional && peer.location.endTag;
    });
    const hidden = !!draft.elements[itemId]?.hidden;
    const attributes = editableTextAttributes(node);
    const resolveVariableLink = (name: string) => {
      const destination = pilotVariableTarget(model.themes, name, details.theme);
      return destination ? () => goToVariable(destination) : undefined;
    };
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
      {node.repeated && <p className={styles.hint}>{t('pagePilot.sharedTemplate')}</p>}
      {!patch.hidden && <>
        {(details.texts.length > 0 || details.attributes.length > 0) && <FieldGroup label={t('manualEdit.tabContent')}>
          {node.texts.filter(text => details.texts.includes(text.key)).map((text, index) => <EditText key={text.key}
            label={node.texts.length === 1 ? t('manualEdit.text') : t('pagePilot.textSlot', { number: index + 1 })}
            original={text.value.trim()} value={patch.texts?.[text.key] ?? text.value.trim()}
            onChange={value => editNode(node.id, change => {
              if (value === text.value.trim()) { if (change.texts) delete change.texts[text.key]; }
              else (change.texts ??= {})[text.key] = value;
            })} />)}
          {details.attributes.map(key => {
            const original = attributes[key];
            if (original === undefined || !attributeLabel[key]) return null;
            return <EditText key={key} label={t(key === 'label' && node.tag !== 'el-table-column' ? 'pagePilot.controlLabel' : attributeLabel[key])}
              original={original} value={patch.attributes?.[key] ?? original}
              onChange={value => editNode(node.id, change => {
                if (value === original) { if (change.attributes) delete change.attributes[key]; }
                else (change.attributes ??= {})[key] = value;
              })} />;
          })}
        </FieldGroup>}
        {(details.variant || details.size) && <FieldGroup label={t('pagePilot.component')}>
          {details.variant && <PropertyReset label={t('pagePilot.variant')} options={variantValues}
            value={patch.variant ?? (node.attrs.get('type') || 'default')} original={node.attrs.get('type') || 'default'}
            onChange={value => editNode(node.id, change => {
              if (value === (node.attrs.get('type') || 'default')) delete change.variant; else change.variant = value;
            })} />}
          {details.size && <PropertyReset label={t('pagePilot.componentSize')} options={sizeValues}
            value={patch.size ?? (node.attrs.get('size') || 'default')} original={node.attrs.get('size') || 'default'}
            onChange={value => editNode(node.id, change => {
              if (value === (node.attrs.get('size') || 'default')) delete change.size; else change.size = value;
            })} />}
        </FieldGroup>}
        {!node.boundStyle && <FieldGroup label={t('manualEdit.tabStyle')}>
          {styleKeys.map(key => {
            const field = details.fields[key];
            if (!field || typeof field.original !== 'string' || typeof field.resolved !== 'string'
              || field.original.length > 4000 || field.resolved.length > 4000) return null;
            const size = key === 'width' || key === 'height';
            const active = styleEdits?.[key];
            const originalValue = field.original;
            const value = active ?? originalValue;
            const choices = details.variables.filter(choice => choice && typeof choice.name === 'string' && typeof choice.value === 'string'
              && choice.name.length <= 300 && choice.value.length <= 300
              && styleChoice(key, choice.value));
            return <ValueField key={key} label={t(styleLabel[key])} value={value} originalValue={originalValue} resolved={field.resolved}
              choices={choices} size={size} fill={size ? field.fill : undefined}
              color={key.includes('color')} changed={active !== undefined}
              readOnly={field.readOnly === true}
              interaction={interactionStates ? { state: styleState, available: interactionStates,
                select: state => post({ type: 'style-state', id: node.id, state }) } : undefined}
              resolveVariableLink={resolveVariableLink}
              onChange={input => {
                const next = normalizeStyleValue(key, input);
                if (next === undefined) return false;
                changeStyle(key, next === originalValue ? undefined : next);
                return true;
              }} onReset={() => changeStyle(key)} />;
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
          })}>{hidden ? t('pagePilot.show') : t('pagePilot.hide')}</Button>}
        </div> : <p className={styles.hint}>{t('pagePilot.arrangementProtected')}</p>}
      </FieldGroup>
    </div>;
  }

  return <section className={styles.pilot} aria-label={t('pagePilot.title')} data-testid="page-edit-pilot"
    data-compact-layers={compactLayers}>
    <header className={`${toolbarStyles.toolbar} ${styles.toolbar}`}>
      <div className={styles.toolbarStart}>
        <PageToolbarIcon label={t('pagePilot.pageBack')} disabled={!active || !navigation.back}
          onClick={() => post({ type: 'navigate', step: -1 })}><RemixIcon name="arrow-left-line" /></PageToolbarIcon>
        <PageToolbarIcon label={t('pagePilot.pageForward')} disabled={!active || !navigation.forward}
          onClick={() => post({ type: 'navigate', step: 1 })}><RemixIcon name="arrow-right-line" /></PageToolbarIcon>
        <span className={`${styles.toolbarDivider} ${styles.controlDivider}`} aria-hidden="true" />
        <span className={styles.controlHint} title={`${t('pagePilot.hold')} Ctrl ${t('pagePilot.interact')}`}>
          {t('pagePilot.hold')} <kbd>Ctrl</kbd> <span className={styles.controlInstructions}>{t('pagePilot.interact')}</span>
        </span>
      </div>
      <CanvasControls view={canvasView} setting={setting} size={viewport} zoom={scale * 100} fit={manualZoom === null}
        onView={changeCanvasView} onChoice={changeViewport} onSize={size => changeViewport('custom', size)} onZoom={setManualZoom} />
      <div className={styles.toolbarActions}>
        {compactLayers && <PageToolbarIcon label={t('manualEdit.layers')}
          aria-pressed={layersOpen} onClick={() => setLayersOpen(open => !open)}>
          <RemixIcon name="list-check-2" size={16} />
        </PageToolbarIcon>}
        <PageToolbarIcon label={t('pagePilot.variables')} aria-pressed={variables} aria-controls={inspectorId}
          onClick={() => { setVariableVisit(undefined); setVariables(value => !value); }}>
          <RemixIcon name="palette-line" size={16} />
        </PageToolbarIcon>
        <span className={styles.toolbarDivider} aria-hidden="true" />
        <PageToolbarIcon label={t('manualEdit.undo')}
          disabled={saving || !history.past.length} onClick={() => travel('undo')}><Undo2 size={16} aria-hidden="true" /></PageToolbarIcon>
        <PageToolbarIcon label={t('manualEdit.redo')}
          disabled={saving || !history.future.length} onClick={() => travel('redo')}><Redo2 size={16} aria-hidden="true" /></PageToolbarIcon>
        <Button variant="primary" className={toolbarStyles.primary} disabled={!dirty || saving}
          onClick={() => void save()}>{saving ? t('manualEdit.autosave.saving') : t('common.save')}</Button>
        <PageToolbarIcon disabled={saving} label={t('common.close')} onClick={onClose}>
          <RemixIcon name="close-line" size={16} />
        </PageToolbarIcon>
      </div>
    </header>
    {error && <div role="alert" className={styles.status}>{error}</div>}
    <div ref={pilotBody} className={styles.body} data-layers-open={layersOpen} data-stacked-inspector={stackedInspector}
      style={{ '--layers-width': `${layersWidth}px`, '--inspector-width': `${inspectorWidth}px` } as CSSProperties}>
      <div className={`${styles.dock} ${styles.layersDock}`}>
      <aside id={layersId} className={styles.layers} aria-label={t('manualEdit.layers')}>
        <div className={styles.panelHeader}>
          <h3>{t('manualEdit.layers')}</h3>
          <Input type="search" aria-label={t('pagePilot.searchElements')} placeholder={t('pagePilot.searchElements')}
            value={search} onChange={event => setSearch(event.target.value)} />
        </div>
        <div className={styles.panelScroll}>
        {layers.length ? <TreeView label={t('manualEdit.layers')} items={layers} value={selected} expanded={expanded}
          onExpandedChange={setExpanded} onSelect={id => choose(id, true)}
          expandLabel={name => t('pagePilot.expand', { name })} collapseLabel={name => t('pagePilot.collapse', { name })}
          renderIcon={item => <RemixIcon name={draft.elements[item.id]?.hidden ? 'eye-off-line' : 'code-s-slash-line'} size={14} />} />
          : <p className={styles.hint}>{t(runtimeLayers ? 'manualEdit.noEditableLayers' : 'fileViewer.loading')}</p>}
        </div>
      </aside>
      {!compactLayers && dockHandle('layers', t('pagePilot.resizeLayers'), layersId)}
      </div>
      <div ref={canvas} className={styles.canvas} data-canvas-view={canvasView} data-interacting={interacting}
        data-selection-ready={runtimeLayers !== null}>
        {prepared && <div className={styles.viewportClip} style={{
          width: clipWidth,
          height: clipHeight,
        }}><div ref={viewportElement} className={styles.viewport} style={{
          width: viewport.width,
          height: viewport.height,
          transform: `scale(${scale})`,
        }}>
          <iframe ref={runtimeFrame} title={fileName} srcDoc={interactiveHtml}
            sandbox="allow-scripts allow-downloads" data-testid="page-pilot-runtime-frame"
            onLoad={() => { if (runningRevision.current !== prepared.revision) initializeRuntime(); }} />
        </div></div>}
      </div>
      <div className={`${styles.dock} ${styles.inspectorDock}`}>
      <aside id={inspectorId} className={styles.inspector} aria-label={t('manualEdit.parameters')} aria-busy={!variables && (runtimeLayers === null || (selected !== '' && !selectedInspection))}>
        <div className={styles.panelHeader}>
          {variables && <PageToolbarIcon className={styles.panelBack} label={t('pagePilot.backToProperties')}
            onClick={() => { setVariableVisit(undefined); setVariables(false); }}>
            <RemixIcon name="arrow-left-line" size={16} />
          </PageToolbarIcon>}
          <h3>{variables ? t('pagePilot.variables') : selectedLabel || t('manualEdit.parameters')}</h3>
        </div>
        {variables ? <VariablesPanel key={variableVisit?.count ?? 0} model={model} draft={draft} update={update}
          loading={stylesheetsLoading} target={variableVisit?.target} onNavigate={goToVariable} />
          : <div className={styles.panelScroll}>{selectedNode && selectedInspection ? <div key={selectedNode.id}>{inspector(selectedNode, selectedInspection)}</div>
            : <p className={styles.hint}>{t(runtimeLayers ? 'manualEdit.selectLayer' : 'fileViewer.loading')}</p>}</div>}
      </aside>
      {!stackedInspector && dockHandle('inspector', t('pagePilot.resizeInspector'), inspectorId)}
      </div>
    </div>
  </section>;
}
