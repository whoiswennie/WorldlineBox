import { useMemo, useState } from 'react';
import type { NeteasePlaylistCatalog, SavedNeteasePlaylist } from '../../shared/music';
import { MusicCover } from './MusicCover';
import css from './NeteaseMusic.module.css';

export function PlaylistDetails({catalog, saved, current, zh=true}:{
  catalog:NeteasePlaylistCatalog; saved?:SavedNeteasePlaylist; current?:string; zh?:boolean;
}) {
  const [expanded,setExpanded]=useState(false);
  const {tracks,creator,avatar,updatedAt,playCount,subscribedCount,tags}=catalog;
  const minutes=useMemo(()=>Math.round(tracks.reduce((total,item)=>total+item.durationMs,0)/60000),[tracks]);
  const details=[...new Set([saved?.description, catalog.description].filter(Boolean))].join('\n');
  const index=tracks.findIndex(item=>item.id===current);
  const count=(n:number)=>n.toLocaleString(zh?'zh-CN':'en-US');
  const remote=/^\d+$/.test(catalog.id);
  const title=remote?catalog.name:saved?.name||catalog.name;
  return <div className={css.catalogInfo} data-playlist={catalog.id}>
    <MusicCover url={catalog.coverUrl} title={title} kind="playlist" compact/>
    <div>
      <strong title={title}>{title}</strong>
      <div className={css.catalogFacts}>
        {creator && <span>{avatar && <img alt="" src={avatar} referrerPolicy="no-referrer"/>}{creator}</span>}
        <span>{remote?'网易云音乐':zh?'本地歌单':'Local'}</span>
        <span>{tracks.length!==catalog.trackCount && tracks.length+' / '}{catalog.trackCount}{zh?' 首':' tracks'}</span>
        {minutes>0 && <span>{minutes>=60?Math.floor(minutes/60)+(zh?' 小时 ':' h '):''}{minutes%60}{zh?' 分钟':' min'}</span>}
        {index>=0 && <span>{zh?'当前第 '+(index+1)+' 首':'Track '+(index+1)}</span>}
        {catalog.stale && <span>{zh?'缓存':'Cached'}</span>}
      </div>
      <div className={css.catalogFacts}>
        {!!updatedAt && <span>{new Date(updatedAt).toLocaleDateString(zh?'zh-CN':'en-US')}{zh?' 更新':' updated'}</span>}
        {playCount!==undefined && <span>{count(playCount)}{zh?' 次播放':' plays'}</span>}
        {subscribedCount!==undefined && <span>{count(subscribedCount)}{zh?' 人收藏':' saves'}</span>}
        {tags?.map(tag=><b key={tag}>{tag}</b>)}
      </div>
      {details && <div className={css.catalogDescription}>
        <p data-expanded={expanded}>{details}</p>
        <button type="button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
          {expanded?zh?'收起':'Less':zh?'简介':'About'}
        </button>
      </div>}
    </div>
  </div>;
}
