// ファイル選択。showOpenFilePicker（ハンドル付き）→ 隠し input[type=file]。
import { inIframe } from './caps';
import { isAbortError } from './save';

type G = Record<string, any>;

export const VIDEO_EXTS = ['.mp4', '.mov', '.webm', '.mkv', '.m4v'];

export interface PickerType { description: string; accept: Record<string, string[]> }

/** input の accept 文字列から showOpenFilePicker の types を作る */
export function openPickerTypes(accept: string): PickerType[] {
  const tokens = accept.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const exts = tokens.filter((t) => t.startsWith('.'));
  const mimes = tokens.filter((t) => t.includes('/'));
  const types: PickerType[] = [];
  const wantsVideo = mimes.some((m) => m.startsWith('video/')) || exts.some((e) => VIDEO_EXTS.includes(e));
  if (wantsVideo) {
    types.push({
      description: '動画',
      accept: { 'video/mp4': ['.mp4', '.m4v'], 'video/quicktime': ['.mov'], 'video/webm': ['.webm'], 'video/x-matroska': ['.mkv'] },
    });
  }
  if (exts.includes('.srt') || mimes.includes('application/x-subrip')) {
    types.push({ description: 'SRT 字幕', accept: { 'text/plain': ['.srt'] } });
  }
  if (exts.includes('.json') || mimes.includes('application/json')) {
    types.push({ description: 'JSON', accept: { 'application/json': ['.json'] } });
  }
  const known = new Set([...VIDEO_EXTS, '.srt', '.json']);
  const others = exts.filter((e) => !known.has(e));
  if (others.length) types.push({ description: 'ファイル', accept: { 'application/octet-stream': others } });
  return types;
}

let pendingInput: { input: HTMLInputElement; resolve: (f: File[]) => void } | null = null;

function pickWithInput(accept: string, multiple: boolean, g: G): Promise<File[]> {
  const doc = g.document as Document;
  // 前回分（cancel イベント非対応で残ったもの）を片付ける
  if (pendingInput) {
    pendingInput.input.remove();
    pendingInput.resolve([]);
    pendingInput = null;
  }
  return new Promise<File[]>((resolve) => {
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    const done = (files: File[]) => {
      if (pendingInput?.input === input) pendingInput = null;
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(input.files ? [...input.files] : []), { once: true });
    input.addEventListener('cancel', () => done([]), { once: true });
    doc.body.appendChild(input);
    pendingInput = { input, resolve };
    input.click();
  });
}

export async function pickFiles(g: G, accept: string, multiple: boolean): Promise<{ file: File; handle?: FileSystemFileHandle }[]> {
  if (typeof g.showOpenFilePicker === 'function' && !inIframe(g)) {
    try {
      const types = openPickerTypes(accept);
      const handles = (await g.showOpenFilePicker({
        multiple,
        types: types.length ? types : undefined,
        excludeAcceptAllOption: false,
      })) as FileSystemFileHandle[];
      const out: { file: File; handle?: FileSystemFileHandle }[] = [];
      for (const h of handles) out.push({ file: await h.getFile(), handle: h });
      return out;
    } catch (e) {
      if (isAbortError(e)) return [];
      // SecurityError など → input にフォールバック
    }
  }
  const files = await pickWithInput(accept, multiple, g);
  return files.map((file) => ({ file }));
}
