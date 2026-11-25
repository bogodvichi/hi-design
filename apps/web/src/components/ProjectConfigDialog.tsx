import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  Dialog,
  DialogBody,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogToolbar,
  Select,
} from '@open-design/components';
import type { GitRemoteBranchesResponse, WorkspaceCollabContext } from '@open-design/contracts';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { parseGitRepository } from '../lib/git-repository';
import { userFacingError } from '../utils/userFacingError';
import { openIrdmsProject } from './irdmsLaunch';
import { notifyToast } from './toast-context';
import { Icon } from './Icon';
import styles from './ProjectConfigDialog.module.css';

type ProjectConfigTab = 'info' | 'git';
type ProjectConfigOperatorRole = 'owner' | 'admin' | 'member' | 'guest';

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

interface HdwApiPayload<TData = unknown> {
  code?: unknown;
  error?: unknown;
  data?: TData;
}

interface GitRefPayload {
  id?: unknown;
  workspace_id?: unknown;
  git_url?: unknown;
  git_branch_name?: unknown;
}

interface GitRefsListPayload {
  repository_count?: unknown;
  git_refs?: unknown;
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

const GIT_BRANCH_FETCH_DEBOUNCE_MS = 300;
const PROJECT_DETAILS_AUTOSAVE_DEBOUNCE_MS = 600;

interface GitRepositoryDraft {
  repositoryUrl: string;
  branch: string;
}

interface GitRepository extends GitRepositoryDraft {
  id: string;
  name: string;
  provider: string;
}

const GIT_REF_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toGitRefId(value: unknown): string | null {
  if (typeof value === 'string' && GIT_REF_UUID_PATTERN.test(value.trim())) return value.trim();
  return null;
}

function toGitRepository(payload: unknown): GitRepository {
  const row = (payload ?? {}) as GitRefPayload;
  const repositoryUrl = typeof row.git_url === 'string' ? row.git_url : '';
  const branch = typeof row.git_branch_name === 'string' ? row.git_branch_name : '';
  const id = toGitRefId(row.id);
  const parsed = parseGitRepository(repositoryUrl);
  return {
    repositoryUrl,
    branch,
    id: id ?? '',
    name: parsed?.name ?? repositoryUrl,
    provider: parsed?.provider ?? '',
  };
}

async function readHdwResponse<TData>(response: Response, fallbackMessage: string): Promise<TData> {
  const body = await response.json().catch(() => null) as HdwApiPayload<TData> | null;
  if (!response.ok || typeof body?.code !== 'number' || body.code !== 0) {
    const message = typeof body?.error === 'string' && body.error.trim()
      ? body.error.trim()
      : fallbackMessage;
    throw new Error(message);
  }
  return body.data as TData;
}

async function readRemoteBranches(
  response: Response,
  fallbackMessage: string,
): Promise<GitRemoteBranchesResponse> {
  const body = await response.json().catch(() => null) as Partial<GitRemoteBranchesResponse> | null;
  if (!response.ok || !body?.ok || !Array.isArray(body.branches)) {
    throw new Error(fallbackMessage);
  }
  return {
    ok: true,
    url: typeof body.url === 'string' ? body.url : '',
    branches: parseGitBranches(body.branches),
  };
}

function parseGitBranches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((branch): branch is string => typeof branch === 'string' && branch.trim().length > 0);
}

function toGitRefCheck(payload: unknown): GitRefCheckState {
  const available = (payload ?? {}) as GitRefCheckPayload;
  if (available.available === true) return { status: 'available' };
  if (available.available === false) return { status: 'unavailable' };
  return { status: 'error' };
}

interface Props {
  onClose: () => void;
  teamId: string;
  title: string;
  workspaceContext: WorkspaceCollabContext | null;
  operator: { memberId: string; role: ProjectConfigOperatorRole } | null;
  onChangeProject?: () => void;
  onLinkProject?: () => void;
  onUnlinked?: () => void | Promise<void>;
  nestedDialogOpen?: boolean;
  refreshKey?: number;
}


