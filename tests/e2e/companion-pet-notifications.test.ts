import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test } from '@playwright/test';
import { BOT_SPEECH_CHANNEL, BOT_SPEECH_EVENT_CHANNEL, type BotRequest, type BotSpeechRequest, type WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { CallPetApi } from '../../src/shared/companion-call-window';
import { electronLaunchEnv, removeCompanionTestDirectory, resolveElectronLaunchOptions } from './electron-test-helpers';
import { captureDesktopShortcuts, expandDesktopInput, openDesktopShortcuts, showDesktopCharacter } from './fixtures/desktop-companion';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';

test('a background desktop pet presents committed chat replies without system popups until it closes', async () => {
  test.skip(process.platform !== 'win32', 'Windows desktop notifications');
  test.setTimeout(120_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-bot-pet-notes-'));
  const app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_HIDE_WINDOW: '1', WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
  }) });
  let db: DatabaseSync | undefined;
  try {
    const page = await app.firstWindow();
    const owner = await app.browserWindow(page);
    const calls = await app.evaluateHandle(({ Notification }) => {
      const received: string[] = [];
      Notification.prototype.show = function () { received.push(this.body); };
      return received;
    });
    const api = (request: BotRequest) => page.evaluate(input => (Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi }).companionBot.request(input), request);
    await page.locator('[data-application-module="companions"]').click();
    await expect(page.locator('.bot-chat-header h2')).toHaveText('大肥鱼');
    const state = (await api({ type: 'state' })).snapshot!;
    const actor = state.companions.find(person => person.name === '大肥鱼')!;
    const room = (await api({ type: 'conversation.open', companionId: actor.id })).conversationId!;
    await enableCallVisualFixture(app, page);
    await page.getByRole('button', { name: '拨打伙伴电话', exact: true }).click();
    const meeting = page.getByRole('dialog', { name: '与大肥鱼会面' });
    await meeting.getByRole('button', { name: '接通', exact: true }).click();
    const meetingMode = meeting.getByRole('button', { name: '简洁模式', exact: true });
    await meeting.getByRole('button', { name: '会面菜单', exact: true }).click();
    await meetingMode.click();
    await expect(meeting.locator('.bot-call-portrait-frame')).toBeVisible();
    await expect(meeting.locator('.bot-call-live2d')).toBeHidden();
    await meeting.getByRole('button', { name: '会面菜单', exact: true }).click();
    await expect(meetingMode).toHaveAttribute('aria-pressed', 'true');
    await meetingMode.click();
    await expect(meeting.locator('.bot-call-live2d canvas')).toBeVisible({ timeout: 35_000 });
    await meeting.getByRole('button', { name: '结束并关闭会面' }).click();
    const directOpening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const directCompact = await directOpening;
    await expect(directCompact.locator('.bot-call-compact-anchor img')).toBeVisible();
    await expect(directCompact.locator('.bot-call-live2d')).toBeHidden();
    await expandDesktopInput(directCompact);
    await directCompact.getByRole('textbox', { name: '发送消息…' }).fill('切换时保留这个草稿');
    await expect(directCompact.getByRole('button', { name: '返回会面场景' })).toHaveCount(0);
    const closedAvatar = directCompact.waitForEvent('close');
    await directCompact.getByRole('button', { name: '关闭桌面伙伴', exact: true }).click().catch(error => {
      if (!directCompact.isClosed()) throw error;
    });
    await closedAvatar;
    await expect(meeting).toHaveCount(0);
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const pet = await opening;
    const nativePet = await app.browserWindow(pet);
    await expect.poll(() => nativePet.evaluate(win => win.isVisible())).toBe(true);
    await showDesktopCharacter(pet);
    await expandDesktopInput(pet);
    const model = pet.locator('.bot-call-live2d canvas');
    const draft = pet.getByRole('textbox', { name: '发送消息…' });
    await expect(draft).toHaveValue('切换时保留这个草稿');
    const compactMode = pet.getByRole('button', { name: /切换为悬浮球|切换为桌宠/u });
    await openDesktopShortcuts(pet);
    await expect(compactMode).toHaveAccessibleName('切换为悬浮球');
    await compactMode.click();
    await expect(model).toBeHidden();
    const avatar = pet.locator('.bot-call-compact-anchor');
    await expect(avatar).toBeVisible();
    await expandDesktopInput(pet);
    await expect.poll(async () => {
      const picture = await avatar.boundingBox();
      const dock = await pet.locator('.bot-call-dock').boundingBox();
      return !!picture && !!dock && dock.x + dock.width < picture.x && picture.y + picture.height === dock.y + dock.height;
    }).toBe(true);
    await expect(draft).toHaveValue('切换时保留这个草稿');
    await owner.evaluate(win => win.hide());
    const avatarPosition = await avatar.boundingBox();
    db = new DatabaseSync(path.join(profile, 'companion-bot-v2', 'bot.sqlite'));
    const publish = async (body: string) => {
      const id = randomUUID();
      db!.exec('BEGIN IMMEDIATE');
      try {
        // The placeholder predates the call. Only its publication is new.
        db!.prepare("INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at) VALUES(?,?,?,?,?,'companion',?,'sent','message',?,?)")
          .run(id, id, room, actor.id, actor.name, body, id, '2000-01-01T00:00:00.000Z');
        db!.prepare('INSERT INTO bot_history_projection(message_id,conversation_id,timestamp) VALUES(?,?,?)').run(id, room, Date.now());
        db!.exec('COMMIT');
      } catch (error) { db!.exec('ROLLBACK'); throw error; }
      expect((await api({ type: 'conversation.pin', conversationId: room, pinned: false })).ok).toBe(true);
    };
    const unread = () => page.evaluate(async id => (await (Reflect.get(window, 'worldlinebox') as {companionBot: WorldlineBoxBotApi}).companionBot.inbox!())[id], room);
    const messages = pet.locator('.bot-pet-shortcuts').getByRole('button', { name: '查看消息' });
    const review = pet.locator('.bot-call-visual-novel,.bot-call-review');
    const openNewMessage = async () => {
      await expect(avatar).toHaveAttribute('data-new-message', 'true');
      await expect(review).toHaveCount(0);
      await openDesktopShortcuts(pet);
      await expect(messages).toHaveAttribute('data-new-message', 'true');
      await expect(avatar).not.toHaveAttribute('data-new-message');
      await messages.click();
      await expect(pet.locator('.bot-pet-shortcuts')).toHaveCount(0);
      await expect(pet.locator('.bot-call-input-group')).toBeHidden();
      await expect(avatar).not.toHaveAttribute('data-new-message');
    };
    await publish('桌宠收到第一条普通正文。');
    await openNewMessage();
    await expect(pet.locator('.bot-call-bubble-text')).toHaveText('桌宠收到第一条普通正文。');
    await expect.poll(async () => {
      const bubble = await pet.locator('.bot-call-bubble').boundingBox();
      const picture = await avatar.boundingBox();
      return !!bubble && !!picture && bubble.y + bubble.height < picture.y;
    }).toBe(true);
    await expect.poll(() => avatar.boundingBox()).toEqual(avatarPosition);
    const drag = await app.evaluate(({ BrowserWindow, screen }, { id, x, y }) => {
      const bounds = BrowserWindow.fromId(id)!.getContentBounds();
      const { workArea } = screen.getDisplayMatching(bounds);
      return { start: { x: bounds.x + x, y: bounds.y + y }, end: { x: bounds.x + x, y: workArea.y + 2 } };
    }, { id: await nativePet.evaluate(win => win.id), x: avatarPosition!.x + 21, y: avatarPosition!.y + 21 });
    await page.evaluate(({ start, end }) => {
      const { companionCallPet } = Reflect.get(window, 'worldlinebox') as { companionCallPet: CallPetApi };
      companionCallPet.command({ type: 'drag-start', ...start });
      companionCallPet.command({ type: 'drag-move', ...end });
      companionCallPet.command('drag-end');
    }, drag);
    await expect(pet.locator('html')).toHaveAttribute('data-call-pet-edge', 'top');
    await expect(pet.locator('.bot-call-visual-novel')).toHaveAttribute('data-bubble-tail', 'up');
    const topAvatar = await avatar.boundingBox();
    await pet.getByRole('button', { name: '收起对白' }).click();
    await expect(review).toHaveCount(0);
    await openDesktopShortcuts(pet);
    await expect(messages).not.toHaveAttribute('data-new-message');
    await messages.click();
    await expect(pet.locator('.bot-call-bubble-text')).toHaveText('桌宠收到第一条普通正文。');
    await pet.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    await expect(avatar).toBeFocused();
    await publish('连续第二条也应出现在桌宠。');
    await openNewMessage();
    await expect(pet.locator('.bot-call-bubble-text')).toHaveText('连续第二条也应出现在桌宠。');
    await expect.poll(async () => {
      const bubble = await pet.locator('.bot-call-bubble').boundingBox();
      return !!bubble && bubble.y > topAvatar!.y + topAvatar!.height;
    }).toBe(true);
    await expect.poll(() => avatar.boundingBox()).toEqual(topAvatar);
    await expect.poll(unread).toBe(2);
    expect(await calls.jsonValue()).toEqual([]);
    // Supply delayed, silent PCM to the actual Web Audio player. No remote
    // speech service, per-line synthesis or simulated browser clock.
    await pet.getByRole('button', { name: '收起对白' }).click();
    const playback = await app.evaluateHandle(({ ipcMain }, channel) => {
      const queue: string[] = [];
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, request: BotSpeechRequest) => {
        if (request.type === 'play') queue.push(request.id);
        return { ok: true };
      });
      return queue;
    }, BOT_SPEECH_CHANNEL);
    const longReply = '这一段文字应该跟着实际播放进度逐行移动'.repeat(8);
    await publish(longReply);
    await expect.poll(async () => (await playback.jsonValue()).length, { timeout: 12000 }).toBe(1);
    await openDesktopShortcuts(pet);
    await expect(messages).toHaveAttribute('data-new-message', 'true');
    await captureDesktopShortcuts(pet, 'new-message');
    await messages.click();
    const caption = pet.locator('.bot-call-bubble-text');
    await expect(caption).toHaveText(longReply);
    const scroll = () => caption.evaluate(node => node.scrollTop);
    expect(await caption.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await pet.waitForTimeout(2200);
    expect(await scroll()).toBe(0);
    await owner.evaluate((window, { channel, id }) => {
      window.webContents.send(channel, { id, audio: new Uint8Array(24_000 * 2 * 8) });
      window.webContents.send(channel, { id, done: true });
    }, { channel: BOT_SPEECH_EVENT_CHANNEL, id: (await playback.jsonValue())[0]! });
    await expect.poll(scroll, { timeout: 6000 }).toBeGreaterThan(0);
    await caption.press('Home');
    await expect.poll(scroll).toBe(0);
    await pet.waitForTimeout(2000);
    expect(await scroll()).toBe(0);
    await expect(pet.getByRole('button', { name: '打断', exact: true })).toHaveCount(0, { timeout: 14000 });
    await expect(caption).toHaveText(longReply);
    expect(await playback.jsonValue()).toHaveLength(1);
    await openDesktopShortcuts(pet);
    await expect(compactMode).toHaveAccessibleName('切换为桌宠');
    await compactMode.click();
    await expect(model).toBeVisible();
    await expandDesktopInput(pet);
    await expect(draft).toHaveValue('切换时保留这个草稿');
    const closed = pet.waitForEvent('close');
    await nativePet.evaluate(win => win.close());
    await closed;
    await owner.evaluate(win => win.hide());
    await publish('桌宠关闭后恢复系统通知。');
    await expect.poll(() => calls.jsonValue()).toEqual(['大肥鱼：桌宠关闭后恢复系统通知。']);
    await owner.evaluate(win => { win.show(); win.focus(); });
    await expect.poll(() => owner.evaluate(win => win.isFocused())).toBe(true);
    await expect(meeting).toHaveCount(0);
    const conversation = page.locator('.bot-conversation').filter({ has: page.getByText('大肥鱼', { exact: true }) });
    await conversation.click();
    await expect(page.getByRole('log').getByText('桌宠关闭后恢复系统通知。')).toBeVisible();
    await expect(conversation.locator('.bot-room-unread-count')).toHaveCount(0);
    await expect(page.locator('[data-application-module="companions"] .application-unread-count')).toHaveCount(0);
    await publish('当前会话可见时的新消息。');
    await expect(page.getByRole('log').getByText('当前会话可见时的新消息。')).toBeVisible();
    await expect.poll(unread).toBeUndefined();
  } finally {
    db?.close();
    await app.close();
    removeCompanionTestDirectory(profile);
  }
});
