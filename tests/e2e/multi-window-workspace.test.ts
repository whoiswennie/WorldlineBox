import type { WorldlineBoxLibraryApi } from "../../src/shared/library-api";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";

import {
  assetCard,
  clickNativeApplicationMenuItem,
  electronLaunchEnv,
  importFilesThroughBridge,
  resolveElectronExecutablePath,
  waitForLibraryLoadingToFinish,
} from "./electron-test-helpers";

test.describe.configure({ timeout: 120_000 });
test.use({ actionTimeout: 12_000 });

function launchApp(
  temporaryRoot: string,
  libraryPath: string,
  importFiles: string,
  extraEnv: Record<string, string> = {},
) {
  const applicationDirectory =
    process.env.WORLDLINEBOX_E2E_APP_DIRECTORY ?? process.cwd();
  return electron.launch({
    args: [applicationDirectory],
    cwd: applicationDirectory,
    executablePath: resolveElectronExecutablePath(),
    env: electronLaunchEnv({
      WORLDLINEBOX_E2E: "1",
      WORLDLINEBOX_E2E_CREATE_PARENT_PATH: temporaryRoot,
      WORLDLINEBOX_E2E_OPEN_LIBRARY_PATH: libraryPath,
      WORLDLINEBOX_E2E_USER_DATA_PATH: path.join(temporaryRoot, "user-data"),
      WORLDLINEBOX_E2E_IMPORT_FILES: importFiles,
      ...extraEnv,
    }),
  });
}

function getWorkspacePages(app: ElectronApplication): Page[] {
  const result: Page[] = [];
  for (const page of app.windows()) {
    if (page.isClosed()) continue;
    try {
      const url = page.url();
      if (url.includes("main_window") && !url.includes("offscreen-thumbnail")) {
        result.push(page);
      }
    } catch {
      // Ignore closing/offscreen pages.
    }
  }
  return result;
}

async function countLiveWorkspaceWindows(
  app: ElectronApplication,
): Promise<number> {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().filter(
      (w) =>
        !w.isDestroyed() &&
        (w.isVisible() || (process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === "1" && w.webContents.getURL().includes("windowSessionId="))) &&
        w.webContents.getURL().includes("main_window") &&
        !w.webContents.getURL().includes("offscreen-thumbnail"),
    ).length,
  );
}

async function waitForNextWorkspacePage(
  app: ElectronApplication,
  existingPages: readonly Page[],
): Promise<Page> {
  const known = new Set(existingPages);
  let found: Page | undefined;
  await expect
    .poll(
      () => {
        const current = getWorkspacePages(app);
        found = current.find((candidate) => !known.has(candidate));
        return Boolean(found);
      },
      { timeout: 20_000 },
    )
    .toBe(true);
  const page = found!;
  await page.waitForLoadState("domcontentloaded");
  if (!existingPages.length) await page.locator('[data-application-module="assets"]').click();
  await expect(page.locator("main.app-shell")).toBeVisible({ timeout: 15_000 });
  await waitForLibraryLoadingToFinish(page);
  return page;
}

async function createLibrary(window: Page, name: string) {
  await window.getByRole("button", { name: "创建资源库" }).click();
  await window.getByRole("textbox", { name: "名称" }).fill(name);
  await window.getByRole("button", { name: "创建", exact: true }).click();
  await expect(
    window.getByRole("button", { name: `当前资源库 ${name}` }),
  ).toBeVisible({ timeout: 15_000 });
  await waitForLibraryLoadingToFinish(window);
}

