// SRT 読み書き（spec 5章）。BOM・CRLF・カンマ/ピリオド区切り・番号抜けに耐性。
import type { Us } from './types';

export interface SrtItem {
  startUs: Us;
  durationUs: Us;
  text: string;
}

const TIME = String.raw`(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[,.](\d{1,3}))?`;
const CUE_RE = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}`);

function toUs(h: string | undefined, m: string, s: string, frac: string | undefined): Us {
  const ms = frac ? Number(frac.padEnd(3, '0')) : 0;
  return ((Number(h ?? 0) * 60 + Number(m)) * 60 + Number(s)) * 1_000_000 + ms * 1000;
}

/** SRT テキストを解析。時刻行のないブロックは捨てる。結果は出現順 */
export function parseSrt(text: string): SrtItem[] {
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const items: SrtItem[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = CUE_RE.exec(lines[i]);
    if (!m) {
      i++;
      continue;
    }
    const startUs = toUs(m[1], m[2], m[3], m[4]);
    const endUs = toUs(m[5], m[6], m[7], m[8]);
    i++;
    const body: string[] = [];
    while (i < lines.length && lines[i].trim() !== '') {
      // 空行なしで次のキューが始まる壊れたファイル: 番号行 + 時刻行を検出したら打ち切る
      if (CUE_RE.test(lines[i])) break;
      if (/^\s*\d+\s*$/.test(lines[i]) && i + 1 < lines.length && CUE_RE.test(lines[i + 1])) break;
      body.push(lines[i]);
      i++;
    }
    items.push({ startUs, durationUs: Math.max(0, endUs - startUs), text: body.join('\n') });
  }
  return items;
}

function stamp(us: Us): string {
  const totalMs = Math.max(0, Math.round(us / 1000));
  const ms = totalMs % 1000;
  const totalS = Math.floor(totalMs / 1000);
  const s = totalS % 60;
  const m = Math.floor(totalS / 60) % 60;
  const h = Math.floor(totalS / 3600);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${p2(h)}:${p2(m)}:${p2(s)},${String(ms).padStart(3, '0')}`;
}

/** SRT 文字列を作る（番号は 1 から振り直し、本文中の空行は除く）。既定の改行は CRLF */
export function formatSrt(items: SrtItem[], eol: '\r\n' | '\n' = '\r\n'): string {
  return items
    .map((it, k) => {
      const body = it.text
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .filter((l) => l.trim() !== '')
        .join(eol);
      return `${k + 1}${eol}${stamp(it.startUs)} --> ${stamp(it.startUs + it.durationUs)}${eol}${body}${eol}`;
    })
    .join(eol);
}
