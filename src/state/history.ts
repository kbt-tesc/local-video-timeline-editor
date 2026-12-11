// スナップショット式の Undo/Redo 履歴（spec 7章: 確定ごと・最大 100）。
export const HISTORY_LIMIT = 100;

export interface HistoryEntry<T> {
  snapshot: T;
  label: string;
}

function snap<T>(v: T): T {
  return structuredClone(v);
}

/**
 * past には「その操作の直前の状態」と操作名を積む。
 * record(prev, label) で確定、undo(current)/redo(current) で状態を入れ替える。
 */
export class History<T> {
  private past: HistoryEntry<T>[] = [];
  private future: HistoryEntry<T>[] = [];

  constructor(readonly limit: number = HISTORY_LIMIT) {}

  /** prev（操作前の状態）を記録し、やり直し履歴を消す */
  record(prev: T, label: string): void {
    this.past.push({ snapshot: snap(prev), label });
    if (this.past.length > this.limit) this.past.splice(0, this.past.length - this.limit);
    this.future = [];
  }

  /** 1 つ前の状態を返す（なければ null）。current はやり直し用に積む */
  undo(current: T): T | null {
    const e = this.past.pop();
    if (!e) return null;
    this.future.push({ snapshot: snap(current), label: e.label });
    return e.snapshot;
  }

  redo(current: T): T | null {
    const e = this.future.pop();
    if (!e) return null;
    this.past.push({ snapshot: snap(current), label: e.label });
    return e.snapshot;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  /** 次に元に戻す操作の名前 */
  get undoLabel(): string | null {
    return this.past.at(-1)?.label ?? null;
  }
  get redoLabel(): string | null {
    return this.future.at(-1)?.label ?? null;
  }
  get size(): { past: number; future: number } {
    return { past: this.past.length, future: this.future.length };
  }
  clear(): void {
    this.past = [];
    this.future = [];
  }
}
