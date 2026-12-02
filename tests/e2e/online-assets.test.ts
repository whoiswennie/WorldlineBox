import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, expect, test } from '@playwright/test';

import { resolveElectronExecutablePath } from './electron-test-helpers';

const videoFixture = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKyEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggElTbuMU6uEHFO7a1OsggKc7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjIuMTIuMTAyV0GNTGF2ZjYyLjEyLjEwMkSJiECJAAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYhk0Forco4ED5yBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAX14QDgkLCBQLqBQJqBAlWwhFW5gQESVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjIuMTIuMTAyc3PWY8CLY8WIZNBaK3KOBA9nyKFFo4dFTkNPREVSRIeUTGF2YzYyLjI4LjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAwLjgwMDAwMDAwMAAfQ7Z1QPDngQCjw4EAAICQAwCdASpAAEAAAEcIhYWIhYSIAgICdaoD+AIG6EFcMdITAFVYAP7/TRL//FhX8WFfxYV/8WFf/PzO7cX85gCjloEAZADRAQAFEKwAGAAYWC/0AAiOgACjloEAyADRAQAFEKwAGAAYWC/0AAiOgACjloEBLADRAQAFEKwAGAAYWC/0AAiOgACjloEBkADRAQAFEKwAGAAYWC/0AAiOgACjloEB9ADRAQAFEKwAGAAYWC/0AAiOgACjloECWADRAQAFEKwAGAAYWC/0AAiOgACjloECvADRAQAFEBAUYABhYL/QACI6AAAcU7trkbuPs4EAt4r3gQHxggGm8IED', 'base64');

test('saves webpages and videos through the asset manager', async () => {
  test.setTimeout(120_000);
  const root = mkdtempSync(path.join(tmpdir(), 'worldlinebox-online-e2e-'));
  const site = createServer((request, response) => {
    if (request.url === '/clip.webm') {
      response.writeHead(200, {
        'Content-Type': 'video/webm',
        'Content-Length': videoFixture.byteLength,
        'Access-Control-Allow-Origin': '*',
      });
      response.end(request.method === 'HEAD' ? undefined : videoFixture);
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<title>Online Asset Fixture</title><meta property="og:title" content="Online Asset Fixture"><h1>Online Asset Fixture</h1>');
  });
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve));
  const address = site.address();
  if (!address || typeof address === 'string') throw new Error('Online asset fixture has no port.');
  const url = `http://127.0.0.1:${address.port}/fixture`;
  const appDirectory = process.env.WORLDLINEBOX_E2E_APP_DIRECTORY ?? process.cwd();
  try {
    const application = await electron.launch({
      args: [appDirectory],
      cwd: appDirectory,
      executablePath: resolveElectronExecutablePath(),
      env: {
        ...process.env,
        WORLDLINEBOX_E2E: '1',
        WORLDLINEBOX_E2E_USER_DATA_PATH: path.join(root, 'user-data'),
        WORLDLINEBOX_E2E_CREATE_PARENT_PATH: root,
      },
    });
    try {
      const window = await application.firstWindow();
      await window.locator('[data-application-module="assets"]').click();
      await window.getByRole('button', { name: '创建资源库' }).click();
      await window.getByRole('textbox', { name: '名称' }).fill('在线资产测试');
      await window.getByRole('button', { name: '创建', exact: true }).click();

      await window.getByRole('button', { name: '添加在线链接…', exact: true }).click();
      const dialog = window.locator('.online-link-dialog');
      await dialog.locator('input[type="url"], input[inputmode="url"]').fill(url);
      await dialog.locator('button[type="submit"]').click();
      const card = window.locator('.asset-card').filter({ hasText: 'Online Asset Fixture' });
      await expect(card).toBeVisible({ timeout: 35_000 });
      await card.dblclick();

      await expect(window.getByRole('button', { name: '信任此站点并打开' })).toBeVisible();
      await expect(window.locator('webview')).toHaveCount(0);
      await window.getByRole('button', { name: '信任此站点并打开' }).click();
      await expect(window.locator('webview')).toHaveAttribute('src', url);
      await expect.poll(async () => {
        return await application.evaluate(({ webContents }) =>
          webContents.getAllWebContents().map(contents => ({
            type: contents.getType(), url: contents.getURL(),
          })),
        );
      }).toContainEqual({ type: 'webview', url });
      await window.keyboard.press('Escape');
      await expect(window.locator('webview')).toHaveCount(0);

      await window.locator('.workspace-tools-overflow button').click();
      await window.getByRole('menuitem', { name: '添加在线链接…' }).click();
      await dialog.locator('#online-link-url').fill(new URL('/clip.webm', url).href);
      await dialog.locator('button[type="submit"]').click();
      const videoCard = window.locator('.asset-card').filter({ hasText: 'clip' });
      await expect(videoCard).toBeVisible({ timeout: 35_000 });
      await videoCard.dblclick();
      const video = window.locator('.online-viewer-shell video');
      await expect(video).toHaveJSProperty('videoWidth', 64, { timeout: 35_000 });
      await video.evaluate(node => { (node as HTMLVideoElement).pause(); (node as HTMLVideoElement).currentTime = 0.2; });
      await window.getByRole('button', { name: '截帧存图' }).click();
      const files = () => readdirSync(path.join(root, '在线资产测试', 'Assets'));
      await expect.poll(files, { timeout: 35_000 }).toEqual(expect.arrayContaining([expect.stringMatching(/clip.*-frame-.*\.(?:jpg|png)$/u)]));
      await window.getByRole('button', { name: '下载到本地视频' }).click();
      await expect.poll(files, { timeout: 35_000 }).toContain('clip.webm');
      await expect.poll(() => files().some(name => name.endsWith('.serpentvideo'))).toBe(false);

    } finally {
      await application.close();
    }
  } finally {
    site.closeAllConnections();
    await new Promise<void>(resolve => site.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  }
});
