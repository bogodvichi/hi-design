import { useState } from 'react';
import { Button } from '@open-design/components';
import type {
  ModelConnection,
  SaveModelConnectionRequest,
} from '@open-design/contracts';
import { useT } from '../i18n';
import { KNOWN_PROVIDERS } from '../state/config';
import {
  refreshModelConnections,
  saveModelConnection,
  useModelConnections,
} from '../state/model-connections';
import styles from './UnifiedModelPicker.module.css';

export function ModelConnectionCards() {
  const t = useT();
  const connections = useModelConnections();
  const [draft, setDraft] = useState<
    (SaveModelConnectionRequest & { id: string }) | null
  >(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const edit = (c: ModelConnection) => {
    setError('');
    setDraft({
      id: c.id,
      name: c.name,
      protocol: c.protocol,
      baseUrl: c.baseUrl,
      model: c.model,
      apiVersion: c.apiVersion,
      requiresApiKey: c.requiresApiKey,
    });
  };
  const renderForm = () =>
    draft && (
      <>
        <label className={styles.field}>
          {t('modelConnections.provider')}
          <select
            value={`${draft.protocol}:${draft.baseUrl}`}
            disabled={draft.id === 'lanz'}
            onChange={(e) => {
              const p = KNOWN_PROVIDERS.find(
                (p) => `${p.protocol}:${p.baseUrl}` === e.target.value,
              );
              if (p && p.protocol !== 'bedrock')
                setDraft({
                  ...draft,
                  name: p.label,
                  protocol: p.protocol,
                  baseUrl: p.baseUrl,
                  model: '',
                  apiKey: '',
                  requiresApiKey: p.requiresApiKey !== false,
                });
            }}
          >
            {!KNOWN_PROVIDERS.some(
              (p) =>
                p.protocol === draft.protocol && p.baseUrl === draft.baseUrl,
            ) && (
              <option value={`${draft.protocol}:${draft.baseUrl}`}>
                {draft.name} ({draft.protocol})
              </option>
            )}
            {KNOWN_PROVIDERS.filter((p) => p.protocol !== 'bedrock').map(
              (p) => (
                <option
                  key={`${p.protocol}:${p.baseUrl}`}
                  value={`${p.protocol}:${p.baseUrl}`}
                >
                  {p.label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className={styles.field}>
          {t('modelConnections.name')}
          <input
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label className={styles.field}>
          Base URL
          <input
            value={draft.baseUrl}
            disabled={draft.id === 'lanz'}
            onChange={(e) =>
              setDraft({ ...draft, baseUrl: e.target.value, apiKey: '' })
            }
          />
        </label>
        <label className={styles.field}>
          API Key
          <input
            type="password"
            autoComplete="new-password"
            value={draft.apiKey ?? ''}
            placeholder={t('modelConnections.keepKey')}
            onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
          />
        </label>
        <label className={styles.field}>
          {t('inlineSwitcher.modelLabel')}
          <input
            value={draft.model}
            onChange={(e) => setDraft({ ...draft, model: e.target.value })}
          />
        </label>
        {draft.protocol === 'azure' && (
          <label className={styles.field}>
            API Version
            <input
              value={draft.apiVersion ?? ''}
              onChange={(e) =>
                setDraft({ ...draft, apiVersion: e.target.value })
              }
            />
          </label>
        )}
        <div className={styles.actions}>
          <Button onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
          <Button
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              setError('');
              try {
                await saveModelConnection(draft.id, draft);
                setDraft(null);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              } finally {
                setSaving(false);
              }
            }}
          >
            {t('common.save')}
          </Button>
        </div>
      </>
    );
  return (
    <div className={styles.cards}>
      {connections.map((c) => (
        <section className={styles.card} key={c.id}>
          <div className={styles.summary}>
            <strong>{c.name}</strong>
            <Button onClick={() => edit(c)}>
              {t('modelConnections.configure')}
            </Button>
          </div>
          {draft?.id === c.id ? (
            renderForm()
          ) : (
            <>
              <span className={styles.meta}>
                {c.baseUrl} · {c.model || t('inlineSwitcher.modelDefault')}
              </span>
              <span className={styles.meta}>
                {c.apiKeyConfigured
                  ? t('settings.mediaProviderConfigured')
                  : t('settings.mediaProviderUnset')}
              </span>
            </>
          )}
          {c.id !== 'lanz' && draft?.id !== c.id && (
            <Button
              onClick={async () => {
                const r = await fetch(
                  `/api/model-connections/${encodeURIComponent(c.id)}`,
                  { method: 'DELETE' },
                );
                if (r.ok) await refreshModelConnections();
                else setError(t('modelConnections.saveFailed'));
              }}
            >
              {t('modelConnections.remove')}
            </Button>
          )}
        </section>
      ))}
      {draft && !connections.some((c) => c.id === draft.id) && (
        <section className={styles.card}>{renderForm()}</section>
      )}
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}
      <Button
        onClick={() => {
          setError('');
          setDraft({
            id: crypto.randomUUID(),
            name: 'OpenAI',
            protocol: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            apiKey: '',
            model: '',
          });
        }}
      >
        {t('modelConnections.add')}
      </Button>
    </div>
  );
}
