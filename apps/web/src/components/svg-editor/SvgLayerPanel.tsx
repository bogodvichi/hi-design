import { useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Button, Input } from '@open-design/components';
import {
  ChevronDown, ChevronRight, Circle, Copy, Eye, EyeOff, Group, Image, Lock, LockOpen, Pentagon, RectangleHorizontal,
  Shapes, Slash, Spline, TextCursor, TrendingUp, Type, Ungroup, Scan, ScanLine, type LucideIcon,
} from 'lucide-react';
import { useT } from '../../i18n';
import { layerName, layerOrder, layerTree, type LayerState } from './svg-layers';
import { dropParent, movable, pickLayer, selectionRoots, type LayerAction, type LayerPick, type Placement } from './layer-actions';
import { layerPitch, useLayerWindow } from './useLayerWindow';
import { maskInfo } from './svg-masks';
import styles from './SvgEditor.module.css';

const layerIcons: Record<string, LucideIcon> = {
  g: Group, path: Spline, rect: RectangleHorizontal, circle: Circle, ellipse: Circle, line: Slash,
  polyline: TrendingUp, polygon: Pentagon, text: Type, tspan: TextCursor, image: Image, use: Copy,
};

interface Props {
  editMask?: (index: number) => void;
  layers: SVGGraphicsElement[];
  stateFor: (index: number) => LayerState | undefined;
  picked: LayerPick;
  canGroup: boolean;
  canUngroup: boolean;
  disabled: boolean;
  onAutoRows: (count: number) => void;
  select: (next: LayerPick) => void;
  rename: (index: number, name: string) => void;
  toggle: (index: number, action: 'lock' | 'visibility') => void;
  arrange: (action: LayerAction, indices?: number[]) => void;
}

