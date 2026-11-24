import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  GitRemoteBranchesResponse,
  ProjectDefaultGitBranch,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import { normalizeGitRepositoryUrl } from '@open-design/contracts';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { useT } from '../i18n';
import { CreateGitRepositoryDialog } from './CreateGitRepositoryDialog';
import { Icon } from './Icon';
import styles from './GitBranchPicker.module.css';

interface Props {
  /** Currently selected default branch, or null to show the default label. */
  value: ProjectDefaultGitBranch | null;
  /** Selected project workspace id, when the picker is bound to a project. */
  teamId: string | null;
  /** Team projects also expose the git refs configured in Project Config. */
  isTeamProject?: boolean;
  /** Current workspace context used when creating a shared repository. */
  workspaceContext?: WorkspaceCollabContext | null;
  /** Select a branch, or pass null to clear the default branch. */
  onChange: (value: ProjectDefaultGitBranch | null) => void;
  /** Lock the selected branch and turn the trigger into a copy control. */
  readOnly?: boolean;
  /** Optional host-side feedback after a read-only copy attempt. */
  onCopyFeedback?: (copied: boolean) => void;
  /**
   * Panel direction. `'down'` (default) suits the Home composer; `'up'`
   * suits the in-project composer whose trigger sits at the bottom of the
   * viewport.
   */
  placement?: 'down' | 'up';
  /** Extra class applied to the outer wrapper, for layout by the host. */
  className?: string;
}

interface HdwApiPayload<TData = unknown> {
  code?: unknown;
  error?: unknown;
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

interface SharedGitRepositoriesPayload {
  ok?: unknown;
  options?: unknown;
}

const GIT_REF_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type GitBranchRepositorySource = 'shared' | 'team';

interface GitBranchRepositoryGroup {
  /** First configured URL for the normalized repository key. */
  repositoryUrl: string;
  /** Normalized repository URL used to merge `.git`/case/slash variants. */
  key: string;
  /** Shared option ids or HDW git-ref row ids that own a branch. */
  ownerIds: string[];
  /** Branches explicitly configured for the current user or project. */
  configuredBranches: string[];
  /** Which configured source won each branch, in `configuredBranches` order. */
  branchSources: GitBranchRepositorySource[];
}

interface BranchLoadState {
  status: 'loading' | 'ready' | 'error';
  branches: string[];
}

interface ExistingGitRepository {
  repositoryUrl: string;
  branch: string;
}

function toGitRefId(value: unknown): string | null {
  if (typeof value === 'string' && GIT_REF_UUID_PATTERN.test(value.trim())) return value.trim();
  return null;
}

function repositoryUrlKey(repositoryUrl: string): string {
  return normalizeGitRepositoryUrl(repositoryUrl);
}

function parseBranches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((branch): branch is string => (
    typeof branch === 'string' && branch.trim().length > 0
  ));
}

function mergeConfiguredBranch(
  group: GitBranchRepositoryGroup,
  branch: string,
  owner: string,
  source: GitBranchRepositorySource,
): void {
  const configuredIndex = group.configuredBranches.indexOf(branch);
  if (configuredIndex < 0) {
    group.configuredBranches.push(branch);
    group.ownerIds.push(owner);
    group.branchSources.push(source);
    return;
  }
  if (source === 'team' || group.branchSources[configuredIndex] !== 'team') {
    group.ownerIds[configuredIndex] = owner;
    group.branchSources[configuredIndex] = source;
  }
}

/** Merge shared and configured groups that point to the same repository. */
function mergeRepositoryGroups(
  groups: GitBranchRepositoryGroup[],
): GitBranchRepositoryGroup[] {
  const merged = new Map<string, GitBranchRepositoryGroup>();
  for (const group of groups) {
    const target = merged.get(group.key) ?? {
      repositoryUrl: group.repositoryUrl,
      key: group.key,
      ownerIds: [],
      configuredBranches: [],
      branchSources: [],
    };
    group.configuredBranches.forEach((branch, index) => {
      mergeConfiguredBranch(
        target,
        branch,
        group.ownerIds[index] ?? '',
        group.branchSources[index] ?? 'shared',
      );
    });
    merged.set(group.key, target);
  }
  return Array.from(merged.values());
}

