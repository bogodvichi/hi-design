import { useEffect, useRef, useState, type FormEvent } from 'react';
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
import { userFacingError } from '../utils/userFacingError';
import { openIrdmsProject } from './irdmsLaunch';
import { notifyToast } from './toast-context';
import { Icon } from './Icon';
import styles from './ProjectConfigDialog.module.css';

type ProjectConfigTab = 'info' | 'git';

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

interface Props {
  onClose: () => void;
  teamId: string;
  title: string;
  workspaceContext: WorkspaceCollabContext | null;
  operator: { memberId: string } | null;
}

export function ProjectConfigDialog({ onClose, teamId, title, workspaceContext, operator }: Props) {
  const t = useT();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [activeTab, setActiveTab] = useState<ProjectConfigTab>('info');
  const [name, setName] = useState(title.trim());
  const [description, setDescription] = useState('');
  const [projectNumber, setProjectNumber] = useState('');
  const [initialName, setInitialName] = useState(title.trim());
  const [initialDescription, setInitialDescription] = useState('');
  const [detailLoaded, setDetailLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [irdmsInfoLoading, setIrdmsInfoLoading] = useState(false);
  const [irdmsOpening, setIrdmsOpening] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isIrdms = workspaceContext?.workspaceKind === 'irdms';

  // Tabs are persistent toolbar controls; the body scroll resets so each
  // panel starts from the top (standards/dialogs.md).
  function switchTab(next: ProjectConfigTab) {
    setActiveTab(next);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }

  function handleClose() {
    if (!saving) onClose();
  }

  // Link/unlink flows need an upstream workspace mutation that does not
  // exist yet; surface an honest notice instead of faking a save.
  function handleLinkAction() {
    notifyToast({ message: t('projectConfig.linkNotAvailable'), tone: 'default' });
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

  useEffect(() => {
    let cancelled = false;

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
        setProjectNumber(irdmsProjectId);
        setInitialName(nextName);
        setInitialDescription(nextDescription);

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
            nextDescription = sourceDescription;
            setDescription(nextDescription);
            setInitialDescription(nextDescription);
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
  }, [teamId, title, t, isIrdms]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(t('projectConfig.nameRequired'));
      nameRef.current?.focus();
      return;
    }
    setNameError(null);
    if (trimmed === initialName && description === initialDescription) {
      handleClose();
      return;
    }
    if (!operator) {
      setError(t('projectConfig.saveFailed'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/hdw/api/team/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          workspace_name: trimmed,
          operator_member_id: operator.memberId,
          description,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        setError(userFacingError(body?.error ?? body?.msg ?? `HTTP ${res.status}`, t, 'feedback.saveFailed'));
        return;
      }
      notifyToast({ message: t('projectConfig.saved'), tone: 'success' });
      if (trimmed !== initialName) {
        window.dispatchEvent(new CustomEvent('hdw:team-renamed', { detail: { teamId, newName: trimmed } }));
      }
      onClose();
    } catch (err) {
      setError(userFacingError(err, t, 'feedback.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      as="form"
      className={styles.dialog}
      onClose={handleClose}
      closeOnEscape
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
          disabled={saving}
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
                  {isIrdms ? t('newTeam.tabIrdms') : t('newTeam.tabOther')}
                </span>
                {isIrdms && projectNumber ? (
                  <button
                    type="button"
                    className={styles.linkBtn}
                    onClick={() => void handleOpenIrdmsProject()}
                    disabled={irdmsOpening}
                    aria-label={`${t('projectConfig.projectNumber')} ${projectNumber}`}
                  >
                    {projectNumber}
                  </button>
                ) : null}
              </div>
              <div className={styles.barActions}>
                {isIrdms ? (
                  <>
                    <button type="button" className={styles.linkBtn} onClick={handleLinkAction}>
                      {t('projectConfig.changeLink')}
                    </button>
                    <button type="button" className={styles.linkBtn} onClick={handleLinkAction}>
                      {t('projectConfig.unlink')}
                    </button>
                  </>
                ) : (
                  <button type="button" className={styles.linkBtn} onClick={handleLinkAction}>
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
                  setName(event.target.value);
                  if (event.target.value.trim()) setNameError(null);
                }}
                onBlur={() => {
                  if (!name.trim()) setNameError(t('projectConfig.nameRequired'));
                }}
                placeholder={t('newTeam.namePlaceholder')}
                maxLength={64}
                autoComplete="off"
                disabled={saving}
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
            <div data-dialog-field="" className={styles.field}>
              <label htmlFor="project-config-description">{t('newTeam.descriptionLabel')}</label>
              <textarea
                data-dialog-control=""
                id="project-config-description"
                className={styles.textarea}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={isIrdms ? undefined : t('newTeam.descriptionPlaceholder')}
                maxLength={isIrdms ? undefined : 280}
                readOnly={isIrdms}
                rows={6}
                disabled={saving}
              />
            </div>
            {isIrdms ? <p className={styles.hint}>{t('projectConfig.irdmsNameHint')}</p> : null}
          </>
        ) : (
          <div className={styles.gitEmpty} data-testid="project-config-git-empty">
            <span className={styles.gitEmptyIcon} aria-hidden>
              <Icon name="fork" size={28} />
            </span>
            <p className={styles.gitEmptyTitle}>{t('projectConfig.gitEmpty')}</p>
            <p className={styles.hint}>{t('projectConfig.gitEmptyHint')}</p>
          </div>
        )}
        {error ? <p className={styles.error}>{error}</p> : null}
      </DialogBody>
      <DialogFooter>
        <div data-dialog-part="actions" className={styles.footerActions}>
          <button type="button" className={styles.cancelBtn} onClick={handleClose} disabled={saving}>
            {t('newTeam.cancel')}
          </button>
          <button
            type="submit"
            className={styles.saveBtn}
            disabled={saving || irdmsInfoLoading || !detailLoaded || !name.trim()}
          >
            {saving ? t('projectConfig.saving') : t('projectConfig.save')}
          </button>
        </div>
      </DialogFooter>
    </Dialog>
  );
}
