import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, ViewModeSwitch } from '@open-design/components';
import type { ChatActionCard } from '@open-design/contracts';
import { useProjectCollabContext } from '../collab/collab-context';
import { useT } from '../i18n';
import { copyToClipboard } from '../lib/copy-to-clipboard';
import { fetchProjectFileText, fetchProjectHtmlPreviewStatus } from '../providers/registry';
import { RemixIcon } from './RemixIcon';
import styles from './HtmlDeliveryPreview.module.css';
import toolbar from './FileViewerToolbar.module.css';

export interface HtmlDeliveryActions {
  send?: (prompt: string, actionCard?: ChatActionCard) => Promise<boolean>;
  disabled: boolean;
}

type Check = 'pending' | 'failed' | 'ready' | 'module' | 'path' | { missing: string };

interface Props {
  projectId: string;
  name: string;
  revision: string;
  active: boolean;
  viewerOnly: boolean;
  actions: HtmlDeliveryActions;
  children: ReactNode;
}

export function HtmlDeliveryPreview({ projectId, name, revision, active, viewerOnly, actions, children }: Props) {
  const t = useT();
  const { workspaceContext } = useProjectCollabContext();
  const scope = useRef(workspaceContext);
  scope.current = workspaceContext;
  const [check, setCheck] = useState<Check>('pending');
  const [retry, setRetry] = useState(0);
  const [mode, setMode] = useState<'preview' | 'source'>('preview');
  const [source, setSource] = useState<string | null | undefined>();
  const checkedRevision = useRef<string | null>(null);

  useEffect(() => {
    if (!active || checkedRevision.current === revision) return;
    const controller = new AbortController();
    // Do not tear down an already mounted editor on a transient check failure.
    const failed = () => setCheck(previous => previous === 'ready' ? previous : 'failed');
    const timer = setTimeout(() => {
      controller.abort();
      failed();
    }, 12_000);
    void fetchProjectHtmlPreviewStatus(projectId, [name], {
      workspaceContext: scope.current, signal: controller.signal, checkAssets: true,
    }).then(({ status, moduleHtml, missingAsset }) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      const missing = missingAsset?.[name];
      if (typeof status[name] !== 'boolean') return failed();
      checkedRevision.current = revision;
      if (status[name]) setCheck('ready');
      else if (missing) setCheck({ missing });
      else setCheck(moduleHtml[name] ? 'module' : 'path');
    });
    return () => { clearTimeout(timer); controller.abort(); };
  }, [projectId, name, active, revision, retry]);

  useEffect(() => {
    if (!active || viewerOnly || mode !== 'source' || check === 'ready') return;
    const controller = new AbortController();
    setSource(undefined);
    void fetchProjectFileText(projectId, name, {
      cache: 'no-store', signal: controller.signal, workspaceContext: scope.current,
    }).then(text => { if (!controller.signal.aborted) setSource(text); });
    return () => controller.abort();
  }, [projectId, name, active, viewerOnly, mode, revision, check]);

  if (check === 'ready') return <>{children}</>;
  const reason = typeof check === 'object'
    ? t('htmlDelivery.missing', { file: name, asset: check.missing })
    : check === 'module' ? t('htmlDelivery.module', { file: name }) : t('htmlDelivery.path', { file: name });
  return (
    <div className="viewer html-viewer">
      <div className={`viewer-toolbar ${toolbar.toolbar}`}>
        <div className="viewer-toolbar-left">
          <ViewModeSwitch label={t('fileViewer.viewMode')} value={mode} onChange={setMode}
            options={[
              { value: 'preview', label: t('fileViewer.preview'), icon: <RemixIcon name="eye-line" size={14} /> },
              { value: 'source', label: t('fileViewer.source'), icon: <RemixIcon name="code-s-slash-line" size={14} />, disabled: viewerOnly },
            ]} />
        </div>
      </div>
      <div className="viewer-body">
        {mode === 'source' && !viewerOnly ? (
          <pre className="viewer-source">{source === undefined ? t('fileViewer.loading') : source ?? t('fileViewer.previewUnavailable')}</pre>
        ) : check === 'pending' ? (
          <div className="viewer-empty" aria-busy="true">{t('fileViewer.loading')}</div>
        ) : check === 'failed' ? (
          <div className={styles.surface}>
            <div className={styles.retry} role="alert">
              {t('htmlDelivery.unavailable')}
              <Button variant="ghost" onClick={() => { setCheck('pending'); setRetry(n => n + 1); }}>{t('preview.retry')}</Button>
            </div>
          </div>
        ) : null}
        {check !== 'failed' && check !== 'pending' && (
          <DeliveryCard name={name} reason={reason} actions={actions} hidden={mode === 'source' && !viewerOnly} />
        )}
      </div>
    </div>
  );
}

function DeliveryCard({ name, reason, actions, hidden }: { name: string; reason: string; actions: HtmlDeliveryActions; hidden: boolean }) {
  const t = useT();
  const prompt = t('htmlDelivery.prompt', { file: name });
  const [sendState, setSendState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');
  const [copied, setCopied] = useState<boolean | null>(null);
  const sending = useRef(false);
  const send = async () => {
    if (!actions.send || actions.disabled || sending.current) return;
    sending.current = true;
    setSendState('sending');
    try {
      if (await actions.send(prompt)) {
        setSendState('sent');
        return;
      }
    } catch { /* Keep a rejected request retryable. */ }
    sending.current = false;
    setSendState('error');
  };
  const sent = sendState === 'sent';
  if (hidden) return null;
  return (
    <div className={styles.surface}>
      <section className={styles.card} data-testid="html-delivery-card">
        <div className={styles.heading}>
          <span className={styles.icon}><RemixIcon name="file-code-line" size={20} /></span>
          <h3>{t('htmlDelivery.title')}</h3>
        </div>
        <p className={styles.reason}>{reason}</p>
        <div className={styles.prompt}>
          <div className={styles.label}>
            <RemixIcon name="sparkling-line" size={15} />{t('htmlDelivery.recommendation')}
          </div>
          <p>{prompt}</p>
        </div>
        <div className={styles.actions}>
          <Button variant="ghost" onClick={async () => setCopied(await copyToClipboard(prompt))}>
            <RemixIcon name={copied ? 'check-line' : 'file-copy-line'} />
            {t(copied ? 'htmlDelivery.copied' : 'htmlDelivery.copy')}
          </Button>
          {actions.send && <Button variant="primary" disabled={actions.disabled || sent || sendState === 'sending'} onClick={send}>
            <RemixIcon name={sent ? 'check-line' : 'send-plane-line'} />
            {t(sent ? 'htmlDelivery.sent' : sendState === 'sending' ? 'htmlDelivery.sending'
              : sendState === 'error' ? 'htmlDelivery.retrySend' : 'htmlDelivery.send')}
          </Button>}
        </div>
        <div role="status" className={styles.message}>
          {copied === false ? t('htmlDelivery.copyFailed') : sendState === 'error'
            ? t('htmlDelivery.rejected') : !actions.send ? t('htmlDelivery.readonly') : null}
        </div>
      </section>
    </div>
  );
}
