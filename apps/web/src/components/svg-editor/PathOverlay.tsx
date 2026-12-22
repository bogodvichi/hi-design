import { useContext, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@open-design/components';
import { Check, CircleDashed, Minus, Plus, RotateCw, Slash, Spline } from 'lucide-react';
import { useT } from '../../i18n';
import { NumberBox } from '../ManualEditColorPicker';
import { ArcHandles } from './ArcHandles';
import { arcAxes, dragArc, type ArcHandle } from './arc-geometry';
import { editArc, movePoint, pathText, penPoint, readPath, removePoint, splitSegment, toggleArc, toggleCurve, type Arc, type Handle, type Segment } from './path-data';
import type { Point } from './svg-document';
import { snapPoint, type Axes } from './drawing-aids';
import { OverlayZoom, overlayPosition } from './overlay-zoom';
import styles from './SvgEditor.module.css';

type Drag = { id: number; start: Point; pointer: Point; index: number; handle: Handle; arcHandle?: ArcHandle };
type Props = {
  axes: Axes;
  pen: boolean;
  d: string;
  target?: SVGGraphicsElement;
  matrix: DOMMatrix;
  toolbar: HTMLDivElement | null;
  properties: HTMLDivElement | null;
  commit: (d: string, group?: string) => void;
  finish: () => void;
  disabled: boolean;
};
const blue = '#3378f6';
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function PathOverlay({ axes, pen, d, target, matrix, toolbar, properties, commit, finish, disabled }: Props) {
  const t = useT();
  const svg = useRef<SVGSVGElement>(null);
  const zoom = useContext(OverlayZoom);
  const drag = useRef<Drag | null>(null);
  const [active, setActive] = useState(0);
  const [first, setFirst] = useState<Segment[]>([]);
  const [out, setOut] = useState<{ d: string; point?: Point }>();
  const [hover, setHover] = useState<Point>();
  const [draft, setDraft] = useState<Segment[]>();
  const path = useMemo(() => d ? readPath(d) : first, [d, first]);
  const current = draft ?? path;
  const anchor = path[active];
  const segment = anchor?.kind === 'M' ? active + 1 : active;
  const kind = path[segment]?.kind;
  const arc = current[segment]?.arc;
  const editable = kind === 'L' || kind === 'C';
  const outgoing = out?.d === d ? out.point : undefined;
  const inverse = matrix.inverse();
  const project = (p: Point) => new DOMPoint(p.x, p.y).matrixTransform(matrix);
  const transform = 'matrix(' + [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f].join(' ') + ')';

  useLayoutEffect(() => { svg.current?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => {
    if (pen || !draft || !target) return;
    target.setAttribute('d', pathText(draft));
    return () => target.setAttribute('d', d);
  }, [draft, target, pen, d]);
  useLayoutEffect(() => {
    drag.current = null;
    setDraft(undefined);
    setHover(undefined);
  }, [d, disabled]);

  function local(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = zoom.getSnapshot();
    const raw = { x: (event.clientX - rect.left) / ratio, y: (event.clientY - rect.top) / ratio };
    const p = event.altKey || (!pen && drag.current?.handle !== 'end') ? raw : snapPoint(axes, raw);
    const { x, y } = new DOMPoint(p.x, p.y).matrixTransform(inverse);
    return { x, y };
  }

  function start(event: PointerEvent<SVGSVGElement>) {
    if (disabled || event.button !== 0 || drag.current || !Number.isFinite(inverse.a)) return;
    const element = event.target as SVGElement;
    const index = Number(element.dataset.index);
    const handle = element.dataset.handle as Handle;
    const arcHandle = element.dataset.arcHandle as ArcHandle | undefined;
    if (!pen && element.hasAttribute('data-arc')) {
      event.stopPropagation();
      setActive(index);
      event.currentTarget.focus({ preventScroll: true });
      return;
    }
    if (!pen && !handle && !arcHandle) return;
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    const start = local(event);
    if (pen && path.length > 1 && distance(project(path[0]!.end), project(start)) < 8) {
      const closed = outgoing || path[1]?.c1 ? penPoint(path, path[0]!.end, path[1]?.c1, outgoing) : path;
      commit(pathText(closed) + ' Z');
      finish();
      return;
    }
    if (pen && path.length && distance(project(path.at(-1)!.end), project(start)) < 2) return;
    if (!pen && !arcHandle) setActive(handle === 'c1' ? index - 1 : index);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, start, pointer: { x: event.clientX, y: event.clientY }, index, handle, arcHandle };
    setHover(undefined);
    if (pen) setDraft(penPoint(path, start, undefined, outgoing));
  }

  function update(event: PointerEvent<SVGSVGElement>, end = false) {
    const action = drag.current;
    if (disabled || !Number.isFinite(inverse.a)) return;
    const p = local(event);
    if (!action) {
      if (pen && !end && path.length) setHover(p);
      return;
    }
    if (action.id !== event.pointerId) return;
    const moved = Math.hypot(event.clientX - action.pointer.x, event.clientY - action.pointer.y) >= 2 &&
      distance(project(action.start), project(p)) >= 2;
    const handle = moved ? p : undefined;
    let next = path;
    if (pen) next = penPoint(path, action.start, handle, outgoing);
    else if (moved && action.arcHandle) {
      const axes = arcAxes(path[segment - 1]!.end, path[segment]!.end, path[segment]!.arc!);
      next = editArc(path, segment, dragArc(axes, action.arcHandle, action.start, p));
    } else if (moved) next = movePoint(path, action.index, action.handle, p);
    if (!end) {
      setHover(handle);
      setDraft(next);
      return;
    }
    cancel();
    if (next === path) return;
    const text = pathText(next);
    if (pen) {
      setOut({ d: next.length === 1 ? '' : text, point: handle });
      if (next.length === 1) { setFirst(next); return; }
      setFirst([]);
    }
    commit(text);
  }

  function cancel() {
    drag.current = null;
    setDraft(undefined);
    setHover(undefined);
  }

  function change(next: Segment[], index: number) {
    if (disabled || next === path) return;
    setActive(index);
    commit(pathText(next));
    svg.current?.focus({ preventScroll: true });
  }

  const remove = () => change(removePoint(path, active), Math.max(0, active - 1));
  function setArc(patch: Partial<Arc>, group?: string) {
    const next = editArc(path, segment, patch);
    if (!disabled && next !== path) commit(pathText(next), group && 'arc:' + segment + ':' + group);
  }
  const actions = [
    { label: t('svgEditor.insertPoint'), icon: Plus, enabled: editable, run: () => change(splitSegment(path, segment), segment) },
    { label: t(kind === 'C' ? 'svgEditor.toLine' : 'svgEditor.toCurve'), icon: kind === 'C' ? Slash : Spline,
      enabled: editable, run: () => change(toggleCurve(path, segment), segment) },
    { label: t(arc ? 'svgEditor.toLine' : 'svgEditor.toArc'), icon: arc ? Slash : CircleDashed,
      enabled: editable || !!arc, run: () => change(toggleArc(path, segment), segment) },
    { label: t('svgEditor.deletePoint'), icon: Minus, enabled: removePoint(path, active) !== path, run: remove },
  ];
  const preview = pen && !draft && hover ? penPoint(path, hover, undefined, outgoing) : current;
  function control(a: Point, b: Point, i: number, handle: Handle) {
    const from = project(a), to = project(b);
    return <g>
      <line className={styles.overlayGeometry} x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={blue} vectorEffect="non-scaling-stroke"/>
      <circle r={4} fill="white" stroke={blue} strokeWidth={1.5} data-index={i} data-handle={handle}
        style={{ translate: overlayPosition(to), cursor: 'move', pointerEvents: pen ? 'none' : 'all' }}/>
    </g>;
  }
  const penHandle = draft ? hover : outgoing;
  return <>
    {!pen && properties && arc && createPortal(<div className={styles.arc} key={segment}>
      <strong title={t('svgEditor.arcHint')}>{t('svgEditor.arc')}</strong>
      <fieldset className={styles.fields} disabled={disabled}>
        {(['rx', 'ry', 'rotation'] as const).map(key => {
          const label = t(key === 'rotation' ? 'svgEditor.axisRotation' : `svgEditor.${key}`);
          return <div className={styles.field} key={key}>
            <span>{label}</span>
            <NumberBox label={label} value={arc[key]} min={key === 'rotation' ? -360 : 0}
              max={key === 'rotation' ? 360 : 1e9} suffix={key === 'rotation' ? '°' : ''}
              change={n => setArc({ [key]: n }, key)}/>
          </div>;
        })}
      </fieldset>
      <div className={styles.arcFlags}>
        <Button variant="ghost" disabled={disabled} aria-pressed={arc.large} onClick={() => setArc({ large: !arc.large })}>
          <CircleDashed size={14}/><span>{t('svgEditor.largeArc')}</span>
        </Button>
        <Button variant="ghost" disabled={disabled} aria-pressed={arc.sweep} onClick={() => setArc({ sweep: !arc.sweep })}>
          <RotateCw size={14}/><span>{t('svgEditor.sweep')}</span>
        </Button>
      </div>
    </div>, properties)}
    {toolbar && createPortal(<>
      {!pen && !path.length && <span>{t('svgEditor.invalidPath')}</span>}
      {!pen && actions.map(({ label, icon: Icon, enabled, run }) => <Button key={label} size="icon" variant="ghost"
        title={label} aria-label={label} disabled={disabled || !enabled} onClick={run}><Icon size={16}/></Button>)}
      <Button variant="ghost" disabled={disabled} onClick={finish}><Check size={14}/><span>{t('svgEditor.finish')}</span></Button>
    </>, toolbar)}
    <svg ref={svg} className={styles.pathOverlay} width="100%" height="100%" tabIndex={0}
      style={{ pointerEvents: pen ? 'auto' : 'none' }}
      onPointerDown={start} onPointerMove={event => update(event)} onPointerUp={event => update(event, true)}
      onPointerCancel={cancel} onLostPointerCapture={cancel} onPointerLeave={() => { if (!drag.current) setHover(undefined); }}
      onDoubleClick={event => { if (pen) { event.stopPropagation(); finish(); } }}
      onKeyDown={event => {
        if (disabled || event.metaKey || event.ctrlKey) return;
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.stopPropagation();
          if (drag.current) cancel();
          else finish();
        } else if (!pen && anchor) {
          if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            event.stopPropagation();
            remove();
          } else if (event.key.startsWith('Arrow')) {
            event.preventDefault();
            const step = event.shiftKey ? 10 : 1;
            const x = anchor.end.x + step * (Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft'));
            const y = anchor.end.y + step * (Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp'));
            commit(pathText(movePoint(path, active, 'end', { x, y })), 'node:' + active);
          }
        }
      }}>
      <path className={styles.overlayGeometry} d={pathText(preview)} transform={transform} stroke={blue} strokeWidth={1.5} fill="none"
        vectorEffect="non-scaling-stroke" pointerEvents="none" />
      {!pen && current.map((s, i) => s.arc && <path key={i} className={styles.overlayGeometry} data-arc="" data-index={i}
        d={pathText([{ kind: 'M', end: current[i - 1]!.end }, s])} transform={transform} stroke={blue}
        strokeOpacity={segment === i ? 0.18 : 0} strokeWidth={10} fill="none" vectorEffect="non-scaling-stroke"
        style={{ cursor: 'pointer', pointerEvents: 'stroke' }}/>)}
      {current.map((s, i) => s.c1 && s.c2 && <g key={i}>
        {control(current[i - 1]!.end, s.c1, i, 'c1')}
        {control(s.end, s.c2, i, 'c2')}
      </g>)}
      {pen && penHandle && current.length > 0 && control(current.at(-1)!.end, penHandle, current.length, 'c1')}
      {!pen && arc && <ArcHandles from={current[segment - 1]!.end} to={current[segment]!.end} arc={arc} project={project}/>}
      {current.map((s, i) => {
        if (s.kind === 'Z') return null;
        const point = project(s.end);
        const selected = pen ? i === current.length - 1 : i === active;
        return <rect key={i} x={-4.5} y={-4.5} width={9} height={9} rx={1.5}
          fill={selected ? blue : 'white'} stroke={blue} strokeWidth={1.5} data-index={i} data-handle="end"
          aria-label={t('svgEditor.anchor', { index: i + 1 })}
          style={{ translate: overlayPosition(point), cursor: pen ? 'crosshair' : 'move', pointerEvents: 'all' }}>
          <title>{pen && !i ? t('svgEditor.closePath') : t('svgEditor.anchor', { index: i + 1 })}</title>
        </rect>;
      })}
    </svg>
  </>;
}
