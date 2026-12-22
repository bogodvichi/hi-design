import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Button, Input } from '@open-design/components';
import { Blend, Check, Circle, Crop, Lightbulb, Magnet, Maximize, Minus, MousePointer2, PenTool, PictureInPicture2, Plus, RotateCw, Scaling, Slash, Sparkles, Spline, Square, Trash2, Type } from 'lucide-react';
import { useT } from '../../i18n';
import { NumberBox } from '../ManualEditColorPicker';
import { addPath, addShape, displaySvg, drawingUnit, editSvg, shapeOutline, svgLayers, svgSize, type DrawTool, type Point } from './svg-document';
import { GradientOverlay } from './GradientOverlay';
import { gradientMatrix, readGradient, writeGradient, type SvgGradient } from './svg-gradient';
import { LayerDivider } from './LayerDivider';
import { layerPitch } from './useLayerWindow';
import { SvgLayerPanel } from './SvgLayerPanel';
import { canGroupLayers, changeLayers, effectParent, movable, selectionRoots, type LayerAction, type LayerPick, type LayerTransition } from './layer-actions';
import { selectionTargets } from './svg-selection-prompt';
import { layerName, layerStateReader } from './svg-layers';
import { SelectionControls, SelectionFrame, TransformReadout } from './SelectionControls';
import { CanvasFields, MatchCanvasButton, TransformFields, ViewBoxFields, ViewBoxHeading } from './SvgGeometryFields';
import { CropOverlay, FitControls, SmartGuides, useCanvasCrop } from './CanvasCrop';
import { drawingSheet, importedCanvas, usesFullCanvas, viewBounds, workspaceBounds } from './canvas-layout';
import { OutputPreview } from './OutputPreview';
import { defaultAids, drawingAxes, readoutPosition, shapeEndpoint, snapPoint, type DrawingAids } from './drawing-aids';
import { DrawingAidsMenu } from './DrawingAidsMenu';
import { CanvasGrid, DrawingAidsOverlay, type AidDisplay } from './DrawingAidsOverlay';
import type { Bounds } from './selection-geometry';
import { useCanvasSelection } from './useCanvasSelection';
import { useCanvasPan } from './useCanvasPan';
import { useCanvasZoom } from './useCanvasZoom';
import { OverlayZoom } from './overlay-zoom';
import { PathOverlay } from './PathOverlay';
import { PathActions } from './PathActions';
import { isCompoundPath } from './path-operations';
import { booleanKind, operandSession } from './boolean-edit';
import { MaskActions, type MaskCommands } from './MaskActions';
import { bindMaskStyles, maskProtection, type SelectedMask } from './mask-references';
import { maskInfo, maskOwner, showSession, type ObjectSession } from './svg-masks';
import { SvgPaintRow } from './SvgPaintRow';
import { applyPatch, editIndex, type LayerPatch, type PatchLayers } from './svg-patches';
import styles from './SvgEditor.module.css';

const tools = { select: MousePointer2, scale: Scaling, nodes: Spline, pen: PenTool, rect: Square, ellipse: Circle, line: Slash, text: Type, gradient: Blend };
const directions: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 }, ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 },
};
type PaintField = 'fill' | 'stroke';
type GradientSelection = { target: SVGGraphicsElement; gradient: SvgGradient; matrix: DOMMatrix | null; field: PaintField };
type Tool = keyof typeof tools;
type Cursor = Pick<PointerEvent, 'clientX' | 'clientY'>;
type Modifiers = Pick<PointerEvent, 'shiftKey' | 'altKey'>;
type Gesture = {
  id: number; start: Point; matrix: DOMMatrix; transform: string; action: DrawTool; unit: number; cursor?: Cursor;
};
type Drawing = { outline: ReturnType<typeof shapeOutline>; transform: string; style: CSSProperties };
const inactiveAxes = drawingAxes({ a: 1, d: 1, e: 0, f: 0 }, { ...defaultAids, gridSnap: false });
const frameSource = `<!doctype html><meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
  <style>body,html{margin:0!important;width:100%!important;height:100%!important;overflow:hidden!important}</style><body></body>`;

