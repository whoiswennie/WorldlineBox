import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { enableCallVisualFixture } from './fixtures/call-visual-binding';
import { expandDesktopInput, expandFloatingAvatar, showDesktopCharacter } from './fixtures/desktop-companion';
import { electronLaunchEnv, resolveElectronLaunchOptions } from './electron-test-helpers';

async function withIsolatedProfile(run: (app: ElectronApplication, page: Page) => Promise<void>) {
  const profile = await mkdtemp(path.join(tmpdir(), 'wlb-profile-layout-'));
  const app = await electron.launch({ ...resolveElectronLaunchOptions(), env: electronLaunchEnv({
    WORLDLINEBOX_E2E: '1', WORLDLINEBOX_E2E_USER_DATA_PATH: profile, WORLDLINEBOX_E2E_LOCALE: 'zh-CN',
    WORLDLINEBOX_E2E_PERF_OFFSCREEN: '1', WORLDLINEBOX_E2E_DSH_SILENT: '1',
  }) });
  try {
    expect(await app.evaluate(({app}) => app.getPath('userData'))).toBe(profile);
    const page = await app.firstWindow(), owner = await app.browserWindow(page);
    await owner.evaluate(win => {
      if (!win.webContents.isOffscreen()) throw Error('Expected the offscreen fixture');
      win.on('show', () => win.hide()); win.hide(); win.setMinimumSize(0, 0);
      win.setSize(1440, 960); win.webContents.setAudioMuted(true); win.webContents.setBackgroundThrottling(false);
    });
    await owner.dispose();
    await page.locator('[data-application-module="companions"]').click();
    await expect(async () => {
      await enableCallVisualFixture(app, page);
      await expect(page.getByRole('button', { name: '拨打伙伴电话', exact: true })).toBeEnabled({ timeout: 1500 });
    }).toPass({ timeout: 20_000 });
    await run(app, page);
  } finally {
    await app.close();
    if (path.dirname(profile) === path.resolve(tmpdir()) && path.basename(profile).startsWith('wlb-profile-layout-'))
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function capture(app: ElectronApplication, page: Page, filename: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
  });
  const window = await app.browserWindow(page);
  try {
    await page.screenshot();
    const png = await window.evaluate(async win => (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
    const file = test.info().outputPath(filename);
    await writeFile(file, Buffer.from(png, 'base64'));
    await test.info().attach(filename, { path: file, contentType: 'image/png' });
  } finally { await window.dispose(); }
}

test('character profile fields keep matched dimensions and one outer focus ring at both widths', async () => {
  test.setTimeout(120_000);
  await withIsolatedProfile(async (app, page) => {
    await page.locator('.bot-sidebar').getByRole('button', { name: '添加', exact: true }).click();
    await page.getByRole('menuitem', { name: '新伙伴', exact: true }).click();
    const create = page.getByRole('dialog', { name: '新伙伴' });
    await create.getByLabel('名字', { exact: true }).fill('知夏');
    await create.getByLabel('人格与相处方式').fill('喜欢留意路边的植物，常常约我去公园散步。');
    await create.getByRole('button', { name: '创建', exact: true }).click();
    await expect(page.locator('.bot-chat-header h2')).toHaveText('知夏');
    await page.locator('.bot-chat-header').getByRole('button', { name: '角色卡', exact: true }).click();
    const card = page.getByRole('dialog', { name: '角色卡 · 知夏' });
    await card.getByRole('button', { name: '基本资料', exact: true }).click();
    const references = card.locator('.bot-figures');
    const summary = references.getByRole('textbox', { name: '公开简介', exact: true });
    const visual = references.getByRole('textbox', { name: '外貌描述', exact: true });
    const bio = '擅长自然观察的插画师。每逢周末，会带着速写本沿着河堤散步，画下新开的花。';
    const look = '浅色衬衫，随身带着一本绿色的手账。';
    await summary.fill(bio);
    await visual.fill(look);
    await expect(references.locator('.bot-text-field__label small')).toHaveText([bio.length + ' / 800', look.length + ' / 800']);
    const native = await app.browserWindow(page);
    try {
      for (const width of [1440, 700]) {
        await native.evaluate((win, width) => win.setSize(width, 960), width);
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
        await references.evaluate(element => element.scrollIntoView({block:'center'}));
        await summary.focus();
        await expect(summary).toBeFocused();
        await expect.poll(() => references.locator('.bot-text-field__surface').first().evaluate(node => getComputedStyle(node).boxShadow)).not.toBe('none');
        const [left, right] = await references.locator('.bot-text-field__control').evaluateAll(elements => elements.map(node => {
          const style = getComputedStyle(node), surface = node.parentElement!, rect = surface.getBoundingClientRect();
          return { x:rect.left, y:rect.top, width:rect.width, height:rect.height,
            border:style.borderBottomWidth, outline:style.outlineStyle, shadow:style.boxShadow,
            labelWidth:surface.previousElementSibling!.getBoundingClientRect().width };
        }));
        await capture(app, page, 'profile-' + width + '.png');
        expect(left).toMatchObject({ border:'0px', outline:'none', shadow:'none' });
        expect(left!.height).toBeGreaterThanOrEqual(100);
        expect(left!.height).toBe(right!.height);
        expect(Math.abs(left!.width - right!.width)).toBeLessThan(1);
        expect(Math.abs(left!.labelWidth - left!.width)).toBeLessThan(1);
        if (width === 1440) {
          expect(left!.y).toBe(right!.y);
          expect(right!.x).toBeGreaterThan(left!.x + left!.width);
        } else {
          expect(left!.x).toBe(right!.x);
          expect(right!.y).toBeGreaterThan(left!.y + left!.height);
        }
        expect(await references.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      }
      await references.getByRole('button', { name: '保存形象设定' }).click();
      await expect(references.getByRole('status')).toHaveText('形象设定已保存');
      await card.getByRole('button', { name: '人格模板', exact: true }).click();
      await card.getByRole('button', { name: '基本资料', exact: true }).click();
      await expect(summary).toHaveValue(bio);
      await expect(visual).toHaveValue(look);
    } finally { await native.dispose(); }
  });
});

test('private chat opens one collapsed avatar, switches inside it and preserves a draft without dialing', async () => {
  test.skip(process.platform !== 'win32');
  test.setTimeout(120_000);
  await withIsolatedProfile(async (app, page) => {
    const header = page.locator('.bot-chat-header');
    const launch = header.getByRole('button', { name: '打开悬浮球', exact: true });
    await expect(header.locator('.bot-desktop-toggle')).toHaveCount(1);
    await expect(launch.getByText('悬浮球', { exact: true })).toBeVisible();
    await expect(launch.locator('svg')).toBeVisible();
    await expect(header.getByRole('button', { name: /打开陪伴设置|打开桌宠/ })).toHaveCount(0);
    await capture(app, page, 'avatar-entry.png');
    const open = async () => {
      const opening = app.waitForEvent('window', { predicate: window => window.url() === 'about:blank' });
      await launch.click();
      const pet = await opening;
      await expect(page.locator('.bot-call-window')).toHaveCount(0);
      await expect(header.locator('.bot-desktop-toggle')).toHaveText('关闭桌面伙伴');
      await expect(header.getByRole('button', { name: /打开陪伴设置|打开桌宠|打开悬浮球/ })).toHaveCount(0);
      await expect(pet.locator('.bot-call-compact-anchor')).toHaveAttribute('aria-expanded', 'false');
      await expect(pet.locator('.bot-call-input-group')).toBeHidden();
      await expect(pet.locator('.bot-call-live2d,.bot-call-hud-menu,.bot-presence-status')).toHaveCount(0);
      return pet;
    };
    const first = await open();
    await capture(app, first, 'avatar-collapsed.png');
    await showDesktopCharacter(first);
    await expandDesktopInput(first);
    const draft = '等我回来一起散步。';
    await first.getByRole('textbox', { name: '发送消息…' }).fill(draft);
    await header.locator('.bot-desktop-toggle').click();
    await expect.poll(() => first.isClosed()).toBe(true);
    const second = await open();
    await capture(app, second, 'avatar-draft-collapsed.png');
    await expandFloatingAvatar(second);
    await expect(second.getByRole('textbox', { name: '发送消息…' })).toHaveValue(draft);
    await capture(app, second, 'avatar-draft-expanded.png');
    await second.getByRole('button', { name: '陪伴设置', exact: true }).click();
    await expect(second.getByRole('button', { name: '开始陪伴', exact: true })).toBeVisible();
    await capture(app, second, 'avatar-presence-settings.png');
    await header.locator('.bot-desktop-toggle').click();
    await expect.poll(() => second.isClosed()).toBe(true);
    await expect(launch).toBeEnabled();
  });
});
