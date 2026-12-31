import { resolveAssetThumbnailUrl } from '../../shared/asset-preview';
import { isVideoId, videoPageUrl } from '../../shared/bilibili';
import { NETEASE_HOME, playlistIdSchema } from '../../shared/music';
import type { BotAppItem, BotAppStep } from '../../shared/companion-app-workbench';
import type { BotAppId } from '../../shared/companion-apps';
import type { BotToolCall } from './tool-server';

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields => value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {};
const label = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, 180) || undefined : undefined;
const token = (value: unknown) => typeof value === 'string' && /^[\w.:-]{1,140}$/.test(value) && !value.includes('..') ? value : undefined;
const numericId = (value: unknown) => typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value) ? value : undefined;
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
const join = (...values: unknown[]) => label(values.map(label).filter(Boolean).join(' · '));
function host(value: unknown) {
  try { return typeof value === 'string' ? label(new URL(value).hostname) : undefined; } catch { return; }
}

function cover(value: unknown, music: boolean) {
  if (typeof value !== 'string' || value.length > 650) return;
  try {
    const url = new URL(value, 'https://www.bilibili.com');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return;
    if (!(music ? /^p\d+\.music\.126\.net$/ : /\.(hdslb|biliimg)\.com$/).test(url.hostname)) return;
    return 'https://' + url.hostname + url.pathname + (music ? '?param=128y128' : '');
  } catch { return; }
}

// Only project display fields. No raw arguments, credentials, messages, form input,
// request headers, local files, tool traces or screenshots in the activity record.
export function appStep(id: string, app: BotAppId, call: BotToolCall, startedAt: number): BotAppStep {
  const args = call.args, nested = record(args.arguments);
  const action = app === 'asset-manager' && args.action === 'call' ? token(args.name)?.replace(/^worldlinebox_/, '')
    : args.action === 'tab' || args.action === 'video' ? token(args.operation) : token(args.action ?? args.operation ?? args.type);
  let subject: string | undefined;
  if (app === 'asset-manager') subject = label(args.query ?? nested.query ?? nested.text) ?? label(record(nested.query).text);
  if (app === 'video') subject = label(args.keyword ?? args.creatorName ?? args.section) ?? token(args.video);
  if (app === 'music' || call.name === 'music_global_player') subject = label(args.query ?? args.name ?? args.title) ?? numericId(args.trackId ?? args.albumId ?? args.artistId ?? args.playlistId);
  if (app === 'browser') subject = label(args.query) ?? host(args.url);
  if (call.name === 'box_appearance') subject = label(args.profile ?? args.theme ?? args.search);
  if (call.name === 'companion_directory') subject = label(args.query);
  if (call.name === 'companion_schedule') subject = label(record(args.draft).title);
  if (call.name === 'dsh_plugins_edit') subject = label(args.target);
  const page = number(args.page) ?? (number(args.offset) ? 1 + Math.floor(Number(args.offset) / (number(args.limit) || 20)) : undefined);
  const playlistId = call.name==='music_global_player' ? playlistIdSchema.safeParse(args.playlistId ?? record(args.playlist).id).data : undefined;
  return { id, app, tool: call.name, action: action ?? call.name, subject, ...(playlistId && {playlistId}), page, category:token(args.kind), order:token(args.order), startedAt, status: 'running' };
}

function musicRow(row: Fields, kind?: string): BotAppItem | undefined {
  const title = label(row.name ?? row.title ?? row.trackName ?? row.playlistName);
  if (!title) return;
  const id = numericId(row.trackId ?? row.id);
  const song = !!row.trackId || !!row.artists || kind === 'songs';
  const artists = Array.isArray(row.artists) ? row.artists.slice(0, 5).map(label).filter(Boolean).join(' / ') : row.creator;
  const route = song ? 'song' : kind === 'albums' ? 'album' : kind === 'artists' ? 'artist' : 'playlist';
  return { title, subtitle: join(artists, row.album), cover: cover(row.coverUrl, true),
    collection: kind==='artists' || kind==='albums' || kind==='playlists' ? kind : undefined, collectionId: !song ? id : undefined,
    trackId: song ? id : undefined, access: row.access === 'vip' || row.access === 'paid' ? row.access : undefined,
    duration: number(row.durationMs) !== undefined ? Math.floor(Number(row.durationMs) / 1000) : number(row.durationSeconds),
    url: id && (song || kind || row.trackCount !== undefined) ? NETEASE_HOME + '/#/' + route + '?id=' + id : undefined };
}

