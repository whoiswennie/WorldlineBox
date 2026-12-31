import { _electron, expect, test } from '@playwright/test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BOT_EVENT_CHANNEL, type WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { BROWSER_PARTITION } from '../../src/shared/bilibili';
import type { WorldlineBoxLibraryApi } from '../../src/shared/library-api';
import { DEFAULT_NETEASE_PLAYLIST_ID, MUSIC_CHANNEL, type WorldlineBoxMusicApi } from '../../src/shared/music';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';
import { electronLaunchEnv, removeCompanionTestDirectory, resolveElectronAppPath, resolveElectronExecutablePath } from './electron-test-helpers';

// Run in the renderer so the object URL belongs to the playback document.
// Use local PCM silence for media controls. Only catalog data is from NetEase.
function silentSample(durationMs:number) {
  const size=Math.max(80000,Math.min(8000*360,Math.round(durationMs*8)));
  const bytes=new Uint8Array(44+size),wav=new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('RIFF....WAVEfmt '));
  wav.setUint32(4,36+size,true);wav.setUint32(16,16,true);wav.setUint16(20,1,true);wav.setUint16(22,1,true);
  wav.setUint32(24,8000,true);wav.setUint32(28,8000,true);wav.setUint16(32,1,true);wav.setUint16(34,8,true);
  bytes.set(new TextEncoder().encode('data'),36);wav.setUint32(40,size,true);bytes.fill(128,44);
  return URL.createObjectURL(new Blob([bytes],{type:'audio/wav'}));
}

