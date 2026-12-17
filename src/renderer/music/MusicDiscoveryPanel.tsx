import { useEffect, useRef, useState } from 'react'
import type { MusicDiscovery, MusicResults, MusicSearchItem, MusicSearchKind, NeteasePlaylistTrack, SavedNeteasePlaylist, WorldlineBoxMusicApi } from '../../shared/music'
import { BotIcon } from '../companion-bot/BotIcon'
import type { MusicPreferenceStore } from './store'
import { MusicCover } from './MusicCover'
import css from './NeteaseMusic.module.css'

const kinds = { songs: '单曲', artists: '歌手', albums: '专辑', playlists: '歌单' }
const pageSize = 20
type Detail = { kind: Exclude<MusicSearchKind, 'songs'>; item: MusicSearchItem }
type SearchPage = { query: string; kind: MusicSearchKind; offset: number; detail?: Detail }
type Props = {
  discover: WorldlineBoxMusicApi['discover']
  catalog: (id: string, signal: AbortSignal) => ReturnType<WorldlineBoxMusicApi['catalog']>
  playlists: SavedNeteasePlaylist[]
  actions: MusicPreferenceStore['actions']
  play: (ids: string[], replace: boolean) => void
  playPlaylist: (id: string, firstId: string) => void
  collect: (ids: string[], label: string) => void
  currentTrackId: string
}

function summary(item: MusicSearchItem) {
  return [item.creator, item.trackCount !== undefined && item.trackCount + ' 首歌曲',
    item.albumCount !== undefined && item.albumCount + ' 张专辑'].filter(Boolean).join(' · ')
}