function videoRow(row: Fields): BotAppItem | undefined {
  const title = label(row.title ?? row.name);
  if (!title) return;
  const id = token(row.videoId ?? row.video ?? row.bvid);
  const videoId = id && isVideoId(id) ? id : undefined;
  const section = token(row.section), mid = numericId(row.mid);
  return { title, videoId, cover: cover(row.cover ?? row.pic, false), subtitle: label(row.author),
    collection: videoId ? undefined : mid ? 'creators' : section ? 'sections' : undefined, collectionId: videoId ? undefined : mid ?? section,
    url: videoId ? videoPageUrl({ videoId, page: number(row.page) || 1 }) : mid ? 'https://space.bilibili.com/' + mid
      : section && /^[a-z_]+$/.test(section) ? 'https://www.bilibili.com/c/' + section + '/' : undefined };
}

function assetRow(row: Fields, libraryId?: string): BotAppItem | undefined {
  const title = label(row.displayName ?? row.name ?? row.title ?? row.fileName ?? row.libraryName);
  if (!title) return;
  const assetId = token(row.assetId);
  const image = row.mediaType === 'image' && row.availability !== 'missing' && !row.deletedAt;
  const thumbnail = assetId && resolveAssetThumbnailUrl(libraryId, {
    assetId, thumbnailArtifactId: token(row.thumbnailArtifactId ?? row.previewArtifactId),
    previewKind: image && row.previewKind === 'source' ? 'source' : undefined, previewRevisionId: token(row.previewRevisionId),
  });
  const size = number(row.width) && number(row.height) ? row.width + ' × ' + row.height : undefined;
  return { title: title.replace(/^worldlinebox_/, ''), assetId, libraryId:assetId?undefined:token(row.libraryId), cover: thumbnail || undefined,
    subtitle: join(row.mediaType, size, row.extension, row.availability === 'missing' ? 'missing' : undefined) };
}

function list(value: unknown, map: (row: Fields) => BotAppItem | undefined, total?: unknown) {
  if (!Array.isArray(value)) return {};
  const items: BotAppItem[] = [];
  for (const item of value.slice(0, 40)) {
    const row = map(record(item));
    if (row) items.push(row);
  }
  return { items, total: Math.max(number(total) ?? 0, value.length) };
}

function boxRows(step: BotAppStep, result: Fields, raw: unknown) {
  if (step.tool === 'global_network') {
    const settings = record(record(result.state).settings);
    const title = token(settings.proxyMode);
    if (title) return { items: [{ title, subtitle: token(settings.proxyRouting) }] };
  }
  if (step.tool === 'world') {
    const world = record(result.snapshot ?? raw);
    const scenes = Array.isArray(world.scenes) ? world.scenes.map(record) : [];
    return list(world.actors, actor => {
      const title = label(actor.name);
      const scene = scenes.find(item => item.id === actor.sceneId);
      if (title) return { title, subtitle: join(scene?.name, actor.activity) };
    });
  }
  if (number(result.width) && number(result.height)) {
    return { items: [{ title: result.width + ' × ' + result.height, subtitle: label(result.status) }] };
  }
  const rows = [raw, result.items, result.companions, result.groups, result.topics, result.instances,
    result.plugins, result.schedules, result.playlists, result.members, result.stickers, result.conversations,
    result.results, result.availableProfiles, result.themes, result.profiles].find(Array.isArray);
  const project = (row: Fields) => {
    const title = label(row.name ?? row.title ?? row.label ?? row.displayName ?? row.companionName ?? row.profile ?? row.theme ?? row.status);
    if (title) return { title, subtitle: join(row.device, row.state, row.version, row.time, row.kind, record(row.recurrence).time) };
  };
  if (rows) return list(rows, project, result.total);
  const item = project(result) ?? project(record(result.settings));
  return item ? { items: [item] } : {};
}

