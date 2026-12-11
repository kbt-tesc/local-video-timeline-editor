// サービス（platform / media / compositor / player / exporter）の生成と保持。
// プレイヤーは store.playheadUs と store.project を自分で監視する（createPlayer の実装）ので、ここでは結線しない。
import { signal } from '@preact/signals';
import type { Caps, Compositor, Exporter, MediaService, Platform, Player } from '../engine/interfaces';
import { createExporter } from '../export';
import { createMediaService } from '../media';
import { createPlayer } from '../playback';
import { createPlatform } from '../platform';
import { createCompositor } from '../render';
import { store } from '../state/store';

export interface Services {
  platform: Platform;
  media: MediaService;
  compositor: Compositor;
  player: Player;
  exporter: Exporter;
  caps: Caps;
}

export interface BootError {
  kind: 'insecure' | 'webcodecs' | 'init';
  title: string;
  detail: string;
}

export const services = signal<Services | null>(null);
export const bootError = signal<BootError | null>(null);

let current: Services | null = null;

/** 起動後に使う。起動前に呼ぶと例外 */
export function svc(): Services {
  if (!current) throw new Error('サービスが初期化されていません');
  return current;
}

export function hasServices(): boolean {
  return current !== null;
}

/** caps を見て起動できない理由を返す（起動できるなら null） */
export function capsProblem(caps: Pick<Caps, 'secureContext' | 'webCodecs'>): BootError | null {
  if (!caps.secureContext) {
    return {
      kind: 'insecure',
      title: '安全な接続で開いてください',
      detail:
        'このツールは動画の読み書きにブラウザの WebCodecs を使うため、https:// または file:// で開く必要があります。' +
        'http:// のアドレスや一部の埋め込み表示では動作しません。',
    };
  }
  if (!caps.webCodecs) {
    return {
      kind: 'webcodecs',
      title: 'このブラウザは動画の処理（WebCodecs）に対応していません',
      detail: '最新の Google Chrome または Microsoft Edge（パソコン版・Android 版）でお試しください。Safari・Firefox では一部の機能が使えない場合があります。',
    };
  }
  return null;
}

/** サービスを生成して保持。失敗時は bootError を立てて null */
export async function initServices(): Promise<Services | null> {
  if (current) return current;
  let platform: Platform;
  try {
    platform = await createPlatform();
  } catch (e) {
    bootError.value = { kind: 'init', title: '起動に失敗しました', detail: errorText(e) };
    return null;
  }
  const problem = capsProblem(platform.caps);
  if (problem) {
    bootError.value = problem;
    return null;
  }
  try {
    const media = createMediaService();
    // blur の半径はプロジェクト解像度基準（spec 1章）。プレビュー・書き出しの解像度に合わせて縮尺する
    const compositor = createCompositor({ projectHeight: () => store.project.peek().height });
    const player = createPlayer({ store, media, compositor });
    const exporter = createExporter({ media, compositor });
    current = { platform, media, compositor, player, exporter, caps: platform.caps };
  } catch (e) {
    bootError.value = { kind: 'init', title: '起動に失敗しました', detail: errorText(e) };
    return null;
  }
  services.value = current;
  return current;
}

export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message || e.name;
  return String(e);
}
