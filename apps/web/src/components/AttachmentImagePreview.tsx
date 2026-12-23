import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { ImagePreview } from './ImagePreview';
import styles from './AttachmentImagePreview.module.css';

export function AttachmentImagePreview({ src, name, onClose }: {
  src: string;
  name: string;
  onClose: () => void;
}) {
  const t = useT();
  const trigger = useRef(document.activeElement);

  useEffect(() => {
    const element = trigger.current;
    return () => {
      if (element instanceof HTMLElement && element.isConnected) element.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Let the percentage field dismiss its list or cancel a typed value first.
      if (event.target instanceof HTMLInputElement && event.target.closest('[data-image-viewer]')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [onClose]);

  return createPortal(
    <section data-image-viewer="" className={styles.viewer} aria-label={name}>
      <ImagePreview src={src} name={name} autoFocus/>
      <span className={`${styles.imageLabel} od-tooltip`} tabIndex={0} title={name}
        data-tooltip={name} data-tooltip-placement="bottom" data-tooltip-align="start">
        <Icon name="image" size={20} />
        {t('fileViewer.imageLabel')}
      </span>
      <div data-preview-overlay-toolbar="" className={styles.toolbar}>
        <button type="button" data-preview-overlay-button="" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          <Icon name="close" size={20} />
        </button>
      </div>
    </section>,
    document.body,
  );
}
