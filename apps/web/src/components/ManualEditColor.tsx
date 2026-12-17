import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { colorText, parseColor } from '../edit-mode/color';
import { clamp, degrees, gradientDefinition, gradientText, parseGradient, radialGeometry, rounded, stopOffsets, type Gradient } from '../edit-mode/fill';
import type { ManualEditStyles } from '../edit-mode/types';
import { boundVariable, compatibleValue, type EditVariable } from '../edit-mode/variables';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { ColorPicker, NumberBox } from './ManualEditColorPicker';
import { VariableButton, Variables } from './ManualEditFields';
import { ManualEditPopover, VariableOptions } from './ManualEditPopover';
import css from './ManualEditColor.module.css';

type Paint = { value: string; image: string };
type Mode = 'solid' | Gradient['kind'];
type ModeMemory = Partial<Record<Mode, { raw: string; selected: number }>>;
export const PaintPreview = createContext<{
  key: string;
  preview: (styles: Partial<ManualEditStyles> | null) => void;
  flush?: () => void;
} | null>(null);

type RowProps = {
  field?: keyof ManualEditStyles;
  label: string;
  value: string;
  placeholder?: string;
  onChange: (v: string) => void;
  onFocus?: () => void;
  image?: string;
  stopVariables?: EditVariable[];
  onFill?: (patch: Partial<ManualEditStyles>) => void;
};

export function ColorRow({ field, label, value: savedValue, placeholder, onChange, onFocus, image: savedImage = '', onFill, stopVariables }: RowProps) {
  const id = useId();
  const t = useT();
  const [popup, setPopup] = useState<{ button: HTMLButtonElement; anchor: DOMRect } | null>(null);
  const host = useContext(PaintPreview);
  const canvas = stopVariables ? null : host;
  const [draft, setDraft] = useState<Paint | null>(null);
  const session = useRef<{ original: Paint; current: Paint; close: () => void } | null>(null);
  const memory = useRef<ModeMemory>({});
  const value = draft?.value ?? savedValue;
  const image = draft?.image ?? savedImage;
  const variables = useContext(Variables);
  const values = stopVariables ?? variables?.values;
  const live = useMemo(() => new Map(values?.filter(item => !item.source).map(item => [item.name, item])), [values]);
  function resolve(raw: string) {
    const name = boundVariable(raw);
    if (!name) return raw;
    const fallback = /^var\(\s*--[^,]+,\s*(.+)\)$/s.exec(raw)?.[1];
    return live.get(name)?.value ?? fallback ?? '';
  }
  const hasImage = !!image && image !== 'none';
  const gradient = hasImage ? parseGradient(gradientDefinition(image, live)) : null;
  const preview = gradient ? gradientText(gradient, resolve) : resolve(value);
  const unsupported = hasImage && !gradient;
  const typeLabel = gradient ? t(gradient.kind === 'linear' ? 'manualEdit.linear' : 'manualEdit.radial') : t('manualEdit.complexFill');
  const title = unsupported ? t('manualEdit.preserveFill') : image && hasImage ? image : value || placeholder;
  function changes(original: Paint, next: Paint): Partial<ManualEditStyles> {
    if (next.image && next.image !== 'none') {
      return next.image === original.image ? {} : { backgroundImage: next.image };
    }
    const clearImage = !!original.image && original.image !== 'none';
    return {
      ...(clearImage && { backgroundImage: 'none' }),
      ...((clearImage || next.value !== original.value) && { [field ?? 'backgroundColor']: next.value }),
    };
  }
  function adjust(next: Paint) {
    const edit = session.current;
    if (!edit) return;
    edit.current = next;
    setDraft(next);
    canvas?.preview(changes(edit.original, next));
  }
  function close() {
    session.current?.close();
    setDraft(null);
    setPopup(null);
  }
  useLayoutEffect(() => {
    memory.current = {};
    setDraft(null);
    setPopup(null);
    return () => session.current?.close();
  }, [canvas?.key]);
  const toggle = (element: HTMLButtonElement) => {
    if (unsupported) return;
    if (popup) return close();
    if (!hasImage) onFocus?.();
    const original = { value, image };
    canvas?.flush?.();
    session.current = {
      original, current: original,
      close() {
        const edit = session.current;
        session.current = null;
        if (!edit || edit.current === original) return;
        canvas?.preview(null);
        const patch = changes(original, edit.current);
        if (!Object.keys(patch).length) return;
        if (onFill) onFill(patch);
        else onChange(edit.current.value);
        canvas?.flush?.();
      },
    };
    setPopup({ button: element, anchor: element.closest('.cc-row')!.getBoundingClientRect() });
  };
  return <div className="cc-row">
    <label className="cc-label" htmlFor={id}>{label}</label>
    {field && !unsupported && <VariableButton field={hasImage ? 'backgroundImage' : field} value={hasImage ? image : value} />}
    <span className="cc-value cc-color">
      <button type="button" className="cc-swatch" title={title} disabled={unsupported}
        style={gradient ? { backgroundImage: preview } : { backgroundColor: unsupported ? undefined : preview || 'transparent' }}
        onClick={event => toggle(event.currentTarget)} aria-expanded={!!popup} aria-label={t('manualEdit.pickColor', { label })} />
      {hasImage
        ? <button id={id} data-fill-label="" type="button" title={title} disabled={unsupported}
            onClick={event => toggle(event.currentTarget)}>{boundVariable(image) ? image : typeLabel}</button>
        : <input id={id} value={value} title={title} placeholder={placeholder || '#000000'}
            onChange={event => onChange(event.currentTarget.value)} onFocus={onFocus} />}
    </span>
    {popup && !unsupported && <ManualEditPopover label={t('manualEdit.pickColor', { label })}
      anchor={popup.anchor} button={popup.button} side alignRight close={close}>
      <FillEditor value={value} gradient={gradient} image={image} memory={memory.current}
        onFill={onFill && (patch => adjust({ image: patch.backgroundImage ?? '', value: patch.backgroundColor ?? value }))}
        onChange={next => adjust({ value: next, image })}
        resolve={resolve} choicesFrom={field || gradient ? values : undefined} configure={field ? variables?.configure : undefined} close={close} />
    </ManualEditPopover>}
  </div>;
}

