import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { useT } from '../../i18n';
import { CanvasStops } from './CanvasStops';
import { overlayPosition } from './overlay-zoom';
import { insertStop } from '../../edit-mode/gradient-stops';
import type { Stop } from '../../edit-mode/fill';
import type { Point } from './svg-document';
import { gradientPatch, previewPaint, type GradientHandle, type SvgGradient } from './svg-gradient';
import styles from './SvgEditor.module.css';

type Props = {
  gradient: SvgGradient;
  field: 'fill' | 'stroke';
  target: SVGGraphicsElement;
  matrix: DOMMatrix;
  commit: (patch: Record<string, string>) => void;
  changeStops: (stops: Stop[], group?: string) => void;
  finish: () => void;
};

type Drag = {
  id: number;
  handle: GradientHandle;
  offset: Point;
  origin: Point;
  down: Point;
  onLine: boolean;
  preview: SVGElement;
  restore: () => void;
};


export function GradientOverlay({ gradient, field, target, matrix, commit, changeStops, finish }: Props) {
  const t = useT();
  const drag = useRef<Drag>();
  const [draft, setDraft] = useState<{ handle: GradientHandle; point: Point }>();
  const { coords, stops } = gradient;
  const radial = gradient.kind === 'radial';
  const [angle, setAngle] = useState(Math.PI / 4);
  const inverse = matrix.inverse();
  const project = (p: Point) => new DOMPoint(p.x, p.y).matrixTransform(matrix);
  const transform = 'matrix(' + [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].join(' ') + ')';
  const start = draft && !['end', 'radius'].includes(draft.handle) ? draft.point : coords.start;
  const radiusEnd = { x: start.x + Math.cos(angle) * coords.radius, y: start.y + Math.sin(angle) * coords.radius };
  const end = draft?.handle === 'end' || draft?.handle === 'radius' ? draft.point : radial ? radiusEnd
    : draft?.handle === 'move' ? { x: start.x + coords.end.x - coords.start.x, y: start.y + coords.end.y - coords.start.y }
      : coords.end;
  const a = project(start), b = project(end);
  const radius = Math.hypot(end.x - start.x, end.y - start.y);
  const line = { x1: a.x, y1: a.y, x2: b.x, y2: b.y };

  useLayoutEffect(() => {
    setDraft(undefined);
    return () => {
      drag.current?.restore();
      drag.current = undefined;
    };
  }, [target, gradient, field, matrix]);

  function local(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return new DOMPoint(event.clientX - rect.left, event.clientY - rect.top).matrixTransform(inverse);
  }

  function down(event: PointerEvent<SVGSVGElement>) {
    event.stopPropagation();
    const el = event.target as SVGElement;
    const handle = el.dataset.gradient as GradientHandle;
    if (!handle || event.button !== 0 || drag.current) return;
    const p = local(event);
    const origin = handle === 'end' || handle === 'radius' ? end : start;
    const offset = el.hasAttribute('data-ring') ? { x: 0, y: 0 } : { x: origin.x - p.x, y: origin.y - p.y };
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, handle, origin, offset, down: { x: event.clientX, y: event.clientY },
      onLine: el.hasAttribute('data-ramp'), ...previewPaint(target, field, gradient) };
  }

  function cancel() {
    drag.current?.restore();
    drag.current = undefined;
    setDraft(undefined);
  }

  function move(event: PointerEvent<SVGSVGElement>, release = false) {
    const action = drag.current;
    if (!action || action.id !== event.pointerId) return;
    const { handle, offset, origin } = action;
    const p = local(event);
    const point = { x: p.x + offset.x, y: p.y + offset.y };
    const patch = gradientPatch(coords, handle, point);
    if (!release) {
      for (const [key, value] of Object.entries(patch)) action.preview.setAttribute(key, value);
      setDraft({ handle, point });
      return;
    }
    cancel();
    if (action.onLine && Math.hypot(event.clientX - action.down.x, event.clientY - action.down.y) < 3) {
      const rect = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - rect.left - a.x, y = event.clientY - rect.top - a.y;
      const dx = b.x - a.x, dy = b.y - a.y;
      const length = dx * dx + dy * dy;
      if (length > 0) changeStops(insertStop(stops, 100 * (x * dx + y * dy) / length).stops);
      return;
    }
    if (handle === 'radius') setAngle(Math.atan2(point.y - start.y, point.x - start.x));
    if (Math.hypot(point.x - origin.x, point.y - origin.y) > 1e-9) commit(patch);
  }

  function knob(handle: GradientHandle, point: Point, label: string, color: string) {
    return <g style={{ translate: overlayPosition(point) }}>
      <circle r={8} fill="white" stroke="#2467da" strokeWidth={1.5}/>
      <circle r={5.5} fill={color} stroke="#0002"/>
      <circle data-gradient={handle} aria-label={label} r={11} fill="transparent" pointerEvents="all" cursor="move">
        <title>{label}</title>
      </circle>
    </g>;
  }

  return <><svg className={styles.pathOverlay} width="100%" height="100%" tabIndex={0} style={{ pointerEvents: 'none' }}
    onPointerDown={down} onPointerMove={event => move(event)} onPointerUp={event => move(event, true)}
    onLostPointerCapture={cancel} onPointerCancel={cancel} onDoubleClick={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.key !== 'Escape' && event.key !== 'Enter') return;
      event.stopPropagation();
      if (drag.current) cancel();
      else finish();
    }}>
    {radial && <g className={styles.overlayGeometry} transform={transform} fill="none">
      <circle cx={start.x} cy={start.y} r={radius} vectorEffect="non-scaling-stroke" stroke="white" strokeWidth={2}/>
      <circle cx={start.x} cy={start.y} r={radius} vectorEffect="non-scaling-stroke" stroke="#2467da" strokeDasharray="4 3"/>
      <circle cx={start.x} cy={start.y} r={radius} vectorEffect="non-scaling-stroke" stroke="transparent"
        strokeWidth={12} pointerEvents="stroke" cursor="crosshair" data-ring="" data-gradient="radius"/>
    </g>}
    <g className={styles.overlayGeometry}>
      <line {...line} stroke="white" strokeWidth={3} vectorEffect="non-scaling-stroke"/>
      <line {...line} stroke="#2467da" strokeWidth={1.5} vectorEffect="non-scaling-stroke"/>
      <line {...line} data-ramp="" stroke="transparent" strokeWidth={14} vectorEffect="non-scaling-stroke"
        data-gradient={radial ? 'center' : 'move'} pointerEvents="stroke" cursor="copy">
        <title>{t('manualEdit.addStop')} · {t('svgEditor.gradientMove')}</title>
      </line>
    </g>
    {knob(radial ? 'center' : 'start', a, t(radial ? 'svgEditor.gradientCenter' : 'svgEditor.gradientStart'), stops[0]!.color)}
    {knob(radial ? 'radius' : 'end', b, t(radial ? 'svgEditor.gradientRadius' : 'svgEditor.gradientEnd'), stops.at(-1)!.color)}
  </svg>
    {!draft && <CanvasStops a={a} b={b} target={target} gradient={gradient} field={field} change={changeStops}/>}
  </>;
}
