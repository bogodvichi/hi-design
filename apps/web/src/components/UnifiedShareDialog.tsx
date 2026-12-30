import { communityCoverFields } from '../lib/capture-cover';
import { CommunityDesignNotes, useCommunityDesignNotes } from './CommunityDesignNotes';
import { notifyToast } from './toast-context';
import { responseError, userFacingError } from '../utils/userFacingError';
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  DialogToolbar,
  Input,
  Textarea,
} from '@open-design/components';
import {
  HDW_SHARE_LINK_API_PATH,
  hdwTaskShareLinkPath,
  type HdwShareLinkRevokeResponse,
  type WorkspaceCollabContext,
} from '@open-design/contracts';

import { useT } from '../i18n';
import { RemixIcon } from './RemixIcon';
import { PersonPicker, type Person } from './PersonPicker';
import { getStoredUserInfo } from '../auth/auth';
import { shareProjectToSharedSpace } from '../collab/shared-space-catalog';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { fetchHdwSharePublicBase } from '../lib/hdw-share';
import {
  ShareDialogFrame,
  ShareLinkPanel,
  ShareLinkRevokeConfirmation,
} from './ShareDialogParts';
import styles from './UnifiedShareDialog.module.css';

type ShareTab = 'community' | 'file' | 'link';

export type ShareVueCompileState =
  | 'checking'
  | 'uncompiled'
  | 'building'
  | 'ready'
  | 'stale'
  | 'failed';

interface CommunityPublishResult {
  pluginId: string;
  versionId: string;
  name: string;
  version: string;
  url: string;
}

interface UnifiedShareDialogProps {
  /** Local lesson only. All delivery actions end the simulation without publishing. */
  example?: { url: string; recipient: string; finish: () => void };
  portalHost?: HTMLElement | null;
  projectId: string;
  workspaceId: string;
  projectName: string;
  entryFile?: string | null;
  workspaceContext: WorkspaceCollabContext | null;
  canPublishToCommunity?: boolean;
  publishIdentity?: Pick<WorkspaceCollabContext, 'workspaceId' | 'workspaceMemberId'>;
  canShareFile?: boolean;
  canGenerateLink?: boolean;
  canRevokeLink?: boolean;
  /** Creators upload local changes; teammates share the published content. */
  publishBeforeGenerate?: boolean;
  /** Vue tasks must have a verified compiled artifact before sharing. */
  vueCompileRequired?: boolean;
  vueCompileState?: ShareVueCompileState;
  /** Whether a compiled output already exists, so an in-progress build does not block sharing. */
  vueArtifactPresent?: boolean;
  vueCompileDisabled?: boolean;
  onCompileArtifact?: () => Promise<void> | void;
  onShared?: () => void;
  onClose: () => void;
}

/**
 * Extract the public share URL from an HDW share-link API response.
 * Handles both the envelope shape `{ code, msg, data: { token, url } }`
 * and a direct `{ token, url }` payload. When only a token is returned,
 * constructs the viewer URL from the runtime-resolved HDW share base.
 */
function extractShareUrl(data: unknown, publicBase: string): string {
  if (!data || typeof data !== 'object') return '';
  const obj = data as Record<string, unknown>;
  // Envelope: { code: 0, data: { token, url } }
  const inner =
    obj.data && typeof obj.data === 'object'
      ? (obj.data as Record<string, unknown>)
      : obj;
  if (typeof inner.url === 'string' && inner.url.trim()) {
    return inner.url.trim();
  }
  const base = publicBase.trim().replace(/\/+$/, '');
  if (base && typeof inner.token === 'string' && inner.token.trim()) {
    return `${base}/hdw/share/${encodeURIComponent(inner.token.trim())}`;
  }
  return '';
}

