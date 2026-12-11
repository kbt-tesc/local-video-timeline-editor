import { describe, expect, it, vi } from 'vitest';
import { detectSyncCaps, isArtifact, isMobile, makeCaps } from '../../src/platform/caps';
import { downloadsErrorMessage, saveViaDownloads, SaveError } from '../../src/platform/downloads';
import { openPickerTypes, pickFiles } from '../../src/platform/pick';
import { openSaveTarget, saveText, savePickerTypes, wrapWritable } from '../../src/platform/save';
import { createMemoryStorage, ensurePermission } from '../../src/platform/storage';
import { newProject } from '../../src/model/defaults';

function fakeWin(extra: Record<string, any> = {}, opts: { iframe?: boolean } = {}) {
  const g: Record<string, any> = { ...extra };
  const top = opts.iframe ? {} : null;
  g.window = g;
  g.window.top = top ?? g;
  return g;
}

describe('caps', () => {
  it('何もない環境', () => {
    const c = detectSyncCaps({});
    expect(c).toEqual({ secureContext: false, webCodecs: false, fileSystemAccess: false, opfs: false, indexedDb: false, artifact: false, mobile: false });
  });
  it('Chrome デスクトップ相当', () => {
    const g = fakeWin({
      isSecureContext: true,
      VideoEncoder: class {},
      showSaveFilePicker: () => {},
      navigator: { storage: { getDirectory: () => {} } },
      indexedDB: { open: () => {} },
      matchMedia: () => ({ matches: false }),
      innerWidth: 1400,
    });
    const c = detectSyncCaps(g);
    expect(c).toMatchObject({ secureContext: true, webCodecs: true, fileSystemAccess: true, opfs: true, indexedDb: true, artifact: false, mobile: false });
  });
  it('mobile は coarse かつ幅 < 900', () => {
    expect(isMobile({ matchMedia: () => ({ matches: true }), innerWidth: 400 })).toBe(true);
    expect(isMobile({ matchMedia: () => ({ matches: true }), innerWidth: 1200 })).toBe(false);
    expect(isMobile({ matchMedia: () => ({ matches: false }), innerWidth: 400 })).toBe(false);
  });
  it('artifact: iframe かつ claude.use が関数', () => {
    expect(isArtifact(fakeWin({ claude: { use: () => {} } }, { iframe: true }))).toBe(true);
    expect(isArtifact(fakeWin({ claude: { use: () => {} } }))).toBe(false); // トップレベル
    expect(isArtifact(fakeWin({}, { iframe: true }))).toBe(false);
  });
  it('artifact は後から claude.use が生えても検出（getter）', () => {
    const g = fakeWin({}, { iframe: true });
    const caps = makeCaps(detectSyncCaps(g), g);
    expect(caps.artifact).toBe(false);
    g.claude = { use: () => null };
    expect(caps.artifact).toBe(true);
    delete g.claude;
    expect(caps.artifact).toBe(true); // 一度 true なら維持
  });
  it('window.top へのアクセスが例外なら iframe 扱い', () => {
    const g: any = { claude: { use: () => {} } };
    g.window = new Proxy(g, { get: (t, k) => { if (k === 'top') throw new Error('x'); return t[k]; } });
    expect(isArtifact(g)).toBe(true);
  });
});

describe('downloads', () => {
  it('コードを日本語に', () => {
    expect(downloadsErrorMessage({ name: 'DownloadsError', code: 'declined' })).toBe('保存がキャンセルされました。');
    expect(downloadsErrorMessage({ code: 'too_large' })).toMatch('大きすぎ');
    expect(downloadsErrorMessage({ code: 'host_unavailable' })).toMatch('接続できません');
    expect(downloadsErrorMessage({ code: 'weird' })).toBe('保存に失敗しました（weird）。');
    expect(downloadsErrorMessage(new Error('boom'))).toBe('保存に失敗しました（boom）。');
  });
  it('save に filename と Blob を渡す', async () => {
    const save = vi.fn(async () => {});
    const g = fakeWin({ claude: { use: async (n: string) => (n === 'downloads' ? { save } : null) } }, { iframe: true });
    await saveViaDownloads('a.mp4', new Blob(['x']), g);
    expect(save).toHaveBeenCalledOnce();
    const arg = (save.mock.calls[0] as any)[0];
    expect(arg.filename).toBe('a.mp4');
    expect(arg.data).toBeInstanceOf(Blob);
  });
  it('downloads が null なら「この環境では保存できません」', async () => {
    const g = fakeWin({ claude: { use: async () => null } }, { iframe: true });
    await expect(saveViaDownloads('a.mp4', new Blob(['x']), g)).rejects.toThrow('この環境では保存できません');
  });
  it('DownloadsError を SaveError に変換', async () => {
    const g = fakeWin({ claude: { use: async () => ({ save: async () => { throw Object.assign(new Error('x'), { name: 'DownloadsError', code: 'too_large' }); } }) } }, { iframe: true });
    const err = await saveViaDownloads('a.mp4', new Blob(['x']), g).catch((e) => e);
    expect(err).toBeInstanceOf(SaveError);
    expect(err.code).toBe('too_large');
    expect(err.message).toMatch('大きすぎ');
  });
});

