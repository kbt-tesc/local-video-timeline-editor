# mediabunny 1.66.5 実装メモ（プレビュー再生・書き出し）

対象: `mediabunny@1.66.5`（`node_modules/mediabunny/dist/mediabunny.d.ts` と `dist/modules/src/*.js` を読んで確認）。

確認の度合い（各項に付記）:
- **[実測]** Node 22 で実行して確認（`tests/spike/node-demux.mjs`）。デマックス・メタデータ・パケットコピーでの MP4/WebM 書き出し → ffprobe まで。
- **[ソース]** 型定義と実装 JS を読んで確認。
- **[未実測]** ブラウザ（WebCodecs）が必要なもの。`tests/spike/index.html` + `spike.ts` + `spike.spec.ts` に検証コードあり。このクラウド環境では Playwright のブラウザをダウンロードできなかったため（下記「Playwright」参照）、ブラウザ側の結果は未取得。ブラウザのある環境で `PW_NO_PREVIEW=1 npx playwright test --project=spike` を実行すると `tests/spike/out/result-*.json` に結果が出る。

---

## 0. いちばん大事な落とし穴（先に読む）

1. **同期 getter は deprecated**。`track.codec` / `displayWidth` / `rotation` / `numberOfChannels` などは非推奨で、メタデータが未ロードのフォーマットでは `'codec' is deprecated and not available synchronously…` を throw する。**必ず `await track.getCodec()` / `getDisplayWidth()` / `getRotation()` などの async 版を使う**。[ソース] (MP4 では偶然動くが当てにしない [実測])
2. **エンコード設定は `quality` が必須（Quality クラスのインスタンス）**。`bitrate` は deprecated（数値でも動くが）。`quality` と `bitrate` の同時指定は TypeError。音声も圧縮コーデックなら `quality` 必須。数値ビットレートは `new Quality({ bitrate: 128_000 })`。[ソース+実測]
3. **回転の向き**: mediabunny の `rotation` は**時計回り**。ffmpeg `-display_rotation 90`（反時計回り）で作った `rotated.mp4` は ffprobe では `rotation=90` だが **mediabunny は `getRotation() === 270`**、`getDisplayWidth/Height() = 180×320`、`getCodedWidth/Height() = 320×180`。[実測]
4. **AAC の先頭タイムスタンプは負**（プライミング）: `audioTrack.getFirstTimestamp() = -0.02133`（AAC 1024 サンプル）、Opus は `-0.0065`。動画は 0。音声を 0 秒起点で並べるときは負の部分を捨てる/オフセットする。[実測]
5. **VideoSample は必ず `close()`**（`using` も可: `Symbol.dispose` 実装あり）。`samplesAtTimestamps` に同じ時刻を重ねて渡すと**別オブジェクト（clone）**が返るので、それぞれ close が必要。[ソース]
6. WebM は **VP9 / AV1 / VP8 + Opus / Vorbis のみ**。H.264 を WebM に入れると `Codec 'avc' cannot be contained within WebM…` で throw。MP4 は avc/hevc/vp9/av1 + aac/opus など何でも可。[実測]
7. `Mp4OutputFormat` の `fastStart` は **boolean ではない**: `false | 'in-memory' | 'reserve' | 'fragmented'`。未指定なら BufferTarget のとき `'in-memory'`、それ以外は `false`（moov が末尾）。[ソース]

---

## 1. 入力（読み込み・メタデータ）

