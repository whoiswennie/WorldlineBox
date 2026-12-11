import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import AdmZip from "adm-zip";

import { ONE_PX_RED_PNG } from "../fixtures/fbx/ascii-fbx";
import { removeOwnedDirectorySync } from "../helpers/remove-owned-test-directory";
import { assetCard, electronLaunchEnv, resolveElectronLaunchOptions, waitForLibraryLoadingToFinish } from "./electron-test-helpers";

type PendingPicker = {
  type: "file" | "folder" | "mixed" | "save";
  extensions: string[];
  finish: (selected: string | null) => void;
};

type PickerHost = typeof globalThis & { testLibraryPicker?: PendingPicker };

async function installPickers(app: ElectronApplication) {
  await app.evaluate(({ dialog }) => {
    // Exercise Main's actual native dialog routing and hold the host response.
    delete process.env.WORLDLINEBOX_E2E;
    const host = globalThis as PickerHost;
    dialog.showOpenDialog = (...args: unknown[]) => new Promise((resolve) => {
      const options = args.at(-1) as Electron.OpenDialogOptions;
      const usesFolders = options.properties?.includes("openDirectory");
      const usesFiles = options.properties?.includes("openFile");
      host.testLibraryPicker = {
        type: usesFolders && usesFiles ? "mixed" : usesFolders ? "folder" : "file",
        extensions: options.filters?.flatMap((filter) => filter.extensions) ?? [],
        finish: (selected) => resolve({ canceled: selected === null, filePaths: selected ? [selected] : [] }),
      };
    });
    dialog.showSaveDialog = (...args: unknown[]) => new Promise((resolve) => {
      const options = args.at(-1) as Electron.SaveDialogOptions;
      host.testLibraryPicker = {
        type: "save",
        extensions: options.filters?.flatMap((filter) => filter.extensions) ?? [],
        finish: (selected) => resolve({ canceled: selected === null, filePath: selected ?? "" }),
      };
    });
  });
}

async function finishPicker(
  app: ElectronApplication,
  page: Page,
  type: PendingPicker["type"],
  selected: string | null,
  extension?: string,
) {
  await expect.poll(() => app.evaluate(() => {
    const picker = (globalThis as PickerHost).testLibraryPicker;
    return picker && { type: picker.type, extensions: picker.extensions };
  })).toMatchObject({ type, extensions: extension ? expect.arrayContaining([extension]) : expect.any(Array) });
  await expectNoProgressWhileWaiting(page);
  await app.evaluate((_, value) => {
    const host = globalThis as PickerHost;
    const picker = host.testLibraryPicker;
    delete host.testLibraryPicker;
    picker?.finish(value);
  }, selected);
}

async function expectNoProgressWhileWaiting(page: Page) {
  const appeared = await page.evaluate(() => new Promise<boolean>((resolve) => {
    const selector = "[data-blocking-progress-overlay]";
    if (document.querySelector(selector)) {
      resolve(true);
      return;
    }
    const observer = new MutationObserver(() => {
      if (document.querySelector(selector)) appeared();
    });
    const timer = setTimeout(() => {
      observer.disconnect();
      resolve(false);
    }, 450);
    function appeared() {
      clearTimeout(timer);
      observer.disconnect();
      resolve(true);
    }
    observer.observe(document.body, { childList: true, subtree: true });
  }));
  expect(appeared).toBe(false);
}

function externalFixtures(root: string) {
  const eagle = path.join(root, "Eagle References.library");
  const eagleItem = (name: string) => Buffer.from(JSON.stringify({ id: "item", name, ext: "png", tags: ["reference"] }));
  const eagleFolder = path.join(eagle, "images", "item.info");
  mkdirSync(eagleFolder, { recursive: true });
  writeFileSync(path.join(eagle, "metadata.json"), JSON.stringify({ folders: [] }));
  writeFileSync(path.join(eagleFolder, "metadata.json"), eagleItem("EagleFolder"));
  writeFileSync(path.join(eagleFolder, "EagleFolder.png"), ONE_PX_RED_PNG);

  const eaglePack = path.join(root, "Downloaded.eaglepack");
  const eagleZip = new AdmZip();
  eagleZip.addFile("pack.json", Buffer.from(JSON.stringify({ folder: { id: "pack", name: "Eagle Pack", children: [] } })));
  eagleZip.addFile("item.info/metadata.json", eagleItem("EaglePack"));
  eagleZip.addFile("item.info/EaglePack.png", ONE_PX_RED_PNG);
  eagleZip.writeZip(eaglePack);

  const billfish = path.join(root, "Billfish References");
  mkdirSync(path.join(billfish, ".bf"), { recursive: true });
  writeFileSync(path.join(billfish, "BillfishFolder.png"), ONE_PX_RED_PNG);

  const billfishPack = path.join(root, "Billfish Pack.BillfishPack");
  const billfishZip = new AdmZip();
  billfishZip.addFile("Export/.bf/library.json", Buffer.from("{}"));
  billfishZip.addFile("Export/BillfishPack.png", ONE_PX_RED_PNG);
  billfishZip.writeZip(billfishPack);

  return [
    { label: "Eagle 资源库", title: "Eagle References", source: eagle, asset: "EagleFolder.png" },
    { label: "Eagle 素材包", title: "Eagle Pack", source: eaglePack, asset: "EaglePack.png", extension: "eaglepack" },
    { label: "Billfish 资源库", title: "Billfish References", source: billfish, asset: "BillfishFolder.png" },
    { label: "Billfish 素材包", title: "Billfish Pack", source: billfishPack, asset: "BillfishPack.png", extension: "billfishpack" },
  ];
}

