import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@open-design/components';
import { useT } from '../../i18n';
import { GuideClose, stepKeys } from './VueGuide';
import styles from './VueGuide.module.css';

type Target = [selector: string, title: string, description: ReactNode, next?: string | (() => void)];

interface ProgressProps {
  step: number;
  close: () => void;
}

export function GuideProgress({ step, close, onNext }: ProgressProps & { onNext?: () => void }) {
  const t = useT();
  return <>
    <div className={styles.footer}>
      <span className={styles.progress} data-guide-progress="" role="progressbar" aria-label={t(stepKeys[step - 1]!)}
        aria-valuemin={1} aria-valuemax={stepKeys.length} aria-valuenow={step}>
        {step} / {stepKeys.length}
      </span>
      <Button className={styles.next} disabled={!onNext} onClick={onNext}>
        {t('nextStep.title')}
      </Button>
    </div>
    <GuideClose close={close} />
  </>;
}

// Only the hint adapts to available space. Keep the real dialog centered
// and measure the entire panel even when the ring highlights one action.
function placeHint(target: HTMLElement, panel: HTMLElement, bubble: HTMLElement) {
  const { innerHeight: height, innerWidth: width } = window;
  const bounds = panel.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const modal = panel.hasAttribute('data-dialog-surface');
  const gap = 12;
  const sideSpace = Math.floor(Math.max(bounds.left, width - bounds.right)) - gap - 12;
  const compact = modal && sideSpace < 224;
  const tools = panel.matches('[data-composer-surface="project"]');
  bubble.toggleAttribute('data-compact', compact);
  bubble.style.maxWidth = (modal || tools) && sideSpace >= 224 ? sideSpace + 'px' : '';
  const w = bubble.offsetWidth;
  const h = bubble.offsetHeight;
  const center = Math.max(12, Math.min(width - w - 12, rect.left + (rect.width - w) / 2));
  const top = Math.max(52, Math.min(height - h - 12, rect.top + (rect.height - h) / 2));
  // Compare the clear distance from the actual highlight to each free edge.
  // The panel itself is never moved to make room for a hint.
  const sides = [
    { x: bounds.right + gap, y: top, distance: bounds.right - rect.right },
    { x: bounds.left - w - gap, y: top, distance: rect.left - bounds.left },
    { x: center, y: bounds.bottom + gap, distance: bounds.bottom - rect.bottom },
    { x: center, y: bounds.top - h - gap, distance: rect.top - bounds.top },
  ];
  const nearest = sides.filter(({ x, y }) => x >= 12 && x + w <= width - 12 && y >= 48 && y + h <= height - 12)
    .sort((a, b) => a.distance - b.distance)[0];
  const x = nearest?.x ?? center;
  let y = nearest?.y ?? Math.max(48, bounds.top - h - gap);
  if (compact) {
    y = bounds.bottom + Math.max(4, Math.min(gap, (height - bounds.bottom - h) / 2));
  }
  Object.assign(bubble.style, { top: y + 'px', left: x + 'px' });
  return rect;
}

// Portaled pickers and menus have their own layout and mount timing. Observe
// only the lesson host so controls in the suspended workspace never match.
export function Spotlight({ host, targets, step, close, allow }: ProgressProps & {
  host: HTMLElement;
  targets: Target[];
  allow?: string;
}) {
  const [index, setIndex] = useState(0);
  const [action, setAction] = useState<HTMLElement | null>(null);
  const ring = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLElement>(null);
  const current = targets[index] ?? targets[0]!;
  useLayoutEffect(() => {
    const frame = ring.current!;
    const bubble = tip.current!;
    let target: HTMLElement | null = null;
    let panel: HTMLElement | null = null;
    // Keep review tabs and result cards reachable alongside the highlighted action.
    // Restore all siblings on transitions, including when a popover unmounts.
    const blocked = new Set<HTMLElement>();
    const restore = () => {
      blocked.forEach(el => el.removeAttribute('inert'));
      blocked.clear();
    };
    const isolate = (el: HTMLElement) => {
      restore();
      const active = [el];
      if (allow && !el.closest('[role="menu"]')) active.push(...host.querySelectorAll<HTMLElement>(allow));
      for (const root of active) {
        for (let node = root; node !== host && node.parentElement; node = node.parentElement) {
          for (const sibling of node.parentElement.children) {
            if (!(sibling instanceof HTMLElement) || sibling === frame || sibling === bubble
              || sibling.hasAttribute('inert') || active.some(item => sibling.contains(item))) continue;
            sibling.setAttribute('inert', '');
            blocked.add(sibling);
          }
        }
      }
    };
    const position = () => {
      if (!target || !panel) return;
      const rect = placeHint(target, panel, bubble);
      Object.assign(frame.style, {
        top: rect.top - 4 + 'px', left: rect.left - 4 + 'px',
        width: rect.width + 8 + 'px', height: rect.height + 8 + 'px',
      });
    };
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position);
    resize?.observe(bubble);
    const update = () => {
      for (const [i, [selector, , , next]] of targets.entries()) {
        const el = host.querySelector<HTMLElement>(selector);
        if (!el) continue;
        // Informational targets use a callback so Next never clicks a read-only status.
        const control = typeof next === 'string' ? el.querySelector<HTMLElement>(next) : el;
        setAction(control?.matches(':disabled, [aria-disabled="true"]') ? null : control);
        if (target !== el) {
          if (target) resize?.unobserve(target);
          if (panel) resize?.unobserve(panel);
          target = el;
          panel = el.closest<HTMLElement>('[data-dialog-surface], [role="menu"], [role="dialog"], .viewer-toolbar, [data-composer-surface]') ?? el;
          frame.toggleAttribute('data-show-design', panel.matches('.viewer-toolbar, [data-composer-surface="project"]'));
          // Show the whole section while keeping its commands inactive during a status explanation.
          const interactive = typeof next === 'function'
            ? el.querySelector<HTMLElement>('[role="status"]')
            : el.closest<HTMLElement>('[data-present-share-dialog]');
          isolate(interactive ?? el);
          resize?.observe(panel);
          resize?.observe(el);
          setIndex(i);
        }
        position();
        return;
      }
      setAction(null);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(host, { childList: true, subtree: true, attributeFilter: ['disabled', 'aria-disabled'] });
    const raf = requestAnimationFrame(update);
    window.addEventListener('resize', position);
    host.addEventListener('animationend', position);
    host.addEventListener('scroll', position, true);
    return () => {
      restore();
      observer.disconnect();
      resize?.disconnect();
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', position);
      host.removeEventListener('animationend', position);
      host.removeEventListener('scroll', position, true);
    };
  }, [host, targets, allow]);
  const next = current[3];
  const onNext = typeof next === 'function' ? next : () => action?.click();
  return <>
    <div ref={ring} className={styles.ring} />
    {/* Keep document-level outside-press handlers from moving the close button before its click. */}
    <aside ref={tip} className={styles.tip} data-guide-tip="" role="status"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}>
      <strong>{current[1]}</strong>
      <div className={styles.description}>{current[2]}</div>
      <GuideProgress step={step} close={close} onNext={action ? onNext : undefined} />
    </aside>
  </>;
}
