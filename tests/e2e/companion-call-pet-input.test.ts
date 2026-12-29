import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type Locator } from '@playwright/test';
import * as koffi from 'koffi';
import { BOT_MEDIA_CHANNEL, type BotPresenceStatus } from '../../src/shared/companion-bot-media';
import type { CallPetApi } from '../../src/shared/companion-call-window';
import type { WorldlineBoxBrowserApi } from '../../src/shared/browser';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';
import { captureDesktopShortcuts, choosePresenceMode, expandDesktopInput, openDesktopShortcuts } from './fixtures/desktop-companion';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';
import { removeOwnedDirectorySync } from '../helpers/remove-owned-test-directory';

// eslint-disable-next-line no-empty-pattern -- Launches an isolated real Electron application.
test('shares the complete Apps menu and attachments between chat, video and desktop pet', async ({}) => {
  test.skip(process.platform !== 'win32', 'Windows desktop pet');
  test.setTimeout(90_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-pet-apps-'));
  const site = createServer((_request, response) => response.writeHead(200, { 'content-type': 'text/html' }).end('<title>Apps sync fixture</title>'));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
    const address = site.address() as { port: number };
    app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
    }) });
    const page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    const bindingDialog = page.locator('.bot-binding-backdrop');
    await expect(bindingDialog).toBeVisible();
    await enableCallVisualFixture(app, page);
    await expect(bindingDialog).toBeHidden();
    await page.getByRole('tab', { name: /通讯录/u }).click();
    await page.locator('.bot-contact').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    await page.evaluate(async url => {
      const browser = (Reflect.get(window, 'worldlinebox') as { browser: WorldlineBoxBrowserApi }).browser;
      const result = await browser.request({ type: 'tab.new', url });
      if (!result.ok) throw Error(result.error);
    }, 'http://127.0.0.1:' + address.port);

    const openApps = async (surface: Locator) => {
      await surface.getByRole('button', { name: '应用', exact: true }).click();
      const picker = surface.getByRole('dialog', { name: '连接应用', exact: true });
      for (const name of ['内置浏览器', '资产管理器', '音乐', '哔哩哔哩视频']) {
        await expect(picker.getByRole('button', { name, exact: true })).toBeVisible();
      }
      return picker;
    };
    const chat = page.locator('.bot-main');
    await (await openApps(chat)).getByRole('button', { name: '音乐', exact: true }).click();
    await expect(chat.getByRole('button', { name: '移除音乐', exact: true })).toBeVisible();
    await chat.getByRole('button', { name: '拨打伙伴电话', exact: true }).click();
    const meeting = page.getByRole('dialog', { name: '与GPT会面' });
    await meeting.getByRole('button', { name: '接通', exact: true }).click();
    await meeting.getByRole('button', { name: '展开会面输入', exact: true }).click();
    const menu = await openApps(meeting);
    await expect(menu.getByRole('button', { name: '音乐', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await menu.press('Escape');
    await expect(menu).toBeHidden();
    await expect(meeting.getByRole('button', { name: '应用', exact: true })).toBeVisible();

    await meeting.getByRole('button', { name: '结束并关闭会面' }).click();
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const pet = await opening;
    const floating = pet.getByRole('dialog', { name: 'GPT的桌面陪伴' });
    const nativePet = await app.browserWindow(pet);
    await nativePet.evaluate(win => {
      const setShape = win.setShape.bind(win);
      win.setShape = (rectangles: Electron.Rectangle[]) => {
        Reflect.set(win, 'testDockShape', rectangles);
        setShape(rectangles);
      };
    });
    await expandDesktopInput(floating);
    await floating.locator('.bot-call-status-row').evaluate(row => {
      const progress = row.ownerDocument.createElement('div');
      progress.className = 'bot-call-pet-progress';
      progress.textContent = '等待模型响应';
      row.append(progress);
    });
    const dock = floating.locator('.bot-call-dock');
    const edges = await dock.evaluate(element => {
      const { left, right, top } = element.getBoundingClientRect();
      return { points: [left + 2, right - 2].map(x => ({ x, y: top + 18 })), width: innerWidth, height: innerHeight };
    });
    await expect.poll(() => nativePet.evaluate((win, { points, width, height }) => {
      const shape = Reflect.get(win, 'testDockShape') as Electron.Rectangle[] | undefined;
      const bounds = win.getContentBounds();
      return points.map(point => {
        const x = point.x * bounds.width / width;
        const y = point.y * bounds.height / height;
        return shape?.some(rect => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height) ?? false;
      });
    }, edges)).toEqual([true, true]);
    await dock.locator('.bot-call-pet-progress').evaluate(pill => pill.remove());
    await floating.getByRole('button', { name: '移除音乐', exact: true }).click();
    await expect(chat.getByRole('button', { name: '移除音乐', exact: true })).toHaveCount(0);
    const picker = await openApps(floating);
    await picker.getByRole('button', { name: '内置浏览器', exact: true }).click();
    await picker.getByRole('button', { name: '指定参考页' }).click();
    const tab = picker.getByRole('option', { name: /Apps sync fixture/u });
    await expect(tab).toBeVisible();
    expect(await picker.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
    })).toBe(true);
    await tab.click();
    const removeBrowser = '移除网页上下文';
    await expect(floating.getByRole('button', { name: removeBrowser })).toBeVisible();
    await chat.getByRole('button', { name: removeBrowser }).click();
    await expect(floating.getByRole('button', { name: removeBrowser })).toHaveCount(0);
    await expect(floating.getByRole('button', { name: '会面聊天记录', exact: true })).toHaveCount(0);
    // A dated video topic can be the current chat history. It cannot reopen the video window.
    await expect(floating.locator('.bot-topic-current')).toContainText('视频会面 · ');
    await expect(floating.getByRole('button', { name: /返回.*会面|切换.*会面|视频通话|拨打伙伴电话|场景与互动|形象互动/u })).toHaveCount(0);
    await expect(floating.locator('.bot-call-hud-menu')).toHaveCount(0);
  } finally {
    await app?.close();
    site.closeAllConnections();
    await new Promise<void>(resolve => site.close(() => resolve()));
    removeOwnedDirectorySync(profile);
  }
});