function coordinates(point: Point, inverse: DOMMatrix) {
  return new DOMPoint(point.x, point.y).matrixTransform(inverse);
}

export default function SvgCanvas({ doc, patch, onPatch, dirty, askAI, sheet: original, onSheet, aids, onAids, onChange, disabled, restore, onCropping, outputOpen, onOutputOpen, enter, leave, session }: {
  session?: ObjectSession['mode']; enter: (edit: ObjectSession) => void; leave: (apply: boolean) => void;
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
  const selecting = tool === 'select' || tool === 'scale';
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
    setTool(current => current === 'scale' && !session ? current : 'select');
  }, [restore]);
  useLayoutEffect(() => { setLayerError(false); setOversize(false); }, [doc, picked]);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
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
  const maskCommands = useRef<MaskCommands>();
  const layerIndices = useRef(new Map<Element, number>());
  const gesture = useRef<Gesture | null>(null);
  const state = stateFor(selected);
  const blocked = state?.hidden ? 'svgEditor.layerHidden' : state?.locked ? 'svgEditor.layerLocked'
    : state?.lockedChild ? 'svgEditor.lockedChild' : undefined;
  const node = multiple || blocked ? undefined : layers[selected];
  const pathMode = tool === 'pen' || tool === 'nodes';
  const live = booleanKind(node);
  const mask = useMemo<SelectedMask | undefined>(() => {
    const layer = roots.length === 1 ? layers[roots[0]!] : undefined;
    const info = maskInfo(layer);
    return layer && info ? { ...info, protection: maskProtection(layer, info) } : undefined;
  }, [layers, roots, stateFor]);
  const selectedName = node && (layerName(node) || t('svgEditor.unnamedLayer', { index: selected + 1 }));
  const typeTag = session === 'outline' ? [t('svgEditor.maskOutlineTag'), t('svgEditor.maskOutline')]
    : mask ? [t('svgEditor.maskGroupTag'), t('svgEditor.maskGroup')]
    : live ? [t('svgEditor.booleanGroupTag'), t('svgEditor.liveBoolean')]
    : isCompoundPath(node) ? [t('svgEditor.compoundPathTag'), t('svgEditor.compoundPath')] : undefined;
  const clipEditing = session === 'outline' && maskInfo(doc.querySelector('[data-hidesign-subject]') ?? undefined)?.kind === 'clip';
  const path = node?.localName === 'path' && !live ? node : undefined;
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
    const unbind = bindMaskStyles(doc, layers, root, nodes.current);
    if (session) showSession(root);
    layerIndices.current = new Map(nodes.current.map((node, index) => [node, index]));
    setStateFor(() => layerStateReader(nodes.current));
    gesture.current = null;
    setDrawing(null);
    return unbind;
  }, [doc, layers, loaded, size.viewBox, session]);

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
    doc, frame, viewport, nodes, layerIndices, roots, picked, setPicked, stateFor, onPatch, enabled: selecting && !cropping,
    scaling: tool === 'scale', disabled, page,
    editPath(index) {
      if (!session && booleanKind(layers[index])) {
        try { enter(operandSession(doc, index, nodes)); } catch { setLayerError(true); }
        return;
      }
      if (!session && maskInfo(layers[index])) { maskCommands.current?.edit(index, true); return; }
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

  function point(event: Cursor) {
    const rect = frame.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function drawingPoints(active: Gesture, cursor: Cursor, modifiers: Modifiers) {
    const end = shapeEndpoint(active.action, active.start, point(cursor), modifiers.shiftKey, modifiers.altKey ? undefined : axes);
    const from = coordinates(active.start, active.matrix);
    const to = coordinates(end, active.matrix);
    if (modifiers.shiftKey && (active.action === 'rect' || active.action === 'ellipse') &&
        from.x === to.x && from.y === to.y) {
      // Shift-click uses the same default width as an ordinary click.
      to.x += active.unit * 20;
      to.y += active.unit * 20;
    }
    return { from, to };
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    // Context buttons are rendered through a portal owned by the path overlay.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (disabled || cropping || event.button !== 0 || gesture.current || tool === 'pen') return;
    const targetDoc = frame.current?.contentDocument;
    if (!targetDoc) return;
    const origin = point(event);
    if (selecting || tool === 'nodes' || tool === 'gradient') {
      // Browser hit testing follows the painted paths, clipping and SVG paint order.
      const hits = new Set<number>();
      if (!(event.target as Element).closest('[data-selection-grip]')) {
        for (let hit of targetDoc.elementsFromPoint(origin.x, origin.y)) {
          while (hit.parentElement && !layerIndices.current.has(hit)) hit = hit.parentElement;
          const index = layerIndices.current.get(selecting && !session ? maskOwner(hit) : hit) ?? layerIndices.current.get(hit);
          if (index === undefined || hits.has(index)) continue;
          const state = stateFor(index);
          if (!state?.locked && !state?.hidden && !state?.lockedChild) hits.add(index);
        }
      }
      if (selecting) canvasSelection.begin(event, [...hits]);
      else {
        const index = hits.values().next().value ?? -1;
        setSelected(tool === 'nodes' && layers[index]?.localName !== 'path' ? -1 : index);
      }
      return;
    }
    const screen = targetDoc.querySelector('svg')?.getScreenCTM();
    const matrix = screen?.inverse();
    if (!screen || !matrix || !Number.isFinite(matrix.a)) return;
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const { a, b, c, d, e, f } = screen;
    gesture.current = { id: event.pointerId, start: event.altKey ? origin : snapPoint(axes, origin), matrix, action: tool,
      unit: drawingUnit(size.viewBox), transform: 'matrix(' + [a, b, c, d, e, f].join(' ') + ')' };
  }

  function move(event: PointerEvent) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId || disabled) return;
    active.cursor = { clientX: event.clientX, clientY: event.clientY };
    previewDrawing(active, event);
  }

  function previewDrawing(active: Gesture, modifiers: Modifiers) {
    if (!active.cursor || active.action === 'text') return;
    const { from, to } = drawingPoints(active, active.cursor, modifiers);
    if (from.x === to.x && from.y === to.y) {
      setDrawing(null);
      return;
    }
    const outline = shapeOutline(active.action, from, to, active.unit);
    const style = readoutPosition(active.cursor, viewport.current!.getBoundingClientRect(), to.y < from.y);
    setDrawing({ outline, transform: active.transform, style });
  }

  function refreshModifiers(event: Modifiers & { key: string; repeat: boolean }) {
    if (gesture.current && !event.repeat && (event.key === 'Shift' || event.key === 'Alt')) {
      previewDrawing(gesture.current, event);
    }
  }

  const cancelDrawing = useCallback(() => {
    const active = gesture.current;
    if (!active) return false;
    gesture.current = null;
    setDrawing(null);
    if (paper.current?.hasPointerCapture(active.id)) paper.current.releasePointerCapture(active.id);
    return true;
  }, [paper]);
  // The Edit tab and Undo/Redo buttons can still own focus. Limit single-key
  // shortcuts to this viewer so typing elsewhere never changes the active tool.
  useLayoutEffect(() => {
    const viewer = editor.current?.closest<HTMLElement>('.svg-viewer');
    if (!viewer || disabled || cropping) return;
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
          event.repeat || (event.target as Element).closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="separator"]')) return;
      const key = event.key.toLowerCase();
      if (key !== 'v' && key !== 'k') return;
      event.preventDefault();
      event.stopPropagation();
      setTool(key === 'k' ? 'scale' : 'select');
      editor.current?.focus({ preventScroll: true });
    }
    viewer.addEventListener('keydown', shortcut);
    return () => viewer.removeEventListener('keydown', shortcut);
  }, [disabled, cropping]);
  useLayoutEffect(() => {
    window.addEventListener('blur', cancelDrawing);
    return () => { window.removeEventListener('blur', cancelDrawing); cancelDrawing(); };
  }, [cancelDrawing, disabled, tool, page]);

  function finish(event: PointerEvent, cancelled = false) {
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    gesture.current = null;
    setDrawing(null);
    if (cancelled || disabled) return;
    const { from, to } = drawingPoints(active, event, event);
    onChange(addShape(doc, active.action, from, to, t('svgEditor.text')));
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
  const showAI = askAI && !session && !cropping && tool === 'select' && canEdit && visibleSelection;

  const arrange = useCallback((action: LayerAction, indices = picked.indices) => {
    if (disabled || session || (action.kind === 'group' && !canGroup) || (action.kind === 'ungroup' && !canUngroup)) return;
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
  }, [canGroup, canUngroup, disabled, doc, layers, onChange, picked, t, session]);

  function commit(result: { xml: string; indices: number[] }) {
    setPicked({ indices: result.indices, anchor: result.indices.at(-1) ?? -1 });
    onChange(result.xml, undefined, { before: picked.indices, after: result.indices });
    editor.current?.focus({ preventScroll: true });
  }
  const actions = { doc, roots, layers: editableRoots, nodes, patch, commit,
    enabled: canEdit && visibleSelection && canvasSelection.editable && !canvasSelection.preview };
  const pathActions = tool === 'select' && !cropping && !session && !mask &&
    <PathActions {...actions} enter={enter} stroke={paint.stroke !== 'none' && parseFloat(paint.strokeWidth) > 0}/>;
  const maskActions = selecting && !cropping && !session && <MaskActions {...actions} info={mask} commands={maskCommands} enter={enter}/>;

  function remove() {
    if (session) return;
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
    <SvgLayerPanel layers={layers} stateFor={stateFor} picked={picked} disabled={disabled || cropping || !!session} onAutoRows={setAutoRows}
      editMask={index => { setSelected(index); setTool('select'); requestAnimationFrame(() => maskCommands.current?.edit(index)); }}
      canGroup={canGroup} canUngroup={canUngroup} arrange={arrange}
      rename={(index, value) => onPatch([{ index, key: 'rename', value }])}
      select={next => {
        const index = next.indices.at(-1) ?? -1;
        if (tool !== 'scale' && (next.indices.length > 1 || (tool !== 'gradient' && !(tool === 'nodes' && layers[index]?.localName === 'path')))) setTool('select');
        setPicked(next);
      }}
      toggle={(index, action) => {
        if (tool === 'pen') setTool('select');
        onPatch([action === 'lock' ? { index, key: 'lock' } : { index, key: 'visibility', rendered: nodes.current[index] }]);
      }}/>
  ), [layers, stateFor, picked, disabled, tool, onPatch, canGroup, canUngroup, arrange, cropping, session]);

  // Leave 40px for the heading and 8px below the list. A manual height takes precedence.
  const sizing = { '--auto-layer-height': 48 + autoRows * layerPitch + 'px' } as CSSProperties;
  const canvasStyle = {
    '--sheet-w': area.width * scale + 'px', '--sheet-h': area.height * scale + 'px',
    '--page-x': page.left + 'px', '--page-y': page.top + 'px',
    '--page-w': page.width + 'px', '--page-h': page.height + 'px',
  } as CSSProperties;
  const readout = drawing ? { value: drawing.outline.size, style: drawing.style } : canvasSelection.readout;
  // Keep the paint picker anchor in place when opening a gradient from the fill row.
  const transformFields = (selecting || tool === 'gradient') && canvasSelection.editable && canvasSelection.geometry &&
    <TransformFields geometry={canvasSelection.geometry} multiple={multiple} change={canvasSelection.setGeometry}
      scale={canvasSelection.scale} baseSize={canvasSelection.baseSize} applyScale={canvasSelection.applyScale}
      locked={canvasSelection.lockedRatio} toggle={() => canvasSelection.setLockedRatio(!canvasSelection.lockedRatio)}/>;
  return <div ref={editor} data-svg-editor="" tabIndex={-1} className={styles.editor} style={sizing} onKeyUp={refreshModifiers} onKeyDown={event => {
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
    refreshModifiers(event);
    const direction = directions[event.key];
    if (direction && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const step = event.shiftKey ? 10 : 1;
      if (canvasSelection.nudge(direction.x * step, direction.y * step)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (event.key === 'Escape' && (cancelDrawing() || canvasSelection.cancel())) { event.preventDefault(); event.stopPropagation(); return; }
    if (session && tool === 'select' && (event.key === 'Escape' || (event.key === 'Enter' && !(event.target as Element).closest('button')))) {
      event.preventDefault();
      event.stopPropagation();
      leave(event.key === 'Enter');
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      arrange({ kind: event.shiftKey ? 'ungroup' : 'group' });
      return;
    }
    if (event.key === 'Escape') { if (tool === 'select') setSelected(-1); setTool('select'); }
    if (selecting && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); remove(); }
  }}>
    <div className={styles.workspace} ref={workspace}>
      <div className={styles.tools} role="group" aria-label={t('svgEditor.canvasTools')}>
        {session && selecting && <div className={styles.cropTools}>
          <strong><span>{t(session === 'outline' ? 'svgEditor.maskEdit' : session === 'content' ? 'svgEditor.maskContent' : 'svgEditor.editOperands')}</span></strong>
          <Button variant="ghost" disabled={disabled} onClick={() => leave(false)}><span>{t('common.cancel')}</span></Button>
          <Button variant="ghost" disabled={disabled} onClick={() => leave(true)}><Check size={14}/><span>{t('svgEditor.finish')}</span></Button>
        </div>}
        {cropping ? <div className={styles.cropTools}>
          <strong><Crop size={16}/><span>{t('svgEditor.crop')}</span></strong>
          <Button variant="ghost" onClick={() => crop.finish(false)}><span>{t('common.cancel')}</span></Button>
          <Button variant="ghost" onClick={() => crop.finish(true)}><Check size={14}/><span>{t('svgEditor.finish')}</span></Button>
        </div> : (Object.keys(tools) as Tool[]).map(key => {
          if (session && (!['select', 'scale', 'nodes', 'gradient'].includes(key) || (clipEditing && key === 'gradient'))) return null;
          const Icon = tools[key];
          const label = t(`svgEditor.${key}`);
          const shortcut = key === 'select' ? 'V' : key === 'scale' ? 'K' : undefined;
          return <Button key={key} size="icon" variant="ghost" title={shortcut ? label + ' (' + shortcut + ')' : label}
            aria-label={label} aria-keyshortcuts={shortcut} data-tool={key}
            aria-pressed={tool === key} disabled={disabled || (!!live && key === 'nodes')} onClick={() => {
              if (tool === key) return;
              setTool(key);
              if (key !== 'select' && key !== 'scale' && key !== 'gradient' && !(key === 'nodes' && path)) setSelected(-1);
            }}><Icon size={16}/></Button>;
        })}
        <div ref={setToolbar} className={styles.contextTools}>
          {!cropping && !session && selecting && <>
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
      {readout && <TransformReadout {...readout}/>}
      <div ref={viewport} tabIndex={-1} data-svg-viewport="" data-transforming={readout ? '' : undefined}
        className={styles.viewport} {...canvasSelection.events}>
        {showAids && loaded && <DrawingAidsOverlay ref={overlay} aids={aids} change={onAids} viewport={viewport} frame={frame} preview={preview}
          interactive={tool === 'select' && !cropping}/>}
        <div className={styles.artworkSpace} data-artwork-space="" style={canvasStyle}>
          <div ref={paper} className={styles.paper} style={{ cursor: selecting ? 'default' : 'crosshair' }}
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
                {!cropping && (node || multiple) && selecting && canvasSelection.bounds && canvasSelection.rects && <SelectionFrame
                  bounds={canvasSelection.bounds} rects={canvasSelection.rects}
                  mapping={canvasSelection.frameMapping} editable={canvasSelection.editable}/>}
                {!!canvasSelection.guides.length && <SmartGuides guides={canvasSelection.guides}/>}
                {canvasSelection.marquee && <div data-marquee="" className={styles.outline} style={canvasSelection.marquee}/>}
                {drawing && <svg className={styles.selectionFrame} data-svg-drawing="" width="100%" height="100%" aria-hidden="true">
                  <g transform={drawing.transform}>
                    <drawing.outline.tool {...drawing.outline.attrs} vectorEffect="non-scaling-stroke"
                      fill={drawing.outline.tool === 'line' ? 'none' : '#3378f61a'}/>
                  </g>
                </svg>}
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
          : pathMode ? t(tool === 'pen' ? 'svgEditor.penHint' : 'svgEditor.nodeHint')
          : tool === 'rect' ? t('svgEditor.drawRectHint') : tool === 'ellipse' ? t('svgEditor.drawEllipseHint')
          : tool === 'line' ? t('svgEditor.drawLineHint')
          : tool === 'scale' ? t('svgEditor.scaleHint')
          : clipEditing ? t('svgEditor.clipEditHint') : session === 'content' ? t('svgEditor.contentHint')
          : session === 'operands' ? t('svgEditor.shapeHint') : mask && !mask.protection ? t('svgEditor.maskMoveHint')
          : t(tool === 'select' && multiple ? 'svgEditor.multiHint' :
            tool === 'select' && node ? 'svgEditor.singleHint' : 'svgEditor.canvasHint')}</span>}
      </div>
      {outputOpen && <OutputPreview doc={doc} patch={patch} box={crop.box} preview={canvasSelection.previewPatch}
        close={() => onOutputOpen(false)}/>}
      <div className={styles.footer} role="group" aria-label={t('svgEditor.canvasZoom')} title={t('svgEditor.zoomHint')}>
        <Button size="icon" variant="ghost" aria-label={t('svgEditor.zoomOut')} disabled={zoom <= 0.25}
          onClick={() => zoomTo(Math.max(0.25, zoom/1.25))}><Minus size={14}/></Button>
        <span ref={percentage} title={t('svgEditor.zoomHint')}>{Math.round(scale*100) + '%'}</span>
        <Button size="icon" variant="ghost" aria-label={t('svgEditor.zoomIn')} disabled={zoom >= 8}
          onClick={() => zoomTo(Math.min(8, zoom*1.25))}><Plus size={14}/></Button>
        <Button size="icon" variant="ghost" title={t('svgEditor.fit')} aria-label={t('svgEditor.fit')}
          onClick={() => zoomTo(1)}><Maximize size={14}/></Button>
        {!session && <><div className={styles.outputDivider}/>
          <Button size="icon" variant="ghost" aria-label={t('svgEditor.outputPreview')} title={t('svgEditor.outputPreview')}
            aria-pressed={!!outputOpen} onClick={() => onOutputOpen(!outputOpen)}><PictureInPicture2 size={15}/></Button></>}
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
        </> : !session && tool === 'select' && !picked.indices.length ? <CanvasFields doc={doc} disabled={disabled}
          change={onChange} openCrop={openCrop} ratio={crop.ratio} toggleRatio={crop.toggleRatio}
          onMappingChange={() => { if (outputOpen === undefined) onOutputOpen(true); }}/>
        : multiple ? <><SelectionControls count={picked.indices.length} roots={roots.length} enabled={canvasSelection.editable}
          canDelete={!session && canEdit && !disabled} apply={canvasSelection.apply} remove={remove} transformFields={<>{maskActions}{transformFields}</>}/>
          {pathActions}</>
        : !node ? <p>{t(blocked ?? (tool === 'pen' ? 'svgEditor.penHint' : tool === 'nodes' ? 'svgEditor.nodeHint' : 'svgEditor.empty'))}</p> : <>
          <div className={styles.layerSummary}>
            <code title={typeTag ? typeTag[1] + ' · <' + node.localName + '>' : node.localName}>{typeTag?.[0] ?? node.localName}</code>
            <span title={selectedName}>{selectedName}</span>
            <Button size="icon" variant="ghost" disabled={disabled || !!session} title={t('manualEdit.deleteElement')} aria-label={t('manualEdit.deleteElement')}
              onClick={remove}><Trash2 size={15}/></Button>
          </div>
          <div ref={setProperties} className={styles.pathProperties}/>
          {maskActions}
          {live && pathActions}
          {transformFields}
          {!live && pathActions}
          {!node.childElementCount && ['text', 'tspan'].includes(node.localName) && <label className={styles.field}><span>{t('svgEditor.text')}</span>
            <Input value={node.textContent || ''} disabled={disabled}
              onChange={event => property('text', event.target.value)} />
          </label>}
          {!clipEditing && <><strong>{t('svgEditor.appearance')}</strong>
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
          </fieldset></>}
        </>}
      </div>
      <div className={styles.layerDock}>
        <LayerDivider editor={editor}/>
        {panel}
      </div>
    </aside>
  </div>;
}
