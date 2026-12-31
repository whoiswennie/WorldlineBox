import { useEffect, useRef, useState } from 'react';
import { savedNeteasePlaylists, type NeteasePlaylistCatalog } from '../../shared/music';
import { MusicSettingsSlot, useMusicCatalog } from '../music/MusicProvider';
import { PlaylistDetails } from '../music/PlaylistDetails';
import { MusicCover } from '../music/MusicCover';
import { playerTime } from './app-workbench-labels';
import { useVisibleCard } from './BotAppLiveView';

type Props = {playlistId?:string; interactive:boolean; zh:boolean};

// Previewing a card must never mount a second audio element or change the
// selected playlist, including when the companion edits a different list.
export function ComputerPlaylist(props:Props) {
  const source=useMusicCatalog();
  return source ? <PlaylistWindow {...props} {...source}/> : props.interactive ? <MusicSettingsSlot/> : null;
}

function PlaylistWindow({playlistId,interactive,zh,api,store}:Props & NonNullable<ReturnType<typeof useMusicCatalog>>) {
  const current=store.useStore(value=>value);
  const id=playlistId || current.playlistId;
  const list=savedNeteasePlaylists(current).find(item=>item.id===id);
  const [showPlayer,setShowPlayer]=useState(false);
  const [catalog,setCatalog]=useState<NeteasePlaylistCatalog>();
  const [error,setError]=useState('');
  const [revision,reload]=useState(0);
  const ref=useRef<HTMLDivElement>(null);
  const player=interactive && (showPlayer || current.playlistId===id);
  const visible=useVisibleCard(ref,!player);
  const ids=list && 'trackIds' in list ? list.trackIds.join(',') : undefined;
  useEffect(()=>{
    if (!visible) return;
    let closed=false;
    void api.catalog(id,revision>0).then(value=>{
      if (!closed) {setCatalog(value);setError('');}
    }).catch(cause=>{if(!closed) setError(String(cause));});
    return ()=>{closed=true;};
  },[api,id,ids,visible,revision]);
  if (player) return <MusicSettingsSlot/>;
  const trackId=current.playlistId===id?current.trackId:current.positions[id]?.trackId;
  return <div ref={ref} className="pc-playlist-preview">
    {catalog?.id===id && <PlaylistDetails key={id} catalog={catalog} saved={list} current={trackId} zh={zh}/>}
    {interactive && <div>
      {list && <button type="button" onClick={()=>{store.actions.selectPlaylist(id);setShowPlayer(true);}}>{zh?'切换到这份歌单':'Select this playlist'}</button>}
      <button type="button" onClick={()=>setShowPlayer(true)}>{zh?'查看当前播放':'Now playing'}</button>
    </div>}
    {error ? <div role="alert">{error}<button type="button" onClick={()=>reload(n=>n+1)}>{zh?'重试':'Retry'}</button></div> :
      catalog?.id!==id ? <span>{list?.name || (zh?'正在读取歌单…':'Loading playlist…')}</span> :
      <ol aria-label={zh?'歌单曲目':'Playlist tracks'}>{catalog.tracks.map((track,index)=>
        <li key={track.id} aria-current={track.id===trackId}>
          <small>{index+1}</small><MusicCover url={track.coverUrl} title={track.name} kind="queue-track" compact/>
          <span><strong>{track.name}</strong><small>{[track.artists.join(' / '),track.album].filter(Boolean).join(' · ')}</small></span>
          {track.access && <b>{track.access==='vip'?'VIP':zh?'付费':'Paid'}</b>}
          <small>{playerTime(track.durationMs/1000)}</small>
        </li>)}</ol>}
  </div>;
}