export function appResults(step: BotAppStep, call: BotToolCall, raw: unknown): Partial<BotAppStep> {
  const result = record(raw), card = record(result.card);
  switch (step.tool === 'music_global_player' ? 'music' : step.app) {
    case 'music': {
      const kind = token(result.kind ?? call.args.kind) ?? (result.tracks ? 'songs' : undefined);
      const rows = result.items ?? result.tracks ?? result.playlists;
      const id = step.tool==='music_global_player' ? playlistIdSchema.safeParse(result.playlistId ?? record(result.saved).id).data : undefined;
      const playlist = id ? {playlistId:id} : {};
      if (rows) return {...playlist,...list(rows, row => musicRow(row, kind), result.total)};
      const item = musicRow(record(result.playback)) ?? musicRow(result) ?? musicRow(record(result.saved)) ?? musicRow(card);
      if (item && Array.isArray(card.preview)) item.subtitle ??= join(...card.preview.slice(0, 3));
      return item ? { ...playlist, items: [item], cardId: token(card.id) } : playlist;
    }
    case 'video':
      return { ...list(result.card ? [card] : result.items ?? raw, videoRow, result.total), cardId: token(card.id) };
    case 'asset-manager': {
      const envelope = record(result.structuredContent);
      const data = record(envelope.result ?? result.structuredContent ?? result);
      const libraryId = token(envelope.libraryId ?? data.libraryId ?? record(call.args.arguments).libraryId);
      const rows = data.items ?? data.assets ?? data.libraries ?? data.tools ?? data.folders ?? data.tags ?? data.collections
        ?? data.results ?? data.selectedAssets ?? (data.asset || data.metadata ? [data.asset ?? data.metadata] : undefined);
      const subject = step.subject ?? label(data.libraryName ?? record(data.library).displayName);
      const assets = rows ?? (data.assetId ? [data] : data.viewedAsset ? [data.viewedAsset] : undefined);
      return { subject, libraryId, ...list(assets, row => assetRow(row, libraryId), data.total ?? data.selectedCount) };
    }
    case 'browser': {
      const page = record(result.page);
      const tabId = token(result.tabId ?? page.tabId ?? step.tabId);
      const tab = Array.isArray(result.tabs) ? record(result.tabs.find(t => record(t).id === tabId)) : {};
      const title = label(page.title ?? result.title ?? tab.title), domain = host(page.url ?? result.url ?? tab.url);
      if (tabId && !result.closed) return { tabId, items: [{ title: title || domain || tabId, subtitle: domain }] };
      return list(result.tabs ?? result.items ?? result.history ?? result.bookmarks ?? result.downloads ?? raw, row => {
        if (row.paused) return;
        const domain = host(row.url), title = label(row.title ?? row.filename) ?? domain;
        return title ? { title, subtitle: domain, tabId: step.action === 'tabs' ? token(row.id) : undefined } : undefined;
      }, result.total);
    }
    case 'box': return boxRows(step, result, raw);
  }
}

export function appOutcome(raw: unknown, failed: boolean, cancelled: boolean): Pick<BotAppStep, 'status' | 'problem'> {
  const value = record(raw), nested = record(value.structuredContent);
  if (cancelled || value.cancelled || value.status === 'cancelled' ||
      raw instanceof Error && /^(用户已停止查看|用户已暂停伙伴使用浏览器|本轮浏览已结束)/.test(raw.message)) return { status: 'cancelled' };
  if (record(value.playback).accepted === false) return { status: 'failed', problem: 'playback' };
  if (failed || value.isError || value.ok === false || nested.ok === false || value.accepted === false ||
      value.applied === false || value.status === 'failed' || value.status === 'unavailable' || value.error) {
    const reason = raw instanceof Error ? raw.message : label(value.error ?? value.reason) ?? '';
    return { status: 'failed', problem: /登录|会员|验证|权限|VIP/i.test(reason) ? 'access'
      : /网络|超时|连接|timeout|net::/i.test(reason) ? 'network' : 'unavailable' };
  }
  return { status: 'done' };
}
