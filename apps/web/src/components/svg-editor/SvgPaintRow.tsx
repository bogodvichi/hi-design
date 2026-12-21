import { useRef, useState } from 'react';
import { Button } from '@open-design/components';
import { Eye, EyeOff } from 'lucide-react';
import { colorText, parseColor } from '../../edit-mode/color';
import { gradientText, parseGradient, type Gradient } from '../../edit-mode/fill';
import { useT } from '../../i18n';
import { FillEditor, type ModeMemory } from '../ManualEditColor';
import { NumberBox } from '../ManualEditColorPicker';
import { ManualEditPopover } from '../ManualEditPopover';
import type { PatchLayers } from './svg-patches';
import { writeGradient, type SvgGradient } from './svg-gradient';
import styles from './SvgEditor.module.css';

export function SvgPaintRow({ doc, gradient, showHandles, index, field, paint, disabled, onChange, onPatch }: {
  onPatch: PatchLayers;
  doc: Document; gradient: SvgGradient | null; showHandles: () => void;
  index: number; field: 'fill' | 'stroke'; paint: string; disabled: boolean;
  onChange: (xml: string, group?: string) => void;
}) {
  const t = useT();
  const [popup, setPopup] = useState<{ button: HTMLButtonElement; anchor: DOMRect }>();
  const memory = useRef<ModeMemory>({});
  const last = useRef('#222222');
  const label = t(`svgEditor.${field}`);
  const title = t('manualEdit.pickColor', { label });
  const off = paint === 'none';
  const toggle = t(off ? 'svgEditor.enablePaint' : 'svgEditor.disablePaint', { label });
  const parsed = parseColor(paint);
  const value = parsed ? colorText(parsed, 'HEX') : '#222222';
  const image = gradient && gradientText(gradient);
  const group = index + ':' + field;
  function solid(color: string) {
    onPatch([{ index, key: field, value: color }], group);
  }
  function update(next: Gradient & { radius?: number }) {
    showHandles();
    onChange(writeGradient(doc, index, field, gradient, next), group + ':' + next.kind + ':' + next.stops.length);
  }
  return <div className={styles.field}>
    <span>{label}</span>
    <button type="button" className={styles.paint} aria-label={title} aria-expanded={!!popup} disabled={disabled}
      onClick={event => {
        memory.current = {};
        if (gradient) showHandles();
        setPopup(popup ? undefined : { button: event.currentTarget, anchor: event.currentTarget.getBoundingClientRect() });
      }}>
      <span>{gradient ? t(`manualEdit.${gradient.kind}`) : off ? t('svgEditor.noPaint') : parsed ? value.toUpperCase() : t('manualEdit.complexFill')}</span>
      <i aria-hidden="true" data-empty={!image && !parsed} style={image ? { backgroundImage: image } : parsed ? { backgroundColor: value } : undefined} />
    </button>
    <Button variant="ghost" size="icon" disabled={disabled} aria-label={toggle} title={toggle}
      onClick={() => {
        if (!off) last.current = paint;
        solid(off ? last.current : 'none');
      }}>{off ? <EyeOff size={15}/> : <Eye size={15}/>}</Button>
    {popup && !disabled && <ManualEditPopover label={title} anchor={popup.anchor} button={popup.button}
      side alignRight close={() => setPopup(undefined)}>
      <FillEditor value={value} gradient={gradient} image={image ?? ''} memory={memory.current}
        geometry={gradient?.kind === 'radial' && <div className={styles.numbers}>
          <span>{t('svgEditor.gradientRadius')}</span>
          <NumberBox label={t('svgEditor.gradientRadius')} value={gradient.radius} max={10000} suffix="%"
            change={radius => update({ ...gradient, radius })} />
        </div>}
        onChange={solid} onGradient={update} resolve={color => color} close={() => setPopup(undefined)}
        onFill={patch => {
          if (patch.backgroundColor) solid(patch.backgroundColor);
          else if (patch.backgroundImage) {
            const remembered = parseGradient(patch.backgroundImage);
            if (remembered) update(remembered);
          }
        }}/>
    </ManualEditPopover>}
  </div>;
}
