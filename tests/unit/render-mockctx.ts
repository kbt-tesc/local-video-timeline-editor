// Canvas 2D のモック。呼び出しと代入を記録する。measureText は 1 文字 = fontPx*0.5 幅。
export interface Call { op: string; args: unknown[]; state: { alpha: number; filter: string; fill: unknown } }

export function mockCtx(opts: { filter?: boolean } = {}) {
  const calls: Call[] = [];
  const stack: Record<string, unknown>[] = [];
  const st: Record<string, unknown> = {
    globalAlpha: 1, fillStyle: '#000', strokeStyle: '#000', font: '10px sans-serif',
    lineWidth: 1, lineJoin: 'miter', miterLimit: 10, textAlign: 'start', textBaseline: 'alphabetic',
  };
  if (opts.filter !== false) st.filter = 'none';
  const rec = (op: string, args: unknown[]) =>
    calls.push({ op, args, state: { alpha: st.globalAlpha as number, filter: String(st.filter), fill: st.fillStyle } });
  const fontPx = () => parseFloat(String(st.font));
  const methods: Record<string, (...a: any[]) => unknown> = {
    save: () => { stack.push({ ...st }); rec('save', []); },
    restore: () => { const s = stack.pop(); if (s) { for (const k of Object.keys(st)) delete st[k]; Object.assign(st, s); } rec('restore', []); },
    measureText: (t: string) => ({ width: [...t].length * fontPx() * 0.5 }),
  };
  for (const m of ['fillRect', 'rect', 'clip', 'beginPath', 'translate', 'fillText', 'strokeText', 'fill', 'moveTo', 'lineTo', 'arcTo', 'closePath']) {
    methods[m] = (...a: unknown[]) => rec(m, a);
  }
  const ctx = new Proxy({} as any, {
    get(_t, k: string) {
      if (k in methods) return methods[k];
      return st[k];
    },
    set(_t, k: string, v) {
      st[k] = v;
      rec('set:' + k, [v]);
      return true;
    },
    has(_t, k: string) { return k in methods || k in st; },
  });
  return { ctx, calls, ops: () => calls.map((c) => c.op), depth: () => stack.length };
}

export function mockFrame(width: number, height: number) {
  const draws: { args: number[]; alpha: number; filter: string }[] = [];
  let closed = false;
  return {
    width, height, timestampUs: 0,
    draws,
    get closed() { return closed; },
    draw(ctx: any, dx: number, dy: number, dw: number, dh: number) {
      draws.push({ args: [dx, dy, dw, dh], alpha: ctx.globalAlpha, filter: String(ctx.filter) });
    },
    close() { closed = true; },
  };
}
