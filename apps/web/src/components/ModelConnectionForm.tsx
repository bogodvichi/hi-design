import { useEffect, useRef, useState } from 'react';
import type { ProviderModelOption } from '@open-design/contracts';
import { fetchProviderModels } from '../providers/provider-models';
import {
  useByokImageModelOptions,
  useByokVideoModelOptions,
  useByokSpeechModelOptions,
} from '../media/aihubmix-image-models';
import { MIN_MAX_TOKENS, MAX_MAX_TOKENS } from '../state/maxTokens';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import { KNOWN_PROVIDERS } from '../state/config';
import {
  API_KEY_CONSOLE_LINKS,
  DEFAULT_BASE_URL_BY_PROTOCOL,
  isFixedOriginGateway,
  SUGGESTED_MODELS_BY_PROTOCOL,
} from '../state/apiProtocols';
import { saveModelConnection } from '../state/model-connections';
import { ByokKeyField } from './byok/ByokKeyField';
import { ByokProviderBaseUrl } from './byok/ByokProviderBaseUrl';
import { cleanByokApiKey } from './byok/validation';
import { SearchableModelSelect } from './modelOptions';
import { ModelConnectionIcon } from './ModelConnectionIcon';
import type { ConnectionDraft } from './ModelConnectionCards';
import styles from './ModelConnectionForm.module.css';
import { ModelCatalogEditor } from './ModelCatalogEditor';

