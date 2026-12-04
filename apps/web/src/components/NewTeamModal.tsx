import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { modalOverlay, modalContent } from '../motion';
import { useT } from '../i18n';
import { getStoredUsername, getStoredUserInfo } from '../auth/auth';
import { userFacingError } from '../utils/userFacingError';
import { Icon } from './Icon';
import { PersonPicker, type Person } from './PersonPicker';
import styles from './NewTeamModal.module.css';

export interface NewTeamFormValue {
  name: string;
  description: string;
  members: Person[];
}

export interface NewTeamCreatedResult {
  workspace_id: string;
  workspace_name: string;
  workspace_member_id?: string;
  member_count: number;
  irdms_project_id?: string | null;
  workspace_kind?: 'irdms' | 'normal';
}

interface IrdmsProject {
  projId?: string;
  projNum?: string;
  projName?: string;
  [key: string]: unknown;
}

interface TeamDetailPayload {
  code?: number;
  data?: {
    workspace_name?: unknown;
    irdms_project_id?: unknown;
  };
}

interface MyTeamsPayload {
  code?: number;
  data?: {
    teams?: unknown;
  };
}

type ProjectTab = 'irdms' | 'other';
type NewTeamMode = 'create' | 'change' | 'link';
const IRDMS_PROJECT_PAGE_SIZE = 6;
const IRDMS_PROJECT_MAX_PAGES = 20;

function selectedIrdmsProjectRef(project: IrdmsProject): string {
  return project.projNum?.trim() || project.projId?.trim() || '';
}

function toProjectRef(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated?: (result: NewTeamCreatedResult) => void | Promise<void>;
  mode?: NewTeamMode;
  workspaceId?: string;
  currentName?: string;
  operatorMemberId?: string;
  stacked?: boolean;
}

function formatIrdmsProject(project: IrdmsProject): string {
  const name = project.projName?.trim() || '';
  const num = project.projNum?.trim() || '';
  return num ? `（${num}）${name}` : name;
}

interface OwnerIdentity {
  username: string;
  displayname: string;
  email: string;
  empid: string;
}

