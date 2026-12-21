import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@open-design/components';
import { Lock, LockOpen, Ruler, Trash2 } from 'lucide-react';
import { useT } from '../../i18n';
import { NumberBox } from '../ManualEditColorPicker';
import type { DrawingAids } from './drawing-aids';
import styles from './SvgEditor.module.css';
import css from './DrawingAids.module.css';

export type AidProps = { aids: DrawingAids; change: (next: DrawingAids) => void };

export function DrawingAidsMenu({ aids, change, host }: AidProps & { host: RefObject<HTMLDivElement> }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = popup.current, button = trigger.current, parent = host.current;
    if (!open || !menu || !button || !parent) return;
    const events = new AbortController();
    const opts = { signal: events.signal, capture: true };
    const position = () => {
      const rect = parent.getBoundingClientRect(), edge = button.getBoundingClientRect();
      menu.style.left = Math.max(8, Math.min(edge.right - rect.left - menu.offsetWidth, rect.width - menu.offsetWidth - 8)) + 'px';
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(parent);
    document.addEventListener('pointerdown', event => {
      if (!menu.contains(event.target as Node) && !button.contains(event.target as Node)) setOpen(false);
    }, opts);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setOpen(false);
      button.focus({ preventScroll: true });
    }, opts);
    return () => { events.abort(); observer.disconnect(); };
  }, [open, host]);

  function toggle(key: 'rulers' | 'grid' | 'gridSnap' | 'coordinates' | 'showGuides') {
    const label = t(`svgEditor.${key}`);
    return <label className={css.toggle} title={key === 'coordinates' ? t('svgEditor.coordsHelp') : undefined}>
      {label}
      <span className="toggle-switch toggle-switch-sm">
        <input type="checkbox" role="switch" aria-label={label} checked={aids[key]} onChange={event => {
          const checked = event.target.checked;
          const next = { ...aids, [key]: checked };
          if (key === 'gridSnap' && checked) next.grid = true;
          if (key === 'grid' && !checked) next.gridSnap = false;
          change(next);
        }}/>
        <span className="toggle-slider" aria-hidden="true"/>
      </span>
    </label>;
  }
  const label = t('svgEditor.drawingAids');
  return <>
    <Button ref={trigger} variant="ghost" size="icon" aria-label={label} title={label} aria-haspopup="dialog"
      aria-expanded={open} aria-pressed={open || aids.rulers || aids.grid || aids.coordinates || (aids.showGuides && !!aids.guides.length)}
      onClick={() => setOpen(!open)}><Ruler size={16}/></Button>
    {open && host.current && createPortal(<div className={css.menu} ref={popup} role="dialog" aria-label={label}
      onKeyDown={event => event.stopPropagation()}>
      <strong>{label}</strong>
      <div className={css.card}>
        {toggle('rulers')}
        {toggle('coordinates')}
      </div>
      <div className={css.card}>
        {toggle('grid')}
        {aids.grid && <div className={styles.field}><span>{t('svgEditor.gridStep')}</span>
          <NumberBox label={t('svgEditor.gridStep')} value={aids.spacing} min={.001} max={1e9} suffix=""
            change={spacing => change({ ...aids, spacing })}/>
        </div>}
        {toggle('gridSnap')}
      </div>
      <strong>{t('svgEditor.manualGuides')}</strong>
      {!!aids.guides.length && <div className={css.card}>
        {toggle('showGuides')}
        {aids.guides.map((guide, index) => {
          const label = t(guide.axis === 'x' ? 'svgEditor.guideX' : 'svgEditor.guideY', { value: index + 1 });
          const lock = t(guide.locked ? 'svgEditor.unlockGuide' : 'svgEditor.lockGuide');
          const update = (patch: Partial<typeof guide>) => change({ ...aids, guides: aids.guides.map(g => g === guide ? { ...g, ...patch } : g) });
          return <div className={styles.field} key={guide.id}>
            <span>{guide.axis.toUpperCase()}</span>
            <fieldset disabled={guide.locked}>
              <NumberBox label={label} suffix="" min={-1e12} max={1e12} value={guide.value} change={value => update({ value })}/>
            </fieldset>
            <Button size="icon" variant="ghost" title={lock} aria-label={lock} aria-pressed={guide.locked}
              onClick={() => update({ locked: !guide.locked })}>{guide.locked ? <Lock size={14}/> : <LockOpen size={14}/>}</Button>
            <Button size="icon" variant="ghost" disabled={guide.locked} aria-label={t('svgEditor.removeGuide')}
              title={t('svgEditor.removeGuide')} onClick={() => change({ ...aids, guides: aids.guides.filter(g => g !== guide) })}>
              <Trash2 size={14}/>
            </Button>
          </div>;
        })}
      </div>}
      <p>{t('svgEditor.guideHelp')} {t('svgEditor.snapHelp')}</p>
    </div>, host.current)}
  </>;
}
