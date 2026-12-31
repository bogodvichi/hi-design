import { CommunityModelContext } from '../state/community-model';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { Button, Textarea } from '@open-design/components';
import { communityDesignHeadings } from '@open-design/contracts';
import type {
  CommunityDesignCancelRequest, CommunityDesignModel, CommunityDesignRequest, CommunityDesignResponse, CommunityDesignSelection, StagedCommunityDesignRequest,
} from '@open-design/contracts';
import { useI18n, useT } from '../i18n';
import { readZipEntries } from '../runtime/zip-reader';
import { Modal } from './Modal';
import styles from './CommunityDesignNotes.module.css';

type Staged = { kind: 'zip'; file: File } | { kind: 'folder' | 'files'; files: { path: string; file: File }[] };
type Source = string | Staged | null;

async function stagedInput(source: Staged, request: CommunityDesignRequest): Promise<StagedCommunityDesignRequest> {
  const files = source.kind === 'zip'
    ? Array.from(await readZipEntries(source.file), ([path, bytes]) => ({ path, file: new Blob([bytes.slice()]) }))
    : source.files;
  const candidates = files.filter(({ path }) => !/(^|[/\\])(?:\.|node_modules[/\\]|__MACOSX[/\\])/i.test(path));
  const sources = [];
  for (const { path, file } of candidates
    .filter(({ path }) => /\.(html?|css|scss|vue|svelte|tsx|jsx|md|txt)$/i.test(path))
    .sort((a, b) => Number(/index\.html?$/i.test(b.path)) - Number(/index\.html?$/i.test(a.path)))
    .slice(0, 5)) {
    sources.push({ name: path.split(/[/\\]/).pop()!, text: await file.slice(0, 16000).text() });
  }
  const picture = candidates.find(({ path, file }) => /\.(png|jpe?g|webp)$/i.test(path) && file.size < 3_000_000
    && (!sources.length || /(?:cover|preview|screenshot)\./i.test(path)));
  const image = picture && await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.onerror = reject;
    reader.readAsDataURL(picture.file);
  });
  return { ...request, sources, ...(image ? { image } : {}) };
}

type Draft = {
  source: Source;
  entry?: string;
  text: string;
  edited: boolean;
  pending?: string;
  controller?: AbortController;
  failed?: 'designFailed' | 'designUnavailable' | 'designTruncated';
  model?: CommunityDesignModel;
};

export function useCommunityDesignNotes(source: Source, entryFile?: string | null, enabled = true) {
  const { locale } = useI18n();
  const headings = communityDesignHeadings(locale);
  const outline = headings.join('\n\n\n') + '\n';
  const model = useContext(CommunityModelContext);
  const modelKey = JSON.stringify(model);
  const entry = entryFile || undefined;
  const [draft, setDraft] = useState<Draft>({ source: null, text: '', edited: false });
  const [revision, setRevision] = useState(0);
  const current = draft.source === source && draft.entry === entry ? draft : undefined;
  const started = useRef<{ source: Source; entry?: string; revision: number; modelKey: string } | null>(null);

  useEffect(() => {
    const previous = started.current;
    if (!source) {
      started.current = null;
      setDraft(old => old.source === null ? old : { source: null, text: '', edited: false });
      return;
    }
    if (!enabled || (previous?.source === source && previous.entry === entry && previous.revision === revision && (previous.modelKey === modelKey || draft.edited))) return;
    started.current = { source, entry, revision, modelKey };
    const analysisId = crypto.randomUUID();
    const controller = new AbortController();
    setDraft(old => ({
      source, entry, model, pending: analysisId, controller,
      edited: old.source === source && old.entry === entry && old.edited,
      text: old.source === source && old.entry === entry ? old.text : '',
    }));
    // Keep the request alive on dialog close. Publishing can already be using its ID.
    void (async () => {
      const request: CommunityDesignRequest = { ...model, analysisId, entryFile: entry, locale };
      const url = typeof source === 'string'
        ? `/api/projects/${encodeURIComponent(source)}/community-design`
        : '/api/community/design-analysis';
      const body = typeof source === 'string' ? request : await stagedInput(source, request);
      if (controller.signal.aborted) return;
      const response = await fetch(url, {
        signal: controller.signal,
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error?.message ?? 'Design analysis failed');
      }
      const { designNotes } = await response.json() as CommunityDesignResponse;
      if (!designNotes?.trim()) throw new Error('Empty design notes');
      setDraft(old => old.pending === analysisId ? { source, entry, text: designNotes, edited: false } : old);
    })().catch(error => {
      if (controller.signal.aborted) return;
      const failed = error?.message === 'Design model unavailable' ? 'designUnavailable'
        : error?.message === 'Design output truncated' ? 'designTruncated' : 'designFailed';
      setDraft(old => old.pending === analysisId
        ? { source, entry, text: old.text, failed, edited: Boolean(old.text) } : old);
    });
  }, [source, entry, enabled, revision, locale, model, modelKey, draft.edited]);

  const text = current?.text.trim() ?? '';
  const notesText = text.split('\n').some(line => line.trim() && !headings.includes(line.trim())) ? text : '';
  const selection: CommunityDesignSelection = current?.pending
    ? { ...current.model, designAnalysisId: current.pending, ...(notesText ? { designNotesFallback: notesText } : {}) }
    : current && (current.edited || current.text) ? { designNotes: notesText } : {};
  return {
    selection, draft: current, headings, outline, notesText,
    edit: (text: string) => setDraft({ source, entry, text, edited: true }),
    cancel: () => {
      if (!current?.pending) return;
      current.controller?.abort();
      setDraft({ source, entry, text: current.text, edited: current.edited });
      // The web proxy may keep the upstream connection open after fetch aborts.
      const body: CommunityDesignCancelRequest = { analysisId: current.pending };
      void fetch('/api/community/design-analysis/cancel', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      }).catch(() => { /* Local edits are independent of daemon availability. */ });
    },
    regenerate: () => setRevision(n => n + 1),
  };
}

