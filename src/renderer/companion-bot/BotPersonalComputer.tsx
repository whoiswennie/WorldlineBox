import { useCallback, useEffect, useRef, useState } from 'react';
import type { BotAppId } from '../../shared/companion-apps';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { BrowserState, WorldlineBoxBrowserApi } from '../../shared/browser';
import type { boxDestinations, ComputerCommand, ComputerStep, PersonalComputer } from '../../shared/companion-computer';
import { BotAppWorkbenches } from './BotAppWorkbench';
import { useVideoSurface } from './BotVideoCard';
import { BotIcon } from './BotIcon';

import type { useBotChatApps } from './useBotChatApps';
import './bot-personal-computer.css';

type Destination = typeof boxDestinations[number];
export interface ComputerDesktop {
  state: PersonalComputer;
  visible:boolean;
  notice:string;
  site:boolean;
  people: BotCompanion[];
  members?: BotCompanion[];
  switchOwner?(actor:BotCompanion):void;
  command(input:ComputerCommand):void;
  open(app:BotAppId):void;
  dismiss():void;
  browse(id?:string,url?:string):void;
  account(app:'music'|'video'):void;
  leaveSite():void;
  visit(destination:Destination):void;
  chat(id:string):void;
}
export interface ComputerWindow {
  room:string; actor:string; visible:boolean; site?:boolean;
}
interface Props {
  api:WorldlineBoxBotApi; browserApi?:WorldlineBoxBrowserApi;
  actor:BotCompanion;members:BotCompanion[];switchOwner(actor:BotCompanion):void; people:BotCompanion[]; active:boolean; locale:'zh-CN'|'en';
  window:ComputerWindow; dismiss():void;
  chatApps:ReturnType<typeof useBotChatApps>;
  visit(destination:Destination):void;
  chat(id:string):void;
  openAssets?():void;
}

