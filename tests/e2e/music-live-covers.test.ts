import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import type { WorldlineBoxMusicApi } from '../../src/shared/music';
import { electronLaunchEnv, resolveElectronAppPath, resolveElectronExecutablePath } from './electron-test-helpers';

test('official default playlist returns and renders real playlist and album covers without fixture metadata', async () => {
  test.setTimeout(130000);
  const parent=await realpath(tmpdir());const root=await mkdtemp(path.join(parent,'worldlinebox-music-live-'));const userData=path.join(root,'user-data');await mkdir(userData);
  const application=await electron.launch({executablePath:resolveElectronExecutablePath(),args:[resolveElectronAppPath()],env:electronLaunchEnv({WORLDLINEBOX_E2E:'1',WORLDLINEBOX_E2E_DSH_SILENT:'1',WORLDLINEBOX_E2E_USER_DATA_PATH:userData})});
  try {
    const page=await application.firstWindow();await expect(page.locator('[data-dsh-launcher]')).toBeVisible();
    const native=await application.browserWindow(page);await native.evaluate(win=>{win.webContents.setBackgroundThrottling(false);win.unmaximize();win.setSize(1440,1080);win.hide();});
    await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'音乐',exact:true}).click();
    const catalog=await page.evaluate(()=> (window as Window&{worldlinebox?:{music:WorldlineBoxMusicApi}}).worldlinebox!.music.catalog('18322613388'));
    expect(catalog.tracks.length).toBeGreaterThan(10);expect(catalog.coverUrl).toMatch(/^https:\/\/p\d+\.music\.126\.net\//);
    const playlist=page.locator('[data-music-cover="playlist"] img');const album=page.locator('[data-music-cover="current-track"] img');
    await expect(playlist).toHaveAttribute('src',catalog.coverUrl);
    await expect.poll(()=>playlist.evaluate((node:HTMLImageElement)=>node.complete&&node.naturalWidth>0),{timeout:30000}).toBe(true);
    await expect.poll(()=>album.evaluate((node:HTMLImageElement)=>node.complete&&node.naturalWidth>0),{timeout:30000}).toBe(true);
    const albumSource=await album.getAttribute('src');expect(catalog.tracks.some(track=>track.coverUrl===albumSource)).toBe(true);
    let publicStream: string | undefined;
    for (const track of catalog.tracks.slice(0,10)) {
      try { const stream=await page.evaluate(({playlistId,trackId}) => (window as Window&{worldlinebox?:{music:WorldlineBoxMusicApi}}).worldlinebox!.music.stream(playlistId,trackId),{playlistId:catalog.id,trackId:track.id}); publicStream=stream.url;break; }
      catch { /* Some songs are restricted; try the next public item. */ }
    }
    expect(publicStream).toMatch(/^https:\/\/[^/]+\.music\.126\.net\//);
    await expect(page.getByRole('button',{name:'播放',exact:true})).toBeEnabled({timeout:30000});
    expect(await page.locator('[data-global-music-audio]').evaluate((node:HTMLAudioElement)=>node.paused)).toBe(true);
    await page.locator('[data-global-music-audio]').evaluate((node:HTMLAudioElement)=>{node.muted=true;});
    await page.getByRole('button',{name:'播放',exact:true}).click();
    await expect.poll(()=>page.locator('[data-global-music-audio]').evaluate((node:HTMLAudioElement)=>!node.paused&&node.currentTime>0.25),{timeout:30000}).toBe(true);
    await page.getByRole('button',{name:'暂停',exact:true}).click();
    await page.locator('[data-global-music-audio]').evaluate((node:HTMLAudioElement)=>{node.muted=false;});
    const screenshot=path.resolve('.tools/test-output/dsh-launcher/music-settings-live-covers.png');await mkdir(path.dirname(screenshot),{recursive:true});
    await writeFile(path.resolve('.tools/dsh-research/music-live-receipt.json'),JSON.stringify({fixture:false,playlistId:catalog.id,name:catalog.name,trackCount:catalog.tracks.length,playlistCover:catalog.coverUrl,albumCover:albumSource,publicStream,realPublicPlayback:true,playlistNaturalWidth:await playlist.evaluate((node:HTMLImageElement)=>node.naturalWidth),albumNaturalWidth:await album.evaluate((node:HTMLImageElement)=>node.naturalWidth),paused:true,screenshot},null,2));
    await native.evaluate(win=>win.showInactive());
    try { await page.screenshot({path:screenshot}); } finally { await native.evaluate(win=>win.hide()); }
  } finally { await application.close();await cleanup(root,parent); }
});
async function cleanup(root:string,parent:string) {
  const resolved=await realpath(root);if(path.dirname(resolved)!==parent||!path.basename(resolved).startsWith('worldlinebox-music-live-'))throw new Error('Unexpected live music profile');
  await rm(resolved,{recursive:true,force:true,maxRetries:6,retryDelay:150});
}

