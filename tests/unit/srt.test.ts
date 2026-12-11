import { describe, expect, it } from 'vitest';
import { formatSrt, parseSrt } from '../../src/model/srt';
import { S } from './fixtures';

describe('SRT', () => {
  it('BOM・CRLF・ピリオド区切り・番号抜け', () => {
    const text =
      '﻿1\r\n00:00:01,000 --> 00:00:03,500\r\nこんにちは\r\n2行目\r\n\r\n' +
      '00:00:04.250 --> 00:00:05.000\r\nno number\r\n\r\n\r\n' +
      '7\r\n01:02:03,4 --> 01:02:04,000\r\nlast';
    const items = parseSrt(text);
    expect(items).toEqual([
      { startUs: 1 * S, durationUs: 2.5 * S, text: 'こんにちは\n2行目' },
      { startUs: 4.25 * S, durationUs: 0.75 * S, text: 'no number' },
      { startUs: (3723 + 0.4) * S, durationUs: 0.6 * S, text: 'last' },
    ]);
  });

  it('空行なしで次のキューが続く壊れたファイル', () => {
    const items = parseSrt('1\n00:00:00,000 --> 00:00:01,000\nA\n2\n00:00:01,000 --> 00:00:02,000\nB\n');
    expect(items.map((i) => i.text)).toEqual(['A', 'B']);
  });

  it('時刻行のないゴミは無視', () => {
    expect(parseSrt('hello\n\nworld')).toEqual([]);
    expect(parseSrt('')).toEqual([]);
  });

  it('往復', () => {
    const items = [
      { startUs: 0, durationUs: 1234 * 1000, text: 'a\nb' },
      { startUs: 3661 * S + 5000, durationUs: 2 * S, text: '日本語' },
    ];
    const out = formatSrt(items);
    expect(out).toBe(
      '1\r\n00:00:00,000 --> 00:00:01,234\r\na\r\nb\r\n\r\n2\r\n01:01:01,005 --> 01:01:03,005\r\n日本語\r\n',
    );
    expect(parseSrt(out)).toEqual(items);
    expect(parseSrt(formatSrt(items, '\n'))).toEqual(items);
  });

  it('本文中の空行は除いて書き出す', () => {
    const out = formatSrt([{ startUs: 0, durationUs: S, text: 'a\n\nb' }], '\n');
    expect(parseSrt(out)[0].text).toBe('a\nb');
  });
});
