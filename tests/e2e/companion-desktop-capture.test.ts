import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import sharp from 'sharp';
import { _electron as electron, expect, test, type Page } from '@playwright/test';
import type { WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { WorldlineBoxBotMediaApi } from '../../src/shared/companion-bot-media';
import type { DshRuntime, WorldlineBoxDshLauncherApi } from '../../src/shared/dsh-launcher';
import type { WorldlineBoxLlmApi } from '../../src/shared/llm';
import { BOT_PUSH_TO_TALK_CHANNEL } from '../../src/shared/companion-push-to-talk';
import { electronLaunchEnv, preparePackagedCompanionLaunch, resolveElectronLaunchOptions } from './electron-test-helpers';
import { choosePresenceMode, expandDesktopInput, openAvatarPresenceSettings, openDesktopShortcuts, showDesktopCharacter } from './fixtures/desktop-companion';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';
import { seedNativeRuntime, selectNativeRuntime } from './fixtures/dsh-native-runtime';

type Api = { companionBot: WorldlineBoxBotApi; companionBotMedia: WorldlineBoxBotMediaApi };

async function isolatePresenceDesktop(application: Awaited<ReturnType<typeof electron.launch>>, page: Page) {
  const native = await application.browserWindow(page);
  try {
    // Physical Alt activity on the host belongs to the desktop user. Explicit
    // push-to-talk coverage has its own suite. Typing in the meeting stays real.
    const source = await native.evaluate((window, channel) => {
      const contents: Electron.WebContents = window.webContents, send = contents.send.bind(contents);
      contents.send = (name, ...args) => { if (name !== channel) send(name, ...args); };
      return window.getMediaSourceId();
    }, BOT_PUSH_TO_TALK_CHANNEL);
    await application.evaluate(({ desktopCapturer, nativeImage, powerMonitor }, target) => {
      const sources = desktopCapturer.getSources.bind(desktopCapturer);
      desktopCapturer.getSources = async options => {
        const matches = (await sources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } })).filter(source => source.id === target);
        if (!options.thumbnailSize?.width) return matches;
        const {width,height} = options.thumbnailSize;
        return matches.map(source => ({ ...source, thumbnail: nativeImage.createFromBitmap(Buffer.alloc(width*height*4,150),{width,height}) }));
      };
      powerMonitor.getSystemIdleTime = () => 0;
      powerMonitor.getSystemIdleState = () => 'active';
    }, source);
  } finally { await native.dispose(); }
}

async function installPresenceAudio(page: Page, mode: 'on-demand' | 'loop' | 'quiet', includeNewWindows = false) {
  const base64 = mode === 'quiet' ? undefined : (await readFile('tests/fixtures/media/sensevoice-zh.wav')).toString('base64');
  const install = ({ mode, base64 }: { mode: string; base64?: string }) => {
    const fixture = window as Window & { testPresenceShare?: typeof navigator.mediaDevices.getDisplayMedia };
    const devices = navigator.mediaDevices;
    const share = fixture.testPresenceShare ??= devices.getDisplayMedia.bind(devices);
    devices.getDisplayMedia = async options => {
      // Exercise the native display grant and video recording, with only a
      // private computer-audio track feeding the real VAD, WebM and local ASR.
      const display = await share(options);
      display.getAudioTracks().forEach(track => track.stop());
      const context = new AudioContext(), destination = context.createMediaStreamDestination();
      const player = context.createBufferSource();
      player.buffer = base64
        ? await context.decodeAudioData(Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer)
        : context.createBuffer(1, context.sampleRate, context.sampleRate);
      player.loop = mode !== 'on-demand';
      player.connect(destination);
      await context.resume();
      if (mode === 'on-demand') window.addEventListener('test-play-system-speech', () => player.start(), { once:true });
      else player.start();
      const track = destination.stream.getAudioTracks()[0]!, stop = track.stop.bind(track);
      track.stop = () => { stop(); player.disconnect(); if (context.state !== 'closed') void context.close(); };
      return new MediaStream([...display.getVideoTracks(), track]);
    };
  };
  if (includeNewWindows) await page.context().addInitScript(install, { mode, base64 });
  await page.evaluate(install, { mode, base64 });
}

