import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '@open-design/components';
import { Scan, Unlink2 } from 'lucide-react';
import type { SvgMaskAction, SvgMaskKind } from '@open-design/contracts';
import { useT } from '../../i18n';
import { requestSvgMask } from '../../providers/svg-paths';
import { CustomSelect } from '../CustomSelect';
import { maskOwner, maskSession, type ObjectSession } from './svg-masks';
import { maskInfo, type SelectedMask } from './mask-references';
import { parseSvg } from './parse-svg';
import type { LayerPatch } from './svg-patches';
import styles from './SvgEditor.module.css';

export function EditorSwitch({ label, checked, disabled, change, title }: {
  label: string; checked: boolean; disabled: boolean; title?: string; change: (value: boolean) => void;
}) {
  return <label className={styles.field} title={title}>
    <span>{label}</span>
    <span className="toggle-switch toggle-switch-sm" style={{ marginRight: 3 }}>
      <input type="checkbox" role="switch" aria-label={label} checked={checked} disabled={disabled}
        onChange={event => change(event.target.checked)}/>
      <span className="toggle-slider" aria-hidden="true"/>
    </span>
  </label>;
}

export interface MaskCommands { edit: (index: number, content?: boolean) => void }

export function MaskActions({ doc, roots, layers, nodes, patch, enabled, commands, enter, commit, info }: {
  info?: SelectedMask;
  doc: Document; roots: number[]; layers: SVGGraphicsElement[]; nodes: RefObject<SVGGraphicsElement[]>;
  patch?: LayerPatch[]; enabled: boolean; commands: React.MutableRefObject<MaskCommands | undefined>;
  enter: (session: ObjectSession) => void;
  commit: (result: { xml: string; indices: number[] }) => void;
}) {
  const t = useT();
  const active = useRef<AbortController>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'maskProtected' | 'maskSelection' | 'maskFailed'>();
  const single = layers.length === 1;
  const protection = info?.protection;
  const allowed = enabled && !busy;
  const sameParent = layers.every(node => node.parentElement === layers[0]?.parentElement);
  const top = layers.at(-1);
  const clip = ['path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline', 'text', 'use'].includes(top?.localName ?? '');
  const maskedTop = !single && !!maskInfo(top);
  async function run(action: SvgMaskAction, kind?: SvgMaskKind, content = false) {
    if (active.current || !enabled || protection || maskedTop) return;
    const controller = new AbortController();
    active.current = controller;
    setError(undefined);
    setBusy(true);
    try {
      const source = new XMLSerializer().serializeToString(doc);
      const result = content ? { source, indices: roots } : await requestSvgMask({
        source, indices: roots, action, kind, name: t('svgEditor.maskGroup'),
        resolved: info?.css ? { id: info.id, kind: info.kind } : undefined,
      }, controller.signal);
      if (controller.signal.aborted) return;
      if ('error' in result) setError(result.error === 'selection' ? 'maskSelection' : 'maskProtected');
      else if (action === 'isolate') {
        const index = roots[0]!;
        enter(maskSession(result.source, index, nodes.current![index]!, content ? 'content' : 'outline'));
      } else {
        const next = parseSvg(result.source);
        if (!next) throw new Error('Invalid SVG');
        commit({ xml: new XMLSerializer().serializeToString(next), indices: result.indices });
      }
    } catch {
      if (!controller.signal.aborted) setError('maskFailed');
    } finally {
      if (!controller.signal.aborted) { active.current = undefined; setBusy(false); }
    }
  }
  useLayoutEffect(() => {
    setError(undefined);
    setBusy(false);
    commands.current = { edit(index, content) {
      if (index === roots[0] && roots.length === 1) void run('isolate', undefined, content);
    } };
    return () => { commands.current = undefined; active.current?.abort(); active.current = undefined; };
  }, [doc, roots, patch, enabled, protection, info?.id, info?.kind, info?.css]);
  if (!info && single) return null;
  if (info && protection) return <>
    <strong>{t('svgEditor.mask')}</strong>
    <div className={styles.fields}>
      {info.references.map(({ kind, id }, i) => <div className={styles.field} key={i}>
        <span>{t(`svgEditor.${kind}`)}</span>
        <span className={styles.maskRef} title={'#' + id}>#{id}</span>
      </div>)}
    </div>
    <p>{t(protection)}</p>
  </>;
  return <>
    {info ? <>
      <strong>{t('svgEditor.mask')}</strong>
      {maskOwner(layers[0]!) !== layers[0] && <p>{t('svgEditor.maskParent')}</p>}
      <div className={styles.scaleMode}>
        <CustomSelect ariaLabel={t('svgEditor.maskType')} value={info.kind} disabled={!allowed}
          triggerClassName={styles.scaleTrigger} menuClassName={styles.scaleMenu} menuMinWidth={268}
          options={(['clip', 'alpha', 'luminance'] as const).map(value => ({
            value, label: t(`svgEditor.${value}`), description: t(`svgEditor.${value}Hint`),
          }))} onChange={value => void run('type', value as SvgMaskKind)}/>
        <span aria-hidden="true">{t('svgEditor.maskType')}</span>
      </div>
      <EditorSwitch label={t('svgEditor.maskEnable')} checked={info.enabled} disabled={!allowed}
        change={checked => void run(checked ? 'enable' : 'disable')}/>
      {info.def.childElementCount === 1 && <EditorSwitch label={t('svgEditor.maskLink')} title={t('svgEditor.maskLinkHint')}
        checked={info.linked} disabled={!allowed} change={checked => void run(checked ? 'link' : 'unlink')}/>}
      <div className={styles.fitActions}>
        <Button variant="ghost" disabled={!allowed} onClick={() => void run('isolate')}>{t('svgEditor.maskEdit')}</Button>
        <Button variant="ghost" disabled={!allowed} onClick={() => void run('isolate', undefined, true)}>{t('svgEditor.maskContent')}</Button>
      </div>
      <div className={styles.fitActions}>
        <Button variant="ghost" disabled={!allowed} onClick={() => void run('release')}><Unlink2 size={14}/>{t('svgEditor.maskRelease')}</Button>
      </div>
      {info.kind !== 'clip' && <p>{t(`svgEditor.${info.kind}Hint`)} · {t('svgEditor.maskFade')}</p>}
    </> : <>
      <div className={styles.fitActions}>
        <Button variant="ghost" disabled={!allowed || !sameParent || maskedTop} title={t('svgEditor.maskTop')}
          onClick={() => void run('create', clip ? 'clip' : 'alpha')}><Scan size={15}/>{t('svgEditor.maskCreate')}</Button>
      </div>
      <p>{t(!sameParent ? 'svgEditor.maskSelection' : maskedTop ? 'svgEditor.maskTopProtected' : 'svgEditor.maskTop')}</p>
    </>}
    {error && <p role="alert">{t(`svgEditor.${error}`)}</p>}
  </>;
}
