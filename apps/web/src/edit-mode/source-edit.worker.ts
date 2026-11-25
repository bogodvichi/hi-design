import { buildSourceRangeEdits } from './source-edit-plan';
import type { SourceEditRequest } from './source-edit-worker-client';
import { boundedTextEdits } from '../runtime/bounded-text-edits';

self.addEventListener('message', (event: MessageEvent<{ id: number; request: SourceEditRequest }>) => {
  const { id, request } = event.data;
  try {
    const edits = request.kind === 'ranges'
      ? buildSourceRangeEdits(request.source, request.changes)
      : boundedTextEdits(request.source, request.after);
    self.postMessage({ id, edits });
  } catch {
    self.postMessage({ id, edits: null });
  }
});
