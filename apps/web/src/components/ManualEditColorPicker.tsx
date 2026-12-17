import { useMemo, useState, type CSSProperties, type PointerEvent } from 'react';
import { colorText, parseColor, type Color, type ColorFormat } from '../edit-mode/color';
import { clamp } from '../edit-mode/fill';
import { useT } from '../i18n';
import { ManualEditSelect } from './ManualEditSelect';
import css from './ManualEditColor.module.css';

const presets = ['#000000', '#ffffff', '#6b7280', '#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];

export function ColorPicker({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useT();
  const [format, setFormat] = useState<ColorFormat>('HEX');
  const [draft, setDraft] = useState<string>();
  // Keep hue on gray/black, and don't round-trip the pointer through HEX on
  // every movement. External edits and selection changes still take priority.
  const [last, setLast] = useState<{ text: string; color: Color }>();
  const color = useMemo(() => last?.text === value ? last.color
    : parseColor(value) ?? { h: 0, s: 0, v: 0, a: 1 }, [value, last]);
  const opaque = colorText({ ...color, a: 1 }, 'HEX');
  function change(part: Partial<Color>) {
    const next = { ...color, ...part };
    const text = colorText(next, format);
    setLast({ text, color: next });
    setDraft(undefined);
    onChange(text);
  }
  function pick(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    change({ s: clamp((event.clientX - rect.left) * 100 / rect.width),
      v: clamp(100 - (event.clientY - rect.top) * 100 / rect.height) });
  }
  function commit(text: string) {
    setDraft(undefined);
    const trimmed = text.trim();
    const next = /^[\da-f]{3,4}$|^[\da-f]{6}$|^[\da-f]{8}$/i.test(trimmed) ? '#' + trimmed : trimmed;
    if (next && CSS.supports('color', next) && !/var\(|[;{}<>]/i.test(next) && next !== colorText(color, format)) onChange(next);
  }
  return <div className={css.picker} style={{ '--picker-ink': opaque, '--picker-hue': 'hsl(' + color.h + ' 100% 50%)' } as CSSProperties}>
    <div className={css.plane} role="slider" tabIndex={0} aria-label={t('manualEdit.satValue')}
      aria-valuenow={Math.round(color.s)} aria-valuetext={Math.round(color.s) + '%, ' + Math.round(color.v) + '%'}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        pick(event);
      }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event); }}
      onKeyDown={event => {
        const step = event.shiftKey ? 10 : 1;
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') change({ v: clamp(color.v + (event.key === 'ArrowUp' ? step : -step)) });
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') change({ s: clamp(color.s + (event.key === 'ArrowRight' ? step : -step)) });
        else return;
        event.preventDefault();
      }}>
      <i style={{ left: color.s + '%', top: 100 - color.v + '%' }} />
    </div>
    <div className={css.sliders}>
      <span className={css.sample}><i style={{ background: colorText(color, 'RGB') }} /></span>
      <input type="range" aria-label={t('manualEdit.hue')} className={css.hue} min="0" max="360" value={color.h}
        onChange={event => change({ h: event.target.valueAsNumber })} />
      <input type="range" aria-label={t('manualEdit.opacity')} className={css.alpha} min="0" max="100" value={Math.round(color.a * 100)}
        onChange={event => change({ a: event.target.valueAsNumber / 100 })} />
    </div>
    <div className={css.channels}>
      <ManualEditSelect value={format} aria-label={t('manualEdit.colorFormat')}
        onChange={event => { setDraft(undefined); setFormat(event.currentTarget.value as ColorFormat); }}>
        {(['HEX', 'RGB', 'HSL'] as const).map(f => <option key={f}>{f}</option>)}
      </ManualEditSelect>
      <input aria-label={t('manualEdit.colorValue')} className={css.text} spellCheck={false}
        value={draft ?? colorText(color, format)} onChange={event => setDraft(event.target.value)}
        onBlur={() => { if (draft !== undefined) commit(draft); }}
        onKeyDown={event => {
          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
        }} />
      <NumberBox label={t('manualEdit.opacity')} value={Math.round(color.a * 100)} suffix="%" change={a => change({ a: a / 100 })} />
    </div>
    <div className={css.palette}>
      {presets.map(hex => <button key={hex} type="button" aria-label={hex} title={hex}
        style={{ background: hex }} onClick={() => { setDraft(undefined); onChange(hex); }} />)}
    </div>
  </div>;
}

export function NumberBox({ label, value, suffix, change, min = 0, max = 100 }: {
  label: string; value: number; suffix: string; change: (value: number) => void; min?: number; max?: number;
}) {
  const [draft, setDraft] = useState<string>();
  return <label className={css.number}>
    <input type="number" aria-label={label} min={min} max={max} step="any" value={draft ?? value}
      onChange={event => {
        setDraft(event.target.value);
        const n = event.target.valueAsNumber;
        if (Number.isFinite(n) && n >= min && n <= max) change(n);
      }}
      onBlur={() => setDraft(undefined)}
      onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />
    <span>{suffix}</span>
  </label>;
}
