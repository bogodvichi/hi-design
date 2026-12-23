import { Button } from '@open-design/components';
import type { ManualEditSaveState } from '../edit-mode/use-manual-edit-autosave';
import panelStyles from './ManualEditPanel.module.css';
import toolbarStyles from './FileViewerToolbar.module.css';
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ProjectDesignTokenSuggestion, ProjectDesignTokenSuggestionProp } from '../providers/registry';
import { useT } from '../i18n';
import { INTERACTION_STATES, MANUAL_EDIT_STYLE_PROPS, type ManualEditBridgeMessage, type InteractionState, emptyManualEditStyles, type ManualEditHistoryEntry, type ManualEditPatch, type ManualEditStyles, type ManualEditTarget } from '../edit-mode/types';
import { Icon } from './Icon';
import { manualEditInspectorStyleValue, mergeManualEditInspectorStyles } from '../edit-mode/inspector-styles';
import { interactionRules } from '../edit-mode/interaction-styles';
import { ManualEditSelect } from './ManualEditSelect';
import { ManualEditControls } from './ManualEditControls';
import { UnitRow, VariableButton, stripPxUnit } from './ManualEditFields';
import { ColorRow, PaintPreview } from './ManualEditColor';
import { parseGradient } from '../edit-mode/fill';
import type { SaveVariable } from './ManualEditVariables';
import { boundVariable, type EditVariable } from '../edit-mode/variables';

export interface ManualEditDraft {
  text: string;
  href: string;
  src: string;
  alt: string;
  styles: ManualEditStyles;
  attributesText: string;
  outerHtml: string;
  fullSource: string;
}

export function emptyManualEditDraft(source = ''): ManualEditDraft {
  return {
    text: '', href: '', src: '', alt: '',
    styles: emptyManualEditStyles(),
    attributesText: '{}', outerHtml: '', fullSource: source,
  };
}