function folderRow(window: Page, name: string) {
  const escapedName = name.replace(/["\\]/gu, "\\$&");
  return window.locator(
    `.navigation-pane button.nav-row[data-nav-folder-kind="managed"][data-hover-tip="${escapedName}"]`,
  );
}

async function createFolder(window: Page, name: string) {
  await window.getByRole("button", { name: "添加文件夹" }).click();
  const input = window.locator(".nav-inline-edit input");
  await expect(input).toBeVisible();
  await input.fill(name);
  await input.press("Enter");
  await expect(folderRow(window, name)).toBeVisible({ timeout: 10_000 });
}

test("supports single-process multi-window creation, tab tear-off & docking, viewer transfer, pin/compact grip, cross-window asset DnD, live sync, viewer external-trash banner, and shared undo", async () => {
  const tempRoot = mkdtempSync(path.join(tmpdir(), "worldlinebox-e2e-multiwin-"));
  const libraryPath = path.join(tempRoot, "ArtLibrary.worldlinebox");
  const heroPng = path.join(tempRoot, "hero.png");
  const propPng = path.join(tempRoot, "prop.png");
  writeFileSync(
    heroPng,
    await sharp({
      create: {
        width: 96,
        height: 72,
        channels: 3,
        background: { r: 68, g: 132, b: 235 },
      },
    })
      .png()
      .toBuffer(),
  );
  writeFileSync(
    propPng,
    await sharp({
      create: {
        width: 96,
        height: 72,
        channels: 3,
        background: { r: 236, g: 126, b: 66 },
      },
    })
      .png()
      .toBuffer(),
  );

  let app: ElectronApplication | undefined;
  try {
    app = await launchApp(
      tempRoot,
      libraryPath,
      `${heroPng}${path.delimiter}${propPng}`,
    );

    const winA = await waitForNextWorkspacePage(app, []);
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(
        (w) => !w.isDestroyed() && (w.isVisible() || (process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === "1" && w.webContents.getURL().includes("windowSessionId="))),
      );
      main?.setBounds({ x: 40, y: 40, width: 880, height: 700 });
    });

    // 1. Dynamic OS window title before and after opening library
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toContain("未打开资源库 — WorldlineBox");

    await createLibrary(winA, "美术库");
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toBe("所有资产 — 美术库 — WorldlineBox");

    await createFolder(winA, "角色设定");
    await createFolder(winA, "环境概念");
    await importFilesThroughBridge(winA, "角色设定");

    await folderRow(winA, "角色设定").click();
    await expect(assetCard(winA, "hero.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winA, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toBe("角色设定 — 美术库 — WorldlineBox");

    // 2. Context menu "在新窗口中打开" on "环境概念" folder -> spawns Window B with Back history base
    const beforeOpenNew = getWorkspacePages(app);
    await folderRow(winA, "环境概念").click({ button: "right" });
    await winA.getByRole("menuitem", { name: "在新窗口中打开" }).click();

    const winB = await waitForNextWorkspacePage(app, beforeOpenNew);
    const winBWindowId = await winB.evaluate(async () => {
      const boot = await (
        window as unknown as {
          worldlinebox: {
            shell: {
              getWindowBootstrap(): Promise<{ windowId: number } | null>;
            };
          };
        }
      ).worldlinebox.shell.getWindowBootstrap();
      return boot?.windowId ?? -1;
    });
    expect(winBWindowId).toBeGreaterThan(0);

    await app.evaluate(({ BrowserWindow }, targetId) => {
      BrowserWindow.fromId(targetId)?.setBounds({
        x: 960,
        y: 60,
        width: 880,
        height: 700,
      });
    }, winBWindowId);

    await expect
      .poll(() => winB.title(), { timeout: 10_000 })
      .toBe("环境概念 — 美术库 — WorldlineBox");
    await expect(winB.getByRole("button", { name: "后退" })).toBeEnabled();

    const denied = await winB.evaluate(async () => {
      const api = (window as unknown as { worldlinebox: { library: WorldlineBoxLibraryApi } }).worldlinebox.library;
      const libraries = await api.listOpen();
      if (!libraries.ok) throw new Error("Secondary window cannot list the shared library");
      return api.close({ libraryId: libraries.value[0]!.libraryId });
    });
    expect(denied).toMatchObject({ ok: false, error: { code: "CANCELLED" } });
    await expect(assetCard(winA, "hero.png")).toBeVisible();

    // 3. Tear off Tab #2 (>=36px) with open AssetPreviewModal -> spawns Window C preserving viewer state
    await winA.locator(".workspace-tab-add").click();
    await expect(winA.locator(".workspace-tab")).toHaveCount(2);
    await expect
      .poll(() => winA.title(), { timeout: 10_000 })
      .toBe("所有资产（共 2 个标签）— 美术库 — WorldlineBox");

    await folderRow(winA, "角色设定").click();
    await expect(assetCard(winA, "hero.png")).toBeVisible({ timeout: 10_000 });
    await assetCard(winA, "hero.png").dblclick();
    await expect(winA.locator(".preview-modal")).toBeVisible({ timeout: 10_000 });
    await expect(
      winA
        .locator(".preview-modal .zoomable-image-stage, .preview-modal img")
        .first(),
    ).toBeVisible({ timeout: 10_000 });

    const pagesBeforeTearOff = getWorkspacePages(app);
    const secondTabBox = await winA
      .locator(".workspace-tab")
      .nth(1)
      .boundingBox();
    expect(secondTabBox).not.toBeNull();
    const startX = Math.round(secondTabBox!.x + secondTabBox!.width / 2);
    const startY = Math.round(secondTabBox!.y + secondTabBox!.height / 2);

    await winA.mouse.move(startX, startY);
    await winA.mouse.down();
    await winA.mouse.move(startX + 12, startY + 90, { steps: 6 });
    await expect(winA.locator(".workspace-tab-tearoff-preview")).toBeVisible();
    await winA.mouse.up();

    const winC = await waitForNextWorkspacePage(app, pagesBeforeTearOff);
    await expect(winA.locator(".workspace-tab")).toHaveCount(1);
    await expect(winC.locator(".preview-modal")).toBeVisible({ timeout: 15_000 });
    await expect(
      winC
        .locator(".preview-modal .zoomable-image-stage, .preview-modal img")
        .first(),
    ).toBeVisible({ timeout: 15_000 });

    await winC.keyboard.press("Escape");
    await expect(winC.locator(".preview-modal")).toBeHidden({ timeout: 10_000 });

    const winCId = await winC.evaluate(async () => {
      const boot = await (
        window as unknown as {
          worldlinebox: {
            shell: {
              getWindowBootstrap(): Promise<{ windowId: number } | null>;
            };
          };
        }
      ).worldlinebox.shell.getWindowBootstrap();
      return boot?.windowId ?? -1;
    });

    // 4. Single-tab empty-screen drop (`D-01 = Option A`) relocates Window C directly without duplicating
    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)?.setBounds({
        x: 140,
        y: 460,
        width: 760,
        height: 520,
      });
    }, winCId);
    const boundsBeforeMove = await app.evaluate(({ BrowserWindow }, id) => {
      return BrowserWindow.fromId(id)?.getBounds() ?? null;
    }, winCId);

    const soleTabBox = await winC.locator(".workspace-tab").first().boundingBox();
    expect(soleTabBox).not.toBeNull();
    await winC.mouse.move(
      Math.round(soleTabBox!.x + soleTabBox!.width / 2),
      Math.round(soleTabBox!.y + soleTabBox!.height / 2),
    );
    await winC.mouse.down();
    await winC.mouse.move(
      Math.round(soleTabBox!.x + soleTabBox!.width / 2 + 180),
      Math.round(soleTabBox!.y + soleTabBox!.height / 2 + 80),
      { steps: 6 },
    );
    await winC.mouse.up();

    await expect
      .poll(
        async () => {
          const nextBounds = await app!.evaluate(({ BrowserWindow }, id) => {
            return BrowserWindow.fromId(id)?.getBounds() ?? null;
          }, winCId);
          return nextBounds ? nextBounds.x !== boundsBeforeMove?.x : false;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    expect(await countLiveWorkspaceWindows(app)).toBe(3);

    // 5. Cross-window tab dock/merge: drag Tab #2 from Window C onto Window A's top tab bar -> slot highlights & merges
    await winC.locator(".workspace-tab-add").click();
    await expect(winC.locator(".workspace-tab")).toHaveCount(2);

    const winATabBarTarget = await app.evaluate(({ BrowserWindow }) => {
      const first = BrowserWindow.getAllWindows()
        .filter((w) => !w.isDestroyed() && (w.isVisible() || (process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === "1" && w.webContents.getURL().includes("windowSessionId="))))
        .sort((a, b) => a.id - b.id)[0]!;
      const cb = first.getContentBounds();
      return { screenX: cb.x + 280, screenY: cb.y + 18 };
    });
    const winCContentOrigin = await app.evaluate(({ BrowserWindow }, id) => {
      const cb = BrowserWindow.fromId(id)!.getContentBounds();
      return { x: cb.x, y: cb.y };
    }, winCId);

    const targetClientXInC = winATabBarTarget.screenX - winCContentOrigin.x;
    const targetClientYInC = winATabBarTarget.screenY - winCContentOrigin.y;
    const cTabBox2 = await winC.locator(".workspace-tab").nth(1).boundingBox();
    expect(cTabBox2).not.toBeNull();
    const cStartX = Math.round(cTabBox2!.x + cTabBox2!.width / 2);
    const cStartY = Math.round(cTabBox2!.y + cTabBox2!.height / 2);

    await winC.evaluate(
      ({ sx, sy, tx, ty }) => {
        const tabEl = document.querySelectorAll<HTMLElement>(".workspace-tab")[1]!;
        const fire = (type: string, cx: number, cy: number) => {
          tabEl.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId: 7,
              button: 0,
              buttons: 1,
              clientX: cx,
              clientY: cy,
              screenX: cx,
              screenY: cy,
            }),
          );
        };
        fire("pointerdown", sx, sy);
        fire("pointermove", sx, sy + 64);
        fire("pointermove", tx, ty);
      },
      {
        sx: cStartX,
        sy: cStartY,
        tx: targetClientXInC,
        ty: targetClientYInC,
      },
    );

    await expect(winA.locator(".workspace-tab-drop-slot")).toBeVisible({
      timeout: 10_000,
    });

    await winC.evaluate(
      ({ tx, ty }) => {
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            button: 0,
            buttons: 0,
            clientX: tx,
            clientY: ty,
            screenX: tx,
            screenY: ty,
          }),
        );
      },
      { tx: targetClientXInC, ty: targetClientYInC },
    );

    await expect(winA.locator(".workspace-tab")).toHaveCount(2, {
      timeout: 10_000,
    });
    await expect(winC.locator(".workspace-tab")).toHaveCount(1, {
      timeout: 10_000,
    });

    // 6. Cross-window asset card drag-and-drop (Window A "角色设定" -> Window B "环境概念"), live sync, and shared Ctrl+Z Undo!
    await folderRow(winA, "角色设定").click();
    await expect(assetCard(winA, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winB, "prop.png")).toHaveCount(0);

    await assetCard(winA, "prop.png").evaluate((el) => {
      const dt = new DataTransfer();
      el.dispatchEvent(
        new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: dt,
        }),
      );
    });

    await expect
      .poll(
        async () => {
          await winB.locator(".workspace-canvas").evaluate((el) => {
            const dt = new DataTransfer();
            el.dispatchEvent(
              new DragEvent("dragover", {
                bubbles: true,
                cancelable: true,
                clientX: 260,
                clientY: 220,
                dataTransfer: dt,
              }),
            );
          });
          return winB.locator(".cross-window-asset-drop-badge").count();
        },
        { timeout: 10_000 },
      )
      .toBeGreaterThan(0);
    await expect(winB.locator(".cross-window-asset-drop-badge")).toContainText(
      "环境概念",
    );

    await winB.locator(".workspace-canvas").evaluate((el) => {
      const dt = new DataTransfer();
      el.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          clientX: 260,
          clientY: 220,
          dataTransfer: dt,
        }),
      );
    });

    await assetCard(winA, "prop.png")
      .first()
      .evaluate((el) => {
        const dt = new DataTransfer();
        el.dispatchEvent(
          new DragEvent("dragend", {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          }),
        );
      })
      .catch(() => undefined);

    await expect(assetCard(winB, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winA, "prop.png")).toHaveCount(0, {
      timeout: 10_000,
    });

    // Playwright page keys bypass the macOS application menu accelerator.
    if (process.platform === "darwin") {
      await clickNativeApplicationMenuItem(app, "edit.undo", winBWindowId);
    } else {
      await winB.keyboard.press("Control+z");
    }
    await expect(assetCard(winA, "prop.png")).toBeVisible({ timeout: 10_000 });
    await expect(assetCard(winB, "prop.png")).toHaveCount(0, {
      timeout: 10_000,
    });

    // 7. Live sync protection for open viewer: trash `hero.png` in Window A while open in Window B's viewer -> banner + `立即还原`
    await folderRow(winB, "角色设定").click();
    await expect(assetCard(winB, "hero.png")).toBeVisible({ timeout: 10_000 });
    await assetCard(winB, "hero.png").dblclick();
    await expect(winB.locator(".preview-modal")).toBeVisible({ timeout: 10_000 });

    await assetCard(winA, "hero.png").click({ button: "right" });
    await winA.getByRole("menuitem", { name: "移入回收站" }).click();
    await expect(assetCard(winA, "hero.png")).toHaveCount(0, {
      timeout: 10_000,
    });

    await expect(winB.locator(".preview-modal")).toBeVisible();
    const banner = winB.locator(".preview-external-status-banner");
    await expect(banner).toBeVisible({ timeout: 10_000 });
    await expect(banner).toContainText("另一窗口");
    await banner.getByRole("button", { name: "立即还原" }).click();

    await expect(banner).toBeHidden({ timeout: 10_000 });
    await expect(assetCard(winA, "hero.png")).toBeVisible({ timeout: 10_000 });
    await winB.keyboard.press("Escape");
    await expect(winB.locator(".preview-modal")).toBeHidden({ timeout: 10_000 });

    // 8. Top-bar right `置顶固定` (Always-on-Top) pin button + compact 380x280px >=36x28px blank drag grip & tab >=24x24px
    const pinButton = winB.locator(".window-pin-toggle");
    await expect(pinButton).toBeVisible();
    await expect(pinButton).toHaveAttribute("aria-pressed", "false");
    await pinButton.click();
    await expect(pinButton).toHaveAttribute("aria-pressed", "true");
    const isPinnedInMain = await app.evaluate(({ BrowserWindow }, id) => {
      return BrowserWindow.fromId(id)?.isAlwaysOnTop() ?? false;
    }, winBWindowId);
    expect(isPinnedInMain).toBe(true);

    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id)?.setBounds({
        x: 960,
        y: 80,
        width: 380,
        height: 280,
      });
    }, winBWindowId);
    await expect
      .poll(() => winB.evaluate(() => window.innerWidth), { timeout: 10_000 })
      .toBeLessThanOrEqual(400);
    await expect(
      winB.locator(".app-shell.left-collapsed.right-collapsed"),
    ).toBeVisible({ timeout: 5_000 });

    const compactMetrics = await winB.evaluate(() => {
      const tab = document.querySelector<HTMLElement>(".workspace-tab");
      const grip = document.querySelector<HTMLElement>(
        '[data-testid="workspace-tabs-window-grip"]',
      );
      const pin = document.querySelector<HTMLElement>(".window-pin-toggle");
      const tabRect = tab?.getBoundingClientRect();
      const gripRect = grip?.getBoundingClientRect();
      const pinRect = pin?.getBoundingClientRect();
      return {
        tabWidth: tabRect ? Math.round(tabRect.width) : 0,
        tabHeight: tabRect ? Math.round(tabRect.height) : 0,
        gripWidth: gripRect ? Math.round(gripRect.width) : 0,
        gripHeight: gripRect ? Math.round(gripRect.height) : 0,
        gripRight: gripRect ? Math.round(gripRect.right) : 0,
        pinLeft: pinRect ? Math.round(pinRect.left) : 0,
        pinWidth: pinRect ? Math.round(pinRect.width) : 0,
      };
    });
    expect(compactMetrics.tabWidth).toBeGreaterThanOrEqual(24);
    expect(compactMetrics.tabHeight).toBeGreaterThanOrEqual(24);
    expect(compactMetrics.gripWidth).toBeGreaterThanOrEqual(36);
    expect(compactMetrics.gripHeight).toBeGreaterThanOrEqual(28);
    expect(compactMetrics.pinWidth).toBeGreaterThanOrEqual(24);
    expect(compactMetrics.gripRight).toBeLessThanOrEqual(
      compactMetrics.pinLeft + 2,
    );

    // 9. `主菜单 → 窗口 → 新建窗口` opens a cascaded window sharing the open library
    if (process.platform !== "darwin") {
      const beforeMenuNew = getWorkspacePages(app);
      await winA.getByRole("button", { name: "主菜单" }).click();
      await winA.getByRole("menuitem", { name: "窗口", exact: true }).hover();
      await winA.getByRole("menuitem", { name: "新建窗口" }).click();
      const winD = await waitForNextWorkspacePage(app, beforeMenuNew);
      await expect
        .poll(() => winD.title(), { timeout: 10_000 })
        .toBe("所有资产 — 美术库 — WorldlineBox");
      expect(await countLiveWorkspaceWindows(app)).toBe(4);
      const beforeShortcut = getWorkspacePages(app);
      await winD.keyboard.press("Control+n");
      const winE = await waitForNextWorkspacePage(app, beforeShortcut);
      await expect(winE.locator(".window-pin-toggle")).toBeVisible();
      expect(await countLiveWorkspaceWindows(app)).toBe(5);
    }
  } finally {
    if (app) {
      await Promise.race([
        app.close().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 4000)).then(() => {
          try {
            app?.process().kill("SIGKILL");
          } catch {
            // Best-effort cleanup.
          }
        }),
      ]);
    }
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
});

