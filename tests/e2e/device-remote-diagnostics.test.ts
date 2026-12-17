import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';
import type { WorldlineBoxApplicationNetworkApi } from '../../src/shared/application-network';
import { electronLaunchEnv, openAppSettingsDialog, resolveElectronLaunchOptions } from './electron-test-helpers';

test('shows the proxy response for a failed endpoint while keeping outbound pairing available', async () => {
  test.skip(!process.env.WORLDLINEBOX_E2E_PACKAGED_EXECUTABLE, 'Requires the packaged Windows connector');
  test.setTimeout(90_000);
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-entry-'));
  // Never start the connector until the isolated profile has applied our local proxy.
  await writeFile(path.join(root, 'mobile-devices.json'), JSON.stringify({ enabled: true, remoteEnabled: false, devices: [] }));
  let attempts = 0;
  let reset = false;
  const proxy = createServer((_req, response) => response.writeHead(403).end());
  proxy.on('connect', (req, socket) => {
    if (req.url === 'api.trycloudflare.com:443') attempts++;
    socket.on('error', () => undefined);
    if (reset) {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.once('data', () => socket.destroy());
      return;
    }
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nConnection: close\r\n\r\n');
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  const address = proxy.address();
  if (!address || typeof address === 'string') throw Error('Missing proxy address');
  let app: ElectronApplication | undefined;
  try {
    app = await electron.launch({
      ...resolveElectronLaunchOptions(),
      env: electronLaunchEnv({
        WORLDLINEBOX_E2E: '1', WORLDLINEBOX_DEVICE_E2E: '1', WORLDLINEBOX_MOBILE_PUBLIC_TEST: '1',
        WORLDLINEBOX_E2E_HIDE_WINDOW: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: root, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
        WORLDLINEBOX_MOBILE_TUNNEL_TOKEN: '', WORLDLINEBOX_MOBILE_TUNNEL_HOSTNAME: '',
      }),
    });
    const page = await app.firstWindow();
    const settings = await openAppSettingsDialog(app, page);
    await settings.getByRole('tab', { name: '设备连接' }).click();
    const enable = settings.getByRole('button', { name: '启用远程连接' });
    await expect(enable).toBeVisible();
    await page.evaluate(async port => {
      const { network } = (globalThis as unknown as { worldlinebox: { network: WorldlineBoxApplicationNetworkApi } }).worldlinebox;
      const result = await network.request({ type: 'network.patch', patch: {
        proxyMode: 'custom', proxyRouting: 'global', proxyUrl: 'http://127.0.0.1:' + port,
      } });
      if (!result.ok || result.state?.settings.proxyMode !== 'custom') throw Error('Missing test proxy');
      // Keep the user's real clipboard unchanged.
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(value: string) { document.body.dataset.diagnostic = value; },
      } });
    }, address.port);
    const nextCard = settings.locator('.pc-link-card');
    const offset = () => nextCard.evaluate(el => (el as HTMLElement).offsetTop);
    const before = await offset();
    await enable.click();
    const notice = settings.locator('.remote-entry-notice');
    await expect(notice).toContainText('HTTP 407', { timeout: 25_000 });
    await expect(notice).toContainText('申请临时地址失败');
    await expect(notice).toContainText('全局代理');
    expect((await notice.innerText()).match(/申请临时地址失败/g)).toHaveLength(1);
    await expect(notice).toContainText('仍可输入另一台电脑');
    await expect(settings.getByRole('button', { name: '输入对方邀请码' })).toBeEnabled();
    expect(await offset()).toBe(before);
    await settings.getByRole('button',{name:'连接详情'}).click();
    const details = settings.locator('.connection-details');
    await expect(details).toBeVisible();
    await expect(details).toContainText('HTTP 407');
    await details.getByRole('button',{name:'关闭详情'}).click();
    expect(await offset()).toBe(before);
    expect(attempts).toBeGreaterThan(0);
    await notice.getByRole('button', { name: '复制诊断' }).click();
    const report = await page.evaluate(() => document.body.dataset.diagnostic);
    expect(report).toContain('HTTP 407');
    expect(report).not.toMatch(/127\.0\.0\.1|https?:|wlb-pc-v1|trycloudflare\.com/);
    if (process.env.WLB_DEVICE_SHOTS || process.env.WLB_DIAGNOSTICS_SHOTS) {
      const box = await settings.boundingBox();
      await page.screenshot({ path: '.tools/remote-entry-diagnostic.png', clip:box ?? undefined });
    }
    const count = attempts;
    reset = true;
    await notice.getByRole('button', { name: '立即重试' }).click();
    // The retry must reach this very same proxy from both Node and Chromium.
    await expect(notice).toContainText('ECONNRESET', {timeout:25_000});
    await expect(notice).toContainText('经代理');
    await expect(notice).toContainText('备用请求也失败');
    expect(attempts - count).toBeGreaterThanOrEqual(2);
    expect(await offset()).toBe(before);
    await settings.getByRole('button', { name: '关闭远程连接' }).click();
    await expect(notice).toHaveCount(0);
  } finally {
    await app?.close();
    proxy.closeAllConnections();
    proxy.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
