import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { electronLaunchEnv, removeCompanionTestDirectory, resolveElectronLaunchOptions } from './electron-test-helpers';

// A new profile exercises the real shell and first-run UI without installing
// a runtime, contacting a model provider or changing the machine's settings.
for (const locale of ['zh-CN', 'en'] as const) {
  const zh = locale === 'zh-CN';
  test(`first-run shortcuts and network drafts stay usable in ${locale}`, async () => {
    test.setTimeout(60_000);
    const root = mkdtempSync(path.join(tmpdir(), 'worldlinebox-first-run-'));
    const app = await electron.launch({
      ...resolveElectronLaunchOptions(),
      env: electronLaunchEnv({
        WORLDLINEBOX_E2E: '1',
        WORLDLINEBOX_E2E_LOCALE: locale,
        WORLDLINEBOX_E2E_USER_DATA_PATH: path.join(root, 'profile'),
      }),
    });
    try {
      const page = await app.firstWindow();
      const native = await app.browserWindow(page);
      await native.evaluate(win => { win.unmaximize(); win.setContentSize(960, 640); });
      if (!zh) await page.emulateMedia({ colorScheme: 'dark' });
      const setup = page.locator('[data-dsh-setup]');
      await expect(setup.locator('[aria-current="step"]')).toBeVisible();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await setup.locator('li').last().getByRole('button').click();
      await expect(page.locator('#app-settings-page-ai')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.app-settings-dialog')).toHaveCount(0);

      await page.locator('[data-application-module="companions"]').click();
      await page.locator('.bot-binding-confirm').click();
      await expect(setup).toBeVisible();
      await page.locator('.application-navigation-settings').click();
      const search = page.locator('.app-settings-search-input');
      await search.fill(zh ? '代理' : 'proxy');
      await search.press('Enter');
      const network = page.locator('#app-settings-section-network button');
      await expect(network).toBeFocused();
      await network.click();
      await expect(page.locator('[data-proxy-mode][aria-pressed="true"]')).toHaveCount(1);
      const address = page.locator('.network-manual-address input');
      const previous = await address.inputValue();
      await address.fill('http://127.0.0.1:51789');
      await page.locator('.network-navigation button').last().click();
      await expect(page.locator('.network-navigation .network-unsaved')).toBeVisible();
      await page.locator('.network-navigation button').first().click();
      await expect(address).toHaveValue('http://127.0.0.1:51789');
      await page.locator('.network-edit-notice button').click();
      await expect(address).toHaveValue(previous);

      await page.locator('[data-application-module="browser"]').click();
      await expect(page.locator('.browser-start-search')).toBeVisible();
      await expect(page.locator('.browser-tab-select[aria-selected="true"]')).toHaveText(zh ? '新标签页' : 'New tab');
      const clipped = await page.locator('.application-navigation-item-label, .browser-start-search').evaluateAll(nodes =>
        nodes.filter(node => node.scrollWidth > node.clientWidth + 1).map(node => node.textContent));
      expect(clipped).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await app.close();
      removeCompanionTestDirectory(root);
    }
  });
}
