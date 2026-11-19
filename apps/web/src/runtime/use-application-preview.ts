import { useEffect, useRef, useState } from 'react';
import { renewProjectPreviewBaseScope } from '../providers/registry';
import { resolveApplicationPreview, type ApplicationPreviewResolution } from './powered-preview';

/** A lease follows the file revision, never the current editor mode. */
export function useApplicationPreview(input: {
  taskId: string;
  file: string;
  revision: string;
  authority?: string | null;
  enabled: boolean;
  active: boolean;
}) {
  const { taskId, file, revision, authority, enabled, active } = input;
  const owner = `${taskId}\0${file}\0${authority ?? ''}`;
  const identity = `${owner}\0${revision}`;
  const [state, setState] = useState<{ owner: string; identity: string; result: ApplicationPreviewResolution } | null>(null);
  const latest = useRef(state);
  latest.current = state;
  useEffect(() => {
    if (!enabled || !active) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const publish = (result: ApplicationPreviewResolution) => {
      if (cancelled) return;
      const next = { owner, identity, result };
      latest.current = next;
      setState(next);
      if (result.status === 'ready') {
        timer = setTimeout(() => void renew(result), Math.max(0, result.preview.expiresAt - Date.now() - 60_000));
      }
    };
    const resolve = async () => {
      const previous = latest.current;
      publish(await resolveApplicationPreview(taskId, file,
        previous?.owner === owner && previous.result.status === 'ready' ? previous.result.preview : undefined));
    };
    const renew = async (result: Extract<ApplicationPreviewResolution, { status: 'ready' }>) => {
      const expiresAt = await renewProjectPreviewBaseScope(taskId, result.preview.scopeHref);
      if (cancelled) return;
      if (expiresAt === null) await resolve();
      else publish({ ...result, preview: { ...result.preview, expiresAt } });
    };
    const existing = latest.current;
    if (existing?.identity === identity && existing.result.status === 'ready') publish(existing.result);
    else void resolve();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [active, enabled, file, identity, owner, taskId]);
  // Unsupported origin capability does not change with a file revision. Keep
  // the established legacy transport while the next revision is checked.
  if (!enabled) return null;
  if (state?.owner === owner && state.result.status === 'ready') {
    return { ...state.result, refreshing: state.identity !== identity };
  }
  return state?.identity === identity || (state?.owner === owner && state.result.status === 'unsupported') ? state.result : null;
}