test('searches the live NetEase catalog, plays a direct request and edits a saved local playlist', async () => {
  test.setTimeout(150_000);
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(parent, 'worldlinebox-music-live-'));
  const userData = path.join(root, 'user-data');
  await mkdir(userData);
  const app = await electron.launch({ executablePath: resolveElectronExecutablePath(), args: [resolveElectronAppPath()],
    env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_DSH_SILENT: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: userData }) });
  try {
    const page = await app.firstWindow();
    await expect(page.locator('[data-dsh-launcher]')).toBeVisible();
    const native = await app.browserWindow(page);
    await native.evaluate(win => {
      win.webContents.setBackgroundThrottling(false); win.webContents.setAudioMuted(true);
      win.unmaximize(); win.setSize(1440, 1080); win.hide();
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const screenshot = async (name: string) => {
      await mkdir('.tools/music-discovery-screens', { recursive: true });
      await page.screenshot({ path: '.tools/music-discovery-screens/' + name + '.png' });
    };
    await button('设置').click();
    await page.getByRole('tab', { name: '音乐', exact: true }).click();
    await button('网易云搜索').click();
    const field = page.getByRole('searchbox', { name: '搜索网易云音乐' });
    await field.fill('Ancient Heritage');
    await button('搜索').click();
    const hits = page.getByRole('list', { name: '网易云搜索结果' });
    const row = hits.getByRole('listitem').filter({ hasText: 'Tinker JunKtion' }).first();
    await expect(row).toBeVisible({ timeout: 30000 });
    await row.getByRole('button', { name: /^点播 / }).click();
    const audio = page.locator('[data-global-music-audio]');
    await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => !a.paused && a.currentTime > .25), { timeout: 30000 }).toBe(true);
    const selector = page.getByRole('combobox', { name: '切换网易云歌单' });
    await expect(selector).toHaveValue('queue');
    await screenshot('direct');
    await row.getByRole('button', { name: /^加入歌单 / }).click();
    await page.getByRole('textbox', { name: '新歌单名称' }).fill('夜间听歌');
    await button('创建并加入').click();
    await hits.getByRole('listitem').nth(1).getByRole('button', { name: /^加入歌单 / }).click();
    await button('加入歌单').click();
    await button('我的歌单').click();
    await screenshot('library');
    await button('切换到歌单 夜间听歌').click();
    await expect(selector).toHaveValue(/^local-/);
    const tracks = page.getByRole('list', { name: '完整歌单' }).getByRole('listitem');
    await expect(tracks).toHaveCount(2, { timeout: 30000 });
    const second = await tracks.nth(1).locator('strong').innerText();
    await tracks.nth(1).getByRole('button', { name: /^上移 / }).click();
    await expect(tracks.first().locator('strong')).toHaveText(second);
    await screenshot('local');
    await tracks.first().getByRole('button', { name: /^移除 / }).click();
    await expect(tracks).toHaveCount(1);
    await button('网易云搜索').click();
    await field.fill('ZUN');
    for (const kind of ['歌手', '专辑', '歌单']) {
      await button(kind).click();
      const open = hits.getByRole('button', { name: new RegExp('^查看' + kind + ' ') }).first();
      await expect(open).toBeVisible({ timeout: 30000 });
      if (kind === '歌手') await screenshot('artists');
      await open.click();
      await expect(hits.getByRole('button', { name: /^点播 / }).first()).toBeVisible({ timeout: 65_000 });
      if (kind === '歌单') {
        await button('保存歌单').click();
        await expect(button('已保存')).toBeVisible();
      }
      await button('返回搜索结果').click();
    }
    const saved = await page.evaluate(() => (window as Window & { worldlinebox?: { music: WorldlineBoxMusicApi } }).worldlinebox!.music.preferences());
    expect(saved.playlists.find(list => list.name === '夜间听歌')).toMatchObject({ trackIds: ['469065327'] });
  } finally { await app.close(); await cleanup(root, parent); }
});
