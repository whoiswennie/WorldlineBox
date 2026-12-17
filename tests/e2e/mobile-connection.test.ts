import { createHash, randomBytes } from 'node:crypto';
import { Client, utils } from 'ssh2';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';
import { electronLaunchEnv, openAppSettingsDialog, resolveElectronLaunchOptions } from './electron-test-helpers';

test('starts phone connections by default and remembers both switches across an app restart', async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-phone-ui-'));
  const launch = () => electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: root,
      WORLDLINEBOX_E2E_HIDE_WINDOW: '1', WORLDLINEBOX_E2E_LOCALE: 'zh-CN', WORLDLINEBOX_MOBILE_PUBLIC_TEST: '1',
      WORLDLINEBOX_MOBILE_TUNNEL_HOSTNAME: 'fixture.invalid', WORLDLINEBOX_MOBILE_TUNNEL_TOKEN: '' }),
  });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    const dialog = await openAppSettingsDialog(app, page);
    await dialog.getByRole('tab', { name: '设备连接' }).click();
    await dialog.getByRole('button', { name: '显示手机配对二维码' }).click();
    await expect(dialog.getByRole('img', { name: '手机配对二维码' })).toBeVisible();
    await expect(dialog.locator('.connection-path').getByText('暂不可用', {exact:true})).toBeVisible();
    await dialog.getByRole('button', { name: '关闭远程连接' }).click();
    await expect(dialog.locator('.connection-path').getByText('未启用', {exact:true})).toBeVisible();
    const allow = dialog.getByRole('switch', { name: '允许设备连接' });
    await expect(allow).toBeChecked();
    await allow.click();
    await expect(allow).not.toBeChecked();
    await expect(dialog.getByRole('button', { name: '显示手机配对二维码' })).toBeDisabled();
    await expect(dialog.getByRole('img', { name: '手机配对二维码' })).toHaveCount(0);
    await app.close();
    app = await launch();
    const reopened = await openAppSettingsDialog(app, await app.firstWindow());
    await reopened.getByRole('tab', { name: '设备连接' }).click();
    const restored = reopened.getByRole('switch', { name: '允许设备连接' });
    await expect(restored).toBeEnabled();
    await expect(restored).not.toBeChecked();
    await expect(reopened.getByRole('button', { name: '显示手机配对二维码' })).toBeDisabled();
    await restored.click();
    await reopened.getByRole('button', {name:'连接详情', exact:true}).click();
    await expect(reopened.getByText(/^局域网配对地址/)).toBeVisible();
    await expect(reopened.getByRole('button', { name: '启用远程连接' })).toBeVisible();
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  }
});

test('nearby enrollment opens one code-matched approval and the saved phone reconnects', async () => {
  test.setTimeout(100_000);
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-phone-approval-'));
  const app = await electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({ WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: root,
      WORLDLINEBOX_USER_DATA_PATH: root, WORLDLINEBOX_E2E_HIDE_WINDOW: '1', WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
      WORLDLINEBOX_MOBILE_PUBLIC_TEST: '1', WORLDLINEBOX_MOBILE_TUNNEL_HOSTNAME: 'fixture.invalid',
      WORLDLINEBOX_MOBILE_TUNNEL_TOKEN: '' }),
  });
  const clients: Client[] = [];
  try {
    const page = await app.firstWindow();
    const settings = await openAppSettingsDialog(app, page);
    await settings.getByRole('tab', { name: '设备连接' }).click();
    await settings.getByRole('button', {name:'连接详情', exact:true}).click();
    const endpoints = settings.getByText(/^局域网配对地址/);
    await expect(endpoints).toBeVisible();
    const match = (await endpoints.innerText()).match(/(\d+\.\d+\.\d+\.\d+):(\d+)/);
    expect(match).toBeTruthy();
    const key = utils.parseKey(await readFile(path.join(root, 'mobile-ssh-host.key')));
    if (key instanceof Error || Array.isArray(key)) throw Error('Invalid fixture host key');
    const token = randomBytes(32).toString('hex');
    const fingerprint = 'SHA256:' + createHash('sha256').update(key.getPublicSSH()).digest('base64').replace(/=+$/u, '');
    const code = createHash('sha256').update(fingerprint + token).digest('hex').slice(0, 10).toUpperCase();
    const login = (username: string) => new Promise<Client>((resolve, reject) => {
      const client = new Client();
      clients.push(client);
      client.on('error', reject).once('ready', () => resolve(client)).connect({
        host: match![1], port: Number(match![2]), username, password: token,
        readyTimeout: 65_000, hostVerifier: (candidate: Buffer) => key.getPublicSSH().equals(candidate),
      });
    });
    const approval = app.waitForEvent('window');
    const [child, enrolled] = await Promise.all([approval.then(async prompt => {
      await expect(prompt.locator('#pairing-code')).toHaveText(code);
      await prompt.getByRole('button', { name: '同意连接' }).click();
      return prompt;
    }), login('nearby:LAN test phone')]);
    enrolled.end();
    await expect.poll(() => child.isClosed()).toBe(true);
    const reconnect = await login('mobile');
    await expect(settings.getByText('LAN test phone', { exact: true })).toBeVisible();
    reconnect.end();
  } finally {
    for (const client of clients) client.end();
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  }
});
