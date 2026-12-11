import { useComputed, useSignal, useSignalEffect } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import {
  resolveFrame,
  resolveStyle,
  updateClip,
  updateSubtitle,
  type ClipCrop,
  type ClipTransform,
  type Layer,
  type Project,
  type Us,
} from '../model';
import { store } from '../state/store';
import { goEnd, goHome, pickAndAddFiles, stepFrame, togglePlay } from '../app/actions';
import { hasServices, svc } from '../app/services';
import {
  coarsePointer,
  importing,
  isMobileLayout,
  mobileTab,
  requestSubtitleFocus,
  transformTool,
} from '../app/uiState';
import { displaySize, intersectRect, layerRects, type Rect } from '../render/geometry';
import { Segmented } from './controls';
import { Icon } from './icons';
import { blurEditable } from './dom';
import { isDoubleTap, MOUSE_DRAG_PX } from './logic/gesture';
import { snapCenter } from './logic/snap';
import { formatTime } from './logic/time';
import {
  CORNER_HANDLES,
  EDGE_HANDLES,
  HANDLE_TOL_PX,
  HANDLE_TOL_PX_TOUCH,
  cropByHandle,
  handleCursor,
  handleSigns,
  hitHandle,
  moveTransform,
  PINCH_DEADZONE,
  pinchTransform,
  scaleAbout,
  scaleByHandle,
  showCorners,
  snapPos,
  type Handle,
  type Pt,
  type TransformTool,
} from './logic/transformGesture';

/** タッチで「動かした」とみなす移動量（px） */
const TOUCH_MOVE_PX = 6;
/** 位置の中央吸着（表示 px） */
const SNAP_PX = 8;

/** 選択中クリップのプレビュー上の幾何（プレビュー枠内の表示 px） */
interface XfTarget {
  clipId: string;
  /** フレーム全体（トリミング前） */
  full: Rect;
  /** トリミング後に見える部分 */
  visible: Rect;
  /** 枠として表示・操作する矩形（visible を枠内に収めたもの） */
  shown: Rect;
  /** 映像の中心 */
  center: Pt;
  transform: ClipTransform;
  crop: ClipCrop;
}

interface XfGesture {
  clipId: string;
  /** idle: 1 本指で映像の外を押しただけ（2 本目の指が来たら移動・拡大縮小を始める） */
  mode: 'move' | 'scale' | 'crop' | 'pinch' | 'idle';
  handle: Handle | null;
  /** 押している指・ポインタの現在位置 */
  ptrs: Map<number, Pt>;
  /** 基準時点の位置 */
  start: Map<number, Pt>;
  t0: ClipTransform;
  c0: ClipCrop;
  shown0: Rect;
  full0: Rect;
  center0: Pt;
  W: number;
  H: number;
  touch: boolean;
  moved: boolean;
  /** 拡大縮小を含んだか（取り消し履歴の名前用） */
  scaled: boolean;
}

function layerGeometry(proj: Project, layer: Layer, W: number, H: number) {
  const asset = proj.assets.find((a) => a.id === layer.assetId);
  const ds = displaySize(asset ? { ...asset, rotation: layer.rotation } : null);
  return layerRects(ds.w, ds.h, W, H, layer);
}

/** 停止中に表示されているフレームの時刻（プレイヤーは終端で最後のフレームを見せる） */
function paintedTime(tUs: Us, totalUs: Us): Us {
  return totalUs > 0 && tUs >= totalUs ? totalUs - 1 : tUs;
}

/** 時刻 tUs でクリップ clipId が見えていれば、その幾何 */
export function findTarget(proj: Project, tUs: Us, clipId: string, W: number, H: number): XfTarget | null {
  if (!(W > 0) || !(H > 0)) return null;
  const layer = resolveFrame(proj, tUs).layers.find((l) => l.clipId === clipId);
  const clip = proj.mainTrack.clips.find((c) => c.id === clipId);
  if (!layer || !clip) return null;
  const { full, visible } = layerGeometry(proj, layer, W, H);
  const inFrame = intersectRect(visible, { x: 0, y: 0, w: W, h: H });
  const shown = inFrame.w > 0 && inFrame.h > 0 ? inFrame : visible;
  return {
    clipId,
    full,
    visible,
    shown,
    center: { x: full.x + full.w / 2, y: full.y + full.h / 2 },
    transform: { ...clip.transform },
    crop: { ...clip.crop },
  };
}

