import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { PresenceLearningStore, hasPresenceLearningWork } from '../../src/main/companion-bot/presence-learning-store';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotMaintenanceStore } from '../../src/main/companion-bot/memory-maintenance-store';
import { COMPANION_IDLE_MAINTENANCE } from '../../src/shared/companion-bot-maintenance';

const minute=60_000,at=new Date(2026,11,7,9).getTime(),day='2026-12-07';
async function fixture() {
  const temp=await mkdtemp(path.join(os.tmpdir(),'observation-reader-'));
  const store=new BotStore(path.join(temp,'bot.sqlite'));
  const journal=new PresenceLearningStore(store,path.join(temp,'media'));
  onTestFinished(async()=>{
    await journal.drain();
    store.close();
    await rm(temp,{recursive:true,force:true,maxRetries:3});
  });
  store.createCompanion({id:'notebook',name:'纸鸢',persona:'记录纸艺'});
  const room=store.openDirect('notebook',true),other=store.openDirect('notebook');
  const scope={companionId:'notebook',conversationId:room.id,securityDomainId:room.securityDomainId};
  const otherScope={...scope,conversationId:other.id,securityDomainId:other.securityDomainId};
  return {store,journal,scope,otherScope,
    screen:(when:number,bytes=Buffer.from('original screenshot'))=>journal.add(scope,'screen',bytes,when,when),
    withdraw:(id:string)=>store.taskTransaction(sql=>sql.prepare('INSERT INTO bot_withdrawn_sources VALUES(?,?)')
      .run(createHash('sha256').update(JSON.stringify([scope.companionId,scope.securityDomainId])).digest('hex'),id))};
}

it('pages original observations and shows durable progress without claiming diary or ASR work', async()=>{
  const f=await fixture();
  const clock=vi.spyOn(Date,'now').mockReturnValue(at);
  onTestFinished(()=>clock.mockRestore());
  const bytes=Buffer.alloc(90,3);
  await f.screen(at);
  const stop=f.journal.observeMessages(f.scope);
  clock.mockReturnValue(at+1200);
  const message=f.store.enqueue({conversationId:f.scope.conversationId,senderId:'user',content:'给这页纸写个日期。',sourceMessageId:'first'}).message;
  stop();
  f.store.enqueue({conversationId:f.scope.conversationId,senderId:'user',content:'私下说的话',sourceMessageId:'second'});
  const page=(offset=0,limit=30,batchId?:string)=>f.journal.observations(f.scope,day,{offset,limit,batchId});
  expect(page().batches).toMatchObject([{stage:'collecting',eligibleAt:at+90*minute}]);
  await f.journal.enqueueClip(f.scope,bytes,at,at+4000);
  const first=page(0,2);
  expect(first.batches).toHaveLength(1);
  const batchId=first.batches[0]!.id;
  expect(first.batches[0]).toEqual({id:batchId,from:at,to:at+4000,stage:'preprocessing',eligibleAt:at+90*minute,editable:true,canReview:true});
  expect(first.nextOffset).toBe(2);
  const all=[...first.items,...page(first.nextOffset).items];
  expect(all.map(r=>r.kind)).toEqual(['message','clip','screen']);
  expect(all[0]).toMatchObject({id:message.id,text:message.content,sender:message.senderName});
  const clip=all[1]!,screen=all[2]!;
  expect(clip).toMatchObject({processing:'pending',fileState:'available'});
  expect(await f.journal.observationMedia(f.scope,day,clip.id)).toEqual({mimeType:'video/webm',bytes});
  expect((await f.journal.observationMedia(f.scope,day,screen.id))?.bytes.toString()).toBe('original screenshot');
  expect(await f.journal.observationMedia(f.scope,day,message.id)).toBeUndefined();
  expect(page(0,5,'unknown')).toMatchObject({batches:[{id:batchId}],items:[]});
  expect(f.journal.observations(f.otherScope,day)).toMatchObject({batches:[],items:[]});
  expect(await f.journal.observationMedia(f.otherScope,day,clip.id)).toBeUndefined();
  expect(await f.journal.observationMedia(f.scope,'2026-12-08',screen.id)).toBeUndefined();
  const asr=f.journal.claimClip(at)!;
  expect(page().items.find(r=>r.kind==='clip')?.processing).toBe('transcribing');
  f.journal.retryClip(asr,at);
  expect(page().items.find(r=>r.kind==='clip')?.processing).toBe('retrying');
  const retry=f.journal.claimClip(at+minute)!;
  await f.journal.finishClip(retry,{status:'ready',segments:[{startSeconds:1,endSeconds:2.25,text:'一张宣纸'}]},Buffer.from('actual contact sheet'));
  const ready=page().items;
  expect(ready.find(r=>r.kind==='clip')).toMatchObject({fileState:'available',processing:'ready',availableUntil:at+1200+60*minute});
  expect(ready.find(r=>r.kind==='audio')).toMatchObject({recordingId:clip.id,recordedAt:at,from:at+1000,to:at+2250,
    startSeconds:1,endSeconds:2.25,text:'一张宣纸'});
  const sheet=ready.find(r=>r.kind==='motion')!;
  expect((await f.journal.observationMedia(f.scope,day,sheet.id))?.bytes.toString()).toBe('actual contact sheet');
  expect((await f.journal.observationMedia(f.scope,day,clip.id))?.bytes).toEqual(bytes);
  f.withdraw(message.id);
  f.withdraw(clip.id);
  expect(page().items.map(r=>r.kind)).toEqual(['screen']);
  expect(await f.journal.observationMedia(f.scope,day,sheet.id)).toBeUndefined();
  f.withdraw(batchId);
  expect(page()).toMatchObject({batches:[],items:[]});
});

