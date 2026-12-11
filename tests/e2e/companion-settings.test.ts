import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';
import { electronLaunchEnv, preparePackagedCompanionLaunch, removeCompanionTestDirectory, resolveElectronLaunchOptions } from './electron-test-helpers';

// eslint-disable-next-line no-empty-pattern -- Electron owns the page.
test('unifies companion persona, profile, meeting preferences and concurrency in one character settings card', async ({}, testInfo) => {
  test.setTimeout(180000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-companion-settings-'));
  const databaseDir = path.join(profile, 'companion-bot-v2');
  await mkdir(databaseDir);
  const db = new DatabaseSync(path.join(databaseDir, 'bot.sqlite'));
  try {
    db.exec('CREATE TABLE bot_metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    const reminder = { id: 'personal', title: '给鱼缸换水', prompt: '提醒我给家里的鱼缸换水。', enabled: false, nextAt: 0, recurrence: { kind: 'daily', time: '09:00' } };
    const gameTasks = ['早上去公园', '下午荡秋千', '定时照顾小鱼'].map((title, index) => ({
      ...reminder, id: 'cabin-preset-' + index, title, prompt: '用小屋世界工具执行。', cabinWorld: true,
    }));
    db.prepare('INSERT INTO bot_metadata VALUES(?,?)').run('companion-schedule:builtin-dafeiyu', JSON.stringify({ enabled: false, items: [...gameTasks, reminder], presetsAdded: true }));
  } finally { db.close(); }
  const application = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_PERF_OFFSCREEN: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN' }) });
  const evidence = path.resolve('artifacts/companion-settings'); await mkdir(evidence, { recursive: true });
  try {
    await preparePackagedCompanionLaunch(application, profile);
    const page = await application.firstWindow();
    const main=await application.browserWindow(page); const mainId=await main.evaluate(window=>window.id);await main.dispose();
    const identity = await application.evaluate(({ app, BrowserWindow }, {expected,mainId}) => {
      Reflect.set(globalThis,'__settingsFixtureMain',mainId);
      if (app.getPath('userData') !== expected) throw Error('Companion settings must use the isolated profile.');
      const window = BrowserWindow.fromId(Reflect.get(globalThis,'__settingsFixtureMain') as number)!;
      if (!window.webContents.isOffscreen()) throw Error('Companion settings screenshots must render offscreen.');
      window.on('show', () => window.hide()); window.hide(); window.setMinimumSize(0, 0); window.setSize(1440, 960); window.webContents.setBackgroundThrottling(false);
      const frames = { paints: 0 }; Reflect.set(globalThis, '__companionSettingsFrames', frames); window.webContents.on('paint', () => { frames.paints++; });
      return { appPath: app.getAppPath(), packaged: app.isPackaged, profile: app.getPath('userData') };
    }, {expected:profile,mainId});
    const revealSettings = async () => {
      await expect(page.locator('.bot-chat-header h2')).toBeVisible();
      await enableCallVisualFixture(application,page);
      await expect(page.getByRole('dialog',{name:'连接共享 DSH'})).toHaveCount(0);
    };
    await page.locator('[data-application-module="dsh"]').click();
    await expect(page.locator('.launcher-app-item')).toHaveText(['DeepSeek Harness伙伴执行环境']);
    await page.locator('[data-application-module="companions"]').click();
    await revealSettings();
    const apps = page.locator('.bot-apps-trigger');
    await apps.click();
    await expect(page.locator('.bot-app-choice .bot-app-name')).toHaveText(['浏览器', '资产库', '音乐', '视频']);
    await apps.click();
    await expect(page.locator('.bot-chat-header h2')).toHaveText('大肥鱼');
    const before = await page.evaluate(() => (Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi }).companionBot.request({ type: 'state' }));
    expect(before.snapshot?.companions.find(person => person.id === 'builtin-dafeiyu')?.workerConcurrency).toBe(5);
    const otherBefore = before.snapshot?.companions.find(person => person.id === 'gpt');
    await page.locator('.bot-chat-header').getByRole('button', { name: '角色卡', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /角色卡 · 大肥鱼/u }), navigation = dialog.locator('.bot-editor-tabs');
    await expect(dialog).toBeVisible();
    const persona = dialog.getByRole('textbox', { name: '人格与相处方式', exact: true });
    await dialog.getByRole('button',{name:'人格模板',exact:true}).click();
    await expect(persona).not.toHaveValue('');
    const originalPersona = await persona.inputValue(), draft = originalPersona + '\n设置切区验收：保留未保存的这行草稿。';
    await persona.fill(draft);
    await dialog.getByRole('button',{name:'基本资料',exact:true}).click();
    await expect(dialog.getByRole('button', {name:'保存资料'})).toHaveCount(0);
    await dialog.locator('input[name=name]').fill('大肥鱼 · 星海');
    await navigation.getByRole('button',{name:'设置',exact:true}).click();
    await expect(dialog.getByRole('spinbutton', { name: '同时执行的任务数' })).toHaveValue('5');
    const workspacePath = dialog.locator('.bot-location-directory output');
    await expect(workspacePath).toBeHidden();
    await dialog.getByText('完整路径',{exact:true}).click();
    await expect(workspacePath).toBeVisible();
    await expect(workspacePath).toContainText('workspaces');
    await dialog.getByRole('button',{name:'减少任务数',exact:true}).click();
    await expect(dialog.getByRole('spinbutton',{name:'同时执行的任务数'})).toHaveValue('4');
    await dialog.getByRole('button',{name:'增加任务数',exact:true}).click();
    await expect(dialog.getByRole('button',{name:'保存并发设置',exact:true})).toHaveCount(0);
    await dialog.getByRole('spinbutton', { name: '同时执行的任务数' }).fill('8');
    await navigation.getByRole('button', { name: '日程', exact: true }).click();
    const rows = dialog.locator('.bot-schedule-item');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('给鱼缸换水');
    await dialog.getByRole('button', { name: '新增日程', exact: true }).click();
    const form = dialog.locator('.bot-schedule-form');
    await form.getByLabel('名称', { exact: true }).fill('回顾今日笔记');
    await form.getByLabel('任务提示词', { exact: true }).fill('总结今日笔记。');
    await form.getByRole('button', { name: '保存', exact: true }).click();
    await expect(rows.filter({ hasText: '回顾今日笔记' })).toBeVisible();
    await navigation.getByRole('button', { name: '角色', exact: true }).click();
    await dialog.getByRole('button',{name:'人格模板',exact:true}).click(); await expect(persona).toHaveValue(draft);
    await dialog.getByRole('button',{name:'基本资料',exact:true}).click();
    await dialog.locator('.bot-editor-basics').getByRole('button', { name: '保存资料', exact: true }).click();
    await expect(dialog.locator('.bot-sheet-heading [role=status]')).toHaveText('资料已保存');
    await navigation.getByRole('button',{name:'设置',exact:true}).click();
    await dialog.getByRole('button',{name:'保存并发设置',exact:true}).click();
    await expect(dialog.getByText('并发设置已保存',{exact:true})).toBeVisible();
    await navigation.getByRole('button',{name:'角色',exact:true}).click();
    const saved = await page.evaluate(() => (Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi }).companionBot.request({ type: 'state' }));
    expect(saved.snapshot?.companions.find(person => person.id === 'builtin-dafeiyu')).toMatchObject({ name: '大肥鱼 · 星海', workerConcurrency: 8, persona: originalPersona });
    expect(saved.snapshot?.companions.find(person => person.id === 'gpt')).toEqual(otherBefore);
    await dialog.getByRole('button', { name: '形象与表演', exact: true }).click();
    await dialog.getByRole('checkbox', { name: '视线跟随鼠标' }).uncheck();
    await dialog.getByRole('button', { name: '进入会面', exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.getByRole('dialog', { name: '与大肥鱼 · 星海会面', exact: true }).getByRole('button', { name: '结束并关闭会面' }).click();
    await expect(dialog).toBeVisible(); await expect(dialog.getByRole('button', { name: '形象与表演' })).toHaveAttribute('aria-pressed', 'true');
    await dialog.getByRole('button', { name: '人格模板' }).click(); await expect(persona).toHaveValue(draft);
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.locator('.bot-chat-header').getByRole('button', { name: '能力', exact: true })).toHaveCount(0);
    await expect(page.locator('.bot-chat-header').getByRole('button', { name: '拨打伙伴电话', exact: true })).toBeVisible();
    await page.locator('.bot-chat-header').getByRole('button', { name: '角色卡', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(navigation.getByRole('button', { name: '能力档案', exact: true })).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await navigation.getByRole('button',{name:'设置',exact:true}).click(); await expect(dialog.getByRole('spinbutton', { name: '同时执行的任务数' })).toHaveValue('8');
    await navigation.getByRole('button',{name:'角色',exact:true}).click();
    await dialog.getByRole('button', { name: '形象与表演' }).click();
    await expect(dialog.getByRole('checkbox', { name: '视线跟随鼠标' })).not.toBeChecked();
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    const capture = async (filename: string) => {
      await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))); });
      const previous = await application.evaluate(({ BrowserWindow }) => { const paints = (Reflect.get(globalThis, '__companionSettingsFrames') as { paints: number }).paints; BrowserWindow.fromId(Reflect.get(globalThis,'__settingsFixtureMain') as number)!.webContents.invalidate(); return paints; });
      await page.screenshot();
      await expect.poll(() => application.evaluate(() => (Reflect.get(globalThis, '__companionSettingsFrames') as { paints: number }).paints)).toBeGreaterThan(previous);
      const png = await application.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.fromId(Reflect.get(globalThis,'__settingsFixtureMain') as number)!.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
      const file = testInfo.outputPath(filename); await writeFile(file, Buffer.from(png, 'base64')); await copyFile(file, path.join(evidence, filename));
      await testInfo.attach(filename, { path: file, contentType: 'image/png' });
    };
    const layouts: unknown[] = [];
    for (const [theme, width, height] of [['light', 1440, 960], ['dark', 1440, 960], ['dark', 850, 720]] as const) {
      await application.evaluate(({ BrowserWindow }, size) => BrowserWindow.fromId(Reflect.get(globalThis,'__settingsFixtureMain') as number)!.setSize(size.width, size.height), { width, height });
      await page.evaluate(theme => localStorage.setItem('worldlinebox.theme-prefs.v1', JSON.stringify({ version: 1, theme })), theme);
      await page.reload(); await page.locator('[data-application-module="companions"]').click(); await revealSettings(); await page.locator('.bot-chat-header').getByRole('button', { name: '角色卡', exact: true }).click();
      await expect(dialog).toBeVisible(); await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect.poll(() => dialog.locator('.bot-editor-header img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      for (const [section, label] of [['basics', '基本资料'], ['profile', '人格模板'], ['appearance', '形象与表演'], ['schedule', '日程'], ['settings','设置']] as const) {
        await dialog.getByRole('button', { name: label, exact: true }).click();
        const layout = await dialog.evaluate(element => {
          const panel = element.querySelector<HTMLElement>(':scope > .bot-editor-tabpanel:not([hidden])')!, tabs = element.querySelector<HTMLElement>('.bot-editor-tabs')!;
          const rect = element.getBoundingClientRect(), content = panel.getBoundingClientRect(), navigation = tabs.getBoundingClientRect();
          return { width: element.clientWidth, scrollWidth: element.scrollWidth, panelWidth: panel.clientWidth, panelScrollWidth: panel.scrollWidth,
            panelRight: content.right, right: rect.right, navigationBottom: navigation.bottom, contentTop: content.top, bottom: rect.bottom, panelBottom: content.bottom };
        });
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.width); expect(layout.panelScrollWidth).toBeLessThanOrEqual(layout.panelWidth + 1);
        expect(layout.panelRight).toBeLessThanOrEqual(layout.right); expect(layout.navigationBottom).toBeLessThanOrEqual(layout.contentTop + 1); expect(layout.panelBottom).toBeLessThanOrEqual(layout.bottom + 1);
        layouts.push({ theme, viewportWidth: width, section, ...layout }); await capture(`companion-settings-${section}-${theme}${width < 1000 ? '-narrow' : ''}.png`);
      }
      await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    }
    await writeFile(path.join(evidence, 'companion-settings-evidence.json'), JSON.stringify({ identity, layouts, actualMainIpc: true, profileAndConcurrencyPersisted: true, keptPersonaDraftAcrossSectionsAndMeeting: true, scopedLocalMeetingPreferences: true, oneSettingsShell: true, paidRequests: 0 }, null, 2));
  } finally { await application.close(); removeCompanionTestDirectory(profile); }
});
