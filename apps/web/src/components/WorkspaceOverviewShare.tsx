import { Button, Dialog, DialogBody, DialogDescription, DialogFooter } from '@open-design/components';
import type { CollabMemberRole, WorkspaceOverviewShareLink } from '@open-design/contracts';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../i18n';
import { RemixIcon } from './RemixIcon';
import { ShareDialogHeader, ShareLinkPanel } from './ShareDialogParts';
import { notifyToast } from './toast-context';
import { generateOverviewShare, loadOverviewShare, revokeOverviewShare } from './workspace-overview-api';
import styles from './UnifiedShareDialog.module.css';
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
    <Button ref={trigger} variant="ghost" size="icon" className={portalHost ? headerStyles.icon : 'od-tooltip'} aria-label={label} title={label}
      data-tooltip={label} data-tooltip-placement="bottom" aria-disabled={!canShare}
      onClick={() => {
        if (canShare) setOpen(true);
        else notifyToast({ message: t('workspaceOverview.memberRequired'), tone: 'error' });
      }}>
      <RemixIcon name="share-forward-line" size={16} />
    </Button>
    {open && canShare && <ShareDialog workspaceId={workspaceId} workspaceName={workspaceName} portalHost={portalHost} canRevoke={role === 'owner'} onClose={() => {
      setOpen(false);
      trigger.current?.focus();
    }} />}
  </>;
}

function ShareDialog({ workspaceId, workspaceName, canRevoke, onClose, portalHost }: {
  workspaceId: string;
  workspaceName: string;
  canRevoke: boolean;
  onClose: () => void;
  portalHost?: HTMLElement | null;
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

  const title = confirming ? t('workspaceOverview.revokeShare') : t('workspaceOverview.shareTitle', { name: workspaceName });
  const close = confirming ? () => setConfirmRevoke(false) : onClose;
  const loading = link === undefined && !loadFailed;
  return createPortal(
    <Dialog ariaLabel={title} role={confirming ? 'alertdialog' : 'dialog'} closeOnEscape={!revoking}
      onClose={close} className={styles.dialog} backdropClassName={styles.backdrop}>
      <ShareDialogHeader title={title} onClose={close} closeDisabled={revoking} />
      <DialogBody className={styles.body}>
        {confirming ? <DialogDescription>{t('workspaceOverview.revokeShareHint')}</DialogDescription>
          : <ShareLinkPanel url={link?.url} hint={t('workspaceOverview.shareHint')} emptyHint={t('share.generateLinkHint')}
            status={loading ? 'querying' : generating ? 'generating' : undefined}
            error={loadFailed ? t('workspaceOverview.shareLoadFailed') : undefined} />}
      </DialogBody>
      <DialogFooter className={styles.footer}>
        {confirming ? <>
          <Button key="cancel" className={styles.footerSecondary} autoFocus disabled={revoking} onClick={close}>{t('common.cancel')}</Button>
          <Button className={styles.footerAction} disabled={revoking} onClick={() => void revoke()}>{t('workspaceOverview.revokeShare')}</Button>
        </> : <>
          <Button key="close" className={styles.footerSecondary} autoFocus onClick={close}>{t('share.close')}</Button>
          {link && canRevoke && <Button className={styles.footerSecondary} disabled={generating} onClick={() => setConfirmRevoke(true)}>{t('workspaceOverview.revokeShare')}</Button>}
          {loadFailed
            ? <Button className={styles.footerAction} onClick={() => { setLoadFailed(false); setRetry(current => current + 1); }}>{t('workspaceOverview.retry')}</Button>
            : <Button className={styles.footerAction} disabled={loading || generating} onClick={() => void generate()}>
              {t(generating ? 'share.generating' : link ? 'share.regenerateLink' : 'share.generateLink')}
            </Button>}
        </>}
      </DialogFooter>
    </Dialog>,
    portalHost ?? document.body,
  );
}
