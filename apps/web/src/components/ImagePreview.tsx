import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { CanvasZoomToolbar, PreviewBackgroundButton } from './CanvasZoomToolbar';
import { minimumZoom } from './canvas-zoom';
import zoomStyles from './CanvasZoomToolbar.module.css';
import styles from './ImagePreview.module.css';

type Point = { x: number; y: number };
type View = Point & { scale: number; renderScale?: number };
type Size = { width: number; height: number };
type Geometry = { image: Size; viewport: Size };
type Props = { src: string; name: string; onError?: () => void; autoFocus?: boolean };

const directions = new Map([
  ['ArrowLeft', { x: 40, y: 0 }], ['ArrowRight', { x: -40, y: 0 }],
  ['ArrowUp', { x: 0, y: 40 }], ['ArrowDown', { x: 0, y: -40 }],
]);

function layout({ image, viewport }: Geometry) {
  // Leave room for the floating toolbar, symmetrically so the image stays centered.
  const padX = Math.min(32, viewport.width * .08);
  const padY = Math.min(60, viewport.height * .18);
  const fit = Math.min((viewport.width - 2 * padX) / image.width, (viewport.height - 2 * padY) / image.height);
  return { fit, min: minimumZoom(fit), max: Math.max(32, fit * 4), padX, padY };
}

// Offsets are relative to the center, so resizing a pane preserves the focal point.
// Only overflowing axes can pan. Leave the corners reachable behind the toolbar.
function constrain(view: View, geometry: Geometry): View {
  const { viewport, image } = geometry;
  const { padX, padY } = layout(geometry);
  const limit = (offset: number, overflow: number, padding: number) => {
    if (overflow <= 0) return 0;
    const edge = overflow / 2 + padding;
    return Math.min(edge, Math.max(-edge, offset));
  };
  return {
    scale: view.scale,
    x: limit(view.x, image.width * view.scale - viewport.width, padX),
    y: limit(view.y, image.height * view.scale - viewport.height, padY),
  };
}

function zoomAround(geometry: Geometry, current: View | undefined, target: number, anchor?: Point) {
  const { fit, min, max } = layout(geometry);
  const previous = current ?? { scale: fit, x: 0, y: 0 };
  const scale = Math.min(max, Math.max(min, anchor ? previous.scale * target : target));
  if (anchor && scale === previous.scale) return current;
  const ratio = scale / previous.scale;
  const next = constrain({
    scale,
    x: previous.x * ratio + (anchor?.x ?? 0) * (1 - ratio),
    y: previous.y * ratio + (anchor?.y ?? 0) * (1 - ratio),
  }, geometry);
  if (anchor) next.renderScale = current?.renderScale ?? previous.scale;
  return next;
}

function translate({ x, y }: Point) {
  return 'translate(' + x + 'px, ' + y + 'px)';
}

function gridClip(view: View, { viewport, image }: Geometry) {
  const x = (viewport.width - image.width * view.scale) / 2;
  const y = (viewport.height - image.height * view.scale) / 2;
  return 'inset(' + [y + view.y, x - view.x, y - view.y, x + view.x]
    .map(n => Math.max(0, n) + 'px').join(' ') + ')';
}

export function ImagePreview(props: Props) {
  return <ImageViewport key={props.src} {...props}/>;
}

