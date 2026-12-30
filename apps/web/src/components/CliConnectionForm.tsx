import type { Dispatch, SetStateAction } from 'react';
import { useState } from 'react';
import { Button } from '@open-design/components';
import type { AgentInfo, AgentModelChoice, AppConfig } from '../types';
import { useT } from '../i18n';
import type { Dict } from '../i18n/types';
import { cliEnvFieldsForAgent, updateAgentCliEnvValue } from '../state/cli-configuration';
import { defaultAgentModelId, effectiveAgentModelChoice } from './agentModelSelection';
import { CUSTOM_MODEL_SENTINEL, SearchableModelSelect } from './modelOptions';
import { MemoryExecutionPicker } from './MemoryExecutionPicker';
import { reasoningEffortForModelChange } from './reasoningEffort';
import styles from './ModelConnectionForm.module.css';
import cliStyles from './SettingsCliCards.module.css';

const cliSetupHints: Partial<Record<string, keyof Dict>> = {
  qoder: 'settings.cliSetupQoder',
  mimo: 'settings.cliSetupMimo',
  kimi: 'settings.cliSetupKimi',
  qwen: 'settings.cliSetupQwen',
  'grok-build': 'settings.cliSetupGrok',
  'trae-cli': 'settings.cliSetupTrae',
  codebuddy: 'settings.cliSetupCodeBuddy',
  opencode: 'settings.cliSetupOpenCode',
  claude: 'settings.cliSetupClaude',
  codex: 'settings.cliSetupCodex',
  copilot: 'settings.cliSetupCopilot',
};