async function libraryMenuAction(page: Page, libraryName: string, action: string) {
  await page.getByRole("button", { name: `当前资源库 ${libraryName}` }).click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}

// eslint-disable-next-line no-empty-pattern
test("opens and merges all four external sources and defers progress until dialog decisions", async ({}, info) => {
  test.setTimeout(150_000);
  const root = mkdtempSync(path.join(tmpdir(), "wlb-ext-transfer-"));
  const mergeName = "Merge target";
  const fixtures = externalFixtures(root);
  const app = await electron.launch({
    ...resolveElectronLaunchOptions(),
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: "1",
      WORLDLINEBOX_E2E_USER_DATA_PATH: info.outputPath("profile"),
    }),
  });
  try {
    const page = await app.firstWindow();
    await page.locator('[data-application-module="assets"]').click();
    await page.getByRole("button", { name: "创建资源库", exact: true }).click();
    await installPickers(app);
    await page.getByRole("textbox", { name: "名称" }).fill(mergeName);
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await finishPicker(app, page, "folder", null);
    await expect(page.getByRole("textbox", { name: "名称" })).toBeEnabled();
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await finishPicker(app, page, "folder", root);
    await expect(page.getByRole("button", { name: `当前资源库 ${mergeName}` })).toBeVisible();

    for (const fixture of fixtures) {
      await libraryMenuAction(page, mergeName, "导入资源库");
      await page.getByRole("button", { name: "从 Eagle / Billfish 导入到当前资源库" }).click();
      await page.getByRole("button", { name: `从 ${fixture.label}导入…` }).click();
      const options = page.locator('[data-dialog-id="external-library-import-settings"]');
      await expect(options.getByRole("switch")).toHaveAttribute("aria-checked", "true");
      await expect(page.locator("[data-blocking-progress-overlay]")).toHaveCount(0);
      await options.locator("[data-dialog-default-action]").click();
      await finishPicker(app, page, fixture.extension ? "file" : "folder", fixture.source, fixture.extension);
      await expect(assetCard(page, fixture.asset)).toBeVisible();
      await expect(page.locator("[data-blocking-progress-overlay]")).toHaveCount(0);
    }

    await libraryMenuAction(page, mergeName, "导出资源库");
    await page.getByRole("button", { name: "选择保存位置并导出 ZIP" }).click();
    await finishPicker(app, page, "save", null, "zip");
    await expect(page.getByText("导出已取消。", { exact: true })).toBeVisible();
    await libraryMenuAction(page, mergeName, "导出资源库");
    await page.getByRole("button", { name: "选择保存位置并导出 ZIP" }).click();
    const exportParent = path.join(root, "ZIP export".padEnd(144 - root.length, "-"));
    mkdirSync(exportParent);
    const exportedZip = path.join(exportParent, "Exported.zip");
    await finishPicker(app, page, "save", exportedZip, "zip");
    await expect(page.getByText(/^导出完成：/)).toBeVisible();
    expect(new AdmZip(exportedZip).getEntries().some((entry) => entry.entryName.endsWith("/EaglePack.png"))).toBe(true);

    let currentName = mergeName;
    for (const fixture of fixtures) {
      await libraryMenuAction(page, currentName, "打开资源库…");
      await page.getByRole("button", { name: "从 Eagle / Billfish 迁移创建资源库" }).click();
      await page.getByRole("button", { name: `从 ${fixture.label}迁移…` }).click();
      await finishPicker(app, page, fixture.extension ? "file" : "folder", fixture.source, fixture.extension);
      await expect(page.getByRole("textbox", { name: "名称" })).toHaveValue(fixture.title);
      const asset = assetCard(page, fixture.asset);
      await page.getByRole("button", { name: "选择保存位置" }).click();
      await finishPicker(app, page, "folder", null);
      await expect(page.getByRole("button", { name: `当前资源库 ${currentName}` })).toBeVisible();
      await expect(page.getByRole("button", { name: "选择保存位置" })).toBeEnabled();
      currentName = `Converted ${fixture.title}`;
      await page.getByRole("textbox", { name: "名称" }).fill(currentName);
      await page.getByRole("button", { name: "选择保存位置" }).click();
      await finishPicker(app, page, "folder", root);
      await expect(page.getByRole("button", { name: `当前资源库 ${currentName}` })).toBeVisible();
      await expect(asset).toBeVisible();
      await waitForLibraryLoadingToFinish(page);
    }

    await libraryMenuAction(page, currentName, "导入资源库");
    await page.getByRole("button", { name: "导入资源库文件夹" }).click();
    await finishPicker(app, page, "folder", path.join(root, mergeName));
    await page.getByRole("button", { name: "复制到新位置" }).click();
    await finishPicker(app, page, "folder", null);
    await expect(page.getByRole("button", { name: `当前资源库 ${currentName}` })).toBeVisible();

    await libraryMenuAction(page, currentName, "从硬盘删除资源库…");
    const confirm = page.getByRole("dialog", { name: "从磁盘删除这个资源库？" });
    await expect(confirm).toBeVisible();
    await expectNoProgressWhileWaiting(page);
    await expect(assetCard(page, "BillfishPack.png")).toBeVisible();
    await confirm.getByRole("button", { name: "取消", exact: true }).click();
    await expect(confirm).toBeHidden();
    expect(existsSync(path.join(root, currentName))).toBe(true);
    await libraryMenuAction(page, currentName, "从硬盘删除资源库…");
    await confirm.getByRole("button", { name: "从磁盘删除", exact: true }).click();
    await expect.poll(() => existsSync(path.join(root, currentName))).toBe(false);
  } finally {
    await app.close();
    removeOwnedDirectorySync(root);
  }
});
