// @ts-nocheck -- Node-side Playwright file; @types/node is not installed, Playwright transpiles without type-checking.
import { expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..', '..');
export const FIXTURE_DIR = path.join(ROOT, 'tests', 'fixtures', 'out');
export const DIST_INDEX = path.join(ROOT, 'dist', 'index.html');

export const FIXTURE_NAMES = [
  'h264_a.mp4', // 320x180 30fps 3s, testsrc2, AAC 1 kHz mono
  'h264_b.mp4', // same, hue-rotated, AAC 440 Hz
  'hevc.mp4', // smptebars, HEVC (hvc1), AAC 1 kHz
  'av1.mp4', // testsrc2 hue 240, AV1 (SVT), Opus 440 Hz
  'rotated.mp4', // h264_a with display matrix: mediabunny rotation 270 (display 180x320)
  'noaudio.mp4', // H.264 only
] as const;
export type FixtureName = (typeof FIXTURE_NAMES)[number];

export const fixturePath = (name: FixtureName | string) => path.join(FIXTURE_DIR, name);

/**
 * Opens the built app. Project `e2e-file` uses file://dist/index.html, everything else baseURL ('/').
 * Pass `mode` to force one.
 */
export async function openApp(page: Page, testInfo?: TestInfo, mode?: 'file' | 'http') {
  const m = mode ?? (testInfo?.project.name === 'e2e-file' ? 'file' : 'http');
  if (m === 'file') await page.goto(pathToFileURL(DIST_INDEX).href);
  else await page.goto('/');
  await page.waitForLoadState('domcontentloaded');
  return m;
}

/** Collects console errors / page errors; call `assertClean()` at the end of a test. */
export function trackPageErrors(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console: ${msg.text()}`); });
  return { errors, assertClean: () => expect(errors, errors.join('\n')).toEqual([]) };
}

/**
 * Puts fixture files into an <input type=file>. `target` may be a selector or Locator of the input itself.
 * For a button that opens a file chooser instead, use `addFixturesViaChooser`.
 */
export async function addFixtures(page: Page, target: string | Locator, names: (FixtureName | string)[]) {
  const loc = typeof target === 'string' ? page.locator(target) : target;
  await loc.setInputFiles(names.map(fixturePath));
}

/** Clicks `trigger`, waits for the file chooser (input.click() or showOpenFilePicker fallback), sets files. */
export async function addFixturesViaChooser(page: Page, trigger: Locator, names: (FixtureName | string)[]) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
  await chooser.setFiles(names.map(fixturePath));
}

/** Waits until the page has put an export on window.__lastExport. */
export async function waitForLastExport(page: Page, timeout = 120_000) {
  await page.waitForFunction(() => (window as any).__lastExport instanceof Uint8Array, undefined, { timeout, polling: 250 });
}

/**
 * Copies window.__lastExport (Uint8Array) out of the page into a temp file and returns its path.
 * Transfers as base64 in 1 MiB chunks so large files don't blow up the CDP message.
 */
export async function saveLastExport(page: Page, fileName = 'export.mp4'): Promise<string> {
  const total: number = await page.evaluate(() => {
    const u = (window as any).__lastExport as Uint8Array | undefined;
    if (!(u instanceof Uint8Array)) throw new Error('window.__lastExport is not a Uint8Array');
    return u.byteLength;
  });
  const CHUNK = 1 << 20;
  const parts: Buffer[] = [];
  for (let off = 0; off < total; off += CHUNK) {
    const b64: string = await page.evaluate(([o, n]) => {
      const u = ((window as any).__lastExport as Uint8Array).subarray(o, o + n);
      let s = '';
      for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
      return btoa(s);
    }, [off, CHUNK] as const);
    parts.push(Buffer.from(b64, 'base64'));
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'pw-export-'));
  const file = path.join(dir, fileName);
  writeFileSync(file, Buffer.concat(parts));
  return file;
}

export type ProbeStream = {
  index: number; codec_type: 'video' | 'audio' | string; codec_name: string;
  width?: number; height?: number; r_frame_rate?: string; avg_frame_rate?: string;
  nb_frames?: string; duration?: string; sample_rate?: string; channels?: number;
};
export type ProbeResult = { streams: ProbeStream[]; format: { format_name: string; duration: string; size: string } };

/** Runs ffprobe (JSON) on a file. `countFrames` decodes the file to count frames exactly (nb_read_frames). */
export function ffprobe(file: string, opts: { countFrames?: boolean } = {}): ProbeResult & { raw: any } {
  const args = ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams'];
  if (opts.countFrames) args.push('-count_frames');
  const raw = JSON.parse(execFileSync('ffprobe', [...args, file]).toString());
  return { ...raw, raw };
}

/** Decodes the whole file with ffmpeg; throws (with stderr) if any decode error occurs. */
export function ffmpegDecodeCheck(file: string) {
  execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', file, '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
}

/** Extracts one frame at `sec` as raw RGB24 and returns the average colour of a w×h box at (x,y). */
export function sampleColor(file: string, sec: number, x: number, y: number, w = 8, h = 8): [number, number, number] {
  const buf = execFileSync('ffmpeg', [
    '-v', 'error', '-ss', String(sec), '-i', file, '-frames:v', '1',
    '-vf', `crop=${w}:${h}:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-',
  ]);
  const n = w * h; const c = [0, 0, 0];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += buf[i * 3 + k];
  return c.map((v) => Math.round(v / n)) as [number, number, number];
}

/** Convenience: wait for export, pull it, ffprobe it. */
export async function probeLastExport(page: Page, opts: { countFrames?: boolean; timeout?: number } = {}) {
  await waitForLastExport(page, opts.timeout);
  const file = await saveLastExport(page);
  return { file, probe: ffprobe(file, opts) };
}