```ts
import { Input, BlobSource, ALL_FORMATS, type InputVideoTrack, type InputAudioTrack } from 'mediabunny';

const input = new Input({ source: new BlobSource(file /* File | Blob */), formats: ALL_FORMATS });
const v: InputVideoTrack | null = await input.getPrimaryVideoTrack();
const a: InputAudioTrack | null = await input.getPrimaryAudioTrack();   // 音声なし素材では null [実測]
const duration = await input.computeDuration();        // 秒。全トラックの最大終端。fixture = 3 [実測]
// 安い推定: await input.getDurationFromMetadata()  → number | null

if (v) {
  const codec  = await v.getCodec();                   // 'avc' | 'hevc' | 'av1' | 'vp9' | 'vp8' | 'prores' | null
  const codecStr = await v.getCodecParameterString();  // 'avc1.64000d', 'hvc1.1.6.L60.90', 'av01.0.00M.08'
  const dw = await v.getDisplayWidth(), dh = await v.getDisplayHeight();   // 回転適用後
  const cw = await v.getCodedWidth(),   ch = await v.getCodedHeight();     // 回転前
  const rot = await v.getRotation();                   // 0|90|180|270（時計回り）
  const ok  = await v.canDecode();                     // WebCodecs で decode 可能か（Node では常に false）
  const stats = await v.computePacketStats();          // { packetCount, averagePacketRate, averageBitrate }
  const fps = (await v.computeFrameRateMetrics()).bestGuessFrameRate;      // 30 [実測]
  // computeFrameRateMetrics は { underlyingFrameRate|null, bestGuessFrameRate, medianFrameRate, frameRateIsConstant, ... }
  // averagePacketRate も fps として使える（fixture では 30）
}
if (a) {
  await a.getCodec();            // 'aac' | 'opus' | ...
  await a.getSampleRate();       // 48000
  await a.getNumberOfChannels(); // 1（fixture はモノラル）
  await a.canDecode();
}
input.dispose();                 // 使い終わったら。進行中の sink 反復は InputDisposedError で止まる
```

fixture の実測メタデータ（Node）:

| file | video | coded | display | rotation | fps | audio | 音声 firstTs |
|---|---|---|---|---|---|---|---|
| h264_a.mp4 | avc `avc1.64000d` | 320×180 | 320×180 | 0 | 30 | aac 48k mono | -0.0213 |
| h264_b.mp4 | avc | 320×180 | 320×180 | 0 | 30 | aac | -0.0213 |
| hevc.mp4 | hevc `hvc1.1.6.L60.90` | 320×180 | 320×180 | 0 | 30 | aac | -0.0213 |
| av1.mp4 | av1 `av01.0.00M.08` | 320×180 | 320×180 | 0 | 30 | opus 48k mono | -0.0065 |
| rotated.mp4 | avc | 320×180 | **180×320** | **270** | 30 | aac | -0.0213 |
| noaudio.mp4 | avc | 320×180 | 320×180 | 0 | 30 | なし（`null`） | - |

全ファイル duration = 3、動画 90 パケット、先頭 0。

---

## 2. プレビュー: VideoSampleSink

```ts
import { VideoSampleSink, type VideoSample } from 'mediabunny';
const sink = new VideoSampleSink(v, { optimizeForLatency: true /* 任意 */, hardwareAcceleration: 'no-preference' });
```

| メソッド | 戻り値 | 挙動 |
|---|---|---|
| `getSample(t, opts?)` | `Promise<VideoSample \| null>` | **t 以下で開始する最後のフレーム**。t < 先頭フレーム時刻 → `null`。t が末尾より後 → **最後のフレーム**（null ではない）。[ソース: パケット側は Node で実測: getPacket(-0.1)=null、getPacket(99)=ts 2.9667 の最終パケット] |
| `samples(start?, end?, opts?)` | `AsyncGenerator<VideoSample>` | 表示順に連続デコード（先読みあり）。start は含む、end は含まない。連続再生向け。 |
| `samplesAtTimestamps(iter, opts?)` | `AsyncGenerator<VideoSample \| null>` | 各時刻に 1 個ずつ yield（**入力と同じ数・同じ順**）。単調増加なら各パケットを 1 回だけデコード。書き出しのフレームループ向け。iter は `Iterable` でも `AsyncIterable` でもよい（逐次 push できる）。 |

`samplesAtTimestamps` の細かい挙動 [ソース: `media-sink.js` mediaSamplesAtTimestamps]:
- **同じ時刻を重ねて渡す** → 同じフレームを `clone()` したものが個数分返る（最後の 1 個だけ原本）。**全部 close すること**。変速 0.5x など同一フレームが続くケースはこれで OK。
- 先頭フレームより前の時刻 → `null`。末尾より後 → 最後のフレーム。
- **時刻が戻る（減少）とデコーダを flush して直前キーフレームからやり直す**（動作はするが遅い）。クリップごとに別の iterator / sink を使い、各 iterator 内では単調増加にする。
- 中身は内部キューでバックプレッシャ（MAX_QUEUE_SIZE）。消費しないと先に進まない。途中でやめるときは `for await` を `break`（`return()` が呼ばれて後始末される）。

