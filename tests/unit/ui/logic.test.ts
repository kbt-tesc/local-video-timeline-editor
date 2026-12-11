import { describe, expect, it } from 'vitest';
import {
  clampUs, fitZoom, formatSpeed, formatTime, frameUs, parseSecText, pxToUs, scrollForZoom,
  snapToFrame, stepFrames, usToPx, usToSecText, zoomFromPinch, zoomFromWheel,
} from '../../../src/ui/logic/time';
import { snapCenter, snapRange, snapThresholdUs, snapValue, uniqueSorted } from '../../../src/ui/logic/snap';
import { formatTick, tickInterval, ticksInRange } from '../../../src/ui/logic/ruler';
import { isEditableTarget, matchShortcut, resolveShortcut, type KeyLike } from '../../../src/ui/logic/keys';
import {
  allowedContainers, defaultAudioCodec, defaultVideoCodec, even, exportFileName, exportSize, fixAudioCodec,
  fixContainer, formatEta, isUpscale,
} from '../../../src/ui/logic/exportSettings';
import { classifyGesture, edgeScrollDelta, handleWidth, isDoubleTap } from '../../../src/ui/logic/gesture';
import {
  dragSubtitle, filmstripTimes, insertionIndex, insertionPosition, moveTarget, niceStep, snapTrimDelta,
  subtitleLanes, trimEdges,
} from '../../../src/ui/logic/timelineOps';
import { effectValue, hasActiveEffects, setEffect } from '../../../src/ui/logic/effects';
import type { CodecSupport } from '../../../src/engine/interfaces';

const S = 1_000_000;

describe('time: px ⇔ µs', () => {
  it('ズーム 100px/秒で 1 秒 = 100px', () => {
    expect(usToPx(S, 100)).toBe(100);
    expect(pxToUs(100, 100)).toBe(S);
    expect(pxToUs(150, 100)).toBe(1.5 * S);
  });
  it('往復で値が保たれる（整数 µs に丸め）', () => {
    for (const z of [5, 37, 100, 2000]) {
      for (const t of [0, 1, 33_333, 1_234_567, 3600 * S]) {
        expect(Math.abs(pxToUs(usToPx(t, z), z) - t)).toBeLessThanOrEqual(1);
      }
    }
    expect(Number.isInteger(pxToUs(1, 3))).toBe(true);
  });
  it('ズーム 0 以下は 0', () => {
    expect(pxToUs(100, 0)).toBe(0);
  });
  it('clampUs', () => {
    expect(clampUs(-5, 0, 10)).toBe(0);
    expect(clampUs(50, 0, 10)).toBe(10);
    expect(clampUs(NaN, 0, 10)).toBe(0);
  });
});

describe('time: フレーム・表示', () => {
  it('frameUs', () => {
    expect(frameUs(30)).toBe(33_333);
    expect(frameUs(25)).toBe(40_000);
  });
  it('stepFrames はフレーム格子に揃える', () => {
    expect(stepFrames(0, 30, 1)).toBe(33_333);
    expect(stepFrames(33_333, 30, 1)).toBe(66_667);
    expect(stepFrames(40_000, 30, -1)).toBe(0);
    expect(stepFrames(0, 30, -1)).toBe(0);
    expect(stepFrames(S, 30, 30)).toBe(2 * S);
    expect(snapToFrame(50_000, 25)).toBe(40_000);
  });
  it('formatTime は 00:00.00', () => {
    expect(formatTime(0)).toBe('00:00.00');
    expect(formatTime(1_234_567)).toBe('00:01.23');
    expect(formatTime(61.5 * S)).toBe('01:01.50');
    expect(formatTime(3723.99 * S)).toBe('1:02:03.99');
    expect(formatTime(-5)).toBe('00:00.00');
  });
  it('秒テキストの変換', () => {
    expect(usToSecText(1_234_567)).toBe('1.23');
    expect(usToSecText(2 * S)).toBe('2');
    expect(parseSecText('1.5')).toBe(1.5 * S);
    expect(parseSecText('1,5')).toBe(1.5 * S);
    expect(parseSecText('1:02.5')).toBe(62.5 * S);
    expect(parseSecText('1:00:00')).toBe(3600 * S);
    expect(parseSecText('abc')).toBeNull();
    expect(parseSecText('')).toBeNull();
    expect(parseSecText('-1')).toBeNull();
    expect(parseSecText('1.5:00')).toBeNull();
  });
  it('formatSpeed', () => {
    expect(formatSpeed(2)).toBe('2×');
    expect(formatSpeed(0.5)).toBe('0.5×');
    expect(formatSpeed(1.257)).toBe('1.26×');
  });
});