export function SvgLayerPanel({ layers, stateFor, picked, canGroup, canUngroup, disabled, onAutoRows, select, rename, toggle, arrange, editMask }: Props) {
  const selected = picked.indices.at(-1) ?? -1;
  const active = useMemo(() => new Set(picked.indices), [picked]);
  const t = useT();
  const tree = useMemo(() => layerTree(layers), [layers]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => layerOrder(tree, expanded), [tree, expanded]);
  const order = useMemo(() => {
    const result: { index: number; depth: number; outline?: boolean }[] = [];
    for (const row of rows) {
      result.push(row);
      if (expanded.has(tree.keys[row.index]!) && maskInfo(layers[row.index])) {
        result.push({ index: row.index, depth: row.depth + 1, outline: true });
      }
    }
    return result;
  }, [rows, tree, expanded, layers, stateFor]);
  const selectedPosition = useMemo(() => order.findIndex(row => row.index === selected), [order, selected]);
  const { list, start, end } = useLayerWindow(order.length, selected, selectedPosition);
  const current = useRef<HTMLDivElement>(null);
  const source = useRef<{ index: number; indices: number[]; nodes: SVGGraphicsElement[] }>();
  const [drop, setDrop] = useState<{ index: number; place: Placement }>();
  const [editing, setEditing] = useState<SVGGraphicsElement>();

  useLayoutEffect(() => {
    onAutoRows(Math.min(8, Math.max(4, order.length)));
  }, [order.length, onAutoRows]);

  // Reveal a new canvas selection, but respect a subsequent manual collapse.
  const lastSelection = useRef<LayerPick>();
  useLayoutEffect(() => {
    if (lastSelection.current === picked) return;
    lastSelection.current = picked;
    if (selected < 0 || selectedPosition >= 0) return;
    setExpanded(prev => {
      const next = new Set(prev);
      for (let i = tree.parents[selected] ?? -1; i >= 0; i = tree.parents[i]!) next.add(tree.keys[i]!);
      return next;
    });
  }, [tree, selected, selectedPosition, picked]);

  function toggleBranch(key: string) {
    setExpanded(prev => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  const positions = Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
  // Keep the native drag source or rename input mounted while scrolling past it.
  const pinned = editing ? layers.indexOf(editing) : source.current?.index;
  if (pinned !== undefined) {
    const position = order.findIndex(row => row.index === pinned);
    if (position >= 0 && (position < start || position >= end)) positions.push(position);
  }

  function reset() {
    source.current = undefined;
    setDrop(undefined);
  }

  function destination(event: DragEvent<HTMLDivElement>, index: number) {
    const drag = source.current;
    const target = layers[index];
    if (disabled || !drag || !target) return;
    const box = event.currentTarget.getBoundingClientRect();
    const y = (event.clientY - box.top) / box.height;
    const place: Placement = target.localName === 'g' && y >= .25 && y <= .75 ? 'inside' : y < .5 ? 'above' : 'below';
    if (!dropParent(drag.nodes, target, place)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    return { index, place };
  }

  return <div className={styles.layers} role="region" aria-label={t('svgEditor.layers')} onDragEnd={reset}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(undefined); }}>
    <div className={styles.layerHeader} title={t('svgEditor.selectLayers')}>
      <strong>{t('svgEditor.layers')}</strong>
      <Button size="icon" variant="ghost" disabled={disabled || !canGroup}
        title={t('svgEditor.group') + ' (Ctrl+G)'} aria-label={t('svgEditor.group')}
        onClick={() => arrange({ kind: 'group' })}>
        <Group size={15}/>
      </Button>
      <Button size="icon" variant="ghost" disabled={disabled || !canUngroup}
        title={t('svgEditor.ungroup') + ' (Ctrl+Shift+G)'} aria-label={t('svgEditor.ungroup')}
        onClick={() => arrange({ kind: 'ungroup' })}>
        <Ungroup size={15}/>
      </Button>
    </div>
    <div className={styles.layerScroll} ref={list}>
      <div className={styles.layerSpace} style={{ height: order.length * layerPitch }}>
        {positions.map(position => {
          const { index, depth } = order[position]!;
          const layer = layers[index]!;
          const state = stateFor(index);
          const branch = tree.keys[index]!;
          const open = expanded.has(branch);
          const Arrow = open ? ChevronDown : ChevronRight;
          const name = layerName(layer) || t('svgEditor.unnamedLayer', { index: index + 1 });
          const mask = maskInfo(layer);
          const Icon = mask ? Scan : layerIcons[layer.localName] ?? Shapes;
          const icon = <Icon size={14} strokeWidth={1.7} aria-hidden="true" data-type={layer.localName}/>;
          const visibility = t(state?.hidden ? 'svgEditor.showLayer' : 'svgEditor.hideLayer') + ' ' + name;
          const lock = t(state?.locked ? 'svgEditor.unlockLayer' : 'svgEditor.lockLayer') + ' ' + name;
          const Visible = state?.hidden ? EyeOff : Eye;
          const Locked = state?.locked ? Lock : LockOpen;
          const canRename = !disabled && !state?.locked;
          const draggable = canRename && !state?.lockedChild;
          const indent = { paddingLeft: 8 + Math.min(depth, 6) * 10 };
          if (order[position]!.outline && mask) return <div key={'mask-' + index} className={styles.layerRow}
            style={{ top: position * layerPitch }}>
            <Button variant="ghost" className={styles.layerName} style={indent} disabled={disabled || state?.locked || state?.hidden}
              aria-label={t('svgEditor.maskEdit') + ' ' + name} onClick={() => editMask?.(index)}>
              <ScanLine size={14}/><span>{t('svgEditor.maskOutline')}{!mask.enabled && ' · ' + t('svgEditor.maskOff')}</span>
            </Button>
          </div>;
          const title = [name, canRename && t('svgEditor.renameLayer'), draggable && t('svgEditor.sortLayer')].filter(Boolean).join(' · ');
          return <div key={index} ref={selected === index ? current : undefined} className={styles.layerRow}
            style={{ top: position * layerPitch }} data-selected={active.has(index)}
            data-drop={drop?.index === index ? drop.place : undefined}
            onDragOver={event => {
              const next = destination(event, index);
              if (drop?.index !== next?.index || drop?.place !== next?.place) setDrop(next);
            }}
            onDrop={event => {
              const target = destination(event, index);
              if (target && source.current) arrange({ kind: 'move', to: index, place: target.place }, source.current.indices);
              reset();
            }}>
            {editing === layer && canRename ? <div className={styles.layerName} style={indent}>
              {icon}
              <Input autoFocus aria-label={t('svgEditor.layerName')} defaultValue={name}
                onFocus={event => event.currentTarget.select()}
                onBlur={event => {
                  const value = event.currentTarget.value.trim();
                  setEditing(undefined);
                  if (value && value !== name) rename(index, value);
                }}
                onKeyDown={event => {
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
                  event.preventDefault();
                  if (event.key === 'Escape') event.currentTarget.value = name;
                  event.currentTarget.blur();
                  requestAnimationFrame(() => current.current?.querySelector('button')?.focus({ preventScroll: true }));
                }}/>
            </div> : <Button className={styles.layerName} variant="ghost" aria-pressed={active.has(index)}
              style={indent} data-hidden={state?.hidden} aria-label={layer.localName + ' ' + name} title={title}
              onDoubleClick={() => { if (canRename) setEditing(layer); }}
              onKeyDown={event => {
                if (canRename && event.key === 'F2') {
                  event.preventDefault();
                  select({ indices: [index], anchor: index });
                  setEditing(layer);
                }
              }}
              draggable={draggable} onDragStart={event => {
                event.stopPropagation();
                const indices = active.has(index) ? picked.indices : [index];
                const nodes = selectionRoots(layers, indices).map(i => layers[i]!);
                if (!nodes.every(movable)) { event.preventDefault(); return; }
                source.current = { index, indices, nodes };
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('application/x-hidesign-svg-layer', String(index));
              }} onClick={event => select(pickLayer(picked, index, rows, event))}>
              {icon}<span>{name}</span>
            </Button>}
            <Button className={styles.layerAction} size="icon" variant="ghost" title={visibility} aria-label={visibility}
              disabled={disabled || state?.inheritedHidden} onClick={() => toggle(index, 'visibility')}>
              <Visible size={14}/>
            </Button>
            <Button className={styles.layerAction} size="icon" variant="ghost" title={lock} aria-label={lock}
              disabled={disabled || state?.inheritedLock} onClick={() => toggle(index, 'lock')}>
              <Locked size={14}/>
            </Button>
            {(tree.children[index]!.length > 0 || mask) && <Button className={styles.branch} size="icon" variant="ghost"
              aria-label={t(open ? 'svgEditor.collapseLayer' : 'svgEditor.expandLayer') + ' ' + name}
              aria-expanded={open} onClick={() => toggleBranch(branch)}>
              <Arrow size={14}/>
            </Button>}
          </div>;
        })}
      </div>
    </div>
  </div>;
}
