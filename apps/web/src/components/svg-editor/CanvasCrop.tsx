import { useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { Button } from '@open-design/components';
import { Matrix } from '@svgdotjs/svg.js';
import { Frame, Scan } from 'lucide-react';
import { useT } from '../../i18n';
import { NumberBox } from '../ManualEditColorPicker';
import { artworkBounds, cropDrag, measuredViewBox, paddedBounds, viewBounds, viewBoxPatch } from './canvas-layout';
import { mapBounds, type Bounds, type Grip } from './selection-geometry';
import { overlayLength } from './overlay-zoom';
import { updateCanvas } from './svg-document';
import type { LayerTransition } from './layer-actions';
import type { Guide } from './smart-guides';
import styles from './SvgEditor.module.css';

// Reframe on discrete fit actions, never on every pointer move. Otherwise the
// coordinate transform under the cursor would change during a drag.
type Draft = { box: Bounds; extent: Bounds; fitted?: Bounds };
export function useCanvasCrop({ doc, frame, nodes, roots, canvasRatio, onChange }: {
  canvasRatio: number;
  doc: Document; frame: RefObject<HTMLIFrameElement>; nodes: RefObject<SVGGraphicsElement[]>; roots: number[];
  onChange: (xml: string, group?: string, transition?: LayerTransition) => void;
}) {
  const [draft, setDraft] = useState<Draft>();
  const [padding, setPadding] = useState(0);
  const [locked, setLocked] = useState(true);
  const [empty, setEmpty] = useState(false);
  const root = doc.documentElement;
  const ratio = locked ? canvasRatio : undefined;

  useLayoutEffect(() => { setDraft(undefined); setEmpty(false); }, [doc]);
  useLayoutEffect(() => { setEmpty(false); }, [roots]);

  function reset() {
    setEmpty(false);
    setPadding(0);
    const box = viewBounds(root);
    setDraft({ box, extent: box });
  }

  function toggleRatio() {
    setLocked(!locked);
    if (!draft) return;
    if (draft.fitted) {
      reframe(measuredViewBox(paddedBounds(draft.fitted, padding, locked ? undefined : canvasRatio)), draft.fitted);
    } else if (!locked) {
      reframe(paddedBounds(draft.box, 0, canvasRatio));
    }
  }

  function finish(apply: boolean) {
    if (apply && draft) {
      const initial = viewBounds(root);
      const { box } = draft;
      if (Object.values(box).every(Number.isFinite) && box.width > 0 && box.height > 0 &&
          (Object.keys(initial) as (keyof Bounds)[]).some(key => initial[key] !== box[key])) {
        onChange(updateCanvas(doc, viewBoxPatch(box)), undefined, { before: roots, after: roots });
      }
    }
    setDraft(undefined);
    setEmpty(false);
  }

  function fit(selection: boolean) {
    const svg = frame.current?.contentDocument?.querySelector('svg');
    const fitted = svg && nodes.current && artworkBounds(svg, nodes.current, selection ? roots : undefined);
    if (!fitted) { setEmpty(true); return; }
    const box = paddedBounds(fitted, padding, ratio);
    if (box.width <= 0 || box.height <= 0) { setEmpty(true); return; }
    reframe(measuredViewBox(box), fitted);
  }

  function reframe(box: Bounds, fitted?: Bounds) {
    setEmpty(false);
    setDraft({ box, extent: box, fitted });
  }

  function setBox(box: Bounds) {
    setEmpty(false);
    setDraft({ box, extent: draft?.extent ?? box });
  }

  function changePadding(value: number) {
    setPadding(value);
    if (draft?.fitted) reframe(measuredViewBox(paddedBounds(draft.fitted, value, ratio)), draft.fitted);
  }

  return { box: draft?.box, extent: draft?.extent, reset, finish, fit, setBox, reframe, padding, changePadding, ratio, toggleRatio, empty };
}

export function FitControls({ crop, selected }: {
  crop: ReturnType<typeof useCanvasCrop>; selected: boolean;
}) {
  const t = useT();
  return <div className={styles.fitGroup} role="group" aria-label={t('svgEditor.fitGroup')}>
    <div className={styles.field}>
      <span>{t('svgEditor.padding')}</span>
      <NumberBox label={t('svgEditor.padding')} value={crop.padding} max={1e9} suffix="" change={crop.changePadding}/>
    </div>
    <div className={styles.fitActions}>
      <Button variant="ghost" onClick={() => crop.fit(false)}><Scan size={14}/>{t('svgEditor.fitContent')}</Button>
      <Button variant="ghost" disabled={!selected} onClick={() => crop.fit(true)}>
        <Frame size={14}/>{t('svgEditor.fitSelection')}
      </Button>
    </div>
    {crop.empty && <p role="alert">{t('svgEditor.fitEmpty')}</p>}
  </div>;
}

const grips: Grip[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export function CropOverlay({ box, matrix, ratio, change }: {
  box: Bounds; matrix: DOMMatrix; ratio?: number; change: (next: Bounds) => void;
}) {
  const drag = useRef<{ id: number; x: number; y: number; box: Bounds; grip: Grip | 'move' }>();
  const target = useRef<HTMLDivElement>(null);
  const screen = mapBounds(box, new Matrix(matrix));
  function stop(cancel: boolean) {
    const active = drag.current;
    if (!active) return;
    drag.current = undefined;
    if (cancel) change(active.box);
    if (target.current?.hasPointerCapture(active.id)) target.current.releasePointerCapture(active.id);
  }
  function move(event: PointerEvent) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    const inverse = matrix.inverse();
    const dx = event.clientX - active.x, dy = event.clientY - active.y;
    const shiftRatio = event.shiftKey && active.grip.length === 2 ? active.box.width / active.box.height : undefined;
    const resized = cropDrag(active.box, active.grip, inverse.a * dx + inverse.c * dy, inverse.b * dx + inverse.d * dy, ratio ?? shiftRatio);
    change(measuredViewBox(resized));
  }
  return <div ref={target} className={styles.cropBox} data-crop-box=""
    style={{ left: overlayLength(screen.left), top: overlayLength(screen.top),
      width: overlayLength(screen.width), height: overlayLength(screen.height) }}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.stopPropagation();
      event.preventDefault();
      event.currentTarget.closest<HTMLElement>('[data-svg-editor]')?.focus({ preventScroll: true });
      const grip = (event.target as HTMLElement).dataset.cropGrip as Grip | undefined;
      drag.current = { id: event.pointerId, grip: grip ?? 'move', box, x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={move}
    onPointerUp={event => {
      if (event.pointerId !== drag.current?.id) return;
      move(event);
      stop(false);
    }}
    onPointerCancel={() => stop(true)} onLostPointerCapture={() => stop(true)}>
    {grips.map(grip => <i key={grip} data-crop-grip={grip} style={{
      left: grip.includes('w') ? '0%' : grip.includes('e') ? '100%' : '50%',
      top: grip.includes('n') ? '0%' : grip.includes('s') ? '100%' : '50%',
      cursor: grip + '-resize',
    }}/>)}
  </div>;
}

export function SmartGuides({ guides }: { guides: Guide[] }) {
  return <svg className={styles.smartGuides} width="100%" height="100%" aria-hidden="true">
    {guides.map(({ axis, value, from, to }) => {
      const x = axis === 'x';
      return <line key={axis} data-smart-guide={axis} x1={x ? value : from - 6} y1={x ? from - 6 : value}
        x2={x ? value : to + 6} y2={x ? to + 6 : value}/>;
    })}
  </svg>;
}
