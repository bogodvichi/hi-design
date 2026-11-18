'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import type { CaretRect } from './LexicalComposerInput';
import { measureMentionPanel } from './measureMentionPanel';

const GAP = 8; // gap between caret and popover edge
const MARGIN = 8; // viewport edge margin
const HARD_MAX_H = 460; // never taller than this
const MIN_W = 320;
const PREF_W = 360;

interface PopoverPos {
  left: number;
  top: number;
  width: number;
  maxHeight: number;
  placement: 'above' | 'below';
}

// Default ABOVE for task chat; home prefers BELOW. Flip only when the
// preferred side lacks room. Clamp horizontally into the viewport and cap
// height; the list scrolls internally.
function computePopoverPos(
  caret: CaretRect,
  size: { width: number; height: number } | null,
  boundary: DOMRect | null,
  preferredWidth: number,
  placementPreference: 'above' | 'below',
  contentSized: boolean,
): PopoverPos {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const viewportAvailableWidth = vw - MARGIN * 2;
  const boundaryAvailableWidth = boundary
    ? boundary.width - MARGIN * 2
    : viewportAvailableWidth;
  const availableWidth = Math.max(
    240,
    Math.min(viewportAvailableWidth, boundaryAvailableWidth),
  );
  const width = Math.min(preferredWidth, availableWidth);

  const spaceAbove = caret.top - GAP - MARGIN;
  const spaceBelow = vh - caret.bottom - GAP - MARGIN;

  const wantedH = size?.height ?? HARD_MAX_H;
  const preferredSpace = placementPreference === 'above' ? spaceAbove : spaceBelow;
  const otherSpace = placementPreference === 'above' ? spaceBelow : spaceAbove;
  const preferredFits = preferredSpace >= Math.min(wantedH, 160);
  const placement = preferredFits || preferredSpace >= otherSpace
    ? placementPreference
    : placementPreference === 'above' ? 'below' : 'above';

  const space = placement === 'above' ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(contentSized ? 0 : 120, Math.min(HARD_MAX_H, space));

  let top: number;
  if (placement === 'above') {
    const h = Math.min(wantedH, maxHeight);
    top = caret.top - GAP - h;
    if (top < MARGIN) top = MARGIN;
  } else {
    top = caret.bottom + GAP;
  }

  const minLeft = boundary ? Math.max(MARGIN, boundary.left + MARGIN) : MARGIN;
  const maxLeft = boundary
    ? Math.max(minLeft, Math.min(vw - MARGIN - width, boundary.right - MARGIN - width))
    : vw - MARGIN - width;
  let left = caret.left;
  if (left > maxLeft) left = maxLeft;
  if (left < minLeft) left = minLeft;

  return { left, top, width, maxHeight, placement };
}

export function CaretFloatingLayer({
  caret,
  open,
  boundaryRef,
  preferredWidth = PREF_W,
  placementPreference = 'above',
  children,
}: {
  caret: CaretRect | null;
  open: boolean;
  boundaryRef?: RefObject<HTMLElement | null>;
  preferredWidth?: number;
  placementPreference?: 'above' | 'below';
  children: ReactNode;
}) {
  const layerRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<PopoverPos | null>(null);

  const reposition = useCallback(() => {
    if (!caret) return;
    const el = layerRef.current;
    const panel = el?.querySelector<HTMLElement>('.mention-popover');
    const contentHeight = panel ? measureMentionPanel(panel) : null;
    if (panel && contentHeight !== null) {
      panel.style.setProperty('--mention-content-height', `${contentHeight}px`);
    }
    const size = el ? { width: el.offsetWidth, height: contentHeight ?? el.scrollHeight } : null;
    const boundary = boundaryRef?.current?.getBoundingClientRect() ?? null;
    const next = computePopoverPos(caret, size, boundary, preferredWidth, placementPreference, Boolean(panel));
    setPos((previous) => previous && Object.keys(next).every(
      (key) => previous[key as keyof PopoverPos] === next[key as keyof PopoverPos],
    ) ? previous : next);
  }, [boundaryRef, caret, preferredWidth, placementPreference]);

  // Measured pass on open + every caret change. useLayoutEffect avoids a
  // wrong-coordinate flash before paint.
  useLayoutEffect(() => {
    if (open && caret) reposition();
  }, [open, caret, reposition]);

  // Keep pinned while open. rAF-throttle scroll/resize. Reposition (not close)
  // so a small chat-log scroll doesn't feel broken; capture:true catches
  // ancestor scroll.
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const onMove = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        reposition();
      });
    };
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    const mutationObserver = new MutationObserver(onMove);
    const resizeObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onMove);
    if (layerRef.current) {
      mutationObserver.observe(layerRef.current, {
        childList: true, subtree: true, characterData: true,
        attributes: true, attributeFilter: ['hidden'],
      });
      resizeObserver?.observe(layerRef.current);
    }
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
    };
  }, [open, reposition]);

  if (!open || !caret || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={layerRef}
      className="caret-floating-layer"
      data-placement={pos?.placement ?? placementPreference}
      style={
        pos
          ? {
              position: 'fixed',
              left: `${pos.left}px`,
              top: `${pos.top}px`,
              width: `${pos.width}px`,
              ['--cfl-max-h' as string]: `${pos.maxHeight}px`,
            }
          : {
              // Pre-measure off-screen so sizing causes no flash.
              position: 'fixed',
              left: '-9999px',
              top: '0px',
              width: `${preferredWidth}px`,
              visibility: 'hidden',
            }
      }
    >
      {children}
    </div>,
    document.body,
  );
}
