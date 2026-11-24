import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@open-design/components';
import type {
  GitRemoteBranchesResponse,
  SharedGitRepositoryOption,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import { normalizeGitRepositoryUrl } from '@open-design/contracts';
import { parseGitRepository } from '../lib/git-repository';
import { useT } from '../i18n';
import { Icon } from './Icon';
import styles from './CreateGitRepositoryDialog.module.css';

interface HdwApiPayload<TData = unknown> {
  code?: unknown;
  error?: unknown;
  data?: TData;
}

interface GitRefMutationPayload {
  git_ref?: unknown;
}

interface GitRefCheckPayload {
  available?: unknown;
}

type GitBranchesStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

interface GitBranchesState {
  status: GitBranchesStatus;
  options: string[];
}

type GitRefCheckStatus = 'idle' | 'loading' | 'available' | 'unavailable' | 'error';

interface GitRefCheckState {
  status: GitRefCheckStatus;
}

interface GitBranchesRequest {
  repositoryUrl: string;
  attempt: number;
}

interface ExistingGitRepository {
  repositoryUrl: string;
  branch: string;
}

interface Props {
  teamId: string | null;
  isTeamProject: boolean;
  workspaceContext: WorkspaceCollabContext | null;
  existingRepositories: ExistingGitRepository[];
  onClose: () => void;
  onCreated: (repository: SharedGitRepositoryOption) => void;
}

const GIT_BRANCH_FETCH_DEBOUNCE_MS = 300;

function parseBranches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((branch): branch is string => (
    typeof branch === 'string' && branch.trim().length > 0
  ));
}

function toGitRefCheck(payload: unknown): GitRefCheckState {
  const available = (payload ?? {}) as GitRefCheckPayload;
  if (available.available === true) return { status: 'available' };
  if (available.available === false) return { status: 'unavailable' };
  return { status: 'error' };
}

