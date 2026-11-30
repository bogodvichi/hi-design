import { useId, useRef, useState } from 'react';
import type { ConnectionModelDefinition } from '@open-design/contracts';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { SearchableModelSelect } from './modelOptions';
import styles from './ModelCatalogEditor.module.css';

const tokenLimitFields = [
  { field: 'contextWindow', label: 'modelConnections.contextWindow' },
  { field: 'maxOutputTokens', label: 'modelConnections.maxOutputTokens' },
] as const;
type TokenLimitField = typeof tokenLimitFields[number]['field'];

export function isValidModelTokenCount(value: number | undefined): boolean {
  return value === undefined || (Number.isInteger(value) && value >= 1 && value <= 10_000_000);
}

function parseTokenCount(text: string): number | undefined {
  if (!text.trim()) return undefined;
  const match = /^\s*(\d*)(?:\.(\d+))?\s*([km])?\s*$/i.exec(text);
  if (!match || !(match[1] || match[2])) return NaN;
  const [, whole, fraction = '', suffix] = match;
  const precision = suffix?.toLowerCase() === 'm' ? 6 : suffix ? 3 : 0;
  // Shift decimal digits before converting to avoid rejecting e.g. 1.001K
  // because of a floating-point multiplication rounding error.
  if (/[1-9]/.test(fraction.slice(precision))) return NaN;
  return Number(`${whole}${fraction.slice(0, precision).padEnd(precision, '0')}`);
}

