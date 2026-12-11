// Player の制御ロジックを Node で確認する（rAF・AudioContext なし → setTimeout と performance.now の時計）。
// MediaService / Compositor は偽物。
import { describe, expect, it, vi } from 'vitest';
import type {
  AudioSource,
  Compositor,
  Drawable,
  FrameStream,
  MediaService,
  VideoSource,
} from '../../src/engine/interfaces';
import { updateClip } from '../../src/model/timeline';
import type { RenderPlan } from '../../src/model/types';
import { createPlayer } from '../../src/playback/index';
import { createStore } from '../../src/state/store';
import { asset, S, threeClips } from './fixtures';
import { addAsset, appendClipFromAsset } from '../../src/model/timeline';
import { newProject } from '../../src/model/defaults';

const FRAME = 33_333;

class FakeDrawable implements Drawable {
  width = 1280;
  height = 720;
  closed = false;
  constructor(
    readonly assetId: string,
    readonly timestampUs: number,
  ) {}
  draw(): void {}
  close(): void {
    this.closed = true;
  }
}

function fakeMedia(opts: { delayMs?: number; startupMs?: number; failStream?: boolean } = {}) {
  const getFrameCalls: [string, number][] = [];
  const streamsOpened: [string, number][] = [];
  let liveStreams = 0;
  let maxLive = 0;
  const media: MediaService = {
    async probe() {
      throw new Error('unused');
    },
    async attach() {},
    has: () => true,
    openVideo(assetId: string): VideoSource {
      return {
        async getFrame(srcUs) {
          getFrameCalls.push([assetId, srcUs]);
          if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
          return new FakeDrawable(assetId, Math.floor(srcUs / FRAME) * FRAME);
        },
        stream(fromUs): FrameStream {
          streamsOpened.push([assetId, fromUs]);
          liveStreams++;
          maxLive = Math.max(maxLive, liveStreams);
          let cur: FakeDrawable | null = null;
          let disposed = false;
          const createdAt = performance.now();
          // startupMs / failStream を指定したときは SampleFrameStream と同じ先読み状況を出す
          const real = opts.startupMs !== undefined || opts.failStream;
          const ready = () => !opts.failStream && performance.now() - createdAt >= (opts.startupMs ?? 0);
          const extra = real
            ? {
                createdAt,
                get firstSampleAt() {
                  return ready() ? createdAt + (opts.startupMs ?? 0) : null;
                },
                get failed() {
                  return !!opts.failStream;
                },
                get ended() {
                  return !!opts.failStream;
                },
                get buffered() {
                  return ready() ? 2 : 0;
                },
              }
            : {};
          return {
            ...extra,
            frameFor(srcUs) {
              if (disposed) return null;
              if (real && !ready()) return null;
              const ts = Math.floor(srcUs / FRAME) * FRAME;
              if (!cur || cur.timestampUs !== ts) {
                cur?.close();
                cur = new FakeDrawable(assetId, ts);
              }
              return cur;
            },
            dispose() {
              if (!disposed) liveStreams--;
              disposed = true;
              cur?.close();
            },
          };
        },
        async *framesAt() {},
        close() {},
      };
    },
    openAudio(): AudioSource | null {
      return null;
    },
    async thumbnails(_id, t) {
      return t.map(() => null);
    },
    dispose() {},
  };
  return { media, getFrameCalls, streamsOpened, live: () => liveStreams, maxLive: () => maxLive };
}

function fakeCompositor() {
  const renders: { plan: RenderPlan; frames: Map<string, Drawable | null>; size: { w: number; h: number } }[] = [];
  const compositor: Compositor = {
    render(_ctx, plan, frames, size) {
      renders.push({ plan, frames: new Map(frames), size });
    },
    hitTestSubtitle: () => null,
    subtitleBounds: () => null,
  };
  return { compositor, renders };
}

