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
import type {
  ProjectGitCommitResponse,
  ProjectGitMergeRequestReadinessResponse,
} from '@open-design/contracts';
import { useT } from '../i18n';
import { ProjectGitOperationError } from '../state/project-git';
import { Icon } from './Icon';
import styles from './GitCommitDialog.module.css';

interface Props {
  projectId: string;
  repositoryUrl: string;
  readiness: ProjectGitMergeRequestReadinessResponse | null;
  checking?: 'fetching' | 'checking';
  onClose: () => void;
  onSubmit: (message: string) => Promise<ProjectGitCommitResponse>;
  onGenerateDraft: () => Promise<string>;
  onSubmitted: (result: ProjectGitCommitResponse) => void;
  onNothingToCommit: () => void;
}

function draftError(error: unknown): string | null {
  if (error instanceof ProjectGitOperationError) {
    if (error.code === 'EMPTY_CONTEXT') return 'emptyContext';
    if (error.code === 'EMPTY_DRAFT') return 'emptyDraft';
    if (error.code === 'MODEL_UNAVAILABLE') return 'modelUnavailable';
  }
  return 'failed';
}

export function GitCommitDialog({
  projectId,
  repositoryUrl,
  readiness,
  checking,
  onClose,
  onSubmit,
  onGenerateDraft,
  onSubmitted,
  onNothingToCommit,
}: Props) {
  const t = useT();
  const [message, setMessage] = useState('');
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const busy = generating || submitting;
  const isChecking = checking !== undefined;
  const canCommit = readiness?.state === 'needs-commit';
  const controlsDisabled = isChecking || busy || !canCommit;
  const canSubmit = canCommit && message.trim().length > 0 && !controlsDisabled;

  async function generateDraft() {
    if (controlsDisabled) return;
    setGenerating(true);
    setError(null);
    try {
      const draft = await onGenerateDraft();
      setMessage(draft);
      if (!draft.trim()) setError(t('homeGitBranch.aiDraftEmpty'));
    } catch (caught) {
      const kind = draftError(caught);
      if (kind === 'modelUnavailable') setError(t('homeGitBranch.aiModelUnavailable'));
      else if (kind === 'emptyContext') {
        onNothingToCommit();
        onClose();
      }
      else if (kind === 'emptyDraft') setError(t('homeGitBranch.aiDraftEmpty'));
      else setError(t('homeGitBranch.aiDraftFailed'));
    } finally {
      setGenerating(false);
    }
  }

  async function submit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const result = await onSubmit(message.trim());
      onSubmitted(result);
      onClose();
    } catch (caught) {
      if (caught instanceof ProjectGitOperationError && caught.code === 'GIT_NOTHING_TO_COMMIT') {
        onNothingToCommit();
        onClose();
      } else {
        setError(t('homeGitBranch.commitFailed'));
      }
    } finally {
      setSubmitting(false);
    }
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
              <Button
                variant="subtle"
                onClick={() => void generateDraft()}
                disabled={controlsDisabled}
              >
                <Icon name="sparkles" size={14} />
                <span>{generating ? t('homeGitBranch.generatingDraft') : t('homeGitBranch.generateDraft')}</span>
              </Button>
            </div>
            <textarea
              id={`git-commit-message-${projectId}`}
              data-dialog-control=""
              className={styles.textarea}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              placeholder={t('homeGitBranch.commitMessagePlaceholder')}
              rows={7}
              disabled={controlsDisabled}
            />
            {!isChecking && readiness?.state !== 'needs-commit' ? (
              <p className={styles.notice}>{t('homeGitBranch.noCommitChanges')}</p>
            ) : !isChecking && error ? (
              <p className={styles.fieldError} role="alert">{error}</p>
            ) : null}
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
        {checking ? (
          <div
            className={styles.checkingOverlay}
            role="status"
            aria-live="polite"
            aria-busy="true"
          >
            <Icon className={styles.checkingSpinner} name="spinner" size={18} />
            <span>
              {checking === 'fetching'
                ? t('homeGitBranch.fetchingRemoteUpdates')
                : t('homeGitBranch.checkingLocalCommitUpdates')}
            </span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );

  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, document.body);
}
