import { expect, it } from 'vitest';
import { createBotNativeHost } from '../fixtures/bot-native-host';

const program = process.env.WORLDLINEBOX_BOT_DSH_PROGRAM;
const executablePath = process.env.WORLDLINEBOX_WORKBENCH_CHROMIUM;

// Exercise the shipped Web UI and companion preset in a disposable profile.
// Tool discovery requires neither a model nor permission to control an app.
it.runIf(process.platform === 'win32' && !!program && !!executablePath)(
  'exposes Computer Use to the shared host only while its built-in switch is on', async () => {
    const { chromium } = await import('playwright');
    const native = await createBotNativeHost(program!);
    try {
      const { instances, instance } = native;
      const client = await instances.ensureHost(instance.id);
      const available = async () => {
        const result = await client.request<{ detail: { available: boolean } }>('/capabilities', {
          sessionId: 'computer-use-check', cwd: instance.workspacePath, companion: true,
          query: { kind: 'tool', name: 'cua_run_code' },
        });
        return result.detail.available;
      };
      const enabledByDefault = await available();
      expect(await available()).toBe(enabledByDefault);
      const browser = await chromium.launch({ executablePath });
      try {
        const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 900 } });
        await page.goto(instances.getUrl(instance.id)!);
        // Some bundled workbenches have already completed onboarding.
        for (const [title, button] of [['预览版说明','继续'],['开始使用','关闭']] as const) {
          const prompt = page.getByRole('dialog', {name:title}).getByRole('button', {name:button});
          await page.addLocatorHandler(prompt, () => prompt.click());
        }
        await page.getByRole('button', { name: '插件', exact: true }).click();
        const card = page.locator('[data-plugin-item="ui-cua"]');
        await card.getByRole('button', { name: '自动电脑操作', exact: true }).click();
        const toggle = page.locator('[data-plugin-item-detail="ui-cua"]').getByRole('switch', { name: '启用自动电脑操作', exact: true });
        await toggle.waitFor();
        expect(await toggle.isChecked()).toBe(enabledByDefault);
        if (enabledByDefault) {
          await toggle.click();
          await expect.poll(available, { timeout: 30000 }).toBe(false);
          await expect.poll(() => toggle.isChecked(), { timeout: 15000 }).toBe(false);
        }
        await toggle.click();
        await expect.poll(available, { timeout: 30000 }).toBe(true);
        await expect.poll(() => toggle.isChecked(), { timeout: 15000 }).toBe(true);
        const later = page.getByRole('dialog').getByRole('button', { name: '稍后', exact: true });
        await page.addLocatorHandler(later, () => later.click());
        const settings = page.locator('[data-cua-settings][aria-busy="false"]');
        await settings.waitFor();
        expect(await settings.getByRole('alert').allTextContents()).toEqual([]);
        await toggle.click();
        await expect.poll(available, { timeout: 30000 }).toBe(false);
        await expect.poll(() => toggle.isChecked(), { timeout: 15000 }).toBe(false);
      } finally { await browser.close(); }
    } finally { await native.close(); }
  }, 240000,
);