export function MusicDiscoveryPanel({ discover, catalog, playlists, actions, play, playPlaylist, collect, currentTrackId }: Props) {
  const [query, setQuery] = useState('')
  const [page, setPage] = useState<SearchPage>({ query: '', kind: 'songs', offset: 0 })
  const [results, setResults] = useState<MusicResults>()
  const [firstTrackId, setFirstTrackId] = useState('')
  const [parent, setParent] = useState<{ page: SearchPage; results: MusicResults }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => request.current?.abort(), [])
  const { kind, offset, detail } = page
  const saved = detail?.kind === 'playlists' && playlists.some(item => item.id === detail.item.id)

  const load = async (next: SearchPage) => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setPage(next)
    setResults(undefined)
    setError('')
    setBusy(!!next.query)
    if (!next.query) return
    const { detail, offset } = next
    const pagination = { offset, limit: pageSize }
    try {
      let result: MusicResults
      if (detail?.kind === 'playlists') {
        const list = await catalog(detail.item.id, signal)
        if (signal.aborted) return
        setFirstTrackId(list.tracks[0]?.id ?? '')
        result = { kind: 'songs', items: list.tracks.slice(offset, offset + pageSize), total: list.tracks.length,
          nextOffset: offset + pageSize < list.tracks.length ? offset + pageSize : null }
      } else {
        const input: MusicDiscovery = !detail
          ? { action: 'search', query: next.query, kind: next.kind, ...pagination }
          : detail.kind === 'artists' ? { action: 'artist_tracks', artistId: detail.item.id, ...pagination }
            : { action: 'album_tracks', albumId: detail.item.id, ...pagination }
        result = await discover(input)
      }
      if (!signal.aborted) setResults(result)
    } catch (reason) {
      if (!signal.aborted) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  const search = (kind: MusicSearchKind) => {
    setParent(undefined)
    void load({ kind, query: query.trim(), offset: 0 })
  }
  const back = () => {
    if (!parent) return
    request.current?.abort()
    setPage(parent.page)
    setResults(parent.results)
    setBusy(false)
    setParent(undefined)
    setError('')
  }
  const attempt = (action: () => void) => {
    setError('')
    try { action() } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  const songs = results?.kind === 'songs' ? results.items : []
  const ids = songs.map(track => track.id)
  const playSong = (track: NeteasePlaylistTrack) => attempt(() => play([track.id], false))
  return <div className={css.discovery}>
    <form className={css.searchForm} onSubmit={event => { event.preventDefault(); search(kind) }}>
      <label className={css.trackSearch}><BotIcon name="search" />
        <input type="search" aria-label="搜索网易云音乐" placeholder="搜索网易云的歌曲、歌手、专辑或歌单"
          maxLength={200} value={query} onChange={event => setQuery(event.currentTarget.value)} />
      </label>
      <button type="submit" disabled={!query.trim() || busy && query.trim() === page.query}>搜索</button>
    </form>
    <div className={css.categories} role="group" aria-label="搜索类型">
      {(Object.keys(kinds) as MusicSearchKind[]).map(key => <button key={key} type="button"
        aria-pressed={kind === key} onClick={() => search(key)}>{kinds[key]}</button>)}
    </div>
    {(detail || results?.items.length) ? <div className={css.resultBar}>
      {detail && <button type="button" onClick={back} aria-label="返回搜索结果"><BotIcon name="arrow-left" /></button>}
      <strong title={detail?.item.name ?? page.query}>{detail?.item.name ?? page.query}</strong>
      {results && <small>{results.total} {results.kind === 'songs' ? '首' : '项'}</small>}
      {detail?.kind === 'playlists' && <button type="button" disabled={saved || !songs.length}
        onClick={() => attempt(() => actions.savePlaylist(detail.item.name.slice(0, 40), detail.item.id, '', false))}>
        {saved ? '已保存' : '保存歌单'}</button>}
      {songs.length > 0 && <>
        <button type="button" onClick={() => attempt(() => detail?.kind === 'playlists'
          ? playPlaylist(detail.item.id, firstTrackId) : play(ids, true))}>
          <BotIcon name="play" />{detail?.kind === 'playlists' ? '播放歌单' : '播放本页'}</button>
        <button type="button" onClick={() => collect(ids, '本页 ' + ids.length + ' 首歌曲')}>收录本页</button>
      </>}
    </div> : null}
    {error && <div role="alert" className={css.searchNotice}>{error}
      {!results && <button type="button" onClick={() => void load(page)}>重试</button>}</div>}
    {busy && <div role="status" className={css.searchNotice}>正在读取网易云音乐…</div>}
    {!busy && !error && !results?.items.length && <div className={css.searchNotice}>
      {page.query ? '没有找到匹配的内容' : '直接点播歌曲，或打开歌手、专辑和歌单查看曲目'}
    </div>}
    {results && results.items.length > 0 && <>
      <ol className={css.trackList} aria-label="网易云搜索结果">
        {results.kind === 'songs' ? songs.map(track => <li key={track.id} data-current={currentTrackId === track.id || undefined}>
          <button type="button" aria-label={'点播 ' + track.name} onClick={() => playSong(track)}>
            <MusicCover kind="result" url={track.coverUrl} title={track.name} compact />
            <span className={css.trackText}><strong>{track.name}</strong>
              <small>{track.access && <span className={css.access}>{track.access === 'vip' ? 'VIP' : '付费'}</span>}{[track.artists.join(' / '), track.album].filter(Boolean).join(' · ')}</small></span>
            <BotIcon name="play" />
          </button>
          <button className={css.iconAction} type="button" title="加入歌单" aria-label={'加入歌单 ' + track.name}
            onClick={() => collect([track.id], track.name)}><BotIcon name="plus" /></button>
        </li>) : results.items.map(item => <li key={item.id}>
          <button type="button" aria-label={'查看' + kinds[results.kind] + ' ' + item.name} onClick={() => {
            setParent({ page, results })
            void load({ ...page, offset: 0, detail: { kind: results.kind, item } })
          }}>
            <MusicCover kind={results.kind} url={item.coverUrl} title={item.name} compact />
            <span className={css.trackText}><strong>{item.name}</strong><small>{summary(item)}</small></span>
            <BotIcon name="chevron-right" />
          </button>
        </li>)}
      </ol>
      {(offset > 0 || results.nextOffset !== null) && <div className={css.pager}>
        <button type="button" disabled={!offset} onClick={() => void load({ ...page, offset: Math.max(0, offset - pageSize) })}>上一页</button>
        <span>第 {Math.floor(offset / pageSize) + 1} 页</span>
        <button type="button" disabled={results.nextOffset === null} onClick={() => void load({ ...page, offset: results.nextOffset! })}>下一页</button>
      </div>}
    </>}
  </div>
}
