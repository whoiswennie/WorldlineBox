import { expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }));
import { configureWorkbenchBrowser, isExternalWorkbenchUrl, mayWriteWorkbenchClipboard, revealWorkbenchLogin, revealWorkbenchSession } from '../../src/main/dsh/workbench-browser';

it('does not signal a different instance or dispatch after cancellation', async () => {
  const controller = new AbortController();
  const contents = { getURL: () => 'http://127.0.0.1:1234/', executeJavaScriptInIsolatedWorld: vi.fn() };
  await expect(revealWorkbenchLogin(contents, 'http://127.0.0.1:1235', controller.signal)).rejects.toThrow('地址已变更');
  controller.abort();
  await expect(revealWorkbenchLogin(contents, 'http://127.0.0.1:1234', controller.signal)).rejects.toThrow();
  expect(contents.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled();
});

it('grants only clipboard writes from the owned loopback top-level document', () => {
  const origin = 'http://127.0.0.1:45678';
  expect(mayWriteWorkbenchClipboard('clipboard-sanitized-write', origin, `${origin}/settings`, origin, true)).toBe(true);
  for (const permission of ['clipboard-read', 'media', 'fileSystem']) expect(mayWriteWorkbenchClipboard(permission, origin, origin, origin, true)).toBe(false);
  expect(mayWriteWorkbenchClipboard('clipboard-sanitized-write', origin, origin, origin, false)).toBe(false);
  expect(mayWriteWorkbenchClipboard('clipboard-sanitized-write', origin, 'https://example.org', origin, true)).toBe(false);
  expect(mayWriteWorkbenchClipboard('clipboard-sanitized-write', 'http://127.0.0.1:45679', origin, origin, true)).toBe(false);
  expect(isExternalWorkbenchUrl('https://platform.deepseek.com/dsh/authorize?synthetic=1')).toBe(true);
  for (const value of ['file:///C:/secret', 'javascript:alert(1)', 'http://example.org', 'https://user:password@example.org']) expect(isExternalWorkbenchUrl(value)).toBe(false);
});

it('hands local MCP OAuth tabs to the system browser only for this Host’s PKCE callback', () => {
  const origin = 'http://127.0.0.1:45678';
  const current = vi.fn(() => origin + '/');
  const register = vi.fn(), on = vi.fn(), openExternal = vi.fn(async () => undefined);
  const window = { once: vi.fn(), webContents: {
    getURL: current, setWindowOpenHandler: register, on,
    session: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() },
  } } as unknown as Electron.BrowserWindow;
  configureWorkbenchBrowser(window, origin + '/?token=fixture', { openExternal, onIssue: vi.fn() });
  const tab = (url: string) => expect(register.mock.calls[0]![0]({ url })).toEqual({ action: 'deny' });
  const params = new URLSearchParams({
    response_type: 'code', client_id: 'mcp-test', state: 's'.repeat(43),
    code_challenge_method: 'S256', code_challenge: 'C'.repeat(43),
    redirect_uri: origin + '/mcp/oauth/callback/' + 'a'.repeat(64),
  });
  const url = 'http://localhost:39129/authorize?' + params;
  for (const invalid of [url.replace('localhost', 'example.org'), url.replace('localhost', 'user@localhost'),
    url.replace('45678', '45677'), url.replace('S256', 'plain'), url.replace('/authorize?', '/authorize?#'),
    url.replace('callback', 'other'), url + '&redirect_uri=https://example.org', origin + '/?token=fixture',
    'http://127.0.0.1:45677/', 'http://localhost:39129/authorize']) tab(invalid);
  current.mockReturnValue('https://example.org'); tab(url);
  current.mockReturnValue(origin + '/');
  for (const name of ['will-navigate', 'will-redirect']) {
    const preventDefault = vi.fn();
    on.mock.calls.find(row => row[0] === name)![1]({ preventDefault }, url);
    expect(preventDefault).toHaveBeenCalled();
  }
  expect(openExternal).not.toHaveBeenCalled();
  tab(url);
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
});

it('reveals only the verified companion session without reloading the Web document or resending credentials', async () => {
  const origin = 'http://127.0.0.1:45678', id = 'wlb-bot-' + 'a'.repeat(64);
  const getURL = vi.fn(() => origin + '/?token=fixture');
  const executeJavaScriptInIsolatedWorld = vi.fn().mockResolvedValue(true);
  const contents = { getURL, executeJavaScriptInIsolatedWorld };
  await revealWorkbenchSession(contents, origin, id);
  expect(executeJavaScriptInIsolatedWorld).toHaveBeenCalledExactlyOnceWith(1001, [{
    code: expect.stringContaining('wlb-session=' + id),
  }]);
  expect(JSON.stringify(executeJavaScriptInIsolatedWorld.mock.calls)).not.toContain('token=');
  for (const invalid of [id + '#other', 'other', id + '";alert(1)']) {
    await expect(revealWorkbenchSession(contents, origin, invalid)).rejects.toThrow();
  }
  getURL.mockReturnValue('http://127.0.0.1:45677/');
  await expect(revealWorkbenchSession(contents, origin, id)).rejects.toThrow();
  expect(executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1);
  getURL.mockReturnValue(origin + '/');
  executeJavaScriptInIsolatedWorld.mockResolvedValueOnce(false);
  await expect(revealWorkbenchSession(contents, origin, id)).rejects.toThrow('工作台已变更');
});