test('opens and restores the floating avatar without dialing or capturing, then remembers closing it', async () => {
  test.skip(process.platform !== 'win32');
  test.setTimeout(120_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-pet-resume-'));
  const launch = () => electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
  }) });
  const saved = (page: Page) => page.evaluate(async () => (await (Reflect.get(window, 'worldlinebox') as Api)
    .companionBot.request({ type: 'presence.resume.get' })).presenceResume ?? null);
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    const launchBubble = page.getByRole('button', { name: '打开悬浮球', exact: true });
    await expect(async () => {
      await enableCallVisualFixture(app, page);
      await expect(launchBubble).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    // Even a stale request with the correct room and token cannot open or
    // close the other surface. Exercise main-process checks before the UI.
    const reservations = await page.evaluate(async () => {
      const api = (Reflect.get(window, 'worldlinebox') as Api).companionBot;
      const state = await api.request({ type: 'state' });
      const conversationId = state.snapshot!.conversations.find(room => room.kind === 'direct')!.id;
      const session = { conversationId, sessionId: crypto.randomUUID() };
      const desktop = await api.request({ type:'desktop.reserve', ...session });
      const wrongVideo = await api.request({ type:'call.open', ...session });
      await api.request({ type:'call.release', ...session });
      const stillDesktop = await api.request({ type:'call.reserve', ...session });
      await api.request({ type:'desktop.release', ...session });
      const video = await api.request({ type:'call.reserve', ...session });
      const wrongDesktop = await api.request({ type:'desktop.open', mode:'compact', ...session });
      await api.request({ type:'desktop.release', endPresence:true, ...session });
      const stillVideo = await api.request({ type:'desktop.reserve', ...session });
      await api.request({ type:'call.release', ...session });
      return { desktop:desktop.ok, video:video.ok, wrongVideo:wrongVideo.ok, wrongDesktop:wrongDesktop.ok,
        stillDesktop:!stillDesktop.ok, stillVideo:!stillVideo.ok };
    });
    expect(reservations).toEqual({ desktop:true, video:true, wrongVideo:false, wrongDesktop:false, stillDesktop:true, stillVideo:true });
    const header = page.locator('.bot-chat-header');
    await expect(header.getByRole('button', { name: /打开桌宠|打开陪伴设置/ })).toHaveCount(0);
    await expect(header.locator('.bot-desktop-toggle')).toHaveCount(1);
    await expect(launchBubble.locator('svg')).toBeVisible();
    await expect(launchBubble.getByText('悬浮球', { exact: true })).toBeVisible();
    await launchBubble.click();
    await expect(header.locator('.bot-desktop-toggle')).toHaveText('关闭桌面伙伴');
    await expect(header.getByRole('button', { name: /打开桌宠|打开陪伴设置|打开悬浮球/ })).toHaveCount(0);
    await expect.poll(() => saved(page)).toMatchObject({ petMode: 'compact' });
    await expect(page.locator('.bot-call-window')).toHaveCount(0);
    const intent = await saved(page);
    expect(intent?.energy).toBeUndefined();
    await app.close();

    app = await launch(); page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').waitFor();
    await expect(async () => {
      await enableCallVisualFixture(app, page);
      expect(app.windows().some(w => w !== page && w.url() === 'about:blank')).toBe(true);
    }).toPass({ timeout: 25_000 });
    const pet = app.windows().find(w => w !== page && w.url() === 'about:blank')!;
    await expect(pet.locator('.bot-call-compact-anchor')).toBeVisible();
    await expect(pet.locator('.bot-call-live2d,.bot-call-duration,.bot-presence-status')).toHaveCount(0);
    await expect(page.locator('[data-application-module="dsh"]')).toHaveAttribute('aria-current', 'page');
    expect(await saved(page)).toEqual(intent);
    await openDesktopShortcuts(pet);
    await expect(pet.getByRole('button', { name: /拨打|会面|视频通话|返回视频/ })).toHaveCount(0);
    await pet.getByRole('button', { name: '切换为桌宠', exact: true }).click();
    await expect(pet.locator('.bot-call-live2d canvas')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => saved(page)).toMatchObject({ petMode: 'character' });
    await openDesktopShortcuts(pet);
    await expect(pet.getByRole('button', { name: /拨打|会面|视频通话|返回视频/ })).toHaveCount(0);
    await pet.getByRole('button', { name: '切换为悬浮球', exact: true }).click();
    await expect.poll(() => saved(page)).toEqual(intent);
    await expect(pet.locator('.bot-call-live2d')).toHaveCount(0);
    const nativePet = await app.browserWindow(pet);
    await nativePet.evaluate(win => win.close());
    await nativePet.dispose();
    await expect.poll(() => saved(page)).toBeNull();
    await expect(page.locator('.bot-call-window')).toHaveCount(0);
    await page.locator('[data-application-module="companions"]').click();
    // Closing the background pet unmounts effects. Opening chat reads the
    // launcher state afresh and needs the same isolated binding fixture.
    const settingsEntry = page.getByRole('button', { name: '打开悬浮球', exact: true });
    await expect(async () => {
      await enableCallVisualFixture(app, page);
      await expect(settingsEntry).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 20_000 });
    const settingsOpening = app.waitForEvent('window');
    await settingsEntry.click();
    await expect.poll(() => saved(page)).toEqual(intent);
    const settings = await settingsOpening;
    await openAvatarPresenceSettings(settings);
    await expect(settings.getByRole('button', { name: '开始陪伴', exact: true })).toBeVisible();
    await expect(settings.locator('.bot-presence-status')).toHaveCount(0);
    await page.getByRole('button', { name: /关闭.*的桌面陪伴/ }).click();
    await expect.poll(() => saved(page)).toBeNull();
    await app.close();

    app = await launch(); page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').waitFor();
    expect(await saved(page)).toBeNull();
    expect(app.windows().filter(w => w.url() === 'about:blank')).toHaveLength(0);
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

for (const [energy, petMode] of [['live', undefined], ['daily', undefined], ['daily', 'compact'], ['daily', 'character']] as const) {
  const title = petMode ? `restores enabled companion mode directly into the ${petMode} pet on restart`
    : `restores enabled companion mode (${energy}) and remembers an explicit ${energy === 'daily' ? 'close' : 'pause'}`;
  test(title, async () => {
    test.skip(process.platform !== 'win32');
    test.setTimeout(150_000);
    const profile = await mkdtemp(path.join(tmpdir(), 'wlb-presence-resume-'));
    const launch = async () => {
      const instance = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
        WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
      }) });
      try {
        await preparePackagedCompanionLaunch(instance, profile);
        return instance;
      } catch (error) { await instance.close(); throw error; }
    };
    const saved = (page: Page) => page.evaluate(async () => {
      const { companionBot } = Reflect.get(window, 'worldlinebox') as Api;
      return (await companionBot.request({ type: 'presence.resume.get' })).presenceResume;
    });
    let app = await launch();
    try {
      const initial = await app.firstWindow();
      const configured = await initial.evaluate(() => (Reflect.get(window, 'worldlinebox') as { llm: WorldlineBoxLlmApi }).llm.setConfig({
        apiFormat: 'openai_chat', model: 'presence-fixture', apiKey: 'localhost-only-fixture', baseUrl: 'http://127.0.0.1:1',
      }));
      expect(configured.ok).toBe(true);
      await initial.locator('[data-application-module="companions"]').click();
      const call = initial.getByRole('button', { name: '打开悬浮球', exact: true });
      await expect(async () => {
        await enableCallVisualFixture(app, initial);
        await expect(call).toBeEnabled({ timeout: 1500 });
      }).toPass({ timeout: 20_000 });
      await isolatePresenceDesktop(app, initial);
      const opened = app.waitForEvent('window');
      await call.click();
      const desktop = await opened;
      await installPresenceAudio(desktop, 'on-demand');
      await openAvatarPresenceSettings(desktop);
      const dialog = desktop.getByRole('dialog', { name: /的桌面陪伴$/ });
      await choosePresenceMode(dialog, energy);
      await dialog.getByRole('button', { name: '开始陪伴', exact: true }).click();
      await expect(dialog.locator('.bot-presence-status')).toHaveAttribute('data-mode', 'active');
      const enabled = await saved(initial);
      expect(enabled?.energy).toBe(energy);
      await app.close();

      // Also cover pre-split profiles whose capture permission came from
      // video and did not include a desktop window mode.
      const db = new DatabaseSync(path.join(profile, 'companion-bot-v2', 'bot.sqlite'));
      const expected = { ...enabled, petMode };
      try {
        expect(db.prepare("UPDATE bot_metadata SET value=? WHERE key='desktop-presence-resume'").run(JSON.stringify(expected)).changes).toBe(1);
      } finally { db.close(); }
      app = await launch();
      const reopened = await app.firstWindow();
      await reopened.locator('[data-application-module="companions"]').waitFor();
      // Windows may still be displaying the startup splash. The isolated test
      // shares the app window, which must be enumerable before supplying the model.
      const target = await app.browserWindow(reopened);
      const sourceId = await target.evaluate(win => {
        if (win.isMinimized()) win.restore();
        win.show();
        return win.getMediaSourceId();
      });
      await target.dispose();
      await expect.poll(() => app.evaluate(async ({ desktopCapturer }, id) => {
        const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
        return windows.some(source => source.id === id);
      }, sourceId), { timeout: 25_000 }).toBe(true);
      await isolatePresenceDesktop(app, reopened);
      await installPresenceAudio(reopened, 'on-demand', true);
      expect(await saved(reopened)).toEqual(expected);
      await expect(reopened.locator('[data-application-module="dsh"]')).toHaveAttribute('aria-current', 'page');
      const restored = () => app.windows().find(w => w !== reopened && w.url() === 'about:blank');
      await expect(async () => {
        await enableCallVisualFixture(app, reopened);
        const surface = restored();
        expect(surface).toBeDefined();
        const figure = petMode === 'character' ? '.bot-call-live2d' : '.bot-call-compact-anchor';
        await expect(surface!.locator(figure)).toBeVisible({ timeout: 1500 });
        await expect(surface!.locator('.bot-presence-status')).toHaveAttribute('data-mode', 'active', { timeout: 1500 });
      }).toPass({ timeout: 30_000 });
      await expect(reopened.locator('.bot-call-window')).toHaveCount(0);
      expect(await saved(reopened)).toEqual({ ...enabled, petMode: petMode ?? 'compact' });
      if (petMode) return;
      const resumed = restored()!;
      if (energy === 'live') {
        await resumed.locator('.bot-presence-badge').click();
        await resumed.getByRole('button', { name: '暂停陪伴', exact: true }).click();
        await expect.poll(() => saved(reopened)).toEqual({ conversationId: enabled!.conversationId, companionId: enabled!.companionId, petMode: 'compact' });
      }
      await expandDesktopInput(resumed);
      await resumed.getByRole('button', { name: '关闭桌面伙伴', exact: true }).click().catch(error => { if (!resumed.isClosed()) throw error; });
      await expect.poll(() => saved(reopened)).toBeUndefined();
      await app.close();

      app = await launch();
      const paused = await app.firstWindow();
      await paused.locator('[data-application-module="companions"]').waitFor();
      expect(await saved(paused)).toBeUndefined();
      await expect(paused.locator('.bot-call-window')).toHaveCount(0);
      await expect(paused.locator('[data-application-module="dsh"]')).toHaveAttribute('aria-current', 'page');
    } finally {
      await app.close();
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
}

test('keeps a partial daily observation across a restart and shows it in the private notebook', async () => {
  test.skip(process.platform !== 'win32');
  test.setTimeout(150_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-daily-notebook-'));
  const launch = () => electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
  }) });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    const call = page.getByRole('button', { name: '打开悬浮球', exact: true });
    await expect(async () => {
      await enableCallVisualFixture(app, page);
      await expect(call).toBeEnabled({ timeout: 1200 });
    }).toPass({ timeout: 20_000 });
    // Grant the test app's own window as the video source. Screenshots are a
    // synthetic bitmap, independent of other applications on the desktop.
    await isolatePresenceDesktop(app, page);
    const opening = app.waitForEvent('window');
    await call.click();
    const meeting = await opening;
    await openAvatarPresenceSettings(meeting);
    const modes = meeting.getByRole('combobox', { name: '陪伴方式' });
    await expect(modes).toHaveText('朝夕相伴');
    await modes.click();
    await expect(meeting.getByRole('option')).toHaveText(['朝夕相伴', '此刻同频']);
    await modes.press('Escape');
    // Keep the application's normal display grant and replace only the audio
    // source with a private fixture. No sound from other apps enters this test.
    await installPresenceAudio(meeting, 'on-demand');
    await meeting.getByRole('button', { name: '开始陪伴', exact: true }).click();
    const summary = meeting.locator('.bot-presence-status');
    await expect(summary).toHaveAttribute('data-mode', 'active');
    await expect(summary).not.toContainText(/出稿|观察记录/u);
    await expect(summary.getByRole('status').locator('svg')).toHaveCount(1);
    await meeting.getByRole('button', { name: '陪伴设置', exact: true }).click();
    const presenceSettings = meeting.getByRole('region', { name: '陪伴设置' });
    await expect(presenceSettings).toContainText(/未出稿\s*1/u, { timeout: 45_000 });
    await expect(meeting.getByLabel('下次心跳')).toHaveCount(0);
    await meeting.evaluate(() => window.dispatchEvent(new Event('test-play-system-speech')));
    await expect(meeting.locator('[data-capture="recording"]')).toBeVisible({ timeout: 12_000 });
    await expect.poll(() => page.evaluate(async () => {
      const api = (Reflect.get(window, 'worldlinebox') as Api).companionBot;
      const snapshot = (await api.request({ type: 'state' })).snapshot!;
      const room = snapshot.conversations.find(room => room.kind === 'direct' && room.memberIds.includes('user'))!;
      const scope = { conversationId: room.id, companionId: room.memberIds.find(id => id !== 'user')! };
      const [day] = (await api.request({ type: 'presence.learning.days', ...scope, experiences: true })).presenceDays ?? [];
      if (!day || day.pending !== 1 || day.organized !== 0) return '';
      const result = await api.request({ type: 'presence.learning.transcripts', ...scope, day: day.day, offset: 0, limit: 24 });
      return result.presenceTranscripts?.items.map(item => item.text).join('') ?? '';
    }), { timeout: 45_000 }).toMatch(/[九9]点/u);
    await presenceSettings.getByRole('button', { name: '观察记录', exact: true }).click();
    const observations = page.getByRole('dialog', { name: '观察记录', exact: true });
    await expect(observations).toContainText(/[九9]点/u);
    await expect(observations).toContainText('最早可整理于');
    await observations.getByRole('button', { name: '查看屏幕截图', exact: true }).first().click();
    const preview = page.getByRole('dialog', { name: '屏幕截图', exact: true });
    await expect(preview.getByRole('img')).toBeVisible();
    await preview.getByRole('button', { name: '关闭素材预览' }).click();
    const utterance = observations.locator('.bot-observation-item').filter({ has: page.locator('.bot-transcript-time') }).first();
    await utterance.getByText('管理这条资料', { exact: true }).click();
    await utterance.getByRole('button', { name: '校正转写', exact: true }).click();
    await utterance.getByRole('textbox', { name: '校正后的文字' }).fill('本地校正：上午九点开门。');
    await utterance.getByRole('button', { name: '保存修改', exact: true }).click();
    await expect(utterance).toContainText('本地校正：上午九点开门。');
    await utterance.getByRole('button', { name: '排除学习', exact: true }).click();
    await expect(utterance).toContainText('已排除学习');
    await utterance.getByRole('button', { name: '恢复纳入学习', exact: true }).click();
    await expect(utterance).not.toContainText('已排除学习');
    await page.screenshot({ path: test.info().outputPath('companion-observation-workspace.png') });
    await observations.getByRole('button', { name: '关闭观察记录' }).click();
    await meeting.getByRole('button', { name: '结束陪伴', exact: true }).click();
    await meeting.getByRole('button', { name: '关闭桌面伙伴', exact: true }).click().catch(error => { if (!meeting.isClosed()) throw error; });
    const petOpened = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const pet = await petOpened;
    await showDesktopCharacter(pet);
    await expandDesktopInput(pet);
    await pet.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await pet.getByRole('region', { name: '陪伴设置', exact: true })
      .getByRole('button', { name: '观察记录', exact: true }).click();
    await expect(observations).toContainText(/[九9]点/u);
    await expect(pet.getByRole('dialog', { name: '观察记录', exact: true })).toHaveCount(0);
    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await reopened.locator('[data-application-module="companions"]').click();
    const binding = reopened.getByRole('dialog', { name: '连接共享 DSH' });
    await reopened.addLocatorHandler(binding, async () => { await binding.getByRole('button', { name: '稍后设置' }).click(); });
    await app.evaluate(({ desktopCapturer }) => {
      Reflect.set(globalThis, '__notebookCaptures', 0);
      const sources = desktopCapturer.getSources.bind(desktopCapturer);
      desktopCapturer.getSources = options => {
        Reflect.set(globalThis, '__notebookCaptures', Number(Reflect.get(globalThis, '__notebookCaptures')) + 1);
        return sources(options);
      };
    });
    await reopened.evaluate(() => {
      Reflect.set(window, '__notebookShares', 0);
      navigator.mediaDevices.getDisplayMedia = navigator.mediaDevices.getUserMedia = async () => {
        Reflect.set(window, '__notebookShares', Number(Reflect.get(window, '__notebookShares')) + 1);
        throw Error('Reviewing saved observations must not request a media stream');
      };
    });
    await reopened.getByRole('button', { name: '记忆', exact: true }).click();
    const notebook = reopened.getByRole('dialog', { name: '记忆工作台' });
    await notebook.getByRole('button', { name: '日常经历', exact: true }).click();
    const reader = notebook.locator('.bot-observations');
    const corrected = '本地校正：上午九点开门。';
    const entry = reader.locator('.bot-observation-item[data-kind="audio"]').filter({ hasText: corrected }).first();
    await expect(entry).toBeVisible();
    await expect(reader.getByRole('button', { name: '观察明细', exact: true })).toHaveCount(0);
    await reader.getByRole('button', { name: '更多', exact: true }).click();
    await reader.locator('.obs-heading').getByRole('button', { name: '录像音轨转写', exact: true }).click();
    const transcript = reader.locator('.obs-transcript-line').filter({ hasText: corrected }).first();
    await expect(transcript).toContainText(/00:\d{2}\.\d{3} – 00:\d{2}\.\d{3}/u);
    await reader.getByRole('button', { name: '返回时间线', exact: true }).click();
    await expect(entry).toBeVisible();
    await reader.getByRole('button', { name: '查看原始录像', exact: true }).last().click();
    const original = reopened.getByRole('dialog', { name: '原始录像', exact: true });
    const replay = original.locator('video');
    await expect.poll(() => replay.evaluate((video: HTMLVideoElement) => video.videoWidth)).toBeGreaterThan(0);
    await replay.evaluate(async (video: HTMLVideoElement) => { video.muted = true; await video.play(); });
    await expect.poll(() => replay.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0.2);
    await replay.evaluate((video: HTMLVideoElement) => { video.pause(); video.currentTime = 0.1; });
    await expect.poll(() => replay.evaluate((video: HTMLVideoElement) => !video.seeking && Math.abs(video.currentTime - 0.1) < 0.05)).toBe(true);
    await original.getByRole('button', { name: '关闭素材预览' }).click();
    const queue = reader.getByRole('button', { name: '整理这个时段', exact: true });
    await queue.click();
    await expect(queue).toHaveCount(0);
    await expect(reader.getByRole('alert')).toHaveCount(0);
    expect(await reopened.evaluate(() => Reflect.get(window, '__notebookShares'))).toBe(0);
    expect(await app.evaluate(() => Reflect.get(globalThis, '__notebookCaptures'))).toBe(0);
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