function ImageViewport({ src, name, onError, autoFocus }: Props) {
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const percentage = useRef<HTMLInputElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const drag = useRef<{ finish: () => void; cancel: () => void } | null>(null);
  const [dark, setDark] = useState(false);
  const [geometry, setGeometry] = useState<Geometry>();
  const [manual, setManual] = useState<View>();
  const limits = geometry && layout(geometry);
  const view = manual ?? (limits && { x: 0, y: 0, scale: limits.fit });
  const width = geometry && view && geometry.image.width * view.scale;
  const height = geometry && view && geometry.image.height * view.scale;
  const pannable = !!(geometry && width && height && (width > geometry.viewport.width || height > geometry.viewport.height));

  const measure = useCallback(() => {
    const img = image.current;
    if (!img?.naturalWidth || !img.naturalHeight || !viewport.current) return;
    const { width, height } = viewport.current.getBoundingClientRect();
    if (!width || !height) return;
    drag.current?.finish();
    const next = { viewport: { width, height }, image: { width: img.naturalWidth, height: img.naturalHeight } };
    setGeometry(next);
    setManual(current => {
      if (!current) return current;
      const { min, max } = layout(next);
      return constrain({ ...current, scale: Math.min(max, Math.max(min, current.scale)) }, next);
    });
  }, []);

  useLayoutEffect(() => {
    const host = viewport.current!;
    if (autoFocus) host.focus({ preventScroll: true });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, [autoFocus, measure]);

  useLayoutEffect(() => () => drag.current?.cancel(), []);

  function zoom(target: number | 'fit') {
    drag.current?.finish();
    if (!geometry) return;
    if (target === 'fit') { setManual(undefined); return; }
    setManual(current => zoomAround(geometry, current, target));
  }

  useLayoutEffect(() => {
    const host = viewport.current!;
    if (!geometry) return;
    const size = geometry;
    let frame = 0, timer = 0;
    let bounds: DOMRect | undefined;
    let samples: (Point & { factor: number })[] = [];

    // Keep the decoded SVG at a fixed layout size throughout a wheel gesture.
    // Only the transform and the checkerboard clip follow the live view.
    function paint() {
      frame = 0;
      const batch = samples;
      samples = [];
      setManual(current => {
        let next = current;
        for (const sample of batch) next = zoomAround(size, next, sample.factor, sample);
        return next;
      });
    }

    function finish() {
      if (!bounds) return;
      bounds = undefined;
      window.clearTimeout(timer);
      if (frame) { cancelAnimationFrame(frame); paint(); }
      setManual(current => current?.renderScale ? { x: current.x, y: current.y, scale: current.scale } : current);
    }

    function onWheel(event: WheelEvent) {
      if (!event.deltaY) return;
      event.preventDefault();
      if (event.buttons || drag.current) return;
      bounds ??= host.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      samples.push({
        factor: 1.25 ** (-event.deltaY * unit / 100),
        x: event.clientX - bounds.left - bounds.width / 2,
        y: event.clientY - bounds.top - bounds.height / 2,
      });
      if (!frame) frame = requestAnimationFrame(paint);
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, 150);
    }
    const events = new AbortController();
    const { signal } = events;
    host.addEventListener('wheel', onWheel, { passive: false, signal });
    // A press can arrive before the wheel frame, even while the previous
    // view still fits. Start dragging against the committed zoom and offsets.
    host.parentElement!.addEventListener('pointerdown', () => {
      if (bounds) flushSync(finish);
    }, { capture: true, signal });
    host.parentElement!.addEventListener('keydown', finish, { capture: true, signal });
    window.addEventListener('blur', finish, { signal });
    return () => {
      events.abort();
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [geometry]);

  function pan(x: number, y: number) {
    if (!geometry) return;
    setManual(current => current && constrain({ ...current, x: current.x + x, y: current.y + y }, geometry));
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!pannable || !view || !geometry || event.button !== 0 || drag.current) return;
    event.preventDefault();
    const host = event.currentTarget;
    const picture = image.current!;
    const grid = backdrop.current!;
    const { pointerId } = event;
    const size = geometry;
    let position: View = view;
    let lastClip = gridClip(position, size);
    let x = event.clientX, y = event.clientY, frame = 0;
    const events = new AbortController();
    const { signal } = events;

    // Keep React and the toolbar out of the pointer-move loop. Only the
    // composited image and the visible edges of the stationary grid move.
    function paint() {
      frame = 0;
      picture.style.transform = translate(position);
      const clip = gridClip(position, size);
      if (clip !== lastClip) {
        grid.style.clipPath = clip;
        lastClip = clip;
      }
    }

    function move(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return;
      const next = constrain({ scale: position.scale, x: position.x + e.clientX - x, y: position.y + e.clientY - y }, size);
      x = e.clientX;
      y = e.clientY;
      if (next.x === position.x && next.y === position.y) return;
      position = next;
      if (!frame) frame = requestAnimationFrame(paint);
    }

    function cancel() {
      events.abort();
      cancelAnimationFrame(frame);
      delete host.dataset.dragging;
      if (host.hasPointerCapture?.(pointerId)) host.releasePointerCapture(pointerId);
      drag.current = null;
    }

    function finish() {
      cancel();
      // The last movement may have arrived after the last animation frame.
      if (frame) paint();
      setManual(position);
    }

    function end(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return;
      if (e.type === 'pointerup') move(e);
      finish();
    }

    host.focus({ preventScroll: true });
    host.setPointerCapture(pointerId);
    host.dataset.dragging = '';
    drag.current = { finish, cancel };
    host.addEventListener('pointermove', move, { signal });
    host.addEventListener('pointerup', end, { signal });
    host.addEventListener('pointercancel', end, { signal });
    host.addEventListener('lostpointercapture', end, { signal });
    window.addEventListener('blur', finish, { signal });
  }

  const background = dark ? 'dark' : 'light';
  const renderScale = manual?.renderScale;
  const ratio = view && renderScale ? view.scale / renderScale : 1;
  return <div className={styles.preview} data-background={background}>
    <div ref={viewport} className={styles.viewport} role="group" aria-label={name} tabIndex={0}
      data-pannable={pannable ? '' : undefined} onPointerDown={startDrag}
      onKeyDown={event => {
        const offset = directions.get(event.key);
        if (!offset || !pannable) return;
        event.preventDefault();
        event.stopPropagation();
        drag.current?.finish();
        pan(offset.x, offset.y);
      }}>
      {view && geometry && <div ref={backdrop} aria-hidden="true" className={styles.backdrop + ' ' + zoomStyles.checkerboard}
        data-background={background} style={{ clipPath: gridClip(view, geometry) }}/>}
      <img className={styles.image} ref={image} src={src} alt={name}
        onLoad={measure} onError={onError} draggable={false} data-fit={manual ? undefined : ''}
        style={geometry && view ? {
          width: geometry.image.width * (renderScale ?? view.scale),
          height: geometry.image.height * (renderScale ?? view.scale),
          willChange: renderScale ? 'transform' : undefined,
          transform: translate(view) + (renderScale ? ' scale(' + ratio + ')' : ''),
        } : undefined}/>
    </div>
    {limits && view && <CanvasZoomToolbar percentage={percentage} scale={view.scale} min={limits.min} max={limits.max} zoomTo={zoom}>
      <PreviewBackgroundButton dark={dark} toggle={() => setDark(!dark)}/>
    </CanvasZoomToolbar>}
  </div>;
}
