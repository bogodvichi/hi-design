'use client';

import { useEffect, useRef, useState } from 'react';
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
  ProjectGitMergeRequestReadinessResponse,
  ProjectGitMergeRequestResponse,
} from '@open-design/contracts';
import { useT } from '../i18n';
import { ProjectGitOperationError } from '../state/project-git';
import { Icon } from './Icon';
import styles from './GitMergeRequestDialog.module.css';

interface Props {
  projectId: string;
  repositoryUrl: string;
  sourceBranch: string;
  targetBranch: string;
  readiness: ProjectGitMergeRequestReadinessResponse | null;
  checking?: 'fetching' | 'checking';
  onClose: () => void;
  onSubmit: (description: string) => Promise<ProjectGitMergeRequestResponse>;
  onGenerateDraft: () => Promise<string>;
  onSubmitted: (result: ProjectGitMergeRequestResponse) => void;
}

function draftError(error: unknown): string | null {
  if (error instanceof ProjectGitOperationError) {
    if (error.code === 'EMPTY_CONTEXT') return 'emptyContext';
    if (error.code === 'EMPTY_DRAFT') return 'emptyDraft';
    if (error.code === 'MODEL_UNAVAILABLE') return 'modelUnavailable';
  }
  return 'failed';
}

export function GitMergeRequestDialog({
  projectId,
  repositoryUrl,
  sourceBranch,
  targetBranch,
  readiness,
  checking,
  onClose,
  onSubmit,
  onGenerateDraft,
  onSubmitted,
}: Props) {
  const t = useT();
  const [description, setDescription] = useState('');
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const userEditedRef = useRef(false);

  const busy = generating || submitting;
  const isChecking = checking !== undefined;
  const canMerge = readiness?.state === 'ready';
  const controlsDisabled = isChecking || busy || !canMerge;
  const canSubmit = canMerge && description.trim().length > 0 && !controlsDisabled;

  useEffect(() => {
    if (userEditedRef.current) return;
    setDescription(readiness?.committedMessage ?? '');
  }, [readiness?.committedMessage]);

  async function generateDraft() {
    if (controlsDisabled) return;
    setGenerating(true);
    setError(null);
    try {
      const draft = await onGenerateDraft();
      userEditedRef.current = true;
      setDescription(draft);
      if (!draft.trim()) setError(t('homeGitBranch.aiDraftEmpty'));
    } catch (caught) {
      const kind = draftError(caught);
      if (kind === 'modelUnavailable') setError(t('homeGitBranch.aiModelUnavailable'));
      else if (kind === 'emptyContext') setError(t('homeGitBranch.noMergeRequestChanges'));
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
      const result = await onSubmit(description.trim());
      onSubmitted(result);
      onClose();
    } catch (caught) {
      if (caught instanceof ProjectGitOperationError && caught.code === 'GIT_COMMIT_REQUIRED') {
        setError(t('homeGitBranch.commitRequiredBeforeMerge'));
      } else if (caught instanceof ProjectGitOperationError && caught.code === 'GIT_NOTHING_TO_MERGE') {
        setError(t('homeGitBranch.noMergeRequestChanges'));
      } else {
        setError(t('homeGitBranch.mergeRequestFailed'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const notice = readiness?.state === 'already-merged'
    ? t('homeGitBranch.noMergeRequestChanges')
    : readiness?.state === 'needs-commit'
      ? t('homeGitBranch.commitRequiredBeforeMerge')
      : null;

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
              id={`git-mr-description-input-${projectId}`}
              data-dialog-control=""
              className={styles.textarea}
              value={description}
              onChange={(event) => {
                userEditedRef.current = true;
                setDescription(event.target.value);
              }}
              placeholder={t('homeGitBranch.mergeRequestDescriptionPlaceholder')}
              rows={7}
              disabled={controlsDisabled}
            />
            {!isChecking && error ? (
              <p className={styles.fieldError} role="alert">{error}</p>
            ) : !isChecking && notice ? (
              <p className={styles.notice}>{notice}</p>
            ) : null}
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
                : t('homeGitBranch.checkingLocalMergeUpdates')}
            </span>
          </div>
        ) : null}
      </div>
    </Dialog>
  );

  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, document.body);
}
