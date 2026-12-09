'use client';

import { useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@open-design/components';

import { Icon } from './Icon';
import type { IconName } from './Icon';
import { useT } from '../i18n';
import { notifyToast, ToastViewportContext } from './toast-context';

interface ToastAction {
  label: string;
  ariaLabel?: string;
  onClick: () => void;
}

export interface ToastProps {
  message: string;
  /** Stable operation identity so retries replace results across remounts. */
  toastKey?: string;
  className?: string;
  /** Legacy diagnostic metadata. The Toast displays only its main message. */
  details?: string | null;
  actionLabel?: string | null;
  actionAriaLabel?: string;
  onAction?: () => void;
  /** When supplied, replaces the single-action props. */
  actions?: readonly ToastAction[];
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
  local?: boolean;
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
  IconName
> = {
  default: 'info',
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
  const globalResult = !!viewport && !props.local && !props.code && (props.tone === 'success' || props.tone === 'error');
  const {
    message,
    tone,
    actionLabel,
    actionAriaLabel,
    onAction,
    actions,
    className,
    role,
  } = props;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const actionLabels = actions && JSON.stringify(actions.map(({ label, ariaLabel }) => [label, ariaLabel]));
  useEffect(() => {
    if (!globalResult) return;
    notifyToast({ key, message, tone, actionLabel, actionAriaLabel, className, role,
      onAction: onAction ? () => onActionRef.current?.() : undefined,
      actions: actionsRef.current?.map(({ label, ariaLabel }, index) => ({
        label,
        ariaLabel,
        onClick: () => actionsRef.current?.[index]?.onClick(),
      })),
      onDismiss: () => onDismiss.current?.(),
    });
  }, [globalResult, key, message, tone, actionLabel, actionAriaLabel, actionLabels, className, role, !!onAction]);
  return globalResult ? null : <ToastContent {...props} />;
}

export function ToastContent({
  message,
  className,
  actionLabel,
  actionAriaLabel,
  onAction,
  actions,
  code,
  ttlMs = DEFAULT_TTL,
  onDismiss,
  tone = 'default',
  role = tone === 'error' ? 'alert' : 'status',
  placement = 'top',
  local = false,
}: ToastProps) {
  const t = useT();
  const viewport = useContext(ToastViewportContext);
  // When code is present the toast is a manual-action surface; never
  // auto-dismiss it out from under the user mid-copy.
  const effectiveTtl = code ? 0 : tone === 'success' || tone === 'error' ? DEFAULT_TTL : ttlMs;
  const [leaving, setLeaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const textId = useId();
  const frameRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const toastRef = useRef<HTMLDivElement>(null);
  const singleActionLabel = actions?.length === 1 ? actions[0]?.label : actions ? null : actionLabel;

  useEffect(() => setExpanded(false), [message, code]);

  useEffect(() => {
    const frame = frameRef.current;
    const text = textRef.current;
    if (!frame || !text) return;
    const measure = () => {
      const stackedAction = singleActionLabel
        ? toastRef.current?.querySelector('.od-toast-actions .od-toast-action')
        : null;
      const reserved = stackedAction ? stackedAction.getBoundingClientRect().width + 8 : 0;
      if (!frame.clientWidth) return;
      const width = Math.max(1, frame.clientWidth - reserved);
      // Measure at the full text width before reserving space for “More”.
      const probe = text.cloneNode(true) as HTMLDivElement;
      probe.removeAttribute('id');
      probe.setAttribute('aria-hidden', 'true');
      probe.classList.remove('od-toast-text-clamped');
      Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: width + 'px' });
      frame.appendChild(probe);
      setOverflow(probe.offsetHeight > 40);
      probe.remove();
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [message, singleActionLabel]);

  const canExpand = overflow || !!code;
  const businessActions = actions ?? (actionLabel && onAction
    ? [{ label: actionLabel, ariaLabel: actionAriaLabel, onClick: onAction }]
    : []);
  const showDisclosure = canExpand || expanded;
  const useActionRow = businessActions.length > 1 || (businessActions.length > 0 && showDisclosure);
  const disclosureButton = showDisclosure ? (
    <Button
      variant="link-text"
      className="od-toast-more"
      aria-expanded={expanded}
      aria-controls={textId}
      onClick={() => setExpanded((current) => !current)}
    >
      {t(expanded ? 'common.showLess' : 'common.showMore')}
    </Button>
  ) : null;
  const actionButtons = businessActions.map(({ label, ariaLabel, onClick }, index) => (
    <Button
      key={index}
      variant="link-text"
      className="od-toast-action"
      onClick={onClick}
      aria-label={ariaLabel ?? label}
    >
      {label}
    </Button>
  ));

  // Callers pass `onDismiss={() => setToast(null)}` — a fresh closure on every
  // parent render. If that closure sits in the auto-dismiss effect's dependency
  // array, any parent re-render (e.g. a ticking "running 8.6s" elapsed counter
  // during extraction) clears and re-arms the timers, so the deadline is pushed
  // forward forever and the toast NEVER auto-dismisses. Hold the latest callback
  // in a ref and key the timer effect only on the values that should actually
  // re-arm it (message/code/ttl), keeping a stable identity for the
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
    if (expanded || !hasDismiss || !Number.isFinite(effectiveTtl) || effectiveTtl <= 0) return;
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
  }, [message, code, effectiveTtl, hasDismiss, expanded]);

  // Animation is owned entirely by CSS (`.od-toast` `od-toast-in` on mount,
  // `.leaving` `od-toast-out` on exit). A previous motion/react `<motion.div>`
  // ran a SECOND entrance (opacity + scale 0.95→1) on top of the CSS keyframe,
  // which read as a "flash then grow" pop-in; worse, motion writes an inline
  // `transform`, clobbering the `translateX(-50%)` centering and leaving the
  // toast off-centre. Keep this a plain div so the CSS keyframes are the single
  // source of truth for both motion and centering.
  const content = (
    <div
      ref={toastRef}
      className={`od-toast tone-${tone} placement-${placement}${className ? ` ${className}` : ''}${leaving ? ' leaving' : ''}`}
      role={role}
      aria-live={role === 'alert' ? 'assertive' : 'polite'}
    >
      <div className="od-toast-body">
        <span className="od-toast-icon" aria-hidden>
          <Icon name={TONE_ICON[tone]} size={14} />
        </span>
        <div className="od-toast-text-frame" ref={frameRef}>
          <div className="od-toast-text-row">
            <div
              id={textId}
              ref={textRef}
              className={expanded ? 'od-toast-text' : 'od-toast-text od-toast-text-clamped'}
            >
              <div className="od-toast-message">{message}</div>
              {expanded && code ? <pre className="od-toast-code">{code}</pre> : null}
            </div>
            {useActionRow ? null : disclosureButton}
          </div>
        </div>
        {useActionRow ? null : actionButtons}
        {onDismiss ? (
          <button type="button" className="od-toast-close" onClick={onDismiss} aria-label={t('common.dismiss')}>
            <Icon name="close" size={14} />
          </button>
        ) : null}
      </div>
      {useActionRow ? (
        <div className="od-toast-actions">
          {disclosureButton}
          {actionButtons}
        </div>
      ) : null}
    </div>
  );
  return viewport && !local ? createPortal(content, viewport) : content;
}
