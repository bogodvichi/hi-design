import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, DialogBody, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@open-design/components';
import type { CommunityResourceMigrationPlan, CommunityResourceMigrationResult } from '@open-design/contracts';
import { useT } from '../i18n';
import { invalidateCommunitySkillCatalog } from '../runtime/community-skill-catalog';
import styles from './CommunityResourceMigration.module.css';

export function CommunityResourceMigration() {
  const t = useT();
  const titleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [plan, setPlan] = useState<CommunityResourceMigrationPlan | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'unavailable' | 'failed' | 'changed' | null>(null);
  const [completed, setCompleted] = useState<number | null>(null);
  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      const response = await fetch('/api/community/resource-migrations', { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      setPlan(await response.json());
      setError(null);
    } catch { setError('unavailable'); setPlan(null); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  function close() { setOpen(false); trigger.current?.focus(); }
  async function apply() {
    if (!plan || busy || error || !plan.readyCount) return;
    setBusy(true);
    try {
      const response = await fetch('/api/community/resource-migrations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ planId: plan.planId }),
      });
      if (!response.ok) { setError(response.status === 409 ? 'changed' : 'failed'); return; }
      const result = await response.json() as CommunityResourceMigrationResult;
      setCompleted(result.migratedCount);
      invalidateCommunitySkillCatalog();
      window.dispatchEvent(new CustomEvent('personal:skill-refresh'));
      window.dispatchEvent(new CustomEvent('personal:mcp-refresh'));
      await refresh();
      close();
    } catch { setError('failed'); }
    finally { setBusy(false); }
  }
  if (!error && !plan?.items.length && completed === null) return null;
  return <>
    <div className={styles.notice}>
      <span role="status">{error ? t(`communityMigration.${error}`) : completed !== null
        ? t('communityMigration.success', { count: completed })
        : t('communityMigration.summary', { ready: plan!.readyCount, blocked: plan!.blockedCount })}</span>
      {plan?.items.length ? <Button ref={trigger} variant="link-text" onClick={() => setOpen(true)}>{t('communityMigration.preview')}</Button> : null}
      <Button variant="link-text" disabled={busy} onClick={() => void refresh()}>{t('communityMigration.refresh')}</Button>
    </div>
    {open && <Dialog className={styles.dialog} ariaLabelledBy={titleId} onClose={busy ? undefined : close} closeOnEscape>
      <DialogHeader><DialogTitle id={titleId}>{t('communityMigration.title')}</DialogTitle></DialogHeader>
      <DialogBody>
        <DialogDescription>{t('communityMigration.description')}</DialogDescription>
        {error && <p role="alert">{t(`communityMigration.${error}`)}</p>}
        <table className={styles.table}>
          <thead><tr>{(['resource', 'creator', 'department', 'status'] as const).map(key => <th key={key} scope="col">{t(`communityMigration.${key}`)}</th>)}</tr></thead>
          <tbody>{plan?.items.map(item => <tr key={item.resourceId}>
            <td>{item.kind === 'skill' ? 'Skill' : 'MCP'} · {item.title}</td>
            <td>{item.ownerUsername || '—'}</td><td>{item.department?.name || '—'}</td>
            <td>{item.reason ? t(`communityMigration.${item.reason}`) : t('communityMigration.ready')}</td>
          </tr>)}</tbody>
        </table>
      </DialogBody>
      <DialogFooter className={styles.actions}>
        <Button disabled={busy} onClick={() => void refresh()}>{t('communityMigration.refresh')}</Button>
        <Button disabled={busy} onClick={close}>{t('common.cancel')}</Button>
        <Button variant="primary" autoFocus disabled={busy || !!error || !plan?.readyCount} onClick={() => void apply()}>{t(busy ? 'communityMigration.busy' : 'communityMigration.apply')}</Button>
      </DialogFooter>
    </Dialog>}
  </>;
}
