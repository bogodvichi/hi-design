import { responseError, userFacingError } from '../utils/userFacingError';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icon';
import { notifyToast } from './toast-context';
import { useT } from '../i18n';
import { useCommunityWorkspaceContext } from '../collab/useCommunityWorkspaceContext';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import type { McpTransport } from '@open-design/contracts';
import type { InstallCloudMcpRequest } from '@open-design/contracts';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { McpConfigForm, type McpConfigSelection } from './McpConfigForm';
import styles from './PersonalResourceView.module.css';

interface Props {
  open: boolean;
  onClose: () => void;
  scope?: string;
  /** Fires with the freshly created MCP template's id/label/transport so
   *  the caller can insert a MentionNode into the chat composer. */
  onAdded?: (mcp: { id: string; label: string; transport: McpTransport }) => void;
}

export function AddMcpDialog({ open, onClose, scope, onAdded, workspaceContext: overrideContext }: Props & { workspaceContext?: WorkspaceCollabContext | null }) {
  const t = useT();
  const pendingProbe = useRef<AbortController | null>(null);
  useEffect(() => () => pendingProbe.current?.abort(), []);
  const [savedTemplate, setSavedTemplate] = useState<{ id?: string; resourceId?: string; label?: string; transport?: string } | null>(null);
  const { context: hookContext } = useCommunityWorkspaceContext();
  const workspaceContext = overrideContext ?? hookContext;

  const confirmRef = useRef<{ canConfirm: boolean; onConfirm: () => void }>({
    canConfirm: false,
    onConfirm: () => {},
  });
  const [canConfirm, setCanConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setBusy(false);
      setSavedTemplate(null);
      setCanConfirm(false);
    }
    return () => pendingProbe.current?.abort();
  }, [open]);

  function closeDialog() {
    if (busy) return;
    onClose();
  }

  async function handleSubmit(selection: McpConfigSelection) {
    if (busy || !workspaceContext) return;
    const trimmedLabel = selection.label.trim();
    if (!trimmedLabel) return;

    setBusy(true);
    const controller = new AbortController();
    pendingProbe.current = controller;
    let sourceSaved = savedTemplate !== null;
    try {
      let parsedConfig: Record<string, unknown> = {};
      try {
        parsedConfig = JSON.parse(selection.config) as Record<string, unknown>;
     } catch {
       notifyToast({ message: t('personalScope.mcpFormJsonInvalid'), tone: 'error' });
       setBusy(false);
        return;
      }

      const rawType = parsedConfig.type as string | undefined;
      const transport = rawType === 'sse' || rawType === 'http' ? rawType : 'stdio';
      const submitHeaders = workspaceProjectHeaders(workspaceContext);
      let tpl = savedTemplate;
      if (!tpl) {
      // Check for duplicate label via dedicated cloud check endpoint.
      try {
        const headers = workspaceContext
          ? workspaceProjectHeaders(workspaceContext)
          : {};
        const checkRes = await fetch(
          `/api/workspace/mcp/cloud/check?label=${encodeURIComponent(trimmedLabel)}`,
          { cache: 'no-store', headers, signal: controller.signal },
        );
        if (checkRes.ok) {
          const checkBody = await checkRes.json();
         if (checkBody.exists) {
           notifyToast({ message: t('personalScope.mcpDuplicateLabel'), tone: 'error' });
           setBusy(false);
            return;
          }
        }
      } catch {
        // If the check fails, proceed and let the server reject.
      }

      controller.signal.throwIfAborted();
      const template: Record<string, unknown> = {
        label: trimmedLabel,
        description: selection.description.trim(),
        transport,
        category: 'utilities',
      };

      if (transport === 'stdio') {
        template.command = (parsedConfig.command as string) ?? '';
        const argArr = Array.isArray(parsedConfig.args) ? parsedConfig.args as string[] : [];
        if (argArr.length > 0) template.args = argArr;
        const envFields = parsedConfig.env
          ? Object.entries(parsedConfig.env as Record<string, string>).map(([key, value]) => ({
              key,
              label: key,
              required: false,
              placeholder: value,
              secret: false,
            }))
          : [];
        if (envFields.length > 0) template.envFields = envFields;
      } else {
        template.url = (parsedConfig.url as string) ?? '';
        const headerFields = parsedConfig.headers
          ? Object.entries(parsedConfig.headers as Record<string, string>).map(([key, value]) => ({
              key,
              label: key,
              required: false,
              placeholder: value,
              secret: false,
            }))
          : [];
        if (headerFields.length > 0) template.headerFields = headerFields;
      }

      const res = await fetch('/api/workspace/mcp/cloud', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...submitHeaders,
        },
        body: JSON.stringify({ template, ...(scope ? { scope } : {}) }),
      });

      if (!res.ok) {
        throw await responseError(res);
      }

       const data = await res.json().catch(() => null) as {
         template?: { id?: string; resourceId?: string; label?: string; transport?: string };
       } | null;
       tpl = data?.template ?? null;
       controller.signal.throwIfAborted();
       if (tpl?.resourceId) { setSavedTemplate(tpl); sourceSaved = true; }
      }
       // Cloud creation alone does not connect the MCP to the local runtime.
       // The server ID returned by install is the one the composer can use.
       if (!tpl?.resourceId || !workspaceContext) {
         window.dispatchEvent(new CustomEvent('personal:mcp-refresh'));
         throw new Error('MCP 已保存，但无法自动连接；请在个人所有列表中手动连接。');
       }
       const installRes = await fetch(
         `/api/workspace/mcp/cloud/${encodeURIComponent(tpl.resourceId)}/install?home_workspace_id=${encodeURIComponent(workspaceContext.workspaceId)}`,
         { method: 'POST', headers: { ...submitHeaders, 'Content-Type': 'application/json' }, signal: controller.signal,
           body: JSON.stringify({ credentials: {
             ...(parsedConfig.env ? { env: parsedConfig.env as Record<string, string> } : {}),
             ...(parsedConfig.headers ? { headers: parsedConfig.headers as Record<string, string> } : {}),
           } } satisfies InstallCloudMcpRequest),
         },
       );
       const installed = await installRes.json().catch(() => ({})) as { installed?: boolean; serverId?: string; message?: string; error?: string };
       controller.signal.throwIfAborted();
       window.dispatchEvent(new CustomEvent('personal:mcp-refresh'));
       if (!installRes.ok || installed.installed !== true || !installed.serverId) {
         throw new Error(`MCP 已保存，但自动连接失败：${installed.message || installed.error || '请在个人所有列表中手动连接'}`);
       }
       const server = {
         id: installed.serverId,
         label: tpl.label ?? tpl.id ?? installed.serverId,
         transport: (tpl.transport === 'sse' || tpl.transport === 'http' ? tpl.transport : 'stdio') as McpTransport,
       };
       onAdded?.(server);
       notifyToast({ message: t('feedback.connected'), tone: 'success' });
       onClose();
    } catch (err: any) {
      if (controller.signal.aborted) return;
      notifyToast({
        message: sourceSaved ? t('mcpConnection.savedConnectFailed') : userFacingError(err, t, 'feedback.saveFailed', t('feedback.objectMcp')),
        tone: 'error',
      });
    } finally {
      setBusy(false);
    }
  }

  const dialog = open ? createPortal(
    <div data-dialog-backdrop="" className={styles.backdrop} role="presentation">
      <section
        data-dialog-surface="standard"
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('personalScope.addMcp')}
        onClick={(event) => event.stopPropagation()}
      >
        <header data-dialog-part="header" className={styles.dialogHeader}>
          <div className={styles.headerText}>
            <h2 data-dialog-part="title" className={styles.dialogTitle}>
              {t('personalScope.addMcp')}
            </h2>
            <p data-dialog-part="description" className={styles.dialogSubtitle}>
              {t('personalScope.addMcpSubtitle')}
            </p>
          </div>
          <button
            data-dialog-part="close"
            type="button"
            className={styles.closeBtn}
            aria-label={t('pluginsView.createClose')}
            onClick={closeDialog}
            disabled={busy}
          >
            <Icon name="close" size={17} aria-hidden />
          </button>
        </header>
        <div data-dialog-part="body" className={styles.dialogBody}>
          <fieldset className={styles.savedMcpFields} disabled={busy || savedTemplate !== null}><McpConfigForm
            confirmRef={confirmRef}
            onCanConfirmChange={setCanConfirm}
            onSubmit={(selection) => void handleSubmit(selection)}
          /></fieldset>
        </div>

        <footer data-dialog-part="footer" className={styles.dialogFooter}>
          <button type="button" className={styles.cancelBtn} onClick={closeDialog} disabled={busy}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={styles.primaryBtn}
            disabled={busy || !canConfirm}
            onClick={() => confirmRef.current.onConfirm()}
          >
            {busy ? t('personalScope.mcpFormSubmitting') : t('personalScope.mcpConfirmAdd')}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  ) : null;

  return <>{dialog}</>;
}
