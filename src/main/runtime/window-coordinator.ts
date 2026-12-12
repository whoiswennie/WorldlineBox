import { randomUUID } from "node:crypto";
import { app, BrowserWindow, Menu, screen } from "electron";
import { MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL, MULTI_WINDOW_COUNT_CHANGED_CHANNEL } from "../../shared/protocol/channels";
import { shouldHideWindowOnClose } from "../../shared/window-controls";
import { setApplicationMenuCommandChecked } from "../application-menu";
import type { DesktopUserStateStore } from "../desktop-user-state-store";
import { setWindowsApplicationShortcutAcceleratorsEnabled, setWindowsBrowseShortcutAcceleratorsEnabled } from "../viewer-video-shortcut-menu";
import { sendToLiveWebContents } from "../web-contents-send";
import { getVisibleWorkspaceWindows, type MainRuntimeContext } from "./runtime-context";
import {
  computeCascadedNewWindowBounds,
  NEW_WINDOW_CASCADE_OFFSET_PX,
  type ScreenWorkArea,
  type TransferredWorkspaceTabPayload,
  type WindowBootstrapState,
  type WindowBounds,
  type WindowLayoutSnapshot,
  type WindowPersistedRecord,
} from "../../shared/multi-window";
import {
  multiWindowSessionFilePath,
  readPersistedMultiWindowSession,
  resolveStartupWindowSpecs,
  writePersistedMultiWindowSession,
} from "../multi-window-session-store";

const SESSION_PERSIST_DEBOUNCE_MS = 180;

export interface MainWindowBoundsConfig {
  readonly defaultWidth: number;
  readonly defaultHeight: number;
  readonly minWidth: number;
  readonly minHeight: number;
}

export interface WorkspaceWindowRuntimeMeta {
  readonly windowId: number;
  readonly windowSessionId: string;
  isPrimary: boolean;
  normalBounds: WindowBounds;
  layout: WindowLayoutSnapshot | null;
  initialTransferredTab: TransferredWorkspaceTabPayload | null;
  initialLocation: WindowBootstrapState["initialLocation"];
  hasUnsavedDrafts: boolean;
  unsavedSummary: string | null;
  closeConfirmed: boolean;
  explicitlyClosedByUser: boolean;
  hiddenToTray: boolean;
}

export interface CreateWorkspaceWindowOptions {
  readonly windowSessionId?: string;
  readonly isPrimary?: boolean;
  readonly bounds?: WindowBounds;
  readonly hasExplicitPosition?: boolean;
  readonly maximized?: boolean;
  readonly alwaysOnTop?: boolean;
  readonly initialLayout?: WindowLayoutSnapshot | null;
  readonly initialTransferredTab?: TransferredWorkspaceTabPayload | null;
  readonly initialLocation?: WindowBootstrapState["initialLocation"];
  readonly focus?: boolean;
}

type TrayTaggedBrowserWindow = BrowserWindow & {
  __worldlineboxHiddenToTray?: boolean;
};

