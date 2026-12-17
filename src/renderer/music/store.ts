import { useSyncExternalStore } from 'react';
import { DEFAULT_MUSIC_PREFERENCES, DEFAULT_NETEASE_PLAYLIST_ID, REQUEST_QUEUE, LOCAL_TRACK_LIMIT, playlistSummary, type MusicControl, musicPreferencesSchema, savedNeteasePlaylists, type MusicPreferences, type PlaybackMode } from '../../shared/music';

export { DEFAULT_NETEASE_PLAYLIST_ID } from '../../shared/music';
export type { PlaybackMode } from '../../shared/music';
export const resolveNeteasePlaylists = savedNeteasePlaylists;

/** One application-owned store. Audio and preferences survive every settings/tab remount. */
export function createMusicPreferenceStore(initial: MusicPreferences, persist: (value: MusicPreferences) => void) {
  let state = musicPreferencesSchema.parse(initial);
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  const mutate = (update: (draft: MusicPreferences) => void) => {
    const draft = structuredClone(state); update(draft);
    state = musicPreferencesSchema.parse(draft);
    persist(state); for (const listener of listeners) listener();
  };
  const activate = (draft: MusicPreferences, id: string) => {
    if (draft.playlistId === id) return;
    draft.positions[draft.playlistId] = { trackId: draft.trackId, positionSeconds: draft.positionSeconds };
    const saved = draft.positions[id]; draft.playlistId = id;
    draft.trackId = saved?.trackId; draft.positionSeconds = saved?.positionSeconds ?? 0;
  };
  const checkCapacity = (draft: MusicPreferences) => {
    if (draft.playlists.filter(item => item.id !== REQUEST_QUEUE).length >= 100) throw Error('最多保存 100 份歌单。');
  };
  const uniqueIds = (ids: string[]) => {
    const result = [...new Set(ids)];
    if (result.length > LOCAL_TRACK_LIMIT) throw Error('每份本地歌单最多收录 ' + LOCAL_TRACK_LIMIT + ' 首歌曲。');
    return result;
  };
  const local = (draft: MusicPreferences, id: string) => {
    const list = draft.playlists.find(item => item.id === id);
    if (!list || !('trackIds' in list)) throw Error('请选择可编辑的本地歌单。');
    return list;
  };
  const actions = {
    createPlaylist: (name: string, description = '', ids: string[] = []) => {
      const id = 'local-' + crypto.randomUUID();
      mutate(draft => {
        checkCapacity(draft);
        draft.playlists.push({ id, name, description, trackIds: uniqueIds(ids) });
      });
      return id;
    },
    editPlaylist: (id: string, name: string, description?: string) => mutate(draft => {
      if (id === REQUEST_QUEUE) throw Error('点播列表不能改名，请新建歌单。');
      const list = local(draft, id);
      list.name = name;
      if (description !== undefined) list.description = description;
    }),
    changeTracks: (id: string, ids: string[], add: boolean) => mutate(draft => {
      const list = local(draft, id);
      const previous = list.trackIds;
      const removed = new Set(ids);
      list.trackIds = add ? uniqueIds([...previous, ...ids]) : previous.filter(item => !removed.has(item));
      if (add) return;
      const active = draft.playlistId === id;
      const current = active ? draft.trackId : draft.positions[id]?.trackId;
      if (current && removed.has(current)) {
        const next = list.trackIds[Math.min(previous.indexOf(current), list.trackIds.length - 1)];
        draft.positions[id] = { trackId: next, positionSeconds: 0 };
        if (active) { draft.trackId = next; draft.positionSeconds = 0; }
      }
    }),
    moveTrack: (id: string, trackId: string, index: number) => mutate(draft => {
      const ids = local(draft, id).trackIds;
      const from = ids.indexOf(trackId);
      if (from < 0 || index < 0 || index >= ids.length) throw Error('未找到歌曲或目标位置超出了歌单范围。');
      ids.splice(from, 1);
      ids.splice(index, 0, trackId);
    }),
    playRequests: (ids: string[], replace: boolean) => mutate(draft => {
      let list = draft.playlists.find(item => item.id === REQUEST_QUEUE);
      if (!list) {
        list = { id: REQUEST_QUEUE, name: '点播列表', description: '从网易云直接点播的歌曲', trackIds: [] };
        draft.playlists.unshift(list);
      }
      if (!('trackIds' in list) || !ids.length) throw Error('请选择要播放的歌曲。');
      list.trackIds = uniqueIds(replace ? ids : [...list.trackIds, ...ids]);
      activate(draft, REQUEST_QUEUE);
      draft.trackId = ids[0]; draft.positionSeconds = 0;
    }),
    setAutoPlay: (enabled: boolean) => mutate(draft => { draft.autoPlay = enabled; }),
    setDesktopLyricsVisible: (visible: boolean) => {
      if (state.desktopLyricsVisible !== visible) mutate(draft => { draft.desktopLyricsVisible = visible; });
    },
    selectTrack: (id: string) => mutate(draft => { draft.trackId = id; draft.positionSeconds = 0; }),
    initializeTrack: (playlistId: string, expected: string | undefined, fallback: string) => {
      if (state.playlistId !== playlistId || state.trackId !== expected) return;
      mutate(draft => { draft.trackId = fallback; draft.positionSeconds = 0; });
    },
    rememberProgress: (id: string, position: number) => mutate(draft => {
      // A pause event from an outgoing source must never resurrect that old song.
      if (draft.trackId !== id) return;
      draft.positionSeconds = Math.max(0, Math.min(604800, Number.isFinite(position) ? position : 0));
      draft.positions[draft.playlistId] = { trackId: id, positionSeconds: draft.positionSeconds };
    }),
    setVolume: (volume: number) => mutate(draft => { draft.volume = Math.max(0, Math.min(1, volume)); }),
    setPlaybackMode: (mode: PlaybackMode) => mutate(draft => { draft.playbackMode = mode; }),
    savePlaylist: (name: string, id: string, description = '', select = true) => mutate(draft => {
      if (id === DEFAULT_NETEASE_PLAYLIST_ID) throw new Error('内置歌单不可修改。');
      if (!draft.playlists.some(item => item.id === id)) checkCapacity(draft);
      const item = { id, name, description };
      draft.playlists = draft.playlists.some(playlist => playlist.id === id)
        ? draft.playlists.map(playlist => playlist.id === id ? item : playlist)
        : [...draft.playlists, item];
      if (select) activate(draft, id);
    }),
    playTrack: (playlistId: string, trackId?: string) => mutate(draft => {
      activate(draft, playlistId);
      if (trackId !== undefined) { draft.trackId = trackId; draft.positionSeconds = 0; }
    }),
    removePlaylist: (id: string) => mutate(draft => {
      if (id === DEFAULT_NETEASE_PLAYLIST_ID) return;
      if (draft.playlistId === id) activate(draft, DEFAULT_NETEASE_PLAYLIST_ID);
      draft.playlists = draft.playlists.filter(item => item.id !== id); delete draft.positions[id];
    }),
    selectPlaylist: (id: string) => mutate(draft => {
      if (!resolveNeteasePlaylists(draft).some(item => item.id === id)) throw new Error('请先保存这个歌单');
      activate(draft, id);
    }),
    restoreDefaultPlaylist: () => mutate(draft => { activate(draft, DEFAULT_NETEASE_PLAYLIST_ID); }),
  };
  // Library commands use the same state as Settings even before the audio player is mounted.
  const library = (control: MusicControl): Record<string, unknown> | undefined => {
    const saved = (id: string) => playlistSummary(state.playlists.find(item => item.id === id)!);
    switch (control.action) {
      case 'startup': actions.setAutoPlay(control.enabled); return { autoPlay: control.enabled };
      case 'playlists': return { activePlaylistId: state.playlistId, playlists: savedNeteasePlaylists(state).map(playlistSummary) };
      case 'save_playlist':
        actions.savePlaylist(control.playlist.name, control.playlist.id, control.playlist.description, false);
        return { saved: saved(control.playlist.id) };
      case 'create_playlist': return { saved: saved(actions.createPlaylist(control.name, control.description, control.trackIds)) };
      case 'edit_playlist':
        actions.editPlaylist(control.playlistId, control.name, control.description);
        return { saved: saved(control.playlistId) };
      case 'add_tracks': case 'remove_tracks':
        actions.changeTracks(control.playlistId, control.trackIds, control.action === 'add_tracks');
        return { saved: saved(control.playlistId) };
      case 'move_track':
        actions.moveTrack(control.playlistId, control.trackId, control.index);
        return { saved: saved(control.playlistId), index: control.index };
      case 'remove_playlist':
        if (!state.playlists.some(item => item.id === control.playlistId)) throw Error('没有找到这个已保存的歌单。');
        actions.removePlaylist(control.playlistId);
        return { removed: control.playlistId };
    }
  };
  return {
    library, actions, snapshot: () => state,
    useStore: <T,>(selector: (value: MusicPreferences) => T): T => selector(useSyncExternalStore(subscribe, () => state)),
  };
}
export type MusicPreferenceStore = ReturnType<typeof createMusicPreferenceStore>;
export const freshMusicPreferences = () => structuredClone(DEFAULT_MUSIC_PREFERENCES);
