import { useEffect, useState } from 'react';
import type { PlatformLogin, WorldlineBoxBrowserApi } from '../../shared/browser';
import { BotIcon } from './BotIcon';
import { BotAppIcon } from './BotAppIcon';

const platforms = ['music', 'video'] as const;
type Platform = typeof platforms[number];

export function BotPlatformAccounts({ api, zh, back, open }: {
  api: WorldlineBoxBrowserApi; zh: boolean; back(): void; open(tabId: string): void;
}) {
  const [states, setStates] = useState<Partial<Record<Platform, PlatformLogin>>>({});
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    for (const platform of platforms) {
      void api.request({ type: 'platform.status', platform }).then(result => {
        if (current) setStates(previous => ({ ...previous, [platform]: result.ok ? result.account ?? 'unknown' : 'unknown' }));
      }, () => { if (current) setStates(previous => ({ ...previous, [platform]: 'unknown' })); });
    }
    return () => { current = false; };
  }, [api, revision]);
  const visit = async (platform: Platform, manage: boolean) => {
    setBusy(true); setError('');
    try {
      const result = await api.request({ type: 'platform.open', platform, manage });
      if (!result.ok || !result.accountTabId) throw Error(result.ok ? (zh ? '无法打开账号页' : 'Account page unavailable') : result.error);
      open(result.accountTabId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const status = zh ? { 'signed-in': '已登录', session: '本机有登录记录', guest: '未登录', unknown: '状态未知' }
    : { 'signed-in': 'Signed in', session: 'Local session found', guest: 'Signed out', unknown: 'Unknown' };
  return <section className="bot-platform-accounts">
    <header>
      <button type="button" onClick={back} aria-label={zh ? '返回应用' : 'Back to apps'}><BotIcon name="arrow-left" /></button>
      <strong>{zh ? '平台账号' : 'Platform accounts'}</strong>
      <button type="button" aria-label={zh ? '刷新' : 'Refresh'} title={zh ? '刷新' : 'Refresh'} onClick={() => { setStates({}); setRevision(n => n + 1); }}><BotIcon name="rotate-right" /></button>
    </header>
    {platforms.map(platform => {
      const state = states[platform], manage = state === 'signed-in' || state === 'session';
      const name = platform === 'music' ? (zh ? '网易云音乐' : 'NetEase Cloud Music') : (zh ? '哔哩哔哩' : 'Bilibili');
      const action = manage ? (zh ? '管理账号' : 'Manage') : (zh ? '登录' : 'Sign in');
      return <div key={platform}>
        <BotAppIcon app={platform} />
        <span>{name}<small data-connected={manage}>{state ? status[state] : zh ? '正在检查…' : 'Checking…'}</small></span>
        <button type="button" disabled={busy} aria-label={action + ' · ' + name} onClick={() => void visit(platform, manage)}>
          {manage ? zh ? '管理' : 'Manage' : action}<BotIcon name="workbench" />
        </button>
      </div>;
    })}
    <p><BotIcon name="monitor" />{zh ? '本机所有伙伴共享登录状态。可不登录，也可在官网切换或退出账号。' : 'All companions share this local session. Sign-in is optional. Switch accounts or sign out on the website.'}</p>
    {error && <p className="bot-apps-error" role="alert">{error}</p>}
  </section>;
}