it('expires local replay on its persisted deadline before the cleanup pass without extending it on reads', async()=>{
  const f=await fixture(), clock=vi.spyOn(Date,'now').mockReturnValue(at);
  onTestFinished(()=>clock.mockRestore());
  const bytes=Buffer.alloc(44,4);
  await f.journal.enqueueClip(f.scope,bytes,at,at+4000);
  const clip=f.journal.claimClip(at)!;
  clock.mockReturnValue(at+49*minute);
  await f.journal.finishClip(clip,{status:'silent'});
  const batch=f.journal.claim(at+91*minute)!;
  f.journal.stage(batch,'观察笔记'); f.journal.complete(batch);
  const item=()=>f.journal.observations(f.scope,day,{filter:'clip'}).items[0]!;
  clock.mockReturnValue(at+109*minute-1);
  await f.journal.clean(Date.now());
  expect(item()).toMatchObject({availableUntil:at+109*minute,fileState:'available',processing:'silent'});
  expect((await f.journal.observationMedia(f.scope,day,clip.id))?.bytes).toEqual(bytes);
  clock.mockReturnValue(at+109*minute);
  expect(item()).toMatchObject({fileState:'cleared'});
  expect(await f.journal.observationMedia(f.scope,day,clip.id)).toBeUndefined();
  await f.journal.clean(Date.now());
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT raw_present FROM bot_presence_clips WHERE id=?').get(clip.id))).toEqual({raw_present:0});
});