export function CommunityDesignNotes({ notes, disabled, labelProps }: {
  labelProps: { className: string | undefined; 'data-dialog-part'?: 'label' };
  notes: ReturnType<typeof useCommunityDesignNotes>;
  disabled?: boolean;
}) {
  const t = useT();
  const id = useId();
  const [previewOutline, setPreviewOutline] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { draft } = notes;
  if (!draft?.source) return null;
  const busy = Boolean(draft.pending);
  const hint = busy ? t('publishDialog.designBusyHint')
    : draft.failed === 'designFailed' ? t('publishDialog.designFailureHint')
    : draft.failed ? t(`publishDialog.${draft.failed}`) : undefined;
  return (
    <div className={styles.field} data-dialog-field="">
      <div className={styles.header}>
        <label htmlFor={id} {...labelProps}>{t('publishDialog.designNotes')}</label>
        <span role="status" id={id + '-status'} className={styles.status}>
          {hint && (
            <span className={`od-tooltip ${styles.badge}`} data-state={busy ? 'busy' : 'failed'}
              data-tooltip={hint} tabIndex={0} aria-description={hint}>
              {busy ? t('publishDialog.designBusy') : t('publishDialog.designFailed')}
            </span>
          )}
        </span>
        <Button variant="link-text" type="button" disabled={disabled}
          onClick={() => {
            if (busy) notes.cancel();
            else if (draft.edited && notes.notesText) setConfirm(true);
            else notes.regenerate();
          }}>
          {busy ? t('publishDialog.designCancel') : t('publishDialog.designRetry')}
        </Button>
      </div>
      <Textarea id={id} readOnly={busy} aria-busy={busy} aria-describedby={id + '-status'}
        value={!busy && previewOutline && !draft.text ? notes.outline : draft.text} disabled={disabled} rows={5} maxLength={8000}
        className={styles.notes} placeholder={notes.headings.join('\n')}
        onFocus={event => {
          if (busy || draft.text) return;
          const field = event.currentTarget;
          setPreviewOutline(true);
          requestAnimationFrame(() => {
            if (field.ownerDocument.activeElement !== field || field.value !== notes.outline) return;
            const start = notes.headings[0]!.length + 1;
            field.setSelectionRange(start, start);
            field.scrollTop = 0;
          });
        }}
        onBlur={() => setPreviewOutline(false)}
        onChange={event => {
          if (busy) return;
          setPreviewOutline(false);
          notes.edit(event.target.value);
        }} />
      {confirm && <Modal alert title={t('publishDialog.designConfirm')} description={t('publishDialog.designWarning')}
        cancelLabel={t('common.cancel')} confirmLabel={t('publishDialog.designRetry')}
        onCancel={() => setConfirm(false)} onConfirm={() => { setConfirm(false); notes.regenerate(); }} />}
    </div>
  );
}
