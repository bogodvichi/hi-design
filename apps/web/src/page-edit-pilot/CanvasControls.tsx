import { ActionMenu, Button, Input, Select, ViewModeSwitch, type ButtonProps } from '@open-design/components';
import { Maximize, MoveHorizontal, Ratio } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RemixIcon } from '../components/RemixIcon';
import { useT } from '../i18n';
import styles from './PageEditPilot.module.css';

export type CanvasSize = { width: number; height: number };
export type CanvasView = 'fill' | 'width' | 'ratio';
export type CanvasSetting = { choice: string; custom: CanvasSize | null };

export const viewportPresets = [
  { width: 1920, height: 1080 }, { width: 1440, height: 900 },
  { width: 1280, height: 720 }, { width: 1024, height: 768 },
  { width: 1080, height: 1080 }, { width: 1080, height: 1920 },
  { width: 820, height: 1180 }, { width: 390, height: 844 },
].map(size => ({ ...size, id: `${size.width}x${size.height}` }));
const widthPresets = [...new Set(viewportPresets.map(size => size.width))].sort((a, b) => b - a);
const zoomPresets = [25, 50, 75, 100, 125, 150, 175, 200];

export function PageToolbarIcon({ label, className, ...props }: ButtonProps & { label: string }) {
  return <Button {...props} variant="ghost" size="icon"
    className={`viewer-action viewer-action-icon od-tooltip${className ? ' ' + className : ''}`}
    aria-label={label} data-tooltip={label} data-tooltip-placement="bottom" />;
}

function DimensionInput({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <Input className={styles.canvasDimension} type="number" inputMode="numeric" min={1} max={8192}
    aria-label={label} title={label} value={draft ?? value}
    onChange={event => setDraft(event.target.value)}
    onBlur={() => {
      const next = Number(draft);
      if (draft && Number.isInteger(next) && next >= 1 && next <= 8192 && next !== value) onChange(next);
      setDraft(null);
    }}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />;
}

function CanvasZoom({ zoom, fit, onZoom }: { zoom: number; fit: boolean; onZoom: (zoom: number | null) => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const percent = Math.round(zoom * 10) / 10;
  useEffect(() => {
    if (!open) return;
    const selected = menu.current?.querySelector<HTMLButtonElement>('[data-selected]');
    (selected ?? menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]'))?.focus();
  }, [open]);

  function select(next: number | null) {
    onZoom(next);
    setOpen(false);
    trigger.current?.focus();
  }

  return <div className={styles.canvasZoom} role="group" aria-label={t('fileViewer.zoom')}>
    <PageToolbarIcon label={t('fileViewer.zoomOut')}
      disabled={zoom <= 25} onClick={() => onZoom(Math.max(25, percent - 25))}>
      <RemixIcon name="subtract-line" size={14} />
    </PageToolbarIcon>
    <Button ref={trigger} variant="ghost" className={styles.zoomValue} aria-haspopup="menu" aria-expanded={open}
      onClick={() => setOpen(!open)} onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); }
      }}>
      {percent}%<RemixIcon name="arrow-down-s-line" size={12} />
    </Button>
    <PageToolbarIcon label={t('fileViewer.zoomIn')}
      disabled={zoom >= 200} onClick={() => onZoom(Math.min(200, Math.max(25, percent + 25)))}>
      <RemixIcon name="add-line" size={14} />
    </PageToolbarIcon>
    {open && createPortal(<div ref={menu}><ActionMenu
      label={t('fileViewer.zoom')} anchorRef={trigger} open={open} onClose={() => setOpen(false)}
      submenuId={null} onSubmenuChange={() => {}}
      groups={[
        [{ id: 'fit', label: t('pagePilot.fitCanvas'), selected: fit, onSelect: () => select(null) }],
        zoomPresets.map(value => ({ id: String(value), label: `${value}%`, selected: !fit && percent === value, onSelect: () => select(value) })),
        [{ id: 'custom', label: t('pagePilot.customZoom'), content: <form className={styles.customZoom} onSubmit={event => {
          event.preventDefault();
          const value = Number(new FormData(event.currentTarget).get('zoom'));
          if (Number.isFinite(value) && value >= 25 && value <= 200) select(value);
        }}>
          <Input type="number" inputMode="decimal" name="zoom" min={25} max={200} step="any" required
            aria-label={t('pagePilot.customZoom')} placeholder={t('pagePilot.customZoom')}
            defaultValue={percent >= 25 && percent <= 200 ? percent : undefined} />
          <Button type="submit" variant="ghost" size="icon" aria-label={t('pagePilot.applyZoom')} title={t('pagePilot.applyZoom')}>
            <RemixIcon name="check-line" size={16} />
          </Button>
        </form> }],
      ]}
    /></div>, document.body)}
  </div>;
}

export function CanvasControls({ view, setting, size, zoom, fit, onView, onChoice, onSize, onZoom }: {
  view: CanvasView; setting: CanvasSetting; size: CanvasSize; zoom: number; fit: boolean;
  onView: (view: CanvasView) => void; onChoice: (choice: string) => void;
  onSize: (size: CanvasSize) => void; onZoom: (zoom: number | null) => void;
}) {
  const t = useT();
  return <div className={styles.canvasControls} role="group" aria-label={t('pagePilot.canvasControls')}>
    <ViewModeSwitch iconOnly label={t('pagePilot.canvasView')} value={view} onChange={onView} options={[
      { value: 'fill', label: t('pagePilot.fillCanvas'), icon: <Maximize size={16} /> },
      { value: 'width', label: t('pagePilot.fixedCanvasWidth'), icon: <MoveHorizontal size={16} /> },
      { value: 'ratio', label: t('pagePilot.fixedCanvasRatio'), icon: <Ratio size={16} /> },
    ]} />
    {view !== 'fill' && <div className={styles.canvasDimensions}>
      <Select aria-label={t('pagePilot.canvasSize')} value={setting.choice} onChange={event => onChoice(event.target.value)}>
        <option value="original">{t('pagePilot.originalCanvas')}</option>
        {view === 'width'
          ? widthPresets.map(width => <option key={width} value={width}>{width} px</option>)
          : viewportPresets.map(preset => <option key={preset.id} value={preset.id}>{preset.width} × {preset.height}</option>)}
        <option value="custom">{t('pagePilot.customCanvas')}</option>
      </Select>
      {setting.choice === 'custom' && <>
        <DimensionInput label={t('pagePilot.canvasWidth')} value={size.width} onChange={width => onSize({ ...size, width })} />
        {view === 'ratio' && <>
          <span aria-hidden="true">×</span>
          <DimensionInput label={t('pagePilot.canvasHeight')} value={size.height} onChange={height => onSize({ ...size, height })} />
        </>}
      </>}
    </div>}
    <CanvasZoom zoom={zoom} fit={fit} onZoom={onZoom} />
  </div>;
}
