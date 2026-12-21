import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Button } from '@open-design/components';
import { Crop, MoveHorizontal, MoveVertical, PanelLeftRightDashed, X } from 'lucide-react';
import type { Matrix } from '@svgdotjs/svg.js';
import { useT } from '../../i18n';
import { outputMapping, viewBoxPatch } from './canvas-layout';
import type { Bounds } from './selection-geometry';
import { svgLayers } from './svg-document';
import type { LayerPatch } from './svg-patches';
import styles from './SvgEditor.module.css';

type Props = {
  doc: XMLDocument; patch?: LayerPatch[]; box?: Bounds; transform?: Matrix;
  roots: number[]; nodes: RefObject<SVGGraphicsElement[]>; close: () => void;
};

const labels = { meet: 'outputMargin', slice: 'outputCrop', none: 'outputStretch' } as const;
const refreshInterval = 80;

export function OutputPreview({ doc, patch, box, transform, roots, nodes, close }: Props) {
  const t = useT();
  const [image, setImage] = useState<ReturnType<typeof outputMapping> & { url: string }>();
  const last = useRef(0);
  const url = useRef<string>();
  const moving = transform ? roots : undefined;
  const cropping = !!box;
  // Only an uncommitted gesture needs a private tree. Reuse it throughout
  // the drag, and never serialize the editor's scaled, sanitized iframe.
  const draft = useMemo(() => {
    if (!cropping && !moving) return;
    const copy = doc.cloneNode(true) as XMLDocument;
    return { copy, layers: moving ? svgLayers(copy) : [] };
  }, [doc, patch, cropping, moving]);

  useEffect(() => {
    function paint() {
      const source = draft?.copy ?? doc;
      if (draft && box) draft.copy.documentElement.setAttribute('viewBox', viewBoxPatch(box).viewBox.join(' '));
      if (draft && moving) {
        for (const index of moving) {
          const value = nodes.current?.[index]?.getAttribute('transform');
          if (value != null) draft.layers[index]?.setAttribute('transform', value);
        }
      }
      // Like the full preview, load SVG as an image. A blob keeps large files
      // out of the React tree and the URL is released on replacement or close.
      const blob = new Blob([new XMLSerializer().serializeToString(source)], { type: 'image/svg+xml;charset=utf-8' });
      last.current = performance.now();
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(blob);
      setImage({ ...outputMapping(source.documentElement), url: url.current });
    }
    const delay = draft ? last.current + refreshInterval - performance.now() : 0;
    if (delay <= 0) { paint(); return; }
    const timer = window.setTimeout(paint, delay);
    return () => window.clearTimeout(timer);
  }, [doc, patch, draft, box, transform, moving, nodes]);

  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);

  const label = image && labels[image.mode];
  const Icon = image?.mode === 'meet' ? PanelLeftRightDashed : image?.mode === 'slice' ? Crop
    : image?.axis === 'x' ? MoveHorizontal : MoveVertical;
  return <section className={styles.outputPreview} aria-label={t('svgEditor.outputPreview')}>
    <header>
      <strong>{t('svgEditor.outputPreview')}</strong>
      <Button variant="ghost" size="icon" aria-label={t('common.close')} title={t('common.close')}
        onClick={close}><X size={14}/></Button>
    </header>
    {image && <>
      <div className={styles.outputImage}>
        <img alt={t('svgEditor.outputPreview')} draggable={false} src={image.url}
          style={{ width: 'min(100%, var(--preview-height) * ' + image.width / image.height + ')',
            aspectRatio: image.width + ' / ' + image.height }}/>
      </div>
      <footer>
        <span>{Number(image.width.toFixed(2))} × {Number(image.height.toFixed(2))}</span>
        {label && image.axis && <span data-mode={image.mode}
          title={t(`svgEditor.${label}${image.axis === 'x' ? 'X' : 'Y'}`)}>
          <Icon size={14} aria-hidden="true"/><span>{t(`svgEditor.${label}`)}</span>
        </span>}
      </footer>
    </>}
  </section>;
}
