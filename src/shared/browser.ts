import { z } from 'zod';
import { browserPageContextSchema, type BrowserPageContext } from './browser-page-context';
import { browserPageImageSchema } from './browser-page-image';
import { browserCompanionActivitySchema, browserCompanionFocusSchema } from './companion-browser';
import { browserCaptureStateSchema, type BrowserCaptureRequest, type BrowserCaptureResponse } from './browser-capture';
import { browserAiConfigSchema, browserAiRequests, browserAiTaskSchema, browserAiSourceSchema } from './browser-ai';
export const BROWSER_REQUEST = 'worldlinebox:browser:request';
export const BROWSER_PLATFORM_CHANGED = 'worldlinebox:browser:platform-changed';
export const browserPlatformSchema = z.enum(['music', 'video']);
export type BrowserPlatform = z.infer<typeof browserPlatformSchema>;
export const BROWSER_CHANGED = 'worldlinebox:browser:changed';
export const BROWSER_FOCUS = 'worldlinebox:browser:focus';
export const BROWSER_HOME = 'about:blank';
export const BROWSER_DEFAULT_BOOKMARKS = [
  { title: '哔哩哔哩', url: 'https://www.bilibili.com/' },
  { title: 'Pixiv', url: 'https://www.pixiv.net/' },
  { title: 'GitHub', url: 'https://github.com/' },
  { title: 'Bing 搜索', url: 'https://www.bing.com/' },
] as const;
const id = z.string().min(1).max(100);
export const browserTabSchema = z.object({ id, url: z.string().max(8192), title: z.string().max(500), pinned: z.boolean(), muted: z.boolean(), zoom: z.number().min(.25).max(5),
  loading: z.boolean(), canGoBack: z.boolean(), canGoForward: z.boolean(), audible: z.boolean().optional(), discarded: z.boolean().optional(), nativeBlank: z.boolean().optional(), error: z.string().max(1000).optional() });
export const browserBookmarkSchema = z.object({ id, url: z.string().max(8192), title: z.string().max(500), folder: z.string().max(100), createdAt: z.string() });
export const browserHistorySchema = z.object({ id, url: z.string().max(8192), title: z.string().max(500), visitedAt: z.string() });
export const browserDownloadSchema = z.object({ id, url: z.string().max(8192), filename: z.string().max(500), path: z.string().max(8192),
  received: z.number().min(0), total: z.number().min(0), status: z.enum(['progressing', 'paused', 'completed', 'cancelled', 'interrupted']), startedAt: z.string(), error: z.string().optional() });
export const browserPreferencesSchema = z.object({ homepage: z.string().max(8192).default(BROWSER_HOME), restoreSession: z.boolean().default(true), showCompanionAvatars: z.boolean().optional(),
  searchEngine: z.enum(['bing', 'baidu', 'duckduckgo']).default('bing'), askDownloadLocation: z.boolean().default(false) });
export const browserPermissionSchema = z.object({ id, origin: z.string().max(8192), permission: z.string().max(100) });
export const browserStateSchema = z.object({ tabs: z.array(browserTabSchema).max(50), activeTabId: id.optional(), bookmarks: z.array(browserBookmarkSchema).max(1000),
  companions: z.object({ activities: z.array(browserCompanionActivitySchema), focuses: z.array(browserCompanionFocusSchema).optional(), paused: z.boolean(), pausedTabIds: z.array(id) }).optional(),
  downloads: z.array(browserDownloadSchema).max(200), historyCount: z.number().int().min(0), preferences: browserPreferencesSchema,
  permissions: z.array(browserPermissionSchema).max(10), fullscreen: z.boolean(), revision: z.number().int().min(0), pageImage: browserPageImageSchema.optional(),
  find: z.object({ matches: z.number(), activeMatchOrdinal: z.number() }).optional(), cacheBytes: z.number().min(0).optional(), error: z.string().optional(),
  capture: browserCaptureStateSchema.optional(), signIn: z.object({ provider: z.literal('google'), siteUrl: z.string().max(8192).optional() }).optional(),
  ai: z.object({ config: browserAiConfigSchema, task: browserAiTaskSchema.optional(), page: z.object({ query: z.string().max(8000), sources: z.array(browserAiSourceSchema).max(20) }).optional() }).optional() });
