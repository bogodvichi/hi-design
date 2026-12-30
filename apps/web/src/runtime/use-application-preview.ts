import { useEffect, useRef, useState } from 'react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { renewProjectPreviewBaseScope } from '../providers/registry';
import { resolveApplicationPreview, type ApplicationPreviewResolution } from './powered-preview';

/** A lease follows the file revision, never the current editor mode. */
export function useApplicationPreview(input: {
  taskId: string;
  file: string;
  revision: string;
  assetVersion?: string | null;
  nestedSource?: string;
  authority?: string | null;
  enabled: boolean;
  classifying?: boolean;
  workspaceContext?: WorkspaceCollabContext | null;
  active: boolean;
}) {
  const { taskId, file, revision, assetVersion, authority, enabled, active, classifying = false, workspaceContext } = input;
  const { nestedSource } = input;
  const owner = `${taskId}\0${file}\0${authority ?? ''}\0${nestedSource === undefined ? 'application' : 'nested'}`;
  const identity = `${owner}\0${revision}\0${assetVersion ?? ''}`;
  const [state, setState] = useState<{ owner: string; identity: string; assetVersion?: string | null; result: ApplicationPreviewResolution } | null>(null);
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    if (!enabled || !active) return;
    let cancelled = false;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = (result: ApplicationPreviewResolution) => {
      if (cancelled) return;
      const next = { owner, identity, ...(assetVersion !== undefined ? { assetVersion } : {}), result };
      latest.current = next;
      setState(next);
      if (result.status === 'ready') {
        timer = setTimeout(() => void renew(result), Math.max(0, result.preview.expiresAt - Date.now() - 60_000));
      }
    };
    const resolve = async () => {
      const previous = latest.current;
      const preview = previous?.owner === owner && previous.result.status === 'ready' ? previous.result.preview : undefined;
      const result = await resolveApplicationPreview(taskId, file, preview, workspaceContext, controller.signal,
        nestedSource === undefined ? 'application' : { nestedSource });
      if (result.status === 'ready' && previous?.owner === owner && previous.result.status === 'ready') {
        const changedAssets = previous.assetVersion != null && assetVersion != null && previous.assetVersion !== assetVersion && !result.preview.compiled
          && previous.result.preview.source === result.preview.source;
        result.preview = { ...result.preview, assetRevision: (previous.result.preview.assetRevision ?? 0) + (changedAssets ? 1 : 0) };
      }
      if (result.status === 'failed' && result.retainPrevious && previous?.owner === owner && previous.result.status === 'ready') {
        publish({ ...previous.result, stale: true });
      } else publish(result);
    };
    const renew = async (result: Extract<ApplicationPreviewResolution, { status: 'ready' }>) => {
      const expiresAt = await renewProjectPreviewBaseScope(taskId, result.preview.scopeHref);
      if (cancelled) return;
      if (expiresAt === null) await resolve();
      else publish({ ...result, preview: { ...result.preview, expiresAt } });
    };
    const existing = latest.current;
    // File-list discovery can finish after transport classification. It does
    // not make an unsupported application transport available for this revision.
    if (existing?.owner === owner && existing.result.status === 'unsupported'
      && existing.identity.startsWith(`${owner}\0${revision}\0`)) return;
    if (existing?.identity === identity && existing.result.status === 'ready'
      && (nestedSource === undefined || existing.result.preview.source === nestedSource)) publish(existing.result);
    else void resolve();
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [active, assetVersion, enabled, file, identity, nestedSource, owner, revision, taskId, workspaceContext]);
  // Unsupported origin capability does not change with a file revision. Keep
  // the established legacy transport while the next revision is checked.
  if (!enabled && !(classifying && state?.owner === owner && state.result.status === 'ready')) return null;
  if (state?.owner === owner && state.result.status === 'ready') {
    return { ...state.result, refreshing: classifying || state.identity !== identity };
  }
  return state?.identity === identity || (state?.owner === owner && state.result.status === 'unsupported') ? state.result : null;
}
