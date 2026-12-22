import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogToolbar,
  Select,
} from '@open-design/components';
import type {
  SharedGitRepositoryOption,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import { normalizeGitRepositoryUrl } from '@open-design/contracts';
import { createPortal } from 'react-dom';
import {
  deriveGitRepositoryUrl,
  parseGitRepository,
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
type GitRefCheckStatus = 'idle' | 'loading' | 'available' | 'unavailable' | 'error';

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
  name: string;
  provider: string;
}

interface GitRefCheckState {
  status: GitRefCheckStatus;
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

interface GitRepositoryDraft {
  repositoryUrl: string;
  branch: string;
}

export interface ExampleRepository {
  portalHost: HTMLElement;
  repositoryUrl: string;
  branch: string;
  onSave: () => void;
}

interface Props {
  example?: ExampleRepository;
  teamId: string | null;
  isTeamProject: boolean;
  projectOnly?: boolean;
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
  const parsed = parseGitRepository(repositoryUrl);
  return {
    id: toGitRefId(row.id) ?? '',
    repositoryUrl,
    branch,
    name: parsed?.name ?? repositoryUrl,
    provider: parsed?.provider ?? '',
  };
}

function toSharedRepository(payload: SharedGitRepositoryOption): GitRepositoryRecord {
  const parsed = parseGitRepository(payload.repositoryUrl);
  return {
    id: payload.id,
    repositoryUrl: payload.repositoryUrl,
    branch: payload.branch,
    name: parsed?.name ?? payload.repositoryUrl,
    provider: parsed?.provider ?? '',
  };
}

function toGitRefCheck(payload: unknown): GitRefCheckState {
  const available = (payload ?? {}) as GitRefCheckPayload;
  if (available.available === true) return { status: 'available' };
  if (available.available === false) return { status: 'unavailable' };
  return { status: 'error' };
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
  teamId,
  isTeamProject,
  projectOnly = false,
  workspaceName,
  workspaceContext,
  onClose,
  onChanged,
}: Props) {
  const t = useT();
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [selectedScope, setSelectedScope] = useState<GitRepositoryScope>('personal');
  const supportsProjectScope = Boolean(teamId)
    && (isTeamProject || projectOnly)
    && workspaceContext?.isSharedSpace !== true
    && workspaceContext?.isDefaultTeam !== true;
  const showScopeTabs = supportsProjectScope && !projectOnly;
  const activeScope = supportsProjectScope && (projectOnly || selectedScope === 'project')
    ? 'project'
    : 'personal';
  const { panel, isMutating, resetDraft } = useGitRepositoryConfig({
    example,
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

  function switchScope(scope: GitRepositoryScope) {
    if (scope === activeScope || isMutating) return;
    resetDraft();
    setSelectedScope(scope);
  }

  const dialog = (
    <Dialog
      className={styles.dialog}
      backdropClassName="modal-backdrop--app-modal"
      onClose={isMutating ? undefined : onClose}
      closeOnEscape={!isMutating}
      ariaLabelledBy="create-git-repository-title"
      ariaDescribedBy="create-git-repository-description"
    >
      <DialogHeader>
        <div>
          <DialogTitle id="create-git-repository-title">
            {t('homeGitBranch.configure')}
          </DialogTitle>
          <DialogDescription id="create-git-repository-description">
            {showScopeTabs
              ? t('homeGitBranch.configureHint')
              : activeScope === 'project'
                ? t('homeGitBranch.configureHintProject')
                : t('homeGitBranch.configureHintPersonal')}
          </DialogDescription>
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
      {showScopeTabs ? (
        <DialogToolbar className={styles.toolbar}>
          <div
            className={styles.tabs}
            role="tablist"
            aria-label={t('homeGitBranch.tabsLabel')}
            data-dialog-tabs=""
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeScope === 'personal'}
              className={styles.tab}
              onClick={() => switchScope('personal')}
              disabled={isMutating}
            >
              {t('homeGitBranch.tabPersonal')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeScope === 'project'}
              className={styles.tab}
              onClick={() => switchScope('project')}
              disabled={isMutating}
            >
              {t('homeGitBranch.tabProject')}
            </button>
          </div>
        </DialogToolbar>
      ) : null}
      <DialogBody>
        {activeScope === 'project' ? (
          <div className={styles.projectField} data-testid="git-repository-project-field">
            <span className={styles.projectFieldIcon} aria-hidden>
              <Icon name="archive-2" size={14} />
            </span>
            <span className={styles.projectFieldLabel}>
              {t('homeGitBranch.projectOwner')}
            </span>
            <span
              className={styles.projectFieldValue}
              title={workspaceName?.trim() || teamId || undefined}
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
      <DialogFooter>
        <button
          type="button"
          className={styles.cancelButton}
          onClick={onClose}
          disabled={isMutating}
        >
          {t('common.close')}
        </button>
      </DialogFooter>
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
  example,
  enabled: requested = true,
  onChanged,
}: {
  activeScope: GitRepositoryScope;
  teamId: string | null;
  operatorMemberId?: string | null;
  canManageProject?: boolean;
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
  const [draftMode, setDraftMode] = useState<GitDraftMode>(example ? 'new' : 'idle');
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draft, setDraft] = useState<GitRepositoryDraft>(() => ({
    repositoryUrl: example?.repositoryUrl ?? '',
    branch: example?.branch ?? '',
  }));
  const [branches, setBranches] = useState<GitBranchesState>(() => example
    ? { status: 'ready', options: [example.branch] }
    : { status: 'idle', options: [] });
  const [branchRequest, setBranchRequest] = useState<GitBranchRequest | null>(null);
  const [refCheck, setRefCheck] = useState<GitRefCheckState>({ status: 'idle' });
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const scopeState = scopeStates[activeScope];
  const draftOpen = draftMode !== 'idle';
  const trimmedBranch = draft.branch.trim();
  const draftRepositoryUrl = draft.repositoryUrl.trim();
  const parsedDraft = useMemo(
    () => (draftOpen ? parseGitRepository(draftRepositoryUrl) : null),
    [draftOpen, draftRepositoryUrl],
  );
  const draftRepositoryUrlKey = draftRepositoryUrl
    ? normalizeGitRepositoryUrl(draftRepositoryUrl)
    : '';
  const isScopeDuplicate = useMemo(() => Boolean(
    draftOpen
    && draftRepositoryUrlKey
    && trimmedBranch
    && scopeState.repositories.some((repository) => (
      repository.id !== draftId
      && normalizeGitRepositoryUrl(repository.repositoryUrl) === draftRepositoryUrlKey
      && repository.branch === trimmedBranch
    )),
  ), [
    draftId,
    draftOpen,
    draftRepositoryUrlKey,
    scopeState.repositories,
    trimmedBranch,
  ]);
  const branchIsAvailable = branches.status === 'ready' && branches.options.includes(trimmedBranch);
  const canSave = Boolean(
    draftOpen
    && parsedDraft
    && trimmedBranch
    && branchIsAvailable
    && !isScopeDuplicate
    && (activeScope === 'personal' || refCheck.status === 'available')
  );
  const isMutating = saving || deletingId !== null;
  const canManageRepositories = activeScope === 'personal' || canManageProject;
  const canRetryBranchFetch = Boolean(
    draftOpen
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
    branchTimerRef.current = null;
    autoGitSuffixRef.current = null;
    setActionError(null);
    setDraftMode('idle');
    setDraftId(null);
    setDraft({ repositoryUrl: '', branch: '' });
    setBranches({ status: 'idle', options: [] });
    setBranchRequest(null);
    setRefCheck({ status: 'idle' });
  }

  function startAdd() {
    if (draftOpen || isMutating || !canManageRepositories) return;
    autoGitSuffixRef.current = null;
    setActionError(null);
    setDraftMode('new');
    setDraftId(null);
    setDraft({ repositoryUrl: '', branch: '' });
    setBranches({ status: 'idle', options: [] });
    setBranchRequest(null);
    setRefCheck({ status: 'idle' });
  }

  function startEdit(repository: GitRepositoryRecord) {
    if (draftOpen || isMutating || !canManageRepositories) return;
    autoGitSuffixRef.current = null;
    const repositoryUrl = deriveGitRepositoryUrl(repository.repositoryUrl);
    setActionError(null);
    setDraftMode('edit');
    setDraftId(repository.id);
    setDraft({ repositoryUrl, branch: repository.branch });
    setBranches({ status: 'idle', options: [] });
    setBranchRequest({
      repositoryUrl,
      attempt: Date.now(),
    });
    setRefCheck({ status: 'idle' });
  }

  function applyRepositoryUrlInput(value: string): string {
    const edit = resolveGitRepositoryUrlEdit(value, autoGitSuffixRef.current);
    autoGitSuffixRef.current = edit.appended;
    return edit.value;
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
        setDraft((current) => (current.repositoryUrl === repositoryUrl
          ? { ...current, repositoryUrl: derivedRepositoryUrl }
          : current));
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
    setDraft((current) => {
      const branch = current.branch.trim();
      return branch && !branches.options.includes(branch)
        ? { ...current, branch: '' }
        : current;
    });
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

  useEffect(() => {
    if (
      !enabled
      || activeScope !== 'project'
      || !draftOpen
      || !parsedDraft
      || !trimmedBranch
      || !branchIsAvailable
      || isScopeDuplicate
    ) {
      setRefCheck({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    setRefCheck({ status: 'loading' });

    async function checkRef() {
      try {
        const query = new URLSearchParams({
          git_url: draftRepositoryUrl,
          git_branch_name: trimmedBranch,
        });
        if (draftId) query.set('git_ref_id', draftId);
        const res = await fetch(
          `/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs/check?${query.toString()}`,
          { signal: controller.signal },
        );
        const body = await readHdwResponse<GitRefCheckPayload>(
          res,
          t('projectConfig.gitRefCheckFailed'),
        );
        if (controller.signal.aborted) return;
        setRefCheck(toGitRefCheck(body));
      } catch {
        if (!controller.signal.aborted) setRefCheck({ status: 'error' });
      }
    }

    void checkRef();
    return () => controller.abort();
  }, [
    activeScope,
    branchIsAvailable,
    draftId,
    draftOpen,
    draftRepositoryUrl,
    enabled,
    isScopeDuplicate,
    parsedDraft,
    teamId,
    t,
    trimmedBranch,
  ]);

  useEffect(() => () => {
    if (branchTimerRef.current) clearTimeout(branchTimerRef.current);
  }, []);

  async function saveDraft() {
    if (!canSave || saving || !parsedDraft || !canManageRepositories) return;
    if (example) return example.onSave();
    const repositoryUrl = deriveGitRepositoryUrl(draftRepositoryUrl);
    const branch = trimmedBranch;
    const isEdit = draftMode === 'edit' && Boolean(draftId);
    const editId = draftId;
    setSaving(true);
    setActionError(null);

    const controller = new AbortController();
    try {
      if (activeScope === 'project') {
        const body = await readHdwResponse<GitRefMutationPayload>(
          await fetch(
            isEdit
              ? `/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs/update`
              : `/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: controller.signal,
              body: JSON.stringify({
                workspace_id: teamId,
                operator_member_id: operatorMemberId,
                ...(isEdit ? { id: editId } : {}),
                git_url: repositoryUrl,
                git_branch_name: branch,
              }),
            },
          ),
          t('projectConfig.gitSaveFailed'),
        );
        const repository = toGitRepository(body.git_ref);
        setScopeStates((current) => {
          const repositories = isEdit
            ? current.project.repositories.map((item) => (item.id === editId ? repository : item))
            : [repository, ...current.project.repositories];
          return {
            ...current,
            project: { ...current.project, loaded: true, repositories },
          };
        });
      } else {
        const res = await fetch('/api/git/repository-options', {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            ...(isEdit ? { id: editId } : {}),
            repositoryUrl,
            branch,
          }),
        });
        const body = await res.json().catch(() => null) as
          | { ok?: boolean; repository?: SharedGitRepositoryOption; error?: string }
          | null;
        if (!res.ok || !body?.ok || !body.repository) {
          throw new Error(
            body?.error === 'GIT_REPOSITORY_ALREADY_EXISTS'
              ? t('homeGitBranch.repositoryExists')
              : t('projectConfig.gitSaveFailed'),
          );
        }
        const repository = toSharedRepository(body.repository);
        setScopeStates((current) => {
          const repositories = isEdit
            ? current.personal.repositories.map((item) => (item.id === editId ? repository : item))
            : [repository, ...current.personal.repositories];
          return {
            ...current,
            personal: { ...current.personal, loaded: true, repositories },
          };
        });
      }

      window.dispatchEvent(new Event(GIT_REPOSITORY_OPTIONS_CHANGED));
      onChanged?.();
      resetDraft();
    } catch (error) {
      setActionError(userFacingError(error, t, 'projectConfig.gitSaveFailed'));
    } finally {
      setSaving(false);
    }
  }

  async function deleteRepository(repository: GitRepositoryRecord) {
    if (deletingId || saving || !repository.id || !canManageRepositories) return;
    if (draftId === repository.id) resetDraft();
    setDeletingId(repository.id);
    setActionError(null);
    const controller = new AbortController();

    try {
      if (activeScope === 'project') {
        const query = new URLSearchParams({
          git_ref_id: repository.id,
          operator_member_id: operatorMemberId ?? '',
        });
        await readHdwResponse<Record<string, never>>(
          await fetch(
            `/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs?${query.toString()}`,
            { method: 'DELETE', signal: controller.signal },
          ),
          t('projectConfig.gitDeleteFailed'),
        );
      } else {
        const query = new URLSearchParams({ id: repository.id });
        const res = await fetch(
          `/api/git/repository-options?${query.toString()}`,
          { method: 'DELETE', signal: controller.signal },
        );
        const body = await res.json().catch(() => null) as { ok?: boolean } | null;
        if (!res.ok || body?.ok !== true) throw new Error(t('projectConfig.gitDeleteFailed'));
      }

      setScopeStates((current) => {
        const repositories = current[activeScope].repositories
          .filter((item) => item.id !== repository.id);
        return {
          ...current,
          [activeScope]: { ...current[activeScope], loaded: true, repositories },
        };
      });
      window.dispatchEvent(new Event(GIT_REPOSITORY_OPTIONS_CHANGED));
      onChanged?.();
    } catch (error) {
      setActionError(userFacingError(error, t, 'projectConfig.gitDeleteFailed'));
    } finally {
      setDeletingId(null);
    }
  }

  async function copyRepositoryUrl(repositoryUrl: string) {
    const copied = await copyToClipboard(repositoryUrl);
    notifyToast({
      message: t(copied ? 'projectConfig.gitUrlCopied' : 'projectConfig.gitCopyFailed'),
      tone: copied ? 'success' : 'default',
    });
  }

  function retryLoad() {
    void loadRepositories(activeScope);
  }

  const panel = (
    <div className={styles.panel} data-testid="git-repository-config-panel">
      <div className={styles.panelHeader}>
        <div className={styles.panelTitle}>
          <span className={styles.panelIcon} aria-hidden>
            <Icon name="fork" size={14} />
          </span>
          <span>
            {t('projectConfig.gitCount', { count: scopeState.repositories.length })}
          </span>
        </div>
        <button
          type="button"
          className={styles.addButton}
          onClick={startAdd}
          disabled={draftOpen || isMutating || scopeState.loading || !canManageRepositories}
        >
          <Icon name="plus" size={14} />
          <span>{t('projectConfig.gitAddRepository')}</span>
        </button>
      </div>

      {draftMode === 'new' ? renderDraftCard(null) : null}
      {scopeState.loading && scopeState.repositories.length === 0 ? (
        <div className={styles.listStatus}>
          {t('projectConfig.gitListLoading')}
        </div>
      ) : null}
      {!scopeState.loading && scopeState.error ? (
        <div className={styles.listStatus}>
          <span>{scopeState.error}</span>
          <button
            type="button"
            className={styles.retryButton}
            onClick={retryLoad}
            disabled={isMutating}
          >
            {t('projectConfig.gitListRetry')}
          </button>
        </div>
      ) : null}
      {scopeState.repositories.length === 0 && !draftOpen && !scopeState.loading && !scopeState.error ? (
        <div className={styles.empty} data-testid="git-repository-empty">
          <span className={styles.emptyIcon} aria-hidden>
            <Icon name="fork" size={28} />
          </span>
          <p className={styles.emptyTitle}>{t('projectConfig.gitEmpty')}</p>
          <p className={styles.hint}>
            {t('homeGitBranch.scopeHint', {
              scope: activeScope === 'personal'
                ? t('homeGitBranch.tabPersonal')
                : t('homeGitBranch.tabProject'),
            })}
          </p>
        </div>
      ) : null}
      {scopeState.repositories.map((repository) => (
        <Fragment key={repository.id}>
          {renderRepositoryCard(repository)}
        </Fragment>
      ))}
      {!draftOpen && actionError ? (
        <p className={styles.fieldError} role="alert">{actionError}</p>
      ) : null}
    </div>
  );
  return { panel, isMutating, resetDraft };

  function renderDraftCard(editingRepository: GitRepositoryRecord | null) {
    const controlPrefix = editingRepository?.id ?? 'new';
    const refStatusText = activeScope === 'project'
      ? (
        refCheck.status === 'loading'
          ? t('projectConfig.gitRefChecking')
          : refCheck.status === 'available'
            ? t('projectConfig.gitRefAvailable')
            : refCheck.status === 'unavailable'
              ? t('projectConfig.gitRefUnavailable')
              : refCheck.status === 'error'
                ? t('projectConfig.gitRefCheckFailed')
                : null
      )
      : null;
    const branchStatus = actionError
      ? { text: actionError, tone: 'error' as const }
      : isScopeDuplicate
        ? {
            text: t(activeScope === 'personal' ? 'homeGitBranch.repositoryExists' : 'projectConfig.gitRefUnavailable'),
            tone: 'error' as const,
          }
        : branches.status === 'loading'
          ? { text: t('projectConfig.gitBranchLoading'), tone: 'status' as const }
          : branches.status === 'empty'
            ? { text: t('projectConfig.gitBranchEmptyManual'), tone: 'status' as const }
            : branches.status === 'error'
              ? { text: t(branches.messageKey), tone: 'error' as const }
              : refStatusText
                ? {
                    text: refStatusText,
                    tone: refCheck.status === 'available'
                      ? 'status' as const
                      : 'error' as const,
                  }
                : { text: '', tone: 'status' as const };
    return (
      <div className={`${styles.card} ${styles.newCard}`} data-testid="git-repository-draft-card">
        <div className={styles.cardHeader}>
          <div className={styles.cardIdentity}>
            <span className={styles.cardIcon} aria-hidden>
              <Icon name="fork" size={14} />
            </span>
            <div className={styles.cardMeta}>
              <div className={styles.cardTitle}>
                {parsedDraft?.name ?? (
                  editingRepository?.name ?? t('projectConfig.gitNewRepository')
                )}
              </div>
              <div className={styles.cardSubtitle}>
                {parsedDraft?.provider ?? (
                  editingRepository?.provider ?? t('projectConfig.gitNameAutoDetected')
                )}
              </div>
            </div>
          </div>
          <div className={styles.cardActions}>
            <button
              type="button"
              className={styles.saveButton}
              data-guide-save={example ? '' : undefined}
              onClick={() => void saveDraft()}
              disabled={!canManageRepositories || !canSave || saving}
            >
              {saving ? t('projectConfig.saving') : t('projectConfig.save')}
            </button>
            {!example && <button
              type="button"
              className={styles.textButton}
              onClick={resetDraft}
              disabled={saving}
            >
              {t('newTeam.cancel')}
            </button>}
          </div>
        </div>
        <div className={styles.fields}>
          <div data-dialog-field="" className={styles.field}>
            <label htmlFor={`git-repository-url-${controlPrefix}`} data-required>
              {t('projectConfig.gitRepositoryUrl')}
            </label>
            <div className={styles.urlControl}>
              <input
                data-dialog-control=""
                id={`git-repository-url-${controlPrefix}`}
                type="text"
                value={draft.repositoryUrl}
                readOnly={Boolean(example)}
                onChange={(event) => {
                  const repositoryUrl = applyRepositoryUrlInput(event.target.value);
                  setDraft((current) => ({
                    ...current,
                    repositoryUrl,
                    branch: '',
                  }));
                  scheduleBranchFetch(repositoryUrl);
                }}
                placeholder="https://gitlab.example.com/hidesign/hidesign-server.git"
                autoComplete="off"
                spellCheck={false}
                disabled={saving}
              />
              {!example && draftRepositoryUrl ? (
                <button
                  type="button"
                  className={styles.copyButton}
                  onClick={() => void copyRepositoryUrl(draftRepositoryUrl)}
                  aria-label={t('projectConfig.gitCopyUrl')}
                >
                  <Icon name="copy" size={14} />
                </button>
              ) : null}
            </div>
            {draftRepositoryUrl && !parsedDraft ? (
              <p className={styles.fieldError} role="alert">
                {t('projectConfig.gitRepositoryUrlInvalid')}
              </p>
            ) : null}
          </div>
          <div data-dialog-field="" className={styles.field}>
            <label htmlFor={`git-repository-branch-${controlPrefix}`} data-required>
              {t('projectConfig.gitBranch')}
            </label>
            <div className={styles.branchControl}>
              <Select
                data-dialog-control=""
                id={`git-repository-branch-${controlPrefix}`}
                value={draft.branch}
                onChange={(event) => setDraft((current) => ({
                  ...current,
                  branch: event.target.value,
                }))}
                disabled={saving || branches.status !== 'ready'}
              >
                <option value="" disabled>
                  {t('projectConfig.gitBranchPlaceholder')}
                </option>
                {branches.options.map((option) => (
                  <option key={option} value={option}>{option}</option>
                ))}
              </Select>
              <button
                type="button"
                className={styles.branchRefreshButton}
                onClick={refreshBranchFetch}
                disabled={Boolean(example) || saving || !canRetryBranchFetch}
                aria-label={t('projectConfig.gitBranchRetry')}
              >
                <Icon name="refresh" size={14} />
              </button>
            </div>
          </div>
        </div>
        <div
          className={`${styles.branchStatus} ${branchStatus.tone === 'error' ? styles.branchStatusError : ''}`.trim()}
          role={branchStatus.tone === 'error' ? 'alert' : 'status'}
        >
          {branchStatus.text}
        </div>
      </div>
    );
  }

  function renderRepositoryCard(repository: GitRepositoryRecord) {
    const isEditing = draftMode === 'edit' && draftId === repository.id;
    if (isEditing) return renderDraftCard(repository);
    return (
      <div className={styles.card}>
        <div className={styles.cardHeader}>
          <div className={styles.cardIdentity}>
            <span className={styles.cardIcon} aria-hidden>
              <Icon name="fork" size={14} />
            </span>
            <div className={styles.cardMeta}>
              <div className={styles.cardTitle}>
                {parseGitRepository(repository.repositoryUrl)?.name ?? repository.name}
              </div>
              <div className={styles.cardSubtitle}>
                {parseGitRepository(repository.repositoryUrl)?.provider ?? repository.provider}
              </div>
            </div>
          </div>
          <div className={styles.cardActions}>
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => startEdit(repository)}
              disabled={draftOpen || isMutating || !canManageRepositories}
              aria-label={`${t('projectConfig.gitEditRepository')} ${repository.name}`}
            >
              <Icon name="pencil" size={14} />
            </button>
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => void deleteRepository(repository)}
              disabled={draftOpen || isMutating || !canManageRepositories}
              aria-label={`${t('projectConfig.gitDeleteRepository')} ${repository.name}`}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>
        </div>
        <div className={styles.fields}>
          <div data-dialog-field="" className={styles.field}>
            <label htmlFor={`git-repository-url-${repository.id}`}>
              {t('projectConfig.gitRepositoryUrl')}
            </label>
            <div className={styles.urlControl}>
              <input
                data-dialog-control=""
                id={`git-repository-url-${repository.id}`}
                type="text"
                value={repository.repositoryUrl}
                readOnly
                disabled
              />
              <button
                type="button"
                className={styles.copyButton}
                onClick={() => void copyRepositoryUrl(repository.repositoryUrl)}
                aria-label={t('projectConfig.gitCopyUrl')}
              >
                <Icon name="copy" size={14} />
              </button>
            </div>
          </div>
          <div data-dialog-field="" className={styles.field}>
            <label htmlFor={`git-repository-branch-${repository.id}`}>
              {t('projectConfig.gitBranch')}
            </label>
            <input
              data-dialog-control=""
              id={`git-repository-branch-${repository.id}`}
              type="text"
              value={repository.branch}
              readOnly
              disabled
            />
          </div>
        </div>
      </div>
    );
  }
}
