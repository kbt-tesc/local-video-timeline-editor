// 環境の能力検出。テストでは globalThis 相当のオブジェクトを渡す。
import type { Caps } from '../engine/interfaces';

type G = Record<string, any>;

/** iframe 内か（cross-origin でも window.top との比較は可能） */
export function inIframe(g: G = globalThis): boolean {
  try {
    return g.window !== undefined && g.window !== g.window.top;
  } catch {
    return true;
  }
}

/** claude.ai アーティファクト内か。claude.use は後から生えることがあるので、呼ぶたびに再判定する */
export function isArtifact(g: G = globalThis): boolean {
  if (!inIframe(g)) return false;
  const claude = g.window?.claude ?? g.claude;
  return typeof claude?.use === 'function';
}

export function isMobile(g: G = globalThis): boolean {
  try {
    const coarse = typeof g.matchMedia === 'function' && !!g.matchMedia('(pointer: coarse)')?.matches;
    const width = typeof g.innerWidth === 'number' ? g.innerWidth : Infinity;
    return coarse && width < 900;
  } catch {
    return false;
  }
}

/**
 * プロパティを安全に読む。sandbox iframe（opaque origin）では window.indexedDB などの getter 自体が
 * SecurityError を投げるため、例外は undefined として扱う。
 */
export function safeGet(obj: any, key: string): any {
  try {
    return obj?.[key];
  } catch {
    return undefined;
  }
}

/** 同期で分かる能力（opfs / indexedDb は非同期プローブで上書きする） */
export function detectSyncCaps(g: G = globalThis): Caps {
  return {
    secureContext: g.isSecureContext === true,
    webCodecs: 'VideoEncoder' in g,
    fileSystemAccess: typeof g.showSaveFilePicker === 'function',
    opfs: typeof g.navigator?.storage?.getDirectory === 'function',
    indexedDb: typeof safeGet(g, 'indexedDB')?.open === 'function',
    artifact: isArtifact(g),
    mobile: isMobile(g),
  };
}

export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      () => { clearTimeout(t); resolve(fallback); },
    );
  });
}

/** OPFS が実際に開けるか（サンドボックス iframe などで reject される） */
export async function probeOpfs(g: G = globalThis): Promise<FileSystemDirectoryHandle | null> {
  if (typeof g.navigator?.storage?.getDirectory !== 'function') return null;
  return withTimeout(
    Promise.resolve().then(() => g.navigator.storage.getDirectory() as Promise<FileSystemDirectoryHandle>),
    3000,
    null,
  );
}

/**
 * caps オブジェクトを作る。artifact は getter で毎回再判定し、一度 true になったら true のまま。
 */
export function makeCaps(base: Caps, g: G = globalThis): Caps {
  let artifact = base.artifact;
  const caps = { ...base } as Caps;
  Object.defineProperty(caps, 'artifact', {
    enumerable: true,
    get: () => (artifact ||= isArtifact(g)),
  });
  return caps;
}
