import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BotComputerPreview } from './BotComputerPreview';
import type { BotAppId } from '../../shared/companion-apps';
import type { BotCompanion, WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { WorldlineBoxBrowserApi } from '../../shared/browser';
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
  initialFullscreen?:boolean;
  notice:string;
  site:boolean;
  people: BotCompanion[];
  members?: BotCompanion[];
  switchOwner?(actor:BotCompanion):void;
  command(input:ComputerCommand):void;
  open(app:BotAppId):void;
  dismiss():void;
  browse(id?:string,url?:string):void;
  leaveSite():void;
  visit(destination:Destination):void;
  chat(id:string):void;
}
export interface ComputerWindow {
  room:string; actor:string; visible:boolean; site?:boolean; launch?:BotAppId; fullscreen?:boolean;
}
interface Props {
  api:WorldlineBoxBotApi; browserApi?:WorldlineBoxBrowserApi;
  actor:BotCompanion;members:BotCompanion[];switchOwner(actor:BotCompanion):void; people:BotCompanion[]; active:boolean; locale:'zh-CN'|'en';
  room:string; window?:ComputerWindow; dismiss():void;
  reportOpened(state:{room:string;actor:string;apps:BotAppId[]}):void;
  previewHost?:HTMLElement|null; openPreview():void;
  chatApps:ReturnType<typeof useBotChatApps>;
  visit(destination:Destination):void;
  chat(id:string):void;
  openAssets?():void;
}

export function BotPersonalComputer({api,browserApi,room,window:target,reportOpened,previewHost,openPreview,actor,people,members,switchOwner,active,locale,dismiss,chatApps,visit,chat,openAssets}:Props) {
  const id = actor.id, zh = locale === 'zh-CN';
  const [state,setState] = useState<PersonalComputer>();
  const [notice,setNotice] = useState('');
  const [site,setSite] = useState(target?.site);
  const last = useRef<PersonalComputer | undefined>(undefined);
  const [previous,setPrevious] = useState(target);
  if (previous !== target) {
    setPrevious(target);
    setSite(!!target?.site && target.visible);
  }
  const player = useVideoSurface(undefined,room,'chat',active && !!state?.opened.includes('video'));
  const request = useCallback(async (command:ComputerCommand) => {
    const result = await api.request({type:'computer',conversationId:room,companionId:id,command});
    if (!result.ok || !result.computer) throw Error(result.error || (zh ? '暂时无法打开个人电脑' : 'Computer unavailable'));
    const next = result.computer;
    if (next.companionId !== id || last.current && last.current.revision >= next.revision) return;
    if (last.current?.opened.length && (last.current.boot !== next.boot || !next.opened.length)) setSite(false);
    if (!last.current || last.current.opened.join() !== next.opened.join()) {
      reportOpened({room,actor:id,apps:next.opened});
    }
    last.current = next;
    setState(next);
  },[api,id,room,zh,reportOpened]);
  const launchApp = useCallback(async (app:BotAppId) => {
    await request({action:'open',app});
    setSite(false);
    if (app === 'asset-manager' && !last.current?.steps.some(step=>step.app===app)) await request({action:'inspect',app});
  },[request]);
  const launched = useRef<ComputerWindow | undefined>(undefined);
  useEffect(() => {
    if (!target?.visible || !target.launch || launched.current===target) return;
    launched.current=target;
    // A message shortcut may open an enabled app, but must never grant permission.
    void launchApp(target.launch).catch(cause=>setNotice(String(cause)));
  },[target,launchApp]);
  useEffect(() => {
    let timer:ReturnType<typeof setTimeout>|undefined;
    const refresh = () => {
      timer=undefined;
      void request({action:'status'}).catch(cause=>setNotice(String(cause)));
    };
    refresh();
    const off = api.onEvent(event => {
      if (event.type === 'changed' && (!event.conversationId || event.conversationId === room)) {
        timer ??= setTimeout(refresh,55);
      }
    });
    return () => { clearTimeout(timer); off(); };
  },[api,room,request]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(()=>setNotice(''),4000);
    return () => clearTimeout(timer);
  },[notice]);
  const act = (work:Promise<unknown>) => void work.catch(cause=>setNotice(cause instanceof Error ? cause.message : String(cause)));
  if (!state) return <>
    {previewHost && createPortal(<BotComputerPreview actor={actor} zh={zh} open={openPreview}/>,previewHost)}
    {target?.visible && notice && <div className="bot-pc-error" role="alert">
      {notice}<button type="button" onClick={dismiss}><BotIcon name="close"/></button></div>}
  </>;
  const command = (command:ComputerCommand) => act(request(command));
  const browser = async (tabId?:string,url?:string) => {
    if (!browserApi) throw Error(zh ? '内置浏览器暂不可用' : 'Browser unavailable');
    const response = tabId ? await browserApi.request({type:'tab.select',id:tabId})
      : url ? await browserApi.request({type:'tab.new',url}) : undefined;
    if (response && !response.ok) throw Error(response.error);
    setSite(true);
  };
  const computer:ComputerDesktop = {
    state,visible:!!target?.visible,initialFullscreen:target?.fullscreen,site:!!site,notice,dismiss,command,people,chat,members,switchOwner,
    open(app) {
      act((async()=>{
        if (!chatApps.apps.includes(app)) await chatApps.connect(app);
        await launchApp(app);
      })());
    },
    visit(destination) {
      if (destination==='assets') {computer.open('asset-manager');return;}
      command({action:'visit',destination});
      if (destination==='player' || destination==='appearance') return;
      if (destination!=='capture' && destination!=='record') dismiss();
      visit(destination);
    },
    leaveSite(){setSite(false);},
    browse(tabId,url){act(browser(tabId,url));},
  };
  const message=computerMessage(state,actor.name,room);
  return <>
    {previewHost && createPortal(<BotComputerPreview actor={actor} zh={zh} open={openPreview}
      desktop={{api,computer,message,author:actor,active:active && !target?.visible,locale,apps:chatApps.apps,
        musicEnabled:false,onOpenUrl:()=>{}}}/>,previewHost)}
    {target && <BotAppWorkbenches key={state.boot} api={api} browserApi={browserApi} computer={computer}
    message={message}
    author={actor} active={active} locale={locale} apps={chatApps.apps} videoPlayback={player}
    musicEnabled={active && chatApps.apps.includes('music')} onOpenUrl={url=>computer.browse(undefined,url)}
    onOpenNetwork={()=>{ dismiss();visit('network'); }} onScreenshot={()=>visit('capture')}
    onOpenBrowserContext={tabId=>computer.browse(tabId)} onOpenAssets={()=>{dismiss();openAssets?.();}}/>}
  </>;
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
