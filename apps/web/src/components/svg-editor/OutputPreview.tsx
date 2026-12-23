import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@open-design/components';
import { Crop, MoveHorizontal, MoveVertical, PanelLeftRightDashed, X } from 'lucide-react';
import { PreviewBackgroundButton } from '../CanvasZoomToolbar';
import zoomStyles from '../CanvasZoomToolbar.module.css';
import { useT } from '../../i18n';
import { CustomSelect } from '../CustomSelect';
import { outputMapping, viewBoxPatch } from './canvas-layout';
import type { Bounds } from './selection-geometry';
import { svgLayers } from './svg-document';
import { applyPatch, type LayerPatch } from './svg-patches';
import { rasterSize } from './icon-preview';
import { RasterPreview } from './RasterPreview';
import styles from './SvgEditor.module.css';

type Props = {
  doc: XMLDocument; patch?: LayerPatch[]; box?: Bounds; preview?: LayerPatch[]; close: () => void;
};

const labels = { meet: 'outputMargin', slice: 'outputCrop', none: 'outputStretch' } as const;
const refreshInterval = 80;

export function OutputPreview({ doc, patch, box, preview, close }: Props) {
  const t = useT();
  const [zoom, setZoom] = useState('auto');
  const [dark, setDark] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const [image, setImage] = useState<ReturnType<typeof outputMapping> & { url: string }>();
  const last = useRef(0);
  const url = useRef<string>();
  const moving = !!preview;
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
      const inverse = draft && preview && applyPatch(draft.layers, preview);
      // Like the full preview, load SVG as an image. A blob keeps large files
      // out of the React tree and the URL is released on replacement or close.
      const blob = new Blob([new XMLSerializer().serializeToString(source)], { type: 'image/svg+xml;charset=utf-8' });
      if (draft && inverse) applyPatch(draft.layers, inverse);
      last.current = performance.now();
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = URL.createObjectURL(blob);
      setImage({ ...outputMapping(source.documentElement), url: url.current });
    }
    const delay = draft ? last.current + refreshInterval - performance.now() : 0;
    if (delay <= 0) { paint(); return; }
    const timer = window.setTimeout(paint, delay);
    return () => window.clearTimeout(timer);
  }, [doc, patch, draft, box, preview]);

  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current); }, []);

  // Show the actual output pixels on enlargement for icons. Larger artwork
  // keeps the vector preview without allocating a large backing bitmap.
  const icon = image && Math.max(image.width, image.height) <= 256;
  const compare = zoom === 'compare';
  const target = image && icon && (zoom === 'fit' || Number(zoom) > 1) ? rasterSize(image) : undefined;
  const size = target ?? image;
  useLayoutEffect(() => {
    const host = viewport.current;
    if (!host) return;
    host.scrollTo((host.scrollWidth - host.clientWidth) / 2, (host.scrollHeight - host.clientHeight) / 2);
  }, [zoom, size?.width, size?.height]);

  const width = size && !compare ? (zoom === 'auto' || zoom === 'fit'
    ? 'min(100%, var(--preview-height) * ' + size.width / size.height + (zoom === 'auto' ? ', ' + size.width + 'px' : '') + ')'
    : size.width * Number(zoom)) : undefined;

  const label = image && labels[image.mode];
  const Icon = image?.mode === 'meet' ? PanelLeftRightDashed : image?.mode === 'slice' ? Crop
    : image?.axis === 'x' ? MoveHorizontal : MoveVertical;
  return <section className={styles.outputPreview} aria-label={t('svgEditor.outputPreview')}
    onKeyDown={event => { if (event.key.startsWith('Arrow') || event.key === 'Escape') event.stopPropagation(); }}>
    <header>
      <strong>{t('svgEditor.outputPreview')}</strong>
      <CustomSelect className={styles.previewSelect} triggerClassName={styles.zoomTrigger} menuClassName={zoomStyles.zoomMenu}
        menuMinWidth={136} ariaLabel={t('svgEditor.previewZoom')} value={zoom} onChange={setZoom}
        title={t(zoom === 'auto' ? 'svgEditor.previewAutoHint' : 'svgEditor.previewZoom')}
        options={[
          { value: 'auto', label: t('svgEditor.autoSize') },
          { value: '1', label: '100%' }, { value: '2', label: '200%' }, { value: '4', label: '400%' },
          { value: 'fit', label: t('svgEditor.fitWindow') },
          { value: 'compare', label: t('svgEditor.compareSizes') },
        ]}/>
      <PreviewBackgroundButton dark={dark} toggle={() => setDark(!dark)}/>
      <Button variant="ghost" size="icon" aria-label={t('common.close')} title={t('common.close')}
        onClick={close}><X size={14}/></Button>
    </header>
    {image && <>
      <div className={styles.outputImage + ' ' + zoomStyles.checkerboard} data-background={dark ? 'dark' : 'light'} ref={viewport}>
        {compare || target ? <RasterPreview source={image} target={target} width={width}/>
          : <img alt={t('svgEditor.outputPreview')} draggable={false} src={image.url}
            style={{ width, aspectRatio: image.width + ' / ' + image.height }}/>}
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
