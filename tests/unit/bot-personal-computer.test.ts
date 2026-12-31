import { expect, it, vi } from 'vitest';
import { nativeCallback, nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';
import type { ComputerCommand } from '../../src/shared/companion-computer';
import type { MusicExecution } from '../../src/shared/music';

it('captures a shared tab through its browser permission and never falls back to the host desktop',async()=>{
  let paused=false;
  const captureComputer=vi.fn(async()=>Buffer.from('workspace'));
  const fixture=await nativeServiceFixture(async()=>'',{captureComputer,
    browserTool:async(_scope,input)=>{
      if(input.action==='tabs') return {value:{tabs:[{id:'mine',title:'示例',url:'https://example.org/?private=1',paused}]}};
      if(input.action==='screenshot' && input.tabId==='mine' && !paused) return {value:{},screenshot:Buffer.from('browser')};
      throw Error('暂停访问');
    }});
  try {
    const {service}=fixture;
    const room=(await service.handle({type:'state'})).snapshot!.conversations.find(item=>item.kind==='direct')!;
    const scope={conversationId:room.id,companionId:room.memberIds.find(id=>id!=='user')!};
    const shot=()=>service.handle({type:'computer.screen',...scope});
    const tab=()=>service.handle({type:'computer',...scope,command:{action:'tab',app:'browser',tabId:'mine'}});
    await service.handle({type:'app.connect',appId:'browser',conversationId:room.id});
    expect(JSON.stringify((await tab()).computer)).not.toContain('private');
    expect((await shot()).appFrame).toBe('data:image/png;base64,'+Buffer.from('browser').toString('base64'));
    paused=true;
    await expect(tab()).rejects.toThrow('禁止伙伴访问');
    await expect(shot()).rejects.toThrow('暂停访问');
    expect(captureComputer).not.toHaveBeenCalled();
  } finally {await fixture.close();}
});

it('browses and searches only the manually selected open library and keeps local paths private',async()=>{
  const calls:string[]=[];
  const fixture=await nativeServiceFixture(async()=>'',{assetManagerApp:{
    connect:async()=>({id:'asset-manager',libraryCount:2}),
    execute:async(_scope,input)=>{
      if(input.action!=='call') throw Error('Unexpected tool');
      if(input.name==='worldlinebox_library_list_open') return {structuredContent:{result:{activeLibraryId:'A',
        libraries:[{libraryId:'A',displayName:'资料'},{libraryId:'B',displayName:'插画'}]}}};
      calls.push(input.name+':'+input.arguments.libraryId);
      return {structuredContent:{result:{items:[{assetId:'art',displayName:'雪山',mediaType:'image',thumbnailArtifactId:'preview',
        filePath:'private-path'}]}}};
    },
  }});
  try {
    const {service}=fixture;
    const room=(await service.handle({type:'state'})).snapshot!.conversations.find(item=>item.kind==='direct')!;
    const pc=(command:ComputerCommand)=>service.handle({type:'computer',conversationId:room.id,companionId:room.memberIds.find(id=>id!=='user')!,command});
    const app='asset-manager';
    await service.handle({type:'app.connect',conversationId:room.id,appId:app});
    expect((await pc({action:'inspect',app})).computer?.steps.at(-1)?.items?.[1]).toMatchObject({libraryId:'B',title:'插画'});
    await pc({action:'library',app,libraryId:'B'});
    const state=(await pc({action:'search',app,query:'雪'})).computer!;
    expect(state.steps.at(-1)).toMatchObject({libraryId:'B',items:[{cover:'worldlinebox://preview/B/preview'}]});
    expect(JSON.stringify(state)).not.toContain('private-path');
    await expect(pc({action:'library',app,libraryId:'closed'})).rejects.toThrow('已关闭');
    expect(calls).toEqual(['worldlinebox_asset_list:B','worldlinebox_asset_search:B']);
  }finally{await fixture.close();}
});

it('shares manual selections with the owner and distinguishes actual playback from a previous selection', async () => {
  const musicTool = vi.fn(async (_scope, input:MusicExecution) => {
    if (input.action === 'search') return {kind:'songs', items:[{id:'201',name:'第一首'},{id:'202',name:'第二首'}]};
    return {playing:true,trackName:'第二首',trackId:'202',positionSeconds:17};
  });
  const replies:Awaited<ReturnType<typeof nativeCallback>>[]=[];
  const fixture=await nativeServiceFixture(async input=>{
    for (const action of ['status','restart','shutdown','status','start']) {
      replies.push(await nativeCallback(input,'companion_apps',{action},'device-'+replies.length));
    }
    return '已核实';
  },{musicTool});
  try {
    const {service,calls}=fixture;
    const room=(await service.handle({type:'state'})).snapshot!.conversations.find(item=>item.kind==='direct')!;
    const actor=room.memberIds.find(id=>id!=='user')!;
    const pc=(command:ComputerCommand,companionId=actor)=>service.handle({type:'computer',conversationId:room.id,companionId,command});
    await expect(pc({action:'open',app:'music'})).rejects.toThrow('启用');
    await expect(pc({action:'status'},'another-owner')).rejects.toThrow('无法访问');
    await service.handle({type:'app.connect',conversationId:room.id,appId:'music'});
    const step=(await pc({action:'search',app:'music',query:'雨天'})).computer!.steps.at(-1)!;
    expect((await pc({action:'select',stepId:step.id,index:1})).computer!.lastMedia).toBeUndefined();
    await pc({action:'play',stepId:step.id,index:1});
    const turn=await service.handle({type:'message.send',conversationId:room.id,requestId:'pc',content:'你的电脑在放什么？'});
    await waitNative(()=>service.store.getMessage(turn.replyMessageIds![0]!)?.status==='sent');
    const prompt=JSON.parse(calls[0]!.prompt);
    expect(prompt).not.toHaveProperty('musicPlayer');
    expect(calls[0]!.workerTools?.some(tool=>tool.name==='music_global_player')).toBe(false);
    expect(prompt.personalComputer).toMatchObject({power:'on',active:'music',windows:[{by:'user',selected:{title:'第二首'}}],
      playback:{playing:true,trackName:'第二首',positionSeconds:17}});
    expect(replies.map(reply=>reply.result?.power)).toEqual(['on','on','off','off','on']);
    await service.handle({type:'app.detach',conversationId:room.id,appId:'music'});
    expect((await pc({action:'status'})).computer).toMatchObject({opened:[],steps:[]});
  } finally {await fixture.close();}
});

it('allows only Box to manage the global player and its local playlists', async ()=>{
  const musicTool=vi.fn(async (_scope,input:MusicExecution)=>input.action==='playlists'
    ? {playlists:[{name:'盒子歌单',id:'123'}]} : {playing:true,trackName:'全局曲目'});
  const replies:Awaited<ReturnType<typeof nativeCallback>>[]=[];
  const fixture=await nativeServiceFixture(async input=>{
    replies.push(await nativeCallback(input,'music_global_player',{action:'playlists'},'global'));
    replies.push(await nativeCallback(input,'music',{action:'playlists'},'inline'));
    return '完成';
  },{musicTool});
  try {
    const {service,calls}=fixture;
    const room=(await service.handle({type:'state'})).snapshot!.conversations.find(item=>item.kind==='direct')!;
    await service.handle({type:'app.connect',conversationId:room.id,appId:'box'});
    const turn=await service.handle({type:'message.send',conversationId:room.id,requestId:'pc-global',content:'查看盒子歌单'});
    await waitNative(()=>service.store.getMessage(turn.replyMessageIds![0]!)?.status==='sent');
    expect(JSON.parse(calls[0]!.prompt).musicPlayer).toMatchObject({trackName:'全局曲目'});
    expect(replies.map(reply=>reply.ok)).toEqual([true,false]);
    const state=(await service.handle({type:'state',conversationId:room.id})).snapshot!;
    expect(state.messages.find(m=>m.id===turn.replyMessageIds![0])?.appSteps).toMatchObject([
      {app:'box',tool:'music_global_player',items:[{title:'盒子歌单'}]},
    ]);
  } finally {await fixture.close();}
});

it('cancels pending operations when the last app closes and rejects stale results',async()=>{
  let signal:AbortSignal|undefined;
  const fixture=await nativeServiceFixture(async()=>'',{
    musicTool:async(_scope,_input,live)=>{
      signal=live;
      await new Promise<void>(resolve=>live.addEventListener('abort',()=>resolve(),{once:true}));
      return {kind:'songs',items:[{id:'333',name:'过期结果'}]};
    },
  });
  try {
    const {service}=fixture;
    const room=(await service.handle({type:'state'})).snapshot!.conversations.find(item=>item.kind==='direct')!;
    const pc=(command:ComputerCommand)=>service.handle({type:'computer',conversationId:room.id,companionId:room.memberIds.find(id=>id!=='user')!,command});
    await service.handle({type:'app.connect',conversationId:room.id,appId:'music'});
    const search=pc({action:'search',app:'music',query:'取消'});
    await waitNative(()=>!!signal);
    expect((await pc({action:'close',app:'music'})).computer?.opened).toEqual([]);
    expect(signal?.aborted).toBe(true);
    await expect(search).rejects.toThrow('停止');
    expect((await pc({action:'start'})).computer?.steps).toMatchObject([{status:'cancelled'}]);
  } finally {await fixture.close();}
});
