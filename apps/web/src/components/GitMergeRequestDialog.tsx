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
import styles from './GitMergeRequestDialog.module.css';

interface Props {
  projectId: string;
  repositoryUrl: string;
  sourceBranch: string;
  targetBranch: string;
  onClose: () => void;
  onSubmit: (input: { description: string }) => boolean | void;
}

export function GitMergeRequestDialog({
  projectId,
  repositoryUrl,
  sourceBranch,
  targetBranch,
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
      ariaLabelledBy={`git-mr-title-${projectId}`}
      ariaDescribedBy={`git-mr-description-${projectId}`}
      closeOnEscape={!busy}
      onClose={busy ? undefined : onClose}
    >
      <DialogHeader>
        <div>
          <DialogTitle id={`git-mr-title-${projectId}`}>
            {t('homeGitBranch.mergeRequestTitle')}
          </DialogTitle>
          <DialogDescription id={`git-mr-description-${projectId}`}>
            {t('homeGitBranch.mergeRequestDescription')}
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
          <div className={styles.branches}>
            <div className={styles.branch}>
              <span className={styles.branchLabel}>{t('homeGitBranch.mergeRequestSource')}</span>
              <span className={styles.branchValue} title={sourceBranch}>{sourceBranch}</span>
            </div>
            <Icon name="arrow-right" size={14} className={styles.branchArrow} />
            <div className={styles.branch}>
              <span className={styles.branchLabel}>{t('homeGitBranch.mergeRequestTarget')}</span>
              <span className={styles.branchValue} title={targetBranch}>{targetBranch}</span>
            </div>
            <span className={styles.repository} title={repositoryUrl}>{repositoryUrl}</span>
          </div>

          <div className={styles.field}>
            <div className={styles.fieldHeader}>
              <label htmlFor={`git-mr-description-input-${projectId}`}>
                {t('homeGitBranch.mergeRequestDescriptionLabel')}
              </label>
            </div>
            <textarea
              id={`git-mr-description-input-${projectId}`}
              data-dialog-control=""
              className={styles.textarea}
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
              }}
              placeholder={t('homeGitBranch.mergeRequestDescriptionPlaceholder')}
              rows={7}
            />
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="default" onClick={onClose} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={!canSubmit}>
            {submitting ? t('homeGitBranch.submittingMergeRequest') : t('homeGitBranch.submitMergeRequest')}
          </Button>
        </DialogFooter>
      </div>
    </Dialog>
  );

  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, document.body);
}
