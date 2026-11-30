import { Modal } from './Modal';
import { useT } from '../i18n';

interface Props {
  /** Disables both actions while the sign-out request is in flight. */
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Sign-out confirmation (recvqgMWpJZqhL): every logout entry point — the
 * nav-rail account menu and the AMR account pill (Settings, chat error cards,
 * balance dialog) — must pass through this explicit confirm step so a stray
 * click can never sign the user out. The confirmation uses the shared Modal.
 */
export function SignOutConfirmDialog({ busy = false, onCancel, onConfirm }: Props) {
  const t = useT();
  return (
    <Modal
      alert
      title={t('signOut.confirmTitle')}
      description={t('signOut.confirmMessage')}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('signOut.confirmAction')}
      busy={busy}
      onCancel={onCancel}
      onConfirm={onConfirm}
      testId="sign-out-confirm-dialog"
      cancelTestId="sign-out-confirm-cancel"
      confirmTestId="sign-out-confirm-accept"
    />
  );
}
