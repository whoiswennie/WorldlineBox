import { z } from 'zod';

export const MUSIC_CHANNEL = 'worldlinebox:music';
export const NETEASE_HOME = 'https://music.163.com';
export const MUSIC_SAVE_CHANNEL = 'worldlinebox:music-save';
export const MUSIC_CONTROL_CHANNEL = 'worldlinebox:music-control';
export const MUSIC_CONTROL_RESULT_CHANNEL = 'worldlinebox:music-control-result';
export const MUSIC_CONTROL_CANCEL_CHANNEL = 'worldlinebox:music-control-cancel';
export const MUSIC_LYRICS_LAYOUT_CHANNEL = 'worldlinebox:music-lyrics-layout';
export const MUSIC_LYRICS_WINDOW = 'wlb-music-lyrics';
export const MUSIC_LYRICS_LOCK_INSET = 8;
export const MUSIC_LYRICS_LOCK_SIZE = 28;
export const MUSIC_LYRICS_CAPTION_METRICS = {
  toolbarSpace: MUSIC_LYRICS_LOCK_INSET + MUSIC_LYRICS_LOCK_SIZE + 8,
  edgeSpace: 12,
  lineHeight: 1.4,
} as const;
const musicLyricsPlacementSchema = z.strictObject({
  locked: z.boolean(), orientation: z.enum(['horizontal', 'vertical']), fontSize: z.number().int().min(16).max(40),
});
const defaultLyricColors = { fillColor: '#ffffff', strokeColor: '#151920' };
const lyricColorSchema = z.string().regex(/^#[\da-f]{6}$/i);
export const musicLyricsLayoutSchema = musicLyricsPlacementSchema.extend({
  fillColor: lyricColorSchema.default(defaultLyricColors.fillColor),
  strokeColor: lyricColorSchema.default(defaultLyricColors.strokeColor),
});
export type MusicLyricsLayout = z.infer<typeof musicLyricsLayoutSchema>;
export const DEFAULT_MUSIC_LYRICS_LAYOUT: MusicLyricsLayout = {
  locked: false, orientation: 'horizontal', fontSize: 25, ...defaultLyricColors,
};
export const musicLyricsWindowConfigSchema = musicLyricsPlacementSchema.extend({
  captionExtent: z.number().int().positive(),
});
export type MusicLyricsWindowConfig = z.infer<typeof musicLyricsWindowConfigSchema>;
export const DEFAULT_NETEASE_PLAYLIST_ID = '18322613388';
export const DEFAULT_NETEASE_PLAYLIST_NAME = '幻酱的作品集';
export const DEFAULT_NETEASE_PLAYLIST_DESCRIPTION = '收录世界线盒子开发者「幻」的翻唱作品。白幻和黑幻是演唱者「幻」的两种形态。';
export const musicIdSchema = z.string().regex(/^[1-9]\d{0,19}$/);
export const playbackModeSchema = z.enum(['list', 'single', 'shuffle', 'once']);
export type PlaybackMode = z.infer<typeof playbackModeSchema>;
export const NETEASE_RESTRICTED = '暂时无法获取公开播放链接，可在网易云查看。';
export const NETEASE_NETWORK_ERROR = '暂时无法连接网易云，请检查网络后重试。';
export const DIRECT_TRACK = 'direct';
export const REQUEST_QUEUE = 'queue';
export const LOCAL_TRACK_LIMIT = 1000;
const localIdSchema = z.union([z.literal(REQUEST_QUEUE), z.string().regex(/^local-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/)]);
export const playlistIdSchema = z.union([musicIdSchema, localIdSchema]);
const sourceIdSchema = z.union([playlistIdSchema, z.literal(DIRECT_TRACK)]);
const trackIdsSchema = z.array(musicIdSchema).min(1).max(100);
const queuedTrack = z.strictObject({ playlistId: playlistIdSchema.optional(), trackId: musicIdSchema });
const queueSchema = (limit: number) => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('playlist'), playlistId: playlistIdSchema }),
  z.strictObject({ kind: z.literal('tracks'), tracks: z.array(queuedTrack).min(1).max(limit) }),
]);
export const musicQueueSchema = queueSchema(LOCAL_TRACK_LIMIT);
export type MusicQueue = z.infer<typeof musicQueueSchema>;
const shareInputSchema = z.strictObject({
  action: z.literal('share'), queue: queueSchema(100), title: z.string().trim().min(1).max(100).optional(),
  mode: playbackModeSchema.default('once'), autoPlay: z.boolean().default(true),
});
export type MusicShareInput = z.infer<typeof shareInputSchema>;
export const musicShareSchema = z.strictObject({
  id: z.string().min(1).max(100), title: z.string().min(1).max(100),
  queue: musicQueueSchema, mode: playbackModeSchema, trackCount: z.number().int().min(1).max(10000),
  preview: z.array(z.string().max(200)).min(1).max(3),
});
export type MusicShare = z.infer<typeof musicShareSchema>;
export type MusicQueuedTrack = NeteasePlaylistTrack & { playlistId: string };

