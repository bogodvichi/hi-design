import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createOverlayZoom } from './overlay-zoom';
import type { Bounds } from './selection-geometry';

export type ZoomPreview = { x: number; y: number; ratio: number };
type ZoomPosition = { zoom: number; left: number; top: number };
type Session = { position: ZoomPosition; startX: number; startY: number; originX: number; originY: number };
const settleDelay = 140;

// Accumulate every wheel sample in unrounded virtual scroll coordinates.
// The point under each successive cursor stays fixed, even within one frame.
export function zoomAt(current: ZoomPosition, delta: number, x: number, y: number, fitWidth: number, fitHeight: number): ZoomPosition {
  const zoom = Math.max(.25, Math.min(8, current.zoom * Math.exp(-delta * .002)));
  if (zoom === current.zoom) return current;
  const factor = zoom / current.zoom;
  return {
    zoom,
    left: Math.max(0, Math.min(fitWidth * zoom, (current.left + x) * factor - x)),
    top: Math.max(0, Math.min(fitHeight * zoom, (current.top + y) * factor - y)),
  };
}

export function useCanvasZoom({ width, height, left, top }: Bounds, rulers: boolean) {
  const viewport = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const [overlayZoom] = useState(createOverlayZoom);
  const percentage = useRef<HTMLSpanElement>(null);
  const preview = useRef<(motion?: ZoomPreview) => void>();
  const [fit, setFit] = useState(1);
  const [zoom, setZoom] = useState(1);
  const destination = useRef<ZoomPosition>();
  const scale = fit * zoom;

  function center() {
    viewport.current!.scrollTo(width * scale / 2, height * scale / 2);
  }

  useLayoutEffect(() => {
    const host = viewport.current!;
    const sheet = paper.current!;
    const events = new AbortController();
    const capture = { signal: events.signal, capture: true };
    let session: Session | undefined;
    let animation = 0, timer = 0;

    function showScale(value: number) {
      const text = percentage.current?.firstChild;
      const label = Math.round(value * 100) + '%';
      if (text && text.nodeValue !== label) text.nodeValue = label;
    }

    function paint() {
      animation = 0;
      if (!session) return;
      const { position, startX, startY } = session;
      const ratio = position.zoom / zoom;
      // The output page can be inset from the sheet when the viewBox is cropped.
      const x = startX - position.left - left * scale * (ratio - 1);
      const y = startY - position.top - top * scale * (ratio - 1);
      // Let the rulers read the scroll offset before changing the sheet's overflow.
      preview.current?.({ x, y, ratio });
      overlayZoom.set(ratio);
      sheet.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0) scale(' + ratio + ')';
      showScale(position.zoom * fit);
    }

    function clear() {
      if (!session) return;
      session = undefined;
      cancelAnimationFrame(animation);
      animation = 0;
      window.clearTimeout(timer);
      sheet.style.removeProperty('transform');
      sheet.style.removeProperty('will-change');
      overlayZoom.set(1);
      preview.current?.();
      showScale(scale);
    }

    // Finish synchronously before pointer hit testing, tool actions or panning
    // need the iframe's actual CTM. A reversed gesture may only change scroll.
    function finish() {
      if (!session) return;
      const { position } = session;
      clear();
      if (position.zoom === zoom) {
        host.scrollTo(position.left, position.top);
        return;
      }
      destination.current = position;
      flushSync(() => setZoom(position.zoom));
    }

    function resize() {
      if (!host.clientWidth || !host.clientHeight) return;
      const next = Math.min(Math.max(48, host.clientWidth - (rulers ? 72 : 64)) / width,
        Math.max(48, host.clientHeight - (rulers ? 184 : 144)) / height);
      if (next !== fit) {
        finish();
        setFit(next);
      }
    }

    function wheel(event: WheelEvent) {
      if (!event.ctrlKey) { finish(); return; }
      if (!event.deltaY) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.buttons || host.dataset.pan === 'dragging') return;
      if (!session) {
        if ((zoom === 8 && event.deltaY < 0) || (zoom === .25 && event.deltaY > 0)) return;
        const box = sheet.getBoundingClientRect();
        const startX = host.scrollLeft, startY = host.scrollTop;
        session = {
          position: { zoom, left: startX, top: startY }, startX, startY,
          originX: box.left + left * scale + startX, originY: box.top + top * scale + startY,
        };
        sheet.style.willChange = 'transform';
      }
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? host.clientHeight : 1);
      session.position = zoomAt(session.position, delta, event.clientX - session.originX, event.clientY - session.originY,
        width * fit, height * fit);
      if (!animation) animation = requestAnimationFrame(paint);
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, settleDelay);
    }

    resize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(host);
    host.addEventListener('wheel', wheel, { passive: false, signal: events.signal });
    window.addEventListener('pointerdown', finish, capture);
    window.addEventListener('keydown', finish, capture);
    window.addEventListener('keyup', event => { if (event.key === 'Control') finish(); }, capture);
    window.addEventListener('blur', finish, capture);
    return () => { events.abort(); observer?.disconnect(); clear(); };
  }, [width, height, left, top, rulers, scale, fit, zoom, overlayZoom]);

  useLayoutEffect(() => {
    const point = destination.current;
    destination.current = undefined;
    if (point) viewport.current!.scrollTo(point.left, point.top);
    else center();
  }, [scale, width, height, left, top]);

  return { viewport, paper, overlayZoom, percentage, preview, zoom, scale, zoomTo(value: number) {
    if (value === zoom) center();
    else setZoom(value);
  } };
}
