import { BrowserWindow } from 'electron';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ComputerScreen } from '../../shared/companion-computer';

// Render the authorized desktop in its own compositor. Never capture a region
// of the user's real desktop, other conversations, browser chrome or a login.
export async function captureComputerScreen(screen:ComputerScreen, signal:AbortSignal):Promise<Buffer> {
  signal.throwIfAborted();
  const window = new BrowserWindow({ width:1280,height:800,useContentSize:true,show:false,frame:false,
    webPreferences:{ sandbox:true,contextIsolation:true,nodeIntegration:false,webviewTag:false,
      backgroundThrottling:false, partition:'computer-screen' } });
  const contents = window.webContents;
  const dispose = () => { if (!window.isDestroyed()) window.destroy(); };
  const timeout = setTimeout(dispose,12500);
  signal.addEventListener('abort',dispose,{once:true});
  try {
    contents.setWindowOpenHandler(()=>({action:'deny'}));
    contents.on('will-navigate',event=>event.preventDefault());
    contents.setAudioMuted(true);
    if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
      const url = new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
      url.searchParams.set('window','computer-screen');
      await window.loadURL(url.href);
    } else {
      await window.loadFile(path.join(__dirname,'../renderer',MAIN_WINDOW_VITE_NAME,'index.html'),{query:{window:'computer-screen'}});
    }
    const payload = JSON.stringify(screen);
    // The renderer receives only structured display data and has no preload.
    const light: {x:number;y:number} = await contents.executeJavaScript(`(async () => {
      while (!window.drawPersonalComputer) await new Promise(resolve=>setTimeout(resolve,20));
      await window.drawPersonalComputer(JSON.parse(${JSON.stringify(payload)}));
      const dot=document.querySelector('[data-personal=true][open] .bot-computer-state i').getBoundingClientRect();
      return {x:(dot.x+dot.width/2)/innerWidth,y:(dot.y+dot.height/2)/innerHeight};
    })()`);
    // Chromium can return the startup frame after React and requestAnimationFrame
    // have finished. Wait for the desktop's green power light in the actual pixels.
    for (let attempt=0;attempt<25;attempt++) {
      signal.throwIfAborted();
      const shot=await contents.capturePage(undefined,{stayHidden:true});
      if (!shot.isEmpty()) {
        const image=shot.resize({width:1280,height:800});
        const dot=image.crop({x:Math.max(0,Math.round(light.x*1280)-3),y:Math.max(0,Math.round(light.y*800)-3),width:6,height:6}).toBitmap();
        for (let i=0;i+3<dot.length;i+=4) {
          if (dot[i+1]!>Math.max(dot[i]!,dot[i+2]!)+24) return image.toPNG();
        }
      }
      await delay(60,undefined,{signal});
    }
    throw Error('个人电脑暂时无法生成画面。');
  } finally {
    clearTimeout(timeout); signal.removeEventListener('abort',dispose); dispose();
  }
}
