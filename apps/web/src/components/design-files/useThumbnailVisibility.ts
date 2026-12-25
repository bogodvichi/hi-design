import { useEffect, useState } from 'react';

export function useThumbnailVisibility(hostRef: React.RefObject<HTMLDivElement | null>, rootMargin = '0px 0px 800px 0px') {
  // Content fetches wait until the card scrolls near the viewport; the 800px
  // bottom rootMargin prefetches cards about to be scrolled into view, and a
  // card that has intersected once stays "near" for good (same pattern as
  // ExampleCard in ExamplesTab). Environments without IntersectionObserver
  // (jsdom) fall back to treating every card as immediately visible.
  const [nearViewport, setNearViewport] = useState(false);
  useEffect(() => {
    if (nearViewport) return;
    const host = hostRef.current;
    if (!host) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setNearViewport(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [hostRef, nearViewport, rootMargin]);

  return nearViewport;
}
