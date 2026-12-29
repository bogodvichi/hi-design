import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@open-design/components';
import type {
  SharedGitRepositoryOption,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import { createPortal } from 'react-dom';
import {
  deriveGitRepositoryUrl,
  parseGitRepository,
  repositoryDisplay,
  projectGitRepositoryKey,
  projectGitTeamId,
  resolveGitRepositoryUrlEdit,
  toAutoAppendedGitSuffix,
  type AutoAppendedGitSuffix,
} from '../lib/git-repository';
import { fetchGitRemoteBranches, type GitBranchesState } from '../lib/git-remote-branches';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { useT } from '../i18n';
import { userFacingError } from '../utils/userFacingError';
import { notifyToast } from './toast-context';
import { Icon } from './Icon';
import styles from './CreateGitRepositoryDialog.module.css';

type GitRepositoryScope = 'project' | 'personal';
type GitDraftMode = 'idle' | 'new' | 'edit';

interface HdwApiPayload<TData = unknown> {
  code?: unknown;
  error?: unknown;
  msg?: unknown;
  data?: TData;
}

interface GitRefPayload {
  id?: unknown;
  git_url?: unknown;
  git_branch_name?: unknown;
}

interface GitRefsListPayload {
  git_refs?: unknown;
}

interface GitRefMutationPayload {
  git_ref?: unknown;
}

interface GitRefCheckPayload {
  available?: unknown;
}

interface SharedGitRepositoriesPayload {
  ok?: unknown;
  options?: unknown;
}

interface GitRepositoryRecord {
  id: string;
  repositoryUrl: string;
  branch: string;
}

interface GitBranchRequest {
  repositoryUrl: string;
  attempt: number;
}

interface GitScopeState {
  loaded: boolean;
  loading: boolean;
  repositories: GitRepositoryRecord[];
  error: string | null;
}

export interface ExampleRepository {
  portalHost: HTMLElement;
  repositoryUrl: string;
  branch: string;
  onSave: () => void;
}

interface Props {
  example?: ExampleRepository;
  startInAddMode?: boolean;
  teamId: string | null;
  isTeamProject: boolean;
  workspaceName?: string | null;
  workspaceContext: WorkspaceCollabContext | null;
  onClose: () => void;
  onChanged?: () => void;
}

export const GIT_REPOSITORY_OPTIONS_CHANGED = 'git-repository-options-changed';

const GIT_BRANCH_FETCH_DEBOUNCE_MS = 300;
const GIT_REF_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toGitRefId(value: unknown): string | null {
  if (typeof value === 'string' && GIT_REF_UUID_PATTERN.test(value.trim())) return value.trim();
  return null;
}

function toGitRepository(payload: unknown): GitRepositoryRecord {
  const row = (payload ?? {}) as GitRefPayload;
  const repositoryUrl = typeof row.git_url === 'string' ? row.git_url.trim() : '';
  const branch = typeof row.git_branch_name === 'string' ? row.git_branch_name.trim() : '';
  return {
    id: toGitRefId(row.id) ?? '',
    repositoryUrl,
    branch,
  };
}

function toSharedRepository(payload: SharedGitRepositoryOption): GitRepositoryRecord {
  return {
    id: payload.id,
    repositoryUrl: payload.repositoryUrl,
    branch: payload.branch,
  };
}

async function readHdwResponse<TData>(
  response: Response,
  fallbackMessage: string,
): Promise<TData> {
  const body = await response.json().catch(() => null) as HdwApiPayload<TData> | null;
  if (!response.ok || body?.code !== 0) {
    const message = typeof body?.error === 'string' && body.error.trim()
      ? body.error.trim()
      : typeof body?.msg === 'string' && body.msg.trim()
        ? body.msg.trim()
        : fallbackMessage;
    throw new Error(message);
  }
  return body.data as TData;
}

export function CreateGitRepositoryDialog({
  example,
  startInAddMode,
  teamId,
  isTeamProject,
  workspaceName,
  workspaceContext,
  onClose,
  onChanged,
}: Props) {
  const t = useT();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const activeScope = projectGitTeamId(isTeamProject ? teamId : null, workspaceContext)
    ? 'project'
    : 'personal';
  const { panel, footer, title, back, isMutating } = useGitRepositoryConfig({
    example,
    startInAddMode,
    activeScope,
    teamId,
    operatorMemberId: workspaceContext?.workspaceMemberId,
    canManageProject: workspaceContext?.role === 'owner' || workspaceContext?.role === 'admin',
    onChanged,
  });

  useEffect(() => {
    const trigger = document.activeElement;
    closeButtonRef.current?.focus();
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  const dialog = (
    <Dialog
      className={styles.dialog}
      data-testid={example ? 'git-repository-draft-card' : undefined}
      backdropClassName="modal-backdrop--app-modal"
      onClose={isMutating ? undefined : back ?? onClose}
      closeOnEscape={!isMutating}
      ariaLabelledBy="create-git-repository-title"
    >
      <DialogHeader>
        <div className={styles.heading}>
          {back && <Button variant="ghost" size="icon" aria-label={t('common.back')} disabled={isMutating} onClick={back}>
            <Icon name="arrow-left" size={17} />
          </Button>}
          <DialogTitle id="create-git-repository-title">{title}</DialogTitle>
        </div>
        <Button
          ref={closeButtonRef}
          variant="ghost"
          size="icon"
          data-dialog-part="close"
          aria-label={t('common.close')}
          onClick={onClose}
          disabled={isMutating}
        >
          <Icon name="close" size={18} />
        </Button>
      </DialogHeader>
      <DialogBody>
        {activeScope === 'project' && !back ? (
          <div className={styles.projectField} data-testid="git-repository-project-field">
            <span className={styles.projectFieldIcon} aria-hidden>
              <Icon name="archive-2" size={14} />
            </span>
            <span className={styles.projectFieldLabel}>
              {t('homeGitBranch.projectOwner')}
            </span>
            <span
              className={`${styles.projectFieldValue} od-tooltip`}
              data-tooltip-overflow-only=""
              data-tooltip={workspaceName?.trim() || teamId || undefined}
            >
              {workspaceName?.trim() || teamId}
            </span>
            {workspaceContext?.role ? (
              <span className={`${styles.roleTag} ${styles[`role_${workspaceContext.role}`] ?? ''}`.trim()}>
                {t(`invite.role.${workspaceContext.role}`)}
              </span>
            ) : null}
          </div>
        ) : null}
        {panel}
      </DialogBody>
      {footer}
    </Dialog>
  );
  // Escape nav/entry stacking and overflow scopes the same way as sign-out.
  if (typeof document === 'undefined') return dialog;
  return createPortal(dialog, example?.portalHost ?? document.body);
}

export function useGitRepositoryConfig({
  activeScope,
  teamId,
  operatorMemberId,
  canManageProject = false,
  startInAddMode = false,
  example,
  enabled: requested = true,
  onChanged,
}: {
  activeScope: GitRepositoryScope;
  teamId: string | null;
  operatorMemberId?: string | null;
  canManageProject?: boolean;
  startInAddMode?: boolean;
  enabled?: boolean;
  example?: ExampleRepository;
  onChanged?: () => void;
}) {
  const t = useT();
  // An example draft never loads, queries credentials or saves to either repository scope.
  const enabled = requested && !example;
  const branchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoGitSuffixRef = useRef<AutoAppendedGitSuffix | null>(null);
  const [scopeStates, setScopeStates] = useState<Record<GitRepositoryScope, GitScopeState>>({
    project: { loaded: false, loading: false, repositories: [], error: null },
    personal: { loaded: false, loading: false, repositories: [], error: null },
  });
  const [draftMode, setDraftMode] = useState<GitDraftMode>(example || startInAddMode ? 'new' : 'idle');
  const [url, setUrl] = useState(example?.repositoryUrl ?? '');
  const [selected, setSelected] = useState(new Set(example ? [example.branch] : []));
  const [query, setQuery] = useState('');
  const [success, setSuccess] = useState('');
  const [branches, setBranches] = useState<GitBranchesState>(() => example
    ? { status: 'ready', options: [example.branch] }
    : { status: 'idle', options: [] });
  const [branchRequest, setBranchRequest] = useState<GitBranchRequest | null>(null);
  const [confirm, setConfirm] = useState<'repository' | 'branches' | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(new Map<string, string>());
  const [actionError, setActionError] = useState<string | null>(null);
  const scopeState = scopeStates[activeScope];
  const refsUrl = `/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs`;
  const groups = useMemo(() => {
    const grouped = new Map<string, GitRepositoryRecord[]>();
    for (const row of scopeState.repositories) {
      const key = projectGitRepositoryKey(row.repositoryUrl);
      const rows = grouped.get(key) ?? [];
      rows.push(row);
      grouped.set(key, rows);
    }
    return grouped;
  }, [scopeState.repositories]);
  const visibleRepositories = [...groups.values()];
  const branchCount = visibleRepositories.reduce((total, rows) => total + new Set(rows.map(r => r.branch)).size, 0);
  const draftOpen = draftMode !== 'idle';
  const draftRepositoryUrl = url.trim();
  const parsedDraft = useMemo(() => parseGitRepository(draftRepositoryUrl), [draftRepositoryUrl]);
  const rows = groups.get(projectGitRepositoryKey(draftRepositoryUrl)) ?? [];
  const stored = new Set(rows.map(row => row.branch));
  const remote = new Set(branches.options);
  const options = [...new Set([...remote, ...stored])];
  const additions = [...selected].filter(branch => !stored.has(branch));
  const removals = [...stored].filter(branch => !selected.has(branch));
  const retry = additions.length > 0 && additions.every(name => failed.has(name)) && !removals.length;
  const canSave = parsedDraft && branches.status === 'ready' && selected.size > 0
    && (additions.length > 0 || removals.length > 0) && additions.every(b => remote.has(b));
  const canManageRepositories = activeScope === 'personal' || canManageProject;
  const canRetryBranchFetch = Boolean(
    draftOpen
    && !saving
    && parsedDraft
    && branchRequest
    && branchRequest.repositoryUrl === draftRepositoryUrl
    && (branches.status === 'ready' || branches.status === 'empty' || branches.status === 'error'),
  );
  const shouldRetryBranchesOnFocus = Boolean(
    draftOpen
    && parsedDraft
    && branchRequest
    && branchRequest.repositoryUrl === draftRepositoryUrl
    && branches.status === 'error'
    && branches.credentialsMayHaveChanged
  );

  function updateScopeState(scope: GitRepositoryScope, patch: Partial<GitScopeState>) {
    setScopeStates((current) => ({
      ...current,
      [scope]: { ...current[scope], ...patch },
    }));
  }

  function resetDraft() {
    if (branchTimerRef.current) clearTimeout(branchTimerRef.current);
    autoGitSuffixRef.current = null;
    setActionError(null);
    setFailed(new Map());
    setQuery('');
    setConfirm(null);
    setDraftMode('idle');
    setUrl('');
    setSelected(new Set());
    setBranches({ status: 'idle', options: [] });
    setBranchRequest(null);
  }

  function openDraft(repository?: GitRepositoryRecord) {
    setSuccess('');
    setDraftMode(repository ? 'edit' : 'new');
    if (repository) {
      const repositoryUrl = deriveGitRepositoryUrl(repository.repositoryUrl);
      setUrl(repositoryUrl);
      setSelected(new Set(groups.get(projectGitRepositoryKey(repositoryUrl))?.map(r => r.branch)));
      setBranchRequest({ repositoryUrl, attempt: Date.now() });
    }
  }

  function changeUrl(value: string) {
    const edit = resolveGitRepositoryUrlEdit(value, autoGitSuffixRef.current);
    autoGitSuffixRef.current = edit.appended;
    setUrl(edit.value);
    setQuery('');
    setActionError(null);
    setFailed(new Map());
    setSelected(new Set(groups.get(projectGitRepositoryKey(edit.value))?.map(r => r.branch)));
    scheduleBranchFetch(edit.value);
  }

  function scheduleBranchFetch(repositoryUrl: string) {
    if (branchTimerRef.current) clearTimeout(branchTimerRef.current);
    const trimmedRepositoryUrl = repositoryUrl.trim();
    if (!trimmedRepositoryUrl || parseGitRepository(trimmedRepositoryUrl) === null) {
      branchTimerRef.current = null;
      setBranchRequest(null);
      setBranches({ status: 'idle', options: [] });
      return;
    }
    setBranchRequest(null);
    setBranches({ status: 'idle', options: [] });
    branchTimerRef.current = setTimeout(() => {
      branchTimerRef.current = null;
      const derivedRepositoryUrl = deriveGitRepositoryUrl(trimmedRepositoryUrl);
      autoGitSuffixRef.current = toAutoAppendedGitSuffix(
        trimmedRepositoryUrl,
        derivedRepositoryUrl,
      );
      if (derivedRepositoryUrl !== repositoryUrl) {
        setUrl(derivedRepositoryUrl);
      }
      setBranchRequest({
        repositoryUrl: derivedRepositoryUrl,
        attempt: Date.now(),
      });
    }, GIT_BRANCH_FETCH_DEBOUNCE_MS);
  }

  function refreshBranchFetch() {
    if (branchTimerRef.current) clearTimeout(branchTimerRef.current);
    branchTimerRef.current = null;
    if (!draftRepositoryUrl || !parsedDraft) return;
    setBranchRequest({
      repositoryUrl: draftRepositoryUrl,
      attempt: Date.now(),
    });
  }

  async function loadRepositories(scope: GitRepositoryScope) {
    if (scope === 'project' && !teamId) return;
    updateScopeState(scope, { loading: true, error: null });
    const controller = new AbortController();
    try {
      if (scope === 'project') {
        const body = await readHdwResponse<GitRefsListPayload>(
          await fetch(`/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs`, {
            signal: controller.signal,
          }),
          t('projectConfig.gitLoadFailed'),
        );
        const repositories = Array.isArray(body.git_refs)
          ? body.git_refs.map(toGitRepository)
          : [];
        updateScopeState(scope, {
          loaded: true,
          loading: false,
          repositories,
          error: null,
        });
        return;
      }

      const res = await fetch('/api/git/repository-options', { signal: controller.signal });
      const body = await res.json().catch(() => null) as SharedGitRepositoriesPayload | null;
      if (!res.ok || body?.ok !== true) {
        throw new Error(t('projectConfig.gitLoadFailed'));
      }
      const options = Array.isArray(body.options) ? body.options : [];
      const repositories = options.flatMap((option) => {
        if (!option) return [];
        try {
          return [toSharedRepository(option)];
        } catch {
          return [];
        }
      });
      updateScopeState(scope, {
        loaded: true,
        loading: false,
        repositories,
        error: null,
      });
    } catch (error) {
      if (!controller.signal.aborted) {
        updateScopeState(scope, {
          loaded: true,
          loading: false,
          repositories: [],
          error: userFacingError(error, t, 'projectConfig.gitLoadFailed'),
        });
      }
    }
  }

  useEffect(() => {
    if (!enabled || scopeState.loaded || scopeState.loading) return;
    void loadRepositories(activeScope);
  }, [activeScope, enabled, scopeState.loaded, scopeState.loading]);

  useEffect(() => {
    const requestedUrl = branchRequest?.repositoryUrl;
    const shouldFetch = Boolean(
      enabled
      && draftOpen
      && branchRequest
      && requestedUrl === draftRepositoryUrl
      && parsedDraft
    );
    if (!shouldFetch) return;

    const controller = new AbortController();
    setBranches({ status: 'loading', options: [] });

    void fetchGitRemoteBranches(draftRepositoryUrl, controller.signal, {
      allowCredentialPrompt: true,
    }).then((result) => {
      if (!controller.signal.aborted) setBranches(result);
    });
    return () => controller.abort();
  }, [branchRequest, draftOpen, draftRepositoryUrl, enabled, parsedDraft]);

  useEffect(() => {
    if (branches.status !== 'ready') return;
    // A remote refresh must never implicitly remove a configured branch.
    const allowed = new Set([...branches.options, ...stored]);
    setSelected(current => new Set([...current].filter(b => allowed.has(b))));
  }, [branches]);

  useEffect(() => {
    if (!enabled || !shouldRetryBranchesOnFocus) return;

    function retryBranchesAfterCredentialChange() {
      setBranchRequest({
        repositoryUrl: draftRepositoryUrl,
        attempt: Date.now(),
      });
    }

    window.addEventListener('focus', retryBranchesAfterCredentialChange);
    return () => window.removeEventListener('focus', retryBranchesAfterCredentialChange);
  }, [draftRepositoryUrl, enabled, shouldRetryBranchesOnFocus]);

  useEffect(() => () => {
    if (branchTimerRef.current) clearTimeout(branchTimerRef.current);
  }, []);

  async function addBranch(repositoryUrl: string, branch: string) {
    const headers = { 'Content-Type': 'application/json' };
    if (activeScope === 'project') {
      const ref = { git_url: repositoryUrl, git_branch_name: branch };
      const check = await readHdwResponse<GitRefCheckPayload>(
        await fetch(`${refsUrl}/check?${new URLSearchParams(ref)}`), t('projectConfig.gitRefCheckFailed'),
      );
      if (check.available !== true) {
        throw new Error(t(check.available === false ? 'projectConfig.gitRefUnavailable' : 'projectConfig.gitRefCheckFailed'));
      }
      const body = await readHdwResponse<GitRefMutationPayload>(await fetch(refsUrl, {
        method: 'POST', headers,
        body: JSON.stringify({ workspace_id: teamId, operator_member_id: operatorMemberId, ...ref }),
      }), t('projectConfig.gitSaveFailed'));
      const record = toGitRepository(body.git_ref);
      if (!record.repositoryUrl || record.branch !== branch) throw new Error(t('projectConfig.gitSaveFailed'));
      return record;
    }
    const res = await fetch('/api/git/repository-options', {
      method: 'POST', headers, body: JSON.stringify({ repositoryUrl, branch }),
    });
    const body = await res.json() as { ok?: boolean; repository?: SharedGitRepositoryOption; error?: string };
    if (!res.ok || !body.ok || !body.repository) {
      throw new Error(t(body.error === 'GIT_REPOSITORY_ALREADY_EXISTS'
        ? 'homeGitBranch.repositoryExists' : 'projectConfig.gitSaveFailed'));
    }
    return toSharedRepository(body.repository);
  }

  async function removeRecord(id: string) {
    if (!id) throw new Error(t('projectConfig.gitDeleteFailed'));
    if (activeScope === 'project') {
      const params = new URLSearchParams({ git_ref_id: id, operator_member_id: operatorMemberId ?? '' });
      await readHdwResponse(await fetch(`${refsUrl}?${params}`, { method: 'DELETE' }), t('projectConfig.gitDeleteFailed'));
    } else {
      const response = await fetch(`/api/git/repository-options?${new URLSearchParams({ id })}`, { method: 'DELETE' });
      if (!response.ok || !(await response.json()).ok) throw new Error(t('projectConfig.gitDeleteFailed'));
    }
  }

  async function saveDraft() {
    if (saving || !canManageRepositories || (!canSave && confirm !== 'repository')) return;
    if (removals.length && !confirm) {
      setActionError(null);
      setConfirm('branches');
      return;
    }
    if (example) return example.onSave();
    setSaving(true);
    setActionError(null);
    setFailed(new Map());
    const created: GitRepositoryRecord[] = [];
    const removed = new Set<string>();
    try {
      const repositoryUrl = deriveGitRepositoryUrl(draftRepositoryUrl);
      const failures = new Map<string, string>();
      for (const branch of additions) {
        try {
          created.push(await addBranch(repositoryUrl, branch));
        } catch (error) {
          failures.set(branch, userFacingError(error, t, 'projectConfig.gitSaveFailed'));
        }
      }
      if (failures.size) {
        setQuery('');
        setFailed(failures);
        setActionError(created.length
          ? t('projectConfig.gitPartial', { added: created.length, failed: failures.size })
          : failures.values().next().value ?? t('projectConfig.gitSaveFailed'));
        return;
      }
      // Keep the previous configuration if any replacement branch could not be added.
      if (confirm) {
        for (const row of rows) {
          if (confirm === 'branches' && selected.has(row.branch)) continue;
          await removeRecord(row.id);
          removed.add(row.id);
        }
      }
      resetDraft();
      setSuccess(t(confirm === 'repository' ? 'projectConfig.gitRemoved'
        : stored.size ? 'projectConfig.gitSaved' : 'projectConfig.gitCreated'));
    } catch (error) {
      setActionError(userFacingError(error, t, 'projectConfig.gitDeleteFailed'));
    } finally {
      if (confirm === 'branches') setConfirm(null);
      setSaving(false);
      if (created.length || removed.size) {
        const retained = scopeState.repositories.filter(row => !removed.has(row.id));
        updateScopeState(activeScope, { repositories: [...retained, ...created] });
        window.dispatchEvent(new Event(GIT_REPOSITORY_OPTIONS_CHANGED));
        onChanged?.();
      }
    }
  }

  async function copyRepositoryUrl(repositoryUrl: string) {
    const copied = await copyToClipboard(repositoryUrl);
    notifyToast({
      message: t(copied ? 'projectConfig.gitUrlCopied' : 'projectConfig.gitCopyFailed'),
      tone: copied ? 'success' : 'default',
    });
  }

  function toggle(names: string[], checked: boolean) {
    setSelected(current => {
      const next = new Set(current);
      for (const name of names) {
        if (checked) next.add(name);
        else next.delete(name);
      }
      return next;
    });
  }

  const back = confirm === 'branches' ? () => { setConfirm(null); setActionError(null); }
    : (draftOpen || confirm) && !example ? resetDraft : undefined;
  const title = confirm === 'repository' ? t('projectConfig.gitConfirmRepo')
    : confirm ? t('projectConfig.gitConfirmBranches', { count: removals.length })
    : draftMode === 'new' ? t('homeGitBranch.addRepository')
    : draftMode === 'edit' ? t('projectConfig.gitEditRepository') : t('homeGitBranch.configure');
  const addButton = canManageRepositories && !scopeState.error && !scopeState.loading && (
    <Button className={styles.addButton} variant={groups.size ? 'ghost' : 'primary'} onClick={() => openDraft()}>
      <Icon name="plus" size={16} />{t('homeGitBranch.addRepository')}
    </Button>
  );
  const actionLabel = example ? t('projectConfig.save')
    : saving ? t('projectConfig.saving')
    : confirm ? t('projectConfig.gitConfirm')
    : retry ? t('projectConfig.gitRetryFailed')
    : stored.size ? t('projectConfig.gitSaveChanges') : t('projectConfig.gitAddBranches');
  const footer = draftOpen || confirm ? (
    <DialogFooter className={styles.footer}>
      {!example && <Button disabled={saving} onClick={back}>{t('common.cancel')}</Button>}
      <Button variant="primary" data-guide-save={example ? '' : undefined}
        disabled={!canManageRepositories || (!canSave && confirm !== 'repository') || saving} onClick={() => void saveDraft()}>
        {actionLabel}
      </Button>
    </DialogFooter>
  ) : groups.size && addButton ? <DialogFooter className={styles.footer}>{addButton}</DialogFooter> : null;

  const panel = (
    <div className={styles.panel} data-testid="git-repository-config-panel">
      {confirm ? (
        <>
          <span>{t('projectConfig.gitRemoveHint')}</span>
          <strong className={`${styles.short} od-tooltip`} data-tooltip-overflow-only="" data-tooltip={url}>{repositoryDisplay(url).name}</strong>
          <BranchTags names={removals} />
          {actionError && <span className={styles.error} role="alert">{actionError}</span>}
        </>
      ) : draftOpen && (example || (scopeState.loaded && !scopeState.error)) ? renderEditor() : renderList()}
    </div>
  );
  return { panel, footer, title, back, isMutating: saving };

  function renderList() {
    if (scopeState.loading || !scopeState.loaded) return <div role="status">{t('projectConfig.gitListLoading')}</div>;
    if (scopeState.error) return (
      <div className={styles.empty} role="alert">
        {scopeState.error}
        <Button onClick={() => void loadRepositories(activeScope)}>{t('projectConfig.gitListRetry')}</Button>
      </div>
    );
    return (
      <>
        {success && <div className={styles.success} role="status"><Icon name="check" size={16} />{success}</div>}
        <div className={styles.heading}>
          <Icon name="fork" size={14} />
          <strong>{t('projectConfig.gitCount', { count: groups.size, branches: branchCount })}</strong>
          {!canManageRepositories && <span className={styles.badge}>{t('projectConfig.gitReadOnly')}</span>}
        </div>
        {!canManageRepositories && <div className={styles.notice}>{t('projectConfig.gitReadHint')}</div>}
        {!groups.size && (
          <div className={styles.empty} data-testid="git-repository-empty">
            <span className={styles.cardIcon}><Icon name="archive-2" size={18} /></span>
            <strong>{t('projectConfig.gitEmpty')}</strong>
            {canManageRepositories && <span>{t('projectConfig.gitEmptyHint')}</span>}
            {addButton}
          </div>
        )}
        {visibleRepositories.map(renderRepositoryCard)}
      </>
    );
  }

  function renderEditor() {
    const known = stored.size > 0;
    const term = query.trim().toLowerCase();
    const matches = options.filter(name => name.toLowerCase().includes(term));
    const all = matches.length > 0 && matches.every(name => selected.has(name));
    const ready = branches.status === 'ready';

    function statusBadge(branch: string, checked: boolean) {
      if (checked && failed.has(branch)) {
        return (
          <span className={`${styles.badge} od-tooltip`} data-tone="error" data-tooltip={failed.get(branch)}>
            <Icon name="close" size={14} />{t('projectConfig.gitFailed')}
          </span>
        );
      }
      if (stored.has(branch)) {
        return checked
          ? <span className={styles.badge}><Icon name="check" size={14} />{t('projectConfig.gitAdded')}</span>
          : <span className={styles.badge} data-tone="error">{t('projectConfig.gitPendingRemove')}</span>;
      }
      return known && checked && <span className={styles.badge} data-tone="success">{t('projectConfig.gitPending')}</span>;
    }

    return (
      <div className={styles.panel} data-testid={example ? undefined : 'git-repository-draft-card'}>
        <div data-dialog-field="">
          <label htmlFor="git-repository-url-new" data-required={draftMode === 'new' ? '' : undefined}>
            {t('projectConfig.gitRepositoryUrl')}
          </label>
          <div className={styles.address}>
            <Icon name="link" size={15} />
            <input id="git-repository-url-new" value={url} readOnly={!!example || draftMode === 'edit'}
              autoFocus={!example && draftMode === 'new'}
              disabled={saving} onChange={e => changeUrl(e.target.value)} autoComplete="off" spellCheck={false}
              placeholder={t('projectConfig.gitRepositoryUrlPlaceholder')} />
            {!example && draftRepositoryUrl && (
              <Button variant="ghost" size="icon" className="od-tooltip" aria-label={t('projectConfig.gitCopyUrl')} data-tooltip={t('projectConfig.gitCopyUrl')}
                onClick={() => void copyRepositoryUrl(draftRepositoryUrl)}><Icon name="copy" size={14} /></Button>
            )}
            {!example && <Button variant="ghost" size="icon" className="od-tooltip" onClick={refreshBranchFetch}
              disabled={!canRetryBranchFetch} aria-label={t('projectConfig.gitBranchRetry')}
              data-tooltip={canRetryBranchFetch ? t('projectConfig.gitBranchRetry') : undefined}>
              <Icon name="refresh" size={15} />
            </Button>}
          </div>
        </div>
        {actionError ? (
          <div className={styles.warning} role="alert"><Icon name="alert-triangle" size={16} />{actionError}</div>
        ) : !draftRepositoryUrl ? (
          <div className={styles.empty}>
            <Icon name="fork" size={18} /><strong>{t('projectConfig.gitWaiting')}</strong>{t('projectConfig.gitWaitingHint')}
          </div>
        ) : !parsedDraft ? <div className={styles.error} role="alert">{t('projectConfig.gitRepositoryUrlInvalid')}</div>
          : known && draftMode === 'new' ? (
            <div className={styles.notice} role="status">
              <Icon name="info" size={16} />
              <span><strong>{t('projectConfig.gitDuplicate')}</strong> {t(ready && options.length === stored.size
                ? 'projectConfig.gitAllAdded' : 'projectConfig.gitAdjust')}</span>
            </div>
          ) : ready && !known && (
            <div className={styles.success} role="status">
              <Icon name="check" size={16} /><strong>{t('projectConfig.gitConnected')}</strong> · {parsedDraft.name}
            </div>
          )}
        {branches.status === 'loading' && (
          <div className={styles.loading} role="status">{t('projectConfig.gitBranchLoading')}<i /><i /><i /></div>
        )}
        {(branches.status === 'error' || branches.status === 'empty') && (
          <div className={styles.empty} role={branches.status === 'error' ? 'alert' : 'status'}>
            <Icon name={branches.status === 'error' ? 'alert-triangle' : 'fork'} size={18} />
            <strong>{t(branches.status === 'error' ? 'projectConfig.gitBranchLoadError' : 'projectConfig.gitBranchEmptyManual')}</strong>
            <span>{t(branches.status === 'error' ? branches.messageKey : 'projectConfig.gitBranchEmptyHint')}</span>
            <Button onClick={refreshBranchFetch}>{t('projectConfig.gitListRetry')}</Button>
          </div>
        )}
        {ready && (
          <>
            <div>
              <div className={styles.branchHeading}>
                <strong>{t('projectConfig.gitChoose')}</strong>
                <span aria-live="polite">{t('projectConfig.gitSelected', { selected: selected.size, total: options.length })}</span>
              </div>
              <div className={styles.branches}>
                <div className={styles.tools}>
                  <Icon name="search" size={15} />
                  <input type="search" value={query} onChange={e => setQuery(e.target.value)}
                    aria-label={t('projectConfig.gitSearch')} placeholder={t('projectConfig.gitSearch')} />
                  {query && <Button variant="ghost" size="icon" aria-label={t('homeGitBranch.clearSearch')} onClick={() => setQuery('')}>
                    <Icon name="close" size={14} />
                  </Button>}
                  <Button variant="ghost" disabled={!!example || saving || !matches.length} onClick={() => toggle(matches, !all)}>
                    {t(all ? 'projectConfig.gitClearAll' : 'projectConfig.gitSelectAll')}
                  </Button>
                </div>
                <div className={styles.items} key={term}>
                  {!matches.length && (
                    <div className={styles.empty}>
                      <strong>{t('projectConfig.gitNoResults')}</strong>
                      {t('homeGitBranch.noMatchesHint', { query: query.trim() })}
                      <Button onClick={() => setQuery('')}>{t('homeGitBranch.clearSearch')}</Button>
                    </div>
                  )}
                  {matches.map(branch => {
                    const checked = selected.has(branch);
                    const index = branch.toLowerCase().indexOf(term);
                    return (
                      <label className={styles.option} key={branch}>
                        <input type="checkbox" aria-label={branch} checked={checked} disabled={!!example || saving}
                          onChange={e => toggle([branch], e.target.checked)} />
                        <Icon name="fork" size={14} />
                        <span className={`${styles.short} od-tooltip`} data-tooltip-overflow-only="" data-tooltip={branch}>
                          {term ? <>{branch.slice(0, index)}<mark>{branch.slice(index, index + term.length)}</mark>{branch.slice(index + term.length)}</> : branch}
                        </span>
                        {statusBadge(branch, checked)}
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
            {!example && (additions.length > 0 || removals.length > 0) && (
              <BranchTags names={[...additions, ...removals]} existing={stored} disabled={saving}
                onUndo={branch => toggle([branch], stored.has(branch))} />
            )}
            {known && !selected.size && <div role="alert" className={styles.error}>{t('projectConfig.gitKeepOne')}</div>}
          </>
        )}
      </div>
    );
  }

  function renderRepositoryCard(rows: GitRepositoryRecord[]) {
    const repository = rows[0]!;
    const { name, host, namespace } = repositoryDisplay(repository.repositoryUrl);
    const subtitle = [host, namespace].filter(Boolean).join('/');
    const branches = [...new Set(rows.map(row => row.branch))];
    return (
      <div className={styles.card} key={repository.repositoryUrl}>
        <div className={styles.cardHeader}>
          <span className={styles.cardIcon}><Icon name="archive-2" size={18} /></span>
          <div className={styles.cardMeta}>
            <strong className={`${styles.cardTitle} od-tooltip`} data-tooltip-overflow-only="" data-tooltip={repository.repositoryUrl}>{name}</strong>
            <div className={`${styles.cardSubtitle} od-tooltip`} data-tooltip-overflow-only="" data-tooltip={subtitle}>{subtitle}</div>
          </div>
          {canManageRepositories && (
            <div className={styles.cardActions}>
              <Button variant="ghost" size="icon" className="od-tooltip" onClick={() => openDraft(repository)}
                aria-label={`${t('projectConfig.gitEditRepository')} ${name}`} data-tooltip={t('projectConfig.gitEditRepository')}>
                <Icon name="pencil" size={15} />
              </Button>
              <Button variant="ghost" size="icon" className="od-tooltip" onClick={() => {
                setSuccess('');
                setUrl(repository.repositoryUrl);
                setConfirm('repository');
              }}
                aria-label={`${t('projectConfig.gitDeleteRepository')} ${name}`} data-tooltip={t('projectConfig.gitDeleteRepository')}>
                <Icon name="trash" size={15} />
              </Button>
            </div>
          )}
        </div>
        <BranchTags names={branches} />
      </div>
    );
  }
}

function BranchTags({ names, existing, disabled, onUndo }: {
  names: string[];
  existing?: Set<string>;
  disabled?: boolean;
  onUndo?: (branch: string) => void;
}) {
  const t = useT();
  const row = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(names.length);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el || expanded) return;
    function fit() {
      if (!el?.clientWidth) return;
      // Keep overflow tags measurable when the dialog grows again.
      const widths = Array.from(el.children, child => child.getBoundingClientRect().width);
      const more = widths.pop()!;
      const gap = parseFloat(getComputedStyle(el).columnGap);
      let used = widths.reduce((sum, width) => sum + width + gap, -gap);
      if (used > el.clientWidth) {
        used += more + gap;
        while (widths.length > 1 && used > el.clientWidth) used -= widths.pop()! + gap;
      }
      setLimit(widths.length);
    }
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [names, expanded]);

  const count = names.length - limit;
  return (
    <div ref={row} className={styles.tags} data-expanded={expanded}>
      {names.map((branch, i) => {
        const minus = existing?.has(branch);
        const label = t(minus ? 'projectConfig.gitUndoRemove' : 'projectConfig.gitDeselect', { branch });
        return (
          <span key={branch} className={styles.chip} data-overflow={!expanded && i >= limit}>
            {!onUndo ? <Icon name="fork" size={13} /> : existing?.size ? (minus ? '−' : '＋') : null}
            <span className={`${styles.short} od-tooltip`} data-tooltip-overflow-only="" data-tooltip={branch}>{branch}</span>
            {onUndo && <Button variant="ghost" size="icon" className="od-tooltip" aria-label={label} data-tooltip={label}
              disabled={disabled} onClick={() => onUndo(branch)}><Icon name="close" size={13} /></Button>}
          </span>
        );
      })}
      <Button variant="subtle" className={styles.more} data-overflow={!expanded && count <= 0}
        aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
        aria-label={expanded ? t('projectConfig.gitCollapse') : t('projectConfig.gitExpand', { count })}>
        {expanded ? t('projectConfig.gitCollapse') : `+${count > 0 ? count : names.length}`}
      </Button>
    </div>
  );
}
