// Node-side spike: verifies the demux / mux parts of mediabunny that do not need WebCodecs.
// Run: node tests/spike/node-demux.mjs
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  Input, BlobSource, ALL_FORMATS, EncodedPacketSink, Output, Mp4OutputFormat, WebMOutputFormat,
  BufferTarget, EncodedVideoPacketSource, EncodedAudioPacketSource, canEncodeVideo, canDecode,
} from 'mediabunny';

const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../fixtures/out');
const outDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'out');
await mkdir(outDir, { recursive: true });
const names = ['h264_a.mp4', 'h264_b.mp4', 'hevc.mp4', 'av1.mp4', 'rotated.mp4', 'noaudio.mp4'];
const res = {};
for (const n of names) {
  const buf = await readFile(path.join(dir, n));
  const input = new Input({ source: new BlobSource(new Blob([buf])), formats: ALL_FORMATS });
  const v = await input.getPrimaryVideoTrack();
  const a = await input.getPrimaryAudioTrack();
  const r = {
    format: (await input.getFormat()).name, mime: await input.getMimeType(),
    duration: await input.computeDuration(), durationMeta: await input.getDurationFromMetadata(),
  };
  if (v) {
    let syncGetterError = null;
    try { void v.displayWidth; void v.codec; void v.rotation; } catch (e) { syncGetterError = String(e.message); }
    Object.assign(r, {
      vCodec: await v.getCodec(), vCodecStr: await v.getCodecParameterString(),
      coded: [await v.getCodedWidth(), await v.getCodedHeight()],
      display: [await v.getDisplayWidth(), await v.getDisplayHeight()],
      rotation: await v.getRotation(), vFirstTs: await v.getFirstTimestamp(), vDur: await v.computeDuration(),
      packetStats: await v.computePacketStats(), fps: (await v.computeFrameRateMetrics()).bestGuessFrameRate,
      vCanDecode: await v.canDecode(), syncGetterError,
    });
    const ps = new EncodedPacketSink(v);
    const p0 = await ps.getPacket(-0.1, { metadataOnly: true });
    const pEnd = await ps.getPacket(99, { metadataOnly: true });
    r.packetBeforeStart = p0; r.packetAfterEnd = pEnd && { ts: pEnd.timestamp, dur: pEnd.duration };
  }
  if (a) Object.assign(r, {
    aCodec: await a.getCodec(), ch: await a.getNumberOfChannels(), sr: await a.getSampleRate(),
    aFirstTs: await a.getFirstTimestamp(), aDur: await a.computeDuration(), aCanDecode: await a.canDecode(),
  });
  res[n] = r;
  input.dispose();
}
console.log(JSON.stringify(res, null, 1));
console.log('node canEncodeVideo(avc)=', await canEncodeVideo('avc'), 'canDecode(avc)=', await canDecode('avc'));

// Remux (packet copy) h264_a -> mp4 / webm-incompatible check / av1 -> webm
async function remux(srcName, fmt, outName) {
  const buf = await readFile(path.join(dir, srcName));
  const input = new Input({ source: new BlobSource(new Blob([buf])), formats: ALL_FORMATS });
  const v = await input.getPrimaryVideoTrack();
  const a = await input.getPrimaryAudioTrack();
  const output = new Output({ format: fmt, target: new BufferTarget() });
  const vs = new EncodedVideoPacketSource(await v.getCodec());
  output.addVideoTrack(vs, { frameRate: 30 });
  let as = null;
  if (a) { as = new EncodedAudioPacketSource(await a.getCodec()); output.addAudioTrack(as); }
  await output.start();
  const vcfg = await v.getDecoderConfig();
  let first = true;
  for await (const p of new EncodedPacketSink(v).packets()) { await vs.add(p, first ? { decoderConfig: vcfg } : undefined); first = false; }
  if (a) {
    const acfg = await a.getDecoderConfig(); first = true;
    for await (const p of new EncodedPacketSink(a).packets()) { await as.add(p, first ? { decoderConfig: acfg } : undefined); first = false; }
  }
  await output.finalize();
  const file = path.join(outDir, outName);
  await writeFile(file, new Uint8Array(output.target.buffer));
  console.log(outName, execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name,duration:stream=codec_name,width,height,nb_frames', '-of', 'compact', file]).toString().trim());
}
await remux('h264_a.mp4', new Mp4OutputFormat({ fastStart: 'in-memory' }), 'remux_h264.mp4');
await remux('av1.mp4', new WebMOutputFormat(), 'remux_av1.webm');
try { await remux('h264_a.mp4', new WebMOutputFormat(), 'remux_h264.webm'); } catch (e) { console.log('h264->webm error:', e.message); }
console.log('Mp4 video codecs:', new Mp4OutputFormat().getSupportedVideoCodecs(), 'audio:', new Mp4OutputFormat().getSupportedAudioCodecs());
console.log('WebM video codecs:', new WebMOutputFormat().getSupportedVideoCodecs(), 'audio:', new WebMOutputFormat().getSupportedAudioCodecs());
