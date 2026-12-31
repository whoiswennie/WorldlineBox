import { useEffect, useId, useRef, useState } from 'react';
import { BotIcon } from './BotIcon';
import type { WorldlineBoxBrowserApi } from '../../shared/browser';
import { botAppIdSchema, type BotAppId } from '../../shared/companion-apps';
import { BotBrowserContextCard } from './BotBrowserContext';
import { BotBrowserTabPicker } from './BotBrowserTabPicker';
import { BotPlatformAccounts } from './BotPlatformAccounts';
import type { useBotChatApps } from './useBotChatApps';
import { useBotCallDocument } from './call-pet';
import { BotAppIcon } from './BotAppIcon';
import './bot-apps.css';

export const appInfo = {
  box: { icon:'box', zh:'盒子', en:'Box', labelZh:'盒子', labelEn:'Box' },
  browser: { icon: 'world', zh: '浏览器', en: 'Browser', labelZh: '内置浏览器', labelEn: 'Built-in browser' },
  'asset-manager': { icon: 'assets', zh: '资产库', en: 'Assets', labelZh: '资产管理器', labelEn: 'Asset manager' },
  music: { icon: 'music', zh: '音乐', en: 'Music', labelZh: '音乐', labelEn: 'Music' },
  video: { icon: 'video', zh: '视频', en: 'Video', labelZh: '哔哩哔哩视频', labelEn: 'Bilibili video' },
} as const satisfies Record<BotAppId, { icon: Parameters<typeof BotIcon>[0]['name']; zh: string; en: string; labelZh: string; labelEn: string }>;
const appIds = botAppIdSchema.options;
type ChatApps = ReturnType<typeof useBotChatApps>;
type AppChoice = {
  id: BotAppId;
  icon: Parameters<typeof BotIcon>[0]['name'];
  name: string;
  label: string;
  title: string;
  attached: boolean;
  disabled: boolean;
  open(): void;
};

/** Read-only snapshot of the apps enabled when this message was sent. */
export function BotMessageApps({ ids, locale }: {
  ids: readonly BotAppId[]; locale: 'zh-CN' | 'en';
}) {
  const popover = useId(), zh = locale === 'zh-CN';
  const [open, setOpen] = useState(false);
  const apps = [...new Set(ids)].filter(id => Object.hasOwn(appInfo, id));
  if (!apps.length) return null;
  const names = apps.map(id => zh ? appInfo[id].zh : appInfo[id].en).join(zh ? '、' : ', ');
  const heading = zh ? '发送时已启用' : 'Enabled when sent';
  const title = heading + ' · ' + names;
  const preview = apps.slice(0, 2);
  return <>
    <button type="button" className="bot-message-apps" title={title} aria-label={title}
      popoverTarget={popover} aria-controls={popover}>
      {preview.map(id => <AppGlyph key={id} id={id} />)}
      {apps.length > preview.length && <span aria-hidden="true">+{apps.length - preview.length}</span>}
    </button>
    <section id={popover} popover="auto" className="bot-message-app-list" aria-label={title}
      onBeforeToggle={event => setOpen(event.newState === 'open')}>
      {open && <h4>{heading}</h4>}
      {open && apps.map(id => <div key={id}><AppGlyph id={id} />{zh ? appInfo[id].zh : appInfo[id].en}</div>)}
    </section>
  </>;
}

export function AppGlyph({ id }: { id: BotAppId }) {
  return <span className="bot-app-glyph" data-app={id} aria-hidden="true"><BotIcon name={appInfo[id].icon} /></span>;
}

export function BotAppAttachments({ locale, chatApps, onOpenBrowserContext, onError }: {
  locale: 'zh-CN' | 'en'; chatApps: ChatApps; onOpenBrowserContext?(id: string): void; onError(message: string): void;
}) {
  const { browserContext, clearBrowserContext } = chatApps;
  return <>
    {browserContext && <BotBrowserContextCard context={browserContext} locale={locale}
      onOpen={onOpenBrowserContext ? () => onOpenBrowserContext(browserContext.tabId) : undefined}
      onRemove={() => void clearBrowserContext().catch(error => onError(error instanceof Error ? error.message : String(error)))} />}
  </>;
}