test("creates a document, changes its cover and edits model materials through the desktop bridge", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "worldlinebox-e2e-materials-"));
  const model = path.join(root, "triangle.obj");
  const image = path.join(root, "texture.png");
  writeFileSync(model, "v 0 0 0\nv 1 0 0\nv 0 1 0\nusemtl Canvas\nf 1 2 3\n");
  await sharp({ create: { width: 64, height: 64, channels: 3, background: "#8855bb" } }).png().toFile(image);
  let app: ElectronApplication | undefined;
  try {
    app = await launchApp(root, path.join(root, "Studio.worldlinebox"), [model, image].join(path.delimiter), {
      WORLDLINEBOX_E2E_MODEL_TEXTURE_FILE: image,
      WORLDLINEBOX_E2E_CUSTOM_COVER_FILE: image,
    });
    const win = await waitForNextWorkspacePage(app, []);
    await createLibrary(win, "Studio");
    await importFilesThroughBridge(win);
    await expect(assetCard(win, "triangle.obj")).toBeVisible();
    const results = await win.evaluate(async () => {
      const api = (window as unknown as { worldlinebox: { library: WorldlineBoxLibraryApi } }).worldlinebox.library;
      function unwrap<T>(value: { ok: true; value: T } | { ok: false; error: unknown }): T {
        if (!value.ok) throw new Error(JSON.stringify(value.error));
        return value.value;
      }
      const { libraryId } = unwrap(await api.listOpen())[0]!;
      const assets = unwrap(await api.listAssets({ libraryId, recursive: true }));
      const coverAssetId = assets.find(a => a.displayName === "texture.png")!.assetId;
      const assetId = assets.find(a => a.displayName === "triangle.obj")!.assetId;
      const doc = unwrap(await api.createTextAsset({ libraryId, fileName: "study.md", content: "# Sketch" }));
      const target = { libraryId, assetId: doc.asset.assetId };
      const local = unwrap(await api.setAssetCustomCoverFromFileDialog(target));
      const cover = unwrap(await api.setAssetCustomCover({ ...target, coverAssetId }));
      const cleared = unwrap(await api.clearAssetCustomCover(target));
      const path = unwrap(await api.pickModelTextureFile({ libraryId }));
      if (path.canceled) throw new Error("Missing local texture fixture");
      const base = { libraryId, assetId, materialName: "Canvas", regenerateThumbnail: false };
      const mr = unwrap(await api.setModelMaterial({ ...base, patch: {
        workflow: "metallic-roughness", metalness: 0.4,
        textures: { baseColor: { kind: "asset", assetId: coverAssetId }, normal: { kind: "external-token", token: path.token } },
      }}));
      const sg = unwrap(await api.setModelMaterial({ ...base, patch: { workflow: "specular-glossiness", glossiness: 0.6 }}));
      const current = unwrap(await api.getModelMaterials({ libraryId, assetId }));
      const reset = unwrap(await api.resetModelMaterials(base));
      return { local: !local.canceled, cover: cover.asset.hasCustomCover, cleared: cleared.cleared,
        mr: mr.materials.Canvas, sg: sg.materials.Canvas, current: current.materials.Canvas, reset: reset.materials };
    });
    expect(results).toMatchObject({
      local: true, cover: true, cleared: true, reset: {},
      mr: { metalness: 0.4, textures: { baseColor: { missing: false }, normal: { missing: false } } },
      sg: { workflow: "specular-glossiness", glossiness: 0.6 },
      current: { workflow: "specular-glossiness" },
    });
    await assetCard(win, "triangle.obj").click({ button: "right" });
    await win.getByRole("menuitem", { name: "设置自定义封面" }).hover();
    await win.getByRole("menuitem", { name: "从库内图片选择…" }).click();
    const texture = win.locator('.library-resource-picker-card[title="texture.png"]');
    await expect(texture).toBeVisible();
    await texture.dblclick();
    await expect(texture).toBeHidden();
    await expect.poll(() => win.evaluate(async () => {
      const api = (window as unknown as { worldlinebox: { library: WorldlineBoxLibraryApi } }).worldlinebox.library;
      const libraries = await api.listOpen();
      if (!libraries.ok) return false;
      const assets = await api.listAssets({ libraryId: libraries.value[0]!.libraryId, recursive: true });
      return assets.ok && assets.value.some(asset => asset.displayName === "triangle.obj" && asset.hasCustomCover);
    })).toBe(true);
    await assetCard(win, "triangle.obj").dblclick();
    await expect(win.locator(".model-viewer-gizmo-node")).toHaveCount(6);
    // WorldlineBox reveals the viewer toolbar when the pointer approaches its lower edge.
    const bounds = await win.locator(".model-viewer-canvas").boundingBox();
    if (!bounds) throw new Error("3D canvas did not mount");
    await win.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 15, { steps: 5 });
    await win.locator(".model-viewer-material-button").click();
    await expect(win.locator(".model-viewer-material-panel")).toBeVisible();
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("plays an embedded live photo in a dedicated viewer tab and preserves the browse tab", async () => {
  const ffmpeg = process.env.WORLDLINEBOX_REAL_FFMPEG_PATH ?? path.resolve(
    "resources", "ffmpeg", process.platform + "-" + process.arch, process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg",
  );
  test.skip(!existsSync(ffmpeg), "Requires a bundled FFmpeg binary for a playable motion-photo fixture.");
  const root = mkdtempSync(path.join(tmpdir(), "worldlinebox-e2e-motion-"));
  let app: ElectronApplication | undefined;
  try {
    const video = path.join(root, "motion.mp4");
    execFileSync(ffmpeg, [
      "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=12:d=4",
      "-c:v", "libvpx-vp9", "-deadline", "realtime", "-pix_fmt", "yuv420p", "-movflags", "+faststart", video,
    ], { windowsHide: true });
    const image = path.join(root, "motion.jpg");
    const jpeg = await sharp({
      create: { width: 1280, height: 960, channels: 3, background: "#547dbe" },
    }).jpeg().toBuffer();
    writeFileSync(image, Buffer.concat([jpeg, readFileSync(video)]));
    const still = path.join(root, "still.jpg");
    writeFileSync(still, jpeg);
    app = await launchApp(root, path.join(root, "Photos.worldlinebox"), [image, still].join(path.delimiter), {
      WORLDLINEBOX_E2E_PERF_OFFSCREEN: "1",
      WORLDLINEBOX_E2E_LOCALE: "zh-CN",
    });
    const win = await waitForNextWorkspacePage(app, []);
    await createLibrary(win, "Photos");
    await importFilesThroughBridge(win);
    const card = assetCard(win, "motion.jpg");
    await expect(card).toBeVisible();
    await expect.poll(() => win.evaluate(async () => {
      const api = (window as unknown as { worldlinebox: { library: WorldlineBoxLibraryApi } }).worldlinebox.library;
      const open = await api.listOpen();
      if (!open.ok) return false;
      const assets = await api.listAssets({ libraryId: open.value[0]!.libraryId, recursive: true });
      if (!assets.ok) return [];
      return assets.value.filter(asset => asset.isLivePhoto).map(asset => asset.displayName);
    }), { timeout: 15_000 }).toEqual(["motion.jpg"]);
    await win.getByRole("button", { name: "设置", exact: true }).click();
    const settings = win.getByRole("dialog", { name: "通用设置" });
    await settings.getByRole("tab", { name: "浏览", exact: true }).click();
    const toggle = settings.getByRole("switch", { name: "资源在新标签页打开" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await win.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    const stillCard = assetCard(win, "still.jpg");
    await expect(stillCard).toBeVisible();
    await win.getByRole("button", { name: "格式", exact: true }).click();
    await win.getByRole("button", { name: "实况照片", exact: true }).click();
    await expect(stillCard).toHaveCount(0);
    await expect(card).toBeVisible();
    await win.keyboard.press("Escape");
    const tabs = win.locator(".workspace-tab");
    await expect(tabs).toHaveCount(1);
    await card.dblclick();
    await expect(tabs).toHaveCount(2);
    const live = win.locator(".live-photo-control");
    await live.click();
    const clip = win.locator("video.live-photo-video");
    await expect.poll(() => clip.evaluate((v: HTMLVideoElement) => !v.paused && v.currentTime > 0)).toBe(true);
    await live.click();
    await expect(live).toHaveAttribute("aria-pressed", "false");
    await win.keyboard.press("Escape");
    await expect(card).toBeVisible();
    await expect(stillCard).toHaveCount(0);
    await tabs.first().click();
    await expect(card).toBeVisible();
    await expect(stillCard).toHaveCount(0);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("broadcasts batch move progress to a second workspace window", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "worldlinebox-e2e-move-progress-"));
  let app: ElectronApplication | undefined;
  try {
    const files = ["first.txt", "second.txt"].map(name => path.join(root, name));
    for (const file of files) writeFileSync(file, path.basename(file));
    app = await launchApp(root, path.join(root, "Batch.worldlinebox"), files.join(path.delimiter), {
      WORLDLINEBOX_E2E_LOCALE: "zh-CN",
    });
    const primary = await waitForNextWorkspacePage(app, []);
    await createLibrary(primary, "Batch");
    await createFolder(primary, "Incoming");
    await importFilesThroughBridge(primary, "Incoming");
    await expect(assetCard(primary, "second.txt")).toBeVisible();
    const pages = getWorkspacePages(app);
    await folderRow(primary, "Incoming").click({ button: "right" });
    await primary.getByRole("menuitem", { name: "在新窗口中打开" }).click();
    const secondary = await waitForNextWorkspacePage(app, pages);
    await expect(assetCard(secondary, "first.txt")).toBeVisible();
    const progress = await secondary.evaluateHandle(() => {
      const api = (window as unknown as { worldlinebox: { library: WorldlineBoxLibraryApi } }).worldlinebox.library;
      const phases: string[] = [];
      const off = api.onProgress(event => {
        if (event.type === "asset.fileOperation.progress" && event.kind === "move") {
          phases.push(event.phase);
          if (event.phase === "complete" || event.phase === "failed") off();
        }
      });
      return phases;
    });
    const moved = await primary.evaluate(async () => {
      const api = (window as unknown as { worldlinebox: { library: WorldlineBoxLibraryApi } }).worldlinebox.library;
      const open = await api.listOpen();
      if (!open.ok) throw new Error(JSON.stringify(open.error));
      const libraryId = open.value[0]!.libraryId;
      const items = await api.listAssets({ libraryId, recursive: true });
      if (!items.ok) throw new Error(JSON.stringify(items.error));
      const result = await api.moveAssets({
        libraryId, assetIds: items.value.map(item => item.assetId), targetFolderId: null,
      });
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      return result.value.movedCount;
    });
    expect(moved).toBe(2);
    await expect.poll(() => progress.jsonValue()).toEqual(["prepare", "run", "saving", "complete"]);
    await expect(assetCard(secondary, "first.txt")).toHaveCount(0);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});

test("sorts by extension, freezes GIF covers and rebuilds library thumbnails", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "worldlinebox-e2e-thumbnail-settings-"));
  let app: ElectronApplication | undefined;
  try {
    const gif = path.join(root, "z-animation.gif");
    const strip = path.join(root, "a-strip.png");
    const frameBytes = 100 * 80 * 3;
    await sharp(Buffer.concat([Buffer.alloc(frameBytes, 60), Buffer.alloc(frameBytes, 180)]), {
      raw: { width: 100, height: 160, channels: 3, pageHeight: 80 },
    }).gif({ delay: [300, 300], loop: 0 }).toFile(gif);
    expect((await sharp(gif).metadata()).pages).toBe(2);
    await sharp({ create: { width: 400, height: 3200, channels: 3, background: "#2776c7" } }).png().toFile(strip);
    app = await launchApp(root, path.join(root, "Browse.worldlinebox"), [strip, gif].join(path.delimiter), {
      WORLDLINEBOX_E2E_PERF_OFFSCREEN: "1",
      WORLDLINEBOX_E2E_LOCALE: "zh-CN",
    });
    const win = await waitForNextWorkspacePage(app, []);
    await createLibrary(win, "Browse");
    await importFilesThroughBridge(win);
    const card = assetCard(win, "z-animation.gif");
    await expect(card).toBeVisible();
    await expect(assetCard(win, "a-strip.png")).toBeVisible();
    await win.locator(".sort-mode-control .dimension-filter-btn").click();
    await win.getByRole("option", { name: "文件后缀", exact: true }).click();
    await expect(win.locator(".asset-card").first()).toHaveAttribute("data-asset-name", "z-animation.gif");
    await win.getByRole("button", { name: "设置", exact: true }).click();
    const settings = win.getByRole("dialog", { name: "通用设置" });
    await settings.getByRole("tab", { name: "浏览", exact: true }).click();
    const autoPlay = settings.getByRole("switch", { name: "自动播放 GIF" });
    await expect(autoPlay).toHaveAttribute("aria-checked", "true");
    await autoPlay.click();
    await win.keyboard.press("Escape");
    await win.mouse.move(10, 10);
    await expect(card.locator("img.asset-thumbnail")).toHaveAttribute("src", /^blob:/);
    await card.hover();
    await expect(card.locator("img.asset-thumbnail")).toHaveAttribute("src", /^worldlinebox:/);
    await win.mouse.move(10, 10);
    await expect(card.locator("img.asset-thumbnail")).toHaveAttribute("src", /^blob:/);

    const currentThumbnail = () => win.evaluate(async () => {
      const api = (window as unknown as { worldlinebox: { library: WorldlineBoxLibraryApi } }).worldlinebox.library;
      const opened = await api.listOpen();
      if (!opened.ok) return null;
      const assets = await api.listAssets({ libraryId: opened.value[0]!.libraryId, recursive: true });
      return assets.ok ? assets.value.find(item => item.displayName === "a-strip.png")?.thumbnailArtifactId : null;
    });
    await expect.poll(currentThumbnail, { timeout: 20_000 }).toBeTruthy();
    const original = await currentThumbnail();
    await win.getByRole("button", { name: "当前资源库 Browse" }).click();
    await win.getByText("资源库设置", { exact: true }).click();
    await win.getByTestId("library-thumbnails-regenerate-needed").click();
    await expect(win.locator(".library-settings-thumbnail-feedback")).toContainText("无需重新生成");
    await win.getByTestId("library-thumbnails-regenerate-all").click();
    await expect(win.getByTestId("library-thumbnails-regenerate-all-confirm")).toBeVisible();
    expect(await currentThumbnail()).toBe(original);
    await win.getByTestId("library-thumbnails-regenerate-all-confirm").click();
    await expect(win.locator(".library-settings-thumbnail-feedback")).toContainText("已加入后台队列 1 项");
    await expect.poll(async () => {
      const next = await currentThumbnail();
      return Boolean(next && next !== original);
    }, { timeout: 20_000 }).toBe(true);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 4 });
  }
});
