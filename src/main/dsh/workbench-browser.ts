import { type BrowserWindow, shell } from 'electron';
import { setTimeout as delay } from 'node:timers/promises';

export function isWorkbenchOrigin(value: string, origin: string): boolean {
  try { const url = new URL(value); return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.origin === origin && !url.username && !url.password; }
  catch { return false; }
}

/** The bridge listens for hash changes and also reads the hash once it is ready.
 * Reopening the token URL would reload the app, losing drafts and interrupting
 * Cordis initialization. Keep the token out of the renderer navigation command. */
export async function revealWorkbenchSession(
  contents: Pick<Electron.WebContents, 'getURL' | 'executeJavaScriptInIsolatedWorld'>, origin: string, sessionId: string,
): Promise<void> {
  if (!/^wlb-bot-[a-f0-9]{64}$/.test(sessionId) || !isWorkbenchOrigin(contents.getURL(), origin)) {
    throw Error('无法确认原会话所属的 DSH 工作台。');
  }
  const hash = JSON.stringify('wlb-session=' + sessionId);
  const changed = await contents.executeJavaScriptInIsolatedWorld(1001, [{
    code: `location.origin === ${JSON.stringify(origin)} && Boolean(location.hash = ${hash})`,
  }]);
  if (changed !== true) throw Error('DSH 工作台已变更，请重新打开该会话。');
}

/** A just-loaded client may still be waiting for its account service. Acknowledge
 * only a synchronously accepted request, and never navigate an unrelated window. */
export async function revealWorkbenchLogin(
  contents: Pick<Electron.WebContents, 'getURL' | 'executeJavaScriptInIsolatedWorld'>, origin: string, signal: AbortSignal,
): Promise<boolean> {
  const code = `location.origin === ${JSON.stringify(origin)} && !window.dispatchEvent(new Event('worldlinebox:account-sign-in',{cancelable:true}))`;
  for (let i = 0; i < 40; ++i) {
    signal.throwIfAborted();
    if (!isWorkbenchOrigin(contents.getURL(), origin)) throw Error('DSH 工作台地址已变更，请重新打开目标实例。');
    if (await contents.executeJavaScriptInIsolatedWorld(1001, [{ code }], true) === true) return true;
    await delay(250, undefined, { signal });
  }
  return false;
}

export function isExternalWorkbenchUrl(value: string): boolean {
  try { const url = new URL(value); return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password; }
  catch { return false; }
}

// DSH 0.3 opens an MCP OAuth issuer in a new tab. Local development issuers
// may be HTTP. Match the PKCE flow and this Web Host's own callback, never a
// generic loopback link, the workbench token URL or a navigation redirect.
function localConnectorAuthorization(value: string, origin: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.origin === origin || url.username || url.password || url.hash) return false;
    const field = (name: string) => {
      const values = url.searchParams.getAll(name);
      return values.length === 1 ? values[0]! : '';
    };
    const callback = field('redirect_uri');
    return callback.startsWith(origin + '/') && /^\/mcp\/oauth\/callback\/[a-f0-9]{64}$/.test(callback.slice(origin.length))
      && field('response_type') === 'code' && !!field('client_id') && field('code_challenge_method') === 'S256'
      && /^[a-zA-Z0-9_-]{43}$/.test(field('state')) && /^[a-zA-Z0-9_-]{43}$/.test(field('code_challenge'));
  } catch { return false; }
}

export function mayWriteWorkbenchClipboard(permission: string, currentUrl: string, requestingUrl: string, origin: string, isMainFrame: boolean): boolean {
  return permission === 'clipboard-sanitized-write' && isMainFrame && isWorkbenchOrigin(currentUrl, origin) && isWorkbenchOrigin(requestingUrl, origin);
}

/** The native UI preopens about:blank during a click, then navigates it after PKCE initialization. */
export function configureWorkbenchBrowser(window: BrowserWindow, readyUrl: string, options: {
  icon?: Electron.NativeImage; onIssue(message: string): void; openExternal?: (url: string) => Promise<void>;
}): void {
  const origin = new URL(readyUrl).origin; const contents = window.webContents;
  const open = (value: string, newTab = false) => {
    if (!isExternalWorkbenchUrl(value)
      && !(newTab && isWorkbenchOrigin(contents.getURL(), origin) && localConnectorAuthorization(value, origin))) return;
    void (options.openExternal ?? shell.openExternal)(value).catch(() => options.onIssue('无法打开系统浏览器。可在 DSH 登录弹窗复制链接后手动打开。'));
  };
  contents.session.setPermissionCheckHandler((requester, permission, requestingOrigin, details) => requester === contents
    && mayWriteWorkbenchClipboard(permission, requester.getURL(), details.requestingUrl ?? requestingOrigin, origin, details.isMainFrame));
  contents.session.setPermissionRequestHandler((requester, permission, callback, details) => callback(requester === contents
    && mayWriteWorkbenchClipboard(permission, requester.getURL(), details.requestingUrl, origin, details.isMainFrame)));
  let popup: BrowserWindow | undefined; let opening = false;
  contents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' && !opening && (!popup || popup.isDestroyed()) && isWorkbenchOrigin(contents.getURL(), origin)) {
      opening = true;
      return { action: 'allow', overrideBrowserWindowOptions: { parent: window, show: false, icon: options.icon, title: 'DSH 登录', autoHideMenuBar: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true } } };
    }
    open(url, true); return { action: 'deny' };
  });
  contents.on('did-create-window', child => {
    opening = false; popup = child; child.setMenu(null);
    const timer = setTimeout(() => { if (!child.isDestroyed()) child.destroy(); }, 120_000); timer.unref();
    child.once('closed', () => { clearTimeout(timer); if (popup === child) popup = undefined; });
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const navigate = (event: Electron.Event, value: string) => {
      if (value === 'about:blank') return;
      event.preventDefault(); open(value);
      if (!child.isDestroyed()) child.destroy();
    };
    child.webContents.on('will-navigate', navigate); child.webContents.on('will-redirect', navigate);
  });
  const navigate = (event: Electron.Event, value: string) => {
    if (isWorkbenchOrigin(value, origin)) return;
    event.preventDefault(); open(value);
  };
  contents.on('will-navigate', navigate); contents.on('will-redirect', navigate);
  window.once('closed', () => { if (popup && !popup.isDestroyed()) popup.destroy(); });
}
