// 「アクセスを許可して再リンク」: requestPermission はクリック直後にまとめて呼ぶ（1 件ずつ await しない）
import { describe, expect, it } from 'vitest';
import { requestAllPermissions } from '../../src/app/actions';

describe('requestAllPermissions', () => {
  it('すべてのハンドルの requestPermission を同期的に呼び、結果をそれぞれ返す', async () => {
    const calls: string[] = [];
    const mk = (name: string, answer: 'granted' | 'denied' | Error) =>
      ({
        name,
        kind: 'file',
        requestPermission: (o: { mode: string }) => {
          calls.push(`${name}:${o.mode}`);
          return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
        },
        queryPermission: () => Promise.resolve('prompt'),
      }) as unknown as FileSystemFileHandle;
    const err = Object.assign(new Error('gone'), { name: 'NotFoundError' });
    const p = requestAllPermissions([mk('a', 'granted'), mk('b', 'denied'), mk('c', err)]);
    // await する前に 3 件とも呼ばれている
    expect(calls).toEqual(['a:read', 'b:read', 'c:read']);
    const r = await p;
    expect(r.map((x) => x.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    expect(r[0].status === 'fulfilled' && r[0].value).toBe('granted');
    expect(r[1].status === 'fulfilled' && r[1].value).toBe('denied');
  });

  it('requestPermission のないブラウザでは granted 扱い（queryPermission だけなら prompt）', async () => {
    const r = await requestAllPermissions([{ kind: 'file' } as unknown as FileSystemFileHandle]);
    expect(r[0].status === 'fulfilled' && r[0].value).toBe('granted');
  });
});
