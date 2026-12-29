import { Modal } from './Modal';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogToolbar,
} from '@open-design/components';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { useGitRepositoryConfig } from './CreateGitRepositoryDialog';
import { userFacingError } from '../utils/userFacingError';
import { openIrdmsProject } from './irdmsLaunch';
import { notifyToast } from './toast-context';
import { Icon } from './Icon';
import styles from './ProjectConfigDialog.module.css';

type ProjectConfigTab = 'info' | 'git';
type ProjectConfigOperatorRole = 'owner' | 'admin' | 'member' | 'guest';

interface TeamDetailPayload {
  code?: number;
  error?: unknown;
  msg?: unknown;
  data?: {
    workspace_name?: unknown;
    description?: unknown;
    irdms_project_id?: unknown;
  };
}


interface IrdmsProjectInfoPayload {
  ok?: boolean;
  msg?: unknown;
  data?: {
    projName?: unknown;
    introDuction?: unknown;
  };
}

interface HdwApiPayload<TData = unknown> {
  code?: unknown;
  error?: unknown;
  data?: TData;
}

const PROJECT_DETAILS_AUTOSAVE_DEBOUNCE_MS = 300;

async function readHdwResponse<TData>(response: Response, fallbackMessage: string): Promise<TData> {
  const body = await response.json().catch(() => null) as HdwApiPayload<TData> | null;
  if (!response.ok || typeof body?.code !== 'number' || body.code !== 0) {
    const message = typeof body?.error === 'string' && body.error.trim()
      ? body.error.trim()
      : fallbackMessage;
    throw new Error(message);
  }
  return body.data as TData;
}

interface Props {
  onClose: () => void;
  teamId: string;
  title: string;
  workspaceContext: WorkspaceCollabContext | null;
  operator: { memberId: string; role: ProjectConfigOperatorRole } | null;
  onChangeProject?: () => void;
  onLinkProject?: () => void;
  onUnlinked?: () => void | Promise<void>;
  nestedDialogOpen?: boolean;
  refreshKey?: number;
}


