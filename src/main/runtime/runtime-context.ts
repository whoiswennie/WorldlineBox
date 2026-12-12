import { BrowserWindow, type WebContents } from "electron";
import type { WindowRouter } from "../window-router";
import type { AppLogger } from "../app-logger";
import type { AppLocale } from "../../shared/native-dialog-i18n";
import { sendToLiveWebContents } from "../web-contents-send";

export interface MainRuntimeContext {
  readonly windowRouter: WindowRouter<BrowserWindow>;
  readonly mainWindow: BrowserWindow | undefined;
  readonly logger: AppLogger | undefined;
  readonly applicationQuitting: boolean;
  readonly appLocale: AppLocale;
}

function liveWindow(
  window: BrowserWindow | null | undefined,
): BrowserWindow | undefined {
  return window && !window.isDestroyed() ? window : undefined;
}

export function isAuthorizedWindowSender(
  ctx: MainRuntimeContext,
  sender: WebContents,
): boolean {
  const routed = ctx.windowRouter.windowForSender(sender);
  if (routed && !routed.isDestroyed()) return true;
  return Boolean(
    ctx.mainWindow &&
      !ctx.mainWindow.isDestroyed() &&
      sender === ctx.mainWindow.webContents,
  );
}

export function resolveWindowForSender(
  ctx: MainRuntimeContext,
  sender: WebContents,
): BrowserWindow | undefined {
  return (
    liveWindow(ctx.windowRouter.windowForSender(sender)) ??
    liveWindow(
      typeof BrowserWindow?.fromWebContents === "function"
        ? BrowserWindow.fromWebContents(sender)
        : undefined,
    ) ??
    liveWindow(ctx.windowRouter.lastFocusedWindow()) ??
    liveWindow(ctx.mainWindow)
  );
}

export function getVisibleWorkspaceWindows(
  ctx: MainRuntimeContext,
): BrowserWindow[] {
  const e2eHiddenMode =
    process.env.WORLDLINEBOX_E2E === "1" &&
    (process.env.WORLDLINEBOX_E2E_HIDE_WINDOW === "1" ||
      process.env.WORLDLINEBOX_E2E_RENDERING_MODE === "offscreen");
  const isConsideredVisible = (win: BrowserWindow): boolean => {
    if (win.isDestroyed()) return false;
    if ((win as BrowserWindow & { __worldlineboxHiddenToTray?: boolean }).__worldlineboxHiddenToTray) {
      return false;
    }
    return win.isVisible() || e2eHiddenMode;
  };
  const registered = ctx.windowRouter.windows();
  if (registered.length > 0) {
    return registered.filter(isConsideredVisible);
  }
  return ctx.mainWindow && isConsideredVisible(ctx.mainWindow)
    ? [ctx.mainWindow]
    : [];
}

export function broadcastToWorkspaceWindows(
  ctx: MainRuntimeContext,
  channel: string,
  payload: unknown,
): void {
  const registered = ctx.windowRouter.windows();
  if (registered.length > 0) {
    ctx.windowRouter.broadcast(channel, payload);
    return;
  }
  sendToLiveWebContents(ctx.mainWindow?.webContents, channel, payload);
}
