import { useLayoutEffect, useRef, useState } from 'react';

// Each 32px row has 2px of space below it. Keep a few extra rows for smooth scrolling.
export const layerPitch = 34;
const overscan = 5;

export function useLayerWindow(count: number, selected: number, selectedPosition: number) {
  const list = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 14 });
  const revealed = useRef(-1);

  useLayoutEffect(() => {
    const el = list.current!;
    function measure() {
      const start = Math.max(0, Math.floor(el.scrollTop / layerPitch) - overscan);
      const end = Math.ceil((el.scrollTop + el.clientHeight) / layerPitch) + overscan;
      setRange(prev => prev.start === start && prev.end === end ? prev : { start, end });
    }
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    el.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer?.disconnect();
      el.removeEventListener('scroll', measure);
    };
  }, [count]);

  useLayoutEffect(() => {
    // Expanding a branch above an offscreen selection should not pull the list away.
    if (selectedPosition < 0) { revealed.current = -1; return; }
    if (revealed.current === selected) return;
    revealed.current = selected;
    const el = list.current!;
    const top = selectedPosition * layerPitch;
    const bottom = top + layerPitch;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, [selected, selectedPosition]);

  return { list, start: range.start, end: Math.min(range.end, count) };
}