export function ProjectConfigDialog({
  onClose,
  teamId,
  title,
  workspaceContext,
  operator,
  onChangeProject,
  onLinkProject,
  onUnlinked,
  nestedDialogOpen = false,
  refreshKey = 0,
}: Props) {
  const t = useT();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const detailsRef = useRef({ name: title.trim(), description: '' });
  const initialDetailsRef = useRef({ name: title.trim(), description: '' });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const closeAfterSaveRef = useRef(false);
  const [activeTab, setActiveTab] = useState<ProjectConfigTab>('info');
  const [name, setName] = useState(title.trim());
  const [description, setDescription] = useState('');
  const [projectNumber, setProjectNumber] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [initialName, setInitialName] = useState(title.trim());
  const [initialDescription, setInitialDescription] = useState('');
  const [detailLoaded, setDetailLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [irdmsInfoLoading, setIrdmsInfoLoading] = useState(false);
  const [irdmsOpening, setIrdmsOpening] = useState(false);
  const [showUnlinkConfirm, setShowUnlinkConfirm] = useState(false);
  const [showChangeConfirm, setShowChangeConfirm] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const isIrdms = workspaceContext?.workspaceKind === 'irdms';
  const canEdit = operator?.role === 'owner' || operator?.role === 'admin';
  const {
    panel: gitPanel, footer: gitFooter, title: gitTitle, back: gitBack, isMutating: isGitMutating,
  } = useGitRepositoryConfig({
    activeScope: 'project',
    teamId,
    operatorMemberId: operator?.memberId,
    canManageProject: canEdit,
    enabled: activeTab === 'git',
  });
  const actionDisabled = !canEdit || saving || isGitMutating || unlinking;

  // Tabs are persistent toolbar controls; the body scroll resets so each
  // panel starts from the top (standards/dialogs.md).
  function switchTab(next: ProjectConfigTab) {
    setActiveTab(next);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }

  function handleClose() {
    if (isGitMutating || unlinking || showUnlinkConfirm || showChangeConfirm || nestedDialogOpen) return;
    if (savingRef.current) {
      closeAfterSaveRef.current = true;
      return;
    }

    const current = detailsRef.current;
    const trimmed = current.name.trim();
    const hasPendingDetails = Boolean(
      detailLoaded
      && canEdit
      && operator
      && !irdmsInfoLoading
      && trimmed
      && (
        trimmed !== initialDetailsRef.current.name
        || current.description !== initialDetailsRef.current.description
      ),
    );
    if (hasPendingDetails) {
      closeAfterSaveRef.current = true;
      void saveProjectDetails();
      return;
    }
    onClose();
  }

  function validateName(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return t('projectConfig.nameRequired');
    return null;
  }

  function openUnlinkConfirm() {
    if (!canEdit || saving || isGitMutating) return;
    setUnlinkError(null);
    setShowUnlinkConfirm(true);
  }

  function openChangeProjectConfirm() {
    if (!canEdit || nestedDialogOpen) return;
    setShowChangeConfirm(true);
  }

  async function unlinkIrdms() {
    if (!operator || unlinking) return;
    setUnlinking(true);
    setUnlinkError(null);
    try {
      const res = await fetch('/api/hdw/api/team/unlink-irdms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          operator_member_id: operator.memberId,
        }),
      });
      await readHdwResponse<unknown>(res, t('projectConfig.unlinkFailed'));
      await onUnlinked?.();
      setShowUnlinkConfirm(false);
    } catch (err) {
      setUnlinkError(userFacingError(err, t, 'projectConfig.unlinkFailed'));
    } finally {
      setUnlinking(false);
    }
  }

  async function copySourceProjectNumber() {
    if (!projectNumber) return;
    const copied = await copyToClipboard(projectNumber);
    notifyToast({
      message: t(
        copied
          ? 'projectConfig.sourceProjectNumberCopied'
          : 'projectConfig.sourceProjectNumberCopyFailed',
      ),
      tone: copied ? 'success' : 'default',
    });
  }

  async function handleOpenIrdmsProject() {
    if (!projectNumber || irdmsOpening) return;
    setIrdmsOpening(true);
    try {
      const opened = await openIrdmsProject(projectNumber);
      if (!opened) setError(t('projectConfig.openProjectFailed'));
    } catch (err) {
      setError(userFacingError(err, t, 'projectConfig.openProjectFailed'));
    } finally {
      setIrdmsOpening(false);
    }
  }

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setDetailLoaded(false);
    setIrdmsInfoLoading(false);
    setSourceName('');
    setProjectNumber('');
    setError(null);

    async function loadDetail() {
      try {
        const res = await fetch(`/api/hdw/api/team/${encodeURIComponent(teamId)}`);
        const body = await res.json().catch(() => null) as TeamDetailPayload | null;
        if (!res.ok || body?.code !== 0) {
          throw new Error(
            typeof body?.error === 'string'
              ? body.error
              : typeof body?.msg === 'string'
                ? body.msg
                : `HTTP ${res.status}`,
          );
        }
        if (cancelled) return;

        const detailName = typeof body.data?.workspace_name === 'string'
          ? body.data.workspace_name.trim()
          : '';
        const detailDescription = typeof body.data?.description === 'string'
          ? body.data.description
          : '';
        const irdmsProjectId = typeof body.data?.irdms_project_id === 'string'
          ? body.data.irdms_project_id.trim()
          : '';
        const nextName = detailName || title.trim();
        let nextDescription = detailDescription;
        setDetailLoaded(true);
        setName(nextName);
        setDescription(nextDescription);
        detailsRef.current = { name: nextName, description: nextDescription };
        setProjectNumber(irdmsProjectId);
        setInitialName(nextName);
        setInitialDescription(nextDescription);
        initialDetailsRef.current = { name: nextName, description: nextDescription };

        if (isIrdms && irdmsProjectId) {
          setIrdmsInfoLoading(true);
          try {
            const sourceRes = await fetch('/api/hik/irdms/projectInfo', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ irdmsProjectId }),
            });
            const sourceBody = await sourceRes.json().catch(() => null) as IrdmsProjectInfoPayload | null;
            if (!sourceRes.ok || !sourceBody?.ok) {
              throw new Error(
                typeof sourceBody?.msg === 'string'
                  ? sourceBody.msg
                  : `HTTP ${sourceRes.status}`,
              );
            }
            if (cancelled) return;

            const sourceDescription = typeof sourceBody.data?.introDuction === 'string'
              ? sourceBody.data.introDuction.trim()
              : '';
            const sourceProjectName = typeof sourceBody.data?.projName === 'string'
              ? sourceBody.data.projName.trim()
              : '';
            setSourceName(sourceProjectName);
            nextDescription = sourceDescription || detailDescription;
            setDescription(nextDescription);
            detailsRef.current = { name: detailsRef.current.name, description: nextDescription };
            setInitialDescription(nextDescription);
            initialDetailsRef.current = {
              name: initialDetailsRef.current.name,
              description: nextDescription,
            };
          } catch (sourceError) {
            if (!cancelled) {
              setError(userFacingError(sourceError, t, 'newTeam.irdmsLoadFailed'));
            }
          } finally {
            if (!cancelled) setIrdmsInfoLoading(false);
          }
        }
      } catch (err) {
        if (!cancelled) setError(userFacingError(err, t, 'feedback.saveFailed'));
      }
      finally {
        if (!cancelled) setIrdmsInfoLoading(false);
      }
    }

    void loadDetail();
    return () => {
      cancelled = true;
    };
  }, [teamId, title, t, isIrdms, workspaceContext?.irdmsProjectId, refreshKey]);

  async function saveProjectDetails() {
    if (savingRef.current) return false;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    const current = detailsRef.current;
    const trimmed = current.name.trim();
    const nextNameError = validateName(trimmed);
    if (nextNameError) {
      setNameError(nextNameError);
      nameRef.current?.focus();
      return false;
    }
    const initial = initialDetailsRef.current;
    if (trimmed === initial.name && current.description === initial.description) {
      if (closeAfterSaveRef.current) {
        closeAfterSaveRef.current = false;
        onClose();
      }
      return true;
    }
    if (!operator) {
      setError(t('projectConfig.saveFailed'));
      return false;
    }
    if (!detailLoaded || irdmsInfoLoading) {
      return false;
    }

    savingRef.current = true;
    setSaving(true);
    setError(null);
    let shouldClose = false;
    try {
      const res = await fetch('/api/hdw/api/team/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          workspace_name: trimmed,
          operator_member_id: operator.memberId,
          description: current.description,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        closeAfterSaveRef.current = false;
        setError(userFacingError(body?.error ?? body?.msg ?? `HTTP ${res.status}`, t, 'feedback.saveFailed'));
        return false;
      }
      const savedDetails = { name: trimmed, description: current.description };
      initialDetailsRef.current = savedDetails;
      setInitialName(savedDetails.name);
      setInitialDescription(savedDetails.description);
      if (trimmed !== initial.name) {
        window.dispatchEvent(new CustomEvent('hdw:team-renamed', { detail: { teamId, newName: trimmed } }));
      }
      const latest = detailsRef.current;
      shouldClose = Boolean(
        closeAfterSaveRef.current
        && latest.name.trim() === savedDetails.name
        && latest.description === savedDetails.description,
      );
      if (shouldClose) closeAfterSaveRef.current = false;
      return true;
    } catch (err) {
      closeAfterSaveRef.current = false;
      setError(userFacingError(err, t, 'feedback.saveFailed'));
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (shouldClose) onClose();
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (activeTab === 'info') await saveProjectDetails();
  }

  useEffect(() => {
    if (!detailLoaded || !canEdit || !operator || irdmsInfoLoading) return;
    const trimmed = name.trim();
    const initial = initialDetailsRef.current;
    if (!trimmed || (trimmed === initial.name && description === initial.description)) return;

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void saveProjectDetails();
    }, PROJECT_DETAILS_AUTOSAVE_DEBOUNCE_MS);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [
    canEdit,
    description,
    detailLoaded,
    initialDescription,
    initialName,
    irdmsInfoLoading,
    name,
    operator,
  ]);

  return (
    <>
    <Dialog
      as="form"
      className={styles.dialog}
      onClose={handleClose}
      closeOnEscape={!showUnlinkConfirm && !showChangeConfirm && !nestedDialogOpen}
      ariaLabelledBy="project-config-title"
      onSubmit={handleSubmit}
    >
      <DialogHeader>
        <DialogTitle id="project-config-title">{t('teamSpace.projectSettings')}</DialogTitle>
        <button
          type="button"
          data-dialog-part="close"
          aria-label={t('newTeam.close')}
          onClick={handleClose}
          disabled={nestedDialogOpen || isGitMutating || unlinking || showUnlinkConfirm || showChangeConfirm}
        >
          <Icon name="close" size={16} />
        </button>
      </DialogHeader>
      <DialogToolbar className={styles.toolbar}>
        <div className={styles.tabs} role="tablist" aria-label={t('projectConfig.tabsLabel')} data-dialog-tabs="">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'info'}
            className={styles.tab}
            onClick={() => switchTab('info')}
          >
            {t('projectConfig.tabInfo')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'git'}
            className={styles.tab}
            onClick={() => switchTab('git')}
          >
            {t('projectConfig.tabGit')}
          </button>
        </div>
      </DialogToolbar>
      <DialogBody ref={bodyRef} aria-busy={irdmsInfoLoading ? true : undefined}>
        {activeTab === 'info' ? (
          <>
            <div className={styles.infoBar}>
              <div className={styles.barLeft}>
                <span className={styles.typeLabel}>
                  {isIrdms ? t('newTeam.tabIrdms') : t('newTeam.tabNormal')}
                </span>
              </div>
              <div className={styles.barActions}>
                {isIrdms ? (
                  <>
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={openChangeProjectConfirm}
                      disabled={actionDisabled}
                    >
                      {t('projectConfig.changeLink')}
                    </button>
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={openUnlinkConfirm}
                      disabled={actionDisabled}
                    >
                      {t('projectConfig.unlink')}
                    </button>
                  </>
                ) : (
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={onLinkProject}
                      disabled={actionDisabled}
                    >
                    {t('projectConfig.link')}
                  </button>
                )}
              </div>
            </div>
            <div data-dialog-field="" className={styles.field}>
              <label htmlFor="project-config-name" data-required>
                {t('newTeam.nameLabel')}
              </label>
              <input
                data-dialog-control=""
                ref={nameRef}
                id="project-config-name"
                type="text"
                value={name}
                onChange={(event) => {
                  const value = event.target.value;
                  detailsRef.current = { ...detailsRef.current, name: value };
                  setName(value);
                  setNameError(validateName(value));
                }}
                onBlur={() => {
                  const nextNameError = validateName(detailsRef.current.name);
                  setNameError(nextNameError);
                  if (!nextNameError) void saveProjectDetails();
                }}
                placeholder={t('newTeam.namePlaceholder')}
                maxLength={64}
                autoComplete="off"
                disabled={!canEdit}
                aria-required
                aria-invalid={nameError ? true : undefined}
                aria-describedby={nameError ? 'project-config-name-error' : undefined}
              />
              {nameError ? (
                <p id="project-config-name-error" className={styles.fieldError} role="alert">
                  {nameError}
                </p>
              ) : null}
            </div>
            {isIrdms ? (
              <div data-dialog-field="" className={styles.field}>
                <label htmlFor="project-config-source-name">
                  {t('projectConfig.sourceProjectName')}
                </label>
                <input
                  data-dialog-control=""
                  id="project-config-source-name"
                  type="text"
                  value={sourceName}
                  disabled
                />
              </div>
            ) : null}
            <div data-dialog-field="" className={styles.field}>
              <label htmlFor="project-config-description">
                {isIrdms ? t('projectConfig.sourceProjectDescription') : t('newTeam.descriptionLabel')}
              </label>
              <textarea
                data-dialog-control=""
                id="project-config-description"
                className={styles.textarea}
                value={description}
                onChange={(event) => {
                  const value = event.target.value;
                  detailsRef.current = { ...detailsRef.current, description: value };
                  setDescription(value);
                }}
                onBlur={() => void saveProjectDetails()}
                placeholder={isIrdms ? undefined : t('newTeam.descriptionPlaceholder')}
                maxLength={isIrdms ? undefined : 280}
                rows={6}
                disabled={!canEdit || isIrdms}
              />
            </div>
            {isIrdms && projectNumber ? (
              <div data-dialog-field="" className={`${styles.field} ${styles.sourceNumberField}`}>
                <span>{t('projectConfig.sourceProjectNumber')}</span>
                <span className={styles.sourceNumberValue}>
                  <button
                    type="button"
                    className={styles.linkBtn}
                    onClick={() => void handleOpenIrdmsProject()}
                    disabled={irdmsOpening}
                    aria-label={`${t('projectConfig.sourceProjectNumber')} ${projectNumber}`}
                  >
                    {projectNumber}
                  </button>
                  <button
                    type="button"
                    className={styles.sourceNumberCopyButton}
                    onClick={() => void copySourceProjectNumber()}
                    aria-label={t('projectConfig.copySourceProjectNumber')}
                    title={t('projectConfig.copySourceProjectNumber')}
                  >
                    <Icon name="copy" size={14} aria-hidden />
                  </button>
                </span>
              </div>
            ) : null}
            {isIrdms ? <p className={styles.hint}>{t('projectConfig.irdmsNameHint')}</p> : null}
          </>
        ) : (
          <>
            {gitBack && <strong>{gitTitle}</strong>}
            {gitPanel}
          </>
        )}
        {error ? <p className={styles.error}>{error}</p> : null}
      </DialogBody>
      {activeTab === 'git' && gitFooter}
    </Dialog>
    {showChangeConfirm ? createPortal(
      <ChangeIrdmsConfirmDialog
        onCancel={() => setShowChangeConfirm(false)}
        onConfirm={() => {
          setShowChangeConfirm(false);
          onChangeProject?.();
        }}
      />,
      document.body,
    ) : null}
    {showUnlinkConfirm ? createPortal(
      <UnlinkIrdmsConfirmDialog
        busy={unlinking}
        error={unlinkError}
        onCancel={() => {
          if (!unlinking) {
            setShowUnlinkConfirm(false);
            setUnlinkError(null);
          }
        }}
        onConfirm={() => void unlinkIrdms()}
      />,
      document.body,
    ) : null}
    </>
  );
}

function UnlinkIrdmsConfirmDialog({
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  return (
    <Modal
      alert
      title={t('projectConfig.unlinkConfirmTitle')}
      description={t('projectConfig.unlinkConfirmMessage')}
      cancelLabel={t('common.back')}
      confirmLabel={t('projectConfig.unlinkConfirmAction')}
      busy={busy}
      busyLabel={t('projectConfig.unlinking')}
      onCancel={onCancel}
      onConfirm={onConfirm}
      testId="unlink-irdms-confirm-dialog"
    >
      {error ? <p className={styles.fieldError} role="alert">{error}</p> : null}
    </Modal>
  );
}

function ChangeIrdmsConfirmDialog({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  return (
    <Modal
      alert
      title={t('projectConfig.changeConfirmTitle')}
      description={t('projectConfig.changeConfirmMessage')}
      cancelLabel={t('common.cancel')}
      confirmLabel={t('projectConfig.changeConfirmAction')}
      onCancel={onCancel}
      onConfirm={onConfirm}
      testId="change-irdms-confirm-dialog"
    />
  );
}
