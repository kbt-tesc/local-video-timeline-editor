// 保存先 WritableStream と mediabunny StreamTarget の間に挟むプロキシ。
import type { StreamTargetChunk } from 'mediabunny';

/**
 * mediabunny の StreamTarget は cancel 時に writable を close() する（= ファイルが確定してしまう）。
 * それを避けるため間にプロキシを挟み、finalize 時だけ本物を close、cancel 時は close せず lock を解放する
 * （その後 SaveTarget.abort() が本物の writable を abort / 破棄できる）。
 */
export function guardWritable(inner: WritableStream): {
  writable: WritableStream<StreamTargetChunk>;
  commit(): void;
  uncommit(): void;
  /** 本物の writable の lock を解放する（close も abort もしない）。何度呼んでもよい */
  release(): void;
} {
  const writer = inner.getWriter();
  let committing = false;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      writer.releaseLock();
    } catch {
      /* noop */
    }
  };
  const writable = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      await writer.ready;
      await writer.write(chunk);
    },
    async close() {
      if (committing) {
        await writer.close();
        release();
      } else {
        release();
      }
    },
    async abort() {
      release();
    },
  });
  return {
    writable,
    commit: () => { committing = true; },
    uncommit: () => { committing = false; },
    release,
  };
}