VideoSample [ソース]:
```ts
s.timestamp; s.duration;                 // 秒
s.displayWidth; s.displayHeight;         // 回転適用後
s.codedWidth; s.codedHeight; s.rotation; s.flip; s.format;
s.draw(ctx, dx, dy, dw?, dh?);           // 回転・反転メタデータを考慮して描画（2D / Offscreen 2D）
s.draw(ctx, sx, sy, sw, sh, dx, dy, dw?, dh?);
s.drawWithFit(ctx, { fit: 'contain' | 'cover' | 'fill', rotation?, flip?, crop? });  // キャンバス全体に中央配置
s.toVideoFrame();                        // 別途 close が必要な VideoFrame を返す
s.toCanvasImageSource();                 // 即座に使うこと（次の microtask で閉じられうる）
s.close();                               // または `using s = ...`
```
- `draw` / `drawWithFit` は**回転を自動適用**（doc に明記）。`draw(ctx, x, y, w, h)` の w/h は回転後（display）基準で指定する。
- 効果（明るさ等）は `ctx.filter = 'brightness(1.2)'` を設定してから `draw` すれば良い（Canvas 2D 標準）。
- 透明度（クロスフェード）は `ctx.globalAlpha`。

プレビュー用のおすすめ構成:
```ts
// シーク（単発）
const s = await sink.getSample(srcTime);
if (s) { s.draw(ctx, x, y, w, h); s.close(); }

// 連続再生（クリップ単位の先読みストリーム）
const it = sink.samples(srcStart, srcEnd)[Symbol.asyncIterator]();
// 3〜5 枚先読みしてキューに保持、AudioContext.currentTime に合わせて表示し、表示済みは close
// 作り直すときは await it.return?.() して残りを close
```

## 3. サムネイル: CanvasSink

```ts
import { CanvasSink } from 'mediabunny';
const cs = new CanvasSink(v, { width: 160 /* height 省略で縦横比維持 */, fit: 'contain', poolSize: 4 });
const w = await cs.getCanvas(t);         // WrappedCanvas | null = { canvas, timestamp, duration }
for await (const w of cs.canvasesAtTimestamps([0, 1, 2])) { /* w may be null */ }
// canvases(start, end) もあり
```
- `width`/`height` 省略時は **display サイズ**（回転適用後）。回転は既定でファイルのメタデータを適用（`rotation` オプションで上書き可）。`rotated.mp4` を `width: 90` で取ると 90×160 になるはず [ソース, 未実測]。
- DOM 上では `HTMLCanvasElement`、Worker では `OffscreenCanvas` を返す。
- `poolSize` > 0 だとキャンバスを使い回す（**受け取った canvas は次の取得で上書きされる** → すぐ `drawImage` / `toBlob` する）。
- `fit` は width と height を両方指定したときのみ意味がある。

## 4. 音声: AudioBufferSink

```ts
import { AudioBufferSink } from 'mediabunny';
const as = new AudioBufferSink(a);
for await (const { buffer, timestamp, duration } of as.buffers(start, end)) {
  // buffer: AudioBuffer（Web Audio の AudioBuffer。sampleRate はトラックのもの = 48000）
  // timestamp / duration: 秒。start より少し前から始まる buffer が来うる（パケット境界）
  const node = audioCtx.createBufferSource();
  node.buffer = buffer; node.playbackRate.value = speed;
  node.connect(gain);
  node.start(ctxStartTime + (timestamp - start) / speed);   // timestamp < start の場合は offset 引数で頭を切る
}
// getBuffer(t)、buffersAtTimestamps(iter) もあり
```
- 戻り値の型は `WrappedAudioBuffer = { buffer: AudioBuffer; timestamp: number; duration: number }` [ソース]。
- AAC は 1024 サンプル（約 21.3ms）単位。先頭は負のタイムスタンプ（-0.0213）[実測]。
- Opus トラックは pre-roll（`a.getPreRollDuration()`）を考慮して内部で前からデコードしてくれる [ソース]。

---

## 5. 書き出し

