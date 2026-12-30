import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it, onTestFinished, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotTopics } from '../../src/main/companion-bot/topics';
import { PresenceArchive } from '../../src/main/companion-bot/presence-archive';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { LivePresenceTranscripts } from '../../src/main/companion-bot/live-presence-transcripts';
import { RecentExperiences } from '../../src/main/companion-bot/recent-memory';
import { BotDshBrain, type BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService } from '../../src/main/companion-bot/memory-service';
import { BotService } from '../../src/main/companion-bot/service';
import { createBotNativeHost } from '../fixtures/bot-native-host';
import type { BotMemoryGraph } from '../../src/shared/companion-memory-graph';

const model = { apiFormat:'openai_chat' as const, model:'fixture', baseUrl:'http://127.0.0.1', apiKey:'local-fixture', imageSupport:'supported' as const };
const picture = () => sharp({ create:{width:96,height:48,channels:3,background:'#dedede'} }).jpeg().toBuffer();
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(),'wlb-recent-'));
  const store = new BotStore(':memory:'), topics = new BotTopics(store);
  for (const id of ['one','two']) store.createCompanion({ id, name:id, persona:id });
  const room = store.openDirect('one'), other = store.openDirect('two');
  const journal = new PresenceLearningStore(store,root), archive = new PresenceArchive();
  const live = new LivePresenceTranscripts(store,path.join(root,'live'),async () => ({status:'ready', durationSeconds:5,
    segments:[{ startSeconds:0,endSeconds:3,text:'实时电脑音轨' }] }));
  const sources = { store,journal,live,archive:archive.recent.bind(archive) };
  const scope = {companionId:'one',conversationId:room.id,securityDomainId:room.securityDomainId};
  const ask = (content = '刚才在看什么？', conversationId = room.id, payload = {}) => {
    const {events} = store.enqueue({ conversationId, content, senderId:'user', payload });
    const event=events[0]!, topic=topics.create(conversationId,event.id,content);
    topics.bind(events,topic);
    return { event,topic };
  };
  const jpeg = await picture();
  const clip = async (start:number, words:string[], sheet = true) => {
    await journal.enqueueClip(scope, Buffer.alloc(128,1),start,start+8000);
    const job = journal.claimClip()!;
    await journal.finishClip(job,{status:'ready',segments:words.map((text,i) => ({
      startSeconds:i*7/words.length,endSeconds:(i+1)*7/words.length,text,
    }))},sheet ? jpeg : undefined);
    return job;
  };
  onTestFinished(async () => {
    archive.close();
    await Promise.all([live.close(),journal.drain()]);
    store.close();
    await rm(root,{recursive:true,force:true});
  });
  const recent = new RecentExperiences({...sources,model:()=>model});
  const read = (turn:ReturnType<typeof ask>,args:Record<string,unknown>={},proofs?:string[]) =>
    recent.read(turn.event,{operation:'read',...args},new AbortController().signal,proofs);
  return {store,scope,room,other,ask,journal,live,sources,archive,jpeg,clip,read,recent};
}