export function ProjectConfigDialog({
  onClose,
  teamId,
  title,
  workspaceContext,
  operator,
  onChangeProject,
  onLinkProject,
  onUnlinked,
  nestedDialogOpen = false,
  refreshKey = 0,
}: Props) {
  const t = useT();
  const nameRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const detailsRef = useRef({ name: title.trim(), description: '' });
  const initialDetailsRef = useRef({ name: title.trim(), description: '' });
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savingRef = useRef(false);
  const closeAfterSaveRef = useRef(false);
  const [activeTab, setActiveTab] = useState<ProjectConfigTab>('info');
  const [name, setName] = useState(title.trim());
  const [description, setDescription] = useState('');
  const [projectNumber, setProjectNumber] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [initialName, setInitialName] = useState(title.trim());
  const [initialDescription, setInitialDescription] = useState('');
  const [detailLoaded, setDetailLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [irdmsInfoLoading, setIrdmsInfoLoading] = useState(false);
  const [irdmsOpening, setIrdmsOpening] = useState(false);
  const [showUnlinkConfirm, setShowUnlinkConfirm] = useState(false);
  const [showChangeConfirm, setShowChangeConfirm] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  const [unlinkError, setUnlinkError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [gitRepositories, setGitRepositories] = useState<GitRepository[]>([]);
  const [gitLoading, setGitLoading] = useState(false);
  const [gitError, setGitError] = useState<string | null>(null);
  const [gitListError, setGitListError] = useState<string | null>(null);
  const [gitListAttempt, setGitListAttempt] = useState(0);
  const [isAddingGitRepository, setIsAddingGitRepository] = useState(false);
  const [isSavingGitRepository, setIsSavingGitRepository] = useState(false);
  const [isDeletingGitRepositoryId, setIsDeletingGitRepositoryId] = useState<string | null>(null);
  const [newGitRepository, setNewGitRepository] = useState<GitRepositoryDraft>({ repositoryUrl: '', branch: '' });
  const [editingGitRepositoryId, setEditingGitRepositoryId] = useState<string | null>(null);
  const [editingGitRepository, setEditingGitRepository] = useState<GitRepositoryDraft>({ repositoryUrl: '', branch: '' });
  const [newBranches, setNewBranches] = useState<GitBranchesState>({ status: 'idle', options: [] });
  const [editingBranches, setEditingBranches] = useState<GitBranchesState>({ status: 'idle', options: [] });
  const [newRefCheck, setNewRefCheck] = useState<GitRefCheckState>({ status: 'idle' });
  const [editingRefCheck, setEditingRefCheck] = useState<GitRefCheckState>({ status: 'idle' });
  const gitRepositoriesLoadedRef = useRef<number | null>(null);
  const newBranchesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editingBranchesTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [newBranchesRequest, setNewBranchesRequest] = useState<GitBranchesRequest | null>(null);
  const [editingBranchesRequest, setEditingBranchesRequest] = useState<GitBranchesRequest | null>(null);

  const isIrdms = workspaceContext?.workspaceKind === 'irdms';
  const canEdit = operator?.role === 'owner' || operator?.role === 'admin';
  const gitRepositoryCount = gitRepositories.length;
  const isGitMutating = isSavingGitRepository || isDeletingGitRepositoryId !== null;
  const actionDisabled = !canEdit || saving || isGitMutating || unlinking;
  const parsedNewGitRepository = isAddingGitRepository
    ? parseGitRepository(newGitRepository.repositoryUrl)
    : null;
  const isNewRepositoryUrlValid = parsedNewGitRepository !== null;
  const newCanSave = Boolean(
    parsedNewGitRepository
    && newGitRepository.branch.trim()
    && newBranches.status === 'ready'
    && newBranches.options.includes(newGitRepository.branch.trim())
    && newRefCheck.status === 'available',
  );
  const parsedEditingGitRepository = editingGitRepositoryId
    ? parseGitRepository(editingGitRepository.repositoryUrl)
    : null;
  const isEditingRepositoryUrlValid = parsedEditingGitRepository !== null;
  const canRetryNewRepositoryBranches = Boolean(
    parsedNewGitRepository
    && newBranchesRequest
    && newBranchesRequest.repositoryUrl === newGitRepository.repositoryUrl.trim()
    && (newBranches.status === 'ready' || newBranches.status === 'empty' || newBranches.status === 'error'),
  );
  const canRetryEditingRepositoryBranches = Boolean(
    parsedEditingGitRepository
    && editingBranchesRequest
    && editingBranchesRequest.repositoryUrl === editingGitRepository.repositoryUrl.trim()
    && (editingBranches.status === 'ready' || editingBranches.status === 'empty' || editingBranches.status === 'error'),
  );
  const editingCanSave = Boolean(
    parsedEditingGitRepository
    && editingGitRepository.branch.trim()
    && editingBranches.status === 'ready'
    && editingBranches.options.includes(editingGitRepository.branch.trim())
    && editingRefCheck.status === 'available',
  );
  const newGitStatus = getGitBranchStatus(newBranches, newRefCheck);

  // Tabs are persistent toolbar controls; the body scroll resets so each
  // panel starts from the top (standards/dialogs.md).
  function switchTab(next: ProjectConfigTab) {
    setActiveTab(next);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }

  function getGitBranchStatus(
    branches: GitBranchesState,
    refCheck: GitRefCheckState,
  ): { text: string; tone: 'status' | 'error' } {
    if (branches.status === 'loading') {
      return { text: t('projectConfig.gitBranchLoading'), tone: 'status' };
    }
    if (branches.status === 'empty') {
      return { text: t('projectConfig.gitBranchEmptyManual'), tone: 'status' };
    }
    if (branches.status === 'error') {
      return { text: t('projectConfig.gitBranchFetchFailed'), tone: 'error' };
    }

    switch (refCheck.status) {
      case 'loading':
        return { text: t('projectConfig.gitRefChecking'), tone: 'status' };
      case 'available':
        return { text: t('projectConfig.gitRefAvailable'), tone: 'status' };
      case 'unavailable':
        return { text: t('projectConfig.gitRefUnavailable'), tone: 'error' };
      case 'error':
        return { text: t('projectConfig.gitRefCheckFailed'), tone: 'error' };
      default:
        return { text: '', tone: 'status' };
    }
  }

  function handleClose() {
    if (isGitMutating || unlinking || showUnlinkConfirm || showChangeConfirm || nestedDialogOpen) return;
    if (savingRef.current) {
      closeAfterSaveRef.current = true;
      return;
    }

    const current = detailsRef.current;
    const trimmed = current.name.trim();
    const hasPendingDetails = Boolean(
      detailLoaded
      && canEdit
      && operator
      && !irdmsInfoLoading
      && trimmed
      && (
        trimmed !== initialDetailsRef.current.name
        || current.description !== initialDetailsRef.current.description
      ),
    );
    if (hasPendingDetails) {
      closeAfterSaveRef.current = true;
      void saveProjectDetails();
      return;
    }
    onClose();
  }

  function validateName(value: string) {
    const trimmed = value.trim();
    if (!trimmed) return t('projectConfig.nameRequired');
    return null;
  }

  function openUnlinkConfirm() {
    if (!canEdit || saving || isGitMutating) return;
    setUnlinkError(null);
    setShowUnlinkConfirm(true);
  }

  function openChangeProjectConfirm() {
    if (!canEdit || nestedDialogOpen) return;
    setShowChangeConfirm(true);
  }

  async function unlinkIrdms() {
    if (!operator || unlinking) return;
    setUnlinking(true);
    setUnlinkError(null);
    try {
      const res = await fetch('/api/hdw/api/team/unlink-irdms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          operator_member_id: operator.memberId,
        }),
      });
      await readHdwResponse<unknown>(res, t('projectConfig.unlinkFailed'));
      await onUnlinked?.();
      setShowUnlinkConfirm(false);
    } catch (err) {
      setUnlinkError(userFacingError(err, t, 'projectConfig.unlinkFailed'));
    } finally {
      setUnlinking(false);
    }
  }

  function startAddGitRepository() {
    if (!canEdit) return;
    if (newBranchesTimerRef.current) clearTimeout(newBranchesTimerRef.current);
    newBranchesTimerRef.current = null;
    setIsAddingGitRepository(true);
    setEditingGitRepositoryId(null);
    setNewGitRepository({ repositoryUrl: '', branch: '' });
    setNewBranches({ status: 'idle', options: [] });
    setNewBranchesRequest(null);
    setNewRefCheck({ status: 'idle' });
    setGitError(null);
  }

  function cancelAddGitRepository() {
    if (newBranchesTimerRef.current) clearTimeout(newBranchesTimerRef.current);
    newBranchesTimerRef.current = null;
    setIsAddingGitRepository(false);
    setNewGitRepository({ repositoryUrl: '', branch: '' });
    setNewBranches({ status: 'idle', options: [] });
    setNewBranchesRequest(null);
    setNewRefCheck({ status: 'idle' });
  }

  function scheduleNewRepositoryBranchFetch(repositoryUrl: string) {
    if (newBranchesTimerRef.current) clearTimeout(newBranchesTimerRef.current);
    const trimmedRepositoryUrl = repositoryUrl.trim();
    if (!trimmedRepositoryUrl || parseGitRepository(trimmedRepositoryUrl) === null) {
      newBranchesTimerRef.current = null;
      setNewBranchesRequest(null);
      setNewBranches({ status: 'idle', options: [] });
      return;
    }
    setNewBranchesRequest(null);
    setNewBranches({ status: 'idle', options: [] });
    newBranchesTimerRef.current = setTimeout(() => {
      newBranchesTimerRef.current = null;
      setNewBranchesRequest({
        repositoryUrl: trimmedRepositoryUrl,
        attempt: Date.now(),
      });
    }, GIT_BRANCH_FETCH_DEBOUNCE_MS);
  }

  function refreshNewRepositoryBranchFetch() {
    if (newBranchesTimerRef.current) clearTimeout(newBranchesTimerRef.current);
    newBranchesTimerRef.current = null;
    const repositoryUrl = newGitRepository.repositoryUrl.trim();
    if (!repositoryUrl || parseGitRepository(repositoryUrl) === null) return;
    setNewBranchesRequest({
      repositoryUrl,
      attempt: Date.now(),
    });
  }

  async function saveNewGitRepository() {
    if (!canEdit || !parsedNewGitRepository || !newCanSave || isSavingGitRepository) return;
    const repositoryUrl = newGitRepository.repositoryUrl.trim();
    const branch = newGitRepository.branch.trim();
    setIsSavingGitRepository(true);
    setGitError(null);
    try {
      const res = await fetch(`/api/hdw/api/team/${encodeURIComponent(teamId)}/git-refs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          operator_member_id: operator?.memberId,
          git_url: repositoryUrl,
          git_branch_name: branch,
        }),
      });
      const body = await readHdwResponse<GitRefMutationPayload>(
        res,
        t('projectConfig.gitSaveFailed'),
      );
      const saved = body.git_ref;
      const repository = toGitRepository(saved);
      setGitRepositories((repositories) => [repository, ...repositories]);
      cancelAddGitRepository();
    } catch (err) {
      setGitError(userFacingError(err, t, 'projectConfig.gitSaveFailed'));
    } finally {
      setIsSavingGitRepository(false);
    }
  }

  function startEditGitRepository(repository: GitRepository) {
    if (!canEdit) return;
    if (editingBranchesTimerRef.current) clearTimeout(editingBranchesTimerRef.current);
    editingBranchesTimerRef.current = null;
    setIsAddingGitRepository(false);
    setEditingGitRepositoryId(repository.id);
    setEditingGitRepository({
      repositoryUrl: repository.repositoryUrl,
      branch: repository.branch,
    });
    setEditingBranches({ status: 'idle', options: [] });
    setEditingBranchesRequest({
      repositoryUrl: repository.repositoryUrl,
      attempt: Date.now(),
    });
    setEditingRefCheck({ status: 'idle' });
    setGitError(null);
  }

  function cancelEditGitRepository() {
    if (editingBranchesTimerRef.current) clearTimeout(editingBranchesTimerRef.current);
    editingBranchesTimerRef.current = null;
    setEditingGitRepositoryId(null);
    setEditingGitRepository({ repositoryUrl: '', branch: '' });
    setEditingBranches({ status: 'idle', options: [] });
    setEditingBranchesRequest(null);
    setEditingRefCheck({ status: 'idle' });
  }

  function scheduleEditingRepositoryBranchFetch(repositoryUrl: string) {
    if (editingBranchesTimerRef.current) clearTimeout(editingBranchesTimerRef.current);
    const trimmedRepositoryUrl = repositoryUrl.trim();
    if (!trimmedRepositoryUrl || parseGitRepository(trimmedRepositoryUrl) === null) {
      editingBranchesTimerRef.current = null;
      setEditingBranchesRequest(null);
      setEditingBranches({ status: 'idle', options: [] });
      return;
    }
    setEditingBranchesRequest(null);
    setEditingBranches({ status: 'idle', options: [] });
    editingBranchesTimerRef.current = setTimeout(() => {
      editingBranchesTimerRef.current = null;
      setEditingBranchesRequest({
        repositoryUrl: trimmedRepositoryUrl,
        attempt: Date.now(),
      });
    }, GIT_BRANCH_FETCH_DEBOUNCE_MS);
  }

  function refreshEditingRepositoryBranchFetch() {
    if (editingBranchesTimerRef.current) clearTimeout(editingBranchesTimerRef.current);
    editingBranchesTimerRef.current = null;
    const repositoryUrl = editingGitRepository.repositoryUrl.trim();
    if (!repositoryUrl || parseGitRepository(repositoryUrl) === null) return;
    setEditingBranchesRequest({
      repositoryUrl,
      attempt: Date.now(),
    });
  }

  async function saveEditedGitRepository() {
    if (!canEdit || !editingGitRepositoryId || !parsedEditingGitRepository || !editingCanSave || isSavingGitRepository) return;
    const source = gitRepositories.find(repository => repository.id === editingGitRepositoryId);
    if (!source) return;
    const repositoryUrl = editingGitRepository.repositoryUrl.trim();
    const branch = editingGitRepository.branch.trim();
    setIsSavingGitRepository(true);
    setGitError(null);
    try {
      const res = await fetch(`/api/hdw/api/team/${encodeURIComponent(teamId)}/git-refs/update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          operator_member_id: operator?.memberId,
          id: editingGitRepositoryId,
          git_url: repositoryUrl,
          git_branch_name: branch,
        }),
      });
      const body = await readHdwResponse<GitRefMutationPayload>(
        res,
        t('projectConfig.gitSaveFailed'),
      );
      const saved = body.git_ref;
      const repository = toGitRepository(saved);
      setGitRepositories((repositories) => repositories.map(item => (
        item.id === editingGitRepositoryId ? repository : item
      )));
      cancelEditGitRepository();
    } catch (err) {
      setGitError(userFacingError(err, t, 'projectConfig.gitSaveFailed'));
    } finally {
      setIsSavingGitRepository(false);
    }
  }

  async function deleteGitRepository(repository: GitRepository) {
    if (!canEdit || isDeletingGitRepositoryId) return;
    if (editingGitRepositoryId === repository.id) cancelEditGitRepository();
    setIsDeletingGitRepositoryId(repository.id);
    setGitError(null);
    try {
      const query = new URLSearchParams({
        git_ref_id: repository.id,
        operator_member_id: operator?.memberId ?? '',
      });
      const res = await fetch(
        `/api/hdw/api/team/${encodeURIComponent(teamId)}/git-refs?${query.toString()}`,
        { method: 'DELETE' },
      );
      await readHdwResponse<Record<string, never>>(res, t('projectConfig.gitDeleteFailed'));
      setGitRepositories((repositories) => repositories.filter(item => item.id !== repository.id));
    } catch (err) {
      setGitError(userFacingError(err, t, 'projectConfig.gitDeleteFailed'));
    } finally {
      setIsDeletingGitRepositoryId(null);
    }
  }

  async function copyGitRepositoryUrl(repositoryUrl: string) {
    try {
      await navigator.clipboard.writeText(repositoryUrl);
      notifyToast({ message: t('projectConfig.gitUrlCopied'), tone: 'success' });
    } catch {
      notifyToast({ message: t('projectConfig.gitCopyFailed'), tone: 'default' });
    }
  }

  async function copySourceProjectNumber() {
    if (!projectNumber) return;
    const copied = await copyToClipboard(projectNumber);
    notifyToast({
      message: t(
        copied
          ? 'projectConfig.sourceProjectNumberCopied'
          : 'projectConfig.sourceProjectNumberCopyFailed',
      ),
      tone: copied ? 'success' : 'default',
    });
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

  useEffect(() => () => {
    if (newBranchesTimerRef.current) clearTimeout(newBranchesTimerRef.current);
    if (editingBranchesTimerRef.current) clearTimeout(editingBranchesTimerRef.current);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, []);

  useEffect(() => {
    if (activeTab !== 'git' || gitRepositoriesLoadedRef.current === gitListAttempt) return;

    const controller = new AbortController();
    gitRepositoriesLoadedRef.current = gitListAttempt;

    async function loadGitRepositories() {
      setGitLoading(true);
      setGitError(null);
      try {
        const res = await fetch(
          `/api/hdw/api/team/${encodeURIComponent(teamId)}/git-refs`,
          { signal: controller.signal },
        );
        const body = await readHdwResponse<GitRefsListPayload>(
          res,
          t('projectConfig.gitLoadFailed'),
        );
        if (controller.signal.aborted) return;
        setGitRepositories(Array.isArray(body.git_refs) ? body.git_refs.map(toGitRepository) : []);
        setGitListError(null);
      } catch (err) {
        if (controller.signal.aborted) return;
        setGitListError(userFacingError(err, t, 'projectConfig.gitLoadFailed'));
      } finally {
        if (!controller.signal.aborted) setGitLoading(false);
      }
    }

    void loadGitRepositories();
    return () => controller.abort();
  }, [activeTab, gitListAttempt, teamId, t]);

  useEffect(() => {
    if (!isAddingGitRepository || activeTab !== 'git') return;

    const repositoryUrl = newGitRepository.repositoryUrl.trim();
    const requestedUrl = newBranchesRequest?.repositoryUrl;
    const shouldFetch = Boolean(
      newBranchesRequest
      && requestedUrl === repositoryUrl
      && isNewRepositoryUrlValid,
    );
    if (!shouldFetch) {
      setNewBranches({ status: 'idle', options: [] });
      return;
    }

    let controller: AbortController | null = null;
    controller = new AbortController();
    setNewBranches({ status: 'loading', options: [] });

    async function loadBranches() {
      try {
        const res = await fetch(
          `/api/git/remote-branches?url=${encodeURIComponent(repositoryUrl)}`,
          { signal: controller?.signal },
        );
        const body = await readRemoteBranches(
          res,
          t('projectConfig.gitBranchFetchFailed'),
        );
        if (controller?.signal.aborted) return;
        const options = parseGitBranches(body.branches);
        setNewBranches({
          status: options.length > 0 ? 'ready' : 'empty',
          options,
        });
      } catch {
        if (controller?.signal.aborted) return;
        setNewBranches({
          status: 'error',
          options: [],
        });
      }
    }

    void loadBranches();
    return () => controller?.abort();
  }, [
    activeTab,
    isAddingGitRepository,
    newBranchesRequest,
    isNewRepositoryUrlValid,
    newGitRepository.repositoryUrl,
    t,
  ]);

  useEffect(() => {
    if (newBranches.status !== 'ready') return;
    setNewGitRepository((current) => {
      const branch = current.branch.trim();
      return branch && !newBranches.options.includes(branch)
        ? { ...current, branch: '' }
        : current;
    });
  }, [newBranches]);

  useEffect(() => {
    if (!editingGitRepositoryId || activeTab !== 'git') return;

    const repositoryUrl = editingGitRepository.repositoryUrl.trim();
    const requestedUrl = editingBranchesRequest?.repositoryUrl;
    const shouldFetch = Boolean(
      editingBranchesRequest
      && requestedUrl === repositoryUrl
      && isEditingRepositoryUrlValid,
    );
    if (!shouldFetch) {
      setEditingBranches({ status: 'idle', options: [] });
      return;
    }

    let controller: AbortController | null = null;
    controller = new AbortController();
    setEditingBranches({ status: 'loading', options: [] });

    async function loadBranches() {
      try {
        const res = await fetch(
          `/api/git/remote-branches?url=${encodeURIComponent(repositoryUrl)}`,
          { signal: controller?.signal },
        );
        const body = await readRemoteBranches(
          res,
          t('projectConfig.gitBranchFetchFailed'),
        );
        if (controller?.signal.aborted) return;
        const options = parseGitBranches(body.branches);
        setEditingBranches({
          status: options.length > 0 ? 'ready' : 'empty',
          options,
        });
      } catch {
        if (controller?.signal.aborted) return;
        setEditingBranches({
          status: 'error',
          options: [],
        });
      }
    }

    void loadBranches();
    return () => controller?.abort();
  }, [
    activeTab,
    editingGitRepositoryId,
    editingBranchesRequest,
    editingGitRepository.repositoryUrl,
    isEditingRepositoryUrlValid,
    t,
  ]);

  useEffect(() => {
    if (editingBranches.status !== 'ready') return;
    setEditingGitRepository((current) => {
      const branch = current.branch.trim();
      return branch && !editingBranches.options.includes(branch)
        ? { ...current, branch: '' }
        : current;
    });
  }, [editingBranches]);

  useEffect(() => {
    if (!isAddingGitRepository || activeTab !== 'git') return;

    const repositoryUrl = newGitRepository.repositoryUrl.trim();
    const branchName = newGitRepository.branch.trim();
    const shouldCheck = Boolean(
      isNewRepositoryUrlValid
      && branchName
      && newBranches.status === 'ready'
      && newBranches.options.includes(branchName)
    );
    if (!shouldCheck) {
      setNewRefCheck({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    setNewRefCheck({ status: 'loading' });

    async function loadRefCheck() {
      try {
        const query = new URLSearchParams({
          git_url: repositoryUrl,
          git_branch_name: branchName,
        });
        const res = await fetch(
          `/api/hdw/api/team/${encodeURIComponent(teamId)}/git-refs/check?${query.toString()}`,
          { signal: controller.signal },
        );
        const body = await readHdwResponse<GitRefCheckPayload>(
          res,
          t('projectConfig.gitRefCheckFailed'),
        );
        if (controller.signal.aborted) return;
        setNewRefCheck(toGitRefCheck(body));
      } catch {
        if (controller.signal.aborted) return;
        setNewRefCheck({ status: 'error' });
      }
    }

    void loadRefCheck();
    return () => controller.abort();
  }, [
    activeTab,
    isAddingGitRepository,
    isNewRepositoryUrlValid,
    newGitRepository.branch,
    newGitRepository.repositoryUrl,
    teamId,
    t,
  ]);

  useEffect(() => {
    if (!editingGitRepositoryId || activeTab !== 'git') return;

    const repositoryUrl = editingGitRepository.repositoryUrl.trim();
    const branchName = editingGitRepository.branch.trim();
    const shouldCheck = Boolean(
      isEditingRepositoryUrlValid
      && branchName
    );
    if (!shouldCheck) {
      setEditingRefCheck({ status: 'idle' });
      return;
    }

    const controller = new AbortController();
    setEditingRefCheck({ status: 'loading' });

    async function loadRefCheck() {
      try {
        const query = new URLSearchParams({
          git_url: repositoryUrl,
          git_branch_name: branchName,
          git_ref_id: editingGitRepositoryId ?? '',
        });
        const res = await fetch(
          `/api/hdw/api/team/${encodeURIComponent(teamId)}/git-refs/check?${query.toString()}`,
          { signal: controller.signal },
        );
        const body = await readHdwResponse<GitRefCheckPayload>(
          res,
          t('projectConfig.gitRefCheckFailed'),
        );
        if (controller.signal.aborted) return;
        setEditingRefCheck(toGitRefCheck(body));
      } catch {
        if (controller.signal.aborted) return;
        setEditingRefCheck({ status: 'error' });
      }
    }

    void loadRefCheck();
    return () => controller.abort();
  }, [
    activeTab,
    editingGitRepository.branch,
    editingGitRepository.repositoryUrl,
    editingGitRepositoryId,
    isEditingRepositoryUrlValid,
    teamId,
    t,
  ]);

  useEffect(() => {
    let cancelled = false;
    setDetailLoaded(false);
    setIrdmsInfoLoading(false);
    setSourceName('');
    setProjectNumber('');
    setError(null);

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
        detailsRef.current = { name: nextName, description: nextDescription };
        setProjectNumber(irdmsProjectId);
        setInitialName(nextName);
        setInitialDescription(nextDescription);
        initialDetailsRef.current = { name: nextName, description: nextDescription };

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
            const sourceProjectName = typeof sourceBody.data?.projName === 'string'
              ? sourceBody.data.projName.trim()
              : '';
            setSourceName(sourceProjectName);
            nextDescription = sourceDescription || detailDescription;
            setDescription(nextDescription);
            detailsRef.current = { name: detailsRef.current.name, description: nextDescription };
            setInitialDescription(nextDescription);
            initialDetailsRef.current = {
              name: initialDetailsRef.current.name,
              description: nextDescription,
            };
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
  }, [teamId, title, t, isIrdms, workspaceContext?.irdmsProjectId, refreshKey]);

  async function saveProjectDetails() {
    if (savingRef.current) return false;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    const current = detailsRef.current;
    const trimmed = current.name.trim();
    const nextNameError = validateName(trimmed);
    if (nextNameError) {
      setNameError(nextNameError);
      nameRef.current?.focus();
      return false;
    }
    const initial = initialDetailsRef.current;
    if (trimmed === initial.name && current.description === initial.description) {
      if (closeAfterSaveRef.current) {
        closeAfterSaveRef.current = false;
        onClose();
      }
      return true;
    }
    if (!operator) {
      setError(t('projectConfig.saveFailed'));
      return false;
    }
    if (!detailLoaded || irdmsInfoLoading) {
      return false;
    }

    savingRef.current = true;
    setSaving(true);
    setError(null);
    let shouldClose = false;
    try {
      const res = await fetch('/api/hdw/api/team/rename', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: teamId,
          workspace_name: trimmed,
          operator_member_id: operator.memberId,
          description: current.description,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        closeAfterSaveRef.current = false;
        setError(userFacingError(body?.error ?? body?.msg ?? `HTTP ${res.status}`, t, 'feedback.saveFailed'));
        return false;
      }
      const savedDetails = { name: trimmed, description: current.description };
      initialDetailsRef.current = savedDetails;
      setInitialName(savedDetails.name);
      setInitialDescription(savedDetails.description);
      if (trimmed !== initial.name) {
        window.dispatchEvent(new CustomEvent('hdw:team-renamed', { detail: { teamId, newName: trimmed } }));
      }
      const latest = detailsRef.current;
      shouldClose = Boolean(
        closeAfterSaveRef.current
        && latest.name.trim() === savedDetails.name
        && latest.description === savedDetails.description,
      );
      if (shouldClose) closeAfterSaveRef.current = false;
      return true;
    } catch (err) {
      closeAfterSaveRef.current = false;
      setError(userFacingError(err, t, 'feedback.saveFailed'));
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (shouldClose) onClose();
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    await saveProjectDetails();
  }

  useEffect(() => {
    if (!detailLoaded || !canEdit || !operator || irdmsInfoLoading) return;
    const trimmed = name.trim();
    const initial = initialDetailsRef.current;
    if (!trimmed || (trimmed === initial.name && description === initial.description)) return;

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void saveProjectDetails();
    }, PROJECT_DETAILS_AUTOSAVE_DEBOUNCE_MS);
    return () => {
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [
    canEdit,
    description,
    detailLoaded,
    initialDescription,
    initialName,
    irdmsInfoLoading,
    name,
    operator,
  ]);

  return (
    <>
    <Dialog
      as="form"
      className={styles.dialog}
      onClose={handleClose}
      closeOnEscape={!showUnlinkConfirm && !showChangeConfirm && !nestedDialogOpen}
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
          disabled={nestedDialogOpen || isGitMutating || unlinking || showUnlinkConfirm || showChangeConfirm}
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
              </div>
              <div className={styles.barActions}>
                {isIrdms ? (
                  <>
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={openChangeProjectConfirm}
                      disabled={actionDisabled}
                    >
                      {t('projectConfig.changeLink')}
                    </button>
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={openUnlinkConfirm}
                      disabled={actionDisabled}
                    >
                      {t('projectConfig.unlink')}
                    </button>
                  </>
                ) : (
                    <button
                      type="button"
                      className={styles.linkBtn}
                      onClick={onLinkProject}
                      disabled={actionDisabled}
                    >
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
                  const value = event.target.value;
                  detailsRef.current = { ...detailsRef.current, name: value };
                  setName(value);
                  setNameError(validateName(value));
                }}
                onBlur={() => {
                  const nextNameError = validateName(detailsRef.current.name);
                  setNameError(nextNameError);
                  if (!nextNameError) void saveProjectDetails();
                }}
                placeholder={t('newTeam.namePlaceholder')}
                maxLength={64}
                autoComplete="off"
                disabled={!canEdit}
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
            {isIrdms ? (
              <div data-dialog-field="" className={styles.field}>
                <label htmlFor="project-config-source-name">
                  {t('projectConfig.sourceProjectName')}
                </label>
                <input
                  data-dialog-control=""
                  id="project-config-source-name"
                  type="text"
                  value={sourceName}
                  disabled
                />
              </div>
            ) : null}
            <div data-dialog-field="" className={styles.field}>
              <label htmlFor="project-config-description">
                {isIrdms ? t('projectConfig.sourceProjectDescription') : t('newTeam.descriptionLabel')}
              </label>
              <textarea
                data-dialog-control=""
                id="project-config-description"
                className={styles.textarea}
                value={description}
                onChange={(event) => {
                  const value = event.target.value;
                  detailsRef.current = { ...detailsRef.current, description: value };
                  setDescription(value);
                }}
                onBlur={() => void saveProjectDetails()}
                placeholder={isIrdms ? undefined : t('newTeam.descriptionPlaceholder')}
                maxLength={isIrdms ? undefined : 280}
                rows={6}
                disabled={!canEdit || isIrdms}
              />
            </div>
            {isIrdms && projectNumber ? (
              <div data-dialog-field="" className={`${styles.field} ${styles.sourceNumberField}`}>
                <span>{t('projectConfig.sourceProjectNumber')}</span>
                <span className={styles.sourceNumberValue}>
                  <button
                    type="button"
                    className={styles.linkBtn}
                    onClick={() => void handleOpenIrdmsProject()}
                    disabled={irdmsOpening}
                    aria-label={`${t('projectConfig.sourceProjectNumber')} ${projectNumber}`}
                  >
                    {projectNumber}
                  </button>
                  <button
                    type="button"
                    className={styles.sourceNumberCopyButton}
                    onClick={() => void copySourceProjectNumber()}
                    aria-label={t('projectConfig.copySourceProjectNumber')}
                    title={t('projectConfig.copySourceProjectNumber')}
                  >
                    <Icon name="copy" size={14} aria-hidden />
                  </button>
                </span>
              </div>
            ) : null}
            {isIrdms ? <p className={styles.hint}>{t('projectConfig.irdmsNameHint')}</p> : null}
          </>
        ) : (
          <div className={styles.gitPanel} data-testid="project-config-git-panel">
            <div className={styles.infoBar}>
              <div className={styles.barLeft}>
                <span className={styles.gitCountIcon} aria-hidden>
                  <Icon name="fork" size={14} />
                </span>
                <span className={styles.typeLabel}>
                  {t('projectConfig.gitCount', { count: gitRepositoryCount })}
                </span>
              </div>
              <div className={styles.barActions}>
                <button
                  type="button"
                  className={styles.gitAddButton}
                  onClick={startAddGitRepository}
                  disabled={!canEdit || isAddingGitRepository || editingGitRepositoryId !== null}
                >
                  <Icon name="plus" size={14} />
                  <span>{t('projectConfig.gitAddRepository')}</span>
                </button>
              </div>
            </div>

            {isAddingGitRepository ? (
              <div className={`${styles.gitCard} ${styles.gitNewCard}`} data-testid="project-config-git-new-card">
                <div className={styles.gitCardHeader}>
                  <div className={styles.gitCardIdentity}>
                    <span className={styles.gitCardIcon} aria-hidden>
                      <Icon name="fork" size={14} />
                    </span>
                    <div className={styles.gitCardMeta}>
                      <div className={styles.gitCardTitle}>
                        {parsedNewGitRepository?.name ?? t('projectConfig.gitNewRepository')}
                      </div>
                      <div className={styles.gitCardSubtitle}>
                        {parsedNewGitRepository?.provider ?? t('projectConfig.gitNameAutoDetected')}
                      </div>
                    </div>
                  </div>
                  <div className={styles.gitCardActions}>
                    <button
                      type="button"
                      className={styles.saveBtn}
                      onClick={saveNewGitRepository}
                      disabled={!canEdit || !newCanSave || isSavingGitRepository}
                    >
                      {t('projectConfig.save')}
                    </button>
                    <button type="button" className={styles.gitTextButton} onClick={cancelAddGitRepository}>
                      {t('newTeam.cancel')}
                    </button>
                  </div>
                </div>
                <div className={styles.gitFields}>
                  <div data-dialog-field="" className={styles.field}>
                    <label htmlFor="project-config-git-url" data-required>
                      {t('projectConfig.gitRepositoryUrl')}
                    </label>
                    <div className={styles.gitUrlControl}>
                      <input
                        data-dialog-control=""
                        id="project-config-git-url"
                        type="text"
                        value={newGitRepository.repositoryUrl}
                        onChange={(event) => {
                          const repositoryUrl = event.target.value;
                          setNewGitRepository((draft) => ({
                            ...draft,
                            repositoryUrl,
                            branch: '',
                          }));
                          scheduleNewRepositoryBranchFetch(repositoryUrl);
                        }}
                        placeholder="https://gitlab.example.com/hidesign/hidesign-server.git"
                        autoComplete="off"
                        spellCheck={false}
                      />
                      {newGitRepository.repositoryUrl.trim() ? (
                        <button
                          type="button"
                          className={styles.gitCopyButton}
                          onClick={() => void copyGitRepositoryUrl(newGitRepository.repositoryUrl)}
                          aria-label={t('projectConfig.gitCopyUrl')}
                        >
                          <Icon name="copy" size={14} />
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div data-dialog-field="" className={styles.field}>
                    <label htmlFor="project-config-git-branch" data-required>
                      {t('projectConfig.gitBranch')}
                    </label>
                    <div className={styles.gitBranchControl}>
                      <Select
                        data-dialog-control=""
                        id="project-config-git-branch"
                        value={newGitRepository.branch}
                        onChange={(event) => setNewGitRepository((draft) => ({
                          ...draft,
                          branch: event.target.value,
                        }))}
                        disabled={newBranches.status !== 'ready'}
                      >
                        <option value="" disabled>
                          {t('projectConfig.gitBranchPlaceholder')}
                        </option>
                        {newBranches.options.map((branch) => (
                          <option key={branch} value={branch}>{branch}</option>
                        ))}
                      </Select>
                      <button
                        type="button"
                        className={styles.gitBranchRefreshButton}
                        onClick={refreshNewRepositoryBranchFetch}
                        disabled={!canRetryNewRepositoryBranches}
                        aria-label={t('projectConfig.gitBranchRetry')}
                      >
                        <Icon name="refresh" size={14} />
                      </button>
                    </div>
                  </div>
                  <div
                    className={`${styles.gitBranchStatus} ${newGitStatus.tone === 'error' ? styles.gitBranchStatusError : ''}`.trim()}
                    role={newGitStatus.tone === 'error' ? 'alert' : 'status'}
                  >
                    {newGitStatus.text}
                  </div>
                </div>
              </div>
            ) : null}

            {gitLoading && gitRepositories.length === 0 ? (
              <div className={styles.gitListStatus} data-testid="project-config-git-loading">
                {t('projectConfig.gitListLoading')}
              </div>
            ) : null}

            {!gitLoading && gitListError ? (
              <div className={styles.gitListStatus} data-testid="project-config-git-list-error">
                <span>{gitListError}</span>
                <button
                  type="button"
                  className={styles.gitRetryButton}
                  onClick={() => setGitListAttempt((attempt) => attempt + 1)}
                >
                  {t('projectConfig.gitListRetry')}
                </button>
              </div>
            ) : null}

            {gitRepositories.length === 0 && !isAddingGitRepository && !gitLoading && !gitListError ? (
              <div className={styles.gitEmpty} data-testid="project-config-git-empty">
                <span className={styles.gitEmptyIcon} aria-hidden>
                  <Icon name="fork" size={28} />
                </span>
                <p className={styles.gitEmptyTitle}>{t('projectConfig.gitEmpty')}</p>
                <p className={styles.hint}>{t('projectConfig.gitEmptyHint')}</p>
              </div>
            ) : null}

            {gitRepositories.map((repository) => {
              const isEditing = repository.id === editingGitRepositoryId;
              const draft = isEditing ? editingGitRepository : repository;
              const parsedDraft = parseGitRepository(draft.repositoryUrl);
              const branches = isEditing ? editingBranches : { status: 'idle' as GitBranchesStatus, options: [] };
              const branchOptions = branches.status === 'ready' ? branches.options : [];
              const branchStatus = isEditing
                ? getGitBranchStatus(branches, editingRefCheck)
                : null;

              return (
                <div key={repository.id} className={styles.gitCard}>
                  <div className={styles.gitCardHeader}>
                    <div className={styles.gitCardIdentity}>
                      <span className={styles.gitCardIcon} aria-hidden>
                        <Icon name="fork" size={14} />
                      </span>
                      <div className={styles.gitCardMeta}>
                        <div className={styles.gitCardTitle}>
                          {parsedDraft?.name ?? repository.name}
                        </div>
                        <div className={styles.gitCardSubtitle}>
                          {parsedDraft?.provider ?? repository.provider}
                        </div>
                      </div>
                    </div>
                    <div className={styles.gitCardActions}>
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            className={styles.saveBtn}
                            onClick={saveEditedGitRepository}
                            disabled={!canEdit || !editingCanSave || isSavingGitRepository}
                          >
                            {t('projectConfig.save')}
                          </button>
                          <button
                            type="button"
                            className={styles.gitTextButton}
                            onClick={cancelEditGitRepository}
                          >
                            {t('newTeam.cancel')}
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={styles.iconButton}
                            onClick={() => startEditGitRepository(repository)}
                            disabled={!canEdit || isAddingGitRepository || editingGitRepositoryId !== null}
                            aria-label={`${t('projectConfig.gitEditRepository')} ${repository.name}`}
                          >
                            <Icon name="pencil" size={14} />
                          </button>
                          <button
                            type="button"
                            className={styles.iconButton}
                          onClick={() => void deleteGitRepository(repository)}
                          disabled={!canEdit || isAddingGitRepository || editingGitRepositoryId !== null || isGitMutating}
                            aria-label={`${t('projectConfig.gitDeleteRepository')} ${repository.name}`}
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  <div className={styles.gitFields}>
                    <div data-dialog-field="" className={styles.field}>
                      <label htmlFor={`project-config-git-url-${repository.id}`} data-required>
                        {t('projectConfig.gitRepositoryUrl')}
                      </label>
                      <div className={styles.gitUrlControl}>
                        <input
                          data-dialog-control=""
                          id={`project-config-git-url-${repository.id}`}
                          type="text"
                          value={draft.repositoryUrl}
                          onChange={(event) => {
                            if (!isEditing) return;
                            const repositoryUrl = event.target.value;
                            setEditingGitRepository((current) => ({
                              ...current,
                              repositoryUrl,
                              branch: '',
                            }));
                            scheduleEditingRepositoryBranchFetch(repositoryUrl);
                          }}
                          disabled={!isEditing}
                          autoComplete="off"
                          spellCheck={false}
                        />
                        {draft.repositoryUrl.trim() ? (
                          <button
                            type="button"
                            className={styles.gitCopyButton}
                            onClick={() => void copyGitRepositoryUrl(draft.repositoryUrl)}
                            aria-label={t('projectConfig.gitCopyUrl')}
                          >
                            <Icon name="copy" size={14} />
                          </button>
                        ) : null}
                      </div>
                      {isEditing && !draft.repositoryUrl.trim() ? (
                        <p className={styles.fieldError} role="alert">
                          {t('projectConfig.gitRepositoryUrlRequired')}
                        </p>
                      ) : isEditing && !isEditingRepositoryUrlValid ? (
                        <p className={styles.fieldError} role="alert">
                          {t('projectConfig.gitRepositoryUrlInvalid')}
                        </p>
                      ) : null}
                    </div>
                    <div data-dialog-field="" className={styles.field}>
                      <label htmlFor={`project-config-git-branch-${repository.id}`} data-required>
                        {t('projectConfig.gitBranch')}
                      </label>
                      {isEditing ? (
                        <div className={styles.gitBranchControl}>
                          <Select
                            data-dialog-control=""
                            id={`project-config-git-branch-${repository.id}`}
                            value={draft.branch}
                            onChange={(event) => {
                              if (!isEditing) return;
                              setEditingGitRepository((current) => ({
                                ...current,
                                branch: event.target.value,
                              }));
                            }}
                            disabled={branches.status !== 'ready'}
                          >
                            <option value="" disabled>
                              {t('projectConfig.gitBranchPlaceholder')}
                            </option>
                            {branchOptions.map((branch) => (
                          <option key={branch} value={branch}>{branch}</option>
                            ))}
                          </Select>
                          <button
                            type="button"
                            className={styles.gitBranchRefreshButton}
                            onClick={refreshEditingRepositoryBranchFetch}
                            disabled={!canRetryEditingRepositoryBranches}
                            aria-label={t('projectConfig.gitBranchRetry')}
                          >
                            <Icon name="refresh" size={14} />
                          </button>
                        </div>
                      ) : (
                        <input
                          data-dialog-control=""
                          id={`project-config-git-branch-${repository.id}`}
                          type="text"
                          value={repository.branch}
                          readOnly
                          disabled
                        />
                      )}
                    </div>
                  </div>
                  {branchStatus ? (
                    <div
                      className={`${styles.gitBranchStatus} ${branchStatus.tone === 'error' ? styles.gitBranchStatusError : ''}`.trim()}
                      role={branchStatus.tone === 'error' ? 'alert' : 'status'}
                    >
                      {branchStatus.text}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
        {error ? <p className={styles.error}>{error}</p> : null}
      </DialogBody>
    </Dialog>
    {showChangeConfirm ? createPortal(
      <ChangeIrdmsConfirmDialog
        onCancel={() => setShowChangeConfirm(false)}
        onConfirm={() => {
          setShowChangeConfirm(false);
          onChangeProject?.();
        }}
      />,
      document.body,
    ) : null}
    {showUnlinkConfirm ? createPortal(
      <UnlinkIrdmsConfirmDialog
        busy={unlinking}
        error={unlinkError}
        onCancel={() => {
          if (!unlinking) {
            setShowUnlinkConfirm(false);
            setUnlinkError(null);
          }
        }}
        onConfirm={() => void unlinkIrdms()}
      />,
      document.body,
    ) : null}
    </>
  );
}

function UnlinkIrdmsConfirmDialog({
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const descriptionId = useId();
  return (
    <Dialog
      className="modal-confirm"
      backdropClassName={styles.confirmBackdrop}
      role="alertdialog"
      onClose={onCancel}
      closeOnEscape
      ariaLabelledBy={titleId}
      ariaDescribedBy={descriptionId}
      data-testid="unlink-irdms-confirm-dialog"
    >
      <DialogHeader>
        <DialogTitle id={titleId}>{t('projectConfig.unlinkConfirmTitle')}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription id={descriptionId}>
          {t('projectConfig.unlinkConfirmMessage')}
        </DialogDescription>
        {error ? <p className={styles.fieldError} role="alert">{error}</p> : null}
      </DialogBody>
      <DialogFooter className="row">
        <button type="button" onClick={onCancel} disabled={busy}>
          {t('newTeam.cancel')}
        </button>
        <button type="button" className="primary" onClick={onConfirm} disabled={busy}>
          {busy ? t('projectConfig.unlinking') : t('projectConfig.unlinkConfirmAction')}
        </button>
      </DialogFooter>
    </Dialog>
  );
}

function ChangeIrdmsConfirmDialog({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  const titleId = useId();
  const descriptionId = useId();
  return (
    <Dialog
      className="modal-confirm"
      backdropClassName={styles.confirmBackdrop}
      role="alertdialog"
      onClose={onCancel}
      closeOnEscape
      ariaLabelledBy={titleId}
      ariaDescribedBy={descriptionId}
      data-testid="change-irdms-confirm-dialog"
    >
      <DialogHeader>
        <DialogTitle id={titleId}>{t('projectConfig.changeConfirmTitle')}</DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription id={descriptionId}>
          {t('projectConfig.changeConfirmMessage')}
        </DialogDescription>
      </DialogBody>
      <DialogFooter className="row">
        <button type="button" onClick={onCancel}>
          {t('newTeam.cancel')}
        </button>
        <button type="button" className="primary" onClick={onConfirm}>
          {t('projectConfig.changeConfirmAction')}
        </button>
      </DialogFooter>
    </Dialog>
  );
}