it('revokes indivisible replay when a scoped transcript source is forgotten, independently of manual transcript edits',async()=>{
  const f=await fixture(), bytes=Buffer.alloc(50,1);
  await f.journal.enqueueClip(f.scope,bytes,at,at+4000);
  const clip=f.journal.claimClip()!;
  await f.journal.finishClip(clip,{status:'ready',segments:[{startSeconds:0,endSeconds:1,text:'第一句'},{startSeconds:2,endSeconds:3,text:'第二句'}]});
  const page=f.journal.observations(f.scope,day,{filter:'audio'});
  const [edited,revoked]=page.items;
  await f.journal.editObservation(f.scope,day,{id:edited!.id,batchId:edited!.batchId,kind:'audio',revision:0,action:'delete'});
  expect((await f.journal.observationMedia(f.scope,day,clip.id))?.bytes).toEqual(bytes);
  f.store.taskTransaction(sql=>sql.prepare('INSERT INTO bot_withdrawn_sources VALUES(?,?)').run('another-audience',revoked!.id));
  expect((await f.journal.observationMedia(f.scope,day,clip.id))?.bytes).toEqual(bytes);
  f.withdraw(revoked!.id);
  expect(await f.journal.observationMedia(f.scope,day,clip.id)).toBeUndefined();
  await f.journal.clean();
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT raw_present FROM bot_presence_clips WHERE id=?').get(clip.id))).toEqual({raw_present:0});
});

it('names the quiet interval only when it is the remaining known blocker for this companion', async()=>{
  const f=await fixture(), maintenance=new BotMaintenanceStore(f.store);
  const clock=vi.spyOn(Date,'now').mockReturnValue(at);
  onTestFinished(()=>clock.mockRestore());
  await f.screen(at);
  const batch=()=>f.journal.observations(f.scope,day).batches[0]!;
  const due=at+90*minute, lastConversation=due-15_200, quietUntil=lastConversation+COMPANION_IDLE_MAINTENANCE.quietMs;
  clock.mockReturnValue(lastConversation);
  maintenance.recordForeground('unrelated',lastConversation);
  expect(batch()).toMatchObject({stage:'collecting',eligibleAt:due});
  maintenance.recordForeground(f.scope.companionId,lastConversation);
  expect(batch()).toMatchObject({stage:'collecting',eligibleAt:quietUntil});
  clock.mockReturnValue(due);
  expect(batch()).toMatchObject({stage:'waiting-for-idle',eligibleAt:quietUntil});
  clock.mockReturnValue(quietUntil);
  expect(batch().stage).toBe('queued');
  maintenance.recordForeground(f.scope.companionId,quietUntil);
  f.store.enqueue({conversationId:f.scope.conversationId,senderId:'user',content:'还在交流',sourceMessageId:'foreground'});
  expect(f.store.hasForegroundWork(f.scope.companionId)).toBe(true);
  expect(batch().stage).toBe('queued');
});

it('preserves the distinction between reviewed material without a diary and an ordinary skipped batch', async()=>{
  const f=await fixture();
  await f.screen(at);
  const first=f.journal.observations(f.scope,day).batches[0]!.id;
  await f.screen(at+91*minute);
  f.store.taskTransaction(sql=>{
    sql.prepare("UPDATE bot_presence_batches SET state=CASE WHEN id=? THEN 'reviewed' ELSE 'discarded' END WHERE kind='batch'").run(first);
  });
  const result=f.journal.observations(f.scope,day);
  expect(result.batches.map(b=>b.stage)).toEqual(['discarded','reviewed']);
  expect(result.batches.every(b=>b.eligibleAt===undefined && !b.canReview)).toBe(true);
  expect(result.items.map(row=>row.batchId)).toEqual([first]);
});

it('shows local transcription before a manually submitted batch can wait for a quiet interval', async()=>{
  const f=await fixture(), now=at+minute;
  const clock=vi.spyOn(Date,'now').mockReturnValue(now);
  onTestFinished(()=>clock.mockRestore());
  await f.screen(at);
  await f.journal.enqueueClip(f.scope,Buffer.alloc(96,3),at,at+4500);
  const batch=()=>f.journal.observations(f.scope,day).batches[0]!;
  const {id}=batch();
  f.journal.requestReview(f.scope,day,id,now);
  new BotMaintenanceStore(f.store).recordForeground(f.scope.companionId,now);
  const eligibleAt=now+COMPANION_IDLE_MAINTENANCE.quietMs;
  expect(batch()).toMatchObject({id,stage:'preprocessing',eligibleAt});
  await f.journal.finishClip(f.journal.claimClip(now)!,{status:'silent'});
  expect(batch()).toMatchObject({id,stage:'waiting-for-idle',eligibleAt});
});