export function ModelConnectionForm({
  initial,
  apiKeyConfigured = false,
  onClose,
  onSavingChange,
  standalone = false,
}: {
  initial: ConnectionDraft;
  apiKeyConfigured?: boolean;
  onClose: () => void;
  onSavingChange?: (saving: boolean) => void;
  standalone?: boolean;
}) {
  const t = useT();
  const [draft, setDraft] = useState(initial);
  const [presetId, setPresetId] = useState(
    `${initial.protocol}:${initial.baseUrl}`,
  );
  const [showKey, setShowKey] = useState(false);
  const [customUrl, setCustomUrl] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [discoveredModels, setDiscoveredModels] = useState<
    ProviderModelOption[]
  >([]);
  const [loadingModels, setLoadingModels] = useState(false);
  const modelRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setDiscoveredModels([]);
    setLoadingModels(false);
    modelRequest.current?.abort();
    return () => modelRequest.current?.abort();
  }, [draft.protocol, draft.baseUrl, draft.apiKey]);
  const imageModels = useByokImageModelOptions(draft.protocol);
  const videoModels = useByokVideoModelOptions(draft.protocol);
  const speechModels = useByokSpeechModelOptions(draft.protocol);
  const presets = KNOWN_PROVIDERS.filter(
    (provider) => provider.protocol !== 'bedrock',
  );
  const preset = presets.find(
    (provider) => `${provider.protocol}:${provider.baseUrl}` === presetId,
  );
  const options = presets.map((provider) => ({
    id: `${provider.protocol}:${provider.baseUrl}`,
    label: provider.baseUrl.includes('lanz.hikvision.com')
      ? 'Lanz'
      : provider.label,
  }));
  if (!options.some((option) => option.id === presetId))
    options.unshift({ id: presetId, label: initial.name });
  const discoveredOptions = [
    ...discoveredModels,
    ...(preset?.preferredModels ?? SUGGESTED_MODELS_BY_PROTOCOL[draft.protocol])
      .filter((id) => !discoveredModels.some((model) => model.id === id))
      .map((id) => ({ id, label: id })),
  ];
  const models = draft.models?.map(m => ({ ...m, label: m.label || m.id })) ?? discoveredOptions;
  const savedKey =
    apiKeyConfigured &&
    initial.protocol === draft.protocol &&
    initial.baseUrl === draft.baseUrl &&
    draft.apiKey === undefined;
  const readonlyUrl =
    !customUrl &&
    ['anthropic', 'google'].includes(draft.protocol) &&
    draft.baseUrl === DEFAULT_BASE_URL_BY_PROTOCOL[draft.protocol];
  const loadModels = async () => {
    modelRequest.current?.abort();
    const controller = new AbortController();
    modelRequest.current = controller;
    setLoadingModels(true);
    setError('');
    try {
      const data = savedKey
        ? await fetch(
            `/api/model-connections/${encodeURIComponent(draft.id)}/models?discover=1`,
            { signal: controller.signal },
          ).then((response) => response.json())
        : await fetchProviderModels(
            {
              protocol: draft.protocol,
              baseUrl: draft.baseUrl,
              apiKey: cleanByokApiKey(draft.apiKey ?? ''),
              apiVersion: draft.apiVersion,
            },
            controller.signal,
          );
      if (controller.signal.aborted) return;
      if (!data.ok || !Array.isArray(data.models))
        throw new Error(t('modelConnections.modelsFailed'));
      setDiscoveredModels(data.models);
      setDraft(current => ({ ...current, models: [...(current.models ?? []), ...data.models.filter((m: ProviderModelOption) => !current.models?.some(saved => saved.id === m.id)).map((m: ProviderModelOption) => ({ id: m.id, label: m.label }))] }));
    } catch {
      if (!controller.signal.aborted)
        setError(t('modelConnections.modelsFailed'));
    } finally {
      if (!controller.signal.aborted) setLoadingModels(false);
    }
  };
  let validUrl = false;
  try {
    const url = new URL(draft.baseUrl);
    validUrl =
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password;
  } catch {
    /* Incomplete URL. */
  }
  const complete = Boolean(
    draft.name.trim() &&
      validUrl &&
      draft.model.trim() &&
      (savedKey || draft.apiKey?.trim() || draft.requiresApiKey === false),
  );
  const validMaxTokens =
    draft.maxTokens === undefined ||
    (Number.isInteger(draft.maxTokens) &&
      draft.maxTokens >= MIN_MAX_TOKENS &&
      draft.maxTokens <= MAX_MAX_TOKENS);
  const save = async () => {
    if (!complete || !validMaxTokens) return;
    setSaving(true);
    onSavingChange?.(true);
    setError('');
    try {
      await saveModelConnection(draft.id, {
        ...draft,
        ...(draft.apiKey === undefined
          ? {}
          : { apiKey: cleanByokApiKey(draft.apiKey) }),
      });
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  };
  return (
    <fieldset
      disabled={saving}
      className={`${styles.form} ${standalone ? styles.standalone : ''}`}
    >
      <div className={styles.fields}>
        <label className="field">
          <span className="field-label">{t('modelConnections.provider')}</span>
          <SearchableModelSelect
            className="inline-switcher__select settings-model-select settings-model-select--byok"
            searchPlaceholder={t('modelConnections.provider')}
            aria-label={t('modelConnections.provider')}
            value={presetId}
            models={options}
            disabled={draft.id === 'lanz'}
            groupByCompany={false}
            renderOptionIcon={(option) => {
              const provider = presets.find(
                (provider) =>
                  `${provider.protocol}:${provider.baseUrl}` === option.id,
              );
              return (
                <ModelConnectionIcon
                  connection={
                    provider
                      ? {
                          id: '',
                          protocol:
                            provider.protocol as ConnectionDraft['protocol'],
                          baseUrl: provider.baseUrl,
                        }
                      : draft
                  }
                  size={16}
                />
              );
            }}
            onChange={(value) => {
              const provider = presets.find(
                (provider) =>
                  `${provider.protocol}:${provider.baseUrl}` === value,
              );
              if (!provider || provider.protocol === 'bedrock') return;
              setPresetId(value);
              setCustomUrl(false);
              setError('');
              setDraft({
                id: draft.id,
                name: provider.label,
                protocol: provider.protocol,
                baseUrl: provider.baseUrl,
                model: '',
                apiKey: '',
                requiresApiKey: provider.requiresApiKey !== false,
              });
            }}
          />
        </label>
        <label className="field">
          <span className="field-label">{t('modelConnections.name')}</span>
          <input
            aria-label={t('modelConnections.name')}
            value={draft.name}
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value })
            }
          />
        </label>
        <div className={styles.fullWidth}>
          <ByokKeyField
            apiKey={draft.apiKey ?? ''}
            apiKeyConfigured={savedKey}
            apiKeyConsoleLink={
              preset?.apiKeyConsoleLink ?? API_KEY_CONSOLE_LINKS[draft.protocol]
            }
            apiProtocol={draft.protocol}
            inputRef={null}
            autoFocus={false}
            placeholder={savedKey ? t('modelConnections.keepKey') : undefined}
            requiresApiKey={draft.requiresApiKey !== false}
            showApiKey={showKey}
            showApiKeyInvalid={false}
            labels={{
              apiHint: t('settings.apiHint'),
              apiKeyCleaned: t('settings.apiKeyCleaned'),
              apiKey: t('settings.apiKey'),
              apiKeyGetLink: t('settings.apiKeyGetLink'),
              apiKeyInvalid: t('settings.apiKeyInvalid'),
              hide: t('settings.hide'),
              hideKey: t('settings.hideKey'),
              required: t('settings.required'),
              show: t('settings.show'),
              showKey: t('settings.showKey'),
            }}
            onBlur={() => {
              if (draft.apiKey !== undefined)
                setDraft({ ...draft, apiKey: cleanByokApiKey(draft.apiKey) });
            }}
            onChange={(apiKey) =>
              setDraft({
                ...draft,
                apiKey:
                  !apiKey &&
                  apiKeyConfigured &&
                  initial.protocol === draft.protocol &&
                  initial.baseUrl === draft.baseUrl
                    ? undefined
                    : apiKey,
              })
            }
            onFocus={() => {}}
            onToggleShowApiKey={() => setShowKey((value) => !value)}
          />
        </div>
        {draft.id !== 'lanz' && !isFixedOriginGateway(draft.protocol) && (
          <div className={styles.fullWidth}>
            <ByokProviderBaseUrl
              apiProtocol={draft.protocol}
              inputRef={null}
              baseUrl={draft.baseUrl}
              baseUrlError={null}
              baseUrlInvalid={false}
              baseUrlReadOnly={readonlyUrl}
              baseUrlPlaceholder={
                draft.protocol === 'azure'
                  ? t('settings.azureBaseUrlPlaceholder')
                  : DEFAULT_BASE_URL_BY_PROTOCOL[draft.protocol]
              }
              labels={{
                baseUrl: t('settings.baseUrl'),
                required: t('settings.required'),
                customize: t('settings.baseUrlCustomize'),
                invalid: t('settings.baseUrlInvalid'),
                defaultHint: t('settings.baseUrlDefaultHint'),
                azureHint: t('settings.azureBaseUrlHint'),
              }}
              onBlur={() => {}}
              onFocus={() => {}}
              onCustomize={() => setCustomUrl(true)}
              onChange={(baseUrl) =>
                setDraft({ ...draft, baseUrl, apiKey: '' })
              }
            />
          </div>
        )}
        <div className="field">
          <span className="field-label">
            {t(
              draft.protocol === 'azure'
                ? 'settings.azureDeploymentModel'
                : 'inlineSwitcher.modelLabel',
            )}
          </span>
          <div className={styles.controlRow}>
            {draft.protocol === 'azure' ? (
              <input
                aria-label={t('settings.azureDeploymentModel')}
                value={draft.model}
                onChange={(event) =>
                  setDraft({ ...draft, model: event.target.value })
                }
              />
            ) : (
              <SearchableModelSelect
                className="inline-switcher__select settings-model-select settings-model-select--byok"
                searchPlaceholder={t('inlineSwitcher.modelLabel')}
                aria-label={t('inlineSwitcher.modelLabel')}
                models={models}
                value={draft.model}
                allowCustomValue
                emptyValueLabel={t('inlineSwitcher.modelDefault')}
                onChange={(model) => setDraft({ ...draft, model })}
              />
            )}
            {draft.protocol !== 'azure' && (
              <Button
                className={styles.fetch}
                disabled={
                  loadingModels ||
                  (!savedKey &&
                    draft.requiresApiKey !== false &&
                    !draft.apiKey?.trim())
                }
                onClick={() => void loadModels()}
              >
                {t(
                  loadingModels
                    ? 'settings.fetchModelsRunning'
                    : 'settings.fetchModels',
                )}
              </Button>
            )}
          </div>
          <span className="field-inline-status">
            {t(
              draft.protocol === 'azure'
                ? 'settings.azureDeploymentModelHint'
                : 'settings.suggestedModelsHint',
            )}
          </span>
        </div>
        {draft.protocol === 'azure' && (
          <label className="field">
            <span className="field-label">{t('settings.apiVersion')}</span>
            <input
              aria-label={t('settings.apiVersion')}
              placeholder="2024-10-21"
              value={draft.apiVersion ?? ''}
              onChange={(event) =>
                setDraft({ ...draft, apiVersion: event.target.value })
              }
            />
          </label>
        )}
        <label className="field">
          <span className="field-label">{t('settings.maxTokens')}</span>
          <input
            type="number"
            aria-label={t('settings.maxTokens')}
            min={MIN_MAX_TOKENS}
            max={MAX_MAX_TOKENS}
            step={1}
            value={draft.maxTokens ?? ''}
            onChange={(event) =>
              setDraft({
                ...draft,
                maxTokens: event.target.value
                  ? Number(event.target.value)
                  : undefined,
              })
            }
          />
          <span className="field-inline-status">
            {t('settings.maxTokensHint')}
          </span>
        </label>
        {(draft.protocol === 'senseaudio' || draft.protocol === 'aihubmix') && (
          <label className="field">
            <span className="field-label">{t('settings.byokImageModel')}</span>
            <SearchableModelSelect
              className="inline-switcher__select settings-model-select settings-model-select--byok"
              aria-label={t('settings.byokImageModel')}
              searchPlaceholder={t('settings.byokImageModel')}
              models={[
                { id: '', label: t('settings.byokModelDefaultOption') },
                ...imageModels,
              ]}
              value={draft.byokImageModel ?? ''}
              onChange={(byokImageModel) =>
                setDraft({ ...draft, byokImageModel })
              }
            />
          </label>
        )}
        {draft.protocol === 'aihubmix' && (
          <>
            <label className="field">
              <span className="field-label">
                {t('settings.byokVideoModel')}
              </span>
              <SearchableModelSelect
                className="inline-switcher__select settings-model-select settings-model-select--byok"
                aria-label={t('settings.byokVideoModel')}
                searchPlaceholder={t('settings.byokVideoModel')}
                models={[
                  { id: '', label: t('settings.byokModelDefaultOption') },
                  ...videoModels,
                ]}
                value={draft.byokVideoModel ?? ''}
                onChange={(byokVideoModel) =>
                  setDraft({ ...draft, byokVideoModel })
                }
              />
            </label>
            <label className="field">
              <span className="field-label">
                {t('settings.byokSpeechModel')}
              </span>
              <SearchableModelSelect
                className="inline-switcher__select settings-model-select settings-model-select--byok"
                aria-label={t('settings.byokSpeechModel')}
                searchPlaceholder={t('settings.byokSpeechModel')}
                models={[
                  { id: '', label: t('settings.byokModelDefaultOption') },
                  ...speechModels,
                ]}
                value={draft.byokSpeechModel ?? ''}
                onChange={(byokSpeechModel) =>
                  setDraft({ ...draft, byokSpeechModel })
                }
              />
            </label>
            <label className="field">
              <span className="field-label">
                {t('settings.byokSpeechVoice')}
              </span>
              <SearchableModelSelect
                className="inline-switcher__select settings-model-select settings-model-select--byok"
                aria-label={t('settings.byokSpeechVoice')}
                searchPlaceholder={t('settings.byokSpeechVoice')}
                models={[
                  { id: '', label: t('settings.byokModelDefaultOption') },
                  ...['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'].map(
                    (id) => ({ id, label: id }),
                  ),
                ]}
                value={draft.byokSpeechVoice ?? ''}
                onChange={(byokSpeechVoice) =>
                  setDraft({ ...draft, byokSpeechVoice })
                }
              />
            </label>
          </>
        )}
      </div>
      <ModelCatalogEditor models={draft.models ?? discoveredOptions.map(m => ({ id: m.id, label: m.label }))}
        onChange={models => setDraft({ ...draft, models })}
        onReset={() => setDraft({ ...draft, models: null })} />
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}
      <div className={styles.footer}>
        {!complete && (
          <span className={styles.hint}>
            {t('modelConnections.incomplete')}
          </span>
        )}
        <div className={styles.actions}>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            disabled={saving || !complete || !validMaxTokens}
            onClick={() => void save()}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </fieldset>
  );
}
