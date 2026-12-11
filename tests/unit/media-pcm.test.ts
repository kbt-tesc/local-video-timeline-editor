import { describe, expect, it } from 'vitest';
import { assemblePcm, PcmAssembler, type DecodedAudio } from '../../src/media/pcm';
import type { PcmChunk } from '../../src/engine/interfaces';

const SR = 48000;

/** 値 = 時刻（秒）のバッファ列。AAC のように 1024 サンプル単位、先頭は startSec */
function rampBuffers(opts: { rate: number; startSec: number; count: number; size?: number; stereo?: boolean }): DecodedAudio[] {
  const size = opts.size ?? 1024;
  const out: DecodedAudio[] = [];
  for (let b = 0; b < opts.count; b++) {
    const ts = opts.startSec + (b * size) / opts.rate;
    const l = new Float32Array(size);
    for (let i = 0; i < size; i++) l[i] = ts + i / opts.rate;
    const channels = opts.stereo ? [l, l.map((v) => -v)] : [l];
    out.push({ channels, sampleRate: opts.rate, timestamp: ts });
  }
  return out;
}

function flat(chunks: PcmChunk[]): { l: Float32Array; r: Float32Array } {
  const n = chunks.reduce((s, c) => s + c.channels[0].length, 0);
  const l = new Float32Array(n);
  const r = new Float32Array(n);
  let o = 0;
  for (const c of chunks) {
    expect(c.sampleRate).toBe(SR);
    expect(c.channels[1].length).toBe(c.channels[0].length);
    l.set(c.channels[0], o);
    r.set(c.channels[1], o);
    o += c.channels[0].length;
  }
  return { l, r };
}

describe('PcmAssembler', () => {
  it('48kHz モノラル: L/R に複製し、AAC の負の先頭タイムスタンプを切り詰める', () => {
    const bufs = rampBuffers({ rate: SR, startSec: -1024 / SR, count: 60 });
    const chunks = assemblePcm(bufs, 0, 1_000_000);
    const { l, r } = flat(chunks);
    expect(l.length).toBe(SR);
    expect(chunks[0].srcUs).toBe(0);
    expect(l[0]).toBeCloseTo(0, 6);
    expect(l[100]).toBeCloseTo(100 / SR, 6);
    expect(l[SR - 1]).toBeCloseTo((SR - 1) / SR, 5);
    expect(Array.from(r.subarray(0, 50))).toEqual(Array.from(l.subarray(0, 50)));
    // L と R は別の配列（片方を書き換えても他方は変わらない）
    expect(chunks[0].channels[0]).not.toBe(chunks[0].channels[1]);
  });

  it('fromUs より前から始まるバッファは途中から使う', () => {
    const bufs = rampBuffers({ rate: SR, startSec: 0, count: 100 });
    const from = 500_000;
    const { l } = flat(assemblePcm(bufs, from, from + 200_000));
    expect(l.length).toBe(0.2 * SR);
    expect(l[0]).toBeCloseTo(0.5, 5);
    expect(l[480]).toBeCloseTo(0.51, 5);
  });

  it('ステレオはそのまま使う', () => {
    const bufs = rampBuffers({ rate: SR, startSec: 0, count: 10, stereo: true });
    const { l, r } = flat(assemblePcm(bufs, 0, 100_000));
    expect(r[1000]).toBeCloseTo(-l[1000], 6);
  });

  it('44.1kHz → 48kHz に線形補間で再サンプリング', () => {
    const bufs = rampBuffers({ rate: 44100, startSec: -1024 / 44100, count: 100 });
    const chunks = assemblePcm(bufs, 200_000, 1_200_000);
    const { l } = flat(chunks);
    expect(l.length).toBe(SR);
    // 値 = 時刻（秒）なので、48kHz の各サンプル時刻と一致するはず（線形は 1 次関数に厳密）
    for (const k of [0, 1, 1000, 30000, SR - 10]) expect(l[k]).toBeCloseTo(0.2 + k / SR, 4);
    // チャンクの srcUs は連続
    let expected = 200_000;
    for (const c of chunks) {
      expect(Math.abs(c.srcUs - expected)).toBeLessThanOrEqual(1);
      expected += (c.channels[0].length * 1e6) / SR;
    }
  });

  it('素材の音声が fromUs より後に始まる・途中に隙間・終端が短い → 無音で埋める', () => {
    const a = rampBuffers({ rate: SR, startSec: 0.1, count: 5 }); // 0.1〜0.2067s
    const b = rampBuffers({ rate: SR, startSec: 0.3, count: 2 }); // 0.3〜0.3427s
    const { l } = flat(assemblePcm([...a, ...b], 0, 500_000));
    expect(l.length).toBe(0.5 * SR);
    expect(l[Math.round(0.05 * SR)]).toBe(0);
    expect(l[Math.round(0.15 * SR)]).toBeCloseTo(0.15, 4);
    expect(l[Math.round(0.25 * SR)]).toBe(0);
    expect(l[Math.round(0.32 * SR)]).toBeCloseTo(0.32, 4);
    expect(l[Math.round(0.45 * SR)]).toBe(0);
  });

  it('入力がなくても長さちょうどの無音を小分けで返す', () => {
    const asm = new PcmAssembler(0, 3_000_000);
    const chunks = [...asm.finish()];
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.channels[0].length <= SR)).toBe(true);
    expect(flat(chunks).l.length).toBe(3 * SR);
  });

  it('必要量に達したら inputSatisfied', () => {
    const asm = new PcmAssembler(0, 100_000);
    const bufs = rampBuffers({ rate: SR, startSec: 0, count: 20 });
    let used = 0;
    for (const b of bufs) {
      asm.push(b);
      used++;
      if (asm.inputSatisfied) break;
    }
    expect(used).toBeLessThan(10);
  });
});
