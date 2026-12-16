import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { ManualEditBridgeMessage, ManualEditStyles, ManualEditTreeNode } from '../edit-mode/types';
import { Variables } from './ManualEditFields';
import { ManualEditVariables, type SaveVariable } from './ManualEditVariables';
import { variableGraph, boundVariable, compatibleValue, variableName, type EditVariable } from '../edit-mode/variables';
import { useT } from '../i18n';
import { Icon } from './Icon';
import css from './ManualEditControls.module.css';

type Field = keyof ManualEditStyles;
type Anchor = Pick<DOMRect, 'left' | 'top' | 'bottom'>;
type Popup =
  | { kind: 'tree'; nodes: ManualEditTreeNode[]; anchor: Anchor }
  | { kind: 'value'; key: Field; anchor: Anchor; button: HTMLButtonElement };

export function ManualEditControls({ frame, id, files, styles, onApply, pageName, source, onSave, busy, children }: {
  frame?: RefObject<HTMLIFrameElement | null>;
  id: string;
  files: EditVariable[];
  styles: ManualEditStyles;
  onApply: (field: Field, value: string) => void;
  pageName: string;
  source: string;
  onSave?: SaveVariable;
  busy?: boolean;
  children: (layers: ReactNode, configuration: ReactNode) => ReactNode;
}) {
  const t = useT();
  const [editing, setEditing] = useState<{ name?: string } | null>(null);
  const [live, setLive] = useState<EditVariable[]>([]);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [query, setQuery] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const values = useMemo(() => {
    const names = new Set(live.map(item => item.name));
    const graph = variableGraph(files);
    return [...live, ...files.filter(item => !names.has(item.name))
      .map(item => ({ ...item, value: graph.trace(item).resolved ?? '' }))];
  }, [live, files]);

  useLayoutEffect(() => {
    setPopup(null);
    setLive([]);
    if (!id || !frame) return;
    function receive(event: MessageEvent<ManualEditBridgeMessage>) {
      const iframe = frame?.current;
      if (!iframe?.contentWindow || event.source !== iframe.contentWindow) return;
      const data = event.data;
      if (data?.type === 'od-edit-dismiss') setPopup(null);
      if (data?.type === 'od-edit-variables' && data.id === id && data.values) {
        setLive(Object.entries(data.values).filter(([name, value]) => variableName.test(name) && typeof value === 'string')
          .map(([name, value]) => ({ name, value })));
      }
      if (data?.type !== 'od-edit-tree' || data.id !== id || !Array.isArray(data.nodes)
        || !data.nodes.every(node => node && typeof node.id === 'string' && typeof node.label === 'string'
          && typeof node.tag === 'string' && Number.isInteger(node.depth))) return;
      const rect = iframe.getBoundingClientRect();
      const scale = iframe.offsetWidth ? rect.width / iframe.offsetWidth : 1;
      const anchor = data.anchor ? {
        left: rect.left + data.anchor.x * scale,
        top: rect.top + data.anchor.y * scale,
        bottom: rect.top + (data.anchor.y + data.anchor.height) * scale,
      } : trigger.current?.getBoundingClientRect();
      if (anchor) setPopup(current => current?.kind === 'tree' ? null : { kind: 'tree', nodes: data.nodes, anchor });
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [id, frame]);

  useEffect(() => {
    if (!popup) return;
    const close = () => setPopup(null);
    function outside(event: Event) {
      const el = event.target;
      if (!(el instanceof Element) || menu.current?.contains(el) || trigger.current?.contains(el)
        || el.closest('[data-variable-field]')) return;
      // A scroll that brought the button into view can arrive after its click.
      // Only dismiss a variable picker when its anchor has actually moved.
      if (event.type === 'scroll' && popup?.kind === 'value') {
        const rect = popup.button.getBoundingClientRect();
        if (rect.left === popup.anchor.left && rect.top === popup.anchor.top) return;
      }
      close();
    }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    }
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('scroll', outside, true);
    window.addEventListener('keydown', escape, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('scroll', outside, true);
      window.removeEventListener('keydown', escape, true);
      window.removeEventListener('resize', close);
    };
  }, [popup]);

  const field = popup?.kind === 'value' ? popup.key : undefined;
  const current = field && boundVariable(styles[field]);
  const options = useMemo(() => field ? values.filter(item => compatibleValue(field, item.value)) : [], [field, values]);
  const fixed = options.find(item => !item.source && item.name === current);
  const search = query.trim().toLowerCase();
  const filtered = search ? options.filter(({ name, value, source }) =>
    [name, value, source].join(' ').toLowerCase().includes(search)) : options;
  function apply(value: string) {
    if (field) onApply(field, value);
    setPopup(null);
  }
  const layers = id && frame ? (
    <button type="button" ref={trigger} className={css.layers} aria-label={t('manualEdit.nearbyLayers')}
      title={t('manualEdit.nearbyLayers')} aria-expanded={popup?.kind === 'tree'}
      onClick={() => frame.current?.contentWindow?.postMessage({ type: 'od-edit-request-tree', id }, '*')}>
      <Icon name="chevron-down" size={18} />
    </button>
  ) : null;
  const anchor = popup?.anchor;
  const above = anchor && window.innerHeight - anchor.bottom < 300 && anchor.top > window.innerHeight / 2;
  return (
    <Variables.Provider value={{ values, active: field, open(key, button) {
      setQuery('');
      setPopup(field === key ? null : { kind: 'value', key, button, anchor: button.getBoundingClientRect() });
    } }}>
      {children(layers, editing && onSave && (
        <ManualEditVariables files={files} live={live} name={editing.name} pageName={pageName}
          source={source} onSave={onSave} back={() => setEditing(null)} busy={busy} />
      ))}
      {popup && anchor && createPortal(
        <div ref={menu} className={css.menu} role="dialog"
          aria-label={t(field ? 'manualEdit.bindVariable' : 'manualEdit.nearbyLayers')}
          style={{
            left: Math.max(8, Math.min(window.innerWidth - 296, anchor.left - (field ? 260 : 0))),
            ...(above ? { bottom: window.innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }),
            maxHeight: Math.min(370, (above ? anchor.top : window.innerHeight - anchor.bottom) - 12),
          }}>
          {popup.kind === 'tree' ? (
            <LayerList nodes={popup.nodes} id={id} select={key => {
              setPopup(null);
              frame?.current?.contentWindow?.postMessage({ type: 'od-edit-pick', id: key }, '*');
            }} />
          ) : (
            <>
              <div className={css.toolbar}>
                <input autoFocus className={css.search} placeholder={t('manualEdit.searchVariables')}
                  value={query} onChange={e => setQuery(e.target.value)} />
                {onSave && <button type="button" className={css.layers} title={t('manualEdit.configureVariables')}
                  aria-label={t('manualEdit.configureVariables')} onClick={() => {
                    setEditing({ name: current });
                    setPopup(null);
                  }}><Icon name="settings" size={16} /></button>}
              </div>
              <div className={css.options} key={field}>
                {fixed && <button type="button" className={css.option} onClick={() => apply(fixed.value)}>
                  {t('manualEdit.detachVariable')}<small>{fixed.value}</small>
                </button>}
                {[false, true].map(staticOnly => {
                  const group = filtered.filter(item => Boolean(item.source) === staticOnly);
                  if (!group.length) return null;
                  return <div key={String(staticOnly)}>
                    <div className={css.heading}>{t(staticOnly ? 'manualEdit.fixedValues' : 'manualEdit.pageVariables')}</div>
                    {group.map(({ name, value, source, scope }) => (
                      <button type="button" className={css.option} key={JSON.stringify([source, scope, name])}
                        title={[source, scope, name, value].filter(Boolean).join(' · ')} aria-pressed={!source && name === current}
                        onClick={() => apply(source ? value : 'var(' + name + ')')}>
                        {compatibleValue('color', value) && <i style={{ backgroundColor: value }} />}
                        <span>{name}</span><small>{value}</small>
                      </button>
                    ))}
                  </div>;
                })}
                {!filtered.length && <div className={css.heading}>{t('manualEdit.referenceValuesEmpty')}</div>}
              </div>
            </>
          )}
        </div>, document.body)}
    </Variables.Provider>
  );
}

function LayerList({ nodes, id, select }: { nodes: ManualEditTreeNode[]; id: string; select: (id: string) => void }) {
  const [collapsed, setCollapsed] = useState(() => new Set(nodes.filter(node => node.depth === 0 && node.id !== id).map(node => node.id)));
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    selected.current?.focus({ preventScroll: true });
    selected.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  let hiddenBelow = Infinity;
  return nodes.map((node, index) => {
    if (node.depth > hiddenBelow) return null;
    const closed = collapsed.has(node.id);
    hiddenBelow = closed ? node.depth : Infinity;
    const branch = (nodes[index + 1]?.depth ?? 0) > node.depth;
    return <div key={node.id} className={css.row} style={{ paddingLeft: Math.min(8, node.depth) * 14 }}>
      {branch ? <button type="button" className={css.layers} aria-label={node.label} aria-expanded={!closed}
        onClick={() => {
          const next = new Set(collapsed);
          if (closed) next.delete(node.id);
          else next.add(node.id);
          setCollapsed(next);
        }}><Icon name={closed ? 'chevron-right' : 'chevron-down'} size={18} /></button> : <i />}
      <button type="button" className={css.option} ref={node.id === id ? selected : null} aria-pressed={node.id === id}
        onClick={() => select(node.id)} title={node.label}>
        <span>{node.label}</span><small>{node.tag}</small>
      </button>
    </div>;
  });
}
