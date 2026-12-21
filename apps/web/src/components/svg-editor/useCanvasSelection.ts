import { useCallback, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { Matrix } from '@svgdotjs/svg.js';
import { pickLayer, type LayerPick } from './layer-actions';
import type { PatchLayers } from './svg-patches';
import type { LayerState } from './svg-layers';
import type { Point } from './svg-document';
import { collectGuides, snapDrag, type Guide } from './smart-guides';
import { intersectsCanvas, pageBounds } from './canvas-layout';
import type { Axes } from './drawing-aids';
import {
  angleOf, boundsOf, boxFrom, enclosed, geometryDelta, gestureMatrix, layoutOffsets, localTransform,
  mapBounds, toScreen, type Bounds, type GeometryKey, type Layout, type TransformMode,
} from './selection-geometry';

type Target = { index: number; node: SVGGraphicsElement; parent: Matrix; initial: string };
type Press = { start: Point; hits: number[]; additive: boolean };
type Drag = Press & { id: number; capture: HTMLDivElement } & (
  | { mode: 'marquee' }
  | { mode: TransformMode; targets: Target[]; bounds: Bounds; index?: ReturnType<typeof collectGuides> }
);
interface Options {
  doc: Document;
  frame: RefObject<HTMLIFrameElement>;
  viewport: RefObject<HTMLDivElement>;
  nodes: RefObject<SVGGraphicsElement[]>;
  roots: number[];
  picked: LayerPick;
  setPicked: (next: LayerPick) => void;
  editPath: (index: number) => void;
  stateFor: (index: number) => LayerState | undefined;
  onPatch: PatchLayers;
  enabled: boolean;
  disabled: boolean;
  page: Bounds;
  axes: Axes;
}

function readTarget(index: number, node: SVGGraphicsElement, state?: LayerState): Target | undefined {
  if (state?.hidden || state?.locked || state?.lockedChild || node.localName === 'tspan' || node.style.transform) return;
  const matrix = (node.parentElement as SVGGraphicsElement | null)?.getScreenCTM?.();
  if (!matrix || !(matrix.a * matrix.d - matrix.b * matrix.c)) return;
  return { index, node, parent: new Matrix(matrix), initial: node.getAttribute('transform') ?? '' };
}

function restore(targets: Target[]) {
  for (const { node, initial } of targets) {
    if (initial) node.setAttribute('transform', initial);
    else node.removeAttribute('transform');
  }
}

function changes(targets: Target[], delta: (i: number) => Matrix) {
  return targets.map(({ index, parent, initial }, i) => ({ index, value: localTransform(delta(i), parent, initial) }));
}

export function useCanvasSelection({ doc, frame, viewport, nodes, roots, picked, setPicked, editPath, stateFor,
  onPatch, enabled, disabled, page, axes }: Options) {
  const drag = useRef<Drag>();
  const [snapping, setSnapping] = useState(true);
  const [guides, setGuides] = useState<Guide[]>([]);
  const [lockedRatio, setLockedRatio] = useState(false);
  const click = useRef<Press>();
  const lastClick = useRef<{ point: Point; selection: LayerPick; doubleClickTarget: number }>();
  const [preview, setPreview] = useState<Matrix>();
  const [marquee, setMarquee] = useState<Bounds>();
  const rotationOrigin = useRef<{ key: string; angle: number }>();
  const [items, setItems] = useState<{
    rects: Bounds[]; targets: Target[]; root: Matrix; reference: Matrix; initialAngle: number;
  }>();
  const bounds = useMemo(() => items?.rects.length ? boundsOf(items.rects) : undefined, [items]);
  const editable = !disabled && !!items && items.targets.length === roots.length && roots.length > 0;

  useLayoutEffect(() => {
    const svg = frame.current?.contentDocument?.querySelector('svg');
    const ctm = roots.length ? svg?.getScreenCTM() : undefined;
    if (!roots.length || !ctm || !(ctm.a * ctm.d - ctm.b * ctm.c)) {
      rotationOrigin.current = undefined;
      setItems(undefined);
      return;
    }
    const rects: Bounds[] = [], targets: Target[] = [];
    for (const index of roots) {
      const node = nodes.current?.[index], state = stateFor(index);
      if (!node || state?.hidden) continue;
      rects.push(node.getBoundingClientRect());
      const target = readTarget(index, node, state);
      if (target) targets.push(target);
    }
    const root = new Matrix(ctm);
    const reference = new Matrix(targets[0]?.node.getScreenCTM() ?? ctm);
    // A multi-selection has no SVG transform of its own. Its starting orientation
    // is zero and every member keeps its original relative rotation.
    const key = roots.join(',');
    if (rotationOrigin.current?.key !== key) {
      rotationOrigin.current = { key, angle: roots.length > 1 ? angleOf(root.inverse().multiply(reference)) : 0 };
    }
    setItems({ rects, targets, root, reference, initialAngle: rotationOrigin.current.angle });
  }, [roots, stateFor, page, nodes, frame]);

  const geometry = useMemo(() => {
    if (!bounds || !items) return;
    const inverse = items.root.inverse();
    const mapping = preview ? inverse.multiply(preview) : inverse;
    const angle = angleOf(mapping.multiply(items.reference)) - items.initialAngle;
    return { ...mapBounds(bounds, mapping), rotation: (angle + 540) % 360 - 180 };
  }, [bounds, items, preview]);

  const cancel = useCallback((pointerId?: number) => {
    const active = drag.current;
    if (!active || (pointerId !== undefined && active.id !== pointerId)) return false;
    drag.current = undefined;
    if (active.mode !== 'marquee') restore(active.targets);
    setGuides([]);
    setMarquee(undefined);
    setPreview(undefined);
    if (active.capture.hasPointerCapture(active.id)) active.capture.releasePointerCapture(active.id);
    return true;
  }, []);

  // A lock or visibility patch can change hit testing without replacing the document.
  useLayoutEffect(() => {
    const reset = () => {
      click.current = undefined;
      lastClick.current = undefined;
      cancel();
    };
    window.addEventListener('blur', reset);
    return () => { window.removeEventListener('blur', reset); reset(); };
  }, [doc, stateFor, enabled, disabled, page, cancel]);

  function point(event: PointerEvent) {
    const paper = frame.current!.getBoundingClientRect();
    return { x: event.clientX - paper.left, y: event.clientY - paper.top };
  }

  function previousClick(start: Point) {
    const previous = lastClick.current;
    return previous?.selection === picked && Math.hypot(start.x - previous.point.x, start.y - previous.point.y) <= 4
      ? previous : undefined;
  }

  function begin(event: PointerEvent<HTMLDivElement>, hits: number[]) {
    if (!enabled || disabled || event.button !== 0 || !frame.current || !viewport.current || drag.current) return;
    click.current = undefined;
    const start = point(event);
    const mode = (event.target as Element).closest<SVGElement>('[data-selection-grip]')?.dataset.selectionGrip as TransformMode | undefined;
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const hit = hits[0] ?? -1;
    const target = nodes.current?.[hit];
    const base = { id: event.pointerId, capture: event.currentTarget, hits, start, additive };
    const inside = bounds && enclosed(bounds, { left: start.x, top: start.y, width: 0, height: 0 });
    viewport.current.focus({ preventScroll: true });
    if (!mode && !event.altKey && !editable && previousClick(start)) {
      click.current = base;
      return;
    }
    // Keep an already selected lower shape draggable through the shapes above it.
    // For a single shape, transparent parts of its bounding box remain click-through.
    const selected = picked.indices.length > 1 ? inside : items?.targets.some(({ node }) =>
      hits.some(index => node.contains(nodes.current?.[index] ?? null)));
    if (mode || (selected && editable && !additive && !event.altKey)) {
      if (!editable || !bounds || !items) return;
      drag.current = { ...base, mode: mode ?? 'move', bounds, targets: items.targets };
    } else {
      // A full-page background must still allow drawing a marquee.
      const area = target?.getBoundingClientRect();
      const page = pageBounds(frame.current);
      const background = area && area.left <= page.left + 1 && area.top <= page.top + 1 &&
        area.right >= page.left + page.width - 1 && area.bottom >= page.top + page.height - 1;
      if (target && area && !background && !event.altKey) {
        const item = readTarget(hit, target, stateFor(hit));
        if (!item || additive) {
          click.current = base;
          return;
        }
        setPicked({ indices: [hit], anchor: hit });
        lastClick.current = undefined;
        drag.current = { ...base, mode: 'move', bounds: area, targets: [item] };
      } else {
        drag.current = { ...base, mode: 'marquee' };
      }
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function selectOnClick(event: MouseEvent) {
    const press = click.current;
    if (!press) return;
    click.current = undefined;
    const { hits, start, additive } = press;
    const previous = !additive && previousClick(start);
    // The first click of a double-click may already have cycled to the next
    // layer. Open the path that was selected when the double-click began.
    if (previous && event.detail > 1) {
      if (event.detail === 2 && hits.includes(previous.doubleClickTarget)) editPath(previous.doubleClickTarget);
      return;
    }
    const current = previous ? hits.indexOf(picked.anchor) : -1;
    const hit = hits[current + 1] ?? hits[0];
    if (hit === undefined) {
      if (!additive) setPicked({ indices: [], anchor: -1 });
      lastClick.current = undefined;
      return;
    }
    const next = !additive && picked.indices.length === 1 && picked.anchor === hit
      ? picked : pickLayer(picked, hit, [], { ctrlKey: additive });
    if (next !== picked) setPicked(next);
    lastClick.current = additive ? undefined : {
      point: start, selection: next, doubleClickTarget: current >= 0 ? picked.anchor : hit,
    };
  }

  function selectWithin(area: Bounds, additive: boolean) {
    const indices = new Set(additive ? picked.indices : []);
    const canvas = frame.current!.getBoundingClientRect();
    // Measure only on release. Do not scan the SVG on every pointermove.
    nodes.current?.forEach((node, index) => {
      if (node.localName === 'g' || node.localName === 'tspan') return;
      const rect = node.getBoundingClientRect();
      if ((!rect.width && !rect.height) || !intersectsCanvas(rect, canvas) || !enclosed(area, rect)) return;
      const state = stateFor(index);
      if (!state?.locked && !state?.hidden && !state?.lockedChild) indices.add(index);
    });
    const result = [...indices];
    setPicked({ indices: result, anchor: result.at(-1) ?? -1 });
  }

  function commit(targets: Target[], delta: (i: number) => Matrix, group?: string) {
    const updates = changes(targets, delta).filter((change, i) => change.value !== targets[i]!.initial);
    if (!updates.length) { restore(targets); return; }
    onPatch(updates.map(update => ({ ...update, key: 'transform' })), group, { before: picked.indices, after: picked.indices });
  }

  function setGeometry(key: GeometryKey, value: number) {
    if (!editable || !items || !geometry || drag.current) return;
    const amount = key === 'rotation' ? value - geometry.rotation : value;
    const delta = toScreen(geometryDelta(geometry, key, amount, lockedRatio), items.root);
    commit(items.targets, () => delta);
  }

  function nudge(x: number, y: number) {
    if (!editable || !items || drag.current || !enabled) return false;
    const delta = toScreen(new Matrix().translate(x, y), items.root);
    commit(items.targets, () => delta, 'nudge:' + roots.join(','));
    return true;
  }

  function update(event: PointerEvent, done = false) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const end = point(event);
    const moved = Math.hypot(end.x - active.start.x, end.y - active.start.y) >= 3;
    if (done || !moved) setGuides([]);
    if (done) {
      drag.current = undefined;
      setMarquee(undefined);
      setPreview(undefined);
    }
    if (!moved) {
      if (active.mode !== 'marquee') restore(active.targets);
      setPreview(undefined);
      setMarquee(undefined);
      if (done && (active.mode === 'marquee' || active.mode === 'move')) click.current = active;
      return;
    }
    lastClick.current = undefined;
    if (active.mode === 'marquee') {
      const area = boxFrom(active.start, end);
      if (done) selectWithin(area, active.additive);
      else setMarquee(area);
      return;
    }
    if (active.mode !== 'rotate' && !event.altKey && (snapping || axes.x.step || axes.x.guides.length || axes.y.guides.length)) {
      if (snapping && !axes.x.step) active.index ??= collectGuides(frame.current!, nodes.current!, active.targets.map(item => item.node));
      const snapped = snapDrag(active.index, active.bounds, active.mode,
        { x: end.x - active.start.x, y: end.y - active.start.y }, lockedRatio, axes);
      end.x = active.start.x + snapped.delta.x;
      end.y = active.start.y + snapped.delta.y;
      if (!done) setGuides(snapped.guides);
    } else if (guides.length) setGuides([]);
    const delta = gestureMatrix(active.mode, active.bounds, active.start, end, event.shiftKey, lockedRatio);
    if (done) commit(active.targets, () => delta);
    else {
      changes(active.targets, () => delta).forEach(({ value }, i) => active.targets[i]!.node.setAttribute('transform', value));
      setPreview(delta);
    }
  }

  function apply(action: Layout | 'rotate') {
    if (!editable || !bounds || !items) return;
    if (action === 'rotate') {
      if (geometry) setGeometry('rotation', geometry.rotation + 15);
    } else {
      const offsets = layoutOffsets(items.rects, action);
      commit(items.targets, i => new Matrix().translate(offsets[i]!.x, offsets[i]!.y));
    }
  }

  return { bounds, rects: items?.rects, geometry, setGeometry, lockedRatio, setLockedRatio, nudge, snapping, setSnapping, guides,
    editable, preview, marquee, begin, apply, cancel, events: {
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget || (event.target as Element).hasAttribute('data-artwork-space')) begin(event, []);
    },
    onClick: selectOnClick,
    onPointerMove: (event: PointerEvent) => update(event),
    onPointerUp: (event: PointerEvent) => update(event, true),
    onLostPointerCapture: (event: PointerEvent) => cancel(event.pointerId),
    onPointerCancel: (event: PointerEvent) => cancel(event.pointerId),
  } };
}
