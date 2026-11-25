import { Button, Input, Select } from '@open-design/components';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { RemixIcon } from '../components/RemixIcon';
import { variableBinding } from './source';
import styles from './PageEditPilot.module.css';

type Mode = 'direct' | 'variable' | 'auto' | 'fit' | 'fill';
type Choice = { name: string; value: string };
const dimensions = { auto: 'auto', fit: 'fit-content', fill: 'stretch' };

function VariablePicker({ label, selected, choices, onChange }: {
  label: string; selected?: string; choices: Choice[]; onChange: (name: string) => void;
}) {
  const t = useT();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<CSSProperties | null>(null);
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const filtered = choices.filter(choice => `${choice.name} ${choice.value}`.toLowerCase().includes(search));
  function close(focus = false) {
    setPosition(null);
    if (focus) trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!menu.current || !position) return;
    const bounds = menu.current.getBoundingClientRect();
    if (bounds.left < 8) {
      const right = Math.max(8, window.innerWidth - bounds.width - 8);
      if (right !== position.right) setPosition({ ...position, right });
    }
  }, [position, filtered.length]);
  useEffect(() => {
    if (!position) return;
    function outside(event: PointerEvent) {
      if (!menu.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close();
    }
    function dismiss() { close(); }
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', dismiss);
    };
  }, [position]);
  return <>
    <Button ref={trigger} className={styles.variableTrigger} aria-label={label} aria-expanded={!!position}
      aria-haspopup="dialog" aria-controls={position ? id : undefined}
      onClick={() => {
        if (position) { close(); return; }
        const bounds = trigger.current!.getBoundingClientRect();
        const spaceBelow = window.innerHeight - bounds.bottom;
        setQuery('');
        setPosition({
          right: Math.max(8, window.innerWidth - bounds.right),
          ...(spaceBelow >= 220 ? { top: bounds.bottom + 4 } : { bottom: window.innerHeight - bounds.top + 4 }),
        });
      }}>
      <span>{selected ?? t('pagePilot.chooseVariable')}</span><RemixIcon name="arrow-down-s-line" />
    </Button>
    {position && createPortal(
      <div id={id} ref={menu} style={position} role="dialog" aria-label={t('pagePilot.chooseVariable')} className={styles.variablePopup}
        onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}
        onKeyDown={event => {
          if (event.key === 'Escape') { event.stopPropagation(); close(true); }
          if (event.key === 'ArrowDown' && event.target instanceof HTMLInputElement) {
            event.preventDefault();
            menu.current?.querySelector('button')?.focus();
          }
        }}>
        <Input autoFocus type="search" value={query} aria-label={t('pagePilot.searchVariables')}
          placeholder={t('pagePilot.searchVariables')} onChange={event => setQuery(event.target.value)} />
        <div className={styles.variableOptions}>
          {filtered.length === 0 && <span className={styles.hint}>{t('pagePilot.noVariables')}</span>}
          {filtered.map(choice => <Button key={choice.name} variant="ghost" className={styles.variableOption}
            aria-pressed={choice.name === selected} onClick={() => { onChange(choice.name); close(true); }}>
            <span>{choice.name}</span><small>{choice.value}</small>
          </Button>)}
        </div>
      </div>, document.body,
    )}
  </>;
}

function hexColor(value: string) {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return '#000000';
  context.fillStyle = value;
  if (/^#[\da-f]{6}$/i.test(context.fillStyle)) return context.fillStyle;
  const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(context.fillStyle);
  return rgb ? '#' + rgb.slice(1, 4).map(channel => Number(channel).toString(16).padStart(2, '0')).join('') : '#000000';
}

export function ValueField({ label, value, resolved, choices, size, fill, color, changed, onChange, onReset }: {
  label: string; value: string; resolved?: string; choices: Choice[]; size?: boolean; fill?: string; color?: boolean;
  changed: boolean; onChange: (value: string) => boolean; onReset: () => void;
}) {
  const t = useT();
  const binding = variableBinding(value);
  const originalMode: Mode = binding ? 'variable' : !size ? 'direct' : value === 'auto' ? 'auto'
    : value === 'fit-content' ? 'fit' : fill && (value === fill || value === '100%') ? 'fill' : 'direct';
  const [requested, setRequested] = useState<Mode | null>(null);
  const mode = requested ?? originalMode;
  const directValue = originalMode === 'direct' ? value : resolved ?? '';
  const [input, setInput] = useState(directValue);
  const [invalid, setInvalid] = useState(false);
  const labels: Record<Mode, string> = {
    direct: t('pagePilot.direct'), variable: t('pagePilot.variable'), auto: t('pagePilot.auto'),
    fit: t('pagePilot.fit'), fill: t('pagePilot.fill'),
  };
  const modes: Mode[] = ['direct'];
  if (choices.length || binding || mode === 'variable') modes.push('variable');
  if (size) modes.push('auto', 'fit');
  if (fill) modes.push('fill');

  useEffect(() => {
    setInput(directValue);
    setRequested(null);
    setInvalid(false);
  }, [value, directValue]);

  function assign(next: string) {
    setInvalid(!onChange(next));
  }
  return <div className={styles.field}>
    <div className={styles.fieldHeading}>
      <span>{label}</span>
      {(changed || mode !== originalMode) && <Button type="button" variant="link-text" className={styles.reset}
        onClick={() => { if (changed) onReset(); setRequested(null); setInput(directValue); setInvalid(false); }}>
        {t('pagePilot.restore')}
      </Button>}
    </div>
    <div className={styles.valueRow} data-mode={mode}>
      <Select aria-label={t('pagePilot.valueMode', { label })} value={mode} onChange={event => {
        const selected = event.target.value as Mode;
        setInvalid(false);
        if (selected === 'direct' || selected === 'variable') setRequested(selected);
        else assign(selected === 'fill' ? fill ?? dimensions.fill : dimensions[selected]);
      }}>
        {modes.map(choice => <option key={choice} value={choice}>{labels[choice]}</option>)}
      </Select>
      {mode === 'variable' ? <VariablePicker label={label} selected={binding?.[1]} choices={choices} onChange={name => {
        assign(`var(${name}${binding?.[2] ? ', ' + binding[2] : ''})`);
      }} /> : mode === 'direct' ? <div className={color ? styles.colorControl : styles.inputControl}>
        {color && <span className={styles.colorSwatch} style={{ backgroundColor: input || resolved }}>
          <input type="color" aria-label={t('pagePilot.colorPicker', { label })}
            value={hexColor(input || resolved || '')} onChange={event => { setInput(event.target.value); assign(event.target.value); }} />
        </span>}
        <Input value={input} aria-label={label} aria-invalid={invalid} spellCheck={false}
          onChange={event => { setInput(event.target.value); setInvalid(false); }}
          onBlur={() => {
            const next = input.trim();
            if (variableBinding(next)) setInvalid(true);
            else if (next !== directValue) assign(next);
          }}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
      </div> : <output className={styles.computed} aria-label={label}>{resolved}</output>}
    </div>
    {mode === 'direct' && /^(?:clamp|calc|min|max)\(/i.test(value) && resolved && resolved !== value
      && <span className={styles.hint}>{t('pagePilot.resolvedValue', { value: resolved })}</span>}
    {invalid && <span role="alert" className={styles.error}>{t('feedback.styleInvalid')}</span>}
  </div>;
}
