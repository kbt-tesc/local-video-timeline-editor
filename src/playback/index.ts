// U3: プレビュー再生。
// - 停止中: seek / invalidate で VideoSource.getFrame（後勝ち・rAF で間引き）
// - 再生中: 時計は AudioContext.currentTime。クリップごとに FrameStream（先読み）、次クリップは 1.5 秒前に準備、同時 3 本まで
// - 音声: 250ms ごとに 2 秒先まで、renderClipAudio の出力（変速・ピッチ保持・ゲイン適用済み）を
//   AudioBufferSourceNode(playbackRate=1) で正確な時刻に start。プレビューと書き出しの音が一致する。
import { effect, signal, untracked } from '@preact/signals';
import { renderClipAudio } from '../audio/index';
import type {
  AppStore,
  AudioSource,
  Compositor,
  Drawable,
  FrameStream,
  MediaService,
  Player,
  TimelinePcm,
  VideoSource,
} from '../engine/interfaces';
import { resolveAudioGains, resolveFrame } from '../model/resolve';
import { layout } from '../model/timeline';
import type { GainEnvelope, Project, RenderPlan, Us } from '../model/types';

/** キャンバス内部解像度の長辺の上限 */
export const MAX_CANVAS_DIM = 1280;
const PREPARE_AHEAD_US = 1_500_000;
const MAX_STREAMS = 3;
const AUDIO_TICK_MS = 250;
const AUDIO_HORIZON_US = 2_000_000;
/** タイムライン換算でこれ以上遅れたらストリームを作り直す */
const LAG_RESTART_US = 200_000;
/** 作り直したストリームはこの分だけ先から始めて追いつく（タイムライン換算） */
const RESTART_LEAD_US = 150_000;
/** 作り直しの最短間隔（ms） */
const RESTART_MIN_INTERVAL_MS = 700;
/** フレームが出ないまま作り直すのはこの回数まで */
const MAX_FAILED_RESTARTS = 3;
/** 再生開始前に最初のフレーム・音声を待つ上限（ms）。
 * 途中の位置から再生すると、直前のキーフレームからデコードし直すので時間がかかる（スマホや長い GOP の素材） */
const PRIME_TIMEOUT_MS = 3000;
/** 作り直すときに先回りする量の上限（タイムライン換算 µs） */
const MAX_RESTART_LEAD_US = 2_000_000;
/** 再生中、フレームが届かないまま前の絵を保つ上限（ms）。これを過ぎたら描き直す */
const HOLD_MISSING_MAX_MS = 4000;
/** 作り直しをあきらめた素材は、この間隔で静止画を取り直して見せる（ms） */
const STILL_REFRESH_MS = 400;
/** 再生開始時の余裕（秒） */
const START_LEAD_S = 0.05;
/** 再生中に音声を組み直すとき、この分だけ先から新しい音にする（µs） */
const REBUILD_LEAD_US = 150_000;
const AUDIO_RATE = 48000;

interface StreamSlot {
  clipId: string;
  assetId: string;
  stream: FrameStream;
  createdAt: number;
  /** 起動時間を記録済み */
  measured: boolean;
}

/** media の SampleFrameStream が出す先読み状況（偽物のストリームでは undefined） */
type StreamInfo = FrameStream & {
  buffered?: number;
  ended?: boolean;
  failed?: boolean;
  firstSampleAt?: number | null;
  createdAt?: number;
};

interface Still {
  d: Drawable | null;
  busy: boolean;
  at: number;
}

interface AudioLane {
  env: GainEnvelope;
  /** 次のチャンクを置く AudioContext 時刻（直前のチャンクの終端。隙間・重なりを作らない） */
  nextWhen: number | null;
  it: AsyncIterator<TimelinePcm>;
  pending: TimelinePcm[];
  busy: boolean;
  done: boolean;
  /** 取り出し済みの終端（タイムライン µs） */
  pulledUntil: Us;
}

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const raf = (cb: () => void): number =>
  typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(cb)
    : (setTimeout(cb, 16) as unknown as number);
const cancelRaf = (id: number): void => {
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
  else clearTimeout(id);
};
const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

function warn(msg: string, ...rest: unknown[]): void {
  console.warn(`[playback] ${msg}`, ...rest);
}

function totalOf(p: Project): Us {
  return layout(p.mainTrack).totalUs;
}

