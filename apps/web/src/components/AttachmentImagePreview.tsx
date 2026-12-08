import { ActionMenu } from '@open-design/components';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { Icon } from './Icon';
import styles from './AttachmentImagePreview.module.css';

const ORIGINAL_ZOOM = 100;
const MIN_ZOOM = 25;
const MAX_ZOOM = 400;
const ZOOM_FACTOR = 1.25;
const ZOOM_PRESETS = [25, 50, 100, 150, 200];
const PAN_KEYS = new Map([
  ['ArrowLeft', { x: 40, y: 0 }],
  ['ArrowRight', { x: -40, y: 0 }],
  ['ArrowUp', { x: 0, y: 40 }],
  ['ArrowDown', { x: 0, y: -40 }],
]);

type Size = { width: number; height: number };
type Point = { x: number; y: number };
type ImageGeometry = { viewport: Size; image: Size };
type ImageView = Point & { zoom: number };

function imageDisplaySize(image: Size, zoom: number): Size {
  const scale = zoom / ORIGINAL_ZOOM;
  return { width: image.width * scale, height: image.height * scale };
}

function centeredView(zoom: number, { viewport, image }: ImageGeometry): ImageView {
  const size = imageDisplaySize(image, zoom);
  return { zoom, x: (viewport.width - size.width) / 2, y: (viewport.height - size.height) / 2 };
}

function constrainView(view: ImageView, { viewport, image }: ImageGeometry): ImageView {
  const size = imageDisplaySize(image, view.zoom);
  const limit = (position: number, space: number) => Math.min(Math.max(0, space), Math.max(Math.min(0, space), position));
  return {
    zoom: view.zoom,
    x: limit(view.x, viewport.width - size.width),
    y: limit(view.y, viewport.height - size.height),
  };
}