it('reports the next legal study window, never a running lease as an ETA, and retires only filesystem bytes until day expiry',async()=>{
  const f=await fixture();
  const clock=vi.spyOn(Date,'now').mockReturnValue(at);
  onTestFinished(()=>clock.mockRestore());
  await f.screen(at);
  await f.screen(at+91*minute);
  const page=()=>f.journal.observations(f.scope,day);
  clock.mockReturnValue(at+190*minute);
  expect(page().batches.map(b=>b.stage)).toEqual(['queued','queued']);
  const first=f.journal.claim()!;
  expect(page().batches.find(b=>b.id===first.id)).toEqual({id:first.id,from:at,to:at,stage:'organizing',editable:false,canReview:false});
  expect(page().batches.find(b=>b.id!==first.id)?.eligibleAt).toBe(at+181*minute);
  expect(f.journal.markDispatch(first)).toBe(true);
  new BotMaintenanceStore(f.store).recordForeground(f.scope.companionId);
  const later=page().batches.find(b=>b.id!==first.id)!;
  expect(later.stage).toBe('queued');
  expect(later.eligibleAt).toBe(at+235*minute);
  f.journal.stage(first,'已整理');
  expect(page().batches.find(b=>b.id===first.id)?.stage).toBe('indexing');
  f.journal.complete(first);
  expect(page().batches.find(b=>b.id===first.id)?.stage).toBe('learned');
  const next=new Date(2026,11,8,1).getTime();
  clock.mockReturnValue(next);
  const second=f.journal.claim()!;
  f.journal.stage(second,'也整理了');
  f.journal.complete(second);
  const daily=f.journal.claim()!;
  f.journal.stage(daily,'日记');
  f.journal.complete(daily);
  await f.journal.clean(next+61*minute);
  const retired=page().items;
  expect(retired.map(r=>r.fileState)).toEqual(['cleared','cleared']);
  expect(await f.journal.observationMedia(f.scope,day,retired[0]!.id)).toBeUndefined();
  expect(f.store.taskTransaction(sql=>hasPresenceLearningWork(sql))).toBe(false);
  await f.journal.clean(next+32*24*60*minute);
  expect(page()).toMatchObject({items:[],batches:[]});
});

it('filters every material category in SQLite before paging and measures totals for the selected batch', async () => {
  const f = await fixture();
  async function addWindow(start: number, speech: string[]) {
    await f.screen(start);
    await f.journal.enqueueClip(f.scope, Buffer.alloc(80, 7), start + 1000, start + 5000);
    const clip = f.journal.claimClip()!;
    await f.journal.finishClip(clip, { status: 'ready', segments: speech.map((text, i) =>
      ({ text, startSeconds: i, endSeconds: i + 0.5 })) }, Buffer.from('contact sheet'));
    const unsubscribe = f.journal.observeMessages(f.scope);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 6000);
    try {
      f.store.enqueue({ conversationId: f.scope.conversationId, senderId: 'user', content: '当时的私聊' });
    } finally { clock.mockRestore(); unsubscribe(); }
  }
  await addWindow(at, ['第一句', '第二句', '第三句']);
  await f.screen(at + 12_000);
  await addWindow(at + 100 * minute, ['后一批的语音']);
  // A still-untranscribed older clip belongs in its original batch.
  await f.journal.enqueueClip(f.scope, Buffer.alloc(80, 5), at + 15_000, at + 18_000);
  const whole = f.journal.observations(f.scope, day);
  const first = whole.batches.find(batch => batch.from === at)!;
  expect(whole.batches).toHaveLength(2);
  expect(whole.totals).toEqual({ screens: 3, motion: 2, clips: 3, utterances: 4, messages: 2, processingClips: 1 });
  const counts = { screens: 2, motion: 1, clips: 2, utterances: 3, messages: 1, processingClips: 1 };
  const cases = [
    { filter: 'visual', kinds: ['screen', 'motion'], size: 3 },
    { filter: 'clip', kinds: ['clip'], size: 2 },
    { filter: 'audio', kinds: ['audio'], size: 3 },
    { filter: 'message', kinds: ['message'], size: 1 },
  ] as const;
  for (const { filter, kinds, size } of cases) {
    const accepted = new Set<string>(kinds);
    const perDay = f.journal.observations(f.scope, day, { filter });
    expect(perDay.totals).toEqual(whole.totals);
    expect(perDay.items.map(row => row.id)).toEqual(whole.items.filter(row => accepted.has(row.kind)).map(row => row.id));
    const expected = perDay.items.filter(row => row.batchId === first.id).map(row => row.id);
    expect(expected).toHaveLength(size);
    const read = (offset: number) => f.journal.observations(f.scope, day, { batchId: first.id, filter, limit: 1, offset });
    for (const [offset, id] of expected.entries()) {
      const page = read(offset);
      expect(page.totals).toEqual(counts);
      expect(page.items.map(row => [row.batchId, row.id])).toEqual([[first.id, id]]);
      expect(page.nextOffset).toBe(offset + 1 < size ? offset + 1 : undefined);
    }
    expect(read(size)).toMatchObject({ items: [], totals: counts, nextOffset: undefined });
  }
});

