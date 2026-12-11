import type { MediaAsset } from '../model';
import { store } from '../state/store';
import { grantPendingHandles, pickAndAddFiles, placeAsset, relinkMany, relinkOne } from '../app/actions';
import { hasServices, svc } from '../app/services';
import { importing, linkRev, pendingHandles, posters } from '../app/uiState';
import { Icon } from './icons';
import { formatTime } from './logic/time';

export const ASSET_MIME = 'application/x-video-editor-asset';

function codecLabel(a: MediaAsset): string {
  const v = a.videoCodec.split('.')[0];
  const map: Record<string, string> = { avc1: 'H.264', avc3: 'H.264', hvc1: 'HEVC', hev1: 'HEVC', av01: 'AV1', vp09: 'VP9', vp8: 'VP8' };
  const vl = map[v] ?? v.toUpperCase();
  const au = a.audioCodec ? a.audioCodec.split('.')[0] : null;
  const amap: Record<string, string> = { 'mp4a': 'AAC', opus: 'Opus', vorbis: 'Vorbis', mp3: 'MP3' };
  return au ? `${vl} / ${amap[au] ?? au}` : `${vl} / 音声なし`;
}

export function MediaPanel() {
  const p = store.project.value;
  void linkRev.value;
  const media = hasServices() ? svc().media : null;
  const unlinked = p.assets.filter((a) => media && !media.has(a.id));
  const pending = pendingHandles.value;
  const loading = importing.value;
  const usage = new Map<string, number>();
  for (const c of p.mainTrack.clips) usage.set(c.assetId, (usage.get(c.assetId) ?? 0) + 1);

  return (
    <div class="media-panel">
      <div class="panel-head">
        <h2>メディア</h2>
        <button type="button" class="btn primary small" data-testid="add-video" onClick={() => pickAndAddFiles()}>
          <Icon name="plus" size={16} /> 動画を追加
        </button>
      </div>

      {pending.length > 0 && (
        <div class="notice">
          <p>前回のファイル {pending.length} 件へのアクセスを許可すると、自動で再リンクします。</p>
          <button type="button" class="btn small" onClick={grantPendingHandles}>
            <Icon name="link" size={16} /> アクセスを許可して再リンク
          </button>
        </div>
      )}
      {unlinked.length > 1 && (
        <div class="notice warn">
          <p>未リンクの素材が {unlinked.length} 件あります。元の動画ファイルを選ぶと、名前とサイズで照合して再リンクします。</p>
          <button type="button" class="btn small" onClick={relinkMany}>
            <Icon name="link" size={16} /> まとめて再リンク
          </button>
        </div>
      )}

      <ul class="asset-list" aria-label="素材の一覧">
        {p.assets.map((a) => {
          const linked = media ? media.has(a.id) : false;
          const poster = posters.value.get(a.id);
          const n = usage.get(a.id) ?? 0;
          return (
            <li
              data-testid="asset"
              data-asset-id={a.id}
              class={`asset${linked ? '' : ' unlinked'}${a.decodable ? '' : ' undecodable'}`}
              draggable={linked && a.decodable}
              onDragStart={(e) => {
                e.dataTransfer?.setData(ASSET_MIME, a.id);
                e.dataTransfer?.setData('text/plain', a.name);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
              }}
            >
              <button
                type="button"
                class="asset-main"
                title={a.decodable ? 'クリックでタイムラインの末尾に追加（ドラッグで好きな位置へ）' : 'このブラウザでは再生できません'}
                onClick={() => placeAsset(a.id)}
                disabled={!a.decodable}
              >
                <span class="asset-thumb">
                  {poster ? <img src={poster} alt="" loading="lazy" /> : <Icon name="film" size={24} />}
                  <span class="asset-dur">{formatTime(a.durationUs)}</span>
                </span>
                <span class="asset-info">
                  <span class="asset-name" title={a.name}>
                    {a.name}
                  </span>
                  <span class="asset-meta">
                    {codecLabel(a)} ・ {a.rotation === 90 || a.rotation === 270 ? `${a.height}×${a.width}` : `${a.width}×${a.height}`}
                  </span>
                  <span class="asset-badges">
                    {!a.decodable && <span class="badge badge-danger">再生不可</span>}
                    {!linked && <span class="badge badge-warn">未リンク</span>}
                    {n > 0 && <span class="badge">使用中 {n}</span>}
                  </span>
                </span>
              </button>
              {!linked && (
                <button type="button" class="btn small relink" onClick={() => relinkOne(a.id)}>
                  <Icon name="link" size={16} /> ファイルを再リンク
                </button>
              )}
            </li>
          );
        })}
        {loading.map((name) => (
          <li class="asset loading" aria-busy="true">
            <span class="asset-main">
              <span class="asset-thumb">
                <span class="spinner" />
              </span>
              <span class="asset-info">
                <span class="asset-name">{name}</span>
                <span class="asset-meta">読み込み中…</span>
              </span>
            </span>
          </li>
        ))}
      </ul>

      {p.assets.length === 0 && loading.length === 0 && (
        <div class="media-empty">
          <Icon name="upload" size={28} />
          <p>動画ファイルをここにドロップ、または「動画を追加」</p>
          <p class="muted small">MP4・MOV・WebM・MKV など。ファイルはこの端末から外に出ません。</p>
        </div>
      )}
    </div>
  );
}