function fakeCanvas(w = 640, h = 360) {
  return { clientWidth: w, clientHeight: h, width: 0, height: 0, getContext: () => ({}) } as unknown as HTMLCanvasElement;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('createPlayer', () => {
  it('停止中: attach で現在位置を描画、キャンバスはプロジェクトの縦横比', async () => {
    const store = createStore(threeClips());
    const m = fakeMedia();
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    const canvas = fakeCanvas(640, 400);
    player.attachCanvas(canvas);
    await wait(60);
    expect(c.renders.length).toBeGreaterThan(0);
    const last = c.renders[c.renders.length - 1];
    expect(last.size).toEqual({ w: 640, h: 360 });
    expect([canvas.width, canvas.height]).toEqual([640, 360]);
    expect(last.frames.get('ca')).toBeInstanceOf(FakeDrawable);
    player.dispose();
  });

  it('seek は後勝ち（連続シークでも最後の位置が描かれる）、store.playheadUs と同期', async () => {
    const store = createStore(threeClips());
    const m = fakeMedia({ delayMs: 15 });
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.attachCanvas(fakeCanvas());
    await wait(60);
    player.seek(1 * S);
    player.seek(2 * S);
    player.seek(12 * S); // 2 本目のクリップ（b）の 2 秒目
    expect(store.playheadUs.value).toBe(12 * S);
    expect(player.currentUs.value).toBe(12 * S);
    await wait(150);
    const last = c.renders[c.renders.length - 1];
    expect(last.plan.layers.map((l) => l.clipId)).toEqual(['cb']);
    expect((last.frames.get('cb') as FakeDrawable).timestampUs).toBe(Math.floor((2 * S) / FRAME) * FRAME);
    // 中間の 2 秒位置は省略されうる（rAF で間引き）。少なくとも最後は取得している
    expect(m.getFrameCalls[m.getFrameCalls.length - 1]).toEqual(['b', 2 * S]);

    // 外部（タイムラインのクリック）から store を変えてもシークになる
    store.setPlayhead(3 * S);
    expect(player.currentUs.value).toBe(3 * S);
    await wait(80);
    expect(c.renders[c.renders.length - 1].plan.layers[0].clipId).toBe('ca');
    player.dispose();
  });

  it('decodable=false の素材は frames に null（getFrame を呼ばない）', async () => {
    let p = newProject();
    p = addAsset(p, asset('h', 5 * S, { decodable: false }));
    p = appendClipFromAsset(p, 'h', 'ch');
    const store = createStore(p);
    const m = fakeMedia();
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.attachCanvas(fakeCanvas());
    await wait(60);
    const last = c.renders[c.renders.length - 1];
    expect(last.frames.get('ch')).toBeNull();
    expect(m.getFrameCalls.length).toBe(0);
    player.dispose();
  });

  it('プロジェクト変更で再描画', async () => {
    const store = createStore(threeClips());
    const m = fakeMedia();
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.attachCanvas(fakeCanvas());
    await wait(60);
    const before = c.renders.length;
    store.commit(updateClip(store.project.value, 'ca', { effects: [{ type: 'grayscale', value: 1 }] }), '効果');
    await wait(60);
    expect(c.renders.length).toBeGreaterThan(before);
    expect(c.renders[c.renders.length - 1].plan.layers[0].effects).toEqual([{ type: 'grayscale', value: 1 }]);
    player.dispose();
  });

  it('再生（AudioContext なし → performance.now の時計）: 時刻が進み、ストリームのフレームを描く。停止で止まる', async () => {
    const store = createStore(threeClips());
    const m = fakeMedia();
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.attachCanvas(fakeCanvas());
    await wait(40);
    player.play();
    expect(player.playing.value).toBe(true);
    await wait(300);
    const t = player.currentUs.value;
    expect(t).toBeGreaterThan(100_000);
    expect(t).toBeLessThan(600_000);
    expect(store.playheadUs.value).toBe(t);
    expect(m.streamsOpened[0]).toEqual(['a', 0]);
    player.pause();
    expect(player.playing.value).toBe(false);
    expect(m.live()).toBe(0);
    const t2 = player.currentUs.value;
    await wait(80);
    expect(player.currentUs.value).toBe(t2);
    player.dispose();
  });

  it('次のクリップは開始 1.5 秒前に準備、同時ストリームは最大 3、終端で停止', async () => {
    let p = newProject();
    p = addAsset(p, asset('x', 1 * S));
    p = appendClipFromAsset(p, 'x', 'c1');
    p = appendClipFromAsset(p, 'x', 'c2');
    p = appendClipFromAsset(p, 'x', 'c3');
    p = appendClipFromAsset(p, 'x', 'c4');
    const store = createStore(p);
    const m = fakeMedia();
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.attachCanvas(fakeCanvas());
    player.seek(2.6 * S); // c3 の途中。c4 は 0.4 秒後
    player.play();
    await wait(200);
    expect(m.maxLive()).toBeLessThanOrEqual(3);
    expect(m.streamsOpened.some(([, from]) => from === 0)).toBe(true); // c4 を inUs=0 から準備
    await wait(1400);
    expect(player.playing.value).toBe(false);
    expect(player.currentUs.value).toBe(4 * S);
    expect(m.live()).toBe(0);
    player.dispose();
  });

  it('途中から再生してデコードの立ち上がりが遅くても、作り直さずに待ち、「素材なし」（null）を描かない', async () => {
    const store = createStore(threeClips());
    const m = fakeMedia({ startupMs: 1200 });
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.attachCanvas(fakeCanvas());
    player.seek(3.3 * S);
    await wait(40);
    const before = c.renders.length;
    player.play();
    await wait(2000);
    expect(player.playing.value).toBe(true);
    // 開いたストリームは 1 本だけ（立ち上がり中に作り直していない）
    expect(m.streamsOpened.filter(([id]) => id === 'a').length).toBe(1);
    const during = c.renders.slice(before);
    expect(during.length).toBeGreaterThan(0);
    for (const r of during) for (const l of r.plan.layers) expect(r.frames.get(l.clipId)).toBeInstanceOf(FakeDrawable);
    player.dispose();
  });

  it('ストリームが壊れていても、作り直しをあきらめた後は静止画で見せる', async () => {
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = createStore(threeClips());
    const m = fakeMedia({ failStream: true });
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.attachCanvas(fakeCanvas());
    await wait(40);
    player.play();
    await wait(6200);
    const last = c.renders[c.renders.length - 1];
    expect(player.playing.value).toBe(true);
    expect(last.frames.get(last.plan.layers[0].clipId)).toBeInstanceOf(FakeDrawable);
    player.dispose();
    spy.mockRestore();
  }, 10_000);

  it('終端から play すると先頭から', async () => {
    const store = createStore(threeClips());
    const m = fakeMedia();
    const c = fakeCompositor();
    const player = createPlayer({ store, media: m.media, compositor: c.compositor });
    player.seek(24 * S);
    expect(player.currentUs.value).toBe(24 * S);
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    player.play();
    await wait(50);
    expect(player.currentUs.value).toBeLessThan(1 * S);
    player.dispose();
    spy.mockRestore();
  });
});
