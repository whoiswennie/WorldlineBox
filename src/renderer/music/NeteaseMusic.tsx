// Adapted from worldline-harness (MIT); see THIRD_PARTY_NOTICES.md.
// Source changes synchronize a persistent external HTMLAudioElement and reset its projections.
/* eslint-disable react-hooks/set-state-in-effect */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type {
  MusicControl,
  WorldlineBoxMusicApi,
  MusicLyricsWindowConfig,
  MusicShare,
  MusicQueuedTrack,
  NeteaseLyricLine,
  NeteasePlaylistCatalog,
  NeteasePlaylistTrack,
  NeteaseTrackLyrics,
  NeteaseTrackStream,
} from '../../shared/music'
import { NETEASE_RESTRICTED, NETEASE_NETWORK_ERROR, DIRECT_TRACK, REQUEST_QUEUE, loadMusicQueue } from '../../shared/music'
import { createPortal } from 'react-dom'
import { MusicDiscoveryPanel } from './MusicDiscoveryPanel'
import { CollectTracks, PlaylistSettingsRow } from './PlaylistSettingsRow'
import { PlaylistDetails } from './PlaylistDetails'
import { MusicCover } from './MusicCover'
import { FloatingLyrics, useFloatingLyrics } from './FloatingLyrics'
import { BotIcon } from '../companion-bot/BotIcon'
import type { MusicEndpoint } from './music-endpoint'
import type { MusicPreferenceStore } from './store'
import {
  DEFAULT_NETEASE_PLAYLIST_ID,
  resolveNeteasePlaylists,
  type PlaybackMode,
} from './store'
import css from './NeteaseMusic.module.css'

export const DEFAULT_PLAYLIST_ID = DEFAULT_NETEASE_PLAYLIST_ID
const PROGRESS_WRITE_INTERVAL_MS = 2_000
const PLAYBACK_MODES: readonly PlaybackMode[] = ['list', 'single', 'shuffle', 'once']
const PLAYBACK_MODE_LABELS: Readonly<Record<PlaybackMode, string>> = {
  list: '列表循环',
  single: '单曲循环',
  shuffle: '随机播放',
  once: '顺序播放一次',
}
const PLAYBACK_MODE_MARKS: Readonly<Record<PlaybackMode, string>> = {
  list: '循',
  single: '单',
  shuffle: '随',
  once: '顺',
}

export type NeteaseMusicProps =
  Pick<MusicPreferenceStore, 'useStore' | 'actions'> & { target: HTMLDivElement | null; endpoint?: MusicEndpoint; inline?: boolean; onClose?(): void; configureLyrics?(config: MusicLyricsWindowConfig): void;
    library?: MusicPreferenceStore
    discover?: WorldlineBoxMusicApi['discover']
    loadDetails?: WorldlineBoxMusicApi['details']
    loadCatalog: (playlistId: string, signal: AbortSignal, refresh?: boolean) => Promise<NeteasePlaylistCatalog>
    resolveStream: (
      playlistId: string,
      trackId: string,
      signal: AbortSignal,
    ) => Promise<NeteaseTrackStream>
    loadLyrics: (
      playlistId: string,
      trackId: string,
      signal: AbortSignal,
    ) => Promise<NeteaseTrackLyrics>
  }

type CatalogState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly catalog: NeteasePlaylistCatalog }
  | { readonly phase: 'error'; readonly message: string }

type LyricsState =
  | { readonly phase: 'idle' | 'loading' }
  | { readonly phase: 'ready'; readonly lines: readonly NeteaseLyricLine[] }
  | { readonly phase: 'error'; readonly message: string }

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}

