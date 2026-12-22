import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '@open-design/components';
import type { SvgPathOperation } from '@open-design/contracts';
import { ChevronDown, ChevronRight, Spline } from 'lucide-react';
import { NumberBox } from '../ManualEditColorPicker';
import { EditorSwitch } from './MaskActions';
import { booleanKind, operandSession, releaseBoolean } from './boolean-edit';
import { usePathPreview } from './usePathPreview';
import type { ObjectSession } from './svg-masks';
import { useT } from '../../i18n';
import { requestSvgPaths } from '../../providers/svg-paths';
import { isCompoundPath, pathOptions, pathRequest, replaceWithPaths } from './path-operations';
import type { LayerPatch } from './svg-patches';
import styles from './SvgEditor.module.css';

const regions = {
  unite: 'M3 3H15V9H21V21H9V15H3Z',
  subtract: 'M3 3H15V9H9V15H3Z',
  intersect: 'M9 9H15V15H9Z',
  exclude: 'M3 3H15V9H9V15H3ZM15 9H21V21H9V15H15Z',
};
const errors = {
  open: 'svgEditor.pathOpen', empty: 'svgEditor.pathEmpty', complex: 'svgEditor.pathComplex',
  failed: 'svgEditor.pathFailed', invalid: 'svgEditor.pathFailed', protected: 'svgEditor.pathProtected', stroke: 'svgEditor.noStrokeHint',
} as const;

