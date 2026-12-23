import { useId, useLayoutEffect, useState, type ReactNode, type RefObject } from 'react';
import { Button, Input } from '@open-design/components';
import { Check, Maximize, Minus, Moon, Plus, Sun } from 'lucide-react';
import { useT } from '../i18n';
import { zoomLabel } from './canvas-zoom';
import styles from './CanvasZoomToolbar.module.css';

const presets = [10, 25, 50, 100, 200, 400, 800, 1600, 3200];

type Props = {
  scale: number;
  min: number;
  max: number;
  percentage: RefObject<HTMLInputElement>;
  zoomTo: (value: number | 'fit') => void;
};

export function CanvasZoomToolbar({ title, children, ...props }: Props & { title?: string; children?: ReactNode }) {
  const t = useT();
  const { scale, min, max, zoomTo } = props;
  return <div className={styles.footer} role="group" aria-label={t('svgEditor.canvasZoom')} title={title}>
    <Button size="icon" variant="ghost" aria-label={t('svgEditor.zoomOut')} disabled={scale <= min}
      onClick={() => zoomTo(scale / 1.25)}><Minus size={14}/></Button>
    <CanvasZoomField {...props}/>
    <Button size="icon" variant="ghost" aria-label={t('svgEditor.zoomIn')} disabled={scale >= max}
      onClick={() => zoomTo(scale * 1.25)}><Plus size={14}/></Button>
    <Button size="icon" variant="ghost" title={t('svgEditor.fit')} aria-label={t('svgEditor.fit')}
      onClick={() => zoomTo('fit')}><Maximize size={14}/></Button>
    {children && <><div className={styles.outputDivider}/>{children}</>}
  </div>;
}

export function PreviewBackgroundButton({ dark, toggle }: { dark: boolean; toggle: () => void }) {
  const t = useT();
  const label = t(dark ? 'svgEditor.lightBackground' : 'svgEditor.darkBackground');
  return <Button variant="ghost" size="icon" aria-label={label} title={label}
    onClick={toggle}>{dark ? <Sun size={14}/> : <Moon size={14}/>}</Button>;
}

function CanvasZoomField({ percentage, scale, zoomTo, min, max }: Props) {
  const t = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const label = zoomLabel(scale);
  useLayoutEffect(() => {
    if (percentage.current) percentage.current.value = label;
  }, [label, percentage]);
  const options = presets.filter(n => n / 100 >= min && n / 100 <= max).map(n => ({
    value: n / 100, label: n === 100 ? t('svgEditor.actualSize') : n + '%',
  }));
  function choose(value: number) {
    const input = percentage.current!;
    input.value = label;
    input.blur();
    zoomTo(value);
  }
  return <div className={styles.zoomField}>
    <Input ref={percentage} inputMode="decimal" role="combobox" aria-label={t('svgEditor.zoomPercent')}
      aria-expanded={open} aria-controls={open ? id : undefined} aria-autocomplete="none"
      aria-activedescendant={open && options[active] ? id + '-' + active : undefined} defaultValue={label}
      onFocus={event => event.currentTarget.select()}
      onClick={event => {
        event.currentTarget.select();
        setActive(-1);
        setOpen(!open && options.length > 0);
      }}
      onChange={() => { setActive(-1); setOpen(false); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || !['Enter', 'Escape', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (!options.length) return;
          const step = event.key === 'ArrowDown' ? 1 : -1;
          const next = active < 0 ? (step > 0 ? 0 : options.length - 1) : (active + step + options.length) % options.length;
          setOpen(true);
          setActive(next);
          requestAnimationFrame(() => document.getElementById(id + '-' + next)?.scrollIntoView({ block: 'nearest' }));
          return;
        }
        if (event.key === 'Enter' && open && options[active]) return choose(options[active]!.value);
        if (event.key === 'Escape') event.currentTarget.value = label;
        event.currentTarget.blur();
      }}
      onBlur={event => {
        setOpen(false);
        setActive(-1);
        const input = event.currentTarget;
        const text = input.value.trim();
        input.value = label;
        if (text === label || !/^(?:\d+\.?\d*|\.\d+)\s*[%％]?$/.test(text)) return;
        const percent = parseFloat(text);
        if (Number.isFinite(percent) && percent > 0) zoomTo(percent / 100);
      }}/>
    {open && <div id={id} role="listbox" aria-label={t('svgEditor.zoomPresets')}
      className={styles.zoomMenu + ' ' + styles.presetList} onMouseDown={event => event.preventDefault()}>
      {options.map(({ value, label }, i) => <Button key={value} id={id + '-' + i} role="option" variant="ghost"
        tabIndex={-1} aria-selected={value === scale} data-active={active === i || undefined}
        onClick={() => choose(value)}>
        <span>{label}</span>{value === scale && <Check size={14} aria-hidden="true"/>}
      </Button>)}
    </div>}
  </div>;
}