```ts
import {
  Output, Mp4OutputFormat, WebMOutputFormat, BufferTarget, StreamTarget,
  CanvasSource, AudioBufferSource, Quality, QUALITY_MEDIUM, QUALITY_HIGH,
  canEncodeVideo, canEncodeAudio, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from 'mediabunny';

const W = 1280, H = 720, FPS = 30;
const videoCodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'av1', 'vp9'], { width: W, height: H });
const audioCodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 });
// 個別に: await canEncodeVideo('avc', { width: W, height: H, frameRate: FPS }) → boolean

const canvas = new OffscreenCanvas(W, H);          // または HTMLCanvasElement
const ctx = canvas.getContext('2d')!;
const output = new Output({
  format: new Mp4OutputFormat({ fastStart: 'in-memory' }),   // BufferTarget なら省略しても 'in-memory'
  target: new BufferTarget(),
});
const videoSrc = new CanvasSource(canvas, {
  codec: videoCodec!,                 // 'avc' | 'hevc' | 'vp9' | 'av1' | 'vp8'
  quality: QUALITY_HIGH,              // または new Quality({ bitrate: 8_000_000 }) / new Quality('high')
  keyFrameInterval: 2,                // 秒（既定 2）
  // latencyMode: 'quality', hardwareAcceleration: 'no-preference', bitrateMode: 'variable',
  // sizeChangeBehavior: 'deny'(既定), onEncodedPacket, onEncoderConfig
});
output.addVideoTrack(videoSrc, { frameRate: FPS });   // frameRate 指定でタイムスタンプが格子にスナップ
const audioSrc = new AudioBufferSource({ codec: audioCodec!, quality: new Quality({ bitrate: 192_000 }) });
output.addAudioTrack(audioSrc);
await output.start();                 // トラック追加は start 前に全部

for (let i = 0; i < totalFrames; i++) {
  if (signal.aborted) { await output.cancel(); throw new DOMException('aborted', 'AbortError'); }
  drawFrame(ctx, i / FPS);            // resolveFrame で合成
  await videoSrc.add(i / FPS, 1 / FPS);   // 必ず await（バックプレッシャ）
}
// 音声: 区間ごとに OfflineAudioContext でミックスして順番に追加。最初の buffer が startTimestamp(既定0)、以降は直後に連結
await audioSrc.add(mixedAudioBuffer);
await output.finalize();
const bytes = new Uint8Array(output.target.buffer!);  // finalize 前は null
```

Quality: `QUALITY_VERY_LOW | QUALITY_LOW | QUALITY_MEDIUM | QUALITY_HIGH | QUALITY_VERY_HIGH`（定数）、
`new Quality('high')`、`new Quality({ quality: 'high', bitrateMode: 'constant' })`、`new Quality({ bitrate: 5e6 })`、`new Quality({ quantizer: 23 })`。
`quality` と `bitrate`/`quantizer` の混在は TypeError。[ソース]

`Output` API [ソース]:
- `addVideoTrack(src, { frameRate?, rotation?, ... })` / `addAudioTrack(src, meta?)` / `addSubtitleTrack`
- `start()` / `finalize()` / `cancel()`（エンコーダ解放、以後 add は失敗）/ `getMimeType()` / `state`: `'pending'|'started'|'canceled'|'finalizing'|'finalized'`
- **進捗**: Output にはコールバックが無い。フレームループの i / total で自前計算する。

ターゲット:
- `BufferTarget()` → `target.buffer: ArrayBuffer | null`。メモリに全部載る。
- `StreamTarget(writable: WritableStream<{ type: 'write'; data: Uint8Array; position: number }>, { chunked?, chunkSize? })`。
  `showSaveFilePicker()` → `await handle.createWritable()` の `FileSystemWritableFileStream` は `{type:'write', position, data}` をそのまま受け付けるので**直接渡せる**。この場合 `fastStart` は未指定だと `false`（moov 末尾、位置指定の書き戻しあり）。先頭 moov にしたければ `'fragmented'` か、メモリを使う `'in-memory'`。
- 他: `NullTarget`, `AppendOnlyStreamTarget`, `FilePathTarget`（Node 用）。

WebM: `new WebMOutputFormat({ minimumClusterDuration?, appendOnly? })` あり。コーデックは video `vp9|av1|vp8`、audio `opus|vorbis` のみ [実測]。MKV（`MkvOutputFormat`）なら avc も可。