it('rejects raw cross-midnight video from both dates, including after one adjacent range has disappeared',async()=>{
  const f=await fixture();
  const midnight=new Date(2026,11,8).getTime();
  await f.journal.enqueueClip(f.scope,Buffer.alloc(85),midnight-2000,midnight+2000);
  const left=f.journal.observations(f.scope,day).items[0]!,right=f.journal.observations(f.scope,'2026-12-08').items[0]!;
  expect(left).toMatchObject({fileState:'unavailable',to:midnight-1});
  expect(right).toMatchObject({fileState:'unavailable',from:midnight});
  expect(await f.journal.observationMedia(f.scope,day,left.id)).toBeUndefined();
  expect(await f.journal.observationMedia(f.scope,'2026-12-08',right.id)).toBeUndefined();
  f.store.taskTransaction(sql=>sql.prepare('DELETE FROM bot_presence_batches WHERE id=?').run(right.batchId));
  expect(await f.journal.observationMedia(f.scope,day,left.id)).toBeUndefined();
  await f.journal.finishClip(f.journal.claimClip()!,{status:'ready',segments:[
    {startSeconds:0.3,endSeconds:1,text:'上一天的语句'},
    {startSeconds:3,endSeconds:3.5,text:'已清理的另一天'},
  ]},Buffer.from('both days in one image'));
  const remaining=f.journal.observations(f.scope,day);
  expect(remaining.items.filter(row=>row.kind==='motion')).toEqual([]);
  expect(remaining.items.filter(row=>row.kind==='audio').map(row=>row.text)).toEqual(['上一天的语句']);
});

it('rechecks authority after asynchronous reads and withholds withdrawn or cleared media already in flight',async()=>{
  const f=await fixture();
  await f.screen(at);
  const photo=f.journal.observations(f.scope,day).items[0]!;
  const pending=f.journal.observationMedia(f.scope,day,photo.id);
  f.withdraw(photo.id);
  expect(await pending).toBeUndefined();
  await f.screen(at+1500);
  const second=f.journal.observations(f.scope,day).items[0]!;
  const reading=f.journal.observationMedia(f.scope,day,second.id);
  await f.journal.clearCompanion(f.scope.companionId);
  expect(await reading).toBeUndefined();
  expect(f.journal.observations(f.scope,day)).toMatchObject({batches:[],items:[]});
});

