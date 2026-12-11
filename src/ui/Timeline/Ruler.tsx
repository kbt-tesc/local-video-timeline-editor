import { formatTick, tickInterval, ticksInRange } from '../logic/ruler';
import { pxToUs, usToPx } from '../logic/time';
import { ORIGIN_PX } from './constants';

export function Ruler({
  zoom,
  viewLeft,
  viewWidth,
  onPointerDown,
}: {
  zoom: number;
  viewLeft: number;
  viewWidth: number;
  onPointerDown: (e: PointerEvent) => void;
}) {
  const spec = tickInterval(zoom);
  const from = pxToUs(Math.max(0, viewLeft - ORIGIN_PX - 100), zoom);
  const to = pxToUs(viewLeft - ORIGIN_PX + viewWidth + 100, zoom);
  const ticks = ticksInRange(from, to, spec);
  return (
    <div class="tl-ruler" onPointerDown={onPointerDown} aria-label="時間の目盛り（クリック・ドラッグで移動）">
      {ticks.map((t) => (
        <span class={`tick${t.major ? ' major' : ''}`} style={{ left: `${ORIGIN_PX + usToPx(t.tUs, zoom)}px` }}>
          {t.major && <span class="tick-label">{formatTick(t.tUs, spec.majorUs)}</span>}
        </span>
      ))}
    </div>
  );
}
