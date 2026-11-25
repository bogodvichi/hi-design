import { useEffect, useRef, useState, type PointerEvent } from 'react';
import styles from './CommentDockResizeHandle.module.css';

const KEYBOARD_STEP = 16;

export function CommentDockResizeHandle({
  label,
  controls,
  width,
  minWidth,
  maxWidth,
  edge = 'start',
  onPreviewWidth,
  onFinishWidth,
}: {
  label: string;
  controls: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  edge?: 'start' | 'end';
  onPreviewWidth: (width: number) => void;
  onFinishWidth: (width: number | null) => void;
}) {
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    direction: number;
    clientX: number;
  } | null>(null);
  const animationFrame = useRef<number | null>(null);
  const [resizing, setResizing] = useState(false);

  function cancelFrame() {
    if (animationFrame.current === null) return;
    cancelAnimationFrame(animationFrame.current);
    animationFrame.current = null;
  }

  useEffect(() => () => {
    if (animationFrame.current !== null) cancelAnimationFrame(animationFrame.current);
  }, []);

  function clamp(next: number) {
    return Math.min(maxWidth, Math.max(minWidth, Math.round(next)));
  }

  function resizeDirection(handle: HTMLDivElement) {
    const inlineDirection = getComputedStyle(handle).direction === 'rtl' ? -1 : 1;
    return edge === 'end' ? inlineDirection : -inlineDirection;
  }

  function widthAt(clientX: number) {
    const start = drag.current;
    return start ? clamp(start.startWidth + (clientX - start.startX) * start.direction) : width;
  }

  function finish(commit: number | null) {
    if (!drag.current) return;
    drag.current = null;
    cancelFrame();
    setResizing(false);
    onFinishWidth(commit);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.focus();
    handle.setPointerCapture(event.pointerId);
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: width,
      direction: resizeDirection(handle),
      clientX: event.clientX,
    };
    setResizing(true);
  }

  return (
    <div
      className={`split-resize-handle ${styles.handle}`}
      role="separator"
      aria-orientation="vertical"
      aria-controls={controls}
      aria-label={label}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      title={label}
      data-edge={edge}
      data-resizing={resizing ? '' : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={(event) => {
        const start = drag.current;
        if (!start || start.pointerId !== event.pointerId) return;
        start.clientX = event.clientX;
        if (animationFrame.current !== null) return;
        animationFrame.current = requestAnimationFrame(() => {
          animationFrame.current = null;
          onPreviewWidth(widthAt(start.clientX));
        });
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        const next = widthAt(event.clientX);
        finish(next === drag.current.startWidth ? null : next);
      }}
      onPointerCancel={(event) => {
        if (drag.current?.pointerId === event.pointerId) finish(null);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) finish(null);
      }}
      onBlur={() => finish(null)}
      onKeyDown={(event) => {
        let next = width;
        const direction = resizeDirection(event.currentTarget);
        switch (event.key) {
          case 'ArrowLeft': next -= direction * KEYBOARD_STEP; break;
          case 'ArrowRight': next += direction * KEYBOARD_STEP; break;
          case 'Home': next = minWidth; break;
          case 'End': next = maxWidth; break;
          default: return;
        }
        event.preventDefault();
        event.stopPropagation();
        onFinishWidth(clamp(next));
      }}
    />
  );
}
