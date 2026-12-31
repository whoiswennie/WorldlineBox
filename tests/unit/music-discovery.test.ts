import { expect, it, vi } from 'vitest';
import { MusicService } from '../../src/main/music/service';
import { discoverNeteaseMusic } from '../../src/main/music/netease';
import { createMusicPreferenceStore, freshMusicPreferences } from '../../src/renderer/music/store';
import { loadMusicQueue, musicToolSchema, musicRequestSchema, type MusicExecution } from '../../src/shared/music';
import { nativeCallback, nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';

const { fetchMusic } = vi.hoisted(() => ({ fetchMusic: vi.fn<typeof fetch>() }));
vi.mock('electron', () => ({ net: { fetch: fetchMusic } }));

const song = (id: number) => ({ id, name: '作品' + id, ar: [{ name: '歌手' }], dt: 123000,
  al: { name: '专辑', picUrl: 'http://p2.music.126.net/cover.jpg' } });

it('encodes search text, bounds pages, normalizes public images and pages through albums', async () => {
  const fetcher = vi.fn(async (url: string | URL) => {
    const target = new URL(url);
    expect(target.origin).toBe('https://music.163.com');
    if (target.pathname === '/api/v1/album/777') return Response.json({ code: 200, songs: [song(2), song(1)] });
    expect(target.searchParams.get('s')).toBe('冬 & 夏');
    expect(target.searchParams.get('type')).toBe('1000');
    return Response.json({ code: 200, result: { playlistCount: 34, playlists: [
      { id: 789, name: '冬夏', coverImgUrl: 'https://untrusted.invalid/a', creator: { nickname: '创建者' }, trackCount: 15 },
    ] } });
  });
  await expect(discoverNeteaseMusic({ action: 'search', query: '冬 & 夏', kind: 'playlists', limit: 1, offset: 1 }, fetcher))
    .resolves.toMatchObject({ total: 34, nextOffset: 2, items: [{ id: '789', creator: '创建者', trackCount: 15, coverUrl: '' }] });
  await expect(discoverNeteaseMusic({ action: 'album_tracks', albumId: '777', offset: 1, limit: 1 }, fetcher))
    .resolves.toMatchObject({ total: 2, nextOffset: null, items: [{ id: '1', artists: ['歌手'], coverUrl: 'https://p2.music.126.net/cover.jpg' }] });
  for (const input of [{ action: 'search', query: ' ' }, { action: 'search', query: '曲', limit: 51 },
    { action: 'artist_tracks', artistId: '../123' }, { action: 'add_tracks', playlistId: '123', trackIds: ['12'] }]) {
    expect(musicToolSchema.safeParse(input).success).toBe(false);
  }
  expect(musicRequestSchema.safeParse({ type: 'details', trackIds: ['https://example.org'] }).success).toBe(false);
});

it('restores ordered requests and independent bookmarks after editing and deleting local tracks', () => {
  const store = createMusicPreferenceStore(freshMusicPreferences(), () => {});
  store.actions.selectTrack('41');
  store.actions.rememberProgress('41', 17);
  store.actions.playRequests(['21', '22'], true);
  store.actions.playRequests(['22'], false);
  store.actions.rememberProgress('22', 5);
  const id = store.actions.createPlaylist('本地', '', ['21', '22', '23']);
  store.actions.selectPlaylist(id);
  store.actions.selectTrack('22');
  store.actions.changeTracks(id, ['21', '22'], false);
  expect(store.snapshot()).toMatchObject({ trackId: '23', positionSeconds: 0 });
  const restored = createMusicPreferenceStore(store.snapshot(), () => {});
  restored.actions.selectPlaylist('queue');
  expect(restored.snapshot()).toMatchObject({ trackId: '22', positionSeconds: 5, playlists: [{ trackIds: ['21', '22'] }, { trackIds: ['23'] }] });
  restored.actions.restoreDefaultPlaylist();
  expect(restored.snapshot()).toMatchObject({ trackId: '41', positionSeconds: 17 });
});

it('routes native companion search, local edits, playback, and replayable cards through the public music service', async () => {
  const urls: URL[] = [];
  fetchMusic.mockImplementation(async (input, init) => {
    expect(init?.credentials).toBe('omit');
    const url = new URL(String(input));
    urls.push(url);
    switch (url.pathname) {
      case '/api/search/get/web':
        return Response.json({ code: 200, result: { artistCount: 1, artists: [{ id: 7, name: '歌手', musicSize: 2 }] } });
      case '/api/v1/artist/songs':
        return Response.json({ code: 200, total: 2, more: false, songs: [song(11), song(12)] });
      case '/api/song/detail':
        return Response.json({ code: 200, songs: [song(12), song(11)] });
      default: throw Error('Unexpected music URL: ' + url.pathname);
    }
  });
  const controls: MusicExecution[] = [];
  const receipts: Awaited<ReturnType<typeof nativeCallback>>[] = [];
  const store = createMusicPreferenceStore(freshMusicPreferences(), value => { void music.save(value); });
  const fixture = await nativeServiceFixture(async run => {
    const call = async (args: object, name = 'music') => {
      const receipt = await nativeCallback(run, name, args, 'music-test-' + receipts.length);
      receipts.push(receipt);
      return receipt.result;
    };
    const library = (args:object)=>call(args,'music_global_player');
    const artist = await call({ action: 'search', kind: 'artists', query: '歌手' });
    const songs = await call({ action: 'artist_tracks', artistId: (artist?.items as { id: string }[])[0]!.id });
    const ids = (songs?.items as { id: string }[]).map(track => track.id);
    const result = await library({ action: 'create_playlist', name: '新建', trackIds: ids.slice(0, 1) });
    const playlistId = (result?.saved as { id: string }).id;
    await library({ action: 'add_tracks', playlistId, trackIds: ids });
    await library({ action: 'edit_playlist', playlistId, name: '夜间精选', description: '测试歌单' });
    await library({ action: 'move_track', playlistId, trackId: ids[1], index: 0 });
    await library({ action: 'tracks', playlistId });
    await call({ action: 'play', playlistId });
    await library({ action: 'remove_tracks', playlistId, trackIds: ['11'] });
    await library({ action: 'remove_playlist', playlistId });
    await call({ action: 'play_queue', trackIds: ids }, 'music_global_player');
    await call({ action: 'play', trackId: ids[0] });
    return '已分享';
  }, {
    prepareMusicShare: (id, input, signal) => music.prepareShare(id, input, signal),
    musicTool: async (scope, input, signal, check) => {
      if (input.action === 'status' || input.action === 'present' || input.action === 'play_queue') {
        controls.push(input); return { accepted: true };
      }
      if (input.action === 'tracks' || input.action === 'search' || input.action === 'artist_tracks') {
        return music.companionControl(scope, input, signal, check);
      }
      if (input.action === 'song_details' || input.action === 'album_tracks') throw Error('Unexpected action');
      return store.library(input);
    },
  });
  const music = new MusicService(fixture.root, () => null, error => { throw error; });
  try {
    const { service } = fixture;
    const room = (await service.handle({ type: 'state' })).snapshot!.conversations.find(item => item.kind === 'direct')!.id;
    await service.handle({ type: 'app.connect', conversationId: room, appId: 'music' });
    await service.handle({ type: 'app.connect', conversationId: room, appId: 'box' });
    const response = await service.handle({ type: 'message.send', conversationId: room, requestId: 'discover', content: '搜索并创建歌单', apps: ['music','box'] });
    const reply = response.replyMessageIds![0]!;
    await waitNative(() => service.store.getMessage(reply)?.status === 'sent');
    expect(receipts).toHaveLength(12);
    expect(receipts.every(receipt => receipt.ok)).toBe(true);
    expect(receipts[6]?.result).toMatchObject({ name: '夜间精选', tracks: [{ id: '12' }, { id: '11' }] });
    expect(controls.map(input => input.action)).toEqual(['status', 'present', 'play_queue', 'present']);
    const cards = service.store.replyParts(reply).flatMap(part => part.music ? [part.music] : []);
    expect(cards).toMatchObject([{ title: '夜间精选', queue: { kind: 'tracks', tracks: [{ trackId: '12' }, { trackId: '11' }] } },
      { title: '作品11', queue: { kind: 'tracks', tracks: [{ trackId: '11' }] } }]);
    expect((await music.preferences()).playlists).toHaveLength(0);
    const replay = await loadMusicQueue(cards[0]!.queue, id => music.catalog(id), new AbortController().signal, ids => music.details(ids));
    expect(replay.tracks.map(track => track.id)).toEqual(['12', '11']);
    expect(urls.map(url => url.pathname)).toEqual(['/api/search/get/web', '/api/v1/artist/songs', '/api/song/detail']);
    expect(urls[1]?.searchParams.get('id')).toBe('7');
  } finally { await music.flush(); await fixture.close(); }
});
