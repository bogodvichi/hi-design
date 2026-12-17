import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ManualEditPopover, VariableOptions, type Anchor } from './ManualEditPopover';
import type { ManualEditBridgeMessage, ManualEditStyles, ManualEditTreeNode } from '../edit-mode/types';
import { Variables } from './ManualEditFields';
import { ManualEditVariables, type SaveVariable } from './ManualEditVariables';
import { variableGraph, boundVariable, variableName, type EditVariable } from '../edit-mode/variables';
import { acceptsVariable, backgroundPatch, gradientDefinition } from '../edit-mode/fill';
import { useT } from '../i18n';
import { Icon } from './Icon';
import css from './ManualEditControls.module.css';

type Field = keyof ManualEditStyles;
type Popup =
  | { kind: 'tree'; nodes: ManualEditTreeNode[]; anchor: Anchor }
  | { kind: 'value'; key: Field; anchor: Anchor; button: HTMLButtonElement };

export function ManualEditControls({ frame, id, files, styles, onApply, pageName, source, onSave, busy, children }: {
  frame?: RefObject<HTMLIFrameElement | null>;
  id: string;
  files: EditVariable[];
  styles: ManualEditStyles;
  onApply: (patch: Partial<ManualEditStyles>) => void;
  pageName: string;
  source: string;
  onSave?: SaveVariable;
  busy?: boolean;
  children: (layers: ReactNode, configuration: ReactNode) => ReactNode;
}) {
  const t = useT();
  const [editing, setEditing] = useState<Field | { name: string } | null>(null);
  const [live, setLive] = useState<EditVariable[]>([]);
  const [popup, setPopup] = useState<Popup | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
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
          .map(([name, value]) => {
            const origin = data.origins?.[name];
            if (origin === 'runtime' || origin === 'mismatch' || origin === 'missing') return { name, value, origin };
            if (origin && typeof origin.file === 'string' && typeof origin.scope === 'string'
              && typeof origin.value === 'string' && Number.isInteger(origin.index) && Number.isInteger(origin.count)) {
              return { name, value, origin };
            }
            // A current preview can explicitly report that no readable rule
            // matched. The source resolver can still check linked CSS.
            return data.origins ? { name, value, origin: 'missing' as const } : { name, value };
          }));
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

  const field = popup?.kind === 'value' ? popup.key : undefined;
  const current = field && boundVariable(styles[field]);
  const options = useMemo(() => field ? values.filter(item => acceptsVariable(field, item.value)) : [], [field, values]);
  const fixed = options.find(item => !item.source && item.name === current);
  function apply(item: EditVariable, detach = false) {
    if (!field) return;
    const binding = 'var(' + item.name + ')';
    const value = detach && field === 'backgroundImage'
      ? gradientDefinition(binding, new Map(live.map(row => [row.name, row])))
      : detach || item.source ? item.value : binding;
    onApply(field === 'backgroundImage' || field === 'backgroundColor'
      ? backgroundPatch(field, value, item.value)
      : { [field]: value });
    setPopup(null);
  }
  const layers = id && frame ? (
    <button type="button" ref={trigger} className={css.layers} aria-label={t('manualEdit.nearbyLayers')}
      title={t('manualEdit.nearbyLayers')} aria-expanded={popup?.kind === 'tree'}
      onClick={() => frame.current?.contentWindow?.postMessage({ type: 'od-edit-request-tree', id }, '*')}>
      <Icon name="chevron-down" size={18} />
    </button>
  ) : null;
  return (
    <Variables.Provider value={{ values, active: field, configure: onSave ? name => setEditing({ name }) : undefined, open(key, button) {
      setPopup(field === key ? null : { kind: 'value', key, button, anchor: button.getBoundingClientRect() });
    } }}>
      {children(layers, editing && onSave && (
        <ManualEditVariables files={files} live={live} name={typeof editing === 'string' ? boundVariable(styles[editing]) : editing.name} pageName={pageName}
          source={source} onSave={onSave} back={() => setEditing(null)} busy={busy} />
      ))}
      {popup && (
        <ManualEditPopover label={t(field ? 'manualEdit.bindVariable' : 'manualEdit.nearbyLayers')}
          anchor={popup.anchor} button={popup.kind === 'value' ? popup.button : trigger.current}
          alignRight={popup.kind === 'value'} close={() => setPopup(null)}>
          {popup.kind === 'tree' ? (
            <LayerList nodes={popup.nodes} id={id} select={key => {
              setPopup(null);
              frame?.current?.contentWindow?.postMessage({ type: 'od-edit-pick', id: key }, '*');
            }} />
          ) : (
            <VariableOptions key={field} groups={[
              { label: t('manualEdit.pageVariables'), items: options.filter(item => !item.source) },
              { label: t('manualEdit.fixedValues'), items: options.filter(item => item.source) },
            ]} current={fixed} detach={fixed && (() => apply(fixed, true))}
              configure={onSave && (() => {
                setEditing(popup.key);
                setPopup(null);
              })}
              choose={item => apply(item)} />
          )}
        </ManualEditPopover>
      )}
    </Variables.Provider>
  );
}

function LayerList({ nodes, id, select }: { nodes: ManualEditTreeNode[]; id: string; select: (id: string) => void }) {
  const [collapsed, setCollapsed] = useState(() => {
    const selectedDepth = nodes.find(node => node.id === id)?.depth ?? 0;
    return new Set(nodes.filter(node => node.depth === selectedDepth && node.id !== id).map(node => node.id));
  });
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
