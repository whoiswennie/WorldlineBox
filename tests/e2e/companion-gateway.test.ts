import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { gatewayTestPort } from '../fixtures/companion-gateway-port';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { electronLaunchEnv, openAppSettingsDialog, resolveElectronLaunchOptions } from './electron-test-helpers';

test('companion gateway has independent settings and revocable credentials', async () => {
  test.setTimeout(90000);
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-gateway-ui-'));
  const app = await electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1', WORLDLINEBOX_DEVICE_E2E: '1', WORLDLINEBOX_E2E_HIDE_WINDOW: '1',
      WORLDLINEBOX_E2E_USER_DATA_PATH: root, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
    }),
  });
  try {
    const page = await app.firstWindow();
    const settings = await openAppSettingsDialog(app, page);
    await settings.getByRole('tab', { name: '伙伴网关' }).click();
    await expect(settings.getByText(/私聊历史、续聊、开关会话应用/)).toBeVisible();
    const enabled = settings.getByRole('switch', { name: '启用伙伴网关' });
    await expect(enabled).toBeEnabled();
    await expect(enabled).not.toBeChecked();
    // The user's real gateway may already own the default port.
    const port = await gatewayTestPort();
    await settings.getByText('端口设置', {exact:true}).click();
    await settings.locator('#gateway-port').fill(String(port));
    await settings.getByRole('button', {name:'应用', exact:true}).click();
    await expect(settings.getByRole('button', {name:'应用', exact:true})).toBeDisabled();
    await settings.getByText('端口设置', {exact:true}).click();
    await enabled.click();
    await expect(settings.getByText('运行中', { exact: true })).toBeVisible();
    await expect(settings.getByText(`http://127.0.0.1:${port}/mcp`, {exact:true})).toBeVisible();
    await expect(settings.getByRole('switch', { name: '允许局域网连接' })).not.toBeChecked();
    await app.evaluate(({clipboard}) => {
      clipboard.writeText = text => {
        const entry = JSON.parse(text).mcpServers['worldlinebox-companions'];
        if (!entry.url.endsWith('/mcp') || !entry.headers.Authorization.startsWith('Bearer ')) throw Error('Invalid config');
      };
    });
    await settings.getByRole('button', { name: '生成并复制 MCP JSON' }).click();
    await expect(settings.getByText(/已复制到剪贴板/)).toBeVisible();
    await expect(settings.getByRole('button', { name: '重新复制 JSON' })).toBeVisible();
    await settings.getByRole('button', {name:'备注', exact:true}).click();
    await settings.getByLabel('令牌备注').fill('本机研究助手');
    await settings.getByRole('button', {name:'保存', exact:true}).click();
    await expect(settings.getByText('本机研究助手', {exact:true})).toBeVisible();
    if (process.env.WLB_GATEWAY_SHOTS) {
      const window = await app.browserWindow(page);
      const png = await window.evaluate(async win => (await win.webContents.capturePage(undefined, {stayHidden:true,stayAwake:true})).toPNG().toString('base64'));
      await writeFile('.tools/companion-gateway.png', Buffer.from(png, 'base64'));
    }
    await settings.getByRole('button', { name: '删除令牌', exact: true }).click();
    await settings.getByRole('button', { name: '确认删除令牌' }).click();
    await expect(settings.getByRole('button', { name: '重新复制 JSON' })).toHaveCount(0);
    await enabled.click();
    await expect(settings.getByText('已停止', { exact: true })).toBeVisible();
    await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
    await expect(settings.getByRole('switch', { name: '启用 MCP 服务' })).not.toBeChecked();
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
