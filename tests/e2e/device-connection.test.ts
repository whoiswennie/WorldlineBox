import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { _electron as electron, expect, test } from '@playwright/test';
import { electronLaunchEnv, openAppSettingsDialog, resolveElectronLaunchOptions } from './electron-test-helpers';
import { dialComputer, parseInvite } from '../../src/main/companion-bot/computer-transport';
import { ComputerWire, type Packet } from '../../src/main/companion-bot/computer-wire';

test('device connections pair and exchange messages and files from the companion directory', async () => {
  test.setTimeout(100000);
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-device-ui-'));
  const app = await electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: '1',
      WORLDLINEBOX_DEVICE_E2E: '1',
      WORLDLINEBOX_E2E_HIDE_WINDOW: '1',
      WORLDLINEBOX_E2E_USER_DATA_PATH: root,
      WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
    }),
  });
  let wire: ComputerWire | undefined;
  try {
    const page = await app.firstWindow();
    const settings = await openAppSettingsDialog(app, page);
    await settings.getByRole('tab', { name: '设备连接' }).click();
    await expect(settings.getByRole('button', { name: '显示手机配对二维码' })).toBeVisible();
    if (process.env.WLB_DEVICE_SHOTS) await settings.screenshot({ path: '.tools/collab-settings.png' });
    await settings.getByRole('button', { name: '生成本机邀请码' }).click();
    const { address, code } = parseInvite(await settings.getByLabel('本机邀请码').inputValue());
    const { stream } = await dialComputer(
      address,
      code + randomBytes(32).toString('hex'),
      new AbortController().signal,
      false,
    );
    const packets: Packet[] = [];
    wire = new ComputerWire(
      stream,
      (packet) => {
        packets.push(packet);
        if (packet.type === 'ping') wire!.send({ type:'pong', id:packet.id });
        if (packet.type === 'note') wire!.send({ type: 'received', id: packet.id });
        if (packet.type === 'ask')
          wire!.send({ type: 'done', id: packet.id, content: '已核对交付' }, [
            { name: '报告.md', bytes: Buffer.from('内容') },
          ]);
      },
      () => undefined,
    );
    wire.send({ type: 'catalog', name: '协作电脑', agents: [{ id: 'a', name: '远程校对员' }] });
    await expect(settings.getByText('协作电脑', { exact: true })).toBeVisible();
    await expect.poll(() => packets.some((p) => p.type === 'catalog' && p.agents.length > 1)).toBe(true);
    await expect(settings.locator('.pc-share')).toHaveCount(0);
    await expect(settings.locator('.pc-trust')).toContainText('执行命令');
    await expect(settings.getByRole('button', {name:/允许使用本机工具|撤销工具授权/})).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.locator('[data-application-module="companions"]').click();
    await page.getByRole('button', { name: '稍后设置', exact: true }).click();
    await page.getByRole('tab', { name: /通讯录/ }).click();
    if (process.env.WLB_DEVICE_SHOTS) await page.screenshot({ path: '.tools/collab-directory.png' });
    await page.locator('.bot-directory-section').getByText('远程校对员', { exact: true }).click();
    const chat = page.locator('.bot-main');
    await expect(chat.locator('.bot-chat-subtitle')).toContainText('远端伙伴');
    await chat.locator('textarea').fill('帮忙核对');
    await chat.locator('textarea').press('Enter');
    await expect
      .poll(() => packets.some((p) => p.type === 'ask' && p.content === '帮忙核对'), { timeout: 10000 })
      .toBe(true);
    await expect(chat.getByText('已核对交付')).toBeVisible();
    await expect(chat.getByText(/报告.md/).first()).toBeVisible();
    if (process.env.WLB_DEVICE_SHOTS) await page.screenshot({ path: '.tools/collab-chat.png' });
    await page.getByRole('tab', { name: /通讯录/ }).click();
    await page.getByText('消息与文件', { exact: true }).click();
    await expect(chat.locator('.bot-chat-subtitle')).toContainText('设备互传');
    await chat.locator('textarea').fill('收到');
    await expect(chat.locator('textarea')).toHaveValue('收到');
    await chat.locator('textarea').press('Enter');
    await expect.poll(() => packets.some((p) => p.type === 'note' && p.content === '收到')).toBe(true);
    await expect(chat.getByText('对方已收件', {exact:true})).toBeVisible();
    wire.close();
    await expect(chat.locator('.bot-chat-subtitle')).toContainText('离线');
    await expect(chat.locator('textarea')).toHaveCount(0);
  } finally {
    wire?.close();
    await app.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
