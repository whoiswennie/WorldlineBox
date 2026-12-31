import type { Session } from 'electron';
import { expect, it, vi } from 'vitest';
import { platformForCookie, readPlatformAccount } from '../../src/main/browser/platform-accounts';
import { browserResponseSchema } from '../../src/shared/browser';

function browser(body: unknown, local = false) {
  const fetch = vi.fn(async () => {
    if (body === undefined) throw Error('offline');
    return Response.json(body);
  });
  const get = vi.fn(async () => local ? [{ value: 'private' }] : []);
  return { scope: { fetch, cookies: { get } } as unknown as Session, fetch, get };
}

it('verifies the NetEase identity in the browser session and sends only display fields through IPC', async () => {
  const { scope, fetch, get } = browser({
    code: 200, account: { id: 42, token: 'private' },
    profile: { nickname: '  听众  ', avatarUrl: 'http://p1.music.126.net/example.jpg?token=private', phone: 'private' },
  });
  const result = await readPlatformAccount(scope, 'music');
  expect(result).toEqual({ account: 'signed-in', accountName: '听众', accountAvatar: 'https://p1.music.126.net/example.jpg' });
  expect(browserResponseSchema.parse({ ok: true, ...result })).toEqual({ ok: true, ...result });
  expect(fetch).toHaveBeenCalledWith('https://music.163.com/api/nuser/account/get',
    expect.objectContaining({ credentials: 'include', cache: 'no-store', redirect: 'error' }));
  expect(get).not.toHaveBeenCalled();
});

it('recognizes Bilibili profiles without exposing other account fields or depending on the avatar', async () => {
  const read = (data: object) => readPlatformAccount(browser({ code: 0, data: { isLogin: true, ...data } }).scope, 'video');
  expect(await read({ uname: '观众', mid: 42, face: '//i0.hdslb.com/a.jpg' }))
    .toEqual({ account: 'signed-in', accountName: '观众', accountAvatar: 'https://i0.hdslb.com/a.jpg' });
  for (const face of [undefined, 'https://example.org/a.jpg', 'https://user:pass@i0.hdslb.com/a.jpg', 'https://p1.music.126.net/a.jpg']) {
    expect(await read({ face })).toEqual({ account: 'signed-in' });
  }
});

it('respects explicit sign-out even when a local cookie remains', async () => {
  expect(await readPlatformAccount(browser({ code: 200, account: null, profile: null }, true).scope, 'music')).toEqual({ account: 'guest' });
  expect(await readPlatformAccount(browser({ code: -101 }, true).scope, 'video')).toEqual({ account: 'guest' });
  expect(await readPlatformAccount(browser({ code: 0, data: { isLogin: false } }, true).scope, 'video')).toEqual({ account: 'guest' });
});

it.each(['music', 'video'] as const)('distinguishes an unavailable %s check from confirmed sign-in or sign-out', async platform => {
  for (const body of [undefined, { code: 200 }, { code: -500 }]) {
    const local = browser(body, true);
    expect(await readPlatformAccount(local.scope, platform)).toEqual({ account: 'session' });
    expect(local.get).toHaveBeenCalledWith(expect.objectContaining({ name: platform === 'music' ? 'MUSIC_U' : 'SESSDATA' }));
    expect(await readPlatformAccount(browser(body).scope, platform)).toEqual({ account: 'unknown' });
  }
});

it('only invalidates the account for the matching first-party session cookie', () => {
  expect(platformForCookie({ domain: '.music.163.com', name: 'MUSIC_U' })).toBe('music');
  expect(platformForCookie({ domain: '.bilibili.com', name: 'SESSDATA' })).toBe('video');
  expect(platformForCookie({ domain: 'music.163.com.example.org', name: 'MUSIC_U' })).toBeUndefined();
  expect(platformForCookie({ domain: '.bilibili.com', name: 'unrelated' })).toBeUndefined();
});
