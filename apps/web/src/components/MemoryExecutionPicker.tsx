import { useEffect, useState } from 'react';
import { memoryModelForConnection, type MemoryListResponse, type ProviderModelOption } from '@open-design/contracts';
import { useT } from '../i18n';
import { SearchableModelSelect } from './modelOptions';

export async function saveConnectionMemoryModel(kind: 'api' | 'cli', id: string, model: string | null) {
  const response = await fetch('/api/memory/config', { method: 'PATCH', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ connectionModel: { kind, id, model } }) });
  if (!response.ok) throw new Error('Could not save Memory model');
}

/** API forms stage changes until Save; CLI cards save a selection immediately. */
export function MemoryExecutionPicker({ kind, id, provider, baseUrl, models, onChange }: {
  kind: 'api' | 'cli'; id: string; provider?: string; baseUrl?: string;
  models: readonly ProviderModelOption[]; onChange?: (model: string | null) => void;
}) {
  const t = useT();
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setBusy(true);
    fetch('/api/memory').then(async response => {
      if (!response.ok) throw new Error(t('modelConnections.saveFailed'));
      const data: MemoryListResponse = await response.json();
      if (active) setValue(memoryModelForConnection(data.connectionModels, data.extraction, { kind, id, provider, baseUrl }));
    }).catch(() => { if (active) setError(t('modelConnections.saveFailed')); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [kind, id, provider, baseUrl, t]);
  const change = async (model: string) => {
    const next = model || null;
    if (onChange) { setValue(next); onChange(next); return; }
    setBusy(true); setError('');
    try { await saveConnectionMemoryModel(kind, id, next); setValue(next); }
    catch { setError(t('modelConnections.saveFailed')); }
    finally { setBusy(false); }
  };
  return <div className="field">
    <span className="field-label">{t('settings.memoryModelInlineLabel')}</span>
    <SearchableModelSelect className="inline-switcher__select settings-model-select"
      aria-label={t('settings.memoryModelInlineLabel')} searchPlaceholder={t('settings.memoryModelInlineLabel')}
      models={[{ id: '', label: t('settings.memoryModelInlineSameAsChat') }, ...models.filter(m => m.id !== '' && m.id !== 'default')]}
      value={value ?? ''} allowCustomValue disabled={busy} groupByCompany={false}
      onChange={model => void change(model)} />
    {error && <span role="alert">{error}</span>}
  </div>;
}
