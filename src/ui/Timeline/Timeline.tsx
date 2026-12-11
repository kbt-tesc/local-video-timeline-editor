import { useSignal, useSignalEffect } from '@preact/signals';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import {
  clipEdges,
  layout,
  moveClip,
  trimClip,
  updateSubtitle,
  type Clip,
  type MediaAsset,
  type Project,
  type Subtitle,
} from '../../model';
import { store, ZOOM_MAX, ZOOM_MIN } from '../../state/store';
import { pause, placeAsset, seek } from '../../app/actions';
import { collectDropped, handleDropped, hasFiles } from '../../app/dropFiles';
import { hasServices, svc } from '../../app/services';
import { coarsePointer, fitRequest, isMobileLayout, linkRev, mobileTab, requestSection, timelineView } from '../../app/uiState';
import { blurEditable } from '../dom';
import { Icon } from '../icons';
import { hasActiveEffects } from '../logic/effects';
import { classifyGesture, edgeScrollDelta, handleWidth, LONG_PRESS_MS, type GestureState } from '../logic/gesture';
import { snapThresholdUs, snapValue, uniqueSorted } from '../logic/snap';
import { formatSpeed, formatTime, pxToUs, scrollForZoom, usToPx, zoomFromPinch, zoomFromWheel } from '../logic/time';
import {
  dragSubtitle,
  insertionIndex,
  insertionPosition,
  moveTarget,
  snapTrimDelta,
  subtitleLanes,
  trimEdges,
  type SubtitleDragMode,
} from '../logic/timelineOps';
import { ASSET_MIME } from '../MediaPanel';
import { ORIGIN_PX } from './constants';
import { Filmstrip } from './Filmstrip';
import { Ruler } from './Ruler';
import { Toolbar } from './Toolbar';

type Kind = 'clip' | 'trimL' | 'trimR' | 'sub' | 'subStart' | 'subEnd' | 'playhead' | 'empty';

interface Gesture {
  pointerId: number;
  pointerType: string;
  kind: Kind;
  id: string;
  index: number;
  x0: number;
  y0: number;
  t0: number;
  scroll0: number;
  state: GestureState;
  base: Project;
  timer: ReturnType<typeof setTimeout> | null;
  el: HTMLElement;
}

const IMMEDIATE: Kind[] = ['trimL', 'trimR', 'subStart', 'subEnd', 'playhead'];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));


