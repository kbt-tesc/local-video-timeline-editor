# ローカル動画編集ツール 仕様書と実装計画（v0.1）

## 0. 結論
- **形態**: TypeScript + Vite の静的 Web アプリ。vite-plugin-singlefile で `index.html` 1 枚にまとめ、file:// で開いても、claude.ai のアーティファクトとして開いても動く。保存・永続化・ワーカーは `platform/` 層で差し替え可能。
- **コーデック処理**: WebCodecs + mediabunny（バージョン固定）。デコード・エンコードは端末任せ。起動時に `canDecode` / `canEncodeVideo` で判定。
- **合成**: Canvas 2D（`ctx.filter` + drawImage）。`Compositor` インターフェースの裏に隠し、必要なら WebGL2 実装に差し替え。
- **タイムライン**: メイン映像トラック 1 本・磁石式（リップル）。音声は映像クリップに付随。字幕トラック 1 本・自由配置。トランジションはクリップ同士を重ねる方式。
- **UI**: Preact + @preact/signals。タイムラインは DOM + Pointer Events で自前実装。プレビューと書き出しは同じ純関数 `resolveFrame()` と同じ Compositor を通す。

### 前提の評価
- **file://**: Chrome では file:// はセキュアコンテキスト扱いで WebCodecs が使える見込み（E2E 冒頭で `isSecureContext` と `VideoEncoder` を確認）。動的 import は CORS で失敗するので `inlineDynamicImports`。ワーカーは `?worker&inline`。IndexedDB/OPFS は file:// 共通オリジン扱い（要確認）。
- **アーティファクト**: sandbox iframe でオリジンは opaque 想定。IndexedDB・OPFS・`showSaveFilePicker` は使えない前提。保存は downloads ケイパビリティ経由、永続化はメモリ + JSON 書き出し/読み込み。blob ワーカーが CSP で禁止される可能性があるので書き出しはメインスレッドでも動くようにする。
- **mediabunny**: MPL-2.0。ライセンス表示を残して同梱。1.66.5 に固定。API 名は導入時に確認。
- **Canvas 2D と WebGL2**: 効果 6 種・ワイプ・スライド・字幕は Canvas 2D で可能。`blur()` は重いのでプレビュー中は半径と解像度を下げる。

---

## 1. データモデル

時間の単位は**整数マイクロ秒（µs）**。mediabunny（秒）とは境界で変換。

```ts
type Us = number; // 整数マイクロ秒

interface Project {
  id: string; name: string; version: 1;
  width: number; height: number; fps: number;
  background: '#000000';
  assets: MediaAsset[];
  mainTrack: VideoTrack;
  subtitleTrack: SubtitleTrack;
  subtitleDefaults: SubtitleStyle;
  rippleSubtitles: boolean;   // 既定 true
}

interface MediaAsset {
  id: string; name: string; size: number; lastModified: number;
  durationUs: Us; width: number; height: number; rotation: 0|90|180|270;
  fps: number; videoCodec: string; audioCodec?: string; hasAudio: boolean;
  decodable: boolean;
}

interface VideoTrack { clips: Clip[] }

interface Clip {
  id: string; assetId: string;
  inUs: Us; outUs: Us;
  speed: number;                // 0.25〜4.0
  volume: number;               // 0〜2
  muted: boolean;
  fit: 'contain' | 'cover';
  effects: Effect[];
  fadeInUs: Us; fadeOutUs: Us;
  transitionToNext?: Transition;
  transform: { scale: number; x: number; y: number }; // 既定 {1,0,0}
  crop: { l: number; t: number; r: number; b: number }; // 既定 すべて 0
}

type Effect =
  | { type: 'brightness' | 'contrast' | 'saturate'; value: number }
  | { type: 'grayscale' | 'sepia'; value: number }
  | { type: 'blur'; px: number };

interface Transition {
  type: 'crossfade' | 'dipToBlack' | 'wipe' | 'slide';
  durationUs: Us;
  direction?: 'left' | 'right' | 'up' | 'down';
}

interface SubtitleTrack { items: Subtitle[] }
interface Subtitle {
  id: string; text: string;
  startUs: Us; durationUs: Us;
  style?: Partial<SubtitleStyle>;
}
interface SubtitleStyle {
  fontSize: number;    // 出力の高さに対する比率
  color: string; strokeColor: string; strokeWidth: number; // strokeWidth は fontSize 比
  x: number; y: number; // 文字ブロック中心（0〜1）。既定 x 0.5 / y 0.88
  align: 'left' | 'center' | 'right';
  fontFamily: string;
  bgOpacity: number;
}
```