// eslint-disable-next-line no-empty-pattern -- Uses the real desktop and native input.
test('desktop pet passes clicks through empty space and keeps its own controls interactive', async ({}) => {
  test.skip(process.platform !== 'win32', 'Windows desktop pet');
  test.setTimeout(150_000);
  const user32 = koffi.load('user32.dll');
  const setCursorPos = user32.func('int SetCursorPos(int x, int y)');
  const mouseEvent = user32.func('void mouse_event(uint32_t flags, uint32_t dx, uint32_t dy, uint32_t data, uintptr_t extra)');
  const windowFromPoint = user32.func('uintptr_t WindowFromPoint(int64_t point)');
  const getAncestor = user32.func('uintptr_t GetAncestor(uintptr_t window, uint32_t flags)');
  const getWindowRect = user32.func('int GetWindowRect(uintptr_t window, uint8_t *rect)');
  const setThreadDpiAwarenessContext = user32.func('intptr_t SetThreadDpiAwarenessContext(intptr_t value)');
  const previousDpi = setThreadDpiAwarenessContext(-4);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-pet-input-'));
  const launch = resolveElectronLaunchOptions();
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    app = await electron.launch({ ...launch, env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
    }) });
    const page = await app.firstWindow();
    const companions = page.locator('[data-application-module="companions"]');
    await companions.click();
    await expect(page.getByRole('button', { name: '拨打伙伴电话', exact: true })).toBeDisabled();
    await enableCallVisualFixture(app, page);
    const tabs = page.locator('.bot-sidebar-tabs');
    await tabs.getByRole('tab', { name: /通讯录/u }).click();
    await page.locator('.bot-contact').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    const owner = await app.browserWindow(page);
    await owner.evaluate(native => { native.show(); native.maximize(); native.webContents.setAudioMuted(true); });
    const gpt = page.getByRole('dialog', { name: '与GPT会面' });
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const pet = await opening;
    const nativePet = await app.browserWindow(pet);
    const floating = pet.getByRole('dialog', { name: 'GPT的桌面陪伴' });
    const anchor = floating.locator('.bot-call-compact-anchor');
    const avatar = anchor.locator('img');
    await expect(avatar).toBeVisible();
    await expect(floating.locator('.bot-call-portrait-frame, .bot-call-live2d')).toHaveCount(0);
    await expect(floating).toHaveAttribute('aria-modal', 'false');
    await expect(page.locator('.bot-workspace')).not.toHaveClass(/is-modal-open/u);
    await expect(page.locator('.bot-main').getByRole('textbox', { name: '发送消息…' })).toBeVisible();
    const probe = await app.evaluate(async ({ BrowserWindow, screen }, petId) => {
      const petWindow = BrowserWindow.fromId(petId)!;
      const bounds = petWindow.getContentBounds();
      const overlay = new BrowserWindow({ title: 'Desktop pet input test', frame: false, show: false, alwaysOnTop: true, ...bounds });
      const html = '<button id="under" style="position:fixed;inset:0" onclick="this.dataset.clicks=(+this.dataset.clicks||0)+1">Behind the pet</button><div style="height:200vh"></div>';
      await overlay.loadURL('data:text/html,' + encodeURIComponent(html));
      overlay.showInactive();
      petWindow.moveTop();
      const workArea = screen.getDisplayMatching(bounds).workArea;
      return { id: overlay.id, limit: { width: Math.min(470, workArea.width), height: Math.min(630, workArea.height) },
        handle: overlay.getNativeWindowHandle().toString('hex') };
    }, await nativePet.evaluate(native => native.id));
    const probePage = app.windows().find(window => window.url().startsWith('data:text/html'))!;
    const petId = await nativePet.evaluate(native => native.id);
    const nativeCoordinates = (point: { x: number; y: number }) => app!.evaluate(({ BrowserWindow, screen }, { id, point }) => {
      const { x, y } = BrowserWindow.fromId(id)!.getContentBounds();
      return screen.dipToScreenPoint({ x: Math.round(x + point.x), y: Math.round(y + point.y) });
    }, { id: petId, point });
    const rootAt = ({ x, y }: { x: number; y: number }) => {
      const handle = getAncestor(windowFromPoint(BigInt.asIntN(64, BigInt(x >>> 0) | BigInt(y >>> 0) << 32n)), 2);
      return BigInt(handle);
    };
    const nativeHandle = (hex: string) => {
      const buffer = Buffer.from(hex, 'hex');
      return buffer.length === 8 ? buffer.readBigUInt64LE() : BigInt(buffer.readUInt32LE());
    };
    const petHandle = nativeHandle(await nativePet.evaluate(native => native.getNativeWindowHandle().toString('hex')));
    const underHandle = nativeHandle(probe.handle);
    const click = (point: { x: number; y: number }) => {
      expect(setCursorPos(point.x, point.y)).toBe(1);
      mouseEvent(2, 0, 0, 0, 0);
      mouseEvent(4, 0, 0, 0, 0);
    };
    const corner = await nativeCoordinates({ x: 26, y: 30 });
    await expect.poll(() => rootAt(corner)).toBe(underHandle);
    const orb = floating.getByRole('button', { name: '桌面快捷操作', exact: true });
    await expect(orb).toHaveCSS('clip-path', 'circle(50%)');
    const orbBox = (await orb.boundingBox())!;
    const avatarCorner = await nativeCoordinates({ x: orbBox.x + 2, y: orbBox.y + 2 });
    await expect.poll(() => rootAt(avatarCorner)).toBe(underHandle);
    click(corner);
    await expect(probePage.locator('#under')).toHaveAttribute('data-clicks', '1');
    // Wheel delivery depends on Windows' inactive-scroll preference. Keep
    // the application below focused while the pet stays topmost.
    await app.evaluate(({ BrowserWindow }, { probeId, petId }) => {
      BrowserWindow.fromId(probeId)?.focus();
      BrowserWindow.fromId(petId)?.moveTop();
    }, { probeId: probe.id, petId });
    await expect.poll(() => app!.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.isFocused(), probe.id)).toBe(true);
    await expect(async () => {
      expect(setCursorPos(corner.x, corner.y)).toBe(1);
      expect(rootAt(corner)).toBe(underHandle);
      mouseEvent(0x0800, 0, 0, (-120) >>> 0, 0);
      await expect.poll(() => probePage.evaluate(() => scrollY), { timeout: 400 }).toBeGreaterThan(0);
    }).toPass({ timeout: 5000 });
    await expect(probePage.locator('#under')).toHaveAttribute('data-clicks', '1');
    const closeProbe = probePage.waitForEvent('close');
    await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.destroy(), probe.id);
    await closeProbe;
    await nativePet.evaluate(native => { native.focus(); native.moveTop(); });
    expect(orbBox.width).toBe(42);
    await expect(avatar).toBeVisible();
    const orbPoint = await nativeCoordinates({ x: orbBox.x + orbBox.width / 2, y: orbBox.y + orbBox.height / 2 });
    await expect.poll(() => rootAt(orbPoint)).toBe(petHandle);
    const chatShortcut = floating.getByRole('button', { name: '展开桌宠输入' });
    await expect(async () => {
      if (!await chatShortcut.isVisible()) click(orbPoint);
      await expect(chatShortcut).toBeVisible({ timeout: 450 });
    }).toPass({ timeout: 5000 });
    await expect.poll(() => anchor.boundingBox()).toEqual(orbBox);
    await expect(floating.locator('.bot-call-dock .bot-call-compact-anchor')).toHaveCount(0);
    await nativePet.evaluate(native => native.moveTop());
    const box = (await chatShortcut.boundingBox())!;
    const menuPoint = await nativeCoordinates({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await expect.poll(() => rootAt(menuPoint)).toBe(petHandle);
    click(menuPoint);
    await expect(floating.locator('.bot-call-input-group')).toBeVisible();
    await expect.poll(() => anchor.boundingBox()).toEqual(orbBox);
    await floating.getByRole('button', { name: '收起输入框' }).click();
    await expect(orb).toBeVisible();
    // Exercise the recording status's layout without capturing the real desktop.
    await pet.locator('.bot-call-status-row').evaluate(row => {
      const pill = row.ownerDocument.createElement('div');
      pill.className = 'bot-presence-status';
      pill.setAttribute('data-recording-fixture', '');
      pill.innerHTML = '<span class="bot-presence-activity" role="status"><svg aria-hidden="true" width="13" height="13" viewBox="0 0 13 13"><rect x="1" y="3" width="10" height="7" /></svg><small data-activity="recording">大肥鱼正在录下这段画面</small></span><button>Ⅱ</button><button>×</button>';
      row.append(pill);
    });
    const recording = floating.locator('[data-recording-fixture]');
    await expect(recording).toBeVisible();
    await expect.poll(() => anchor.boundingBox()).toEqual(orbBox);
    const pill = (await recording.boundingBox())!;
    expect(pill.x + pill.width).toBeLessThan(orbBox.x);
    await recording.evaluate(node => { (node as HTMLElement).style.maxWidth = '220px'; });
    await recording.locator('[data-activity]').evaluate(label => {
      label.firstChild!.textContent = '陪伴伙伴'.repeat(12) + '正在观察你';
    });
    await expect.poll(() => recording.evaluate(node => {
      const pill = node.getBoundingClientRect();
      const activity = node.querySelector('.bot-presence-activity')!.getBoundingClientRect();
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node.querySelector('[data-activity]')!);
      return [...range.getClientRects()].every(rect => rect.left >= Math.max(0, pill.left, activity.left) - 1
        && rect.right <= Math.min(innerWidth, pill.right, activity.right) + 1);
    })).toBe(true);
    const textEdges = await recording.locator('[data-activity]').evaluate(label => {
      const range = label.ownerDocument.createRange();
      range.selectNodeContents(label);
      const lines = [...range.getClientRects()];
      return [lines[0]!, lines.at(-1)!].map((line, i) => ({
        x: i ? line.right - 2 : line.left + 2, y: line.top + line.height / 2,
      }));
    });
    for (const edge of textEdges) {
      const point = await nativeCoordinates(edge);
      await expect.poll(() => rootAt(point)).toBe(petHandle);
    }
    await recording.evaluate(element => element.remove());
    // Shortcut clearance can move the transparent window relative to the
    // avatar. Only the visible grab point should follow the cursor.
    const anchorOnScreen = async () => {
      const { x, y } = await nativePet.evaluate(native => native.getContentBounds());
      const local = (await anchor.boundingBox())!;
      return { x: x + local.x, y: y + local.y, width: local.width, height: local.height };
    };
    const startAvatar = await anchorOnScreen();
    const physicalSize = () => {
      const rect = Buffer.alloc(16);
      expect(getWindowRect(petHandle, rect)).toBe(1);
      return [rect.readInt32LE(8) - rect.readInt32LE(0), rect.readInt32LE(12) - rect.readInt32LE(4)];
    };
    const startSize = physicalSize();
    await pet.evaluate(() => document.addEventListener('pointerdown', event => {
      if ((event.target as Element).closest('[data-pet-drag]')) document.documentElement.dataset.gripPressed = 'true';
    }));
    const dragAvatar = async (move: (point: { x: number; y: number }) => { x: number; y: number }, verify: () => Promise<void>) => {
      const grip = (await anchor.boundingBox())!;
      const start = await nativeCoordinates({ x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 });
      await pet.evaluate(() => { delete document.documentElement.dataset.gripPressed; });
      await expect.poll(() => rootAt(start)).toBe(petHandle);
      expect(setCursorPos(start.x, start.y)).toBe(1);
      mouseEvent(2, 0, 0, 0, 0);
      try {
        await expect(pet.locator('html')).toHaveAttribute('data-grip-pressed', 'true');
        const moved = move(start);
        expect(setCursorPos(Math.round((start.x + moved.x) / 2), Math.round((start.y + moved.y) / 2))).toBe(1);
        await pet.evaluate(() => new Promise(requestAnimationFrame));
        expect(setCursorPos(moved.x, moved.y)).toBe(1);
        await verify();
      } finally { mouseEvent(4, 0, 0, 0, 0); }
    };
    await dragAvatar(start => ({ x: start.x - 105, y: start.y - 30 }), async () => {
      await expect.poll(async () => (await anchorOnScreen()).x).toBeLessThan(startAvatar.x - 30);
    });
    // Electron's DIP rounding can change by one depending on the new pixel origin.
    expect(physicalSize()).toEqual(startSize);
    await expect(orb).toBeVisible();
    await nativePet.evaluate(native => native.setSize(1400, 1000));
    await expect.poll(async () => {
      const [width, height] = await nativePet.evaluate(native => native.getSize());
      return width! <= probe.limit.width + 1 && height! <= probe.limit.height + 1;
    }).toBe(true);
    expect((await floating.locator('.bot-call-dock').boundingBox())!.width).toBeLessThanOrEqual(446);
    const { workArea, topLeft, bottomRight, midpoint } = await app.evaluate(({ BrowserWindow, screen }, id) => {
      const bounds = BrowserWindow.fromId(id)!.getBounds();
      const { workArea } = screen.getDisplayMatching(bounds);
      return {
        workArea,
        topLeft: screen.dipToScreenPoint({ x: workArea.x + 2, y: workArea.y + 2 }),
        bottomRight: screen.dipToScreenPoint({ x: workArea.x + workArea.width - 2, y: workArea.y + workArea.height - 2 }),
        midpoint: screen.dipToScreenPoint({ x: workArea.x + Math.round(workArea.width / 2), y: workArea.y + Math.round(workArea.height / 2) }),
      };
    }, petId);
    const checkEdges = async (side: 'left' | 'right', edge: 'top' | 'bottom') => {
      await expect(pet.locator('html')).toHaveAttribute('data-call-pet-side', side);
      await expect(pet.locator('html')).toHaveAttribute('data-call-pet-edge', edge);
      await expect.poll(async () => {
        const { x, y, width, height } = await anchorOnScreen();
        const horizontal = side === 'left' ? x - workArea.x : workArea.x + workArea.width - x - width;
        const vertical = edge === 'top' ? y - workArea.y : workArea.y + workArea.height - y - height;
        return Math.max(Math.abs(horizontal - 4), Math.abs(vertical - 4));
      }).toBeLessThanOrEqual(2);
    };
    await dragAvatar(() => topLeft, () => checkEdges('left', 'top'));
    const leftPlacement = await anchorOnScreen();
    await openDesktopShortcuts(floating);
    const topMenu = floating.getByRole('button', { name: '陪伴设置' });
    await expect(topMenu).toBeVisible();
    await expect.poll(anchorOnScreen).toEqual(leftPlacement);
    const topDock = (await chatShortcut.boundingBox())!;
    const leftAnchor = (await anchor.boundingBox())!;
    expect(topDock.x).toBeGreaterThan(leftAnchor.x + leftAnchor.width);
    expect((await topMenu.boundingBox())!.y).toBeGreaterThan(topDock.y);
    await anchor.click();
    await expect(orb).toBeVisible();
    await dragAvatar(() => midpoint, async () => {
      await expect(async () => {
        const { x, y, width, height } = await anchorOnScreen();
        expect(Math.abs(x + width / 2 - workArea.x - workArea.width / 2)).toBeLessThanOrEqual(2);
        expect(Math.abs(y + height / 2 - workArea.y - workArea.height / 2)).toBeLessThanOrEqual(2);
      }).toPass({ timeout: 5000 });
    });
    await dragAvatar(() => bottomRight, () => checkEdges('right', 'bottom'));
    await dragAvatar(() => ({ x: topLeft.x, y: bottomRight.y }), () => checkEdges('left', 'bottom'));
    await dragAvatar(() => ({ x: bottomRight.x, y: topLeft.y }), () => checkEdges('right', 'top'));
    await dragAvatar(() => bottomRight, () => checkEdges('right', 'bottom'));
    const placed = await anchorOnScreen();
    await page.locator('.bot-conversation').filter({ has: page.getByText('大肥鱼', { exact: true }) }).click();
    await expect(page.locator('.bot-chat-title h2')).toHaveText('大肥鱼');
    await expect(avatar).toBeVisible();
    await page.locator('[data-application-module="dsh"]').click();
    await expect(page.locator('[data-application-view="dsh"]')).toBeVisible();
    await expect(avatar).toBeVisible();
    await expandDesktopInput(floating);
    await expect(floating.getByRole('button', { name: '返回会面场景' })).toHaveCount(0);
    await floating.getByRole('button', { name: '关闭桌面伙伴' }).click().catch(error => { if (!pet.isClosed()) throw error; });
    await expect(gpt).toHaveCount(0);
    await expect(page.locator('[data-application-view="dsh"]')).toBeVisible();
    await companions.click();
    await page.locator('.bot-conversation').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    const reopening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const reopened = await reopening;
    const reopenedNative = await app.browserWindow(reopened);
    const reopenedAnchor = reopened.locator('.bot-call-compact-anchor');
    await expect(reopenedAnchor).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(async () => {
      const { x, y } = await reopenedNative.evaluate(native => native.getContentBounds());
      const local = (await reopenedAnchor.boundingBox())!;
      return Math.max(Math.abs(x + local.x - placed.x), Math.abs(y + local.y - placed.y));
    }).toBeLessThanOrEqual(2);
    await expandDesktopInput(reopened);
    await reopened.getByRole('button', { name: '关闭桌面伙伴' }).click().catch(error => { if (!reopened.isClosed()) throw error; });
    await expect(gpt).toHaveCount(0);
    await expect(page.locator('.bot-workspace')).not.toHaveClass(/is-modal-open/u);
  } finally {
    await app?.close();
    if (previousDpi) setThreadDpiAwarenessContext(previousDpi);
    removeOwnedDirectorySync(profile);
  }
});

