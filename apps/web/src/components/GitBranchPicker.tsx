import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type {
  ProjectDefaultGitBranch,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import { normalizeGitRepositoryUrl } from '@open-design/contracts';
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
  /** Selected project display name for the project-scope info row. */
  workspaceName?: string | null;
  /** Current workspace context used when creating a shared repository. */
  workspaceContext?: WorkspaceCollabContext | null;
  /** Select a branch, or pass null to clear the default branch. */
  onChange: (value: ProjectDefaultGitBranch | null) => void;
  /** Lock the selected branch after the task conversation has started. */
  readOnly?: boolean;
  /** Show Git actions when a repository branch has been selected. */
  showGitActions?: boolean;
  /** Whether the selected project workspace already owns a `.git` workspace. */
  gitWorkspaceReady?: boolean;
  /** Whether Git actions should not start another prompt yet. */
  actionsBusy?: boolean;
  /** Fetch the immutable selected upstream ref without touching outputs. */
  onPull?: () => void;
  /** Submit a task initialization prompt for the selected repository branch. */
  onPullBranch?: () => void;
  /** Open the commit-only dialog. */
  onOpenCommit?: () => void;
  /** Push the already-committed task branch without creating an MR. */
  onPush?: () => void;
  /** Open the merge-request dialog. */
  onOpenMergeRequest?: () => void;
  /** Submit a prompt to run a local dev service from the runner directory. */
  onStartLocalService?: () => void;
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

function GitActionHint({
  hint,
  testId,
}: {
  hint: string;
  testId: string;
}) {
  return (
    <span
      className={`${styles.itemHelp} od-tooltip`}
      data-tooltip={hint}
      data-tooltip-placement="left"
      data-testid={testId}
      aria-hidden
    >
      <Icon name="alert-triangle" size={12} />
    </span>
  );
}

function toGitRefId(value: unknown): string | null {
  if (typeof value === 'string' && GIT_REF_UUID_PATTERN.test(value.trim())) return value.trim();
  return null;
}

function repositoryUrlKey(repositoryUrl: string): string {
  return normalizeGitRepositoryUrl(repositoryUrl);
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

/** Keep the task's bound branch selectable without persisting a user option. */
function withSelectedBranchOption(
  value: ProjectDefaultGitBranch | null,
  groups: GitBranchRepositoryGroup[] | null,
): GitBranchRepositoryGroup[] | null {
  if (!value) return groups;
  const repositoryUrl = value.repositoryUrl.trim();
  const branch = value.branch.trim();
  if (!repositoryUrl || !branch) return groups;
  return mergeRepositoryGroups([{
    repositoryUrl,
    key: repositoryUrlKey(repositoryUrl),
    ownerIds: [value.gitRefId ?? ''],
    configuredBranches: [branch],
    branchSources: [value.gitRefId ? 'team' : 'shared'],
  }, ...(groups ?? [])]);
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

/** "https://iris.example.com/..." -> "iris"; SSH URLs are normalized first. */
function repositoryHost(repositoryUrl: string): string | null {
  const input = repositoryUrl.trim();
  if (!input) return null;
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
    return new URL(normalized).hostname || null;
  } catch {
    return null;
  }
}

function pastelHostTag(host: string): CSSProperties {
  let hash = 0;
  for (let index = 0; index < host.length; index += 1) {
    hash = (hash * 31 + host.charCodeAt(index)) % 360;
  }
  const hue = hash;
  return {
    backgroundColor: `hsl(${hue} 72% 93%)`,
    borderColor: `hsl(${hue} 42% 82%)`,
    color: `hsl(${hue} 38% 31%)`,
  };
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
  workspaceName,
  workspaceContext = null,
  onChange,
  readOnly = false,
  showGitActions = false,
  gitWorkspaceReady = true,
  actionsBusy = false,
  onPull,
  onPullBranch,
  onOpenCommit,
  onPush,
  onOpenMergeRequest,
  onStartLocalService,
  placement = 'down',
  className,
}: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [repos, setRepos] = useState<GitBranchRepositoryGroup[] | null>(null);
  const [reposLoading, setReposLoading] = useState(false);
  const [repositoryRequest, setRepositoryRequest] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open && !actionsOpen) return;
    function onPointer(event: MouseEvent) {
      if (wrapRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      setActionsOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !createOpen) {
        setOpen(false);
        setActionsOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [actionsOpen, createOpen, open]);

  // Resolve configured refs and shared options in parallel. The trigger stays
  // visible while loading or when no options exist so users can create one.
  useEffect(() => {
    const controller = new AbortController();
    setReposLoading(true);

    async function loadRepositories() {
      try {
        const requests: Array<Promise<GitBranchRepositoryGroup[]>> = [
          fetchSharedOptions(controller.signal),
        ];
        if (isTeamProject && teamId) {
          requests.push(fetchGitRefGroups(teamId, controller.signal));
        }
        const settledResults = await Promise.allSettled(requests);
        const results = settledResults.flatMap((result) => (
          result.status === 'fulfilled' ? result.value : []
        ));
        if (controller.signal.aborted) return;
        // A missing source is still "no options" in the selection panel;
        // configuration surfaces report load errors separately.
        setRepos(mergeRepositoryGroups(results));
      } catch {
        if (controller.signal.aborted) return;
        setRepos([]);
      } finally {
        if (!controller.signal.aborted) setReposLoading(false);
      }
    }

    void loadRepositories();
    return () => controller.abort();
  }, [isTeamProject, repositoryRequest, teamId]);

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

  const triggerLabel = value?.branch ?? t('homeGitBranch.trigger');
  const selectedRepositoryKey = value ? repositoryUrlKey(value.repositoryUrl) : null;
  const reposWithOptions = withSelectedBranchOption(value, repos);
  const panelOpen = open && !createOpen && !readOnly;
  const actionsPanelOpen = actionsOpen && showGitActions && Boolean(value);
  const triggerControlsActions = readOnly && gitWorkspaceReady
    && showGitActions && Boolean(value);
  const gitActionsBusy = actionsBusy;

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
        data-composer-directory-trigger
        aria-expanded={triggerControlsActions ? actionsPanelOpen : panelOpen}
        aria-label={t('homeGitBranch.trigger')}
        title={value?.repositoryUrl ?? t('homeGitBranch.trigger')}
        onClick={() => {
          if (triggerControlsActions) {
            setOpen(false);
            setActionsOpen(current => !current);
            return;
          }
          if (readOnly) return;
          setOpen((v) => !v);
        }}
      >
        <Icon name="fork" size={14} className={styles.triggerIcon} />
        <span className={`git-branch-picker-label ${styles.triggerLabel}`}>
          {triggerLabel}
        </span>
        {actionsBusy ? (
          <Icon
            className={styles.triggerLoading}
            name="spinner"
            size={14}
            data-testid="git-branch-actions-loading"
            aria-hidden
          />
        ) : null}
        <Icon
          name="chevron-down"
          size={14}
          className={styles.triggerChevron}
        />
      </button>

      {showGitActions && value && !triggerControlsActions ? (
        <button
          type="button"
          className={styles.more}
          data-testid="git-branch-more"
          aria-expanded={actionsPanelOpen}
          aria-haspopup="menu"
          aria-label={t('homeGitBranch.more')}
          title={t('homeGitBranch.more')}
          disabled={actionsBusy}
          onClick={() => {
            setOpen(false);
            setActionsOpen(current => !current);
          }}
        >
          <Icon name="more-horizontal" size={14} />
        </button>
      ) : null}

      {actionsPanelOpen ? (
        <div
          className={`${styles.actionsPanel}${placement === 'up' ? ` ${styles.actionsPanelUp}` : ''}`}
          role="menu"
          aria-label={t('homeGitBranch.more')}
          data-testid="git-branch-actions-panel"
          data-placement={placement}
        >
          <div className={styles.actionGroup}>
            {!gitWorkspaceReady ? (
              <button
                type="button"
                role="menuitem"
                className={styles.item}
                data-testid="git-branch-pull-branch"
                disabled={gitActionsBusy}
                onClick={() => {
                  setActionsOpen(false);
                  onPullBranch?.();
                }}
              >
                <Icon name="fork" size={14} className={styles.itemIcon} />
                <span className={styles.itemLabel}>{t('homeGitBranch.pullBranch')}</span>
                <GitActionHint
                  hint={t('homeGitBranch.pullBranchHint')}
                  testId="git-branch-pull-branch-hint"
                />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.item}
                  data-testid="git-branch-commit"
                  disabled={gitActionsBusy}
                  onClick={() => {
                    setActionsOpen(false);
                    onOpenCommit?.();
                  }}
                >
                  <Icon name="check" size={14} className={styles.itemIcon} />
                  <span className={styles.itemLabel}>{t('homeGitBranch.commit')}</span>
                  <GitActionHint
                    hint={t('homeGitBranch.commitHint')}
                    testId="git-branch-commit-hint"
                  />
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.item}
                  data-testid="git-branch-pull"
                  disabled={gitActionsBusy}
                  onClick={() => {
                    setActionsOpen(false);
                    onPull?.();
                  }}
                >
                  <Icon name="refresh" size={14} className={styles.itemIcon} />
                  <span className={styles.itemLabel}>{t('homeGitBranch.pull')}</span>
                  <GitActionHint
                    hint={t('homeGitBranch.pullHint')}
                    testId="git-branch-pull-hint"
                  />
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.item}
                  data-testid="git-branch-push"
                  disabled={gitActionsBusy}
                  onClick={() => {
                    setActionsOpen(false);
                    onPush?.();
                  }}
                >
                  <Icon name="upload" size={14} className={styles.itemIcon} />
                  <span className={styles.itemLabel}>{t('homeGitBranch.push')}</span>
                  <GitActionHint
                    hint={t('homeGitBranch.pushHint')}
                    testId="git-branch-push-hint"
                  />
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.item}
                  data-testid="git-branch-merge-request"
                  disabled={gitActionsBusy}
                  onClick={() => {
                    setActionsOpen(false);
                    onOpenMergeRequest?.();
                  }}
                >
                  <Icon name="upload" size={14} className={styles.itemIcon} />
                  <span className={styles.itemLabel}>{t('homeGitBranch.mergeRequest')}</span>
                  <GitActionHint
                    hint={t('homeGitBranch.mergeRequestHint')}
                    testId="git-branch-merge-request-hint"
                  />
                </button>
                <span className={styles.divider} aria-hidden />
                <button
                  type="button"
                  role="menuitem"
                  className={styles.item}
                  data-testid="git-branch-start-service"
                  disabled={gitActionsBusy}
                  onClick={() => {
                    setActionsOpen(false);
                    onStartLocalService?.();
                  }}
                >
                  <Icon name="play" size={14} className={styles.itemIcon} />
                  <span className={styles.itemLabel}>{t('homeGitBranch.startService')}</span>
                  <GitActionHint
                    hint={t('homeGitBranch.startServiceHint')}
                    testId="git-branch-start-service-hint"
                  />
                </button>
              </>
            )}
          </div>
        </div>
      ) : null}

      {panelOpen ? (
        <div
          className={`${styles.panel}${placement === 'up' ? ` ${styles.panelUp}` : ''}`}
          role="menu"
          aria-label={t('homeGitBranch.trigger')}
          data-testid="git-branch-panel"
          data-placement={placement}
        >
          {!readOnly ? (
            <div className={styles.repoList}>
              {reposLoading && repos === null ? (
                <div className={styles.empty}>{t('homeGitBranch.reposLoading')}</div>
              ) : reposWithOptions?.length === 0 ? (
                <div className={styles.empty}>{t('homeGitBranch.reposEmpty')}</div>
              ) : (
                reposWithOptions?.map((repo) => {
                  const options = repo.configuredBranches;
                  const host = repositoryHost(repo.repositoryUrl);
                  return (
                    <div
                      key={repo.key}
                      className={styles.repoGroup}
                      data-testid="git-branch-repo-group"
                    >
                      <div className={styles.repoHeader} title={repo.repositoryUrl}>
                        <span className={styles.repoName}>
                          {repositoryName(repo.repositoryUrl)}
                        </span>
                        {host ? (
                          <span
                            className={styles.repoHost}
                            style={pastelHostTag(host)}
                          >
                            {host}
                          </span>
                        ) : null}
                      </div>
                      {options.length === 0 ? (
                        <div className={styles.empty}>
                          {t('homeGitBranch.branchesEmpty')}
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
                                <Icon name="check" size={14} className={styles.itemActiveIcon} />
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
          ) : null}

          {!readOnly ? (
            <>
              <div className={styles.divider} aria-hidden />
              <button
                type="button"
                role="menuitem"
                className={styles.item}
                data-testid="git-branch-configure"
                onClick={() => setCreateOpen(true)}
              >
                <Icon name="plus" size={14} className={styles.itemIcon} />
                <span className={styles.itemLabel}>{t('homeGitBranch.configure')}</span>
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
            </>
          ) : null}
        </div>
      ) : null}

      {createOpen ? (
        <CreateGitRepositoryDialog
          teamId={teamId}
          isTeamProject={isTeamProject}
          workspaceName={workspaceName}
          workspaceContext={workspaceContext}
          onClose={() => setCreateOpen(false)}
          onChanged={() => setRepositoryRequest((token) => token + 1)}
        />
      ) : null}
    </div>
  );
}
