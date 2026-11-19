import { useCallback, useLayoutEffect, useRef, useState, type HTMLAttributes, type MutableRefObject } from 'react';
import { distributeFileTabWidths, fileTabRevealDelta } from './file-tabs-layout';
import styles from './file-tabs-viewport.module.css';

export interface FileTabsViewportProps extends HTMLAttributes<HTMLDivElement> {
  activeTabId: string;
  scrollRef?: MutableRefObject<HTMLDivElement | null>;
  previousLabel: string;
  nextLabel: string;
  scrollPosition?: number;
  onScrollPositionChange?: (position: number) => void;
}

interface CloseLock {
  widths: Map<string, number>;
  extent: number;
  viewport: number;
}

/** Business-owned tabs expose data-file-tab-id and optional fixed/minimum widths. */
export function FileTabsViewport({
  activeTabId, scrollRef, previousLabel, nextLabel, scrollPosition = 0,
  onScrollPositionChange, className, children, ...props
}: FileTabsViewportProps) {
  const localRef = useRef<HTMLDivElement | null>(null);
  const lock = useRef<CloseLock | null>(null);
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [edges, setEdges] = useState({ previous: false, next: false });
  const revealPending = useRef(true);
  const lastActive = useRef(activeTabId);
  if (lastActive.current !== activeTabId) {
    lastActive.current = activeTabId;
    revealPending.current = true;
  }
  const measure = useCallback(() => {
    const node = localRef.current;
    if (!node) return;
    const gap = Number.parseFloat(getComputedStyle(node).columnGap) || 4;
    const tabs = Array.from(node.querySelectorAll<HTMLElement>(':scope > [data-file-tab-id]'));
    const sizes = tabs.map(tab => ({
      id: tab.dataset.fileTabId!,
      fixedWidth: tab.dataset.fileTabFixedWidth ? Number(tab.dataset.fileTabFixedWidth) : undefined,
      minimumWidth: Number(tab.dataset.fileTabMinimumWidth || 90)
        + (tab.querySelector<HTMLElement>('[data-file-tab-actions]')?.offsetWidth ?? 0),
    }));
    const ideal = distributeFileTabWidths(sizes, Number.POSITIVE_INFINITY, gap).reduce((total, width) => total + width, Math.max(0, tabs.length - 1) * gap);
    node.parentElement!.style.width = `${Math.max(ideal, lock.current?.viewport ?? 0)}px`;
    if (node.clientWidth <= 0) return;
    if (lock.current && lock.current.viewport !== node.clientWidth) lock.current = null;
    if (lock.current && sizes.some(item => !lock.current!.widths.has(item.id))) lock.current = null;
    const widths = distributeFileTabWidths(sizes, node.clientWidth, gap);
    let extent = Math.max(0, tabs.length - 1) * gap;
    tabs.forEach((tab, index) => {
      const width = lock.current?.widths.get(sizes[index]!.id) ?? widths[index]!;
      tab.style.setProperty('--file-tab-width', `${width}px`);
      extent += width;
    });
    node.style.paddingInlineEnd = `${lock.current ? Math.max(0, lock.current.extent - extent) : 0}px`;
    if (revealPending.current && !lock.current) {
      const active = tabs.find(tab => tab.dataset.fileTabId === lastActive.current);
      if (active) {
        const overflowing = node.scrollWidth > node.clientWidth + 1;
        const delta = fileTabRevealDelta(node.getBoundingClientRect(), active.getBoundingClientRect(), overflowing ? 28 : 0);
        node.scrollLeft = Math.max(0, Math.min(node.scrollWidth - node.clientWidth, node.scrollLeft + delta));
      }
      revealPending.current = false;
    }
    const nextEdges = { previous: node.scrollLeft > 1, next: node.scrollLeft + node.clientWidth < node.scrollWidth - 1 };
    setEdges(current => current.previous === nextEdges.previous && current.next === nextEdges.next ? current : nextEdges);
  }, []);
  const releaseLock = useCallback(() => {
    if (releaseTimer.current) clearTimeout(releaseTimer.current);
    releaseTimer.current = null;
    lock.current = null;
    measure();
  }, [measure]);

  useLayoutEffect(() => {
    const node = localRef.current;
    if (!node) return;
    node.scrollLeft = scrollPosition;
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; measure(); });
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    const observe = () => {
      resize?.disconnect();
      resize?.observe(node);
      node.querySelectorAll<HTMLElement>('[data-file-tab-actions]').forEach(item => resize?.observe(item));
      measure();
    };
    const mutation = new MutationObserver(observe);
    mutation.observe(node, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['data-file-tab-minimum-width', 'data-file-tab-fixed-width'] });
    observe();
    window.addEventListener('resize', schedule);
    window.addEventListener('blur', releaseLock);
    const cancel = (event: PointerEvent) => { if (!node.contains(event.target as Node)) releaseLock(); };
    document.addEventListener('pointerdown', cancel);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (releaseTimer.current) clearTimeout(releaseTimer.current);
      mutation.disconnect(); resize?.disconnect();
      window.removeEventListener('resize', schedule);
      window.removeEventListener('blur', releaseLock);
      document.removeEventListener('pointerdown', cancel);
    };
    // scrollPosition is the initial task-scoped snapshot, not a controlled scroll value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, releaseLock]);
  useLayoutEffect(() => { measure(); }, [activeTabId, children, measure]);

  const scroll = (direction: number) => {
    releaseLock();
    const node = localRef.current;
    if (!node) return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    node.scrollBy({ left: direction * node.clientWidth * .8, behavior: reducedMotion ? 'auto' : 'smooth' });
  };
  const dragFrame = useRef(0);
  const dragSpeed = useRef(0);
  const stopDragScroll = () => { cancelAnimationFrame(dragFrame.current); dragFrame.current = 0; dragSpeed.current = 0; };
  useLayoutEffect(() => () => cancelAnimationFrame(dragFrame.current), []);

  return <div className={styles.viewport}>
    <div {...props} ref={node => { localRef.current = node; if (scrollRef) scrollRef.current = node; }}
      className={`${styles.scroller} ${className ?? ''}`}
      onScroll={event => { props.onScroll?.(event); measure(); onScrollPositionChange?.(event.currentTarget.scrollLeft); }}
      onWheel={event => { releaseLock(); props.onWheel?.(event); }}
      onKeyDownCapture={releaseLock}
      onPointerDownCapture={event => {
        const target = event.target instanceof Element ? event.target : null;
        const tab = target?.closest<HTMLElement>('[data-file-tab-id]');
        if (!tab || tab.hasAttribute('data-file-tab-fixed-width') || !(event.button === 1 || target?.closest('[data-file-tab-close]'))) {
          releaseLock(); return;
        }
        if (releaseTimer.current) clearTimeout(releaseTimer.current);
        const node = localRef.current!;
        lock.current ??= {
          widths: new Map(Array.from(node.querySelectorAll<HTMLElement>(':scope > [data-file-tab-id]')).map(item => [item.dataset.fileTabId!, item.getBoundingClientRect().width])),
          extent: node.scrollWidth, viewport: node.clientWidth,
        };
      }}
      onPointerEnter={() => { if (releaseTimer.current) clearTimeout(releaseTimer.current); }}
      onPointerLeave={() => { if (lock.current) releaseTimer.current = setTimeout(releaseLock, 300); }}
      onDragOverCapture={event => {
        if (!nodeHasTabDrag(event.dataTransfer.types)) return;
        if (lock.current) releaseLock();
        const node = localRef.current!;
        const rect = node.getBoundingClientRect();
        dragSpeed.current = event.clientX < rect.left + 32 ? -8 : event.clientX > rect.right - 32 ? 8 : 0;
        const tick = () => { node.scrollLeft += dragSpeed.current; measure(); dragFrame.current = dragSpeed.current ? requestAnimationFrame(tick) : 0; };
        if (dragSpeed.current && !dragFrame.current) dragFrame.current = requestAnimationFrame(tick);
      }} onDropCapture={stopDragScroll} onDragEndCapture={stopDragScroll}
      onDragLeaveCapture={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) stopDragScroll(); }}
    >{children}</div>
    {edges.previous && <div className={`${styles.edge} ${styles.start}`}><button type="button" className={styles.arrow} aria-label={previousLabel} onClick={() => scroll(-1)}><Chevron direction="previous" /></button></div>}
    {edges.next && <div className={`${styles.edge} ${styles.end}`}><button type="button" className={styles.arrow} aria-label={nextLabel} onClick={() => scroll(1)}><Chevron direction="next" /></button></div>}
  </div>;
}

function nodeHasTabDrag(types: readonly string[] | undefined) { return types?.includes('text/plain') ?? false; }

// A geometric control glyph; no product artwork or app icon dependency.
function Chevron({ direction }: { direction: 'previous' | 'next' }) {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={direction === 'previous' ? 'm14 6-6 6 6 6' : 'm10 6 6 6-6 6'} /></svg>;
}