パケットコピー（再エンコードなし）は `EncodedVideoPacketSource` / `EncodedAudioPacketSource` + `EncodedPacketSink(track).packets()` で可能。最初の `add(packet, { decoderConfig: await track.getDecoderConfig() })` に decoderConfig を渡す。Node で h264→MP4（90 frames, 3.000s）、av1+opus→WebM を ffprobe で確認 [実測]。編集ツールでは基本使わないが、無加工区間のスマートレンダリングに将来使える。

組み込みの `Conversion` クラス（トリム・リサイズ・コーデック変換の一括変換）もある。単一素材のトランスコード用で、タイムライン合成には使えない。

---

## 6. コーデック可否

| 項目 | ヘッドレス Chromium（Playwright 同梱 = Chrome for Testing）Linux の見込み | 根拠 |
|---|---|---|
| `isSecureContext` http://localhost | true | 仕様（localhost は potentially trustworthy） |
| `isSecureContext` file:// | true（Chrome） | Chrome の挙動。spike.spec.ts の 2 本目で検証 |
| VideoDecoder / VideoEncoder / AudioEncoder | あり | Chrome 94+ |
| decode avc / av1 / vp9 | 可（ソフトウェア: FFmpeg / dav1d / libvpx） | 未実測 |
| decode hevc | **不可の見込み**（Chrome の HEVC はハードウェアデコーダのみ。GPU なし Linux は false） | 未実測 |
| encode avc | 可の見込み（OpenH264 ソフトウェアエンコーダ） | 未実測 |
| encode hevc | **不可の見込み**（Windows/macOS のハードウェアのみ） | 未実測 |
| encode av1 / vp9 | 可（libaom / libvpx） | 未実測 |
| encode aac | **Linux では不可の見込み**（AAC エンコードは Windows/macOS 等のプラットフォームエンコーダ）→ Opus にフォールバック | 未実測 |
| encode opus | 可 | 未実測 |
| Node 22（参考） | `canEncodeVideo`/`canDecode`/`track.canDecode()` はすべて false（WebCodecs なし） | 実測 |

→ アプリは必ず `canEncodeVideo` / `getFirstEncodableAudioCodec` / `track.canDecode()` で実行時判定すること（仕様書 6章の通り）。HEVC 素材は「この環境では再生不可」と表示する UI が必要。E2E は h264/av1 素材と avc+opus 書き出しで組むのが安全。

---

## 7. テスト基盤

- 素材生成: `bash tests/fixtures/gen.sh` → `tests/fixtures/out/*.mp4`（Playwright の globalSetup が不足時に自動実行）。
- Node spike: `node tests/spike/node-demux.mjs`（ブラウザ不要。デマックスとパケットコピー書き出しの回帰確認）。
- ブラウザ spike: `PW_NO_PREVIEW=1 npx playwright test --project=spike`（Vite dev を 5179 で起動し `/tests/spike/index.html` を開く。結果は `tests/spike/out/result-*.json`、書き出しは ffprobe で 60 フレーム・h264 を検証）。
- E2E: `npx playwright test --project=e2e-preview`（`vite build && vite preview --port 4179`）/ `--project=e2e-file`（`file://dist/index.html`、`vite-plugin-singlefile` で単一 HTML 化されている前提）。
- ヘルパー（`tests/e2e/helpers.ts`）: `openApp(page, testInfo)`, `addFixtures(page, inputSelector, names)`, `addFixturesViaChooser`, `waitForLastExport`, `saveLastExport`, `ffprobe(file, {countFrames})`, `ffmpegDecodeCheck`, `sampleColor`, `probeLastExport`, `trackPageErrors`。
  アプリ側は書き出し完了時に **`window.__lastExport = new Uint8Array(buffer)`** を置くこと（テスト用フック。本番でも害はない）。
- ブラウザ選択: 既定は同梱 Chromium、`PW_CHANNEL=chrome` で Google Chrome、`PW_EXECUTABLE_PATH=/path/to/chrome` で任意バイナリ。起動フラグは `--autoplay-policy=no-user-gesture-required --use-angle=swiftshader --enable-unsafe-swiftshader --allow-file-access-from-files`。WebCodecs 自体に特別なフラグは不要。
- `tests/` は tsconfig の include に入っているが `@types/node` が無いため、Node 側の Playwright ファイル（helpers.ts / global-setup.ts / spike.spec.ts）は先頭に `// @ts-nocheck`。`@types/node` を入れられるなら外してよい。
