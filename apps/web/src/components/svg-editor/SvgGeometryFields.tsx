import { useId, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Button, Input } from '@open-design/components';
import { ChevronDown, ChevronRight, Crop, Crosshair, FlipHorizontal2, FlipVertical2, Link2, Plus, RotateCcw, Scan, Trash2, Unlink2 } from 'lucide-react';
import type { useCanvasSelection } from './useCanvasSelection';
import { useT } from '../../i18n';
import { CustomSelect } from '../CustomSelect';
import { canvasLength, updateCanvas, viewAlignments, viewAspect, type CanvasPatch, type ScaleMode, type ViewAlignment } from './svg-document';
import { alignmentOnAxis, editViewBox, matchingViewBox, viewAlignmentAxis, viewBounds, viewBoxPatch } from './canvas-layout';
import { measuredSize, type Bounds, type GeometryKey } from './selection-geometry';
import styles from './SvgEditor.module.css';

function rounded(value: number) {
  return String(Math.abs(value) < 1e-7 ? 0 : Number(value.toFixed(4)) || value);
}

function measuredLabel(value: number) {
  return rounded(measuredSize(value));
}

// Commit a whole number once. Partial values such as "-" or "1." must not
// rebuild the SVG, accumulate matrices or change a locked dimension mid-entry.
function Field({ label, caption, value, length, positive, skew, disabled, suffix, hint, commit }: {
  label: string; caption?: string; value: string; length?: boolean; positive?: boolean;
  disabled?: boolean; skew?: boolean; suffix?: string; hint?: string; commit: (value: string) => void;
}) {
  const t = useT();
  const [draft, setDraft] = useState<string>();
  const text = draft?.trim();
  const invalid = text !== undefined && text !== value && (length
    ? !!text && text !== 'auto' && !canvasLength(text)
    : !text || !Number.isFinite(Number(text)) || (positive && Number(text) <= 0) || (skew && Math.abs(Number(text)) >= 90));
  const error = t(skew ? 'svgEditor.skewLimit' : length ? 'svgEditor.invalidSize' : 'svgEditor.invalidValue');
  return <label className={styles.field} title={invalid ? error : length ? t('svgEditor.sizeHint') : hint ?? label}>
    <span>{caption ?? label}</span>
    <Input aria-label={label} type={length ? 'text' : 'number'} step={length ? undefined : 'any'}
      aria-invalid={!!invalid} disabled={disabled} placeholder={length ? t('svgEditor.autoSize') : undefined}
      value={draft ?? value} onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft(event.currentTarget.value)}
      onBlur={() => {
        if (text !== undefined && text !== value && !invalid) commit(text);
        setDraft(undefined);
      }}
      onKeyDownCapture={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          // Let the viewer save the committed value in its bubbling shortcut.
          flushSync(() => event.currentTarget.blur());
        }
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          setDraft(undefined);
          event.currentTarget.select();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          if (!invalid) event.currentTarget.closest<HTMLElement>('[data-svg-editor]')?.focus({ preventScroll: true });
        }
      }}/>
    {suffix && <small>{suffix}</small>}
  </label>;
}

function Heading({ title, locked, toggle, disabled }: {
  title: string; locked: boolean; toggle: () => void; disabled: boolean;
}) {
  const t = useT();
  const Icon = locked ? Link2 : Unlink2;
  return <div className={styles.geometryTitle}>
    <strong>{title}</strong>
    <Button variant="ghost" size="icon" aria-pressed={locked} disabled={disabled}
      title={t('svgEditor.lockRatio')} aria-label={t('svgEditor.lockRatio')} onClick={toggle}><Icon size={15}/></Button>
  </div>;
}

const axes = [
  ['left', 'X', 'positionX'], ['top', 'Y', 'positionY'],
  ['width', 'W', 'width'], ['height', 'H', 'height'],
] as const;

type Advanced = Pick<ReturnType<typeof useCanvasSelection>,
  'layer' | 'setLayer' | 'flip' | 'bake' | 'moreTransforms' | 'setMoreTransforms' | 'pivot' | 'togglePivot'>;

