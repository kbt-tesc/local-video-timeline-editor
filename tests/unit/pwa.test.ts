// アプリとしてのインストール判定
import { describe, expect, it } from 'vitest';
import { canInstallHere, isInstalledApp } from '../../src/platform/pwa';

const win = (o: { protocol: string; hostname: string; standalone?: string[]; iframe?: boolean }) => {
  const g: Record<string, unknown> = {
    location: { protocol: o.protocol, hostname: o.hostname },
    matchMedia: (q: string) => ({ matches: (o.standalone ?? []).some((m) => q.includes(m)) }),
    navigator: {},
  };
  g.window = g;
  (g as { top?: unknown }).top = o.iframe ? {} : g;
  (g.window as { top?: unknown }).top = o.iframe ? {} : g;
  return g;
};

describe('pwa', () => {
  it('手元の http://localhost と https は入れられる。file:// と埋め込みは入れられない', () => {
    expect(canInstallHere(win({ protocol: 'http:', hostname: 'localhost' }))).toBe(true);
    expect(canInstallHere(win({ protocol: 'http:', hostname: '127.0.0.1' }))).toBe(true);
    expect(canInstallHere(win({ protocol: 'https:', hostname: 'example.com' }))).toBe(true);
    expect(canInstallHere(win({ protocol: 'http:', hostname: '192.168.0.2' }))).toBe(false);
    expect(canInstallHere(win({ protocol: 'file:', hostname: '' }))).toBe(false);
    expect(canInstallHere(win({ protocol: 'https:', hostname: 'example.com', iframe: true }))).toBe(false);
  });

  it('display-mode が standalone などならインストール済み', () => {
    expect(isInstalledApp(win({ protocol: 'http:', hostname: 'localhost', standalone: ['standalone'] }))).toBe(true);
    expect(isInstalledApp(win({ protocol: 'http:', hostname: 'localhost', standalone: ['window-controls-overlay'] }))).toBe(true);
    expect(isInstalledApp(win({ protocol: 'http:', hostname: 'localhost' }))).toBe(false);
    expect(isInstalledApp({})).toBe(false);
  });
});