test('recovers the pet over a fullscreen window and closes the desktop companion from another chat', async () => {
  test.skip(process.platform !== 'win32', 'Windows desktop pet');
  test.setTimeout(90_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-pet-recovery-'));
  const app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
  }) });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    await expect(page.locator('.bot-binding-backdrop')).toBeVisible();
    await enableCallVisualFixture(app, page);
    await expect(page.locator('.bot-binding-backdrop')).toBeHidden();
    await page.getByRole('tab', { name: /通讯录/u }).click();
    await page.locator('.bot-contact').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    const dial = page.getByRole('button', { name: '拨打伙伴电话', exact: true });
    const meeting = page.getByRole('dialog', { name: '与GPT会面' });
    const openPet = async () => {
      const opening = app.waitForEvent('window');
      await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
      return opening;
    };
    const pet = await openPet();
    const native = await app.browserWindow(pet);
    const owner = await app.browserWindow(page);
    const anchor = pet.locator('.bot-call-compact-anchor');
    await owner.evaluate(win => win.show());
    await anchor.click();
    const box = (await anchor.boundingBox())!;
    const id = await native.evaluate(win => win.id);
    const { point, handle } = await app.evaluate(({ BrowserWindow, screen }, { id, box }) => {
      const win = BrowserWindow.fromId(id)!;
      const { x, y } = win.getContentBounds();
      return { point: screen.dipToScreenPoint({ x: Math.round(x + box.x + box.width / 2), y: Math.round(y + box.y + box.height / 2) }),
        handle: win.getNativeWindowHandle().toString('hex') };
    }, { id, box });
    const user32 = koffi.load('user32.dll');
    const fromPoint = user32.func('uintptr_t WindowFromPoint(int64_t point)');
    const root = user32.func('uintptr_t GetAncestor(uintptr_t window, uint32_t flags)');
    const dpi = user32.func('intptr_t SetThreadDpiAwarenessContext(intptr_t value)');
    const hwnd = Buffer.from(handle, 'hex');
    const expectPetOnTop = async () => {
      await expect.poll(() => {
        const previous = dpi(-4);
        try { return BigInt(root(fromPoint(BigInt.asIntN(64, BigInt(point.x >>> 0) | BigInt(point.y >>> 0) << 32n)), 2)); }
        finally { dpi(previous); }
      }).toBe(hwnd.length >= 8 ? hwnd.readBigUInt64LE() : BigInt(hwnd.readUInt32LE()));
    };
    await expectPetOnTop();
    await owner.evaluate(win => { win.setFullScreen(true); win.setAlwaysOnTop(true, 'screen-saver'); win.focus(); win.moveTop(); });
    await expectPetOnTop();
    expect(await owner.evaluate(win => win.isFocused())).toBe(true);
    await owner.evaluate(win => win.moveTop());
    await expectPetOnTop();
    await owner.evaluate(win => win.minimize());
    await native.evaluate(win => { win.hide(); win.setAlwaysOnTop(false); });
    await expectPetOnTop();
    expect(await owner.evaluate(win => win.isMinimized())).toBe(true);
    await owner.evaluate(win => { win.restore(); win.setAlwaysOnTop(false); win.setFullScreen(false); });
    await page.locator('.bot-conversation').filter({ has: page.getByText('大肥鱼', { exact: true }) }).click();
    await page.getByRole('button', { name: '关闭GPT的桌面陪伴', exact: true }).click();
    await expect(meeting).toHaveCount(0);
    await expect.poll(() => pet.isClosed()).toBe(true);
    await page.locator('.bot-conversation').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    const reopened = await openPet();
    await expect(reopened.locator('.bot-call-compact-anchor')).toBeVisible();
    await (await app.browserWindow(reopened)).evaluate(win => win.hide());
    await page.locator('.bot-conversation').filter({ has: page.getByText('大肥鱼', { exact: true }) }).click();
    await page.getByRole('button', { name: '关闭GPT的桌面陪伴', exact: true }).click();
    await expect.poll(() => reopened.isClosed()).toBe(true);
    await dial.click();
    await expect(page.getByRole('dialog', { name: '与大肥鱼会面' })).toBeVisible();
  } finally {
    await app.close();
    removeOwnedDirectorySync(profile);
  }
});