### 配置（`transform`）とトリミング（`crop`）
- `transform.scale`: fit（contain/cover）後の大きさに対する倍率。0.1〜8。
- fit はプロパティから直接は選ばない（古いプロジェクトの cover はそのまま描く）。プロパティの「表示」には便利ボタンが 2 つ: 「中央に揃える」（拡大率はそのまま、トリミング後に見えている部分の中心を画面中央へ）と「画面にフィット」（fit を contain にし、見えている部分がはみ出さない最大の拡大率にして中央へ）。計算は `placeVisible`（ui/logic/transformGesture.ts）。
- `transform.x / y`: 映像の中心のずれ（出力の幅・高さに対する比率。0 = 中央）。−2〜2。
- `crop.l / t / r / b`: 表示（回転後）フレームの各辺を隠す比率。各 0 以上、`l+r ≤ 0.95`、`t+b ≤ 0.95`。隠すだけで拡大はしない。
- 古い保存データで欠けていれば `normalizeProject` が既定値を補う。分割・複製では両方のクリップが同じ値を持つ。

### タイムライン位置（`layout(track)`）
- `dur(c) = round((c.outUs - c.inUs) / c.speed)`
- `start[0] = 0`、`start[i+1] = start[i] + dur(c_i) - (c_i.transitionToNext?.durationUs ?? 0)`
- 制約: `trans.d <= min(dur(A), dur(B)) * 0.5`、`fadeIn + fadeOut <= dur`。違反は確定時に丸める。
- `src(t) = c.inUs + (t - start[i]) * c.speed`

### 編集操作（純関数）
- **複製**: `index+1` に挿入。元の `transitionToNext` は複製側へ移し、元と複製の間はトランジションなし。後続は自動でずれる（リップル）。`rippleSubtitles` なら挿入点以降の字幕も `dur(copy)` ずらす。
- **分割**: `s = src(t)` で 2 分割。左は `out=s, fadeOut=0, transition なし`。右は `in=s, fadeIn=0`、元のトランジションを引き継ぐ。重なり区間内では分割不可。
- **削除**: リップル削除。前クリップの `transitionToNext` を消す。字幕は `-dur` ずらす。
- **トリム**: `inUs` / `outUs` を変更。後続がずれる。
- **並べ替え**: ドラッグで挿入。動かしたクリップと前クリップのトランジションは消す。

## 2. トラック構成と割り切り
- 映像はメイントラック 1 本（磁石式）。オーバーレイなし。
- 音声は映像クリップに付随（音量・ミュート・フェード）。
- 字幕は 1 本・自由配置（後勝ちで上に描く）。

## 3. 描画計画（`resolveFrame`）

```ts
interface RenderPlan { layers: Layer[]; subtitles: ResolvedSubtitle[] }
interface Layer {
  clipId: string; assetId: string; srcUs: Us;
  alpha: number; blackOverlay: number;
  offset: { x: number; y: number };
  clipRect?: { x0: number; x1: number; y0: number; y1: number };
  effects: Effect[]; fit: Clip['fit']; rotation: number;
  transform?: Clip['transform']; crop?: Clip['crop']; // クリップからコピー
}
function resolveFrame(p: Project, tUs: Us): RenderPlan;
function resolveAudioGains(p: Project): GainEnvelope[];
```

| 種類 | 映像 | 音声 |
|---|---|---|
| crossfade | A α=1、その上に B α=p | gA = cos(pπ/2)、gB = sin(pπ/2) |
| dipToBlack | p<0.5: A に黒 2p。p≥0.5: B に黒 2(1−p) | A = max(0,1−2p)、B = max(0,2p−1) |
| wipe | A を描き、`x ∈ [0, pW]` だけ B | crossfade と同じ |
| slide | A を x=−pW、B を x=(1−p)W | crossfade と同じ |