/** 点 (x, y) に見えている一番上のクリップ */
function clipAtPoint(proj: Project, tUs: Us, x: number, y: number, W: number, H: number): string | null {
  const layers = resolveFrame(proj, tUs).layers;
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (l.alpha <= 0) continue;
    const cr = l.clipRect;
    if (cr && (x < cr.x0 * W || x > cr.x1 * W || y < cr.y0 * H || y > cr.y1 * H)) continue;
    const v = layerGeometry(proj, l, W, H).visible;
    if (x >= v.x && x <= v.x + v.w && y >= v.y && y <= v.y + v.h) return l.clipId;
  }
  return null;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  /** 計算したときのキャンバス幅（px → 表示 px の換算用） */
  cw: number;
}

export function Preview() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const measureRef = useRef<HTMLCanvasElement | null>(null);
  const fit = useSignal({ w: 0, h: 0 });
  const box = useSignal<Box | null>(null);
  const guides = useSignal({ v: false, h: false });
  const dragRef = useRef<{
    id: string;
    pointerId: number;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    moved: boolean;
  } | null>(null);
  const lastTap = useRef<{ t: number; x: number; y: number } | null>(null);
  const xfRef = useRef<XfGesture | null>(null);
  const cursor = useSignal('');
  const wheelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const p = store.project.value;

  // キャンバスをプレイヤーに渡す
  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !hasServices()) return;
    svc().player.attachCanvas(c);
  }, []);

  // ステージに収まる表示サイズ
  useEffect(() => {
    const st = stageRef.current;
    if (!st) return;
    const update = () => {
      // padding を除いた内容領域に収める（getBoundingClientRect は padding 込みなのではみ出して切れる）
      const cs = getComputedStyle(st);
      const cw = st.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      const ch = st.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
      const s = Math.max(0, Math.min(cw / p.width, ch / p.height));
      fit.value = { w: Math.max(0, Math.floor(p.width * s)), h: Math.max(0, Math.floor(p.height * s)) };
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(st);
    return () => ro.disconnect();
  }, [p.width, p.height]);

  /** キャンバスの解像度（プレイヤーが表示サイズ × DPR で決める） */
  const canvasSize = () => {
    const c = canvasRef.current;
    return { w: c?.width || 1, h: c?.height || 1 };
  };

  /** 文字の計測用（プレイヤーの描画コンテキストとは別） */
  const measureCtx = () => {
    if (!measureRef.current) measureRef.current = document.createElement('canvas');
    const m = measureRef.current;
    const { w, h } = canvasSize();
    if (m.width !== w) m.width = w;
    if (m.height !== h) m.height = h;
    return m.getContext('2d');
  };

  // 選択中の字幕の枠
  useSignalEffect(() => {
    const sel = store.selection.value;
    const proj = store.project.value;
    const t = store.playheadUs.value;
    if (!sel || sel.kind !== 'subtitle' || !hasServices()) {
      box.value = null;
      return;
    }
    void fit.value; // 表示サイズが変わったら計算し直す
    const ctx = measureCtx();
    if (!ctx) return;
    const plan = resolveFrame(proj, t);
    const cs = canvasSize();
    const b = svc().compositor.subtitleBounds(ctx, plan, cs, sel.id);
    box.value = b ? { ...b, cw: cs.w } : null;
  });

  const toCanvas = (e: PointerEvent | MouseEvent) => {
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * c.width) / Math.max(1, r.width),
      y: ((e.clientY - r.top) * c.height) / Math.max(1, r.height),
    };
  };

  const hitTest = (x: number, y: number): string | null => {
    if (!hasServices()) return null;
    const ctx = measureCtx();
    if (!ctx) return null;
    const plan = resolveFrame(store.project.value, store.playheadUs.value);
    return svc().compositor.hitTestSubtitle(ctx, plan, canvasSize(), x, y);
  };

  const editText = (id: string) => {
    store.select({ kind: 'subtitle', id });
    if (isMobileLayout.value) mobileTab.value = 'subtitle';
    requestSubtitleFocus(id);
  };

  /* ───────── クリップの移動・拡大縮小・トリミング ───────── */

  const isPlaying = () => (hasServices() ? svc().player.playing.value : false);
  /** 表示中のフレームの時刻（終端では最後のフレームを見せているのでそれに合わせる） */
  const shownTime = () => paintedTime(store.playheadUs.value, store.durationUs.value);

  /** プレビュー枠内の表示 px と枠の大きさ */
  const toLocal = (e: PointerEvent | MouseEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, W: r.width, H: r.height };
  };

  /** 操作できる状態の選択中クリップ（停止中で、いま見えているとき） */
  const activeTarget = (W: number, H: number): XfTarget | null => {
    const sel = store.selection.value;
    if (!sel || sel.kind !== 'clip' || !hasServices() || isPlaying()) return null;
    return findTarget(store.project.value, shownTime(), sel.id, W, H);
  };

  const handleOpts = (tg: XfTarget, tool: TransformTool, touch: boolean) => ({
    tol: touch ? HANDLE_TOL_PX_TOUCH : HANDLE_TOL_PX,
    // 四隅を出すかは表示と揃える（タッチ向けの画面では大きい枠のときだけ）
    corners: showCorners(tg.shown, touch || coarsePointer.value || isMobileLayout.value),
    edges: true,
  });

  /** 基準を今の状態に取り直す（指の本数が変わったとき・開始時） */
  const rebase = (g: XfGesture) => {
    const tg = findTarget(store.project.value, shownTime(), g.clipId, g.W, g.H);
    if (tg) {
      g.t0 = tg.transform;
      g.c0 = tg.crop;
      g.shown0 = tg.shown;
      g.full0 = tg.full;
      g.center0 = tg.center;
    }
    g.start = new Map(g.ptrs);
    if (g.ptrs.size >= 2) {
      g.mode = 'pinch';
    } else if (g.mode === 'pinch') g.mode = g.touch ? 'idle' : 'move';
  };

  const finishXf = (cancel: boolean) => {
    const g = xfRef.current;
    if (!g) return;
    xfRef.current = null;
    guides.value = { v: false, h: false };
    if (!g.moved) return;
    if (cancel) store.cancelPreview();
    else store.commitPreview(g.scaled ? '拡大縮小' : g.mode === 'crop' ? 'トリミング' : '移動');
  };

  const applyXf = (g: XfGesture) => {
    if (g.mode === 'idle') return;
    const ids = [...g.start.keys()].filter((id) => g.ptrs.has(id));
    if (ids.length === 0) return;
    if (!g.moved) {
      const th = g.touch ? TOUCH_MOVE_PX : MOUSE_DRAG_PX;
      const far = ids.some((id) => {
        const a = g.start.get(id)!;
        const b = g.ptrs.get(id)!;
        return Math.hypot(b.x - a.x, b.y - a.y) >= th;
      });
      if (!far) return;
      g.moved = true;
    }
    const proj = store.project.value;
    const a0 = g.start.get(ids[0])!;
    const a1 = g.ptrs.get(ids[0])!;
    const dx = a1.x - a0.x;
    const dy = a1.y - a0.y;
    if (g.mode === 'crop' && g.handle) {
      // 枠の外にはみ出している辺は、見えている位置（枠の端）から動かす
      const { sx, sy } = handleSigns(g.handle);
      const f = g.full0;
      const base = { ...g.c0 };
      if (f.w > 0 && f.h > 0) {
        if (sx < 0) base.l = Math.max(g.c0.l, (g.shown0.x - f.x) / f.w);
        if (sx > 0) base.r = Math.max(g.c0.r, (f.x + f.w - (g.shown0.x + g.shown0.w)) / f.w);
        if (sy < 0) base.t = Math.max(g.c0.t, (g.shown0.y - f.y) / f.h);
        if (sy > 0) base.b = Math.max(g.c0.b, (f.y + f.h - (g.shown0.y + g.shown0.h)) / f.h);
      }
      const crop = cropByHandle(base, g.handle, dx, dy, f.w, f.h);
      store.preview(updateClip(proj, g.clipId, { crop }));
      return;
    }
    let transform: ClipTransform;
    if (g.mode === 'pinch' && ids.length >= 2) {
      const b0 = g.start.get(ids[1])!;
      const b1 = g.ptrs.get(ids[1])!;
      // 2 本指: 一緒に動かせば移動、間隔を広げ・狭めれば拡大縮小
      transform = pinchTransform(g.t0, [a0, b0], [a1, b1], g.center0, g.W, g.H, PINCH_DEADZONE);
      if (Math.abs(transform.scale - g.t0.scale) > 1e-6) g.scaled = true;
      guides.value = { v: false, h: false };
    } else if (g.mode === 'scale' && g.handle) {
      transform = scaleByHandle(g.t0, g.handle, dx, dy, g.shown0, g.center0, g.W, g.H);
    } else {
      const t = moveTransform(g.t0, dx, dy, g.W, g.H);
      const nx = snapPos(t.x, SNAP_PX / Math.max(1, g.W));
      const ny = snapPos(t.y, SNAP_PX / Math.max(1, g.H));
      guides.value = { v: nx.snapped, h: ny.snapped };
      transform = { ...t, x: nx.value, y: ny.value };
    }
    store.preview(updateClip(proj, g.clipId, { transform }));
  };

  /** 字幕に当たらなかったときの押下。クリップの操作を始めたら true */
  const startXf = (e: PointerEvent): boolean => {
    if (!hasServices() || isPlaying()) return false;
    const { x, y, W, H } = toLocal(e);
    if (!(W > 0) || !(H > 0)) return false;
    const touch = e.pointerType === 'touch';
    const tool = transformTool.value;
    const proj = store.project.value;
    const t = shownTime();
    let tg = activeTarget(W, H);
    let hit: Handle | 'inside' | 'outside' | null = tg ? hitHandle(tg.shown, x, y, handleOpts(tg, tool, touch)) : null;
    if (!tg || hit === null) {
      // 別のクリップの上なら、それを選ぶ
      const other = clipAtPoint(proj, t, x, y, W, H);
      if (other && other !== tg?.clipId) {
        store.select({ kind: 'clip', id: other });
        tg = findTarget(proj, t, other, W, H);
        hit = tg ? 'inside' : null;
      } else if (tg && touch && tool === 'transform') {
        // タッチ: 選択中クリップの外（編集領域のどこでも）を押したら、2 本目の指を待つ
        hit = 'outside';
      }
    }
    if (!tg || hit === null) return false;
    e.preventDefault();
    blurEditable();
    let mode: XfGesture['mode'] | null = null;
    let handle: Handle | null = null;
    if (hit === 'outside') {
      mode = 'idle';
    } else if (hit === 'inside') {
      if (tool === 'transform') mode = 'move';
    } else if (tool === 'transform') {
      mode = 'scale';
      handle = hit;
    } else if (tool === 'crop') {
      mode = 'crop';
      handle = hit;
    }
    if (!mode) return true; // 選択だけ
    const g: XfGesture = {
      clipId: tg.clipId,
      mode,
      handle,
      ptrs: new Map([[e.pointerId, { x, y }]]),
      start: new Map(),
      t0: tg.transform,
      c0: tg.crop,
      shown0: tg.shown,
      full0: tg.full,
      center0: tg.center,
      W,
      H,
      touch,
      moved: false,
      scaled: mode === 'scale',
    };
    rebase(g);
    xfRef.current = g;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    return true;
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const g = xfRef.current;
    if (g) {
      // 操作中にもう 1 本の指: 2 本指の移動・拡大縮小へ
      if (g.touch && e.pointerType === 'touch' && g.mode !== 'crop' && g.mode !== 'scale' && g.ptrs.size < 2) {
        e.preventDefault();
        const { x, y } = toLocal(e);
        g.ptrs.set(e.pointerId, { x, y });
        rebase(g);
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      }
      return;
    }
    if (dragRef.current) return;
    const pt = toCanvas(e);
    const id = hitTest(pt.x, pt.y);
    if (!id) {
      if (startXf(e)) return;
      if (store.selection.value?.kind === 'subtitle') store.select(null);
      return;
    }
    e.preventDefault();
    blurEditable();
    const proj = store.project.value;
    const sub = proj.subtitleTrack.items.find((s) => s.id === id);
    if (!sub) return;
    store.select({ kind: 'subtitle', id });
    const st = resolveStyle(proj.subtitleDefaults, sub.style);
    dragRef.current = { id, pointerId: e.pointerId, sx: pt.x, sy: pt.y, ox: st.x, oy: st.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const updateCursor = (e: PointerEvent) => {
    let c = '';
    if (e.pointerType === 'mouse') {
      const { x, y, W, H } = toLocal(e);
      const tg = activeTarget(W, H);
      if (tg) {
        const tool = transformTool.value;
        c = handleCursor(hitHandle(tg.shown, x, y, handleOpts(tg, tool, false)), tool);
      }
    }
    if (cursor.value !== c) cursor.value = c;
  };

  const onPointerMove = (e: PointerEvent) => {
    const g = xfRef.current;
    if (g) {
      if (!g.ptrs.has(e.pointerId)) return;
      const { x, y } = toLocal(e);
      g.ptrs.set(e.pointerId, { x, y });
      applyXf(g);
      return;
    }
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) {
      if (!d) updateCursor(e);
      return;
    }
    const pt = toCanvas(e);
    const c = canvasRef.current!;
    const r = c.getBoundingClientRect();
    const scale = r.width / c.width;
    if (!d.moved && Math.hypot((pt.x - d.sx) * scale, (pt.y - d.sy) * scale) < MOUSE_DRAG_PX) return;
    d.moved = true;
    const thX = 8 / Math.max(1, r.width);
    const thY = 8 / Math.max(1, r.height);
    const nx = snapCenter(Math.min(1, Math.max(0, d.ox + (pt.x - d.sx) / c.width)), thX);
    const ny = snapCenter(Math.min(1, Math.max(0, d.oy + (pt.y - d.sy) / c.height)), thY);
    guides.value = { v: nx.snapped, h: ny.snapped };
    store.preview(updateSubtitle(store.project.value, d.id, { style: { x: nx.value, y: ny.value } }));
  };

  const endXfPointer = (e: PointerEvent, cancel: boolean): boolean => {
    const g = xfRef.current;
    if (!g || !g.ptrs.has(e.pointerId)) return false;
    if (cancel) {
      finishXf(true);
      return true;
    }
    g.ptrs.delete(e.pointerId);
    if (g.ptrs.size === 0) finishXf(false);
    else rebase(g); // 残りの指で続ける
    return true;
  };

  const endDrag = (e: PointerEvent, cancel: boolean) => {
    if (endXfPointer(e, cancel)) return;
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    guides.value = { v: false, h: false };
    if (d.moved) {
      if (cancel) store.cancelPreview();
      else store.commitPreview('字幕の位置');
      return;
    }
    // 動かさずに離した: タッチならダブルタップ判定
    if (e.pointerType === 'touch' && !cancel) {
      const cur = { t: e.timeStamp, x: e.clientX, y: e.clientY };
      if (isDoubleTap(lastTap.current, cur)) {
        lastTap.current = null;
        editText(d.id);
      } else lastTap.current = cur;
    }
  };

  /** 移動・拡大縮小の道具ではホイールでも拡大縮小（カーソル位置を基準に。止まって少ししたら確定） */
  const onWheel = (e: WheelEvent) => {
    if (transformTool.value !== 'transform' || xfRef.current || dragRef.current) return;
    const { x, y, W, H } = toLocal(e);
    const tg = activeTarget(W, H);
    if (!tg) return;
    const s = tg.shown;
    if (x < s.x || x > s.x + s.w || y < s.y || y > s.y + s.h) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const k = Math.exp(-Math.max(-200, Math.min(200, e.deltaY * unit)) * 0.0015);
    const transform = scaleAbout(tg.transform, k, { x, y }, tg.center, W, H);
    store.preview(updateClip(store.project.value, tg.clipId, { transform }));
    if (wheelTimer.current) clearTimeout(wheelTimer.current);
    wheelTimer.current = setTimeout(() => {
      wheelTimer.current = null;
      store.commitPreview('拡大縮小');
    }, 400);
  };

  // Esc で操作中のドラッグ・ピンチを取り消す
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (xfRef.current) {
        e.preventDefault();
        e.stopPropagation();
        finishXf(true);
        return;
      }
      const d = dragRef.current;
      if (d) {
        e.preventDefault();
        e.stopPropagation();
        dragRef.current = null;
        guides.value = { v: false, h: false };
        if (d.moved) store.cancelPreview();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (wheelTimer.current) {
        clearTimeout(wheelTimer.current);
        wheelTimer.current = null;
        store.commitPreview('拡大縮小');
      }
    };
  }, []);

  const onDblClick = (e: MouseEvent) => {
    const pt = toCanvas(e);
    const id = hitTest(pt.x, pt.y);
    if (id) editText(id);
  };

  const b = box.value;
  const scale = b ? fit.value.w / Math.max(1, b.cw) : 1;
  const empty = p.mainTrack.clips.length === 0 && p.assets.length === 0;

  // 選択中クリップの枠（停止中・いま見えているときだけ）
  const tool = transformTool.value;
  const touchUi = coarsePointer.value || isMobileLayout.value;
  const sel = store.selection.value;
  const playing = hasServices() ? svc().player.playing.value : false;
  const xt =
    sel?.kind === 'clip' && !playing && hasServices()
      ? findTarget(p, paintedTime(store.playheadUs.value, store.durationUs.value), sel.id, fit.value.w, fit.value.h)
      : null;
  const handles: Handle[] = xt
    ? [...EDGE_HANDLES, ...(showCorners(xt.shown, touchUi) ? CORNER_HANDLES : [])]
    : [];

  return (
    <div class="preview">
      {/* 操作は編集領域（プレビューの周りの余白も含む）全体で受ける。スマホの 2 本指操作は映像の外からでもできる */}
      <div
        class="preview-stage"
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(e) => endDrag(e, false)}
        onPointerCancel={(e) => endDrag(e, true)}
        onPointerLeave={() => {
          if (cursor.value) cursor.value = '';
        }}
        onDblClick={onDblClick}
        onWheel={onWheel}
      >
        <div class="preview-frame" style={{ width: `${fit.value.w}px`, height: `${fit.value.h}px` }}>
          <canvas
            ref={canvasRef}
            class="preview-canvas"
            aria-label="プレビュー"
            data-testid="preview-canvas"
            style={cursor.value ? { cursor: cursor.value } : undefined}
          />
          {xt && (
            <div class={`xf-overlay xf-${tool}${touchUi ? ' xf-touch' : ''}`} aria-hidden="true" data-testid="transform-overlay">
              {tool === 'crop' && (
                <div class="xf-clip">
                  <div class="xf-full" style={rectStyle(xt.full)} />
                </div>
              )}
              <div class="xf-box" style={rectStyle(xt.shown)}>
                {handles.map((h) => (
                  <span class={`xf-h xf-h-${h}${h.length === 2 ? ' xf-corner' : ' xf-edge'}`} />
                ))}
              </div>
            </div>
          )}
          {guides.value.v && <div class="guide guide-v" />}
          {guides.value.h && <div class="guide guide-h" />}
          {b && (
            <div
              class="sub-box"
              style={{
                left: `${b.x * scale - 4}px`,
                top: `${b.y * scale - 4}px`,
                width: `${b.w * scale + 8}px`,
                height: `${b.h * scale + 8}px`,
              }}
            />
          )}
          {empty && (
            <div class="empty-state">
              <Icon name="upload" size={40} />
              <p class="empty-title">動画をここにドロップ、または追加</p>
              <button type="button" class="btn primary" onClick={() => pickAndAddFiles()} disabled={importing.value.length > 0}>
                <Icon name="plus" size={18} /> 動画を追加
              </button>
              <p class="muted small">ファイルはこの端末の中だけで処理され、どこにも送信されません。</p>
            </div>
          )}
        </div>
      </div>
      {isMobileLayout.value && sel?.kind === 'clip' && (
        <div class="xf-tools-row">
          <TransformTools />
        </div>
      )}
      <Transport />
    </div>
  );
}