export function TransformFields({ geometry, scale, baseSize, applyScale, multiple, change, locked, toggle,
  advanced: { layer, setLayer, flip, bake, moreTransforms: open, setMoreTransforms: setOpen, pivot, togglePivot }, convert }: {
  advanced: Advanced;
  convert: () => void;
  geometry: Bounds & { rotation: number }; multiple: boolean;
  scale?: { x: number; y: number };
  baseSize?: number;
  applyScale?: () => void;
  change: (key: GeometryKey, value: number) => void;
  locked: boolean; toggle: () => void;
}) {
  const t = useT();
  const Arrow = open ? ChevronDown : ChevronRight;
  const parent = layer?.parent;
  const summary = open && parent && layer && [
    (Math.abs(layer.inherited.e) > .00001 || Math.abs(layer.inherited.f) > .00001) &&
      t('svgEditor.parentOffset') + ' ' + measuredLabel(layer.inherited.e) + ', ' + measuredLabel(layer.inherited.f),
    Math.abs(parent.rotation) > .00001 && t('svgEditor.rotation') + ' ' + rounded(parent.rotation) + '°',
    (Math.abs(parent.sx - 1) > .00001 || Math.abs(parent.sy - 1) > .00001) &&
      'X ' + measuredLabel(parent.sx * 100) + '%  Y ' + measuredLabel(parent.sy * 100) + '%',
    Math.abs(parent.skewX) > .00001 && t('svgEditor.skewX') + ' ' + rounded(parent.skewX) + '°',
    Math.abs(parent.skewY) > .00001 && t('svgEditor.skewY') + ' ' + rounded(parent.skewY) + '°',
  ].filter(Boolean).join(' · ');
  return <>
    {baseSize !== undefined ? <>
      <div className={styles.geometryTitle}><strong>{t('svgEditor.scale')}</strong><Link2 size={15}/></div>
      <Field label={t('svgEditor.scaleFactor')} hint={t('svgEditor.scaleBase')} positive suffix="%" disabled={!baseSize}
        value={baseSize ? measuredLabel(Math.max(geometry.width, geometry.height) / baseSize * 100) : '100'}
        commit={text => change(geometry.width >= geometry.height ? 'width' : 'height', baseSize * Number(text) / 100)}/>
    </> : <Heading title={t('svgEditor.transform')} locked={locked} toggle={toggle}
      disabled={!geometry.width || !geometry.height}/>}
    <div className={styles.geometryGrid}>
      {axes.map(([key, caption, label]) => {
        const dimension = key === 'width' || key === 'height';
        return <Field key={key} caption={caption} label={t(`svgEditor.${label}`)}
          value={measuredLabel(geometry[key])} positive={dimension} disabled={dimension && !geometry[key]}
          commit={text => change(key, Number(text))}/>;
      })}
    </div>
    <div className={styles.rotationRow} title={multiple ? t('svgEditor.multiRotation') : undefined}>
      <Field label={t('svgEditor.rotation')} value={rounded(geometry.rotation)} suffix="°"
        commit={text => change('rotation', Number(text))}/>
      {togglePivot && <Button variant="ghost" size="icon" title={t('svgEditor.pivotHint')}
        aria-pressed={!!pivot} aria-label={t('svgEditor.pivot')} onClick={togglePivot}><Crosshair size={15}/></Button>}
      <Button variant="ghost" size="icon" disabled={Math.abs(geometry.rotation) < .00001}
        title={t('svgEditor.resetRotation')} aria-label={t('svgEditor.resetRotation')} onClick={() => change('rotation', 0)}>
        <RotateCcw size={14}/>
      </Button>
    </div>
    {baseSize === undefined && <div className={styles.fitActions}>
      <Button variant="ghost" onClick={() => flip(true)}>
        <FlipHorizontal2 size={14}/>{t('svgEditor.flipX')}
      </Button>
      <Button variant="ghost" onClick={() => flip(false)}>
        <FlipVertical2 size={14}/>{t('svgEditor.flipY')}
      </Button>
    </div>}
    {!multiple && scale && baseSize === undefined && !(open && layer) && <div className={styles.field} title={t('svgEditor.effectiveScaleHint')}>
      <span>{t('svgEditor.effectiveScale')}</span>
      <small className={styles.objectScale}>X {Number((scale.x * 100).toFixed(2))}%　Y {Number((scale.y * 100).toFixed(2))}%</small>
    </div>}
    {!multiple && applyScale && !open && <div className={styles.fitActions}>
      <Button variant="ghost" title={t('svgEditor.applyScaleHint')} onClick={applyScale}>{t('svgEditor.applyScale')}</Button>
    </div>}
    {!multiple && layer && <>
      <Button variant="ghost" className={styles.pathHeading} aria-expanded={open} onClick={() => setOpen(!open)}>
        <strong>{t('svgEditor.moreTransforms')}</strong><Arrow size={14}/>
      </Button>
      {open && <>
        {summary && <p className={styles.parentTransform}><span>{t('svgEditor.parentTransform')}</span>{summary}</p>}
        <fieldset className={styles.fields} aria-label={t('svgEditor.localTransform')}>
          {summary && <Field label={t('svgEditor.localRotation')} value={rounded(layer.parts.rotation)}
            suffix="°" commit={text => setLayer('rotation', Number(text))}/>}
          {(['sx', 'sy'] as const).map(key => <Field key={key} positive suffix="%"
            label={t(key === 'sx' ? 'svgEditor.scaleX' : 'svgEditor.scaleY')}
            value={measuredLabel(Math.abs(layer.parts[key]) * 100)} commit={text => setLayer(key, Number(text) / 100)}/>)}
          {(['skewX', 'skewY'] as const).map(key => <Field key={key} skew suffix="°" label={t(`svgEditor.${key}`)}
            value={rounded(layer.parts[key])} commit={text => setLayer(key, Number(text))}/>)}
        </fieldset>
        <div className={styles.fitActions}>
          <Button variant="ghost" disabled={!bake} title={t(bake?.convert ? 'svgEditor.applyPathHint' : 'svgEditor.applyTransformHint')}
            onClick={() => bake?.convert ? convert() : setLayer('apply')}>
            {t(bake?.convert ? 'svgEditor.bakeAsPath' : 'svgEditor.applyTransform')}
          </Button>
          <Button variant="ghost" disabled={!layer.initial} title={t('svgEditor.resetTransformHint')}
            onClick={() => setLayer('reset')}>{t('svgEditor.resetTransform')}</Button>
        </div>
        {layer.initial && !bake && <p>{t('svgEditor.applyUnavailable')}</p>}
      </>}
    </>}
  </>;
}