async function fetchSharedOptions(signal: AbortSignal): Promise<GitBranchRepositoryGroup[]> {
  const res = await fetch('/api/git/repository-options', { signal });
  const body = await res.json().catch(() => null) as SharedGitRepositoriesPayload | null;
  if (!res.ok || body?.ok !== true) throw new Error('shared git repositories failed');

  const groups = new Map<string, GitBranchRepositoryGroup>();
  const options = Array.isArray(body.options) ? body.options : [];
  for (const option of options) {
    const payload = (option ?? {}) as {
      repositoryUrl?: unknown;
      branch?: unknown;
      id?: unknown;
    };
    const repositoryUrl = typeof payload.repositoryUrl === 'string'
      ? payload.repositoryUrl.trim()
      : '';
    const branch = typeof payload.branch === 'string' ? payload.branch.trim() : '';
    if (!repositoryUrl || !branch) continue;
    const key = repositoryUrlKey(repositoryUrl);
    const group = groups.get(key) ?? {
      repositoryUrl,
      key,
      ownerIds: [],
      configuredBranches: [],
      branchSources: [],
    };
    mergeConfiguredBranch(
      group,
      branch,
      typeof payload.id === 'string' ? payload.id : '',
      'shared',
    );
    groups.set(key, group);
  }
  return Array.from(groups.values());
}

async function fetchGitRefGroups(
  teamId: string,
  signal: AbortSignal,
): Promise<GitBranchRepositoryGroup[]> {
  const res = await fetch(
    `/api/hdw/api/team/${encodeURIComponent(teamId)}/git-refs`,
    { signal },
  );
  const body = await res.json().catch(() => null) as HdwApiPayload<GitRefsListPayload> | null;
  if (!res.ok || body?.code !== 0) throw new Error('git refs list failed');
  const rows = Array.isArray(body?.data?.git_refs) ? body!.data!.git_refs : [];
  const groups = new Map<string, GitBranchRepositoryGroup>();

  for (const row of rows) {
    const payload = (row ?? {}) as GitRefPayload;
    const repositoryUrl = typeof payload.git_url === 'string' ? payload.git_url.trim() : '';
    const branch = typeof payload.git_branch_name === 'string'
      ? payload.git_branch_name.trim()
      : '';
    if (!repositoryUrl || !branch) continue;
    const key = repositoryUrlKey(repositoryUrl);
    const group = groups.get(key) ?? {
      repositoryUrl,
      key,
      ownerIds: [],
      configuredBranches: [],
      branchSources: [],
    };
    mergeConfiguredBranch(group, branch, toGitRefId(payload.id) ?? '', 'team');
    groups.set(key, group);
  }

  return Array.from(groups.values());
}

