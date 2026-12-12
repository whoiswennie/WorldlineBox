import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

test('private growth review survives an app restart without creating a scheduled task', async () => {
  test.setTimeout(90000);
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-growth-review-'));
  try {
    for (const restarted of [false, true]) {
      const app = await electron.launch({
        ...resolveElectronLaunchOptions(),
        env: electronLaunchEnv({
          ...process.env, WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
        }),
      });
      try {
        const page = await app.firstWindow();
        await page.locator('[data-application-module="companions"]').click();
        await page.getByRole('button', { name: '稍后设置', exact: true }).click();
        await page.getByRole('button', { name: '角色卡', exact: true }).click();
        const card = page.getByRole('dialog', { name: /角色卡/ });
        await card.getByRole('button', { name: '日程', exact: true }).click();
        const toggle = card.getByRole('switch', { name: '成长回顾', exact: true });
        const period = card.getByLabel('成长回顾最短间隔', { exact: true });
        await expect(toggle).toBeEnabled();
        if (!restarted) {
          await expect(toggle).not.toBeChecked();
          await toggle.check();
          await expect(period).toHaveValue('6');
          await period.selectOption('12');
        }
        await expect(toggle).toBeChecked();
        await expect(period).toHaveValue('12');
        await expect(period).toBeEnabled();
        await expect(card.locator('.bot-schedule-reflection')).toContainText('0 段经历');
        await expect(card.locator('.bot-schedule-empty')).toContainText('还没有日程');
        if (restarted) {
          await toggle.uncheck();
          await expect(period).toHaveCount(0);
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
