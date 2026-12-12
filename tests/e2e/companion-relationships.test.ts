import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import type { WorldlineBoxBotApi } from '../../src/shared/companion-bot';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

test('directory organizes groups and contacts without replacing the conversation or the companion’s own relationships', async () => {
  const info = test.info();
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-directory-'));
  const app = await electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1',
      WORLDLINEBOX_E2E_USER_DATA_PATH: profile,
      WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
      WORLDLINEBOX_E2E_PERF_OFFSCREEN: '1',
      WORLDLINEBOX_E2E_DSH_SILENT: '1',
    }),
  });
  try {
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(profile);
    const page = await app.firstWindow(),
      win = await app.browserWindow(page);
    await win.evaluate((w) => {
      if (!w.webContents.isOffscreen()) throw Error('Expected offscreen test.');
      w.on('show', () => w.hide());
      w.hide();
      w.setMinimumSize(0, 0);
      w.setSize(1440, 932);
      w.webContents.setBackgroundThrottling(false);
    });
    const capture = async (name: string) => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      });
      await page.screenshot({ path: info.outputPath('directory-' + name + '.png') });
    };
    const sidebar = page.locator('.bot-sidebar');
    const directory = sidebar.getByRole('tab', { name: '通讯录' });
    const group = (name: string) => sidebar.locator('section[aria-label="' + name + '"]');
    const contact = sidebar.locator('.bot-contact-row .bot-contact').filter({ hasText: '大肥鱼' }).first();
    const header = page.locator('.bot-chat-header h2');
    await page.locator('[data-application-module="companions"]').click();
    await expect(header).toHaveText('大肥鱼');
    await page.getByRole('button', { name: '稍后设置', exact: true }).click();
    const created = await page.evaluate(async () => {
      const api = (Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi }).companionBot;
      return api.request({
        type: 'conversation.create',
        kind: 'group',
        title: '周末读书会',
        memberIds: ['builtin-dafeiyu', 'claude'],
      });
    });
    expect(created.ok).toBe(true);
    await expect(sidebar.getByRole('tab', { name: '消息' })).toHaveAttribute('aria-selected', 'true');
    await directory.click();
    await group('群聊').locator('.bot-directory-title').click();
    await sidebar.getByRole('button', { name: '管理群聊 · 周末读书会' }).click();
    await expect(page.locator('.bot-group-members')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(header).toHaveText('大肥鱼');
    await sidebar.getByRole('button', { name: '添加', exact: true }).click();
    await page.getByRole('menuitem', { name: '新建分组' }).click();
    const edit = page.getByRole('dialog');
    await edit.getByRole('textbox').fill('一起读书');
    await edit.getByRole('button', { name: '保存' }).click();
    await expect(group('一起读书')).toBeVisible();
    await contact.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '移动到分组' }).click();
    await page.getByRole('menuitem', { name: '一起读书' }).click();
    await expect(group('一起读书').locator('.bot-contact')).toHaveCount(1);
    await sidebar.getByRole('button', { name: '管理分组 · 一起读书' }).click();
    await page.getByRole('menuitem', { name: '重命名分组' }).click();
    await edit.getByRole('textbox').fill('读书搭子');
    await edit.getByRole('button', { name: '保存' }).click();
    await expect(group('读书搭子')).toContainText('大肥鱼');
    await expect(header).toHaveText('大肥鱼');
    await capture('overview');
    await page.reload();
    await page.locator('[data-application-module="companions"]').click();
    await page.getByRole('button', { name: '稍后设置', exact: true }).click();
    await directory.click();
    const selectedAfterReload = await header.innerText();
    await expect(group('读书搭子')).toContainText('大肥鱼');
    await contact.click({ button: 'right' });
    await page.getByRole('menuitem', { name: '社会关系' }).click();
    const panel = page.locator('.bot-relationships');
    await expect(panel.locator('.bot-relationship-group')).toContainText('读书搭子');
    await expect(panel.locator('.bot-relationship-current')).toContainText('Claude');
    const assertAlignment = async () => {
      const row = panel.locator('.bot-relationship-current li').filter({ hasText: 'Claude' });
      await expect(row).toContainText('初始设定');
      expect(
        await row.evaluate((el) => {
          const positions = Array.from(el.children, (node) => node.getBoundingClientRect()).map(
            (r) => r.top + r.height / 2,
          );
          return Math.max(...positions) - Math.min(...positions);
        }),
      ).toBeLessThan(2);
    };
    await assertAlignment();
    await capture('card');
    const changed = await page.evaluate(async () => {
      const api = (Reflect.get(window, 'worldlinebox') as { companionBot: WorldlineBoxBotApi }).companionBot;
      const group = (await api.request({ type: 'state' })).snapshot!.contactGroups!.find((g) => g.name === '读书搭子')!;
      return (await api.request({ type: 'contacts.rename', id: group.id, name: '书友' })).ok;
    });
    expect(changed).toBe(true);
    await expect(panel.locator('.bot-relationship-group')).toContainText('书友');
    await win.evaluate((w) => w.setSize(760, 760));
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(760);
    await expect(panel).toBeVisible();
    await assertAlignment();
    expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await capture('compact');
    await win.evaluate((w) => w.setSize(1440, 932));
    await edit.getByRole('button', { name: '关闭', exact: true }).click();
    await sidebar.getByRole('button', { name: '管理分组 · 书友' }).click();
    await page.getByRole('menuitem', { name: '删除分组' }).click();
    await edit.getByRole('button', { name: '删除分组' }).click();
    await expect(group('未分组')).toContainText('大肥鱼');
    await expect(group('书友')).toHaveCount(0);
    await expect(header).toHaveText(selectedAfterReload);
    await win.dispose();
  } finally {
    await app.close();
    if (path.dirname(profile) === path.resolve(tmpdir()) && path.basename(profile).startsWith('wlb-directory-'))
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
