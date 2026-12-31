import { useEffect, useRef, useState } from 'react';
import type { BotAppItem, BotAppStep } from '../../shared/companion-app-workbench';
import type { VideoShare } from '../../shared/bilibili';
import { NETEASE_HOME, type MusicShare } from '../../shared/music';
import { BotMusicShareCard } from '../music/BotMusicShareCard';
import { useInlineMusicCard } from '../music/MusicProvider';
import { AppFrame, LiveMusicControl, TabControls } from './BotAppLiveView';
import { Artwork, artTone } from './BotAppArtwork';
import { PlatformAccountButton } from './BotPlatformAccounts';
import { BotAppIcon } from './BotAppIcon';
import { ComputerAssets } from './ComputerAssets';
import { ComputerAppearance } from './ComputerAppearance';
import { ComputerPlaylist } from './ComputerPlaylist';
import { ComputerBox } from './ComputerBox';
import { useComputerDiscovery } from './computer-discovery';
import { BotIcon } from './BotIcon';
import { BotVideoCard } from './BotVideoCard';
import type { DesktopProps } from './BotAppWorkbench';
import { actionLabel, appName, boxModule, playerTime, problemLabel, stepSubject } from './app-workbench-labels';

type SurfaceProps = {
  desktop: DesktopProps; step: BotAppStep; steps: BotAppStep[];
  front: boolean; reviewing: boolean; large: boolean; live: boolean; busy: boolean; maximized: boolean;
  select(id: string): void; choose?(item: BotAppItem): void;
  close(): void; expand(): void; minimize(): void; maximize(): void;
  thumbnail?:boolean;
  fillVideo?():void;
  browse?(tabId?:string, url?:string):void;
};

function musicOriginal({queue}: MusicShare) {
  if (queue.kind === 'playlist') return /^[1-9]\d{0,19}$/.test(queue.playlistId)
    ? NETEASE_HOME + '/#/playlist?id=' + queue.playlistId : undefined;
  if (queue.tracks.length === 1) return NETEASE_HOME + '/#/song?id=' + queue.tracks[0]!.trackId;
}