test('avatar shortcuts leave the live status reachable and the mode picker open', async () => {
  test.skip(process.platform !== 'win32', 'Windows desktop pet');
  test.setTimeout(90_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-pet-shortcuts-'));
  const app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
  }) });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    const call = page.getByRole('button', { name: '拨打伙伴电话', exact: true });
    await expect(call).toBeDisabled();
    await enableCallVisualFixture(app, page);
    await page.locator('.bot-sidebar-tabs').getByRole('tab', { name: /通讯录/u }).click();
    await page.locator('.bot-contact').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const pet = await opening;
    const anchor = pet.locator('.bot-call-compact-anchor');
    await expect(anchor).toBeVisible();
    const nativePet = await app.browserWindow(pet);
    await nativePet.evaluate(win => {
      const shape = win.setShape.bind(win);
      win.setShape = (rects: Electron.Rectangle[]) => { Reflect.set(win, 'shortcutShape', rects); shape(rects); };
    });
    // Feed only a generated stream and simulated activity into this isolated window.
    await pet.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.getContext('2d')!.fillRect(0, 0, 16, 16);
        return canvas.captureStream(1);
      };
    });
    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => ({ ok: true, presence: Reflect.get(ipcMain, 'petIsRecording')
        ? { cycle: 2, capture: 'video', vision: true, thinking: false }
        : { cycle: 1, capture: 'screen', vision: true, thinking: false, screenshot: 'capturing' } }));
    }, BOT_MEDIA_CHANNEL);
    const shortcuts = pet.locator('.bot-pet-shortcuts');
    const controls = pet.getByRole('region', { name: '陪伴设置', exact: true });
    const picker = controls.getByRole('combobox', { name: '陪伴方式' });
    const settings = shortcuts.getByRole('button', { name: '陪伴设置' });
    const input = pet.locator('.bot-call-input-group');
    const buttons = pet.locator('.bot-pet-shortcuts > button, .bot-presence-badge, .bot-call-compact-anchor');
    await openDesktopShortcuts(pet);
    await expect(shortcuts.getByRole('button')).toHaveCount(6);
    await expect(shortcuts.getByRole('button', { name: '查看消息' })).toBeDisabled();
    await anchor.click();
    await expect(shortcuts).toHaveCount(0);
    await expect(input).toBeHidden();
    await openDesktopShortcuts(pet);
    const mute = shortcuts.getByRole('button', { name: '伙伴语音静音' });
    const muted = await mute.getAttribute('aria-pressed');
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', String(muted !== 'true'));
    await settings.click();
    await expect(input).toBeHidden();
    await expect(picker).toHaveText('朝夕相伴');
    await picker.click();
    await expect(controls.getByRole('option')).toHaveText(['朝夕相伴', '此刻同频']);
    await pet.screenshot({ path: 'artifacts/companion-pet/picker.png', omitBackground: true });
    await controls.getByRole('option', { name: '此刻同频' }).click();
    await expect(picker).toHaveText('此刻同频');
    await picker.press('ArrowUp');
    await picker.press('Escape');
    await expect(picker).toHaveAttribute('aria-expanded', 'false');
    await expect(picker).toHaveText('此刻同频');
    await picker.press('ArrowUp');
    await picker.press('Enter');
    await expect(picker).toHaveText('朝夕相伴');
    await choosePresenceMode(controls, 'live');
    await controls.getByRole('button', { name: '收起陪伴设置' }).click();
    await openDesktopShortcuts(pet);
    await settings.click();
    await expect(picker).toHaveText('此刻同频');
    await picker.press('Escape');
    await expect(controls).toBeHidden();
    await openDesktopShortcuts(pet);
    await shortcuts.getByRole('button', { name: '开始陪伴' }).click();
    const badge = pet.locator('.bot-presence-badge');
    await expect(badge.locator('[data-activity=capturing]')).toBeVisible();
    await expect(input).toBeHidden();
    await anchor.click();
    await expect(shortcuts).toHaveCount(0);
    const location = await badge.boundingBox();
    await openDesktopShortcuts(pet);
    await expect(badge).toBeVisible();
    expect(await badge.boundingBox()).toEqual(location);
    const checkTargets = async (live = true) => {
      const targets = await buttons.evaluateAll(nodes => {
        const rects = nodes.map(node => node.getBoundingClientRect());
        const avatar = document.querySelector('.bot-call-compact-anchor')!.getBoundingClientRect();
        return rects.map((r, i) => {
          const x = r.x + r.width / 2, y = r.y + r.height / 2;
          return { x: x / innerWidth, y: y / innerHeight,
            radius: nodes[i]!.matches('.bot-pet-shortcuts > button')
              ? Math.hypot(x - avatar.x - avatar.width / 2, y - avatar.y - avatar.height / 2) : 0,
            fits: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
            clear: nodes[i]!.contains(document.elementFromPoint(x, y)) && rects.every((b, j) =>
              i === j || Math.hypot(x - b.x - b.width / 2, y - b.y - b.height / 2) >= (r.width + b.width) / 2 + 2) };
        });
      });
      expect(targets).toHaveLength(live ? 8 : 7);
      expect(targets.every(t => t.fits && t.clear), JSON.stringify(targets)).toBe(true);
      const layout = await pet.locator('html').getAttribute('data-call-pet-shortcuts') ?? 'corner';
      const radii = targets.filter(t => t.radius).map(t => Math.round(t.radius));
      expect(radii).toHaveLength(6);
      if (layout === 'corner') {
        expect(Math.min(...radii)).toBeLessThanOrEqual(55);
        expect(Math.max(...radii)).toBeLessThanOrEqual(95);
      } else {
        expect(new Set(radii).size).toBe(1);
        expect(radii[0]).toBeLessThanOrEqual(layout === 'ring' ? 55 : 78);
      }
      const orb = (await anchor.boundingBox())!;
      await expect.poll(() => nativePet.evaluate((win, { points, orb }) => {
        const rects = Reflect.get(win, 'shortcutShape') as Electron.Rectangle[] | undefined;
        const { width, height } = win.getContentBounds();
        const contains = (x: number, y: number) => rects?.some(r =>
          x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);
        const cx = orb.x + orb.width / 2, cy = orb.y + orb.height / 2;
        return points.every(({ x, y }) => contains(x * width, y * height))
          && points.some(({ x, y, radius }) => radius && !contains((cx + x * width) / 2, (cy + y * height) / 2));
      }, { points: targets, orb })).toBe(true);
    };
    await checkTargets();
    await app.evaluate(({ ipcMain }) => Reflect.set(ipcMain, 'petIsRecording', true));
    await expect(badge.locator('[data-activity=recording]')).toBeVisible();
    expect(await badge.boundingBox()).toEqual(location);
    await expect(shortcuts.getByRole('button')).toHaveCount(6);
    await captureDesktopShortcuts(pet, 'shortcuts');
    for (const [side, edge, layout] of [
      ['left', 'top', 'corner'], ['left', 'bottom', 'vertical'], ['right', 'top', 'horizontal'],
      ['right', 'bottom', 'ring'], ['right', 'top', 'corner'], ['left', 'bottom', 'corner'], ['right', 'bottom', 'corner'],
    ] as const) {
      const avatar = (await anchor.boundingBox())!;
      const drag = await app.evaluate(({ BrowserWindow, screen }, { id, avatar, side, edge, layout }) => {
        const bounds = BrowserWindow.fromId(id)!.getContentBounds();
        const { workArea } = screen.getDisplayMatching(bounds);
        const x = layout === 'ring' || layout === 'horizontal' ? 0.6 * workArea.width : side === 'left' ? 2 : workArea.width - 2;
        const y = layout === 'ring' || layout === 'vertical' ? 0.6 * workArea.height : edge === 'top' ? 2 : workArea.height - 2;
        return { start: { x: bounds.x + avatar.x + avatar.width / 2, y: bounds.y + avatar.y + avatar.height / 2 },
          end: { x: workArea.x + x, y: workArea.y + y } };
      }, { id: await nativePet.evaluate(win => win.id), avatar, side, edge, layout });
      await page.evaluate(({ start, end }) => {
        const { companionCallPet } = Reflect.get(window, 'worldlinebox') as { companionCallPet: CallPetApi };
        companionCallPet.command({ type: 'drag-start', ...start });
        companionCallPet.command({ type: 'drag-move', ...end });
        companionCallPet.command('drag-end');
      }, drag);
      await expect(pet.locator('html')).toHaveAttribute('data-call-pet-side', side);
      await expect(pet.locator('html')).toHaveAttribute('data-call-pet-edge', edge);
      await expect(pet.locator('html')).toHaveAttribute('data-call-pet-shortcuts', layout);
      await checkTargets();
      if (layout !== 'corner') {
        const placed = (await anchor.boundingBox())!;
        const bounds = await nativePet.evaluate(win => win.getContentBounds());
        if (layout !== 'vertical') expect(Math.abs(bounds.x + placed.x + placed.width / 2 - drag.end.x)).toBeLessThanOrEqual(2);
        if (layout !== 'horizontal') expect(Math.abs(bounds.y + placed.y + placed.height / 2 - drag.end.y)).toBeLessThanOrEqual(2);
        await captureDesktopShortcuts(pet, 'shortcuts-' + layout);
        await expandDesktopInput(pet);
        expect(await anchor.boundingBox()).toEqual(placed);
        expect(await input.locator('button:visible,textarea:visible').evaluateAll(nodes => nodes.length > 0 && nodes.every(node => {
          const r = node.getBoundingClientRect();
          return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
        }))).toBe(true);
        await openDesktopShortcuts(pet);
      }
    }
    await badge.click();
    await expect(controls).toBeVisible();
    await expect(shortcuts).toHaveCount(0);
    await expect(input).toBeHidden();
    await choosePresenceMode(controls, 'daily');
    await expect(picker).toBeEnabled();
    await controls.getByRole('button', { name: '收起陪伴设置' }).click();
    await openDesktopShortcuts(pet);
    await checkTargets();
    await shortcuts.getByRole('button', { name: '结束陪伴' }).click();
    await expect(badge).toHaveCount(0);
    await checkTargets(false);
    await captureDesktopShortcuts(pet, 'shortcuts-idle');
    await expect(mute).toHaveAttribute('aria-pressed', String(muted !== 'true'));
    await mute.click();
    await expandDesktopInput(pet);
    await expect(pet.getByRole('button', { name: '更多桌面功能' })).toHaveCount(0);
    await expect(pet.getByRole('button', { name: '伙伴语音静音' })).toHaveAttribute('aria-pressed', muted!);
  } finally {
    await app.close();
    removeOwnedDirectorySync(profile);
  }
});