it('looks up corrected subtitles and scoped previews before a diary exists only when requested', async () => {
  const f = await fixture(), start = Date.now()-33000;
  const job = await f.clip(start,['错误的识别','电脑上一个视频']);
  await f.journal.add(f.scope,'screen',f.jpeg,start+13000,start+13000);
  const row = f.journal.recent(f.scope,start,Date.now()).find(r => r.kind==='audio' && r.text==='错误的识别')!;
  await f.journal.editObservation(f.scope,row.day,{action:'correct',kind:'audio',id:row.id,batchId:row.batch,revision:0,text:'西海岸王子'});
  const turn = f.ask('笑死这个西海岸王子');
  const fetch=vi.spyOn(f.journal,'observationMedia');
  const info=f.recent.overview(turn.event,{operation:'overview'});
  expect(info.periods[0]).toMatchObject({id:row.batch,canRequest:true});
  expect(JSON.stringify(info)).not.toContain('西海岸王子');
  expect((await f.read(turn,{source:'chat'})).result.entries).toEqual([]);
  expect((await f.read(turn)).result.observationImages).toHaveLength(0);
  expect(fetch).not.toHaveBeenCalled();
  const {result,proofs} = await f.read(turn,{source:'desktop',periodId:row.batch});
  expect(JSON.stringify(result)).toContain('西海岸王子');
  expect(JSON.stringify(result)).not.toContain('错误的识别');
  expect(result.observationImages).toHaveLength(2);
  expect(result.entries.filter(item=>item.image).map(item=>item.image)).toEqual([1,2]);
  expect(result.entries.some(e=>e.sheet)).toBe(true);
  expect(f.recent.acceptsDiary(turn.event.id,'电脑上一个视频')).toBe(false);
  expect(f.recent.acceptsDiary(turn.event.id,'陪伴时听到了一段解说。')).toBe(true);
  const plain=new RecentExperiences({...f.sources,model:()=>({...model,imageSupport:'unsupported'})});
  expect((await plain.read(turn.event,{operation:'read',source:'desktop'},new AbortController().signal)).result)
    .toMatchObject({observationImages:[],imageStatus:expect.stringContaining('不支持')});
  expect(JSON.stringify(result.recent)).not.toContain('西海岸王子');
  expect(f.journal.observations(f.scope,row.day).batches[0]?.stage).toBe('collecting');
  await f.journal.editObservation(f.scope,row.day,{action:'include',kind:'clip',id:job.id,batchId:row.batch,revision:0,included:false});
  await f.clip(start+14000,['后到的转写'],false);
  const replay = (await f.read(turn,{source:'desktop',periodId:row.batch},proofs)).result;
  expect(JSON.stringify(replay)).not.toMatch(/西海岸王子|后到的转写|电脑上一个视频/u);
  expect(replay.observationImages).toHaveLength(1);
  f.store.withdrawSources('one',f.scope.securityDomainId,[row.batch]);
  expect((await f.read(turn,{source:'desktop',periodId:row.batch})).result.entries).toEqual([]);
});

it('bounds time, sources and hints, and closes the pending view when an observation is processed', async () => {
  const f = await fixture(), now=Date.now();
  await f.clip(now-4*3600000,['早上的亚索']);
  await f.clip(now+20000,['提问后的解说']);
  await f.clip(now-43000,['西海岸王子解说',...Array.from({length:20},(_,i) => '过场'+i)]);
  const turn = f.ask('不是，这是我刚刚在看的，西海岸王子');
  expect(f.recent.reminder(turn.event)).toContain('提前整理');
  const answer=(await f.read(turn,{source:'audio',query:'西海岸王子'})).result;
  expect(JSON.stringify(answer)).not.toMatch(/早上的亚索|提问后的解说/u);
  expect(JSON.stringify(answer)).toContain('西海岸王子解说');
  expect(JSON.stringify(answer)).toContain('过场19');
  expect(answer.entries).toHaveLength(8);
  expect(answer.partial).toBe(true);
  await expect(f.read(turn,{minutes:61})).rejects.toThrow();
  await expect(f.read(turn,{before:new Date(now+3600000).toISOString()})).rejects.toThrow();
  const info = f.recent.overview(turn.event,{operation:'overview'});
  const periodId = info.recommendation!.periodId;
  expect(f.recent.organize(turn.event,{operation:'organize',periodId}).status).toBe('requested');
  expect(f.recent.organize(turn.event,{operation:'organize',periodId}).status).toBe('pending');
  f.store.taskTransaction(sql=>sql.prepare("UPDATE bot_presence_batches SET state='learned' WHERE id=?").run(periodId));
  expect((await f.read(turn,{periodId,source:'desktop'})).result.count).toBe(0);
  expect(f.recent.overview(turn.event,{operation:'overview'}).periods.some(p=>p.id===periodId)).toBe(false);
});