describe('time: ズーム', () => {
  it('全体表示', () => {
    expect(fitZoom(10 * S, 1032, 32)).toBe(100);
    expect(fitZoom(0, 1000)).toBeNull();
  });
  it('アンカーが同じ画面位置に残るスクロール量', () => {
    // 5 秒地点を画面 x=300 に保ったまま 200px/秒へ
    expect(scrollForZoom(5 * S, 300, 200, 16)).toBe(16 + 1000 - 300);
    expect(scrollForZoom(0, 300, 200)).toBe(0);
  });
  it('ピンチ・ホイール', () => {
    expect(zoomFromPinch(100, 50, 100)).toBe(200);
    expect(zoomFromPinch(100, 0, 100)).toBe(100);
    expect(zoomFromWheel(100, -100)).toBeGreaterThan(100);
    expect(zoomFromWheel(100, 100)).toBeLessThan(100);
    expect(zoomFromWheel(100, 0)).toBe(100);
  });
});

describe('snap', () => {
  it('しきい値は px 換算', () => {
    expect(snapThresholdUs(100, 8)).toBe(80_000);
  });
  it('最も近い対象へ吸着', () => {
    expect(snapValue(1_050_000, [0, S, 2 * S], 80_000)).toEqual({ value: S, target: S });
    expect(snapValue(1_200_000, [0, S, 2 * S], 80_000)).toEqual({ value: 1_200_000, target: null });
    expect(snapValue(1_500_000, [1_450_000, 1_520_000], 80_000).value).toBe(1_520_000);
  });
  it('区間は開始・終了の近い方で吸着', () => {
    // 開始 0.95s → 1s に吸着
    expect(snapRange(950_000, 2 * S, [S, 5 * S], 80_000)).toEqual({ value: S, target: S });
    // 終了 4.97s → 5s に吸着 → 開始 3s
    expect(snapRange(2_970_000, 2 * S, [S, 5 * S], 80_000)).toEqual({ value: 3 * S, target: 5 * S });
    // 0 未満にならない
    expect(snapRange(-100, S, [], 10).value).toBe(0);
  });
  it('中央吸着', () => {
    expect(snapCenter(0.51, 0.02)).toEqual({ value: 0.5, snapped: true });
    expect(snapCenter(0.6, 0.02)).toEqual({ value: 0.6, snapped: false });
  });
  it('uniqueSorted', () => {
    expect(uniqueSorted([3, 1, 3, NaN, 2])).toEqual([1, 2, 3]);
  });
});

describe('ruler', () => {
  it('ズームに応じた間隔', () => {
    expect(tickInterval(100).majorUs).toBe(1 * S);
    expect(tickInterval(1000).majorUs).toBe(0.1 * S);
    expect(tickInterval(10).majorUs).toBe(10 * S);
    expect(tickInterval(1).majorUs).toBe(120 * S);
    expect(tickInterval(0.001).majorUs).toBe(3600 * S);
  });
  it('ラベル間隔は最低幅以上', () => {
    for (const z of [5, 13, 50, 100, 333, 2000]) {
      const t = tickInterval(z, 72);
      expect((t.majorUs / S) * z).toBeGreaterThanOrEqual(72);
      expect(t.majorUs % t.minorUs).toBe(0);
    }
  });
  it('目盛り一覧', () => {
    const ticks = ticksInRange(0, 2 * S, { majorUs: S, minorUs: 500_000 });
    expect(ticks.map((t) => t.tUs)).toEqual([0, 500_000, S, 1_500_000, 2 * S]);
    expect(ticks.filter((t) => t.major).length).toBe(3);
  });
  it('目盛りの数字', () => {
    expect(formatTick(0, S)).toBe('0:00');
    expect(formatTick(65 * S, S)).toBe('1:05');
    expect(formatTick(1.5 * S, 0.5 * S)).toBe('0:01.5');
    expect(formatTick(3665 * S, S)).toBe('1:01:05');
  });
});

const k = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...mods,
});