export function BotAppSurface({ desktop, step, steps, front, large, live, reviewing, busy, choose, close, expand,
  select, minimize, maximize, maximized, browse, thumbnail, fillVideo }: SurfaceProps) {
  const { message, api, browserApi, apps, locale, videoPlayback, musicEnabled,
    onOpenUrl, onOpenBrowserContext, onOpenAssets, onOpenExecution } = desktop;
  const pc = desktop.computer;
  const personal = pc?.state.steps.find(item=>item.id===step.id);
  const home = !!pc && step.action==='home';
  const app = step.app, zh = locale === 'zh-CN', enabled = apps.includes(app);
  const [selection, setSelection] = useState<{ step: string; index: number }>();
  const [video, setVideo] = useState<VideoShare>();
  const [shownVideo, setShownVideo] = useState<{count: number; id: string; stepId: string}>();
  const [layout, setLayout] = useState<'list' | 'tiles'>();
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const searchInput=useRef<HTMLInputElement>(null);
  const discovery=useComputerDiscovery(pc,step,searchInput,zh,()=>select(''));
  const pcBox=!!pc && app==='box';
  useEffect(() => { if (list.current) list.current.scrollTop = 0; }, [step.id]);
  const name = appName(app, zh);
  const previewId = (pc ? 'pc-play-' : 'result-') + message.id.slice(-68);
  const { targetRef, play } = useInlineMusicCard(message.conversationId, 'chat', previewId, app === 'music' && musicEnabled && enabled);
  const music = app === 'music' ? message.parts?.flatMap(part => part.music ? [part.music] : []) ?? [] : [];
  const videos = app === 'video' ? message.parts?.flatMap(part => part.video ? [part.video] : []) ?? [] : [];
  const displayedVideoId = shownVideo?.stepId === step.id && shownVideo.count === videos.length && !reviewing
    ? shownVideo.id : videos.find(card => card.id === step.cardId)?.id ?? videos.at(-1)?.id ?? video?.id;
  const visit = (url: string) => {
    if (browse) browse(undefined,url);
    else { if (!pc) close(); onOpenUrl(url); }
  };
  const open = browse ?? (onOpenBrowserContext && ((id:string) => {
    if (!pc) close();
    onOpenBrowserContext(id);
  }));
  const preview = (item: BotAppItem) => {
    setError('');
    if (pc && source.items?.includes(item)) pc.command({action:'play',stepId:source.id,index:source.items.indexOf(item)});
    if (item.videoId && videoPlayback?.enabled && !item.videoId.startsWith('ss')) {
      const existing = videos.find(card => card.videoId === item.videoId && card.page === 1);
      const id = existing?.id ?? previewId + '-' + item.videoId;
      if (!existing) setVideo({ id, videoId: item.videoId, page: 1, title: item.title, author: item.subtitle, cover: item.cover });
      setShownVideo({count: videos.length, id, stepId:step.id}); videoPlayback.play(id);
    } else if (item.trackId && !item.access && play) {
      setStarting(true);
      void play({ id: previewId, title: item.title, mode: 'once', trackCount: 1,
        queue: { kind: 'tracks', tracks: [{trackId:item.trackId}] }, preview: [item.title] })
        .catch(cause => { if (cause?.name !== 'AbortError') setError(String(cause)); }).finally(() => setStarting(false));
    } else if (item.url) visit(item.url);
  };
  const waiting = step.status === 'running';
  const issue = problemLabel(step, zh);
  const action = actionLabel(step, zh);
  const index = steps.indexOf(step);
  const previousSearch = steps.slice(0,index).findLast(item => item.action === 'search' && item.items?.length);
  const published = app === 'video' && step.action === 'play' && videos.length > 0;
  const source = published && previousSearch ? previousSearch : step;
  const rows = source.items ?? [];
  const playingId = published ? videos.find(card => card.id === displayedVideoId)?.videoId : undefined;
  const persisted = pc?.state.steps.find(item=>item.id === source.id)?.selected;
  const chosenIndex = persisted ?? (selection?.step === step.id && !reviewing ? selection.index
    : playingId ? rows.findIndex(item => item.videoId === playingId) : 0);
  const picked = rows[chosenIndex] || rows[0];
  const location = app==='box' && (step.tool==='box_appearance' || step.action==='appearance') ? (zh?'世界线盒子外观':'WorldlineBox appearance')
    : pc && app==='box' && (step.action==='player'||step.tool==='music_global_player') ? (zh?'全局播放器':'Global player')
    : pc && app==='box' && (home || personal?.by === 'user') ? (zh?'工作区':'Workspace') : stepSubject(step) || (app === 'browser' && step.tabId ? picked?.subtitle : '') || action;
  const browser = app === 'browser' && !!step.tabId;
  const showFrame = !reviewing && (browser || app === 'video' && waiting && !rows.length);
  const globalPlayer = !pc && step.tool==='music_global_player';
  const appearance = !pc && step.tool==='box_appearance';
  const boxPage = globalPlayer || appearance || pcBox;
  const enabledPlayer = app === 'music' && (!music.length &&
    ['play','status','pause','resume','seek','volume','next','previous','mode','lyrics'].includes(step.action));
  const selectResult = (i: number) => {
    if (!large) expand();
    if (pc) pc.command({action:'select',stepId:source.id,index:i});
    setSelection({ step: step.id, index:i });
  };
  const showVideo = (step.action === 'play' || !reviewing) && !!displayedVideoId;
  const isMusic = app === 'music', isVideo = app === 'video';
  const assets=app==='asset-manager';
  const canChangeLayout = isMusic || isVideo;
  const useTiles = isVideo && (!showVideo || large && rows.length <= 2)
    || app === 'browser' && step.action === 'tabs';
  const featuredVideo = !!pc && isVideo && !showVideo && rows.length<=4 && !!picked?.videoId;
  const gallery = layout ? layout === 'tiles' : useTiles && !featuredVideo;
  const moveSelection = (change: number) => {
    const next = (chosenIndex + change + rows.length) % rows.length;
    selectResult(next);
    const node = list.current?.children[next];
    if (node) node.scrollIntoView?.({ block:'nearest',inline:'nearest' });
  };
  const modules = app === 'box' && !pc ? new Map(steps.map(item => [item.tool,item.id])) : undefined;
  const results = (items: BotAppItem[]) => <div className="bot-os-list" key={source.id} data-gallery={gallery} ref={list}>
    {items.map((item, i) => <div key={i} data-selected={item === picked} data-result={item.trackId||item.videoId}>
      <button className="bot-os-result" type="button" title={item.title} onClick={() => selectResult(i)}>
        {isMusic && <small className="bot-track-number">{String(i+1).padStart(2,'0')}</small>}
        <Artwork item={item} app={app}/>
        <span><strong>{item.title}</strong>{item.subtitle && <small>{item.subtitle}</small>}</span>
        {item.access && <b>{item.access === 'vip' ? 'VIP' : zh ? '付费' : 'Paid'}</b>}
        {!!item.duration && <small className="bot-media-time">{playerTime(item.duration)}</small>}
      </button>
      {large && choose && <button type="button" className="bot-os-pick" disabled={busy} onClick={() => choose(item)}>{zh ? '选用' : 'Choose'}</button>}
      {pc && item.collection && item.collectionId && <button type="button" className="pc-more" onClick={()=>discovery.inspect(item)}>
        {zh ? item.collection==='creators'?'投稿':item.collection==='sections'?'浏览':'曲目' : 'View'}<BotIcon name="chevron-right"/></button>}
      {pc && item.trackId && step.action!=='song_details' && <button type="button" className="pc-song-info" title={zh?'歌曲详情':'Song details'} onClick={()=>discovery.inspect(item)}><BotIcon name="info"/></button>}
      {item.tabId && open && <button type="button" onClick={() => open(item.tabId!)}>{zh ? '打开' : 'Open'}</button>}
      {(item.trackId || item.videoId) && !item.access && <button type="button" className="bot-os-play"
        disabled={starting} aria-label={(zh ? '播放 ' : 'Play ') + item.title} onClick={() => { setSelection({step:step.id,index:i}); preview(item); }}>
        <BotIcon name="play"/></button>}
      {item.url && <button type="button" className="bot-result-visit" title={zh ? '打开原页' : 'Open original'} onClick={() => visit(item.url!)}>
        {item.access ? <span>{zh ? '官网播放' : 'On site'}</span> : null}<BotIcon name="external"/></button>}
    </div>)}
  </div>;
  const showMusic = !reviewing || ['play','share','status'].includes(step.action);
  const playbackPage = showMusic && music.length === 1 && (!rows.length || ['play','share','status','pause','resume','seek','next','previous'].includes(step.action));
  const originalUrl = playbackPage ? musicOriginal(music[0]!) : undefined;
  const originalLabel = zh ? '在网易云打开' : 'Open on NetEase';
  const listBody = !assets && !boxPage && !playbackPage && !!rows.length && !browser && !(published && source === step);
  const empty = !rows.length && !issue && !waiting;
  const videoCards = video ? [...videos,video] : videos;
  const count = source.total ?? rows.length;
  const title = source.action === 'search' ? zh ? '搜索结果' : 'Search results' : actionLabel(source,zh);
  const countLabel = count > rows.length ? rows.length + ' / ' + count :
    zh ? count + (isMusic && rows.every(row => row.trackId) ? ' 首' : ' 项') : String(count);
  const toggleLayout = gallery ? zh ? '列表视图' : 'List view' : zh ? '网格视图' : 'Grid view';
  const mediaFeature = !!picked && listBody && (isMusic || (isVideo && !showVideo && !gallery && !!picked.videoId));
  return <section className="bot-os-app" hidden={!front} data-app={app} aria-label={name}>
    <div className="bot-window-bar">
      <BotAppIcon app={app}/><strong>{name}</strong>
      {steps.length > 1 && <div className="bot-step-nav">
        <button type="button" disabled={!index} title={zh ? '上一步' : 'Previous step'} onClick={() => select(steps[index-1]!.id)}><BotIcon name="chevron-left"/></button>
        <button type="button" disabled={index === steps.length-1} title={zh ? '下一步' : 'Next step'} onClick={() => select(steps[index+1]!.id)}><BotIcon name="chevron-right"/></button>
      </div>}
      {pc && (isMusic || isVideo || app === 'asset-manager') ? <form className="bot-app-action" role="search" key={step.id} onSubmit={event=>{
        event.preventDefault();
        const query=String(new FormData(event.currentTarget).get('query') || '').trim();
        if (isMusic || isVideo) discovery.search(query);
        if (app==='asset-manager' && (query || step.libraryId)) {
          select('');
          pc.command(step.libraryId ? {action:'library',app,libraryId:step.libraryId,query:query||undefined} : {action:'search',app,query});
        }
      }}>
        <BotIcon name="search"/>
        <input name="query" ref={searchInput} aria-label={(zh?'搜索':'Search ')+name} placeholder={(zh?'搜索':'Search ')+name}
          autoComplete="off" defaultValue={['search','creators','asset_search'].includes(step.action) ? step.subject||'' : ''} maxLength={160}/>
        <button type="submit" title={zh?'搜索':'Search'}><BotIcon name="arrow"/></button>
      </form> : playbackPage ? <div className="bot-playback-spacer"/> : <div className="bot-app-action" data-working={live && waiting} data-typing={front && step.action === 'search' && (reviewing || live && waiting)}>
        <BotIcon name={browser ? 'world' : step.action === 'play' ? 'play' : step.action === 'search' || step.subject ? 'search' : 'list'} />
        <span key={step.id} title={location}>{location}</span>{step.page && step.page > 1 ? <small>{zh ? '第 ' + step.page + ' 页' : 'Page ' + step.page}</small> : null}

      </div>}
      {originalUrl && <button type="button" className="bot-open-track" title={originalLabel} aria-label={originalLabel}
        onClick={() => visit(originalUrl)}><span>{originalLabel}</span><BotIcon name="external"/></button>}
      {enabled && large && front && !thumbnail && !reviewing && desktop.active && (!pc || pc.visible) &&
        (isMusic || isVideo) && browserApi && browse && <PlatformAccountButton api={browserApi} platform={isMusic?'music':'video'}
          zh={zh} open={browse} onError={setError}/>}
      {pc && app==='asset-manager' && <button type="button" className="bot-account-button" onClick={()=>{
        select('');pc.command({action:'inspect',app});
      }}><BotIcon name="database"/>{zh?'切换库':'Libraries'}</button>}
      <div className="bot-os-sizing">
        <button type="button" title={zh ? '最小化' : 'Minimize'} onClick={minimize}><BotIcon name="minus"/></button>
        <button type="button" title={maximized ? zh ? '还原窗口' : 'Restore' : zh ? '最大化' : 'Maximize'} onClick={maximize}>
          <BotIcon name={maximized ? 'restore-window' : 'window'}/></button>
        {pc && <button type="button" title={zh?'关闭应用':'Close app'} onClick={()=>pc.command({action:'close',app})}><BotIcon name="close"/></button>}
      </div>
    </div>
    {waiting && <div className="bot-os-progress"/>}
    {enabled && discovery.tabs}
    {!enabled ? <div className="bot-os-empty"><BotAppIcon app={app}/>{zh ? '在输入栏的「应用」中重新启用' + name : 'Re-enable ' + name + ' in Apps'}</div> :
      <div className="bot-os-body" data-replay-search={reviewing && step.action === 'search'}>
      {modules && !appearance && !globalPlayer && <nav className="bot-box-nav" aria-label={name}>
        {[...modules].map(([tool,id]) => {
          const {title,icon} = boxModule(tool,zh);
          return <button type="button" key={tool} title={title} aria-pressed={tool === step.tool} onClick={() => select(id)}>
            <BotIcon name={icon}/><span>{title}</span>
          </button>;
        })}
      </nav>}
      <div className="bot-os-content" data-search={step.action === 'search'} data-media-feature={mediaFeature} data-playback-page={playbackPage}>
        {assets && !home && !waiting && !issue && <ComputerAssets key={step.id} step={step} steps={steps} pc={pc} picked={picked}
          zh={zh} select={selectResult} follow={()=>select('')} choose={large&&!busy?choose:undefined}
          open={large && onOpenAssets ? ()=>{if (!pc) close(); onOpenAssets();} : undefined}/>}
        {appearance && <ComputerAppearance key={step.id} zh={zh} background={/background|wallpaper/.test(step.action)}/>}
        {globalPlayer && <div className="pc-box-player pc-chat-player">
          <ComputerPlaylist key={step.id} playlistId={step.playlistId} zh={zh} interactive={large && front && !reviewing}/>
        </div>}
        {pcBox && <ComputerBox pc={pc} step={step} zh={zh} interactive={front && pc.visible && !reviewing && !!pc.members}/>}
        {home && pc && app !== 'box' && <div className="bot-os-empty bot-pc-intro">
          <BotAppIcon app={app}/><strong>{name}</strong>
          {app === 'browser' ? <button type="button" onClick={()=>pc.browse()}><BotIcon name="world"/>{zh?'浏览网页':'Browse'}</button> :
            <button type="button" onClick={event=>event.currentTarget.closest('section')?.querySelector('input')?.focus()}><BotIcon name="search"/>
              {zh ? isMusic?'搜索歌曲': isVideo?'搜索视频':'搜索资产' : 'Search'}</button>}
        </div>}
        {showFrame && (!pc || !!personal?.messageId || thumbnail && browser) && <AppFrame key={step.tabId || step.id}
          companionId={thumbnail && browser ? pc?.state.companionId : undefined} tabId={step.tabId} idle={thumbnail && !waiting} api={api} conversationId={message.conversationId} messageId={personal?.messageId ?? message.id}
          stepId={step.id} large={large && !thumbnail} live={live} zh={zh} />}
        {!boxPage && waiting && !rows.length && <div className="bot-os-empty bot-os-wait">
          <BotAppIcon app={app}/><strong>{message.progress?.phase === 'waiting-approval' ? zh ? '等待确认' : 'Awaiting approval'
            : zh ? '正在' + action + (step.subject ? '「' + step.subject + '」' : '') : action + '…'}</strong>
          <span className="bot-os-typing"><i/><i/><i/></span></div>}
        {browser && <div className="bot-os-page">
          {picked && <div className="bot-os-empty"><BotAppIcon app={app}/><strong>{picked.title}</strong><small>{picked.subtitle}</small></div>}
          {large && !thumbnail && <TabControls key={step.tabId} api={browserApi} tabId={step.tabId!} open={open} zh={zh}/>}
        </div>}
        {!pcBox && issue && <div role="alert">{issue}</div>}
        {app === 'music' && <div ref={targetRef} className="bot-app-audition"/>}
        {app === 'video' && videoCards.length > 0 && <div className="bot-os-video" key="video" hidden={!showVideo}>
          {videoCards.map(card => <div key={card.id} hidden={card.id !== displayedVideoId}>
            <BotVideoCard card={card} inComputer fillVideo={fillVideo} zh={zh} playback={videoPlayback} openUrl={visit} />
          </div>)}
          {videos.length > 1 && <div className="bot-video-tabs">{videos.map((card,i) => <button type="button" key={card.id}
            aria-pressed={card.id === displayedVideoId} title={card.title} onClick={() => { videoPlayback?.stop(); setShownVideo({count:videos.length,id:card.id,stepId:step.id}); }}>
            {i+1}</button>)}</div>}
        </div>}
        {listBody && picked && mediaFeature &&
          <div className="bot-os-feature" data-tone={artTone(picked.title)}>
            {isMusic && <div className="bot-album-haze" aria-hidden="true"><Artwork item={picked} app={app}/></div>}
            <div key={picked.title} className="bot-os-sleeve"><Artwork item={picked} app={app}/></div>
            <div className="bot-feature-copy">
              <strong title={picked.title}>{picked.title}</strong>
              {picked.subtitle && <small title={picked.subtitle}>{picked.subtitle}</small>}
              {(picked.url || picked.videoId || picked.trackId) && <div className="bot-feature-buttons">
                {isMusic && rows.length > 1 && <button type="button" title={zh ? '上一项' : 'Previous result'} onClick={() => moveSelection(-1)}><BotIcon name="skip-back"/></button>}
                <button type="button" className="bot-os-primary" disabled={starting} onClick={() => preview(picked)}>
                  <BotIcon name={picked.access || !picked.trackId && !picked.videoId ? 'external' : 'play'}/>
                  {picked.access ? zh ? '在网易云打开' : 'NetEase' : picked.trackId || picked.videoId ? zh ? '播放' : 'Play' : zh ? '打开原页' : 'Open'}
                </button>
                {isMusic && rows.length > 1 && <button type="button" title={zh ? '下一项' : 'Next result'} onClick={() => moveSelection(1)}><BotIcon name="skip-forward"/></button>}
              </div>}
            </div>
            {isMusic && rows.length > 1 && <small className="bot-album-position">{String(chosenIndex+1).padStart(2,'0')}<i/>{String(rows.length).padStart(2,'0')}</small>}
          </div>}
        {listBody && <div className="bot-os-results">
          <div className="bot-os-section">
            <strong>{title}</strong><small>{countLabel}</small>
            {canChangeLayout && <button type="button" title={toggleLayout} onClick={() => setLayout(gallery ? 'list' : 'tiles')}>
              <BotIcon name={gallery ? 'list' : 'apps'}/>
            </button>}
          </div>
          {results(rows)}
        </div>}
        {empty && !home && !assets && !boxPage && !browser && (!showVideo || !videoCards.length) && (!showMusic || !music.length) && <div className="bot-os-empty">
          <BotAppIcon app={app}/><strong>{step.items ? zh ? '这一页没有结果' : 'No results on this page' : action}</strong>
          {!step.items && <small>{step.subject}</small>}
        </div>}
        {!!music.length && <div className="bot-os-music-shares" key="music" hidden={!showMusic}>
          {music.map(card => {
            const original = !playbackPage && musicOriginal(card);
            const first = card.queue.kind === 'tracks' && card.queue.tracks[0]?.trackId;
            const track = steps.find(item=>item.cardId===card.id)?.items?.[0]
              ?? (first ? steps.flatMap(item=>item.items ?? []).find(item=>item.trackId===first) : undefined);
            const credits = card.trackCount===1 && track
              ? [track.subtitle,track.duration && playerTime(track.duration)].filter(Boolean).join(' · ') : '';
            return <div key={card.id} hidden={reviewing && !!step.cardId && step.cardId !== card.id}>
              <BotMusicShareCard card={card} cover={track?.cover} credits={credits} conversationId={message.conversationId} locale={locale} surface="chat" enabled={musicEnabled} />
              {original && <button type="button" title={originalLabel} aria-label={originalLabel} onClick={() => visit(original)}><BotIcon name="external"/></button>}
            </div>;
          })}
        </div>}
        {!playbackPage && (enabledPlayer || pc && isMusic && !home && pc.state.lastMedia?.app==='music') && !reviewing && front && (live || large) && <LiveMusicControl room={message.conversationId} global={step.tool === 'music_global_player'} zh={zh} open={visit}/>}
        {error && <div role="alert">{error}</div>}
        {large && app === 'box' && !boxPage && onOpenExecution && <button type="button" className="bot-os-jump" onClick={() => {close(); onOpenExecution();}}>
          {zh ? '打开 DSH 工作台' : 'Open DSH workbench'}<BotIcon name="workbench"/></button>}
      </div>
      </div>}
  </section>;
}
