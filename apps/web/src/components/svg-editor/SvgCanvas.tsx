import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Button, Input } from '@open-design/components';
import { Blend, Check, Circle, Crop, Lightbulb, Magnet, Maximize, Minus, MousePointer2, PenTool, PictureInPicture2, Plus, RotateCw, Slash, Sparkles, Spline, Square, Trash2, Type } from 'lucide-react';
import { useT } from '../../i18n';
import { NumberBox } from '../ManualEditColorPicker';
import { addPath, addShape, displaySvg, editSvg, svgLayers, svgSize, type DrawTool, type Point } from './svg-document';
import { GradientOverlay } from './GradientOverlay';
import { gradientMatrix, readGradient, writeGradient, type SvgGradient } from './svg-gradient';
import { LayerDivider } from './LayerDivider';
import { layerPitch } from './useLayerWindow';
import { SvgLayerPanel } from './SvgLayerPanel';
import { canGroupLayers, changeLayers, effectParent, movable, selectionRoots, type LayerAction, type LayerPick, type LayerTransition } from './layer-actions';
import { selectionTargets } from './svg-selection-prompt';
import { layerName, layerStateReader } from './svg-layers';
import { SelectionControls, SelectionFrame } from './SelectionControls';
import { CanvasFields, MatchCanvasButton, TransformFields, ViewBoxFields, ViewBoxHeading } from './SvgGeometryFields';
import { CropOverlay, FitControls, SmartGuides, useCanvasCrop } from './CanvasCrop';
import { drawingSheet, importedCanvas, usesFullCanvas, viewBounds, workspaceBounds } from './canvas-layout';
import { OutputPreview } from './OutputPreview';
import { defaultAids, drawingAxes, snapPoint, type DrawingAids } from './drawing-aids';
import { DrawingAidsMenu } from './DrawingAidsMenu';
import { CanvasGrid, DrawingAidsOverlay, type AidDisplay } from './DrawingAidsOverlay';
import { boxFrom, type Bounds } from './selection-geometry';
import { useCanvasSelection } from './useCanvasSelection';
import { useCanvasPan } from './useCanvasPan';
import { useCanvasZoom } from './useCanvasZoom';
import { OverlayZoom } from './overlay-zoom';
import { PathOverlay } from './PathOverlay';
import { SvgPaintRow } from './SvgPaintRow';
import { applyPatch, editIndex, type LayerPatch, type PatchLayers } from './svg-patches';
import styles from './SvgEditor.module.css';

const tools = { select: MousePointer2, nodes: Spline, pen: PenTool, rect: Square, ellipse: Circle, line: Slash, text: Type, gradient: Blend };
const directions: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
type PaintField = 'fill' | 'stroke';
type GradientSelection = { target: SVGGraphicsElement; gradient: SvgGradient; matrix: DOMMatrix | null; field: PaintField };
type Tool = keyof typeof tools;
type Gesture = { id: number; start: Point; matrix: DOMMatrix; action: DrawTool };
const inactiveAxes = drawingAxes({ a: 1, d: 1, e: 0, f: 0 }, defaultAids);
const frameSource = `<!doctype html><meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
  <style>body,html{margin:0!important;width:100%!important;height:100%!important;overflow:hidden!important}</style><body></body>`;

function coordinates(point: Point, inverse: DOMMatrix) {
  return new DOMPoint(point.x, point.y).matrixTransform(inverse);
}

