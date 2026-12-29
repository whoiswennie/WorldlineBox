import { expect, type Locator, type Page } from '@playwright/test';

export async function openDesktopShortcuts(pet: Page | Locator) {
  const collapse = pet.getByRole('button', { name: '收起输入框', exact: true });
  if (await collapse.isVisible()) await collapse.click();
  const anchor = pet.getByRole('button', { name: '桌面快捷操作', exact: true });
  if (await anchor.getAttribute('aria-expanded') !== 'true') await anchor.click();
  await expect(anchor).toHaveAttribute('aria-expanded', 'true');
  await expect(pet.locator('.bot-call-input-group')).toBeHidden();
  await expect(pet.getByRole('button', { name: '展开桌宠输入', exact: true })).toBeVisible();
}

export async function captureDesktopShortcuts(pet: Page, name: string) {
  const clip = await pet.locator('.bot-pet-shortcuts > button, .bot-presence-badge, .bot-call-compact-anchor').evaluateAll(nodes => {
    const rects = nodes.map(node => node.getBoundingClientRect());
    const x = Math.max(0, Math.floor(Math.min(...rects.map(r => r.left))) - 10);
    const y = Math.max(0, Math.floor(Math.min(...rects.map(r => r.top))) - 10);
    return { x, y, width: Math.min(innerWidth, Math.ceil(Math.max(...rects.map(r => r.right))) + 10) - x,
      height: Math.min(innerHeight, Math.ceil(Math.max(...rects.map(r => r.bottom))) + 10) - y };
  });
  await pet.screenshot({ path: `artifacts/companion-pet/${name}.png`, clip, animations: 'disabled', omitBackground: true });
}

export async function expandDesktopInput(pet: Page | Locator) {
  await openDesktopShortcuts(pet);
  await pet.getByRole('button', { name: '展开桌宠输入', exact: true }).click();
  await expect(pet.locator('.bot-pet-shortcuts')).toHaveCount(0);
  await expect(pet.locator('.bot-call-input-group')).toBeVisible();
}

export async function choosePresenceMode(pet: Page | Locator, mode: 'daily' | 'live') {
  const picker = pet.getByRole('combobox', { name: '陪伴方式', exact: true });
  await picker.click();
  const label = mode === 'daily' ? '朝夕相伴' : '此刻同频';
  await pet.getByRole('option', { name: label, exact: true }).click();
  await expect(picker).toHaveText(label);
  await expect(picker).toHaveAttribute('aria-expanded', 'false');
}

/** Every manual launch starts as one avatar, even with an unsent draft.
 * Follow the same in-window controls a user has to reveal other features. */
export async function expandFloatingAvatar(pet: Page) {
  const anchor = pet.locator('.bot-call-compact-anchor');
  await expect(anchor).toHaveCount(1);
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await expect(anchor.locator('img')).toBeVisible();
  await expect(pet.locator('.bot-call-live2d,.bot-call-duration,.bot-call-hud-menu')).toHaveCount(0);
  await expect(pet.locator('.bot-call-input-group')).toBeHidden();
  await expandDesktopInput(pet);
}

export async function showDesktopCharacter(pet: Page) {
  await openDesktopShortcuts(pet);
  await pet.getByRole('button', { name: '切换为桌宠', exact: true }).click();
  await expect(pet.locator('.bot-call-live2d canvas')).toBeVisible({ timeout: 35_000 });
  await expect(pet.locator('.bot-call-loading')).toHaveCount(0, { timeout: 35_000 });
  await expect(pet.locator('.bot-call-compact-anchor')).toHaveCount(0);
  await expect(pet.getByRole('button', { name: '桌面快捷操作', exact: true })).toHaveAttribute('aria-expanded', 'false');
}

export async function openAvatarPresenceSettings(pet: Page) {
  await expandFloatingAvatar(pet);
  await pet.getByRole('button', { name: '陪伴设置', exact: true }).click();
  await expect(pet.getByRole('region', { name: '陪伴设置', exact: true })).toBeVisible();
}