describe('keys', () => {
  it('spec 7章のショートカット', () => {
    expect(matchShortcut(k(' '))).toBe('togglePlay');
    expect(matchShortcut(k('ArrowLeft'))).toBe('frameBack');
    expect(matchShortcut(k('ArrowRight'))).toBe('frameForward');
    expect(matchShortcut(k('ArrowLeft', { shiftKey: true }))).toBe('secondBack');
    expect(matchShortcut(k('ArrowRight', { shiftKey: true }))).toBe('secondForward');
    expect(matchShortcut(k('s'))).toBe('split');
    expect(matchShortcut(k('S'))).toBe('split');
    expect(matchShortcut(k('d', { ctrlKey: true }))).toBe('duplicate');
    expect(matchShortcut(k('d', { metaKey: true }), true)).toBe('duplicate');
    expect(matchShortcut(k('Delete'))).toBe('delete');
    expect(matchShortcut(k('Backspace'))).toBe('delete');
    expect(matchShortcut(k('z', { ctrlKey: true }))).toBe('undo');
    expect(matchShortcut(k('z', { metaKey: true }), true)).toBe('undo');
    expect(matchShortcut(k('Z', { ctrlKey: true, shiftKey: true }))).toBe('redo');
    expect(matchShortcut(k('z', { metaKey: true, shiftKey: true }), true)).toBe('redo');
    expect(matchShortcut(k('y', { ctrlKey: true }))).toBe('redo');
    expect(matchShortcut(k('t'))).toBe('addSubtitle');
    expect(matchShortcut(k('+'))).toBe('zoomIn');
    expect(matchShortcut(k('+', { shiftKey: true }))).toBe('zoomIn');
    expect(matchShortcut(k('='))).toBe('zoomIn');
    expect(matchShortcut(k('-'))).toBe('zoomOut');
    expect(matchShortcut(k('Home'))).toBe('home');
    expect(matchShortcut(k('End'))).toBe('end');
  });
  it('該当しないもの', () => {
    expect(matchShortcut(k('s', { ctrlKey: true }))).toBeNull(); // Ctrl+S はブラウザに任せる
    expect(matchShortcut(k('d'))).toBeNull();
    expect(matchShortcut(k('s', { altKey: true }))).toBeNull();
    expect(matchShortcut(k('S', { shiftKey: true }))).toBeNull();
    expect(matchShortcut(k('a'))).toBeNull();
    expect(matchShortcut(k('s', { isComposing: true }))).toBeNull();
  });
  it('入力欄フォーカス中は無効', () => {
    expect(isEditableTarget({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isEditableTarget({ tagName: 'INPUT', type: 'text' })).toBe(true);
    expect(isEditableTarget({ tagName: 'INPUT', type: 'range' })).toBe(true);
    expect(isEditableTarget({ tagName: 'SELECT' })).toBe(true);
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: 'INPUT', type: 'checkbox' })).toBe(false);
    expect(isEditableTarget({ tagName: 'BUTTON' })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(resolveShortcut(k('s'), { tagName: 'TEXTAREA' })).toBeNull();
    expect(resolveShortcut(k(' '), { tagName: 'INPUT', type: 'text' })).toBeNull();
    expect(resolveShortcut(k(' '), { tagName: 'INPUT', type: 'checkbox' })).toBeNull();
    expect(resolveShortcut(k('s'), { tagName: 'INPUT', type: 'checkbox' })).toBe('split');
    expect(resolveShortcut(k(' '), { tagName: 'BUTTON' })).toBe('togglePlay');
    expect(resolveShortcut(k('z', { ctrlKey: true }), { tagName: 'BODY' })).toBe('undo');
  });
});

const support = (video: Partial<Record<'avc' | 'hevc' | 'av1' | 'vp9', boolean>>, aac: boolean, opus: boolean): CodecSupport => ({
  video: (['avc', 'hevc', 'av1', 'vp9'] as const).map((c) => ({ codec: c, label: c, ok: !!video[c] })),
  audio: [{ codec: 'aac', ok: aac }, { codec: 'opus', ok: opus }],
});

