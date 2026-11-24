import { useEffect, useRef, useState } from 'react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { getStoredUsername } from '../auth/auth';
import { projectRawUrl } from '../providers/registry';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { useT } from '../i18n';
import { notifyToast } from './toast-context';
import { WorkspaceLibraryDialog, type LibraryAction } from './WorkspaceLibraryDialogs';
import { LIBRARY_MAX_BYTES, readLibrarySession, writeLibrarySession } from './workspace-library-model';

/** Project-task shortcuts share the library's dialogs and account-scoped UI cache. */
export function useWorkspaceLibraryCapture(context: WorkspaceCollabContext | null, source?: { taskId: string; conversationId: string }) {
  const t = useT();
  const account = getStoredUsername();
  const scope = JSON.stringify([account ?? '', context?.workspaceId]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [capture, setCapture] = useState<{ scope: string; action: LibraryAction } | null>(null);
  const [importing, setImporting] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const available = Boolean(account && context?.workspaceType === 'team' && context.memberStatus === 'active' && context.lifecycleState === 'active' && ['owner', 'admin', 'member'].includes(context.role));
  useEffect(() => {
    setCapture(null);
    setImporting(false);
    return () => controller.current?.abort();
  }, [scope, source?.taskId, source?.conversationId]);

  async function importTaskFiles(taskId: string, names: string[]) {
    if (!available || !context || importing || !names.length) return;
    const report = (message: string) => notifyToast({ key: `workspace-library:${scope}`, message, tone: 'error' });
    const request = new AbortController();
    controller.current = request;
    setImporting(true);
    try {
      const files = await Promise.all(names.map(async name => {
        const response = await fetch(projectRawUrl(taskId, name, context), { headers: workspaceProjectHeaders(context), signal: request.signal });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        return new File([blob], name.split('/').pop() || name, { type: blob.type });
      }));
      if (request.signal.aborted || currentScope.current !== scope) return;
      if (files.some(file => file.size > LIBRARY_MAX_BYTES)) { report(t('workspaceLibrary.issue.sizeLimit')); return; }
      setCapture({ scope, action: { kind: 'upload', files } });
    } catch {
      if (!request.signal.aborted && currentScope.current === scope) report(t('workspaceLibrary.issue.read'));
    } finally {
      if (currentScope.current === scope) setImporting(false);
    }
  }

  return {
    available,
    importing,
    importTaskFiles,
    createRevision: () => { if (available) setCapture({ scope, action: { kind: 'revision', source } }); },
    dialog: available && context && capture?.scope === scope ? <WorkspaceLibraryDialog
      action={capture.action}
      items={readLibrarySession(scope)}
      parentId={null}
      ownerId={context.workspaceMemberId}
      displayName={context.displayName?.trim() || account || ''}
      workspaceId={context.workspaceId}
      workspaceContext={context}
      onClose={() => setCapture(null)}
      onCommit={(items, message) => {
        if (currentScope.current !== scope) return;
        writeLibrarySession(scope, items);
        setCapture(null);
        notifyToast({ key: `workspace-library:${scope}`, message, tone: 'success' });
      }}
    /> : null,
  };
}
