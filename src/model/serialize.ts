// プロジェクトの JSON 保存/読み込み（spec 8章）。
import { normalizeProject } from './normalize';
import type { Project } from './types';

export const PROJECT_FORMAT = 'local-video-editor/project';
export const PROJECT_VERSION = 1;

export class ProjectFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectFormatError';
  }
}

export function serializeProject(p: Project, pretty = false): string {
  return JSON.stringify({ format: PROJECT_FORMAT, ...p }, null, pretty ? 2 : undefined);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * JSON 文字列（またはパース済みオブジェクト）から Project を復元。
 * version が 1 でない・形が壊れている場合は ProjectFormatError。値は normalizeProject で丸める。
 */
export function deserializeProject(input: string | unknown): Project {
  let data: unknown = input;
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input);
    } catch (e) {
      throw new ProjectFormatError(`JSON として読めません: ${(e as Error).message}`);
    }
  }
  if (!isObj(data)) throw new ProjectFormatError('プロジェクトの形式ではありません');
  if (data.version !== PROJECT_VERSION) {
    throw new ProjectFormatError(`未対応のバージョンです: ${String(data.version)}`);
  }
  if (typeof data.id !== 'string') throw new ProjectFormatError('id がありません');
  if (!Array.isArray(data.assets)) throw new ProjectFormatError('assets がありません');
  if (!isObj(data.mainTrack) || !Array.isArray(data.mainTrack.clips)) {
    throw new ProjectFormatError('mainTrack がありません');
  }
  const subs = isObj(data.subtitleTrack) && Array.isArray(data.subtitleTrack.items) ? data.subtitleTrack.items : [];
  const assetIds = new Set((data.assets as { id?: unknown }[]).map((a) => a?.id));
  for (const c of data.mainTrack.clips as Record<string, unknown>[]) {
    if (!isObj(c) || typeof c.id !== 'string' || typeof c.assetId !== 'string') {
      throw new ProjectFormatError('クリップの形式が不正です');
    }
    if (!assetIds.has(c.assetId)) throw new ProjectFormatError(`クリップ ${c.id} のアセットがありません`);
  }
  const { format: _f, ...rest } = data;
  const p = {
    ...rest,
    name: typeof data.name === 'string' ? data.name : '無題のプロジェクト',
    subtitleTrack: { items: subs },
    subtitleDefaults: isObj(data.subtitleDefaults) ? data.subtitleDefaults : {},
    rippleSubtitles: data.rippleSubtitles !== false,
  } as unknown as Project;
  return normalizeProject(p);
}
