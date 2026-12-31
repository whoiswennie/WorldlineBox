import { _electron, expect, test } from '@playwright/test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BOT_EVENT_CHANNEL, type WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { BILIBILI_LOGIN_URL, BROWSER_PARTITION } from '../../src/shared/bilibili';
import type { WorldlineBoxMusicApi } from '../../src/shared/music';
import { electronLaunchEnv, removeCompanionTestDirectory, resolveElectronAppPath, resolveElectronExecutablePath } from './electron-test-helpers';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';

// eslint-disable-next-line no-empty-pattern -- Playwright requires this signature.
test('platform accounts are optional, shared and only opened on request', async ({}) => {
  test.setTimeout(120000);
  const root = await mkdtemp(path.join(tmpdir(),'wb-video-login-'));
  const playlistId='local-7d17c000-4712-4d5a-990b-35439bf91a51';
  await writeFile(path.join(root,'music-player.json'),JSON.stringify({playlistId,playlists:[
    {id:playlistId,name:'晴雨之间',trackIds:['800','801','802','803','804','805']},
  ]}));
  const launch = () => _electron.launch({executablePath:resolveElectronExecutablePath(),args:[resolveElectronAppPath()],
    env:electronLaunchEnv({WORLDLINEBOX_E2E:'1',WORLDLINEBOX_E2E_DSH_SILENT:'1',WORLDLINEBOX_E2E_USER_DATA_PATH:root})});
  let app=await launch();
  try {
    const page = await app.firstWindow();
    await expect(page.locator('[data-dsh-launcher]')).toBeVisible();
    await page.route(/^https:\/\/(p1\.music\.126\.net|i0\.hdslb\.com)\/fixture-avatar.jpg$/, route =>
      route.fulfill({path:path.resolve('assets/backgrounds/whale-fantasy-poster.jpg')}));
    // Substitute only the remote website. UI navigation, shared Chromium storage,
    // account probe, topic connection and both preload bridges remain real.
    await app.evaluate(({session},partition) => {
      session.defaultSession.webRequest.onBeforeRequest({urls:['*://music.163.com/song/media/*','*://music.163.com/api/song/lyric*','*://music.163.com/api/song/enhance/*']},(_request,done)=>done({cancel:true}));
      const scope = session.fromPartition(partition);
      scope.protocol.handle('https', async request => {
        const url = new URL(request.url);
        if (url.host === 'api.bilibili.com' && url.pathname === '/x/web-interface/nav') {
          const [fixture] = await scope.cookies.get({url:request.url,name:'SESSDATA'});
          const uname = fixture?.value==='second' ? '河岸记录员' : '山间记录员';
          return Response.json({code:fixture ? 0 : -101,data:{isLogin:!!fixture,uname,face:'https://i0.hdslb.com/fixture-avatar.jpg'}});
        }
        if (url.host === 'www.bilibili.com' && url.pathname === '/desk-test') {
          return new Response(`<!doctype html><title>浏览器交互测试</title>
            <style>body{margin:0;padding:20px;height:180vh;background:linear-gradient(#dff5ff,#fff)}
            input,button{height:44px;font-size:18px;border-radius:8px;border:0;padding:0 15px}
            button{background:#2869c4;color:white}input{width:250px}</style>
            <input placeholder="页面输入"><button onclick="document.querySelector('h1').textContent=document.querySelector('input').value">确认</button>
            <h1>浏览器交互测试</h1>`,{headers:{'content-type':'text/html; charset=utf-8'}});
        }
        if (url.host === 'passport.bilibili.com') {
          await scope.cookies.set({url:url.origin, domain:'.bilibili.com',name:'SESSDATA',value:'active'});
          return new Response('<title>Fixture sign-in</title>');
        }
        if (url.host === 'music.163.com') {
          if (url.pathname.startsWith('/api/')) {
            const signed = (await scope.cookies.get({ url: request.url, name: 'MUSIC_U' })).length > 0;
            if (url.pathname === '/api/nuser/account/get') return Response.json({
              code:200,account:signed ? {id:123} : null,
              profile:signed ? {nickname:'海岸听众',avatarUrl:'http://p1.music.126.net/fixture-avatar.jpg'} : null,
            });
            const songs = Array.from({length:6},(_,i)=>({id:800+i,name:['微雨车站','傍晚的海','云层之上','晚风和你','落日留言','窗外有光'][i],
              artists:[{name:'海岸电台'}],album:{name:'晴雨之间'},duration:182000+i*1700}));
            return Response.json({ code: 200, songs, result: { songs, songCount:songs.length, artists: [{ id: 123, name: signed ? '已登录的搜索' : '游客搜索' }], artistCount: 1 } });
          }
          await scope.cookies.set({url:url.origin, name:'MUSIC_U',value:'test-session'});
          return new Response('<title>NetEase account fixture</title>');
        }
        if (url.host === 'player.bilibili.com') return new Response(`<title>Bilibili player fixture</title>
          <style>
            body{margin:0}main{height:100vh;background:radial-gradient(circle at 67% 43%,#fff4bc 0 5%,#fddca955 5.5%,transparent 23%),
              linear-gradient(#5868a6,#cf99b5 26%,#ffd7a9 53%,#a47fa3 54%,#716eaa 80%,#3a426e)}
            main:before,main:after{content:'';position:absolute;inset:0;background:#584676;
              clip-path:polygon(0 27%,15% 40%,21% 37%,32% 47%,43% 45%,53% 52%,64% 50%,69% 53%,80% 45%,90% 46%,100% 34%,100% 55%,0 55%)}
            main:after{background:#222848;clip-path:polygon(0 41%,18% 54%,31% 55%,45% 62%,18% 62%,0 72%,0 100%,100% 100%,100% 50%,91% 55%,74% 61%,87% 63%,100% 60%,100% 72%,71% 75%,43% 97%,0 91%)}
            button{z-index:1;border:0;padding:8px 12px;color:white;background:#18162860;border-radius:6px}
          </style>
          <main><button class="bpx-player-ctrl-full" style="position:fixed;bottom:8px;right:8px">进入全屏</button></main>
          <script>
            const control = document.querySelector('button');
            control.onclick = () => document.fullscreenElement ? document.exitFullscreen() : document.querySelector('main').requestFullscreen();
            document.onfullscreenchange = () => control.textContent = document.fullscreenElement ? '退出全屏' : '进入全屏';
          </script>`,{headers:{'content-type':'text/html; charset=utf-8'}});
        return new Response('',{status:404});
      });
    }, BROWSER_PARTITION);
    const chat = page.getByRole('button',{name:'伙伴',exact:true});
    await chat.click();
    await expect(page.getByRole('button',{name:'拨打伙伴电话'})).toBeVisible();
    await enableCallVisualFixture(app,page);
    const attach = async () => {
      await page.getByRole('button',{name:'应用',exact:true}).click();
      await page.getByRole('button',{name:'哔哩哔哩视频',exact:true}).click();
    };
    const pc = page.locator('dialog[data-personal=true]');
    await attach();
    const dialog = page.getByRole('dialog',{name:'尚未登录哔哩哔哩'});
    await expect(dialog).toHaveCount(0);
    await page.locator('.bot-platform-entry:not(.bot-pc-entry)').click();
    await page.getByRole('button',{name:'登录 · 哔哩哔哩'}).click();
    await expect(pc.locator('.browser-address input')).toHaveValue(BILIBILI_LOGIN_URL);
    await expect.poll(()=> app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().some(owner=>
      owner.contentView.children.some(view=>view.getVisible() && 'webContents' in view &&
        (view as Electron.WebContentsView).webContents.getURL().startsWith('https://passport.bilibili.com/'))))).toBe(true);
    await expect.poll(() => app.evaluate(({session},partition) => session.fromPartition(partition).cookies.get({name:'SESSDATA'}).then(c => c.length), BROWSER_PARTITION)).toBe(1);
    await pc.locator('.bot-app-expand').click();
    await expect(pc).not.toBeVisible();
    await chat.click();
    await expect(page.getByRole('button',{name:'拨打伙伴电话'})).toBeVisible();
    await enableCallVisualFixture(app,page);
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('button',{name:'移除哔哩哔哩视频'})).toBeVisible();
    await page.getByRole('button',{name:'移除哔哩哔哩视频'}).click();
    await attach();
    await expect(page.getByRole('button',{name:'移除哔哩哔哩视频'})).toBeVisible();
    await expect(page.locator('dialog.bot-video-login')).toHaveCount(0);
    await page.locator('.bot-platform-entry:not(.bot-pc-entry)').click();
    await expect(page.getByRole('button',{name:'管理账号 · 哔哩哔哩'})).toBeVisible();
    await page.getByRole('button',{name:'登录 · 网易云音乐'}).click();
    await expect(pc.locator('.browser-address input')).toHaveValue('https://music.163.com/');
    await expect.poll(() => app.evaluate(({session},partition) => session.fromPartition(partition).cookies.get({name:'MUSIC_U'}).then(c => c.length), BROWSER_PARTITION)).toBe(1);
    await pc.locator('.bot-app-expand').click();
    await expect(pc).not.toBeVisible();
    await chat.click();
    await enableCallVisualFixture(app,page);
    await page.locator('.bot-apps-trigger').click();
    for (const name of ['内置浏览器','资产管理器','音乐']) {
      const choice=page.locator('.bot-apps-picker').getByRole('button',{name,exact:true});
      if (await choice.getAttribute('aria-pressed')!=='true') await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed','true');
    }
    await expect(page.locator('.bot-apps-picker').getByRole('button',{name:'音乐',exact:true})).toHaveAttribute('aria-pressed','true');
    await page.locator('.bot-platform-entry:not(.bot-pc-entry)').click();
    await expect(page.getByRole('button',{name:'管理账号 · 网易云音乐'})).toBeVisible();
    expect(await page.evaluate(async () => {
      const { music } = Reflect.get(window, 'worldlinebox') as { music: WorldlineBoxMusicApi };
      return (await music.discover({ action: 'search', query: '模拟歌手', kind: 'artists', limit: 5, offset: 0 })).items[0]?.name;
    })).toBe('已登录的搜索');
    await page.screenshot({scale:'css',path:test.info().outputPath('accounts.png')});
    await page.keyboard.press('Escape');

    await page.getByRole('button',{name:'个人电脑',exact:true}).click();
    await expect(pc).toBeVisible();
    await expect(pc.locator('[data-web-browser]')).toHaveCount(0);
    await expect(pc).toHaveAttribute('data-fullscreen','false');
    await pc.locator('.bot-desktop-dock').getByRole('button',{name:'网易云音乐'}).click();
    const musicAccount=pc.locator('.bot-account-button[data-platform="music"]');
    const videoAccount=pc.locator('.bot-account-button[data-platform="video"]');
    await expect(musicAccount).toHaveText('海岸听众');
    await expect(musicAccount.locator('img')).toBeVisible();
    await app.evaluate(({session},partition) => session.fromPartition(partition).cookies.remove('https://music.163.com/', 'MUSIC_U'),BROWSER_PARTITION);
    await expect(musicAccount).toHaveText('登录');
    await musicAccount.click();
    await expect(pc.locator('.browser-address input')).toHaveValue('https://music.163.com/');
    await expect.poll(() => app.evaluate(({session},partition) => session.fromPartition(partition).cookies.get({name:'MUSIC_U'}).then(items=>items.length),BROWSER_PARTITION)).toBe(1);
    await pc.getByRole('button',{name:'返回电脑'}).click();
    await expect(musicAccount).toHaveText('海岸听众');
    await pc.locator('.bot-desktop-dock').getByRole('button',{name:'哔哩哔哩'}).click();
    await expect(videoAccount).toHaveText('山间记录员');
    await expect(videoAccount.locator('img')).toBeVisible();
    await page.mouse.move(0,0);
    await page.screenshot({scale:'css',animations:'disabled',path:test.info().outputPath('video-account.png')});
    await app.evaluate(({session},partition) => session.fromPartition(partition).cookies.remove('https://www.bilibili.com/', 'SESSDATA'), BROWSER_PARTITION);
    await expect(videoAccount).toHaveText('登录');
    await app.evaluate(({session},partition) => session.fromPartition(partition).cookies.set({
      url:'https://passport.bilibili.com/',domain:'.bilibili.com',name:'SESSDATA',value:'second',
    }), BROWSER_PARTITION);
    await expect(videoAccount).toHaveText('河岸记录员');
    await pc.locator('.bot-window-bar').getByRole('button',{name:'最小化'}).click();
    await pc.locator('.bot-desktop-dock').getByRole('button',{name:'网易云音乐'}).click();
    const searchMusic = pc.getByRole('textbox',{name:'搜索网易云音乐'});
    await searchMusic.fill('晴雨');
    await searchMusic.press('Enter');
    await expect(pc.locator('.bot-feature-copy')).toContainText('微雨车站');
    await pc.getByRole('button',{name:'下一项',exact:true}).click();
    await expect(pc.locator('.bot-feature-copy')).toContainText('傍晚的海');
    const screen = await page.evaluate(async()=>{
      const api = (Reflect.get(window,'worldlinebox') as {companionBot:WorldlineBoxBotApi}).companionBot;
      const room=(await api.request({type:'state'})).snapshot!.conversations.find(room=>room.kind==='direct')!;
      const result=await api.request({type:'computer.screen',conversationId:room.id,companionId:room.memberIds.find(id=>id!=='user')!});
      if (!result.ok) throw Error(result.error);
      return result.appFrame!;
    });
    expect(screen).toMatch(/^data:image\/png;base64,/);
    // A startup placeholder is also a valid PNG. Check for the actual cover area.
    expect(await app.evaluate(({nativeImage},uri)=>{
      const shot=nativeImage.createFromDataURL(uri);
      const region=shot.crop({x:155,y:260,width:190,height:150}).resize({width:16,height:12}).toBitmap();
      return new Set(region.toString('hex').match(/.{8}/g)).size;
    },screen)).toBeGreaterThan(12);
    await writeFile(test.info().outputPath('screen.png'),Buffer.from(screen.split(',')[1]!,'base64'));
    await page.screenshot({scale:'css',path:test.info().outputPath('computer.png')});
    await pc.locator('.pc-discovery').getByRole('button',{name:'歌手'}).click();
    await expect(pc.locator('.bot-feature-copy')).toContainText('已登录的搜索');
    await expect(pc.getByRole('button',{name:'曲目'})).toBeVisible();
    await pc.locator('.pc-discovery').getByRole('button',{name:'单曲'}).click();
    await expect(pc.locator('.bot-feature-copy')).toContainText('微雨车站');
    await pc.getByRole('button',{name:'下一项',exact:true}).click();
    await expect(pc.locator('.bot-feature-copy')).toContainText('傍晚的海');
    await pc.locator('.bot-app-expand').click();
    const monitor=page.locator('.bot-monitor');
    await expect(monitor.locator('.bot-feature-copy')).toContainText('傍晚的海');
    await page.screenshot({scale:'css',path:test.info().outputPath('sidebar.png')});
    await monitor.locator('.bot-monitor-open').click();
    await expect(pc.locator('.bot-feature-copy')).toContainText('傍晚的海');
    const original=await pc.boundingBox();
    expect(original!.x).toBeGreaterThan(10);
    await pc.locator('.bot-pc-fullscreen').click();
    expect((await pc.boundingBox())!.x).toBe(0);
    await page.keyboard.press('Escape');
    await expect(pc).toHaveAttribute('data-fullscreen','false');
    expect(await pc.boundingBox()).toEqual(original);
    for (const button of await pc.locator('.bot-desktop-dock button').all()) {
      await button.hover();
      const tip=await button.evaluate(node=>{
        const style=getComputedStyle(node,'::before');
        return {visibility:style.visibility,copy:style.content,expected:node.getAttribute('aria-label')};
      });
      expect(tip.expected).toBeTruthy();
      expect(tip.visibility).toBe('visible');
      expect(tip.copy).toBe(JSON.stringify(tip.expected));
    }
    await page.screenshot({scale:'css',path:test.info().outputPath('tooltip.png')});
    await page.mouse.move(0,0);
    await pc.locator('.bot-desktop-dock button').first().focus();
    await page.keyboard.press('Tab');
    await expect.poll(()=>pc.locator('.bot-desktop-dock button').nth(1).evaluate(node=>getComputedStyle(node,'::before').visibility)).toBe('visible');
    await pc.getByRole('button',{name:'重启',exact:true}).click();
    await expect(pc.locator('.bot-feature-copy')).toContainText('傍晚的海');
    await pc.getByRole('button',{name:'关机',exact:true}).click();
    await expect(pc.getByRole('button',{name:'开机',exact:true})).toBeVisible();
    await pc.locator('.bot-app-expand').click();
    await expect(monitor).toHaveAttribute('data-powered','false');
    await expect(monitor.locator('.bot-monitor-screen')).toHaveCSS('background-color','rgb(0, 0, 0)');
    await monitor.locator('.bot-monitor-open').click();
    await pc.getByRole('button',{name:'开机',exact:true}).click();
    await expect(pc.locator('.bot-feature-copy')).toContainText('傍晚的海');
    await pc.getByRole('button',{name:'显示桌面'}).click();
    await pc.locator('.bot-desktop-home').getByRole('button',{name:'世界线盒子'}).click();
    await expect(pc.getByRole('button',{name:'创建伙伴',exact:true})).toBeVisible();
    await pc.locator('.bot-desktop-window').evaluate(async node=>{await Promise.allSettled(node.getAnimations().map(a=>a.finished));});
    await page.screenshot({scale:'css',path:test.info().outputPath('box.png')});
    const desktopWallpaper=()=>pc.locator('.bot-desktop').evaluate(node=>getComputedStyle(node).backgroundImage);
    const originalWallpaper=await desktopWallpaper();
    await pc.getByRole('button',{name:'外观',exact:true}).click();
    const look=pc.locator('.pc-appearance');
    const firstProfile=await look.locator('[data-profile][aria-pressed=true]').getAttribute('data-profile');
    await look.locator('[data-profile="whale-fantasy"]').click();
    await expect(look.locator('[data-profile="whale-fantasy"]')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('html')).toHaveAttribute('data-animated-background','whale-fantasy');
    await expect.poll(()=>look.locator('.pc-look-shell').evaluate(node=>getComputedStyle(node).backgroundImage)).toContain('whale-fantasy');
    expect(await desktopWallpaper()).toEqual(originalWallpaper);
    const side=await pc.locator('.pc-box-side').boundingBox();
    expect((await look.boundingBox())!.x).toBeGreaterThanOrEqual(side!.x+side!.width-1);
    await page.screenshot({scale:'css',path:test.info().outputPath('appearance.png')});
    await look.getByRole('button',{name:'壁纸',exact:true}).click();
    await expect(look.locator('.app-settings-background-settings')).toBeVisible();
    await page.screenshot({scale:'css',path:test.info().outputPath('wallpaper.png')});
    await look.getByRole('button',{name:'主题',exact:true}).click();
    await look.locator('[data-profile="'+firstProfile+'"]').click();
    await pc.getByRole('button',{name:'全局播放器',exact:true}).click();
    await expect(pc.getByRole('group',{name:'音乐库'})).toBeVisible();
    await expect(pc.locator('.pc-box-player')).toContainText('微雨车站');
    await expect(pc.locator('.pc-box-player')).not.toContainText('未提供公开播放权限');
    await pc.locator('.pc-box-side').getByRole('button',{name:'工作区'}).click();
    await pc.getByRole('button',{name:'启动器',exact:true}).click();
    await expect(page.locator('[data-dsh-launcher]')).toBeVisible();
    await page.locator('.computer-module-menu button').click();
    await expect(pc.getByRole('button',{name:'创建伙伴',exact:true})).toBeVisible();
    await pc.locator('.bot-app-expand').click();

    // Exercise an actual native child view inside the computer, including input,
    // resizing and resuming the same tab without an extra login window.
    await monitor.locator('.bot-monitor-open').click();
    await pc.locator('.bot-desktop-dock').getByRole('button',{name:'浏览器'}).click();
    const browser=pc.locator('[data-web-browser]');
    await browser.locator('.browser-tab-new').click();
    const address=browser.locator('.browser-address input');
    await expect(address).toHaveValue('');
    const viewportHandle=await browser.locator('[data-browser-viewport]').elementHandle();
    const testUrl='https://www.bilibili.com/desk-test';
    await address.fill(testUrl);
    await address.press('Enter');
    const nativePage=()=>app.evaluate(({BrowserWindow},url)=>{
      for (const win of BrowserWindow.getAllWindows()) for (const view of win.contentView.children) {
        if (!('webContents' in view) || !view.getVisible()) continue;
        const wc=(view as Electron.WebContentsView).webContents;
        if (wc.getURL()===url && !wc.isLoading()) return {bounds:view.getBounds(),id:wc.id};
      }
    },testUrl);
    const checkBounds=async()=>{
      const rect=await browser.locator('[data-browser-viewport]').boundingBox();
      const expected=Object.fromEntries(Object.entries(rect!).map(([key,value])=>[key,Math.round(value)]));
      await expect.poll(async()=> (await nativePage())?.bounds).toEqual(expected);
      expect(rect!.width).toBeGreaterThan((await pc.boundingBox())!.width*.9);
    };
    await checkBounds();
    const browserId=(await nativePage())!.id;
    await app.evaluate(async({webContents},id)=>{
      const web=webContents.fromId(id)!;
      web.focus();
      const click=(x:number)=>{
        for (const type of ['mouseDown','mouseUp'] as const) web.sendInputEvent({type,x,y:42,button:'left',clickCount:1});
      };
      click(60);
      await web.executeJavaScript(`new Promise(resolve=>{
        const field=document.querySelector('input');
        if (document.activeElement===field) resolve(true);
        else field.addEventListener('focus',()=>resolve(true),{once:true});
      })`);
      await web.insertText('输入和点击成功');
      click(340);
    },browserId);
    const readPage=(js:string)=>app.evaluate(({webContents},{browserId,js})=>webContents.fromId(browserId)!.executeJavaScript(js),{browserId,js});
    await expect.poll(()=>readPage('document.querySelector("h1").textContent')).toBe('输入和点击成功');
    await app.evaluate(({webContents},id)=>webContents.fromId(id)!.sendInputEvent({type:'mouseWheel',x:80,y:100,deltaY:-260,deltaX:0}),browserId);
    await expect.poll(()=>readPage('window.scrollY')).toBeGreaterThan(0);
    await expect.poll(()=>page.evaluate(async()=>{
      const api=Reflect.get(window,'worldlinebox').companionBot as WorldlineBoxBotApi;
      const state=(await api.request({type:'state'})).snapshot!;
      const convo=state.conversations.find(item=>item.kind==='direct')!;
      const result=await api.request({type:'computer',conversationId:convo.id,companionId:state.companions.find(item=>convo.memberIds.includes(item.id))!.id,command:{action:'status'}});
      return result.computer?.steps.findLast(step=>step.app==='browser')?.action;
    })).toBe('navigate');
    expect(await viewportHandle?.evaluate(node=>node.isConnected)).toBe(true);
    await pc.locator('.bot-pc-fullscreen').click();
    await checkBounds();
    await pc.locator('.bot-pc-fullscreen').click();
    await checkBounds();
    await expect(pc.locator('.bot-desktop-dock')).toHaveCount(0);
    await pc.locator('.bot-native-browser').getByRole('button',{name:'还原窗口'}).click();
    await checkBounds();
    await pc.locator('.bot-desktop-dock').getByRole('button',{name:'操作记录'}).click();
    await expect.poll(nativePage).toBeUndefined();
    await page.keyboard.press('Escape');
    await checkBounds();
    await page.screenshot({scale:'css',path:test.info().outputPath('browser.png')});
    await pc.locator('.bot-app-expand').click();
    await expect.poll(nativePage).toBeUndefined();
    await expect(monitor.locator('.bot-app-frame img')).toBeVisible();
    await page.screenshot({scale:'css',path:test.info().outputPath('browser-sidebar.png')});
    await monitor.locator('.bot-monitor-open').click();
    await checkBounds();
    expect((await nativePage())!.id).toBe(browserId);
    await pc.locator('.bot-native-browser').getByRole('button',{name:'最小化'}).click();
    await expect.poll(nativePage).toBeUndefined();
    await pc.locator('.bot-desktop-dock').getByRole('button',{name:'世界线盒子'}).click();
    await pc.locator('.bot-app-expand').click();
    const room = await page.evaluate(async () => {
      const api = (Reflect.get(window,'worldlinebox') as {companionBot: WorldlineBoxBotApi}).companionBot;
      const state = (await api.request({type:'state'})).snapshot!;
      const conversation = state.conversations.find(item=>item.kind === 'direct')!;
      const actor = state.companions.find(item=>conversation.memberIds.includes(item.id))!;
      return {id:conversation.id, actorId:actor.id, name:actor.name};
    });
    // Push a burst of desktop events as the native brain would do. The fixture
    // never clicks controls on the user's behalf or contacts either platform.
    await page.getByRole('button',{name:'个人电脑',exact:true}).click();
    await expect(pc.locator('.bot-pc-box')).toBeVisible();
    const desktopOwner=await (await app.browserWindow(page)).evaluate(win=>win.id);
    const push=async (mode:'music'|'video'|'player'|'restore')=>app.evaluate(({app,BrowserWindow},{room,mode,desktopOwner,channel})=>{
      const {DatabaseSync}=process.getBuiltinModule('node:sqlite');
      const {join}=process.getBuiltinModule('node:path');
      const db=new DatabaseSync(join(app.getPath('userData'),'companion-bot-v2','bot.sqlite'));
      try {
        const key='personal-computer:'+JSON.stringify([room.actorId]);
        const row=db.prepare('SELECT value FROM bot_metadata WHERE key=?').get(key) as {value:string};
        const data=JSON.parse(row.value);
        const current=data.steps.findLast((item:{app:string;by:string})=>item.app==='music' && item.by==='user');
        const stamp={id:crypto.randomUUID(),startedAt:Date.now()-100,finishedAt:Date.now(),status:'done',by:'companion'};
        if (mode==='music') data.steps.push({...current,...stamp,subject:'晴雨之间',selected:1});
        if (mode==='video') data.steps.push({...stamp,app:'video',tool:'bilibili_video',action:'search',subject:'城市漫步',total:3,items:[
          {title:'沿着河岸看日落',subtitle:'旅行日记',videoId:'BV1B7411m7LV'},
          {title:'街灯初上',subtitle:'街头漫游',videoId:'BV1xx411c7mD'},
          {title:'雨后的小镇',subtitle:'一间放映室',videoId:'BV1xx411c7mD'}]});
        if (mode==='player') data.steps.push({...stamp,app:'box',tool:'music_global_player',action:'playlists',items:[{title:'晴雨之间'}]});
        if (mode==='restore') data.steps=data.steps.filter((item:{by:string})=>item.by==='user');
        data.active=mode==='player'||mode==='restore'?'box':mode;
        data.revision++;
        db.prepare('UPDATE bot_metadata SET value=? WHERE key=?').run(JSON.stringify(data),key);
      } finally {db.close();}
      BrowserWindow.fromId(desktopOwner)!.webContents.send(channel,{type:'changed',conversationId:room.id});
    },{room,mode,desktopOwner,channel:BOT_EVENT_CHANNEL});
    await push('music');
    const liveCursor=pc.locator('.bot-computer-cursor');
    await expect(liveCursor).toBeVisible();
    const firstPosition=await liveCursor.evaluate(node=>node.style.transform);
    await expect.poll(()=>liveCursor.evaluate(node=>node.style.transform)).not.toEqual(firstPosition);
    await expect(pc.locator('.bot-os-app[data-app=music] input')).toHaveValue('晴雨之间');
    await expect(liveCursor).toHaveCount(0);
    await push('video');
    await expect(liveCursor).toBeVisible();
    await expect(pc.locator('.bot-os-results').getByText('沿着河岸看日落')).toBeVisible();
    await pc.getByRole('button',{name:'网格视图'}).click();
    await expect(liveCursor).toHaveCount(0);
    await push('player');
    await expect(pc.locator('.pc-box-player')).toBeVisible();
    await expect(liveCursor).toBeVisible();
    await push('restore');
    await expect(pc.locator('.bot-pc-box')).toBeVisible();
    await pc.locator('.bot-app-expand').click();
    await page.getByRole('button',{name:'拨打伙伴电话'}).click();
    const meeting = page.locator('.bot-call-window');
    await meeting.getByRole('button',{name:'接通',exact:true}).click();
    const owner = await app.browserWindow(page);
    const ownerId = await owner.evaluate(win => win.id);
    await app.evaluate(({app,BrowserWindow}, {room,channel,ownerId}) => {
      const {DatabaseSync} = process.getBuiltinModule('node:sqlite');
      const {join} = process.getBuiltinModule('node:path');
      const db = new DatabaseSync(join(app.getPath('userData'),'companion-bot-v2','bot.sqlite'));
      const card = {id:'video-e2e',title:'测试视频',videoId:'BV1B7411m7LV',page:1};
      try {
        db.exec('PRAGMA busy_timeout=1000; BEGIN IMMEDIATE');
        db.prepare(`INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at)
          VALUES('reply-video','reply-video',?,?,?,'companion','','sent','message','reply-video',?)`).run(room.id,room.actorId,room.name,new Date().toISOString());
        db.prepare(`INSERT INTO bot_reply_parts(message_id,event_id,conversation_id,id,sequence,payload_json) VALUES('reply-video','reply-video',?,?,1,?)`)
          .run(room.id,card.id,JSON.stringify({id:card.id,kind:'video',sequence:1,video:card}));
        const step = { app: 'video', tool: 'bilibili_video', startedAt: Date.now(), status: 'done' };
        db.prepare('INSERT INTO bot_metadata(key,value) VALUES(?,?)').run('app-workbench:reply-video', JSON.stringify([
          { ...step, id:'music', app:'music', tool:'music', action:'search', subject:'雨天', total:2, items:[
            {title:'雨天散步',subtitle:'河岸乐团 · 窗前',duration:238,trackId:'123',access:'vip',url:'https://music.163.com/#/song?id=123'},
            {title:'雨停之后',subtitle:'河岸乐团 · 城市漫步',duration:185,trackId:'234',url:'https://music.163.com/#/song?id=234'},
          ] },
          { ...step, id: 'search', action: 'search', subject: '城市漫步', total: 2, items: [{title:'沿着河岸看日落',subtitle:'旅行日记',videoId:card.videoId,url:'https://www.bilibili.com/video/'+card.videoId}, {title:'清晨的老街',subtitle:'漫游手记',videoId:'BV1xx411c7mD',url:'https://www.bilibili.com/video/BV1xx411c7mD'}] },
          { ...step, id: 'play', action: 'play', items: [{ title:card.title }] },
        ]));
        db.exec('COMMIT');
      } finally { db.close(); }
      const owner = BrowserWindow.fromId(ownerId)!;
      owner.webContents.send(channel,{type:'changed',conversationId:room.id});
      owner.webContents.send(channel,{type:'video-present',conversationId:room.id,cardId:card.id,surface:'chat'});
    },{room,channel:BOT_EVENT_CHANNEL,ownerId});
    const workbench = page.locator('.bot-main .bot-app-workbench');
    const card = workbench.locator('[data-video-card="video-e2e"]');
    await expect(card.locator('webview')).toBeVisible();
    await expect(meeting.locator('[data-video-card]')).toHaveCount(0);
    await expect.poll(() => app.evaluate(({session,webContents}, partition) =>
      webContents.getAllWebContents().some(wc => wc.getType()==='webview' && wc.getTitle()==='Bilibili player fixture' && wc.session===session.fromPartition(partition)),
    BROWSER_PARTITION)).toBe(true);
    const previousBounds = await owner.evaluate(win => win.getBounds());
    const guestId = await card.locator('webview').evaluate(node => (node as Electron.WebviewTag).getWebContentsId());
    await meeting.getByRole('button',{name:'结束并关闭会面',exact:true}).click();
    expect(await card.locator('webview').evaluate(node => (node as Electron.WebviewTag).getWebContentsId())).toBe(guestId);
    await expect(workbench.locator('.bot-os-app[data-app=video] .bot-app-action')).toContainText('测试视频');
    const dockLabels=()=>workbench.locator('.bot-desktop-dock [data-open]').evaluateAll(icons=>icons.map(icon=>icon.getAttribute('aria-label')));
    const enabledApps=['世界线盒子','浏览器','资产库','网易云音乐','哔哩哔哩'];
    await expect.poll(dockLabels).toEqual(enabledApps);
    await page.locator('.bot-apps-trigger').click();
    const assetsChoice=page.locator('.bot-apps-picker').getByRole('button',{name:'资产管理器',exact:true});
    await assetsChoice.click();
    await expect.poll(dockLabels).toEqual(enabledApps.filter(name=>name!=='资产库'));
    await assetsChoice.click();
    await expect.poll(dockLabels).toEqual(enabledApps);
    await page.keyboard.press('Escape');
    await page.screenshot({scale:'css',path:test.info().outputPath('inline.png')});
    await workbench.getByRole('button',{name:'回看',exact:true}).click();
    await expect(workbench.locator('.bot-os-app[data-app=music]')).toBeVisible();
    const pointer = workbench.locator('.bot-computer-cursor');
    await expect(pointer).toBeVisible();
    const start = await pointer.evaluate(node => node.style.transform);
    await expect.poll(() => pointer.evaluate(node => node.style.transform)).not.toEqual(start);
    await pointer.evaluate(async node => { await Promise.allSettled(node.getAnimations().map(animation => animation.finished)); });
    await workbench.locator('.bot-os-app[data-app=music] .bot-os-content').evaluate(async node => {
      await Promise.allSettled(node.getAnimations().map(animation => animation.finished));
    });
    await page.screenshot({scale:'css',path:test.info().outputPath('partner.png')});
    await expect(workbench.locator('.bot-os-app[data-app=video]')).toBeVisible();
    await workbench.getByRole('button',{name:'结束回看',exact:true}).click();
    await expect(pointer).toHaveCount(0);
    expect(await card.locator('webview').evaluate(node => (node as Electron.WebviewTag).getWebContentsId())).toBe(guestId);
    await workbench.locator('.bot-app-expand').click();
    await expect(workbench).toHaveAttribute('open','');
    await expect(workbench.locator('.bot-desktop-dock')).toHaveCount(0);
    await card.getByRole('button',{name:'全屏',exact:true}).click();
    await expect(workbench.getByRole('button',{name:'退出视频全屏'})).toBeVisible();
    const display=await workbench.locator('.bot-desktop').boundingBox();
    expect(await card.locator('webview').boundingBox()).toEqual(display);
    expect(await owner.evaluate(win=>win.getBounds())).toEqual(previousBounds);
    await page.keyboard.press('Escape');
    await expect(workbench).toHaveAttribute('open','');
    await expect(workbench.getByRole('button',{name:'退出视频全屏'})).toHaveCount(0);
    expect(await card.locator('webview').evaluate(node=>(node as Electron.WebviewTag).getWebContentsId())).toBe(guestId);
    await workbench.locator('.bot-os-app[data-app=video] .bot-os-sizing').getByRole('button',{name:'还原窗口'}).click();
    await workbench.getByRole('button',{name:'操作记录'}).click();
    await workbench.locator('.bot-app-history>button').filter({hasText:'城市漫步'}).click();
    await expect(workbench.getByText('沿着河岸看日落')).toBeVisible();
    await workbench.getByRole('button',{name:'播放 沿着河岸看日落'}).click();
    await expect(workbench.locator('webview')).toHaveCount(1);
    await expect.poll(async () => {
      const contentWidth = await app.evaluate(({webContents}, id) =>
        webContents.fromId(id)!.executeJavaScript('innerWidth'),guestId);
      return Math.abs(Number(contentWidth) - await card.locator('webview').evaluate(node => node.clientWidth));
    }).toBeLessThan(3);
    await page.screenshot({scale:'css',path:test.info().outputPath('workbench.png')});
    await workbench.locator('.bot-os-app[data-app=video] .bot-os-section button').click();
    await expect(workbench.locator('.bot-os-app[data-app=video] .bot-os-list')).toHaveAttribute('data-gallery','false');
    expect(await card.locator('webview').evaluate(node => (node as Electron.WebviewTag).getWebContentsId())).toBe(guestId);
    await page.keyboard.press('Escape');
    await expect(workbench).not.toHaveAttribute('open','');
    expect(await card.locator('webview').evaluate(node => (node as Electron.WebviewTag).getWebContentsId())).toBe(guestId);
    await workbench.locator('.bot-desktop-dock').getByRole('button',{name:'哔哩哔哩'}).click();
    const playerControl = () => app.evaluate(({webContents}, id) =>
      webContents.fromId(id)!.executeJavaScript('document.querySelector("button").textContent'), guestId);
    const fullscreen = card.getByRole('button',{name:'全屏',exact:true});
    await fullscreen.click();
    await expect.poll(playerControl).toBe('退出全屏');
    await app.evaluate(async ({webContents}, id) => {
      const guest = webContents.fromId(id)!;
      const {x,y} = await guest.executeJavaScript(`(() => {
        const rect = document.querySelector('button').getBoundingClientRect();
        return { x: Math.floor(rect.x + rect.width / 2), y: Math.floor(rect.y + rect.height / 2) };
      })()`);
      guest.sendInputEvent({type:'mouseDown',button:'left',x,y,clickCount:1});
      guest.sendInputEvent({type:'mouseUp',button:'left',x,y,clickCount:1});
    }, guestId);
    const checkRestored = async () => {
      await expect.poll(playerControl).toBe('进入全屏');
      await expect.poll(()=>page.evaluate(()=>document.fullscreenElement === null)).toBe(true);
      await expect.poll(()=>owner.evaluate(win => win.isFullScreen())).toBe(false);
      await expect.poll(()=>owner.evaluate(win => win.getBounds())).toEqual(previousBounds);
      await expect(fullscreen).toBeVisible();
    };
    await checkRestored();
    await fullscreen.click();
    await expect.poll(playerControl).toBe('退出全屏');
    await app.evaluate(({webContents}, id) => {
      const guest = webContents.fromId(id)!;
      guest.sendInputEvent({type:'keyDown',keyCode:'Escape'});
      guest.sendInputEvent({type:'keyUp',keyCode:'Escape'});
    }, guestId);
    await checkRestored();
    await page.getByRole('button',{name:'启动器',exact:true}).click();
    await chat.click();
    await workbench.locator('.bot-desktop-dock').getByRole('button',{name:'哔哩哔哩'}).click();
    await expect(card.getByRole('button',{name:'播放 测试视频'})).toBeVisible();
    await expect(card.locator('webview')).toHaveCount(0);
    await workbench.locator('.bot-desktop-dock').getByRole('button',{name:'网易云音乐'}).click();
    const music = workbench;
    await expect(music).toContainText('雨天散步');
    await expect(music).toContainText('3:58');
    await music.locator('.bot-app-expand').click();
    await expect(music.getByRole('button',{name:'播放 雨天散步'})).toHaveCount(0);
    await expect(music.getByRole('button',{name:'播放 雨停之后'})).toBeVisible();
    await expect.poll(dockLabels).toEqual(enabledApps);
    await expect(music.locator('.bot-account-button[data-platform="music"]')).toHaveText('海岸听众');
    await page.screenshot({scale:'css',path:test.info().outputPath('music.png')});
    await music.getByRole('button',{name:'最小化'}).click();
    await expect(music.locator('.bot-desktop-home')).toBeVisible();
    await page.screenshot({scale:'css',path:test.info().outputPath('desktop.png')});
    await music.locator('.bot-desktop-home').getByRole('button',{name:'网易云音乐'}).click();
    await music.getByRole('button',{name:'下一项',exact:true}).click();
    await expect(music.locator('.bot-os-app[data-app=music] .bot-feature-copy')).toContainText('雨停之后');
    await music.getByRole('button',{name:'上一项',exact:true}).click();
    await music.getByRole('button',{name:'官网播放'}).click();
    await expect(music.locator('.browser-address input')).toHaveValue('https://music.163.com/#/song?id=123');
    await music.getByRole('button',{name:'返回电脑'}).click();
    await expect(music).toHaveAttribute('data-fullscreen','false');
    await expect(music.locator('.bot-os-app[data-app=music] .bot-feature-copy')).toContainText('雨天散步');
    await expect(dialog).toHaveCount(0);
    // An app not used in this reply opens on its author's live computer.
    await music.locator('.bot-pc-fullscreen').click();
    await music.locator('.bot-desktop-dock').getByRole('button',{name:'世界线盒子'}).click();
    await expect(pc).toBeVisible();
    await expect(pc).toHaveAttribute('data-device-owner',room.actorId);
    await expect(pc).toHaveAttribute('data-fullscreen','true');
    await expect(pc.locator('.bot-pc-box')).toBeVisible();
    await expect(music).not.toHaveAttribute('open','');
    await pc.locator('.bot-app-expand').click();
    await music.locator('.bot-desktop-dock').getByRole('button',{name:'资产库'}).click();
    await expect(pc).toHaveAttribute('data-fullscreen','false');
    await expect(pc.locator('.bot-os-app[data-app="asset-manager"]')).toBeVisible();
    await pc.locator('.bot-os-app[data-app="asset-manager"]').getByRole('button',{name:'关闭应用'}).click();
    const assetsShortcut=pc.locator('.bot-desktop-dock').getByRole('button',{name:'资产库'});
    await expect(assetsShortcut).toHaveAttribute('data-open','false');
    await pc.locator('.bot-app-expand').click();
    await expect(music.locator('.bot-desktop-dock').getByRole('button',{name:'资产库'})).toHaveAttribute('data-open','false');
    await expect.poll(dockLabels).toEqual(enabledApps);
    // Reopen the same isolated profile in a new Electron process.
    await app.close();
    app=await launch();
    const reopened=await app.firstWindow();
    await expect(reopened.locator('[data-dsh-launcher]')).toBeVisible();
    const retained=await reopened.evaluate(async room=>{
      const api=(Reflect.get(window,'worldlinebox') as {companionBot:WorldlineBoxBotApi}).companionBot;
      return (await api.request({type:'computer',conversationId:room.id,companionId:room.actorId,command:{action:'status'}})).computer;
    },room);
    expect(retained?.opened).toEqual(expect.arrayContaining(['music','box']));
    expect(retained?.steps.findLast(item=>item.app==='music')).toMatchObject({subject:'晴雨',selected:1});
  } finally { await app.close(); removeCompanionTestDirectory(root); }
});