export function createMainWindowCoordinator(
  ctx: MainRuntimeContext,
  deps: {
    bounds: MainWindowBoundsConfig;
    desktopUserStateStore: DesktopUserStateStore;
    resolveE2eIsolatedPlacement(size: { width: number; height: number }): WindowBounds | undefined;
    createWindow(bounds: WindowBounds | undefined, position: boolean): BrowserWindow;
    loadWindow(window: BrowserWindow, meta: WorkspaceWindowRuntimeMeta, focus: boolean, maximized: boolean): Promise<void>;
    onWindowClosed(windowId: number): void;
  },
) {
  const { resolveE2eIsolatedPlacement } = deps;
  const fullscreenOnlyByContentsId = new Map<number, boolean>();
  const windowMetaById = new Map<number, WorkspaceWindowRuntimeMeta>();
  const browseShortcutsEnabledByContentsId = new Map<number, boolean>();
  const appShortcutsEnabledByContentsId = new Map<number, boolean>();
  const windowClosedListeners = new Set<(windowId: number) => void>();
  let persistTimer: NodeJS.Timeout | undefined;
  let quitSessionFlushed = false;

  function sessionStorePath(): string {
    return multiWindowSessionFilePath(app.getPath("userData"));
  }

  function getMinSize(): { width: number; height: number } {
    return {
      width: deps.bounds.minWidth,
      height: deps.bounds.minHeight,
    };
  }

  function getDisplayWorkAreas(): {
    displays: ScreenWorkArea[];
    primaryWorkArea: ScreenWorkArea;
  } {
    const primaryWorkArea = screen.getPrimaryDisplay().workArea;
    const displays = screen.getAllDisplays().map((display) => display.workArea);
    return {
      displays: displays.length > 0 ? displays : [primaryWorkArea],
      primaryWorkArea,
    };
  }

  function buildPersistedRecords(options?: {
    preserveClosingLastWindow?: WorkspaceWindowRuntimeMeta;
  }): WindowPersistedRecord[] {
    const records: WindowPersistedRecord[] = [];
    for (const meta of windowMetaById.values()) {
      if (meta.explicitlyClosedByUser) continue;
      const win = ctx.windowRouter.window(meta.windowId);
      if (!win || win.isDestroyed()) continue;
      records.push({
        windowSessionId: meta.windowSessionId,
        isPrimary: meta.isPrimary,
        bounds: meta.normalBounds,
        maximized: win.isMaximized(),
        alwaysOnTop: win.isAlwaysOnTop(),
        ...(meta.layout ? { layout: meta.layout } : {}),
      });
    }
    if (records.length === 0 && options?.preserveClosingLastWindow) {
      const closing = options.preserveClosingLastWindow;
      const closingWin = ctx.windowRouter.window(closing.windowId);
      records.push({
        windowSessionId: closing.windowSessionId,
        isPrimary: true,
        bounds: closing.normalBounds,
        maximized: closingWin && !closingWin.isDestroyed() ? closingWin.isMaximized() : false,
        alwaysOnTop:
          closingWin && !closingWin.isDestroyed() ? closingWin.isAlwaysOnTop() : false,
        ...(closing.layout ? { layout: closing.layout } : {}),
      });
    }
    if (records.length > 0 && !records.some((record) => record.isPrimary)) {
      records[0] = {
        ...records[0]!,
        isPrimary: true,
      };
    }
    return records;
  }

  function persistMultiWindowSessionNow(options?: {
    preserveClosingLastWindow?: WorkspaceWindowRuntimeMeta;
  }): void {
    if (quitSessionFlushed) return;
    if (persistTimer !== undefined) {
      clearTimeout(persistTimer);
      persistTimer = undefined;
    }
    const records = buildPersistedRecords(options);
    writePersistedMultiWindowSession(sessionStorePath(), records, {
      onError: (error) => {
        ctx.logger?.error("multi-window.session-write", error);
      },
    });
  }

  function schedulePersistMultiWindowSession(): void {
    if (quitSessionFlushed || ctx.applicationQuitting) return;
    if (persistTimer !== undefined) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = undefined;
      persistMultiWindowSessionNow();
    }, SESSION_PERSIST_DEBOUNCE_MS);
    persistTimer.unref?.();
  }

  function flushMultiWindowSessionForQuit(): void {
    if (quitSessionFlushed) return;
    if (persistTimer !== undefined) {
      clearTimeout(persistTimer);
      persistTimer = undefined;
    }
    const records = buildPersistedRecords();
    if (records.length > 0) {
      writePersistedMultiWindowSession(sessionStorePath(), records, {
        onError: (error) => {
          ctx.logger?.error("multi-window.session-flush-quit", error);
        },
      });
    }
    quitSessionFlushed = true;
  }

  function installOsShellJumpEntries(): void {
    const newWindowLabel = ctx.appLocale === "zh-CN" ? "新建窗口" : "New Window";
    if (process.platform === "darwin") {
      try {
        app.dock?.setMenu(
          Menu.buildFromTemplate([
            {
              label: newWindowLabel,
              click: () => {
                void openCascadedWorkspaceWindow();
              },
            },
          ]),
        );
      } catch {
        // Ignore Dock menu failures in headless environments.
      }
    } else if (process.platform === "win32") {
      try {
        const launchArgs = app.isPackaged
          ? "--new-window"
          : `${JSON.stringify(app.getAppPath())} --new-window`;
        app.setUserTasks?.([
          {
            program: process.execPath,
            arguments: launchArgs,
            iconPath: process.execPath,
            iconIndex: 0,
            title: newWindowLabel,
            description: newWindowLabel,
          },
        ]);
      } catch {
        // Ignore taskbar User Tasks errors on unsupported Windows shells.
      }
    }
  }

  function setHiddenToTrayFlag(
    window: BrowserWindow,
    meta: WorkspaceWindowRuntimeMeta | undefined,
    hidden: boolean,
  ): void {
    if (meta) meta.hiddenToTray = hidden;
    (window as TrayTaggedBrowserWindow).__worldlineboxHiddenToTray = hidden;
  }

  function isWorkspaceWindowTargetable(window: BrowserWindow): boolean {
    if (window.isDestroyed() || window.isMinimized()) return false;
    if (!ctx.windowRouter.window(window.id)) return false;
    const meta = windowMetaById.get(window.id);
    if (meta?.hiddenToTray || (window as TrayTaggedBrowserWindow).__worldlineboxHiddenToTray) {
      return false;
    }
    const e2eHiddenMode =
      process.env.WORLDLINEBOX_E2E === "1" &&
      (process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === "1" ||
        process.env.WORLDLINEBOX_E2E_RENDERING_MODE === "offscreen");
    return window.isVisible() || e2eHiddenMode;
  }

  function markLogicalWindowFocus(window: BrowserWindow): void {
    if (window.isDestroyed()) return;
    ctx.windowRouter.markFocused(window.id);
    deps.desktopUserStateStore.markFocusedWindow(window.id);
    setApplicationMenuCommandChecked(
      "window.toggle-always-on-top",
      window.isAlwaysOnTop(),
    );
    const contentsId = window.webContents.id;
    setWindowsBrowseShortcutAcceleratorsEnabled(
      browseShortcutsEnabledByContentsId.get(contentsId) ?? true,
    );
    setWindowsApplicationShortcutAcceleratorsEnabled(
      appShortcutsEnabledByContentsId.get(contentsId) ?? true,
      fullscreenOnlyByContentsId.get(contentsId) ?? false,
    );
  }

  function activateWorkspaceWindow(windowId: number): void {
    const target = ctx.windowRouter.window(windowId);
    if (!target || target.isDestroyed()) return;
    const meta = windowMetaById.get(windowId);
    markLogicalWindowFocus(target);

    const e2eShowInactive =
      process.env.WORLDLINEBOX_E2E === "1" &&
      process.env.WORLDLINEBOX_E2E_SHOW_INACTIVE === "1";
    const e2eHideWindow =
      process.env.WORLDLINEBOX_E2E === "1" &&
      process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === "1" &&
      !e2eShowInactive;
    if (e2eHideWindow) {
      setHiddenToTrayFlag(target, meta, false);
      return;
    }
    if (target.isMinimized()) target.restore();
    setHiddenToTrayFlag(target, meta, false);
    if (!target.isVisible()) {
      if (e2eShowInactive) target.showInactive();
      else target.show();
    }
    if (!e2eShowInactive) {
      target.focus();
    }
  }

  async function createWorkspaceWindow(
    options: CreateWorkspaceWindowOptions = {},
  ): Promise<BrowserWindow> {
    const existingWindows = ctx.windowRouter.windows();
    const hasPrimaryAlready = [...windowMetaById.values()].some(
      (candidate) =>
        candidate.isPrimary &&
        !candidate.explicitlyClosedByUser &&
        ctx.windowRouter.window(candidate.windowId) !== undefined,
    );
    const isPrimary =
      options.isPrimary ?? (!hasPrimaryAlready && existingWindows.length === 0);
    const windowSessionId =
      options.windowSessionId ?? (isPrimary ? "primary" : `win-${randomUUID()}`);
    const shouldFocus = options.focus ?? true;

    const window = deps.createWindow(options.bounds, options.hasExplicitPosition ?? Boolean(options.bounds));
    const contentsId = window.webContents.id;
    const initialBounds = window.getBounds();
    const meta: WorkspaceWindowRuntimeMeta = {
      windowId: window.id,
      windowSessionId,
      isPrimary,
      normalBounds: options.bounds ?? initialBounds,
      layout: options.initialLayout ?? null,
      initialTransferredTab: options.initialTransferredTab ?? null,
      initialLocation: options.initialLocation ?? null,
      hasUnsavedDrafts: false,
      unsavedSummary: null,
      closeConfirmed: false,
      explicitlyClosedByUser: false,
      hiddenToTray: false,
    };

    windowMetaById.set(window.id, meta);
    ctx.windowRouter.register(window);
    broadcastWindowCount();

    if (shouldFocus || !ctx.mainWindow) markLogicalWindowFocus(window);
    window.on("focus", () => markLogicalWindowFocus(window));
    if (options.alwaysOnTop) window.setAlwaysOnTop(true);
    const updateNormalBounds = (): void => {
      if (window.isDestroyed()) return;
      if (
        !window.isMaximized() &&
        !window.isMinimized() &&
        !window.isFullScreen()
      ) {
        meta.normalBounds = window.getBounds();
      }
      schedulePersistMultiWindowSession();
    };

    window.on("move", updateNormalBounds);
    window.on("resize", updateNormalBounds);
    window.on("maximize", schedulePersistMultiWindowSession);
    window.on("unmaximize", schedulePersistMultiWindowSession);
    window.on("always-on-top-changed", schedulePersistMultiWindowSession);
    window.on("show", () => {
      setHiddenToTrayFlag(window, meta, false);
    });

    window.on("close", (event) => {
      if (!ctx.applicationQuitting) {
        if (meta.hasUnsavedDrafts && !meta.closeConfirmed) {
          event.preventDefault();
          activateWorkspaceWindow(window.id);
          sendToLiveWebContents(
            window.webContents,
            MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL,
            { summary: meta.unsavedSummary },
          );
          return;
        }

        // Only the primary renderer hosts companions, music, the browser and launcher.
        // Keep those sessions alive when the user closes it with floating tabs open.
        if (meta.isPrimary && (ctx.windowRouter.windows().length > 1 ||
            shouldHideWindowOnClose(process.platform, getVisibleWorkspaceWindows(ctx).length))) {
          event.preventDefault();
          meta.closeConfirmed = false;
          meta.explicitlyClosedByUser = false;
          setHiddenToTrayFlag(window, meta, true);
          window.hide();
          return;
        }
        const otherOpenCount = ctx.windowRouter
          .windows()
          .filter((candidate) => candidate.id !== window.id).length;
        meta.explicitlyClosedByUser = true;
        if (otherOpenCount >= 1) {
          persistMultiWindowSessionNow();
        } else {
          persistMultiWindowSessionNow({ preserveClosingLastWindow: meta });
        }
      }
    });

    window.on("closed", () => {
      const closedId = meta.windowId;

      fullscreenOnlyByContentsId.delete(contentsId);
      windowMetaById.delete(closedId);
      browseShortcutsEnabledByContentsId.delete(contentsId);
      appShortcutsEnabledByContentsId.delete(contentsId);
      ctx.windowRouter.unregister(closedId);
      deps.onWindowClosed(closedId);
      deps.desktopUserStateStore.removeWindow(closedId);

      const remaining = ctx.windowRouter.windows();
      broadcastWindowCount();
      const nextActive =
        ctx.windowRouter.lastFocusedWindow() ?? remaining[0] ?? undefined;
      if (nextActive && !nextActive.isDestroyed()) {
        deps.desktopUserStateStore.markFocusedWindow(nextActive.id);
        // Without the Windows tray there must still be a way back to the main shell.
        if (!ctx.applicationQuitting && process.platform !== "win32" && remaining.length === 1
            && windowMetaById.get(nextActive.id)?.hiddenToTray) {
          activateWorkspaceWindow(nextActive.id);
        }
      }

      for (const listener of windowClosedListeners) {
        try {
          listener(closedId);
        } catch {
          // Listener cleanup should never disrupt window teardown.
        }
      }
    });

    try {
      await deps.loadWindow(window, meta, shouldFocus, options.maximized === true);
    } catch (error) {
      if (!window.isDestroyed()) window.destroy();
      throw error;
    }
    schedulePersistMultiWindowSession();
    return window;
  }

  async function createMainWindow(): Promise<void> {
    const { defaultWidth, defaultHeight } = deps.bounds;
    const isolatedPlacement = resolveE2eIsolatedPlacement({
      width: defaultWidth,
      height: defaultHeight,
    });
    const { displays, primaryWorkArea } = getDisplayWorkAreas();
    const minSize = getMinSize();

    const persisted = readPersistedMultiWindowSession(sessionStorePath(), {
      onError: (error) => {
        ctx.logger?.error("multi-window.session-read", error);
      },
    });

    const fallbackWidth = Math.min(defaultWidth, primaryWorkArea.width);
    const fallbackHeight = Math.min(defaultHeight, primaryWorkArea.height);
    const defaultBounds: WindowBounds = isolatedPlacement ?? {
      x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - fallbackWidth) / 2),
      y: Math.round(
        primaryWorkArea.y + (primaryWorkArea.height - fallbackHeight) / 2,
      ),
      width: fallbackWidth,
      height: fallbackHeight,
    };

    const specs = resolveStartupWindowSpecs({
      persisted: persisted?.windows ?? null,
      displays,
      primaryWorkArea,
      defaultBounds,
      defaultHasExplicitPosition: Boolean(isolatedPlacement),
      minSize,
    });

    const createdWindows: BrowserWindow[] = [];
    for (const [index, spec] of specs.entries()) {
      const win = await createWorkspaceWindow({
        windowSessionId: spec.windowSessionId,
        isPrimary: spec.isPrimary,
        bounds: spec.bounds,
        hasExplicitPosition: spec.hasExplicitPosition,
        maximized: spec.maximized,
        alwaysOnTop: spec.alwaysOnTop,
        initialLayout: spec.layout ?? null,
        focus: index === 0,
      });
      createdWindows.push(win);
    }

    const primaryWindow = createdWindows[0];
    if (primaryWindow && !primaryWindow.isDestroyed()) {
      markLogicalWindowFocus(primaryWindow);
    }
  }

  function getWindowMeta(
    windowId: number,
  ): WorkspaceWindowRuntimeMeta | undefined {
    return windowMetaById.get(windowId);
  }

  function getWindowNormalBounds(windowId: number): WindowBounds {
    const meta = windowMetaById.get(windowId);
    if (meta) return meta.normalBounds;
    const win = ctx.windowRouter.window(windowId);
    if (win && !win.isDestroyed()) return win.getBounds();
    const { primaryWorkArea } = getDisplayWorkAreas();
    const width = Math.min(deps.bounds.defaultWidth, primaryWorkArea.width);
    const height = Math.min(deps.bounds.defaultHeight, primaryWorkArea.height);
    return {
      x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - width) / 2),
      y: Math.round(primaryWorkArea.y + (primaryWorkArea.height - height) / 2),
      width,
      height,
    };
  }

  function computeNewWindowCascadedBounds(sourceWindowId?: number): WindowBounds {
    const { displays, primaryWorkArea } = getDisplayWorkAreas();
    const minSize = getMinSize();
    const sourceWindow =
      (sourceWindowId !== undefined
        ? ctx.windowRouter.window(sourceWindowId)
        : undefined) ??
      ctx.windowRouter.lastFocusedWindow() ??
      ctx.windowRouter.windows()[0] ??
      ctx.mainWindow;
    if (!sourceWindow || sourceWindow.isDestroyed()) {
      const width = Math.min(deps.bounds.defaultWidth, primaryWorkArea.width);
      const height = Math.min(deps.bounds.defaultHeight, primaryWorkArea.height);
      return {
        x: Math.round(primaryWorkArea.x + (primaryWorkArea.width - width) / 2),
        y: Math.round(primaryWorkArea.y + (primaryWorkArea.height - height) / 2),
        width,
        height,
      };
    }
    const sourceNormalBounds = getWindowNormalBounds(sourceWindow.id);
    return computeCascadedNewWindowBounds(
      sourceNormalBounds,
      displays,
      primaryWorkArea,
      NEW_WINDOW_CASCADE_OFFSET_PX,
      minSize,
    );
  }

  async function openCascadedWorkspaceWindow(options?: {
    sourceWindowId?: number;
    initialLocation?: WindowBootstrapState["initialLocation"];
    initialLayout?: WindowLayoutSnapshot | null;
  }): Promise<BrowserWindow> {
    if (
      process.platform === "win32" &&
      !options?.initialLocation &&
      getVisibleWorkspaceWindows(ctx).length === 0
    ) {
      const hiddenTrayWindow = ctx.windowRouter
        .windows()
        .find((candidate) => !candidate.isDestroyed() && windowMetaById.get(candidate.id)?.hiddenToTray);
      if (hiddenTrayWindow) {
        activateWorkspaceWindow(hiddenTrayWindow.id);
        return hiddenTrayWindow;
      }
    }
    const sourceWindow =
      (options?.sourceWindowId !== undefined
        ? ctx.windowRouter.window(options.sourceWindowId)
        : undefined) ??
      ctx.windowRouter.lastFocusedWindow() ??
      ctx.windowRouter.windows()[0] ??
      ctx.mainWindow;
    const sourceMeta = sourceWindow
      ? windowMetaById.get(sourceWindow.id)
      : undefined;
    const hasOpenWindows = ctx.windowRouter.windows().length > 0;
    const bounds = computeNewWindowCascadedBounds(sourceWindow?.id);
    return createWorkspaceWindow({
      bounds,
      hasExplicitPosition: hasOpenWindows,
      initialLocation: options?.initialLocation ?? null,
      initialLayout: options?.initialLayout ?? sourceMeta?.layout ?? null,
      focus: true,
    });
  }

  function consumeWindowBootstrapState(
    windowId: number,
  ): WindowBootstrapState | null {
    const win = ctx.windowRouter.window(windowId);
    const meta = windowMetaById.get(windowId);
    if (!win || win.isDestroyed() || !meta) return null;
    const snapshot: WindowBootstrapState = {
      windowId: win.id,
      windowSessionId: meta.windowSessionId,
      isPrimary: meta.isPrimary,
      windowCount: ctx.windowRouter.windows().length,
      alwaysOnTop: win.isAlwaysOnTop(),
      initialLayout: meta.layout,
      initialTransferredTab: meta.initialTransferredTab,
      initialLocation: meta.initialLocation,
    };
    return snapshot;
  }

  function broadcastWindowCount(): void {
    const windows = ctx.windowRouter.windows();
    const payload = { windowCount: windows.length };
    for (const win of windows) {
      if (!win.isDestroyed()) {
        sendToLiveWebContents(
          win.webContents,
          MULTI_WINDOW_COUNT_CHANGED_CHANNEL,
          payload,
        );
      }
    }
  }

  function ackWindowBootstrapState(windowId: number): void {
    const meta = windowMetaById.get(windowId);
    if (!meta) return;
    meta.initialTransferredTab = null;
    meta.initialLocation = null;
  }

  function promptUnsavedWindowClose(windowId: number): void {
    const win = ctx.windowRouter.window(windowId);
    const meta = windowMetaById.get(windowId);
    if (!win || win.isDestroyed() || !meta) return;
    activateWorkspaceWindow(win.id);
    sendToLiveWebContents(
      win.webContents,
      MULTI_WINDOW_CLOSE_REQUESTED_CHANNEL,
      { summary: meta.unsavedSummary },
    );
  }

  function updateWindowLayout(
    windowId: number,
    layout: WindowLayoutSnapshot,
  ): void {
    const meta = windowMetaById.get(windowId);
    if (!meta) return;
    meta.layout = layout;
    schedulePersistMultiWindowSession();
  }

  function setWindowCloseGuardState(
    windowId: number,
    dirty: boolean,
    summary: string | null,
  ): void {
    const meta = windowMetaById.get(windowId);
    if (!meta) return;
    meta.hasUnsavedDrafts = dirty;
    meta.unsavedSummary = dirty ? summary : null;
    if (!dirty) {
      meta.closeConfirmed = false;
    }
  }

  function confirmWindowClose(windowId: number): void {
    const win = ctx.windowRouter.window(windowId);
    const meta = windowMetaById.get(windowId);
    if (!win || win.isDestroyed()) return;
    if (meta) {
      meta.closeConfirmed = true;
      meta.hasUnsavedDrafts = false;
      meta.unsavedSummary = null;
    }
    win.close();
  }

  function destroyEmptiedSourceWindow(windowId: number): void {
    const win =
      ctx.windowRouter.window(windowId) ??
      BrowserWindow.fromId(windowId) ??
      undefined;
    const meta = windowMetaById.get(windowId);
    if (meta) {
      meta.closeConfirmed = true;
      meta.hasUnsavedDrafts = false;
      meta.explicitlyClosedByUser = true;
    }
    persistMultiWindowSessionNow();
    if (win && !win.isDestroyed()) {
      setTimeout(() => {
        if (!win.isDestroyed()) {
          win.close();
        }
      }, 20);
    }
  }

  function setWindowBrowseShortcutsEnabled(
    contentsId: number,
    enabled: boolean,
  ): void {
    browseShortcutsEnabledByContentsId.set(contentsId, enabled);
    const activeWindow =
      ctx.windowRouter.lastFocusedWindow() ?? ctx.mainWindow;
    if (!activeWindow || activeWindow.isDestroyed()) {
      setWindowsBrowseShortcutAcceleratorsEnabled(enabled);
      return;
    }
    if (activeWindow.webContents.id === contentsId) {
      setWindowsBrowseShortcutAcceleratorsEnabled(enabled);
    }
  }

  function setWindowApplicationShortcutsEnabled(
    contentsId: number,
    enabled: boolean,
    fullscreenOnly = false,
  ): void {
    fullscreenOnlyByContentsId.set(contentsId, fullscreenOnly);
    appShortcutsEnabledByContentsId.set(contentsId, enabled);
    const activeWindow =
      ctx.windowRouter.lastFocusedWindow() ?? ctx.mainWindow;
    if (!activeWindow || activeWindow.isDestroyed()) {
      setWindowsApplicationShortcutAcceleratorsEnabled(enabled, fullscreenOnly);
      return;
    }
    if (activeWindow.webContents.id === contentsId) {
      setWindowsApplicationShortcutAcceleratorsEnabled(enabled, fullscreenOnly);
    }
  }

  function onWorkspaceWindowClosed(
    listener: (windowId: number) => void,
  ): () => void {
    windowClosedListeners.add(listener);
    return () => {
      windowClosedListeners.delete(listener);
    };
  }

  return {
    createMainWindow,
    createWorkspaceWindow,
    openCascadedWorkspaceWindow,
    computeNewWindowCascadedBounds,
    consumeWindowBootstrapState,
    ackWindowBootstrapState,
    promptUnsavedWindowClose,
    getWindowMeta,
    getWindowNormalBounds,
    getDisplayWorkAreas,
    getMinSize,
    updateWindowLayout,
    setWindowCloseGuardState,
    confirmWindowClose,
    destroyEmptiedSourceWindow,
    activateWorkspaceWindow,
    isWorkspaceWindowTargetable,
    setWindowBrowseShortcutsEnabled,
    setWindowApplicationShortcutsEnabled,
    schedulePersistMultiWindowSession,
    flushMultiWindowSessionForQuit,
    onWorkspaceWindowClosed,

    installOsShellJumpEntries,
  };
}

export type MainWindowCoordinator = ReturnType<typeof createMainWindowCoordinator>;
