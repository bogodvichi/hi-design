import type { SourceChange, SourceEdit } from './source-edit-plan';

export type SourceEditRequest =
  | { kind: 'ranges'; source: string; changes: SourceChange[] }
  | { kind: 'diff'; source: string; after: string };

let worker: Worker | undefined;
let nextRequestId = 0;

/** Large source indexing and diff computation run outside the interface thread. */
export function requestSourceEdits(request: SourceEditRequest): Promise<SourceEdit[] | null> {
  if (typeof Worker === 'undefined') return Promise.resolve(null);
  try {
    worker ??= new Worker(new URL('./source-edit.worker.ts', import.meta.url));
  } catch {
    return Promise.resolve(null);
  }
  const target = worker;
  const id = ++nextRequestId;
  return new Promise((resolve) => {
    function finish(edits: SourceEdit[] | null) {
      clearTimeout(timer);
      target.removeEventListener('message', onMessage);
      target.removeEventListener('error', onFailure);
      resolve(edits);
    }
    function onMessage(event: MessageEvent<{ id: number; edits: SourceEdit[] | null }>) {
      if (event.data.id === id) finish(event.data.edits);
    }
    function onFailure() {
      if (worker === target) {
        target.terminate();
        worker = undefined;
      }
      finish(null);
    }
    const timer = setTimeout(onFailure, 5000);
    target.addEventListener('message', onMessage);
    target.addEventListener('error', onFailure);
    try {
      target.postMessage({ id, request });
    } catch {
      onFailure();
    }
  });
}
