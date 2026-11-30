import { Modal } from './Modal';
import { notifyToast } from './toast-context';
import { useState } from 'react';
import type { SharedResourceKind } from '@open-design/contracts';
import { removeResourceFromSharedWithMe } from '../collab/shared-space-catalog';
import { useT } from '../i18n';

export function RemoveSharedResourceDialog({ shareId, kind, resourceName, onClose, onRemoved }: {
  shareId: string;
  kind: SharedResourceKind;
  resourceName: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (busy) return;
    setBusy(true);
    try {
      if (await removeResourceFromSharedWithMe(shareId, kind)) {
        notifyToast({ message: t('feedback.removed'), tone: 'success' });
        onRemoved();
      } else {
        notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' });
      }
    } catch { notifyToast({ message: t('sharedSpace.removeFromSharedWithMeFailed'), tone: 'error' }); }
    finally { setBusy(false); }
  }
  return (
    <Modal
      alert
      title={t('sharedSpace.removeFromSharedWithMeTitle')}
      description={<>
        {t('feedback.shareResourceBody')} {t('feedback.shareQuestionBefore')}{' '}
        <strong>{resourceName}</strong> {t('feedback.shareQuestionAfter')}
      </>}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('sharedSpace.removeFromSharedWithMeConfirm')}
      busy={busy}
      onCancel={onClose}
      onConfirm={remove}
    />
  );
}