export function ManualEditPanel({
  selectedTarget,
  frame,
  fileVariables = [],
  pageName = '',
  history,
  onSaveVariable,
  onUseHistory,
  draft,
  error,
  canUndo,
  canRedo,
  historyPending = false,
  onUndo,
  onRedo,
  busy,
  onDraftChange,
  onStyleChange,
  onInteractionStyle,
  onFlushPaint,
  onInvalidStyle,
  onError,
  onRetrySave,
  saveState = 'saved',
  onExit,
  onApplyPatch,
  onPickImage,
  tokenSuggestions,
  tokenSuggestionsLoading = false,
  onApplyTokenSuggestion,
  onInspectValueSelect,
  pageStylesEnabled = true,
  draftSourceSync = false,
  draftedEditId,
}: {
  targets: ManualEditTarget[];
  frame?: React.RefObject<HTMLIFrameElement | null>;
  draftSourceSync?: boolean;
  draftedEditId?: string | null;
  fileVariables?: EditVariable[];
  pageName?: string;
  onSaveVariable?: SaveVariable;
  onUseHistory?: () => Promise<boolean | 'empty'>;
  selectedTarget: ManualEditTarget | null;
  draft: ManualEditDraft;
  history: ManualEditHistoryEntry[];
  error: string | null;
  canUndo: boolean;
  canRedo: boolean;
  historyPending?: boolean;
  busy?: boolean;
  pageStylesEnabled?: boolean;
  onSelectTarget: (target: ManualEditTarget) => void;
  onDraftChange: (draft: ManualEditDraft) => void;
  onStyleChange?: (id: string, styles: Partial<ManualEditStyles>, label: string) => void;
  onFlushPaint?: () => void;
  onInteractionStyle?: (patch: Extract<ManualEditPatch, { kind: 'set-style' }>, label: string) => void;
  onInvalidStyle?: (id: string, keys: Array<keyof ManualEditStyles>, state?: InteractionState) => void;
  onApplyPatch: (patch: ManualEditPatch, label: string) => void;
  onPickImage?: (file: File) => Promise<string | null>;
  tokenSuggestions?: ProjectDesignTokenSuggestion[];
  tokenSuggestionsLoading?: boolean;
  onApplyTokenSuggestion?: (prop: keyof ManualEditStyles, value: string) => void;
  onInspectValueSelect?: (prop: ProjectDesignTokenSuggestionProp, value: string) => void;
  onError: (message: string) => void;
  onClearSelection: () => void;
  onExit?: () => void;
  onRetrySave: () => void;
  saveState?: ManualEditSaveState;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const t = useT();
  const [historyFeedback, setHistoryFeedback] = useState<boolean | 'empty' | null>(null);
  const [preparingHistory, setPreparingHistory] = useState(false);
  const historyAction = draftSourceSync ? 'manualEdit.sourceSync.draft' : 'manualEdit.copyHistory';
  async function handleHistory() {
    if (!onUseHistory || preparingHistory) return;
    setPreparingHistory(true);
    try {
      setHistoryFeedback(await onUseHistory());
    } catch {
      setHistoryFeedback(false);
    } finally {
      setPreparingHistory(false);
    }
  }
  useEffect(() => {
    if (historyFeedback === null) return;
    const timer = setTimeout(() => setHistoryFeedback(null), 2200);
    return () => clearTimeout(timer);
  }, [historyFeedback]);
  const feedback = historyFeedback === null ? null
    : historyFeedback === 'empty' ? t('manualEdit.sourceSync.empty')
    : draftSourceSync ? (historyFeedback ? null : t('manualEdit.sourceSync.failed'))
    : t(historyFeedback ? 'manualEdit.historyCopied' : 'manualEdit.historyCopyFailed');
  const saveStatus = error || saveState === 'error' ? 'error' : busy ? 'saving' : saveState;
  const saveLabel = draftSourceSync && saveStatus === 'saved'
    ? (history.length ? t('manualEdit.sourceSync.saved') : '')
    : t(`manualEdit.autosave.${saveStatus}`);
  const notice = !history.length || saveStatus === 'error' ? 'notice'
    : saveStatus === 'saved' && history[0]?.id === draftedEditId ? 'drafted' : 'edited';
  const [uploadingImage, setUploadingImage] = useState(false);
  const selectedTargetRef = useRef<ManualEditTarget | null>(selectedTarget);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const targetForInspector = selectedTarget;
  const panelTitle = targetForInspector ? readableManualEditTargetName(targetForInspector) : t('manualEdit.fallbackTitle');

  type StateMessage = Extract<ManualEditBridgeMessage, { type: 'od-edit-interaction' }>;
  const [session, setSession] = useState<StateMessage | null>(null);
  const targetId = selectedTarget?.id;
  useLayoutEffect(() => {
    setSession(null);
    if (!targetId || !frame) return;
    function receive(event: MessageEvent<ManualEditBridgeMessage>) {
      const data = event.data;
      if (!frame?.current?.contentWindow || event.source !== frame.current.contentWindow
        || data?.type !== 'od-edit-interaction' || data.id !== targetId || !Array.isArray(data.states)) return;
      if (!data.states.length) { setSession(null); return; }
      if (!data.interaction || !data.styles || !data.states.every(name => INTERACTION_STATES.some(s => s === name))) return;
      setSession({ ...data, styles: mergeManualEditInspectorStyles({}, data.styles) });
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [frame, targetId]);
  const active = session?.id === targetId ? session : null;
  const fieldStyles = active?.styles ?? draft.styles;
  function updateFields(styles: ManualEditStyles) {
    if (active) setSession({ ...active, styles });
    else onDraftChange({ ...draft, styles });
  }
  useLayoutEffect(() => {
    const previous = selectedTargetRef.current;
    selectedTargetRef.current = selectedTarget;
    if (!selectedTarget || !previous || previous === selectedTarget || previous.id !== selectedTarget.id) return;
    // Let layout and theme changes refresh the inspector without replacing an
    // authored unit, an in-progress edit, or an unsaved draft.
    const next = { ...fieldStyles };
    let changed = false;
    for (const key of MANUAL_EDIT_STYLE_PROPS) {
      const before = previous.styles[key];
      const after = selectedTarget.styles[key];
      if (!after || before === after) continue;
      if (key !== 'width' && key !== 'height' && key !== 'backgroundImage' && !boundVariable(before) && !boundVariable(after)) continue;
      if (fieldStyles[key] === manualEditInspectorStyleValue(key, before)) {
        next[key] = manualEditInspectorStyleValue(key, after);
        changed = true;
      }
    }
    if (changed) updateFields(next);
  });
  function saveStyles(id: string, styles: Partial<ManualEditStyles>, label: string) {
    if (!active) return onStyleChange?.(id, styles, label);
    const interaction = active.interaction;
    const rules = interactionRules(interaction, styles);
    if (!rules) return onError(t('feedback.styleInvalid'));
    const before = Object.fromEntries((Object.keys(styles) as Array<keyof ManualEditStyles>).map(key => [key, fieldStyles[key]]));
    frame?.current?.contentWindow?.postMessage({ type: 'od-edit-state-preview', id, scope: interaction.scope, rules }, '*');
    onInteractionStyle?.({ id, kind: 'set-style', styles, interaction, before }, label + ' · ' + interaction.state);
  }
  const stateSelect = active && (
    <span className={panelStyles.stateSelect}>
      <ManualEditSelect inline aria-label={t('manualEdit.state.interactionState')} value={active.interaction.state}
        onChange={event => {
          onError('');
          frame?.current?.contentWindow?.postMessage({ type: 'od-edit-state-request', id: targetId, state: event.currentTarget.value }, '*');
        }}>
        <option value="normal">{t('manualEdit.state.normal')}</option>
        {active.states.map(name => <option key={name} value={name}>{t(`manualEdit.state.${name}` as const)}</option>)}
      </ManualEditSelect>
    </span>
  );

  const changeTargetStyle = (key: keyof ManualEditStyles, value: string) => {
    updateFields({ ...fieldStyles, [key]: value });
    if (!targetForInspector) return;
    const normalized = normalizeManualEditStyles({ [key]: value }, {
      layoutEnabled: targetForInspector.isLayoutContainer,
    });
    if (!normalized.ok) {
      onError(t('feedback.styleInvalid'));
      if (active) onInvalidStyle?.(targetForInspector.id, [key], active.interaction.state);
      else onInvalidStyle?.(targetForInspector.id, [key]);
      return;
    }
    onError('');
    saveStyles(targetForInspector.id, normalized.styles, `Style: ${targetForInspector.label}`);
  };

  const applyTargetStyles = (styles: Partial<ManualEditStyles>, label: string) => {
    if (!targetForInspector) return;
    const normalized = normalizeManualEditStyles(styles, {
      layoutEnabled: targetForInspector.isLayoutContainer,
    });
    if (!normalized.ok) {
      onError(t('feedback.styleInvalid'));
      const keys = Object.keys(styles) as Array<keyof ManualEditStyles>;
      if (active) onInvalidStyle?.(targetForInspector.id, keys, active.interaction.state);
      else onInvalidStyle?.(targetForInspector.id, keys);
      return;
    }
    onError('');
    updateFields({ ...fieldStyles, ...normalized.styles });
    saveStyles(targetForInspector.id, normalized.styles, label);
  };

  return (
    <aside className={`manual-edit-right ${panelStyles.panel}`}>
      <PaintPreview.Provider value={{
        key: JSON.stringify([targetId, active?.interaction.state]),
        flush: onFlushPaint,
        preview: styles => frame?.current?.contentWindow?.postMessage({
          type: 'od-edit-preview-style', id: targetId ?? '__body__', paint: true, styles,
        }, '*'),
      }}>
      <ManualEditControls frame={frame} id={selectedTarget?.id ?? ''} files={fileVariables} styles={fieldStyles}
        pageName={pageName} source={draft.fullSource} onSave={onSaveVariable} busy={busy}
        onApply={values => {
          if (!selectedTarget) return;
          // Choices are validated against the CSS property in the picker. Keep
          // the original unit or variable name instead of coercing it to px.
          const width = values.borderTopWidth;
          const patch = width === undefined ? values
            : { ...values, borderRightWidth: width, borderBottomWidth: width, borderLeftWidth: width };
          updateFields({ ...fieldStyles, ...patch });
          onError('');
          saveStyles(selectedTarget.id, patch, 'Style: ' + selectedTarget.label);
        }}>
        {(layers, configuration) => <section className={`manual-edit-modal cc-panel ${panelStyles.surface}`}>
        {draftSourceSync && (
          <div className={panelStyles.sourceSyncNotice} data-testid="manual-edit-source-sync-notice"
            data-state={notice} role="status">
            <Icon name={notice === 'edited' ? 'alert-triangle' : 'info'} size={14} />
            <span>{t(`manualEdit.sourceSync.${notice}`)}</span>
          </div>
        )}
        {configuration ?? <>
        <div className="manual-edit-titlebar">
          <span title={panelTitle}>{panelTitle}</span>
          {layers}
          {onExit ? (
            <button
              type="button"
              className="manual-edit-titlebar-close"
              aria-label={t('manualEdit.closePanel')}
              title={t('manualEdit.closePanel')}
              onClick={onExit}
            >
              <Icon name="close" size={14} />
            </button>
          ) : null}
        </div>
        <div className="manual-edit-scroll">
          {targetForInspector ? (
            <>
              <ContentInspector
                target={targetForInspector}
                draft={draft}
                onDraftChange={onDraftChange}
              />
              <StyleInspector
                target={targetForInspector}
                styles={fieldStyles}
                stateSelect={stateSelect}
                onChange={changeTargetStyle}
                onApply={(styles) => applyTargetStyles(styles, `Style: ${targetForInspector.label}`)}
                showReferences={tokenSuggestions !== undefined || !!onInspectValueSelect || tokenSuggestionsLoading}
                tokenSuggestions={tokenSuggestions}
                tokenSuggestionsLoading={tokenSuggestionsLoading}
                onApplyTokenSuggestion={onApplyTokenSuggestion}
                onInspectValueSelect={onInspectValueSelect}
              />
            </>
          ) : !targetForInspector ? (
            <PageInspector
              enabled={pageStylesEnabled}
              onStyleChange={(styles) => {
                const normalized = normalizeManualEditStyles(styles, { layoutEnabled: true });
                if (!normalized.ok) {
                  onError(t('feedback.styleInvalid'));
                  onInvalidStyle?.('__body__', Object.keys(styles) as Array<keyof ManualEditStyles>);
                  return;
                }
                onError('');
                onStyleChange?.('__body__', normalized.styles, 'Page styles');
              }}
            />
          ) : null}

          {targetForInspector?.kind === 'image' && onPickImage ? (
            <div className="cc-section">
              <header className="cc-section-head">{t('manualEdit.sectionImage')}</header>
              <div className="cc-section-body">
                <button
                  type="button"
                  className="cc-action-btn"
                  disabled={uploadingImage}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {uploadingImage ? t('manualEdit.uploadingImage') : t('manualEdit.uploadImage')}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={async (e) => {
                    const file = e.currentTarget.files?.[0];
                    if (!file) return;
                    e.currentTarget.value = '';
                    setUploadingImage(true);
                    try {
                      const src = await onPickImage(file);
                      if (src) {
                        const activeTargetId = selectedTargetRef.current?.id ?? targetForInspector.id;
                        onApplyPatch(
                          { id: activeTargetId, kind: 'set-image', src, alt: draft.alt },
                          t('manualEdit.uploadImage'),
                        );
                      } else {
                        onError(t('manualEdit.uploadImageFailed'));
                      }
                    } finally {
                      setUploadingImage(false);
                    }
                  }}
                />
              </div>
            </div>
          ) : null}
        </div>

        </>}
        <div className="manual-edit-footer">
          <div className="manual-edit-footer-actions" data-chat-action={draftSourceSync || undefined}
            data-retry={saveState === 'error' || undefined}>
            <div className="manual-edit-footer-left">
              {!configuration && targetForInspector ? (
                <button
                  type="button"
                  className="manual-edit-delete-btn"
                  aria-label={t('manualEdit.deleteElement')}
                  title={t('manualEdit.deleteElement')}
                  disabled={busy}
                  onClick={() => {
                    onApplyPatch(
                      { id: targetForInspector.id, kind: 'remove-element' },
                      t('manualEdit.deleteElement'),
                    );
                  }}
                >
                  <Icon name="trash" size={14} />
                </button>
              ) : null}
            </div>
            <div className="manual-edit-footer-right">
              <span className={panelStyles.saveState} role="status" aria-live="polite">
                {feedback ?? saveLabel}
              </span>
              {saveState === 'error' && draftSourceSync ? (
                <Button variant="ghost" size="icon" className={panelStyles.historyButton}
                  disabled={busy} onClick={onRetrySave}
                  aria-label={t('manualEdit.autosave.retry')} title={t('manualEdit.autosave.retry')}>
                  <Icon name="refresh" size={14} />
                </Button>
              ) : saveState === 'error' ? (
                <Button variant="subtle" disabled={busy} onClick={onRetrySave}>
                  {t('manualEdit.autosave.retry')}
                </Button>
              ) : null}
              <Button variant="ghost" size="icon" className={panelStyles.historyButton}
                disabled={(busy && !historyPending) || !canUndo} onClick={onUndo}
                aria-label={t('manualEdit.undo')} title={t('manualEdit.undo')}>
                <Icon name="undo" size={14} />
              </Button>
              <Button variant="ghost" size="icon" className={panelStyles.historyButton}
                disabled={(busy && !historyPending) || !canRedo} onClick={onRedo}
                aria-label={t('manualEdit.redo')} title={t('manualEdit.redo')}>
                <Icon name="redo" size={14} />
              </Button>
              {onUseHistory && <Button
                variant={draftSourceSync ? 'primary' : 'ghost'}
                size={draftSourceSync ? 'default' : 'icon'}
                className={draftSourceSync ? `${toolbarStyles.primary} ${panelStyles.sendToChat}` : panelStyles.historyButton}
                disabled={busy || preparingHistory || (!history.length && saveState === 'saved')}
                aria-label={t(historyAction)} title={t(history.length || saveState !== 'saved' ? historyAction : 'manualEdit.emptyHistory')}
                onClick={() => { void handleHistory(); }}>
                <Icon name={historyFeedback === true ? 'check' : draftSourceSync ? 'chat-ai' : 'copy'} size={draftSourceSync ? 16 : 14} />
                {draftSourceSync && t(historyAction)}
              </Button>}
            </div>
          </div>

          {error ? <div className="manual-edit-error">{error}</div> : null}
        </div>
      </section>}
      </ManualEditControls>
      </PaintPreview.Provider>
    </aside>
  );
}

function ContentInspector({
  target,
  draft,
  onDraftChange,
}: {
  target: ManualEditTarget;
  draft: ManualEditDraft;
  onDraftChange: (draft: ManualEditDraft) => void;
}) {
  const t = useT();
  const update = (patch: Partial<ManualEditDraft>) => onDraftChange({ ...draft, ...patch });
  if (target.kind === 'image') {
    return (
      <div className="cc-inspector manual-edit-content-inspector">
        <Section title={t('manualEdit.sectionContent')}>
          <label className="manual-edit-field compact">
            <span>{t('manualEdit.imageUrl')}</span>
            <input value={draft.src} onChange={(event) => update({ src: event.currentTarget.value })} />
          </label>
          <label className="manual-edit-field compact">
            <span>{t('manualEdit.altText')}</span>
            <input value={draft.alt} onChange={(event) => update({ alt: event.currentTarget.value })} />
          </label>
        </Section>
      </div>
    );
  }
  if (target.kind === 'link') {
    return (
      <div className="cc-inspector manual-edit-content-inspector">
        <Section title={t('manualEdit.sectionContent')}>
          <label className="manual-edit-field">
            <span>{t('manualEdit.text')}</span>
            <textarea value={draft.text} rows={3} onChange={(event) => update({ text: event.currentTarget.value })} />
          </label>
          <label className="manual-edit-field compact">
            <span>{t('manualEdit.href')}</span>
            <input value={draft.href} onChange={(event) => update({ href: event.currentTarget.value })} />
          </label>
        </Section>
      </div>
    );
  }
  if (target.kind === 'text' || target.kind === 'token') {
    return (
      <div className="cc-inspector manual-edit-content-inspector">
        <Section title={t('manualEdit.sectionContent')}>
          <label className="manual-edit-field">
            <span>{t('manualEdit.text')}</span>
            <textarea value={draft.text} rows={4} onChange={(event) => update({ text: event.currentTarget.value })} />
          </label>
        </Section>
      </div>
    );
  }
  return (
    <div className="cc-inspector manual-edit-content-inspector">
      <Section title={t('manualEdit.sectionContent')}>
        <details className={panelStyles.advanced}>
          <summary>{t('manualEdit.selectedHtml')}<Icon name="chevron-right" size={18} /></summary>
          <label className="manual-edit-field">
          <textarea
            className="manual-edit-code"
            aria-label={t('manualEdit.selectedHtml')}
            value={draft.outerHtml}
            onChange={(event) => update({ outerHtml: event.currentTarget.value })}
          />
          </label>
        </details>
      </Section>
    </div>
  );
}

function readableManualEditTargetName(target: ManualEditTarget): string {
  const explicit = firstReadableText(
    target.attributes['data-od-label'],
    target.attributes['aria-label'],
    target.attributes.title,
  );
  if (explicit) return explicit;

  if (target.kind === 'text' || target.kind === 'link' || target.kind === 'token') {
    const textName = readableContentName(target.text || target.fields.text || target.label);
    if (textName) return textName;
  }
  if (target.kind === 'image') {
    const imageName = readableContentName(target.fields.alt || target.label);
    if (imageName) return imageName;
  }

  const identifierName = readableIdentifierName(
    target.attributes.id ||
    target.attributes['data-od-id'] ||
    target.id,
  );
  if (identifierName) return identifierName;

  const className = readableClassName(target.className);
  if (className) return className;

  const labelName = readableContentName(target.label);
  if (labelName && !looksCodeLikeLabel(labelName)) return labelName;

  if (target.kind === 'container') return 'Container';
  if (target.kind === 'image') return 'Image';
  if (target.kind === 'link') return 'Link';
  return 'Text';
}



function firstReadableText(...values: Array<string | undefined>): string {
  for (const value of values) {
    const readable = readableContentName(value);
    if (readable) return readable;
  }
  return '';
}

function readableContentName(value: string | undefined): string {
  const clean = (value ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (looksGeneratedIdentifier(clean)) return '';
  return clean.length > 42 ? `${clean.slice(0, 39).trim()}...` : clean;
}

function readableIdentifierName(value: string | undefined): string {
  const raw = (value ?? '').trim();
  if (!raw || looksGeneratedIdentifier(raw)) return '';
  const lastSelectorPart = (raw.includes('.') ? raw.split('.').filter(Boolean).at(-1) : raw) ?? '';
  const lastIdPart = (lastSelectorPart.includes('#') ? lastSelectorPart.split('#').filter(Boolean).at(-1) : lastSelectorPart) ?? '';
  return humanizeIdentifier(lastIdPart);
}

function readableClassName(value: string | undefined): string {
  const classes = (value ?? '').split(/\s+/).map((item) => item.trim()).filter(Boolean);
  const candidate = classes.find((item) => {
    const lower = item.toLowerCase();
    return !looksGeneratedIdentifier(item) && !['container', 'wrapper', 'group', 'section', 'row', 'col'].includes(lower);
  }) ?? classes.find((item) => !looksGeneratedIdentifier(item));
  return humanizeIdentifier(candidate);
}

function humanizeIdentifier(value: string | undefined): string {
  const clean = (value ?? '')
    .replace(/^[_#.\s-]+|[_#.\s-]+$/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || looksGeneratedIdentifier(clean)) return '';
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

function looksCodeLikeLabel(value: string): boolean {
  return /^[a-z][a-z0-9-]*(?:[#.][\w-]+)+$/i.test(value) || /^[a-z][a-z0-9-]*\s+#/.test(value);
}

function looksGeneratedIdentifier(value: string): boolean {
  return /^path(?:-\d+)+$/i.test(value) || /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

function PageInspector({
  enabled,
  onStyleChange,
}: {
  enabled: boolean;
  onStyleChange: (styles: Partial<ManualEditStyles>) => void;
}) {
  const t = useT();
  const [bg, setBg] = useState('');
  const [image, setImage] = useState('');
  const [font, setFont] = useState('');
  const [size, setSize] = useState('');
  const update = (next: { bg?: string; font?: string; size?: string }) => {
    if ('bg' in next) {
      const value = next.bg ?? '';
      setBg(value);
      onStyleChange({ backgroundColor: value });
    }
    if ('font' in next) {
      const value = next.font ?? '';
      setFont(value);
      onStyleChange({ fontFamily: value });
    }
    if ('size' in next) {
      const value = next.size ?? '';
      setSize(value);
      onStyleChange({ fontSize: value });
    }
  };

  return (
    <div className="cc-inspector">
      <Section title={t('manualEdit.sectionPage')}>
        {enabled ? (
          <>
            <ColorRow label={t('manualEdit.pageBackground')} value={bg} image={image} onChange={(value) => update({ bg: value })}
              onFill={patch => {
                if (patch.backgroundColor !== undefined) setBg(patch.backgroundColor);
                if (patch.backgroundImage !== undefined) setImage(patch.backgroundImage);
                onStyleChange(patch);
              }} />
            <FontRow label={t('manualEdit.fontFamily')} value={font} onChange={(value) => update({ font: value })} />
            <UnitRow label={t('manualEdit.pageBaseSize')} value={size} onChange={(value) => update({ size: value })} unit="px" />
          </>
        ) : (
          <p className="cc-section-hint">{t('manualEdit.pageStylesHtmlOnly')}</p>
        )}
      </Section>
    </div>
  );
}

const FONT_OPTS = [
  { label: 'inherit', value: '' },
  { label: 'Space Grotesk', value: '"Space Grotesk", Inter, system-ui, sans-serif' },
  { label: 'Inter', value: 'Inter, system-ui, sans-serif' },
  { label: 'Times', value: '"Times New Roman", Times, serif' },
  { label: 'Arial', value: 'Arial, Helvetica, sans-serif' },
  { label: 'Roboto', value: 'Roboto, Arial, sans-serif' },
  { label: 'Helvetica', value: 'Helvetica, Arial, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'monospace', value: 'SFMono-Regular, Consolas, "Liberation Mono", monospace' },
] as const;
const WEIGHT_OPTS = ['', '100', '200', '300', '400', '500', '600', '700', '800', '900'];
const ALIGN_OPTS = ['', 'left', 'center', 'right', 'justify', 'start', 'end'];
const DIRECTION_OPTS = ['', 'row', 'column', 'row-reverse', 'column-reverse'];
const JUSTIFY_OPTS = ['', 'flex-start', 'center', 'flex-end', 'space-between', 'space-around', 'space-evenly'];
const ITEMS_OPTS = ['', 'stretch', 'flex-start', 'center', 'flex-end', 'baseline'];
const BORDER_STYLE_OPTS = ['', 'solid', 'dashed', 'dotted', 'double', 'none'];
type NormalizeResult =
  | { ok: true; styles: Partial<ManualEditStyles> }
  | { ok: false; error: string };

const PX_STYLE_PROPS = new Set<keyof ManualEditStyles>([
  'fontSize', 'letterSpacing', 'width', 'height', 'minHeight', 'gap',
  'padding', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'margin', 'marginTop', 'marginRight', 'marginBottom', 'marginLeft',
  'border', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'borderRadius',
]);
const COLOR_STYLE_PROPS = new Set<keyof ManualEditStyles>(['color', 'backgroundColor', 'borderColor']);
const SELECT_STYLE_OPTIONS: Partial<Record<keyof ManualEditStyles, ReadonlyArray<string>>> = {
  fontFamily: FONT_OPTS.map((option) => option.value),
  fontWeight: WEIGHT_OPTS,
  textAlign: ALIGN_OPTS,
  flexDirection: DIRECTION_OPTS,
  justifyContent: JUSTIFY_OPTS,
  alignItems: ITEMS_OPTS,
  borderStyle: BORDER_STYLE_OPTS,
};
const LAYOUT_STYLE_PROPS = new Set<keyof ManualEditStyles>(['gap', 'flexDirection', 'justifyContent', 'alignItems']);

export function normalizeManualEditStyles(
  styles: Partial<ManualEditStyles>,
  { layoutEnabled }: { layoutEnabled: boolean },
): NormalizeResult {
  const normalized: Partial<ManualEditStyles> = {};
  for (const [rawKey, rawValue] of Object.entries(styles) as Array<[keyof ManualEditStyles, string]>) {
    if (LAYOUT_STYLE_PROPS.has(rawKey) && !layoutEnabled) continue;
    const value = rawValue.trim();
    if (value === '') {
      normalized[rawKey] = '';
      continue;
    }
    if (PX_STYLE_PROPS.has(rawKey)) {
      const px = normalizeLengthValue(value, rawKey);
      if (!px) return { ok: false, error: `${styleLabel(rawKey)} must be a number, px, %, or supported auto value.` };
      normalized[rawKey] = px;
      continue;
    }
    if (rawKey === 'backgroundImage') {
      if (value !== 'none' && !boundVariable(value) && !parseGradient(value)) return { ok: false, error: 'Unsupported background image.' };
      normalized.backgroundImage = value;
      continue;
    }
    if (COLOR_STYLE_PROPS.has(rawKey)) {
      const color = normalizeHexColor(value) ?? (
        !/[;{}<>\\]|\/\*|!\s*important|url\s*\(/i.test(value)
        && (boundVariable(value) || (typeof CSS !== 'undefined' && CSS.supports?.('color', value))) ? value : null);
      if (!color) return { ok: false, error: `${styleLabel(rawKey)} must be a hex color.` };
      normalized[rawKey] = color;
      continue;
    }
    if (rawKey === 'opacity') {
      const n = Number(value);
      if (!Number.isFinite(n)) return { ok: false, error: 'Opacity must be a number.' };
      normalized.opacity = String(Math.max(0, Math.min(1, n)));
      continue;
    }
    if (rawKey === 'lineHeight') {
      const lineHeight = normalizeLineHeightValue(value);
      if (!lineHeight) return { ok: false, error: 'Line height must be a positive number or px value.' };
      normalized.lineHeight = lineHeight;
      continue;
    }
    const options = SELECT_STYLE_OPTIONS[rawKey];
    if (options) {
      if (!options.includes(value)) return { ok: false, error: `${styleLabel(rawKey)} has an unsupported value.` };
      normalized[rawKey] = value;
      continue;
    }
    normalized[rawKey] = value;
  }
  return { ok: true, styles: normalized };
}

function normalizeLengthValue(value: string, key: keyof ManualEditStyles): string | null {
  if (/^-?\d+(\.\d+)?$/.test(value)) return `${value}px`;
  if (/^-?\d+(\.\d+)?px$/i.test(value)) return value.toLowerCase();
  if (/^-?\d+(\.\d+)?%$/i.test(value) && ['width', 'height', 'minHeight'].includes(key)) return value.toLowerCase();
  if (value.toLowerCase() === 'auto' && ['marginLeft', 'marginRight', 'marginTop', 'marginBottom', 'margin'].includes(key)) return 'auto';
  return null;
}

function normalizeLineHeightValue(value: string): string | null {
  if (/^\d+(\.\d+)?$/.test(value)) {
    const n = Number(value);
    return n > 0 ? String(n) : null;
  }
  if (/^\d+(\.\d+)?px$/i.test(value)) {
    const n = Number(value.slice(0, -2));
    return n > 0 ? value.toLowerCase() : null;
  }
  return null;
}

function normalizeHexColor(value: string): string | null {
  const trimmed = value.trim();
  if (/^#(?:[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(trimmed)) {
    const r = trimmed[1]!, g = trimmed[2]!, b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return null;
}

function styleLabel(key: keyof ManualEditStyles): string {
  return key.replace(/[A-Z]/g, (match) => ` ${match.toLowerCase()}`);
}

// Which style keys have project-token reference values, and the suggestion prop
// the daemon indexes them under. Keys absent here (opacity, textAlign, flex*,
// alignItems…) show no reference strip. Border sides collapse to `borderWidth`;
// padding/margin sides collapse to their shorthand prop.
const STYLE_TO_SUGGESTION_PROP: Partial<Record<keyof ManualEditStyles, ProjectDesignTokenSuggestionProp>> = {
  color: 'color',
  backgroundColor: 'backgroundColor',
  borderColor: 'borderColor',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  fontWeight: 'fontWeight',
  lineHeight: 'lineHeight',
  letterSpacing: 'letterSpacing',
  width: 'width',
  height: 'height',
  gap: 'gap',
  borderRadius: 'borderRadius',
  borderTopWidth: 'borderWidth',
  padding: 'padding',
  paddingTop: 'padding',
  paddingRight: 'padding',
  paddingBottom: 'padding',
  paddingLeft: 'padding',
  margin: 'margin',
  marginTop: 'margin',
  marginRight: 'margin',
  marginBottom: 'margin',
  marginLeft: 'margin',
};

// Applying a suggestion writes back to a real style key. `borderWidth` targets
// `borderTopWidth` (the parent's apply handler fans it to all four sides).
const SUGGESTION_TO_STYLE_KEY: Record<ProjectDesignTokenSuggestionProp, keyof ManualEditStyles> = {
  color: 'color',
  backgroundColor: 'backgroundColor',
  borderColor: 'borderColor',
  fontFamily: 'fontFamily',
  fontSize: 'fontSize',
  fontWeight: 'fontWeight',
  lineHeight: 'lineHeight',
  letterSpacing: 'letterSpacing',
  width: 'width',
  height: 'height',
  gap: 'gap',
  padding: 'padding',
  margin: 'margin',
  borderRadius: 'borderRadius',
  borderWidth: 'borderTopWidth',
};

const COLOR_SUGGESTION_PROPS: ReadonlySet<ProjectDesignTokenSuggestionProp> = new Set([
  'color', 'backgroundColor', 'borderColor',
]);

function StyleInspector({
  target, styles, onChange, onApply, stateSelect,
  showReferences, tokenSuggestions = [], tokenSuggestionsLoading = false, onApplyTokenSuggestion, onInspectValueSelect,
}: {
  target: ManualEditTarget;
  showReferences: boolean;
  stateSelect?: ReactNode;
  styles: ManualEditStyles;
  onChange: (key: keyof ManualEditStyles, value: string) => void;
  onApply: (styles: Partial<ManualEditStyles>) => void;
  tokenSuggestions?: ProjectDesignTokenSuggestion[];
  tokenSuggestionsLoading?: boolean;
  onApplyTokenSuggestion?: (prop: keyof ManualEditStyles, value: string) => void;
  onInspectValueSelect?: (prop: ProjectDesignTokenSuggestionProp, value: string) => void;
}) {
  const t = useT();
  const u = (key: keyof ManualEditStyles, value: string) => onChange(key, value);
  const summary = target.computedSummary;
  const layoutDisabled = !target.isLayoutContainer;
  const widthPlaceholder = styles.width ? '' : `${Math.round(target.rect.width)}px`;
  const heightPlaceholder = styles.height ? '' : `${Math.round(target.rect.height)}px`;

  // Which field is focused → drives the reference-values strip below the list.
  const [activeField, setActiveField] = useState<{ key: keyof ManualEditStyles; label: string } | null>(null);
  // Reset when the selected element changes (this component persists across selections).
  useEffect(() => { setActiveField(null); }, [target.id]);

  const activate = (key: keyof ManualEditStyles, label: string) => {
    setActiveField({ key, label });
    const prop = STYLE_TO_SUGGESTION_PROP[key];
    if (!prop || !onInspectValueSelect) return;
    const summaryValue = (summary as Partial<Record<string, string>> | undefined)?.[key];
    const current = (styles[key] || summaryValue || '').trim();
    if (current) onInspectValueSelect(prop, current);
  };

  const activeProp = activeField ? STYLE_TO_SUGGESTION_PROP[activeField.key] : undefined;
  const activeSuggestions = activeProp ? tokenSuggestions.filter((s) => s.prop === activeProp) : [];
  const activeIsColor = activeProp ? COLOR_SUGGESTION_PROPS.has(activeProp) : false;

  return (
    <div className="cc-inspector">
      <Section title={t('manualEdit.parameters')} action={stateSelect}>
        <ColorRow label={t('manualEdit.textColor')} field="color" value={styles.color} placeholder={summary?.color} onChange={(v) => u('color', v)} onFocus={() => activate('color', t('manualEdit.textColor'))} />
        <ColorRow key={target.id} label={t('manualEdit.background')} field="backgroundColor" value={styles.backgroundColor}
          image={styles.backgroundImage ?? ''} onFill={onApply} placeholder={summary?.backgroundColor}
          onChange={(v) => u('backgroundColor', v)} onFocus={() => activate('backgroundColor', t('manualEdit.background'))} />
        <UnitRow label={t('manualEdit.opacity')} field="opacity" value={styles.opacity} placeholder="1" onChange={(v) => u('opacity', v)} unit="" onFocus={() => activate('opacity', t('manualEdit.opacity'))} />
        <FontRow label={t('manualEdit.fontFamily')} field="fontFamily" value={styles.fontFamily} placeholder={summary?.fontFamily} onChange={(v) => u('fontFamily', v)} onFocus={() => activate('fontFamily', t('manualEdit.fontFamily'))} />
        <PairRow>
          <UnitRow label={t('manualEdit.fontSize')} field="fontSize" value={styles.fontSize} placeholder={summary?.fontSize} onChange={(v) => u('fontSize', v)} unit="px" onFocus={() => activate('fontSize', t('manualEdit.fontSize'))} />
          <DropdownRow label={t('manualEdit.weight')} field="fontWeight" value={styles.fontWeight} onChange={(v) => u('fontWeight', v)} options={WEIGHT_OPTS} placeholder={summary?.fontWeight} onFocus={() => activate('fontWeight', t('manualEdit.weight'))} />
        </PairRow>
        {/* Line height + tracking stay in the parameters list: text-heavy
            artifacts need them, and the Style tab's raw JSON is a poor
            substitute for a typographic nudge. */}
        <PairRow>
          <UnitRow label={t('manualEdit.lineHeight')} field="lineHeight" value={styles.lineHeight} placeholder={summary?.lineHeight} onChange={(v) => u('lineHeight', v)} unit="" onFocus={() => activate('lineHeight', t('manualEdit.lineHeight'))} />
          <UnitRow label={t('manualEdit.letterSpacing')} field="letterSpacing" value={styles.letterSpacing} placeholder={summary?.letterSpacing} onChange={(v) => u('letterSpacing', v)} unit="px" onFocus={() => activate('letterSpacing', t('manualEdit.letterSpacing'))} />
        </PairRow>
        <UnitRow label={t('manualEdit.radius')} field="borderRadius" value={styles.borderRadius} placeholder={summary?.borderRadius} onChange={(v) => u('borderRadius', v)} unit="px" onFocus={() => activate('borderRadius', t('manualEdit.radius'))} />
        <PairRow>
          <ColorRow label={t('manualEdit.borderColor')} field="borderColor" value={styles.borderColor} placeholder={summary?.borderColor} onChange={(v) => u('borderColor', v)} onFocus={() => activate('borderColor', t('manualEdit.borderColor'))} />
          <UnitRow label={t('manualEdit.borderWidth')} field="borderTopWidth" value={styles.borderTopWidth} onChange={(v) => onApply({
            borderTopWidth: v,
            borderRightWidth: v,
            borderBottomWidth: v,
            borderLeftWidth: v,
          })} unit="px" onFocus={() => activate('borderTopWidth', t('manualEdit.borderWidth'))} />
        </PairRow>
        {/* A border width with no style is invisible on most resets, so the
            style selector rides along with the border pair. */}
        <DropdownRow label={t('manualEdit.borderStyle')} value={styles.borderStyle} onChange={(v) => u('borderStyle', v)} options={borderStyleOptions(t)} />
        <PairRow>
          <UnitRow label={t('manualEdit.width')} field="width" value={styles.width} placeholder={widthPlaceholder} onChange={(v) => u('width', v)} unit="px" onFocus={() => activate('width', t('manualEdit.width'))} />
          <UnitRow label={t('manualEdit.height')} field="height" value={styles.height} placeholder={heightPlaceholder} onChange={(v) => u('height', v)} unit="px" onFocus={() => activate('height', t('manualEdit.height'))} />
        </PairRow>

        <QuadRow base="padding" label={t('manualEdit.padding')} axes={{
          t: t('manualEdit.sideTop'), r: t('manualEdit.sideRight'), b: t('manualEdit.sideBottom'), l: t('manualEdit.sideLeft'),
        }} values={{
          t: styles.paddingTop, r: styles.paddingRight, b: styles.paddingBottom, l: styles.paddingLeft,
        }} onChange={(side, value) => u(sideToProp('padding', side), value)} onFocus={() => activate('padding', t('manualEdit.padding'))} />

        <QuadRow base="margin" label={t('manualEdit.margin')} axes={{
          t: t('manualEdit.sideTop'), r: t('manualEdit.sideRight'), b: t('manualEdit.sideBottom'), l: t('manualEdit.sideLeft'),
        }} values={{
          t: styles.marginTop, r: styles.marginRight, b: styles.marginBottom, l: styles.marginLeft,
        }} onChange={(side, value) => u(sideToProp('margin', side), value)} onFocus={() => activate('margin', t('manualEdit.margin'))} />

        <PairRow>
          <DropdownRow label={t('manualEdit.layoutDirection')} value={styles.flexDirection} onChange={(v) => u('flexDirection', v)} options={layoutDirectionOptions(t)} disabled={layoutDisabled} />
          <DropdownRow label={t('manualEdit.distribution')} value={styles.justifyContent} onChange={(v) => u('justifyContent', v)} options={justifyOptions(t)} disabled={layoutDisabled} />
        </PairRow>
        <PairRow>
          <UnitRow label={t('manualEdit.gap')} field="gap" value={styles.gap} onChange={(v) => u('gap', v)} unit="px" disabled={layoutDisabled} onFocus={() => activate('gap', t('manualEdit.gap'))} />
          {layoutDisabled ? (
            // Non-flex/grid targets still get a live alignment dropdown — it
            // drives text-align (left / center / right) instead of the flex
            // cross-axis, so the control is never a dead grey box.
            <DropdownRow label={t('manualEdit.align')} value={styles.textAlign} onChange={(v) => u('textAlign', v)} options={textAlignOptions(t)} />
          ) : (
            <DropdownRow label={t('manualEdit.align')} value={styles.alignItems} onChange={(v) => u('alignItems', v)} options={itemAlignOptions(t)} />
          )}
        </PairRow>
        {layoutDisabled ? <p className="cc-section-hint">{t('manualEdit.layoutUnavailable')}</p> : null}
      </Section>

      {activeField && activeProp && showReferences ? (
        <div className="cc-suggest">
          <div className="cc-suggest-head">
            <span>{t('manualEdit.referenceValues')}</span>
            <em>{activeField.label}</em>
          </div>
          {tokenSuggestionsLoading ? (
            <div className="cc-suggest-empty">{t('manualEdit.referenceValuesLoading')}</div>
          ) : activeSuggestions.length === 0 ? (
            <div className="cc-suggest-empty">{t('manualEdit.referenceValuesEmpty')}</div>
          ) : (
            <div className="cc-suggest-list">
              {activeSuggestions.map((suggestion, index) => (
                <button
                  key={`${suggestion.token}-${suggestion.value}-${index}`}
                  type="button"
                  className="cc-suggest-chip"
                  title={`${suggestion.matchReason} · ${suggestion.sourceFile}:${suggestion.line}`}
                  onClick={() => onApplyTokenSuggestion?.(SUGGESTION_TO_STYLE_KEY[suggestion.prop], suggestion.value)}
                >
                  {activeIsColor ? (
                    <span className="cc-suggest-swatch" style={{ background: suggestion.value }} aria-hidden />
                  ) : null}
                  <span className="cc-suggest-token">{suggestion.token}</span>
                  <span className="cc-suggest-val">{suggestion.value}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

type DropdownOption = string | { value: string; label: string };
type ManualEditTranslator = ReturnType<typeof useT>;

function layoutDirectionOptions(t: ManualEditTranslator): DropdownOption[] {
  return [
    { value: '', label: '–' },
    { value: 'row', label: t('manualEdit.directionRow') },
    { value: 'row-reverse', label: t('manualEdit.directionRowReverse') },
    { value: 'column', label: t('manualEdit.directionColumn') },
    { value: 'column-reverse', label: t('manualEdit.directionColumnReverse') },
  ];
}

function justifyOptions(t: ManualEditTranslator): DropdownOption[] {
  return [
    { value: '', label: '–' },
    { value: 'flex-start', label: t('manualEdit.justifyStart') },
    { value: 'center', label: t('manualEdit.justifyCenter') },
    { value: 'flex-end', label: t('manualEdit.justifyEnd') },
    { value: 'space-between', label: t('manualEdit.justifyBetween') },
    { value: 'space-around', label: t('manualEdit.justifyAround') },
    { value: 'space-evenly', label: t('manualEdit.justifyEvenly') },
  ];
}

function textAlignOptions(t: ManualEditTranslator): DropdownOption[] {
  return [
    { value: '', label: '–' },
    { value: 'left', label: t('manualEdit.textAlignLeft') },
    { value: 'center', label: t('manualEdit.textAlignCenter') },
    { value: 'right', label: t('manualEdit.textAlignRight') },
  ];
}

function itemAlignOptions(t: ManualEditTranslator): DropdownOption[] {
  return [
    { value: '', label: '–' },
    { value: 'flex-start', label: t('manualEdit.alignStart') },
    { value: 'center', label: t('manualEdit.alignCenter') },
    { value: 'flex-end', label: t('manualEdit.alignEnd') },
    { value: 'stretch', label: t('manualEdit.alignStretch') },
    { value: 'baseline', label: t('manualEdit.alignBaseline') },
  ];
}

function borderStyleOptions(t: ManualEditTranslator): DropdownOption[] {
  return [
    { value: '', label: '–' },
    { value: 'solid', label: t('manualEdit.borderStyleSolid') },
    { value: 'dashed', label: t('manualEdit.borderStyleDashed') },
    { value: 'dotted', label: t('manualEdit.borderStyleDotted') },
    { value: 'double', label: t('manualEdit.borderStyleDouble') },
    { value: 'none', label: t('manualEdit.borderStyleNone') },
  ];
}

function Section({ title, children, inactive, action }: { title: string; children: ReactNode; inactive?: boolean; action?: ReactNode }) {
  return (
    <section className={`cc-section${inactive ? ' cc-section-inactive' : ''}`}>
      <header className="cc-section-head">{title}{action}</header>
      <div className="cc-section-body">{children}</div>
    </section>
  );
}

function PairRow({ children }: { children: ReactNode }) {
  return <div className="cc-pair">{children}</div>;
}

function DropdownRow({ field, label, value, onChange, options, placeholder, disabled, onFocus }: {
  field?: keyof ManualEditStyles;
  label: string; value: string; onChange: (v: string) => void;
  options: ReadonlyArray<DropdownOption>; placeholder?: string; disabled?: boolean; onFocus?: () => void;
}) {
  const id = useId();
  const optionValues = options.map(dropdownOptionValue);
  return (
    <div className="cc-row">
      <label className="cc-label" htmlFor={id}>{label}</label>
      <VariableButton field={disabled ? undefined : field} value={value} />
      <ManualEditSelect inline id={id} value={value} disabled={disabled} onFocus={onFocus} onChange={(e) => onChange(e.currentTarget.value)}>
        {!optionValues.includes(value) && value ? <option value={value}>{value}</option> : null}
        {options.map((opt) => {
          const optionValue = dropdownOptionValue(opt);
          return <option key={optionValue || '__'} value={optionValue}>{dropdownOptionLabel(opt, placeholder)}</option>;
        })}
      </ManualEditSelect>
    </div>
  );
}

function dropdownOptionValue(option: DropdownOption): string {
  return typeof option === 'string' ? option : option.value;
}

function dropdownOptionLabel(option: DropdownOption, placeholder?: string): string {
  if (typeof option === 'string') return option || (placeholder ?? '–');
  return option.label;
}

function FontRow({ field, label, value, placeholder, onChange, onFocus }: {
  field?: keyof ManualEditStyles;
  label: string;
  value: string;
  placeholder?: string;
  onChange: (v: string) => void;
  onFocus?: () => void;
}) {
  const id = useId();
  const normalizedValue = normalizeFontFamilyForSelect(value);
  const customValue = normalizedValue === value ? value : '';
  return (
    <div className="cc-row">
      <label className="cc-label" htmlFor={id}>{label}</label>
      <VariableButton field={field} value={value} />
      <ManualEditSelect inline id={id} value={normalizedValue} onFocus={onFocus} onChange={(event) => onChange(event.currentTarget.value)}>
        {!normalizedValue && placeholder ? <option value="">{fontFamilyLabel(placeholder)}</option> : null}
        {customValue && !FONT_OPTS.some((option) => option.value === customValue) ? (
          <option value={customValue}>{fontFamilyLabel(customValue)}</option>
        ) : null}
        {FONT_OPTS.map((option) => (
          <option key={option.label} value={option.value}>{option.label}</option>
        ))}
      </ManualEditSelect>
    </div>
  );
}

function normalizeFontFamilyForSelect(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const direct = FONT_OPTS.find((option) => option.value === trimmed);
  if (direct) return direct.value;
  const families = parseFontFamilies(trimmed);
  const primaryFamily = families[0];
  const match = FONT_OPTS.find((option) => {
    if (!option.value) return false;
    const optionFamilies = parseFontFamilies(option.value);
    return optionFamilies[0] === primaryFamily;
  });
  return match?.value ?? trimmed;
}

function fontFamilyLabel(value: string): string {
  return parseFontFamilies(value)[0] ?? value;
}

function parseFontFamilies(value: string): string[] {
  return value
    .split(',')
    .map((family) => family.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
    .filter(Boolean);
}

function QuadRow({ base, label, axes, values, onChange, onFocus }: {
  base: 'padding' | 'margin';
  label: string; values: { t: string; r: string; b: string; l: string };
  axes?: { t: string; r: string; b: string; l: string };
  onChange: (side: 't' | 'r' | 'b' | 'l', value: string) => void;
  onFocus?: () => void;
}) {
  const [open, setOpen] = useState(true);
  const allEqualValue = (() => {
    const v = values.t;
    return v === values.r && v === values.b && v === values.l ? v : null;
  })();
  return (
    // React onFocus bubbles, so any focused cell input activates the row.
    <div className="cc-quad" onFocus={onFocus}>
      <button type="button" className="cc-quad-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span>{label}</span>
        {!open && allEqualValue !== null && <em>{stripPxUnit(allEqualValue) || '0'}</em>}
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={18} />
      </button>
      {open ? (
        <div className="cc-pair cc-quad-grid">
          {(['t', 'r', 'b', 'l'] as const).map(side => (
            <UnitRow key={side} axis field={sideToProp(base, side)} label={axes?.[side] ?? side.toUpperCase()}
              value={values[side]} onChange={value => onChange(side, value)} unit="px" placeholder="0" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function sideToProp(base: 'padding' | 'margin', side: 't' | 'r' | 'b' | 'l'): keyof ManualEditStyles {
  return `${base}${sideUpper(side)}` as keyof ManualEditStyles;
}
function sideUpper(side: 't' | 'r' | 'b' | 'l'): 'Top' | 'Right' | 'Bottom' | 'Left' {
  return side === 't' ? 'Top' : side === 'r' ? 'Right' : side === 'b' ? 'Bottom' : 'Left';
}

export function manualEditPatchSummary(patch: ManualEditPatch): string {
  if (patch.kind === 'set-full-source') return JSON.stringify({ kind: patch.kind, bytes: patch.source.length });
  if (patch.kind === 'set-outer-html') return JSON.stringify({ id: patch.id, kind: patch.kind, bytes: patch.html.length });
  return JSON.stringify(patch);
}
