// @ts-nocheck -- Node-side Playwright file; @types/node is not installed, Playwright transpiles without type-checking.
import { test, expect } from '@playwright/test';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { writeFileSync, mkdirSync } from 'node:fs';
import { saveLastExport, ffprobe, ffmpegDecodeCheck, ROOT } from '../e2e/helpers';

// Runs tests/spike/index.html (mediabunny + WebCodecs probe) and records everything to tests/spike/out/.
test('mediabunny spike over http://localhost', async ({ page }, testInfo) => {
  page.on('console', (m) => console.log(`[page:${m.type()}]`, m.text()));
  await page.goto('/tests/spike/index.html');
  await page.waitForFunction(() => (window as any).__spikeDone === true, undefined, { timeout: 110_000 });
  const res = await page.evaluate(() => ({ spike: (window as any).__spike, error: (window as any).__spikeError ?? null }));
  mkdirSync(path.join(ROOT, 'tests/spike/out'), { recursive: true });
  writeFileSync(path.join(ROOT, `tests/spike/out/result-${testInfo.project.use.channel ?? 'chromium'}.json`), JSON.stringify(res, null, 2));
  console.log(JSON.stringify(res, null, 2));
  expect(res.error).toBeNull();

  if (res.spike.export?.bytes) {
    const file = await saveLastExport(page, 'spike-export.mp4');
    const probe = ffprobe(file, { countFrames: true });
    console.log(JSON.stringify(probe.streams.map((s) => ({ t: s.codec_type, c: s.codec_name, w: s.width, h: s.height, fr: s.r_frame_rate, n: (s as any).nb_read_frames })), null, 1));
    ffmpegDecodeCheck(file);
    const v = probe.streams.find((s) => s.codec_type === 'video')!;
    expect(v.codec_name).toBe('h264');
    expect(Number((v as any).nb_read_frames)).toBe(60);
    expect(Number(probe.format.duration)).toBeGreaterThan(1.9);
  }
});

// isSecureContext + WebCodecs presence on a file:// page (no module fetch needed)
test('WebCodecs on file://', async ({ page }) => {
  const file = path.join(ROOT, 'tests/spike/out/file-probe.html');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '<!doctype html><title>file probe</title><p>x</p>');
  await page.goto(pathToFileURL(file).href);
  const r = await page.evaluate(async () => {
    const vc = typeof VideoEncoder !== 'undefined'
      ? await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 320, height: 180, bitrate: 1e6, framerate: 30 }).then((x) => x.supported, (e) => String(e))
      : null;
    return { isSecureContext, VideoDecoder: typeof VideoDecoder, VideoEncoder: typeof VideoEncoder, AudioEncoder: typeof AudioEncoder, avcEncode: vc };
  });
  console.log('file://', JSON.stringify(r));
  expect(r.isSecureContext).toBe(true);
});
