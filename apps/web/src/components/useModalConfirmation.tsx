import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { Modal } from './Modal';

interface Confirmation {
  title: string;
  description: string;
  confirmLabel: string;
  resolve: (confirmed: boolean) => void;
}

export function useModalConfirmation() {
  const t = useT();
  const [pending, setPending] = useState<Confirmation | null>(null);
  const active = useRef<Confirmation | null>(null);

  useEffect(() => () => {
    active.current?.resolve(false);
    active.current = null;
  }, []);

  function requestConfirmation(options: Omit<Confirmation, 'resolve'>): Promise<boolean> {
    if (active.current) return Promise.resolve(false);
    return new Promise(resolve => {
      const request = { ...options, resolve };
      active.current = request;
      setPending(request);
    });
  }

  function settle(confirmed: boolean) {
    const request = active.current;
    active.current = null;
    setPending(null);
    request?.resolve(confirmed);
  }

  return {
    requestConfirmation,
    confirmationModal: pending ? (
      <Modal
        alert
        title={pending.title}
        description={pending.description}
        cancelLabel={t('common.cancel')}
        confirmLabel={pending.confirmLabel}
        onCancel={() => settle(false)}
        onConfirm={() => settle(true)}
      />
    ) : null,
  };
}
