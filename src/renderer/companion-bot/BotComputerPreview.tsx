import { useLayoutEffect, useRef } from 'react';
import { enabledDesktopApps } from '../../shared/companion-apps';
import type { BotCompanion } from '../../shared/companion-bot';
import { appName } from './app-workbench-labels';
import { BotAppIcon } from './BotAppIcon';
import { useVisibleCard } from './BotAppLiveView';
import { BotAppSurface } from './BotAppSurface';
import { useCompanionMotion, type DesktopProps } from './BotAppWorkbench';
import { botAssetUrl } from './BotAvatar';
import { BotComputerCursor } from './BotComputerCursor';
import { BotIcon } from './BotIcon';

const noop=()=>{};

// Render the active app from the same state as the large desktop. The miniature
// never attaches an interactive browser, a second player or another window.
export function BotComputerPreview({actor,desktop,zh,open}:{
  actor:BotCompanion; desktop?:DesktopProps; zh:boolean; open():void;
}) {
  const ref=useRef<HTMLDivElement>(null);
  const state=desktop?.computer?.state;
  const app=state?.active;
  const maximized=app==='browser'||app==='video';
  const steps=desktop?.message.appSteps ?? [];
  const step=steps.findLast(entry=>entry.app===app);
  const visible=useVisibleCard(ref,!!desktop?.active && !!step);
  const motion=useCompanionMotion(steps,visible,true);
  const moving=step && state?.steps.some(item=>item.id===step.id && item.by==='companion') &&
    (step.status==='running' || motion.show===step.id);
  const title=actor.name+(zh?'的电脑':'’s computer');
  useLayoutEffect(()=>{
    const screen=ref.current;
    if (!screen || typeof ResizeObserver==='undefined') return;
    const resize=()=>screen.style.setProperty('--monitor-scale',String(screen.clientWidth/1280));
    const observer=new ResizeObserver(resize);
    observer.observe(screen);
    resize();
    return ()=>observer.disconnect();
  },[]);
  return <div className="bot-monitor" data-powered={!!app}>
    <div className="bot-monitor-title">
      <BotIcon name="monitor"/><strong>{title}</strong>
      <small>{!state ? '…' : app ? appName(app,zh) : zh?'已关机':'Off'}</small>
      <BotIcon name="fit-screen"/>
    </div>
    <div className="bot-monitor-screen" ref={ref} inert aria-hidden="true">
      {desktop && visible && step && <div className="bot-app-workbench bot-monitor-surface" data-app={app} data-animating={!!moving}>
        <div className="bot-desktop" data-maximized={maximized} style={{backgroundImage:'url("'+botAssetUrl('companion-call/scenes/evening.png')+'")'}}>
          <div className="bot-desktop-window">
            <BotAppSurface desktop={desktop} step={step} steps={steps.filter(entry=>entry.app===app)}
              front live large thumbnail reviewing={false} busy={false} maximized={maximized}
              select={noop} close={noop} expand={noop} minimize={noop} maximize={noop}/>
          </div>
          {!maximized && <div className="bot-desktop-dock">
            <BotAppIcon app="desktop"/><i/>
            {enabledDesktopApps(desktop.apps).map(id=><span key={id} data-open={state?.opened.includes(id)} aria-pressed={app===id}><BotAppIcon app={id}/></span>)}
            <i/><BotAppIcon app="history"/>
          </div>}
          {moving && <BotComputerCursor step={step} companion={actor} name={actor.name}/>}
        </div>
      </div>}
    </div>
    <button type="button" className="bot-monitor-open" aria-label={(zh?'打开':'Open ')+title} onClick={open}/>
  </div>;
}
