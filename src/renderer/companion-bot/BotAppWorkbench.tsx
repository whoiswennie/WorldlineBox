import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { BotAppItem, BotAppStep } from '../../shared/companion-app-workbench';
import type { ComputerDesktop } from './BotPersonalComputer';
import { botAppIdSchema, type BotAppId } from '../../shared/companion-apps';
import type { BotCompanion, BotMessage, WorldlineBoxBotApi } from '../../shared/companion-bot';
import type { WorldlineBoxBrowserApi } from '../../shared/browser';
import { BotAvatar, botAssetUrl } from './BotAvatar';
import { BotAppIcon } from './BotAppIcon';
import { BotIcon } from './BotIcon';
import type { VideoSurface } from './BotVideoCard';
import { useVisibleCard } from './BotAppLiveView';
import { BotAppSurface } from './BotAppSurface';
import { BotComputerCursor } from './BotComputerCursor';
import { actionLabel, appName, stepSubject, stepStatus } from './app-workbench-labels';
import './bot-app-workbench.css';
import './bot-app-media.css';

const NativeBrowser = lazy(()=>import('../browser/BrowserPage').then(page=>({default:page.BrowserPage})));

export interface WorkbenchControls {
  api: WorldlineBoxBotApi;
  browserApi?: WorldlineBoxBrowserApi;
  active: boolean;
  author?: BotCompanion;
  mention?: string;
  topicId?: string;
  onOpenAssets?(): void;
  onOpenExecution?(): void;
  onOpenComputer?(): void;
  onOpenSite?(tabId?:string,url?:string):void;
}
export type DesktopProps = WorkbenchControls & {
  computer?: ComputerDesktop;
  message: Pick<BotMessage,'appSteps'|'id'|'status'|'senderName'|'senderId'|'conversationId'|'progress'|'parts'>; locale: 'zh-CN' | 'en'; apps: readonly BotAppId[];
  videoPlayback?: VideoSurface; musicEnabled: boolean;
  onOpenUrl(url: string): void; onOpenBrowserContext?(id: string): void;
};

