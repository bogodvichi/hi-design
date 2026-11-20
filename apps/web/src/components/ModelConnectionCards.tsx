import { useState } from 'react';
import { Button } from '@open-design/components';
import type {
  ModelConnection,
  SaveModelConnectionRequest,
} from '@open-design/contracts';
import { useT } from '../i18n';
import {
  refreshModelConnections,
  useModelConnections,
} from '../state/model-connections';
import { ModelConnectionForm } from './ModelConnectionForm';
import { ModelConnectionIcon } from './ModelConnectionIcon';
import { Icon } from './Icon';
import styles from './ModelConnectionCards.module.css';

export type ConnectionDraft = SaveModelConnectionRequest & { id: string };

export function ModelConnectionCards() {
  const t = useT();
  const connections = useModelConnections();
  const [draft, setDraft] = useState<ConnectionDraft | null>(null);
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const creating = Boolean(
    draft && !connections.some((connection) => connection.id === draft.id),
  );
  const orderedConnections = [...connections].sort(
    (a, b) => Number(b.id === 'lanz') - Number(a.id === 'lanz'),
  );
  const edit = ({
    apiKeyConfigured: _configured,
    ...connection
  }: ModelConnection) => {
    setError('');
    setDraft(connection);
  };
  const remove = async (id: string) => {
    setRemoving(id);
    setError('');
    try {
      const response = await fetch(
        `/api/model-connections/${encodeURIComponent(id)}`,
        { method: 'DELETE' },
      );
      if (!response.ok) throw new Error(t('modelConnections.saveFailed'));
      await refreshModelConnections();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setRemoving(null);
    }
  };
  return (
    <div className={`agent-grid agent-grid-installed ${styles.cards}`}>
      {orderedConnections.map((connection) => (
        <section
          className={`agent-card agent-card-installed ${connection.id === 'lanz' ? styles.presetCard : ''}`}
          key={connection.id}
        >
          <div className="agent-card-main">
            <div className={styles.identity}>
              <ModelConnectionIcon connection={connection} size={26} />
              <strong>{connection.name}</strong>
              <span
                className={styles.status}
                data-availability={connection.availability ?? 'unknown'}
              >
                <span className={styles.statusDot} aria-hidden="true" />
                {t(`modelConnections.${connection.availability ?? 'unknown'}`)}
              </span>
            </div>
            <div className={styles.controls}>
              <Button
                className={styles.configure}
                disabled={Boolean(removing) || saving}
                onClick={() => edit(connection)}
              >
                {t('modelConnections.configure')}
              </Button>
              {connection.id !== 'lanz' && (
                <Button
                  className={styles.remove}
                  disabled={Boolean(removing) || saving}
                  onClick={() => void remove(connection.id)}
                >
                  {t('modelConnections.remove')}
                </Button>
              )}
            </div>
          </div>
          {draft?.id === connection.id && (
            <ModelConnectionForm
              key={draft.id}
              initial={draft}
              apiKeyConfigured={connection.apiKeyConfigured}
              onSavingChange={setSaving}
              onClose={() => setDraft(null)}
            />
          )}
        </section>
      ))}
      {creating && draft && (
        <section className="agent-card agent-card-installed">
          <ModelConnectionForm
            key={draft.id}
            initial={draft}
            standalone
            onSavingChange={setSaving}
            onClose={() => setDraft(null)}
          />
        </section>
      )}
      {error && (
        <div role="alert" className={styles.error}>
          {error}
        </div>
      )}
      {!creating && (
        <Button
          className={styles.add}
          disabled={Boolean(removing) || saving}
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
          <Icon name="plus" size={18} />
          {t('modelConnections.add')}
        </Button>
      )}
    </div>
  );
}
