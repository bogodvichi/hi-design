import { forwardRef, memo, useImperativeHandle, useLayoutEffect, useRef, useState, type MutableRefObject, type PointerEvent, type RefObject } from 'react';
import { useT } from '../../i18n';
import { gridPosition, readoutPosition, rulerTicks, type Axes, type Axis, type ManualGuide } from './drawing-aids';
import type { Bounds } from './selection-geometry';
import type { AidProps } from './DrawingAidsMenu';
import type { ZoomPreview } from './useCanvasZoom';
import { useOverlayFits } from './overlay-zoom';
import { outputPixelGrid } from './canvas-layout';
import css from './DrawingAids.module.css';

type Props = AidProps & {
  viewport: RefObject<HTMLDivElement>; frame: RefObject<HTMLIFrameElement>;
  preview: MutableRefObject<((motion?: ZoomPreview) => void) | undefined>;
  interactive: boolean;
};
type Projection = { axes: Axes; page: Bounds };
export type AidDisplay = { project: (projection: Projection) => void };
const minRulerLength = 96;
const minDetailSize = 48;

export function PixelGrid({ root, page, draft }: { root: Element; page: Bounds; draft?: Bounds }) {
  const { dx, dy, offsetX, offsetY, ...bounds } = outputPixelGrid(root, page, draft);
  const separated = useOverlayFits(Math.min(dx, dy), 8);
  const room = useOverlayFits(Math.max(bounds.width, bounds.height), minDetailSize);
  if (!separated || !room) return null;
  return <div data-svg-pixel-grid="" aria-hidden="true" className={css.pixelGrid} style={{
    ...bounds, backgroundSize: dx + 'px ' + dy + 'px',
    backgroundPosition: offsetX % dx + 'px ' + offsetY % dy + 'px',
  }}/>;
}

export function CanvasGrid({ axes, page, spacing }: Projection & { spacing: number }) {
  if (!useOverlayFits(Math.max(page.width, page.height), minDetailSize)) return null;
  // At low zoom draw a subset of lines rather than a solid wash of colour.
  function pitch(scale: number) {
    const step = spacing * scale;
    return step * Math.max(1, Math.ceil(6 / step));
  }
  const dx = pitch(axes.x.scale), dy = pitch(axes.y.scale);
  return <div className={css.grid} data-svg-grid="" style={{
    backgroundSize: dx + 'px ' + dy + 'px',
    backgroundPosition: ((axes.x.origin - page.left) % dx) + 'px ' + ((axes.y.origin - page.top) % dy) + 'px',
  }}/>;
}

// Keep a strip in page coordinates so a pan
// only translates its clipped window. Ticks share a path and only major ticks
// need individual text nodes.
const RulerTicks = memo(function RulerTicks({ axis, origin, scale, length }: { axis: Axis; origin: number; scale: number; length: number }) {
  const horizontal = axis === 'x';
  const ticks = rulerTicks(origin, scale, length);
  const marks = ticks.map(({ at, size }) => horizontal
    ? 'M' + at + ' 22v-' + size : 'M22 ' + at + 'h-' + size).join('');
  return <svg width={horizontal ? length : 22} height={horizontal ? 22 : length} aria-hidden="true">
    <path d={marks}/>
    {ticks.filter(tick => tick.label && tick.at < length - 14).map(({ at, label }, i) =>
      <text key={i} transform={horizontal ? 'translate(' + (at + 3) + ' 11)' : 'translate(11 ' + (at + 3) + ') rotate(90)'}>{label}</text>)}
  </svg>;
});

function placeRuler(ruler: HTMLDivElement, horizontal: boolean, x: number, y: number, length: number, offset: number, ratio: number) {
  ruler.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
  ruler.style[horizontal ? 'width' : 'height'] = length + 'px';
  const strip = ruler.firstElementChild as SVGSVGElement;
  const axis = horizontal ? 'X' : 'Y';
  strip.style.transform = 'translate' + axis + '(' + offset + 'px) scale' + axis + '(' + ratio + ')';
}

type Drag = { id: number; guide: ManualGuide; fresh: boolean; start: number };
const display = (value: number) => Number(value.toFixed(3));

// The parent measures the actual SVG viewport after zooming. Keep its
// display-only coordinates here so rulers don't re-render the editor.
export const DrawingAidsOverlay = memo(forwardRef<AidDisplay, Props>(function DrawingAidsOverlay(props, ref) {
  const [projection, project] = useState<Projection>();
  useImperativeHandle(ref, () => ({ project }), []);
  return projection ? <Overlay {...props} {...projection}/> : null;
}));

const resting = { x: 0, y: 0, ratio: 1 };