// Opt in explicitly. These checks use live catalog metadata and real web pages
// in a fresh, anonymous profile. No remote audio stream or lyrics are needed.
for (const scene of ['browser','video','music','watch','assets','playlist']) {
  // eslint-disable-next-line no-empty-pattern -- Playwright fixture signature
  test('companion computer live '+scene,async ({})=>{
    test.skip(process.env.WORLDLINEBOX_COMPUTER_LIVE!=='1','Requires access to the platform websites.');
    test.setTimeout(120000);
    const root=await mkdtemp(path.join(tmpdir(),'wb-computer-live-'));
    const app=await _electron.launch({executablePath:resolveElectronExecutablePath(),args:[resolveElectronAppPath()],
      env:electronLaunchEnv({WORLDLINEBOX_E2E:'1',WORLDLINEBOX_E2E_DSH_SILENT:'1',WORLDLINEBOX_E2E_USER_DATA_PATH:root,
        WORLDLINEBOX_E2E_CREATE_PARENT_PATH:root,WORLDLINEBOX_E2E_IMPORT_FILES:['whale-fantasy','shuimo-danqing'].map(id=>path.resolve('assets/backgrounds/'+id+'-poster.jpg')).join(path.delimiter)})});
    try {
      const page=await app.firstWindow();
      await expect(page.locator('[data-dsh-launcher]')).toBeVisible();
      const win=await app.browserWindow(page);
      await win.evaluate(owner=>{owner.webContents.setAudioMuted(true);owner.webContents.setBackgroundThrottling(false);});
      if (scene==='music') await win.evaluate(owner=>owner.setContentSize(1600,1040));
      const ownerId=await win.evaluate(owner=>owner.id);
      await app.evaluate(({session},{partition,watch})=>{
        for (const profile of [session.defaultSession,session.fromPartition(partition)]) {
          profile.webRequest.onBeforeRequest({urls:['https://*/*','http://*/*']},(data,done)=>{
            done({cancel:!watch && data.resourceType==='media' || /\/(song\/media\/|song\/lyric|song\/enhance\/player)/.test(data.url)});
          });
        }
      },{partition:BROWSER_PARTITION,watch:scene==='watch'});
      if (scene==='assets') {
        await page.locator('[data-application-module="assets"]').click();
        await page.getByRole('button',{name:'创建资源库',exact:true}).click();
        await page.getByRole('textbox',{name:'名称',exact:true}).fill('壁纸收藏');
        await page.getByRole('button',{name:'创建',exact:true}).click();
        await expect(page.getByRole('button',{name:'当前资源库 壁纸收藏'})).toBeVisible({timeout:30000});
        await expect(page.locator('.library-loading-backdrop')).toBeHidden({timeout:30000});
        await page.evaluate(async()=>{
          const {library}=Reflect.get(window,'worldlinebox') as {library:WorldlineBoxLibraryApi};
          const opened=await library.listOpen();
          if (!opened.ok || !opened.value[0]) throw Error('Missing fixture library');
          const libraryId=opened.value[0].libraryId;
          const result=await library.importFiles({libraryId});
          if (!result.ok) throw Error(result.error.message);
        });
      }
      let playlistSize=0;
      if (scene==='playlist') {
        const playlist=await page.evaluate(async id=>{
          const {music}=Reflect.get(window,'worldlinebox') as {music:WorldlineBoxMusicApi};
          return music.catalog(id);
        },DEFAULT_NETEASE_PLAYLIST_ID);
        console.log('Playlist',playlist.name,playlist.trackCount,playlist.creator,playlist.tags,playlist.tracks.length);
        expect(playlist.tracks.length).toBeGreaterThan(0);
        playlistSize=playlist.tracks.length;
        const blob=await page.evaluate(silentSample,playlist.tracks[0]!.durationMs);
        await app.evaluate(({ipcMain},{media,playlist,blob})=>{
          ipcMain.removeHandler(media);
          ipcMain.handle(media,(_event,request)=>{
            if (request.type==='catalog') return {ok:true,value:playlist};
            if (request.type==='lyrics') return {ok:true,value:{trackId:request.trackId,lines:[]}};
            if (request.type==='stream') return {ok:true,value:{trackId:request.trackId,url:blob}};
            return {ok:false,error:'Test operation unavailable'};
          });
        },{media:MUSIC_CHANNEL,playlist,blob});
      }
      await page.getByRole('button',{name:'伙伴',exact:true}).click();
      await expect(page.getByRole('button',{name:'拨打伙伴电话'})).toBeVisible();
      await enableCallVisualFixture(app,page);
      await page.locator('.bot-monitor-open').click();
      const pc=page.locator('dialog[data-personal=true]');
      const title=scene==='playlist' || scene==='assets' ? '世界线盒子' : scene==='browser'?'浏览器':scene==='music'?'网易云音乐':'哔哩哔哩';
      const home=pc.locator('.bot-desktop-home,.bot-desktop-dock').filter({visible:true});
      await home.getByRole('button',{name:new RegExp('^'+title)}).click();
      const screenshot=async (name:string)=>{
        await page.screenshot({scale:'css',path:test.info().outputPath(name+'.png')});
      };
      if (scene==='assets') {
        await pc.locator('.pc-box-side [data-module="assets"]').click();
        const assets=pc.locator('.pc-assets');
        await expect(assets.getByText('壁纸收藏')).toBeVisible({timeout:30000});
        await assets.getByText('壁纸收藏').click();
        await expect(assets.locator('[data-asset]')).toHaveCount(2,{timeout:30000});
        await assets.locator('[data-asset]').last().click();
        await expect(assets.locator('[data-asset]').last()).toHaveAttribute('aria-pressed','true');
        await expect.poll(()=>assets.locator('aside img').evaluateAll(nodes=>nodes.some(node=>(node as HTMLImageElement).naturalWidth>0)),{timeout:12000}).toBe(true);
        await expect(assets.locator('header')).toBeVisible();
        const grid=await assets.locator('main').boundingBox(), inspector=await assets.locator('aside').boundingBox();
        expect(grid!.x+grid!.width).toBeLessThanOrEqual(inspector!.x+1);
        expect((await assets.locator('[data-asset]').first().boundingBox())!.y).toBeGreaterThanOrEqual(grid!.y);
        await screenshot('library');
        const field=pc.locator('.bot-app-action input:visible');
        await field.fill('whale');
        await field.press('Enter');
        await expect(assets.locator('[data-asset]')).toHaveCount(1);
        await expect(assets.locator('aside')).toContainText('whale');
        await assets.getByRole('button',{name:'放大预览'}).click();
        await screenshot('asset');
        await assets.getByRole('button',{name:'还原预览'}).click();
        await pc.locator('.bot-app-expand').click();
        await expect(page.locator('.bot-monitor .pc-assets aside')).toContainText('whale');
        return;
      }
      if (scene==='playlist') {
        await pc.locator('.pc-box-side [data-module="player"]').click();
        const info=pc.locator('[data-playlist="'+DEFAULT_NETEASE_PLAYLIST_ID+'"]');
        await expect(info).toBeVisible();
        await expect.poll(()=>info.locator('[data-music-cover] img').evaluateAll(nodes=>nodes.some(node=>(node as HTMLImageElement).naturalWidth>0)),{timeout:18000}).toBe(true);
        const queue=pc.getByRole('list',{name:'完整歌单'});
        await expect(queue).toBeVisible();
        await expect(queue.locator('li')).toHaveCount(playlistSize);
        await expect(queue.locator('li').first()).toBeInViewport();
        const controls=pc.locator('.pc-box-player');
        const globalAudio=page.locator('[data-global-music-audio]');
        await expect(globalAudio).toHaveCount(1);
        await expect.poll(()=>globalAudio.evaluate((audio:HTMLAudioElement)=>audio.readyState)).toBeGreaterThan(0);
        await expect(controls).not.toContainText(/权限|无法播放|加载失败/);
        await screenshot('playlist');
        await controls.getByRole('button',{name:'播放',exact:true}).click();
        await expect.poll(()=>globalAudio.evaluate((audio:HTMLAudioElement)=>!audio.paused && audio.currentTime>.5)).toBe(true);
        await controls.getByRole('slider',{name:'播放进度'}).press('PageUp');
        await expect.poll(()=>globalAudio.evaluate((audio:HTMLAudioElement)=>audio.currentTime)).toBeGreaterThan(5);
        await controls.getByRole('slider',{name:'播放进度'}).blur();
        await screenshot('playlist-playing');
        await controls.getByRole('button',{name:'暂停',exact:true}).click();
        await expect.poll(()=>globalAudio.evaluate((audio:HTMLAudioElement)=>audio.paused)).toBe(true);
        await expect(controls).not.toContainText(/权限|无法播放|加载失败/);
        return;
      }
      if (scene==='browser') {
        const address=pc.locator('.browser-address input');
        await address.fill('https://www.bilibili.com/v/popular/rank/all');
        await address.press('Enter');
        const read=()=>app.evaluate(async({BrowserWindow},id)=>{
          const view=BrowserWindow.fromId(id)?.contentView.children.find(child=>child.getVisible() && 'webContents' in child) as Electron.WebContentsView|undefined;
          if (!view) return;
          return {url:view.webContents.getURL(),bounds:view.getBounds(),rows:await view.webContents.executeJavaScript('document.querySelectorAll(".rank-item").length')};
        },ownerId);
        await expect.poll(async()=> (await read())?.rows,{timeout:40000}).toBeGreaterThan(0);
        const content=await read();
        console.log('Bilibili ranking',content);
        expect(content!.bounds.width).toBeGreaterThan((await pc.boundingBox())!.width*.9);
        const composed=await app.evaluate(async({BrowserWindow,desktopCapturer},id)=>{
          const source=BrowserWindow.fromId(id)!.getMediaSourceId();
          const match=(await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:1800,height:1200}})).find(item=>item.id===source);
          return match?.thumbnail.toPNG().toString('base64');
        },ownerId);
        if (composed) await writeFile(test.info().outputPath('native.png'),Buffer.from(composed,'base64'));
        await pc.locator('.bot-app-expand').click();
        await expect(page.locator('.bot-monitor .bot-app-frame img')).toBeVisible();
        await screenshot('sidebar');
        return;
      }
      await expect(pc.locator('.bot-account-button[data-platform]')).toHaveAttribute('data-login','guest',{timeout:12000});
      const field=pc.locator('.bot-app-action input:visible');
      await field.fill(scene==='music'?'牧老师':scene==='watch'?'Blender 建模 无声教程':'城市漫步');
      await field.press('Enter');
      await expect(pc.locator('.bot-os-result').first()).toBeVisible({timeout:40000});
      console.log(title,await pc.locator('.bot-os-result').count(),await pc.locator('.bot-os-result').first().innerText());
      await expect.poll(()=>pc.locator('.bot-app-art img').evaluateAll(nodes=>nodes.some(node=>(node as HTMLImageElement).naturalWidth>0)),{timeout:25000}).toBe(true);
      await screenshot('results');
      if (scene==='video') return;
      if (scene==='watch') {
        const quiet=pc.locator('[data-result="BV1hr421j7jZ"]').filter({hasText:'降速无声'});
        const bv=await quiet.getAttribute('data-result',{timeout:6000});
        expect(bv).toMatch(/^BV/);
        console.log('Silent video',bv,await quiet.innerText());
        await pc.locator('.bot-window-bar').getByRole('button',{name:'最小化'}).click();
        await pc.locator('.bot-desktop-home').getByRole('button',{name:/^浏览器/}).click();
        const address=pc.locator('.browser-address input');
        await address.fill('https://www.bilibili.com/video/'+bv+'/');
        await address.press('Enter');
        const viewportHandle=await pc.locator('[data-browser-viewport]').elementHandle();
        const player=async (action='read')=>app.evaluate(async({BrowserWindow},{ownerId,action})=>{
          const owner=BrowserWindow.fromId(ownerId)!;
          const view=owner.contentView.children.find(child=>child.getVisible() && 'webContents' in child) as Electron.WebContentsView|undefined;
          if (!view) return;
          const wc=view.webContents;
          wc.setAudioMuted(true);
          if (action==='play' || action==='fullscreen' || action==='dismiss-prompt') {
            // Operate the site's visible controls like a user after the player has initialized.
            wc.focus();
            const selector=action==='dismiss-prompt'?'.bili-mini-close-icon':action==='play'?'.bpx-player-ctrl-play':'.bpx-player-ctrl-full';
            const rect=await wc.executeJavaScript(`document.querySelector("${selector}")?.getBoundingClientRect().toJSON()`);
            if (!rect?.width || !rect.height) throw Error('Missing control '+selector);
            const point={x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};
            wc.sendInputEvent({type:'mouseMove',...point});
            for (const type of ['mouseDown','mouseUp'] as const) wc.sendInputEvent({type,button:'left',clickCount:1,...point});
          }
          if (action==='exit') {
            wc.sendInputEvent({type:'keyDown',keyCode:'Escape'});
            wc.sendInputEvent({type:'keyUp',keyCode:'Escape'});
          }
          const details=await wc.executeJavaScript(`(()=>{
            const video=document.querySelector('video');
            return {prompt:!!document.querySelector('.bili-mini-close-icon')?.getClientRects().length,
              title:document.title,playing:video && !video.paused,time:video?.currentTime,
              visible:document.visibilityState,ready:video?.readyState,error:video?.error?.code,loaded:document.readyState,controls:!!document.querySelector('.bpx-player-ctrl-play'),
              width:video?.clientWidth,height:video?.clientHeight,fullscreen:!!document.fullscreenElement}
          })()`);
          return {bounds:view.getBounds(),outer:owner.isFullScreen(),...details};
        },{ownerId,action});
        const shot=async (name:string)=>{
          const composed=await app.evaluate(async({BrowserWindow,desktopCapturer},id)=>{
            const source=BrowserWindow.fromId(id)!.getMediaSourceId();
            const match=(await desktopCapturer.getSources({types:['window'],thumbnailSize:{width:1800,height:1200}})).find(item=>item.id===source);
            return match?.thumbnail.toPNG().toString('base64');
          },ownerId);
          if (composed) await writeFile(test.info().outputPath(name+'.png'),Buffer.from(composed,'base64'));
        };
        await expect.poll(async()=>(await player())?.width,{timeout:30000}).toBeGreaterThan(100);
        await expect.poll(async()=>(await player())?.ready,{timeout:30000}).toBeGreaterThanOrEqual(2);
        await expect.poll(async()=>await player(),{timeout:30000}).toMatchObject({loaded:'complete',controls:true,visible:'visible'});
        await shot('video-ready');
        const state=await player();
        console.log('Before play',state);
        if (!state?.playing && !state.prompt) await player('play');
        let dismissed=false;
        try {
          await expect.poll(async()=>{
            const current=await player();
            // A guest can be offered sign-in after the first click. Dismiss the
            // optional prompt with its visible X in this anonymous test only.
            if (current?.prompt && !dismissed) {
              dismissed=true;
              await player('dismiss-prompt');
              await expect.poll(async()=>(await player())?.prompt).toBe(false);
              if (!(await player())?.playing) await player('play');
            }
            return current?.playing ? current.time : 0;
          },{timeout:30000}).toBeGreaterThan(state.time+1);
        } finally {
          await shot('video-page');
          console.log('Video state',await player());
          expect(await viewportHandle?.evaluate(node=>node.isConnected)).toBe(true);
        }
        await player('fullscreen');
        await expect.poll(async()=>(await player())?.fullscreen).toBe(true);
        const area=await pc.locator('.bot-desktop').boundingBox();
        await expect.poll(async()=>(await player())?.bounds.height).toBe(Math.round(area!.height));
        await expect.poll(async()=>(await player())?.bounds.width).toBe(Math.round(area!.width));
        await expect.poll(async()=>await player()).toMatchObject({
          outer:false,playing:true,width:Math.round(area!.width),height:Math.round(area!.height)
        });
        console.log('Full video',await player());
        await shot('video-full');
        await player('exit');
        await expect.poll(async()=>(await player())?.fullscreen).toBe(false);
        await expect(address).toBeVisible();
        expect((await player())?.outer).toBe(false);
        return;
      }
      const ids=await pc.locator('[data-result]').evaluateAll(nodes=>nodes.slice(0,3).map(node=>node.getAttribute('data-result')!));
      const {tracks,room,actor}=await page.evaluate(async ids=>{
        const {music,companionBot:api}=Reflect.get(window,'worldlinebox') as {music:WorldlineBoxMusicApi;companionBot:WorldlineBoxBotApi};
        const tracks=await music.details(ids);
        const state=(await api.request({type:'state'})).snapshot!;
        const room=state.conversations.find(item=>item.kind==='direct')!;
        const actor=state.companions.find(item=>room.memberIds.includes(item.id))!;
        return {tracks,room:room.id,actor:{id:actor.id,name:actor.name}};
      },ids);
      const blob=await page.evaluate(silentSample,tracks[0]!.durationMs);
      await pc.locator('.bot-app-expand').click();
      await app.evaluate(({app,ipcMain,BrowserWindow},{ownerId,channel,media,tracks,blob,room,actor})=>{
        ipcMain.removeHandler(media);
        ipcMain.handle(media,(_event,request)=>{
          if (request.type==='details') return {ok:true,value:tracks.filter(track=>request.trackIds.includes(track.id))};
          if (request.type==='stream') return {ok:true,value:{trackId:request.trackId,url:blob}};
          if (request.type==='lyrics') return {ok:true,value:{trackId:request.trackId,lines:[]}};
          return {ok:false,error:'Unsupported test operation'};
        });
        const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
        const {join}=process.getBuiltinModule('node:path');
        const db=new DatabaseSync(join(app.getPath('userData'),'companion-bot-v2','bot.sqlite'));
        const track=tracks[0]!;
        const card={id:'music-live',title:track.name,mode:'once',trackCount:1,preview:[track.name],queue:{kind:'tracks',tracks:[{trackId:track.id}]}};
        try {
          db.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE');
          db.prepare(`INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at)
            VALUES('reply-music','reply-music',?,?,?,'companion','','sent','message','reply-music',?)`).run(room,actor.id,actor.name,new Date().toISOString());
          db.prepare(`INSERT INTO bot_reply_parts(message_id,event_id,conversation_id,id,sequence,payload_json) VALUES('reply-music','reply-music',?,?,1,?)`)
            .run(room,card.id,JSON.stringify({id:card.id,kind:'music',sequence:1,music:card}));
          const step={app:'music',tool:'music',status:'done',startedAt:Date.now(),items:[{title:track.name,trackId:track.id,cover:track.coverUrl,subtitle:track.artists.join(" / "),duration:track.durationMs/1000}]};
          db.prepare('INSERT INTO bot_metadata(key,value) VALUES(?,?)').run('app-workbench:reply-music',JSON.stringify([
            {...step,id:'play',action:'share',cardId:card.id},{...step,id:'check',action:'status',subject:track.name}
          ]));
          db.exec('COMMIT');
        } finally {db.close();}
        BrowserWindow.fromId(ownerId)!.webContents.send(channel,{type:'changed',conversationId:room});
      },{ownerId,channel:BOT_EVENT_CHANNEL,media:MUSIC_CHANNEL,tracks,blob,room,actor});
      const bench=page.locator('.bot-main .bot-app-workbench');
      await expect(bench.locator('[data-music-card] button img').first()).toHaveAttribute('src',tracks[0]!.coverUrl);
      await expect(bench.locator('[data-music-card]')).toContainText(tracks[0]!.artists[0]!);
      await bench.locator('[data-music-card] button').first().click();
      const player=bench.locator('[data-inline-player]');
      await expect(player).toBeVisible();
      await expect.poll(()=>page.locator('[data-inline-music-audio]').evaluate((audio:HTMLAudioElement)=>!audio.paused && audio.currentTime>.25)).toBe(true);
      await expect.poll(()=>player.locator('[data-music-cover] img').first().evaluate((image:HTMLImageElement)=>image.naturalWidth),{timeout:20000}).toBeGreaterThan(0);
      const seek=player.getByRole('slider',{name:'播放进度'});
      await seek.press('Home');await seek.press('PageUp');
      await expect.poll(()=>page.locator('[data-inline-music-audio]').evaluate((audio:HTMLAudioElement)=>audio.currentTime)).toBeGreaterThan(5);
      const checkPlayer=async()=>{
        const bar=bench.locator('.bot-window-bar:visible');
        await expect(bar.getByRole('button',{name:'在网易云打开'})).toBeVisible();
        const content=await bench.locator('.bot-os-content:visible').boundingBox();
        expect((await player.boundingBox())!.height).toBeGreaterThan(content!.height*.95);
        const cover=await player.locator('[data-music-cover="current-track"]').boundingBox();
        const queue=await player.getByRole('button',{name:'切换播放列表'}).boundingBox();
        expect(cover!.x+cover!.width<=queue!.x || cover!.y+cover!.height<=queue!.y).toBe(true);
      };
      await checkPlayer();
      await seek.blur();
      const dock=bench.locator('.bot-desktop-dock [data-open]');
      await expect(dock).toHaveCount(1);
      await page.locator('.bot-apps-trigger').click();
      for (const name of ['内置浏览器','资产管理器','哔哩哔哩视频','盒子']) {
        const choice=page.locator('.bot-apps-picker').getByRole('button',{name,exact:true});
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed','true');
      }
      await expect(dock).toHaveCount(5);
      await expect(page.locator('.bot-monitor .bot-desktop-dock [data-open]')).toHaveCount(5);
      await expect(page.locator('.bot-app-choice[aria-pressed=true]')).toHaveCount(5);
      await expect(player.getByRole('button',{name:'暂停',exact:true})).toBeVisible();
      await screenshot('enabled');
      await page.keyboard.press('Escape');
      await screenshot('playing');
      await bench.locator('.bot-app-expand').click();
      await expect(dock).toHaveCount(5);
      await expect(bench.locator('.bot-account-button[data-platform]')).toHaveAttribute('data-login','guest',{timeout:12000});
      await player.getByRole('button',{name:'暂停',exact:true}).click();
      await checkPlayer();
      await screenshot('paused');
      await player.getByRole('button',{name:'切换播放列表'}).click();
      await expect(player.getByRole('list',{name:'完整歌单'})).toBeVisible();
      await checkPlayer();
      await screenshot('queue');
      await player.getByRole('button',{name:'切换播放列表'}).click();
      await bench.getByRole('button',{name:'在网易云打开',exact:true}).click();
      await expect(bench.locator('.browser-address input')).toHaveValue('https://music.163.com/#/song?id='+tracks[0]!.id);
    } finally {await app.close();removeCompanionTestDirectory(root);}
  });
}
