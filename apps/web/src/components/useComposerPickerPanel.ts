import { useLayoutEffect, useRef, type RefObject } from 'react';

export function useComposerPickerPanel(
  wrapRef: RefObject<HTMLDivElement>,
  panelOpen: boolean,
  placement: 'up' | 'down',
) {
  const panelRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const anchor = wrapRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel || !panelOpen) return;
    const positionPanel = () => {
      const rect = anchor.getBoundingClientRect();
      const margin = 12;
      const gap = 6;
      const above = rect.top - gap - margin;
      const below = window.innerHeight - rect.bottom - gap - margin;
      const left = Math.max(margin, Math.min(rect.left, window.innerWidth - margin - panel.offsetWidth));
      panel.style.left = (left - rect.left) + 'px';
      panel.style.setProperty('--picker-available-height', Math.max(0, placement === 'up' ? above : below) + 'px');
    };
    positionPanel();
    window.addEventListener('resize', positionPanel);
    window.addEventListener('scroll', positionPanel, true);
    return () => {
      window.removeEventListener('resize', positionPanel);
      window.removeEventListener('scroll', positionPanel, true);
    };
  }, [panelOpen, placement, wrapRef]);

  return panelRef;
}