describe('openSaveTarget', () => {
  it('アーティファクト内は buffer で downloads に保存', async () => {
    const save = vi.fn(async () => {});
    const g = fakeWin({ claude: { use: async () => ({ save }) }, showSaveFilePicker: vi.fn() }, { iframe: true });
    const t = await openSaveTarget({ g, opfsRoot: () => null }, 'out.mp4', 'video/mp4');
    expect(t.kind).toBe('buffer');
    expect(g.showSaveFilePicker).not.toHaveBeenCalled();
    await t.finish(new Uint8Array([1, 2, 3]).buffer);
    const data = (save.mock.calls[0] as any)[0].data as Blob;
    expect(data.size).toBe(3);
    expect(data.type).toBe('video/mp4');
  });

  it('showSaveFilePicker: stream。abort では実体を abort、close は finish まで遅延', async () => {
    const log: string[] = [];
    const inner = new WritableStream({
      write: (c: any) => { log.push(`write@${c.position}:${c.data.length}`); },
      close: () => { log.push('close'); },
      abort: () => { log.push('abort'); },
    });
    const picker = vi.fn(async () => ({ createWritable: async () => inner }));
    const g = fakeWin({ showSaveFilePicker: picker });
    const t = await openSaveTarget({ g, opfsRoot: () => null }, 'out.mp4', 'video/mp4');
    expect(t.kind).toBe('stream');
    expect((picker.mock.calls[0] as any)[0]).toEqual({ suggestedName: 'out.mp4', types: [{ description: 'MP4 動画', accept: { 'video/mp4': ['.mp4'] } }] });
    const w = t.writable!.getWriter();
    await w.write({ type: 'write', data: new Uint8Array(4), position: 10 });
    await w.close(); // mediabunny の close 相当
    expect(log).toEqual(['write@10:4']);
    await t.finish(null);
    expect(log).toEqual(['write@10:4', 'close']);
  });

  it('キャンセルは AbortError を投げる', async () => {
    const g = fakeWin({ showSaveFilePicker: async () => { throw new DOMException('x', 'AbortError'); } });
    await expect(openSaveTarget({ g, opfsRoot: () => null }, 'o.mp4', 'video/mp4')).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('ピッカーが SecurityError なら buffer + <a download> にフォールバック', async () => {
    const clicked: any[] = [];
    const g = fakeWin({
      showSaveFilePicker: async () => { throw new DOMException('x', 'SecurityError'); },
      document: fakeDocument(clicked),
      URL: { createObjectURL: () => 'blob:1', revokeObjectURL: () => {} },
    });
    const t = await openSaveTarget({ g, opfsRoot: () => null }, 'o.mp4', 'video/mp4');
    expect(t.kind).toBe('buffer');
    await t.finish(new ArrayBuffer(2));
    expect(clicked).toEqual([{ href: 'blob:1', download: 'o.mp4' }]);
  });
});

function fakeDocument(clicked: any[]) {
  return {
    createElement: (tag: string) => {
      const el: any = { tag, style: {}, remove() {}, click() { clicked.push({ href: el.href, download: el.download }); } };
      return el;
    },
    body: { appendChild() {} },
  };
}

describe('wrapWritable', () => {
  it('discard 後の commit は無視', async () => {
    const log: string[] = [];
    const inner = new WritableStream({ close: () => { log.push('close'); }, abort: () => { log.push('abort'); } });
    const w = wrapWritable(inner);
    await w.discard();
    await w.commit();
    expect(log).toEqual(['abort']);
  });
});

describe('saveText', () => {
  it('ピッカーのキャンセルは何もせず resolve', async () => {
    const g = fakeWin({ showSaveFilePicker: async () => { throw new DOMException('x', 'AbortError'); } });
    await expect(saveText({ g, opfsRoot: () => null }, 'a.srt', 'text/plain', 'x')).resolves.toBeUndefined();
  });
  it('どれも無ければ <a download>', async () => {
    const clicked: any[] = [];
    const g = fakeWin({ document: fakeDocument(clicked), URL: { createObjectURL: () => 'blob:2', revokeObjectURL: () => {} } });
    await saveText({ g, opfsRoot: () => null }, 'a.json', 'application/json', '{}');
    expect(clicked).toEqual([{ href: 'blob:2', download: 'a.json' }]);
  });
});

describe('picker types', () => {
  it('動画', () => {
    const t = openPickerTypes('video/*,.mp4,.mov,.webm,.mkv,.m4v');
    expect(t).toHaveLength(1);
    expect(Object.values(t[0].accept).flat().sort()).toEqual(['.m4v', '.mkv', '.mov', '.mp4', '.webm']);
  });
  it('SRT', () => {
    expect(openPickerTypes('.srt')).toEqual([{ description: 'SRT 字幕', accept: { 'text/plain': ['.srt'] } }]);
  });
  it('保存側', () => {
    expect(savePickerTypes('x.srt', 'application/x-subrip')![0].accept).toEqual({ 'application/x-subrip': ['.srt'] });
    expect(savePickerTypes('noext', 'video/mp4')).toBeUndefined();
  });
  it('iframe 内では showOpenFilePicker を使わず input', async () => {
    const opener = vi.fn();
    let input: any;
    const doc = {
      createElement: () => {
        const listeners: Record<string, () => void> = {};
        input = { style: {}, remove() {}, addEventListener: (k: string, f: () => void) => { listeners[k] = f; }, click() { listeners.cancel(); } };
        return input;
      },
      body: { appendChild() {} },
    };
    const g = fakeWin({ showOpenFilePicker: opener, document: doc }, { iframe: true });
    await expect(pickFiles(g, '.srt', false)).resolves.toEqual([]);
    expect(opener).not.toHaveBeenCalled();
    expect(input.accept).toBe('.srt');
  });
  it('showOpenFilePicker のキャンセルは空配列', async () => {
    const g = fakeWin({ showOpenFilePicker: async () => { throw new DOMException('x', 'AbortError'); } });
    await expect(pickFiles(g, 'video/*', true)).resolves.toEqual([]);
  });
});

describe('memory storage', () => {
  it('save / load / list / remove / handle', async () => {
    const s = createMemoryStorage();
    expect(s.available).toBe(false);
    const p = { ...newProject(), id: 'p1', name: 'テスト' };
    await s.save(p);
    expect((await s.load('p1'))?.name).toBe('テスト');
    expect(await s.load('none')).toBeNull();
    expect((await s.list()).map((x) => x.id)).toEqual(['p1']);
    const h = { kind: 'file' } as any;
    await s.saveHandle!('a', h);
    expect(await s.loadHandle!('a')).toBe(h);
    expect(await s.loadHandle!('b')).toBeNull();
    await s.remove('p1');
    expect(await s.list()).toEqual([]);
  });
  it('保存は複製（後から元を変えても影響なし）', async () => {
    const s = createMemoryStorage();
    const p = { ...newProject(), id: 'p2', name: 'a' };
    await s.save(p);
    p.name = 'b';
    expect((await s.load('p2'))?.name).toBe('a');
  });
});

describe('ensurePermission', () => {
  it('granted なら true、request が denied なら false、API なしは true', async () => {
    expect(await ensurePermission({ queryPermission: async () => 'granted' } as any)).toBe(true);
    expect(await ensurePermission({ queryPermission: async () => 'prompt', requestPermission: async () => 'denied' } as any)).toBe(false);
    expect(await ensurePermission({} as any)).toBe(true);
  });
});