/** All fields belong to the card draft; only the explicit Save commits it. */
export function CliConnectionForm({ agent, value, memoryModel, onChange, onMemoryChange, onSave, onCancel, saving, error }: {
  agent: AgentInfo; value: AppConfig; onChange: Dispatch<SetStateAction<AppConfig>>;
  memoryModel?: string | null;
  onMemoryChange: (model: string | null) => void;
  onSave: () => void; onCancel: () => void; saving: boolean; error: string;
}) {
  const t = useT();
  const choice = value.agentModels?.[agent.id] ?? {};
  const effective = effectiveAgentModelChoice(agent, choice) ?? choice;
  const models = (agent.models ?? []).map(model => model.id === 'default'
    ? { ...model, label: t('settings.modelUsesCliDefault') } : model);
  const allowCustom = agent.supportsCustomModel !== false;
  const [customEditing, setCustomEditing] = useState(false);
  const isHarness = agent.id === 'deepseek-harness';
  const profile = value.agentCliEnv?.[agent.id]?.OD_DSH_MODEL_PROFILE ?? 'web';
  const [originalProfile] = useState(profile);
  const profileChanged = isHarness && profile !== originalProfile;
  const modelValue = choice.model ?? effective.model ?? defaultAgentModelId(agent) ?? '';
  const custom = allowCustom && (customEditing || Boolean(modelValue && !models.some(model => model.id === modelValue)));
  const model = models.find(model => model.id === modelValue);
  const reasoning = model?.reasoningOptions ?? agent.reasoningOptions ?? [];
  const tiers = model?.serviceTierOptions ?? [];
  const fields = cliEnvFieldsForAgent(agent.id);
  const setupHint = cliSetupHints[agent.id];
  const setChoice = (patch: Partial<AgentModelChoice>) => onChange(current => {
    const next = { ...current.agentModels?.[agent.id], ...patch };
    for (const key of Object.keys(patch) as Array<keyof AgentModelChoice>) {
      if (patch[key] === undefined) delete next[key];
    }
    return { ...current, agentModels: { ...current.agentModels, [agent.id]: next } };
  });
  return <fieldset disabled={saving} className={`${styles.form} ${cliStyles.form}`}>
    {setupHint && <p className={styles.hint}>{t(setupHint)}</p>}
    <div className={styles.fields}>
      {isHarness && <label className="field"><span className="field-label">{t('settings.dshModelProfile')}</span>
        <SearchableModelSelect className="inline-switcher__select settings-model-select"
          aria-label={t('settings.dshModelProfile')} searchPlaceholder={t('designs.searchPlaceholder')}
          groupByCompany={false} value={profile}
          models={['web', 'desktop', 'open-design'].map(id => ({ id, label: id }))}
          onChange={id => {
            onChange(current => updateAgentCliEnvValue(current, agent.id, 'OD_DSH_MODEL_PROFILE', id));
            setChoice({ model: 'default', reasoning: undefined, serviceTier: undefined });
          }} />
      </label>}
      {profileChanged && <p className={styles.hint}>{t('settings.dshSaveProfile')}</p>}
      {!profileChanged && (models.length > 0 || allowCustom) && <label className="field">
        <span className="field-label">{t('settings.modelPicker')}
          <span className={`agent-model-source-badge ${agent.modelsSource ?? 'fallback'}`} aria-hidden="true">
            {t(agent.modelsSource === 'live' ? 'settings.modelSourceLive' : 'settings.modelSourceFallback')}
          </span>
        </span>
        <SearchableModelSelect className="inline-switcher__select settings-model-select"
          aria-label={t('settings.modelPicker')} searchPlaceholder={t('designs.searchPlaceholder')}
          searchInputTestId={`settings-agent-model-search-${agent.id}`} popoverTestId={`settings-agent-model-popover-${agent.id}`}
          models={models} value={custom ? CUSTOM_MODEL_SENTINEL : modelValue} groupByCompany={false}
          additionalOptions={allowCustom ? [{ value: CUSTOM_MODEL_SENTINEL, label: t('settings.modelCustom') }] : undefined}
          onChange={modelId => {
            setCustomEditing(modelId === CUSTOM_MODEL_SENTINEL);
            const nextModel = models.find(model => model.id === modelId);
            setChoice({ model: modelId === CUSTOM_MODEL_SENTINEL ? '' : modelId,
              reasoning: reasoningEffortForModelChange(
                nextModel?.reasoningOptions ?? agent.reasoningOptions,
                choice.reasoning,
              ),
              serviceTier: nextModel?.serviceTierOptions?.some(option => option.id === choice.serviceTier) ? choice.serviceTier : undefined });
          }} />
      </label>}
      {isHarness && !profileChanged && !models.some(option => option.id !== 'default') &&
        <p className={styles.hint}>{t('settings.dshEmptyModels')}</p>}
      {custom && <label className="field"><span className="field-label">{t('settings.modelCustomLabel')}</span>
        <input value={modelValue} placeholder={t('settings.modelCustomPlaceholder')}
          onChange={event => setChoice({ model: event.target.value.trim(), serviceTier: undefined })} />
      </label>}
      {['claude', 'codex', 'opencode'].includes(agent.id) && <MemoryExecutionPicker kind="cli" id={agent.id}
        models={models} draftValue={memoryModel} onChange={onMemoryChange} />}
      {reasoning.length > 0 && <label className="field"><span className="field-label">{t('settings.reasoningPicker')}</span>
        <SearchableModelSelect className="inline-switcher__select settings-model-select"
          aria-label={t('settings.reasoningPicker')} searchPlaceholder={t('settings.reasoningPicker')}
          models={reasoning} groupByCompany={false}
          value={reasoning.some(option => option.id === effective.reasoning) ? effective.reasoning! : reasoning.find(option => option.default)?.id ?? reasoning[0]!.id}
          onChange={reasoning => setChoice({ reasoning })} />
      </label>}
      {tiers.length > 0 && <label className="field"><span className="field-label">{t('settings.cliServiceTier')}</span>
        <SearchableModelSelect className="inline-switcher__select settings-model-select"
          aria-label={t('settings.cliServiceTier')} searchPlaceholder={t('settings.cliServiceTier')}
          models={tiers} groupByCompany={false} value={choice.serviceTier ?? ''}
          additionalOptions={[{ value: '', label: t('settings.modelUsesCliDefault') }]}
          onChange={serviceTier => setChoice({ serviceTier: serviceTier || undefined })} />
      </label>}
    </div>
    {fields.length > 0 && <details className={cliStyles.advanced} data-testid="settings-cli-env">
      <summary className={cliStyles.disclosureSummary}>{t('settings.cliEnvTitle')}</summary>
      {fields.some(field => field.secret) && <p className={styles.hint}>{t('settings.cliEnvHint')}</p>}
      <div className={styles.fields}>{fields.map(field => <label className="field" key={field.envKey}>
        <span className="field-label">{t(field.labelKey)}{field.labelSuffix ? ` (${field.labelSuffix})` : ''}</span>
        <input type={field.secret ? 'password' : 'text'} value={value.agentCliEnv?.[agent.id]?.[field.envKey] ?? ''}
          placeholder={field.placeholder} spellCheck={false} autoComplete="off"
          onChange={event => onChange(current => updateAgentCliEnvValue(current, agent.id, field.envKey, event.target.value))} />
      </label>)}</div>
    </details>}
    {error && <div role="alert" className={styles.error}>{error}</div>}
    <div className={styles.footer}><div className={styles.actions}>
      <Button onClick={onCancel}>{t('common.cancel')}</Button>
      <Button variant="primary" disabled={saving || (custom && !modelValue.trim())} onClick={onSave}>{t('common.save')}</Button>
    </div></div>
  </fieldset>;
}