export function UnifiedShareDialog({
  example,
  portalHost,
  projectId,
  workspaceId,
  projectName,
  entryFile,
  workspaceContext,
  publishIdentity,
  canPublishToCommunity = true,
  canShareFile = true,
  canGenerateLink = true,
  canRevokeLink = false,
  publishBeforeGenerate = true,
  vueCompileRequired = false,
  vueCompileState = 'ready',
  vueArtifactPresent = false,
  vueCompileDisabled = false,
  onCompileArtifact,
  onShared,
  onClose,
}: UnifiedShareDialogProps) {
  const t = useT();
  const effectiveWorkspaceId =
    workspaceContext?.workspaceId.trim() || workspaceId.trim();
  const [selectedTab, setActiveTab] = useState<ShareTab>(
    example ? 'link' : canPublishToCommunity ? 'community' : canShareFile ? 'file' : 'link',
  );
  const activeTab = selectedTab === 'community' && !canPublishToCommunity
    ? canShareFile ? 'file' : 'link'
    : selectedTab;
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [activeTab]);

  // Community publish state
  const [communityTitle, setCommunityTitle] = useState(projectName);
  const [communityDesc, setCommunityDesc] = useState('');
  const [publishing, setPublishing] = useState(false);

  const [publishResult, setPublishResult] = useState<CommunityPublishResult | null>(null);

  // Share link state
  const [shareLink, setShareLink] = useState(example?.url ?? '');
  const [linkLoading, setLinkLoading] = useState(false);
  const [linkGenerating, setLinkGenerating] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [linkRevoking, setLinkRevoking] = useState(false);
  const canRevoke = !example && canGenerateLink && canRevokeLink;
  const [sharingToTeam, setSharingToTeam] = useState(false);
  const [sharePublicBase, setSharePublicBase] = useState('');
  const [runtimeConfigLoading, setRuntimeConfigLoading] = useState(false);
  // "Compile" switches the gate to its busy state immediately; the compile
  // prompt request may still be in flight before daemon status reports building.
  const [vueCompileTriggered, setVueCompileTriggered] = useState(false);
  const [vueStaleShareConfirmed, setVueStaleShareConfirmed] = useState(false);
  useEffect(() => {
    if (vueCompileState === 'ready') {
      setVueCompileTriggered(false);
      setVueStaleShareConfirmed(false);
    }
    if (vueCompileState === 'building') setVueCompileTriggered(false);
    if (vueCompileState === 'uncompiled' || vueCompileState === 'failed') {
      setVueStaleShareConfirmed(false);
    }
  }, [vueCompileState]);
  const vueStaleShareView = vueCompileRequired && vueStaleShareConfirmed;
  const vueGateState = vueCompileRequired
    && !vueStaleShareView
    && vueCompileState !== 'ready'
    ? (vueCompileTriggered ? 'building' : vueCompileState)
    : null;
  const design = useCommunityDesignNotes(projectId, entryFile,
    !example && !vueGateState && canPublishToCommunity && activeTab === 'community' && !publishResult);
  const vueGateCompiling = vueGateState === 'building';
  const vueGateStale = vueGateState === 'stale';
  const vueGateSharePending = vueStaleShareView && vueCompileState !== 'ready';

  function handleCompileArtifact() {
    if (vueCompileDisabled || !onCompileArtifact) return;
    setVueCompileTriggered(true);
    try {
      void Promise.resolve(onCompileArtifact()).finally(() => {
        setVueCompileTriggered(false);
      });
    } catch {
      setVueCompileTriggered(false);
    }
  }

 // Share-to-person state (mirrors ShareToSharedSpaceDialog)
 const [shareRecipients, setShareRecipients] = useState<Person[]>([]);
 const [shareSubmitting, setShareSubmitting] = useState(false);
 const [shareError, setShareError] = useState<string | null>(null);
 const [shareSuccess, setShareSuccess] = useState(false);

 // Fetch share link when the link tab is activated
  useEffect(() => {
    if (example || activeTab !== 'link') return;
    let cancelled = false;
    const controller = new AbortController();
    setLinkLoading(true);
    setRuntimeConfigLoading(true);
    setSharePublicBase('');
    setShareLink('');

    void (async () => {
      try {
        const publicBase = await fetchHdwSharePublicBase(controller.signal);
        if (cancelled) return;
        setSharePublicBase(publicBase);

        const resp = await fetch(hdwTaskShareLinkPath(projectId, effectiveWorkspaceId, publicBase), {
          cache: 'no-store',
          headers: workspaceContext ? workspaceProjectHeaders(workspaceContext) : {},
          signal: controller.signal,
        });
        if (cancelled) return;
        // 404 and `{ code: 0, data: null }` both mean no share link yet.
        if (resp.status === 404) return;
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (!cancelled) setShareLink(extractShareUrl(data, publicBase));
      } catch {
        // Network/parse/config failure leaves the generate affordance visible.
      } finally {
        if (!cancelled) {
          setLinkLoading(false);
          setRuntimeConfigLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeTab, effectiveWorkspaceId, example, projectId, workspaceContext]);

  const canPublish = useMemo(
    () => communityTitle.trim().length > 0 && !publishing && !publishResult,
    [communityTitle, publishing, publishResult],
  );

  async function handlePublish() {
    if (!canPublishToCommunity || !canPublish) return;
    setPublishing(true);

    try {
      const headers = {
        'Content-Type': 'application/json',
        ...(workspaceContext && (!publishIdentity || workspaceContext.workspaceId === publishIdentity.workspaceId)
          ? workspaceProjectHeaders(workspaceContext) : {}),
        ...(publishIdentity ? {
          'x-od-workspace-id': publishIdentity.workspaceId,
          'x-od-workspace-member-id': publishIdentity.workspaceMemberId,
        } : {}),
      };
      const resp = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/publish-community`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            ...await communityCoverFields(projectId, entryFile, headers),
            title: communityTitle.trim(),
            description: communityDesc.trim(),
            ...design.selection,
            ...(entryFile ? { entryFile } : {}),
          }),
        },
      );
      const data = await resp.json();
      if (!resp.ok) {
        throw await responseError(resp, data);
      }
      setPublishResult(data as CommunityPublishResult);
      notifyToast({ message: t('feedback.published'), tone: 'success' });
    } catch (err) {
      notifyToast({ message: userFacingError(err, t, 'feedback.publishFailed', t('feedback.objectTemplate')), tone: 'error' });
    } finally {
      setPublishing(false);
    }
  }

 // Current user's email — used to exclude self from the recipient picker.
 const selfEmail = typeof getStoredUserInfo()?.email === 'string'
   ? getStoredUserInfo().email.trim().toLowerCase()
   : '';
 const excludeEmails = selfEmail ? [selfEmail] : [];

  async function handleShareSubmit() {
    if (!canShareFile || shareRecipients.length === 0 || shareSubmitting || shareSuccess) return;
   // Guard against self-share even if the picker somehow let one through.
   if (selfEmail && shareRecipients.some((p) => {
     const email = typeof p.email === 'string' ? p.email.trim().toLowerCase() : '';
     return email === selfEmail;
   })) {
     setShareError(t('sharedSpace.cannotShareToSelf'));
     return;
   }
   setShareSubmitting(true);
   setShareError(null);
   try {
     const result = await shareProjectToSharedSpace({
       projectId,
       homeWorkspaceId: workspaceId,
       recipients: shareRecipients
         .filter((p) => {
           const email = typeof p.email === 'string' ? p.email.trim() : '';
           return Boolean(email && email.includes('@'));
         })
         .map((p) => {
           // SSO username = email local-part
           const email = typeof p.email === 'string' ? p.email.trim() : '';
           const username = email.split('@')[0] || '';
           return {
             username,
             displayname: p.name,
           };
         }),
     });
     if (!result) {
       notifyToast({ message: t('sharedSpace.shareFailed'), tone: 'error' });
       return;
     }
      setShareSuccess(true);
      notifyToast({ message: t('sharedSpace.shareSuccess'), tone: 'success' });
      onShared?.();
      onClose();
   } catch {
     notifyToast({ message: t('sharedSpace.shareFailed'), tone: 'error' });
   } finally {
     setShareSubmitting(false);
   }
 }

 async function handleGenerateLink() {
   if (!canGenerateLink) return;

   setLinkGenerating(!workspaceContext || !publishBeforeGenerate);
   setSharingToTeam(Boolean(workspaceContext && publishBeforeGenerate));
   try {
      const publicBase = sharePublicBase || await fetchHdwSharePublicBase();
      setSharePublicBase(publicBase);

      if (workspaceContext && publishBeforeGenerate) {
        const syncResp = await fetch(
          `/api/projects/${encodeURIComponent(projectId)}/collab/sync-intent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...workspaceProjectHeaders(workspaceContext),
            },
            body: JSON.stringify({ event: 'project_team_share_requested' }),
          },
        );
        if (!syncResp.ok) throw await responseError(syncResp);
        const syncData = await syncResp.json() as { syncState?: unknown };
        if (syncData.syncState !== 'synced') {
          throw Object.assign(new Error('Team project upload was not confirmed'), {
            code: 'TEAM_PROJECT_PUBLISH_UNAVAILABLE',
          });
        }
        setSharingToTeam(false);
      }

      setLinkGenerating(true);
     const resp = await fetch(`${HDW_SHARE_LINK_API_PATH}/generate`, {
       method: 'POST',
       headers: {
         'Content-Type': 'application/json',
         ...(workspaceContext ? workspaceProjectHeaders(workspaceContext) : {}),
       },
       body: JSON.stringify({
         project_id: projectId,
         ...(effectiveWorkspaceId ? { workspace_id: effectiveWorkspaceId } : {}),
         public_base: publicBase,
       }),
     });
     const data = await resp.json();
     if (!resp.ok || (typeof data?.code === 'number' && data.code !== 0)) {
       throw await responseError(resp, data);
     }
     const url = extractShareUrl(data, publicBase);
     if (url) {
       setShareLink(url);
       notifyToast({ message: t('feedback.linkCreated'), tone: 'success' });
     } else {
       notifyToast({ message: t('feedback.linkFailed'), tone: 'error' });
     }
   } catch (err) {
     notifyToast({ message: userFacingError(err, t, 'feedback.linkFailed', t('feedback.objectProject')), tone: 'error' });
   } finally {
     setLinkGenerating(false);
     setSharingToTeam(false);
   }
 }

  async function handleRevokeLink() {
    if (!canRevoke || linkRevoking) return;
    setLinkRevoking(true);
    try {
      const response = await fetch(hdwTaskShareLinkPath(projectId, effectiveWorkspaceId), {
        method: 'DELETE',
        headers: workspaceContext ? workspaceProjectHeaders(workspaceContext) : {},
      });
      const payload = await response.json() as HdwShareLinkRevokeResponse;
      if (!response.ok || payload?.code !== 0 || payload.data?.deleted !== true) {
        throw new Error('Share link revocation failed');
      }
      setShareLink('');
      setConfirmRevoke(false);
      notifyToast({ message: t('share.linkRevoked'), tone: 'success' });
    } catch {
      notifyToast({ message: t('share.linkRevokeFailed'), tone: 'error' });
    } finally {
      setLinkRevoking(false);
    }
  }

  const tabs: { id: ShareTab; label: string; icon: string }[] = [
    ...(canPublishToCommunity
      ? [{ id: 'community' as const, label: t(example ? 'fileViewer.shareToCommunity' : 'share.tabCommunity'), icon: 'global-line' }]
      : []),
    ...(canShareFile
      ? [{ id: 'file' as const, label: t('share.tabFile'), icon: 'group-line' }]
      : []),
    { id: 'link', label: t('share.tabLink'), icon: 'link' },
  ];

 const footerActionLabel =
   activeTab === 'community'
     ? publishResult
       ? t('share.confirm')
       : publishing
         ? t('share.publishing')
         : t('share.publish')
   : activeTab === 'file'
     ? shareSuccess
       ? t('sharedSpace.shareSuccess')
       : shareSubmitting
         ? t('share.publishing')
         : t('sharedSpace.shareDialogSubmit')
    : activeTab === 'link'
      ? linkGenerating
        ? t('share.generating')
        : sharingToTeam
          ? t('share.sharingToTeam')
          : shareLink
            ? t('share.regenerateLink')
            : t('share.generateLink')
      : t('share.close');

