// MediaService を Node で動かす（WebCodecs がないので decodable=false の経路を確認する）。
// 素材は tests/fixtures/gen.sh で生成（なければスキップ）。
import { describe, expect, it } from 'vitest';
import { createMediaService } from '../../src/media/index';

const FIXTURES = new URL('../fixtures/out/', import.meta.url);

// @types/node を入れていないので動的 import（型は any）
const fsMod = 'node:' + 'fs';
const fs = await import(/* @vite-ignore */ fsMod);
const have = (name: string): boolean => fs.existsSync(new URL(name, FIXTURES));
const load = (name: string): File =>
  new File([fs.readFileSync(new URL(name, FIXTURES))], name, { type: 'video/mp4', lastModified: 1234 });

const ready = have('h264_a.mp4') && have('rotated.mp4') && have('noaudio.mp4');

describe.skipIf(!ready)('MediaService（Node: WebCodecs なし）', () => {
  it('probe: async getter でメタデータを読み、デコード不可でも asset を返す', async () => {
    const media = createMediaService();
    const { asset, posterUrl } = await media.probe(load('h264_a.mp4'), 'a1');
    expect(asset).toMatchObject({
      id: 'a1',
      name: 'h264_a.mp4',
      lastModified: 1234,
      durationUs: 3_000_000,
      width: 320,
      height: 180,
      rotation: 0,
      fps: 30,
      hasAudio: true,
      decodable: false, // Node には VideoDecoder がない
    });
    expect(asset.videoCodec).toMatch(/^avc1\./);
    expect(asset.audioCodec).toMatch(/^mp4a/);
    expect(posterUrl).toBeNull();
    expect(media.has('a1')).toBe(true);
    media.dispose('a1');
    expect(media.has('a1')).toBe(false);
  });

  it('probe: 回転（mediabunny は時計回り 270）と coded サイズ', async () => {
    const media = createMediaService();
    const { asset } = await media.probe(load('rotated.mp4'));
    expect(asset.rotation).toBe(270);
    expect([asset.width, asset.height]).toEqual([320, 180]);
  });

  it('probe: 音声なし', async () => {
    const media = createMediaService();
    const { asset } = await media.probe(load('noaudio.mp4'));
    expect(asset.hasAudio).toBe(false);
    expect(asset.audioCodec).toBeUndefined();
  });

  it('probe: 動画でないファイルは例外（登録もしない）', async () => {
    const media = createMediaService();
    const bad = new File([new Uint8Array(1000).fill(7)], 'x.mp4');
    await expect(media.probe(bad, 'bad')).rejects.toThrow();
    expect(media.has('bad')).toBe(false);
  });

  it('デコードできない素材: getFrame は null、framesAt は 1 対 1 で null、stream は null', async () => {
    const media = createMediaService();
    await media.probe(load('h264_a.mp4'), 'a');
    const v = media.openVideo('a')!;
    expect(v).not.toBeNull();
    expect(await v.getFrame(1_000_000)).toBeNull();
    const out: unknown[] = [];
    for await (const d of v.framesAt([0, 33_333, 33_333, 66_666])) out.push(d);
    expect(out).toEqual([null, null, null, null]);
    async function* gen() {
      yield 0;
      yield 100_000;
    }
    const out2: unknown[] = [];
    for await (const d of v.framesAt(gen())) out2.push(d);
    expect(out2).toEqual([null, null]);
    const st = v.stream(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(st.frameFor(500_000)).toBeNull();
    st.dispose();
    v.close();
    expect(await media.thumbnails('a', [0, 1_000_000], 40)).toEqual([null, null]);
  });

  it('デコードできない音声: pcm は長さちょうどの無音', async () => {
    const media = createMediaService();
    await media.probe(load('h264_a.mp4'), 'a');
    const src = media.openAudio('a')!;
    let n = 0;
    let nonZero = 0;
    let firstSrc = -1;
    for await (const c of src.pcm(250_000, 1_250_000)) {
      if (firstSrc < 0) firstSrc = c.srcUs;
      expect(c.sampleRate).toBe(48000);
      n += c.channels[0].length;
      for (const v of c.channels[0]) if (v !== 0) nonZero++;
    }
    expect(firstSrc).toBe(250_000);
    expect(n).toBe(48000);
    expect(nonZero).toBe(0);
  });

  it('未登録の assetId', async () => {
    const media = createMediaService();
    expect(media.has('zzz')).toBe(false);
    expect(media.openVideo('zzz')).toBeNull();
    expect(media.openAudio('zzz')).toBeNull();
    expect(await media.thumbnails('zzz', [0], 40)).toEqual([null]);
  });

  it('attach: 再リンク後も同じ VideoSource が新しいファイルを参照する', async () => {
    const media = createMediaService();
    await media.attach('a', load('h264_a.mp4'));
    const v = media.openVideo('a')!;
    await media.attach('a', load('h264_b.mp4'));
    expect(media.has('a')).toBe(true);
    expect(await v.getFrame(0)).toBeNull(); // Node ではデコード不可だが、例外にならない
    await expect(media.attach('b', new File([new Uint8Array(10)], 'bad.bin'))).rejects.toThrow();
    expect(media.has('b')).toBe(false);
  });
});
