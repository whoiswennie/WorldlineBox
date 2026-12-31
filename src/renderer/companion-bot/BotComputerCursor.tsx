import { useLayoutEffect, useRef } from 'react';
import type { BotAppStep } from '../../shared/companion-app-workbench';
import type { BotCompanion } from '../../shared/companion-bot';
import { BotAvatar } from './BotAvatar';
import { boxDestination } from './ComputerBox';

type Position = { x: number; y: number };

// The cursor is a passive overlay. Only the native controller sends page input.
// Browser coordinates are relative to the original viewport, including zoom.
// For non-graphical tools, animate towards the controls representing that step.
export function BotComputerCursor({ step, companion, name }: {
  step: BotAppStep; companion?: BotCompanion; name: string;
}) {
  const cursor = useRef<HTMLDivElement>(null);
  const previous = useRef<{app: string; step: string; dock: boolean} | undefined>(undefined);
  const { id, app, action, status, pointer } = step;
  const destination=boxDestination(step);
  const count = step.items?.length || 0, px = pointer?.x, py = pointer?.y;
  useLayoutEffect(() => {
    const node = cursor.current, root = node?.parentElement;
    const surface = root?.querySelector<HTMLElement>('.bot-os-app:not([hidden])');
    if (!node || !root || !surface) return;
    let animation: Animation | undefined, frame: number | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const move = (target: HTMLElement | null, x: number, y: number, click: boolean, immediate = false) => {
      if (!target || !target.offsetWidth) return;
      const bounds = root.getBoundingClientRect(), rect = target.getBoundingClientRect();
      let width = rect.width, height = rect.height;
      const cover=target instanceof HTMLImageElement && app==='browser';
      const ratio=root.clientWidth ? bounds.width/root.clientWidth : 1;
      if (target instanceof HTMLImageElement && target.naturalWidth) {
        const scale = (cover ? Math.max : Math.min)(width / target.naturalWidth, height / target.naturalHeight);
        width = scale * target.naturalWidth; height = scale * target.naturalHeight;
      }
      const point = { x: rect.left - bounds.left + (rect.width - width) / 2 + width * x,
        y: rect.top - bounds.top + (cover ? 0 : (rect.height - height) / 2) + height * y };
      if (point.x < 0 || point.x > bounds.width || point.y < 0 || point.y > bounds.height) return;
      const current = node.getBoundingClientRect();
      const start = previous.current ? {x: current.left - bounds.left, y:current.top - bounds.top}
        : {x:bounds.width * .5, y:bounds.height * .91};
      previous.current = { app, step:id, dock: target === dock };
      node.dataset.flip = String(point.x > bounds.width - 112);
      node.dataset.up = String(point.y > bounds.height - 56);
      node.style.visibility = 'visible';
      const transform = (at: Position) => 'translate3d(' + at.x/ratio + 'px,' + at.y/ratio + 'px,0)';
      const end = transform(point);
      node.style.transform = end;
      animation?.cancel();
      if (immediate || reduced || !node.animate) return;
      const arc = {x: start.x * .55 + point.x * .45, y: start.y * .55 + point.y * .45 - Math.min(42, Math.abs(point.x - start.x) * .28)};
      animation = node.animate([
        {transform:transform(start)}, {transform:transform(arc),offset:.42}, {transform:end,offset:.78},
        {transform:end + (click ? ' scale(.86)' : ''),offset:.89}, {transform:end},
      ], {duration:460,easing:'cubic-bezier(.31,.05,.22,1)'});
      if (click) node.querySelector('i')?.animate([{transform:'scale(.2)',opacity:.9},{transform:'scale(1.6)',opacity:0}],
        { delay:255, duration:460, easing:'ease-out' });
    };
    const query = (selector: string) => surface.querySelector<HTMLElement>(selector);
    const field = query('.bot-app-action');
    const dock = root.querySelector<HTMLElement>('.bot-desktop-dock [aria-pressed=true]');
    const boxModule = query('[data-module="'+destination+'"]') || query('.bot-box-nav [aria-pressed=true]');
    const category = query('.pc-discovery [aria-pressed=true]');
    const highlight = (target:HTMLElement) => {
      if (!reduced) target.animate?.([{boxShadow:'inset 0 0 0 2px #7684ff94',backgroundColor:'#8798ff26'},{}],
        {delay:275,duration:635,easing:'ease-out'});
    };
    const performSearch = () => {
      move(field,.45,.54,true);
      if (field && !reduced) {
        const typed=query('.bot-app-action input')||query('.bot-app-action span');
        if (typed && step.subject) {
          const width=Math.min(typed.offsetWidth,step.subject.length*parseFloat(getComputedStyle(typed).fontSize));
          typed.animate?.([{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0 max(0px, calc(100% - '+width+'px)) 0 0)'}],
            {duration:450,delay:240,easing:'steps('+Math.min(16,step.subject.length)+')',fill:'backwards'});
        }
      }
    };
    const playing = action === 'play' || action === 'share' || action === 'resume';
    const end = (instant = false) => {
      const page = query('.bot-app-frame img');
      const result = query('.bot-os-list [data-selected=true] .bot-os-result, .pc-assets [aria-pressed=true][data-asset]');
      const media = Array.from(surface.querySelectorAll<HTMLElement>(
        '.bot-video-frame,.bot-video-preview,[data-music-card],.bot-os-primary,.bot-app-now-playing'
      )).find(target => target.offsetWidth);
      const musicAction:Record<string,string>={previous:'上一首',next:'下一首',play:'暂停',pause:'播放',resume:'暂停',volume:'音量',seek:'播放进度',
        lyrics:'桌面歌词',mode:'播放模式',playlists:'歌单',select_playlist:'歌单',refresh:'刷新'};
      const player=musicAction[action] && query('.pc-box-player [aria-label*="'+musicAction[action]+'"]');
      const contact=step.subject && Array.from(surface.querySelectorAll<HTMLElement>('[data-person]')).find(node=>node.dataset.person===step.subject);
      const appearance=query('.pc-presets [aria-pressed=true]');
      if (appearance) move(appearance,.42,.56,true,instant);
      else if (player || contact) move(player||contact||null,.54,.5,true,instant);
      else if (page && px !== undefined && py !== undefined) move(page,px,py,action === 'click',instant);
      else if (page) move(page,action === 'scroll' ? .86 : .42,action === 'scroll' ? .71 : .36,false,instant);
      else if (playing && media) move(media,.47,.51,true,instant);
      else if (result?.offsetWidth) {
        move(result,.48,.56,action !== 'search',instant);
        if (!instant && result.parentElement) highlight(result.parentElement);
      }
      else if (boxModule) move(boxModule,.4,.48,true,instant);
      else move(field, .62, .6, status === 'running', instant);
    };
    const start = previous.current;
    const switched = !start || start.app !== app;
    const newAction = start?.step !== id || start.dock;
    const schedule = (fn: () => void, ms: number) => { timers.push(setTimeout(fn, ms)); };
    if (reduced) end(true);
    else {
      if (switched && dock) move(dock,.48,.5,true);
      if (newAction && (action === 'search' || action==='creators' || action==='asset_search')) {
        const delay=switched ? 325 : 0;
        if (category && step.category && step.category!=='songs') schedule(()=>move(category,.5,.5,true),delay);
        const start=delay+(category && step.category && step.category!=='songs'?285:0);
        schedule(performSearch,start);
        if (count) schedule(end, start+710);
      } else if (newAction && category && (action==='sections'||action==='ranking')) {
        schedule(()=>move(category,.5,.5,true),switched ? 335 : 0);
        if (count) schedule(end,switched?850:510);
      } else if (newAction && boxModule && count) {
        schedule(() => move(boxModule,.4,.48,true), switched ? 360 : 0);
        schedule(end, switched ? 860 : 490);
      } else schedule(end, switched && dock ? 400 : 0);
    }
    // A native frame can arrive after the action. Reposition only on first
    // render or layout changes, never on each JPEG refresh.
    const resized = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => end(true));
    };
    const inserted = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes].some(child => child instanceof HTMLElement && child.matches('.bot-app-frame')))) {
        schedule(end, 100);
      }
    });
    inserted.observe(surface,{subtree:true,childList:true});
    window.addEventListener('resize',resized);
    return () => {
      inserted.disconnect(); window.removeEventListener('resize',resized);
      timers.forEach(timer => clearTimeout(timer));
      if (animation && animation.playState === 'running') node.style.transform = getComputedStyle(node).transform;
      animation?.cancel();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [app, action, id, status, count, px, py, step.category, step.subject, destination]);
  return <div className="bot-computer-cursor" ref={cursor} aria-hidden="true">
    <i/><svg viewBox="0 0 26 26"><path d="M2 2 23 11 13.5 14 10 24Z" strokeWidth="1.7" strokeLinejoin="round" stroke="white" fill="currentColor"/></svg>
    <div><BotAvatar companion={companion} name={name}/><span>{name}</span></div>
  </div>;
}