// Very fast calls can start and finish between two IPC updates. Let the pointer
// visit the corresponding controls briefly, without repeating any tool calls.
function useCompanionMotion(steps:readonly BotAppStep[],visible:boolean,actorOnly:boolean) {
  const [show,setShow] = useState('');
  const shown = useRef(new Set<string>());
  const pending = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const cancel=useCallback(()=>{
    clearTimeout(timer.current);timer.current=undefined;pending.current=[];setShow('');
  },[]);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  useEffect(()=>{
    const time=Date.now();
    if (!visible || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    for (const row of steps) {
      if (actorOnly && (!('by' in row) || row.by!=='companion') || shown.current.has(row.id)) continue;
      if (row.status==='running') continue;
      shown.current.add(row.id);
      if (row.status==='done' && row.finishedAt && time-row.finishedAt<1800 && row.finishedAt-row.startedAt<1400) pending.current.push(row.id);
    }
    pending.current=pending.current.slice(-4);
    const play=()=>{
      const next=pending.current.shift();
      setShow(next||'');
      timer.current=next ? setTimeout(play,pending.current.length ? 1150 : 1760) : undefined;
    };
    if (!timer.current && pending.current.length) timer.current=setTimeout(play,0);
  },[steps,visible,actorOnly]);
  return {show:visible?show:'',cancel};
}

export function BotAppWorkbenches(props: DesktopProps) {
  const { message, locale, api, active, topicId, mention } = props;
  const steps = message.appSteps!;
  const pc = props.computer;
  const apps = pc?.state.opened ?? [...new Set(steps.map(step => step.app))];
  const installed = pc ? botAppIdSchema.options : apps;
  const off = !!pc && !apps.length;
  const zh = locale === 'zh-CN', running = message.status === 'running';
  const panel = useRef<HTMLDialogElement>(null);
  const [large, setLarge] = useState(!!pc);
  const dismiss = pc?.dismiss;
  const [history, setHistory] = useState(false);
  const [replay, setReplay] = useState<number>();
  const [onDesktop, setMinimized] = useState(false);
  const minimized = off || onDesktop;
  const [maximized, setMaximized] = useState(false);
  const [pinned, setPinned] = useState('');
  const [chosen, setChosen] = useState<BotAppId>();
  const [feedback, setFeedback] = useState(''), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [instruction, setInstruction] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const visible = useVisibleCard(panel, active && (running || large));
  const last = (pc && steps.findLast(item => item.app === pc.state.active)) ??
    steps.findLast(item => item.status === 'running') ?? steps.at(-1)!;
  const reviewing = replay !== undefined && !running;
  const following = !pinned && !chosen;
  const motion=useCompanionMotion(steps,active && (!pc || pc.visible && !!pc.members && !pc.site) &&
    following && !history && !minimized && !reviewing,!!pc);
  const moving = motion.show && steps.find(item=>item.id===motion.show && apps.includes(item.app));
  const focused = (reviewing && steps[replay]) || steps.find(item => item.id === pinned) || steps.findLast(item => item.app === chosen) || (last.status==='running' ? last : moving) || last;
  const name = message.senderName, title = name + (zh ? '的电脑' : '’s computer');
  const current = running && last.status === 'running';
  const canGuide = running && !!topicId && !pc;
  const screen = useRef<HTMLDivElement>(null);
  const resetPosition = () => { screen.current?.style.removeProperty('translate'); };
  const follow = useCallback(() => {
    setReplay(undefined); setPinned(''); setChosen(undefined); setMinimized(false); setHistory(false); resetPosition();
  }, []);
  const activate = (app: BotAppId, stepId = '') => {
    setReplay(undefined); setChosen(app); setPinned(stepId); setMinimized(false); setHistory(false); resetPosition();
  };
  const expand = () => { if (!panel.current?.open) { panel.current?.showModal(); setLarge(true); resetPosition(); } };
  const close = useCallback(() => {
    panel.current?.close(); dismiss?.(); setLarge(!!dismiss); setMaximized(false); setFeedback(''); setError(''); follow();
  }, [follow,dismiss]);
  const pcVisible = pc?.visible;
  useLayoutEffect(() => {
    if (pcVisible && active && !panel.current?.open) {
      panel.current?.showModal();
      // Give the desktop focus, so Enter cannot accidentally reboot the computer.
      panel.current?.focus({preventScroll:true});
    }
    if (pcVisible === false) panel.current?.close();
  }, [pcVisible,active]);
  useEffect(() => { if (!active && panel.current?.open) close(); }, [active,close]);
  useEffect(() => {
    if (replay === undefined) return;
    const timer = setTimeout(() => setReplay(replay + 1 < steps.length && active && !running ? replay + 1 : undefined), 2200);
    return () => clearTimeout(timer);
  },[replay,steps.length,active,running]);
  const perform = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(''); setFeedback('');
    try { await work(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const liveReply=pc?.state.steps.find(item=>item.id===last.id && item.status==='running' && item.by==='companion')?.messageId;
  const stop = () => perform(async () => {
    const result = await api.request({ type: 'reply.cancel', messageId: liveReply ?? message.id });
    if (!result.ok) throw Error(result.error || (zh ? '未能停止' : 'Could not stop'));
    setFeedback(zh ? '已请求停止本轮回复' : 'Stop requested');
  });
  const send = () => perform(async () => {
    if (!topicId || !instruction.trim() || !running) return;
    const content = (mention ? '@' + mention + ' ' : '') + instruction.trim();
    const result = await api.request({ type: 'message.send', conversationId: message.conversationId,
      topicId, delivery: 'steer', content, requestId: crypto.randomUUID() });
    if (!result.ok) throw Error(result.error || (zh ? '发送失败' : 'Could not send'));
    setFeedback(result.guiding ? zh ? '已补充到当前任务' : 'Guidance sent' : zh ? '已作为新消息发送' : 'Sent as a new message');
    setInstruction('');
  });
  const choose = (item: BotAppItem) => {
    expand();
    const ref = item.assetId || item.trackId || item.videoId;
    setInstruction((zh ? '请用「' + item.title + '」' : 'Use “' + item.title + '”') + (ref ? ' (' + ref + ')' : ''));
    input.current?.focus();
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    const node = screen.current;
    if (!node || !large || maximized || event.button || !(event.target as HTMLElement).closest('.bot-window-bar')
      || (event.target as HTMLElement).closest('button')) return;
    const start = node.getBoundingClientRect(), area = node.parentElement!.getBoundingClientRect();
    const left = area.left + node.offsetLeft, top = area.top + node.offsetTop;
    const x = event.clientX, y = event.clientY;
    node.setPointerCapture(event.pointerId);
    node.onpointermove = next => {
      const px = Math.min(area.right - start.width, Math.max(area.left, start.left + next.clientX - x));
      const py = Math.min(area.bottom - start.height, Math.max(area.top, start.top + next.clientY - y));
      node.style.translate = (px - left) + 'px ' + (py - top) + 'px';
    };
    node.onlostpointercapture = () => { node.onpointermove = null; node.onlostpointercapture = null; };
  };
  const showHistory = () => { expand(); setReplay(undefined); setHistory(value => !value); };
  const minimize = () => { setReplay(undefined); setMinimized(true); setMaximized(false); setHistory(false); resetPosition(); };
  const maximize = () => { expand(); resetPosition(); setMaximized(!maximized); };
  const launch = (app:BotAppId) => {
    if (!pc) { activate(app); return; }
    follow(); pc.open(app);
  };
  const toggleLabel = large ? zh ? '收起' : 'Collapse ' : zh ? '放大' : 'Expand ';
  const status = pc && !reviewing && !current ? off ? zh ? '已关机' : 'Off' : zh ? '已开机' : 'On' : reviewing ? (zh ? '回看 ' : 'Replay ') + (replay + 1) + ' / ' + steps.length :
    current ? (zh ? '正在' : '') + actionLabel(last, zh) : stepStatus(last, zh);
  const pointer = active && !pc?.site && (!pc || pc.visible && (reviewing || pc.state.steps.some(item => item.id === focused.id && item.by === 'companion'))) && !minimized && !history && following && (running || reviewing || !!moving) && props.apps.includes(focused.app);
  return <div className="bot-app-slot" data-personal={!!pc}>
    <dialog ref={panel} className="bot-app-workbench" role={large ? 'dialog' : 'region'} aria-label={title}
      onPointerDownCapture={motion.cancel} onKeyDownCapture={motion.cancel}
      data-animating={!!pointer} data-personal={!!pc} data-device-owner={message.senderId} data-device-room={message.conversationId} data-powered={!off} data-app={focused.app} data-expanded={large} data-state={last.status}
      onCancel={event => { event.preventDefault(); if (pc?.site) pc.leaveSite(); else if (history) setHistory(false); else close(); }}
      onClick={event => {
        if (event.target === panel.current && large) {
          const rect = panel.current.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close();
        } else if (!large && !(event.target as HTMLElement).closest('button,input,webview,select,textarea,a')) expand();
      }}>
      <header className="bot-computer-head">
        <BotAvatar companion={props.author} name={name}/><strong title={title}>{title}</strong>
        {pc?.members && pc.members.length>1 && !pc.site && <details className="pc-owners">
          <summary aria-label={zh?'切换伙伴电脑':'Switch computer'}><BotIcon name="chevron-down"/></summary>
          <div>{pc.members.map(actor=><button key={actor.id} type="button" aria-pressed={actor.id===message.senderId}
            onClick={event=>{event.currentTarget.closest('details')?.removeAttribute('open');pc.switchOwner?.(actor);}}>
            <BotAvatar companion={actor} name={actor.name}/>{actor.name}</button>)}</div>
        </details>}
        <span className="bot-computer-state" role="status"><i />{status}</span>
        <div />
        {(!following || minimized) && running && <button type="button" className="bot-app-follow" onClick={follow}>
          {zh ? '跟随伙伴' : 'Follow live'}</button>}
        {!running && (!pc || !pc.site && steps.some(step=>'by' in step && step.by==='companion')) && <button type="button" className="bot-app-replay" title={zh ? '根据操作记录回看，不会重新执行' : 'Review saved steps without running actions'}
          onClick={() => { follow(); if (!reviewing) setReplay(0); }}>
          <BotIcon name={reviewing ? 'stop' : 'history'}/>{reviewing ? zh ? '结束回看' : 'End replay' : zh ? '回看' : 'Replay'}</button>}
        {props.onOpenComputer && <button type="button" className="bot-enter-pc"
          title={zh ? '打开个人电脑' : 'Open personal computer'} onClick={() => { if (large) close(); props.onOpenComputer?.(); }}>
          <BotIcon name="monitor"/>{large ? zh ? '个人电脑' : 'Computer' : null}</button>}
        {pc && liveReply && <button type="button" className="bot-pc-stop" disabled={busy} onClick={stop}>
          <BotIcon name="stop"/>{zh?'停止本轮':'Stop turn'}</button>}
        {pc?.site && <button type="button" className="bot-pc-back" onClick={pc.leaveSite}>
          <BotIcon name="arrow-left"/>{zh ? '返回电脑' : 'Back to desktop'}</button>}
        {pc && !off && !pc.site && <>
          <button type="button" onClick={() => {follow();pc.command({action:'restart'});}}><BotIcon name="rotate-right"/>{zh ? '重启' : 'Restart'}</button>
          <button type="button" onClick={() => {follow();pc.command({action:'shutdown'});}}><BotIcon name="power"/>{zh ? '关机' : 'Shut down'}</button>
        </>}
        <button type="button" className="bot-app-expand" aria-label={toggleLabel + title} title={toggleLabel + title}
          aria-expanded={large} onClick={large ? close : expand}><BotIcon name={large ? 'close' : 'fit-screen'} /></button>
      </header>
      {pc?.site && pc.visible && active && <div className="bot-pc-site"><Suspense fallback={null}>
        <NativeBrowser api={props.browserApi} active inComputer onOpenNetwork={()=>pc.visit('network')} onOpenAssets={props.onOpenAssets}/>
      </Suspense></div>}
      <div hidden={!!pc?.site} className="bot-desktop" data-maximized={maximized} style={{ backgroundImage:'url("' + botAssetUrl('companion-call/scenes/evening.png') + '")' }}>
        {pc && <div className="bot-computer-toast" role="status">{pc.notice||error||(liveReply?feedback:'')}</div>}
        {minimized && <div className="bot-desktop-home">
          <BotAvatar companion={props.author} name={name} />
          <strong>{name}</strong>
          {off && !!pc.state.enabled.length && <button type="button" className="bot-pc-start" onClick={() => {follow();pc.command({action:'start'});}}>
            <BotIcon name="power"/>{zh ? '开机' : 'Power on'}</button>}
          {pc && <small>{off && !pc.state.enabled.length ? zh ? '打开一个应用来启动个人电脑' : 'Open an app to start' :
            zh ? '你和' + name + '共用这台电脑' : 'Shared with ' + name}</small>}
          <div>{installed.map(app => <button key={app} type="button" aria-label={appName(app,zh)} onClick={() => launch(app)}>
            <BotAppIcon app={app}/>{appName(app, zh)}
            {pc && !pc.state.enabled.includes(app) && <small>{zh ? '启用并打开' : 'Enable & open'}</small>}</button>)}</div>
        </div>}
        <div className="bot-desktop-window" hidden={minimized} ref={screen} onPointerDown={event => {
          if (reviewing || !pc && running && following && (event.target as HTMLElement).closest('button,.bot-os-result')) activate(focused.app, focused.id);
          drag(event);
        }}>
          {apps.map(app => {
            const own = steps.filter(step => step.app === app);
            const front = focused.app === app;
            const step = front ? focused : own.at(-1)!;
            return <BotAppSurface key={app} desktop={props} step={step} steps={own} front={front} large={large} reviewing={reviewing}
              live={visible && !minimized && front && running && step === last} busy={busy}
              select={id => pc && !id ? follow() : activate(app,id)} choose={canGuide ? choose : undefined} expand={expand} close={close}
              minimize={minimize} maximize={maximize} maximized={maximized} />;
          })}
        </div>
        {!maximized && !off && <nav className="bot-desktop-dock" aria-label={zh ? '当前应用' : 'Open apps'}>
          <button type="button" aria-label={zh ? '显示桌面' : 'Show desktop'} title={zh ? '显示桌面' : 'Show desktop'}
            onClick={minimized ? follow : minimize}><BotAppIcon app="desktop" /></button>
          <i />
          {installed.map(app => <button type="button" key={app} aria-label={appName(app,zh)} title={appName(app,zh)}
            aria-pressed={!minimized && focused.app === app} data-live={steps.some(step => step.app === app && step.status === 'running')}
            data-open={apps.includes(app)} onClick={() => launch(app)}><BotAppIcon app={app}/></button>)}
          <i />
          <button type="button" title={zh ? '操作记录' : 'Activity'} aria-label={zh ? '操作记录' : 'Activity'}
            aria-expanded={history} onClick={showHistory}><BotAppIcon app="history"/></button>
        </nav>}
        {pointer && <BotComputerCursor key={String(large) + String(maximized)} step={focused} companion={props.author} name={name}/>}
        {history && <div className="bot-activity-shade" onClick={event => { if (event.target === event.currentTarget) setHistory(false); }}>
          <aside className="bot-app-history">
            <div><strong>{zh ? '操作记录' : 'Activity'}</strong>
              <button type="button" onClick={follow}>{zh ? '跟随伙伴' : 'Follow live'}</button>
              <button type="button" onClick={() => setHistory(false)} aria-label={zh ? '关闭记录' : 'Close activity'}><BotIcon name="close" /></button>
            </div>
            {pc && !pc.state.steps.length && <p>{zh ? '还没有操作记录' : 'No activity yet'}</p>}
            {steps.filter(item=>item.action!=='home').slice().reverse().map(item => <button type="button" key={item.id} aria-pressed={item.id === focused.id}
              onClick={() => activate(item.app,item.id)}>
              <BotAppIcon app={item.app}/><span><strong>{actionLabel(item,zh)} {stepSubject(item)}</strong>
                <small>{pc && (pc.state.steps.find(entry=>entry.id === item.id)?.by === 'user' ? zh ? '我 · ' : 'Me · ' : name + ' · ')}{new Date(item.startedAt).toLocaleTimeString(locale,{hourCycle:'h23'})} · {stepStatus(item,zh)}</small></span>
              <BotIcon name="chevron-right" />
            </button>)}
          </aside>
        </div>}
      </div>
      {!pc && large && (running || feedback || error) && <footer className="bot-app-controls">
        {canGuide && <form onSubmit={event => { event.preventDefault(); void send(); }}>
          <BotAvatar companion={props.author} name={name} />
          <input ref={input} aria-label={zh ? '补充指令' : 'Guide task'} placeholder={zh ? '告诉' + name + '接下来怎么做…' : 'Guide ' + name + '…'}
            maxLength={4000} value={instruction} onChange={event => setInstruction(event.target.value)} disabled={busy} />
          <button type="submit" title={zh ? '发送' : 'Send'} aria-label={zh ? '发送' : 'Send'} disabled={busy || !instruction.trim()}><BotIcon name="arrow"/></button>
        </form>}
        {running && <button type="button" disabled={busy} onClick={() => void stop()}><BotIcon name="stop"/>{zh ? '停止本轮' : 'Stop turn'}</button>}
        {(error || feedback) && <small role={error ? 'alert' : 'status'}>{error || feedback}</small>}
      </footer>}
    </dialog>
  </div>;
}
