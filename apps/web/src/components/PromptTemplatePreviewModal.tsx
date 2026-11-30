import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { fetchPromptTemplate } from '../providers/registry';
import type {
  PromptTemplateDetail,
  PromptTemplateSummary,
} from '../types';
import { Icon } from './Icon';
import { PreviewHeader, PreviewHeaderButton } from './PreviewHeader';

interface Props {
  summary: PromptTemplateSummary;
  onClose: () => void;
}

// Modal preview for a curated prompt template. The summary payload from
// /api/prompt-templates carries enough to render the header (title,
// description, category, tags, attribution) and the preview asset; the
// prompt body is fetched lazily so the gallery list stays cheap.
export function PromptTemplatePreviewModal({ summary, onClose }: Props) {
  const t = useT();
  const [detail, setDetail] = useState<PromptTemplateDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Immersive fullscreen preview state. Layered ABOVE the modal so the
  // user can dive into the asset without losing the prompt context they
  // came from — closing the lightbox restores the modal underneath.
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setError(null);
    setCopied(false);
    setLightboxOpen(false);
    void fetchPromptTemplate(summary.surface, summary.id).then((d) => {
      if (cancelled) return;
      if (!d) {
        setError(t('promptTemplates.fetchError'));
        return;
      }
      setDetail(d);
    });
    return () => {
      cancelled = true;
    };
  }, [summary.id, summary.surface, t]);

  // Close on Escape — when the lightbox is open, ESC closes only the
  // lightbox (preserving the modal beneath); otherwise it closes the
  // modal itself. Mirrors the design-system preview modal's pattern so
  // the two gallery views feel consistent.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (lightboxOpen) {
        setLightboxOpen(false);
        return;
      }
      onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, lightboxOpen]);

  function handleCopy() {
    if (!detail) return;
    void navigator.clipboard.writeText(detail.prompt).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  }

  const sourceLabel = summary.source.author
    ? `${summary.source.author} · ${summary.source.repo}`
    : summary.source.repo;

  const hasAsset = !!(summary.previewVideoUrl || summary.previewImageUrl);
  const fullscreenLabel = t('promptTemplates.openFullscreen');
  const closeFullscreenLabel = t('promptTemplates.closeFullscreen');

  return (
    <>
    <div data-dialog-backdrop=""
      className="prompt-template-modal-backdrop"
      role="dialog"
      aria-modal="true"
    >
      <div data-dialog-surface="standard" className="prompt-template-modal">
        <PreviewHeader title={summary.title}>
          {hasAsset ? <PreviewHeaderButton icon="maximize" label={fullscreenLabel} onClick={() => setLightboxOpen(true)} /> : null}
          <PreviewHeaderButton icon="close" label={t('common.close')} onClick={onClose} />
        </PreviewHeader>
        <div className="prompt-template-modal-summary" data-dialog-part="description">{summary.summary}</div>
        <div className="prompt-template-modal-tags">
          <span className="prompt-template-category">{summary.category}</span>
          {(summary.tags ?? []).map((tag) => (
            <span key={tag} className="prompt-template-tag">
              {tag}
            </span>
          ))}
          {summary.model ? (
            <span className="prompt-template-model">
              {t('promptTemplates.modelHint', { model: summary.model })}
            </span>
          ) : null}
          {summary.aspect ? <span className="prompt-template-model">{summary.aspect}</span> : null}
        </div>
        <div data-dialog-part="body" className="prompt-template-modal-body">
          {hasAsset ? (
            <div className="prompt-template-modal-asset">
              {summary.previewVideoUrl ? (
                <video
                  src={summary.previewVideoUrl}
                  poster={summary.previewImageUrl}
                  controls
                  preload="none"
                  playsInline
                />
              ) : summary.previewImageUrl ? (
                // Image is click-to-expand — the whole thumbnail acts as
                // the trigger so it feels natural (cursor: zoom-in). The
                // floating pill below also opens fullscreen and is the
                // primary path for video previews where clicks land on
                // the native <video controls> instead.
                <button
                  type="button"
                  className="prompt-template-modal-asset-image-trigger"
                  onClick={() => setLightboxOpen(true)}
                  aria-label={fullscreenLabel}
                >
                  <img src={summary.previewImageUrl} alt={summary.title} loading="lazy" />
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="prompt-template-modal-prompt">
            <div className="prompt-template-modal-prompt-head">
              <span className="prompt-template-modal-prompt-label">
                {t('promptTemplates.promptLabel')}
              </span>
              <button type="button" className="ghost" onClick={handleCopy} disabled={!detail}>
                <Icon name="copy" size={14} />
                {copied ? t('promptTemplates.copyDone') : t('promptTemplates.copyPrompt')}
              </button>
            </div>
            <pre className="prompt-template-modal-prompt-body">
              {detail ? detail.prompt : error ? error : t('common.loading')}
            </pre>
          </div>
        </div>
        <footer data-dialog-part="footer" className="prompt-template-modal-foot">
          <span>
            {t('promptTemplates.sourcePrefix')} {sourceLabel} ·{' '}
            <span className="prompt-template-license">{summary.source.license}</span>
          </span>
          {summary.source.url ? (
            <a href={summary.source.url} target="_blank" rel="noopener noreferrer">
              {t('promptTemplates.openSource')}
            </a>
          ) : null}
        </footer>
      </div>
    </div>
    {lightboxOpen && hasAsset ? (
      // Immersive lightbox — full viewport, dark backdrop, centered
      // media. Rendered as a sibling of the modal backdrop; its explicit
      // close control dismisses only the lightbox, keeping the modal beneath.
      <div
        className="prompt-template-lightbox-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label={fullscreenLabel}
      >
        <PreviewHeader title={summary.title} className="prompt-template-lightbox-header">
          <PreviewHeaderButton icon="minimize" label={closeFullscreenLabel} onClick={() => setLightboxOpen(false)} />
        </PreviewHeader>
        {summary.previewVideoUrl ? (
          <video
            className="prompt-template-lightbox-media"
            src={summary.previewVideoUrl}
            poster={summary.previewImageUrl}
            controls
            autoPlay
            playsInline
          />
        ) : summary.previewImageUrl ? (
          <img
            className="prompt-template-lightbox-media"
            src={summary.previewImageUrl}
            alt={summary.title}
          />
        ) : null}
      </div>
    ) : null}
    </>
  );
}
