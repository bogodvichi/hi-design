import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ManualEditStyles } from '../edit-mode/types';
import { boundVariable, compatibleValue, type EditVariable } from '../edit-mode/variables';
import { useT } from '../i18n';
import { Icon } from './Icon';
import css from './ManualEditControls.module.css';
import panelStyles from './ManualEditPanel.module.css';

type Field = keyof ManualEditStyles;

export const Variables = createContext<{
  values: EditVariable[];
  open: (key: Field, button: HTMLButtonElement) => void;
  active?: Field;
} | null>(null);

export function VariableButton({ field, value }: { field?: Field; value: string }) {
  const context = useContext(Variables);
  const t = useT();
  const values = context?.values;
  const available = useMemo(() => field && values?.some(item => compatibleValue(field, item.value)), [field, values]);
  if (!field || !context) return null;
  const binding = boundVariable(value);
  if (!binding && !available) return null;
  const title = binding ? t('manualEdit.bindVariable') + ' · ' + binding : t('manualEdit.bindVariable');
  return (
    <button type="button" className={css.variable} data-variable-field={field}
      data-bound={!!binding} aria-expanded={context.active === field} aria-label={title} title={title}
      onClick={event => {
        event.preventDefault();
        context.open(field, event.currentTarget);
      }}>
      <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M8 1 15 8 8 15 1 8Z" /><circle cx="8" cy="8" r="2" fill={binding ? 'currentColor' : 'none'} />
      </svg>
    </button>
  );
}

export function useVariablePreview(value: string) {
  const context = useContext(Variables);
  const name = boundVariable(value);
  return name ? context?.values.find(item => !item.source && item.name === name)?.value : value;
}

const EDITOR_SWATCH_COLORS = [
  '#000000',
  '#ffffff',
  '#374151',
  '#ef4444',
  '#f97316',
  '#f59e0b',
  '#84cc16',
  '#22c55e',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
] as const;

export function UnitRow({ field, label, value, onChange, unit, disabled, placeholder, onFocus, axis }: {
  field?: keyof ManualEditStyles;
  label: string; value: string; onChange: (v: string) => void;
  unit: 'px' | '' | 'raw'; disabled?: boolean; placeholder?: string; onFocus?: () => void; axis?: boolean;
}) {
  const t = useT();
  const id = useId();
  const display = unit === 'px' ? stripPxUnit(value) : value;
  const hint = unit === 'px' ? stripPxUnit(placeholder ?? '') : placeholder;
  const current = display || hint || '';
  const suffix = unit === 'raw' ? /^-?(?:\d+\.?\d*|\.\d+)([a-z%]*)$/i.exec(current)?.[1] ?? ''
    : field === 'lineHeight' && current.endsWith('px') ? 'px'
    : (field === 'width' || field === 'height') && current.endsWith('%') ? '%' : '';
  const number = suffix ? current.slice(0, -suffix.length) : current;
  const step = unit === 'raw'
    ? (suffix === 'px' || suffix === '%' || (!suffix && Number.isInteger(Number(number))) ? 1 : 0.1)
    : unit === 'px' || suffix ? 1 : 0.1;
  const canStep = !disabled && isNumericInput(number);
  const valueFromDisplay = (raw: string) => {
    const trimmed = raw.trim();
    if (unit === 'px' && trimmed && isNumericInput(trimmed)) return `${trimmed}px`;
    if (unit === 'px' && /^-?\d+(\.\d+)?px$/i.test(trimmed)) return trimmed.toLowerCase();
    return raw;
  };
  const handle = (raw: string) => {
    const next = valueFromDisplay(raw);
    if (next !== value) onChange(next);
  };
  const buttons = ([-1, 1] as const).map(direction => {
    const next = canStep ? formatSteppedNumber(Number(number) + direction * step, number, step) : '';
    const limited = (field === 'opacity' && (Number(next) < 0 || Number(next) > 1))
      || (field === 'lineHeight' && Number(next) <= 0);
    const name = t(direction < 0 ? 'manualEdit.decrease' : 'manualEdit.increase', { label });
    return (
      <button key={direction} type="button" className="cc-step" disabled={!canStep || limited}
        aria-label={name} title={name} onClick={() => onChange(valueFromDisplay(next + suffix))}>
        <Icon name={direction < 0 ? 'minus' : 'plus'} size={18} />
      </button>
    );
  });
  return (
    <div className={axis ? 'cc-row cc-quad-cell' : 'cc-row'}>
      <label htmlFor={id} className={axis ? 'cc-label cc-quad-axis' : 'cc-label'}>{label}</label>
      <VariableButton field={disabled ? undefined : field} value={value} />
      <span className="cc-value">
        <input id={id} value={display} title={display || hint} placeholder={hint ?? ''} disabled={disabled} onFocus={onFocus}
          onChange={(e) => onChange(valueFromDisplay(e.currentTarget.value))} onBlur={(e) => handle(e.currentTarget.value)} />
        <span className={panelStyles.steps}>{buttons}</span>
      </span>
    </div>
  );
}

