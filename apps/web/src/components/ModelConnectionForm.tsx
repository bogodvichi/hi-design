import { useEffect, useRef, useState } from 'react';
import type { ConnectionModelDefinition, ModelConnectionKeyResponse, PresetProviderModelsResponse, ProviderModelOption } from '@open-design/contracts';
import { fetchProviderModels } from '../providers/provider-models';
import {
  useByokImageModelOptions,
  useByokVideoModelOptions,
  useByokSpeechModelOptions,
} from '../media/aihubmix-image-models';
import { MemoryExecutionPicker, saveConnectionMemoryModel } from './MemoryExecutionPicker';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import { KNOWN_PROVIDERS, type KnownProvider } from '../state/config';
import {
  API_KEY_CONSOLE_LINKS,
  DEFAULT_BASE_URL_BY_PROTOCOL,
  isFixedOriginGateway,
} from '../state/apiProtocols';
import { apiProviderPresetInfo } from '../state/api-provider-presets';
import { saveModelConnection } from '../state/model-connections';
import { ByokKeyField } from './byok/ByokKeyField';
import { ByokProviderBaseUrl } from './byok/ByokProviderBaseUrl';
import { cleanByokApiKey } from './byok/validation';
import { SearchableModelSelect } from './modelOptions';
import { ModelConnectionIcon } from './ModelConnectionIcon';
import type { ConnectionDraft } from './ModelConnectionCards';
import styles from './ModelConnectionForm.module.css';
import { isValidModelTokenCount, ModelCatalogEditor } from './ModelCatalogEditor';

const CUSTOM_PROVIDER = 'custom';
const LANZ_PRESET_LABEL = 'lanz-openai';
const providerId = (provider: Pick<KnownProvider, 'protocol' | 'baseUrl'>) => `${provider.protocol}:${provider.baseUrl}`;
const preferredProviders = [LANZ_PRESET_LABEL, 'OpenAI', 'Anthropic (Claude)', 'Google Gemini', 'OpenRouter'];
const providerPriority = (name: string) => {
  const index = preferredProviders.indexOf(name);
  return index === -1 ? preferredProviders.length : index;
};
const presets = KNOWN_PROVIDERS.filter((provider) => provider.protocol !== 'bedrock').sort((a, b) =>
  providerPriority(a.label) - providerPriority(b.label) || a.label.localeCompare(b.label, 'en'));
const addablePresets = presets.filter((provider) => provider.label !== LANZ_PRESET_LABEL);
const customProtocols = [
  { id: 'openai', label: 'OpenAI API' },
  { id: 'anthropic', label: 'Anthropic API' },
  { id: 'google', label: 'Google Gemini API' },
  { id: 'azure', label: 'Azure OpenAI' },
  { id: 'ollama', label: 'Ollama' },
] as const;

