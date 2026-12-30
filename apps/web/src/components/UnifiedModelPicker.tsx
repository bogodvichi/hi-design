import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  ConversationExecutionSelection,
  ProviderModelOption,
} from '@open-design/contracts';
import type { AgentInfo, AppConfig } from '../types';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import { useDismissOnIframeFocus } from '../hooks/useDismissOnIframeFocus';
import {
  isSelectableCliConnection,
  selectionForConfig,
  useModelConnections,
} from '../state/model-connections';
import { SearchableModelSelect } from './modelOptions';
import { AgentIcon } from './AgentIcon';
import { Icon } from './Icon';
import { ModelConnectionIcon } from './ModelConnectionIcon';
import { ReasoningEffortControl } from './ReasoningEffortControl';
import {
  reasoningEffortForModelChange,
  reasoningEffortLevels,
  reasoningEffortOptionId,
  selectedReasoningEffortLevel,
  type ReasoningEffortLevel,
} from './reasoningEffort';
import {
  agentModelIsSelectable,
  defaultAgentModelId,
} from './agentModelSelection';
import styles from './UnifiedModelPicker.module.css';

type PickerProps = {
  config: AppConfig;
  agents: AgentInfo[];
  agentsLoading?: boolean;
  onChange: (value: ConversationExecutionSelection) => void;
  onOpenSettings: () => void;
  showManage?: boolean;
  showReasoning?: boolean;
};

export function UnifiedModelPicker(props: PickerProps) {
  const providers = useModelConnections();
  return <ModelPickerView {...props} providers={providers} />;
}

