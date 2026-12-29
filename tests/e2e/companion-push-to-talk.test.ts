import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Locator } from '@playwright/test';
import * as koffi from 'koffi';
import { BOT_CHANNEL, type BotRequest, type BotResponse } from '../../src/shared/companion-bot';
import { BOT_MEDIA_CHANNEL } from '../../src/shared/companion-bot-media';
import { BOT_PUSH_TO_TALK_CHANNEL } from '../../src/shared/companion-push-to-talk';
import { LOCAL_SPEECH_CHANNEL, type LocalSpeechRequest } from '../../src/shared/local-speech';
import { removeOwnedDirectorySync } from '../helpers/remove-owned-test-directory';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';
import { expandDesktopInput, openAvatarPresenceSettings } from './fixtures/desktop-companion';

// eslint-disable-next-line no-empty-pattern -- Exercises Win32 keyboard input and an isolated microphone.
test('enables global Alt voice input in independent desktop and video sessions and discards audio on close', async ({}) => {
  test.skip(process.platform !== 'win32', 'Win32 global shortcut');
  test.setTimeout(120_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-global-speech-'));
  const user32 = koffi.load('user32.dll');
  const key = user32.func('void __stdcall keybd_event(uint8_t key, uint8_t scan, uint32_t flags, uintptr_t extra)');
  const getForegroundWindow = user32.func('uintptr_t __stdcall GetForegroundWindow()');
  const keyState = user32.func('int16_t __stdcall GetAsyncKeyState(int key)');
  const alt = (released = false, right = false) => {
    key(0x12, 0x38, Number(right) | (released ? 2 : 0), 0);
  };
  const release = () => { alt(true); alt(true, true); };
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const launch = resolveElectronLaunchOptions();
    app = await electron.launch({ ...launch, args: [...launch.args, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
      env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_DSH_SILENT: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN' }) });
    const page = await app.firstWindow(), owner = await app.browserWindow(page);
    await page.locator('[data-application-module="companions"]').click();
    await expect(page.locator('.bot-binding-backdrop')).toBeVisible();
    await enableCallVisualFixture(app, page);
    await expect(page.locator('.bot-binding-backdrop')).toBeHidden();
    await page.getByRole('tab', { name: /通讯录/u }).click();
    await page.locator('.bot-contact').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    const dial = page.getByRole('button', { name: '拨打伙伴电话', exact: true });
    await expect(dial).toBeEnabled();
    await page.evaluate(() => {
      const start = MediaRecorder.prototype.start;
      const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      let recordings = 0, microphones = 0;
      Reflect.set(window, 'hotkeyTestCapture', () => ({ recordings, microphones }));
      MediaRecorder.prototype.start = function (timeslice) { start.call(this, timeslice); recordings++; };
      navigator.mediaDevices.getUserMedia = constraints => {
        if (constraints?.audio) microphones++;
        return getUserMedia(constraints);
      };
    });
    const capture = () => page.evaluate(() => (Reflect.get(window, 'hotkeyTestCapture') as () => { recordings: number; microphones: number })());

    // Isolate model and ASR results while keeping the real renderer, IPC, and WAV capture.
    const ownerId = await owner.evaluate(window => window.id);
    const foreground = await app.evaluate(async ({ BrowserWindow, ipcMain }, { botChannel, speechChannel, hotkeyChannel, ownerId }) => {
      type Handler = (event: Electron.IpcMainInvokeEvent, input: BotRequest) => Promise<BotResponse>;
      const original = (Reflect.get(ipcMain, '_invokeHandlers') as Map<string, Handler>).get(botChannel)!;
      const background = BrowserWindow.fromId(ownerId)!;
      const observed = { sends: [] as BotRequest[], waves: [] as number[], shortcuts: [] as string[], actions: [] as string[],
        meetings: [] as { room: string; sessionId?: string }[], delayed: '', returned: '' };
      Reflect.set(background, 'hotkeyTest', observed);
      const send = background.webContents.send.bind(background.webContents);
      background.webContents.send = (channel, ...args) => {
        if (channel === hotkeyChannel) observed.actions.push(String(args[0]));
        send(channel, ...args);
      };
      ipcMain.removeHandler(botChannel);
      ipcMain.handle(botChannel, async (event, input: BotRequest) => {
        if (input.type === 'call.open' || input.type === 'desktop.open') {
          const reply = await original(event, input);
          if (reply.ok && reply.conversationId) observed.meetings.push({ room: reply.conversationId, sessionId: input.sessionId });
          return reply;
        }
        if (input.type !== 'message.send') return original(event, input);
        observed.sends.push(input);
        return { ok: true, replyMessageIds: ['fixture-reply'] };
      });
      ipcMain.removeHandler(speechChannel);
      ipcMain.handle(speechChannel, async (_event, input: LocalSpeechRequest) => {
        if (input.type === 'speech.status' || input.type === 'speech.prepare') return { ok: true, status: { phase: 'ready' } };
        if (input.type !== 'speech.transcribe') return { ok: true };
        const wav = Buffer.from(input.audio, 'base64');
        observed.waves.push(wav.toString('ascii', 0, 4) === 'RIFF' ? wav.readUInt32LE(40) : 0);
        const number = observed.waves.length;
        if (Reflect.get(background, 'hotkeyDelayNextAsr')) {
          Reflect.deleteProperty(background, 'hotkeyDelayNextAsr');
          // Deliberately return a real-looking transcript even if speech.cancel
          // already arrived. The renderer must fence a late result by meeting.
          await new Promise<void>(resolve => {
            Reflect.set(background, 'hotkeyReleaseAsr', resolve);
            observed.delayed = input.requestId;
          });
          observed.returned = input.requestId;
        }
        return { ok: true, transcript: { text: '补充第' + number + '句', audioSeconds: 1, engine: 'sensevoice-int8-cpu' } };
      });
      const foreground = new BrowserWindow({ width: 320, height: 240, show: false });
      await foreground.loadURL('data:text/html,<textarea autofocus></textarea>');
      foreground.webContents.on('before-input-event', (event, input) => {
        if (input.alt && ['KeyC', 'KeyV'].includes(input.code)) {
          if (input.type === 'keyDown') observed.shortcuts.push(input.code);
          event.preventDefault(); // Keep the fixture from touching the system clipboard.
        }
      });
      const handle = foreground.getNativeWindowHandle();
      return { id: foreground.id, handle: String(handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()) };
    }, { botChannel: BOT_CHANNEL, speechChannel: LOCAL_SPEECH_CHANNEL, hotkeyChannel: BOT_PUSH_TO_TALK_CHANNEL, ownerId });
    const observed = () => owner.evaluate(window => Reflect.get(window, 'hotkeyTest') as {
      sends: BotRequest[]; waves: number[]; shortcuts: string[]; actions: string[]; meetings: { room: string; sessionId?: string }[]; delayed: string; returned: string;
    });
    const focusForeground = async () => {
      await app!.evaluate(({ BrowserWindow }, { id, handle, modulePath }) => {
        const window = BrowserWindow.fromId(id)!;
        const modules = process.getBuiltinModule('node:module');
        const ffi = modules.createRequire(modulePath)('koffi') as typeof koffi;
        const user = ffi.load('user32.dll'), kernel = ffi.load('kernel32.dll');
        const foreground = user.func('uintptr_t __stdcall GetForegroundWindow()');
        const windowThread = user.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t window, uintptr_t pid)');
        const currentThread = kernel.func('uint32_t __stdcall GetCurrentThreadId()');
        const attach = user.func('int __stdcall AttachThreadInput(uint32_t source, uint32_t target, int enabled)');
        const bringToTop = user.func('int __stdcall BringWindowToTop(uintptr_t window)');
        const setForeground = user.func('int __stdcall SetForegroundWindow(uintptr_t window)');
        const other = windowThread(foreground(), 0), current = currentThread();
        const attached = other && other !== current && attach(current, other, 1);
        try {
          window.show();
          bringToTop(BigInt(handle));
          setForeground(BigInt(handle));
          window.focus();
          window.webContents.focus();
        } finally { if (attached) attach(current, other, 0); }
      }, { ...foreground, modulePath: path.resolve('package.json') });
      await expect.poll(() => String(getForegroundWindow())).toBe(foreground.handle);
    };
    const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    const assertInactive = async () => {
      await focusForeground();
      const before = await observed(), beforeCapture = await capture();
      alt();
      try {
        await expect.poll(() => (keyState(0xa4) & 0x8000) !== 0).toBe(true);
        // Keep Alt down across several native 200 ms hold thresholds.
        await wait(650);
      } finally { alt(true); }
      await wait(150);
      const after = await observed();
      expect(after.actions.slice(before.actions.length)).not.toContain('press');
      expect(await capture()).toEqual(beforeCapture);
      expect(after.waves).toEqual(before.waves);
      expect(after.sends).toEqual(before.sends);
    };
    const begin = async (surface: Locator, right: boolean) => {
      await focusForeground();
      const actions = (await observed()).actions.length;
      const before = await capture();
      alt(false, right);
      await expect.poll(() => (keyState(right ? 0xa5 : 0xa4) & 0x8000) !== 0).toBe(true);
      await expect.poll(async () => (await observed()).actions.slice(actions)).toEqual(['press']);
      await expect(surface.getByText('正在录音，松开发送')).toBeVisible();
      await expect.poll(capture).toEqual({ microphones: before.microphones + 1, recordings: before.recordings + 1 });
      return actions;
    };
    const speak = async (surface: Locator, right = false) => {
      const actions = await begin(surface, right);
      try {
        alt(false, right); // Repeated key-down keeps the same recording.
        await wait(800);
      } finally { alt(true, right); }
      await expect.poll(async () => (await observed()).actions.slice(actions)).toEqual(['press', 'release']);
    };
    const record = async (surface: Locator, count: number, room: string) => {
      await speak(surface, count === 1);
      await expect.poll(async () => (await observed()).sends.length).toBe(count);
      const result = await observed();
      expect(result.waves).toHaveLength(count);
      expect(result.waves[count - 1]).toBeGreaterThan(8000);
      expect(result.sends[count - 1]).toMatchObject({ type: 'message.send', content: '补充第' + count + '句',
        conversationId: room, delivery: 'interrupt', surface: 'call' });
    };
    await assertInactive(); // Selected private chat, no meeting.
    await page.bringToFront();
    await dial.click();
    const meeting = page.getByRole('dialog', { name: '与GPT会面' });
    const connect = meeting.getByRole('button', { name: '接通', exact: true });
    await expect(connect).toBeVisible();
    await assertInactive(); // Ringing is not a microphone admission.
    expect((await observed()).meetings).toHaveLength(0);
    await page.bringToFront();
    await connect.click();
    await expect(meeting.getByRole('button', { name: '会面菜单', exact: true })).toBeVisible();
    await expect(meeting.getByRole('button', { name: /桌宠|悬浮球/u })).toHaveCount(0);
    await meeting.getByRole('button', { name: '展开会面输入', exact: true }).click();
    await expect(meeting.getByRole('button', { name: '连续语音对话', exact: true })).toHaveCount(0);
    const first = (await observed()).meetings[0]!;
    expect(first.sessionId).toBeTruthy();
    await focusForeground();
    const beforeCtrl = await capture(), previousActions = (await observed()).actions.length;
    key(0x11, 0x1d, 0, 0);
    try { await wait(350); } finally { key(0x11, 0x1d, 2, 0); }
    expect(await capture()).toEqual(beforeCtrl);
    expect((await observed()).actions.slice(previousActions)).not.toContain('press');
    await record(meeting, 1, first.room);

    // Real Alt+C and Alt+V still arrive at the foreground application.
    await focusForeground();
    const beforeChord = await capture(), beforeActions = (await observed()).actions.length;
    alt();
    try {
      key(0x43, 0x2e, 0, 0); key(0x43, 0x2e, 2, 0);
      await expect.poll(async () => (await observed()).shortcuts).toContain('KeyC');
      await wait(350);
      expect(await capture()).toEqual(beforeChord);
      expect((await observed()).actions.slice(beforeActions)).not.toContain('press');
    } finally { alt(true); }
    const discarded = await begin(meeting, false);
    try {
      key(0x56, 0x2f, 0, 0); key(0x56, 0x2f, 2, 0);
      await expect.poll(async () => (await observed()).shortcuts).toContain('KeyV');
      await expect.poll(async () => (await observed()).actions.slice(discarded)).toEqual(['press', 'discard']);
      await expect(meeting.getByText('正在录音，松开发送')).toHaveCount(0);
    } finally { alt(true); }
    expect((await observed()).waves).toHaveLength(1);

    await page.bringToFront();
    await meeting.getByRole('button', { name: '结束并关闭会面' }).click();
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const petPage = await opening, pet = petPage.getByRole('dialog', { name: 'GPT的桌面陪伴' });
    await expandDesktopInput(pet);
    const desktop = (await observed()).meetings[1]!;
    expect(desktop.sessionId).not.toBe(first.sessionId);
    expect(desktop.room).toBe(first.room);
    await expect(pet.getByRole('button', { name: '关闭桌面伙伴', exact: true })).toBeVisible();
    await expect(pet.getByRole('button', { name: '连续语音对话', exact: true })).toHaveCount(0);
    await record(pet, 2, first.room);
    await owner.evaluate(window => { Reflect.set(window, 'hotkeyDelayNextAsr', true); });
    await speak(pet);
    await expect.poll(async () => (await observed()).delayed).not.toBe('');
    // The pet closes its own document; let the click finish before dismissal.
    await pet.getByRole('button', { name: '关闭桌面伙伴', exact: true }).evaluate((button: HTMLButtonElement) => { setTimeout(() => button.click(), 0); });
    await expect.poll(() => petPage.isClosed()).toBe(true);
    await assertInactive();

    // Reconnect to the same companion and conversation while the old ASR is
    // pending. A conversation id alone cannot distinguish these meetings.
    await page.bringToFront();
    await dial.click();
    await connect.click();
    await expect(meeting.getByRole('button', { name: '会面菜单', exact: true })).toBeVisible();
    await expect(meeting.getByRole('button', { name: /桌宠|悬浮球/u })).toHaveCount(0);
    const second = (await observed()).meetings[2]!;
    expect(second.sessionId).not.toBe(desktop.sessionId);
    expect(second.room).toBe(first.room);
    expect(second.sessionId).toBeTruthy();
    expect(second.sessionId).not.toBe(first.sessionId);
    await meeting.getByRole('button', { name: '展开会面输入', exact: true }).click();
    await owner.evaluate(window => { (Reflect.get(window, 'hotkeyReleaseAsr') as () => void)(); });
    await expect.poll(async () => { const result = await observed(); return !!result.returned && result.returned === result.delayed; }).toBe(true);
    await wait(300);
    expect((await observed()).sends).toHaveLength(2);

    // Hanging up with Alt still held discards the current microphone stream.
    await begin(meeting, false);
    try {
      await meeting.getByRole('button', { name: '挂断', exact: true }).evaluate((button: HTMLButtonElement) => button.click());
      await expect(meeting).toHaveCount(0);
    } finally { alt(true); }
    await assertInactive();
    expect((await observed()).waves).toHaveLength(3);
    expect((await observed()).sends).toHaveLength(2);
  } finally {
    release();
    await app?.close();
    removeOwnedDirectorySync(profile);
  }
});

// eslint-disable-next-line no-empty-pattern -- Uses its own Electron session and synthetic microphone.
test('dismisses a silent push-to-talk notice in both the meeting and the floating pet', async ({}) => {
  test.skip(process.platform !== 'win32', 'Windows push-to-talk IPC');
  test.setTimeout(60_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-global-speech-'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const launch = resolveElectronLaunchOptions();
    app = await electron.launch({ ...launch, args: [...launch.args, '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
      env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_DSH_SILENT: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN' }) });
    const page = await app.firstWindow(), owner = await app.browserWindow(page);
    await page.locator('[data-application-module="companions"]').click();
    await expect(page.locator('.bot-binding-backdrop')).toBeVisible();
    await enableCallVisualFixture(app, page);
    await expect(page.locator('.bot-binding-backdrop')).toBeHidden();
    await page.getByRole('tab', { name: /通讯录/u }).click();
    await page.locator('.bot-contact').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, input: LocalSpeechRequest) => input.type === 'speech.transcribe'
        ? { ok: true, transcript: { text: '', audioSeconds: 1, engine: 'sensevoice-int8-cpu' } }
        : { ok: true, status: { phase: 'ready' } });
    }, LOCAL_SPEECH_CHANNEL);
    await page.evaluate(() => {
      const start = MediaRecorder.prototype.start;
      let count = 0;
      MediaRecorder.prototype.start = function(timeslice) { start.call(this, timeslice); count++; };
      Reflect.set(window, 'silentRecordings', () => count);
    });
    const recordings = () => page.evaluate(() => (Reflect.get(window, 'silentRecordings') as () => number)());
    const checkSilence = async (surface: Locator) => {
      const before = await recordings();
      await owner.evaluate((window, channel) => window.webContents.send(channel, 'press'), BOT_PUSH_TO_TALK_CHANNEL);
      await expect.poll(recordings).toBeGreaterThan(before);
      await expect(surface.getByText('正在录音，松开发送')).toBeVisible();
      await page.waitForTimeout(500); // Let the synthetic device supply audio frames before release.
      await owner.evaluate((window, channel) => window.webContents.send(channel, 'release'), BOT_PUSH_TO_TALK_CHANNEL);
      const notice = surface.locator('.bot-push-to-talk-status');
      await expect(notice.getByRole('alert')).toHaveText('没有识别到语音，请再说一次。');
      await expect(notice).toHaveCount(0, { timeout: 6000 });
    };
    await page.getByRole('button', { name: '拨打伙伴电话', exact: true }).click();
    const meeting = page.getByRole('dialog', { name: '与GPT会面' });
    await meeting.getByRole('button', { name: '接通', exact: true }).click();
    await expect(meeting.getByRole('button', { name: '会面菜单', exact: true })).toBeVisible();
    await checkSilence(meeting);
    await meeting.getByRole('button', { name: '结束并关闭会面' }).click();
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const desktop = await opening;
    const pet = desktop.getByRole('dialog', { name: 'GPT的桌面陪伴' });
    await expect(pet).toBeVisible();
    await checkSilence(pet);

    // Daily company uses a small badge even when voice and presence update together.
    await desktop.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => document.createElement('canvas').captureStream(1);
    });
    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({ ok: true, presence: { cycle: 1, capture: 'screen', vision: true, thinking: false } }));
    }, BOT_MEDIA_CHANNEL);
    await openAvatarPresenceSettings(desktop);
    await pet.getByRole('button', { name: '开始陪伴', exact: true }).click();
    const status = pet.locator('.bot-presence-status');
    await expect(status).toHaveAttribute('data-mode', 'active');
    await pet.getByRole('button', { name: '收起输入框' }).click();
    const row = pet.locator('.bot-call-status-row');
    const checkBadge = async () => {
      await expect(row).toHaveJSProperty('innerText', '');
      const box = await row.boundingBox();
      expect(box!.width).toBeLessThanOrEqual(await row.locator('.bot-push-to-talk-status').count() ? 65 : 30);
      expect(box!.height).toBeLessThanOrEqual(30);
    };
    await expect(status.getByRole('button', { name: '展开陪伴控制' })).toBeVisible();
    await checkBadge();
    await page.evaluate(() => {
      AudioContext.prototype.decodeAudioData = async () => { throw new DOMException('音频解码失败', 'EncodingError'); };
    });
    await owner.evaluate((window, channel) => window.webContents.send(channel, 'press'), BOT_PUSH_TO_TALK_CHANNEL);
    const voice = row.locator('.bot-push-to-talk-status');
    await expect(voice.getByRole('status', { name: '正在录音，松开发送' }).locator('svg')).toBeVisible();
    await checkBadge();
    await desktop.screenshot({ path: test.info().outputPath('daily-microphone.png') });
    await owner.evaluate((window, channel) => window.webContents.send(channel, 'release'), BOT_PUSH_TO_TALK_CHANNEL);
    await expect(voice.getByRole('alert', { name: '音频解码失败' }).locator('svg')).toBeVisible();
    await checkBadge();
    await expect(voice).toHaveCount(0, { timeout: 6000 });
    await status.getByRole('button', { name: '展开陪伴控制' }).click();
    const panel = pet.getByRole('region', { name: '陪伴设置' });
    await panel.getByRole('button', { name: '暂停陪伴' }).click();
    await expect(panel.getByRole('button', { name: '继续陪伴' })).toBeVisible();
    await panel.getByRole('button', { name: '结束陪伴' }).click();
    await expect(status).toHaveCount(0);
  } finally {
    await app?.close();
    removeOwnedDirectorySync(profile);
  }
});
