import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  ConversationExecutionSelection,
  ProviderModelOption,
} from '@open-design/contracts';
import type { AgentInfo, AppConfig } from '../types';
import { isVisibleLocalCliAgent } from '../utils/visibleAgents';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import {
  selectionForConfig,
  useModelConnections,
} from '../state/model-connections';
import { SearchableModelSelect } from './modelOptions';
import {
  agentModelIsSelectable,
  defaultAgentModelId,
} from './agentModelSelection';
import styles from './UnifiedModelPicker.module.css';

export function UnifiedModelPicker({
  config,
  agents,
  onChange,
  onOpenSettings,
}: {
  config: AppConfig;
  agents: AgentInfo[];
  onChange: (value: ConversationExecutionSelection) => void;
  onOpenSettings: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [up, setUp] = useState(false);
  const t = useT();
  const providers = useModelConnections();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<ConversationExecutionSelection | null>(
    null,
  );
  useEffect(() => {
    setPending(null);
  }, [config.executionSelection]);
  const selection = pending ?? selectionForConfig(config);
  const key =
    selection.kind === 'cli'
      ? `cli:${selection.agentId}`
      : `api:${selection.connectionId}`;
  const [models, setModels] = useState<ProviderModelOption[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    setModels([]);
    setError('');
    if (!open || selection.kind !== 'api') return;
    const controller = new AbortController();
    void fetch(
      `/api/model-connections/${encodeURIComponent(selection.connectionId)}/models`,
      { signal: controller.signal },
    )
      .then((r) => r.json())
      .then((data) => {
        if (!controller.signal.aborted) {
          setModels(data.models ?? []);
          if (!data.ok) setError(t('modelConnections.modelsFailed'));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setError(t('modelConnections.modelsFailed'));
      });
    return () => controller.abort();
  }, [key, open, t]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setPending(null);
      }
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [open]);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (rect) setUp(window.innerHeight - rect.bottom < 320 && rect.top > 320);
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (
        !rootRef.current?.contains(target) &&
        !target.closest('.model-select-searchable__popover')
      ) {
        setOpen(false);
        setPending(null);
      }
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const agent =
    selection.kind === 'cli'
      ? agents.find((a) => a.id === selection.agentId)
      : undefined;
  const provider =
    selection.kind === 'api'
      ? providers.find((p) => p.id === selection.connectionId)
      : undefined;
  const model =
    selection.model ?? (agent ? defaultAgentModelId(agent) : '') ?? '';
  return (
    <div
      ref={rootRef}
      className="inline-switcher"
      data-testid="unified-model-picker"
    >
      <button
        type="button"
        className="inline-switcher__chip"
        aria-expanded={open}
        onClick={() => {
          setPending(null);
          setOpen(!open);
        }}
      >
        {provider?.name ?? agent?.name ?? t('modelConnections.unavailable')} ·{' '}
        {model || t('inlineSwitcher.modelDefault')}
      </button>
      {open && (
        <div
          className={`inline-switcher__popover ${up ? 'inline-switcher__popover--up' : ''} ${styles.picker}`}
        >
          <label className={styles.field}>
            {t('modelConnections.connection')}
            <select
              aria-label={t('modelConnections.connection')}
              value={key}
              onChange={(e) => {
                const [kind, id] = e.target.value.split(':');
                if (kind === 'cli') {
                  const a = agents.find((a) => a.id === id);
                  if (a) {
                    setPending(null);
                    onChange({
                      kind: 'cli',
                      agentId: a.id,
                      ...config.agentModels?.[a.id],
                      model:
                        config.agentModels?.[a.id]?.model ??
                        defaultAgentModelId(a) ??
                        undefined,
                    });
                  }
                } else {
                  const c = providers.find((p) => p.id === id);
                  if (c) {
                    const next = {
                      kind: 'api' as const,
                      connectionId: c.id,
                      model: c.model,
                    };
                    setPending(c.model ? null : next);
                    if (c.model) onChange(next);
                  }
                }
              }}
            >
              <optgroup label="CLI">
                {agents
                  .filter(
                    (a) =>
                      a.available &&
                      a.authStatus !== 'missing' &&
                      isVisibleLocalCliAgent(a),
                  )
                  .map((a) => (
                    <option key={a.id} value={`cli:${a.id}`}>
                      {a.name}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="API">
                {providers
                  .filter((c) => c.apiKeyConfigured || !c.requiresApiKey)
                  .map((c) => (
                    <option key={c.id} value={`api:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
              </optgroup>
              {(((!agent?.available || agent?.authStatus === 'missing') &&
                !provider) ||
                (provider &&
                  !provider.apiKeyConfigured &&
                  provider.requiresApiKey)) && (
                <option value={key}>{t('modelConnections.unavailable')}</option>
              )}
            </select>
          </label>
          <label className={styles.field}>
            {t('inlineSwitcher.modelLabel')}
            <SearchableModelSelect
              className="inline-switcher__select"
              searchPlaceholder={t('inlineSwitcher.modelLabel')}
              models={agent?.models ?? models}
              value={model}
              aria-label={t('inlineSwitcher.modelLabel')}
              onChange={(value) => {
                if (agent && !agentModelIsSelectable(agent, value)) return;
                onChange(
                  selection.kind === 'cli'
                    ? { ...selection, model: value, serviceTier: undefined }
                    : { ...selection, model: value },
                );
                setPending(null);
                setOpen(false);
              }}
            />
          </label>
          {selection.kind === 'api' && (
            <label className={styles.field}>
              {t('modelConnections.customModel')}
              <input
                aria-label={t('modelConnections.customModel')}
                placeholder={t('modelConnections.customModel')}
                defaultValue={model}
                key={key}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                    onChange({
                      ...selection,
                      model: e.currentTarget.value.trim(),
                    });
                    setPending(null);
                    setOpen(false);
                  }
                }}
              />
            </label>
          )}
          {error && <span className={styles.error}>{error}</span>}
          <Button
            onClick={() => {
              setOpen(false);
              setPending(null);
              onOpenSettings();
            }}
          >
            {t('modelConnections.manage')}
          </Button>
        </div>
      )}
    </div>
  );
}