- フェード: `fade = min(1, (t−start)/fadeIn, (end−t)/fadeOut)`。映像は α、音声は gain に掛ける。
- 配置: `layerRects(fw, fh, W, H, layer)`。`full` = fitRect を `scale` 倍（自身の中心基準）し、中心を `(W/2 + x·W, H/2 + y·H)`（＋slide の offset）へ。`visible` = `full` から crop の比率分を除いた矩形。描画は `full` に drawImage し、`visible` で clip（wipe の clipRect と重ねがけ）。dipToBlack の黒は従来どおり全面。プレビューと書き出しで同じ処理。
- 効果: `ctx.filter` に連結して drawImage。

## 4. プレビュー再生
- mediabunny: `Input({ source: new BlobSource(file), formats: ALL_FORMATS })`、`VideoSampleSink`（`getSample` / `samples` / `samplesAtTimestamps`）、`CanvasSink`（サムネ）、`AudioBufferSink`。sample は使用後すぐ `close()`。
- シーク: 後勝ち、rAF で間引き。
- 連続再生: 時計は `AudioContext.currentTime`。クリップごとに FrameStream で 3〜5 フレーム先読み。遅れ 200ms 超で作り直し。次クリップは 1.5 秒前に準備。同時デコーダ最大 3。
- 音声: 250ms ごとに 2 秒先まで予約。`renderClipAudio`（変速・ゲイン適用済みの 48kHz PCM）を `AudioBufferSourceNode(playbackRate=1)` で再生。
- 変速時の音声は既定で**音の高さを保つ**（WSOLA、クリップごとに切替可。オフにすると高さも変わる）。プレビュー・書き出しで同じ処理。

## 5. 字幕
- 再生ヘッド位置に既定 3 秒で追加（T）。textarea で編集。
- タイムライン上でドラッグ・トリム。サイズ・色・縁取り・背景・揃え。
- プレビュー上でドラッグして位置調整（中央吸着）。クリップの枠より字幕の当たり判定を優先。
- strokeText → fillText、行高 1.25、システムフォントのみ。
- SRT 読み込み/書き出し（CRLF・BOM 対応）。書き出し動画に焼き込み。

## 6. 書き出し
1. 解像度（プロジェクト / 1080p / 720p / 480p）、fps、画質、コーデック（`canEncodeVideo` が true のもの）、音声 AAC（不可なら Opus）。
2. `Output` + `Mp4OutputFormat` + `VideoSampleSource` + `AudioBufferSource`。映像は毎フレーム、描いたキャンバスから `VideoSample` を作って渡す（src/export/frames.ts）。Android の Chrome ではキャンバスから直接作ったフレームをハードウェアエンコーダーに渡すと真っ黒になることがあるため、Android ではキャンバス（willReadFrequently）の画素を読み出し、I420（BT.709・リミテッドレンジ）に変換したメモリ上のデータから作る。`globalThis.__exportReadback = true / false` で切り替えて試せる。
   - **書き出し前の確認**（src/export/diagnose.ts）: 端末によって映像が真っ黒になる問題を避けるため、書き出しの前に次を試して、映像が残る方法を選ぶ。
     - エンコードの確認: 模様を描いたキャンバスを 4 コマだけエンコードし、できたファイルをデコードし直して明るさを測る。キャンバスの渡し方（直接 / 画素読み出し）とエンコーダーの指定（自動 / ソフトウェア）の組み合わせを順に試す。
     - 素材の確認: 最初の動画クリップの真ん中の 1 コマを、取り出し方（標準 / 順にデコード / 画素コピー / ソフトウェアデコード＋画素コピー）を変えて描き、エンコーダーに渡す絵の明るさを測る。
     - 書き出し中も約 2 秒ごとに、エンコーダーに渡す絵が真っ黒でないか確かめる。
     - 結果は書き出し画面の「診断情報」に出し、コピーできる。真っ黒の疑いがあるときは知らせて、互換モードを勧める。
   - **互換モード**: 確認を省き、ソフトウェアデコード＋画素コピー、ソフトウェアエンコードを優先して書き出す（遅いが確実）。