export function CreateGitRepositoryDialog({
  teamId,
  isTeamProject,
  workspaceContext,
  existingRepositories,
  onClose,
  onCreated,
}: Props) {
  const t = useT();
  const urlRef = useRef<HTMLInputElement | null>(null);
  const branchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [repositoryUrl, setRepositoryUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [branches, setBranches] = useState<GitBranchesState>({ status: 'idle', options: [] });
  const [branchRequest, setBranchRequest] = useState<GitBranchesRequest | null>(null);
  const [refCheck, setRefCheck] = useState<GitRefCheckState>({ status: 'idle' });
  const [addToProjectConfig, setAddToProjectConfig] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedBranch = branch.trim();
  const repositoryUrlKey = normalizeGitRepositoryUrl(repositoryUrl);
  const parsedRepository = useMemo(() => parseGitRepository(repositoryUrl), [repositoryUrl]);
  const isDuplicate = Boolean(
    repositoryUrlKey
    && trimmedBranch
    && existingRepositories.some((repository) => (
      normalizeGitRepositoryUrl(repository.repositoryUrl) === repositoryUrlKey
      && repository.branch === trimmedBranch
    )),
  );
  const canSave = Boolean(
    parsedRepository
    && trimmedBranch
    && !isDuplicate
    && (!isTeamProject || refCheck.status === 'available'),
  );

  useEffect(() => {
    urlRef.current?.focus();
    return () => {
      if (branchTimerRef.current) clearTimeout(branchTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const requestedUrl = branchRequest?.repositoryUrl;
    if (!branchRequest || requestedUrl !== repositoryUrl.trim() || !parsedRepository) {
      setBranches({ status: 'idle', options: [] });
      return;
    }

    const controller = new AbortController();
    setBranches({ status: 'loading', options: [] });

    async function loadBranches() {
      try {
        const res = await fetch(
          `/api/git/remote-branches?url=${encodeURIComponent(repositoryUrl.trim())}`,
          { signal: controller.signal },
        );
        const body = await res.json().catch(() => null) as Partial<GitRemoteBranchesResponse> | null;
        if (!res.ok || !body?.ok) throw new Error('remote branches failed');
        const options = parseBranches(body.branches);
        if (controller.signal.aborted) return;
        setBranches({
          status: options.length > 0 ? 'ready' : 'empty',
          options,
        });
      } catch {
        if (!controller.signal.aborted) setBranches({ status: 'error', options: [] });
      }
    }

    void loadBranches();
    return () => controller.abort();
  }, [branchRequest, parsedRepository, repositoryUrl]);

  useEffect(() => {
    if (!isTeamProject || !parsedRepository || !trimmedBranch) {
      setRefCheck({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    setRefCheck({ status: 'loading' });

    async function checkRef() {
      try {
        const query = new URLSearchParams({
          git_url: repositoryUrl.trim(),
          git_branch_name: trimmedBranch,
        });
        const res = await fetch(
          `/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs/check?${query.toString()}`,
          { signal: controller.signal },
        );
        const body = await res.json().catch(() => null) as HdwApiPayload<GitRefCheckPayload> | null;
        if (!res.ok || body?.code !== 0) throw new Error('git ref check failed');
        if (controller.signal.aborted) return;
        setRefCheck(toGitRefCheck(body?.data));
      } catch {
        if (!controller.signal.aborted) setRefCheck({ status: 'error' });
      }
    }

    void checkRef();
    return () => controller.abort();
  }, [isTeamProject, parsedRepository, repositoryUrl, teamId, trimmedBranch]);

  function scheduleBranchFetch(nextRepositoryUrl: string) {
    if (branchTimerRef.current) clearTimeout(branchTimerRef.current);
    const trimmedUrl = nextRepositoryUrl.trim();
    if (!trimmedUrl || parseGitRepository(trimmedUrl) === null) {
      branchTimerRef.current = null;
      setBranchRequest(null);
      setBranches({ status: 'idle', options: [] });
      return;
    }
    setBranchRequest(null);
    setBranches({ status: 'idle', options: [] });
    branchTimerRef.current = setTimeout(() => {
      branchTimerRef.current = null;
      setBranchRequest({
        repositoryUrl: trimmedUrl,
        attempt: Date.now(),
      });
    }, GIT_BRANCH_FETCH_DEBOUNCE_MS);
  }

  async function addProjectConfigRepository() {
    const res = await fetch(
      `/api/hdw/api/team/${encodeURIComponent(teamId ?? '')}/git-refs`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          operator_member_id: workspaceContext?.workspaceMemberId,
          git_url: repositoryUrl.trim(),
          git_branch_name: trimmedBranch,
        }),
      },
    );
    const body = await res.json().catch(() => null) as HdwApiPayload<GitRefMutationPayload> | null;
    if (!res.ok || body?.code !== 0) {
      throw new Error(typeof body?.error === 'string' && body.error.trim()
        ? body.error.trim()
        : 'project git ref save failed');
    }
  }

  async function saveRepository(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || saving) return;
    setSaving(true);
    setError(null);

    let createdRepository: SharedGitRepositoryOption | null = null;
    try {
      const res = await fetch('/api/git/repository-options', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repositoryUrl: repositoryUrl.trim(),
          branch: trimmedBranch,
        }),
      });
      const body = await res.json().catch(() => null) as
        | { ok?: boolean; repository?: SharedGitRepositoryOption; error?: string }
        | null;
      if (!res.ok || !body?.ok || !body.repository) {
        setError(body?.error === 'GIT_REPOSITORY_ALREADY_EXISTS'
          ? t('homeGitBranch.repositoryExists')
          : t('homeGitBranch.createFailed'));
        return;
      }
      createdRepository = body.repository;

      if (isTeamProject && addToProjectConfig && teamId) {
        try {
          await addProjectConfigRepository();
        } catch {
          onCreated(createdRepository);
          setError(t('homeGitBranch.joinProjectConfigFailed'));
          return;
        }
      }

      onCreated(createdRepository);
      onClose();
    } catch {
      setError(t('homeGitBranch.createFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      as="form"
      className={styles.dialog}
      backdropClassName="modal-backdrop--app-modal"
      onClose={saving ? undefined : onClose}
      closeOnEscape={!saving}
      ariaLabelledBy="create-git-repository-title"
      ariaDescribedBy="create-git-repository-description"
      onSubmit={saveRepository}
    >
      <DialogHeader>
        <DialogTitle id="create-git-repository-title">
          {t('homeGitBranch.createRepository')}
        </DialogTitle>
        <DialogDescription id="create-git-repository-description">
          {t('homeGitBranch.createRepositoryHint')}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div className={styles.card}>
          <div className={styles.cardHeader}>
            <div className={styles.cardIdentity}>
              <span className={styles.cardIcon} aria-hidden>
                <Icon name="fork" size={14} />
              </span>
              <div className={styles.cardMeta}>
                <div className={styles.cardTitle}>
                  {parsedRepository?.name ?? t('homeGitBranch.newRepository')}
                </div>
                <div className={styles.cardSubtitle}>
                  {parsedRepository?.provider ?? t('projectConfig.gitNameAutoDetected')}
                </div>
              </div>
            </div>
          </div>
          <div className={styles.fields}>
            <div data-dialog-field="" className={styles.field}>
              <label htmlFor="create-git-repository-url" data-required>
                {t('projectConfig.gitRepositoryUrl')}
              </label>
              <div className={styles.urlControl}>
                <input
                  data-dialog-control=""
                  id="create-git-repository-url"
                  ref={urlRef}
                  type="text"
                  value={repositoryUrl}
                  onChange={(event) => {
                    const nextRepositoryUrl = event.target.value;
                    setRepositoryUrl(nextRepositoryUrl);
                    setBranch('');
                    scheduleBranchFetch(nextRepositoryUrl);
                  }}
                  placeholder="https://gitlab.example.com/hidesign/hidesign-server.git"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <p className={styles.hint}>{t('projectConfig.gitRepositoryUrlHint')}</p>
            </div>
            <div data-dialog-field="" className={styles.field}>
              <label htmlFor="create-git-repository-branch" data-required>
                {t('projectConfig.gitBranch')}
              </label>
              <input
                data-dialog-control=""
                id="create-git-repository-branch"
                list="create-git-repository-branch-options"
                value={branch}
                onChange={(event) => setBranch(event.target.value)}
                placeholder={t('projectConfig.gitBranchPlaceholder')}
                autoComplete="off"
                spellCheck={false}
              />
              <datalist id="create-git-repository-branch-options">
                {branches.options.map((option) => (
                  <option key={option} value={option} />
                ))}
              </datalist>
              {branches.status === 'loading' || branches.status === 'empty' || branches.status === 'error' ? (
                <p className={styles.hint} role="status">
                  {branches.status === 'loading'
                    ? t('projectConfig.gitBranchLoading')
                    : branches.status === 'empty'
                      ? t('projectConfig.gitBranchEmptyManual')
                      : t('projectConfig.gitBranchFetchFailed')}
                </p>
              ) : null}
            </div>
          </div>
          {isTeamProject ? (
            <label className={styles.checkboxField}>
              <input
                type="checkbox"
                checked={addToProjectConfig}
                onChange={(event) => setAddToProjectConfig(event.target.checked)}
                disabled={saving}
              />
              <span>{t('homeGitBranch.addToProjectConfig')}</span>
            </label>
          ) : null}
          {refCheck.status === 'loading' ? (
            <p className={styles.hint} role="status">{t('projectConfig.gitRefChecking')}</p>
          ) : null}
          {refCheck.status === 'available' ? (
            <p className={styles.hint} role="status">{t('projectConfig.gitRefAvailable')}</p>
          ) : null}
          {refCheck.status === 'unavailable' || refCheck.status === 'error' ? (
            <p className={styles.fieldError} role="alert">
              {refCheck.status === 'unavailable'
                ? t('projectConfig.gitRefUnavailable')
                : t('projectConfig.gitRefCheckFailed')}
            </p>
          ) : null}
          {isDuplicate ? (
            <p className={styles.fieldError} role="alert">
              {t('homeGitBranch.repositoryExists')}
            </p>
          ) : null}
          {error ? <p className={styles.fieldError} role="alert">{error}</p> : null}
        </div>
      </DialogBody>
      <DialogFooter>
        <button
          type="button"
          className={styles.cancelButton}
          onClick={onClose}
          disabled={saving}
        >
          {t('newTeam.cancel')}
        </button>
        <button
          type="submit"
          className={styles.saveButton}
          disabled={!canSave || saving}
        >
          {saving ? t('homeGitBranch.creating') : t('homeGitBranch.create')}
        </button>
      </DialogFooter>
    </Dialog>
  );
}
