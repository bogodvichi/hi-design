'use client';

import { useState } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@open-design/components';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { Icon } from './Icon';
import styles from './GitCommitDialog.module.css';

interface Props {
  projectId: string;
  repositoryUrl: string;
  onClose: () => void;
  onSubmit: (input: { description: string }) => boolean | void;
}

export function GitCommitDialog({
  projectId,
  repositoryUrl,
  onClose,
  onSubmit,
}: Props) {
  const t = useT();
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const busy = submitting;
  const canSubmit = !busy;

  async function submit() {
    if (!canSubmit) return;
    setSubmitting(true);
    const accepted = onSubmit({ description: description.trim() });
    await Promise.resolve(accepted);
    if (accepted === false) {
      setSubmitting(false);
      return;
    }
    onClose();
  }

  const dialog = (
    <Dialog
      className={styles.dialog}
      backdropClassName="modal-backdrop--app-modal"
      ariaLabelledBy={`git-commit-title-${projectId}`}
      ariaDescribedBy={`git-commit-description-${projectId}`}
      closeOnEscape={!busy}
      onClose={busy ? undefined : onClose}
    >
      <DialogHeader>
        <div>
          <DialogTitle id={`git-commit-title-${projectId}`}>
            {t('homeGitBranch.commitTitle')}
          </DialogTitle>
          <DialogDescription id={`git-commit-description-${projectId}`}>
            {t('homeGitBranch.commitDescription')}
          </DialogDescription>
        </div>
        <Button
          variant="ghost"
          size="icon"
          data-dialog-part="close"
          aria-label={t('common.close')}
          onClick={onClose}
          disabled={busy}
        >
          <Icon name="close" size={18} />
        </Button>
      </DialogHeader>

      <div className={styles.checkingRegion} data-dialog-part="form">
        <DialogBody>
          <div className={styles.repository} title={repositoryUrl}>{repositoryUrl}</div>
          <div className={styles.field}>
            <div className={styles.fieldHeader}>
              <label htmlFor={`git-commit-message-${projectId}`}>
                {t('homeGitBranch.commitMessageLabel')}
              </label>
            </div>
            <textarea
              id={`git-commit-message-${projectId}`}
              data-dialog-control=""
              className={styles.textarea}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={t('homeGitBranch.commitMessagePlaceholder')}
              rows={7}
            />
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="default" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit}>
            {submitting ? t('homeGitBranch.submittingCommit') : t('homeGitBranch.submitCommit')}
          </Button>
        </DialogFooter>
      </div>
    </Dialog>
  );

  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, document.body);
}
