import { useLayoutEffect, type RefObject } from 'react';

export function useCanvasPan(viewport: RefObject<HTMLDivElement>) {
  useLayoutEffect(() => {
    const host = viewport.current!;
    const events = new AbortController();
    const capture = { signal: events.signal, capture: true };
    let drag: { id: number; x: number; y: number } | undefined;

    function release() {
      if (drag && host.hasPointerCapture(drag.id)) host.releasePointerCapture(drag.id);
      drag = undefined;
      if (host.dataset.pan) host.dataset.pan = 'ready';
    }
    function reset() {
      release();
      delete host.dataset.pan;
    }

    window.addEventListener('keydown', event => {
      if (event.code !== 'Space' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], [role="combobox"]')) return;
      if (!host.dataset.pan && !host.matches(':hover') && !host.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!drag) host.dataset.pan = 'ready';
    }, capture);
    window.addEventListener('keyup', event => {
      if (event.code === 'Space' && host.dataset.pan) {
        event.preventDefault();
        reset();
      }
    }, capture);
    window.addEventListener('blur', reset, { signal: events.signal });
    document.addEventListener('visibilitychange', reset, { signal: events.signal });

    // Capture before the shape, path and gradient tools see the press.
    host.addEventListener('pointerdown', event => {
      if (!host.dataset.pan || event.button !== 0 || drag) return;
      event.preventDefault();
      event.stopPropagation();
      host.focus({ preventScroll: true });
      host.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, x: event.clientX + host.scrollLeft, y: event.clientY + host.scrollTop };
      host.dataset.pan = 'dragging';
    }, capture);
    host.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      event.stopPropagation();
      host.scrollLeft = drag.x - event.clientX;
      host.scrollTop = drag.y - event.clientY;
    }, capture);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      host.addEventListener(name, event => {
        if (drag?.id !== event.pointerId) return;
        event.stopPropagation();
        release();
      }, capture);
    }
    return () => events.abort();
  }, [viewport]);
}
