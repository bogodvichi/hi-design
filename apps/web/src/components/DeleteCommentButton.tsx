import { useRef, useState, type ComponentPropsWithoutRef } from 'react';
import type { Dict } from '../i18n/types';
import { Icon } from './Icon';
import { Modal } from './Modal';

interface Props extends Omit<ComponentPropsWithoutRef<'button'>, 'children' | 'onClick'> {
  t: (key: keyof Dict) => string;
  iconSize: number;
  isReply?: boolean;
  onDelete: () => void | boolean | Promise<void | boolean>;
}

export function DeleteCommentButton({ t, iconSize, isReply, onDelete, ...props }: Props) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const deleting = useRef(false);
  const label = t(isReply ? 'chat.comments.deleteReply' : 'chat.comments.deleteComment');

  async function confirmDelete() {
    if (deleting.current) return;
    deleting.current = true;
    setBusy(true);
    try {
      await onDelete();
    } finally {
      deleting.current = false;
      setBusy(false);
      setOpen(false);
    }
  }

  return (
    <>
      <button
        {...props}
        type="button"
        aria-label={label}
        title={label}
        onClick={(event) => {
          event.stopPropagation();
          if (isReply) void onDelete();
          else setOpen(true);
        }}
      >
        <Icon name="trash" size={iconSize} />
      </button>
      {open ? (
        <Modal
          alert
          title={label}
          description={t('chat.comments.deleteConfirmMessage')}
          cancelLabel={t('common.cancel')}
          confirmLabel={t('common.delete')}
          busy={busy}
          onCancel={() => setOpen(false)}
          onConfirm={() => void confirmDelete()}
        />
      ) : null}
    </>
  );
}
