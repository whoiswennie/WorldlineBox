import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { ComputerScreen } from '../../shared/companion-computer';
import { BotAppWorkbenches } from './BotAppWorkbench';
import { botAssetUrl } from './BotAvatar';
import { computerMessage, type ComputerDesktop } from './BotPersonalComputer';
import './bot-apps.css';
import './bot-video.css';

const root = createRoot(document.getElementById('root')!);
const passive = () => undefined;
async function drawPersonalComputer({state,name,contacts}:ComputerScreen) {
  document.getElementById('startup-shell')?.remove();
  document.documentElement.dataset.computerSnapshot='true';
  const css = document.createElement('style');
  css.textContent = '*{animation:none!important;transition:none!important}.bot-avatar{display:inline-grid;place-items:center;overflow:hidden}.bot-avatar img{width:100%;height:100%;object-fit:cover}';
  document.head.append(css);
  const people = contacts.map(contact=>({...contact,persona:'',createdAt:''}));
  const computer:ComputerDesktop = {state,visible:true,people,notice:'',site:false,
    command:passive,open:passive,dismiss:passive,browse:passive,account:passive,leaveSite:passive,visit:passive,chat:passive};
  flushSync(()=>root.render(<BotAppWorkbenches api={{request:async()=>({ok:false}),onEvent:()=>passive}}
    message={computerMessage(state,name,'screen')} computer={computer} author={{id:state.companionId,name,persona:'',createdAt:''}}
    active locale="zh-CN" apps={state.enabled} musicEnabled={false} onOpenUrl={passive}/>));
  const wallpaper=new Image();
  wallpaper.src=botAssetUrl('companion-call/scenes/evening.png');
  await Promise.race([Promise.allSettled([document.fonts.ready,wallpaper.decode(),...Array.from(document.images).map(img=>img.decode())]),new Promise(resolve=>setTimeout(resolve,1000))]);
  await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
}
Object.assign(window,{drawPersonalComputer});
