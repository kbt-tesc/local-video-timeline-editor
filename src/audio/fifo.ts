// 可変長の Float32 FIFO（ストリーミング処理用）。
// 先頭を読み捨てても再確保を最小にするため、必要になったときだけ詰め直す。

export class FloatFifo {
  private buf: Float32Array;
  private head = 0;
  private tail = 0;

  constructor(initialCapacity = 4096) {
    this.buf = new Float32Array(Math.max(16, initialCapacity));
  }

  get length(): number {
    return this.tail - this.head;
  }

  /** 内部配列の生ビュー（読み取り専用として使う）。offset は {@link view} の先頭からの位置 */
  view(): Float32Array {
    return this.buf.subarray(this.head, this.tail);
  }

  /** i 番目（先頭 = 0）。範囲外は 0 */
  at(i: number): number {
    const k = this.head + i;
    return k >= this.head && k < this.tail ? this.buf[k] : 0;
  }

  private reserve(n: number): void {
    if (this.tail + n <= this.buf.length) return;
    const len = this.length;
    if (len + n <= this.buf.length) {
      this.buf.copyWithin(0, this.head, this.tail);
    } else {
      let cap = this.buf.length;
      while (cap < len + n) cap *= 2;
      const next = new Float32Array(cap);
      next.set(this.buf.subarray(this.head, this.tail));
      this.buf = next;
    }
    this.head = 0;
    this.tail = len;
  }

  push(src: ArrayLike<number>): void {
    const n = src.length;
    if (n === 0) return;
    this.reserve(n);
    if (src instanceof Float32Array) this.buf.set(src, this.tail);
    else for (let i = 0; i < n; i++) this.buf[this.tail + i] = src[i];
    this.tail += n;
  }

  pushZeros(n: number): void {
    if (n <= 0) return;
    this.reserve(n);
    this.buf.fill(0, this.tail, this.tail + n);
    this.tail += n;
  }

  /** 先頭 n 個を捨てる */
  discard(n: number): void {
    const k = Math.min(Math.max(0, Math.floor(n)), this.length);
    this.head += k;
    if (this.head === this.tail) this.head = this.tail = 0;
  }

  /** 先頭 n 個を取り出す（コピー） */
  take(n: number): Float32Array {
    const k = Math.min(Math.max(0, Math.floor(n)), this.length);
    const out = this.buf.slice(this.head, this.head + k);
    this.discard(k);
    return out;
  }

  takeAll(): Float32Array {
    return this.take(this.length);
  }

  clear(): void {
    this.head = this.tail = 0;
  }
}

export function concatFloat(parts: Float32Array[]): Float32Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Float32Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