export function BotPersonalComputer({api,browserApi,window:target,actor,people,members,switchOwner,active,locale,dismiss,chatApps,visit,chat,openAssets}:Props) {
  const room = target.room, id = actor.id, zh = locale === 'zh-CN';
  const [state,setState] = useState<PersonalComputer>();
  const [notice,setNotice] = useState('');
  const [site,setSite] = useState(target.site);
  const last = useRef<PersonalComputer | undefined>(undefined);
  const [previous,setPrevious] = useState(target);
  if (previous !== target) {
    setPrevious(target);
    if (target.site && target.visible) setSite(true);
  }
  const player = useVideoSurface(undefined,room,'chat',active && !!state?.opened.includes('video'));
  const request = useCallback(async (command:ComputerCommand) => {
    const result = await api.request({type:'computer',conversationId:room,companionId:id,command});
    if (!result.ok || !result.computer) throw Error(result.error || (zh ? '暂时无法打开个人电脑' : 'Computer unavailable'));
    const next = result.computer;
    if (next.companionId !== id || last.current && last.current.revision >= next.revision) return;
    if (last.current && (last.current.boot !== next.boot || !next.opened.length)) setSite(false);
    last.current = next;
    setState(next);
  },[api,id,room,zh]);
  useEffect(() => {
    let timer:ReturnType<typeof setTimeout>;
    const refresh = () => void request({action:'status'}).catch(cause=>setNotice(String(cause)));
    refresh();
    const off = api.onEvent(event => {
      if (event.type === 'changed' && (!event.conversationId || event.conversationId === room)) {
        clearTimeout(timer); timer=setTimeout(refresh,55);
      }
    });
    return () => { clearTimeout(timer); off(); };
  },[api,room,request]);
  useEffect(()=>{
    if (!site || !active || !target.visible || !browserApi || state?.active!=='browser') return;
    let timer:ReturnType<typeof setTimeout>, previous='', closed=false, revision=-1;
    const sync=(value:BrowserState)=>{
      if (closed || value.revision<revision) return;
      revision=value.revision;
      const tab=value.tabs.find(tab=>tab.id===value.activeTabId);
      const visible=tab && !value.companions?.paused && !value.companions?.pausedTabIds.includes(tab.id)
        && /^https?:/.test(tab.url) && !tab.loading;
      const key=visible ? JSON.stringify([tab.id,tab.url,tab.title]) : '';
      if (previous===key) return;
      previous=key;
      clearTimeout(timer);
      if (visible) timer=setTimeout(()=>void request({action:'tab',app:'browser',tabId:tab.id}).catch(()=>{}),300);
    };
    const off=browserApi.onChanged(sync);
    void browserApi.request({type:'state'}).then(reply=>{if(reply.ok && reply.state) sync(reply.state);}).catch(()=>{});
    return ()=>{ closed=true;off();clearTimeout(timer); };
  },[site,active,target.visible,state?.active,browserApi,request]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(()=>setNotice(''),4000);
    return () => clearTimeout(timer);
  },[notice]);
  const act = (work:Promise<unknown>) => void work.catch(cause=>setNotice(cause instanceof Error ? cause.message : String(cause)));
  if (!state) return target.visible && notice ? <div className="bot-pc-error" role="alert">
    {notice}<button type="button" onClick={dismiss}><BotIcon name="close"/></button></div> : null;
  const command = (command:ComputerCommand) => act(request(command));
  const browser = async (tabId?:string,url?:string) => {
    if (!browserApi) throw Error(zh ? '内置浏览器暂不可用' : 'Browser unavailable');
    const response = tabId ? await browserApi.request({type:'tab.select',id:tabId})
      : url ? await browserApi.request({type:'tab.new',url}) : undefined;
    if (response && !response.ok) throw Error(response.error);
    setSite(true);
  };
  const computer:ComputerDesktop = {
    state,visible:target.visible,site:!!site,notice,dismiss,command,people,chat,members,switchOwner,
    open(app) {
      act((async()=>{
        if (!state.enabled.includes(app)) await chatApps.connect(app);
        await request({action:'open',app});
        setSite(false);
        if (app === 'browser') await browser();
        if (app === 'asset-manager' && !state.steps.some(step=>step.app===app)) await request({action:'inspect',app});
      })());
    },
    visit(destination) {
      command({action:'visit',destination});
      if (destination==='player') return;
      if (destination!=='capture' && destination!=='record') dismiss();
      visit(destination);
    },
    leaveSite(){setSite(false);},
    browse(tabId,url){act(browser(tabId,url));},
    account(platform) {
      act((async()=>{
        if (!browserApi) return;
        const status = await browserApi.request({type:'platform.status',platform});
        const response = await browserApi.request({type:'platform.open',platform,manage:status.ok && (status.account==='signed-in'||status.account==='session')});
        if (!response.ok) throw Error(response.error);
        setSite(true);
      })());
    },
  };
  return <BotAppWorkbenches key={state.boot} api={api} browserApi={browserApi} computer={computer}
    message={computerMessage(state,actor.name,room)}
    author={actor} active={active} locale={locale} apps={state.enabled} videoPlayback={player}
    musicEnabled={active && chatApps.apps.includes('music')} onOpenUrl={url=>computer.browse(undefined,url)}
    onOpenBrowserContext={tabId=>computer.browse(tabId)} onOpenAssets={()=>{dismiss();openAssets?.();}}/>;
}

export function computerMessage(state:PersonalComputer,name:string,room:string) {
  const id = state.companionId;
  const steps = state.steps.filter(item=>state.opened.includes(item.app));
  for (const app of state.opened) if (!steps.some(item=>item.app===app)) {
    steps.unshift({app,tool:app,action:'home',id:'home-'+app,by:'user',status:'done',startedAt:0});
  }
  const current:ComputerStep|undefined = steps.findLast(item=>item.app===state.active);
  const running = current?.status === 'running';
  if (!steps.length) steps.push({app:'box',tool:'box',action:'home',id:'off',by:'user',status:'done',startedAt:0});
  return {id:'computer-'+id,conversationId:room,senderName:name,senderId:id,status:running?'running':'sent',appSteps:steps} as const;
}
