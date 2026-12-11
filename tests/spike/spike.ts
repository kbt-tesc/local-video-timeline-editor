// Browser spike for mediabunny 1.66.5 + WebCodecs. Served by Vite dev server at /tests/spike/index.html.
// Results are put on window.__spike (JSON-serialisable), the exported MP4 on window.__lastExport (Uint8Array).
import {
  Input, BlobSource, ALL_FORMATS, VideoSampleSink, CanvasSink, AudioBufferSink,
  Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, CanvasSource, AudioBufferSource,
  canEncodeVideo, canEncodeAudio, QUALITY_MEDIUM, Quality, type VideoSample,
} from 'mediabunny';

declare global {
  interface Window { __spike?: any; __spikeDone?: boolean; __lastExport?: Uint8Array; __spikeError?: string }
}

const FIXTURES = ['h264_a.mp4', 'h264_b.mp4', 'hevc.mp4', 'av1.mp4', 'rotated.mp4', 'noaudio.mp4'];
const out: any = { env: {}, encode: {}, fixtures: {}, sink: {}, export: {} };
const logEl = document.getElementById('log')!;
const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
  try { return await fn(); } catch (e: any) { (out.errors ??= {})[name] = String(e?.stack ?? e); return undefined; }
};

async function loadFixture(name: string): Promise<Blob> {
  const r = await fetch(`/tests/fixtures/out/${name}`);
  if (!r.ok) throw new Error(`fetch ${name}: ${r.status}`);
  return r.blob();
}

