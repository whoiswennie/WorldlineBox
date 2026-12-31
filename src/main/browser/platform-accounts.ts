import type { Cookie, Session } from 'electron';
import { z } from 'zod';
import type { BrowserPlatform, PlatformAccount } from '../../shared/browser';
import { NETEASE_HOME } from '../../shared/music';

const endpoints = {
  music: { url: NETEASE_HOME + '/api/nuser/account/get', referrer: NETEASE_HOME + '/', cookie: 'MUSIC_U' },
  video: { url: 'https://api.bilibili.com/x/web-interface/nav', referrer: 'https://www.bilibili.com/', cookie: 'SESSDATA' },
};

export function platformForCookie({ name, domain }: Pick<Cookie, 'name' | 'domain'>): BrowserPlatform | undefined {
  const host = domain?.replace(/^\./, '').toLowerCase();
  if (name === endpoints.music.cookie && (host === 'music.163.com' || host === '163.com')) return 'music';
  if (name === endpoints.video.cookie && (host === 'bilibili.com' || host === 'api.bilibili.com')) return 'video';
}

function avatarUrl(platform: BrowserPlatform, value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return;
  try {
    const url = new URL(value, endpoints[platform].referrer);
    const cdn = platform === 'music' ? /\.music\.126\.net$/ : /\.(hdslb|biliimg)\.com$/;
    if (!cdn.test(url.hostname) || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return;
    const safe = 'https://' + url.hostname + url.pathname;
    if (safe.length <= 2048) return safe;
  } catch { /* A bad avatar must not invalidate the login. */ }
}

function signedIn(platform: BrowserPlatform, name: unknown, avatar: unknown): PlatformAccount {
  return {
    account: 'signed-in',
    accountName: typeof name === 'string' ? name.trim().slice(0, 80) || undefined : undefined,
    accountAvatar: avatarUrl(platform, avatar),
  };
}

const musicProfile = z.object({
  account: z.object({ id: z.number().positive() }).nullish(),
  profile: z.object({ userId: z.number().optional(), nickname: z.unknown().optional(), avatarUrl: z.unknown().optional() }).nullish(),
});
const videoProfile = z.object({ isLogin: z.boolean(), uname: z.unknown().optional(), face: z.unknown().optional() });

// The browser partition owns the session. Return only presentation fields to
// the app UI, never raw account responses or cookies.
export async function readPlatformAccount(scope: Session, platform: BrowserPlatform): Promise<PlatformAccount> {
  const { url, referrer, cookie } = endpoints[platform];
  try {
    const response = await scope.fetch(url, {
      credentials: 'include', referrer, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(6000),
    });
    if (response.ok) {
      const body = await response.json();
      const { code, data } = z.object({ code: z.number(), data: z.unknown().optional() }).parse(body);
      if (platform === 'video') {
        if (code === -101) return { account: 'guest' };
        if (code === 0) {
          const user = videoProfile.parse(data);
          return user.isLogin ? signedIn('video', user.uname, user.face) : { account: 'guest' };
        }
      } else if (code === 200) {
        const { account, profile } = musicProfile.parse(body);
        if (account?.id || (profile?.userId ?? 0) > 0)
          return signedIn('music', profile?.nickname, profile?.avatarUrl);
        if (account === null && profile == null) return { account: 'guest' };
      } else if (code === 301) return { account: 'guest' };
    }
  } catch { /* Offline or malformed response. A local record is not proof of login. */ }
  const records = await scope.cookies.get({ url, name: cookie }).catch(() => []);
  return { account: records.length ? 'session' : 'unknown' };
}
