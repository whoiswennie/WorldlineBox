import { lazy, Suspense, useEffect, useEffectEvent, useState, type ReactNode } from 'react';
import type { BrowserState, WorldlineBoxBrowserApi } from '../../shared/browser';
import { BotIcon } from './BotIcon';

const BrowserPage = lazy(() => import('../browser/BrowserPage').then(page => ({default: page.BrowserPage})));

interface Props {
  api: WorldlineBoxBrowserApi;
  active: boolean;
  zh: boolean;
  tabId?: string;
  controls: ReactNode;
  onTab?(id: string): void;
  onOpenNetwork(): void;
  onOpenAssets?(): void;
  onScreenshot?(): void;
}

/** Attach the real tab once. Subsequent tab changes belong to the user until
 * the companion actually moves to another page. Never navigate during replay. */
export function ComputerBrowser({api, active, zh, tabId, controls, onTab, ...actions}: Props) {
  const [selection, setSelection] = useState<{id: string; missing: boolean}>();
  // Acknowledging the user’s own navigation must not unmount BrowserPage.
  // Detaching the native view even for a frame can pause HTML video.
  const [reported, setReported] = useState<string>();
  if (reported && reported === tabId) {
    setSelection({id:reported, missing:false});
    setReported(undefined);
  }
  const ready = !tabId || selection?.id === tabId;
  const missing = tabId && selection?.id === tabId && selection.missing;
  useEffect(() => {
    if (!tabId || ready || !active) return;
    let disposed = false;
    void api.request({type:'tab.select', id:tabId}).then(reply => {
      if (!disposed) setSelection({id:tabId, missing:!reply.ok});
    }).catch(() => { if (!disposed) setSelection({id:tabId, missing:true}); });
    return () => { disposed = true; };
  }, [api, active, tabId, ready]);

  const remember = useEffectEvent((id:string) => {
    setReported(id === tabId ? undefined : id);
    onTab?.(id);
  });
  const sync = !!onTab;
  useEffect(() => {
    if (!active || !ready || missing || !sync) return;
    let timer:ReturnType<typeof setTimeout>, previous:string|undefined, closed=false, revision=-1;
    const update = (value:BrowserState) => {
      if (closed || value.revision < revision) return;
      revision = value.revision;
      const tab = value.tabs.find(item => item.id === value.activeTabId);
      const allowed = tab && !value.companions?.paused && !value.companions?.pausedTabIds.includes(tab.id)
        && /^https?:/.test(tab.url) && !tab.loading;
      const key = allowed ? JSON.stringify([tab.id,tab.url,tab.title]) : '';
      if (key === previous) return;
      const initial = previous === undefined;
      previous = key;
      clearTimeout(timer);
      if (allowed && !(initial && tab.id === tabId)) timer=setTimeout(() => remember(tab.id),300);
    };
    const off = api.onChanged(update);
    void api.request({type:'state'}).then(reply=>{if(reply.ok && reply.state) update(reply.state);}).catch(()=>{});
    return () => { closed=true; off(); clearTimeout(timer); };
  }, [api,active,ready,missing,sync,tabId]);

  const caption = <div className="bot-os-sizing">{controls}</div>;
  return <section className="bot-os-app bot-native-browser" data-app="browser" aria-label={zh?'浏览器':'Browser'}>
    {!ready || missing ? <>
      <div className="browser-titlebar"><div className="browser-tabs"/>{caption}</div>
      <div className="bot-os-empty" role="status"><BotIcon name="world"/>
        {missing ? zh?'这个标签页已关闭或暂不可用':'This tab is closed or unavailable' : zh?'正在打开标签页…':'Opening tab…'}
        {missing && <button type="button" onClick={()=>setSelection({id:tabId!,missing:false})}>
          {zh?'查看当前浏览器':'Show current browser'}</button>}
      </div>
    </> : <Suspense fallback={null}>
      <BrowserPage api={api} active={active} windowControls={caption} {...actions}/>
    </Suspense>}
  </section>;
}
