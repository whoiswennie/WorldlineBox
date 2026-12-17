import { app, BrowserWindow, ipcMain } from 'electron';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { BrowserService } from '../../../src/main/browser/service';
import { closeApplicationNetwork } from '../../../src/main/application-network';
import { nativeCallback, nativeServiceFixture } from '../bot-native-service';
import type { BotRequest } from '../../../src/shared/companion-bot';
import { browserRequestSchema } from '../../../src/shared/browser';

const profile = path.resolve(process.env.WORLDLINEBOX_BROWSER_APPS_PROFILE ?? '');
if (path.dirname(profile) !== path.resolve(tmpdir()) || !path.basename(profile).startsWith('wlb-browser-apps-')) throw Error('Expected an owned browser-apps profile');
app.setPath('userData', profile); app.setPath('sessionData', profile);
void app.whenReady().then(async () => {
  const owner = new BrowserWindow({ width: 1400, height: 950, show: false, webPreferences: { offscreen: true, preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false } });
  owner.webContents.setBackgroundThrottling(false); owner.webContents.setAudioMuted(true);
  const browser = new BrowserService(() => owner, path.join(profile, 'browser'));
  const calls: Array<{ tabId: string; result: unknown }> = [];
  // Deterministic Agent boundary. Real host validation, SQLite persistence,
  // authenticated tool callbacks and native Chromium page reads stay intact.
  const bot = await nativeServiceFixture(async input => {
    const context = JSON.parse(input.prompt).browserContext as { tabId: string } | undefined;
    let step = 0;
    const run = async (args: object) => {
      const result = await nativeCallback(input, 'browser', args, input.eventId + '-' + (++step));
      if (!result.ok || !result.result) throw Error(result.error || 'Missing tool result');
      return result.result;
    };
    const { tabs } = await run({ action: 'tabs' }) as { tabs: { id: string; title: string; active: boolean; paused: boolean }[] };
    const tabId = context?.tabId ?? tabs.find(tab => tab.title.startsWith(calls.length ? 'Beta' : 'Alpha'))!.id;
    if (calls.length === 2) {
      const paused = tabs.find(tab => tab.paused)!;
      if (!paused || (await nativeCallback(input, 'browser', { action: 'tab', tabId: paused.id, operation: 'close' }, 'blocked')).ok) throw Error('Paused tab was not protected');
      await run({ action: 'open' });
      const copy = await run({ action: 'tab', tabId: 'focused', operation: 'duplicate' });
      await run({ action: 'tab', tabId: 'focused', operation: 'close' });
      const restored = await run({ action: 'restore' });
      if (restored.tabId === copy.tabId) throw Error('Did not restore tab with a fresh identity');
      await run({ action: 'tab', tabId: 'focused', operation: 'close' });
      const originalBlank = tabs.find(tab => !tab.title.startsWith('Alpha') && !tab.title.startsWith('Beta'))!;
      await run({ action: 'tab', tabId: originalBlank.id, operation: 'close' });
      await run({ action: 'tab', tabId, operation: 'select' });
      await run({ action: 'tab', tabId, operation: 'pin' });
      await run({ action: 'tab', tabId, operation: 'mute' });
      await run({ action: 'zoom', tabId, factor: 1.25 });
      await run({ action: 'bookmark', tabId, title: '验收收藏' });
      await run({ action: 'find', tabId, text: 'SIGNED_IN' });
    }
    await run({ action: 'tab', tabId, operation: 'focus' });
    await run({ action: 'wait', tabId: 'focused', ms: 1200 });
    const read = await run({ action: 'read', tabId: 'focused' });
    calls.push({ tabId, result: read });
    return JSON.stringify(read.result);
  }, { resolveBrowserContext: id => browser.resolveCompanionContext(id), browserTool: (scope, input, signal) => browser.companionTool(scope, input, signal),
    releaseBrowser: target => browser.releaseCompanion(target) });
  ipcMain.handle('fixture:browser', (_event, value: unknown) => browser.handle(browserRequestSchema.parse(value)));
  ipcMain.handle('fixture:bot', (_event, input: BotRequest) => bot.service.handle(input));
  ipcMain.handle('fixture:proof', () => ({ calls, botRoot: bot.root }));
  let closing = false;
  app.on('before-quit', event => {
    if (closing) return; event.preventDefault(); closing = true;
    void bot.close().then(() => browser.shutdown()).then(() => closeApplicationNetwork()).then(() => app.exit(0), error => { console.error(error); app.exit(1); });
  });
  await owner.loadFile(path.join(__dirname, 'renderer/index.html'));
}).catch(error => { console.error(error); app.exit(1); });