export async function loadMusicQueue(queue: MusicQueue, load: (id: string) => Promise<NeteasePlaylistCatalog>, signal: AbortSignal,
  details?: (ids: string[]) => Promise<readonly NeteasePlaylistTrack[]>) {
  const catalogs = new Map<string, NeteasePlaylistCatalog>();
  const catalog = async (id: string) => {
    signal.throwIfAborted();
    if (!catalogs.has(id)) catalogs.set(id, await load(id));
    signal.throwIfAborted();
    return catalogs.get(id)!;
  };
  if (queue.kind === 'playlist') {
    const value = await catalog(queue.playlistId);
    return { name: queue.playlistId === DEFAULT_NETEASE_PLAYLIST_ID ? DEFAULT_NETEASE_PLAYLIST_NAME : value.name,
      coverUrl: value.coverUrl, tracks: value.tracks.map(track => ({ ...track, playlistId: value.id })) };
  }
  const tracks: MusicQueuedTrack[] = [], used = new Set<string>();
  const ids = [...new Set(queue.tracks.filter(ref => !ref.playlistId).map(ref => ref.trackId))];
  signal.throwIfAborted();
  const direct = new Map((ids.length && details ? await details(ids) : []).map(track => [track.id, track]));
  signal.throwIfAborted();
  for (const ref of queue.tracks) {
    if (used.has(ref.trackId)) continue;
    const track = ref.playlistId ? (await catalog(ref.playlistId)).tracks.find(item => item.id === ref.trackId) : direct.get(ref.trackId);
    if (!track) throw Error(ref.playlistId ? '歌曲 ' + ref.trackId + ' 不属于歌单 ' + ref.playlistId + '。' : '网易云找不到歌曲 ' + ref.trackId);
    tracks.push({ ...track, playlistId: ref.playlistId ?? DIRECT_TRACK }); used.add(ref.trackId);
  }
  return { name: tracks[0]?.name ?? '', coverUrl: tracks[0]?.coverUrl ?? '', tracks };
}
const positionSchema = z.object({ trackId: musicIdSchema.optional(), positionSeconds: z.number().finite().min(0).max(604800).default(0) });
export const savedPlaylistSchema = z.object({ id: musicIdSchema, name: z.string().trim().min(1).max(40), description: z.string().trim().max(500).default('') });
const localPlaylistSchema = savedPlaylistSchema.extend({ id: localIdSchema, trackIds: z.array(musicIdSchema).max(LOCAL_TRACK_LIMIT) });
const libraryItemSchema = z.union([savedPlaylistSchema, localPlaylistSchema]);
export const musicPreferencesSchema = positionSchema.extend({
  autoPlay: z.boolean().default(false), volume: z.number().finite().min(0).max(1).default(0.8),
  desktopLyricsVisible: z.boolean().default(false),
  playbackMode: playbackModeSchema.default('list'),
  playlistId: playlistIdSchema.default(DEFAULT_NETEASE_PLAYLIST_ID),
  playlists: z.array(libraryItemSchema).max(101).default([]).transform(items => items.filter(item => item.id !== DEFAULT_NETEASE_PLAYLIST_ID)),
  positions: z.record(playlistIdSchema, positionSchema).default({}),
});
export type MusicPreferences = z.infer<typeof musicPreferencesSchema>;
export type SavedNeteasePlaylist = MusicPreferences['playlists'][number];
export const DEFAULT_MUSIC_PREFERENCES = musicPreferencesSchema.parse({});
export const savedNeteasePlaylists = (preferences: Pick<MusicPreferences, 'playlists'>): SavedNeteasePlaylist[] => [
  { id: DEFAULT_NETEASE_PLAYLIST_ID, name: DEFAULT_NETEASE_PLAYLIST_NAME, description: DEFAULT_NETEASE_PLAYLIST_DESCRIPTION },
  ...preferences.playlists.filter(item => item.id !== DEFAULT_NETEASE_PLAYLIST_ID),
];
export function playlistSummary(item: SavedNeteasePlaylist) {
  const { id, name, description } = item;
  return 'trackIds' in item ? { id, name, description, kind: id === REQUEST_QUEUE ? 'queue' : 'local', trackCount: item.trackIds.length }
    : { id, name, description, kind: 'netease' };
}
const page = { offset: z.int().min(0).max(10000).default(0), limit: z.int().min(1).max(50).default(20) };
const discoveryActions = [
  z.strictObject({ action: z.literal('search'), kind: z.enum(['songs', 'artists', 'playlists', 'albums']).default('songs'),
    query: z.string().trim().min(1).max(200), ...page }),
  z.strictObject({ action: z.literal('artist_tracks'), artistId: musicIdSchema, ...page }),
  z.strictObject({ action: z.literal('album_tracks'), albumId: musicIdSchema, ...page }),
] as const;
export const discoverySchema = z.discriminatedUnion('action', discoveryActions);
export type MusicDiscovery = z.infer<typeof discoverySchema>;
export type MusicSearchKind = Extract<MusicDiscovery, { action: 'search' }>['kind'];
export interface MusicSearchItem {
  id: string; name: string; coverUrl: string; trackCount?: number; creator?: string; albumCount?: number;
}
export type MusicResults = { total: number; nextOffset: number | null } & (
  { kind: 'songs'; items: NeteasePlaylistTrack[] } |
  { kind: Exclude<MusicSearchKind, 'songs'>; items: MusicSearchItem[] }
);
const target = z.enum(['global', 'inline']).default('inline');
const playbackActions = <Target extends z.ZodType>(target: Target) => [
  z.strictObject({ action: z.literal('play'), target, playlistId: playlistIdSchema.optional(), trackId: musicIdSchema.optional() }),
  z.strictObject({ action: z.literal(['status', 'pause', 'resume', 'previous', 'next']), target }),
  z.strictObject({ action: z.literal('seek'), target, seconds: z.number().min(0).max(604800) }),
  z.strictObject({ action: z.literal('volume'), target, volume: z.number().min(0).max(1) }),
  z.strictObject({ action: z.literal('mode'), target, mode: playbackModeSchema }),
  z.strictObject({ action: z.literal('lyrics'), target, visible: z.boolean() }),
] as const;
const playlistLibraryActions = [
  z.strictObject({ action: z.literal('playlists') }),
  z.strictObject({ action: z.literal('save_playlist'), playlist: savedPlaylistSchema }),
  z.strictObject({ action: z.literal('remove_playlist'), playlistId: playlistIdSchema }),
  z.strictObject({ action: z.literal('create_playlist'), name: savedPlaylistSchema.shape.name,
    description: savedPlaylistSchema.shape.description, trackIds: trackIdsSchema.optional() }),
  z.strictObject({ action: z.literal('edit_playlist'), playlistId: localIdSchema, name: savedPlaylistSchema.shape.name,
    description: z.string().trim().max(500).optional() }),
  z.strictObject({ action: z.literal(['add_tracks', 'remove_tracks']), playlistId: localIdSchema, trackIds: trackIdsSchema }),
  z.strictObject({ action: z.literal('move_track'), playlistId: localIdSchema, trackId: musicIdSchema, index: z.int().min(0).max(LOCAL_TRACK_LIMIT - 1) }),
] as const;
const selectPlaylistAction = z.strictObject({ action: z.literal('select_playlist'), playlistId: playlistIdSchema });
const playQueueAction = z.strictObject({ action: z.literal('play_queue'), trackIds: trackIdsSchema });
const startupAction = z.strictObject({ action: z.literal('startup'), enabled: z.boolean() });
const refreshAction = z.strictObject({ action: z.literal('refresh') });
const detailsAction = z.strictObject({ action: z.literal('song_details'), trackIds: trackIdsSchema });
const tracksAction = z.strictObject({
  action: z.literal('tracks'), playlistId: playlistIdSchema.default(DEFAULT_NETEASE_PLAYLIST_ID),
  query: z.string().trim().max(200).default(''), offset: z.number().int().min(0).max(10000).default(0), limit: z.number().int().min(1).max(100).default(35),
});
export const musicControlSchema = z.discriminatedUnion('action', [
  ...playbackActions(target),
  ...playlistLibraryActions, selectPlaylistAction, playQueueAction, startupAction, refreshAction,
]);
export const musicToolSchema = z.discriminatedUnion('action', [
  ...playbackActions(z.literal('inline').default('inline')),
  shareInputSchema, tracksAction.extend({ playlistId: musicIdSchema }), detailsAction, ...discoveryActions,
]);
export const globalMusicToolSchema = z.discriminatedUnion('action', [
  ...playbackActions(z.literal('global').default('global')),
  ...playlistLibraryActions, tracksAction, selectPlaylistAction, playQueueAction, startupAction, refreshAction,
]);
const musicRendererControl = z.union([musicControlSchema, z.strictObject({ action: z.literal('present'), target: z.literal('inline'), card: musicShareSchema })]);
export type MusicControl = z.infer<typeof musicRendererControl>;
export type MusicExecution = MusicControl | MusicDiscovery | z.infer<typeof detailsAction> | z.infer<typeof tracksAction>;
export const musicCommandSchema = z.strictObject({ id: z.uuid(), conversationId: z.string().min(1).max(200), surface: z.enum(['chat', 'call']), control: musicRendererControl });
export type MusicCommand = z.infer<typeof musicCommandSchema>;
export const musicReplySchema = z.strictObject({ id: z.uuid(), ok: z.boolean(), value: z.record(z.string(), z.unknown()).optional(), error: z.string().max(1000).optional() });
export type MusicReply = z.infer<typeof musicReplySchema>;
export const musicRequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('preferences') }),
  z.object({ type: z.literal('save'), preferences: musicPreferencesSchema }),
  z.object({ type: z.literal('catalog'), playlistId: playlistIdSchema, refresh: z.boolean().optional() }),
  z.object({ type: z.literal('discover'), input: discoverySchema }),
  z.object({ type: z.literal('details'), trackIds: z.array(musicIdSchema).min(1).max(LOCAL_TRACK_LIMIT) }),
  z.object({ type: z.literal('stream'), playlistId: sourceIdSchema, trackId: musicIdSchema }),
  z.object({ type: z.literal('lyrics'), playlistId: sourceIdSchema, trackId: musicIdSchema }),
]);
export interface NeteasePlaylistTrack {
  readonly id: string; readonly name: string; readonly artists: readonly string[];
  readonly album: string; readonly coverUrl: string; readonly durationMs: number;
  readonly access?: 'vip' | 'paid';
}
export interface NeteasePlaylistCatalog {
  readonly id: string; readonly name: string; readonly coverUrl: string;
  readonly trackCount: number; readonly tracks: readonly NeteasePlaylistTrack[];
  readonly creator?: string; readonly avatar?: string; readonly description?: string; readonly tags?: readonly string[];
  readonly updatedAt?: number; readonly playCount?: number; readonly subscribedCount?: number;
  readonly stale?: boolean;
}
export interface NeteaseTrackStream { readonly trackId: string; readonly url: string }
export interface NeteaseLyricLine { readonly timeMs: number; readonly text: string; readonly translatedText?: string }
export interface NeteaseTrackLyrics { readonly trackId: string; readonly lines: readonly NeteaseLyricLine[] }
export interface WorldlineBoxMusicApi {
  preferences(): Promise<MusicPreferences>;
  savePreferences(value: MusicPreferences): void;
  catalog(playlistId: string, refresh?: boolean): Promise<NeteasePlaylistCatalog>;
  discover(input: MusicDiscovery): Promise<MusicResults>;
  details(trackIds: string[]): Promise<NeteasePlaylistTrack[]>;
  stream(playlistId: string, trackId: string): Promise<NeteaseTrackStream>;
  lyrics(playlistId: string, trackId: string): Promise<NeteaseTrackLyrics>;
  onCommand?(listener: (command: MusicCommand) => void): () => void;
  onCommandCancelled?(listener: (id: string) => void): () => void;
  reply?(reply: MusicReply): void;
  configureLyrics?(config: MusicLyricsWindowConfig): void;
}
export const musicCatalogSchema = z.object({
  id: playlistIdSchema, name: z.string().max(1000), coverUrl: z.string().max(4096),
  trackCount: z.number().int().min(0).max(10000), stale: z.boolean().optional(),
  creator:z.string().max(200).optional(), avatar:z.string().max(4096).optional(), description:z.string().max(10000).optional(),
  tags:z.array(z.string().max(80)).max(20).optional(), updatedAt:z.number().nonnegative().optional(),
  playCount:z.number().nonnegative().optional(), subscribedCount:z.number().nonnegative().optional(),
  tracks: z.array(z.object({ id: musicIdSchema, name: z.string().max(1000),
    artists: z.array(z.string().max(1000)).max(100), album: z.string().max(1000),
    access: z.enum(['vip', 'paid']).optional(), coverUrl: z.string().max(4096), durationMs: z.number().finite().min(0).max(604800000),
  })).max(10000),
});