it('counts a dense scoped day but reads only the current page of text, including one whole oversized original',async()=>{
  const f=await fixture();
  await f.screen(at);
  const batch=f.journal.observations(f.scope,day).batches[0]!.id;
  const long='长'.repeat(110_000),latest=at+60*minute;
  f.store.taskTransaction(sql=>{
    const clip=sql.prepare(`INSERT INTO bot_presence_clips(id,companion_id,room_id,domain_id,started,ended,bytes,state,raw_present)
      VALUES(?,?,?,?,?,?,?,?,0)`);
    const range=sql.prepare('INSERT INTO bot_presence_clip_ranges(clip_id,batch_id,started,ended) VALUES(?,?,?,?)');
    const transcript=sql.prepare(`INSERT INTO bot_presence_transcripts(id,clip_id,batch_id,started,ended,start_seconds,end_seconds,content)
      VALUES(?,?,?,?,?,?,?,?)`);
    for (let i=0;i<502;i++) {
      const id='clip-'+i,from=at+i*4000;
      clip.run(id,f.scope.companionId,f.scope.conversationId,f.scope.securityDomainId,from,from+3000,70,i<500?'ready':i===500?'no-audio':'pending');
      range.run(id,batch,from,from+3000);
      if (i<500) for (let j=0;j<3;j++) transcript.run(id+'-line-'+j,id,batch,from+j*1000,from+j*1000+500,j,j+0.5,'原话 '+i+' '+j);
    }
    const say=sql.prepare(`INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at)
      VALUES(?,?,?,'user','用户','user',?,'sent','message','dense',?)`);
    const observed=sql.prepare('INSERT INTO bot_presence_messages(batch_id,message_id,observed_at) VALUES(?,?,?)');
    for (let i=0;i<1003;i++) {
      const id='say-'+i,time=i<1001?at+i*1900:latest+i;
      say.run(id,id,f.scope.conversationId,i<1001?'这是第 '+i+' 句聊天':long+i,new Date(time).toISOString());
      observed.run(batch,id,time);
    }
    sql.prepare('UPDATE bot_presence_batches SET ended=? WHERE id=?').run(latest+1002,batch);
  });
  await f.screen(at+180*minute);
  const read=(offset:number)=>f.journal.observations(f.scope,day,{batchId:batch,offset,limit:100});
  const first=read(0);
  expect(first.totals).toEqual({screens:1,motion:0,clips:502,utterances:1500,messages:1003,processingClips:1});
  expect(f.journal.observations(f.scope,day,{limit:1}).totals?.screens).toBe(2);
  expect(first.items).toHaveLength(1);
  expect(first.items[0]!.text).toBe(long+'1002');
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(Buffer.byteLength(long)+4096);
  expect(first.nextOffset).toBe(1);
  expect(read(1).items.map(i=>i.id)).toEqual(['say-1001']);
  expect(read(2).items).toHaveLength(100);
  const lastAudio=f.journal.observations(f.scope,day,{filter:'audio',batchId:batch,offset:1499,limit:10});
  expect(lastAudio.items.map(row=>row.id)).toEqual(['clip-0-line-0']);
  expect(lastAudio.nextOffset).toBeUndefined();
  const longFiltered=f.journal.observations(f.scope,day,{filter:'message',batchId:batch,limit:50});
  expect(longFiltered.items.map(row=>row.id)).toEqual(['say-1002']);
  expect(longFiltered.nextOffset).toBe(1);
  expect(Buffer.byteLength(JSON.stringify(read(2)))).toBeLessThan(64*1024);
  f.withdraw('clip-100');
  f.withdraw('say-200');
  const tail=read(3002);
  expect(tail.items).toHaveLength(0);
  expect(tail.totals).toEqual({screens:1,motion:0,clips:501,utterances:1497,messages:1002,processingClips:1});
  expect(read(3000).items).toHaveLength(1);
  expect(read(3000).nextOffset).toBeUndefined();
  expect(f.journal.observations(f.otherScope,day).totals).toEqual({screens:0,motion:0,clips:0,utterances:0,messages:0,processingClips:0});
});