type ViewBoxRatio = { ratio?: number; toggleRatio: () => void };

export function ViewBoxHeading({ ratio, toggleRatio, children }: {
  ratio?: number; toggleRatio?: () => void; children?: ReactNode;
}) {
  const t = useT();
  const Icon = ratio ? Link2 : Unlink2;
  return <div className={styles.geometryTitle}>
    <strong>{t('svgEditor.viewBox')}</strong>
    {toggleRatio && <Button variant="ghost" size="icon" aria-pressed={!!ratio} onClick={toggleRatio}
      title={t('svgEditor.lockViewRatio')} aria-label={t('svgEditor.lockViewRatio')}><Icon size={15}/></Button>}
    {children}
  </div>;
}

export function ViewBoxFields({ box, change, ratio }: { box: Bounds; change: (box: Bounds) => void; ratio?: number }) {
  const t = useT();
  return <div className={styles.geometryGrid}>
    {axes.map(([key, caption, label], i) => <Field key={label} caption={caption}
      label={t('svgEditor.viewBox') + ' ' + t(`svgEditor.${label}`)} value={rounded(box[key])} positive={i > 1}
      commit={text => change(editViewBox(box, key, Number(text), ratio))}/>)}
  </div>;
}

export function MatchCanvasButton({ root, box, change }: {
  root: Element; box: Bounds; change: (next: Bounds) => void;
}) {
  const t = useT();
  const page = matchingViewBox(root);
  const matched = box.left === 0 && box.top === 0 && box.width === page.width && box.height === page.height;
  return <Button variant="ghost" disabled={matched} title={t('svgEditor.matchCanvasHint')} onClick={() => change(page)}>
    <Scan size={14}/>{t('svgEditor.matchCanvas')}
  </Button>;
}

