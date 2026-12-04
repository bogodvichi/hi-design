'use client';

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { Icon } from './Icon';
import type { IconName } from './Icon';
import { useT } from '../i18n';
import { notifyToast, ToastViewportContext } from './toast-context';

export interface ToastProps {
  message: string;
  /** Stable operation identity so retries replace results across remounts. */
  toastKey?: string;
  className?: string;
  details?: string | null;
  actionLabel?: string | null;
  actionAriaLabel?: string;
  /** When set, the action renders only this icon; actionLabel remains its accessible name. */
  actionIcon?: Extract<IconName, 'refresh'>;
  onAction?: () => void;
  // Optional code/preformatted body. When present the toast pins
  // itself open (no auto-dismiss) so the user has time to manually
  // copy the content. Used for the clipboard-failure recovery path
  // in Continue in CLI: when copyToClipboard returns false the
  // prepared prompt is rendered here so the user can select-and-copy
  // it manually.
  code?: string | null;
  ttlMs?: number;
  onDismiss?: () => void;
  /** ARIA role. Use "alert" for error messages (announced immediately),
   *  "status" (default) for non-urgent confirmations. */
  role?: 'status' | 'alert';
  tone?: 'default' | 'success' | 'error' | 'loading';
  placement?: 'bottom' | 'top';
}

const DEFAULT_TTL = 4000;
// Exit fade duration — kept in sync with the .od-toast.leaving CSS animation.
// The fade plays inside the TTL window (it begins at ttlMs - EXIT_MS) so the
// toast unmounts at exactly ttlMs. Auto-dismiss timing therefore matches the
// pre-fade contract: callers that rely on the toast being gone by ttlMs keep
// working, and the exit animation no longer extends the toast's lifetime.
const EXIT_MS = 160;

// A leading status glyph makes the toast's outcome readable at a glance:
// a check for confirmations (e.g. "Screenshot copied to clipboard"), a
// spinner while an action is in flight, and an alert for failures.
const TONE_ICON: Record<
  NonNullable<ToastProps['tone']>,
  'alert-triangle' | 'check' | 'spinner' | null
> = {
  default: null,
  success: 'check',
  error: 'alert-triangle',
  loading: 'spinner',
};

/** Existing callers inherit app-owned result lifetime without migrating their state. */
export function Toast(props: ToastProps) {
  const viewport = useContext(ToastViewportContext);
  const generatedKey = useId();
  const key = props.toastKey ?? generatedKey;
  const onDismiss = useRef(props.onDismiss);
  onDismiss.current = props.onDismiss;
  const globalResult = !!viewport && !props.code && (props.tone === 'success' || props.tone === 'error');
  const {
    message,
    tone,
    details,
    actionLabel,
    actionAriaLabel,
    actionIcon,
    onAction,
    className,
    role,
  } = props;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  useEffect(() => {
    if (!globalResult) return;
    notifyToast({ key, message, tone, details, actionLabel, actionAriaLabel, actionIcon, className, role,
      onAction: onAction ? () => onActionRef.current?.() : undefined,
      onDismiss: () => onDismiss.current?.(),
    });
  }, [globalResult, key, message, tone, details, actionLabel, actionAriaLabel, actionIcon, className, role, !!onAction]);
  return globalResult ? null : <ToastContent {...props} />;
}

