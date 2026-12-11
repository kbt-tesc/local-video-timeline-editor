// アプリとしてのインストール（PWA）。
// 単体 HTML（file://）や claude.ai の試用ページ（iframe）ではインストールできないので、何もしない。
import { signal } from '@preact/signals';
import { inIframe } from './caps';

type G = Record<string, any>;

/** インストール済みのアプリとして開かれているか */
export function isInstalledApp(g: G = globalThis): boolean {
  try {
    if (g.navigator?.standalone === true) return true;
    const mm = g.matchMedia as ((q: string) => { matches: boolean }) | undefined;
    if (typeof mm !== 'function') return false;
    return ['standalone', 'minimal-ui', 'window-controls-overlay', 'fullscreen'].some(
      (m) => mm.call(g, `(display-mode: ${m})`).matches,
    );
  } catch {
    return false;
  }
}

/** このページからアプリとして入れられる条件（https、または手元の http://localhost で、埋め込みでない） */
export function canInstallHere(g: G = globalThis): boolean {
  try {
    const loc = g.location as Location | undefined;
    if (!loc || inIframe(g)) return false;
    if (loc.protocol === 'https:') return true;
    return loc.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(loc.hostname);
  } catch {
    return false;
  }
}

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** ブラウザがインストールを受け付けられる状態（「アプリとして入れる」ボタンを出す） */
export const installAvailable = signal(false);
let deferred: InstallPromptEvent | null = null;
let setUp = false;

/** マニフェストを付け、Service Worker を登録する（条件を満たすときだけ） */
export function setupPwa(onInstalled?: () => void, g: G = globalThis): void {
  if (setUp || !canInstallHere(g)) return;
  setUp = true;
  const doc = g.document as Document;
  if (!doc.querySelector('link[rel="manifest"]')) {
    const link = doc.createElement('link');
    link.rel = 'manifest';
    link.href = 'manifest.webmanifest';
    doc.head.appendChild(link);
  }
  g.addEventListener?.('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    installAvailable.value = !isInstalledApp(g);
  });
  g.addEventListener?.('appinstalled', () => {
    deferred = null;
    installAvailable.value = false;
    onInstalled?.();
  });
  const sw = g.navigator?.serviceWorker;
  if (sw && typeof sw.register === 'function') {
    sw.register('sw.js').catch((e: unknown) => console.warn('[pwa] Service Worker を登録できません', e));
  }
}

/** インストールの確認を出す。入れたら true */
export async function promptInstall(): Promise<boolean> {
  const e = deferred;
  if (!e) return false;
  deferred = null;
  installAvailable.value = false;
  try {
    await e.prompt();
    const r = await e.userChoice;
    return r.outcome === 'accepted';
  } catch {
    return false;
  }
}
