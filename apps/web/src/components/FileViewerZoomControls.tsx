import { useState } from 'react';
import { useT } from '../i18n';
import { RemixIcon } from './RemixIcon';
import styles from './FileViewerToolbar.module.css';

export function FileViewerZoomControls({ value, label, onChange, onReset }: {
  value: number;
  label: string;
  onChange: (value: number) => void;
  onReset: (() => void) | undefined;
}) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (next: number) => { if (Number.isFinite(next)) onChange(Math.max(25, Math.min(200, next))); };
  return <div className={styles.zoomRow} role="group" aria-label={t('fileViewer.zoom')}>
    <span className={styles.zoomLabel}><RemixIcon name="zoom-in-line" size={16} /><span>{t('fileViewer.zoom')}</span></span>
    <div className={styles.zoomControls}>
      <div className={styles.zoomStepper}>
        <button type="button" aria-label={t('fileViewer.zoomOut')} disabled={value <= 25}
          onClick={() => commit(value - 25)}><RemixIcon name="subtract-line" size={14} /></button>
        <input aria-label={t('fileViewer.zoom')} inputMode="numeric" value={draft ?? label}
          onChange={event => setDraft(event.target.value)}
          onBlur={event => { if (draft !== null) commit(parseFloat(event.target.value)); setDraft(null); }}
          onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />
        <button type="button" aria-label={t('fileViewer.zoomIn')} disabled={value >= 200}
          onClick={() => commit(value + 25)}><RemixIcon name="add-line" size={14} /></button>
      </div>
      <button type="button" className={styles.zoomReset} aria-label={t('fileViewer.resetZoom')}
        disabled={!onReset} onClick={onReset}><RemixIcon name="refresh-line" size={14} /></button>
    </div>
  </div>;
}
