// 書き出し設定の計算（純関数）
import type { AudioCodecId, CodecSupport, VideoCodecId } from '../../engine/interfaces';

export type ResolutionPreset = 'project' | 1080 | 720 | 480;
export type Container = 'mp4' | 'webm';

/** 2 以上の偶数に丸める */
export function even(n: number): number {
  return Math.max(2, Math.round(n / 2) * 2);
}

/**
 * 書き出し解像度。プリセットは短辺の長さ（横長なら高さ、縦長なら幅）。
 * 縦横比はプロジェクトに合わせ、偶数に丸める。
 */
export function exportSize(projectW: number, projectH: number, preset: ResolutionPreset): { width: number; height: number } {
  const w = Math.max(2, projectW);
  const h = Math.max(2, projectH);
  if (preset === 'project') return { width: even(w), height: even(h) };
  if (h <= w) return { width: even((preset * w) / h), height: even(preset) };
  return { width: even(preset), height: even((preset * h) / w) };
}

/** プロジェクトより大きくなるか（拡大） */
export function isUpscale(projectW: number, projectH: number, preset: ResolutionPreset): boolean {
  if (preset === 'project') return false;
  return preset > Math.min(projectW, projectH);
}

/** AAC を優先、不可なら Opus、どちらも不可なら null（音声なし） */
export function defaultAudioCodec(support: CodecSupport | null): AudioCodecId | null {
  if (!support) return null;
  const ok = (c: AudioCodecId) => support.audio.some((a) => a.codec === c && a.ok);
  if (ok('aac')) return 'aac';
  if (ok('opus')) return 'opus';
  return null;
}

/** 最初に使えるコーデック（avc 優先） */
export function defaultVideoCodec(support: CodecSupport | null): VideoCodecId | null {
  if (!support) return null;
  const order: VideoCodecId[] = ['avc', 'vp9', 'hevc', 'av1'];
  for (const c of order) if (support.video.some((v) => v.codec === c && v.ok)) return c;
  return null;
}

/** 選べるコンテナ。WebM は AV1/VP9 かつ音声が Opus またはなしのときだけ */
export function allowedContainers(video: VideoCodecId, audio: AudioCodecId | null): Container[] {
  const webm = (video === 'av1' || video === 'vp9') && (audio === 'opus' || audio === null);
  return webm ? ['mp4', 'webm'] : ['mp4'];
}

/** 選択中のコンテナが使えなければ mp4 に戻す */
export function fixContainer(c: Container, video: VideoCodecId, audio: AudioCodecId | null): Container {
  return allowedContainers(video, audio).includes(c) ? c : 'mp4';
}

/** 選んだ音声コーデックが使えなければ代わりを返す（AAC 不可なら Opus） */
export function fixAudioCodec(want: AudioCodecId | null, support: CodecSupport | null): AudioCodecId | null {
  if (want === null || !support) return want;
  if (support.audio.some((a) => a.codec === want && a.ok)) return want;
  return defaultAudioCodec(support);
}

export function mimeFor(c: Container): string {
  return c === 'webm' ? 'video/webm' : 'video/mp4';
}

/** ファイル名に使えない文字を除いて拡張子を付ける */
export function exportFileName(projectName: string, c: Container): string {
  const base = projectName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().replace(/\.+$/, '') || 'video';
  return `${base}.${c}`;
}

/** 残り時間の表示 */
export function formatEta(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec) || sec < 0) return '残り時間を計算中…';
  const s = Math.ceil(sec);
  if (s < 60) return `残り約 ${s} 秒`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `残り約 ${m} 分 ${r} 秒`;
  return `残り約 ${Math.floor(m / 60)} 時間 ${m % 60} 分`;
}
