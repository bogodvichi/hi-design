import { useEffect, useRef } from 'react';
import { PixelScanField, drawStaticLogo } from './pixel-scan/engine';

interface Props {
  active?: boolean;
  className?: string;
  /** Accessible label for the wordmark (the canvas itself is decorative). */
  label?: string;
}

// Mounts the pixel-scan shader wordmark onto a sized, position:relative host.
// `three` is lazy-imported so the WebGL runtime stays out of the main bundle;
// reduced motion (or a failed import / missing WebGL) falls back to the same
// word drawn statically. A ResizeObserver keeps the canvas in sync as the hero
// column reflows. The engine listens on the HOST (the canvas itself is
// pointer-events:none via .home-hero__logo--tiles > canvas).
export function PixelScanLogo({ active = true, className, label = 'HiDesign' }: Props) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fieldRef = useRef<PixelScanField | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return undefined;

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      drawStaticLogo(canvas, host);
      return undefined;
    }

    let disposed = false;
    let field: PixelScanField | null = null;
    let ro: ResizeObserver | null = null;
    let frame = 0;
    const syncVisibility = () => {
      if (activeRef.current && !document.hidden) {
        field?.resize();
        field?.start();
      } else {
        field?.stop();
      }
    };
    document.addEventListener('visibilitychange', syncVisibility);

    void import('three')
      .then((THREE) => {
        if (disposed) return;
        field = new PixelScanField(host, canvas, THREE);
        fieldRef.current = field;
        syncVisibility();
        ro = new ResizeObserver(() => {
          if (!activeRef.current || document.hidden) return;
          // Coalesce bursts of resize notifications into one re-measure per frame.
          if (frame) cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            frame = 0;
            field?.resize();
          });
        });
        ro.observe(host);
      })
      .catch((err: unknown) => {
        // Surface the underlying failure — the static fallback must not mask it.
        console.error('[pixel-scan] falling back to static logo:', err);
        if (!disposed) drawStaticLogo(canvas, host);
      });

    return () => {
      disposed = true;
      if (frame) cancelAnimationFrame(frame);
      ro?.disconnect();
      field?.destroy();
      fieldRef.current = null;
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, []);

  useEffect(() => {
    if (active && !document.hidden) {
      fieldRef.current?.resize();
      fieldRef.current?.start();
    } else {
      fieldRef.current?.stop();
    }
  }, [active]);

  return (
    <div ref={hostRef} className={className} role="img" aria-label={label}>
      <canvas ref={canvasRef} />
    </div>
  );
}
