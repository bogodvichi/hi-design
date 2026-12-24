import { useEffect, useRef, useState } from 'react';
import type {
  ProjectDefaultGitBranch,
  WorkspaceCollabContext,
} from '@open-design/contracts';
import { normalizeGitRepositoryUrl } from '@open-design/contracts';
import { projectGitRepositoryKey, projectGitTeamId } from '../lib/git-repository';
import { useT } from '../i18n';
import { ComposerPickerTrigger } from './ComposerPickerTrigger';
import { useComposerPickerPanel } from './useComposerPickerPanel';
import { CreateGitRepositoryDialog, GIT_REPOSITORY_OPTIONS_CHANGED } from './CreateGitRepositoryDialog';
import { Icon } from './Icon';
import styles from './GitBranchPicker.module.css';
import picker from './WorkingDirPicker.module.css';

interface Props {
  offline?: boolean;
  example?: import('./CreateGitRepositoryDialog').ExampleRepository;
  /** Currently selected default branch, or null to show the default label. */
  value: ProjectDefaultGitBranch | null;
  /** Selected project workspace id, when the picker is bound to a project. */
  teamId: string | null;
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
  /** Whether Git actions should not start another prompt yet. */
  actionsBusy?: boolean;
  /** Refresh the linked branch reference without touching task outputs. */
  onPull?: () => void;
  /** Open the commit-only dialog. */
  onOpenCommit?: () => void;
  /** Push the committed HEAD to the linked branch. */
  onPush?: () => void;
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

interface GitBranchRepositoryGroup {
  repositoryUrl: string;
  key: string;
  branches: Map<string, ProjectDefaultGitBranch>;
}

function ActionBranchName({ branch }: { branch: string }) {
  // Only the prefix can shrink, keeping the branch ending visible on overflow.
  const chars = Array.from(branch);
  return (
    <strong className={styles.actionsBranch}>
      <span>{chars.slice(0, -5).join('')}</span>
      <span>{chars.slice(-5).join('')}</span>
    </strong>
  );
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
      <Icon name="alert-triangle" size={16} />
    </span>
  );
}

function toGitRefId(value: unknown): string | null {
  if (typeof value === 'string' && GIT_REF_UUID_PATTERN.test(value.trim())) return value.trim();
  return null;
}

function addBranch(
  groups: Map<string, GitBranchRepositoryGroup>,
  key: string,
  option: ProjectDefaultGitBranch,
) {
  const group = groups.get(key) ?? { key, repositoryUrl: option.repositoryUrl, branches: new Map() };
  if (!group.branches.has(option.branch)) group.branches.set(option.branch, option);
  groups.set(key, group);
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
    addBranch(groups, normalizeGitRepositoryUrl(repositoryUrl), { repositoryUrl, branch });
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
    const gitRefId = toGitRefId(payload.id);
    addBranch(groups, projectGitRepositoryKey(repositoryUrl), {
      repositoryUrl, branch, ...(gitRefId ? { gitRefId } : {}),
    });
  }

  return Array.from(groups.values());
}

function repositoryDisplay(input: string) {
  // Convert Git's scp-like syntax before parsing the full namespace.
  const address = input.trim();
  const normalized = address.includes('://')
    ? address
    : address.replace(/^(?:[^/@\s]+@)?([^/:@\s]+):/, 'ssh://$1/');
  try {
    const url = new URL(normalized);
    const parts = url.pathname.split('/').filter(Boolean);
    const name = parts.pop()?.replace(/\.git$/i, '') || url.hostname;
    const prefix = url.hostname.replace(/^www\./, '').split('.')[0] ?? '';
    const service = prefix === 'github' ? 'GitHub' : prefix === 'gitlab' ? 'GitLab'
      : prefix.charAt(0).toUpperCase() + prefix.slice(1);
    return { name, namespace: parts.join('/'), service };
  } catch {
    return { name: address, namespace: '', service: '' };
  }
}

