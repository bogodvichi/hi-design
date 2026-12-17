import { createContext, useContext, useId, useMemo } from 'react';
import type { ManualEditStyles } from '../edit-mode/types';
import { boundVariable, type EditVariable } from '../edit-mode/variables';
import { acceptsVariable } from '../edit-mode/fill';
import { useT } from '../i18n';
import { Icon } from './Icon';
import css from './ManualEditControls.module.css';
import panelStyles from './ManualEditPanel.module.css';

type Field = keyof ManualEditStyles;

export const Variables = createContext<{
  values: EditVariable[];
  open: (key: Field, button: HTMLButtonElement) => void;
  active?: Field;
  configure?: (name: string) => void;
} | null>(null);

export function VariableButton({ field, value }: { field?: Field; value: string }) {
  const context = useContext(Variables);
  const t = useT();
  const values = context?.values;
  const available = useMemo(() => field && values?.some(item => acceptsVariable(field, item.value)), [field, values]);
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
