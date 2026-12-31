import { useState, type RefObject } from 'react';
import type { BotAppItem, BotAppStep } from '../../shared/companion-app-workbench';
import type { ComputerDesktop } from './BotPersonalComputer';
import { BotIcon } from './BotIcon';

const tracks = {songs:['单曲','Songs'], artists:['歌手','Artists'], albums:['专辑','Albums'], playlists:['歌单','Playlists']} as const;
const videos = {totalrank:['综合','Top'],click:['播放最多','Most viewed'],pubdate:['最新','Newest'],stow:['收藏最多','Most saved'],
  creators:['UP 主','Creators'], ranking:['排行榜','Ranking'], sections:['分区','Channels']} as const;
type Kind = keyof typeof tracks | keyof typeof videos;
function activeTab(step:BotAppStep):Kind {
  if (step.app==='music') return step.category && Object.hasOwn(tracks,step.category) ? step.category as keyof typeof tracks : 'songs';
  if (step.action==='section') return 'sections';
  if (step.action==='uploads') return 'creators';
  if (Object.hasOwn(videos,step.action)) return step.action as keyof typeof videos;
  return step.order && Object.hasOwn(videos,step.order) ? step.order as keyof typeof videos : 'totalrank';
}
export function useComputerDiscovery(pc:ComputerDesktop|undefined,step:BotAppStep,input:RefObject<HTMLInputElement|null>,zh:boolean,follow:()=>void) {
  const [pending,setPending]=useState<{step:string;kind:Kind}>();
  const music=step.app==='music';
  const current=pending?.step===step.id ? pending.kind : activeTab(step);
  const search=(query:string,kind:Kind=current,page=1)=>{
    if (!pc) return;
    follow();
    if (!music && (kind==='ranking'||kind==='sections')) {
      pc.command({action:'discover',app:'video',input:kind==='sections'?{action:kind}:{action:kind,section:'all'}});
      return;
    }
    if (!query) {
      setPending({step:step.id,kind});
      input.current?.focus();
      return;
    }
    if (music) {
      pc.command({action:'discover',app:'music',input:{action:'search',kind:kind as keyof typeof tracks,query,offset:(page-1)*20,limit:20}});
    } else if (kind==='creators') {
      pc.command({action:'discover',app:'video',input:{action:'creators',keyword:query,page}});
    } else {
      pc.command({action:'discover',app:'video',input:{action:'search',keyword:query,page,order:kind as 'totalrank'|'click'|'pubdate'|'stow'}});
    }
  };
  const inspect=(item:BotAppItem)=>{
    const id=item.collectionId;
    if (!pc) return;
    follow();
    if (!id) {
      if (item.trackId) pc.command({action:'discover',app:'music',input:{action:'song_details',trackIds:[item.trackId]}});
      return;
    }
    switch(item.collection) {
      case 'artists':pc.command({action:'discover',app:'music',input:{action:'artist_tracks',artistId:id,offset:0,limit:20}});break;
      case 'albums':pc.command({action:'discover',app:'music',input:{action:'album_tracks',albumId:id,offset:0,limit:20}});break;
      case 'playlists':pc.command({action:'discover',app:'music',input:{action:'tracks',playlistId:id,offset:0,limit:20,query:''}});break;
      case 'sections':pc.command({action:'discover',app:'video',input:{action:'section',section:id}});break;
      case 'creators':pc.command({action:'discover',app:'video',input:{action:'uploads',mid:id,creatorName:item.title,order:'click',page:1}});break;
    }
  };
  const page=step.page??1;
  const next=music ? page*20<(step.total??0) : page<50 && !!step.items?.length;
  const tabs = pc && (music||step.app==='video') ? <nav className="pc-discovery">
    {Object.entries(music?tracks:videos).map(([id,names])=>
      <button type="button" key={id} aria-pressed={current===id} data-discover={id}
        onClick={()=>search(input.current?.value.trim()||'',id as Kind)}>{names[zh?0:1]}</button>)}
    {(step.action==='search'||step.action==='creators') && (next||page>1) && <span>
      <button type="button" aria-label={zh?'上一页':'Previous page'} disabled={page<=1} onClick={()=>search(step.subject||'',activeTab(step),page-1)}><BotIcon name="chevron-left"/></button>
      {page}
      <button type="button" aria-label={zh?'下一页':'Next page'} disabled={!next} onClick={()=>search(step.subject||'',activeTab(step),page+1)}><BotIcon name="chevron-right"/></button>
    </span>}
  </nav>:null;
  return {search,inspect,tabs};
}
