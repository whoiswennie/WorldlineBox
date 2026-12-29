import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import type { DshLauncherRequest, DshRuntime, WorldlineBoxDshLauncherApi } from '../../src/shared/dsh-launcher';
import { seedNativeRuntime, selectNativeRuntime } from './fixtures/dsh-native-runtime';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

test('the shared DSH workbench loads before opening, survives close and is torn down with its Host', async () => {
  test.setTimeout(420000);
  const manager = process.env.WORLDLINEBOX_DSH_STARTUP_MANAGER;
  test.skip(process.platform !== 'win32' || !manager, 'Requires an isolated, sealed Windows DSH runtime.');
  const runtimes: DshRuntime[] = JSON.parse(await readFile(path.join(manager!, 'runtimes.json'), 'utf8'));
  const runtime = selectNativeRuntime(runtimes, []);
  if (!runtime) throw Error('Missing bundled DSH runtime fixture');
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-workbench-standby-'));
  const profile = path.join(root, 'profile');
  let application: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await seedNativeRuntime(manager!, runtime, profile);
    const host = application = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_HIDE_WINDOW: '1',
      WORLDLINEBOX_E2E_DSH_SILENT: '0',
    }) });
    const main = await host.firstWindow();
    await expect(main.locator('[data-application-module="launcher"]').or(main.locator('[data-dsh-launcher]')).first()).toBeVisible({ timeout: 60000 });
    // Exercise actual OS show/close events without taking over the user's desktop.
    await host.evaluate(({ app }) => {
      app.on('browser-window-created', (_event, window) => {
        window.setOpacity(0); window.setFocusable(false); window.setSkipTaskbar(true);
      });
    });
    const request = (input: DshLauncherRequest) => main.evaluate(input =>
      (Reflect.get(window, 'worldlinebox') as { dshLauncher: WorldlineBoxDshLauncherApi }).dshLauncher.request(input), input);
    const state = async () => {
      const result = await request({ type: 'state' });
      if (!result.ok || !result.state) throw Error(result.ok ? 'Missing launcher state' : result.error);
      return result.state;
    };
    async function complete(input: DshLauncherRequest) {
      const result = await request(input);
      if (!result.ok || !result.operationId) throw Error(result.ok ? 'Expected a launcher operation' : result.error);
      const operation = async () => (await state()).operations.find(row => row.id === result.operationId);
      await expect.poll(async () => (await operation())?.status, { timeout: 120000 }).not.toBe('running');
      const finished = await operation();
      expect(finished?.status, finished?.error).toBe('succeeded');
    }
    await complete({ type: 'instance.create', name: '工作台待机测试', runtimeId: runtime.id });
    const instance = (await state()).instances.find(row => row.isDefault)!;
    const workbench = () => host.evaluate(({ BrowserWindow, session }, partition) => {
      const windows = BrowserWindow.getAllWindows().filter(win => win.webContents.session === session.fromPartition(partition));
      return windows.map(win => ({ id: win.id, visible: win.isVisible(), muted: win.webContents.isAudioMuted() }));
    }, instance.browserPartition);
    await expect.poll(workbench, { timeout: 120000 }).toEqual([{ id: expect.any(Number), visible: false, muted: true }]);
    const id = (await workbench())[0]!.id;
    const port = (await state()).instances[0]!.port;
    const currentPage = () => host.windows().find(candidate => candidate.url().startsWith(`http://127.0.0.1:${port}/`));
    await expect.poll(() => !!currentPage(), { timeout: 30000 }).toBe(true);
    const native = currentPage()!;
    await native.waitForFunction(() => performance.getEntriesByType('resource').some(item => new URL(item.name).pathname === '/api/session/list')
      && !document.querySelector('[data-wlb-workbench-loading]'), undefined, { polling: 100, timeout: 60000 });
    // Playwright enables Chromium focus emulation. The native window owns
    // actual visibility, including after the background client has loaded.
    expect(await workbench()).toEqual([{ id, visible: false, muted: true }]);
    expect(await native.evaluate(() => 'worldlinebox' in window)).toBe(false);
    const started = await native.evaluate(() => performance.timeOrigin);
    const instanceId = instance.id, pid = (await state()).instances[0]!.pid;
    const companion = await main.evaluate(async () => {
      const state = await (Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi }).companionBot.request({ type: 'state' });
      const actor = state.snapshot?.companions[0];
      if (!actor) throw Error(state.error ?? 'No seeded companion');
      return { companionId: actor.id, name: actor.name };
    });
    for (const action of [{ type: 'instance.open', instanceId }, { type: 'companion.environment.open', ...companion }] as const) {
      await complete(action);
      expect(await workbench()).toEqual([{ id, visible: true, muted: false }]);
      expect(await native.evaluate(() => performance.timeOrigin)).toBe(started);
      expect((await state()).instances[0]!.pid).toBe(pid);
      await host.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)!.close(), id);
      await expect.poll(workbench).toEqual([{ id, visible: false, muted: true }]);
    }
    await complete({ type: 'instance.stop', instanceId });
    await expect.poll(workbench).toEqual([]);
    expect((await state()).instances[0]!.status).toBe('stopped');
  } finally {
    await application?.close();
    if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('wlb-workbench-standby-')) {
      await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    }
  }
});