export type BrowserState = z.infer<typeof browserStateSchema>;
export type BrowserTab = z.infer<typeof browserTabSchema>;
export type BrowserDownload = z.infer<typeof browserDownloadSchema>;
export type BrowserBookmark = z.infer<typeof browserBookmarkSchema>;
export type BrowserHistory = z.infer<typeof browserHistorySchema>;
export const browserRequestSchema = z.discriminatedUnion('type', [
  ...browserAiRequests,
  z.strictObject({ type: z.literal('platform.status'), platform: browserPlatformSchema }),
  z.strictObject({ type: z.literal('platform.open'), platform: browserPlatformSchema, manage: z.boolean() }),
  z.object({ type: z.literal('activate') }), z.object({ type: z.literal('state') }),
  z.strictObject({ type: z.literal('companion.pause'), paused: z.boolean(), tabId: id.optional() }),
  z.object({ type: z.literal('layout'), visible: z.boolean(), computer:z.boolean().optional(), bounds: z.object({ x: z.number().int().min(0), y: z.number().int().min(0), width: z.number().int().min(0).max(20000), height: z.number().int().min(0).max(20000) }) }),
  z.object({ type: z.literal('tab.new'), url: z.string().max(8192).optional(), background: z.boolean().optional() }),
  z.object({ type: z.literal('tab.select'), id }), z.object({ type: z.literal('tab.close'), id }), z.object({ type: z.literal('tab.restore') }),
  z.object({ type: z.literal('tab.mute'), id, muted: z.boolean() }).strict(),
  z.object({ type: z.literal('tab.command'), id, command: z.enum(['reload', 'duplicate', 'pin', 'closeOthers', 'closeRight']) }).strict(),
  z.object({ type: z.literal('tab.contextMenu'), id, locale: z.enum(['zh-CN', 'en']) }).strict(),
  z.object({ type: z.literal('page.save') }).strict(), z.object({ type: z.literal('page.print') }).strict(),
  z.object({ type: z.literal('page.image'), id: id.optional() }).strict(),
  z.object({ type: z.literal('page.image.save'), jobId: z.string().uuid() }).strict(),
  z.object({ type: z.literal('page.image.cancel'), jobId: z.string().uuid() }).strict(),
  z.object({ type: z.literal('page.image.close'), jobId: z.string().uuid() }).strict(),
  z.object({ type: z.literal('page.image.tile'), jobId: z.string().uuid(), index: z.number().int().nonnegative() }).strict(),
  z.object({ type: z.literal('page.context'), id: id.optional() }).strict(),
  z.object({ type: z.literal('page.results.reset'), id }).strict(),
  z.object({ type: z.literal('tab.navigate'), text: z.string().min(1).max(8192) }),
  z.object({ type: z.literal('tab.action'), action: z.enum(['back', 'forward', 'reload', 'stop', 'home', 'pin', 'mute', 'fullscreen', 'devtools']) }),
  z.object({ type: z.literal('tab.openExternal'), source: z.enum(['page', 'signInSite']).default('page') }).strict(),
  z.object({ type: z.literal('tab.zoom'), factor: z.number().min(.25).max(5) }),
  z.object({ type: z.literal('find'), text: z.string().max(500), forward: z.boolean().optional(), next: z.boolean().optional() }),
  z.object({ type: z.literal('bookmark.save'), id: id.optional(), title: z.string().min(1).max(500), folder: z.string().max(100).default('') }), z.object({ type: z.literal('bookmark.remove'), id }),
  z.object({ type: z.literal('history'), query: z.string().max(200).default(''), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(100).default(50) }),
  z.object({ type: z.literal('preferences.save'), preferences: browserPreferencesSchema }),
  z.object({ type: z.literal('download.action'), id, action: z.enum(['pause', 'resume', 'cancel', 'reveal', 'open', 'retry']) }),
  z.object({ type: z.literal('download.records.remove'), ids: z.array(id).min(1).max(200) }).strict(),
  z.object({ type: z.literal('download.records.clear') }).strict(),
  z.object({ type: z.literal('data.info') }),
  z.object({ type: z.literal('data.clear'), cache: z.boolean(), siteData: z.boolean(), history: z.boolean(), downloads: z.boolean(), origin: z.string().max(8192).optional() }),
  z.object({ type: z.literal('permission'), id, allow: z.boolean(), remember: z.boolean().default(false) }),
]);
export type BrowserRequest = z.infer<typeof browserRequestSchema>;
export const browserResponseSchema = z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), state: browserStateSchema.optional(),
  account: z.enum(['signed-in', 'session', 'guest', 'unknown']).optional(), accountTabId: id.optional(),
  accountName: z.string().max(80).optional(), accountAvatar: z.string().max(2048).optional(),
  pageContext: browserPageContextSchema.optional(),
  pageImageTile: z.string().optional(),
  history: z.array(browserHistorySchema).max(100).optional(), total: z.number().int().optional(), found: z.object({ matches: z.number(), activeMatchOrdinal: z.number() }).optional() }), z.object({ ok: z.literal(false), error: z.string() })]);
export type BrowserResponse = z.infer<typeof browserResponseSchema>;
export type PlatformLogin = NonNullable<Extract<BrowserResponse, { ok: true }>['account']>;
export interface PlatformAccount { account: PlatformLogin; accountName?: string; accountAvatar?: string }
export interface WorldlineBoxBrowserApi { request(request: BrowserRequest): Promise<BrowserResponse>;
  onCompanionRequest?(listener: (context: BrowserPageContext) => void): () => void;
  capture(request: BrowserCaptureRequest): Promise<BrowserCaptureResponse>;
  onCaptureOpenAssets(listener: () => void): () => void;
  onPlatformChanged?(listener: (platform: BrowserPlatform) => void): () => void;
  onChanged(listener: (state: BrowserState) => void): () => void;
  onFocus(listener: (target: 'address' | 'find') => void): () => void; }
