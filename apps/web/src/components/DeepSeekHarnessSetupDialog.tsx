import { useT } from '../i18n';
import { Modal } from './Modal';
import styles from './DeepSeekHarnessSetupDialog.module.css';

interface Props {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export function DeepSeekHarnessSetupDialog({ busy, error, onCancel, onConfirm }: Props) {
  const t = useT();
  return (
    <Modal
      alert
      title={t('settings.dshSetupTitle')}
      description={`${t('settings.dshSetupDescription')} ${t('settings.dshSetupNote')}`}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('settings.dshSetupConfirm')}
      busy={busy}
      busyLabel={t('settings.dshSetupInstalling')}
      onCancel={onCancel}
      onConfirm={onConfirm}
      testId="deepseek-harness-setup-dialog"
      confirmTestId="deepseek-harness-setup-confirm"
    >
      {error && <p className={styles.error} role="alert">{error}</p>}
    </Modal>
  );
}