const footerActionDisabled =
  activeTab === 'community'
    ? !canPublish
    : activeTab === 'file'
      ? (!example && shareRecipients.length === 0) || shareSubmitting || shareSuccess
      : activeTab === 'link'
        ? linkLoading || runtimeConfigLoading || linkGenerating || sharingToTeam
        : false;

 function handleFooterAction() {
   if (example) return example.finish();
   if (activeTab === 'community' && !publishResult) {
     void handlePublish();
   } else if (activeTab === 'file' && !shareSuccess) {
     void handleShareSubmit();
   } else if (activeTab === 'link') {
     void handleGenerateLink();
   } else {
     onClose();
   }
 }

  if (canRevoke && confirmRevoke) {
    return <ShareLinkRevokeConfirmation description={t('share.revokeLinkHint')}
      busy={linkRevoking} onCancel={() => setConfirmRevoke(false)} onConfirm={handleRevokeLink} />;
  }

  if (vueGateState) {
    const gateRebuild = vueGateCompiling && vueArtifactPresent;
    const gateFirstBuild = vueGateCompiling && !vueArtifactPresent;
    const gateNeedsCompile = vueGateState === 'uncompiled' || vueGateState === 'failed';
    const compileUnavailable = vueCompileDisabled || !onCompileArtifact;
    const shareAction = gateRebuild || vueGateStale
      ? {
          label: t('share.vueContinueShare'),
          disabled: vueGateCompiling,
          onClick: () => setVueStaleShareConfirmed(true),
        }
      : undefined;
    const compileSecondary = gateRebuild
      ? { label: t('share.vueRecompile'), disabled: true, onClick: handleCompileArtifact }
      : vueGateStale
        ? { label: t('share.vueUpdateCompile'), disabled: compileUnavailable, onClick: handleCompileArtifact }
        : undefined;
    const compilePrimary = gateNeedsCompile || gateFirstBuild
      ? { label: t('share.vueCompileAction'), disabled: gateFirstBuild || compileUnavailable, onClick: handleCompileArtifact }
      : undefined;

    return (
      <ShareDialogFrame
        portalHost={portalHost}
        title={t('share.dialogTitle', { name: projectName })}
        onClose={onClose}
        bodyRef={bodyRef}
        closeLabel={t('common.cancel')}
        secondaryAction={compileSecondary}
        action={shareAction ?? compilePrimary}
      >
        <div className={styles.vueCompilePanel}>
          <div
            className={`${styles.vueCompileIcon}${vueGateCompiling || vueGateState === 'checking' ? ` ${styles.vueCompileIconLoading}` : ''}`}
            aria-hidden="true"
          >
            <RemixIcon name="hammer-line" size={24} />
          </div>
          <p className={styles.vueCompileTitle}>
            {vueGateState === 'checking'
              ? t('share.vueCompileChecking')
              : vueGateCompiling
                ? t('share.vueCompilingTitle')
                : vueGateStale
                  ? t('share.vueStaleTitle')
                  : t('share.vueCompileRequiredTitle')}
          </p>
        </div>
      </ShareDialogFrame>
    );
  }

  return (
   <ShareDialogFrame
     portalHost={portalHost}
     title={t('share.dialogTitle', { name: projectName })}
     onClose={onClose}
     bodyRef={bodyRef}
     action={activeTab !== 'link' || (!example && canGenerateLink)
       ? { label: footerActionLabel, disabled: footerActionDisabled, onClick: handleFooterAction }
       : undefined}
     secondaryAction={vueGateSharePending
       ? {
           label: t('share.vueBackToCompile'),
           onClick: () => setVueStaleShareConfirmed(false),
         }
       : undefined}
     toolbar={<DialogToolbar className={styles.tabs} role="tablist" aria-label={t('share.tabLabel')}>
       {tabs.map((tab) => (
         <button
           key={tab.id}
           role="tab"
           aria-selected={activeTab === tab.id}
           className={`${styles.tab} ${activeTab === tab.id ? styles.tabActive : ''}`}
           onClick={() => setActiveTab(tab.id)}
         >
           <RemixIcon name={tab.icon} size={16} />
           <span>{tab.label}</span>
         </button>
       ))}
     </DialogToolbar>}
   >
       {activeTab === 'community' && (
         <div className={styles.communityPanel}>
           {publishResult ? (
             <div className={styles.publishSuccess}>
               <div className={styles.successIcon}>
                 <RemixIcon name="check-line" size={32} />
               </div>
               <p className={styles.successHeading}>{t('share.published')}</p>
               <p className={styles.successHint}>
                 {t('share.publishSuccessHint', { name: communityTitle.trim() })}
               </p>
               <a href="/square" className={styles.openInCommunity}>
                 {t('share.openInCommunity')}
                 <RemixIcon name="external-link-line" size={14} />
               </a>
             </div>
           ) : (
             <>
               <p className={styles.communityHint}>{t('share.communityHint')}</p>
               <label data-dialog-field="" className={styles.field}>
                 <span data-dialog-part="label" className={styles.fieldLabel}>
                   {t('share.communityTitle')}
                 </span>
                 <Input
                   value={communityTitle}
                   onChange={(e) => setCommunityTitle(e.target.value)}
                   placeholder={projectName}
                   className={styles.fieldInput}
                 />
               </label>
               <label data-dialog-field="" className={styles.field}>
                 <span data-dialog-part="label" className={styles.fieldLabel}>
                   {t('share.communityDesc')}
                 </span>
                 <Textarea
                   value={communityDesc}
                   onChange={(e) => setCommunityDesc(e.target.value)}
                   placeholder={t('share.communityDescPlaceholder')}
                   rows={3}
                   className={styles.fieldTextarea}
                 />
               </label>
               <CommunityDesignNotes notes={design} disabled={publishing}
                 labelProps={{ className: styles.fieldLabel, 'data-dialog-part': 'label' }} />
             </>
           )}
         </div>
       )}

       {activeTab === 'file' && (
         <div className={styles.sharePanel}>
           <p className={styles.shareHint}>{t('sharedSpace.shareDialogDesc')}</p>
           <label data-dialog-field="" className={styles.field}>
             <span data-dialog-part="label" className={styles.fieldLabel}>
               {t('sharedSpace.shareDialogRecipientLabel')}
             </span>
             {example ? <Input readOnly value={example.recipient} /> : <PersonPicker
               selected={shareRecipients}
               onChange={setShareRecipients}
               multiple
               placeholder={t('sharedSpace.shareDialogRecipientPlaceholder')}
               excludeEmails={excludeEmails}
             />}
           </label>
           {shareError && <p className={styles.error}>{shareError}</p>}
         </div>
       )}

       {activeTab === 'link' && (
         <ShareLinkPanel url={shareLink} hint={t(example ? 'vueGuide.demoLink' : 'share.linkHint')}
           simulateCopy={example?.finish}
           emptyHint={canGenerateLink ? t('share.generateLinkHint') : '暂无分享链接，请联系项目成员生成'}
           status={linkLoading ? 'querying' : sharingToTeam ? 'sharingToTeam' : linkGenerating ? 'generating' : undefined}
           onRevoke={canRevoke ? () => setConfirmRevoke(true) : undefined} />
       )}
   </ShareDialogFrame>
  );
}