3. フレームループ: クリップごとに `samplesAtTimestamps`、`resolveFrame` で合成、`await canvasSource.add(t, 1/fps)`。
4. 音声: 30 秒ごとに `OfflineAudioContext` でミックスし `AudioBufferSource.add()`。
5. 進捗・キャンセル（AbortController → `output.cancel()`）。
6. 出力先: showSaveFilePicker + StreamTarget / OPFS / BufferTarget + downloads。
7. ワーカー実行、不可ならメインスレッド。

## 7. UI
- デスクトップ: ヘッダー / メディア一覧・プレビュー・プロパティ / タイムライン。
- モバイル: プレビュー → 再生操作 → タイムライン、下部タブ（メディア / 編集 / 字幕 / 書き出し）。長押しドラッグ、ピンチズーム、ハンドル 24px 以上。

### プレビュー上のクリップ操作（移動・拡大縮小・トリミング）
- 停止中、選択中のクリップがその時刻に見えていれば、見えている部分（visible をプレビュー枠内に収めた矩形）に枠を出す。映像をクリック/タップするとそのクリップを選ぶ。
- 道具は `transformTool`（uiState）: 「移動・拡大縮小」（transform）と「トリミング」（crop）の 2 つ。切り替えはデスクトップは再生操作の右、モバイルはプレビューの下（クリップ選択中のみ）。
- マウス: 移動・拡大縮小の道具で、枠内ドラッグ = 移動（中心を中央に吸着）、辺のつまみ（4 辺）と、枠が 96px 以上なら四隅。等倍率で、反対側の辺・角を固定。ホイールでカーソル位置基準の拡大縮小（止まって 0.4 秒で確定）。トリミング = 辺はその辺、角は 2 辺。隠れた部分は点線で表示。
- タッチ: 移動・拡大縮小の道具では、編集領域（`.preview-stage`、映像の外の余白も含む）のどこでも 2 本指で操作できる。2 本指をそろえて動かすと移動、指の間隔が 8% を超えて変わると拡大縮小（`pinchScale`、境目で倍率は飛ばない。開始時の中点基準で、中点の移動に追従）。映像を 1 本指でドラッグしても移動、つまみで拡大縮小。映像の外を 1 本指で押しただけでは何も動かない。トリミングはつまみ（当たり 44px 四方以上、四隅は枠 132px 以上のとき）。
- 1 回のドラッグ/ピンチ = 1 回の Undo（`preview` → `commitPreview`、名前は「移動」「拡大縮小」「トリミング」）。Esc・pointercancel で取り消し。
- 計算は `ui/logic/transformGesture.ts`（純関数）。プロパティにも 拡大率・位置 X/Y・トリミング 上下左右 とリセットを置く。

| 操作 | キー |
|---|---|
| 再生/停止 | Space |
| 1 フレーム / 1 秒移動 | ← → / Shift+← → |
| 分割 | S |
| 複製 | Ctrl/⌘+D |
| 削除 | Delete / Backspace |
| 元に戻す / やり直し | Ctrl/⌘+Z / Ctrl/⌘+Shift+Z, Ctrl+Y |
| 字幕追加 | T |
| 拡大 / 縮小 | + / − |
| 先頭 / 末尾 | Home / End |

Undo/Redo は確定ごとのスナップショット（最大 100）。

## 8. プロジェクト保存
- IndexedDB に JSON（1 秒後に自動保存）。
- 動画本体は FileSystemFileHandle を保存（Chrome デスクトップ）、それ以外は名前・サイズ・更新日時で再リンク。
- 永続化不可環境は JSON 書き出し/読み込み。

## 9. ブラウザ・OS 別の注意
- Chrome/Edge デスクトップ: H.264 可。AV1 デコード可・エンコードは遅い。HEVC は OS/GPU 次第（Linux はほぼ不可）。AAC エンコードは Linux で不可のことあり。
- Android Chrome: MediaCodec 次第。デコーダ数に上限。
- Safari/Firefox: ベストエフォート。
- HDR は SDR として表示（トーンマッピングなし）。

## 10〜13
実装単位（U0 model / U1 media / U2 render / U3 playback / U4 export / U5 ui+state / U6 platform / U7 tests）、テスト（Vitest + ffmpeg 生成素材 + Playwright Chrome）、リスクと割り切り（多段トラック・BGM・キーフレーム・波形・プロキシは第 1 段階では作らない）。
