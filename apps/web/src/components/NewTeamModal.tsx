import { useEffect, useRef, useState } from 'react';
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
  workspace_member_id: string;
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

type ProjectTab = 'irdms' | 'other';
type NameCheckState = 'idle' | 'checking' | 'available' | 'duplicate' | 'error';

function selectedIrdmsProjectRef(project: IrdmsProject): string {
  return project.projNum?.trim() || project.projId?.trim() || '';
}

interface Props {
  open: boolean;
  onClose: () => void;
  onCreated?: (result: NewTeamCreatedResult) => void | Promise<void>;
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

export function NewTeamModal({ open, onClose, onCreated }: Props) {
  return (
    <AnimatePresence>
      {open ? <NewTeamModalBody onClose={onClose} onCreated={onCreated} /> : null}
    </AnimatePresence>
  );
}

function NewTeamModalBody({ onClose, onCreated }: Omit<Props, 'open'>) {
  const t = useT();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const [activeTab, setActiveTab] = useState<ProjectTab>('irdms');
  const [irdmsProject, setIrdmsProject] = useState<IrdmsProject | null>(null);
  const [name, setName] = useState('');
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
  const [irdmsDescriptionEditable, setIrdmsDescriptionEditable] = useState(true);
  const [memberDuplicate, setMemberDuplicate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameCheckState, setNameCheckState] = useState<NameCheckState>('idle');
  const nameCheckRequestNoRef = useRef(0);

  const description = descriptions[activeTab];
  const members = membersByTab[activeTab];
  const isIrdmsSelected = activeTab === 'irdms' && irdmsProject != null;
  const owner = buildOwnerIdentity(getStoredUsername() ?? '', getStoredUserInfo());
  const projectName = activeTab === 'irdms' ? (irdmsProject?.projName ?? '') : name;
  const trimmedName = projectName.trim();
  const canSubmit = trimmedName.length > 0 && nameCheckState === 'available' && !submitting;
  // The upstream info/team APIs use projnum; keep the workspace bound to the
  // same reference that was used to load its source details.
  const selectedIrdmsRef = activeTab === 'irdms' && irdmsProject
    ? selectedIrdmsProjectRef(irdmsProject)
    : '';

  useEffect(() => {
    const requestNo = ++irdmsProjectInfoRequestNo;
    if (activeTab !== 'irdms' || !irdmsProject) return;
    const projectRef = selectedIrdmsProjectRef(irdmsProject);
    if (!projectRef) return;

    setIrdmsDescriptionEditable(true);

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
        // Description is supplementary; leave the current value intact.
      }
    }

    void loadDescription();
  }, [irdmsProject]);

  useEffect(() => {
    if (!trimmedName) {
      setNameCheckState('idle');
      return;
    }

    setNameCheckState('checking');
    const timer = setTimeout(() => {
      const requestNo = ++nameCheckRequestNoRef.current;
      fetch(`/api/hdw/api/team/check-name?workspace_name=${encodeURIComponent(trimmedName)}`)
        .then(async (resp) => {
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          return resp.json() as Promise<{ code?: number; data?: { available?: boolean } }>;
        })
        .then((payload) => {
          if (requestNo !== nameCheckRequestNoRef.current) return;
          if (payload.code !== 0 || typeof payload.data?.available !== 'boolean') {
            throw new Error('INVALID_RESPONSE');
          }
          setNameCheckState(payload.data.available ? 'available' : 'duplicate');
        })
        .catch(() => {
          if (requestNo !== nameCheckRequestNoRef.current) return;
          setNameCheckState('error');
        });
    }, 250);

    return () => clearTimeout(timer);
  }, [trimmedName]);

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
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    setMemberDuplicate(false);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [activeTab, onClose]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;

    const ownerUsername = getStoredUsername();
    if (!ownerUsername) {
      setError(t('newTeam.createError'));
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const resp = await fetch('/api/hdw/api/team/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_name: trimmedName,
          owner_username: ownerUsername,
          owner_displayname: owner.displayname || undefined,
          owner_email: owner.email || undefined,
          irdms_project_id: selectedIrdmsRef || null,
          irdms_project_num: selectedIrdmsRef || null,
          description: descriptions[activeTab].trim(),
          members: membersByTab[activeTab]
            .filter((person) => !isOwnerPerson(person, owner))
            .map((person) => ({
              username:
                (person.englishName as string | undefined)?.trim()
                || (person.email as string | undefined)?.split('@')[0]
                || person.name,
              displayname:
                (person.chineseName as string | undefined)?.trim() || person.name,
              email: person.email || null,
            })),
        }),
      });

      const data = await resp.json().catch(() => null);
      if (!resp.ok || data?.code !== 0) {
        setError(data?.error || data?.msg || `HTTP ${resp.status}`);
        return;
      }

      await onCreated?.(data?.data ?? {});

      setIrdmsProject(null);
      setName('');
      setDescriptions({ irdms: '', other: '' });
      setMembersByTab({ irdms: [], other: [] });
      setMemberDuplicate(false);
      onClose();
    } catch (err) {
      setError(userFacingError(err, t, 'feedback.saveFailed'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <motion.div
      data-dialog-backdrop=""
      className={styles.backdrop}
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
              {t('newTeam.title')}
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
          <div className={styles.tabs} role="tablist" aria-label={t('newTeam.tabsLabel')}>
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
          </div>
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
                  onChange={setIrdmsProject}
                  disabled={submitting}
                  onCreateOtherProject={() => setActiveTab('other')}
                />
                {nameCheckState !== 'idle' ? (
                  <p
                    className={nameCheckState === 'duplicate' || nameCheckState === 'error'
                      ? styles.nameHintError
                      : styles.nameHint}
                    role="status"
                    aria-live="polite"
                  >
                    {nameCheckState === 'checking'
                      ? t('newTeam.nameChecking')
                      : nameCheckState === 'duplicate'
                        ? t('newTeam.nameDuplicate')
                        : nameCheckState === 'error'
                          ? t('newTeam.nameCheckFailed')
                          : ''}
                  </p>
                ) : null}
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
                    onChange={(event) => setName(event.target.value)}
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
                        setName('');
                        nameRef.current?.focus();
                      }}
                      aria-label={t('newTeam.clearInput')}
                      disabled={submitting}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  ) : null}
                </div>
                {nameCheckState !== 'idle' ? (
                  <p
                    className={nameCheckState === 'duplicate' || nameCheckState === 'error'
                      ? styles.nameHintError
                      : styles.nameHint}
                    role="status"
                    aria-live="polite"
                  >
                    {nameCheckState === 'checking'
                      ? t('newTeam.nameChecking')
                      : nameCheckState === 'duplicate'
                        ? t('newTeam.nameDuplicate')
                        : nameCheckState === 'error'
                          ? t('newTeam.nameCheckFailed')
                          : ''}
                  </p>
                ) : null}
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
                {`${t('newTeam.inviteLabel')} (${members.length})`}
              </span>
              <PersonPicker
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
                  : isIrdmsSelected
                    ? t('newTeam.irdmsMembersHint')
                    : irdmsMembersLoading
                    ? t('newTeam.irdmsMembersLoading')
                    : irdmsMembersLoadFailed
                      ? t('newTeam.irdmsMembersLoadFailed')
                      : t('newTeam.inviteHint')}
              </p>
            </div>

            {error ? <p className={styles.error}>{error}</p> : null}
          </div>

          <div data-dialog-part="footer" className={styles.foot}>
            <span className={styles.ownerHint}>{t('newTeam.ownerHint')}</span>
            <div data-dialog-part="actions" className={styles.actions}>
              <button type="button" className={styles.cancel} onClick={onClose} disabled={submitting}>
                {t('newTeam.cancel')}
              </button>
              <button type="submit" className={styles.submit} disabled={!canSubmit}>
                {submitting ? t('newTeam.creating') : t('newTeam.create')}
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
  onCreateOtherProject,
}: {
  value: IrdmsProject | null;
  onChange: (project: IrdmsProject | null) => void;
  disabled: boolean;
  onCreateOtherProject: () => void;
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
  const shouldFocusInputRef = useRef(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (disabled || (!focused && !debounced)) return;

    const requestNo = ++irdmsProjectRequestNo;
    setLoading(true);
    setLoadFailed(false);
    fetch('/api/hik/irdms/projectList', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ searchText: debounced, page: 1, rows: 6 }),
    })
      .then(async (resp) => {
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        return resp.json() as Promise<{ ok?: boolean; data?: { rows?: unknown } }>;
      })
      .then((payload) => {
        if (requestNo !== irdmsProjectRequestNo) return;
        if (!payload.ok || !Array.isArray(payload.data?.rows)) {
          throw new Error(payload.ok === false ? 'IRDMS_ERROR' : 'INVALID_RESPONSE');
        }
        setResults((payload.data.rows as IrdmsProject[]).slice(0, 6));
        setActiveIdx(0);
        setOpen(true);
      })
      .catch(() => {
        if (requestNo !== irdmsProjectRequestNo) return;
        setResults([]);
        setLoadFailed(true);
        setOpen(true);
      })
      .finally(() => {
        if (requestNo === irdmsProjectRequestNo) setLoading(false);
      });
  }, [debounced, disabled, focused]);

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
              {showEmpty ? (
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