describe('exportSettings', () => {
  it('偶数化', () => {
    expect(even(853.3)).toBe(854);
    expect(even(1)).toBe(2);
  });
  it('解像度プリセットは短辺', () => {
    expect(exportSize(1920, 1080, 'project')).toEqual({ width: 1920, height: 1080 });
    expect(exportSize(1920, 1080, 720)).toEqual({ width: 1280, height: 720 });
    expect(exportSize(1920, 1080, 480)).toEqual({ width: 854, height: 480 });
    expect(exportSize(1080, 1920, 720)).toEqual({ width: 720, height: 1280 });
    expect(exportSize(1080, 1080, 480)).toEqual({ width: 480, height: 480 });
    expect(exportSize(1921, 1081, 'project')).toEqual({ width: 1922, height: 1082 });
    expect(isUpscale(1280, 720, 1080)).toBe(true);
    expect(isUpscale(1280, 720, 720)).toBe(false);
    expect(isUpscale(1280, 720, 'project')).toBe(false);
  });
  it('音声: AAC 不可なら Opus', () => {
    expect(defaultAudioCodec(support({ avc: true }, true, true))).toBe('aac');
    expect(defaultAudioCodec(support({ avc: true }, false, true))).toBe('opus');
    expect(defaultAudioCodec(support({ avc: true }, false, false))).toBeNull();
    expect(fixAudioCodec('aac', support({}, false, true))).toBe('opus');
    expect(fixAudioCodec(null, support({}, false, true))).toBeNull();
  });
  it('映像: avc 優先', () => {
    expect(defaultVideoCodec(support({ avc: true, vp9: true }, true, true))).toBe('avc');
    expect(defaultVideoCodec(support({ av1: true, vp9: true }, true, true))).toBe('vp9');
    expect(defaultVideoCodec(support({}, true, true))).toBeNull();
  });
  it('コンテナ: WebM は AV1/VP9 + Opus/なし', () => {
    expect(allowedContainers('avc', 'aac')).toEqual(['mp4']);
    expect(allowedContainers('vp9', 'opus')).toEqual(['mp4', 'webm']);
    expect(allowedContainers('av1', null)).toEqual(['mp4', 'webm']);
    expect(allowedContainers('av1', 'aac')).toEqual(['mp4']);
    expect(fixContainer('webm', 'avc', 'opus')).toBe('mp4');
    expect(fixContainer('webm', 'vp9', 'opus')).toBe('webm');
  });
  it('ファイル名と残り時間', () => {
    expect(exportFileName('旅行/2024: 夏', 'mp4')).toBe('旅行_2024_ 夏.mp4');
    expect(exportFileName('  ', 'webm')).toBe('video.webm');
    expect(formatEta(null)).toContain('計算中');
    expect(formatEta(5.2)).toBe('残り約 6 秒');
    expect(formatEta(125)).toBe('残り約 2 分 5 秒');
  });
});

describe('gesture', () => {
  it('マウスは少し動けばドラッグ', () => {
    expect(classifyGesture('mouse', 0, 1, 0)).toBe('pending');
    expect(classifyGesture('mouse', 0, 5, 0)).toBe('drag');
  });
  it('タッチは長押し 300ms でドラッグ、その前に動けばスクロール', () => {
    expect(classifyGesture('touch', 100, 2, 0)).toBe('pending');
    expect(classifyGesture('touch', 100, 30, 0)).toBe('scroll');
    expect(classifyGesture('touch', 300, 0, 0)).toBe('drag');
  });
  it('ダブルタップ', () => {
    expect(isDoubleTap(null, { t: 0, x: 0, y: 0 })).toBe(false);
    expect(isDoubleTap({ t: 0, x: 0, y: 0 }, { t: 200, x: 5, y: 5 })).toBe(true);
    expect(isDoubleTap({ t: 0, x: 0, y: 0 }, { t: 500, x: 0, y: 0 })).toBe(false);
    expect(isDoubleTap({ t: 0, x: 0, y: 0 }, { t: 100, x: 100, y: 0 })).toBe(false);
  });
  it('端の自動スクロール', () => {
    expect(edgeScrollDelta(500, 0, 1000)).toBe(0);
    expect(edgeScrollDelta(0, 0, 1000)).toBeLessThan(0);
    expect(edgeScrollDelta(1000, 0, 1000)).toBeGreaterThan(0);
  });
  it('ハンドル幅: タッチは 24px 以上（クリップが十分広いとき）', () => {
    expect(handleWidth(200, true)).toBe(24);
    expect(handleWidth(200, false)).toBe(10);
    expect(handleWidth(30, true)).toBe(10);
  });
});