const scaleOptions = { meet: 'scaleMeet', slice: 'scaleSlice', none: 'scaleNone' } as const;

// Use one square scene so the sun and ridges show the actual SVG mapping.
function ScaleSample({ mode }: { mode: ScaleMode }) {
  const sky = useId();
  return <svg className={styles.scaleSample} width="60" height="36" viewBox="0 0 60 36" aria-hidden="true">
    <defs>
      <linearGradient id={sky} x2="0" y2="1">
        <stop stopColor="#c8c8c8"/>
        <stop offset=".64" stopColor="#f7f7f7"/>
      </linearGradient>
    </defs>
    <rect width="60" height="36" fill="white"/>
    <svg width="60" height="36" viewBox="0 0 36 36" overflow="hidden"
      preserveAspectRatio={mode === 'none' ? 'none' : `xMidYMid ${mode}`}>
      <rect width="36" height="36" fill={`url(#${sky})`}/>
      <circle cx="25" cy="9" r="4.5" fill="white"/>
      <path fill="#c0c0c0" d="M0 17 6 13.5 9 14.5 14 11 22 17 27 15 36 19V36H0Z"/>
      <path fill="#979797" d="M0 21Q8 17 14 19T26 17L32 13 36 14V36H0Z"/>
      <path fill="#757575" d="M0 16C7 17 10 22 18 23S30 29 36 28V36H0Z"/>
      <path fill="#535353" d="M0 33C8 33 13 27 21 26S31 22 36 21V36H0Z"/>
    </svg>
    <rect x=".5" y=".5" width="59" height="35" rx="4.5" fill="none" stroke="black" strokeOpacity=".12"/>
  </svg>;
}

function ViewMappingFields({ root, change }: { root: Element; change: (patch: CanvasPatch) => void }) {
  const t = useT();
  const name = useId();
  const { mode, align } = viewAspect(root);
  const stretch = mode === 'none';
  const axis = viewAlignmentAxis(root);
  const selected = axis && alignmentOnAxis(align, axis);
  const hint = stretch ? t('svgEditor.stretchAlignmentHint') : !axis ? t('svgEditor.sameRatioHint')
    : t(axis === 'x' ? 'svgEditor.horizontalAlignmentHint' : 'svgEditor.verticalAlignmentHint');
  // SVG stores only "none" when stretched. Keep the last grid position while
  // comparing modes in the inspector, without adding metadata to the file.
  const lastAlignment = useRef<ViewAlignment>('xMidYMid');
  function setMode(next: ScaleMode) {
    if (next === mode) return;
    if (next === 'none') {
      lastAlignment.current = align;
      change({ preserveAspectRatio: 'none' });
    } else {
      change({ preserveAspectRatio: `${stretch ? lastAlignment.current : align} ${next}` });
    }
  }
  return <>
    <div className={styles.scaleMode}>
      <CustomSelect ariaLabel={t('svgEditor.scaleMode')} value={mode}
        triggerClassName={styles.scaleTrigger} menuClassName={styles.scaleMenu} menuMinWidth={352}
        title={t(`svgEditor.${scaleOptions[mode]}Hint`)}
        options={(['meet', 'slice', 'none'] as const).map(value => ({
          value, label: t(`svgEditor.${scaleOptions[value]}`),
          description: t(`svgEditor.${scaleOptions[value]}Hint`), icon: <ScaleSample mode={value}/>,
        }))}
        onChange={value => setMode(value as ScaleMode)}/>
      <span aria-hidden="true">{t('svgEditor.scaleMode')}</span>
    </div>
    <div className={`${styles.field} ${styles.alignmentField}`} data-inactive={!axis}>
      <span>{t('svgEditor.viewAlignment')}<small id={name + '-hint'}>{hint}</small></span>
      <div className={styles.viewAlignment} role="radiogroup" aria-label={t('svgEditor.viewAlignment')}
        aria-describedby={name + '-hint'} aria-disabled={!axis}>
        {viewAlignments.map(position => {
          const enabled = axis && alignmentOnAxis(position, axis) === position;
          return <input key={position} type="radio" name={name} value={position}
            aria-label={t(`svgEditor.${position}`)} title={enabled ? t(`svgEditor.${position}`) : hint}
            disabled={!enabled} checked={position === selected} onChange={() => {
              if (axis && mode !== 'none') change({ preserveAspectRatio: `${alignmentOnAxis(position, axis, align)} ${mode}` });
            }}/>;
        })}
      </div>
    </div>
  </>;
}

