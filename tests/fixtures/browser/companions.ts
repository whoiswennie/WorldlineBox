import { strict as assert } from 'node:assert';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, nativeImage, session, webContents } from 'electron';
import { BrowserService } from '../../../src/main/browser/service';
import type { AppObserver } from '../../../src/main/companion-bot/app-workbench';
import { companionBrowserArgumentsSchema } from '../../../src/shared/companion-browser';
import { BROWSER_PARTITION, videoToolSchema } from '../../../src/shared/bilibili';

const root = process.env.WORLDLINEBOX_BROWSER_FIXTURE_ROOT!;
const origin = process.env.WORLDLINEBOX_BROWSER_FIXTURE_ORIGIN!;
assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin));
app.setPath('userData', path.join(root, 'electron-data'));

app.whenReady().then(async () => {
  const host = new BrowserWindow({ width: 1080, height: 800, show: false });
  const service = new BrowserService(() => host, path.join(root, 'browser'));
  const alice = { companionId: 'alice', companionName: 'Alice', conversationId: 'room', eventId: 'first' };
  const bob = { ...alice, companionId: 'bob', companionName: 'Bob', eventId: 'second' };
  const run = (actor: typeof alice, args: unknown, observer?: AppObserver) =>
    service.companionTool(actor, companionBrowserArgumentsSchema.parse(args), undefined, observer);
  const open = (actor: typeof alice, url: string, observer?: AppObserver) => run(actor, { action: 'open', url }, observer);
  let capture: Parameters<AppObserver['page']>[0] | undefined;
  let tabId: string | undefined;
  const observer: AppObserver = { page: (read, id) => { capture = read; tabId = id; }, results: () => undefined };
  const frame = async (large: boolean, red: boolean) => {
    for (let i = 0; i < 15; i++) {
      const url = await capture?.(large);
      if (url) {
        const image = nativeImage.createFromDataURL(url);
        const { width, height } = image.getSize();
        assert(width <= (large ? 1440 : 640) && height <= (large ? 1000 : 440));
        const pixel = image.crop({x: Math.floor(width / 2), y: Math.floor(height / 2), width: 1, height: 1}).toBitmap();
        // Windows NativeImage bitmap is BGRA. Check pixels from the web page, not just a JPEG header.
        if (red ? pixel[2]! > pixel[0]! + 40 : pixel[0]! > pixel[2]! + 15) return;
      }
      await delay(100);
    }
    throw Error('The live frame did not show the current background page');
  };
  try {
    await service.handle({ type: 'layout', visible: false, bounds: { x: 30, y: 60, width: 900, height: 640 } });
    const active = service.state().activeTabId;
    await host.loadURL('about:blank');
    const first = await open(alice, origin + '/companion', observer);
    assert(tabId && capture);
    assert.equal(service.state().activeTabId, active);
    assert.match(JSON.stringify(first.value), /Shared native page/);
    await frame(false, false);
    const page = webContents.getAllWebContents().find(tab => tab.getURL() === origin + '/companion')!;
    const moves: number[][] = [];
    await run(alice, {action:'hover', tabId, ref:'e1'}, { ...observer, pointer: (x,y) => moves.push([x,y]) });
    const target = await page.executeJavaScript(`(() => {
      const rect = document.querySelector('input').getBoundingClientRect();
      return [(rect.x + rect.width/2)/innerWidth,(rect.y + rect.height/2)/innerHeight];
    })()`);
    assert.deepEqual(moves, [target]);
    await page.executeJavaScript("document.body.style.background = '#912'");
    await frame(true, true);
    await open(bob, origin + '/other');
    const focuses = service.state().companions!.focuses!;
    assert.equal(focuses.find(row => row.companionId === 'alice')?.tabId, tabId);
    assert.notEqual(focuses.find(row => row.companionId === 'bob')?.tabId, tabId);
    const wait = run(alice, { action: 'wait', tabId: 'focused', ms: 5000 }, observer);
    const interrupted = assert.rejects(wait, /已停止查看/);
    for (let i = 0; i < 30 && !service.state().companions!.activities.length; i++) await delay(30);
    assert.equal(service.state().companions!.activities[0]?.tabId, tabId);
    await service.handle({ type: 'companion.pause', tabId, paused: true });
    await interrupted;
    assert.equal(await capture(false), undefined);
    await assert.rejects(run(bob, { action: 'observe', tabId }), /已暂停/);
    await service.handle({ type: 'companion.pause', tabId, paused: false });
    await run(alice, { action: 'observe', tabId }, observer);
    await frame(false, true);
    await run(alice, { action: 'navigate', tabId, url: origin + '/changed' });
    assert.equal(await capture(false), undefined);
    await delay(1600);
    assert.equal(page.getBackgroundThrottling(), true);
    service.releaseCompanion({conversationId:'room'});
    // Exercise Chromium's actual Bilibili search projection. A repeated title
    // must keep the author associated with its own result, even on a slow page.
    const scope = session.fromPartition(BROWSER_PARTITION);
    scope.protocol.handle('https', request => {
      if (new URL(request.url).hostname !== 'search.bilibili.com') return new Response('', {status:404});
      return new Response(`<!doctype html><body style="background:#234"><h1>Search</h1>
        <script>setTimeout(() => document.body.insertAdjacentHTML('beforeend',
          '<div class="bili-video-card"><a href="https://www.bilibili.com/video/av123" title="River">River</a><a href="https://space.bilibili.com/1">Adam</a></div>' +
          '<div class="bili-video-card"><a href="https://www.bilibili.com/video/av456" title="River">River</a><a href="https://space.bilibili.com/2">Bea</a></div>'
        ), 1400)</script>`, {headers:{'content-type':'text/html'}});
    });
    let displayed: unknown;
    const discovery = service.videoTool(videoToolSchema.parse({ action:'search',keyword:'River' }), new AbortController().signal,
      { page:observer.page, results: value => { displayed = value; } });
    for (let i = 0; i < 40 && !webContents.getAllWebContents().some(tab => tab.getURL().startsWith('https://search.bilibili.com/')); i++) await delay(50);
    await delay(100);
    await frame(false, false);
    const results = await discovery;
    assert.deepEqual((displayed as {items: Array<{author:string}>}).items.map(item => item.author), ['Adam', 'Bea']);
    assert.doesNotMatch(JSON.stringify(results), /Adam|Bea/);
    assert.equal(await capture(false), undefined);
    scope.protocol.unhandle('https');
    console.log('COMPANION_BROWSER_RESULT live previews, independent focus, pause and navigation verified');
  } finally { await service.shutdown(); host.destroy(); }
}).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