export function createPlayer(deps: { store: AppStore; media: MediaService; compositor: Compositor }): Player {
  const { store, media, compositor } = deps;

  const currentUs = signal<Us>(Math.max(0, Math.round(store.playheadUs.value)));
  const playing = signal(false);

  // ---- キャンバス
  let canvas: HTMLCanvasElement | null = null;
  let ctx: CanvasRenderingContext2D | null = null;
  let ro: ResizeObserver | null = null;
  let cssW = 0;
  let cssH = 0;
  let disposed = false;

  // ---- ソース
  const videoSources = new Map<string, VideoSource>();
  const audioSources = new Map<string, AudioSource>();

  // ---- 停止中の描画
  let pausedRaf = 0;
  let fetching = false;
  let dirty = false;
  const frameCache = new Map<string, Drawable>();

  // ---- 再生
  let gen = 0;
  let audioGen = 0;
  let actx: AudioContext | null = null;
  let master: GainNode | null = null;
  let useAudioClock = false;
  let anchored = false;
  let startUs: Us = 0;
  let ctxStart = 0;
  let perfStart = 0;
  let anchorPerf = 0;
  let loopRaf = 0;
  let audioTimer: ReturnType<typeof setInterval> | null = null;
  let rebuildTimer: ReturnType<typeof setTimeout> | null = null;
  let staleSince = 0;
  const streams = new Map<string, StreamSlot>();
  const lastRestart = new Map<string, number>();
  /** フレームが一度も出ないまま作り直した回数（壊れた素材で作り直し続けないため） */
  const failedRestarts = new Map<string, number>();
  /** 素材ごとの「ストリームを開いてから最初のフレームまで」の時間（ms）。作り直すときの先回り量に使う */
  const startupMs = new Map<string, number>();
  /** 作り直しをあきらめたクリップに見せる静止画 */
  const stills = new Map<string, Still>();
  let envs: GainEnvelope[] = [];
  let audioFromUs: Us = 0;
  const lanes = new Map<string, AudioLane>();
  const nodes = new Set<AudioBufferSourceNode>();

  /* ───────────── 共通 ───────────── */

  const project = () => store.project.value;

  function setTime(t: Us): void {
    const v = Math.max(0, Math.round(Number.isFinite(t) ? t : 0));
    currentUs.value = v;
    if (store.playheadUs.value !== v) store.setPlayhead(v);
  }

  function canDecode(p: Project, assetId: string): boolean {
    const a = p.assets.find((x) => x.id === assetId);
    return !!a && a.decodable !== false && media.has(assetId);
  }

  function videoSource(assetId: string): VideoSource | null {
    if (!media.has(assetId)) {
      const old = videoSources.get(assetId);
      if (old) {
        old.close();
        videoSources.delete(assetId);
      }
      return null;
    }
    let s = videoSources.get(assetId);
    if (!s) {
      s = media.openVideo(assetId) ?? undefined;
      if (s) videoSources.set(assetId, s);
    }
    return s ?? null;
  }

  function audioSource(assetId: string): AudioSource | null {
    if (!media.has(assetId)) {
      audioSources.delete(assetId);
      return null;
    }
    let s = audioSources.get(assetId);
    if (!s) {
      s = media.openAudio(assetId) ?? undefined;
      if (s) audioSources.set(assetId, s);
    }
    return s ?? null;
  }

  function canvasSize(p: Project): { w: number; h: number } {
    const aspect = p.width > 0 && p.height > 0 ? p.width / p.height : 16 / 9;
    const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
    let w = cssW > 0 ? cssW * dpr : Math.min(p.width || 960, 960);
    if (cssH > 0) w = Math.min(w, cssH * dpr * aspect);
    w = Math.min(w, MAX_CANVAS_DIM);
    let h = w / aspect;
    if (h > MAX_CANVAS_DIM) {
      h = MAX_CANVAS_DIM;
      w = h * aspect;
    }
    return { w: Math.max(2, Math.round(w)), h: Math.max(2, Math.round(h)) };
  }

  function draw(plan: RenderPlan, frames: Map<string, Drawable | null>): void {
    if (!canvas || !ctx) return;
    const size = canvasSize(project());
    if (canvas.width !== size.w || canvas.height !== size.h) {
      canvas.width = size.w;
      canvas.height = size.h;
    }
    try {
      compositor.render(ctx, plan, frames, size, 'preview');
    } catch (e) {
      warn('描画に失敗しました', e);
    }
  }

  /* ───────────── 停止中 ───────────── */

  function requestRender(): void {
    if (disposed || !ctx || playing.value) return;
    if (pausedRaf) return;
    pausedRaf = raf(() => {
      pausedRaf = 0;
      void renderPaused();
    });
  }

  function clearFrameCache(keep?: Set<string>): void {
    for (const [k, d] of frameCache) {
      if (!keep || !keep.has(k)) {
        d.close();
        frameCache.delete(k);
      }
    }
  }

  async function renderPaused(): Promise<void> {
    if (fetching) {
      dirty = true;
      return;
    }
    fetching = true;
    try {
      do {
        dirty = false;
        if (playing.value || disposed) break;
        const myGen = gen;
        const p = project();
        const total = totalOf(p);
        let t = currentUs.value;
        if (total > 0 && t >= total) t = total - 1; // 終端では最後のフレームを見せる
        const plan = resolveFrame(p, t);
        const frames = new Map<string, Drawable | null>();
        const used = new Set<string>();
        await Promise.all(
          plan.layers.map(async (l) => {
            const key = `${l.assetId}|${l.srcUs}`;
            used.add(key);
            let d = frameCache.get(key) ?? null;
            if (!d && canDecode(p, l.assetId)) {
              const src = videoSource(l.assetId);
              const got = src ? await src.getFrame(l.srcUs) : null;
              if (got) {
                const existing = frameCache.get(key);
                if (existing) {
                  got.close();
                  d = existing;
                } else {
                  frameCache.set(key, got);
                  d = got;
                }
              }
            }
            frames.set(l.clipId, d);
          }),
        );
        if (playing.value || disposed || myGen !== gen) break;
        draw(plan, frames);
        clearFrameCache(used);
      } while (dirty);
    } catch (e) {
      warn('停止中の描画に失敗しました', e);
    } finally {
      fetching = false;
    }
  }

  /* ───────────── 再生: 時計 ───────────── */

  function clockUs(): Us {
    if (!anchored) return startUs;
    const t =
      useAudioClock && actx
        ? startUs + (actx.currentTime - ctxStart) * 1e6
        : startUs + (now() - perfStart) * 1000;
    return Math.max(startUs, t);
  }

  function ensureAudioContext(): void {
    if (!actx) {
      const AC: typeof AudioContext | undefined =
        typeof AudioContext !== 'undefined'
          ? AudioContext
          : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) {
        try {
          actx = new AC({ sampleRate: AUDIO_RATE, latencyHint: 'interactive' });
        } catch {
          try {
            actx = new AC();
          } catch (e) {
            warn('AudioContext を作れません（音なしで再生します）', e);
            actx = null;
          }
        }
        if (actx) {
          master = actx.createGain();
          master.connect(actx.destination);
        }
      }
    }
    if (actx && actx.state === 'suspended') actx.resume().catch((e) => warn('AudioContext を再開できません', e));
  }

  /* ───────────── 再生: 映像ストリーム ───────────── */

  function disposeStreams(): void {
    for (const s of streams.values()) s.stream.dispose();
    streams.clear();
  }

  function openStream(clipId: string, assetId: string, srcUs: Us): void {
    const src = videoSource(assetId);
    if (!src) return;
    try {
      streams.set(clipId, {
        clipId,
        assetId,
        stream: src.stream(Math.max(0, Math.round(srcUs))),
        createdAt: now(),
        measured: false,
      });
    } catch (e) {
      warn('ストリームを開けません', assetId, e);
    }
  }

  /** 今のレイヤー + 1.5 秒以内に始まるクリップのストリームを用意（最大 3 本）。不要なものは閉じる */
  function ensureStreams(p: Project, t: Us, plan: RenderPlan): void {
    const needed = new Map<string, { assetId: string; srcUs: Us }>();
    for (const l of plan.layers) {
      if (needed.size >= MAX_STREAMS) break;
      if (canDecode(p, l.assetId)) needed.set(l.clipId, { assetId: l.assetId, srcUs: l.srcUs });
    }
    const clips = p.mainTrack.clips;
    const { starts } = layout(p.mainTrack);
    for (let i = 0; i < clips.length && needed.size < MAX_STREAMS; i++) {
      const c = clips[i];
      if (starts[i] > t && starts[i] <= t + PREPARE_AHEAD_US && !needed.has(c.id) && canDecode(p, c.assetId)) {
        needed.set(c.id, { assetId: c.assetId, srcUs: c.inUs });
      }
    }
    for (const [id, slot] of streams) {
      const n = needed.get(id);
      if (!n || n.assetId !== slot.assetId) {
        slot.stream.dispose();
        streams.delete(id);
      }
    }
    for (const [id, n] of needed) if (!streams.has(id)) openStream(id, n.assetId, n.srcUs);
  }

  /* ───────────── 再生: 音声 ───────────── */

  function closeLane(lane: AudioLane): void {
    lane.done = true;
    lane.pending = [];
    lane.it.return?.().catch(() => undefined);
  }

  /** hard: すぐ止める。数値: その AudioContext 時刻で止める */
  function stopAudio(at: 'now' | number): void {
    audioGen++;
    for (const lane of lanes.values()) closeLane(lane);
    lanes.clear();
    for (const n of nodes) {
      try {
        if (at === 'now' || !actx) n.stop();
        else n.stop(Math.max(actx.currentTime, at));
      } catch {
        /* 未開始・停止済み */
      }
      if (at === 'now') {
        try {
          n.disconnect();
        } catch {
          /* ignore */
        }
      }
    }
    if (at === 'now') nodes.clear();
  }

  function scheduleChunk(chunk: TimelinePcm, lane: AudioLane): void {
    if (!actx || !master || !anchored || !useAudioClock) return;
    const [l, r] = chunk.channels;
    const n = Math.min(l.length, r.length);
    if (n === 0) return;
    const nominal = ctxStart + (chunk.tUs - startUs) / 1e6;
    // 連続するチャンクはサンプル単位で隙間なく並べる（µs への丸め誤差を積まない）
    const when = lane.nextWhen !== null && Math.abs(lane.nextWhen - nominal) < 0.002 ? lane.nextWhen : nominal;
    const dur = n / AUDIO_RATE;
    lane.nextWhen = when + dur;
    const ct = actx.currentTime;
    if (when + dur <= ct) return; // 間に合わなかった
    try {
      const buf = actx.createBuffer(2, n, AUDIO_RATE);
      buf.getChannelData(0).set(l.subarray(0, n));
      buf.getChannelData(1).set(r.subarray(0, n));
      const node = actx.createBufferSource();
      node.buffer = buf;
      node.playbackRate.value = 1;
      node.connect(master);
      if (when < ct) node.start(ct, ct - when);
      else node.start(when);
      nodes.add(node);
      node.onended = () => {
        nodes.delete(node);
        try {
          node.disconnect();
        } catch {
          /* ignore */
        }
      };
    } catch (e) {
      warn('音声の予約に失敗しました', e);
    }
  }

  function flushPending(lane: AudioLane): void {
    if (!anchored) return;
    while (lane.pending.length) scheduleChunk(lane.pending.shift()!, lane);
  }

  async function pumpLane(lane: AudioLane, horizon: Us): Promise<void> {
    if (lane.busy || lane.done) return;
    lane.busy = true;
    const g = audioGen;
    try {
      while (!lane.done && lane.pulledUntil < horizon) {
        const r = await lane.it.next();
        if (g !== audioGen || lane.done) return;
        if (r.done) {
          lane.done = true;
          break;
        }
        const len = r.value.channels[0].length;
        lane.pending.push(r.value);
        lane.pulledUntil = r.value.tUs + Math.round((len * 1e6) / AUDIO_RATE);
        flushPending(lane);
      }
    } catch (e) {
      warn('音声の生成に失敗しました', lane.env.assetId, e);
      lane.done = true;
    } finally {
      lane.busy = false;
    }
  }

  function audioTick(): void {
    if (!playing.value || disposed) return;
    const t = clockUs();
    const horizon = Math.max(t, startUs) + AUDIO_HORIZON_US;
    for (const env of envs) {
      const end = env.startUs + env.durUs;
      const existing = lanes.get(env.clipId);
      if (end <= t) {
        if (existing && existing.done && existing.pending.length === 0) lanes.delete(env.clipId);
        continue;
      }
      if (!existing) {
        if (env.startUs >= horizon) continue;
        const from = Math.max(env.startUs, audioFromUs);
        if (from >= end) continue;
        const src = audioSource(env.assetId);
        if (!src) continue;
        let it: AsyncIterator<TimelinePcm>;
        try {
          it = renderClipAudio(env, src, from, end)[Symbol.asyncIterator]();
        } catch (e) {
          warn('音声を開けません', env.assetId, e);
          continue;
        }
        lanes.set(env.clipId, { env, nextWhen: null, it, pending: [], busy: false, done: false, pulledUntil: from });
      }
      const lane = lanes.get(env.clipId)!;
      flushPending(lane);
      void pumpLane(lane, horizon);
    }
  }

  /** 再生中のプロジェクト変更: 少し先から音声を組み直す（すぐ連続で呼ばれてもまとめる） */
  function scheduleAudioRebuild(): void {
    if (rebuildTimer) return;
    rebuildTimer = setTimeout(() => {
      rebuildTimer = null;
      if (!playing.value || !anchored) return;
      const from = clockUs() + REBUILD_LEAD_US;
      const cut = actx ? ctxStart + (from - startUs) / 1e6 : 0;
      stopAudio(cut);
      envs = resolveAudioGains(project());
      audioFromUs = from;
      audioTick();
    }, 30);
  }

  /* ───────────── 再生: ループ ───────────── */

  function stopPlaybackInternals(): void {
    gen++;
    anchored = false;
    if (loopRaf) cancelRaf(loopRaf);
    loopRaf = 0;
    if (audioTimer) clearInterval(audioTimer);
    audioTimer = null;
    if (rebuildTimer) clearTimeout(rebuildTimer);
    rebuildTimer = null;
    stopAudio('now');
    disposeStreams();
    for (const st of stills.values()) st.d?.close();
    stills.clear();
  }

  /** 作り直しをあきらめたクリップ用の静止画（一度に 1 枚だけ取りに行く） */
  function stillFor(clipId: string, assetId: string, srcUs: Us): Drawable | null {
    let st = stills.get(clipId);
    if (!st) {
      st = { d: null, busy: false, at: 0 };
      stills.set(clipId, st);
    }
    const cur = st;
    if (!cur.busy && now() - cur.at > STILL_REFRESH_MS) {
      const src = videoSource(assetId);
      if (src) {
        cur.busy = true;
        const g = gen;
        src
          .getFrame(srcUs)
          .then((d) => {
            if (g !== gen || stills.get(clipId) !== cur) {
              d?.close();
              return;
            }
            if (d) {
              cur.d?.close();
              cur.d = d;
            }
          })
          .catch(() => undefined)
          .finally(() => {
            cur.busy = false;
            cur.at = now();
          });
      }
    }
    return cur.d;
  }

  function framesFor(
    p: Project,
    plan: RenderPlan,
    allowRestart: boolean,
  ): { frames: Map<string, Drawable | null>; missing: boolean; waiting: boolean } {
    const frames = new Map<string, Drawable | null>();
    let missing = false;
    /** まだデコード中で、待てば届くはずのレイヤーがある */
    let waiting = false;
    const tNow = now();
    for (const l of plan.layers) {
      const slot = streams.get(l.clipId);
      if (!slot) {
        frames.set(l.clipId, null);
        if (canDecode(p, l.assetId)) {
          missing = true;
          waiting = true;
        }
        continue;
      }
      const info = slot.stream as StreamInfo;
      let f = info.frameFor(l.srcUs);
      // 起動時間（開いてから最初のフレームまで）を素材ごとに覚える
      if (!slot.measured && typeof info.firstSampleAt === 'number') {
        slot.measured = true;
        const ms = info.firstSampleAt - (info.createdAt ?? slot.createdAt);
        const prev = startupMs.get(l.assetId);
        startupMs.set(l.assetId, prev === undefined ? ms : Math.max(ms, prev * 0.7));
      }
      const known = info.firstSampleAt !== undefined; // 先読み状況を出す実装か
      const streamDead = info.failed === true || (info.ended === true && !f);
      const fails = failedRestarts.get(l.clipId) ?? 0;
      if (f) failedRestarts.delete(l.clipId);
      else if (fails >= MAX_FAILED_RESTARTS && (streamDead || !known)) {
        // 作り直してもフレームが出ない: 静止画を取り直して見せる（「素材なし」にしない）
        f = stillFor(l.clipId, l.assetId, l.srcUs);
      }
      frames.set(l.clipId, f);
      if (!f) {
        missing = true;
        // まだ作り直せる・静止画を取りに行っている間も「待てば出る」とみなす
        if (!streamDead || fails < MAX_FAILED_RESTARTS || stills.get(l.clipId)?.busy) waiting = true;
      }
      if (!allowRestart) continue;

      const clip = p.mainTrack.clips.find((c) => c.id === l.clipId);
      const speed = clip?.speed ?? 1;
      const startup = startupMs.get(l.assetId) ?? 0;
      const minInterval = Math.max(RESTART_MIN_INTERVAL_MS, startup * 2);
      const age = tNow - slot.createdAt;
      const last = lastRestart.get(l.clipId) ?? 0;
      if (age <= minInterval || tNow - last <= minInterval) continue;
      // 先回り量: 素材の起動時間ぶん先から始めないと、作り直すたびに追いつけない
      const leadUs = Math.min(
        MAX_RESTART_LEAD_US,
        Math.max(RESTART_LEAD_US, Math.round((startup * 1.5 + 100) * 1000)),
      ) * speed;

      let restart = false;
      let countFail = false;
      if (!f) {
        if (fails >= MAX_FAILED_RESTARTS) continue;
        // 最初のフレームがまだ（キーフレームからデコード中）なら待つ。作り直すと最初からやり直しになる。
        // デコードが止まった・何も出さずに終わった場合だけ作り直す
        if (streamDead || !known) {
          restart = true;
          countFail = true;
        }
      } else {
        const lag = l.srcUs - f.timestampUs;
        // 次のフレームがもうデコード済みなら遅れではない（静止区間の長いフレームなど）。終端まで読んだ場合も同じ
        const decodingBehind = !(info.buffered !== undefined && info.buffered > 0) && !info.ended;
        // 先回り量より小さい遅れなら、作り直さずに追いつくのを待つ方が早い
        if (decodingBehind && lag > Math.max(LAG_RESTART_US * speed, leadUs)) restart = true;
      }
      if (!restart) continue;
      if (countFail) failedRestarts.set(l.clipId, fails + 1);
      slot.stream.dispose();
      streams.delete(l.clipId);
      lastRestart.set(l.clipId, tNow);
      let from = l.srcUs + Math.round(leadUs);
      if (clip) from = Math.min(from, Math.max(clip.inUs, clip.outUs - 1));
      openStream(l.clipId, l.assetId, from);
      // 作り直し直後は古いフレームがないので、前の絵を保つ
      frames.set(l.clipId, null);
      missing = true;
      waiting = true;
    }
    return { frames, missing, waiting };
  }

  function tick(): void {
    loopRaf = 0;
    if (!playing.value || disposed) return;
    const p = project();
    const total = totalOf(p);
    // AudioContext が動かない環境では performance.now() の時計に切り替える
    if (useAudioClock && actx && actx.state !== 'running' && now() - anchorPerf > 1000) {
      warn('AudioContext が動いていないため、音なしで再生します');
      const t0 = currentUs.value;
      useAudioClock = false;
      startUs = t0;
      perfStart = now();
      stopAudio('now');
    }
    const t = clockUs();
    if (t >= total) {
      stopPlaybackInternals();
      playing.value = false;
      setTime(total);
      requestRender();
      return;
    }
    setTime(t);
    const plan = resolveFrame(p, t);
    ensureStreams(p, t, plan);
    const { frames, missing, waiting } = framesFor(p, plan, true);
    if (!missing) {
      staleSince = 0;
      draw(plan, frames);
    } else {
      // デコード待ちの間は前の絵を保つ（「素材なし」を出さない）。
      // 待っても届かない（壊れた素材など）ときだけ描き直す
      if (!staleSince) staleSince = now();
      if (!waiting || now() - staleSince > HOLD_MISSING_MAX_MS) draw(plan, frames);
    }
    loopRaf = raf(tick);
  }

  async function startPlayback(t: Us): Promise<void> {
    stopPlaybackInternals();
    failedRestarts.clear();
    lastRestart.clear();
    // 停止中に持っていたフレームを手放す（スマホのデコーダーは出力フレームを返さないと止まる）
    clearFrameCache();
    const myGen = gen;
    const p = project();
    startUs = t;
    setTime(t);
    useAudioClock = !!actx;
    envs = resolveAudioGains(p);
    audioFromUs = t;
    staleSince = 0;

    // 最初のフレームと音声を待つ（上限あり）
    const plan = resolveFrame(p, t);
    ensureStreams(p, t, plan);
    audioTick();
    const deadline = now() + PRIME_TIMEOUT_MS;
    while (now() < deadline) {
      if (myGen !== gen || !playing.value) return;
      const fr = framesFor(project(), plan, false);
      const videoReady = !fr.missing || !fr.waiting;
      let audioReady = true;
      for (const lane of lanes.values()) {
        if (lane.env.startUs <= t && lane.pending.length === 0 && !lane.done) audioReady = false;
      }
      if (videoReady && (audioReady || !useAudioClock)) break;
      await sleep(15);
    }
    if (myGen !== gen || !playing.value) return;

    anchored = true;
    anchorPerf = now();
    perfStart = anchorPerf + START_LEAD_S * 1000;
    // サンプル格子に合わせる（チャンク境界を整数サンプルにする）
    ctxStart = actx ? Math.round((actx.currentTime + START_LEAD_S) * actx.sampleRate) / actx.sampleRate : 0;
    for (const lane of lanes.values()) flushPending(lane);
    audioTick();
    audioTimer = setInterval(audioTick, AUDIO_TICK_MS);
    loopRaf = raf(tick);
  }

  /* ───────────── 公開 API ───────────── */

  function play(): void {
    if (playing.value || disposed) return;
    const p = project();
    const total = totalOf(p);
    if (total <= 0) return;
    let t = currentUs.value;
    if (t >= total - 1000) t = 0;
    ensureAudioContext(); // ユーザー操作の中で生成 / resume
    if (pausedRaf) cancelRaf(pausedRaf);
    pausedRaf = 0;
    playing.value = true;
    void startPlayback(t).catch((e) => {
      warn('再生を開始できません', e);
      pause();
    });
  }

  function pause(): void {
    if (!playing.value) return;
    stopPlaybackInternals();
    playing.value = false;
    requestRender();
  }

  function seek(tUs: Us): void {
    if (disposed) return;
    const total = totalOf(project());
    const t = Math.min(Math.max(0, Math.round(Number.isFinite(tUs) ? tUs : 0)), Math.max(0, total));
    setTime(t);
    if (playing.value) {
      if (t >= total) pause();
      else
        void startPlayback(t).catch((e) => {
          warn('シークに失敗しました', e);
          pause();
        });
    } else requestRender();
  }

  function invalidate(): void {
    if (disposed) return;
    for (const k of [...frameCache.keys()]) {
      const assetId = k.slice(0, k.lastIndexOf('|'));
      if (!media.has(assetId)) {
        frameCache.get(k)?.close();
        frameCache.delete(k);
      }
    }
    if (playing.value) scheduleAudioRebuild();
    else requestRender();
  }

  // 外部からの再生ヘッド変更（タイムラインのクリックなど）をシークとして扱う
  const stopPlayheadWatch = effect(() => {
    const t = store.playheadUs.value;
    untracked(() => {
      if (t !== currentUs.value) seek(t);
    });
  });
  // プロジェクト変更で再描画 / 音声組み直し
  let firstProjectRun = true;
  const stopProjectWatch = effect(() => {
    void store.project.value;
    if (firstProjectRun) {
      firstProjectRun = false;
      return;
    }
    untracked(() => invalidate());
  });

  const player: Player = {
    currentUs,
    playing,
    attachCanvas(c: HTMLCanvasElement) {
      if (canvas === c) {
        requestRender();
        return;
      }
      ro?.disconnect();
      ro = null;
      canvas = c;
      ctx = c.getContext('2d');
      cssW = c.clientWidth;
      cssH = c.clientHeight;
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver((entries) => {
          const e = entries[entries.length - 1];
          if (!e) return;
          cssW = e.contentRect.width;
          cssH = e.contentRect.height;
          requestRender();
        });
        ro.observe(c);
      }
      requestRender();
    },
    play,
    pause,
    toggle() {
      if (playing.value) pause();
      else play();
    },
    seek,
    invalidate,
    dispose() {
      if (disposed) return;
      stopPlaybackInternals();
      playing.value = false;
      disposed = true;
      stopPlayheadWatch();
      stopProjectWatch();
      if (pausedRaf) cancelRaf(pausedRaf);
      pausedRaf = 0;
      ro?.disconnect();
      ro = null;
      clearFrameCache();
      for (const s of videoSources.values()) s.close();
      videoSources.clear();
      audioSources.clear();
      if (actx) actx.close().catch(() => undefined);
      actx = null;
      master = null;
      canvas = null;
      ctx = null;
    },
  };
  return player;
}