export function CanvasFields({ doc, disabled, change, openCrop, ratio, toggleRatio, onMappingChange }: ViewBoxRatio & {
  onMappingChange: () => void;
  openCrop: () => void;
  doc: Document; disabled: boolean; change: (xml: string) => void;
}) {
  const t = useT();
  const [locked, setLocked] = useState(false);
  const root = doc.documentElement;
  const box = viewBounds(root);
  const lengths = { width: root.getAttribute('width') ?? '', height: root.getAttribute('height') ?? '' };
  const ratioAvailable = !!canvasLength(lengths.width) && !!canvasLength(lengths.height);
  const hasBox = root.hasAttribute('viewBox');
  function resize(key: 'width' | 'height', text: string) {
    const patch: CanvasPatch = { [key]: text || null };
    const next = canvasLength(text);
    if (locked && ratioAvailable && next) {
      const other = key === 'width' ? 'height' : 'width';
      const from = canvasLength(lengths[key])!, paired = canvasLength(lengths[other])!;
      const scale = next.pixels && from.pixels ? next.pixels / from.pixels : next.value / from.value;
      patch[other] = rounded(paired.value * scale) + paired.unit;
    }
    change(updateCanvas(doc, patch));
  }
  function setBox(next: Bounds | null) {
    change(updateCanvas(doc, next ? viewBoxPatch(next) : { viewBox: null }));
  }
  return <fieldset className={styles.fields} disabled={disabled}>
    <Heading title={t('svgEditor.canvasSize')} locked={locked && ratioAvailable} toggle={() => setLocked(!locked)}
      disabled={!ratioAvailable}/>
    {(['width', 'height'] as const).map(key => <Field key={key} length label={t(`svgEditor.${key}`)}
      value={lengths[key]} commit={text => resize(key, text)}/>)}
    <ViewBoxHeading ratio={ratio} toggleRatio={hasBox ? toggleRatio : undefined}>
      {hasBox ? <Button variant="ghost" size="icon" title={t('svgEditor.removeBox')} aria-label={t('svgEditor.removeBox')}
        onClick={() => setBox(null)}><Trash2 size={15}/></Button>
      : <Button variant="ghost" size="icon" title={t('svgEditor.addBox')} aria-label={t('svgEditor.addBox')}
        onClick={() => setBox(box)}><Plus size={15}/></Button>}
    </ViewBoxHeading>
    {hasBox && <>
      <ViewBoxFields box={box} change={setBox} ratio={ratio}/>
      <div className={styles.fitActions}>
        <MatchCanvasButton root={root} box={box} change={setBox}/>
        <Button variant="ghost" onClick={openCrop}><Crop size={14}/>{t('svgEditor.crop')}</Button>
      </div>
      <ViewMappingFields root={root} change={patch => { onMappingChange(); change(updateCanvas(doc, patch)); }}/>
    </>}
  </fieldset>;
}
