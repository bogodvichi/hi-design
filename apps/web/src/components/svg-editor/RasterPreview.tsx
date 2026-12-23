import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useT } from '../../i18n';
import { iconEdges, rasterSize } from './icon-preview';
import styles from './SvgEditor.module.css';

type Size = { width: number; height: number };

export function RasterPreview({ source, target, width }: {
  source: Size & { url: string }; target?: Size; width?: CSSProperties['width'];
}) {
  const t = useT();
  const host = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const sizes = target ? [target] : iconEdges.map(edge => rasterSize(source, edge));

  // Decode one SVG per revision and paint each size directly. Resizing a
  // larger bitmap would lose the small-size antialiasing being inspected.
  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      try {
        const canvases = host.current!.querySelectorAll('canvas');
        for (const canvas of canvases) {
          const context = canvas.getContext('2d');
          if (!context) { setFailed(true); return; }
          context.clearRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
        }
        setFailed(false);
      } catch { setFailed(true); }
    };
    image.onerror = () => setFailed(true);
    image.src = source.url;
    return () => { image.onload = image.onerror = null; };
  }, [source.url, target?.width, target?.height]);

  return <div ref={host} className={target ? styles.raster : styles.comparison}
    style={target ? { width } : undefined}>
    {sizes.map((size, i) => {
      const dimensions = size.width + ' × ' + size.height;
      return <div key={i} className={styles.sample} hidden={failed}>
        <canvas width={size.width} height={size.height} role="img" aria-label={dimensions + ' px'}/>
        {!target && <span>{size.width === size.height ? size.width + ' px' : size.width + '×' + size.height}</span>}
      </div>;
    })}
    {failed && <span role="status">{t('svgEditor.rasterFailed')}</span>}
  </div>;
}
