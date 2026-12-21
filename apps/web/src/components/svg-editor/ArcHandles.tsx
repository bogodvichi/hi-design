import { RotateCw } from 'lucide-react';
import { useT } from '../../i18n';
import { arcAxes, type ArcHandle } from './arc-geometry';
import type { Arc } from './path-data';
import type { Point } from './svg-document';
import { useOverlayZoom } from './overlay-zoom';

export function ArcHandles({ from, to, arc, project: toCanvas }: {
  from: Point; to: Point; arc: Arc; project: (p: Point) => Point;
}) {
  const t = useT();
  const zoom = useOverlayZoom();
  function project(point: Point) {
    const { x, y } = toCanvas(point);
    return { x: x * zoom, y: y * zoom };
  }
  const axes = arcAxes(from, to, arc);
  const center = project(axes.center);
  // Keep targets at a constant screen size. Extend the axis when the radius
  // would put a diamond directly over an editable endpoint.
  function handle(axis: Point, radius: number, extra = 0) {
    const tip = project({ x: axes.center.x + axis.x, y: axes.center.y + axis.y });
    const dx = tip.x - center.x, dy = tip.y - center.y;
    const scale = Math.hypot(dx, dy) || 1;
    let length = Math.max(radius * scale, 20);
    for (const end of [project(from), project(to)]) {
      if (Math.hypot(center.x + dx * length / scale - end.x, center.y + dy * length / scale - end.y) < 15) length += 20;
    }
    return { x: center.x + dx * (length + extra) / scale, y: center.y + dy * (length + extra) / scale };
  }
  const rx = handle(axes.xAxis, axes.rx), ry = handle(axes.yAxis, axes.ry);
  const rotation = handle(axes.xAxis, axes.rx, 28);
  function knob(p: Point, key: ArcHandle, label: string) {
    return <g transform={`translate(${p.x} ${p.y})`}>
      {key === 'rotation' ? <>
        <circle r={9} fill="white" stroke="currentColor" strokeWidth={1.5}/>
        <RotateCw x={-6} y={-6} size={12}/>
      </> : <rect x={-4.5} y={-4.5} width={9} height={9} rx={1} transform="rotate(45)" fill="white" stroke="currentColor" strokeWidth={1.5}/>}
      <circle r={10} fill="transparent" data-arc-handle={key} aria-label={label} pointerEvents="all"
        cursor={key === 'rotation' ? 'grab' : 'move'}><title>{label}</title></circle>
    </g>;
  }
  return <g color="#2467da" pointerEvents="none">
    <path d={`M${rotation.x} ${rotation.y} L${center.x} ${center.y} ${ry.x} ${ry.y}`} stroke="white" strokeWidth={2.5} fill="none"/>
    <path d={`M${rotation.x} ${rotation.y} L${center.x} ${center.y} ${ry.x} ${ry.y}`} stroke="currentColor" strokeDasharray="3 2" fill="none"/>
    <circle cx={center.x} cy={center.y} r={2.5} fill="currentColor" stroke="white"/>
    {knob(rx, 'rx', t('svgEditor.dragRx'))}
    {knob(ry, 'ry', t('svgEditor.dragRy'))}
    {knob(rotation, 'rotation', t('svgEditor.dragAngle'))}
  </g>;
}
