import { useEffect, useRef, useState } from 'react';
import type {
  GitRemoteBranchesResponse,
  ProjectDefaultGitBranch,
} from '@open-design/contracts';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { useT } from '../i18n';
import { Icon } from './Icon';
import styles from './GitBranchPicker.module.css';

interface Props {
  /** Currently selected default branch, or null to show the default label. */
  value: ProjectDefaultGitBranch | null;
  /** HDW team id whose configured git refs the panel lists. */
  teamId: string;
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

const GIT_REF_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface GitBranchRepositoryGroup {
  /** First configured URL for the normalized repository key. */
  repositoryUrl: string;
  /** Normalized repository URL used to merge `.git`/case/slash variants. */
  key: string;
  /** HDW git-ref row ids, when configured rows include one. */
  refIds: string[];
  /** Branches configured through the project config dialog. */
  configuredBranches: string[];
}

function repositoryUrlKey(repositoryUrl: string): string {
  return repositoryUrl.trim().replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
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
    if (!repositoryUrl) continue;
    const key = repositoryUrlKey(repositoryUrl);
    if (!key) continue;
    const branch = typeof payload.git_branch_name === 'string'
      ? payload.git_branch_name.trim()
      : '';
    const group = groups.get(key) ?? {
      repositoryUrl,
      key,
      refIds: [],
      configuredBranches: [],
    };
    const refId = toGitRefId(payload.id);
    if (refId) group.refIds.push(refId);
    if (branch && !group.configuredBranches.includes(branch)) {
      group.configuredBranches.push(branch);
    }
    groups.set(key, group);
  }

  return Array.from(groups.values());
}

interface BranchLoadState {
  status: 'loading' | 'ready' | 'error';
  branches: string[];
}

function toGitRefId(value: unknown): string | null {
  if (typeof value === 'string' && GIT_REF_UUID_PATTERN.test(value.trim())) return value.trim();
  return null;
}

/** "https://host/owner/repo(.git)" → "owner / repo"; URL otherwise. */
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

function parseBranches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((branch): branch is string => (
    typeof branch === 'string' && branch.trim().length > 0
  ));
}

/**
 * Default git branch picker shared by the Home composer and the in-project
 * composer. Lists the team's configured git refs grouped by repository URL,
 * merges in live remote branches per URL, and reports the pick through
 * `onChange` — persistence (project metadata on the task side, create
 * metadata on the Home side) stays with the host.
 */
export function GitBranchPicker({
  value,
  teamId,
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
  const wrapRef = useRef<HTMLDivElement | null>(null);

  function resetRefs() {
    setRepos(null);
    setReposLoading(false);
    setReposError(false);
    setBranchStates({});
  }

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (wrapRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  // Linked refs gate the trigger, so resolve them as soon as the host mounts.
  useEffect(() => {
    if (!teamId) {
      resetRefs();
      return;
    }
    const controller = new AbortController();
    setReposError(false);
    setReposLoading(true);
    setBranchStates({});

    void fetchGitRefGroups(teamId, controller.signal)
      .then((groups) => {
        if (controller.signal.aborted) return;
        setRepos(groups);
        setReposError(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setRepos([]);
        setReposError(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setReposLoading(false);
      });

    return () => controller.abort();
  }, [teamId]);

  // Opening refreshes configured refs without hiding a known non-empty picker.
  // A failed refresh hides the trigger so stale repositories are not offered.
  useEffect(() => {
    if (!open || !teamId) return;
    const controller = new AbortController();
    setReposError(false);

    void fetchGitRefGroups(teamId, controller.signal)
      .then((groups) => {
        if (controller.signal.aborted) return;
        setRepos(groups);
        setBranchStates({});
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setReposError(true);
      });

    return () => controller.abort();
  }, [open, teamId]);

  useEffect(() => {
    if (!open || reposError) return;
    if (!repos) return;
    const groups = repos.filter((repo) => !branchStates[repo.key]);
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
  }, [open, repos, reposError, branchStates]);

  function selectBranch(repo: GitBranchRepositoryGroup, branch: string) {
    const configuredIndex = repo.configuredBranches.indexOf(branch);
    const gitRefId = (configuredIndex >= 0 ? repo.refIds[configuredIndex] : repo.refIds[0]) ?? undefined;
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

  // The trigger only exists once the project is known to have linked refs.
  if (!teamId || repos === null || reposLoading || reposError || repos.length === 0) {
    return null;
  }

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

      {open ? (
        <div
          className={`${styles.panel}${placement === 'up' ? ` ${styles.panelUp}` : ''}`}
          role="menu"
          aria-label={t('homeGitBranch.trigger')}
          data-testid="git-branch-panel"
          data-placement={placement}
        >
          <div className={styles.repoList}>
            {repos.map((repo) => {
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
            })}
          </div>
          {value ? (
            <>
              <div className={styles.divider} aria-hidden />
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
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