function rectStyle(r: Rect) {
  return { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` };
}

const TOOL_OPTIONS: { value: TransformTool; label: string }[] = [
  { value: 'transform', label: '移動・拡大縮小' },
  { value: 'crop', label: 'トリミング' },
];

/** プレビュー上でクリップを操作する道具の切り替え */
export function TransformTools() {
  return (
    <div class="xf-tools" title="プレビュー上で選択中のクリップを操作します（停止中）">
      <Segmented label="プレビューの操作" value={transformTool.value} options={TOOL_OPTIONS} onChange={(v) => (transformTool.value = v)} />
    </div>
  );
}

export function Transport() {
  const playing = hasServices() ? svc().player.playing.value : false;
  const now = useComputed(() => formatTime(store.playheadUs.value));
  const total = formatTime(store.durationUs.value);
  const disabled = store.durationUs.value <= 0;
  const mobile = isMobileLayout.value;
  const showTools = !mobile && store.selection.value?.kind === 'clip';
  const bar = (
    <div class="transport" role="toolbar" aria-label="再生操作">
      <button type="button" class="icon-btn" title="先頭へ（Home）" aria-label="先頭へ" onClick={goHome} disabled={disabled}>
        <Icon name="toStart" />
      </button>
      <button type="button" class="icon-btn" title="1 フレーム戻る（←）" aria-label="1 フレーム戻る" onClick={() => stepFrame(-1)} disabled={disabled}>
        <Icon name="stepBack" />
      </button>
      <button
        type="button"
        class="icon-btn play"
        title={playing ? '停止（Space）' : '再生（Space）'}
        aria-label={playing ? '停止' : '再生'}
        onClick={togglePlay}
        disabled={disabled}
      >
        <Icon name={playing ? 'pause' : 'play'} size={24} />
      </button>
      <button type="button" class="icon-btn" title="1 フレーム進む（→）" aria-label="1 フレーム進む" onClick={() => stepFrame(1)} disabled={disabled}>
        <Icon name="stepFwd" />
      </button>
      <button type="button" class="icon-btn" title="末尾へ（End）" aria-label="末尾へ" onClick={goEnd} disabled={disabled}>
        <Icon name="toEnd" />
      </button>
      <span class="timecode" aria-live="off" data-testid="timecode">
        <span class="tc-now">{now}</span>
        <span class="tc-sep"> / </span>
        <span class="tc-total">{total}</span>
      </span>
    </div>
  );
  if (mobile) return bar;
  // デスクトップ: 再生操作を中央に、右側に操作の道具（クリップ選択中のみ）
  return (
    <div class="transport-bar">
      <span class="transport-side" />
      {bar}
      <span class="transport-side transport-right">{showTools && <TransformTools />}</span>
    </div>
  );
}

