import type { BrowserRequest, BrowserTab } from '../../shared/browser';
import { Icon } from '../Icons';
import { builtinBotCompanion } from '../../shared/builtin-bot-companions';
import { BotPortraitImage } from '../companion-bot/BotAvatar';
import { useLocale } from '../i18n';
import type { BrowserCompanionActivity, BrowserCompanionFocus } from '../../shared/companion-browser';

function ViewerBadges({ viewers, avatars, b }: { viewers: BrowserCompanionFocus[]; avatars: boolean; b(key: string): string }) {
  const active = viewers.filter(viewer => viewer.active), idle = viewers.filter(viewer => !viewer.active);
  if (!active.length && (!avatars || !idle.length)) return null;
  const label = [active.length ? b('companionViewing') + ' · ' + active.map(item => item.companionName).join('、') : '',
    idle.length && avatars ? b('companionLastFocus') + ' · ' + idle.map(item => item.companionName).join('、') : ''].filter(Boolean).join('\n');
  return <span className="browser-tab-companions" role="img" aria-label={label} title={label}>
    {avatars ? <>
      {[...active, ...idle].slice(0, 2).map(viewer => {
        const fallback = [...viewer.companionName][0] || '?';
        const original = builtinBotCompanion(viewer.companionId)?.portrait;
        return <span key={viewer.companionId} aria-hidden="true" className={'browser-viewer' + (viewer.active ? ' is-viewing' : '')}>
          {viewer.avatar ? <BotPortraitImage key={viewer.avatar} url={viewer.avatar} fallback={fallback}
            crop={original?.url === viewer.avatar ? original.crop : undefined} /> : fallback}
        </span>;
      })}
      {viewers.length > 2 && <span className="browser-viewer-count">+{viewers.length - 2}</span>}
    </> : <Icon name="sparkles" size={13} />}
  </span>;
}

export function BrowserTabStrip({ tabs, activeId, run, b, activities = [], focuses = [], showCompanionAvatars = true }: {
  tabs: readonly BrowserTab[]; activeId?: string; run(request: BrowserRequest): unknown; b(key: string): string;
  activities?: readonly BrowserCompanionActivity[];
  focuses?: readonly BrowserCompanionFocus[]; showCompanionAvatars?: boolean;
}) {
  const { locale } = useLocale();
  const viewersFor = (id: string) => {
    const viewers = new Map<string, BrowserCompanionFocus>();
    for (const item of focuses) if (item.tabId === id && !viewers.get(item.companionId)?.active) viewers.set(item.companionId, item);
    for (const item of activities) if (item.tabId === id) viewers.set(item.companionId, { ...viewers.get(item.companionId), ...item, active: true });
    return [...viewers.values()];
  };
  return <div className="browser-tabs" role="tablist" aria-label={b('title')}>
    {tabs.map((tab, index) => <div className={'browser-tab' + (tab.id === activeId ? ' is-active' : '')} key={tab.id} data-tab-id={tab.id}
      onContextMenu={event => { event.preventDefault(); void run({ type: 'tab.contextMenu', id: tab.id, locale }); }}
      onAuxClick={event => { if (event.button === 1) { event.preventDefault(); void run({ type: 'tab.close', id: tab.id }); } }}
      onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}>
      <button type="button" className="browser-tab-select" role="tab" aria-selected={tab.id === activeId} tabIndex={tab.id === activeId ? 0 : -1}
        title={tab.title + '\n' + tab.url} onClick={() => void run({ type: 'tab.select', id: tab.id })}
        onKeyDown={event => {
          if (event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const target = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowLeft' ? tabs.length - 1 : 1)) % tabs.length;
          const strip = event.currentTarget.closest('.browser-tabs');
          void run({ type: 'tab.select', id: tabs[target]!.id });
          strip?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus();
        }}>
        <Icon name={tab.loading ? 'loader' : tab.pinned ? 'pin' : 'globe'} size={14} /><span>{tab.title}</span>
        <ViewerBadges viewers={viewersFor(tab.id)} avatars={showCompanionAvatars} b={b} />
      </button>
      {tab.audible || tab.muted ? <button type="button" className={'browser-tab-audio' + (tab.muted ? ' is-muted' : '')}
        aria-label={b(tab.muted ? 'unmuteTab' : 'muteTab') + ' · ' + tab.title} aria-pressed={tab.muted}
        title={b(tab.muted ? 'unmuteTab' : 'muteTab')} onClick={() => void run({ type: 'tab.mute', id: tab.id, muted: !tab.muted })}>
        <span role="img" aria-label={b(tab.muted ? 'tabMuted' : 'tabAudible')}><Icon name={tab.muted ? 'volume-off' : 'volume'} size={14} /></span>
      </button> : null}
      <button type="button" className="browser-tab-close" title={b('closeTab')} aria-label={b('closeTab') + ' ' + tab.title}
        onClick={() => void run({ type: 'tab.close', id: tab.id })}><Icon name="close" size={14} /></button>
    </div>)}
    <button type="button" className="browser-tab-new" title={b('newTab')} aria-label={b('newTab')} onClick={() => void run({ type: 'tab.new' })}><Icon name="plus" size={18} /></button>
  </div>;
}