export function Timeline() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gestureRef = useRef<Gesture | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number; us: number; vx: number } | null>(null);
  const anchorReq = useRef<{ us: number; vx: number } | null>(null);
  const reorder = useSignal<{ clipId: string; dx: number; insertAt: number } | null>(null);
  const dropAt = useSignal<number | null>(null);
  const snapLine = useSignal<number | null>(null);

  const p = store.project.value;
  const zoom = store.zoom.value;
  const sel = store.selection.value;
  const view = timelineView.value;
  void linkRev.value;
  const coarse = coarsePointer.value;
  const l = layout(p.mainTrack);
  const subsEnd = p.subtitleTrack.items.reduce((m, s) => Math.max(m, s.startUs + s.durationUs), 0);
  const contentUs = Math.max(l.totalUs, subsEnd);
  const contentW = Math.max(view.width, ORIGIN_PX + usToPx(contentUs, zoom) + Math.max(200, view.width * 0.5));
  const xOf = (us: number) => ORIGIN_PX + usToPx(us, zoom);
  const assets = new Map<string, MediaAsset>(p.assets.map((a) => [a.id, a]));
  const media = hasServices() ? svc().media : null;

  // ───── 座標

  const timeAt = (clientX: number): number => {
    const el = scrollRef.current;
    if (!el) return 0;
    const r = el.getBoundingClientRect();
    return Math.max(0, pxToUs(clientX - r.left + el.scrollLeft - ORIGIN_PX, store.zoom.value));
  };

  // ───── ジェスチャー

  const releaseListeners = useRef<(() => void) | null>(null);

  const activate = (g: Gesture) => {
    g.state = 'drag';
    if (g.timer) clearTimeout(g.timer);
    g.timer = null;
    if (g.kind === 'clip') store.select({ kind: 'clip', id: g.id });
    if (g.kind === 'sub') store.select({ kind: 'subtitle', id: g.id });
    if (g.kind === 'empty') g.kind = 'playhead';
    try {
      g.el.setPointerCapture(g.pointerId);
    } catch {
      /* 既に離されている */
    }
    if (g.pointerType === 'touch' && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(8);
      } catch {
        /* 非対応 */
      }
    }
    if (g.kind === 'playhead') pause();
  };

  const apply = (g: Gesture, clientX: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const z = store.zoom.value;
    const deltaPx = clientX - g.x0 + (el.scrollLeft - g.scroll0);
    const deltaUs = pxToUs(deltaPx, z);
    const th = snapThresholdUs(z, 8);
    const base = g.base;
    const ph = store.playheadUs.value;
    switch (g.kind) {
      case 'playhead': {
        const s = snapValue(timeAt(clientX), clipEdges(store.project.value), th);
        snapLine.value = s.target;
        seek(s.value);
        return;
      }
      case 'trimL':
      case 'trimR': {
        const i = base.mainTrack.clips.findIndex((c) => c.id === g.id);
        if (i < 0) return;
        const c = base.mainTrack.clips[i];
        const bl = layout(base.mainTrack);
        const asset = base.assets.find((a) => a.id === c.assetId);
        let d = deltaUs;
        if (g.kind === 'trimR') {
          const end = bl.starts[i] + bl.durs[i];
          const targets = uniqueSorted([
            ph,
            ...clipEdges(base).filter((t) => t <= bl.starts[i]),
            ...base.subtitleTrack.items.flatMap((s) => [s.startUs, s.startUs + s.durationUs]),
          ]);
          d = snapTrimDelta(end, deltaUs, targets, th);
          const snapped = end + d;
          snapLine.value = targets.includes(snapped) && d !== deltaUs ? snapped : null;
        }
        const edges = trimEdges(c, g.kind === 'trimL' ? 'left' : 'right', d, asset?.durationUs ?? 0);
        store.preview(trimClip(base, g.id, edges));
        return;
      }
      case 'clip': {
        const t = timeAt(clientX);
        const bl = layout(base.mainTrack);
        reorder.value = { clipId: g.id, dx: deltaPx, insertAt: insertionIndex(bl.starts, bl.durs, t) };
        return;
      }
      case 'sub':
      case 'subStart':
      case 'subEnd': {
        const s = base.subtitleTrack.items.find((x) => x.id === g.id);
        if (!s) return;
        const targets = uniqueSorted([
          ph,
          ...clipEdges(base),
          ...base.subtitleTrack.items.filter((x) => x.id !== g.id).flatMap((x) => [x.startUs, x.startUs + x.durationUs]),
        ]);
        const mode: SubtitleDragMode = g.kind === 'sub' ? 'move' : g.kind === 'subStart' ? 'start' : 'end';
        const r = dragSubtitle(s, mode, deltaUs, targets, th);
        snapLine.value = r.snappedTo;
        store.preview(updateSubtitle(base, g.id, { startUs: r.startUs, durationUs: r.durationUs }));
        return;
      }
    }
  };

  const finish = (g: Gesture, commit: boolean, clientX: number) => {
    if (g.timer) clearTimeout(g.timer);
    gestureRef.current = null;
    releaseListeners.current?.();
    releaseListeners.current = null;
    snapLine.value = null;
    try {
      if (g.el.hasPointerCapture(g.pointerId)) g.el.releasePointerCapture(g.pointerId);
    } catch {
      /* 無視 */
    }
    if (g.state === 'drag') {
      switch (g.kind) {
        case 'clip': {
          const r = reorder.value;
          reorder.value = null;
          if (r && commit) {
            const to = moveTarget(g.index, r.insertAt);
            if (to !== null) store.commit(moveClip(g.base, g.index, to), '並べ替え');
          }
          return;
        }
        case 'trimL':
        case 'trimR':
          if (commit) store.commitPreview('トリム');
          else store.cancelPreview();
          return;
        case 'sub':
          if (commit) store.commitPreview('字幕を移動');
          else store.cancelPreview();
          return;
        case 'subStart':
        case 'subEnd':
          if (commit) store.commitPreview('字幕の長さ');
          else store.cancelPreview();
          return;
        default:
          return;
      }
    }
    if (g.state === 'pending' && commit) {
      // タップ・クリック
      if (g.kind === 'clip') store.select({ kind: 'clip', id: g.id });
      else if (g.kind === 'sub') store.select({ kind: 'subtitle', id: g.id });
      else if (g.kind === 'empty') {
        store.select(null);
        seek(timeAt(clientX));
      }
    }
  };

  const begin = (e: PointerEvent, kind: Kind, id = '', index = -1) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.stopPropagation();
    if (pinchRef.current) return;
    if (gestureRef.current) {
      // 2 本目の指は無視。主ポインタなら取りこぼした前のジェスチャーを片付ける
      if (!e.isPrimary) return;
      cancelGesture();
    }
    const el = scrollRef.current;
    if (!el) return;
    const g: Gesture = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      kind,
      id,
      index,
      x0: e.clientX,
      y0: e.clientY,
      t0: e.timeStamp,
      scroll0: el.scrollLeft,
      state: 'pending',
      base: store.project.value,
      timer: null,
      el: e.currentTarget as HTMLElement,
    };
    gestureRef.current = g;
    blurEditable();
    if (e.pointerType === 'mouse') {
      e.preventDefault();
      if (kind === 'clip') store.select({ kind: 'clip', id });
      if (kind === 'sub') store.select({ kind: 'subtitle', id });
    }
    if (IMMEDIATE.includes(kind)) {
      if (kind === 'trimL' || kind === 'trimR') store.select({ kind: 'clip', id });
      if (kind === 'subStart' || kind === 'subEnd') store.select({ kind: 'subtitle', id });
      activate(g);
      if (kind === 'playhead') apply(g, e.clientX);
    } else if (e.pointerType === 'touch' && kind !== 'empty') {
      g.timer = setTimeout(() => {
        if (gestureRef.current === g && g.state === 'pending') activate(g);
      }, LONG_PRESS_MS);
    }

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== g.pointerId || gestureRef.current !== g) return;
      if (g.state === 'pending') {
        const st = classifyGesture(g.pointerType, ev.timeStamp - g.t0, ev.clientX - g.x0, ev.clientY - g.y0);
        if (st === 'scroll' || (st === 'drag' && g.kind === 'empty' && g.pointerType === 'touch')) {
          finish(g, false, ev.clientX);
          return;
        }
        if (st !== 'drag') return;
        activate(g);
      }
      if (g.state !== 'drag') return;
      ev.preventDefault();
      const rect = el.getBoundingClientRect();
      const ds = edgeScrollDelta(ev.clientX, rect.left, rect.right);
      if (ds !== 0) el.scrollLeft += ds;
      apply(g, ev.clientX);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== g.pointerId || gestureRef.current !== g) return;
      finish(g, true, ev.clientX);
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== g.pointerId || gestureRef.current !== g) return;
      finish(g, false, ev.clientX);
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    releaseListeners.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
  };

  const cancelGesture = () => {
    const g = gestureRef.current;
    if (g) finish(g, false, g.x0);
  };

  // Escape でドラッグを取り消す
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && gestureRef.current) {
        e.preventDefault();
        cancelGesture();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      releaseListeners.current?.();
    };
  }, []);

  // ───── ホイール・ピンチ・タッチ（非 passive で登録）

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = el.getBoundingClientRect();
        const vx = e.clientX - r.left;
        const z = store.zoom.value;
        anchorReq.current = { us: pxToUs(el.scrollLeft + vx - ORIGIN_PX, z), vx };
        store.setZoom(clamp(zoomFromWheel(z, e.deltaY, e.deltaMode), ZOOM_MIN, ZOOM_MAX));
      } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.shiftKey) {
        e.preventDefault();
        el.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      }
    };
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        cancelGesture();
        const r = el.getBoundingClientRect();
        const vx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
        const z = store.zoom.value;
        pinchRef.current = { dist: dist(e.touches), zoom: z, us: pxToUs(el.scrollLeft + vx - ORIGIN_PX, z), vx };
        e.preventDefault();
      }
    };
    const onTouchMove = (e: TouchEvent) => {
      const pin = pinchRef.current;
      if (pin && e.touches.length === 2) {
        e.preventDefault();
        anchorReq.current = { us: pin.us, vx: pin.vx };
        store.setZoom(clamp(zoomFromPinch(pin.zoom, pin.dist, dist(e.touches)), ZOOM_MIN, ZOOM_MAX));
        return;
      }
      if (gestureRef.current?.state === 'drag' && e.cancelable) e.preventDefault();
    };
    const onTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinchRef.current = null;
    };
    const onContext = (e: Event) => {
      if (gestureRef.current || coarsePointer.value) e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    el.addEventListener('contextmenu', onContext);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
      el.removeEventListener('contextmenu', onContext);
    };
  }, []);

  // ───── 表示範囲の追跡

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const v = timelineView.value;
      if (v.scrollLeft !== el.scrollLeft || v.width !== el.clientWidth) {
        timelineView.value = { scrollLeft: el.scrollLeft, width: el.clientWidth };
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    el.addEventListener('scroll', onScroll, { passive: true });
    const ro = new ResizeObserver(onScroll);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', onScroll);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);

  // ───── ズーム後のスクロール位置（アンカーを保つ）

  const prevZoom = useRef(zoom);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const prev = prevZoom.current;
    prevZoom.current = zoom;
    if (!el || prev === zoom) return;
    let a = anchorReq.current;
    anchorReq.current = null;
    if (!a) {
      const ph = store.playheadUs.value;
      const phX = ORIGIN_PX + usToPx(ph, prev) - el.scrollLeft;
      if (phX >= 0 && phX <= el.clientWidth) a = { us: ph, vx: phX };
      else {
        const vx = el.clientWidth / 2;
        a = { us: pxToUs(el.scrollLeft + vx - ORIGIN_PX, prev), vx };
      }
    }
    el.scrollLeft = scrollForZoom(a.us, a.vx, zoom, ORIGIN_PX);
  }, [zoom]);

  const fitN = fitRequest.value;
  useLayoutEffect(() => {
    if (fitN > 0 && scrollRef.current) scrollRef.current.scrollLeft = 0;
  }, [fitN]);

  // 再生ヘッドが画面外に出たら追いかける
  useSignalEffect(() => {
    const t = store.playheadUs.value;
    const z = store.zoom.peek();
    const el = scrollRef.current;
    if (!el) return;
    const g = gestureRef.current;
    if (g && g.state === 'drag') return;
    const x = ORIGIN_PX + usToPx(t, z);
    const left = el.scrollLeft;
    const w = el.clientWidth;
    if (x < left + 4 || x > left + w - 24) el.scrollLeft = Math.max(0, x - Math.min(80, w * 0.15));
  });

  // ───── 素材・ファイルのドロップ

  const dropIndex = (clientX: number) => insertionIndex(l.starts, l.durs, timeAt(clientX));

  const onDragOver = (e: DragEvent) => {
    const dt = e.dataTransfer;
    if (!dt) return;
    const isAsset = Array.from(dt.types).includes(ASSET_MIME);
    if (!isAsset && !hasFiles(dt)) return;
    e.preventDefault();
    e.stopPropagation();
    dt.dropEffect = 'copy';
    dropAt.value = dropIndex(e.clientX);
  };
  const onDragLeave = (e: DragEvent) => {
    const rel = e.relatedTarget as Node | null;
    if (!rel || !(e.currentTarget as HTMLElement).contains(rel)) dropAt.value = null;
  };
  const onDrop = (e: DragEvent) => {
    const dt = e.dataTransfer;
    dropAt.value = null;
    if (!dt) return;
    const at = dropIndex(e.clientX);
    const assetId = dt.getData(ASSET_MIME);
    if (assetId) {
      e.preventDefault();
      e.stopPropagation();
      placeAsset(assetId, at);
      return;
    }
    if (hasFiles(dt)) {
      e.preventDefault();
      e.stopPropagation();
      void collectDropped(dt).then((files) => handleDropped(files, at));
    }
  };

  // ───── 描画

  const r = reorder.value;
  const insertX =
    r !== null ? xOf(insertionPosition(l.starts, l.durs, r.insertAt)) : dropAt.value !== null ? xOf(insertionPosition(l.starts, l.durs, dropAt.value)) : null;
  const lanes = subtitleLanes(p.subtitleTrack.items);

  const selectTransition = (i: number) => {
    store.select({ kind: 'clip', id: p.mainTrack.clips[i].id });
    requestSection('transition');
    if (isMobileLayout.value) mobileTab.value = 'edit';
  };

  return (
    <div class="timeline">
      <Toolbar />
      <div class="tl-scroll" ref={scrollRef} data-testid="timeline-scroll">
        <div class="tl-content" style={{ width: `${contentW}px` }} onPointerDown={(e) => begin(e, 'empty')}>
          <Ruler zoom={zoom} viewLeft={view.scrollLeft} viewWidth={view.width} onPointerDown={(e) => begin(e, 'playhead')} />
          <div class="tl-track tl-video" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
            <span class="track-label" aria-hidden="true">
              <Icon name="film" size={14} />
            </span>
            {p.mainTrack.clips.length === 0 && (
              <div class="track-empty" style={{ left: `${ORIGIN_PX}px` }}>
                ここに動画をドラッグ、またはメディアから追加
              </div>
            )}
            {p.mainTrack.clips.map((c, i) => (
              <ClipItem
                key={c.id}
                clip={c}
                index={i}
                x={xOf(l.starts[i])}
                w={Math.max(2, usToPx(l.durs[i], zoom))}
                zoom={zoom}
                asset={assets.get(c.assetId)}
                linked={!!media && media.has(c.assetId)}
                selected={sel?.kind === 'clip' && sel.id === c.id}
                dragDx={r && r.clipId === c.id ? r.dx : null}
                coarse={coarse}
                viewLeft={view.scrollLeft}
                viewWidth={view.width}
                begin={begin}
              />
            ))}
            {p.mainTrack.clips.slice(0, -1).map((c, i) => {
              const tr = c.transitionToNext;
              const a = l.starts[i + 1];
              const b = l.starts[i] + l.durs[i];
              const cx = xOf((a + b) / 2);
              const selected = sel?.kind === 'clip' && sel.id === c.id;
              return (
                <button
                  type="button"
                  class={`tl-junction${tr ? ' has' : ''}${selected ? ' sel' : ''}`}
                  style={{ left: `${cx}px` }}
                  title={tr ? 'トランジション（クリックで設定）' : 'トランジションを追加'}
                  aria-label={tr ? `クリップ ${i + 1} と ${i + 2} のトランジションを設定` : `クリップ ${i + 1} と ${i + 2} の間にトランジションを追加`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => selectTransition(i)}
                >
                  {tr ? <span class="bowtie" /> : <Icon name="plus" size={12} />}
                </button>
              );
            })}
            {insertX !== null && <div class="tl-insert" style={{ left: `${insertX}px` }} />}
          </div>
          <div class="tl-track tl-subs" style={{ ['--lanes' as string]: String(lanes.count) }}>
            <span class="track-label" aria-hidden="true">
              <Icon name="cc" size={14} />
            </span>
            {p.subtitleTrack.items.map((s, i) => (
              <SubtitleItem
                key={s.id}
                sub={s}
                x={xOf(s.startUs)}
                w={Math.max(4, usToPx(s.durationUs, zoom))}
                lane={lanes.lanes[i]}
                lanes={lanes.count}
                selected={sel?.kind === 'subtitle' && sel.id === s.id}
                coarse={coarse}
                begin={begin}
              />
            ))}
          </div>
          {snapLine.value !== null && <div class="tl-snap" style={{ left: `${xOf(snapLine.value)}px` }} />}
          <Playhead onPointerDown={(e) => begin(e, 'playhead')} />
        </div>
      </div>
    </div>
  );
}