export function AttachmentImagePreview({ src, name, onClose }: {
  src: string;
  name: string;
  onClose: () => void;
}) {
  const t = useT();
  const [geometry, setGeometry] = useState<ImageGeometry | null>(null);
  const [manualView, setManualView] = useState<ImageView | null>(null);
  const [dragging, setDragging] = useState(false);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const fitZoom = geometry ? ORIGINAL_ZOOM * Math.min(1,
    geometry.viewport.width / geometry.image.width, geometry.viewport.height / geometry.image.height,
  ) : ORIGINAL_ZOOM;
  const zoom = manualView?.zoom ?? fitZoom;
  const minZoom = Math.min(MIN_ZOOM, fitZoom);
  const pannable = zoom > fitZoom;
  const zoomLabel = `${zoom < 10 ? Number(zoom.toFixed(1)) : Math.round(zoom)}%`;
  const zoomTriggerRef = useRef<HTMLButtonElement>(null);
  const menuRootRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<(Point & { pointerId: number }) | null>(null);

  const updateGeometry = useCallback(() => {
    const viewport = viewportRef.current;
    const image = imageRef.current;
    if (!viewport || !image?.naturalWidth || !image.naturalHeight) return;
    const { width, height } = viewport.getBoundingClientRect();
    if (width <= 0 || height <= 0) return;
    setGeometry({
      viewport: { width, height },
      image: { width: image.naturalWidth, height: image.naturalHeight },
    });
  }, []);

  useLayoutEffect(() => {
    updateGeometry();
    const viewport = viewportRef.current;
    if (!viewport || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateGeometry);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [updateGeometry]);

  useEffect(() => {
    const trigger = document.activeElement;
    viewportRef.current?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    function handleEscape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (zoomMenuOpen) {
        setZoomMenuOpen(false);
        zoomTriggerRef.current?.focus();
      } else {
        onClose();
      }
    }
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [onClose, zoomMenuOpen]);

  useEffect(() => {
    if (!zoomMenuOpen) return;
    const frame = requestAnimationFrame(() => {
      const menu = menuRootRef.current;
      const active = menu?.querySelector<HTMLElement>('[data-selected]') ?? menu?.querySelector<HTMLElement>('[role="menuitem"]');
      active?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [zoomMenuOpen]);

  const adjustZoom = useCallback((factor: number, point?: Point) => {
    if (!geometry) return;
    const { width, height } = geometry.viewport;
    const anchor = point ?? { x: width / 2, y: height / 2 };
    setManualView(current => {
      const previous = current ? constrainView(current, geometry) : centeredView(fitZoom, geometry);
      const nextZoom = Math.min(MAX_ZOOM, Math.max(minZoom, previous.zoom * factor));
      if (nextZoom === previous.zoom) return current;
      const scale = nextZoom / previous.zoom;
      return constrainView({
        zoom: nextZoom,
        x: anchor.x - (anchor.x - previous.x) * scale,
        y: anchor.y - (anchor.y - previous.y) * scale,
      }, geometry);
    });
  }, [geometry, fitZoom, minZoom]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const frame = viewport.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? frame.height : 1;
      adjustZoom(ZOOM_FACTOR ** (-event.deltaY * unit / 100), {
        x: event.clientX - frame.left,
        y: event.clientY - frame.top,
      });
    };
    viewport.addEventListener('wheel', onWheel, { passive: false });
    return () => viewport.removeEventListener('wheel', onWheel);
  }, [adjustZoom]);

  function panImageBy(x: number, y: number) {
    if (!geometry) return;
    setManualView(current => {
      if (!current) return current;
      const view = constrainView(current, geometry);
      return constrainView({ ...view, x: view.x + x, y: view.y + y }, geometry);
    });
  }

  function startDrag(event: PointerEvent<HTMLImageElement>) {
    if (!pannable || event.button !== 0 || dragRef.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    setDragging(true);
  }

  function dragImage(event: PointerEvent<HTMLImageElement>) {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    panImageBy(event.clientX - drag.x, event.clientY - drag.y);
    dragRef.current = { ...drag, x: event.clientX, y: event.clientY };
  }

  function endDrag(event: PointerEvent<HTMLImageElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  }

  function panWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const offset = PAN_KEYS.get(event.key);
    if (!pannable || !offset) return;
    event.preventDefault();
    panImageBy(offset.x, offset.y);
  }

  const view = manualView && geometry ? constrainView(manualView, geometry) : null;
  const imageStyle = view && geometry ? {
    left: view.x,
    top: view.y,
    ...imageDisplaySize(geometry.image, view.zoom),
  } : undefined;

  function selectZoom(preset: number | null) {
    if (!geometry) return;
    setManualView(preset === null ? null : centeredView(preset, geometry));
    zoomTriggerRef.current?.focus();
  }

  const zoomMenuLabel = t('fileViewer.zoom');
  const zoomGroups = [
    ZOOM_PRESETS.map(preset => {
      const selected = manualView !== null && Math.abs(preset - zoom) < 0.001;
      return {
        id: `zoom-${preset}`, label: `${preset}%`, selected,
        value: selected ? <Icon name="check" size={16} /> : undefined,
        onSelect: () => selectZoom(preset),
      };
    }),
    [{
      id: 'fit-window', label: t('fileViewer.zoomFitWindow'), selected: manualView === null,
      value: manualView === null ? <Icon name="check" size={16} /> : undefined,
      onSelect: () => selectZoom(null),
    }],
  ];

  return createPortal(
    <section data-image-viewer="" className={styles.viewer} aria-label={name}>
      <div ref={viewportRef} className={styles.viewport} role="group" aria-label={name} tabIndex={0} onKeyDown={panWithKeyboard}>
        <img ref={imageRef} className={styles.image} src={src} alt={name} draggable={false} onLoad={updateGeometry}
          data-fit={view ? undefined : ''} data-pannable={pannable ? '' : undefined} data-dragging={dragging ? '' : undefined}
          style={imageStyle} onPointerDown={startDrag} onPointerMove={dragImage} onPointerUp={endDrag}
          onPointerCancel={endDrag} onLostPointerCapture={endDrag} />
      </div>
      <span className={`${styles.imageLabel} od-tooltip`} tabIndex={0} title={name}
        data-tooltip={name} data-tooltip-placement="bottom" data-tooltip-align="start">
        <Icon name="image" size={20} />
        {t('fileViewer.imageLabel')}
      </span>
      <div data-preview-overlay-toolbar="" className={styles.toolbar}>
        <button ref={zoomTriggerRef} type="button" data-preview-overlay-button="" className={styles.zoomTrigger}
          aria-label={`${zoomMenuLabel} (${zoomLabel})`} aria-haspopup="menu" aria-expanded={zoomMenuOpen}
          disabled={!geometry} onClick={() => setZoomMenuOpen(open => !open)}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown') return;
            event.preventDefault();
            setZoomMenuOpen(true);
          }}>
          {zoomLabel}
          <Icon name="chevron-down" size={16} />
        </button>
        <button type="button" data-preview-overlay-button="" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          <Icon name="close" size={20} />
        </button>
      </div>
      {zoomMenuOpen ? (
        <div ref={menuRootRef} className={styles.zoomMenu}>
          <ActionMenu label={zoomMenuLabel} groups={zoomGroups} anchorRef={zoomTriggerRef} open
            onClose={() => setZoomMenuOpen(false)} submenuId={null} onSubmenuChange={() => {}} />
        </div>
      ) : null}
    </section>,
    document.body,
  );
}
