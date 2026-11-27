import { useEffect, useRef, useState } from 'react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { getStoredUsername } from '../auth/auth';
import { projectRawUrl } from '../providers/registry';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { useT } from '../i18n';
import { notifyToast } from './toast-context';
import { WorkspaceLibraryDialog, type LibraryAction } from './WorkspaceLibraryDialogs';
import { loadWorkspaceLibrary, saveWorkspaceLibrary } from './workspace-library-api';
import { LIBRARY_MAX_BYTES, readLibrarySession, writeLibrarySession, type WorkspaceLibraryItem } from './workspace-library-model';

/** Project-task shortcuts share the library's dialogs and account-scoped UI cache. */
export function useWorkspaceLibraryCapture(context: WorkspaceCollabContext | null, source?: { taskId: string; conversationId: string }) {
  const t = useT();
  const account = getStoredUsername();
  const scope = JSON.stringify([account ?? '', context?.workspaceId]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const [capture, setCapture] = useState<{
    scope: string;
    action: LibraryAction;
    library?: { items: WorkspaceLibraryItem[]; signal: AbortSignal };
  } | null>(null);
  const [importing, setImporting] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const available = Boolean(account && context?.workspaceType === 'team' && context.memberStatus === 'active' && context.lifecycleState === 'active' && ['owner', 'admin', 'member'].includes(context.role));
  useEffect(() => {
    setCapture(null);
    setImporting(false);
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
  }, [scope, available, context?.workspaceMemberId, source?.taskId, source?.conversationId]);

  async function importTaskFiles(taskId: string, names: string[]) {
    if (!available || !context || importing || !names.length) return;
    const report = (message: string) => notifyToast({ key: `workspace-library:${scope}`, message, tone: 'error' });
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setImporting(true);
    try {
      const headers = workspaceProjectHeaders(context);
      const [files, items] = await Promise.all([
        Promise.all(names.map(async name => {
          // The library stores one file per material, so bundle task-local HTML dependencies before upload.
          const response = /\.html?$/i.test(name)
            ? await fetch(`/api/projects/${encodeURIComponent(taskId)}/export/html`, {
                method: 'POST',
                headers: { ...headers, 'content-type': 'application/json' },
                body: JSON.stringify({ fileName: name }),
                signal: request.signal,
              })
            : await fetch(projectRawUrl(taskId, name, context), { headers, signal: request.signal });
          if (!response.ok) throw new Error();
          const blob = await response.blob();
          return new File([blob], name.split('/').pop() || name, { type: blob.type });
        })),
        loadWorkspaceLibrary(context.workspaceId, '', request.signal),
      ]);
      if (request.signal.aborted || currentScope.current !== scope) return;
      if (files.reduce((total, file) => total + file.size, 0) > LIBRARY_MAX_BYTES) { report(t('workspaceLibrary.issue.sizeLimit')); return; }
      setCapture({ scope, action: { kind: 'upload', files }, library: { items, signal: request.signal } });
    } catch {
      if (!request.signal.aborted && currentScope.current === scope) report(t('workspaceLibrary.requestFailed'));
      request.abort();
    } finally {
      if (controller.current === request && currentScope.current === scope) setImporting(false);
    }
  }

  const library = capture?.library;
  const items = library?.items ?? readLibrarySession(scope);
  return {
    available,
    importing,
    importTaskFiles,
    createRevision: () => { if (available) setCapture({ scope, action: { kind: 'revision', source } }); },
    dialog: available && context && capture?.scope === scope ? <WorkspaceLibraryDialog
      action={capture.action}
      items={items}
      ownerId={context.workspaceMemberId}
      displayName={context.displayName?.trim() || account || ''}
      workspaceId={context.workspaceId}
      workspaceContext={context}
      onClose={() => setCapture(null)}
      onCommit={async (next, message) => {
        if (currentScope.current !== scope || library?.signal.aborted) return;
        const result = library ? await saveWorkspaceLibrary(context.workspaceId, library.items, next) : undefined;
        if (currentScope.current !== scope || library?.signal.aborted) return result;
        writeLibrarySession(scope, result?.items ?? next);
        if (library && result?.results.some(item => !item.ok)) {
          setCapture(current => current === capture ? { ...capture, library: { ...library, items: result.items } } : current);
          return result;
        }
        setCapture(current => current === capture ? null : current);
        notifyToast({ key: `workspace-library:${scope}`, message, tone: 'success' });
        return result;
      }}
    /> : null,
  };
}