function identityText(value: unknown): string {
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function emailLocalPart(value: unknown): string {
  const email = identityText(value);
  return email.includes('@') ? email.split('@')[0] ?? '' : '';
}

function buildOwnerIdentity(username: string, userInfo: any): OwnerIdentity {
  return {
    username: typeof username === 'string' ? username.trim() : '',
    displayname: typeof userInfo?.displayName === 'string' ? userInfo.displayName.trim() : '',
    email: typeof userInfo?.email === 'string' ? userInfo.email.trim() : '',
    empid: typeof userInfo?.empid === 'string' ? userInfo.empid.trim() : '',
  };
}

function isOwnerPerson(person: Person, owner: OwnerIdentity): boolean {
  const ownerIds = [owner.username, owner.empid, owner.email].map(identityText);
  const personIds = [
    identityText(person.englishName),
    identityText(person.empid),
    identityText(person.id),
    identityText(person.email),
    emailLocalPart(person.email),
  ];
  if (ownerIds.some((id) => id && personIds.includes(id))) return true;

  // 展示名只作为最后兜底；IRDMS 锁定成员通常已有 empid / email 精确匹配。
  const ownerDisplayName = identityText(owner.displayname);
  return !!(ownerDisplayName && [person.name, person.chineseName]
    .some((value) => identityText(value) === ownerDisplayName));
}

export function NewTeamModal({
  open,
  onClose,
  onCreated,
  mode = 'create',
  workspaceId,
  currentName,
  operatorMemberId,
  stacked = false,
}: Props) {
  return (
    <AnimatePresence>
      {open ? (
        <NewTeamModalBody
          onClose={onClose}
          onCreated={onCreated}
          mode={mode}
          workspaceId={workspaceId}
          currentName={currentName}
          operatorMemberId={operatorMemberId}
          stacked={stacked}
        />
      ) : null}
    </AnimatePresence>
  );
}

function NewTeamModalBody({
  onClose,
  onCreated,
  mode = 'create',
  workspaceId,
  currentName,
  operatorMemberId,
  stacked = false,
}: Omit<Props, 'open'>) {
  const t = useT();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const sourceIdentityRequestNoRef = useRef(0);
  const currentProjectNameRef = useRef(currentName?.trim() ?? '');
  const currentSourceNameRef = useRef('');
  const latestNameValueRef = useRef(currentName?.trim() ?? '');
  const nameEditedRef = useRef(false);
  const [activeTab, setActiveTab] = useState<ProjectTab>('irdms');
  const [irdmsProject, setIrdmsProject] = useState<IrdmsProject | null>(null);
  const [name, setName] = useState(mode === 'change' ? currentName?.trim() ?? '' : '');
  const [sourceIdentityReady, setSourceIdentityReady] = useState(mode !== 'change');
  const [followsSourceName, setFollowsSourceName] = useState(false);
  const [currentIrdmsProjectRef, setCurrentIrdmsProjectRef] = useState('');
  const [descriptions, setDescriptions] = useState<Record<ProjectTab, string>>({
    irdms: '',
    other: '',
  });
  const [membersByTab, setMembersByTab] = useState<Record<ProjectTab, Person[]>>({
    irdms: [],
    other: [],
  });
  const [irdmsMembersLoading, setIrdmsMembersLoading] = useState(false);
  const [irdmsMembersLoadFailed, setIrdmsMembersLoadFailed] = useState(false);
  const [irdmsDescriptionLoading, setIrdmsDescriptionLoading] = useState(false);
  const [irdmsDescriptionEditable, setIrdmsDescriptionEditable] = useState(true);
  const [memberDuplicate, setMemberDuplicate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isMutation = mode !== 'create';
  const mutationReady = !isMutation || Boolean(workspaceId?.trim() && operatorMemberId?.trim());

  const description = descriptions[activeTab];
  const members = membersByTab[activeTab];
  const memberListLabel = t(isMutation ? 'newTeam.mutationMembersLabel' : 'newTeam.inviteLabel');
  const isIrdmsSelected = activeTab === 'irdms' && irdmsProject != null;
  const owner = buildOwnerIdentity(getStoredUsername() ?? '', getStoredUserInfo());
  const projectName = activeTab === 'irdms'
    ? mode === 'change'
      ? name
      : irdmsProject?.projName ?? ''
    : name;
  const trimmedName = projectName.trim();
  // The upstream info/team APIs use projnum; keep the workspace bound to the
  // same reference that was used to load its source details.
  const selectedIrdmsRef = activeTab === 'irdms' && irdmsProject
    ? selectedIrdmsProjectRef(irdmsProject)
    : '';
  const sourceDetailsReady = !isMutation
    || (
      !irdmsMembersLoading
      && !irdmsDescriptionLoading
      && (mode !== 'change' || sourceIdentityReady)
    );
  const selectedProjectReady = mode === 'create' || Boolean(irdmsProject && selectedIrdmsRef);
  const canSubmit = mutationReady
    && selectedProjectReady
    && trimmedName.length > 0
    && sourceDetailsReady
    && !submitting;

  const updateProjectName = useCallback((value: string) => {
    latestNameValueRef.current = value;
    setName(value);
  }, []);

  useEffect(() => {
    const requestNo = ++sourceIdentityRequestNoRef.current;
    const fallbackName = currentName?.trim() ?? '';
    if (mode !== 'change') {
      setSourceIdentityReady(true);
      return;
    }

    currentProjectNameRef.current = fallbackName;
    currentSourceNameRef.current = '';
    nameEditedRef.current = false;
    updateProjectName(fallbackName);
    setFollowsSourceName(false);
    setCurrentIrdmsProjectRef('');
    setSourceIdentityReady(false);
    if (!workspaceId?.trim()) {
      setSourceIdentityReady(true);
      return;
    }

    async function loadSourceIdentity() {
      try {
        const teamRes = await fetch(`/api/hdw/api/team/${encodeURIComponent(workspaceId!.trim())}`);
        const teamBody = await teamRes.json().catch(() => null) as TeamDetailPayload | null;
        if (!teamRes.ok || teamBody?.code !== 0) return;
        if (requestNo !== sourceIdentityRequestNoRef.current) return;

        const workspaceName = typeof teamBody.data?.workspace_name === 'string'
          ? teamBody.data.workspace_name.trim()
          : '';
        const nextCurrentName = workspaceName || fallbackName;
        currentProjectNameRef.current = nextCurrentName;
        if (!nameEditedRef.current) {
          updateProjectName(nextCurrentName);
        }

        const currentIrdmsRef = toProjectRef(teamBody.data?.irdms_project_id);
        if (!currentIrdmsRef) return;
        setCurrentIrdmsProjectRef(currentIrdmsRef);
        const sourceRes = await fetch('/api/hik/irdms/projectInfo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ irdmsProjectId: currentIrdmsRef }),
        });
        const sourceBody = await sourceRes.json().catch(() => null) as {
          ok?: boolean;
          data?: { projName?: unknown };
        } | null;
        if (requestNo !== sourceIdentityRequestNoRef.current || !sourceRes.ok || !sourceBody?.ok) {
          return;
        }
        const sourceName = typeof sourceBody.data?.projName === 'string'
          ? sourceBody.data.projName.trim()
          : '';
        currentSourceNameRef.current = sourceName;
        const currentNameForComparison = latestNameValueRef.current.trim();
        setFollowsSourceName(Boolean(
          currentNameForComparison
          && sourceName
          && currentNameForComparison === sourceName
        ));
      } catch {
        // Without a reliable source comparison, preserve the current custom name.
      } finally {
        if (requestNo === sourceIdentityRequestNoRef.current) {
          setSourceIdentityReady(true);
        }
      }
    }

    void loadSourceIdentity();
  }, [currentName, mode, updateProjectName, workspaceId]);

  useEffect(() => {
    const requestNo = ++irdmsProjectInfoRequestNo;
    if (activeTab !== 'irdms' || !irdmsProject) {
      setIrdmsDescriptionLoading(false);
      return;
    }
    const projectRef = selectedIrdmsProjectRef(irdmsProject);
    if (!projectRef) {
      setIrdmsDescriptionLoading(false);
      return;
    }

    setDescriptions((current) => ({ ...current, irdms: '' }));
    setIrdmsDescriptionEditable(true);
    setIrdmsDescriptionLoading(true);

    async function loadDescription() {
      try {
        const resp = await fetch('/api/hik/irdms/projectInfo', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ irdmsProjectId: projectRef }),
        });
        const payload = await resp.json().catch(() => null) as {
          ok?: boolean;
          data?: { introDuction?: unknown };
        } | null;
        if (!payload?.ok) return;
        const introduction = payload.data?.introDuction;
        if (requestNo === irdmsProjectInfoRequestNo) {
          const description = typeof introduction === 'string' ? introduction.trim() : '';
          setIrdmsDescriptionEditable(description.length === 0);
          setDescriptions((current) => ({
            ...current,
            irdms: description,
          }));
        }
      } catch {
        // A failed lookup leaves the newly selected project description empty.
      } finally {
        if (requestNo === irdmsProjectInfoRequestNo) {
          setIrdmsDescriptionLoading(false);
        }
      }
    }

    void loadDescription();
  }, [activeTab, irdmsProject]);

  useEffect(() => {
    if (!irdmsProject) {
      setDescriptions((current) => ({ ...current, irdms: '' }));
      setIrdmsDescriptionEditable(true);
    }
  }, [irdmsProject]);

  useEffect(() => {
    const requestNo = ++irdmsTeamMembersRequestNo;
    if (!irdmsProject) {
      setMembersByTab((current) => ({ ...current, irdms: [] }));
      setIrdmsMembersLoading(false);
      setIrdmsMembersLoadFailed(false);
      return;
    }

    const projectRef = selectedIrdmsProjectRef(irdmsProject);
    if (!projectRef) {
      setMembersByTab((current) => ({ ...current, irdms: [] }));
      setIrdmsMembersLoading(false);
      setIrdmsMembersLoadFailed(false);
      return;
    }

    setMembersByTab((current) => ({ ...current, irdms: [] }));
    setIrdmsMembersLoading(true);
    setIrdmsMembersLoadFailed(false);
    setMemberDuplicate(false);

    async function loadTeamMembers() {
      try {
        const resp = await fetch('/api/hik/irdms/teamGroupTree', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ irdmsProjectId: projectRef, field: '' }),
        });
        const payload = await resp.json().catch(() => null) as {
          ok?: boolean;
          data?: { members?: unknown };
        } | null;
        if (requestNo !== irdmsTeamMembersRequestNo) return;
        const members = Array.isArray(payload?.data?.members)
          ? payload.data.members as Person[]
          : [];
        if (!resp.ok || !payload?.ok) {
          throw new Error(payload?.ok === false ? 'IRDMS_ERROR' : 'INVALID_RESPONSE');
        }
        setMembersByTab((current) => ({
          ...current,
          irdms: members.filter((person) => !isOwnerPerson(person, owner)),
        }));
        setIrdmsMembersLoading(false);
      } catch {
        if (requestNo !== irdmsTeamMembersRequestNo) return;
        setMembersByTab((current) => ({ ...current, irdms: [] }));
        setIrdmsMembersLoadFailed(true);
        setIrdmsMembersLoading(false);
      }
    }

    void loadTeamMembers();
  }, [irdmsProject]);

  useEffect(() => {
    if (activeTab === 'other') nameRef.current?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    setMemberDuplicate(false);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeTab, onClose, submitting]);

  function handleIrdmsProjectChange(next: IrdmsProject | null) {
    setDescriptions((current) => ({ ...current, irdms: '' }));
    setMembersByTab((current) => ({ ...current, irdms: [] }));
    setIrdmsDescriptionLoading(Boolean(next));
    setIrdmsDescriptionEditable(true);
    setIrdmsMembersLoading(Boolean(next));
    setIrdmsMembersLoadFailed(false);
    setMemberDuplicate(false);
    if (mode === 'change') {
      if (next && followsSourceName) {
        updateProjectName(next.projName?.trim() ?? '');
      } else if (!next && followsSourceName) {
        updateProjectName(currentProjectNameRef.current);
      }
    }
    setIrdmsProject(next);
  }

  function handleProjectNameChange(value: string) {
    nameEditedRef.current = true;
    updateProjectName(value);
    if (mode === 'change') {
      const sourceName = currentSourceNameRef.current;
      setFollowsSourceName(Boolean(
        sourceName
        && value.trim()
        && value.trim() === sourceName
      ));
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;

    const ownerUsername = getStoredUsername();
    if (!isMutation && !ownerUsername) {
      setError(t('newTeam.createError'));
      return;
    }
    if (isMutation && !mutationReady) {
      setError(t(mode === 'change' ? 'newTeam.changeError' : 'newTeam.linkError'));
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const memberPayload = membersByTab[activeTab]
        .filter((person) => !isOwnerPerson(person, owner))
        .map((person) => ({
          username:
            (person.englishName as string | undefined)?.trim()
            || (person.email as string | undefined)?.split('@')[0]
            || person.name,
          displayname:
            (person.chineseName as string | undefined)?.trim() || person.name,
          email: person.email || null,
        }));
      const endpoint = mode === 'change'
        ? '/api/hdw/api/team/change-irdms'
        : mode === 'link'
          ? '/api/hdw/api/team/link-irdms'
          : '/api/hdw/api/team/add';
      const requestBody = isMutation
        ? {
            workspace_id: workspaceId?.trim(),
            operator_member_id: operatorMemberId?.trim(),
            workspace_name: trimmedName,
            irdms_project_id: selectedIrdmsRef || null,
            irdms_project_num: selectedIrdmsRef || null,
            description: descriptions.irdms.trim(),
            ...(irdmsMembersLoadFailed ? {} : { members: memberPayload }),
          }
        : {
            workspace_name: trimmedName,
            owner_username: ownerUsername,
            owner_displayname: owner.displayname || undefined,
            owner_email: owner.email || undefined,
            irdms_project_id: selectedIrdmsRef || null,
            irdms_project_num: selectedIrdmsRef || null,
            description: descriptions[activeTab].trim(),
            members: memberPayload,
          };
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestBody),
      });

      const data = await resp.json().catch(() => null);
      if (!resp.ok || data?.code !== 0) {
        setError(data?.error || data?.msg || `HTTP ${resp.status}`);
        return;
      }

      await onCreated?.({
        workspace_name: trimmedName,
        irdms_project_id: selectedIrdmsRef || null,
        workspace_kind: activeTab === 'irdms' && selectedIrdmsRef ? 'irdms' : 'normal',
        ...(data?.data ?? {}),
      });

      setIrdmsProject(null);
      updateProjectName('');
      setDescriptions({ irdms: '', other: '' });
      setMembersByTab({ irdms: [], other: [] });
      setMemberDuplicate(false);
      onClose();
    } catch (err) {
      setError(userFacingError(
        err,
        t,
        mode === 'change'
          ? 'newTeam.changeError'
          : mode === 'link'
            ? 'newTeam.linkError'
            : 'feedback.saveFailed',
      ));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <motion.div
      data-dialog-backdrop=""
      className={`${styles.backdrop} ${stacked ? styles.backdropStacked : ''}`}
      variants={modalOverlay}
      initial="hidden"
      animate="visible"
      exit="exit"
    >
      <motion.div
        data-dialog-surface="standard"
        className={styles.modal}
        variants={modalContent}
        initial="hidden"
        animate="visible"
        exit="exit"
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-team-title"
      >
        <header data-dialog-part="header" className={styles.head}>
          <div className={styles.headTop}>
            <h2 data-dialog-part="title" id="new-team-title" className={styles.title}>
              {mode === 'change'
                ? t('newTeam.changeTitle')
                : mode === 'link'
                  ? t('newTeam.linkTitle')
                  : t('newTeam.title')}
            </h2>
            <button
              data-dialog-part="close"
              type="button"
              className={styles.close}
              onClick={onClose}
              disabled={submitting}
              aria-label={t('newTeam.close')}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
          {mode === 'create' ? <div className={styles.tabs} role="tablist" aria-label={t('newTeam.tabsLabel')}>
            <button
              type="button"
              className={activeTab === 'irdms' ? styles.tabActive : styles.tab}
              role="tab"
              aria-selected={activeTab === 'irdms'}
              disabled={submitting}
              onClick={() => setActiveTab('irdms')}
            >
              {t('newTeam.tabIrdms')}
            </button>
            <button
              type="button"
              className={activeTab === 'other' ? styles.tabActive : styles.tab}
              role="tab"
              aria-selected={activeTab === 'other'}
              disabled={submitting}
              onClick={() => setActiveTab('other')}
            >
              {t('newTeam.tabOther')}
            </button>
          </div> : null}
        </header>

        <form data-dialog-part="form" onSubmit={handleSubmit}>
          <div data-dialog-part="body" className={styles.body}>
            {activeTab === 'irdms' ? (
              <div data-dialog-field="" className={styles.field}>
                <label className={styles.label} htmlFor="new-team-irdms-project">
                  {t('newTeam.nameLabel')}
                  <span className={styles.required}>*</span>
                </label>
                <IrdmsProjectPicker
                  value={irdmsProject}
                  onChange={handleIrdmsProjectChange}
                  disabled={submitting || (mode === 'change' && !sourceIdentityReady)}
                  excludedProjectRef={mode === 'change' ? currentIrdmsProjectRef : ''}
                  username={owner.username}
                  onCreateOtherProject={mode === 'create' ? () => setActiveTab('other') : undefined}
                />
              </div>
            ) : (
              <div data-dialog-field="" className={styles.field}>
                <label className={styles.label} htmlFor="new-team-project-name">
                  {t('newTeam.nameLabel')}
                  <span className={styles.required}>*</span>
                </label>
                <div className={`${styles.inputWrap} ${name ? styles.inputWrapWithAction : ''}`}>
                  <input
                    data-dialog-control=""
                    ref={nameRef}
                    id="new-team-project-name"
                    type="text"
                    className={styles.input}
                    value={name}
                    onChange={(event) => handleProjectNameChange(event.target.value)}
                    placeholder={t('newTeam.namePlaceholder')}
                    maxLength={64}
                    autoComplete="off"
                    disabled={submitting}
                  />
                  {name ? (
                    <button
                      type="button"
                      className={styles.inputIconButton}
                      onClick={() => {
                        handleProjectNameChange('');
                        nameRef.current?.focus();
                      }}
                      aria-label={t('newTeam.clearInput')}
                      disabled={submitting}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  ) : null}
                </div>
              </div>
            )}

            <div data-dialog-field="" className={styles.field}>
              <label className={styles.label} htmlFor="new-team-description">
                {t('newTeam.descriptionLabel')}
              </label>
              <textarea
                data-dialog-control=""
                id="new-team-description"
                className={styles.textarea}
                value={description}
                onChange={(event) => {
                  if (activeTab === 'irdms' && irdmsProject && !irdmsDescriptionEditable) return;
                  setDescriptions((current) => ({ ...current, [activeTab]: event.target.value }));
                }}
                placeholder={t('newTeam.descriptionPlaceholder')}
                maxLength={280}
                rows={4}
                disabled={submitting}
                readOnly={activeTab === 'irdms' && irdmsProject != null && !irdmsDescriptionEditable}
              />
            </div>

            <div data-dialog-field="" className={styles.field}>
              <span className={styles.label}>
                {memberListLabel} ({members.length})
              </span>
              <PersonPicker
                ariaLabel={memberListLabel}
                selected={members}
                onChange={(nextMembers) => {
                  setMembersByTab((current) => ({
                    ...current,
                    [activeTab]: nextMembers.filter((person) => !isOwnerPerson(person, owner)),
                  }));
                  setMemberDuplicate(false);
                }}
                multiple
                onDuplicate={() => setMemberDuplicate(true)}
                fixedSelection={isIrdmsSelected}
              />
              <p className={memberDuplicate ? styles.duplicateHint : styles.hint}>
                {memberDuplicate
                  ? t('newTeam.memberDuplicate')
                  : irdmsMembersLoading
                    ? t('newTeam.irdmsMembersLoading')
                    : irdmsMembersLoadFailed
                      ? t('newTeam.irdmsMembersLoadFailed')
                      : isMutation
                        ? t('newTeam.mutationMembersHint')
                        : isIrdmsSelected
                          ? t('newTeam.irdmsMembersHint')
                          : t('newTeam.inviteHint')}
              </p>
            </div>

            {error ? <p className={styles.error}>{error}</p> : null}
          </div>

          <div data-dialog-part="footer" className={styles.foot}>
            {!isMutation ? <span className={styles.ownerHint}>{t('newTeam.ownerHint')}</span> : null}
            <div data-dialog-part="actions" className={styles.actions}>
              <button type="button" className={styles.cancel} onClick={onClose} disabled={submitting}>
                {t('newTeam.cancel')}
              </button>
              <button type="submit" className={styles.submit} disabled={!canSubmit}>
                {submitting
                  ? t(
                      mode === 'change'
                        ? 'newTeam.changing'
                        : mode === 'link'
                          ? 'newTeam.linking'
                          : 'newTeam.creating',
                    )
                  : t(
                      mode === 'change'
                        ? 'newTeam.change'
                        : mode === 'link'
                          ? 'newTeam.link'
                          : 'newTeam.create',
                    )}
              </button>
            </div>
          </div>
        </form>
      </motion.div>
    </motion.div>
  );
}

