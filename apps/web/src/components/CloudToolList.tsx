import { sortCommunitySkills as sortCommunityResources, type CloudResourceWorkspaceContext, type CommunitySkillSort, type CommunityPublicationStatus } from '@open-design/contracts';
import { notifyToast } from './toast-context';
import { responseError, userFacingError } from '../utils/userFacingError';
import { PageEmptyState } from './PageEmptyState';
import { useCallback, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  DialogHeader,
  DialogBody,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@open-design/components';
import { Icon } from './Icon';
import { PublicationStatusBadge } from './PublicationStatusBadge';
import { CardActionMenu } from './CardActionMenu';
import { CenteredLoader } from './Loading';
import { useI18n, useT } from '../i18n';
import { activateWorkspaceResource, openWorkspaceTab } from './WorkspaceTabsBar';
import { AI_RESEARCH_RESOURCE_KEY } from './AiResearchWorkspaceFrame';
import styles from './CloudSkillList.module.css';
import { CommunityResourceStats } from './CommunityResourceStats';
import { communityTextMatchesQuery } from '../utils/community-search';
import { recordCommunityStat } from '../utils/community-stats';

interface CloudToolItem extends Partial<CloudResourceWorkspaceContext> {
  resourceId: string;
  ownerMemberId: string;
  url: string;
  name: string;
  label: string;
  description: string;
  scope?: string;
  createdAt: string;
  updatedAt: string;
  publisherName?: string | null;
  peopleCount?: number | null;
  actionCount?: number | null;
}

const HIMIND_DESCRIPTION = '汇聚产品知识与设计经验，支持智能检索、图文问答与来源追溯。';
const AI_RESEARCH_TITLE = 'AI用研工作台';
const AI_RESEARCH_DESCRIPTION = '提供AI可用性测试、真人可用性测试、AI启发式评估、体验度量等功能。';
const AI_RESEARCH_URL = 'https://drw.hikvision.com/';
const HIMIND_COMMUNITY_TOOL: CloudToolItem = {
  resourceId: 'himind-tool',
  ownerMemberId: '',
  url: 'http://himind.hikvision.com/login',
  name: 'HiMind',
  label: 'HiMind',
  description: HIMIND_DESCRIPTION,
  scope: 'public',
  createdAt: '',
  updatedAt: '',
  publisherName: 'HiDesign',
};
const AI_RESEARCH_COMMUNITY_TOOL: CloudToolItem = {
  resourceId: 'ai-research-workbench-tool',
  ownerMemberId: '',
  url: AI_RESEARCH_URL,
  name: AI_RESEARCH_TITLE,
  label: AI_RESEARCH_TITLE,
  description: AI_RESEARCH_DESCRIPTION,
  scope: 'public',
  createdAt: '',
  updatedAt: '',
  publisherName: 'HiDesign',
};

function isHiMindTool(tool: CloudToolItem): boolean {
  const title = (tool.name || tool.label || '').trim().toLowerCase();
  return tool.resourceId === 'himind-tool' || title === 'himind';
}

function isAiResearchTool(tool: CloudToolItem): boolean {
  if (tool.resourceId === 'ai-research-workbench-tool') return true;
  return [tool.name, tool.label]
    .map((title) => title?.trim())
    .some((title) => title === '海康威视' || title === AI_RESEARCH_TITLE);
}

function withOfficialCommunityTools(tools: CloudToolItem[]): CloudToolItem[] {
  const merged = [...tools];
  if (!merged.some(isHiMindTool)) merged.push(HIMIND_COMMUNITY_TOOL);
  if (!merged.some(isAiResearchTool)) merged.push(AI_RESEARCH_COMMUNITY_TOOL);
  return merged;
}

function workspaceHeaders(
  workspaceId: string | null,
  workspaceMemberId: string | null,
  workspaceType: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (workspaceId) headers['x-od-workspace-id'] = workspaceId;
  if (workspaceMemberId) headers['x-od-workspace-member-id'] = workspaceMemberId;
  if (workspaceType) headers['x-od-workspace-type'] = workspaceType;
  return headers;
}

function formatRelativeDate(
  iso: string,
  t: (key: any, vars?: Record<string, string | number>) => string,
): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const days = Math.floor((Date.now() - then) / 86400000);
  if (days <= 0) return t('personalScope.cloudSkillUpdatedToday' as any);
  if (days === 1) return t('personalScope.cloudSkillUpdatedYesterday' as any);
  return t('personalScope.cloudSkillUpdatedDaysAgo' as any, { n: days });
}