export function GitBranchPicker({
  example,
  offline = !!example,
  value,
  teamId,
  isTeamProject = false,
  workspaceName,
  workspaceContext = null,
  onChange,
  readOnly = false,
  showGitActions = false,
  actionsBusy = false,
  onPull,
  onOpenCommit,
  onPush,
  placement = 'down',
  className,
}: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [actionsOpen, setActionsOpen] = useState(false);
  const [repos, setRepos] = useState<GitBranchRepositoryGroup[] | null>(null);
  const [reposScopeKey, setReposScopeKey] = useState<string | null>(null);
  const [repositoryRequest, setRepositoryRequest] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const repoNameRef = useRef<HTMLSpanElement>(null);
  const branchNameRef = useRef<HTMLElement>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const gitTeamId = projectGitTeamId(isTeamProject ? teamId : null, workspaceContext);
  const repositoryScopeKey = gitTeamId ? 'team:' + gitTeamId : 'shared';

  useEffect(() => {
    function reloadRepositories() {
      setRepositoryRequest((token) => token + 1);
    }
    window.addEventListener(GIT_REPOSITORY_OPTIONS_CHANGED, reloadRepositories);
    return () => window.removeEventListener(GIT_REPOSITORY_OPTIONS_CHANGED, reloadRepositories);
  }, []);

  useEffect(() => {
    if (!open && !actionsOpen) return;
    function onPointer(event: MouseEvent) {
      if (wrapRef.current?.contains(event.target as Node)) return;
      setOpen(false);
      setActionsOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !createOpen && !event.isComposing) {
        triggerRef.current?.focus();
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

  useEffect(() => {
    if (offline) return;
    const controller = new AbortController();

    async function loadRepositories() {
      try {
        const groups = gitTeamId
          ? await fetchGitRefGroups(gitTeamId, controller.signal)
          : await fetchSharedOptions(controller.signal);
        if (controller.signal.aborted) return;
        setRepos(groups);
        setReposScopeKey(repositoryScopeKey);
      } catch {
        if (controller.signal.aborted) return;
        setRepos([]);
        setReposScopeKey(repositoryScopeKey);
      }
    }

    void loadRepositories();
    return () => controller.abort();
  }, [offline, gitTeamId, repositoryRequest, repositoryScopeKey]);

  function selectBranch(repo: GitBranchRepositoryGroup, branch: string) {
    const option = repo.branches.get(branch);
    if (!option) return;
    onChange(option);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function clearSelectedBranch() {
    triggerRef.current?.focus();
    onChange(null);
    setOpen(false);
  }

  const canClear = value !== null && !readOnly;
  const selectedName = value && repositoryDisplay(value.repositoryUrl).name;
  // Measure on entry so the tooltip reflects the current composer width.
  function updateTriggerTooltip() {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const truncated = [repoNameRef.current, branchNameRef.current].some(
      label => label && label.scrollWidth > label.clientWidth,
    );
    if (value && truncated) {
      trigger.dataset.tooltip = [selectedName, value.branch].join(' / ');
    } else if (canClear) {
      trigger.dataset.tooltip = t('homeGitBranch.change');
    } else {
      delete trigger.dataset.tooltip;
    }
  }

  const repositoryKey = gitTeamId ? projectGitRepositoryKey : normalizeGitRepositoryUrl;
  const selectedRepositoryKey = value ? repositoryKey(value.repositoryUrl) : null;
  // Never offer a stale bound branch or results from another workspace.
  const visibleRepos = offline ? [] : reposScopeKey === repositoryScopeKey ? repos : null;
  const panelOpen = open && !createOpen && !readOnly;
  const panelRef = useComposerPickerPanel(wrapRef, panelOpen, placement);

  const search = query.trim().toLowerCase();
  const results = panelOpen && visibleRepos ? visibleRepos.flatMap(repo => {
    const display = repositoryDisplay(repo.repositoryUrl);
    const matchesRepo = [display.namespace, display.name].join('/').toLowerCase().includes(search);
    const branches = Array.from(repo.branches.keys());
    const options = matchesRepo ? branches
      : branches.filter(branch => branch.toLowerCase().includes(search));
    return matchesRepo || options.length ? [{ repo, display, options }] : [];
  }) : [];

  useEffect(() => {
    setQuery('');
  }, [panelOpen, repositoryScopeKey]);

  const actionsPanelOpen = actionsOpen && showGitActions && Boolean(value);
  const triggerControlsActions = readOnly
    && showGitActions && Boolean(value);
  const gitActionsBusy = actionsBusy;

  return (
    <div
      ref={wrapRef}
      className={`git-branch-picker ${styles.wrap}${className ? ` ${className}` : ''}`}
      data-testid="git-branch-picker"
    >
      <ComposerPickerTrigger
        triggerRef={triggerRef}
        icon="fork"
        iconClassName={styles.triggerIcon}
        className={`git-branch-picker-trigger ${styles.trigger} od-tooltip`}
        data-testid="git-branch-trigger"
        aria-expanded={triggerControlsActions ? actionsPanelOpen : panelOpen}
        aria-label={value ? [t('homeGitBranch.trigger'), selectedName, value.branch].join(' / ') : t('homeGitBranch.trigger')}
        title={value?.repositoryUrl ?? t('homeGitBranch.trigger')}
        onPointerOver={updateTriggerTooltip}
        onFocus={updateTriggerTooltip}
        clearAction={canClear ? {
          label: t('homeGitBranch.clear'),
          onClear: clearSelectedBranch,
        } : undefined}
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
        <span className={`git-branch-picker-label ${styles.triggerLabel}`}>
          {value ? (
            <>
              <span ref={repoNameRef} className={styles.triggerRepo}>{selectedName}</span>
              <span> / </span>
              <strong ref={branchNameRef} className={styles.triggerBranch}>{value.branch}</strong>
            </>
          ) : t('homeGitBranch.trigger')}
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
      </ComposerPickerTrigger>

      {actionsPanelOpen && value ? (
        <div
          className={`${styles.actionsPanel}${placement === 'up' ? ` ${styles.actionsPanelUp}` : ''}`}
          role="menu"
          aria-label={t('homeGitBranch.trigger')}
          data-testid="git-branch-actions-panel"
          data-placement={placement}
        >
          <div className={styles.actionsHeader} title={`${value.repositoryUrl}\n${value.branch}`}>
            <Icon name="fork" size={13} />
            <span className={styles.actionsRepo}>{selectedName}</span>
            <span> / </span>
            <ActionBranchName branch={value.branch} />
          </div>
          <div className={styles.actionGroup}>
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
              <Icon name="check" size={16} className={styles.itemIcon} />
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
              <Icon name="refresh" size={16} className={styles.itemIcon} />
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
              <Icon name="upload" size={16} className={styles.itemIcon} />
              <span className={styles.itemLabel}>{t('homeGitBranch.push')}</span>
              <GitActionHint
                hint={t('homeGitBranch.pushHint')}
                testId="git-branch-push-hint"
              />
            </button>
          </div>
        </div>
      ) : null}

      {panelOpen ? (
        <div
          ref={panelRef}
          className={`${picker.panel} ${picker.projectPanel} ${styles.panel}${placement === 'up' ? ` ${picker.panelUp}` : ''}`}
          role="dialog"
          aria-label={t('homeGitBranch.trigger')}
          data-testid="git-branch-panel"
          data-placement={placement}
        >
          <div className={picker.searchWrap}>
            <Icon name="search" size={16} className={picker.searchIcon} />
            <input
              type="search"
              className={picker.searchInput}
              aria-label={t('homeGitBranch.search')}
              placeholder={t('homeGitBranch.search')}
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') event.preventDefault();
              }}
            />
          </div>
          <div className={picker.divider} role="separator" />
          <div className={picker.spaceList}>
            {visibleRepos === null ? (
              <div className={picker.empty}>{t('homeGitBranch.reposLoading')}</div>
            ) : visibleRepos?.length === 0 ? (
              <div className={picker.empty}>{t('homeGitBranch.reposEmpty')}</div>
            ) : results.length === 0 ? (
              <div className={picker.empty} role="status">{t('homeGitBranch.noMatches')}</div>
            ) : (
              results.map(({ repo, display, options }) => {
                return (
                  <div
                    key={repo.key}
                    className={styles.repoGroup}
                    data-testid="git-branch-repo-group"
                  >
                    <div className={styles.repoHeader} title={repo.repositoryUrl}>
                      {display.namespace && (
                        <>
                          <span className={styles.namespace}>{display.namespace}</span>
                          <span>/</span>
                        </>
                      )}
                      <strong className={styles.repoName}>{display.name}</strong>
                      {display.service && <span className={styles.repoHost}>{display.service}</span>}
                    </div>
                    {options.length === 0 ? (
                      <div className={picker.empty}>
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
                            className={`${styles.item}${isSelected ? ` ${styles.itemActive}` : ''}`}
                            aria-current={isSelected ? 'true' : undefined}
                            data-testid="git-branch-item"
                            title={branch}
                            onClick={() => selectBranch(repo, branch)}
                          >
                            <Icon name="fork" size={16} className={styles.itemIcon} />
                            <span className={styles.itemLabel}>{branch}</span>
                            {isSelected ? (
                              <Icon name="check" size={16} className={styles.itemActiveIcon} />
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
          <div className={picker.divider} role="separator" />
          <button
            type="button"
            className={picker.item}
            data-testid="git-branch-configure"
            onClick={() => setCreateOpen(true)}
          >
            <Icon name="plus" size={16} className={picker.itemIcon} />
            <span>{t('homeGitBranch.addRepository')}</span>
          </button>
          {canClear ? (
            <button
              type="button"
              className={picker.item}
              data-testid="git-branch-stop-repository"
              onClick={clearSelectedBranch}
            >
              <Icon name="close" size={16} className={picker.itemIcon} />
              <span>{t('homeGitBranch.stopRepository')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {createOpen ? (
        <CreateGitRepositoryDialog
          example={example && { ...example, onSave: () => {
            setCreateOpen(false);
            example.onSave();
          } }}
          key={repositoryScopeKey}
          teamId={gitTeamId}
          isTeamProject={Boolean(gitTeamId)}
          workspaceName={workspaceName}
          workspaceContext={workspaceContext}
          onClose={() => setCreateOpen(false)}
        />
      ) : null}
    </div>
  );
}