export function ColorRow({ field, label, value, placeholder, onChange, onFocus }: {
  field?: keyof ManualEditStyles;
  label: string; value: string; placeholder?: string; onChange: (v: string) => void; onFocus?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement | null>(null);
  const id = useId();
  const t = useT();
  const preview = useVariablePreview(value);
  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (!ref.current) return;
      if (ref.current.contains(event.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);
  return (
    <div className="cc-row">
      <label className="cc-label" htmlFor={id}>{label}</label>
      <VariableButton field={field} value={value} />
      <span className="cc-value cc-color" ref={ref}>
        <button type="button" className="cc-swatch" style={{ backgroundColor: preview || 'transparent' }}
          onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={t('manualEdit.pickColor', { label })} />
        <input id={id} value={value} title={value || placeholder} placeholder={placeholder || '#000000'}
          onChange={(e) => { setOpen(false); onChange(e.currentTarget.value); }} onFocus={() => { setOpen(true); onFocus?.(); }} />
        {open ? (
          <div className="cc-color-popover">
            <div className="cc-color-grid">
              {EDITOR_SWATCH_COLORS.map((hex) => (
                <button key={hex} type="button" className="cc-color-tile" style={{ background: hex }}
                  onClick={() => { onChange(hex); setOpen(false); }} aria-label={hex} />
              ))}
            </div>
            <input type="color" className="cc-color-native" value={normalizeColorForPicker(preview ?? value)}
              onChange={(e) => onChange(e.currentTarget.value)} />
          </div>
        ) : null}
      </span>
    </div>
  );
}

export function stripPxUnit(value: string): string {
  const match = value.trim().match(/^(-?\d+(?:\.\d+)?)px$/i);
  return match?.[1] ?? value;
}

function isNumericInput(value: string): boolean {
  return /^-?\d+(\.\d+)?$/.test(value.trim());
}

function formatSteppedNumber(value: number, current: string, step: number): string {
  const decimals = Math.max(decimalPlaces(current), decimalPlaces(String(step)));
  return decimals > 0
    ? value.toFixed(Math.min(decimals, 100)).replace(/\.?0+$/, '')
    : String(Math.round(value));
}

function decimalPlaces(value: string): number {
  const match = value.match(/\.(\d+)/);
  return match?.[1]?.length ?? 0;
}

function normalizeColorForPicker(value: string): string {
  const trimmed = value.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) {
    if (trimmed.length === 4) {
      const r = trimmed[1]!, g = trimmed[2]!, b = trimmed[3]!;
      return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
    }
    return trimmed.toLowerCase();
  }
  const match = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (match) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
    return `#${toHex(match[1]!)}${toHex(match[2]!)}${toHex(match[3]!)}`;
  }
  return '#000000';
}
