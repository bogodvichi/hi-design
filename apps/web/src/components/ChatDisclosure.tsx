import { type ReactNode, useEffect, useState } from 'react';

// The shared accordion animates for 200 ms. A hidden or interrupted
// transition may never deliver transitionend.
const CLOSE_FALLBACK_MS = 250;

export function ChatDisclosure({
  id,
  open,
  children,
}: {
  id?: string;
  open: boolean;
  children: () => ReactNode;
}) {
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);

  useEffect(() => {
    if (open || !mounted) return;
    const timer = window.setTimeout(() => setMounted(false), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [mounted, open]);

  return (
    <div
      id={id}
      className={`accordion-collapsible${open ? ' open' : ''}`}
      aria-hidden={!open}
      ref={(element) => { element?.toggleAttribute('inert', !open); }}
      onTransitionEnd={(event) => {
        if (!open && event.target === event.currentTarget && event.propertyName === 'grid-template-rows') {
          setMounted(false);
        }
      }}
    >
      <div className="accordion-collapsible-inner">
        {mounted ? children() : null}
      </div>
    </div>
  );
}
