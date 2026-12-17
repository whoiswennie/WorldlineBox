import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { browserTabSchema, browserBookmarkSchema, browserDownloadSchema, browserHistorySchema, browserPreferencesSchema, BROWSER_HOME, BROWSER_DEFAULT_BOOKMARKS, type BrowserTab } from '../../shared/browser';
import { atomicJson, readJson } from '../dsh/files';

export function browserAddress(text: string, engine = 'bing'): string {
  const address = normalizeAddress(text.trim(), engine);
  // Percent encoding can expand a valid IPC input beyond the session schema.
  if (address.length > 8192) throw Error('网页地址编码后超过 8192 个字符，请缩短地址或搜索内容。');
  return address;
}
function normalizeAddress(value: string, engine: string): string {
  if (value === 'about:blank') return value;
  const bareHost = !/\s/.test(value) && /^(localhost|\[[\da-f:]+\]|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#]|$)/i.test(value);
  if (bareHost || /^[a-z][a-z0-9+.-]*:/i.test(value)) {
    const url = new URL(bareHost ? 'https://' + value : value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw Error('浏览器仅打开 HTTP/HTTPS 网页，不接受脚本、文件或含密码的地址。');
    return url.href;
  }
  return browserSearch(value, engine);
}
export function browserSearch(value: string, engine: string): string {
  const base = engine === 'baidu' ? 'https://www.baidu.com/s?wd=' : engine === 'duckduckgo' ? 'https://duckduckgo.com/?q=' : 'https://www.bing.com/search?q=';
  return base + encodeURIComponent(value);
}
export function isBrowserUrl(value: string): boolean {
  if (value === BROWSER_HOME) return true;
  if (value.length > 8192) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.href.length <= 8192;
  } catch { return false; }
}
const persistedSchema = z.object({ version: z.literal(1), defaultsVersion: z.number().int().min(0).default(0), tabs: z.array(browserTabSchema).max(50), activeTabId: z.string().optional(), closedTabs: z.array(browserTabSchema).max(20).default([]),
  bookmarks: z.array(browserBookmarkSchema).max(1000), downloads: z.array(browserDownloadSchema).max(200), history: z.array(browserHistorySchema).max(2000),
  preferences: browserPreferencesSchema, sitePermissions: z.record(z.string(), z.record(z.string(), z.boolean())).default({}),
  navigation: z.record(z.string(), z.object({ entries: z.array(z.object({ url: z.string().max(8192), title: z.string().max(500) })).max(30), index: z.number().int().min(0).max(29) })).default({}) });
export type BrowserData = z.infer<typeof persistedSchema>;
export function newBrowserTab(url = BROWSER_HOME): BrowserTab { return { id: randomUUID(), url, title: '新标签页', pinned: false, muted: false, zoom: 1, loading: false, canGoBack: false, canGoForward: false, discarded: true }; }
export class BrowserStore {
  data: BrowserData = { version: 1, defaultsVersion: 0, tabs: [], closedTabs: [], bookmarks: [], downloads: [], history: [], preferences: browserPreferencesSchema.parse({}), sitePermissions: {}, navigation: {} };
  private timer?: ReturnType<typeof setTimeout>;
  private writes = Promise.resolve();
  constructor(private readonly root: string, private readonly report: (error: unknown) => void = () => undefined) {}
  async init(): Promise<void> {
    const saved = await readJson<unknown>(path.join(this.root, 'browser.json'));
    if (saved !== undefined) this.data = persistedSchema.parse(saved);
    if (!this.data.defaultsVersion && this.data.preferences.homepage === 'https://www.bilibili.com/') this.data.preferences.homepage = BROWSER_HOME;
    if (this.data.defaultsVersion < 2) {
      const presets = this.data.defaultsVersion ? BROWSER_DEFAULT_BOOKMARKS.filter(item => item.url === 'https://www.bing.com/') : BROWSER_DEFAULT_BOOKMARKS;
      for (const preset of presets) if (this.data.bookmarks.length < 1000 && !this.data.bookmarks.some(item => item.url === preset.url))
        this.data.bookmarks.push({ id: randomUUID(), ...preset, folder: '', createdAt: new Date().toISOString() });
      this.data.defaultsVersion = 2;
    }
    if (!isBrowserUrl(this.data.preferences.homepage)) throw Error('已保存的浏览器主页无效；原配置保留。');
    if (new Set(this.data.tabs.map(tab => tab.id)).size !== this.data.tabs.length) throw Error('标签页配置包含重复 ID；原配置保留。');
    this.data.tabs = this.data.preferences.restoreSession ? this.data.tabs.filter(tab => isBrowserUrl(tab.url)).map(tab => ({ ...tab, title: tab.url === BROWSER_HOME ? '新标签页' : tab.title || tab.url.slice(0, 500), nativeBlank: false, loading: false, discarded: true, audible: false })) : [];
    if (!this.data.tabs.length) this.data.tabs = [newBrowserTab(this.data.preferences.homepage)];
    if (!this.data.tabs.some(tab => tab.id === this.data.activeTabId)) this.data.activeTabId = this.data.tabs[0]!.id;
    this.data.downloads = this.data.downloads.map(item => ['progressing', 'paused'].includes(item.status) ? { ...item, status: 'interrupted' } : item);
    this.pruneNavigation();
  }
  pruneNavigation(): void {
    const retained = new Set([...this.data.tabs, ...this.data.closedTabs].map(tab => tab.id));
    for (const id of Object.keys(this.data.navigation)) if (!retained.has(id)) delete this.data.navigation[id];
  }
  changed(): void { if (this.timer) return; this.timer = setTimeout(() => { this.timer = undefined; void this.flush().catch(this.report); }, 350); this.timer.unref(); }
  async flush(): Promise<void> {
    clearTimeout(this.timer); this.timer = undefined;
    // Parsing also clones the snapshot. Never overwrite a readable session
    // with data the next startup would reject.
    const snapshot = persistedSchema.parse(this.data);
    // Native search pages are ephemeral. Their queries must not leak into the
    // ordinary tab/session file via a generated page title.
    for (const tab of [...snapshot.tabs, ...snapshot.closedTabs]) if (tab.url === BROWSER_HOME && !tab.nativeBlank) tab.title = '新标签页';
    const write = this.writes.catch(() => undefined).then(() => atomicJson(path.join(this.root, 'browser.json'), snapshot));
    this.writes = write; return write;
  }
  visit(url: string, title: string): void {
    if (!isBrowserUrl(url) || url === 'about:blank') return;
    const last = this.data.history[0];
    if (last?.url === url && Date.now() - Date.parse(last.visitedAt) < 5_000) { last.title = title.slice(0, 500); return; }
    this.data.history.unshift({ id: randomUUID(), url: url.slice(0, 8192), title: title.slice(0, 500), visitedAt: new Date().toISOString() });
    this.data.history.length = Math.min(2000, this.data.history.length); this.changed();
  }
  history(query: string, offset: number, limit: number) { const needle = query.toLocaleLowerCase(); const rows = this.data.history.filter(item => (item.title + ' ' + item.url).toLocaleLowerCase().includes(needle)); return { history: rows.slice(offset, offset + Math.min(100, limit)), total: rows.length }; }
  removeDownloadRecords(ids: readonly string[] | undefined, activeIds: ReadonlySet<string>): number {
    const selected = ids ? new Set(ids) : undefined;
    const before = this.data.downloads.length;
    // History removal never touches files or live DownloadItem instances. Keep
    // both status and live-item guards because interrupted downloads can resume.
    this.data.downloads = this.data.downloads.filter(item => activeIds.has(item.id)
      || item.status === 'progressing' || item.status === 'paused' || (selected && !selected.has(item.id)));
    return before - this.data.downloads.length;
  }
}