function Overlay({ aids, change, frame, viewport, page, axes, interactive, preview }: Props & Projection) {
  const t = useT();
  const [drag, setDrag] = useState<Drag>();
  const badge = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const markerX = useRef<HTMLElement>(null), markerY = useRef<HTMLElement>(null);
  const visible = aids.rulers || (aids.showGuides && aids.guides.length > 0);

  const horizontal = useRef<HTMLDivElement>(null), vertical = useRef<HTMLDivElement>(null);
  const guides = useRef<HTMLDivElement>(null);
  const [tickScale, setTickScale] = useState(1);
  const motion = useRef(resting);
  const projection = useRef({ page, axes, tickScale });
  const reposition = useRef<() => void>();
  useLayoutEffect(() => {
    projection.current = { page, axes, tickScale };
    reposition.current?.();
  }, [page, axes, tickScale]);

  useLayoutEffect(() => {
    const host = viewport.current, plane = frame.current;
    if (!host || !plane || (!visible && !aids.coordinates)) return;
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    const hide = () => {
      if (badge.current && !badge.current.hidden) badge.current.hidden = true;
      for (const mark of [markerX.current, markerY.current]) if (mark && !mark.hidden) mark.hidden = true;
    };

    // The iframe starts at the scrollport's half-width/height padding. Its
    // unscrolled origin only changes on resize. Read before writing styles.
    let baseX = 0, baseY = 0, width = 0, height = 0, startX = 0, startY = 0;
    const position = () => {
      const { page, tickScale } = projection.current;
      const { x: dx, y: dy, ratio } = motion.current;
      const left = baseX + page.left + dx - host.scrollLeft, top = baseY + page.top + dy - host.scrollTop;
      hide();
      if (guides.current) guides.current.style.transform = 'translate3d(' + left + 'px,' + top + 'px,0) scale(' + ratio + ')';
      if (!horizontal.current || !vertical.current) return;
      const x = Math.max(5, left - 27), y = Math.max(61, top - 27);
      startX = x + 27;
      startY = y + 27;
      const w = Math.min(left + page.width * ratio, width - 5) - startX;
      const h = Math.min(top + page.height * ratio, height - 5) - startY;
      // Use projected pixels, including the in-flight wheel transform. Keep
      // the useful axis of narrow banners and never change the user's settings.
      const hideX = w < minRulerLength || h <= 0;
      const hideY = h < minRulerLength || w <= 0;
      if (horizontal.current.hidden !== hideX) horizontal.current.hidden = hideX;
      if (vertical.current.hidden !== hideY) vertical.current.hidden = hideY;
      if (!hideX) placeRuler(horizontal.current, true, startX, y, w, left - startX, ratio / tickScale);
      if (!hideY) placeRuler(vertical.current, false, x, startY, h, top - startY, ratio / tickScale);
    };
    const measure = () => {
      const rect = host.getBoundingClientRect(), canvas = plane.getBoundingClientRect();
      baseX = canvas.left - rect.left + host.scrollLeft;
      baseY = canvas.top - rect.top + host.scrollTop;
      width = host.clientWidth;
      height = host.clientHeight;
      position();
    };
    reposition.current = position;
    preview.current = (next = resting) => {
      motion.current = next;
      // Reuse the strips between scale steps, refreshing their density on
      // longer gestures so the labels stay readable without resizing the SVG.
      const stretch = next.ratio / projection.current.tickScale;
      if (aids.rulers && (next === resting || stretch < .8 || stretch > 1.25)) setTickScale(next.ratio);
      position();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    host.addEventListener('scroll', visible ? position : hide, options);
    host.addEventListener('pointerleave', hide, { signal: events.signal });
    host.addEventListener('pointermove', event => {
      if (host.dataset.pan || (!aids.rulers && !aids.coordinates) || surface.current?.hasPointerCapture(event.pointerId)) return hide();
      const { page, axes } = projection.current;
      if (Math.max(page.width, page.height) * motion.current.ratio < minDetailSize) return hide();
      const rect = host.getBoundingClientRect();
      const px = event.clientX - rect.left, py = event.clientY - rect.top;
      const { x: dx, y: dy, ratio } = motion.current;
      const x = page.left + (px + host.scrollLeft - baseX - page.left - dx) / ratio;
      const y = page.top + (py + host.scrollTop - baseY - page.top - dy) / ratio;
      if (x < page.left || x > page.left + page.width || y < page.top || y > page.top + page.height) return hide();
      for (const [marker, distance, axis] of [[markerX.current, px - startX, 'X'], [markerY.current, py - startY, 'Y']] as const) {
        if (!marker || marker.parentElement?.hidden) continue;
        marker.hidden = false;
        marker.style.transform = 'translate' + axis + '(' + distance + 'px)';
      }
      if (!badge.current || !aids.coordinates) return;
      const read = (axis: Axis, pixel: number) => Number(((pixel - axes[axis].origin) / axes[axis].scale).toFixed(2));
      badge.current.textContent = 'X ' + read('x', x) + '   Y ' + read('y', y);
      badge.current.hidden = false;
      Object.assign(badge.current.style, readoutPosition(event, rect));
    }, options);
    return () => { preview.current = undefined; reposition.current = undefined; events.abort(); observer.disconnect(); };
  }, [viewport, frame, visible, aids.rulers, aids.coordinates, preview]);

  function cancel() {
    if (drag && surface.current?.hasPointerCapture(drag.id)) surface.current.releasePointerCapture(drag.id);
    setDrag(undefined);
  }
  useLayoutEffect(() => {
    if (!drag) return;
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.stopPropagation(); cancel(); }
    }
    window.addEventListener('keydown', escape, true);
    window.addEventListener('blur', cancel);
    return () => { window.removeEventListener('keydown', escape, true); window.removeEventListener('blur', cancel); };
  }, [drag?.id]);

  function valueAt(event: PointerEvent, axis: Axis) {
    const rect = frame.current!.getBoundingClientRect();
    const pos = axis === 'x' ? event.clientX - rect.left : event.clientY - rect.top;
    const scale = axes[axis];
    return display(((event.altKey ? pos : gridPosition(scale, pos)) - scale.origin) / scale.scale);
  }

  function begin(event: PointerEvent, axis: Axis, existing?: ManualGuide) {
    if (event.button !== 0 || drag || existing?.locked) return;
    event.stopPropagation();
    event.preventDefault();
    const guide = existing ?? { axis, value: valueAt(event, axis), locked: false, id: (aids.guides.at(-1)?.id ?? 0) + 1 };
    surface.current!.setPointerCapture(event.pointerId);
    setDrag({ id: event.pointerId, guide, fresh: !existing, start: axis === 'x' ? event.clientX : event.clientY });
  }

  function update(event: PointerEvent, done = false) {
    if (!drag || drag.id !== event.pointerId || !frame.current) return;
    event.stopPropagation();
    if (!drag.fresh && Math.abs((drag.guide.axis === 'x' ? event.clientX : event.clientY) - drag.start) < 2) {
      if (done) setDrag(undefined);
      return;
    }
    const guide = { ...drag.guide, value: valueAt(event, drag.guide.axis) };
    if (!done) { setDrag({ ...drag, guide }); return; }
    const rect = frame.current.getBoundingClientRect();
    const pos = guide.axis === 'x' ? event.clientX - rect.left - page.left : event.clientY - rect.top - page.top;
    const overRuler = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-svg-ruler]');
    const remove = overRuler || pos < 0 || pos > (guide.axis === 'x' ? page.width : page.height);
    if (!drag.fresh || !remove) {
      const guides = remove ? aids.guides.filter(g => g.id !== guide.id) : drag.fresh
        ? [...aids.guides, guide] : aids.guides.map(g => g.id === guide.id ? guide : g);
      change({ ...aids, guides, showGuides: true });
    }
    setDrag(undefined);
  }

  const lines = aids.showGuides ? aids.guides.filter(g => g.id !== drag?.guide.id) : [];
  if (drag) lines.push(drag.guide);
  return <div className={css.sticky}>
    <div className={css.surface} ref={surface} onPointerMove={event => update(event)}
      onPointerUp={event => update(event, true)} onLostPointerCapture={cancel} onPointerCancel={cancel}>
      <div className={css.guides} ref={guides}>{lines.map(guide => {
        const axis = axes[guide.axis], vertical = guide.axis === 'x';
        const pos = axis.origin + guide.value * axis.scale - (vertical ? page.left : page.top);
        const active = drag?.guide.id === guide.id;
        if (!active && (pos < 0 || pos > (vertical ? page.width : page.height))) return null;
        return <div key={guide.id} data-svg-guide={guide.axis} data-locked={guide.locked}
          className={css.guide} style={{ pointerEvents: interactive && !guide.locked ? 'auto' : 'none',
            ...(vertical ? { left: pos, top: 0, height: page.height } : { left: 0, top: pos, width: page.width }) }}
          onPointerDown={event => begin(event, guide.axis, guide)}>
          {active && <span className={css.readout}>{guide.axis.toUpperCase()} {guide.value}</span>}
        </div>;
      })}</div>
      {aids.rulers && <>
        <div className={css.ruler} data-svg-ruler="x" aria-label={t('svgEditor.horizontalRuler')} title={t('svgEditor.guideHelp')}
          ref={horizontal} style={{ height: 22 }} onPointerDown={event => begin(event, 'y')}>
          <RulerTicks axis="x" origin={(axes.x.origin - page.left) * tickScale} scale={axes.x.scale * tickScale} length={page.width * tickScale}/>
          <i ref={markerX} hidden/>
        </div>
        <div className={css.ruler} data-svg-ruler="y" aria-label={t('svgEditor.verticalRuler')} title={t('svgEditor.guideHelp')}
          ref={vertical} style={{ width: 22 }} onPointerDown={event => begin(event, 'x')}>
          <RulerTicks axis="y" origin={(axes.y.origin - page.top) * tickScale} scale={axes.y.scale * tickScale} length={page.height * tickScale}/>
          <i ref={markerY} hidden/>
        </div>
      </>}
      <div className={css.readout} ref={badge} hidden data-svg-coordinates=""/>
    </div>
  </div>;
}