export function ToastContent({
  message,
  className,
  details,
  actionLabel,
  actionAriaLabel,
  actionIcon,
  onAction,
  code,
  ttlMs = DEFAULT_TTL,
  onDismiss,
  tone = 'default',
  role = tone === 'error' ? 'alert' : 'status',
  placement = 'top',
}: ToastProps) {
  const t = useT();
  const viewport = useContext(ToastViewportContext);
  // When code is present the toast is a manual-action surface; never
  // auto-dismiss it out from under the user mid-copy.
  const effectiveTtl = code ? 0 : tone === 'success' || tone === 'error' ? DEFAULT_TTL : ttlMs;
  const [leaving, setLeaving] = useState(false);

  // Callers pass `onDismiss={() => setToast(null)}` — a fresh closure on every
  // parent render. If that closure sits in the auto-dismiss effect's dependency
  // array, any parent re-render (e.g. a ticking "running 8.6s" elapsed counter
  // during extraction) clears and re-arms the timers, so the deadline is pushed
  // forward forever and the toast NEVER auto-dismisses. Hold the latest callback
  // in a ref and key the timer effect only on the values that should actually
  // re-arm it (message/details/code/ttl), keeping a stable identity for the
  // timer so it counts down uninterrupted regardless of parent render churn.
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  // `hasDismiss` is a stable boolean: re-arm only when the callback appears or
  // disappears, not when its identity changes while staying defined.
  const hasDismiss = !!onDismiss;

  useEffect(() => {
    // Re-entrant: a new message reuses the same mounted toast, so clear any
    // prior leaving state before re-arming the timers.
    setLeaving(false);
    if (!hasDismiss || !Number.isFinite(effectiveTtl) || effectiveTtl <= 0) return;
    // Begin the fade-out EXIT_MS before the deadline so the exit animation
    // plays within the TTL window and onDismiss (which unmounts us) lands at
    // exactly effectiveTtl. Clamp the fade start to 0 for very short TTLs.
    const fadeAt = Math.max(0, effectiveTtl - EXIT_MS);
    const fadeId = window.setTimeout(() => setLeaving(true), fadeAt);
    const dismissId = window.setTimeout(() => onDismissRef.current?.(), effectiveTtl);
    return () => {
      window.clearTimeout(fadeId);
      window.clearTimeout(dismissId);
    };
  }, [message, details, code, effectiveTtl, hasDismiss]);

  const iconName = TONE_ICON[tone];

  // Animation is owned entirely by CSS (`.od-toast` `od-toast-in` on mount,
  // `.leaving` `od-toast-out` on exit). A previous motion/react `<motion.div>`
  // ran a SECOND entrance (opacity + scale 0.95→1) on top of the CSS keyframe,
  // which read as a "flash then grow" pop-in; worse, motion writes an inline
  // `transform`, clobbering the `translateX(-50%)` centering and leaving the
  // toast off-centre. Keep this a plain div so the CSS keyframes are the single
  // source of truth for both motion and centering.
  const content = (
    <div
      className={`od-toast tone-${tone} placement-${placement}${className ? ` ${className}` : ''}${leaving ? ' leaving' : ''}`}
      role={role}
      aria-live={role === 'alert' ? 'assertive' : 'polite'}
    >
      <div className="od-toast-body">
        {iconName ? (
          <span className="od-toast-icon" aria-hidden>
            <Icon name={iconName} size={14} />
          </span>
        ) : null}
        <div className="od-toast-message">{message}</div>
        {actionLabel && onAction ? (
          <button
            type="button"
            className="od-toast-action"
            onClick={onAction}
            aria-label={actionAriaLabel ?? actionLabel}
          >
            {actionIcon ? <Icon name={actionIcon} size={14} /> : actionLabel}
          </button>
        ) : null}
      </div>
      {details ? <div className="od-toast-details">{details}</div> : null}
      {code ? (
        <pre className="od-toast-code">{code}</pre>
      ) : null}
      {!code && onDismiss ? (
        <button
          type="button"
          className="od-toast-close"
          onClick={onDismiss}
          aria-label={t('common.dismiss')}
        >
          <Icon name="close" size={14} />
        </button>
      ) : null}
      {code && onDismiss ? (
        <button
          type="button"
          className="od-toast-dismiss"
          onClick={onDismiss}
          aria-label={t('common.dismiss')}
        >
          {t('common.dismiss')}
        </button>
      ) : null}
    </div>
  );
  return viewport ? createPortal(content, viewport) : content;
}