function FillEditor({ value, image, memory, onFill, onChange, gradient, resolve, choicesFrom, configure, close }: Pick<RowProps, 'value' | 'image' | 'onFill' | 'onChange'> & {
  memory: ModeMemory; gradient: Gradient | null; resolve: (value: string) => string; choicesFrom?: EditVariable[]; configure?: (name: string) => void; close: () => void;
}) {
  const t = useT();
  const [selected, select] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const index = gradient ? Math.min(selected, gradient.stops.length - 1) : 0;
  const raw = gradient?.stops[index]?.color ?? value;
  const name = boundVariable(raw);
  const color = resolve(raw);
  const choices = useMemo(() => choicesFrom?.filter(item => compatibleValue('color', item.value)) ?? [], [choicesFrom]);

  function update(next: Gradient) {
    onFill?.({ backgroundImage: gradientText(next) });
  }
  function editColor(next: string) {
    if (!gradient) return onChange(next);
    update({ ...gradient, stops: gradient.stops.map((stop, i) => i === index ? { ...stop, color: next } : stop) });
  }
  function changeType(next: Mode) {
    const current = gradient?.kind ?? 'solid';
    if (next === current) return;
    // Remember the authored expression too, including whole-gradient aliases.
    memory[current] = { raw: gradient ? image! : value, selected: index };
    const remembered = memory[next];
    select(remembered?.selected ?? 0);
    if (next === 'solid') {
      onFill?.({ backgroundImage: 'none', backgroundColor: remembered?.raw ?? raw });
    } else if (remembered) {
      onFill?.({ backgroundImage: remembered.raw });
    } else {
      const kind = next === 'linear' ? 'linear' : 'radial';
      const first = !raw || raw === 'transparent' || raw === 'rgba(0, 0, 0, 0)' ? '#3b82f6' : raw;
      update({ kind, direction: kind === 'linear' ? '90deg' : 'ellipse at 50% 50%',
        stops: gradient?.stops ?? [{ color: first, position: 0 }, { color: first === '#ffffff' ? '#000000' : '#ffffff', position: 100 }] });
    }
  }
  if (choosing) {
    const current = choices.find(item => !item.source && item.name === name);
    return <div className={css.choices}>
      <button type="button" className={css.back} onClick={() => setChoosing(false)}>
        <Icon name="arrow-left" size={16} />{t('manualEdit.bindVariable')}
      </button>
      <VariableOptions current={current} groups={[
        { label: t('manualEdit.pageVariables'), items: choices.filter(item => !item.source) },
        { label: t('manualEdit.fixedValues'), items: choices.filter(item => item.source) },
      ]} choose={item => {
        editColor(item.source ? item.value : 'var(' + item.name + ')');
        setChoosing(false);
      }} detach={current && (() => { editColor(current.value); setChoosing(false); })}
        configure={configure && (() => { configure(name ?? ''); close(); })} />
    </div>;
  }
  return <div className={css.fill}>
    <div className={css.header}>
      {onFill ? <div className={css.types} role="group" aria-label={t('manualEdit.fillType')}>
        {(['solid', 'linear', 'radial'] as const).map(kind => {
          const label = t(`manualEdit.${kind}` as const);
          return <button type="button" key={kind} className={css.icon} title={label} aria-label={label}
            aria-pressed={kind === (gradient?.kind ?? 'solid')} onClick={() => changeType(kind)}>
            <i aria-hidden data-kind={kind} />
          </button>;
        })}
      </div> : <strong>{t('manualEdit.solid')}</strong>}
      <button className={css.icon} type="button" aria-label={t('common.close')} onClick={close}><Icon name="close" size={16} /></button>
    </div>
    {gradient && <>
      {image && boundVariable(image) && <small title={image}>{t('manualEdit.localFill')}</small>}
      <GradientStops gradient={gradient} index={index} resolve={resolve} update={update} select={select} />
    </>}
    {choicesFrom && (name || choices.length > 0) && <button type="button" className={css.binding}
      aria-label={t('manualEdit.bindVariable')} title={raw} onClick={() => setChoosing(true)}>
      <svg aria-hidden width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M8 1 15 8 8 15 1 8Z" /><circle cx="8" cy="8" r="2" fill={name ? 'currentColor' : 'none'} />
      </svg>
      <span>{name ?? t('manualEdit.fixedValue')}</span>
      <Icon name="chevron-down" size={16} />
    </button>}
    <ColorPicker key={index} value={color} onChange={editColor} />
  </div>;
}