function Playhead({ onPointerDown }: { onPointerDown: (e: PointerEvent) => void }) {
  const x = ORIGIN_PX + usToPx(store.playheadUs.value, store.zoom.value);
  return (
    <div class="tl-playhead" style={{ transform: `translateX(${x}px)` }}>
      <div
        class="tl-playhead-knob"
        data-testid="playhead"
        onPointerDown={onPointerDown}
        aria-label="再生ヘッド"
        role="slider"
        aria-valuemin={0}
        aria-valuemax={store.durationUs.value}
        aria-valuenow={store.playheadUs.value}
        aria-valuetext={formatTime(store.playheadUs.value)}
      />
    </div>
  );
}

function ClipItem({
  clip,
  index,
  x,
  w,
  zoom,
  asset,
  linked,
  selected,
  dragDx,
  coarse,
  viewLeft,
  viewWidth,
  begin,
}: {
  clip: Clip;
  index: number;
  x: number;
  w: number;
  zoom: number;
  asset: MediaAsset | undefined;
  linked: boolean;
  selected: boolean;
  dragDx: number | null;
  coarse: boolean;
  viewLeft: number;
  viewWidth: number;
  begin: (e: PointerEvent, kind: Kind, id?: string, index?: number) => void;
}) {
  const hw = handleWidth(w, coarse);
  const fi = Math.min(w, usToPx(clip.fadeInUs, zoom));
  const fo = Math.min(w, usToPx(clip.fadeOutUs, zoom));
  const fx = hasActiveEffects(clip.effects);
  const showHandles = !coarse || selected;
  return (
    <div
      data-testid="timeline-clip"
      data-clip-id={clip.id}
      class={`tl-clip${selected ? ' selected' : ''}${dragDx !== null ? ' dragging' : ''}${linked ? '' : ' unlinked'}`}
      style={{
        left: `${x}px`,
        width: `${w}px`,
        transform: dragDx !== null ? `translateX(${dragDx}px)` : undefined,
        zIndex: dragDx !== null ? 20 : selected ? 3 : 1,
      }}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`クリップ ${index + 1}: ${asset?.name ?? ''}`}
      onPointerDown={(e) => begin(e, 'clip', clip.id, index)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') store.select({ kind: 'clip', id: clip.id });
      }}
    >
      <Filmstrip clip={clip} asset={asset} linked={linked} leftPx={x} widthPx={w} zoom={zoom} viewLeft={viewLeft} viewWidth={viewWidth} />
      {fi > 1 && <div class="fade fade-in" style={{ width: `${fi}px` }} />}
      {fo > 1 && <div class="fade fade-out" style={{ width: `${fo}px` }} />}
      <div class="clip-label">
        <span class="clip-name">{asset?.name ?? '素材なし'}</span>
        {clip.speed !== 1 && <span class="clip-badge">{formatSpeed(clip.speed)}</span>}
        {fx && (
          <span class="clip-badge" title="効果あり">
            fx
          </span>
        )}
        {clip.muted && (
          <span class="clip-badge" title="ミュート">
            <Icon name="mute" size={11} />
          </span>
        )}
        {!linked && <span class="clip-badge warn">未リンク</span>}
      </div>
      {showHandles && (
        <>
          <div
            class="handle handle-l"
            style={{ width: `${hw}px` }}
            aria-label="開始位置をトリム"
            onPointerDown={(e) => begin(e, 'trimL', clip.id, index)}
          />
          <div
            class="handle handle-r"
            style={{ width: `${hw}px` }}
            aria-label="終了位置をトリム"
            onPointerDown={(e) => begin(e, 'trimR', clip.id, index)}
          />
        </>
      )}
    </div>
  );
}