let irdmsProjectRequestNo = 0;
let irdmsProjectInfoRequestNo = 0;
let irdmsTeamMembersRequestNo = 0;

function IrdmsProjectPicker({
  value,
  onChange,
  disabled,
  excludedProjectRef,
  username,
  onCreateOtherProject,
}: {
  value: IrdmsProject | null;
  onChange: (project: IrdmsProject | null) => void;
  disabled: boolean;
  excludedProjectRef: string;
  username: string;
  onCreateOtherProject?: () => void;
}) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [focused, setFocused] = useState(false);
  const [results, setResults] = useState<IrdmsProject[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [linkedProjectRefs, setLinkedProjectRefs] = useState<Set<string>>(new Set());
  const [linkedRefsState, setLinkedRefsState] = useState<'loading' | 'ready' | 'error'>('loading');
  const shouldFocusInputRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const normalizedUsername = username.trim();
    if (!normalizedUsername) {
      setLinkedProjectRefs(new Set());
      setLinkedRefsState('ready');
      return () => {
        cancelled = true;
      };
    }

    setLinkedRefsState('loading');
    async function loadLinkedProjectRefs() {
      try {
        const resp = await fetch(
          `/api/hdw/api/team/my?username=${encodeURIComponent(normalizedUsername)}`,
        );
        const payload = await resp.json().catch(() => null) as MyTeamsPayload | null;
        if (!resp.ok || payload?.code !== 0 || !Array.isArray(payload.data?.teams)) {
          throw new Error('INVALID_RESPONSE');
        }
        const refs = new Set<string>();
        for (const team of payload.data.teams) {
          if (!team || typeof team !== 'object') continue;
          const ref = toProjectRef((team as { irdms_project_id?: unknown }).irdms_project_id);
          if (ref) refs.add(ref);
        }
        if (!cancelled) {
          setLinkedProjectRefs(refs);
          setLinkedRefsState('ready');
        }
      } catch {
        if (!cancelled) setLinkedRefsState('error');
      }
    }

    void loadLinkedProjectRefs();
    return () => {
      cancelled = true;
    };
  }, [username]);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (disabled || (!focused && !debounced)) return;
    if (linkedRefsState === 'loading') {
      setLoading(true);
      setLoadFailed(false);
      return;
    }
    if (linkedRefsState === 'error') {
      setLoading(false);
      setLoadFailed(true);
      setOpen(true);
      return;
    }

    const requestNo = ++irdmsProjectRequestNo;
    setLoading(true);
    setLoadFailed(false);
    const excludedRefs = new Set(
      [excludedProjectRef.trim(), ...linkedProjectRefs].filter(Boolean),
    );

    async function loadProjects() {
      try {
        const nextResults: IrdmsProject[] = [];
        const seenProjects = new Set<string>();
        let page = 1;

        while (page <= IRDMS_PROJECT_MAX_PAGES && nextResults.length < IRDMS_PROJECT_PAGE_SIZE) {
          const resp = await fetch('/api/hik/irdms/projectList', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              searchText: debounced,
              page,
              rows: IRDMS_PROJECT_PAGE_SIZE,
            }),
          });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const payload = await resp.json() as { ok?: boolean; data?: { rows?: unknown } };
          if (requestNo !== irdmsProjectRequestNo) return;
          if (!payload.ok || !Array.isArray(payload.data?.rows)) {
            throw new Error(payload.ok === false ? 'IRDMS_ERROR' : 'INVALID_RESPONSE');
          }

          const pageRows = payload.data.rows as IrdmsProject[];
          for (const project of pageRows) {
            const projectRefs = [
              project.projNum?.trim(),
              project.projId?.trim(),
              selectedIrdmsProjectRef(project),
            ].filter(Boolean) as string[];
            if (projectRefs.some((ref) => excludedRefs.has(ref))) continue;

            const projectKey = project.projNum?.trim() || project.projId?.trim() || '';
            if (projectKey && seenProjects.has(projectKey)) continue;
            if (projectKey) seenProjects.add(projectKey);
            nextResults.push(project);
            if (nextResults.length >= IRDMS_PROJECT_PAGE_SIZE) break;
          }

          if (pageRows.length < IRDMS_PROJECT_PAGE_SIZE) break;
          page += 1;
        }

        if (requestNo !== irdmsProjectRequestNo) return;
        setResults(nextResults.slice(0, IRDMS_PROJECT_PAGE_SIZE));
        setActiveIdx(0);
        setOpen(true);
      } catch {
        if (requestNo !== irdmsProjectRequestNo) return;
        setResults([]);
        setLoadFailed(true);
        setOpen(true);
      } finally {
        if (requestNo === irdmsProjectRequestNo) setLoading(false);
      }
    }

    void loadProjects();
  }, [debounced, disabled, excludedProjectRef, focused, linkedProjectRefs, linkedRefsState]);

  useEffect(() => {
    if (!value && shouldFocusInputRef.current) {
      shouldFocusInputRef.current = false;
      inputRef.current?.focus();
    }
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  function handleSelect(project: IrdmsProject) {
    onChange(project);
    setQuery('');
    setDebounced('');
    setResults([]);
    setOpen(false);
    setFocused(false);
    inputRef.current?.blur();
  }

  function clearSelection() {
    shouldFocusInputRef.current = true;
    onChange(null);
    setQuery('');
    setDebounced('');
    setResults([]);
    setFocused(true);
    setOpen(true);
  }

  const showDropdown = open && focused;
  const showEmpty = showDropdown && !loading && !loadFailed && results.length === 0;

  return (
    <div className={styles.picker} ref={wrapRef}>
      {value ? (
        <div className={styles.selectedProject}>
          <span className={styles.selectedProjectName}>{formatIrdmsProject(value)}</span>
          <button
            type="button"
            className={styles.inputIconButtonStatic}
            onClick={clearSelection}
            aria-label={t('newTeam.clearSelection')}
            disabled={disabled}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ) : (
        <div className={`${styles.inputWrap} ${query ? styles.inputWrapWithAction : ''}`}>
          <input
            ref={inputRef}
            id="new-team-irdms-project"
            type="text"
            className={styles.input}
            value={query}
            placeholder={t('newTeam.irdmsProjectNamePlaceholder')}
            maxLength={120}
            autoComplete="off"
            disabled={disabled}
            onChange={(event) => {
              setQuery(event.target.value);
              if (value) onChange(null);
            }}
            onFocus={() => {
              setFocused(true);
              setOpen(true);
            }}
            onBlur={() => setFocused(false)}
            onKeyDown={(event) => {
              if (!open || !results.length) return;
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setActiveIdx((index) => Math.min(index + 1, results.length - 1));
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setActiveIdx((index) => Math.max(index - 1, 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                const project = results[activeIdx];
                if (project) handleSelect(project);
              } else if (event.key === 'Escape') {
                setOpen(false);
              }
            }}
          />
          {query ? (
            <button
              type="button"
              className={styles.inputIconButton}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setQuery('');
                setDebounced('');
                inputRef.current?.focus();
              }}
              aria-label={t('newTeam.clearInput')}
              disabled={disabled}
            >
              <Icon name="close" size={12} />
            </button>
          ) : null}
          <span className={styles.inputSuffixIcon} aria-hidden>
            <Icon name="search" size={14} />
          </span>
          {showDropdown ? (
            <div
              className={styles.pickerDropdown}
              role="listbox"
              aria-label={t('newTeam.irdmsProjectNameLabel')}
            >
              {loading ? <div className={styles.pickerEmpty}>{t('newTeam.irdmsLoading')}</div> : null}
              {!loading && loadFailed ? (
                <div className={styles.pickerEmpty}>{t('newTeam.irdmsLoadFailed')}</div>
              ) : null}
              {showEmpty && onCreateOtherProject ? (
                <div className={styles.pickerEmpty}>
                  {t('newTeam.irdmsEmptyPrefix')}
                  <button
                    type="button"
                    className={styles.linkButton}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={onCreateOtherProject}
                  >
                    {t('newTeam.irdmsEmptyAction')}
                  </button>
                </div>
              ) : null}
              {!loading && !loadFailed && results.map((project, index) => (
                <button
                  key={project.projNum || `${project.projName}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === activeIdx}
                  className={`${styles.pickerItem} ${index === activeIdx ? styles.pickerItemActive : ''}`}
                  onMouseEnter={() => setActiveIdx(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    handleSelect(project);
                  }}
                >
                  <span className={styles.pickerItemName}>{formatIrdmsProject(project)}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