export function PathActions({ doc, roots, layers, nodes, patch, enabled, commit, enter, stroke }: {
  enter: (session: ObjectSession) => void; stroke: boolean;
  doc: Document; roots: number[]; layers: SVGGraphicsElement[]; nodes: RefObject<SVGGraphicsElement[]>;
  patch?: LayerPatch[]; enabled: boolean;
  commit: (result: ReturnType<typeof replaceWithPaths>) => void;
}) {
  const t = useT();
  const [preserve, setPreserve] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [adjust, setAdjust] = useState<'offset' | 'simplify'>();
  const [distance, setDistance] = useState(4);
  const [tolerance, setTolerance] = useState(1);
  const active = useRef<AbortController>();
  const adjustActions = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<keyof typeof errors>();
  useLayoutEffect(() => {
    setBusy(false);
    setError(undefined);
    return () => { active.current?.abort(); active.current = undefined; };
  }, [doc, roots, patch, enabled]);

  useLayoutEffect(() => { setAdjust(undefined); setPreserve(false); }, [roots]);
  useLayoutEffect(() => { adjustActions.current?.scrollIntoView?.({ block: 'nearest' }); }, [adjust, expanded]);
  useLayoutEffect(() => { alert.current?.scrollIntoView?.({ block: 'nearest' }); }, [error]);
  const { convertible, closed, shapes } = pathOptions(layers);
  const multiple = roots.length > 1;
  const first = layers[0]!;
  const live = !multiple && booleanKind(first);
  const canKeep = closed && multiple && layers.every(layer => layer.parentElement === first.parentElement);
  const isPath = first?.localName === 'path';
  const canSplit = isCompoundPath(first);
  const disabled = !enabled || busy;
  usePathPreview(doc, nodes, roots, patch, !disabled && expanded ? adjust : undefined,
    adjust === 'offset' ? distance : tolerance);
  if (!shapes && !multiple) return null;
  function editLive(action: 'edit' | 'release' | 'flatten') {
    try {
      if (action === 'edit') enter(operandSession(doc, roots[0]!, nodes));
      else commit(releaseBoolean(doc, roots[0]!, action === 'flatten'));
    } catch { setError('protected'); }
  }
  if (live) return <>
    <strong>{t('svgEditor.liveBoolean')} · {t(`svgEditor.${live}`)}</strong>
    {(['edit', 'release', 'flatten'] as const).map(action => <div key={action} className={styles.fitActions}>
      <Button variant="ghost" disabled={disabled} onClick={() => editLive(action)}>
        {t(action === 'edit' ? 'svgEditor.editOperands' : action === 'release' ? 'svgEditor.restoreShapes' : 'svgEditor.flattenPath')}
      </Button>
    </div>)}
    {error ? <p role="alert">{t(errors[error])}</p> : <p>{t('svgEditor.liveHelp')}</p>}
  </>;
  async function run(operation: SvgPathOperation) {
    if (!enabled || active.current || !nodes.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError(undefined);
    try {
      const request = pathRequest(doc, roots, nodes.current, operation);
      if (!request) { setError(operation === 'outline' ? 'stroke' : 'protected'); return; }
      if (operation === 'offset') request.distance = distance;
      if (operation === 'simplify') request.tolerance = tolerance;
      setBusy(true);
      const result = await requestSvgPaths(request, controller.signal);
      if (controller.signal.aborted) return;
      if ('error' in result) setError(result.error);
      else commit(replaceWithPaths(doc, roots, operation, result.paths, nodes.current, result.sources,
        canKeep && preserve && operation in regions ? request : undefined));
    } catch {
      if (!controller.signal.aborted) setError('failed');
    } finally {
      if (!controller.signal.aborted) { active.current = undefined; setBusy(false); }
    }
  }

  const Arrow = expanded ? ChevronDown : ChevronRight;
  const tools: ('compound' | 'split' | 'divide' | 'outline' | 'offset' | 'simplify')[] = [];
  if (shapes && multiple) {
    tools.push('compound');
    if (closed && roots.length === 2 && canKeep) tools.push('divide');
  } else if (shapes) {
    if (stroke) tools.push('outline');
    if (canSplit) tools.push('split');
    if (closed) tools.push('offset');
    if (isPath) tools.push('simplify');
  }
  return <>
    {multiple && <>
      <strong>{t('svgEditor.boolean')}</strong>
      <div className={styles.booleanTools} role="group" aria-label={t('svgEditor.boolean')} aria-busy={busy}>
        {(Object.keys(regions) as (keyof typeof regions)[]).map(key => (
          <Button key={key} variant="ghost" disabled={!enabled || !closed || busy}
            title={t(`svgEditor.${key}Hint`)} onClick={() => void run(key)}>
            <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
              <path d="M3 3H15V15H3ZM9 9H21V21H9Z" fill="none" stroke="currentColor" strokeOpacity=".45" strokeWidth="1.4" strokeLinejoin="round"/>
              <path d={regions[key]} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round"/>
            </svg>
            <span>{t(`svgEditor.${key}`)}</span>
          </Button>
        ))}
      </div>
      {canKeep && <EditorSwitch label={t('svgEditor.keepOperands')} title={t('svgEditor.keepHint')}
        disabled={disabled} checked={preserve} change={setPreserve}/>}
      {enabled && <p>{t(closed ? 'svgEditor.booleanHint' : 'svgEditor.pathUnsupported')}</p>}
    </>}
    {convertible && <div className={styles.fitActions}>
      <Button variant="ghost" disabled={!enabled || busy} onClick={() => void run('convert')}>
        <Spline size={15}/>{t('svgEditor.convertPath')}
      </Button>
    </div>}
    {tools.length > 0 && <>
      <Button variant="ghost" className={styles.pathHeading} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <strong>{t('svgEditor.pathTools')}</strong><Arrow size={14}/>
      </Button>
      {expanded && <>
        <div className={styles.pathTools}>
          {tools.map(key => <Button key={key} variant="ghost" disabled={disabled}
            aria-pressed={key === 'simplify' || key === 'offset' ? adjust === key : undefined}
            onClick={() => key === 'simplify' || key === 'offset' ? setAdjust(key === adjust ? undefined : key) : void run(key)}>
            {t(`svgEditor.${key}`)}
          </Button>)}
        </div>
        {adjust && <>
          <div className={styles.field} onKeyDown={event => {
            if (event.key === 'Enter' && (adjust !== 'offset' || distance)) void run(adjust);
            if (event.key === 'Escape') { event.stopPropagation(); setAdjust(undefined); }
          }}>
            <span>{t(adjust === 'offset' ? 'svgEditor.offsetAmount' : 'svgEditor.tolerance')}</span>
            {adjust === 'offset' ? <NumberBox label={t('svgEditor.offsetAmount')} value={distance} suffix="" min={-100000} max={100000} change={setDistance}/>
              : <NumberBox label={t('svgEditor.tolerance')} value={tolerance} suffix="" min={0.001} max={10000} change={setTolerance}/>}
          </div>
          <p>{t(adjust === 'offset' ? 'svgEditor.offsetHelp' : 'svgEditor.simplifyHelp')}</p>
          <div className={styles.fitActions} ref={adjustActions}>
            <Button variant="ghost" onClick={() => setAdjust(undefined)}>{t('common.cancel')}</Button>
            <Button variant="ghost" disabled={disabled || (adjust === 'offset' && !distance)} onClick={() => void run(adjust)}>{t('svgEditor.applyPath')}</Button>
          </div>
        </>}
      </>}
    </>}
    {error ? <p role="alert" ref={alert}>{t(errors[error])}</p> : busy && <p role="status">{t('svgEditor.pathBusy')}</p>}
  </>;
}