function SubtitleItem({
  sub,
  x,
  w,
  lane,
  lanes,
  selected,
  coarse,
  begin,
}: {
  sub: Subtitle;
  x: number;
  w: number;
  lane: number;
  lanes: number;
  selected: boolean;
  coarse: boolean;
  begin: (e: PointerEvent, kind: Kind, id?: string, index?: number) => void;
}) {
  const hw = handleWidth(w, coarse);
  const showHandles = !coarse || selected;
  const first = sub.text.split('\n')[0] || '（空の字幕）';
  return (
    <div
      data-testid="timeline-subtitle"
      data-subtitle-id={sub.id}
      class={`tl-sub${selected ? ' selected' : ''}`}
      style={{
        left: `${x}px`,
        width: `${w}px`,
        top: `calc(${(lane / lanes) * 100}% + 2px)`,
        height: `calc(${100 / lanes}% - 4px)`,
      }}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      aria-label={`字幕: ${first}`}
      title={sub.text}
      onPointerDown={(e) => begin(e, 'sub', sub.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') store.select({ kind: 'subtitle', id: sub.id });
      }}
    >
      <span class="sub-label">{first}</span>
      {showHandles && (
        <>
          <div class="handle handle-l" style={{ width: `${hw}px` }} onPointerDown={(e) => begin(e, 'subStart', sub.id)} />
          <div class="handle handle-r" style={{ width: `${hw}px` }} onPointerDown={(e) => begin(e, 'subEnd', sub.id)} />
        </>
      )}
    </div>
  );
}