describe('timelineOps', () => {
  const starts = [0, 10, 18];
  const durs = [10, 8, 6];
  it('挿入位置', () => {
    expect(insertionIndex(starts, durs, -1)).toBe(0);
    expect(insertionIndex(starts, durs, 4)).toBe(0);
    expect(insertionIndex(starts, durs, 6)).toBe(1);
    expect(insertionIndex(starts, durs, 15)).toBe(2);
    expect(insertionIndex(starts, durs, 100)).toBe(3);
    expect(insertionIndex([], [], 5)).toBe(0);
  });
  it('moveClip の toIndex', () => {
    expect(moveTarget(0, 0)).toBeNull();
    expect(moveTarget(0, 1)).toBeNull();
    expect(moveTarget(0, 2)).toBe(1);
    expect(moveTarget(0, 3)).toBe(2);
    expect(moveTarget(2, 0)).toBe(0);
    expect(moveTarget(2, 2)).toBeNull();
    expect(moveTarget(2, 3)).toBeNull();
  });
  it('挿入インジケータの位置', () => {
    expect(insertionPosition(starts, durs, 0)).toBe(0);
    expect(insertionPosition(starts, durs, 1)).toBe(10);
    expect(insertionPosition(starts, durs, 3)).toBe(24);
    // 重なりあり: 前の終端 12 と次の開始 10 の中間
    expect(insertionPosition([0, 10], [12, 5], 1)).toBe(11);
  });
  it('トリム（速度を考慮）', () => {
    const c = { inUs: S, outUs: 5 * S, speed: 2 };
    expect(trimEdges(c, 'left', 500_000, 10 * S)).toEqual({ inUs: 2 * S });
    expect(trimEdges(c, 'left', -S, 10 * S)).toEqual({ inUs: 0 });
    expect(trimEdges(c, 'right', S, 10 * S)).toEqual({ outUs: 7 * S });
    expect(trimEdges(c, 'right', 10 * S, 10 * S)).toEqual({ outUs: 10 * S });
    expect(trimEdges(c, 'right', -10 * S, 10 * S)).toEqual({ outUs: S });
  });
  it('右端トリムの吸着', () => {
    expect(snapTrimDelta(5 * S, 950_000, [6 * S], 80_000)).toBe(S);
    expect(snapTrimDelta(5 * S, 500_000, [6 * S], 80_000)).toBe(500_000);
  });
  it('字幕の移動・長さ変更', () => {
    const sub = { startUs: 2 * S, durationUs: 3 * S };
    expect(dragSubtitle(sub, 'move', 960_000, [3 * S], 80_000)).toEqual({ startUs: 3 * S, durationUs: 3 * S, snappedTo: 3 * S });
    expect(dragSubtitle(sub, 'move', -10 * S, [], 80_000).startUs).toBe(0);
    expect(dragSubtitle(sub, 'end', S, [], 80_000)).toEqual({ startUs: 2 * S, durationUs: 4 * S, snappedTo: null });
    expect(dragSubtitle(sub, 'end', -10 * S, [], 80_000).durationUs).toBe(100_000);
    expect(dragSubtitle(sub, 'start', S, [], 80_000)).toEqual({ startUs: 3 * S, durationUs: 2 * S, snappedTo: null });
    expect(dragSubtitle(sub, 'start', 10 * S, [], 80_000)).toEqual({ startUs: 4_900_000, durationUs: 100_000, snappedTo: null });
    expect(dragSubtitle(sub, 'start', -1_030_000, [S], 80_000).startUs).toBe(S);
  });
  it('字幕の段分け', () => {
    const r = subtitleLanes([
      { startUs: 0, durationUs: 3 },
      { startUs: 1, durationUs: 3 },
      { startUs: 3, durationUs: 1 },
      { startUs: 10, durationUs: 1 },
    ]);
    expect(r.lanes).toEqual([0, 1, 0, 0]);
    expect(r.count).toBe(2);
    expect(subtitleLanes([]).count).toBe(1);
  });
  it('フィルムストリップのソース時刻', () => {
    const r = filmstripTimes({ inUs: 0, outUs: 10 * S, speed: 1 }, 1000, 100, 100);
    expect(r.srcUs.length).toBe(10);
    expect(r.step).toBe(S);
    expect(r.srcUs[0]).toBe(S); // 0.5s → 1s 格子に丸め
    expect(r.srcUs.every((t) => t >= 0 && t < 10 * S)).toBe(true);
    expect(filmstripTimes({ inUs: 0, outUs: S, speed: 1 }, 0, 100, 100).srcUs).toEqual([]);
    expect(filmstripTimes({ inUs: 0, outUs: 100 * S, speed: 1 }, 100000, 10, 100, 50).srcUs.length).toBe(50);
    expect(niceStep(10)).toBe(33_333);
    expect(niceStep(700_000)).toBe(500_000);
  });
});

describe('effects', () => {
  it('設定と取り除き', () => {
    let e = setEffect([], 'brightness', 1.2);
    expect(e).toEqual([{ type: 'brightness', value: 1.2 }]);
    e = setEffect(e, 'blur', 4);
    expect(e[1]).toEqual({ type: 'blur', px: 4 });
    expect(effectValue(e, 'blur')).toBe(4);
    expect(effectValue(e, 'sepia')).toBe(0);
    e = setEffect(e, 'brightness', 1);
    expect(e).toEqual([{ type: 'blur', px: 4 }]);
    expect(hasActiveEffects(e)).toBe(true);
    expect(hasActiveEffects([{ type: 'contrast', value: 1 }])).toBe(false);
    expect(setEffect([], 'grayscale', 5)).toEqual([{ type: 'grayscale', value: 1 }]);
  });
});
