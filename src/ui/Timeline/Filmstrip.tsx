import { signal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import type { Clip, MediaAsset } from '../../model';
import { hasServices, svc } from '../../app/services';
import { filmstripTimes } from '../logic/timelineOps';
import { FILM_H } from './constants';

/** サムネイルのキャッシュ（key: assetId|高さ|srcUs） */
const cache = new Map<string, string | null>();
const inflight = new Set<string>();
const rev = signal(0);

const key = (assetId: string, h: number, t: number) => `${assetId}|${h}|${t}`;

function thumbHeight(): number {
  const dpr = typeof devicePixelRatio === 'number' ? Math.min(2, Math.max(1, devicePixelRatio)) : 1;
  return Math.round(FILM_H * dpr);
}

export function Filmstrip({
  clip,
  asset,
  linked,
  leftPx,
  widthPx,
  zoom,
  viewLeft,
  viewWidth,
}: {
  clip: Clip;
  asset: MediaAsset | undefined;
  linked: boolean;
  leftPx: number;
  widthPx: number;
  zoom: number;
  viewLeft: number;
  viewWidth: number;
}) {
  void rev.value;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rotated = asset && (asset.rotation === 90 || asset.rotation === 270);
  const aspect = asset && asset.width > 0 && asset.height > 0 ? (rotated ? asset.height / asset.width : asset.width / asset.height) : 16 / 9;
  const tileW = Math.max(24, Math.min(140, Math.round(FILM_H * aspect)));
  const { srcUs } = filmstripTimes(clip, widthPx, tileW, zoom);
  const h = thumbHeight();
  const lo = viewLeft - viewWidth;
  const hi = viewLeft + viewWidth * 2;
  const visible = srcUs.map((_, i) => {
    const x0 = leftPx + i * tileW;
    return x0 + tileW >= lo && x0 <= hi;
  });
  const can = !!asset && linked && asset.decodable;

  useEffect(() => {
    if (!can || !asset || !hasServices()) return;
    const missing = [...new Set(srcUs.filter((t, i) => visible[i] && !cache.has(key(asset.id, h, t)) && !inflight.has(key(asset.id, h, t))))];
    if (missing.length === 0) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const want = missing.filter((t) => !cache.has(key(asset.id, h, t)) && !inflight.has(key(asset.id, h, t)));
      if (want.length === 0) return;
      want.forEach((t) => inflight.add(key(asset.id, h, t)));
      svc()
        .media.thumbnails(asset.id, want, h)
        .then((urls) => {
          want.forEach((t, i) => cache.set(key(asset.id, h, t), urls[i] ?? null));
        })
        .catch(() => {
          want.forEach((t) => cache.set(key(asset.id, h, t), null));
        })
        .finally(() => {
          want.forEach((t) => inflight.delete(key(asset.id, h, t)));
          rev.value = rev.value + 1;
        });
    }, 120);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  });

  if (!can) return <div class={`filmstrip ${asset && !asset.decodable ? 'undecodable' : 'unlinked'}`} />;
  return (
    <div class="filmstrip" aria-hidden="true">
      {srcUs.map((t, i) => {
        const url = visible[i] ? cache.get(key(asset!.id, h, t)) : undefined;
        return (
          <span class="film-tile" style={{ width: `${tileW}px` }}>
            {url && <img src={url} alt="" draggable={false} />}
          </span>
        );
      })}
    </div>
  );
}