function GradientStops({ gradient, index, resolve, update, select }: {
  gradient: Gradient; index: number; resolve: (value: string) => string; update: (gradient: Gradient) => void; select: (i: number) => void;
}) {
  const t = useT();
  const { stops, direction } = gradient;
  const positions = stopOffsets(stops);
  const radial = radialGeometry(direction);
  function center(x: number, y: number) {
    update({ ...gradient, direction: (radial.shape ? radial.shape + ' ' : '') + 'at ' + x + '% ' + y + '%' });
  }
  function move(i: number, pos: number) {
    const position = rounded(Math.max(positions[i - 1] ?? 0, Math.min(pos, positions[i + 1] ?? 100)));
    update({ ...gradient, stops: stops.map((stop, j) => i === j ? { ...stop, position } : stop) });
  }
  function drag(event: PointerEvent<HTMLButtonElement>, i: number) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const rect = event.currentTarget.parentElement!.getBoundingClientRect();
    move(i, clamp((event.clientX - rect.left) * 100 / rect.width));
  }
  function add(percent?: number) {
    let i = index === stops.length - 1 ? index - 1 : index;
    if (percent !== undefined) {
      i = 0;
      while (i < positions.length - 1 && positions[i + 1]! <= percent) i++;
    }
    const position = rounded(percent ?? (positions[i]! + positions[i + 1]!) / 2);
    const at = position < positions[0]! ? 0 : i + 1;
    const next = [...stops];
    const from = stops[i]!.color;
    const to = stops[i + 1]?.color;
    let color = from;
    if (to && from !== to && position > positions[i]!) {
      // Sample the ramp at the insertion point, so adding a handle alone
      // doesn't introduce a flat band between the existing stops.
      const percent = rounded((position - positions[i]!) * 100 / (positions[i + 1]! - positions[i]!));
      const mixed = parseColor('color-mix(in srgb, ' + resolve(from) + ', ' + resolve(to) + ' ' + percent + '%)');
      if (mixed) color = colorText(mixed, 'HEX');
    }
    next.splice(at, 0, { color, position });
    select(at);
    update({ ...gradient, stops: next });
  }
  return <>
    <div className={css.geometry}>
      {gradient.kind === 'linear' ? <>
        <span>{t('manualEdit.angle')}</span>
        <NumberBox label={t('manualEdit.angle')} value={degrees(direction)} suffix="°" min={-360} max={360}
          change={angle => update({ ...gradient, direction: angle + 'deg' })} />
      </> : <>
        <span title={t('manualEdit.centerX')}>X</span>
        <NumberBox label={t('manualEdit.centerX')} value={radial.x} suffix="%" change={x => center(x, radial.y)} />
        <span title={t('manualEdit.centerY')}>Y</span>
        <NumberBox label={t('manualEdit.centerY')} value={radial.y} suffix="%" change={y => center(radial.x, y)} />
      </>}
      <button type="button" className={css.icon} aria-label={t('manualEdit.removeStop')} disabled={stops.length <= 2}
        onClick={() => {
          select(Math.max(0, index - 1));
          update({ ...gradient, stops: stops.filter((_, i) => i !== index) });
        }}><Icon name="minus" size={16} /></button>
      <button type="button" className={css.icon} aria-label={t('manualEdit.addStop')} onClick={() => add()}>
        <Icon name="plus" size={16} />
      </button>
    </div>
    <div className={css.track} style={{ backgroundImage: gradientText({ ...gradient, kind: 'linear', direction: '90deg' }, resolve) }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        add(clamp((event.clientX - rect.left) * 100 / rect.width));
      }}>
      {stops.map((stop, i) => <button key={i} type="button" title={stop.color} aria-pressed={i === index}
        aria-label={t('manualEdit.stop', { index: i + 1 })} style={{ left: positions[i] + '%', backgroundColor: resolve(stop.color) }}
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId);
          select(i);
        }}
        onClick={() => select(i)} onPointerMove={event => drag(event, i)}
        onKeyDown={event => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          select(i);
          move(i, positions[i]! + (event.key === 'ArrowRight' ? 1 : -1));
        }} />)}
    </div>
    <div className={css.stop}>
      <span>{t('manualEdit.stop', { index: index + 1 })}</span>
      <span>{t('manualEdit.position')}</span>
      <NumberBox key={index} label={t('manualEdit.position')} value={positions[index]!} suffix="%" change={n => move(index, n)} />
    </div>
  </>;
}
