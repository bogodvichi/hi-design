import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@open-design/components';
import { boundVariable, compatibleValue, displayVariableValue, isJsonVariable, resolveVariableSources, tableName, type variableGraph, type EditVariable } from '../edit-mode/variables';
import { parseGradient } from '../edit-mode/fill';
import { useT } from '../i18n';
import { Icon } from './Icon';
import { UnitRow } from './ManualEditFields';
import { ColorRow } from './ManualEditColor';
import { ManualEditSelect } from './ManualEditSelect';
import { ManualEditPopover, VariableOptions, VariableSearch, VariableSwatch } from './ManualEditPopover';
import css from './ManualEditControls.module.css';

export type SaveVariable = (variable: EditVariable, value: string) => Promise<boolean>;

export function ManualEditVariables({ files, live, name, pageName, source, onSave, back, busy }: {
  files: EditVariable[];
  live: EditVariable[];
  name?: string;
  pageName: string;
  source: string;
  onSave: SaveVariable;
  back: () => void;
  busy?: boolean;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const [table, setTable] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [inline, setInline] = useState<EditVariable[]>([]);
  const focus = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void import('../edit-mode/variable-source').then(({ fileVariables }) => {
      if (active) setInline(fileVariables(pageName, source));
    });
    return () => { active = false; };
  }, [pageName, source]);

  const { graph, initial } = useMemo(
    () => resolveVariableSources([...inline, ...files], live, pageName, name),
    [inline, files, live, pageName, name],
  );
  const keys = [...graph.tables.keys()];
  // Page variables are a view of the active cascade. Reuse the resolved
  // source objects, so opening a card here edits the same declaration.
  if (graph.active.size && !graph.tables.has('')) keys.push('');
  const active = table !== undefined && keys.includes(table) ? table : initial ? tableName(initial) : keys[0] ?? '';
  const target = selected ?? (initial && tableName(initial) === active ? JSON.stringify([active, initial.name]) : undefined);
  const search = query.trim().toLowerCase();
  const searching = Boolean(search);
  const groups = useMemo(() => {
    const sources = searching ? [...graph.tables.keys()] : [active];
    return sources.map(key => ({
      key,
      rows: [...(!searching && !key ? graph.active.values() : graph.tables.get(key)?.values() ?? [])].map(item => {
        const { path, resolved, cycle } = graph.trace(item);
        const references = path.slice(1).map(row => row.name);
        const finalValue = cycle ? '↻' : displayVariableValue(resolved ?? '');
        return { item, references, resolved, finalValue,
          text: [item.name, item.value, ...references, resolved, finalValue].join(' ').toLowerCase() };
      }),
    }));
  }, [graph, active, searching]);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [active, search]);
  useLayoutEffect(() => {
    if (!search) focus.current?.scrollIntoView?.({ block: 'nearest' });
  }, [active, target, search, inline]);
  return <>
    <div className="manual-edit-titlebar">
      <Button variant="ghost" size="icon" aria-label={t('common.back')} onClick={back}><Icon name="arrow-left" size={16} /></Button>
      <span>{t('manualEdit.configureVariables')}</span>
    </div>
    <div className={css.filters}>
      <VariableSearch query={query} onChange={setQuery} />
      {!searching && (keys.length > 1 ? <ManualEditSelect aria-label={t('manualEdit.variableTable')} value={active} onChange={event => {
        setTable(event.currentTarget.value);
        setSelected(undefined);
        setQuery('');
      }}>
        {keys.map(key => <option key={key} value={key}>{key || t('manualEdit.pageVariables')}</option>)}
      </ManualEditSelect> : <small>{active || t('manualEdit.pageVariables')}</small>)}
    </div>
    <div ref={list} className={`manual-edit-scroll ${css.definitions}`}>
      {groups.map(({ key, rows }) => {
        const label = key || t('manualEdit.pageVariables');
        const matches = !search || label.toLowerCase().includes(search) ? rows : rows.filter(row => row.text.includes(search));
        if (!matches.length) return null;
        return <Fragment key={key}>
          {searching && <h3 className={css.sourceHeading}>{label}</h3>}
          {matches.map(({ item, references, resolved, finalValue }) => {
            const identity = JSON.stringify([key, item.name]);
            const open = target === identity;
            return <div key={identity} ref={open ? focus : null} className={css.definition} data-active={open}>
              <button type="button" aria-label={item.name} aria-expanded={open} onClick={() => setSelected(open ? '' : identity)}>
                <span className={css.summary}>
                  <strong>{item.name}</strong>
                  <span className={css.chain} title={item.value}>
                    {references.length > 0 && references.join(' → ') + ' → '}
                    <span className={css.colorValue}>{resolved && <VariableSwatch value={resolved} />}{finalValue}</span>
                  </span>
                </span>
                <Icon name={open ? 'chevron-down' : 'chevron-right'} size={18} />
              </button>
              {open && !key && item.source && <small>{tableName(item)}</small>}
              {open && (item.source && !item.ambiguous
                ? <VariableForm key={JSON.stringify([tableName(item), item.occurrence, item.value])} item={item} graph={graph} onSave={onSave} busy={busy} />
                : <small>{t(item.ambiguous ? 'manualEdit.variableAmbiguous'
                  : item.origin === 'runtime' ? 'manualEdit.variableRuntime'
                  : item.origin === 'mismatch' ? 'manualEdit.variableMismatch' : 'manualEdit.variableReadOnly')}</small>)}
            </div>;
          })}
        </Fragment>;
      })}
      <p className={css.empty}>{t('manualEdit.referenceValuesEmpty')}</p>
    </div>
  </>;
}

