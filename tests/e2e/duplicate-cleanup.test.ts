import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import {
  assetCard,
  electronLaunchEnv,
  resolveElectronLaunchOptions,
  waitForLibraryLoadingToFinish,
} from "./electron-test-helpers";

// Playwright requires a destructured fixture argument to access testInfo.
// eslint-disable-next-line no-empty-pattern
test("scans the library root and puts only extra copies in Trash", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const root = testInfo.outputPath("profile");
  mkdirSync(root, { recursive: true });
  const libraryName = "Duplicate Library";
  const assets = path.join(root, libraryName, "Assets");
  const app = await electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: "1",
      WORLDLINEBOX_E2E_CREATE_PARENT_PATH: root,
      WORLDLINEBOX_E2E_USER_DATA_PATH: path.join(root, "user-data"),
    }),
  });

  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="assets"]').click();
    await page.getByRole("button", { name: "创建资源库", exact: true }).click();
    await page.getByRole("textbox", { name: "名称" }).fill(libraryName);
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await waitForLibraryLoadingToFinish(page);
    await expect.poll(() => existsSync(assets)).toBe(true);
    writeFileSync(path.join(assets, "note2.md"), "one shared payload");
    writeFileSync(path.join(assets, "note10.markdown"), "one shared payload");
    writeFileSync(path.join(assets, "different.md"), "two unique payload");
    await page.getByRole("button", { name: "刷新磁盘变化" }).click();
    await expect(assetCard(page, "note2.md")).toBeVisible();
    await expect(assetCard(page, "note10.markdown")).toBeVisible();

    await page.locator(".navigation-pane").getByText("资源库根目录", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "查找重复资源…" }).click();
    const dialog = page.getByRole("dialog", { name: "查找重复资源", exact: true });
    const resultNames = dialog.locator('.find-duplicates-item-name');
    await expect(resultNames.filter({ hasText: /^note2\.md$/u })).toBeVisible();
    await expect(resultNames.filter({ hasText: /^note10\.markdown$/u })).toBeVisible();
    await expect(dialog.getByText("different.md", { exact: true })).toHaveCount(0);

    await dialog.getByRole("button", { name: "全选多余副本" }).click();
    await dialog.getByRole("button", { name: "清理所选 (1)" }).click();
    await expect(dialog.getByText("未发现重复资源", { exact: true })).toBeVisible();
    expect(["note2.md", "note10.markdown"].filter(name => existsSync(path.join(assets, name)))).toHaveLength(1);
    expect(existsSync(path.join(assets, "different.md"))).toBe(true);
    await dialog.getByRole("button", { name: "关闭", exact: true }).last().click();

    const electronWindow = await app.browserWindow(page);
    expect(await electronWindow.evaluate(win => win.getMinimumSize())).toEqual([380, 280]);
    await electronWindow.evaluate(win => win.setSize(380, 280));
    await expect(page.locator(".workspace")).toBeVisible();
  } finally {
    await app.close();
  }
});
