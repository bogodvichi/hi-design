import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { Button } from '@open-design/components';
import { Trash2, X } from 'lucide-react';
import type { Stop } from '../../edit-mode/fill';
import { moveStop } from '../../edit-mode/gradient-stops';
import { useT } from '../../i18n';
import { ColorPicker, NumberBox } from '../ManualEditColorPicker';
import { ManualEditPopover } from '../ManualEditPopover';
import { namespace } from './parse-svg';
import type { Point } from './svg-document';
import { useOverlayZoom } from './overlay-zoom';
import { previewPaint, type SvgGradient } from './svg-gradient';
import styles from './SvgEditor.module.css';

type Drag = {
  pointer: number; index: number; x: number; y: number;
  preview?: { stop: SVGElement; restore: () => void };
};
type Props = {
  a: Point; b: Point; target: SVGGraphicsElement; field: 'fill' | 'stroke'; gradient: SvgGradient;
  change: (stops: Stop[], group?: string) => void;
};

export function CanvasStops({ a, b, target, field, gradient, change }: Props) {
  const t = useT();
  const [popup, setPopup] = useState<{ index: number; button: HTMLButtonElement; anchor: DOMRect; side: true | 'right' }>();
  const [draft, setDraft] = useState<Stop[]>();
  const drag = useRef<Drag>();
  const stops = draft ?? gradient.stops;
  const zoom = useOverlayZoom();
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  const unit = length ? { x: dx / length, y: dy / length } : { x: 1, y: 0 };

  function cancel() {
    drag.current?.preview?.restore();
    drag.current = undefined;
    setDraft(undefined);
  }
  useLayoutEffect(() => {
    cancel();
    return () => drag.current?.preview?.restore();
  }, [target, gradient]);
  useLayoutEffect(() => setPopup(undefined), [stops.length]);

  function open(index: number, button: HTMLButtonElement) {
    const anchor = button.getBoundingClientRect();
    const left = button.closest('[data-svg-viewport]')?.getBoundingClientRect().left ?? 0;
    const right = anchor.left - left < 300 && anchor.right + 298 <= window.innerWidth - 8;
    setPopup({ index, button, anchor, side: right ? 'right' : true });
  }

  function remove(index: number) {
    if (stops.length <= 2) return;
    setPopup(undefined);
    change(stops.filter((_, i) => i !== index));
  }

  function update(event: PointerEvent<HTMLButtonElement>, release = false) {
    const action = drag.current;
    if (!action || action.pointer !== event.pointerId) return;
    const x = event.clientX - action.x, y = event.clientY - action.y;
    const index = action.index;
    if (!action.preview && (Math.hypot(x, y) < 3 || !length)) {
      if (release) {
        cancel();
        open(index, event.currentTarget);
      }
      return;
    }
    const offset = gradient.stops[index]!.position! + 100 * (x * unit.x + y * unit.y) / length;
    const next = moveStop(gradient.stops, index, offset);
    if (release) {
      cancel();
      if (next[index]!.position !== gradient.stops[index]!.position) change(next);
      return;
    }
    if (!action.preview) {
      const { preview, restore } = previewPaint(target, field, gradient);
      const nodes = gradient.stops.map(item => {
        const stop = target.ownerDocument.createElementNS(namespace, 'stop');
        stop.setAttribute('offset', item.position + '%');
        stop.setAttribute('stop-color', item.color);
        preview.append(stop);
        return stop;
      });
      action.preview = { stop: nodes[index]!, restore };
    }
    action.preview.stop.setAttribute('offset', next[index]!.position + '%');
    setDraft(next);
  }

  // Offset swatches perpendicular to the line so the two endpoints remain
  // draggable even when the first and last stops are exactly at 0% and 100%.
  const lanes: number[] = [];
  const active = popup && stops[popup.index];
  return <>
    {stops.map((stop, index) => {
      const distance = length * zoom * (stop.position ?? 0) / 100;
      let lane = lanes.findIndex(last => distance - last >= 20);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = distance;
      const gap = 20 + lane * 20;
      const left = a.x * zoom + unit.x * distance + unit.y * gap;
      const top = a.y * zoom + unit.y * distance - unit.x * gap;
      const label = t('manualEdit.stop', { index: index + 1 });
      return <button key={index} type="button" className={styles.swatch} aria-label={label}
        title={label + ' · ' + stop.position + '%'} aria-expanded={popup?.index === index}
        style={{ left, top }} onPointerDown={event => {
          event.stopPropagation();
          if (event.button !== 0 || drag.current) return;
          setPopup(undefined);
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { pointer: event.pointerId, index, x: event.clientX, y: event.clientY };
        }} onPointerMove={event => update(event)} onPointerUp={event => update(event, true)}
        onPointerCancel={cancel} onLostPointerCapture={cancel}
        onClick={event => {
          if (!event.detail) open(index, event.currentTarget);
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && drag.current) { event.stopPropagation(); cancel(); return; }
          if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            remove(index);
          } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            event.preventDefault();
            const delta = (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 10 : 1);
            change(moveStop(stops, index, stop.position! + delta), 'position:' + index);
          }
        }}>
        <i style={{ backgroundColor: stop.color }}/>
        <span style={{ height: gap, transform: 'rotate(' + Math.atan2(unit.y, unit.x) + 'rad)' }}/>
      </button>;
    })}
    {popup && active && <ManualEditPopover label={t('manualEdit.stop', { index: popup.index + 1 })}
      anchor={popup.anchor} button={popup.button} alignRight side={popup.side} close={() => setPopup(undefined)}>
      <div className={styles.stopEditor}>
        <div className={styles.row}>
          <strong>{t('manualEdit.stop', { index: popup.index + 1 })}</strong>
          <Button size="icon" variant="ghost" aria-label={t('manualEdit.removeStop')} disabled={stops.length <= 2}
            onClick={() => remove(popup.index)}><Trash2 size={15}/></Button>
          <Button size="icon" variant="ghost" aria-label={t('common.close')} onClick={() => setPopup(undefined)}><X size={15}/></Button>
        </div>
        <div className={styles.numbers}>
          <span>{t('manualEdit.position')}</span>
          <NumberBox label={t('manualEdit.position')} suffix="%" value={active.position!}
            change={position => change(moveStop(stops, popup.index, position), 'position:' + popup.index)}/>
        </div>
        <ColorPicker value={active.color} onChange={color => change(stops.map((stop, i) => i === popup.index
          ? { ...stop, color } : stop), 'color:' + popup.index)}/>
      </div>
    </ManualEditPopover>}
  </>;
}