export function CloudToolList({
  workspaceId,
  workspaceMemberId,
  workspaceType,
  ownerMemberId,
  publicationFilter,
  mode = 'personal',
  scope,
  searchQuery = '',
  sort = null,
}: {
  workspaceId: string | null;
  workspaceMemberId: string | null;
  workspaceType: string | null;
  ownerMemberId?: string | null;
  publicationFilter?: 'all' | CommunityPublicationStatus;
  mode?: 'personal' | 'shared' | 'square';
  scope?: string;
  searchQuery?: string;
  sort?: CommunitySkillSort | null;
}) {
  const t = useT();
  const { locale } = useI18n();
  const titleId = useId();
  const [tools, setTools] = useState<CloudToolItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [publicationBusyId, setPublicationBusyId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{
    type: 'unpublish' | 'delete';
    item: CloudToolItem;
  } | null>(null);
  const includesOfficialCommunityTools = mode === 'square' && scope === 'public' && !ownerMemberId;

  const loadTools = useCallback(async () => {
    if (!workspaceId) {
      setTools(includesOfficialCommunityTools ? withOfficialCommunityTools([]) : []);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      const ownerFilter =
        ownerMemberId ?? (mode === 'personal' ? workspaceMemberId : null);
      if (ownerFilter) params.set('owner_member_id', ownerFilter);
      if (mode === 'square' && ownerMemberId) params.set('include_unpublished', 'true');
      if (scope) params.set('scope', scope);
      const headers = workspaceHeaders(workspaceId, workspaceMemberId, workspaceType);
      const res = await fetch('/api/workspace/tool/cloud?' + params, {
        cache: 'no-store',
        headers,
      });
      if (!res.ok) throw await responseError(res);
      const body = await res.json();
      const loadedTools = body.tools ?? [];
      setTools(includesOfficialCommunityTools
        ? withOfficialCommunityTools(loadedTools)
        : loadedTools);
    } catch (err: any) {
      setError(userFacingError(err, t, 'feedback.loadToolsFailed', t('feedback.objectContent')));
      if (includesOfficialCommunityTools) setTools(withOfficialCommunityTools([]));
    } finally {
      setLoading(false);
    }
  }, [workspaceId, workspaceMemberId, workspaceType, mode, scope, ownerMemberId, includesOfficialCommunityTools, t]);

  useEffect(() => {
    void loadTools();
  }, [loadTools]);

  useEffect(() => {
    const handler = () => { void loadTools(); };
    window.addEventListener('personal:tool-refresh', handler);
    return () => window.removeEventListener('personal:tool-refresh', handler);
  }, [loadTools]);

  async function handlePublication(tool: CloudToolItem, action: 'unpublish' | 'republish') {
    setPublicationBusyId(tool.resourceId);
    try {
      const res = await fetch(
        '/api/workspace/tool/cloud/' + encodeURIComponent(tool.resourceId) + '/' + action,
        {
          method: 'POST',
          headers: workspaceHeaders(tool.homeWorkspaceId ?? workspaceId, tool.homeWorkspaceMemberId ?? workspaceMemberId, tool.homeWorkspaceType ?? workspaceType),
        },
      );
      if (!res.ok) {
        throw await responseError(res);
      }
      await loadTools();
      notifyToast({ message: t(action === 'republish' ? 'feedback.published' : 'feedback.unpublished'), tone: 'success' });
    } catch (err: any) {
      notifyToast({ message: userFacingError(err, t, action === 'republish' ? 'feedback.publishFailed' : 'feedback.unpublishFailed', t('feedback.objectContent')), tone: 'error' });
    } finally {
      setPublicationBusyId(null);
      setConfirmAction(null);
    }
  }

  async function handleDelete(tool: CloudToolItem) {
    setDeletingId(tool.resourceId);
    try {
      const res = await fetch(
        '/api/workspace/tool/cloud/' + encodeURIComponent(tool.resourceId),
        {
          method: 'DELETE',
          headers: workspaceHeaders(tool.homeWorkspaceId ?? workspaceId, tool.homeWorkspaceMemberId ?? workspaceMemberId, tool.homeWorkspaceType ?? workspaceType),
        },
      );
      if (!res.ok) {
        throw await responseError(res);
      }
      await loadTools();
      notifyToast({ message: t('feedback.deleted'), tone: 'success' });
    } catch (err: any) {
      notifyToast({ message: userFacingError(err, t, 'feedback.deleteFailed', t('feedback.objectContent')), tone: 'error' });
    } finally {
      setDeletingId(null);
      setConfirmAction(null);
    }
  }

  async function handleOpenTool(tool: CloudToolItem) {
    const title = isAiResearchTool(tool) ? AI_RESEARCH_TITLE : tool.name || tool.label;
    const isHiMind = isHiMindTool(tool);
    const isAiResearch = isAiResearchTool(tool);
    const url = isAiResearch ? AI_RESEARCH_URL : tool.url;
    const recordUse = async () => {
      if (!(mode === 'square' && scope === 'public' && !ownerMemberId)) return;
      const stats = await recordCommunityStat({
        resourceType: 'tool',
        resourceId: tool.resourceId,
        metric: 'action',
        workspaceId,
        workspaceMemberId,
        workspaceType,
      });
      if (stats) {
        setTools((current) => current.map((item) => (
          item.resourceId === tool.resourceId
            ? { ...item, peopleCount: stats.actionUserCount, actionCount: stats.actionCount }
            : item
        )));
      }
    };
    if (!isHiMind && !isAiResearch) {
      openWorkspaceTab({ kind: 'external', url, title });
      await recordUse();
      return;
    }
    const resourceKey = isHiMind ? 'himind' : AI_RESEARCH_RESOURCE_KEY;
    // The persistent tool tab owns SSO and cancellation. Open first so a failed
    // launch can never prevent manual login or resurrect a closed tool tab.
    setError(null);
    if (!activateWorkspaceResource(resourceKey)) {
      openWorkspaceTab({
        kind: 'external',
        url,
        resourceKey,
        title,
      });
    }
    await recordUse();
  }

  const searchedTools = searchQuery.trim()
    ? tools.filter((tool) => {
        const isHiMind = isHiMindTool(tool);
        const isAiResearch = isAiResearchTool(tool);
        const title = isAiResearch ? AI_RESEARCH_TITLE : tool.name || tool.label || tool.url;
        const description = isHiMind
          ? HIMIND_DESCRIPTION
          : isAiResearch
            ? AI_RESEARCH_DESCRIPTION
            : tool.description;
        return communityTextMatchesQuery([
          title,
          tool.name,
          tool.label,
          description,
          tool.url,
          tool.publisherName,
        ], searchQuery);
      })
    : tools;
  const statusFilteredItems = publicationFilter && publicationFilter !== 'all'
    ? searchedTools.filter((tool) => (tool.publicationStatus ?? 'published') === publicationFilter)
    : searchedTools;
  const visibleTools = sort ? sortCommunityResources(statusFilteredItems, sort) : statusFilteredItems;

  if (loading) {
    return (
      <div className={styles.cloudSkillLoading}>
        <CenteredLoader label={t('personalScope.cloudToolLoading' as any)} />
      </div>
    );
  }

  if (error && tools.length === 0) {
    return (
      <div className={styles.cloudSkillEmpty}>
        <span>{error}</span>
      </div>
    );
  }

  if (visibleTools.length === 0) {
    return <PageEmptyState />;
  }

  const dialog = confirmAction ? (
    <Dialog
      className="modal-confirm"
      role="alertdialog"
      onClose={() => setConfirmAction(null)}
      closeOnEscape
      ariaLabelledBy={titleId}
    >
      <DialogHeader>
        <DialogTitle id={titleId}>
          {confirmAction.type === 'unpublish'
            ? t('squareScope.unpublishConfirmTitle' as any)
            : mode === 'square'
              ? t('squareScope.deleteConfirmTitle' as any)
              : t('personalScope.cloudToolDeleteConfirmTitle' as any)}
        </DialogTitle>
      </DialogHeader>
      <DialogBody>
        <DialogDescription>
          {confirmAction.type === 'unpublish'
            ? t('squareScope.unpublishResourceConfirmDesc', {
                title: confirmAction.item.name || confirmAction.item.label || confirmAction.item.url,
              })
            : mode === 'square'
              ? t('squareScope.deleteConfirmDesc' as any, {
                  title:
                    confirmAction.item.name || confirmAction.item.label || confirmAction.item.url,
                })
              : t('personalScope.cloudToolDeleteConfirmDesc' as any)}
        </DialogDescription>
      </DialogBody>
      <DialogFooter className="row">
        <button
          type="button"
          onClick={() => setConfirmAction(null)}
          disabled={!!publicationBusyId || !!deletingId}
        >
          {t('common.cancel' as any)}
        </button>
        <button
          type="button"
          className={confirmAction.type === 'delete' ? undefined : 'primary'}
          disabled={!!publicationBusyId || !!deletingId}
          onClick={() => {
            if (confirmAction.type === 'unpublish') void handlePublication(confirmAction.item, 'unpublish');
            else void handleDelete(confirmAction.item);
          }}
        >
          {publicationBusyId || deletingId ? <Icon name="spinner" size={14} /> : null}
          {confirmAction.type === 'unpublish'
            ? t('squareScope.unpublish' as any)
            : mode === 'square'
              ? t('common.delete' as any)
              : t('personalScope.cloudToolDelete' as any)}
        </button>
      </DialogFooter>
    </Dialog>
  ) : null;

  return (
    <>
      {error ? (
        <div className={styles.cloudSkillError} role="alert">
          {error}
        </div>
      ) : null}
      <div className={styles.cloudSkillGrid}>
        {visibleTools.map((tool) => {
          const publicationStatus = mode === 'square' && ownerMemberId ? tool.publicationStatus ?? 'published' : undefined;
          const canManage = mode === 'personal'
            || (mode === 'square' && (tool.canManage ?? tool.ownerMemberId === workspaceMemberId));
          const isHiMind = isHiMindTool(tool);
          const isAiResearch = isAiResearchTool(tool);
          const title = isAiResearch ? AI_RESEARCH_TITLE : tool.name || tool.label || tool.url;
          const description = isHiMind
            ? HIMIND_DESCRIPTION
            : isAiResearch
              ? AI_RESEARCH_DESCRIPTION
              : tool.description;
          return (
            <article
              key={tool.resourceId}
              className={`${styles.teamAssetCard}${publicationStatus ? ` ${styles.withPublicationStatus}` : ''}${isHiMind ? ` ${styles.himindCard}` : ''}${isAiResearch ? ` ${styles.aiResearchCard}` : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => void handleOpenTool(tool)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  void handleOpenTool(tool);
                }
              }}
            >
              <div className={styles.cardHeader}>
                <span className={styles.cardIcon} aria-hidden>
                  {isHiMind ? (
                    <img
                      className={styles.himindIcon}
                      src="/himind/himind-icon.svg"
                      alt=""
                    />
                  ) : isAiResearch ? (
                    <img
                      className={styles.aiResearchIcon}
                      src="/ai-research-workbench/logo.svg"
                      alt=""
                    />
                  ) : (
                    <img
                      className={styles.cardCover}
                      src="/community/default-tool-logo.svg"
                      alt=""
                    />
                  )}
                </span>
                <div className={`${styles.cardHeaderInfo}${canManage ? ` ${styles.resourceCardHeaderInfo}` : ''}`}>
                  <strong className={styles.cardTitle}>{title}</strong>
                  {mode === 'square' ? (
                    <small className={`${styles.cardMeta} ${styles.cardAuthorLine}`}>
                      {tool.publisherName?.trim() || (locale.startsWith('zh') ? 'HiDesign 官方' : 'HiDesign Official')}
                      {tool.updatedAt ? ' · ' + formatRelativeDate(tool.updatedAt, t) : ''}
                    </small>
                  ) : (
                    <small className={styles.cardMeta}>
                      {t('personalScope.cloudSkillSource' as any)}
                      {tool.updatedAt ? ' · ' + formatRelativeDate(tool.updatedAt, t) : ''}
                    </small>
                  )}
                </div>
                {canManage ? <CardActionMenu className={styles.resourceCardMenuAnchor} items={[
                  ...(mode === 'square' ? [{
                    id: publicationStatus === 'unpublished' ? 'publish' as const : 'unpublish' as const,
                    label: t(publicationStatus === 'unpublished' ? 'pluginCard.publish' : 'squareScope.unpublish'),
                    disabled: !!publicationBusyId || !!deletingId,
                    onClick: () => {
                      if (publicationStatus === 'unpublished') void handlePublication(tool, 'republish');
                      else setConfirmAction({ type: 'unpublish', item: tool });
                    },
                  }] : []),
                  { id: 'delete', label: mode === 'square' ? t('common.delete') : t('personalScope.cloudToolDelete'),
                    disabled: !!publicationBusyId || !!deletingId, onClick: () => setConfirmAction({ type: 'delete', item: tool }) },
                ]} /> : null}
              </div>
              {description
                ? <p className={`${styles.cardDesc}${mode === 'square' ? ` ${styles.squareCardDesc}` : ''}`}>{description}</p>
                : null}
              <footer className={mode === 'shared' ? undefined : `community-template-card__foot ${styles.resourceCardFooter}`}>
              {mode === 'square' ? (
                <CommunityResourceStats
                  primaryCount={tool.peopleCount}
                  secondaryCount={tool.actionCount}
                  primaryIcon="users"
                  secondaryIcon="external-link"
                  primaryLabel={locale.startsWith('zh') ? '使用人数' : 'Users'}
                  secondaryLabel={locale.startsWith('zh') ? '使用次数' : 'Uses'}
                />
              ) : null}
              <button
                type="button"
                className={mode === 'shared' ? styles.capabilityAdd : undefined}
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenTool(tool);
                }}
              >
                <Icon name="external-link" size={14} />
                {t('personalScope.cloudToolOpen' as any)}
              </button>
              </footer>
              {publicationStatus ? <PublicationStatusBadge status={publicationStatus} /> : null}
            </article>
          );
        })}
      </div>
      {typeof document !== 'undefined' && dialog ? createPortal(dialog, document.body) : dialog}
    </>
  );
}