function discoveredModelDefinition({ id, label, supportsImageInput }: ProviderModelOption): ConnectionModelDefinition {
  return { id, label, ...(typeof supportsImageInput === 'boolean' ? { supportsImageInput } : {}) };
}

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
  const availablePresets = initial.id === 'lanz' ? presets : addablePresets;
  const [draft, setDraft] = useState(initial);
  const [memoryModel, setMemoryModel] = useState<string | null | undefined>(undefined);
  const [presetId, setPresetId] = useState(() => {
    if (initial.protocol === 'azure') return 'azure:';
    return availablePresets.some((provider) => providerId(provider) === providerId(initial))
      ? providerId(initial) : CUSTOM_PROVIDER;
  });
  const [showKey, setShowKey] = useState(false);
  const [savedApiKey, setSavedApiKey] = useState<string | null>(null);
  const [keyReadFailed, setKeyReadFailed] = useState(false);
  const [keyReadAttempt, setKeyReadAttempt] = useState(0);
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
  const preset = availablePresets.find((provider) => providerId(provider) === presetId);
  const options = [
    ...availablePresets.map((provider) => ({
      id: providerId(provider),
      label: provider.label === LANZ_PRESET_LABEL ? 'Lanz' : provider.label,
    })),
    { id: CUSTOM_PROVIDER, label: t('modelConnections.customProvider') },
  ];
  const presetInfo = preset?.baseUrl === draft.baseUrl ? apiProviderPresetInfo(draft.baseUrl) : undefined;
  const catalogId = draft.models == null ? presetInfo?.catalog : undefined;
  const [publicCatalog, setPublicCatalog] = useState<{ id: string; models: ConnectionModelDefinition[] }>();
  useEffect(() => {
    if (!catalogId) return;
    const controller = new AbortController();
    void fetch(`/api/model-connections/preset-models?provider=${encodeURIComponent(catalogId)}`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const result = await response.json() as PresetProviderModelsResponse;
        if (!controller.signal.aborted && result.models?.length) setPublicCatalog({ id: catalogId, models: result.models });
      }).catch(() => {});
    return () => controller.abort();
  }, [catalogId]);
  const fallbackIds = presetInfo?.fallbackModels ?? preset?.preferredModels ?? [];
  const onlineModels = publicCatalog && publicCatalog.id === catalogId ? publicCatalog.models : null;
  const preferredOnlineModel = onlineModels?.find(({ id }) => id === fallbackIds[0]);
  const suggestions = onlineModels
    ? preferredOnlineModel ? [preferredOnlineModel, ...onlineModels.filter(({ id }) => id !== preferredOnlineModel.id)] : onlineModels
    : fallbackIds.map((id) => ({ id, label: id }));
  const catalog: ConnectionModelDefinition[] = draft.models ?? [
    ...discoveredModels.map(discoveredModelDefinition),
    ...suggestions.filter((model) => !discoveredModels.some(({ id }) => id === model.id)),
  ];
  // Preserve a custom selected model and its legacy limit when adopting the catalogue.
  const explicitModel = draft.model.trim() ? draft.model : '';
  const models: ConnectionModelDefinition[] = !explicitModel || catalog.some(model => model.id === explicitModel)
    ? catalog : [{ id: explicitModel, label: explicitModel }, ...catalog];
  const selectedModel = explicitModel || (models.find(model => model.id.trim())?.id ?? '');
  const editableModels = models.map(m => ({ ...m,
    maxOutputTokens: m.maxOutputTokens ?? draft.maxTokens,
  }));
  const savedKey =
    apiKeyConfigured &&
    initial.protocol === draft.protocol &&
    initial.baseUrl === draft.baseUrl &&
    draft.apiKey === undefined;
  useEffect(() => {
    if (!savedKey) return;
    const controller = new AbortController();
    async function readKey() {
      setKeyReadFailed(false);
      try {
        const response = await fetch(`/api/model-connections/${encodeURIComponent(initial.id)}/key`, {
          method: 'POST', signal: controller.signal, cache: 'no-store',
        });
        if (!response.ok) throw new Error();
        const { apiKey } = await response.json() as ModelConnectionKeyResponse;
        if (!apiKey) throw new Error();
        if (!controller.signal.aborted) setSavedApiKey(apiKey);
      } catch {
        if (!controller.signal.aborted) setKeyReadFailed(true);
      }
    }
    void readKey();
    return () => controller.abort();
  }, [initial.id, keyReadAttempt, savedKey]);
  const resetKeyVisibility = () => {
    setShowKey(false);
    setSavedApiKey(null);
    setKeyReadFailed(false);
  };
  const toggleKeyVisibility = () => {
    if (!showKey && savedKey && keyReadFailed) setKeyReadAttempt((attempt) => attempt + 1);
    setShowKey(!showKey);
  };
  const keyHint = savedKey && keyReadFailed ? 'modelConnections.keyRevealFailed'
    : savedKey && savedApiKey === null ? 'common.loading' : 'settings.apiHint';
  const readonlyUrl =
    !customUrl &&
    presetId !== CUSTOM_PROVIDER &&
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
      const found: ProviderModelOption[] = data.models;
      const definitions = found.map(discoveredModelDefinition);
      const discoveredById = new Map(definitions.map((model) => [model.id, model]));
      setDiscoveredModels(found);
      setDraft((current) => {
        const saved = current.models ?? [];
        const savedIds = new Set(saved.map((model) => model.id));
        const updated = saved.map((model) => {
          const supportsImageInput = discoveredById.get(model.id)?.supportsImageInput;
          return supportsImageInput === undefined ? model : { ...model, supportsImageInput };
        });
        return {
          ...current,
          models: [...updated, ...definitions.filter((model) => !savedIds.has(model.id))].slice(0, 500),
        };
      });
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
      selectedModel &&
      (savedKey || draft.apiKey?.trim() || draft.requiresApiKey === false),
  );
  const validCatalog = editableModels.length > 0 && editableModels.every((m, i) =>
    m.id.trim() && !editableModels.slice(0, i).some(other => other.id.trim() === m.id.trim())
    && [m.contextWindow, m.maxOutputTokens].every(isValidModelTokenCount)
    && !(m.contextWindow && m.maxOutputTokens && m.maxOutputTokens > m.contextWindow));
  const save = async () => {
    if (!complete || !validCatalog) return;
    setSaving(true);
    onSavingChange?.(true);
    setError('');
    try {
      await saveModelConnection(draft.id, {
        ...draft,
        model: selectedModel,
        models: editableModels,
        maxTokens: undefined,
        ...(draft.apiKey === undefined
          ? {}
          : { apiKey: cleanByokApiKey(draft.apiKey) }),
      });
      if (memoryModel !== undefined) await saveConnectionMemoryModel('api', draft.id, memoryModel);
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
              const provider = availablePresets.find(
                (provider) => providerId(provider) === option.id,
              );
              return (
                <ModelConnectionIcon
                  connection={
                    provider
                      ? {
                          id: provider.label === LANZ_PRESET_LABEL ? 'lanz' : '',
                          protocol:
                            provider.protocol as ConnectionDraft['protocol'],
                          baseUrl: provider.baseUrl,
                        }
                      : undefined
                  }
                  size={16}
                />
              );
            }}
            onChange={(value) => {
              if (value === presetId) return;
              const provider = availablePresets.find((provider) => providerId(provider) === value);
              if (value !== CUSTOM_PROVIDER && (!provider || provider.protocol === 'bedrock')) return;
              resetKeyVisibility();
              setMemoryModel(undefined);
              setPresetId(value);
              setCustomUrl(false);
              setError('');
              setDraft({
                id: draft.id,
                name: provider?.label ?? '',
                protocol: provider && provider.protocol !== 'bedrock' ? provider.protocol : 'openai',
                baseUrl: provider?.baseUrl ?? '',
                model: '',
                apiKey: '',
                requiresApiKey: provider?.requiresApiKey !== false,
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
        {presetId === CUSTOM_PROVIDER && draft.id !== 'lanz' && (
          <label className="field">
            <span className="field-label">{t('settings.protocolAria')}</span>
            <SearchableModelSelect
              className="inline-switcher__select settings-model-select settings-model-select--byok"
              aria-label={t('settings.protocolAria')}
              searchPlaceholder={t('settings.protocolAria')}
              value={draft.protocol}
              models={[...customProtocols]}
              renderOptionIcon={(option) => {
                const protocol = customProtocols.find(({ id }) => id === option.id)?.id;
                return protocol ? <ModelConnectionIcon
                  connection={{ id: '', protocol, baseUrl: DEFAULT_BASE_URL_BY_PROTOCOL[protocol] }}
                  size={16}
                /> : null;
              }}
              onChange={(value) => {
                const protocol = customProtocols.find((option) => option.id === value)?.id;
                if (!protocol || protocol === draft.protocol) return;
                resetKeyVisibility();
                setMemoryModel(undefined);
                setDraft({ ...draft, protocol, apiKey: '', apiVersion: undefined });
              }}
            />
          </label>
        )}
        {presetId === CUSTOM_PROVIDER && draft.id !== 'lanz' && (
          <div className="field">
            <span className="field-label">{t('modelConnections.requiresApiKey')}</span>
            <span className={styles.keyRequirementControl}>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={t('modelConnections.requiresApiKey')}
                  checked={draft.requiresApiKey !== false}
                  onChange={(event) => setDraft({ ...draft, requiresApiKey: event.target.checked })}
                />
                <span className="toggle-slider" aria-hidden="true" />
              </label>
            </span>
          </div>
        )}
        <div className={styles.fullWidth}>
          <ByokKeyField
            apiKey={draft.apiKey ?? (savedKey ? savedApiKey ?? '' : '')}
            apiKeyConfigured={savedKey}
            apiKeyConsoleLink={
              preset ? preset.apiKeyConsoleLink ?? API_KEY_CONSOLE_LINKS[draft.protocol] : undefined
            }
            apiProtocol={draft.protocol}
            inputRef={null}
            autoFocus={false}
            requiresApiKey={draft.requiresApiKey !== false}
            showApiKey={showKey}
            showApiKeyInvalid={false}
            labels={{
              apiHint: t(keyHint),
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
            onChange={(apiKey) => {
              setDraft({
                ...draft,
                apiKey:
                  !apiKey && draft.requiresApiKey !== false &&
                  apiKeyConfigured &&
                  initial.protocol === draft.protocol &&
                  initial.baseUrl === draft.baseUrl
                    ? undefined
                    : apiKey,
              });
            }}
            onFocus={() => {}}
            onToggleShowApiKey={toggleKeyVisibility}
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
              onChange={(baseUrl) => {
                resetKeyVisibility();
                setDraft({ ...draft, baseUrl, apiKey: '' });
              }}
            />
          </div>
        )}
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
      <ModelCatalogEditor key={presetId} models={editableModels} selectedModel={selectedModel}
        onChange={(models, selectedModel) => setDraft({ ...draft, models, model: selectedModel, maxTokens: undefined })}
        onReset={() => setDraft({ ...draft, models: null, maxTokens: undefined })}
        onFetch={draft.protocol === 'azure' ? undefined : () => void loadModels()}
        fetching={loadingModels} canFetch={savedKey || draft.requiresApiKey === false || Boolean(draft.apiKey?.trim())} />
      <div className={styles.fields}>
        <MemoryExecutionPicker key={`${draft.id}:${presetId}`} kind="api" id={draft.id}
          provider={draft.protocol} baseUrl={draft.baseUrl} models={models} onChange={setMemoryModel} />
      </div>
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
            disabled={saving || !complete || !validCatalog}
            onClick={() => void save()}
          >
            {t('common.save')}
          </Button>
        </div>
      </div>
    </fieldset>
  );
}
