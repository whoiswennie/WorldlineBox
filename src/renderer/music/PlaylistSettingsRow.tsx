// Adapted from worldline-harness (MIT); see THIRD_PARTY_NOTICES.md.
import { useLayoutEffect, useRef, useState } from 'react'
import { REQUEST_QUEUE, DEFAULT_NETEASE_PLAYLIST_ID, type SavedNeteasePlaylist } from '../../shared/music'
import { resolveNeteasePlaylists, type MusicPreferenceStore } from './store'
import css from './NeteaseMusic.module.css'

type LibraryProps = Pick<MusicPreferenceStore, 'useStore' | 'actions'>

export function PlaylistSettingsRow({ useStore, actions, showTracks }:
  LibraryProps & { showTracks: () => void }) {
  const playlistId = useStore(state => state.playlistId)
  const stored = useStore(state => state.playlists)
  const playlists = resolveNeteasePlaylists({ playlists: stored })
  const [local, setLocal] = useState(true)
  const [name, setName] = useState('')
  const [id, setId] = useState('')
  const [description, setDescription] = useState('')
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState('')
  const reset = (local: boolean, list?: SavedNeteasePlaylist) => {
    setLocal(local); setEditing(!!list); setId(list?.id ?? ''); setName(list?.name ?? '')
    setDescription(list?.description ?? ''); setDeleting('')
  }
  const validId = /^[1-9]\d{0,19}$/u.test(id) && id !== DEFAULT_NETEASE_PLAYLIST_ID
  const full = stored.filter(item => item.id !== REQUEST_QUEUE).length >= 100
  const exists = stored.some(item => item.id === id)
  const canSave = name.trim() && (local || validId) && (!full || exists) && (!editing || exists)
  return <section className={css.playlistSettings} aria-label="网易云音乐歌单管理">
    <div className={css.playlistActions}>
      <button type="button" aria-pressed={local} onClick={() => reset(true)}>新建本地歌单</button>
      <button type="button" aria-pressed={!local} onClick={() => reset(false)}>导入网易云歌单</button>
      <button type="button" className={css.restorePlaylist} disabled={playlistId === DEFAULT_NETEASE_PLAYLIST_ID}
        onClick={actions.restoreDefaultPlaylist}>恢复默认</button>
    </div>
    <form className={css.playlistCreator} onSubmit={event => {
      event.preventDefault()
      if (!canSave) return
      if (!local) actions.savePlaylist(name.trim(), id, description, !editing)
      else if (editing) actions.editPlaylist(id, name.trim(), description)
      else actions.createPlaylist(name.trim(), description)
      reset(local)
    }}>
      <label><span>名称</span><input value={name} maxLength={40} aria-label="歌单名称" placeholder="例如，学习音乐"
        onChange={event => setName(event.currentTarget.value)} /></label>
      {!local && <label><span>歌单 ID</span><input value={id} inputMode="numeric" aria-label="网易云歌单 ID"
        placeholder="输入数字 ID" readOnly={editing} aria-invalid={!validId && !!id} onChange={event => setId(event.currentTarget.value.trim())} /></label>}
      <label className={css.playlistDescription}><span>简介</span>
        <input value={description} maxLength={500} aria-label="歌单简介" placeholder="可选" onChange={event => setDescription(event.currentTarget.value)} />
      </label>
      {editing && <button type="button" onClick={() => reset(local)}>取消</button>}
      <button type="submit" disabled={!canSave}>{editing ? '保存修改' : local ? '创建歌单' : '保存并切换'}</button>
    </form>
    {full && <p className={css.searchNotice}>已保存 100 份歌单，请整理后再添加。</p>}
    <div className={css.savedPlaylists} role="list" aria-label="已保存的歌单">
      {playlists.map(list => {
        const builtIn = list.id === DEFAULT_NETEASE_PLAYLIST_ID
        const active = list.id === playlistId
        return <article className={css.savedPlaylist} data-active={active || undefined} role="listitem" key={list.id}>
          <div>
            <strong>{list.name}</strong>
            <span>{'trackIds' in list ? list.trackIds.length + ' 首' : list.id}</span>
            {list.description && <p>{list.description}</p>}
          </div>
          <small>{builtIn ? '内置' : list.id === REQUEST_QUEUE ? '点播' : 'trackIds' in list ? '本地' : '网易云'}</small>
          <button type="button" aria-label={'切换到歌单 ' + list.name}
            onClick={() => { actions.selectPlaylist(list.id); showTracks() }}>{active ? '查看' : '切换'}</button>
          {!builtIn && list.id !== REQUEST_QUEUE && <button type="button" aria-label={'编辑歌单 ' + list.name}
            onClick={() => reset('trackIds' in list, list)}>编辑</button>}
          {!builtIn && <button type="button" className={css.removePlaylist} aria-label={'删除歌单 ' + list.name}
            onClick={() => {
              if ('trackIds' in list && deleting !== list.id) { setDeleting(list.id); return }
              actions.removePlaylist(list.id); setDeleting(''); if (id === list.id) reset(local)
            }}>{deleting === list.id ? '确认删除' : '删除'}</button>}
          {deleting === list.id && <button type="button" onClick={() => setDeleting('')}>取消</button>}
        </article>
      })}
    </div>
  </section>
}

export function CollectTracks({ ids, label, useStore, actions, close }: LibraryProps & {
  ids: string[]; label: string; close: (message?: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const playlists = useStore(state => state.playlists)
  const available = playlists.filter(list => 'trackIds' in list && list.id !== REQUEST_QUEUE)
  const [selected, setSelected] = useState(available[0]?.id ?? '')
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const target = available.find(list => list.id === selected)
  const added = target && 'trackIds' in target ? ids.filter(id => !target.trackIds.includes(id)).length : ids.length
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return <dialog className={css.collect} ref={dialog} aria-label="加入本地歌单"
    onCancel={() => close()} onKeyDown={event => event.stopPropagation()}>
    <form onSubmit={event => {
      event.preventDefault()
      try {
        if (target) actions.changeTracks(target.id, ids, true)
        else actions.createPlaylist(name, '', ids)
        close('已将 ' + added + ' 首歌曲加入「' + (target?.name ?? name.trim()) + '」')
      } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    }}>
      <strong>加入本地歌单</strong>
      <span>{label}</span>
      {available.length > 0 && <select value={selected} aria-label="选择本地歌单" onChange={event => setSelected(event.currentTarget.value)}>
        {available.map(list => <option key={list.id} value={list.id}>{list.name}</option>)}
        <option value="">＋ 新建歌单</option>
      </select>}
      {!target && <input aria-label="新歌单名称" maxLength={40} value={name} placeholder="输入新歌单名称" onChange={event => setName(event.currentTarget.value)} />}
      {error && <span role="alert">{error}</span>}
      <div><button type="button" onClick={() => close()}>取消</button>
        <button type="submit" disabled={!added || (!target && !name.trim())}>{!added ? '已收录' : target ? '加入歌单' : '创建并加入'}</button>
      </div>
    </form>
  </dialog>
}