it('respects turn restrictions, audience boundaries and archive clearing, including quiet live observations', async () => {
  const f = await fixture(), now=Date.now();
  const entry=f.archive.add(f.room.id,'screen',f.jpeg,now-2000);
  const turn = f.ask();
  entry.observation={text:'画面里有个计分板',epoch:f.store.getLane(turn.event.laneId)!.epoch,eventId:'observation'};
  f.archive.finish(f.archive.claim(f.room.id),true);
  const id = await f.live.accept('one',f.room.id,Buffer.alloc(80,1),now-9000,now-4000);
  await f.live.wait(id,new AbortController().signal);
  const {result,proofs}=await f.read(turn,{source:'desktop'});
  expect(JSON.stringify(result.entries)).toContain('画面里有个计分板');
  expect(JSON.stringify(result.entries)).toContain('实时电脑音轨');
  expect(result.observationImages).toHaveLength(1);
  const group = f.store.createGroup({title:'测试群',memberIds:['one','two'],participationMode:'all'});
  await expect(f.read(f.ask('刚才发生什么',group.id))).rejects.toThrow();
  expect((await f.read(f.ask('刚才的内容',f.other.id))).result.count).toBe(0);
  const remote=f.ask();
  f.store.setMetadata('message-origin:'+remote.event.sourceMessageRecordId,JSON.stringify({kind:'router',id:'gateway:1'}));
  await expect(f.read(remote)).rejects.toThrow();
  for (const memoryScope of [{mode:'off'},{mode:'range',fromDate:'2026-12-01',toDate:'2026-12-29'}]) {
    await expect(f.read(f.ask('刚才屏幕里是谁',f.room.id,{memoryScope}))).rejects.toThrow();
  }
  await f.live.clear('one',f.room.id);
  await f.archive.clear(f.room.id);
  expect((await f.read(turn,{source:'desktop'},proofs)).result.entries).toEqual([]);
});

it('keeps the last completed still when typing stops the heartbeat and removes it when clearing',async()=>{
  const f=await fixture(),now=Date.now();
  f.archive.add(f.room.id,'screen',f.jpeg,now-3000);
  const last=f.archive.add(f.room.id,'screen',f.jpeg,now-1000);
  f.archive.keepLastStill(f.room.id);
  f.archive.discardPending(f.room.id);
  expect(f.archive.list(f.room.id)).toMatchObject([{id:last.id,status:'archived'}]);
  expect(f.archive.claim(f.room.id)).toEqual([]);
  const turn=f.ask();
  expect((await f.read(turn,{source:'screen'})).result.observationImages).toHaveLength(1);
  await f.archive.clear(f.room.id);
  expect((await f.read(turn,{source:'screen'})).result.count).toBe(0);
});

function memoryFixture(root:string) {
  const memory = new BotMemoryService({root,runtime:async()=>{throw Error('No runtime');},embedding:async()=>{throw Error('No embedding');}});
  vi.spyOn(memory,'withdrawnSources').mockResolvedValue({revision:'0',sourceMessageIds:[],sourceEventIds:[]});
  vi.spyOn(memory,'appendHistory').mockResolvedValue({archived:true});
  vi.spyOn(memory,'prepareTurn').mockImplementation(async ({scope,requestId,messages}) => ({
    scope, requestId, messages, nativeContext:'旧手记在早上', events:[], metadata:{}, inputHash:'fixture', status:'ready',
  }));
  vi.spyOn(memory,'finishTurn').mockResolvedValue({recorded:true});
  vi.spyOn(memory,'messageMemory').mockImplementation(async (_scope,requestId) => ({requestId,status:'unavailable',truncated:false,
    citations:[],notes:[],writes:[],dependencies:[]}));
  return memory;
}