function VariableForm({ item, graph, onSave, busy }: {
  item: EditVariable; graph: ReturnType<typeof variableGraph>; onSave: SaveVariable; busy?: boolean;
}) {
  const t = useT();
  const initial = displayVariableValue(item.value);
  const [value, setValue] = useState(initial);
  const json = isJsonVariable(item);
  const [picker, setPicker] = useState<{ button: HTMLButtonElement; anchor: DOMRect } | null>(null);
  const base = graph.trace(item).resolved ?? item.value;
  const fill = !!parseGradient(base) || compatibleValue('color', base);
  const groups = useMemo(() => !picker && !(fill && !json) ? [] : [...graph.referenceGroups(item)].map(([table, names]) => ({
    label: table || t('manualEdit.pageVariables'),
    items: names.map(name => {
      const row = graph.tables.get(table)!.get(name)!;
      const { resolved, cycle } = graph.trace(row);
      return { ...row, value: cycle ? '↻' : resolved ?? row.value };
    }),
  })), [picker, graph, item, t, fill, json]);
  // Resolve stops in this declaration's scope, including other files in the
  // same theme. The element's active theme may be different from this card.
  const stopVariables = useMemo(() => json ? [] : groups.flatMap(group => group.items.map(({ name, value }) => ({ name, value }))),
    [groups, json]);
  const alias = json ? /^\{([^{}]+)\}$/.exec(value)?.[1] : boundVariable(value);
  const reference = (name: string) => json ? '{' + name + '}' : 'var(' + name + ')';
  const current = alias ? groups.flatMap(group => group.items).find(row => row.name === alias) : undefined;
  function choose(next: string) {
    setValue(next);
    picker?.button.focus({ preventScroll: true });
    setPicker(null);
  }
  const invalid = graph.invalid(item, value.trim());
  // Classify the saved value so typing an incomplete value never remounts the input.
  const label = t('manualEdit.variableValue');
  const numeric = /^-?\d+(?:\.\d+)?(?:[a-z]+|%)?$/i.test(base);
  return <form className={css.editor} onSubmit={event => {
    event.preventDefault();
    if (!invalid && !busy && value.trim() !== initial) void onSave(item, value.trim());
  }}>
    {!alias && (fill
      ? <ColorRow label={label} image={parseGradient(value) ? value : ''} value={value} onChange={setValue}
          stopVariables={stopVariables} onFill={patch => setValue(patch.backgroundColor ?? patch.backgroundImage ?? '')} />
      : numeric ? <UnitRow label={label} value={value} onChange={setValue} unit="raw" />
      : <label className="cc-row">
          <span className="cc-label">{label}</span>
          <span className="cc-value"><input value={value} onChange={event => setValue(event.currentTarget.value)} /></span>
        </label>)}
    <div className="cc-row">
      <span className="cc-label">{t('manualEdit.variableReference')}</span>
      <button type="button" className={`cc-value ${css.reference}`} aria-label={t('manualEdit.referenceVariable')}
        title={alias ?? t('manualEdit.fixedValue')} aria-haspopup="dialog" aria-expanded={!!picker}
        onClick={({ currentTarget }) => setPicker(picker ? null : { button: currentTarget, anchor: currentTarget.getBoundingClientRect() })}>
        <span>{alias ?? t('manualEdit.fixedValue')}</span>
        <Icon name="chevron-down" size={18} />
      </button>
      {picker && <ManualEditPopover label={t('manualEdit.referenceVariable')} alignRight
        button={picker.button} anchor={picker.anchor} close={() => setPicker(null)}>
        <VariableOptions groups={groups} current={current} choose={row => choose(reference(row.name))}
          detach={alias ? () => {
            const { path, resolved } = graph.trace({ ...item, value });
            const source = path.at(-1)?.value;
            choose(source && parseGradient(source) ? source : resolved ?? '');
          } : undefined} />
      </ManualEditPopover>}
    </div>
    <small role={invalid ? 'alert' : undefined}>{t(invalid ? 'manualEdit.invalidVariable' : 'manualEdit.variableScope')}</small>
    <Button type="submit" variant="subtle" disabled={busy || invalid || initial === value.trim()}>{t('common.save')}</Button>
  </form>;
}
