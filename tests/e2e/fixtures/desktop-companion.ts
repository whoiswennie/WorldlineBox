import { expect, type Page } from '@playwright/test';

/** Every manual launch starts as one avatar, even with an unsent draft.
 * Follow the same in-window controls a user has to reveal other features. */
export async function expandFloatingAvatar(pet: Page) {
  const anchor = pet.locator('.bot-call-compact-anchor');
  await expect(anchor).toHaveCount(1);
  await expect(anchor).toHaveAttribute('aria-expanded', 'false');
  await expect(anchor.locator('img')).toBeVisible();
  await expect(pet.locator('.bot-call-live2d,.bot-call-duration,.bot-call-hud-menu')).toHaveCount(0);
  await expect(pet.locator('.bot-call-input-group')).toBeHidden();
  await anchor.click();
  await expect(anchor).toHaveAttribute('aria-expanded', 'true');
  await expect(pet.getByRole('button', { name: '更多桌面功能', exact: true })).toBeVisible();
}

export async function showDesktopCharacter(pet: Page) {
  await expandFloatingAvatar(pet);
  await pet.getByRole('button', { name: '更多桌面功能', exact: true }).click();
  await pet.getByRole('button', { name: '切换为桌宠', exact: true }).click();
  await expect(pet.locator('.bot-call-live2d canvas')).toBeVisible({ timeout: 35_000 });
  await expect(pet.locator('.bot-call-loading')).toHaveCount(0, { timeout: 35_000 });
  await expect(pet.locator('.bot-call-compact-anchor')).toHaveCount(0);
  await expect(pet.getByRole('button', { name: '更多桌面功能', exact: true })).toHaveAttribute('aria-expanded', 'false');
}

export async function openAvatarPresenceSettings(pet: Page) {
  await expandFloatingAvatar(pet);
  await pet.getByRole('button', { name: '陪伴设置', exact: true }).click();
  await expect(pet.getByRole('region', { name: '陪伴设置', exact: true })).toBeVisible();
}
