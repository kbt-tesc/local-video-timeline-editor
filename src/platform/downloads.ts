// claude.ai アーティファクトの downloads ケイパビリティ経由の保存。
import { isArtifact } from './caps';

type G = Record<string, any>;

const MESSAGES: Record<string, string> = {
  declined: '保存がキャンセルされました。',
  cancelled: '保存がキャンセルされました。',
  canceled: '保存がキャンセルされました。',
  too_large: 'ファイルが大きすぎてこの環境では保存できません。解像度や画質を下げて再度お試しください。',
  host_unavailable: '保存機能に接続できませんでした。しばらくしてから再度お試しください。',
  unavailable: '保存機能に接続できませんでした。しばらくしてから再度お試しください。',
  not_supported: 'この環境では保存できません。',
  unsupported: 'この環境では保存できません。',
  permission_denied: '保存が許可されませんでした。',
  rate_limited: '保存の回数が多すぎます。少し待ってから再度お試しください。',
  invalid_filename: 'ファイル名が不正なため保存できませんでした。',
  invalid_argument: '保存するデータが不正です。',
  timeout: '保存がタイムアウトしました。再度お試しください。',
};

/** DownloadsError などの例外を日本語メッセージに変換 */
export function downloadsErrorMessage(e: unknown): string {
  const code = typeof (e as any)?.code === 'string' ? ((e as any).code as string) : null;
  if (code && MESSAGES[code]) return MESSAGES[code];
  if ((e as any)?.name === 'AbortError') return MESSAGES.declined;
  const detail = code ?? ((e as any)?.message ? String((e as any).message) : '');
  return `保存に失敗しました${detail ? `（${detail}）` : ''}。`;
}

export class SaveError extends Error {
  constructor(message: string, readonly code: string | null, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'SaveError';
  }
}

export function toSaveError(e: unknown): SaveError {
  if (e instanceof SaveError) return e;
  const code = typeof (e as any)?.code === 'string' ? (e as any).code : null;
  return new SaveError(downloadsErrorMessage(e), code, { cause: e });
}

/** downloads を遅延取得して保存（claude.use は後から解決されるため保存時に取る） */
export async function saveViaDownloads(filename: string, data: Blob, g: G = globalThis): Promise<void> {
  let d: any;
  try {
    const claude = g.window?.claude ?? g.claude;
    d = await claude?.use?.('downloads');
  } catch (e) {
    throw toSaveError(e);
  }
  if (!d || typeof d.save !== 'function') throw new SaveError('この環境では保存できません', 'not_supported');
  try {
    await d.save({ filename, data });
  } catch (e) {
    throw toSaveError(e);
  }
}

export { isArtifact };
