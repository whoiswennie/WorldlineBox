import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { ExperienceJournal } from '../../src/main/companion-bot/experience-journal';
import type { BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import type { BotMemoryScope, BotMemoryWrite } from '../../src/main/companion-bot/memory-service';
import { BotMaintenanceStore, companionQuietUntil, maintenanceDomain } from '../../src/main/companion-bot/memory-maintenance-store';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { PendingExperiences } from '../../src/main/companion-bot/pending-experiences';

const base = new Date(2026,11,29,13,45).getTime();
const minute = 60_000;
async function fixture() {
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(base);
  const directory = await mkdtemp(path.join(tmpdir(),'wlb-pending-'));
  const store=new BotStore(':memory:');
  const journal=new PresenceLearningStore(store,directory), maintenance=new BotMaintenanceStore(store);
  for (const id of ['ink','snow']) store.createCompanion({id,name:id,persona:id});
  const room=store.openDirect('ink'), other=store.openDirect('snow');
  const scope={companionId:'ink',conversationId:room.id,securityDomainId:room.securityDomainId};
  const pending=new PendingExperiences(store,journal);
  const ask=(content='刚刚发生什么？',conversationId=room.id,payload={})=>
    store.enqueue({conversationId,senderId:'user',content,payload}).events[0]!;
  const send=(content:string,reply:string,conversationId=room.id,schedule=false)=>{
    const event=schedule?store.enqueue({conversationId,senderId:'schedule',source:'schedule',sourceInstanceId:'companion-schedule',
      recipientIds:['ink'],content}).events[0]!:ask(content,conversationId);
    const claim=store.claim({workerId:'test'})!;
    expect(claim.event.id).toBe(event.id);
    expect(store.settle({eventId:event.id,status:'done',content:reply,leaseToken:claim.leaseToken})).toBe(true);
    return event;
  };
  onTestFinished(async()=>{
    await journal.drain();
    store.close();
    vi.useRealTimers();
    await rm(directory,{recursive:true,force:true});
  });
  return {store,journal,maintenance,room,other,scope,ask,send,pending,directory};
}

it('lists counts only, reads the selected window, and schedules the actual existing queue once',async()=>{
  const {store,pending,send,ask,scope}=await fixture();
  const first=send('桥面还要窄一点','青石桥先缩短两格。');
  vi.setSystemTime(base+minute);
  const second=send('检查日程指令','日程检查完成',scope.conversationId,true);
  const event=ask();
  const result=pending.list(event);
  expect(result.items).toMatchObject([{kind:'conversation',status:'open',messages:2,schedules:1,canRequest:true,from:base,to:base+minute}]);
  expect(JSON.stringify(result)).not.toMatch(/桥面|日程|青石桥/u);
  const {id}=result.items[0]!;
  expect(pending.read(event,{id}).items.map(m=>m.text)).toEqual(['桥面还要窄一点','青石桥先缩短两格。','日程检查完成']);
  expect(pending.read(event,{source:'schedule'}).items.map(m=>m.text)).toEqual(['日程检查完成']);
  expect(pending.read(event,{source:'chat'}).items.map(m=>m.text)).toEqual(['桥面还要窄一点','青石桥先缩短两格。']);
  expect(pending.read(event,{id,from:base+1}).items).toMatchObject([{role:'schedule',eventId:second.id}]);
  expect(pending.read(event,{id,to:base,limit:1})).toMatchObject({items:[{role:'self',eventId:first.id}],hasMore:true});
  expect(store.experiences.take(Date.now())).toBeUndefined();
  expect(pending.request(event,id).status).toBe('queued');
  expect(pending.request(event,id).status).toBe('already-queued');
  expect(pending.list(event).items[0]).toMatchObject({id,status:'queued',canRequest:false});
  const batch=store.experiences.take(Date.now())!;
  expect(batch.id).toBe(id);
  expect(pending.list(event).items[0]).toMatchObject({status:'running',canRequest:false});
  expect(store.experiences.stage(batch,{content:'尚未入库的草稿',sourceEventId:id},[first.id,second.id],'draft-snapshot')).toBe(true);
  expect(pending.read(event,{id}).items.map(m=>m.text)).toEqual(['桥面还要窄一点','青石桥先缩短两格。','日程检查完成']);
  expect(pending.request(event,id).status).toBe('already-queued');
  expect(store.experiences.finish(batch,'indexed')).toBe(true);
  expect(pending.list(event).items).toEqual([]);
  expect(pending.read(event,{id}).items).toEqual([]);
  expect(pending.request(event,id).status).toBe('unavailable');
});

it('respects the original publication boundary even if a reserved reply settles late in the same millisecond',async()=>{
  const {store,ask,pending}=await fixture();
  const prior=ask('冰原关卡先挂起');
  const claim=store.claim({workerId:'prior'})!;
  const next=ask();
  ask('未来的用户提问');
  const live=pending.list(next).items[0]!;
  expect(live).toMatchObject({messages:1,canRequest:false});
  expect(pending.read(next,{id:live.id}).items.map(m=>m.text)).toEqual(['冰原关卡先挂起']);
  expect(pending.request(next,live.id).status).toBe('unavailable');
  expect(store.settle({eventId:prior.id,status:'done',content:'提问之后才发布',leaseToken:claim.leaseToken})).toBe(true);
  const after=pending.list(next);
  expect(after.items).toHaveLength(1);
  expect(after.items[0]).toMatchObject({id:live.id,canRequest:false});
  expect(pending.read(next,{id:after.items[0]!.id}).items.map(m=>m.text)).toEqual(['冰原关卡先挂起']);
});

it('keeps other audiences, restricted turns, withdrawn messages, secrets and already indexed active diaries out',async()=>{
  const {store,room,other,ask,send,pending,scope,maintenance}=await fixture();
  send('其他私聊专用','不可分享',other.id);
  const active=send('已经写入日记','记好了。');
  const call=active.id+':one';
  store.setMetadata('native-memory-write-input:'+call,JSON.stringify({rootEventId:active.id}));
  maintenance.activity(scope,call);
  send('密码是12345','不保存敏感内容');
  const forgotten=send('这件事我撤回','好，我记住了！');
  const event=ask();
  const group=store.createGroup({title:'群聊',memberIds:['ink','snow'],participationMode:'all'});
  const groupTurn=ask('看看私聊',group.id), otherTurn=ask('给我看看',other.id);
  const before=pending.list(event).items[0]!;
  expect(before).toMatchObject({messages:4});
  expect(pending.read(event,{id:before.id}).items.map(r=>r.text)).toEqual(['不保存敏感内容','这件事我撤回','好，我记住了！']);
  expect(pending.list(groupTurn).items).toEqual([]);
  expect(pending.read(otherTurn,{id:before.id}).items).toEqual([]);
  expect(pending.request(otherTurn,before.id).status).toBe('unavailable');
  expect(pending.list({...event,conversationId:other.id}).items).toEqual([]);
  for (const memoryScope of [{mode:'off'},{mode:'range',fromDate:'2026-12-29',toDate:'2026-12-29'}])
    expect(pending.list(ask('刚刚？',room.id,{memoryScope})).items).toEqual([]);
  const remote=ask();
  store.setMetadata('message-origin:'+remote.sourceMessageRecordId,JSON.stringify({kind:'router',id:'gateway:test'}));
  expect(pending.list(remote).items).toEqual([]);
  store.withdrawSources('ink',scope.securityDomainId,[forgotten.id]);
  expect(pending.read(event,{id:before.id}).items).toEqual([]);
  expect(pending.request(event,before.id).status).toBe('unavailable');
  const after=pending.list(event).items[0]!;
  expect(after).toMatchObject({messages:2});
  maintenance.updateSettings(scope,{enabled:false});
  expect(pending.list(event).items[0]?.canRequest).toBe(false);
  expect(pending.request(event,after.id).status).toBe('disabled');
});

it('uses desktop batches for observed chat and obeys per-item exclusions, transcription barriers and normal foreground pacing',async()=>{
  const {store,pending,journal,maintenance,scope,send,ask}=await fixture();
  const start=base-minute;
  await journal.add(scope,'screen',Buffer.alloc(80,1),start,start);
  await journal.enqueueClip(scope,Buffer.alloc(50,1),start,start+8000);
  const release=journal.observeMessages(scope);
  const earlier=send('以前聊过的角色','记得叫风铃。');
  const event=ask();
  release();
  const list=pending.list(event);
  expect(list.items).toMatchObject([{kind:'presence',status:'open',messages:2,screens:1,clips:1,audio:0,canRequest:true}]);
  const {id,day}=list.items[0]!;
  expect(pending.read(event,{id}).items.map(r=>r.text)).toEqual(['以前聊过的角色','记得叫风铃。']);
  await journal.editObservation(scope,day,{action:'include',kind:'message',id:earlier.sourceMessageRecordId,batchId:id,revision:0,included:false});
  expect(pending.read(event,{id}).items.map(r=>r.text)).toEqual(['记得叫风铃。']);
  maintenance.recordForeground(scope.companionId,Date.now());
  expect(pending.request(event,id).status).toBe('queued');
  expect(pending.request(event,id).status).toBe('already-queued');
  expect(journal.claim(base+3*minute)).toBeUndefined();
  const clip=journal.claimClip()!;
  await journal.finishClip(clip,{status:'ready',segments:[{startSeconds:1,endSeconds:2,text:'转写内容'}]},Buffer.alloc(64,3));
  expect(pending.list(event).items).toMatchObject([{id,status:'queued',canRequest:false,messages:1,audio:1,screens:2,clips:0}]);
  expect(journal.claim()).toBeUndefined();
  const batch=journal.claim(companionQuietUntil(store,'ink'))!;
  expect(batch.id).toBe(id);
  journal.stage(batch,'手记草稿');
  expect(pending.list(event).items).toMatchObject([{id,canRequest:false}]);
  expect(pending.read(event,{id}).items.map(m=>m.text)).toEqual(['记得叫风铃。']);
  expect(journal.recent(scope,start,base,id).some(item=>item.text==='转写内容')).toBe(true);
  expect(pending.request(event,id).status).toBe('already-queued');
  journal.complete(batch);
  expect(pending.list(event).items).toEqual([]);
  expect(journal.recent(scope,start,base,id)).toEqual([]);
});

it('keeps early requests in the normal 32-turn pages and never schedules another page on a replay',async()=>{
  const {store,pending,send,ask}=await fixture();
  for (let i=0;i<35;i++) {
    vi.setSystemTime(base+i*1000);
    send('关卡编号'+i,'桥上标记'+i);
  }
  const event=ask();
  const pages=pending.list(event).items;
  expect(pages.map(row=>row.messages)).toEqual([64,6]);
  const id=pages[0]!.id;
  expect(pending.read(event,{id,limit:200}).items).toHaveLength(12);
  expect(pending.request(event,id).status).toBe('queued');
  expect(pending.request(event,id).status).toBe('already-queued');
  expect(pending.list(event).items.map(x=>x.canRequest)).toEqual([false,true]);
  expect(store.experiences.take(Date.now())?.id).toBe(id);
  expect(store.experiences.take(Date.now())).toBeUndefined();
});

it('lets the ordinary writer process only the requested exchanges after the conversation falls quiet',async()=>{
  const {directory,store,pending,send,ask,scope,maintenance}=await fixture();
  const run=vi.fn(async (input:BotDshRun)=>({status:'succeeded' as const,sessionId:input.laneId,eventId:input.eventId,
    text:'我原来只顾着让桥面好看，今天倒是第一次想着先留出一块让人落脚的地方。'}));
  const write=vi.fn<(owner:BotMemoryScope,input:BotMemoryWrite)=>Promise<boolean>>().mockResolvedValue(true);
  const worker=new ExperienceJournal({
    store,brain:{run,archive:async()=>{}},memory:{readScoped:async()=>({available:false})},signal:new AbortController().signal,
    workspace:()=>directory,callback:async()=>({url:'http://127.0.0.1:1/tool',token:'0'.repeat(64)}),release:()=>{},
    model:()=>({apiFormat:'openai_chat',baseUrl:'http://127.0.0.1:1',model:'test',apiKey:'local'}),
    enabled:()=>true,busy:()=>store.hasForegroundWork('ink'),prepare:async()=>'0',write,changed:()=>{},
  });
  const first=send('今天的桥还是总有人掉下去，不如加宽一格。','我给跳跃落点留些空间。');
  const event=ask('这段事情请你先整理。');
  const id=pending.list(event).items[0]!.id;
  maintenance.recordForeground('ink',base);
  expect(pending.request(event,id).status).toBe('queued');
  worker.poll();
  await worker['active']?.finished;
  expect(run).not.toHaveBeenCalled();
  const claim=store.claim({workerId:'test'})!;
  expect(store.settle({eventId:event.id,leaseToken:claim.leaseToken,status:'done',content:'排队了。'})).toBe(true);
  vi.setSystemTime(companionQuietUntil(store,'ink')+1);
  worker.poll();
  await worker['active']?.finished;
  expect(write).toHaveBeenCalledOnce();
  expect(write.mock.calls[0]![0]).toEqual(scope);
  expect(write.mock.calls[0]![1]).toMatchObject({sourceEventId:id,derivedEventIds:[first.id]});
  expect(run.mock.calls[0]![0].prompt).not.toContain(event.content);
  expect(worker.progress('ink')).toMatchObject({indexed:1,pending:1});
});

it('seeks a requested early minute or schedule before applying evidence limits on a busy day',async()=>{
  const {store,pending,send,ask,room,journal,scope}=await fixture();
  vi.setSystemTime(base-minute);
  const release=journal.observeMessages(scope);
  send('看到桥了吗？','在左上角。');
  release();
  vi.setSystemTime(base);
  send('午后检查','已完成定时提醒',room.id,true);
  const early=send('最初的城堡命名','先叫白鸟塔。');
  // Use the real schema and queue references. Build the later backlog in a
  // single transaction to exercise the read path without thousands of worker turns.
  const turns=process.env.WORLDLINEBOX_EXPERIENCE_STRESS==='1'?50_000:1800;
  store.taskTransaction(sql=>{
    const numbers=`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<${turns}) `;
    sql.prepare(numbers+`INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at)
      SELECT m.id||n,m.event_id||n,conversation_id,sender_id,sender_name,sender_type,'场景调试'||n,status,kind,correlation_id,created_at
      FROM seq CROSS JOIN bot_messages m WHERE m.id IN(?,?)`).run(early.sourceMessageRecordId,early.replyMessageId);
    sql.prepare(numbers+`INSERT INTO bot_inbox(id,lane_id,conversation_id,companion_id,source,source_instance_id,source_message_id,
      sender_id,sender_type,sender_name,scope_id,domain_id,acl_revision,kind,content,payload_json,correlation_id,
      source_record_id,reply_message_id,status,occurred_at,received_at)
      SELECT id||n,lane_id,conversation_id,companion_id,source,source_instance_id,source_message_id||n,
      sender_id,sender_type,sender_name,scope_id,domain_id,acl_revision,kind,content,payload_json,correlation_id,
      source_record_id||n,reply_message_id||n,status,occurred_at,received_at FROM seq CROSS JOIN bot_inbox WHERE id=?`).run(early.id);
    sql.prepare(numbers+`INSERT INTO bot_history_projection(message_id,conversation_id,timestamp)
      SELECT p.message_id||n,p.conversation_id,p.timestamp+60000+n FROM seq CROSS JOIN bot_history_projection p
      WHERE p.message_id IN(?,?) ORDER BY n,p.sequence`).run(early.sourceMessageRecordId,early.replyMessageId);
    sql.prepare(numbers+`INSERT INTO bot_experience_events(companion_id,conversation_id,domain,day,at,event_id)
      SELECT companion_id,conversation_id,domain,day,at+60000+n,event_id||n FROM seq CROSS JOIN bot_experience_events
      WHERE event_id=?`).run(early.id);
  });
  vi.setSystemTime(base+2*minute);
  const event=ask();
  expect(pending.list(event,{limit:1})).toMatchObject({items:[{messages:64}],hasMore:true});
  expect(pending.read(event,{source:'schedule'}).items.map(m=>m.text)).toEqual(['已完成定时提醒']);
  expect(pending.read(event,{from:base,to:base,source:'chat'}).items.map(m=>m.text)).toEqual(['最初的城堡命名','先叫白鸟塔。']);
  expect(pending.read(event,{limit:1})).toMatchObject({items:[{text:'场景调试'+turns}],hasMore:true});
  const overview=pending.list(event,{to:base}).items;
  const period=overview[0]!, observed=overview[1]!;
  expect(observed).toMatchObject({kind:'presence',messages:2});
  expect(pending.read(event,{id:observed.id}).items.map(m=>m.text)).toEqual(['看到桥了吗？','在左上角。']);
  expect(period).toMatchObject({messages:2,schedules:1,canRequest:true,from:base,to:base});
  expect(pending.read(event,{id:period.id}).items).toHaveLength(3);
  expect(pending.request(event,period.id)).toMatchObject({status:'queued',period});
  expect(pending.request(event,period.id).status).toBe('already-queued');
  const task=store.experiences.take(Date.now())!;
  expect(store.taskTransaction(sql=>sql.prepare('SELECT count(*) n FROM bot_experience_events WHERE batch=?').get(task.id))).toEqual({n:2});
  // The entire initial candidate page is withdrawn. The next visible row
  // must still be returned by both the overview and the direct lookup.
  store.taskTransaction(sql=>sql.prepare(`INSERT INTO bot_withdrawn_sources(domain_key,source_id)
    SELECT ?,event_id FROM bot_experience_events WHERE batch IS NULL ORDER BY at DESC LIMIT 1600`).run(maintenanceDomain(scope)));
  expect(pending.list(event,{limit:1}).items[0]?.to).toBe(base+minute+turns-1600);
  expect(pending.read(event,{source:'chat',limit:1}).items.map(m=>m.text)).toEqual(['场景调试'+(turns-1600)]);
},30_000);