export function BotApps({ locale, disabled, browserApi, chatApps, onOpenBrowserContext, openComputer }: {
  openComputer?(site?:boolean):void;
  locale: 'zh-CN' | 'en'; disabled?: boolean; browserApi?: WorldlineBoxBrowserApi; onOpenBrowserContext?(tabId: string): void;
  chatApps: Pick<ChatApps, 'apps' | 'browserContext' | 'connect' | 'detach' | 'attachBrowser' | 'onBrowserActivityChange'>;
}) {
  const { apps: attachedApps, browserContext, connect, detach, attachBrowser, onBrowserActivityChange } = chatApps;
  const zh = locale === 'zh-CN', root = useRef<HTMLDivElement>(null);
  const surface = useBotCallDocument();
  const [open, setOpen] = useState(false), [error, setError] = useState('');
  const [busy, setBusy] = useState<BotAppId[]>([]);
  const [view, setView] = useState<'apps' | 'browser' | 'accounts'>('apps');
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation(); setOpen(false); root.current?.querySelector('button')?.focus();
    };
    surface.addEventListener('pointerdown', outside); surface.addEventListener('keydown', escape);
    return () => { surface.removeEventListener('pointerdown', outside); surface.removeEventListener('keydown', escape); };
  }, [open, surface]);
  const update = async (id: BotAppId, operation: () => Promise<void>) => {
    setBusy(current => [...current, id]); setError('');
    try { await operation(); }
    catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      // Only a quick removal outside the picker needs to open it to show an error.
      if (!open) { setView('apps'); setOpen(true); }
    }
    finally { setBusy(current => current.filter(app => app !== id)); }
  };
  const apps = appIds.map<AppChoice>(id => {
    const attached = attachedApps.includes(id);
    const app = appInfo[id];
    const label = zh ? app.labelZh : app.labelEn;
    return { id, icon: app.icon, name: zh ? app.zh : app.en, label, attached,
      disabled: false,
      title: attached ? (zh ? '移除' : 'Remove ') + label : id === 'box'
        ? zh ? '盒子 · 启动器与插件、伙伴与消息、全局播放器与歌单、网络、外观、截图和录屏' : 'Box · Launcher, plugins, companions, messages, global player and playlists, network, appearance, screenshots and recording'
        : id === 'browser' ? zh ? '允许伙伴查看和操作所有内置浏览器标签页' : 'Allow companions to view and control all built-in browser tabs'
        : id === 'music' ? zh ? '搜索网易云、分享音乐并在当前对话播放' : 'Search NetEase Cloud Music, share and play in chat'
        : label,
      open: () => void update(id, () => attached ? detach(id) : connect(id)) };
  });
  const search = query.trim().toLocaleLowerCase();
  const visibleApps = apps.filter(app => (app.name + ' ' + app.label).toLocaleLowerCase().includes(search));
  const enabled = apps.filter(app => app.attached);
  const single = enabled.length === 1 ? enabled[0] : undefined;
  const trigger = zh ? '应用' : 'Apps';
  const summary = enabled.length ? (zh ? '已启用 · ' : 'Enabled · ') + enabled.map(app => app.name).join(zh ? '、' : ', ')
    : zh ? '连接应用' : 'Connect apps';
  return <div className="bot-apps" ref={root} data-enabled={enabled.length || undefined} data-app-id={single?.id}>
    <button type="button" className="bot-apps-trigger" disabled={disabled && !open} aria-label={trigger} title={summary}
      aria-description={summary} aria-expanded={open} aria-haspopup="dialog"
      onClick={() => { setOpen(value => !value); setView('apps'); setQuery(''); setError(''); }}>
      <BotIcon name="apps" /><span>{single?.name ?? trigger}</span>
      {enabled.length > 1 && <span className="bot-apps-count">{enabled.length}</span>}
    </button>
    {single && <button type="button" className="bot-apps-remove" disabled={disabled || busy.includes(single.id)}
      aria-label={single.title} title={single.title} onClick={single.open}><BotIcon name="close" /></button>}
    {open && <section className={`bot-apps-picker${view === 'browser' ? ' is-browser' : ''}`} role="dialog" aria-label={zh ? '连接应用' : 'Connect apps'}>
      {view === 'accounts' && browserApi && onOpenBrowserContext
        ? <BotPlatformAccounts api={browserApi} zh={zh} back={() => setView('apps')} open={id => { setOpen(false); if (openComputer) openComputer(true); else onOpenBrowserContext(id); }} />
        : view === 'browser' && browserApi ? <BotBrowserTabPicker api={browserApi} selectedTabId={browserContext?.tabId} locale={locale} onSelect={attachBrowser} onActivityChange={onBrowserActivityChange} onBack={() => setView('apps')} onDone={() => setView('apps')} /> : <>
        {apps.length > 6 && <label className="bot-browser-tab-search bot-app-search"><BotIcon name="search" /><input type="search"
          aria-label={zh ? '搜索应用' : 'Search apps'} placeholder={zh ? '搜索应用' : 'Search apps'} value={query} onChange={event => setQuery(event.target.value)} /></label>}
        <div className="bot-app-launch-title"><strong>{zh ? '应用' : 'Apps'}</strong><span>{zh ? '在此聊天中启用' : 'Available in this chat'}</span></div>
        <div className="bot-app-list">
          {visibleApps.map(app => {
            const loading = busy.includes(app.id);
            return <button key={app.id} type="button" className={`bot-app-choice${app.attached ? ' is-connected' : ''}`}
              aria-label={app.label} title={app.title} aria-pressed={app.attached} aria-busy={loading}
              disabled={disabled || loading || app.disabled} onClick={app.open}>
              <BotAppIcon app={app.id} /><span className="bot-app-name">{app.name}</span>
              {loading ? <span className="bot-app-loading" /> : app.attached &&
                <span className="bot-app-indicator"><BotIcon name="check" /></span>}
            </button>;
          })}
          {!visibleApps.length && <p className="bot-app-empty">{zh ? '找不到应用' : 'No apps found'}</p>}
        </div>
        {browserApi && attachedApps.includes('browser') && <div className="bot-browser-access">
          <span>{zh ? '可操作全部标签页' : 'All tabs accessible'}</span>
          <button type="button" aria-label={zh ? '指定参考页' : 'Choose reference page'} disabled={busy.includes('browser')} onClick={() => setView('browser')}>
            {zh ? '指定参考页' : 'Choose reference page'}<BotIcon name="chevron-right" />
          </button>
        </div>}
        {openComputer && <button type="button" className="bot-platform-entry bot-pc-entry" onClick={()=>{setOpen(false);openComputer();}}>
          <BotIcon name="monitor"/><span>{zh?'打开个人电脑':'Open personal computer'}</span><BotIcon name="chevron-right"/>
        </button>}
        {browserApi && onOpenBrowserContext && <button type="button" className="bot-platform-entry"
          onClick={() => { setView('accounts'); setError(''); }}>
          <BotIcon name="profile" /><span>{zh ? '平台账号' : 'Platform accounts'}</span>
          <small>{zh ? '本机共享' : 'Shared on this device'}</small><BotIcon name="chevron-right" />
        </button>}
      </>}
      {error && <p className="bot-apps-error" role="alert">{error}</p>}
    </section>}
  </div>;
}
