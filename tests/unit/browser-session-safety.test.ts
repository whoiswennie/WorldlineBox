import { expect, it, vi } from 'vitest';
import { BrowserService } from '../../src/main/browser/service';
import { newBrowserTab } from '../../src/main/browser/store';
import { browserRequestSchema, browserStateSchema, type BrowserDownload } from '../../src/shared/browser';

vi.mock('electron', () => ({ Notification: { isSupported: () => false } }));
vi.mock('../../src/main/application-network', () => ({ getApplicationNetwork: vi.fn() }));

function browser() {
  const service = new BrowserService(() => undefined, 'unused-browser-session-root');
  const scope = { clearData: vi.fn(), flushStorageData: vi.fn(), getCacheSize: vi.fn().mockResolvedValue(100) };
  Reflect.set(service, 'initialization', Promise.resolve());
  Reflect.set(service, 'scope', scope);
  const changed = vi.spyOn(service.store, 'changed').mockImplementation(() => undefined);
  const data = service.store.data;
  const tab = newBrowserTab();
  data.tabs.push(tab);
  data.activeTabId = tab.id;
  return { service, data, scope, changed, tab };
}

it('shares pending initialization but allows retry after a transient failure', async () => {
  const service = new BrowserService(() => undefined, 'unused-browser-session-root');
  const initialize = vi.fn().mockRejectedValueOnce(Error('temporary failure')).mockResolvedValue(undefined);
  Reflect.set(service, 'initialize', initialize);
  const attempts = await Promise.allSettled([service.handle({ type: 'state' }), service.handle({ type: 'state' })]);
  expect(attempts.map(attempt => attempt.status)).toEqual(['rejected', 'rejected']);
  expect(initialize).toHaveBeenCalledOnce();
  await expect(service.handle({ type: 'state' })).resolves.toMatchObject({ ok: true });
  expect(initialize).toHaveBeenCalledTimes(2);
});

it('returns a failed navigation to the caller if no native window is available', async () => {
  const { service, tab, changed } = browser();
  await expect(service.handle({ type: 'tab.navigate', text: 'https://example.test/' })).rejects.toThrow('主窗口尚未就绪');
  expect(tab.url).toBe('about:blank');
  expect(changed).not.toHaveBeenCalled();
});

const clear = { type: 'data.clear', cache: true, siteData: true, history: true, downloads: true } as const;
function record(id: string, url: string, status: BrowserDownload['status'] = 'completed'): BrowserDownload {
  return { id, url, filename: id, path: '', received: 0, total: 0, status, startedAt: '' };
}

it('limits current-site cleanup to the exact origin and keeps unrelated and live downloads', async () => {
  const { service, data, scope } = browser();
  const site = 'https://example.test';
  data.downloads = [
    record('done', site + ':443/file.txt'), record('other', 'https://other.test/file.txt'),
    record('port', site + ':8080/file.txt'), record('temporary', 'data:,text'),
    record('paused', site + '/paused', 'paused'), record('live', site + '/live', 'interrupted'),
  ];
  Reflect.set(service, 'downloads', new Map([['live', {}]]));
  service.store.visit(site + '/article', 'Article');
  service.store.visit('https://other.test/', 'Other');
  await service.handle({ ...clear, origin: site + '/path' });
  expect(scope.clearData).toHaveBeenCalledWith(expect.objectContaining({ origins: [site] }));
  expect(data.history.map(row => row.title)).toEqual(['Other']);
  expect(data.downloads.map(row => row.id)).toEqual(['other', 'port', 'temporary', 'paused', 'live']);
  await service.handle({ ...clear, origin: 'https://unseen.test/' });
  expect(data.downloads).toHaveLength(5);
  await service.handle(clear);
  expect(data.downloads.map(row => row.id)).toEqual(['paused', 'live']);
});

it('never treats an explicitly empty site as permission to clear all sites', async () => {
  const { service, data, scope } = browser();
  data.downloads = [record('keep', 'https://example.test/file.txt')];
  await expect(service.handle({ ...clear, origin: '' })).rejects.toThrow('站点地址无效');
  expect(scope.clearData).not.toHaveBeenCalled();
  expect(data.downloads).toHaveLength(1);
});

it('publishes and persists cleared records even if the cache size cannot be refreshed', async () => {
  const { service, data, scope, changed } = browser();
  data.downloads = [record('done', 'https://example.test/file.txt')];
  scope.getCacheSize.mockRejectedValueOnce(Error('cache size not available'));
  const result = await service.handle(clear);
  expect(result.ok && result.state?.downloads).toEqual([]);
  expect(result.ok && result.state?.cacheBytes).toBeUndefined();
  expect(changed).toHaveBeenCalled();
});

it('rejects oversized normalized URLs before mutating a session or homepage', async () => {
  const { service, data } = browser();
  const input = '中文'.repeat(500);
  const preferences = { ...data.preferences, homepage: 'https://example.test/' + input };
  for (const request of [{ type: 'preferences.save', preferences }, { type: 'tab.new', background: true, url: input }]) {
    await expect(service.handle(browserRequestSchema.parse(request))).rejects.toThrow('8192');
  }
  expect(data.tabs).toHaveLength(1);
  expect(data.preferences.homepage).toBe('about:blank');
  expect(browserStateSchema.safeParse(service.state()).success).toBe(true);
});

it('drops temporary search titles before the destination can be saved in a tab or history', async () => {
  const { service, tab } = browser();
  tab.title = '搜索 · PRIVATE_QUERY';
  Reflect.set(service, 'searchPages', new Map([[tab.id, { query: 'PRIVATE_QUERY', sources: [] }]]));
  const webContents = { isDestroyed: () => false, loadURL: vi.fn().mockResolvedValue(undefined) };
  Reflect.set(service, 'views', new Map([[tab.id, { view: { webContents } }]]));
  await service.handle({ type: 'tab.navigate', text: 'https://example.test/article' });
  expect(webContents.loadURL).toHaveBeenCalled();
  expect(tab.title).not.toContain('PRIVATE_QUERY');
  expect(tab.url).toBe('https://example.test/article');
});

it('does not bring an expired search title back through the reopen stack', async () => {
  const { service, data } = browser();
  const search = newBrowserTab();
  search.title = '搜索 · PRIVATE_QUERY';
  data.tabs.push(search);
  Reflect.set(service, 'searchPages', new Map([[search.id, { query: 'PRIVATE_QUERY', sources: [] }]]));
  await service.handle({ type: 'tab.close', id: search.id });
  expect(data.closedTabs[0]!.title).toBe('新标签页');
});