async function main() {
  out.env = {
    isSecureContext, href: location.href, ua: navigator.userAgent,
    VideoDecoder: typeof VideoDecoder, VideoEncoder: typeof VideoEncoder,
    AudioDecoder: typeof AudioDecoder, AudioEncoder: typeof AudioEncoder,
    OffscreenCanvas: typeof OffscreenCanvas, showSaveFilePicker: typeof (window as any).showSaveFilePicker,
  };
  for (const c of ['avc', 'hevc', 'av1', 'vp9'] as const) {
    out.encode[c] = await step(`canEncodeVideo:${c}`, () => canEncodeVideo(c, { width: 1280, height: 720, frameRate: 30 }));
    out.encode[c + '@320x180'] = await step(`canEncodeVideo:${c}:small`, () => canEncodeVideo(c, { width: 320, height: 180 }));
  }
  for (const c of ['aac', 'opus'] as const) {
    out.encode[c] = await step(`canEncodeAudio:${c}`, () => canEncodeAudio(c, { numberOfChannels: 2, sampleRate: 48000 }));
  }

  for (const name of FIXTURES) {
    await step(`fixture:${name}`, async () => {
      const input = new Input({ source: new BlobSource(await loadFixture(name)), formats: ALL_FORMATS });
      const v = await input.getPrimaryVideoTrack();
      const a = await input.getPrimaryAudioTrack();
      const r: any = { duration: await input.computeDuration() };
      if (v) {
        r.video = {
          codec: await v.getCodec(), display: [await v.getDisplayWidth(), await v.getDisplayHeight()],
          coded: [await v.getCodedWidth(), await v.getCodedHeight()], rotation: await v.getRotation(),
          canDecode: await v.canDecode(), fps: (await v.computeFrameRateMetrics()).bestGuessFrameRate,
        };
        if (r.video.canDecode) {
          const sink = new VideoSampleSink(v);
          const s = await sink.getSample(1.0);
          r.video.sampleAt1 = s && {
            ts: s.timestamp, dur: s.duration, display: [s.displayWidth, s.displayHeight],
            coded: [s.codedWidth, s.codedHeight], rotation: s.rotation, format: s.format,
          };
          s?.close();
        }
      }
      if (a) r.audio = { codec: await a.getCodec(), canDecode: await a.canDecode(), sr: await a.getSampleRate(), ch: await a.getNumberOfChannels() };
      out.fixtures[name] = r;
      input.dispose();
    });
  }

  // ---- VideoSampleSink behaviours on h264_a
  await step('sink', async () => {
    const input = new Input({ source: new BlobSource(await loadFixture('h264_a.mp4')), formats: ALL_FORMATS });
    const v = (await input.getPrimaryVideoTrack())!;
    const sink = new VideoSampleSink(v);
    const g = async (t: number) => { const s = await sink.getSample(t); const r = s && { ts: s.timestamp, dur: s.duration }; s?.close(); return r; };
    out.sink.getSample = { neg: await g(-0.5), zero: await g(0), mid: await g(1.01), end: await g(2.99), past: await g(10) };

    let n = 0, firstTs = -1, lastTs = -1;
    for await (const s of sink.samples(1, 2)) { if (n === 0) firstTs = s.timestamp; lastTs = s.timestamp; n++; s.close(); }
    out.sink.samples_1_2 = { n, firstTs, lastTs };

    // duplicates, out-of-order, before-start, after-end
    const req = [-1, 0, 0.5, 0.5, 0.5, 0.51, 1.0, 0.2, 2.99, 5];
    const got: any[] = [];
    const seen = new Set<VideoSample>();
    for await (const s of sink.samplesAtTimestamps(req)) {
      got.push(s ? { ts: +s.timestamp.toFixed(4), sameObjAsPrev: seen.has(s) } : null);
      if (s) { seen.add(s); s.close(); }
    }
    out.sink.samplesAtTimestamps = { req, got };

    // draw / drawWithFit / close
    const ctx = (document.getElementById('c') as HTMLCanvasElement).getContext('2d')!;
    const s = (await sink.getSample(0.5))!;
    out.sink.hasDraw = typeof s.draw === 'function';
    out.sink.hasDrawWithFit = typeof s.drawWithFit === 'function';
    s.drawWithFit(ctx, { fit: 'contain' });
    s.draw(ctx, 0, 0, 160, 90);
    s.close();
    let afterCloseErr: string | null = null;
    try { s.draw(ctx, 0, 0); } catch (e: any) { afterCloseErr = String(e.message); }
    out.sink.drawAfterClose = afterCloseErr;
    input.dispose();
  });

  // ---- rotation: VideoSample.draw on rotated.mp4
  await step('rotation', async () => {
    const input = new Input({ source: new BlobSource(await loadFixture('rotated.mp4')), formats: ALL_FORMATS });
    const v = (await input.getPrimaryVideoTrack())!;
    const s = (await new VideoSampleSink(v).getSample(0.5))!;
    const c = new OffscreenCanvas(s.displayWidth, s.displayHeight);
    const ctx = c.getContext('2d')!;
    s.draw(ctx, 0, 0);
    out.sink.rotated = {
      sampleRotation: s.rotation, sampleDisplay: [s.displayWidth, s.displayHeight], sampleCoded: [s.codedWidth, s.codedHeight],
      // testsrc2: centre pixel of a fully drawn frame is not transparent if draw filled the rotated box
      cornerAlpha: ctx.getImageData(c.width - 2, c.height - 2, 1, 1).data[3],
    };
    s.close();
    const cs = new CanvasSink(v, { width: 90 });
    const w = (await cs.getCanvas(0.5))!;
    out.sink.canvasSinkRotated = { w: w.canvas.width, h: w.canvas.height, ts: w.timestamp, isOffscreen: w.canvas instanceof OffscreenCanvas };
    const cs2 = new CanvasSink(v, { width: 160, height: 90, fit: 'contain', poolSize: 2 });
    const w2 = (await cs2.getCanvas(0.5))!;
    out.sink.canvasSinkContain = { w: w2.canvas.width, h: w2.canvas.height };
    input.dispose();
  });

  // ---- AudioBufferSink
  await step('audio', async () => {
    const input = new Input({ source: new BlobSource(await loadFixture('h264_a.mp4')), formats: ALL_FORMATS });
    const a = (await input.getPrimaryAudioTrack())!;
    const sink = new AudioBufferSink(a);
    const items: any[] = [];
    for await (const { buffer, timestamp, duration } of sink.buffers(1, 1.2)) {
      items.push({ timestamp, duration, len: buffer.length, sr: buffer.sampleRate, ch: buffer.numberOfChannels, isAudioBuffer: buffer instanceof AudioBuffer });
    }
    out.audio = { count: items.length, first: items[0], last: items[items.length - 1] };
    input.dispose();
  });

  // ---- Export 2 s of H.264 + AAC (or Opus) via CanvasSource + AudioBufferSource
  await step('export', async () => {
    const W = 320, H = 180, FPS = 30, DUR = 2;
    const canvas = new OffscreenCanvas(W, H);
    const ctx = canvas.getContext('2d')!;
    const audioCodec = (await canEncodeAudio('aac')) ? 'aac' : 'opus';
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const video = new CanvasSource(canvas, { codec: 'avc', quality: QUALITY_MEDIUM, keyFrameInterval: 1 });
    output.addVideoTrack(video, { frameRate: FPS });
    const audio = new AudioBufferSource({ codec: audioCodec, quality: new Quality({ bitrate: 128_000 }) });
    output.addAudioTrack(audio);
    await output.start();
    const t0 = performance.now();
    for (let i = 0; i < FPS * DUR; i++) {
      ctx.fillStyle = `hsl(${(i * 6) % 360} 80% 50%)`; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff'; ctx.font = '40px sans-serif'; ctx.fillText(String(i), 20, 60);
      await video.add(i / FPS, 1 / FPS);
    }
    const ac = new OfflineAudioContext(2, 48000 * DUR, 48000);
    const osc = ac.createOscillator(); osc.frequency.value = 440; osc.connect(ac.destination); osc.start();
    await audio.add(await ac.startRendering());
    await output.finalize();
    const buf = new Uint8Array((output.target as BufferTarget).buffer!);
    window.__lastExport = buf;
    out.export = { bytes: buf.byteLength, ms: Math.round(performance.now() - t0), audioCodec, mime: await output.getMimeType() };
  });

  // ---- cancel
  await step('cancel', async () => {
    const canvas = new OffscreenCanvas(64, 64);
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const src = new CanvasSource(canvas, { codec: 'avc', quality: new Quality({ bitrate: 500_000 }) });
    output.addVideoTrack(src, { frameRate: 30 });
    await output.start();
    await src.add(0, 1 / 30);
    await output.cancel();
    let addAfterCancel: string | null = null;
    try { await src.add(1 / 30, 1 / 30); } catch (e: any) { addAfterCancel = String(e.message); }
    out.cancel = { state: output.state, addAfterCancel };
  });

  // ---- WebM (VP9 + Opus)
  await step('webm', async () => {
    const canvas = new OffscreenCanvas(160, 90);
    const ctx = canvas.getContext('2d')!;
    const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
    const src = new CanvasSource(canvas, { codec: 'vp9', quality: QUALITY_MEDIUM });
    output.addVideoTrack(src, { frameRate: 30 });
    await output.start();
    for (let i = 0; i < 15; i++) { ctx.fillStyle = i % 2 ? '#f00' : '#00f'; ctx.fillRect(0, 0, 160, 90); await src.add(i / 30, 1 / 30); }
    await output.finalize();
    out.webm = { bytes: (output.target as BufferTarget).buffer!.byteLength };
  });
}

main().catch((e) => { window.__spikeError = String(e?.stack ?? e); }).finally(() => {
  window.__spike = out; window.__spikeDone = true; logEl.textContent = JSON.stringify(out, null, 2);
});