/** "https://host/owner/repo(.git)" -> "owner / repo"; URL otherwise. */
function repositoryName(repositoryUrl: string): string {
  const input = repositoryUrl.trim();
  if (!input) return '';
  let normalized = input;
  const scpLikeMatch = /^(?:([^/@\s]+)@)?([^/:@\s]+):([^/\\].*)$/.exec(input);
  const scpHost = scpLikeMatch?.[2];
  const scpPath = scpLikeMatch?.[3];
  if (input.startsWith('ssh://')) {
    normalized = input.replace(/^ssh:\/\//i, 'https://');
  } else if (scpHost && scpPath?.includes('/')) {
    normalized = `https://${scpHost}/${scpPath}`;
  }
  try {
    const url = new URL(normalized);
    const pathParts = url.pathname.split('/').filter(Boolean);
    if (pathParts.length >= 2) {
      return `${pathParts.at(-2)} / ${pathParts.at(-1)!.replace(/\.git$/i, '')}`;
    }
  } catch {
    // Unparseable URL — fall through to the raw value below.
  }
  return input;
}

/**
 * Repository branch picker shared by the Home composer and the in-project
 * composer. Shared-space options are always available; a team project merges
 * its configured refs into the same normalized repository groups. Persistence
 * of the selected branch remains with the host.
 */
export function GitBranchPicker({
  value,
  teamId,
  isTeamProject = false,
  workspaceContext = null,
  onChange,
  readOnly = false,
  onCopyFeedback,
  placement = 'down',
  className,
}: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [repos, setRepos] = useState<GitBranchRepositoryGroup[] | null>(null);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState(false);
  const [branchStates, setBranchStates] = useState<Record<string, BranchLoadState>>({});
  const [copied, setCopied] = useState(false);
  const [repositoryRequest, setRepositoryRequest] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const branchStatesRef = useRef<Record<string, BranchLoadState>>({});

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (wrapRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !createOpen) setOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [createOpen, open]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    branchStatesRef.current = branchStates;
  }, [branchStates]);

  // Resolve configured refs and shared options in parallel. The trigger stays
  // visible while loading or when no options exist so users can create one.
  useEffect(() => {
    const controller = new AbortController();
    setReposError(false);
    setReposLoading(true);
    setBranchStates({});

    async function loadRepositories() {
      try {
        const requests: Array<Promise<GitBranchRepositoryGroup[]>> = [
          fetchSharedOptions(controller.signal),
        ];
        if (isTeamProject && teamId) {
          requests.push(fetchGitRefGroups(teamId, controller.signal));
        }
        const results = await Promise.all(requests);
        if (controller.signal.aborted) return;
        setRepos(mergeRepositoryGroups(results.flat()));
        setReposError(false);
      } catch {
        if (controller.signal.aborted) return;
        setRepos([]);
        setReposError(true);
      } finally {
        if (!controller.signal.aborted) setReposLoading(false);
      }
    }

    void loadRepositories();
    return () => controller.abort();
  }, [isTeamProject, repositoryRequest, teamId]);

  useEffect(() => {
    if (!open || reposError) return;
    if (!repos) return;
    const groups = repos.filter((repo) => !branchStatesRef.current[repo.key]);
    if (groups.length === 0) return;
    const controller = new AbortController();
    setBranchStates((current) => {
      const next = { ...current };
      for (const repo of groups) next[repo.key] = { status: 'loading', branches: [] };
      return next;
    });

    async function loadBranches(url: string): Promise<string[] | null> {
      try {
        const res = await fetch(
          `/api/git/remote-branches?url=${encodeURIComponent(url)}`,
          { signal: controller.signal },
        );
        const body = await res.json().catch(() => null) as Partial<GitRemoteBranchesResponse> | null;
        if (!res.ok || !body?.ok) throw new Error('remote branches failed');
        return parseBranches(body.branches);
      } catch {
        return null;
      }
    }

    void Promise.all(groups.map(async (repo) => {
      const branches = await loadBranches(repo.repositoryUrl);
      if (controller.signal.aborted) return;
      setBranchStates((current) => ({
        ...current,
        [repo.key]: branches === null ? { status: 'error', branches: [] } : { status: 'ready', branches },
      }));
    }));
    return () => controller.abort();
  }, [open, repos, reposError]);

  const existingRepositories = useMemo<ExistingGitRepository[]>(() => {
    if (!repos) return [];
    return repos.flatMap((repo) => repo.configuredBranches.map((branch) => ({
      repositoryUrl: repo.repositoryUrl,
      branch,
    })));
  }, [repos]);

  function selectBranch(repo: GitBranchRepositoryGroup, branch: string) {
    const configuredIndex = repo.configuredBranches.indexOf(branch);
    const source = configuredIndex >= 0 ? repo.branchSources[configuredIndex] : 'shared';
    const owner = configuredIndex >= 0 ? repo.ownerIds[configuredIndex] : '';
    const gitRefId = source === 'team' && owner ? owner : undefined;
    onChange({
      repositoryUrl: repo.repositoryUrl,
      branch,
      ...(gitRefId ? { gitRefId } : {}),
    });
    setOpen(false);
  }

  async function copySelectedBranch() {
    if (!value) return;
    const branchName = value.branch;
    const copiedSuccessfully = await copyToClipboard(branchName);
    if (copiedSuccessfully) setCopied(true);
    onCopyFeedback?.(copiedSuccessfully);
  }

  const triggerLabel = value?.branch ?? t('homeGitBranch.trigger');
  const selectedRepositoryKey = value ? repositoryUrlKey(value.repositoryUrl) : null;

  return (
    <div
      ref={wrapRef}
      className={`git-branch-picker ${styles.wrap}${className ? ` ${className}` : ''}`}
      data-testid="git-branch-picker"
    >
      <button
        type="button"
        className={`git-branch-picker-trigger ${styles.trigger}`}
        data-testid="git-branch-trigger"
        aria-expanded={readOnly ? undefined : open}
        aria-label={readOnly ? t('homeGitBranch.copy') : t('homeGitBranch.trigger')}
        title={readOnly
          ? (copied ? t('homeGitBranch.copied') : t('homeGitBranch.copy'))
          : (value?.repositoryUrl ?? t('homeGitBranch.trigger'))}
        onClick={() => {
          if (readOnly) void copySelectedBranch();
          else setOpen((v) => !v);
        }}
      >
        <Icon name="fork" size={14} className={styles.triggerIcon} />
        <span className={`git-branch-picker-label ${styles.triggerLabel}`}>
          {triggerLabel}
        </span>
        <Icon
          name={readOnly ? (copied ? 'check' : 'copy') : 'chevron-down'}
          size={14}
          className={styles.triggerChevron}
        />
      </button>

      {open && !createOpen ? (
        <div
          className={`${styles.panel}${placement === 'up' ? ` ${styles.panelUp}` : ''}`}
          role="menu"
          aria-label={t('homeGitBranch.trigger')}
          data-testid="git-branch-panel"
          data-placement={placement}
        >
          <div className={styles.repoList}>
            {reposLoading && repos === null ? (
              <div className={styles.empty}>{t('homeGitBranch.reposLoading')}</div>
            ) : reposError ? (
              <div className={styles.empty}>{t('homeGitBranch.reposLoadFailed')}</div>
            ) : repos?.length === 0 ? (
              <div className={styles.empty}>{t('homeGitBranch.reposEmpty')}</div>
            ) : (
              repos?.map((repo) => {
                const state = branchStates[repo.key];
                const options = Array.from(new Set([
                  ...repo.configuredBranches,
                  ...(state?.branches ?? []),
                ]));
                const branchPending = !state || state.status === 'loading';
                return (
                  <div
                    key={repo.key}
                    className={styles.repoGroup}
                    data-testid="git-branch-repo-group"
                  >
                    <div className={styles.repoHeader} title={repo.repositoryUrl}>
                      {repositoryName(repo.repositoryUrl)}
                    </div>
                    {options.length === 0 ? (
                      <div className={styles.empty}>
                        {branchPending
                          ? t('homeGitBranch.branchesLoading')
                          : state?.status === 'error'
                            ? t('homeGitBranch.branchesLoadFailed')
                            : t('homeGitBranch.branchesEmpty')}
                      </div>
                    ) : (
                      options.map((branch) => {
                        const isSelected = selectedRepositoryKey === repo.key
                          && value?.branch === branch;
                        return (
                          <button
                            key={branch}
                            type="button"
                            role="menuitem"
                            className={`${styles.item}${isSelected ? ` ${styles.itemActive}` : ''}`}
                            aria-current={isSelected ? 'true' : undefined}
                            data-testid="git-branch-item"
                            title={branch}
                            onClick={() => selectBranch(repo, branch)}
                          >
                            <Icon name="fork" size={14} className={styles.itemIcon} />
                            <span className={styles.itemLabel}>{branch}</span>
                            {isSelected ? (
                              <Icon name="check" size={13} className={styles.itemActiveIcon} />
                            ) : null}
                          </button>
                        );
                      })
                    )}
                  </div>
                );
              })
            )}
          </div>
          <div className={styles.divider} aria-hidden />
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            data-testid="git-branch-new-repository"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" size={14} className={styles.itemIcon} />
            <span className={styles.itemLabel}>{t('homeGitBranch.newRepository')}</span>
          </button>
          {value ? (
            <button
              type="button"
              role="menuitem"
              className={styles.item}
              data-testid="git-branch-clear"
              onClick={() => {
                onChange(null);
                setOpen(false);
              }}
            >
              <Icon name="close" size={14} className={styles.itemIcon} />
              <span className={styles.itemLabel}>{t('homeGitBranch.clear')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {createOpen ? (
        <CreateGitRepositoryDialog
          teamId={teamId}
          isTeamProject={isTeamProject}
          workspaceContext={workspaceContext}
          existingRepositories={existingRepositories}
          onClose={() => setCreateOpen(false)}
          onCreated={() => setRepositoryRequest((token) => token + 1)}
        />
      ) : null}
    </div>
  );
}