it('discloses evidence only after an explicit tool call on an actual foreground turn even when indexing is busy', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'wlb-recent-service-'));
  const memory=memoryFixture(root);
  const brain = new BotDshBrain({getHost:async()=>{throw Error('No host');}});
  const dispatches: BotDshRun[] = [];
  const replies:Record<string,{ok:boolean;result?:{periods?:{id:string;kind:string}[]}}> = {};
  vi.spyOn(brain,'run').mockImplementation(async input => {
    input.beforeSendTurn?.();
    input.onAdmitted?.();
    dispatches.push(input);
    if (dispatches.length===3) {
      const call=async (callId:string,name:string,args:object,session=BotDshBrain.sessionId(input.laneId),key=callId) => {
        const response = await fetch(input.callback.url, {
          method:'POST',headers:{authorization:'Bearer '+input.callback.token,'content-type':'application/json'},
          body:JSON.stringify({laneId:input.laneId,eventId:input.eventId,nativeSessionId:session,callId,name,args}),
        });
        replies[key]=await response.json() as typeof replies[string];
      };
      await call('guide','companion_guide',{topic:'experience'});
      await call('denied','memory_experience',{operation:'read'},'child');
      await call('info','memory_experience',{operation:'overview'});
      await call('chat','memory_experience',{operation:'read',source:'chat'});
      await call('screen','memory_experience',{operation:'read',source:'screen'});
      await call('screen','memory_experience',{operation:'read',source:'screen'},undefined,'replay');
      const periodId=replies.info?.result?.periods?.find(p=>p.kind==='conversation')?.id;
      await call('queue','memory_experience',{operation:'organize',periodId});
      await call('queue','memory_experience',{operation:'organize',periodId},undefined,'queueReplay');
    }
    return {text:'伙伴回复',sessionId:input.laneId,eventId:input.eventId,status:'succeeded'};
  });
  const service = new BotService({root,brain,memory,model:()=>model,onEvent:()=>{}});
  try {
    const id = (await service.handle({type:'state'})).snapshot!.companions[0]!.id;
    const room=service.store.openDirect(id);
    const send=async (content:string) => {
      const result=await service.handle({type:'message.send',conversationId:room.id,requestId:content,content,newTopic:true});
      const event=service.store.eventForReply(result.replyMessageIds![0]!)!;
      await vi.waitFor(()=>expect(service.store.getEvent(event.id)?.status).toBe('done'),{timeout:4000});
      return event;
    };
    await send('刚刚把游戏地图命名为青石峡');
    vi.spyOn(memory,'isBusy').mockReturnValue(true);
    const now=Date.now();
    const jpeg=await picture();
    await service.presenceLearningStore.add(service.presenceLearningScope(room.id),'screen',jpeg,now-2000,now-2000);
    const media=vi.spyOn(service.presenceLearningStore,'observationMedia');
    const second=await send('笑死这个西海岸王子');
    expect(media).not.toHaveBeenCalled();
    expect(service.store.getMetadata('vcp-turn:'+second.id)).not.toContain('memory_experience');
    const current=await send('刚才定的名字是什么，屏幕有什么？');
    const run=dispatches.find(d=>d.eventId===current.id)!;
    expect(run.memoryContext).toBe('');
    expect(run.prompt).not.toContain('青石峡');
    expect(run.workerTools?.find(tool=>tool.name==='companion_guide')?.description).toContain('experience');
    expect(replies.guide).toMatchObject({ok:true,result:{tools:['memory_experience']}});
    expect(replies.denied?.ok).toBe(false);
    expect(replies.info?.ok).toBe(true);
    expect(JSON.stringify(replies.info)).not.toContain('青石峡');
    expect(JSON.stringify(replies.chat)).toContain('青石峡');
    expect(JSON.stringify(replies.screen)).not.toContain('青石峡');
    expect(replies.screen).toMatchObject({ok:true,result:{observationImages:[{data:expect.any(String)}]}});
    expect(replies.replay).toEqual(replies.screen);
    expect(replies.queue).toMatchObject({ok:true,result:{status:'requested'}});
    expect(replies.queueReplay).toEqual(replies.queue);
    for (const key of ['vcp-turn:','native-input:','native-memory-input:', 'effect:']) {
      const value = service.store.getMetadata(key+current.id+(key==='effect:'?':chat':'')) ?? '';
      expect(value).not.toContain('青石峡');
      expect(value).not.toContain(jpeg.toString('base64'));
    }
    expect(JSON.parse(service.store.getMetadata('effect:'+current.id+':screen')!)).toEqual({
      fingerprint:expect.any(String),proofs:[expect.any(String)],
    });
    const result = await service.handle({type:'memory.graph',conversationId:room.id,companionId:id,messageId:current.replyMessageId});
    expect(result.memory).toMatchObject({recorded:true,nodes:expect.arrayContaining([
      expect.objectContaining({kind:'recent',operation:'read',recent:expect.arrayContaining([expect.objectContaining({kind:'chat'})])}),
      expect.objectContaining({kind:'recent',operation:'read',recent:[expect.objectContaining({kind:'screen'})]}),
      expect.objectContaining({kind:'recent',operation:'organize'}),
    ])});
  } finally { await service.shutdown(); await rm(root,{recursive:true,force:true}); }
},20000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('runs the native guided tool against a real BotService and pending journals on a new topic',async()=>{
  const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  const turns:string[]=[];
  const catalog:string[][]=[];
  const server=createServer(async (request,response)=>{
    const chunks:Buffer[]=[];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    turns.push(JSON.stringify(body.messages));
    catalog.push(body.tools.map((tool:{function:{name:string}})=>tool.function.name));
    const step = [
      {name:'companion_guide',args:{topic:'experience'}},
      {name:'memory_experience',args:{operation:'read',source:'chat'}},
      {name:'memory_experience',args:{operation:'read',source:'desktop'}},
    ][turns.length-1];
    const delta=step ? {tool_calls:[{index:0,id:'guided-'+turns.length,type:'function',function:{
      name:step.name,arguments:JSON.stringify(step.args),
    }}]} : {content:'完成'};
    response.writeHead(200,{'content-type':'text/event-stream'});
    response.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n'
      +'data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:step?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const address=server.address();
  if (!address || typeof address==='string') throw Error('Missing provider port');
  const root=path.join(native.root,'profile');
  const memory=memoryFixture(root);
  const client=await native.instances.ensureHost(native.instance.id);
  const brain=new BotDshBrain({getHost:async()=>({client})});
  const service=new BotService({root,memory,brain,prewarmMemory:false,onEvent:()=>{},
    model:()=>({...model,baseUrl:'http://127.0.0.1:'+address.port})});
  try {
    const room=(await service.handle({type:'state'})).snapshot!.conversations[0]!;
    const first=service.store.enqueue({conversationId:room.id,content:'新地图的名字叫临风桥',senderId:'user'}).events[0]!;
    const claim=service.store.claim({workerId:'setup'})!;
    service.store.settle({eventId:first.id,leaseToken:claim.leaseToken,status:'done',content:'好的'});
    const mark=Date.now()-15000, scope=service.presenceLearningScope(room.id);
    await service.presenceLearningStore.add(scope,'screen',await picture(),mark,mark);
    const response=await service.handle({type:'message.send',requestId:'guided',newTopic:true,conversationId:room.id,content:'我刚才提过哪个地方？屏幕上有什么？'});
    const id=response.replyMessageIds![0]!;
    await vi.waitFor(()=>expect(service.store.getMessage(id)?.status).toBe('sent'),{timeout:45000,interval:100});
    expect(catalog[0]).not.toContain('memory_experience');
    expect(catalog[1]).toContain('memory_experience');
    expect(turns[0]).toContain('旧手记在早上');
    expect(turns.slice(0,2).join('')).not.toContain('临风桥');
    expect(turns[2]).toContain('临风桥');
    expect(turns[2]).not.toContain('data:image/jpeg');
    expect(turns[3]).toContain('data:image/jpeg');
    const graph=await service.handle({type:'memory.graph',conversationId:room.id,companionId:scope.companionId,messageId:id});
    expect((graph.memory as BotMemoryGraph).nodes.filter(node=>node.kind==='recent')).toHaveLength(2);
  } finally {
    try { await service.shutdown(); } finally {
      server.closeAllConnections();server.close();await native.close();
    }
  }
},90000);