function formatTokenCount(value: number | undefined): string {
  if (value === undefined || Number.isNaN(value)) return '';
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`;
  if (value >= 1_000 && value % 1_000 === 0) return `${value / 1_000}K`;
  return String(value);
}

export function ModelCatalogEditor({ models, selectedModel, onChange, onReset, onFetch, fetching, canFetch }: {
  models: ConnectionModelDefinition[]; selectedModel: string;
  onChange: (models: ConnectionModelDefinition[], selectedModel: string) => void;
  onReset: () => void; onFetch?: () => void; fetching: boolean; canFetch: boolean;
}) {
  const t = useT();
  const tokenHintId = useId();
  const [expanded, setExpanded] = useState<number | null>(null);
  const dragged = useRef<{ index: number; x: number; y: number; target: number | null } | null>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const [dropTarget, setDropTarget] = useState<number | null>(null);
  const [tokenInputs, setTokenInputs] = useState<(Partial<Record<TokenLimitField, string>> | undefined)[]>([]);
  const expandedModel = expanded === null ? undefined : models[expanded];
  const invalidTokenCount = tokenLimitFields.some(({ field }) => !isValidModelTokenCount(expandedModel?.[field]));
  const update = (index: number, patch: Partial<ConnectionModelDefinition>) => {
    const next = models.map((m, i) => i === index ? { ...m, ...patch } : m);
    onChange(next, models[index]?.id === selectedModel ? next[index]!.id : selectedModel);
  };
  const move = (index: number, target: number) => {
    if (target < 0 || target >= models.length || target === index) return;
    const next = [...models];
    next.splice(target, 0, next.splice(index, 1)[0]!);
    setTokenInputs(current => {
      const nextInputs = models.map((_, modelIndex) => current[modelIndex]);
      nextInputs.splice(target, 0, nextInputs.splice(index, 1)[0]);
      return nextInputs;
    });
    setExpanded(null); onChange(next, selectedModel);
  };
  return <div className={styles.catalog}>
    <div className={styles.header}>
      <span>{t('modelConnections.catalog')}</span>
      <div className={styles.actions}>
        <Button onClick={() => { setTokenInputs([]); onReset(); }}>{t('modelConnections.restoreCatalog')}</Button>
        {onFetch && <Button disabled={fetching || !canFetch} onClick={onFetch}>{t(fetching ? 'settings.fetchModelsRunning' : 'settings.fetchModels')}</Button>}
      </div>
    </div>
    {models.map((model, index) => <div className={styles.row} key={index}
      ref={element => { rows.current[index] = element; }}
      data-drop-target={dropTarget === index || undefined}>
      <div className={styles.line}>
        <button type="button" className={styles.grip} aria-label={t('modelConnections.reorderModel')} title={t('modelConnections.reorderModel')}
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragged.current = { index, x: event.clientX, y: event.clientY, target: null };
          }}
          onPointerMove={event => {
            const drag = dragged.current;
            if (!drag || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
            const target = rows.current.slice(0, models.length).findIndex(row => {
              const rect = row?.getBoundingClientRect();
              return rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
            });
            drag.target = target < 0 ? null : target;
            setDropTarget(drag.target);
          }}
          onPointerUp={event => {
            const drag = dragged.current;
            dragged.current = null; setDropTarget(null);
            event.currentTarget.releasePointerCapture?.(event.pointerId);
            if (drag?.target !== null && drag?.target !== undefined) move(drag.index, drag.target);
          }}
          onLostPointerCapture={() => { dragged.current = null; setDropTarget(null); }}
          onPointerCancel={() => { dragged.current = null; setDropTarget(null); }}
          onKeyDown={event => { if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); move(index, index + (event.key === 'ArrowUp' ? -1 : 1)); } }}>
          <Icon name="grip-dots" size={16} />
        </button>
        <input aria-label={t('modelConnections.modelId')} placeholder={t('modelConnections.modelId')} value={model.id} onChange={e => update(index, { id: e.target.value, supportsImageInput: undefined })} />
        <input aria-label={t('modelConnections.displayName')} placeholder={t('modelConnections.displayName')} value={model.label} onChange={e => update(index, { label: e.target.value })} />
        <button type="button" className={styles.default} aria-label={t('modelConnections.defaultModel')} title={t('modelConnections.defaultModel')} aria-pressed={model.id === selectedModel && Boolean(model.id)}
          disabled={!model.id.trim()} onClick={() => onChange(models, model.id)}><Icon name="check" size={14} /><span>{t('modelConnections.defaultModel')}</span></button>
        <button type="button" aria-label={t('modelConnections.modelLimits')} title={t('modelConnections.modelLimits')} aria-expanded={expanded === index} onClick={() => setExpanded(expanded === index ? null : index)}><Icon name={expanded === index ? 'chevron-down' : 'chevron-right'} size={16} /></button>
        <button type="button" aria-label={t('modelConnections.remove')} title={t('modelConnections.remove')} onClick={() => {
          const next = models.filter((_, i) => i !== index);
          const nextDefault = model.id === selectedModel
            ? next.find(candidate => candidate.id.trim())?.id ?? ''
            : selectedModel;
          setExpanded(null);
          setTokenInputs(current => {
            const nextInputs = current.slice();
            nextInputs.splice(index, 1);
            return nextInputs;
          });
          onChange(next, nextDefault);
        }}><Icon name="trash" size={16} /></button>
      </div>
      {expanded === index && <div className={styles.fields}>
        {tokenLimitFields.map(({ field, label }) => {
          const text = tokenInputs[index]?.[field];
          const value = model[field];
          const visibleValue = text !== undefined && Object.is(parseTokenCount(text), value) ? text : formatTokenCount(value);
          return <label key={field} className="field">
            <span>{t(label)}</span>
            <input
              value={visibleValue}
              aria-describedby={tokenHintId}
              aria-invalid={!isValidModelTokenCount(value) || undefined}
              onChange={event => {
                const input = event.target.value;
                setTokenInputs(current => {
                  const next = [...current];
                  next[index] = { ...next[index], [field]: input };
                  return next;
                });
                update(index, { [field]: parseTokenCount(input) });
              }}
            />
          </label>;
        })}
        <span id={tokenHintId} className={styles.tokenHint} data-invalid={invalidTokenCount || undefined}>
          {t(invalidTokenCount ? 'modelConnections.invalidTokenCount' : 'modelConnections.tokenCountHint')}
        </span>
        <label className="field">
          <span>{t('modelConnections.imageInput')}</span>
          <SearchableModelSelect
            className="inline-switcher__select"
            aria-label={t('modelConnections.imageInput')}
            searchPlaceholder={t('modelConnections.imageInput')}
            minSearchableOptions={Infinity}
            value={model.imageInput === undefined ? 'auto' : model.imageInput ? 'enabled' : 'disabled'}
            models={[
              { id: 'auto', label: t('modelConnections.imageInputAuto') },
              { id: 'enabled', label: t('modelConnections.imageInputEnabled') },
              { id: 'disabled', label: t('modelConnections.imageInputDisabled') },
            ]}
            onChange={(value) => update(index, { imageInput: value === 'auto' ? undefined : value === 'enabled' })}
          />
        </label>
      </div>}
    </div>)}
    <Button className={styles.add} onClick={() => { setExpanded(null); onChange([...models, { id: '', label: '' }], selectedModel); }}><Icon name="plus" size={14} />{t('modelConnections.addModel')}</Button>
  </div>;
}
