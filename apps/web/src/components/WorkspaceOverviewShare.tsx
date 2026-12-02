import { Modal } from './Modal';
import { Button } from '@open-design/components';
import type { CollabMemberRole, WorkspaceOverviewShareLink } from '@open-design/contracts';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { RemixIcon } from './RemixIcon';
import { ShareDialogFrame, ShareLinkPanel } from './ShareDialogParts';
import { notifyToast } from './toast-context';
import { generateOverviewShare, loadOverviewShare, revokeOverviewShare } from './workspace-overview-api';
import headerStyles from './FileViewerPresentHeader.module.css';

export function WorkspaceOverviewShare({ workspaceId, workspaceName, role, portalHost }: {
  workspaceId: string;
  workspaceName: string;
  role?: CollabMemberRole;
  portalHost?: HTMLElement | null;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const canShare = role === 'owner' || role === 'admin' || role === 'member';
  const label = t('common.share');
  return <>
    <Button ref={trigger} variant="ghost" size="icon" className={portalHost ? `${headerStyles.icon} od-tooltip` : 'od-tooltip'} aria-label={label} title={label}
      data-tooltip={label} data-tooltip-placement="bottom" aria-disabled={!canShare}
      onClick={() => {
        if (canShare) setOpen(true);
        else notifyToast({ message: t('workspaceOverview.memberRequired'), tone: 'error' });
      }}>
      <RemixIcon name="share-forward-line" size={16} />
    </Button>
    {open && canShare && <ShareDialog workspaceId={workspaceId} workspaceName={workspaceName} canRevoke={role === 'owner'} portalHost={portalHost} onClose={() => {
      setOpen(false);
      trigger.current?.focus();
    }} />}
  </>;
}

function ShareDialog({ workspaceId, workspaceName, canRevoke, portalHost, onClose }: {
  workspaceId: string;
  workspaceName: string;
  canRevoke: boolean;
  portalHost?: HTMLElement | null;
  onClose: () => void;
}) {
  const t = useT();
  const [link, setLink] = useState<WorkspaceOverviewShareLink | null>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const confirming = canRevoke && confirmRevoke;

  useEffect(() => {
    const controller = new AbortController();
    void loadOverviewShare(workspaceId, controller.signal).then(result => {
      if (!controller.signal.aborted) setLink(result);
    }).catch(() => {
      if (!controller.signal.aborted) setLoadFailed(true);
    });
    return () => controller.abort();
  }, [workspaceId, retry]);

  async function generate() {
    setGenerating(true);
    try {
      setLink(await generateOverviewShare(workspaceId));
      notifyToast({ message: t('feedback.linkCreated'), tone: 'success' });
    } catch (error) {
      notifyToast({
        message: t(error instanceof Error && error.message === 'MEMBER_REQUIRED' ? 'workspaceOverview.memberRequired' : 'feedback.linkFailed'),
        tone: 'error',
      });
    } finally { setGenerating(false); }
  }

  async function revoke() {
    setRevoking(true);
    try {
      await revokeOverviewShare(workspaceId);
      setLink(null);
      setConfirmRevoke(false);
      notifyToast({ message: t('workspaceOverview.shareRevoked'), tone: 'success' });
    } catch {
      notifyToast({ message: t('workspaceOverview.shareRevokeFailed'), tone: 'error' });
    } finally { setRevoking(false); }
  }

  if (confirming) {
    return (
      <Modal
        alert
        title={t('workspaceOverview.revokeShare')}
        description={t('workspaceOverview.revokeShareHint')}
        cancelLabel={t('common.back')}
        confirmLabel={t('workspaceOverview.revokeShareAction')}
        busy={revoking}
        onCancel={() => setConfirmRevoke(false)}
        onConfirm={revoke}
      />
    );
  }

  const title = t('workspaceOverview.shareTitle', { name: workspaceName });
  const loading = link === undefined && !loadFailed;
  return (
    <ShareDialogFrame title={title} onClose={onClose} portalHost={portalHost}
      action={{
        label: t(generating ? 'share.generating' : loadFailed ? 'workspaceOverview.retry' : link ? 'share.regenerateLink' : 'share.generateLink'),
        disabled: loading || generating,
        onClick: () => {
          if (loadFailed) {
            setLoadFailed(false);
            setRetry(current => current + 1);
          } else {
            void generate();
          }
        },
      }}>
      <ShareLinkPanel url={link?.url} hint={t('workspaceOverview.shareHint')}
        status={loading ? 'querying' : generating ? 'generating' : undefined}
        error={loadFailed ? t('workspaceOverview.shareLoadFailed') : undefined}
        revokeAction={canRevoke ? {
          label: t('workspaceOverview.revokeShare'),
          onClick: () => setConfirmRevoke(true),
        } : undefined} />
    </ShareDialogFrame>
  );
}
