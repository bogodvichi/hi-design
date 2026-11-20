import type { ConnectionModelDefinition } from '@open-design/contracts';
import { Button } from '@open-design/components';
import { useT } from '../i18n';
import styles from './ModelCatalogEditor.module.css';
export function ModelCatalogEditor({ models, onChange, onReset }: {
  models: ConnectionModelDefinition[]; onChange: (models: ConnectionModelDefinition[]) => void; onReset: () => void;
}) {
  const t = useT();
  const update = (index: number, patch: Partial<ConnectionModelDefinition>) => onChange(models.map((m, i) => i === index ? { ...m, ...patch } : m));
  const move = (index: number, offset: number) => { const next = [...models]; [next[index], next[index + offset]] = [next[index + offset]!, next[index]!]; onChange(next); };
  return <div className={styles.catalog}>
    <div className={styles.header}><span>{t('modelConnections.catalog')}</span><Button onClick={onReset}>{t('modelConnections.restoreCatalog')}</Button></div>
    {models.map((model, index) => <details className={styles.row} key={index}>
      <summary>{model.label || model.id || t('modelConnections.newModel')}</summary>
      <div className={styles.fields}>
        <label className="field"><span>{t('modelConnections.modelId')}</span><input value={model.id} onChange={e => update(index, { id: e.target.value })} /></label>
        <label className="field"><span>{t('modelConnections.displayName')}</span><input value={model.label} placeholder={model.id} onChange={e => update(index, { label: e.target.value })} /></label>
        <label className="field"><span>{t('modelConnections.contextWindow')}</span><input type="number" min={1} value={model.contextWindow ?? ''} onChange={e => update(index, { contextWindow: e.target.value ? Number(e.target.value) : undefined })} /></label>
        <label className="field"><span>{t('settings.maxTokens')}</span><input type="number" min={1} value={model.maxOutputTokens ?? ''} onChange={e => update(index, { maxOutputTokens: e.target.value ? Number(e.target.value) : undefined })} /></label>
      </div>
      <div className={styles.actions}>
        <Button disabled={index === 0} onClick={() => move(index, -1)}>{t('modelConnections.moveUp')}</Button>
        <Button disabled={index === models.length - 1} onClick={() => move(index, 1)}>{t('modelConnections.moveDown')}</Button>
        <Button onClick={() => onChange(models.filter((_, i) => i !== index))}>{t('modelConnections.remove')}</Button>
      </div>
    </details>)}
    <Button onClick={() => onChange([...models, { id: '', label: '' }])}>{t('modelConnections.addModel')}</Button>
  </div>;
}
