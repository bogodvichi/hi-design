import { createContext, createRef, useContext, useSyncExternalStore } from 'react';
import type { Point } from './svg-document';

// Most overlay geometry only needs the CSS scale. Only controls that resolve
// collisions in screen pixels subscribe, keeping large paths out of React's
// render loop while the wheel is moving.
export function createOverlayZoom() {
  const plane = createRef<HTMLDivElement>();
  const listeners = new Set<() => void>();
  let ratio = 1;
  return {
    plane,
    getSnapshot: () => ratio,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next: number) {
      if (next === ratio) return;
      ratio = next;
      const style = plane.current?.style;
      if (style) {
        // Avoid leaving a stacking context between handles and guides at rest.
        style.scale = next === 1 ? '' : String(1 / next);
        style.setProperty('--overlay-zoom', next === 1 ? '' : String(next));
      }
      listeners.forEach(listener => listener());
    },
  };
}

export const OverlayZoom = createContext(createOverlayZoom());

export function useOverlayZoom() {
  const zoom = useContext(OverlayZoom);
  return useSyncExternalStore(zoom.subscribe, zoom.getSnapshot, zoom.getSnapshot);
}

export function overlayLength(value: number) {
  return `calc(${value}px * var(--overlay-zoom))`;
}

export function overlayPosition({ x, y }: Point) {
  return overlayLength(x) + ' ' + overlayLength(y);
}
