import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { Button } from '@open-design/components';
import type { Matrix } from '@svgdotjs/svg.js';
import {
  AlignHorizontalJustifyStart, AlignHorizontalJustifyCenter, AlignHorizontalJustifyEnd,
  AlignVerticalJustifyStart, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd,
  AlignHorizontalSpaceBetween, AlignVerticalSpaceBetween, Trash2,
} from 'lucide-react';
import { useT } from '../../i18n';
import type { Point } from './svg-document';
import { mapPoint, type Bounds, type Grip, type Layout } from './selection-geometry';
import { overlayPosition, useOverlayFits } from './overlay-zoom';
import aids from './DrawingAids.module.css';
import styles from './SvgEditor.module.css';

const grips: Grip[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export function TransformReadout({ value, style }: {
  value: Point | Pick<Bounds, 'width' | 'height'> | { rotation: number }; style: CSSProperties;
}) {
  const display = (value: number) => Number(value.toFixed(2));
  return <div className={aids.readout + ' ' + styles.transformReadout} data-svg-transform-readout="" style={style} aria-hidden="true">
    {'rotation' in value ? display(value.rotation) + '°'
      : 'x' in value ? 'X ' + display(value.x) + '   Y ' + display(value.y)
      : display(value.width) + ' × ' + display(value.height)}
  </div>;
}

export function SelectionFrame({ bounds, rects, mapping, editable, pivot }: {
  bounds: Bounds; rects: Bounds[]; mapping?: Matrix; editable: boolean; pivot?: Point;
}) {
  const t = useT();
  const { left, top, width, height } = bounds;
  const roomForHandles = useOverlayFits(Math.max(width, height), 18);
  const outlines = useMemo(() => rects.map(r =>
    'M' + r.left + ' ' + r.top + 'h' + r.width + 'v' + r.height + 'h' + -r.width + 'Z').join(''), [rects]);
  const point = (x: number, y: number) => mapping ? mapPoint({ x, y }, mapping) : { x, y };
  const topEdge = point(left + width / 2, top);
  const angle = mapping ? Math.atan2(mapping.b, mapping.a) : 0;
  const normal = mapping && mapping.a * mapping.d < mapping.b * mapping.c ? -1 : 1;
  const distance = pivot && Math.hypot(pivot.x - topEdge.x - Math.sin(angle) * 25 * normal,
    pivot.y - topEdge.y + Math.cos(angle) * 25 * normal) < 15 ? 44 : 25;
  const rotate = { x: Math.sin(angle) * distance * normal, y: -Math.cos(angle) * distance * normal };
  const translate = overlayPosition(topEdge);
  return <svg className={styles.selectionFrame} data-multi-selection={rects.length > 1 ? '' : undefined} width="100%" height="100%">
    <g transform={mapping?.toString()}>
      {rects.length > 1 && <path d={outlines} strokeOpacity=".42" vectorEffect="non-scaling-stroke"/>}
      <rect {...{ x: left, y: top, width, height }} vectorEffect="non-scaling-stroke"/>
    </g>
    {editable && (roomForHandles || pivot) && <>
      <line x2={rotate.x} y2={rotate.y} style={{ translate }}/>
      <circle cx={rotate.x} cy={rotate.y} r={5} data-selection-grip="rotate" style={{ translate, cursor: 'grab' }}>
        <title>{t('svgEditor.rotateSelection')}</title>
      </circle>
      {grips.map(grip => {
        const x = grip.includes('w') ? 0 : grip.includes('e') ? 1 : .5;
        const y = grip.includes('n') ? 0 : grip.includes('s') ? 1 : .5;
        if (grip.length === 1 && (x === .5 ? width : height) < 24) return null;
        const p = point(left + width * x, top + height * y);
        const dx = x - .5, dy = y - .5;
        const direction = mapping ? Math.atan2(mapping.b * dx + mapping.d * dy, mapping.a * dx + mapping.c * dy)
          : Math.atan2(dy, dx);
        const cursor = grips[(11 + Math.round(direction * 4 / Math.PI)) % 8] + '-resize';
        return <rect key={grip} x={-4} y={-4} width={8} height={8} rx={1.5}
          data-selection-grip={grip} style={{ translate: overlayPosition(p), rotate: angle + 'rad', cursor }}><title>{t('svgEditor.resize')}</title></rect>;
      })}
      {pivot && <g data-selection-grip="pivot" style={{ translate: overlayPosition(pivot), cursor: 'move' }}>
          <title>{t('svgEditor.pivotHint')}</title>
          <circle r="7" fill="white" fillOpacity=".9" stroke="none"/>
          <circle r="4.5" fill="none"/>
          <path d="M-8 0H-2M2 0H8M0 -8V-2M0 2V8" fill="none"/>
          <circle r="1.2" fill="currentColor" stroke="none"/>
      </g>}
    </>}
  </svg>;
}

const alignment = {
  alignLeft: AlignHorizontalJustifyStart, alignCenter: AlignHorizontalJustifyCenter, alignRight: AlignHorizontalJustifyEnd,
  alignTop: AlignVerticalJustifyStart, alignMiddle: AlignVerticalJustifyCenter, alignBottom: AlignVerticalJustifyEnd,
};

export function SelectionControls({ count, roots, enabled, canDelete, apply, remove, transformFields }: {
  transformFields: ReactNode;
  count: number; roots: number; enabled: boolean; canDelete: boolean;
  apply: (key: Layout) => void; remove: () => void;
}) {
  const t = useT();
  return <>
    <div className={styles.row}>
      <p className={styles.selectionCount}>{t('svgEditor.multiSelected', { count })}</p>
      <Button variant="ghost" size="icon" disabled={!canDelete} title={t('manualEdit.deleteElement')}
        aria-label={t('manualEdit.deleteElement')} onClick={remove}><Trash2 size={15}/></Button>
    </div>
    {!enabled && <p>{t('svgEditor.selectionBlocked')}</p>}
    {transformFields}
    <strong>{t('svgEditor.align')}</strong>
    <div className={styles.alignTools} role="group" aria-label={t('svgEditor.align')}>
      {(Object.keys(alignment) as (keyof typeof alignment)[]).map(key => {
        const Icon = alignment[key];
        const title = t(`svgEditor.${key}`);
        return <Button key={key} size="icon" variant="ghost" disabled={!enabled || roots < 2}
          title={title} aria-label={title} onClick={() => apply(key)}><Icon size={16}/></Button>;
      })}
    </div>
    <strong>{t('svgEditor.spaceEvenly')}</strong>
    <div className={styles.spacingTools} role="group" aria-label={t('svgEditor.spaceEvenly')}>
      {(['spaceX', 'spaceY'] as const).map(key => {
        const Icon = key === 'spaceX' ? AlignHorizontalSpaceBetween : AlignVerticalSpaceBetween;
        const title = t(`svgEditor.${key}`);
        return <Button key={key} variant="ghost" disabled={!enabled || roots < 3} title={title} aria-label={title}
          onClick={() => apply(key)}><Icon size={15}/><span>{t(key === 'spaceX' ? 'svgEditor.horizontal' : 'svgEditor.vertical')}</span></Button>;
      })}
    </div>
  </>;
}