test('desktop pet bounds long companion errors and keeps the diagnostics reachable', async () => {
  test.skip(process.platform !== 'win32', 'Windows desktop pet');
  test.setTimeout(90_000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-pet-error-'));
  const app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
  }) });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="companions"]').click();
    const call = page.getByRole('button', { name: '拨打伙伴电话', exact: true });
    await expect(call).toBeDisabled();
    await enableCallVisualFixture(app, page);
    await page.locator('.bot-sidebar-tabs').getByRole('tab', { name: /通讯录/u }).click();
    await page.locator('.bot-contact').filter({ has: page.getByText('GPT', { exact: true }) }).click();
    const opening = app.waitForEvent('window');
    await page.getByRole('button', { name: '打开悬浮球', exact: true }).click();
    const pet = await opening;
    const anchor = pet.locator('.bot-call-compact-anchor');
    await expect(anchor).toBeVisible();
    const nativePet = await app.browserWindow(pet);
    await expect.poll(() => nativePet.evaluate(win => win.isVisible())).toBe(true);
    const avatar = (await anchor.boundingBox())!;
    const drag = await app.evaluate(({ BrowserWindow, screen }, { id, x, y }) => {
      const bounds = BrowserWindow.fromId(id)!.getContentBounds();
      const { workArea } = screen.getDisplayMatching(bounds);
      return { start: { x: bounds.x + x, y: bounds.y + y },
        end: { x: workArea.x + 2, y: workArea.y + workArea.height - 2 } };
    }, { id: await nativePet.evaluate(win => win.id), x: avatar.x + avatar.width / 2, y: avatar.y + avatar.height / 2 });
    await page.evaluate(({ start, end }) => {
      const { companionCallPet } = Reflect.get(window, 'worldlinebox') as { companionCallPet: CallPetApi };
      companionCallPet.command({ type: 'drag-start', ...start });
      companionCallPet.command({ type: 'drag-move', ...end });
      companionCallPet.command('drag-end');
    }, drag);
    await expect(pet.locator('html')).toHaveAttribute('data-call-pet-side', 'left');
    await expect(pet.locator('html')).toHaveAttribute('data-call-pet-edge', 'bottom');
    const rawError = `Provider response failed\n${'UnbrokenProviderOutput'.repeat(120)}\n${'Nested diagnostic detail\n'.repeat(120)}END`;
    await pet.evaluate(() => {
      navigator.mediaDevices.getDisplayMedia = async () => {
        const canvas = document.createElement('canvas');
        canvas.getContext('2d')!.fillRect(0, 0, 16, 16);
        return canvas.captureStream(1);
      };
    });
    await app.evaluate(({ ipcMain }, { channel, error }) => {
      const presence: BotPresenceStatus = { cycle: 1, capture: 'screen', vision: true, thinking: false, error };
      let started = false;
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, (_event, input: { type: string }) => {
        if (input.type === 'desktop.presence.start') {
          if (started) return { ok: false, error: 'LlmError: Request timed out. (UND_ERR_CONNECT_TIMEOUT)' };
          started = true;
        }
        return { ok: true, presence };
      });
    }, { channel: BOT_MEDIA_CHANNEL, error: rawError });
    const controls = pet.getByRole('region', { name: '陪伴设置' });
    const startPresence = async () => {
      await openDesktopShortcuts(pet);
      await pet.getByRole('button', { name: '陪伴设置', exact: true }).click();
      await expect(pet.getByRole('combobox', { name: '陪伴方式', exact: true })).toHaveText('朝夕相伴');
      await pet.getByRole('button', { name: '开始陪伴', exact: true }).click();
    };
    const error = pet.locator('.bot-presence-error, .bot-presence-settings > [role=alert]');
    const status = pet.locator('.bot-call-status-row .bot-presence-status');
    await startPresence();
    await expect(error).toHaveCount(0);
    await status.getByRole('button', { name: '查看陪伴异常' }).click();
    await expect(controls.getByRole('button', { name: '暂停陪伴' })).toBeVisible();
    const preview = error.locator('.bot-error-notice > p');
    await expect(preview).toHaveCSS('-webkit-line-clamp', '2');
    expect(await preview.evaluate(node => node.scrollHeight > node.clientHeight && node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await error.evaluate(node => {
      const box = node.getBoundingClientRect();
      const status = node.ownerDocument.querySelector('.bot-presence-status')!.getBoundingClientRect();
      return { fits: box.width <= 340 && box.top >= 0 && box.left >= 0 && box.right <= innerWidth, aboveStatus: box.bottom <= status.top };
    })).toEqual({ fits: true, aboveStatus: true });
    await error.getByRole('button', { name: '查看当前实例日志' }).click();
    const logs = pet.getByRole('dialog', { name: '实例日志', exact: true });
    await expect(logs).toBeVisible();
    await logs.getByRole('button', { name: '关闭', exact: true }).click();
    await error.getByRole('button', { name: '错误详情' }).click();
    const detail = pet.getByRole('dialog', { name: '错误详情', exact: true });
    await expect(detail.locator('pre')).toHaveJSProperty('textContent', rawError);
    expect(await detail.evaluate(node => {
      const box = node.getBoundingClientRect();
      const pre = node.querySelector('pre')!;
      return box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth
        && pre.scrollHeight > pre.clientHeight && pre.scrollWidth <= pre.clientWidth;
    })).toBe(true);
    await detail.getByRole('button', { name: '关闭', exact: true }).click();
    await controls.getByRole('button', { name: '结束陪伴' }).click();
    await expect(error).toHaveCount(0);
    await controls.getByRole('button', { name: '收起陪伴设置' }).click();
    await startPresence();
    await expect(error.getByRole('alert')).toContainText('模型请求超时');
    await expect(status).toHaveCount(0);
    await error.getByRole('button', { name: '关闭错误提示' }).click();
    await expect(error).toHaveCount(0);
  } finally {
    await app.close();
    removeOwnedDirectorySync(profile);
  }
});