async function playLoopbackFixture(app: Awaited<ReturnType<typeof electron.launch>>, input: string) {
  const source = await readFile(input);
  return app.evaluate(async ({ BrowserWindow }, base64) => {
    const sound = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
    await sound.loadURL('about:blank');
    await sound.webContents.executeJavaScript(`(async()=>{const context=new AudioContext();const player=context.createBufferSource();
      player.buffer=await context.decodeAudioData(Uint8Array.from(atob(${JSON.stringify(base64)}),x=>x.charCodeAt(0)).buffer);
      player.loop=true;player.connect(context.destination);await context.resume();player.start();})()`, true);
    return sound.id;
  }, source.toString('base64'));
}

test('transcribes a two-hour movie from the attachment button without sending it', async () => {
  const ffmpeg = path.resolve('resources/ffmpeg/win32-x64/ffmpeg.exe');
  const input = path.resolve('tests/fixtures/media/sensevoice-zh.wav');
  test.skip(process.platform !== 'win32' || !existsSync(ffmpeg) || !existsSync(input) || !existsSync('resources/speech-models/model.int8.onnx'));
  test.setTimeout(420_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-desktop-companion-capture-'));
  if (path.dirname(profile) !== path.resolve(tmpdir()) || !path.basename(profile).startsWith('wlb-desktop-companion-capture-')) throw Error('Unexpected test profile');
  const movie = path.join(profile, 'long-movie.mkv');
  const prepared = spawnSync(ffmpeg, ['-nostdin', '-loglevel', 'error', '-i', input, '-f', 'lavfi', '-i', 'color=s=16x16:r=1/120',
    '-filter_complex', '[0:a]asplit[a][b];[a]apad=whole_dur=7205[a1];[a1][b]concat=n=2:v=0:a=1[audio]',
    '-map', '1:v:0', '-map', '[audio]', '-c:v', 'ffv1', '-c:a', 'flac', '-t', '7211', movie],
  { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  expect(prepared.status, prepared.stderr).toBe(0);
  const launch = resolveElectronLaunchOptions();
  const app = await electron.launch({ ...launch, env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
  }) });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    const call = page.getByRole('button', { name: '拨打伙伴电话', exact: true });
    await expect(async () => {
      await enableCallVisualFixture(app, page);
      await expect(call).toBeEnabled({ timeout: 1_200 });
    }).toPass({ timeout: 20_000 });
    const room = await page.evaluate(async () => (await (Reflect.get(window, 'worldlinebox') as Api).companionBot.request({ type: 'state' })).snapshot!.conversations[0]!.id);
    await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] }); }, movie);
    await page.getByRole('button', { name: '添加文件', exact: true }).click({ button: 'right' });
    await expect(page.locator('.bot-capture-status-row .bot-desktop-capture-status')).toHaveText('正在分段转写音轨');
    await expect(page.getByRole('button', { name: '预览 音频转写.txt' })).toBeVisible({ timeout: 240_000 });
    const result = await page.evaluate(async conversationId => {
      const api = Reflect.get(window, 'worldlinebox') as Api;
      const files = await api.companionBotMedia.request({ type: 'media.list', conversationId });
      const id = files.media!.find(item => item.name === '音频转写.txt')!.id;
      const transcript = await api.companionBotMedia.request({ type: 'media.text.read', conversationId, id });
      const state = await api.companionBot.request({ type: 'state', conversationId });
      return { text: transcript.textPage?.content, sentCount: state.snapshot!.messages.length };
    }, room);
    expect(result.text).toMatch(/音轨总时长 02:00:1[01]/u);
    expect(result.text?.match(/[九9]点/gu)?.length).toBeGreaterThanOrEqual(2);
    expect(result.sentCount).toBe(0);
  } finally {
    await app.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('routes a real DSH watch tool call with default access and returns aligned evidence', async () => {
  const manager = path.join(process.env.APPDATA ?? '.', 'WorldlineBox', 'dsh');
  const runtimes = JSON.parse(await readFile(path.join(manager, 'runtimes.json'), 'utf8').catch(() => '[]')) as DshRuntime[];
  const runtime = selectNativeRuntime(runtimes, ['0.2.2-rc.3', '0.2.2-rc.2']);
  test.skip(!runtime || process.platform !== 'win32' || !existsSync('resources/speech-models/model.int8.onnx'));
  test.setTimeout(240_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-desktop-companion-capture-'));
  if (path.dirname(profile) !== path.resolve(tmpdir()) || !path.basename(profile).startsWith('wlb-desktop-companion-capture-')) throw Error('Unexpected test profile');
  const prompt = '陪我看看屏幕上刚播了什么，也听一下声音。';
  let evidence: { durationSeconds?: number; imagePath?: string; transcript?: string } | undefined;
  let observedImage = false;
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') { response.end('{"object":"list","data":[{"id":"desktop-watch-fixture","object":"model"}]}'); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
    const source = data.messages.findLastIndex(message => {
      const content = JSON.stringify(message.content ?? '');
      return content.includes(prompt) && content.includes('identity');
    });
    const results = source < 0 ? [] : data.messages.slice(source + 1).filter(message => message.role === 'tool');
    let tool: { name: string; arguments: string } | undefined;
    let content = '{"notes":[]}';
    if (source >= 0 && data.tools?.some(entry => entry.function.name === 'companion_desktop_capture')) {
      if (results.length === 0) tool = { name: 'companion_desktop_capture', arguments: '{"operation":"watch","seconds":5}' };
      else if (results.length === 1) {
        const payload = results[0]!.content;
        const serialized = typeof payload === 'string' ? payload : typeof (payload as Array<{ text?: string }>)[0]?.text === 'string' ? (payload as Array<{ text: string }>)[0]!.text : '';
        try { evidence = JSON.parse(serialized) as typeof evidence; } catch { content = serialized.slice(0, 600); }
        if (evidence?.imagePath) tool = { name: 'read_image', arguments: JSON.stringify({ file_path: evidence.imagePath }) };
        else content = '未获采集授权。';
      } else {
        observedImage = JSON.stringify(data.messages.slice(source + 1)).includes('image_url');
        content = '已观看并收到画面与声音。';
      }
    }
    const delta = tool ? { tool_calls: [{ index: 0, id: 'watch-' + crypto.randomUUID(), type: 'function', function: tool }] } : { content };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 2000, completion_tokens: 20 } }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const launch = resolveElectronLaunchOptions();
  try {
    await seedNativeRuntime(manager, runtime!, profile);
    app = await electron.launch({ ...launch, env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_DSH_SILENT: '1',
      WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN' }) });
    const page = await app.firstWindow();
    expect((await page.evaluate(baseUrl => (Reflect.get(window, 'worldlinebox') as { llm: WorldlineBoxLlmApi }).llm.setConfig({
      apiFormat: 'openai_chat', model: 'desktop-watch-fixture', baseUrl, apiKey: 'localhost-only-fixture',
    }), 'http://127.0.0.1:' + (server.address() as { port: number }).port)).ok).toBe(true);
    await page.locator('[data-application-module="companions"]').click();
    const setup = page.locator('[data-shared-dsh-setup]');
    await setup.getByRole('combobox', { name: '选择 DSH 版本' }).selectOption(runtime!.id);
    await setup.getByRole('button', { name: '创建并共享', exact: true }).click();
    await expect(page.getByRole('button', { name: '拨打伙伴电话', exact: true })).toBeEnabled({ timeout: 90_000 });
    await playLoopbackFixture(app, 'tests/fixtures/media/sensevoice-zh.wav');
    const box = page.getByRole('textbox', { name: '发送消息…', exact: true });
    await box.fill(prompt);
    await box.press('Enter');
    await expect(page.locator('.bot-desktop-capture-status').getByRole('status')).toHaveText('伙伴正在录屏', { timeout: 60_000 });
    await expect(page.getByText('已观看并收到画面与声音。', { exact: true })).toBeVisible({ timeout: 90_000 });
    expect(evidence?.durationSeconds).toBeGreaterThan(4);
    expect(evidence?.transcript).toMatch(/\[00:\d\d\.\d{3} – 00:\d\d\.\d{3}\] \S/u);
    expect(observedImage).toBe(true);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('uses native DSH for companion recordings and ordinary audio attachments', async () => {
  const manager = path.join(process.env.APPDATA ?? '.', 'WorldlineBox', 'dsh');
  const runtimes = JSON.parse(await readFile(path.join(manager, 'runtimes.json'), 'utf8').catch(() => '[]')) as DshRuntime[];
  const runtime = selectNativeRuntime(runtimes, ['0.2.2-rc.3', '0.2.2-rc.2']);
  test.skip(!runtime || process.platform !== 'win32' || !existsSync('resources/speech-models/model.int8.onnx'));
  test.setTimeout(480_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-desktop-companion-capture-'));
  if (path.dirname(profile) !== path.resolve(tmpdir()) || !path.basename(profile).startsWith('wlb-desktop-companion-capture-')) throw Error('Unexpected test profile');
  const prompt = '请转写这条音频。我们接着看。';
  const fixture = path.resolve('tests/fixtures/media/sensevoice-zh.wav');
  type Observation = { name: string; kind: 'screen' | 'video'; surface: 'call' | 'pet'; audio?: { subtitles?: string[] }; frameSheets?: string[][];
    keyframes: { name: string; timestamp: string }[]; durationSeconds: number; sources: { kind: 'video' | 'screen'; from: number; to: number; originalPath: string }[] };
  const requested = new Map<string, { image: boolean; evidence: Observation; prior: boolean; imageWidths: number[]; presentation?: string }>();
  let ordinaryTranscript = '', ordinaryFile: Record<string, unknown> | undefined, rawAudioInRequest = false;
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST') { response.end('{"object":"list","data":[{"id":"presence-fixture","object":"model"}]}'); return; }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    rawAudioInRequest ||= /data:audio\/|input_audio/u.test(body);
    type Tool = { function: { name: string } };
    const data = JSON.parse(body) as { tools?: Tool[]; messages: Array<{ role: string; tool_calls?: Tool[];
      content: string | Array<{ type: string; text?: string; image_url?: { url: string } }> }> };
    const source = data.messages.findLastIndex(message => message.role === 'user' && JSON.stringify(message.content).includes('identity'));
    const user = data.messages[source]?.content;
    let envelope: { observation?: Observation; stage?: { desktopMode?: string }; message?: { content: string }; files?: Array<{ id: string }> } | undefined;
    try { envelope = JSON.parse(typeof user === 'string' ? user : user?.find(part => part.type === 'text')?.text ?? ''); } catch { /* auxiliary turns */ }
    if (envelope?.message?.content.startsWith('检查密钥报错入口')) {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { code: 'invalid_api_key', message: 'Invalid API key provided.' } }));
      return;
    }
    const results = data.messages.slice(source + 1).filter(message => message.role === 'tool');
    // The native bridge exposes guided tools on the following step. A guide
    // response is not an audio transcript or a stage description.
    const offered = (name: string) => data.tools?.some(tool => tool.function?.name === name);
    const called = (name: string) => data.messages.slice(source + 1).some(message => message.tool_calls?.some(call => call.function?.name === name));
    let tool: { name: string; arguments: string } | undefined;
    let content = '{"notes":[]}';
    if (envelope?.observation) {
      const { name } = envelope.observation;
      if (!requested.has(name)) {
        const urls = Array.isArray(user) ? user.flatMap(part => part.image_url?.url ? [part.image_url.url] : []) : [];
        const imageWidths = await Promise.all(urls.map(async url => (await sharp(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')).metadata()).width));
        requested.set(name, { image: !!urls.length, imageWidths, evidence: envelope.observation, prior: JSON.stringify(data.messages.slice(0, source)).includes(prompt) });
      }
      if (envelope.stage) {
        const text = envelope.observation.kind === 'screen' ? '看到桌面的截图了。' : envelope.stage?.desktopMode === 'character' ? '桌宠也在看这段录像。' : '悬浮球已经接收到字幕。';
        if (!results.length && !offered('call_stage')) tool = { name: 'companion_guide', arguments: '{"topic":"stage"}' };
        else if (!called('call_stage')) tool = { name: 'call_stage', arguments: '{}' };
        else if (!called('call_present')) tool = { name: 'call_present', arguments: JSON.stringify({ segments: [envelope.stage.desktopMode === 'compact' ? { text } : { text, gesture: 'nod' }] }) };
        else { requested.get(name)!.presentation = JSON.stringify(results.at(-1)!.content); content = ''; }
      } else content = '这一幕很有意思。';
    } else if (envelope?.message?.content.startsWith(prompt) && envelope.files?.length) {
      ordinaryFile = envelope.files[0];
      if (!results.length && !offered('companion_recognize_audio')) tool = { name: 'companion_guide', arguments: '{"topic":"files"}' };
      else if (!called('companion_recognize_audio')) tool = { name: 'companion_recognize_audio', arguments: JSON.stringify({ attachmentId: envelope.files[0]!.id }) };
      else { ordinaryTranscript = JSON.stringify(results.at(-1)!.content); content = '已转写音频。'; }
    } else if (envelope?.message?.content.startsWith('看看这张图。')) content = '图片收到了。';
    const delta = tool ? { tool_calls: [{ index: 0, id: 'listen-' + crypto.randomUUID(), type: 'function', function: tool }] } : { content };
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n');
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 2000, completion_tokens: 20 } }) + '\n\ndata: [DONE]\n\n');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await seedNativeRuntime(manager, runtime!, profile);
    app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_DSH_SILENT: '1', WORLDLINEBOX_E2E_LOCALE: 'zh-CN', WORLDLINEBOX_E2E_USER_DATA_PATH: profile }) });
    const page = await app.firstWindow();
    expect((await page.evaluate(baseUrl => (Reflect.get(window, 'worldlinebox') as { llm: WorldlineBoxLlmApi }).llm.setConfig({
      apiFormat: 'openai_chat', model: 'presence-fixture', baseUrl, apiKey: 'localhost-only-fixture',
    }), `http://127.0.0.1:${(server.address() as { port: number }).port}`)).ok).toBe(true);
    await page.locator('[data-application-module="companions"]').click();
    const setup = page.locator('[data-shared-dsh-setup]');
    await setup.getByRole('combobox', { name: '选择 DSH 版本' }).selectOption(runtime!.id);
    await setup.getByRole('button', { name: '创建并共享', exact: true }).click();
    await expect(page.getByRole('button', { name: '拨打伙伴电话', exact: true })).toBeEnabled({ timeout: 90_000 });
    await app.evaluate(({ dialog }, selected) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] }); }, fixture);
    const instanceId = await page.evaluate(async () => {
      const launcher = (Reflect.get(window, 'worldlinebox') as { dshLauncher: WorldlineBoxDshLauncherApi }).dshLauncher;
      const reply = await launcher.request({ type: 'state' });
      if (!reply.ok) throw Error(reply.error);
      const instance = reply.state?.instances.find(item => item.isDefault);
      if (!instance) throw Error('Missing shared DSH instance');
      if (instance.status !== 'running') {
        const result = await launcher.request({ type: 'instance.start', instanceId: instance.id });
        if (!result.ok) throw Error(result.error);
      }
      return instance.id;
    });
    await expect.poll(() => page.evaluate(async id => {
      const launcher = (Reflect.get(window, 'worldlinebox') as { dshLauncher: WorldlineBoxDshLauncherApi }).dshLauncher;
      const reply = await launcher.request({ type: 'state' });
      if (!reply.ok) throw Error(reply.error);
      return reply.state?.instances.find(item => item.id === id)?.status;
    }, instanceId), { timeout: 150_000 }).toBe('running');
    await page.getByRole('button', { name: '添加文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '预览 sensevoice-zh.wav' })).toBeVisible({ timeout: 30_000 });
    expect((await page.locator('.bot-draft-file').boundingBox())!.width).toBeLessThanOrEqual(193);
    const box = page.getByRole('textbox', { name: '发送消息…', exact: true });
    await box.fill(prompt);
    await page.getByRole('button', { name: '发送 ↑', exact: true }).click();
    // A fresh instance prepares its native profile and starts the host before the first model turn.
    const transcribed = page.locator('.bot-transcript').getByText('已转写音频。', { exact: true });
    const failure = page.locator('.bot-message .bot-error-notice').first();
    await expect(transcribed.or(failure)).toBeVisible({ timeout: 210_000 });
    if (await failure.isVisible()) {
      await failure.getByRole('button', { name: /实例日志/ }).click();
      const log = page.getByRole('dialog', { name: '实例日志', exact: true });
      await expect(log.locator('pre')).not.toHaveText('正在读取…');
      await test.info().attach('instance-startup.log', { body: await log.locator('pre').innerText(), contentType: 'text/plain' });
      throw Error(await failure.locator('p').first().innerText());
    }
    expect(ordinaryFile).toMatchObject({ audioRecognition: true });
    expect(ordinaryFile).not.toHaveProperty('path');
    expect(ordinaryTranscript).toContain('startSeconds');
    expect(ordinaryTranscript).toMatch(/[九9]点/u);
    const audioCard = page.locator('.bot-attachment').filter({ has: page.getByRole('button', { name: '打开预览 sensevoice-zh.wav', exact: true }) });
    await expect(audioCard.locator('.bot-voice-actions')).toContainText('大窗查看');
    await audioCard.getByRole('button', { name: '转文字', exact: true }).click();
    await expect(audioCard.getByRole('region', { name: '语音转写' })).toContainText(/[九9]点/u, { timeout: 30_000 });
    await audioCard.getByRole('button', { name: '收起文字' }).click();
    await expect(audioCard.getByRole('region', { name: '语音转写' })).toBeHidden();
    await page.screenshot({ path: test.info().outputPath('conversation.png') });
    const photo = path.resolve('public/companion-call/scenes/evening.png');
    const originalWidth = (await sharp(photo).metadata()).width;
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); }, photo);
    await page.getByRole('button', { name: '添加文件', exact: true }).click();
    await expect(page.getByRole('button', { name: '预览 evening.png', exact: true })).toBeVisible();
    await box.fill('看看这张图。');
    await page.getByRole('button', { name: '发送 ↑', exact: true }).click();
    const inline = page.locator('.bot-attachment-inline-picture img[alt="evening.png"]');
    await expect(inline).toBeVisible();
    await expect.poll(() => inline.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(originalWidth);
    const panel = page.locator('.bot-attachment-picture-scroll').filter({ has: inline });
    const actual = page.getByRole('button', { name: '原始大小', exact: true });
    await actual.click();
    expect(await panel.evaluate(el => el.scrollWidth > el.clientWidth && el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '适应宽度', exact: true }).click();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('chat-original-image.png') });
    await expect(page.locator('.bot-chat-header .bot-presence-text')).toHaveText('待命', { timeout: 30_000 });
    await expect(page.getByRole('button', { name: '陪伴设置', exact: true })).toHaveCount(0);
    await isolatePresenceDesktop(app, page);
    const initialOpening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const meeting = await initialOpening;
    await installPresenceAudio(meeting, 'loop');
    await expandDesktopInput(meeting);
    const mute = meeting.getByRole('button', { name: '伙伴语音静音', exact: true });
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await mute.click();
    await meeting.getByRole('button', { name: '陪伴设置', exact: true }).click();
    const settings = meeting.getByRole('region', { name: '陪伴设置', exact: true });
    await expect(settings.getByRole('button', { name: '看屏幕', exact: true })).toHaveCount(0);
    await expect(settings.getByRole('checkbox')).toHaveCount(0);
    expect((await settings.boundingBox())!.width).toBeLessThan(245);
    const selector = meeting.getByRole('combobox', { name: '陪伴方式', exact: true });
    await expect(selector).toHaveText('朝夕相伴');
    await choosePresenceMode(meeting, 'live');
    await meeting.getByRole('button', { name: '开始陪伴', exact: true }).click();
    const status = meeting.locator('.bot-presence-status');
    await expect(status).toHaveAttribute('data-mode','active');
    await meeting.getByRole('button', { name: '陪伴设置', exact: true }).click();
    const countdown = settings.getByLabel('下次心跳');
    await expect(countdown).toHaveText(/00:[23][0-9]/u);
    await settings.getByRole('button', { name: '收起陪伴设置' }).click();
    const recording = status.getByText('大肥鱼正在录下这段画面', { exact: true });
    await expect(recording).toBeVisible();
    await meeting.screenshot({ path: test.info().outputPath('floating-companion.png') });
    await meeting.getByRole('button', { name: '收起输入框', exact: true }).click();
    await expect(status.locator('.bot-presence-badge [data-activity=recording]')).toBeVisible();
    await expandDesktopInput(meeting);
    const input = meeting.getByRole('textbox', { name: '发送消息…' });
    await input.fill('正在打字');
    await expect(countdown).toHaveCount(0);
    await expect(status).toContainText('大肥鱼正专心和你聊天');
    await expect(recording).toHaveCount(0);
    await input.fill('');
    await meeting.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await expect(countdown).toHaveText(/00:[23][0-9]/u);
    const initial = await countdown.textContent();
    await expect(countdown).not.toHaveText(initial!);
    await expect(status.getByRole('button', { name: '聊聊此刻' })).toHaveCount(0);
    expect(requested.size).toBe(0);
    await expect(meeting.locator('.bot-call-compact-anchor')).toHaveAttribute('data-new-message', 'true', { timeout: 75_000 });
    await expect(meeting.locator('.bot-call-visual-novel')).toHaveCount(0);
    await settings.getByRole('button', { name: '收起陪伴设置' }).click();
    await openDesktopShortcuts(meeting);
    await meeting.getByRole('button', { name: '查看消息', exact: true }).click();
    await expect(meeting.locator('.bot-call-bubble-text')).toHaveText('悬浮球已经接收到字幕。');
    const firstSegmentId = await meeting.getByRole('region', { name: '伙伴当前回应' }).getAttribute('data-call-segment');
    await expandDesktopInput(meeting);
    await meeting.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await expect.poll(() => [...requested.values()].filter(item => item.presentation).length, { timeout: 85_000 }).toBe(2);
    await expect(countdown).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.bot-transcript').getByText('悬浮球已经接收到字幕。', { exact: true })).toHaveCount(1);
    for (const [name, request] of requested) {
      expect(name).toMatch(request.evidence.kind === 'video' ? /\.\d{3}Z_.*\.webm$/u : /\.\d{3}Z_.*\.jpg$/u);
      expect(request).toMatchObject({ prior: true, image: true });
      expect(request.presentation).toContain('accepted');
      if (request.evidence.kind === 'video') {
        expect(request.evidence.audio?.subtitles?.join('\n')).toMatch(/\[00:00:\d\d\.\d{3} – 00:00:\d\d\.\d{3}\] \S/u);
        expect(request.evidence.frameSheets?.flat().length).toBeGreaterThanOrEqual(3);
      }
      expect(request.evidence.frameSheets?.every(sheet => sheet.length <= 6)).toBe(true);
      expect(request.evidence.keyframes.length).toBeGreaterThan(0);
      expect(request.imageWidths.length).toBe(request.evidence.frameSheets!.length + request.evidence.keyframes.length);
      expect(request.imageWidths.at(-1)).toBeGreaterThan(480);
      expect(request.evidence.durationSeconds).toBeGreaterThan(20);
      expect(request.evidence.sources.length).toBeGreaterThanOrEqual(2);
      for (const source of request.evidence.sources) {
        expect(path.isAbsolute(source.originalPath)).toBe(true);
        const file = await readFile(source.originalPath);
        if (source.kind === 'video') expect(file.subarray(0, 4)).toEqual(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
        else expect(file.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      }
    }
    expect(rawAudioInRequest).toBe(false);
    await status.getByRole('button', { name: '暂停陪伴' }).click();
    await expect(status.getByRole('status')).toHaveText('陪伴已暂停');
    await expect(countdown).toHaveCount(0);
    await status.getByRole('button', { name: '结束陪伴' }).click();
    await expect(status).toHaveCount(0);
    await meeting.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await settings.getByRole('button', { name: '查看心跳事件线' }).click();
    const archive = page.getByRole('dialog', { name: '心跳事件线', exact: true });
    const entries = archive.getByRole('list', { name: '心跳触发记录' }).getByRole('button').filter({ hasText: '已处理' });
    await expect(entries).toHaveCount(2);
    const expectedRound = [...requested.values()].map(item => item.evidence).findLast(item => item.sources.filter(s => s.kind === 'video').length >= 2)!;
    expect(expectedRound, 'Continuous speech should span multiple video clips').toBeDefined();
    await entries.nth([...requested.values()].reverse().findIndex(item => item.evidence === expectedRound)).click();
    const replay = archive.locator('video');
    await expect(replay).toBeVisible();
    await expect.poll(() => replay.evaluate((video: HTMLVideoElement) => Number.isFinite(video.duration) ? video.duration : 0)).toBeGreaterThan(20);
    const videoSeconds = expectedRound.sources.reduce((total, source) => total + (source.kind === 'video' ? source.to - source.from : 0), 0);
    expect(Math.abs(await replay.evaluate((video: HTMLVideoElement) => video.duration) - videoSeconds)).toBeLessThan(2);
    await expect(archive.locator('.bot-heartbeat-inputs button[title]')).toHaveCount(expectedRound.sources.length);
    await replay.evaluate(async (video: HTMLVideoElement) => { video.currentTime = 15; await video.play(); });
    await expect.poll(() => replay.evaluate((video: HTMLVideoElement) => ({
      beyondJoin: video.currentTime > 17, time: video.currentTime, state: video.readyState,
      ranges: Array.from({ length: video.buffered.length }, (_, i) => [video.buffered.start(i), video.buffered.end(i)]),
    })), { timeout: 8000 }).toMatchObject({ beyondJoin: true });
    await replay.evaluate((video: HTMLVideoElement) => video.pause());
    await archive.screenshot({ path: test.info().outputPath('heartbeat-timeline.png') });
    await archive.getByRole('button', { name: '清空历史' }).click();
    await expect(entries).toHaveCount(0);
    await expect.poll(() => [...requested.values()].every(item => item.evidence.sources.every(source => !existsSync(source.originalPath)))).toBe(true);
    await archive.getByRole('button', { name: '关闭', exact: true }).click();
    await meeting.getByRole('button', { name: '关闭桌面伙伴', exact: true }).click().catch(error => { if (!meeting.isClosed()) throw error; });
    await expect.poll(() => meeting.isClosed()).toBe(true);
    const reopen = page.getByRole('button', { name: '打开悬浮球', exact: true });
    await expect(reopen).toBeEnabled();
    const [pet] = await Promise.all([app.waitForEvent('window'), reopen.click({ timeout: 10000 })]);
    await showDesktopCharacter(pet);
    await expandDesktopInput(pet);
    await installPresenceAudio(pet, 'loop');
    await expect(pet.getByRole('button', { name: '伙伴语音静音', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await pet.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await choosePresenceMode(pet, 'live');
    await pet.getByRole('button', { name: '开始陪伴', exact: true }).click();
    const petStatus = pet.locator('.bot-call-status-row .bot-presence-status');
    await expect(petStatus.getByLabel('下次心跳')).toHaveCount(0);
    await expect(petStatus.getByText('大肥鱼正在录下这段画面', { exact: true })).toBeVisible();
    await pet.screenshot({ path: test.info().outputPath('pet-observing.png'), omitBackground: true });
    await box.fill('从主窗口和你聊聊');
    await expect(petStatus).toContainText('大肥鱼正专心和你聊天');
    await expect(petStatus.getByLabel('下次心跳')).toHaveCount(0);
    await box.fill('');
    await expect(petStatus.getByText('大肥鱼正在录下这段画面', { exact: true })).toBeVisible();
    await expect(pet.locator('.bot-call-bubble-text')).toHaveText('桌宠也在看这段录像。', { timeout: 65_000 });
    expect(await pet.getByRole('region', { name: '伙伴当前回应' }).getAttribute('data-call-segment')).not.toBe(firstSegmentId);
    const petRecording = [...requested.values()].filter(item => item.presentation).at(-1);
    expect(petRecording).toMatchObject({ prior: true, image: true, evidence: { kind: 'video' } });
    expect(petRecording?.evidence.audio?.subtitles?.length).toBeGreaterThan(0);
    await petStatus.getByRole('button', { name: '结束陪伴' }).click();
    // Exercise the quiet branch without letting audio from unrelated desktop
    // applications determine the outcome of this integration test.
    for (const surface of [page, pet]) await installPresenceAudio(surface, 'quiet');
    await pet.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await choosePresenceMode(pet, 'live');
    await pet.getByRole('button', { name: '开始陪伴', exact: true }).click();
    await expect(petStatus.getByText('截好啦，刚才的画面我留住了', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(petStatus.getByText('大肥鱼正在录下这段画面', { exact: true })).toHaveCount(0);
    await expect(pet.locator('.bot-call-bubble-text')).toHaveText('看到桌面的截图了。', { timeout: 75_000 });
    const screen = [...requested.values()].find(item => item.evidence.kind === 'screen');
    expect(screen?.imageWidths.at(-1)).toBeGreaterThan(480);
    await petStatus.getByRole('button', { name: '结束陪伴' }).click();
    await pet.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await pet.getByRole('button', { name: '查看心跳事件线' }).click();
    await archive.getByRole('list', { name: '心跳触发记录' }).getByRole('button').filter({ hasText: /0 段录像 · [1-9]\d* 张截图/ }).first().click();
    await expect(archive.locator('.bot-heartbeat-inputs button[title]')).toHaveCount(screen!.evidence.sources.length);
    await expect(archive.getByRole('img', { name: '本轮截取的画面' })).toBeVisible();
    await archive.getByRole('button', { name: '关闭', exact: true }).click();
    await box.fill('检查密钥报错入口');
    await page.locator('.bot-thread-column').getByRole('button', { name: '发送 ↑', exact: true }).click();
    await expect(failure).toContainText('身份验证', { timeout: 45_000 });
    await failure.getByRole('button', { name: /实例日志/ }).click();
    const diagnostics = page.getByRole('dialog', { name: '实例日志', exact: true });
    await expect(diagnostics.locator('pre')).toContainText('Starting DSH Web Host');
    await diagnostics.screenshot({ path: test.info().outputPath('instance-log.png') });
    await diagnostics.getByRole('button', { name: '关闭' }).click();
    await failure.getByRole('button', { name: '打开模型设置' }).click();
    await expect(page.locator('.global-model-local-section')).toBeVisible();
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
