import { useEffect, useRef } from 'react';

/**
 * Dismiss a host popover when focus moves into an iframe.
 *
 * A click inside a sandboxed/cross-origin preview frame is dispatched inside
 * that frame and never reaches the host document, so outside-click listeners
 * cannot see it. The host window still receives `blur` with the iframe as
 * `document.activeElement`; that is the signal used here. Requiring the frame
 * to hold focus keeps an ordinary app switch from closing the popover.
 *
 * This only closes the popover. Callers should not restore focus to the
 * opener, because that would pull focus back out of the preview the user
 * just clicked into.
 */
export function useDismissOnIframeFocus(
  open: boolean,
  onDismiss: () => void,
): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (!open) return;
    const onWindowBlur = () => {
      if (document.activeElement instanceof HTMLIFrameElement) {
        onDismissRef.current();
      }
    };
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, [open]);
}
