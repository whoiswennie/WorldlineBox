// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ImportLibraryChooserDialog, OpenLibraryChooserDialog } from "../../src/renderer/ImportLibraryChooserDialog";
import { LocaleProvider } from "../../src/renderer/i18n";

describe("ImportLibraryChooserDialog external library open", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("keeps Eagle and Billfish collapsed until 迁移创建资源库 is expanded", async () => {
    const onOpenEagle = vi.fn();
    const onOpenBillfish = vi.fn();
    const onImportFolder = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          null,
          createElement(ImportLibraryChooserDialog, {
            open: true,
            onImportFolder,
            onImportZip: vi.fn(),
            onOpenEagle,
            onOpenBillfish,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    expect(findButton(/从 Eagle 资源库迁移|Migrate from Eagle library/)).toBeUndefined();
    expect(
      findButton(/从 Billfish 资源库迁移|Migrate from Billfish library/),
    ).toBeUndefined();

    const disclosure = findButton(/迁移创建资源库|Migrate from Eagle/);
    expect(disclosure).toBeDefined();
    expect(disclosure?.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      disclosure?.click();
    });

    expect(disclosure?.getAttribute("aria-expanded")).toBe("true");
    const eagle = findButton(/从 Eagle 资源库迁移|Migrate from Eagle library/);
    const billfish = findButton(/从 Billfish 资源库迁移|Migrate from Billfish library/);
    expect(eagle).toBeDefined();
    expect(eagle?.disabled).toBe(false);
    expect(eagle?.className).toContain("secondary-button");
    expect(eagle?.parentElement?.className).toContain("dialog-actions");
    expect(billfish?.disabled).toBe(false);

    await act(async () => {
      eagle?.click();
      findButton(/从 Eagle 素材包迁移|Migrate from Eagle pack/)?.click();
      findButton(/从 Billfish 素材包迁移|Migrate from Billfish pack/)?.click();
    });
    expect(onOpenEagle.mock.calls).toEqual([["library"], ["pack"]]);
    expect(onOpenBillfish.mock.calls).toEqual([["pack"]]);
    expect(onImportFolder).not.toHaveBeenCalled();
  });

  it("uses import-external copy and the merge Eagle action when a library is open", async () => {
    const onImportEagle = vi.fn();
    const onImportBillfish = vi.fn();
    const onOpenEagle = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(ImportLibraryChooserDialog, {
            open: true,
            externalKind: "import",
            onImportFolder: vi.fn(),
            onImportZip: vi.fn(),
            onOpenEagle,
            onImportEagle,
            onImportBillfish,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    const disclosure = findButton(/导入到当前资源库/);
    expect(disclosure).toBeDefined();
    expect(findButton(/迁移创建资源库/)).toBeUndefined();

    await act(async () => {
      disclosure?.click();
    });

    const eagle = findButton(/从 Eagle 资源库导入/);
    expect(eagle).toBeDefined();
    expect(eagle?.className).toContain("secondary-button");
    expect(eagle?.parentElement?.className).toContain("dialog-actions");
    expect(findButton(/从 Billfish.*导入/)?.disabled).toBe(false);

    for (const label of [/从 Eagle 资源库导入/, /从 Eagle 素材包导入/, /从 Billfish 资源库导入/, /从 Billfish 素材包导入/]) {
      await act(async () => { findButton(label)?.click(); });
      expect(container!.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
      await act(async () => { findButton(/选择并导入/)?.click(); });
    }
    const options = { placeInSourceSubfolder: true };
    expect(onImportEagle.mock.calls).toEqual([["library", options], ["pack", options]]);
    expect(onImportBillfish.mock.calls).toEqual([["library", options], ["pack", options]]);
    expect(onOpenEagle).not.toHaveBeenCalled();
  });
});

describe("OpenLibraryChooserDialog", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("keeps Eagle and Billfish collapsed until 迁移创建资源库 is expanded", async () => {
    const onOpenWorldlineBox = vi.fn();
    const onOpenEagle = vi.fn();
    const onOpenBillfish = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(OpenLibraryChooserDialog, {
            open: true,
            onOpenWorldlineBox,
            onOpenSyncLibrary: vi.fn(),
            onOpenEagle,
            onOpenBillfish,
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    expect(findButton(/从 Eagle 资源库迁移/)).toBeUndefined();
    const worldlinebox = findButton(/打开 WorldlineBox 资源库/);
    expect(worldlinebox).toBeDefined();

    const disclosure = findButton(/迁移创建资源库/);
    expect(disclosure).toBeDefined();

    await act(async () => {
      disclosure?.click();
    });

    const eagle = findButton(/从 Eagle 资源库迁移/);
    expect(eagle).toBeDefined();
    expect(eagle?.className).toContain("secondary-button");
    const billfish = findButton(/从 Billfish 资源库迁移/);
    expect(billfish?.disabled).toBe(false);

    await act(async () => {
      billfish?.click();
    });
    expect(onOpenBillfish).toHaveBeenCalledTimes(1);
    expect(onOpenEagle).not.toHaveBeenCalled();

    await act(async () => {
      worldlinebox?.click();
    });
    expect(onOpenWorldlineBox).toHaveBeenCalledTimes(1);
    expect(onOpenEagle).not.toHaveBeenCalled();
    expect(onOpenBillfish).toHaveBeenCalledTimes(1);
  });

  it("offers 打开同步资源库 as a top-level open action", async () => {
    const onOpenWorldlineBox = vi.fn();
    const onOpenSyncLibrary = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "zh-CN" },
          createElement(OpenLibraryChooserDialog, {
            open: true,
            onOpenWorldlineBox,
            onOpenSyncLibrary,
            onOpenEagle: vi.fn(),
            onOpenBillfish: vi.fn(),
            onCancel: vi.fn(),
          }),
        ),
      );
    });

    const findButton = (pattern: RegExp) =>
      [...container!.querySelectorAll<HTMLButtonElement>("button")].find(
        (button) => pattern.test(button.textContent ?? ""),
      );

    const sync = findButton(/打开同步资源库/);
    expect(sync).toBeDefined();
    expect(sync?.className).toContain("secondary-button");
    expect(sync?.dataset.hoverTip).toContain("WebDAV");
    expect(findButton(/从 Eagle 资源库迁移/)).toBeUndefined();

    await act(async () => {
      sync?.click();
    });
    expect(onOpenSyncLibrary).toHaveBeenCalledTimes(1);
    expect(onOpenWorldlineBox).not.toHaveBeenCalled();
  });
});