export function formatPlaybackTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const whole = Math.floor(seconds)
  return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, '0')}`
}

/** Find the final lyric timestamp at or before the current playback position. */
export function findActiveLyricIndex(
  lines: readonly NeteaseLyricLine[],
  currentTimeSeconds: number,
): number {
  const target = Math.max(0, currentTimeSeconds * 1_000)
  let low = 0
  let high = lines.length - 1
  let active = -1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const line = lines[middle]
    if (line !== undefined && line.timeMs <= target) {
      active = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return active
}

function trackArtists(track: NeteasePlaylistTrack | undefined): string {
  if (track === undefined) return '网易云音乐'
  return track.artists.length > 0 ? track.artists.join(' / ') : track.album || '未知作者'
}

/** Persistent custom player for every song exposed by the built-in public playlist. */
export function NeteaseMusic({
  target,
  useStore,
  actions,
  loadCatalog,
  discover,
  library,
  loadDetails,
  resolveStream,
  loadLyrics,
  endpoint,
  inline = false,
  onClose,
  configureLyrics,
}: NeteaseMusicProps) {
  const autoPlay = useStore(state => state.autoPlay)
  const desktopLyricsVisible = useStore(state => state.desktopLyricsVisible)
  const storedTrackId = useStore(state => state.trackId)
  const storedPosition = useStore(state => state.positionSeconds ?? 0)
  const storedVolume = useStore(state => state.volume ?? 0.8)
  const playbackMode = useStore(state => state.playbackMode ?? 'list')
  const playlistId = useStore(state => state.playlistId ?? DEFAULT_PLAYLIST_ID)
  const storedPlaylists = useStore(state => state.playlists)
  const playlists = useMemo(
    () => resolveNeteasePlaylists({ playlists: storedPlaylists }),
    [storedPlaylists],
  )
  const managedPlaylist = playlists.find(item => item.id === playlistId)
  const localTrackIds = managedPlaylist && 'trackIds' in managedPlaylist ? managedPlaylist.trackIds : undefined
  const localIds = localTrackIds?.join(',')
  const [catalogRevision, setCatalogRevision] = useState(0)
  const [catalogState, setCatalogState] = useState<CatalogState>({ phase: 'loading' })
  const [streamSource, setStreamSource] = useState<{ playlistId: string; trackId: string; url: string }>()
  const [streamError, setStreamError] = useState<string>()
  const [retry, setRetry] = useState(0)
  const [skipped, setSkipped] = useState<string>()
  const [dismissed, setDismissed] = useState<string>()
  const explicitTrack = useRef<string | undefined>(undefined)
  const [playing, setPlaying] = useState(false)
  const [playWhenReady, setPlayWhenReady] = useState(autoPlay)
  const [currentTime, setCurrentTime] = useState(storedPosition)
  const [duration, setDuration] = useState(0)
  const [query, setQuery] = useState('')
  const [lyricsOpen, setLyricsOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(!inline)
  const [sharedQueue, setSharedQueue] = useState<{ card: MusicShare; tracks: MusicQueuedTrack[]; coverUrl: string }>()
  const reportLyricsError = useCallback((error: unknown) => setStreamError(messageOf(error)), [setStreamError])
  const floating = useFloatingLyrics({
    restore: !inline && desktopLyricsVisible, rememberVisibility: actions.setDesktopLyricsVisible,
    reportError: reportLyricsError, configure: configureLyrics,
  })
  const [lyricsState, setLyricsState] = useState<LyricsState>({ phase: 'idle' })
  const [autoSkipTrackId, setAutoSkipTrackId] = useState<string>()
  const audio = useRef<HTMLAudioElement>(null)
  const activeLyric = useRef<HTMLButtonElement>(null)
  const [section, setSection] = useState<'tracks' | 'discover' | 'library'>('tracks')
  const [selection, setSelection] = useState<{ ids: string[]; label: string }>()
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])
  const showTracks = () => { setSection('tracks'); setLyricsOpen(false); setQuery('') }
  const collect = (ids: string[], label: string) => setSelection({ ids, label })
  const restoredTrack = useRef<string | undefined>(undefined)
  const suppressNextPauseSave = useRef(false)
  const lastProgressWrite = useRef(0)
  const failedTracks = useRef(new Set<string>())

  useLayoutEffect(() => {
    const player = audio.current
    return () => { player?.pause() }
  }, [])

  const refreshRequested = useRef(false)
  const refreshCatalog = () => {
    refreshRequested.current = true
    setCatalogRevision(value => value + 1)
    if (streamError) setRetry(value => value + 1)
  }
  useEffect(() => {
    if (inline) return;
    const controller = new AbortController()
    // Reordering/adding songs must not reset a playing audio element.
    setCatalogState(previous => previous.phase === 'ready' && previous.catalog.id === playlistId ? previous : { phase: 'loading' })
    const refresh = refreshRequested.current
    refreshRequested.current = false
    void loadCatalog(playlistId, controller.signal, refresh).then(
      (catalog) => { if (!controller.signal.aborted) setCatalogState({ phase: 'ready', catalog }) },
      (reason: unknown) => {
        if (!controller.signal.aborted) setCatalogState({ phase: 'error', message: messageOf(reason) })
      },
    )
    return () => { controller.abort() }
  }, [catalogRevision, inline, loadCatalog, playlistId, localIds])

  useEffect(() => {
    suppressNextPauseSave.current = audio.current !== null && !audio.current.paused
    if (audio.current && !audio.current.paused) audio.current.pause()
    restoredTrack.current = undefined
    setCurrentTime(0)
    setQuery('')
    setSkipped(undefined)
    setPlaying(false)
    setDuration(0)
    setStreamSource(undefined)
    setStreamError(undefined)
    setAutoSkipTrackId(undefined)
    failedTracks.current.clear()
  }, [playlistId])

  const catalog = catalogState.phase === 'ready' && catalogState.catalog.id === playlistId ? catalogState.catalog : undefined
  const tracks = useMemo(() => sharedQueue?.tracks ?? catalog?.tracks ?? [], [catalog, sharedQueue])
  const currentTrackId = localTrackIds
    ? storedTrackId && localTrackIds.includes(storedTrackId) ? storedTrackId : localTrackIds[0] ?? ''
    : tracks.some(track => track.id === storedTrackId) ? storedTrackId! : tracks[0]?.id ?? ''

  useEffect(() => {
    if (currentTrackId && storedTrackId !== currentTrackId) actions.initializeTrack(playlistId, storedTrackId, currentTrackId)
  }, [actions, currentTrackId, playlistId, storedTrackId])

  const currentIndex = tracks.findIndex(track => track.id === currentTrackId)
  const currentTrack = currentIndex < 0 ? undefined : tracks[currentIndex]
  const trackPlaylistId = sharedQueue?.tracks[currentIndex]?.playlistId ?? playlistId;
  const source = streamSource?.playlistId === trackPlaylistId && streamSource?.trackId === currentTrack?.id ? streamSource?.url : undefined;

  const emptyLocal = localIds === ''
  const songTitle = currentTrack?.name
  const access = currentTrack?.access
  const songId = currentTrack?.id
  const handleFailure = useCallback((explanation: string, restricted = false) => {
    if (!songId) return
    setStreamError('《' + songTitle + '》' + explanation)
    setDismissed(undefined)
    setStreamSource(undefined)
    setPlaying(false)
    if (restricted) failedTracks.current.add(songId)
    // A direct request should never silently turn into a different song.
    if (restricted && explicitTrack.current !== songId) setAutoSkipTrackId(songId)
    else { setAutoSkipTrackId(undefined); setPlayWhenReady(false) }
  }, [songId, songTitle, setStreamError, setDismissed, setStreamSource, setPlaying, setAutoSkipTrackId, setPlayWhenReady])
  const durationMs = currentTrack?.durationMs
  useEffect(() => {
    if (!songId) {
      restoredTrack.current = undefined
      setStreamSource(undefined)
      setStreamError(undefined)
      setAutoSkipTrackId(undefined)
      setCurrentTime(0)
      setDuration(0)
      setPlaying(false)
      if (emptyLocal) setPlayWhenReady(false)
      return
    }
    const controller = new AbortController()
    setStreamSource(undefined)
    setStreamError(undefined)
    setDuration((durationMs ?? 0) / 1000)
    void resolveStream(trackPlaylistId, songId, controller.signal).then(
      (stream) => {
        if (!controller.signal.aborted && stream.trackId === songId) setStreamSource({ playlistId: trackPlaylistId, ...stream });
      },
      (reason: unknown) => {
        if (controller.signal.aborted) return
        const restricted = messageOf(reason).includes(NETEASE_RESTRICTED)
        const explanation = !restricted ? NETEASE_NETWORK_ERROR
          : access === 'vip' ? '这首歌需要网易云 VIP 权限，当前无法公开播放。'
            : access === 'paid' ? '这首歌需要购买，当前无法公开播放。' : NETEASE_RESTRICTED
        handleFailure(explanation, restricted)
      },
    )
    return () => { controller.abort() }
  }, [songId, durationMs, access, trackPlaylistId, resolveStream, emptyLocal, retry, handleFailure])

  useEffect(() => {
    if (!songId) {
      setLyricsState({ phase: 'idle' })
      return
    }
    const controller = new AbortController()
    setLyricsState({ phase: 'loading' })
    void loadLyrics(trackPlaylistId, songId, controller.signal).then(
      (lyrics) => {
        if (!controller.signal.aborted) setLyricsState({ phase: 'ready', lines: lyrics.lines })
      },
      (reason: unknown) => {
        if (!controller.signal.aborted) {
          setLyricsState({ phase: 'error', message: messageOf(reason) })
        }
      },
    )
    return () => { controller.abort() }
  }, [songId, loadLyrics, trackPlaylistId])

  const remember = useCallback(() => {
    const player = audio.current
    if (player === null || currentTrackId === '' || restoredTrack.current !== currentTrackId) return
    actions.rememberProgress(currentTrackId, player.currentTime)
    lastProgressWrite.current = Date.now()
  }, [actions, currentTrackId])

  const rememberRef = useRef(remember)
  useLayoutEffect(() => { rememberRef.current = remember }, [remember])
  useEffect(() => {
    const save = (): void => { rememberRef.current() }
    const visibility = (): void => { if (document.visibilityState === 'hidden') save() }
    window.addEventListener('beforeunload', save)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      save()
      window.removeEventListener('beforeunload', save)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [])

  const startAudio = useCallback((player: HTMLAudioElement) => {
    void player.play().catch((error: unknown) => {
      // Switching the source or pausing while the stream loads cancels play().
      if (error instanceof DOMException && error.name === 'NotAllowedError') {
        setPlayWhenReady(false)
        setStreamError('自动播放被阻止，请点击播放按钮继续。')
      }
    })
  }, [setPlayWhenReady, setStreamError])

  const selectTrack = useCallback((trackId: string, keepPlaying = playing, explicit = true) => {
    explicitTrack.current = explicit ? trackId : undefined
    setAutoSkipTrackId(undefined)
    if (explicit) setSkipped(undefined)
    const player = audio.current
    if (trackId === currentTrackId && player?.hasAttribute('src')) {
      player.currentTime = 0
      setPlayWhenReady(keepPlaying)
      if (keepPlaying && player.paused) startAudio(player)
      return
    }
    if (trackId === currentTrackId && !player?.hasAttribute('src')) setRetry(value => value + 1)
    suppressNextPauseSave.current = player !== null && !player.paused
    player?.pause()
    if (player !== null) player.currentTime = 0
    restoredTrack.current = undefined
    setCurrentTime(0)
    setDuration(0)
    setPlayWhenReady(keepPlaying)
    actions.selectTrack(trackId)
  }, [actions, currentTrackId, playing, startAudio, setCurrentTime, setPlayWhenReady, setDuration, setAutoSkipTrackId, setSkipped, setRetry])

  const move = useCallback((offset: number, explicit = true) => {
    if (tracks.length === 0) return
    const sequential = currentIndex < 0 ? 0 : (currentIndex + offset + tracks.length) % tracks.length
    const random = tracks.length < 2
      ? sequential
      : Math.floor(Math.random() * (tracks.length - 1))
    const index = playbackMode === 'shuffle'
      ? random >= currentIndex ? random + 1 : random
      : sequential
    const target = tracks[index]
    if (target !== undefined) selectTrack(target.id, true, explicit)
  }, [currentIndex, playbackMode, selectTrack, tracks])

  const cyclePlaybackMode = useCallback(() => {
    const current = PLAYBACK_MODES.indexOf(playbackMode)
    actions.setPlaybackMode(PLAYBACK_MODES[(current + 1) % PLAYBACK_MODES.length] ?? 'list')
  }, [actions, playbackMode])

  useEffect(() => {
    if (!autoSkipTrackId || autoSkipTrackId !== currentTrackId || currentIndex < 0 || !streamError) return
    if (!playWhenReady || tracks.length < 2) {
      setPlayWhenReady(false)
      setAutoSkipTrackId(undefined)
      return
    }
    const remaining = playbackMode === 'once' ? tracks.length - currentIndex - 1 : tracks.length - 1
    const target = Array.from({ length: remaining }, (_, offset) => (
      tracks[(currentIndex + offset + 1) % tracks.length]
    )).find(track => track !== undefined && !failedTracks.current.has(track.id))
    if (target === undefined) {
      setStreamError(streamError + ' 没有下一首可播放的歌曲。')
      setPlayWhenReady(false)
      setAutoSkipTrackId(undefined)
      return
    }
    const timer = window.setTimeout(() => {
      setSkipped(streamError + ' 已跳过。')
      selectTrack(target.id, true, false)
    }, 2200)
    return () => { window.clearTimeout(timer) }
  }, [autoSkipTrackId, currentIndex, currentTrackId, selectTrack, tracks, playWhenReady, playbackMode, streamError])

  const seekTo = useCallback((seconds: number) => {
    const player = audio.current
    const upper = Number.isFinite(player?.duration) && (player?.duration ?? 0) > 0
      ? player?.duration ?? duration
      : duration
    const next = Math.max(0, Math.min(seconds, Math.max(upper, 0)))
    if (player !== null) player.currentTime = next
    setCurrentTime(next)
    if (currentTrackId !== '') actions.rememberProgress(currentTrackId, next)
  }, [actions, currentTrackId, duration, setCurrentTime])

  const seekBy = useCallback((seconds: number) => {
    seekTo((audio.current?.currentTime ?? currentTime) + seconds)
  }, [currentTime, seekTo])

  const requestPlay = useCallback((requested?: boolean) => {
    const player = audio.current
    if (player === null) return
    const play = requested ?? player.paused
    if (!play) {
      setPlayWhenReady(false)
      player.pause()
      return
    }
    if (streamError && currentTrackId && !player.hasAttribute('src')) {
      selectTrack(currentTrackId, true)
      return
    }
    setPlayWhenReady(true)
    if (player.paused && player.hasAttribute('src')) startAudio(player)
  }, [startAudio, setPlayWhenReady, streamError, currentTrackId, selectTrack])

  // Tool commands can request playback before the stream URL is available.
  // Start as soon as React attaches that URL, including if metadata is cached.
  useEffect(() => {
    const player = audio.current
    if (source && playWhenReady && player?.paused) startAudio(player)
  }, [source, playWhenReady, startAudio])

  const trackIndexes = useMemo(() => new Map(tracks.map((track, index) => [track.id, index])), [tracks])
  const filteredTracks = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase()
    if (needle === '') return tracks
    return tracks.filter(track => `${track.name} ${track.artists.join(' ')} ${track.album}`
      .toLocaleLowerCase().includes(needle))
  }, [query, tracks])
  const lyricLines = useMemo(() => lyricsState.phase === 'ready' ? lyricsState.lines : [], [lyricsState])
  const activeLyricIndex = useMemo(
    () => findActiveLyricIndex(lyricLines, currentTime),
    [currentTime, lyricLines],
  )
  const activeLyricLine = lyricLines[activeLyricIndex]
  const lyricText = activeLyricLine?.text
    ?? (currentTrack ? lyricsState.phase === 'loading' ? '正在加载歌词…' : currentTrack.name : '桌面歌词')
  const playRequests = (ids: string[], replace: boolean) => {
    const replay = playlistId === REQUEST_QUEUE && ids[0] === currentTrackId
    failedTracks.current.clear()
    setSkipped(undefined)
    setAutoSkipTrackId(undefined)
    explicitTrack.current = replace ? undefined : ids[0]
    actions.playRequests(ids, replace)
    if (replay) selectTrack(currentTrackId, true, !replace)
    else setPlayWhenReady(true)
  }
  const runControl = async (control: MusicControl, active: AbortSignal): Promise<Record<string, unknown>> => {
    // The provider owns command/session cancellation. A development Strict Mode
    // effect replay still belongs to the same playback session.
    active.throwIfAborted();
    switch (control.action) {
      case 'refresh':
        refreshCatalog();
        return { accepted: true, playlistId };
      case 'play_queue':
        playRequests(control.trackIds, true);
        return { accepted: true, playlistId: REQUEST_QUEUE, trackId: control.trackIds[0], trackCount: new Set(control.trackIds).size };
      case 'select_playlist': actions.selectPlaylist(control.playlistId); return { selectedPlaylistId: control.playlistId };
      case 'present': {
        if (!inline) throw Error('分享的音乐需要在对话播放器中打开。');
        const { tracks, coverUrl } = await loadMusicQueue(control.card.queue, id => loadCatalog(id, active), active, loadDetails);
        active.throwIfAborted();
        const first = tracks[0];
        if (!first) throw Error('这份播放列表没有可用曲目。');
        failedTracks.current.clear();
        setAutoSkipTrackId(undefined);
        setSharedQueue({ card: control.card, tracks, coverUrl });
        actions.setPlaybackMode(control.card.mode);
        selectTrack(first.id, true, tracks.length === 1);
        return { accepted: true, cardId: control.card.id, trackId: first.id, trackCount: tracks.length,
          mode: control.card.mode, message: '已提交卡片播放，status 可查询实际播放状态。' };
      }
      case 'play': {
        if (inline) {
          if (!sharedQueue) throw Error('请先在消息中选择要播放的音乐。');
          if (control.playlistId && !control.trackId &&
            (sharedQueue.card.queue.kind !== 'playlist' || sharedQueue.card.queue.playlistId !== control.playlistId))
            throw Error('请通过分享音乐在对话中打开新的歌单。');
          if (!control.trackId) { requestPlay(true); return { accepted: true }; }
          const track = sharedQueue.tracks.find(item => item.id === control.trackId && (!control.playlistId || item.playlistId === control.playlistId));
          if (!track) throw Error('这首歌不在当前对话播放列表。');
          selectTrack(track.id, true);
          return { accepted: true, playlistId: track.playlistId, trackId: track.id, trackName: track.name };
        }
        if (control.trackId && !control.playlistId && !tracks.some(item => item.id === control.trackId)) {
          const track = (await loadDetails?.([control.trackId]))?.[0];
          active.throwIfAborted();
          if (!track) throw Error('网易云找不到这首歌。');
          playRequests([track.id], false);
          return { accepted: true, playlistId: REQUEST_QUEUE, trackId: track.id, trackName: track.name };
        }
        const id = control.playlistId ?? playlistId;
        const list = catalog?.id === id && !localTrackIds ? catalog : await loadCatalog(id, active);
        active.throwIfAborted();
        const track = control.trackId ? list.tracks.find(item => item.id === control.trackId)
          : id === playlistId ? list.tracks.find(item => item.id === currentTrackId) ?? list.tracks[0] : list.tracks[0];
        if (!track) throw Error(control.trackId ? '歌曲不属于指定歌单。' : '这个歌单没有可供选择的曲目。');
        if (id === playlistId && control.trackId) selectTrack(track.id, true);
        else if (id === playlistId && track.id === currentTrackId) requestPlay(true);
        else { explicitTrack.current = control.trackId; actions.playTrack(id, track.id); setPlayWhenReady(true); }
        return { accepted: true, playlistId: id, trackId: track.id, trackName: track.name, message: '已提交播放，status 可查询实际播放状态。' };
      }
      case 'pause': requestPlay(false); return { paused: true };
      case 'resume': requestPlay(true); return { accepted: true };
      case 'previous': case 'next':
        if (!tracks.length) throw Error('当前歌单尚无曲目。');
        move(control.action === 'next' ? 1 : -1); return { accepted: true };
      case 'seek':
        if (!currentTrack) throw Error('当前没有歌曲。');
        seekTo(control.seconds); return { accepted: true };
      case 'volume':
        if (audio.current) audio.current.volume = control.volume;
        actions.setVolume(control.volume); return { volume: control.volume };
      case 'mode': actions.setPlaybackMode(control.mode); return { mode: control.mode };
      case 'lyrics':
        if (inline) setLyricsOpen(control.visible); else floating.show(control.visible);
        return { visible: control.visible };
      case 'status': {
        const player = audio.current;
        return {
          playlistId: trackPlaylistId === DIRECT_TRACK ? undefined : trackPlaylistId, playlistName: inline ? sharedQueue?.card.title : managedPlaylist?.name ?? catalog?.name,
          trackCount: inline ? sharedQueue?.tracks.length : catalog?.trackCount,
          cardId: sharedQueue?.card.id, trackId: currentTrack?.id ?? storedTrackId, trackName: currentTrack?.name,
          artists: currentTrack?.artists, positionSeconds: source ? player?.currentTime ?? currentTime : storedPosition,
          durationSeconds: duration,
          playing: !!player && !player.paused && player.readyState >= 2,
          loading: !streamError && ((inline ? !sharedQueue : catalogState.phase === 'loading') ||
            !!currentTrack && (!source || playWhenReady && (player?.readyState ?? 0) < 2)),
          lastSkipped: skipped, autoPlay: inline ? undefined : autoPlay, volume: storedVolume, mode: playbackMode, lyricsVisible: inline ? lyricsOpen : !!floating.target, error: streamError ?? (!inline && catalogState.phase === 'error' ? catalogState.message : undefined),
        };
      }
      default: throw Error('歌单管理尚未就绪。');
    }
  };
  useLayoutEffect(() => endpoint?.register(runControl))

  useEffect(() => {
    if (!lyricsOpen || activeLyricIndex < 0) return
    activeLyric.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [activeLyricIndex, lyricsOpen])

  const onLoadedMetadata = (): void => {
    const player = audio.current
    if (player === null || currentTrack === undefined) return
    player.volume = storedVolume
    setDuration(Number.isFinite(player.duration) ? player.duration : currentTrack.durationMs / 1000)
    if (restoredTrack.current !== currentTrack.id) {
      const resume = storedTrackId === currentTrack.id ? storedPosition : 0
      const safeResume = resume > 0
        && (!Number.isFinite(player.duration) || resume < player.duration - 1)
        ? resume
        : 0
      player.currentTime = safeResume
      setCurrentTime(safeResume)
      restoredTrack.current = currentTrack.id
    }
  }

  const inComputer = inline && !!target?.closest('.bot-os-app[data-app="music"]')
  const inBox = !inline && !!target?.closest('.pc-box-player')
  const credits = [trackArtists(currentTrack), (inComputer || inBox) && currentTrack?.artists.length && currentTrack.album].filter(Boolean).join(' · ')
  const coverUrl = currentTrack?.coverUrl || sharedQueue?.coverUrl || catalog?.coverUrl
  const warning = streamError ? streamError + (autoSkipTrackId ? ' 即将跳过。' : '') : skipped
  const feedback = warning && <div className={css.streamError} role="status" data-error="true">
    <BotIcon name="info" /><span>{warning}</span>
    {streamError && !source && currentTrack && <button type="button" onClick={() => selectTrack(currentTrack.id, true)}>重试</button>}
    {(!streamError || !target) && <button type="button" aria-label="关闭播放提示"
      onClick={() => { setSkipped(undefined); setDismissed(warning) }}><BotIcon name="close" /></button>}
  </div>
  return (
    <>
      {!inline && !target && feedback && dismissed !== warning && createPortal(
        <div className={css.playbackNotice}>{feedback}</div>, document.body)}
      <audio
        ref={audio}
        data-global-music-audio={inline ? undefined : true}
        data-inline-music-audio={inline || undefined}
        src={source}
        preload="metadata"
        onLoadedMetadata={onLoadedMetadata}
        onPlaying={() => { failedTracks.current.clear() }}
        onPlay={() => {
          setAutoSkipTrackId(undefined)
          setPlaying(true)
          setStreamError(undefined)
        }}
        onPause={() => {
          setPlaying(false)
          if (suppressNextPauseSave.current) {
            suppressNextPauseSave.current = false
          } else {
            remember()
          }
        }}
        onEnded={() => {
          if (playbackMode === 'single') {
            seekTo(0)
            setPlayWhenReady(true)
            if (audio.current) startAudio(audio.current)
          } else if (playbackMode === 'once' && currentIndex >= tracks.length - 1) {
            setPlayWhenReady(false)
            setPlaying(false)
          } else {
            move(1, false)
          }
        }}
        onError={({ currentTarget }) => {
          // MediaError reports transport/decoder failures, never account permissions.
          const code = currentTarget.error?.code
          if (!source || !currentTrack || code === 1 || currentTarget.getAttribute('src') !== source) return
          handleFailure(code === 2 ? '音频传输中断，请检查网络后重试。'
            : code === 3 ? '音频解码失败，请重试。' : '音频加载失败，请重试。')
        }}
        onTimeUpdate={(event) => {
          const next = event.currentTarget.currentTime
          setCurrentTime(next)
          if (Date.now() - lastProgressWrite.current >= PROGRESS_WRITE_INTERVAL_MS) remember()
        }}
      />
      {!inline && floating.target ? <FloatingLyrics target={floating.target} text={lyricText} translation={activeLyricLine?.translatedText}
        layout={floating.layout} captions={floating.captions} change={floating.setLayout} close={() => floating.show(false)}
        playing={playing} canPlay={currentTrack !== undefined && source !== undefined} canSkip={tracks.length > 0}
        togglePlayback={() => requestPlay()} skip={move} /> : null}
      {target ? createPortal(<div className={`${css.root} ${inline ? css.inline : css.settingsRoot}${inComputer ? ` ${css.computer}` : ''}`} data-expanded={inComputer ? queueOpen || lyricsOpen : undefined}>
      <section
        id={inline ? undefined : 'worldline-netease-music-panel'}
        className={css.panel}
        data-browsing={!inline && section !== 'tracks' && !lyricsOpen || undefined}
        data-inline-player={inline || undefined}
        aria-label={inline ? '对话音乐播放器' : '网易云音乐歌单播放器'}
      >
        {!inline && <header className={css.header}>
          <MusicCover key={catalogRevision} url={catalog?.coverUrl} title={catalog?.name} kind="playlist" compact />
          <div>
            <div className={css.playlistSwitcher}>
              <label className={css.playlistSelect} title={managedPlaylist?.description || undefined}><select
                aria-label="切换网易云歌单"
                value={playlistId}
                onChange={(event) => { actions.selectPlaylist(event.currentTarget.value); showTracks() }}
              >
                {playlists.map(playlist => <option key={playlist.id} value={playlist.id}>
                  {playlist.name}
                </option>)}
                {!managedPlaylist && <option value={playlistId}>{catalog?.name ?? playlistId}</option>}
              </select><BotIcon name="chevron-down" /></label>
              <small>{catalog === undefined
                ? catalogState.phase === 'error' ? '读取失败' : '正在读取歌单…'
                : `${String(tracks.length)} 首${catalog.stale ? ' · 缓存' : tracks.length < catalog.trackCount ? ' · 部分曲目' : localIds !== undefined ? ' · 本地歌单' : ' · 网易云'}`}</small>
            </div>
          </div>
          <div className={css.playlistTools}>
              <button type="button" aria-label="管理歌单" title="管理歌单" onClick={() => {
                setLyricsOpen(false); setSection('library')
              }}><BotIcon name="settings" /></button>
              <button type="button" aria-label="刷新歌单" title="刷新歌单" onClick={refreshCatalog}><BotIcon name="replay" /></button>
          </div>
        </header>}

        {inBox && catalog && <PlaylistDetails key={catalog.id} catalog={catalog} saved={managedPlaylist} current={currentTrackId}/>}
        {!inline && catalogState.phase === 'error' ? <div className={css.loadState} role="alert">
          <strong>歌单加载失败</strong><span>{catalogState.message}</span>
          <button type="button" onClick={refreshCatalog}>
            重新加载
          </button>
        </div> : <>
          <div className={css.playerDeck}>
          {inComputer && coverUrl && <img className={css.ambience} src={coverUrl} alt="" referrerPolicy="no-referrer" />}
          <div className={css.nowPlaying}>
            <MusicCover key={catalogRevision} url={coverUrl} title={currentTrack?.name} kind="current-track" />
            <div className={css.trackInfo}>
              {(!inline || inComputer) && <small className={css.playbackStatus} data-playing={playing || undefined}>
                {inComputer && playing && <span className={css.equalizer} aria-hidden="true"><i/><i/><i/><i/></span>}
                {streamError && !source ? '无法播放' : playing ? '正在播放' : currentTrack && !source ? '正在加载音频' : currentTrack ? '已暂停' : ''}
              </small>}
              {inline && sharedQueue && sharedQueue.card.title !== currentTrack?.name && <small className={css.sharedTitle} title={sharedQueue.card.title}>{sharedQueue.card.title}</small>}
              <strong title={currentTrack?.name}>{currentTrack?.name ?? (inline ? '正在加载音乐…' : catalog ? '歌单中暂无曲目' : '正在加载歌单')}</strong>
              <span title={credits}>{currentTrack?.access && (inComputer || inBox) && <b className={css.access}>{currentTrack.access==='vip'?'VIP':'付费'}</b>}{credits}</span>
              {(inComputer || inBox) && !lyricsOpen && activeLyricLine && <small className={css.currentLine} title={activeLyricLine.text}>{activeLyricLine.text}</small>}
              <input
                className={css.progress}
                type="range"
                aria-label="播放进度"
                min="0"
                max={Math.max(duration, 1)}
                step="0.1"
                value={Math.min(currentTime, Math.max(duration, 1))}
                style={{ '--filled': `${Math.min(100, currentTime / Math.max(duration, 1) * 100)}%` } as CSSProperties}
                disabled={currentTrack === undefined}
                onChange={(event) => {
                  seekTo(Number(event.currentTarget.value))
                }}
              />
              <div className={css.timeRow}>
                <span>{formatPlaybackTime(currentTime)}</span>
                <span>{formatPlaybackTime(duration)}</span>
              </div>
            </div>
            {inline && <button type="button" className={css.finish} aria-label="关闭对话音乐播放器" title="收起播放器" onClick={onClose}><BotIcon name="close" /></button>}
          </div>
          <div className={css.controls}>
            <div className={css.utilityControls}>
            <button
              type="button"
              className={css.lyricsToggle}
              aria-label={lyricsOpen ? '关闭滚动歌词' : '打开滚动歌词'}
              data-active={lyricsOpen || undefined}
              disabled={currentTrack === undefined}
              onClick={() => { setLyricsOpen(value => !value) }}
              title={lyricsOpen ? '关闭滚动歌词' : '打开滚动歌词'}
              aria-pressed={lyricsOpen}
            ><BotIcon name={inline ? 'lyrics' : 'list'} />{!inline && <span>歌词</span>}</button>
            {inline ? <button type="button" aria-label="切换播放列表" aria-expanded={queueOpen && !lyricsOpen}
              title="播放列表" onClick={() => { setLyricsOpen(false); setQueueOpen(value => lyricsOpen || !value); }}><BotIcon name="list" /></button>
              : <button type="button" className={css.floatingToggle} aria-label={floating.target ? '关闭桌面歌词' : '打开桌面歌词'}
                aria-pressed={!!floating.target} title="桌面歌词" data-active={floating.target ? true : undefined}
                onClick={() => { try { floating.show(!floating.target); } catch (error) { setStreamError(messageOf(error)); } }}><BotIcon name="screen" /><span>桌面歌词</span></button>}
            {inline && library && currentTrack && <button type="button" aria-label="把当前歌曲加入歌单" title="加入本地歌单"
              onClick={() => collect([currentTrack.id], currentTrack.name)}><BotIcon name="plus" /></button>}
            <button
              type="button"
              className={css.modeToggle}
              aria-label={`播放模式：${PLAYBACK_MODE_LABELS[playbackMode]}`}
              title={`播放模式：${PLAYBACK_MODE_LABELS[playbackMode]}`}
              data-mode={playbackMode}
              onClick={cyclePlaybackMode}
            >{PLAYBACK_MODE_MARKS[playbackMode]}</button>
            </div>
            <div className={css.transport}>
            <button
              type="button"
              aria-label="上一首"
              disabled={tracks.length === 0}
              onClick={() => { move(-1) }}
            ><BotIcon name="skip-back" /></button>
            <button
              type="button"
              aria-label="快退 10 秒"
              disabled={currentTrack === undefined}
              onClick={() => { seekBy(-10) }}
            >−10</button>
            <button
              type="button"
              className={css.play}
              aria-label={playing ? '暂停' : '播放'}
              disabled={currentTrack === undefined || source === undefined}
              onClick={() => requestPlay()}
            ><BotIcon name={playing ? 'pause' : 'play'} /></button>
            <button
              type="button"
              aria-label="快进 10 秒"
              disabled={currentTrack === undefined}
              onClick={() => { seekBy(10) }}
            >+10</button>
            <button
              type="button"
              aria-label="下一首"
              disabled={tracks.length === 0}
              onClick={() => { move(1) }}
            ><BotIcon name="skip-forward" /></button>
            </div>
            <label className={css.volume}>
              <BotIcon name={storedVolume === 0 ? 'volume-off' : 'volume'} />
              <input
                type="range"
                aria-label="音量"
                min="0"
                max="1"
                step="0.05"
                value={storedVolume}
                style={{ '--filled': `${storedVolume * 100}%` } as CSSProperties}
                onChange={(event) => {
                  const next = Number(event.currentTarget.value)
                  if (audio.current !== null) audio.current.volume = next
                  actions.setVolume(next)
                }}
              />
            </label>
          </div>
          {feedback}
          </div>
        </>}
        {!inline && <div className={css.libraryTabs} role="group" aria-label="音乐库">
          <button type="button" aria-pressed={section === 'tracks' && !lyricsOpen} onClick={showTracks}>
            <BotIcon name="list" />当前歌单</button>
          <button type="button" aria-pressed={section === 'discover' && !lyricsOpen}
            onClick={() => { setLyricsOpen(false); setSection('discover') }}><BotIcon name="search" />网易云搜索</button>
          <button type="button" aria-pressed={section === 'library' && !lyricsOpen}
            onClick={() => { setLyricsOpen(false); setSection('library') }}><BotIcon name="folder" />我的歌单</button>
          {section === 'tracks' && !lyricsOpen && <label className={css.trackSearch}><BotIcon name="search" />
            <input value={query} aria-label="搜索歌单" placeholder="筛选当前歌单" onChange={event => setQuery(event.currentTarget.value)} />
          </label>}
        </div>}
        {notice && <div role="status" className={css.notice}>{notice}</div>}
        {!inline && discover && <div hidden={section !== 'discover' || lyricsOpen}>
          <MusicDiscoveryPanel discover={discover} catalog={loadCatalog} currentTrackId={currentTrackId} playlists={playlists}
            actions={actions} play={playRequests} collect={collect}
            playPlaylist={(id, first) => {
              explicitTrack.current = undefined
              if (playlistId === id) selectTrack(first, true, false)
              else { actions.playTrack(id, first); setPlayWhenReady(true) }
            }} />
        </div>}
        {section === 'library' && !lyricsOpen && <PlaylistSettingsRow useStore={useStore} actions={actions} showTracks={showTracks} />}
        {selection && <CollectTracks {...selection} useStore={library?.useStore ?? useStore} actions={library?.actions ?? actions}
          close={message => { setSelection(undefined); setNotice(message ?? '') }} />}
        {lyricsOpen ? <>
            <div className={css.listHeader}>
              <strong>滚动歌词 <span>{currentTrack?.name ?? ''}</span></strong>
              <button type="button" onClick={() => { setLyricsOpen(false) }}>返回歌单</button>
            </div>
            <div className={css.lyrics} aria-label="滚动歌词" aria-live="off">
              {lyricsState.phase === 'loading' || lyricsState.phase === 'idle'
                ? <p className={css.lyricState}>正在加载歌词…</p>
                : lyricsState.phase === 'error'
                  ? <p className={css.lyricState}>歌词加载失败：{lyricsState.message}</p>
                  : lyricLines.length === 0
                    ? <p className={css.lyricState}>这首歌暂无滚动歌词</p>
                    : lyricLines.map((line, index) => <button
                      key={`${String(line.timeMs)}-${String(index)}`}
                      ref={index === activeLyricIndex ? activeLyric : undefined}
                      type="button"
                      aria-current={index === activeLyricIndex ? 'true' : undefined}
                      onClick={() => { seekTo(line.timeMs / 1_000) }}
                    >
                      <span>{line.text}</span>
                      {line.translatedText === undefined
                        ? null
                        : <small>{line.translatedText}</small>}
                    </button>)}
            </div>
          </> : queueOpen && section === 'tracks' ? <>
            {inline && <div className={css.listHeader}>
              <strong>全部歌曲 <span>{String(tracks.length)}</span></strong>
              <label className={css.trackSearch}><BotIcon name="search" /><input
                value={query}
                aria-label="搜索歌单"
                placeholder="搜索歌曲"
                onChange={(event) => { setQuery(event.currentTarget.value) }}
              /></label>
            </div>}
            <ol className={css.trackList} aria-label="完整歌单">
              {!inline && !tracks.length && catalog && <li className={css.searchNotice}>歌单中暂无曲目，去「网易云搜索」添加歌曲</li>}
              {query.trim() && !filteredTracks.length && <li className={css.searchNotice}>未找到匹配的歌曲</li>}
              {filteredTracks.map(track => <li
                key={track.id}
                data-current={track.id === currentTrackId || undefined}
              >
                <button type="button" onClick={() => { selectTrack(track.id, true) }}>
                  <span className={css.index}>{track.id === currentTrackId ? <BotIcon name={playing ? 'volume' : 'play'} /> : String((trackIndexes.get(track.id) ?? 0) + 1)}</span>
                  <MusicCover key={catalogRevision} url={track.coverUrl} title={track.name} kind="queue-track" compact />
                  <span className={css.trackText}>
                    <strong>{track.name}</strong><small>{track.access && <span className={css.access}>{track.access === 'vip' ? 'VIP' : '付费'}</span>}{trackArtists(track)}{(inBox || inComputer) && track.artists.length>0 && track.album ? ' · '+track.album : ''}</small>
                  </span>
                  <span className={css.trackDuration}>{formatPlaybackTime(track.durationMs / 1000)}</span>
                </button>
                {!inline && <button className={css.iconAction} type="button" aria-label={'加入歌单 ' + track.name} title="加入歌单"
                  onClick={() => collect([track.id], track.name)}><BotIcon name="plus" /></button>}
                {localIds !== undefined && <>
                  {[-1, 1].map(step => {
                    const index = (trackIndexes.get(track.id) ?? 0) + step
                    const label = step === -1 ? '上移' : '下移'
                    return <button className={css.iconAction} type="button" key={step} title={label} aria-label={label + ' ' + track.name}
                      disabled={index < 0 || index >= tracks.length} onClick={() => actions.moveTrack(playlistId, track.id, index)}>
                      <span style={{ transform: step === 1 ? 'rotate(180deg)' : undefined }}><BotIcon name="arrow" /></span>
                    </button>
                  })}
                  <button className={css.iconAction} type="button" title="从歌单移除" aria-label={'移除 ' + track.name}
                    onClick={() => actions.changeTracks(playlistId, [track.id], false)}><BotIcon name="close" /></button>
                </>}
              </li>)}
            </ol>
          </> : null}

        {!inline && <footer className={css.footer}>
          <label className={css.autoPlay}>
            <input
              type="checkbox"
              checked={autoPlay}
              onChange={(event) => { actions.setAutoPlay(event.currentTarget.checked) }}
            />
            <strong>启动时自动播放</strong>
          </label>
          {(localIds === undefined || currentTrack) && <a
            href={localIds === undefined ? `https://music.163.com/#/playlist?id=${playlistId}` : `https://music.163.com/#/song?id=${currentTrackId}`}
            target="_blank"
            rel="noreferrer"
          >在网易云中打开 <BotIcon name="external" /></a>}
        </footer>}
      </section>
    </div>, target) : null}
    </>
  )
}
