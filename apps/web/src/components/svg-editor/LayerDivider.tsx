import { useEffect, useRef, useState, type RefObject } from 'react';
import { useT } from '../../i18n';
import { layerPitch } from './useLayerWindow';
import styles from './SvgEditor.module.css';

export function LayerDivider({ editor }: { editor: RefObject<HTMLDivElement> }) {
  const t = useT();
  const divider = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; bottom: number }>();
  const [range, setRange] = useState({ height: 320, max: 320 });

  useEffect(() => {
    const root = editor.current!;
    const dock = divider.current!.parentElement!;
    function measure() {
      const reserve = parseFloat(getComputedStyle(root).getPropertyValue('--pane-reserve')) || 0;
      setRange({ height: dock.clientHeight, max: Math.max(0, root.clientHeight - reserve) });
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(dock);
    return () => observer.disconnect();
  }, [editor]);

  const min = Math.min(range.max, 40);
  function resize(height: number) {
    editor.current!.style.setProperty('--layer-height', Math.round(Math.min(range.max, Math.max(min, height))) + 'px');
  }
  function reset() {
    editor.current!.style.removeProperty('--layer-height');
  }
  return <div role="separator" ref={divider} tabIndex={0} className={styles.layerDivider}
    aria-orientation="horizontal" aria-label={t('svgEditor.resizeLayers')} title={t('svgEditor.resizeLayers')}
    aria-valuemin={min} aria-valuemax={range.max} aria-valuenow={range.height}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, bottom: event.clientY + event.currentTarget.parentElement!.clientHeight };
    }}
    onPointerMove={event => {
      if (drag.current?.pointer === event.pointerId) resize(drag.current.bottom - event.clientY);
    }}
    onLostPointerCapture={() => { drag.current = undefined; }}
    onDoubleClick={reset}
    onKeyDown={event => {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        // A reset or the previous keystroke may precede the next ResizeObserver delivery.
        const height = event.currentTarget.parentElement!.clientHeight;
        resize(height + (event.key === 'ArrowUp' ? layerPitch : -layerPitch));
      } else if (event.key === 'Home') resize(min);
      else if (event.key === 'End') resize(range.max);
      else if (event.key === 'Enter') reset();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }}/>;
}
