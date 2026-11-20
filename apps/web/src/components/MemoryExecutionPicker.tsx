import { useEffect, useState } from 'react';
import type { ConversationExecutionSelection, MemoryExtractionMaskedConfig } from '@open-design/contracts';
import type { AgentInfo, AppConfig } from '../types';
import { useT } from '../i18n';
import { useModelConnections } from '../state/model-connections';
import { UnifiedModelPicker } from './UnifiedModelPicker';
import styles from './MemoryExecutionPicker.module.css';
import { Button } from '@open-design/components';

export function MemoryExecutionPicker({ config, agents }: { config: AppConfig; agents: AgentInfo[] }) {
  const t = useT();
  const connections = useModelConnections();
  const [saved, setSaved] = useState<MemoryExtractionMaskedConfig | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    fetch('/api/memory').then(r => { if (!r.ok) throw new Error(t('modelConnections.saveFailed')); return r.json(); })
      .then(data => { if (active) { setSaved(data.extraction); setReady(true); } })
      .catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [t]);
  const save = async (selection: ConversationExecutionSelection | null) => {
    setBusy(true); setError('');
    const provider = selection?.kind === 'api'
      ? connections.find(c => c.id === selection.connectionId)?.protocol
      : selection?.kind === 'cli' && selection.agentId === 'claude' ? 'anthropic' : 'openai';
    try {
      const response = await fetch('/api/memory/config', { method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ extraction: selection ? { provider, model: selection.model, executionSelection: selection, apiKey: '' } : null }) });
      if (!response.ok) throw new Error(t('modelConnections.saveFailed'));
      setSaved((await response.json()).extraction);
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  };
  return <details className="agent-cli-env settings-memory-advanced">
    <summary className="agent-cli-env-summary">{t('settings.memoryModelInlineLabel')}</summary>
    <fieldset className={`agent-cli-env-body ${styles.body}`} disabled={!ready || busy}>
      <p className="hint">{saved ? (saved.executionSelection ? t('modelConnections.memoryFixed') : `${saved.provider} / ${saved.model}`) : t('settings.memoryModelInlineSameAsChat')}</p>
      <UnifiedModelPicker showManage={false} showReasoning={false} config={{ ...config, executionSelection: saved?.executionSelection ?? config.executionSelection }}
        agents={agents.filter(a => ['claude', 'codex', 'opencode'].includes(a.id))}
        onChange={selection => void save(selection)} onOpenSettings={() => {}} />
      <Button onClick={() => void save(null)} disabled={!saved}>{t('settings.memoryModelInlineSameAsChat')}</Button>
    </fieldset>
    {error && <p role="alert">{error}</p>}
  </details>;
}
