import { useEffect, useState } from 'react';
import type { BrowserPlatform, PlatformAccount, WorldlineBoxBrowserApi } from '../../shared/browser';
import { BotIcon } from './BotIcon';
import { BotAppIcon } from './BotAppIcon';

const platforms = ['music', 'video'] as const;

function usePlatformAccount(api: WorldlineBoxBrowserApi, platform: BrowserPlatform, revision = 0) {
  const [account, setAccount] = useState<PlatformAccount & { revision: number }>();
  useEffect(() => {
    let version = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const current = ++version;
      const response = await api.request({ type: 'platform.status', platform }).catch(() => undefined);
      if (current !== version) return;
      setAccount(response?.ok && response.account
        ? { revision, account: response.account, accountName: response.accountName, accountAvatar: response.accountAvatar }
        : { revision, account: 'unknown' });
    };
    const schedule = () => {
      ++version;
      clearTimeout(timer);
      timer = setTimeout(refresh, 200);
    };
    void refresh();
    const unsubscribe = api.onPlatformChanged?.(id => { if (id === platform) schedule(); });
    window.addEventListener('online', schedule);
    window.addEventListener('focus', schedule);
    return () => {
      ++version;
      clearTimeout(timer);
      unsubscribe?.();
      window.removeEventListener('online', schedule);
      window.removeEventListener('focus', schedule);
    };
  }, [api, platform, revision]);
  return account?.revision === revision ? account : undefined;
}

function accountStatus(user: PlatformAccount | undefined, zh: boolean) {
  const status = zh ? { 'signed-in': '已登录', session: '本机有登录记录', guest: '未登录', unknown: '状态未知' }
    : { 'signed-in': 'Signed in', session: 'Local session found', guest: 'Signed out', unknown: 'Unknown' };
  if (!user) return zh ? '正在检查…' : 'Checking…';
  return [status[user.account], user.accountName].filter(Boolean).join(' · ');
}

async function accountTab(api: WorldlineBoxBrowserApi, platform: BrowserPlatform, manage: boolean, zh: boolean) {
  const result = await api.request({ type: 'platform.open', platform, manage });
  if (!result.ok || !result.accountTabId) throw Error(result.ok ? (zh ? '无法打开账号页' : 'Account page unavailable') : result.error);
  return result.accountTabId;
}

export function PlatformAccountButton({ api, platform, zh, open, onError }: {
  api: WorldlineBoxBrowserApi; platform: BrowserPlatform; zh: boolean;
  open(tabId: string): void; onError(message: string): void;
}) {
  const user = usePlatformAccount(api, platform);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const signed = user?.account === 'signed-in', guest = user?.account === 'guest';
  const label = signed ? user.accountName || (zh ? '已登录' : 'Signed in') : guest ? (zh ? '登录' : 'Sign in')
    : user?.account === 'session' ? (zh ? '本机账号' : 'Local session') : (zh ? '账号' : 'Account');
  const title = guest ? (zh ? '登录' : 'Sign in') : accountStatus(user, zh) + (user ? zh ? ' · 管理账号' : ' · Manage account' : '');
  const visit = async () => {
    setBusy(true);
    onError('');
    try { open(await accountTab(api, platform, !guest, zh)); }
    catch (cause) { onError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <button type="button" className="bot-account-button" data-platform={platform} data-login={user?.account}
    disabled={busy || !user} title={title} aria-label={title} onClick={() => void visit()}>
    {signed && user.accountAvatar && user.accountAvatar !== failed
      ? <img alt="" referrerPolicy="no-referrer" src={user.accountAvatar} onError={() => setFailed(user.accountAvatar)} />
      : <BotIcon name="profile" />}
    <span>{label}</span>
  </button>;
}

export function BotPlatformAccounts({ api, zh, back, open }: {
  api: WorldlineBoxBrowserApi; zh: boolean; back(): void; open(tabId: string): void;
}) {
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const states = {
    music: usePlatformAccount(api, 'music', revision),
    video: usePlatformAccount(api, 'video', revision),
  };
  const visit = async (platform: BrowserPlatform, manage: boolean) => {
    setBusy(true); setError('');
    try { open(await accountTab(api, platform, manage, zh)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  return <section className="bot-platform-accounts">
    <header>
      <button type="button" onClick={back} aria-label={zh ? '返回应用' : 'Back to apps'}><BotIcon name="arrow-left" /></button>
      <strong>{zh ? '平台账号' : 'Platform accounts'}</strong>
      <button type="button" aria-label={zh ? '刷新' : 'Refresh'} title={zh ? '刷新' : 'Refresh'} onClick={() => setRevision(n => n + 1)}><BotIcon name="rotate-right" /></button>
    </header>
    {platforms.map(platform => {
      const state = states[platform], manage = state?.account !== 'guest';
      const name = platform === 'music' ? (zh ? '网易云音乐' : 'NetEase Cloud Music') : (zh ? '哔哩哔哩' : 'Bilibili');
      const action = manage ? (zh ? '管理账号' : 'Manage') : (zh ? '登录' : 'Sign in');
      return <div key={platform}>
        <BotAppIcon app={platform} />
        <span>{name}<small data-connected={state?.account === 'signed-in'} title={accountStatus(state, zh)}><span>{accountStatus(state, zh)}</span></small></span>
        <button type="button" disabled={busy || !state} aria-label={action + ' · ' + name} onClick={() => void visit(platform, manage)}>
          {!state ? '…' : manage ? zh ? '管理' : 'Manage' : action}<BotIcon name="workbench" />
        </button>
      </div>;
    })}
    <p><BotIcon name="monitor" />{zh ? '本机所有伙伴共享登录状态。可不登录，也可在官网切换或退出账号。' : 'All companions share this local session. Sign-in is optional. Switch accounts or sign out on the website.'}</p>
    {error && <p className="bot-apps-error" role="alert">{error}</p>}
  </section>;
}