export function ModelPickerView({
  providers,
  config,
  agents,
  onChange,
  onOpenSettings,
  agentsLoading,
  showManage = true,
  showReasoning = true,
}: PickerProps & { providers: ReturnType<typeof useModelConnections> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const [up, setUp] = useState(false);
  const t = useT();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<ConversationExecutionSelection | null>(
    null,
  );
  useEffect(() => {
    setPending(null);
  }, [config.executionSelection]);
  const selection = pending ?? selectionForConfig(config);
  const key =
    selection?.kind === 'cli'
      ? `cli:${selection.agentId}`
      : selection ? `api:${selection.connectionId}` : '';
  const [models, setModels] = useState<ProviderModelOption[]>([]);
  const [error, setError] = useState('');
  const catalogSignature = JSON.stringify(selection?.kind === 'api' ? providers.find(p => p.id === selection.connectionId)?.models : null);
  useEffect(() => {
    setModels([]);
    setError('');
    if (!open || selection?.kind !== 'api') return;
    const catalog = providers.find(p => p.id === selection.connectionId)?.models;
    if (catalog != null) { setModels(catalog.map(m => ({ ...m, label: m.label || m.id }))); return; }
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
  }, [key, open, t, catalogSignature]);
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
  useDismissOnIframeFocus(open, () => {
    setOpen(false);
    setPending(null);
  });
  const agent =
    selection?.kind === 'cli'
      ? agents.find((a) => a.id === selection.agentId)
      : undefined;
  const provider =
    selection?.kind === 'api'
      ? providers.find((p) => p.id === selection.connectionId)
      : undefined;
  const checking = agentsLoading && (!selection || (selection.kind === 'cli' && !agent));
  const model =
    selection?.model ?? (agent ? defaultAgentModelId(agent) : '') ?? '';
  const modelLabel =
    checking
      ? t('modelConnections.checking')
      : !selection
        ? t('modelConnections.connection')
        : !model || model === 'default'
          ? t('inlineSwitcher.modelDefault')
          : ((agent?.models ?? provider?.models ?? models).find((option) => option.id === model)
              ?.label || model);
  const availability =
    checking
      ? 'checking'
      : selection?.kind === 'cli'
        ? agent?.available && agent.authStatus !== 'missing'
          ? 'available'
          : 'unavailable'
        : (provider?.availability ?? 'unknown');
  const connected = availability === 'available';
  // A CLI that advertises efforts gets a four-stop slider in the popover; the
  // chip and the model row only report the active tier. Whatever subset the
  // CLI supports is mapped onto those four stops.
  const reasoningOptions =
    selection?.kind === 'cli'
      ? (agent?.models?.find((option) => option.id === model)?.reasoningOptions ??
        agent?.reasoningOptions)
      : undefined;
  const reasoningLevels = reasoningEffortLevels(reasoningOptions);
  const reasoningLevel = selectedReasoningEffortLevel(
    reasoningOptions,
    selection?.kind === 'cli' ? selection.reasoning : undefined,
  );
  const reasoningLabels: Record<ReasoningEffortLevel, string> = {
    low: t('reasoningEffort.low'),
    medium: t('reasoningEffort.medium'),
    high: t('reasoningEffort.high'),
    xhigh: t('reasoningEffort.xhigh'),
  };
  const connectionOptions = [
    ...agents
      .filter(isSelectableCliConnection)
      .map((a) => ({ id: `cli:${a.id}`, label: a.name })),
    ...providers
      .filter((c) => c.apiKeyConfigured || !c.requiresApiKey)
      .map((c) => ({ id: `api:${c.id}`, label: c.name })),
  ];
  if (selection && !connectionOptions.some((c) => c.id === key))
    connectionOptions.push({
      id: key,
      label: [agent?.name ?? provider?.name ?? key.slice(4), t('modelConnections.unavailable')].join(' · '),
    });
  return (
    <div
      ref={rootRef}
      className="inline-switcher inline-switcher--compact"
      data-testid="unified-model-picker"
    >
      <button
        type="button"
        className="inline-switcher__chip inline-switcher__chip--icon"
        aria-label={
          reasoningLevel && reasoningLevels.length > 0
            ? `${modelLabel} · ${reasoningLabels[reasoningLevel]}`
            : modelLabel
        }
        aria-expanded={open}
        disabled={checking}
        onClick={() => {
          setPending(null);
          setOpen(!open);
        }}
      >
        {!checking ? (
          <span className="inline-switcher__chip-icon" aria-hidden="true">
            {selection?.kind === 'cli' ? (
              <AgentIcon id={selection.agentId} size={18} />
            ) : (
              selection ? <ModelConnectionIcon connection={provider} size={18} /> : null
            )}
          </span>
        ) : null}
        {!checking ? (
          <span className="inline-switcher__chip-divider" aria-hidden="true" />
        ) : null}
        <span
          className="inline-switcher__chip-conn"
          data-connected={connected ? 'true' : 'false'}
          data-availability={availability}
          aria-hidden="true"
        />
        <span className="inline-switcher__chip-model-name">{modelLabel}</span>
        {showReasoning && reasoningLevel && reasoningLevels.length > 0 ? (
          <>
            <span className="inline-switcher__chip-divider" aria-hidden="true" />
            <span
              className="inline-switcher__chip-reasoning"
              data-testid="unified-model-picker-reasoning"
            >
              {reasoningLabels[reasoningLevel]}
            </span>
          </>
        ) : null}
      </button>
      {open && (
        <div
          ref={pickerRef}
          className={`inline-switcher__popover ${up ? 'inline-switcher__popover--up' : ''} ${styles.picker}`}
        >
          <label className={styles.field}>
            {t('modelConnections.connection')}
            <SearchableModelSelect
              className="inline-switcher__select"
              aria-label={t('modelConnections.connection')}
              searchPlaceholder={t('modelConnections.connection')}
              popoverWidthAnchor={pickerRef}
              models={connectionOptions}
              value={key}
              emptyValueLabel={t('modelConnections.connection')}
              groupByCompany={false}
              renderOptionIcon={(option) =>
                option.id.startsWith('cli:') ? (
                  <AgentIcon id={option.id.slice(4)} size={16} />
                ) : (
                  <ModelConnectionIcon
                    connection={providers.find(
                      (c) => c.id === option.id.slice(4),
                    )}
                    size={16}
                  />
                )
              }
              onChange={(value) => {
                if (value.startsWith('cli:')) {
                  const a = agents.find((a) => a.id === value.slice(4));
                  if (!a) return;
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
                } else {
                  const c = providers.find((c) => c.id === value.slice(4));
                  if (!c) return;
                  const next = {
                    kind: 'api' as const,
                    connectionId: c.id,
                    model: c.model,
                  };
                  setPending(c.model ? null : next);
                  if (c.model) onChange(next);
                }
              }}
            />
          </label>
          {selection && (
            <label className={styles.field}>
              {t('inlineSwitcher.modelLabel')}
              <SearchableModelSelect
                className="inline-switcher__select"
                searchPlaceholder={t('inlineSwitcher.modelLabel')}
                popoverWidthAnchor={pickerRef}
                models={agent?.models ?? models}
                emptyValueLabel={t('inlineSwitcher.modelDefault')}
                allowCustomValue={selection?.kind === 'api' || agent?.supportsCustomModel !== false}
                value={model}
                aria-label={t('inlineSwitcher.modelLabel')}
                valueSuffix={
                  showReasoning && reasoningLevel && reasoningLevels.length > 0 ? (
                    <span
                      className={styles.reasoningTier}
                      data-testid="unified-model-picker-reasoning-tier"
                    >
                      {reasoningLabels[reasoningLevel]}
                    </span>
                  ) : undefined
                }
                onChange={(value) => {
                  if (agent && !agentModelIsSelectable(agent, value)) return;
                  const nextReasoningOptions = agent?.models?.find(
                    (option) => option.id === value,
                  )?.reasoningOptions ?? agent?.reasoningOptions;
                  onChange(
                    selection?.kind === 'cli'
                      ? {
                          ...selection,
                          model: value,
                          reasoning: reasoningEffortForModelChange(
                            nextReasoningOptions,
                            selection.reasoning,
                          ),
                          serviceTier: undefined,
                        }
                      : { ...selection, model: value },
                  );
                  setPending(null);
                  setOpen(false);
                }}
              />
            </label>
          )}
          {showReasoning &&
          selection?.kind === 'cli' &&
          reasoningLevels.length > 0 &&
          reasoningLevel ? (
            <ReasoningEffortControl
              levels={reasoningLevels}
              value={reasoningLevel}
              labels={reasoningLabels}
              ariaLabel={t('inlineSwitcher.reasoningEffort')}
              onChange={(level) => {
                const reasoning = reasoningEffortOptionId(reasoningOptions, level);
                if (!reasoning) return;
                onChange({ ...selection, reasoning });
              }}
            />
          ) : null}
          {error && <span className={styles.error}>{error}</span>}
          {showManage && <Button
            onClick={() => {
              setOpen(false);
              setPending(null);
              onOpenSettings();
            }}
          >
            <Icon name="sliders" size={16} />
            {t('modelConnections.manage')}
          </Button>}
        </div>
      )}
    </div>
  );
}