export default function SvgCanvas({ doc, patch, onPatch, dirty, askAI, sheet: original, onSheet, aids, onAids, onChange, disabled, restore, onCropping, outputOpen, onOutputOpen }: {
  outputOpen?: boolean; onOutputOpen: (open: boolean) => void;
  dirty: boolean; askAI?: (targets: string, count: number) => Promise<void>;
  patch?: LayerPatch[]; onPatch: PatchLayers;
  aids: DrawingAids; onAids: (aids: DrawingAids) => void;
  sheet?: Bounds; onSheet: (bounds: Bounds) => void;
  onCropping: (active: boolean) => void;
  doc: XMLDocument; onChange: (source: string, group?: string, transition?: LayerTransition) => void;
  disabled: boolean; restore?: number[];
}) {
  const t = useT();
  const { layers } = editIndex(doc);
  const size = svgSize(doc.documentElement);
  const [tool, setTool] = useState<Tool>('select');
  const [picked, setPicked] = useState<LayerPick>({ indices: [], anchor: -1 });
  const [layerError, setLayerError] = useState(false);
  const [oversize, setOversize] = useState(false);
  const selected = picked.indices.at(-1) ?? -1;
  const multiple = picked.indices.length > 1;
  const roots = useMemo(() => selectionRoots(layers, picked.indices), [layers, picked]);
  function setSelected(index: number) {
    setPicked({ indices: index < 0 ? [] : [index], anchor: index });
  }
  useLayoutEffect(() => {
    if (!restore) return;
    setPicked({ indices: restore, anchor: restore.at(-1) ?? -1 });
    setTool('select');
  }, [restore]);
  useLayoutEffect(() => { setLayerError(false); setOversize(false); }, [doc, picked]);
  const [drawing, setDrawing] = useState<Bounds | null>(null);
  const editor = useRef<HTMLDivElement>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const [autoRows, setAutoRows] = useState(8);
  const [stateFor, setStateFor] = useState(() => layerStateReader(layers));
  const [loaded, setLoaded] = useState(false);
  const [matrix, setMatrix] = useState<DOMMatrix>();
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const [properties, setProperties] = useState<HTMLDivElement | null>(null);
  const [field, setField] = useState<PaintField>('fill');
  const [gradients, setGradients] = useState<Record<PaintField, SvgGradient | null>>({ fill: null, stroke: null });
  const [selection, setSelection] = useState<GradientSelection>();
  const frame = useRef<HTMLIFrameElement>(null);
  const nodes = useRef<SVGGraphicsElement[]>([]);
  const layerIndices = useRef(new Map<Element, number>());
  const gesture = useRef<Gesture | null>(null);
  const state = stateFor(selected);
  const blocked = state?.hidden ? 'svgEditor.layerHidden' : state?.locked ? 'svgEditor.layerLocked'
    : state?.lockedChild ? 'svgEditor.lockedChild' : undefined;
  const node = multiple || blocked ? undefined : layers[selected];
  const pathMode = tool === 'pen' || tool === 'nodes';
  const path = node?.localName === 'path' ? node : undefined;
  const [paint, setPaint] = useState({ fill: '', stroke: '', opacity: '1', strokeWidth: '1' });
  const crop = useCanvasCrop({ doc, frame, nodes, roots, canvasRatio: size.width / size.height, onChange });
  const cropping = !!crop.box;
  const { page: drawingPage, sheet, area } = useMemo(() => workspaceBounds(doc.documentElement, original, crop.extent), [doc, original, crop.extent]);
  const { viewport, paper, overlayZoom, percentage, preview, zoom, scale, zoomTo } = useCanvasZoom(area, aids.rulers);
  useCanvasPan(viewport);
  useLayoutEffect(() => {
    if (!cropping) return;
    onCropping(true);
    return () => onCropping(false);
  }, [cropping, onCropping]);

  function openCrop() {
    setTool('select');
    crop.reset();
    editor.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const target = frame.current?.contentDocument;
    if (!loaded || !target?.body) return;
    const root = displaySvg(doc, target);
    root.setAttribute('viewBox', size.viewBox);
    root.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    // The iframe clips to the working canvas. Only its SVG viewport can overflow.
    root.style.setProperty('overflow', 'visible', 'important');
    root.style.position = 'absolute';
    root.style.display = 'block';
    target.body.replaceChildren(root);
    nodes.current = svgLayers(root);
    layerIndices.current = new Map(nodes.current.map((node, index) => [node, index]));
    setStateFor(() => layerStateReader(nodes.current));
    gesture.current = null;
    setDrawing(null);
  }, [doc, loaded, size.viewBox]);

  useLayoutEffect(() => {
    if (!loaded || !patch) return;
    applyPatch(nodes.current, patch);
    setStateFor(() => layerStateReader(nodes.current));
  }, [loaded, patch]);

  // Apply the same pixel geometry as the overlay before measuring any selected
  // nodes. The iframe viewport can still have its previous size during zoom.
  const page = useMemo(() => ({
    left: -area.left * scale, top: -area.top * scale, width: drawingPage.width * scale, height: drawingPage.height * scale,
  }), [area, scale, drawingPage]);
  useLayoutEffect(() => {
    const root = frame.current?.contentDocument?.querySelector('svg');
    if (!root) return;
    root.style.setProperty('width', page.width + 'px', 'important');
    root.style.setProperty('height', page.height + 'px', 'important');
    root.style.left = page.left + 'px';
    root.style.top = page.top + 'px';
  }, [doc, loaded, page]);

  useLayoutEffect(() => {
    const root = frame.current?.contentDocument?.querySelector('svg');
    if (!root || !loaded) return;
    const source = doc.documentElement;
    if (!original) onSheet(importedCanvas(source, root) ?? drawingSheet(source));
    else if (usesFullCanvas(source)) {
      if (original.left || original.top || original.width !== size.width || original.height !== size.height) {
        onSheet(viewBounds(source));
      }
    }
  }, [doc, loaded, original, onSheet, size.width, size.height]);

  // Read the browser's actual SVG transform after layout. Fractional iframe
  // sizes are rounded by Chromium, especially with a nonzero viewBox origin.
  const overlay = useRef<AidDisplay>(null);
  const [axes, setAxes] = useState(inactiveAxes);
  const needsAxes = aids.grid || aids.gridSnap || (aids.showGuides && aids.guides.length > 0);
  const showAids = needsAxes || aids.rulers || aids.coordinates;
  useLayoutEffect(() => {
    if (!showAids) { setAxes(inactiveAxes); return; }
    const m = frame.current?.contentDocument?.querySelector('svg')?.getScreenCTM();
    const measured = m && m.a > 0 && m.d > 0 ? drawingAxes(m, aids) : inactiveAxes;
    overlay.current?.project({ axes: measured, page });
    setAxes(needsAxes ? measured : inactiveAxes);
  }, [doc, page, loaded, aids, showAids, needsAxes]);
  const canvasSelection = useCanvasSelection({
    axes,
    doc, frame, viewport, nodes, roots, picked, setPicked, stateFor, onPatch, enabled: tool === 'select' && !cropping, disabled, page,
    editPath(index) {
      if (layers[index]?.localName !== 'path') return;
      setSelected(index);
      setTool('nodes');
    },
  });

  useLayoutEffect(() => {
    const target = node && nodes.current[selected];
    const root = frame.current?.contentDocument?.querySelector('svg');
    setMatrix((tool === 'pen' || cropping ? root : target)?.getScreenCTM?.() ?? undefined);
    if (!target) {
      setSelection(undefined);
      setGradients(previous => previous.fill || previous.stroke ? { fill: null, stroke: null } : previous);
      return;
    }
    const computed = target.ownerDocument.defaultView!.getComputedStyle(target);
    setPaint({ fill: computed.fill, stroke: computed.stroke, opacity: computed.opacity, strokeWidth: computed.strokeWidth });
    const paints = {
      fill: readGradient(target.ownerDocument, computed.fill, target.ownerSVGElement),
      stroke: readGradient(target.ownerDocument, computed.stroke, target.ownerSVGElement),
    };
    setGradients(paints);
    const active = paints[field] ? field : field === 'fill' ? 'stroke' : 'fill';
    const gradient = paints[active];
    setSelection(tool === 'gradient' && gradient
      ? { target, field: active, gradient, matrix: gradientMatrix(target, gradient) } : undefined);
  }, [selected, doc, patch, loaded, page, tool, field, node, cropping]);

  function editGradient(key: PaintField) {
    setField(key);
    setTool('gradient');
  }

  function point(event: PointerEvent) {
    const rect = frame.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function drawingPoint(event: PointerEvent) {
    const p = point(event);
    return event.altKey ? p : snapPoint(axes, p);
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    // Context buttons are rendered through a portal owned by the path overlay.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (disabled || cropping || event.button !== 0 || gesture.current || tool === 'pen') return;
    const targetDoc = frame.current?.contentDocument;
    if (!targetDoc) return;
    const origin = point(event);
    if (tool === 'select' || tool === 'nodes' || tool === 'gradient') {
      // Browser hit testing follows the painted paths, clipping and SVG paint order.
      const hits = new Set<number>();
      if (!(event.target as Element).closest('[data-selection-grip]')) {
        for (let hit of targetDoc.elementsFromPoint(origin.x, origin.y)) {
          while (hit.parentElement && !layerIndices.current.has(hit)) hit = hit.parentElement;
          const index = layerIndices.current.get(hit);
          if (index === undefined || hits.has(index)) continue;
          const state = stateFor(index);
          if (!state?.locked && !state?.hidden && !state?.lockedChild) hits.add(index);
        }
      }
      if (tool === 'select') canvasSelection.begin(event, [...hits]);
      else {
        const index = hits.values().next().value ?? -1;
        setSelected(tool === 'nodes' && layers[index]?.localName !== 'path' ? -1 : index);
      }
      return;
    }
    const matrix = targetDoc.querySelector('svg')?.getScreenCTM()?.inverse();
    if (!matrix || !Number.isFinite(matrix.a)) return;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { id: event.pointerId, start: event.altKey ? origin : snapPoint(axes, origin), matrix, action: tool };
  }

  function move(event: PointerEvent) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId || disabled) return;
    setDrawing(boxFrom(active.start, drawingPoint(event)));
  }

  function finish(event: PointerEvent, cancelled = false) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    gesture.current = null;
    setDrawing(null);
    if (cancelled || disabled) return;
    onChange(addShape(doc, active.action, coordinates(active.start, active.matrix), coordinates(drawingPoint(event), active.matrix), t('svgEditor.text')));
    setSelected(layers.length);
    setTool('select');
  }

  const editableRoots = useMemo(() => roots.map(index => layers[index]!), [layers, roots]);
  const canEdit = useMemo(() => editableRoots.length > 0 && editableRoots.every(movable), [editableRoots, patch]);
  const canGroup = useMemo(() => canEdit && canGroupLayers(editableRoots), [canEdit, editableRoots]);
  const canUngroup = useMemo(() => canEdit && editableRoots.every(layer =>
    layer.localName === 'g' && layer.childElementCount > 0), [canEdit, editableRoots]);
  const sharedEffects = useMemo(() => editableRoots.some(effectParent), [editableRoots]);
  const visibleSelection = useMemo(() => roots.every(index => !stateFor(index)?.hidden), [roots, stateFor]);
  const showAI = askAI && !cropping && tool === 'select' && canEdit && visibleSelection;

  const arrange = useCallback((action: LayerAction, indices = picked.indices) => {
    if (disabled || (action.kind === 'group' && !canGroup) || (action.kind === 'ungroup' && !canUngroup)) return;
    if (action.kind === 'group') {
      const names = new Set(layers.filter(layer => layer.localName === 'g').map(layerName));
      let index = 1;
      while (names.has(t('svgEditor.groupName', { index }))) index++;
      action = { kind: 'group', name: t('svgEditor.groupName', { index }) };
    }
    const result = changeLayers(doc, indices, action, nodes.current);
    if (!result) {
      if (action.kind !== 'move') setLayerError(true);
      return;
    }
    setTool('select');
    setPicked({ indices: result.indices, anchor: result.indices.at(-1) ?? -1 });
    onChange(result.xml, undefined, { before: indices, after: result.indices });
    editor.current?.focus({ preventScroll: true });
  }, [canGroup, canUngroup, disabled, doc, layers, onChange, picked, t]);

  function remove() {
    if (multiple) { if (canEdit) arrange({ kind: 'delete' }); return; }
    if (!node || disabled) return;
    onChange(editSvg(doc, selected, null));
    setSelected(-1);
  }

  function property(key: 'stroke-width' | 'opacity' | 'text', value: string) {
    onPatch([{ index: selected, key, value }], selected + ':' + key);
  }

  // Canvas gestures update bounds and drawing previews on every pointer move.
  // The layer tree only depends on document, selection and tool changes.
  const panel = useMemo(() => (
    <SvgLayerPanel layers={layers} stateFor={stateFor} picked={picked} disabled={disabled || cropping} onAutoRows={setAutoRows}
      canGroup={canGroup} canUngroup={canUngroup} arrange={arrange}
      rename={(index, value) => onPatch([{ index, key: 'rename', value }])}
      select={next => {
        const index = next.indices.at(-1) ?? -1;
        if (next.indices.length > 1 || (tool !== 'gradient' && !(tool === 'nodes' && layers[index]?.localName === 'path'))) setTool('select');
        setPicked(next);
      }}
      toggle={(index, action) => {
        if (tool === 'pen') setTool('select');
        onPatch([action === 'lock' ? { index, key: 'lock' } : { index, key: 'visibility', rendered: nodes.current[index] }]);
      }}/>
  ), [layers, stateFor, picked, disabled, tool, onPatch, canGroup, canUngroup, arrange, cropping]);

  // Leave 40px for the heading and 8px below the list. A manual height takes precedence.
  const sizing = { '--auto-layer-height': 48 + autoRows * layerPitch + 'px' } as CSSProperties;
  const canvasStyle = {
    '--sheet-w': area.width * scale + 'px', '--sheet-h': area.height * scale + 'px',
    '--page-x': page.left + 'px', '--page-y': page.top + 'px',
    '--page-w': page.width + 'px', '--page-h': page.height + 'px',
  } as CSSProperties;
  // Keep the paint picker anchor in place when opening a gradient from the fill row.
  const transformFields = (tool === 'select' || tool === 'gradient') && canvasSelection.editable && canvasSelection.geometry &&
    <TransformFields geometry={canvasSelection.geometry} multiple={multiple} change={canvasSelection.setGeometry}
      locked={canvasSelection.lockedRatio} toggle={() => canvasSelection.setLockedRatio(!canvasSelection.lockedRatio)}/>;
  return <div ref={editor} data-svg-editor="" tabIndex={-1} className={styles.editor} style={sizing} onKeyDown={event => {
    if (disabled || event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node) ||
        (event.target as Element).closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="separator"]')) return;
    if (cropping) {
      if (event.key === 'Escape' || (event.key === 'Enter' && !(event.target as Element).closest('button'))) {
        event.preventDefault();
        event.stopPropagation();
        crop.finish(event.key === 'Enter');
      }
      return;
    }
    const direction = directions[event.key];
    if (direction && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const step = event.shiftKey ? 10 : 1;
      if (canvasSelection.nudge(direction.x * step, direction.y * step)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.key === 'Escape' && canvasSelection.cancel()) { event.preventDefault(); event.stopPropagation(); return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      arrange({ kind: event.shiftKey ? 'ungroup' : 'group' });
      return;
    }
    if (event.key === 'Escape') { if (tool === 'select') setSelected(-1); setTool('select'); }
    if (tool === 'select' && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); remove(); }
  }}>
    <div className={styles.workspace} ref={workspace}>
      <div className={styles.tools} role="group" aria-label={t('svgEditor.canvasTools')}>
        {cropping ? <div className={styles.cropTools}>
          <strong><Crop size={16}/><span>{t('svgEditor.crop')}</span></strong>
          <Button variant="ghost" onClick={() => crop.finish(false)}><span>{t('common.cancel')}</span></Button>
          <Button variant="ghost" onClick={() => crop.finish(true)}><Check size={14}/><span>{t('svgEditor.finish')}</span></Button>
        </div> : (Object.keys(tools) as Tool[]).map(key => {
          const Icon = tools[key];
          const label = t(`svgEditor.${key}`);
          return <Button key={key} size="icon" variant="ghost" title={label} aria-label={label}
            aria-pressed={tool === key} disabled={disabled} onClick={() => {
              if (tool === key) return;
              setTool(key);
              if (key !== 'select' && key !== 'gradient' && !(key === 'nodes' && path)) setSelected(-1);
            }}><Icon size={16}/></Button>;
        })}
        <div ref={setToolbar} className={styles.contextTools}>
          {!cropping && tool === 'select' && <>
            <Button variant="ghost" size="icon" disabled={disabled || !loaded} aria-label={t('svgEditor.crop')}
              title={t('svgEditor.crop')} onClick={openCrop}><Crop size={16}/></Button>
            <Button variant="ghost" size="icon" aria-label={t('svgEditor.smartGuides')} title={t('svgEditor.guideHint')}
              aria-pressed={canvasSelection.snapping} onClick={() => canvasSelection.setSnapping(!canvasSelection.snapping)}>
              <Magnet size={16}/>
            </Button>
          </>}
          <DrawingAidsMenu aids={aids} change={onAids} host={workspace}/>
          {tool === 'gradient' && <>
            {(['fill', 'stroke'] as const).map(key => gradients[key] && <Button key={key} variant="ghost"
              aria-label={t(key === 'fill' ? 'svgEditor.gradientFill' : 'svgEditor.gradientStroke')}
              aria-pressed={selection?.field === key} disabled={disabled}
              onClick={() => editGradient(key)}>{t(`svgEditor.${key}`)}</Button>)}
            <Button variant="ghost" onClick={() => setTool('select')}><Check size={14}/><span>{t('svgEditor.finish')}</span></Button>
          </>}
        </div>
      </div>
      <div ref={viewport} tabIndex={-1} data-svg-viewport="" className={styles.viewport} {...canvasSelection.events}>
        {showAids && loaded && <DrawingAidsOverlay ref={overlay} aids={aids} change={onAids} viewport={viewport} frame={frame} preview={preview}
          interactive={tool === 'select' && !cropping}/>}
        <div className={styles.artworkSpace} data-artwork-space="" style={canvasStyle}>
          <div ref={paper} className={styles.paper} style={{ cursor: tool === 'select' ? 'default' : 'crosshair' }}
            tabIndex={0} onPointerDown={start} onPointerMove={move} onPointerUp={event => finish(event)}
            onLostPointerCapture={event => finish(event, true)} onPointerCancel={event => finish(event, true)}>
            {(area.width > drawingPage.width + .01 || area.height > drawingPage.height + .01) &&
              <div className={styles.originalSheet} data-original-sheet="" style={{ left: sheet.left * scale, top: sheet.top * scale,
                width: sheet.width * scale, height: sheet.height * scale }}/>}
            <iframe ref={frame} tabIndex={-1} title={t('svgEditor.canvas')} sandbox="allow-same-origin"
              data-cropping={cropping}
              srcDoc={frameSource} onLoad={() => setLoaded(true)} />
            {aids.grid && <CanvasGrid axes={axes} page={page} spacing={aids.spacing}/>}
            <OverlayZoom.Provider value={overlayZoom}>
              <div ref={overlayZoom.plane} className={styles.artworkPlane}>
                {crop.box && matrix && <CropOverlay box={crop.box} matrix={matrix} ratio={crop.ratio} change={crop.setBox}/>}
                {!cropping && (node || multiple) && tool === 'select' && canvasSelection.bounds && canvasSelection.rects && <SelectionFrame
                  bounds={canvasSelection.bounds} rects={canvasSelection.rects}
                  preview={canvasSelection.preview} editable={canvasSelection.editable}/>}
                {!!canvasSelection.guides.length && <SmartGuides guides={canvasSelection.guides}/>}
                {canvasSelection.marquee && <div data-marquee="" className={styles.outline} style={canvasSelection.marquee}/>}
                {drawing && <div className={styles.outline} style={drawing} />}
                {node && tool === 'gradient' && !disabled && selection?.matrix && <GradientOverlay
                  key={selected + selection.field} target={selection.target} matrix={selection.matrix}
                  gradient={selection.gradient} field={selection.field} finish={() => setTool('select')}
                  changeStops={(stops, group) => onChange(writeGradient(doc, selected, selection.field, selection.gradient,
                    { ...selection.gradient, stops }), group && [selected, selection.field, group].join(':'))}
                  commit={patch => onChange(writeGradient(doc, selected, selection.field, selection.gradient, selection.gradient, patch))}/>}
                {matrix && pathMode && (tool === 'pen' || path) && <PathOverlay
                  key={tool === 'pen' ? tool : selected} pen={tool === 'pen'} axes={axes} matrix={matrix} toolbar={toolbar} properties={properties}
                  d={path?.getAttribute('d') ?? ''} target={nodes.current[selected]} disabled={disabled} finish={() => setTool('select')}
                  commit={(d, group) => {
                    if (path) onPatch([{ index: selected, key: 'd', value: d }], group);
                    else {
                      onChange(addPath(doc, d));
                      setSelected(layers.length);
                    }
                  }}/>}
              </div>
            </OverlayZoom.Provider>
          </div>
        </div>
      </div>
      <div className={styles.tip} role="note">
        <Lightbulb size={15} aria-hidden="true"/>
        {cropping ? <span>{t(crop.ratio ? 'svgEditor.cropLockedHint' : 'svgEditor.cropHint')}</span> : <span title={tool === 'select' ? t('svgEditor.marqueeHint') : selection && t(selection.gradient.kind === 'radial' ? 'svgEditor.radialHint' : 'svgEditor.gradientHint')}>
          {tool === 'gradient' ? t(!selection ? 'svgEditor.gradientEmpty' : !selection.matrix
          ? 'svgEditor.gradientUnavailable' : 'svgEditor.stopHint')
          : pathMode ? t(tool === 'pen' ? 'svgEditor.penHint' : 'svgEditor.nodeHint') : t(tool === 'select' && multiple ? 'svgEditor.multiHint' :
            tool === 'select' && node ? 'svgEditor.singleHint' : 'svgEditor.canvasHint')}</span>}
        {!cropping && !pathMode && tool !== 'gradient' && <Button variant="ghost" className={styles.dimensions}
          title={t('svgEditor.canvasProperties')} aria-label={t('svgEditor.canvasProperties')}
          onClick={() => { setSelected(-1); setTool('select'); }}>
          {Number(size.width.toFixed(2))} × {Number(size.height.toFixed(2))}
        </Button>}
      </div>
      {outputOpen && <OutputPreview doc={doc} patch={patch} box={crop.box} transform={canvasSelection.preview}
        roots={roots} nodes={nodes} close={() => onOutputOpen(false)}/>}
      <div className={styles.footer} role="group" aria-label={t('svgEditor.canvasZoom')} title={t('svgEditor.zoomHint')}>
        <Button size="icon" variant="ghost" aria-label={t('svgEditor.zoomOut')} disabled={zoom <= 0.25}
          onClick={() => zoomTo(Math.max(0.25, zoom/1.25))}><Minus size={14}/></Button>
        <span ref={percentage} title={t('svgEditor.zoomHint')}>{Math.round(scale*100) + '%'}</span>
        <Button size="icon" variant="ghost" aria-label={t('svgEditor.zoomIn')} disabled={zoom >= 8}
          onClick={() => zoomTo(Math.min(8, zoom*1.25))}><Plus size={14}/></Button>
        <Button size="icon" variant="ghost" title={t('svgEditor.fit')} aria-label={t('svgEditor.fit')}
          onClick={() => zoomTo(1)}><Maximize size={14}/></Button>
        <div className={styles.outputDivider}/>
        <Button size="icon" variant="ghost" aria-label={t('svgEditor.outputPreview')} title={t('svgEditor.outputPreview')}
          aria-pressed={!!outputOpen} onClick={() => onOutputOpen(!outputOpen)}><PictureInPicture2 size={15}/></Button>
      </div>
    </div>
    <aside className={styles.sidebar}>
      <div className={styles.section} role="region" aria-label={t('svgEditor.properties')}>
        <div className={styles.propertiesHeader}>
          <strong>{t('svgEditor.properties')}</strong>
          {showAI && <Button variant="ghost" disabled={disabled} title={t('svgEditor.askHint')} onClick={() => {
            const targets = selectionTargets(editableRoots);
            if (!targets) { setOversize(true); return; }
            void askAI(targets, roots.length);
          }}><Sparkles size={14}/><span>{t(dirty ? 'svgEditor.saveAskAI' : 'svgEditor.askAI')}</span></Button>}
        </div>
        {oversize && <p role="alert">{t('svgEditor.selectionTooLarge')}</p>}
        {!cropping && sharedEffects && <p>{t('svgEditor.sharedEffects')}</p>}
        {layerError && <p role="alert">{t('svgEditor.layerBlocked')}</p>}
        {crop.box ? <>
          <ViewBoxHeading ratio={crop.ratio} toggleRatio={crop.toggleRatio}/>
          <ViewBoxFields box={crop.box} ratio={crop.ratio} change={crop.setBox}/>
          <FitControls crop={crop} selected={!!roots.length}/>
          <div className={styles.fitActions}>
            <MatchCanvasButton root={doc.documentElement} box={crop.box} change={box => { crop.reframe(box); zoomTo(1); }}/>
            <Button variant="ghost" onClick={crop.reset}><RotateCw size={14}/>{t('svgEditor.resetCrop')}</Button>
          </div>
        </> : tool === 'select' && !picked.indices.length ? <CanvasFields doc={doc} disabled={disabled}
          change={onChange} openCrop={openCrop} ratio={crop.ratio} toggleRatio={crop.toggleRatio}
          onMappingChange={() => { if (outputOpen === undefined) onOutputOpen(true); }}/>
        : multiple ? <SelectionControls count={picked.indices.length} roots={roots.length} enabled={canvasSelection.editable}
          canDelete={canEdit && !disabled} apply={canvasSelection.apply} remove={remove} transformFields={transformFields}/>
        : !node ? <p>{t(blocked ?? (tool === 'pen' ? 'svgEditor.penHint' : tool === 'nodes' ? 'svgEditor.nodeHint' : 'svgEditor.empty'))}</p> : <>
          <div className={styles.row}><code>{node.localName}</code>
            <Button size="icon" variant="ghost" disabled={!canvasSelection.editable} title={t('svgEditor.rotate')} aria-label={t('svgEditor.rotate')}
              onClick={() => canvasSelection.apply('rotate')}><RotateCw size={15}/></Button>
            <Button size="icon" variant="ghost" disabled={disabled} title={t('manualEdit.deleteElement')} aria-label={t('manualEdit.deleteElement')}
              onClick={remove}><Trash2 size={15}/></Button>
          </div>
          <div ref={setProperties} className={styles.pathProperties}/>
          {transformFields}
          {!node.childElementCount && ['text', 'tspan'].includes(node.localName) && <label className={styles.field}><span>{t('svgEditor.text')}</span>
            <Input value={node.textContent || ''} disabled={disabled}
              onChange={event => property('text', event.target.value)} />
          </label>}
          <strong>{t('svgEditor.appearance')}</strong>
          {(['fill', 'stroke'] as const).map(key => <SvgPaintRow key={selected + key} field={key}
            doc={doc} gradient={gradients[key]} showHandles={() => { if (!pathMode) editGradient(key); }} index={selected} paint={paint[key]}
            disabled={disabled} onChange={onChange} onPatch={onPatch}/>)}
          <fieldset className={styles.fields} disabled={disabled}>
            <div className={styles.field}>
              <span>{t('svgEditor.strokeWidth')}</span>
              <NumberBox label={t('svgEditor.strokeWidth')} value={parseFloat(paint.strokeWidth) || 0} suffix="" max={100000}
                change={value => property('stroke-width', String(value))}/>
            </div>
            <div className={styles.field}>
              <span>{t('manualEdit.opacity')}</span>
              <NumberBox label={t('manualEdit.opacity')} value={Math.round(Number(paint.opacity) * 100)} suffix="%"
                change={value => property('opacity', String(value / 100))}/>
            </div>
          </fieldset>
        </>}
      </div>
      <div className={styles.layerDock}>
        <LayerDivider editor={editor}/>
        {panel}
      </div>
    </aside>
  </div>;
}
