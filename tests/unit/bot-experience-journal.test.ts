import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { reviewProgress } from '../../src/main/companion-bot/daily-review-store';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { ExperienceJournal } from '../../src/main/companion-bot/experience-journal';
import { experienceQuiet } from '../../src/main/companion-bot/experience-queue';
import type { BotMemoryScope, BotMemoryService, BotMemoryWrite } from '../../src/main/companion-bot/memory-service';
import { BotMaintenanceStore, companionForegroundPrefix, companionQuietUntil } from '../../src/main/companion-bot/memory-maintenance-store';
import { hasCompanionBackgroundWork } from '../../src/main/companion-bot/schedules';
import { BotStore } from '../../src/main/companion-bot/store';
import type { BotConversation } from '../../src/main/companion-bot/types';

const base = new Date(2026, 11, 10, 9).getTime();
const minute = 60_000;
function fixture(withNotes=false) {
  vi.useFakeTimers({toFake:['Date']});
  vi.setSystemTime(base);
  const root = mkdtempSync(path.join(tmpdir(),'wlb-experience-run-'));
  const file = path.join(root,'store.sqlite');
  let store = new BotStore(file);
  for (const id of ['ink','cloud']) store.createCompanion({id,name:id,persona:'我画候鸟，随身带着水彩笔。'});
  const direct=store.openDirect('ink');
  const send = (text:string, room:BotConversation=direct, sender='user', recipient='ink', source:'user'|'companion'|'schedule'='user', answer='我会给黄昏那一页留些空白。') => {
    const event=store.enqueue({conversationId:room.id,senderId:sender,content:text,source,recipientIds:[recipient],
      ...(source==='schedule' && {sourceInstanceId:'companion-schedule',payload:{scheduleTitle:'检查潮汐'}})}).events[0]!;
    const claim=store.claim({workerId:'fixture'})!;
    expect(store.settle({eventId:event.id,leaseToken:claim.leaseToken,status:'done',content:answer})).toBe(true);
    return event;
  };
  const run=vi.fn(async (input:BotDshRun)=>({status:'succeeded' as const,sessionId:input.laneId,eventId:input.eventId,
    text:'本以为水彩能画下每一只鸟。听过今天的建议，我想先把那片河滩的轮廓留下，看看留白会不会更好。'}));
  const write=vi.fn<(scope:BotMemoryScope,input:BotMemoryWrite)=>Promise<boolean>>().mockResolvedValue(true);
  const read=vi.fn(async()=>({available:false}));
  const indexed=vi.fn<BotMemoryService['indexedReceipts']>().mockResolvedValue([]);
  const workspaceNote=vi.fn<BotMemoryService['workspaceNote']>();
  const enabled=vi.fn(()=>true);
  const busy=vi.fn(()=>false);
  const receipt=vi.fn<(scope:BotMemoryScope,input:BotMemoryWrite,signal:AbortSignal)=>Promise<'indexed'|'withdrawn'|'pending'|'absent'>>().mockResolvedValue('absent');
  const prepare=vi.fn(async()=>'0');
  const apiKey=vi.fn(()=>'test');
  const errors:unknown[]=[];
  function runtime() {
    return new ExperienceJournal({store,brain:{run,archive:async()=>{}},memory:{readScoped:read,indexedReceipts:indexed,...(withNotes?{workspaceNote}:{})},signal:new AbortController().signal,
      workspace:()=>root, callback:async()=>({url:'http://127.0.0.1:1/tool',token:'0'.repeat(64)}),release:()=>{},
      model:()=>({apiFormat:'openai_chat',baseUrl:'http://127.0.0.1:1',model:'local',apiKey:apiKey()}),
      enabled,busy,prepare,receipt,write,changed:()=>{},report:reason=>errors.push(reason)});
  }
  let journal=runtime();
  const advance=async (milliseconds=experienceQuiet+minute)=>{
    vi.setSystemTime(Date.now()+milliseconds);
    journal.poll();
    await journal['active']?.finished;
    expect(errors).toEqual([]);
  };
  const restart=()=>{store.close();store=new BotStore(file);journal=runtime();};
  onTestFinished(()=>{ vi.useRealTimers(); store.close(); rmSync(root,{recursive:true,force:true}); });
  return {get store(){return store;},file,direct,advance,send,restart,write,run,read,indexed,workspaceNote,enabled,busy,receipt,prepare,apiKey,errors,
    progress:(id='ink')=>journal.progress(id),get journal(){return journal;}};
}


const noteId=(id:string)=>createHash('sha256').update(id).digest('hex');
function writingDay() {
  const f=fixture(true);
  const scope={companionId:'ink',conversationId:f.direct.id,securityDomainId:f.direct.securityDomainId};
  const entries=new Map<string,{sourceEventId:string;content:string;checksum:string;indexState:string}>();
  const put=(source:string,body:string,root=source)=>{
    entries.set(noteId(source),{sourceEventId:root,content:body,checksum:noteId(body).slice(0,32),indexState:'indexed'});
  };
  const active=(body:string)=>{
    const event=f.send(body);
    const note=event.id+':live';
    f.store.setMetadata('native-memory-write-input:'+note,JSON.stringify({rootEventId:event.id}));
    new BotMaintenanceStore(f.store).activity(scope,note);
    put(note,body,event.id);
    return note;
  };
  f.workspaceNote.mockImplementation(async (s,{id})=>{
    expect(s).toEqual(scope);
    return {id,...entries.get(id),tags:[]};
  });
  return {f,scope,entries,active,put};
}

it('reviews a proactive diary and a different chat note once, and does not count a review as new evidence',async()=>{
  const {f,active,put}=writingDay();
  const one=active('我当时以为那张留白的画没有完成。');
  f.send('后来发现，河滩边没有落笔的地方正好是一道光。');
  await f.advance();
  const two=f.write.mock.calls[0]![1].sourceEventId;
  put(two,'他指了指河滩上的那道光。');
  expect(reviewProgress(f.store,'ink',Date.now())).toMatchObject({day:'2026-12-10',state:'waiting',at:new Date(2026,11,11).getTime()});
  f.restart();
  await f.advance(24*60*minute);
  expect(f.run).toHaveBeenCalledTimes(2);
  expect(f.run.mock.calls[1]![0].system).toContain('一日回顾');
  expect(f.run.mock.calls[1]![0].prompt).toContain('没有完成');
  const review=f.write.mock.calls[1]![1];
  expect(review.tags).toContain('一日回顾');
  expect(review.diaryDate).toBe('2026-12-10');
  expect(review.derivedNoteIds).toEqual([noteId(one),noteId(two)]);
  expect(review.sourceEventId).toMatch(/^daily-review-/u);
  expect(reviewProgress(f.store,'ink',Date.now())).toBeUndefined();
  f.restart();
  await f.advance(3*24*60*minute);
  expect(f.write).toHaveBeenCalledTimes(2);
  expect(f.progress().indexed).toBe(1);
  f.store.withdrawSources('ink',f.direct.securityDomainId,[one]);
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT status FROM bot_experience_journals WHERE id=?').get(review.sourceEventId))).toEqual({status:'withdrawn'});
});

it('shares one daily review for desktop and active sources, preserving source labels on the timeline',async()=>{
  const {f,scope,active,put}=writingDay();
  const journal=new PresenceLearningStore(f.store,path.join(path.dirname(f.file),'frames'));
  try {
    const id=active('我提议午后先把画留在窗边。');
    const desktop='a'.repeat(64);
    put(desktop,'您把画放到窗边，直到傍晚才收起来。');
    f.store.taskTransaction(sql=>{
      sql.prepare("INSERT INTO bot_presence_days VALUES('sun',?,?,?,'2026-12-10',1)").run('ink',f.direct.id,scope.securityDomainId);
      sql.prepare(`INSERT INTO bot_presence_batches(id,day_id,kind,state,started,ended,next_due,draft,growth_path)
        VALUES(?,'sun','batch','learned',?,?,?,'手记',?)`).run(desktop,base,base+minute,base,f.store.growth.ensure('ink').id);
    });
    await f.advance();
    expect(f.run).not.toHaveBeenCalled();
    expect(journal.claim(base+24*60*minute)).toBeUndefined();
    await f.advance(24*60*minute);
    expect(f.run).toHaveBeenCalledOnce();
    expect(f.write.mock.calls[0]![1].derivedNoteIds).toEqual(expect.arrayContaining([noteId(id),noteId(desktop)]));
    const rows=journal.observations(scope,'2026-12-10',{experiences:true}).items.filter(item=>item.kind==='journal');
    expect(rows.map(r=>r.journalKind).sort()).toEqual(['active','batch','day']);
    expect(rows.find(r=>r.journalKind==='active')?.noteId).toBe(noteId(id));
    f.store.taskTransaction(sql=>sql.prepare("UPDATE bot_presence_days SET dirty=1 WHERE id='sun'").run());
    expect(journal.claim()).toBeUndefined();
    expect(f.store.taskTransaction(sql=>sql.prepare("SELECT dirty FROM bot_presence_days WHERE id='sun'").get())).toEqual({dirty:0});
  } finally {await journal.drain();}
});

it('keeps a delayed active write on its original day when VCP confirms it after midnight',()=>{
  const {f,scope,active}=writingDay();
  active('早上我开始为钟楼描线。');
  const event=f.send('我赶在午夜之前完成了钟楼的画。');
  const note=event.id+':live';
  f.store.setMetadata('native-memory-write-input:'+note,JSON.stringify({rootEventId:event.id,diaryDate:'2026-12-10'}));
  vi.setSystemTime(base+24*60*minute);
  new BotMaintenanceStore(f.store).activity(scope,note);
  expect(reviewProgress(f.store,'ink',Date.now())).toMatchObject({day:'2026-12-10',state:'waiting',at:Date.now()});
});

it('removes an active diary withdrawn by VCP note id before a daily review',async()=>{
  const {f,active,scope}=writingDay();
  const one=active('傍晚我把画放到窗边。');
  active('我忽然想换一张新纸。');
  f.store.withdrawSources('ink',scope.securityDomainId,[noteId(one)]);
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT status FROM bot_diary_entries WHERE id=?').get(one))).toEqual({status:'withdrawn'});
  expect(reviewProgress(f.store,'ink',Date.now())).toBeUndefined();
  await f.advance();
  await f.advance(24*60*minute);
  expect(f.run).not.toHaveBeenCalled();
});

it('does not call the model for duplicate, archived or single entries',async()=>{
  const {f,active,entries}=writingDay();
  const one=active('我把画放在了窗边。');
  active('我把画放在了窗边。');
  const archived=active('我已经改变了主意。');
  entries.get(noteId(archived))!.indexState='archived';
  await f.advance();
  await f.advance(24*60*minute);
  expect(f.run).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
  expect(entries.get(noteId(one))).toBeDefined();
});

it('reuses an indexed daily review after an interrupted receipt and checks for changed sources before writing',async()=>{
  const {f,active}=writingDay();
  active('我想在画上留下橙红的晚霞。');
  active('原来只用水就能把晚霞晕开。');
  await f.advance();
  f.write.mockRejectedValueOnce(Object.assign(Error('unconfirmed'),{code:'MEMORY_SYNC_TIMEOUT'}));
  await f.advance(24*60*minute);
  expect(reviewProgress(f.store,'ink',Date.now())?.state).toBe('retry');
  f.restart();
  f.receipt.mockResolvedValue('indexed');
  await f.advance(6*minute);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write).toHaveBeenCalledOnce();
  expect(reviewProgress(f.store,'ink',Date.now())).toBeUndefined();
});

it('does not publish a daily review if the diary changed during inference',async()=>{
  const {f,active,entries}=writingDay();
  active('今天傍晚，晚霞是橙红色的。');
  const two=active('第二次我没有再用朱红色。');
  await f.advance();
  f.run.mockImplementationOnce(async input=>{
    entries.get(noteId(two))!.checksum='f'.repeat(32);
    return {status:'succeeded',sessionId:input.laneId,eventId:input.eventId,text:'我改变了之前的构图，试着让窗前的光落在画布之外。'};
  });
  await f.advance(24*60*minute);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write).not.toHaveBeenCalled();
});

it('does no model work for a quiet day, routine receipts, an empty schedule, existing live notes or disabled maintenance',async()=>{
  const f=fixture();
  await f.advance();
  expect(hasCompanionBackgroundWork(f.file)).toBe(false);
  f.send('谢谢！');
  f.send('检查潮汐',f.direct,'schedule','ink','schedule','暂无变化。');
  const noted=f.send('先写进日记的那份观鸟心得');
  f.store.setMetadata('native-memory-write-input:'+noted.id+':call','{}');
  f.indexed.mockResolvedValueOnce([{id:noted.id+':call',state:'indexed'}]);
  await f.advance();
  expect(f.read).not.toHaveBeenCalled();
  f.enabled.mockReturnValue(false);
  f.send('今天一起把速写拿到河边看吧。');
  await f.advance();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});

it('folds the day into a single source-linked diary, waits for quiet and never replays it on restart',async()=>{
  const f=fixture();
  const first=f.send('我想看看那片滩涂上的白鹭。');
  await f.advance(20*minute);
  const second=f.send('我搬家');
  await f.advance(15*minute);
  expect(f.run).not.toHaveBeenCalled();
  expect(hasCompanionBackgroundWork(f.file)).toBe(true);
  f.restart();
  await f.advance(16*minute);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[0]![0].prompt).toContain('我搬家');
  const input=f.write.mock.calls[0]![1];
  expect(input.diaryDate).toBe('2026-12-10');
  expect(input.derivedMessageIds).toEqual(expect.arrayContaining([first.sourceMessageRecordId,first.replyMessageId,second.replyMessageId]));
  expect(hasCompanionBackgroundWork(f.file)).toBe(false);
  f.restart(); await f.advance(24*60*minute);
  expect(f.write).toHaveBeenCalledOnce();
});

it('records a meaningful schedule result without making it evidence of a personality change',async()=>{
  const f=fixture();
  const diary=vi.spyOn(f.store.reflections,'diary');
  f.send('检查潮汐',f.direct,'schedule','ink','schedule','明天的低潮在清晨五点，比原计划早了半小时。');
  await f.advance();
  expect(f.write).toHaveBeenCalledOnce();
  expect(diary).not.toHaveBeenCalled();
});

it('retries a missing index receipt with the identical staged payload and no second generation',async()=>{
  const f=fixture();
  f.send('附近的候鸟最近都飞走了。');
  f.write.mockRejectedValueOnce(Object.assign(Error('slow'),{code:'MEMORY_SYNC_TIMEOUT'}));
  await f.advance();
  expect(f.progress()).toMatchObject({indexed:0,retries:1,status:'retrying',reason:'memory'});
  f.restart();await f.advance(6*minute);
  expect(f.progress()).toMatchObject({indexed:1,pending:0});
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write).toHaveBeenCalledTimes(2);
  expect(f.write.mock.calls[1]!.slice(0,2)).toEqual(f.write.mock.calls[0]!.slice(0,2));
  expect(hasCompanionBackgroundWork(f.file)).toBe(false);
});

it('does not publish a staged draft after an input is withdrawn or disappears',async()=>{
  const f=fixture();
  const item=f.send('这个地点是原来的约定。');
  f.send('我还准备多带一本图册。');
  f.write.mockRejectedValueOnce(Object.assign(Error('slow'),{code:'MEMORY_SYNC_TIMEOUT'}));
  await f.advance();
  f.store.withdrawSources('ink',f.direct.securityDomainId,[item.sourceMessageRecordId]);
  f.restart();await f.advance();
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT status,payload FROM bot_experience_journals').get()))
    .toMatchObject({status:'withdrawn',payload:null});
});

it('keeps both sides of a peer exchange separate from a public group and a user conversation',async()=>{
  const f=fixture(),peer=f.store.openPeer('ink','cloud');
  const group=f.store.createGroup({title:'画册讨论',memberIds:['ink','cloud']});
  f.send('只跟你聊画稿。',peer,'ink','cloud','companion');
  f.send('大家一起决定画册名字。',group);
  f.send('周六一起野餐。');
  for(let i=0;i<5;i++) await f.advance();
  expect(f.write).toHaveBeenCalledTimes(4);
  const scopes=f.write.mock.calls.map(([scope])=>scope);
  expect(scopes.filter(s=>s.conversationId===peer.id).map(s=>s.companionId).sort()).toEqual(['cloud','ink']);
  for(const [index,scope] of scopes.entries()){
    const input=f.run.mock.calls[index]![0];
    expect(input.audience?.allowedConversationIds).toEqual([scope.conversationId]);
    expect(input.prompt.includes('只跟你聊画稿')).toBe(scope.conversationId===peer.id);
    expect(input.prompt.includes('一起决定画册名字')).toBe(scope.conversationId===group.id);
    expect(input.prompt.includes('周六一起野餐')).toBe(scope.conversationId===f.direct.id);
  }
});


it('reads owner totals without creating settings or accessing a domain and catches up fairly across midnight',async()=>{
  const f=fixture();
  vi.setSystemTime(new Date(2026,11,10,23,55));
  for(let i=0;i<35;i++) f.send('河岸上的新发现第'+i+'条。');
  const cloud=f.store.openDirect('cloud');
  f.send('回到昨晚谈起的那只白鹭。',cloud,'user','cloud');
  const changes=()=>f.store.taskTransaction(sql=>sql.prepare('SELECT total_changes() AS n').get());
  const before=changes();
  expect(f.progress()).toMatchObject({pending:35,batches:2,status:'waiting',nextAt:Date.now()+experienceQuiet,reason:'quiet'});
  expect(f.progress('cloud')).toMatchObject({pending:1,batches:1});
  expect(changes()).toEqual(before);
  expect(f.enabled).not.toHaveBeenCalled();
  expect(f.prepare).not.toHaveBeenCalled();
  f.restart();
  await f.advance();
  await f.advance(1000);
  expect(f.write.mock.calls.slice(0,2).map(([scope])=>scope.companionId).sort()).toEqual(['cloud','ink']);
  expect(f.progress()).toMatchObject({pending:3,batches:1,indexed:1,status:'waiting'});
  await f.advance(1000);
  expect(f.progress()).toMatchObject({pending:0,batches:0,indexed:2,status:'indexed'});
  expect(f.write.mock.calls.map(([,input])=>input.diaryDate)).toEqual(Array(3).fill('2026-12-10'));
  expect(new Set(f.write.mock.calls.flatMap(([,input])=>input.derivedEventIds)).size).toBe(36);
});

it('recovers an unacknowledged claim immediately, fencing the old worker after restart',async()=>{
  const f=fixture();
  f.send('明天要带上长焦镜头，一起去拍白鹭。');
  vi.setSystemTime(base+experienceQuiet);
  f.store.experiences.seed(Date.now());
  const stale=f.store.experiences.take(Date.now())!;
  expect(f.progress()).toMatchObject({pending:1,batches:1,status:'running'});
  f.restart();
  f.journal.poll();
  expect(f.store.experiences.finish(stale,'skipped')).toBe(false);
  await f.journal['active']?.finished;
  expect(f.progress()).toMatchObject({pending:0,status:'indexed'});
  expect(f.write).toHaveBeenCalledOnce();
});

it('preserves a draft through process death between publication and local acknowledgement',async()=>{
  const f=fixture();
  f.send('试着用炭笔画下柳条上的鸟儿。');
  const finish=vi.spyOn(f.store.experiences,'finish').mockImplementationOnce(()=>false);
  await f.advance();
  expect(finish).toHaveBeenCalled();
  expect(f.progress()).toMatchObject({pending:1,status:'writing'});
  f.restart();
  f.prepare.mockResolvedValue('1');
  f.receipt.mockResolvedValue('indexed');
  await f.advance(1000);
  expect(f.receipt.mock.calls[0]!.slice(0,2)).toEqual(f.write.mock.calls[0]!.slice(0,2));
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.progress()).toMatchObject({pending:0,indexed:1});
});

it('defers disabled, busy and unconfigured work without consuming model calls or losing the batch',async()=>{
  const f=fixture();
  f.send('湖边的小路已经修好了，可以一起去看鸟了。');
  f.enabled.mockReturnValue(false);
  await f.advance();
  expect(f.progress()).toMatchObject({status:'paused',paused:1,pending:1,reason:'disabled',nextAt:Date.now()+5*minute});
  f.enabled.mockReturnValue(true);
  f.busy.mockReturnValue(true);
  await f.advance(5*minute);
  expect(f.progress()).toMatchObject({reason:'busy'});
  f.busy.mockReturnValue(false);
  f.apiKey.mockReturnValue('');
  await f.advance(5*minute);
  expect(f.progress()).toMatchObject({reason:'model'});
  expect(f.run).not.toHaveBeenCalled();
  f.apiKey.mockReturnValue('test');
  f.restart();
  await f.advance(5*minute);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.progress()).toMatchObject({pending:0,indexed:1});
});

it('backs off beyond three invalid responses but finishes on an explicit KEEP',async()=>{
  const f=fixture();
  f.send('有了水彩笔以后我决定把河滩画下来。');
  for (const minutes of [31,5,10,20]) {
    f.run.mockImplementationOnce(async call=>({status:'succeeded',sessionId:call.laneId,eventId:call.eventId,text:'{"content":'}));
    await f.advance(minutes*minute);
    expect(f.progress()).toMatchObject({pending:1,status:'retrying',reason:'invalid',retries:1,failed:0,skipped:0});
    f.restart();
  }
  expect(new Set(f.run.mock.calls.map(([input])=>input.laneId)).size).toBe(4);
  await f.advance(39*minute);
  expect(f.run).toHaveBeenCalledTimes(4);
  f.run.mockImplementationOnce(async call=>({status:'succeeded',sessionId:call.laneId,eventId:call.eventId,text:'KEEP'}));
  await f.advance(minute);
  await f.advance(24*60*minute);
  expect(f.run).toHaveBeenCalledTimes(5);
  expect(f.progress()).toMatchObject({pending:0,status:'skipped',skipped:1,failed:0});
  expect(f.write).not.toHaveBeenCalled();
});

it('shows a disabled companion or disabled automatic maintenance even before the next poll',()=>{
  const f=fixture();
  f.send('我准备把湿地的速写装订起来。');
  f.store.setCompanionEnabled('ink',false);
  expect(f.progress()).toMatchObject({pending:1,paused:1,status:'paused',reason:'disabled'});
  expect(f.progress().nextAt).toBeUndefined();
  f.store.setCompanionEnabled('ink',true);
  const maintenance=new BotMaintenanceStore(f.store);
  const scope={companionId:'ink',conversationId:f.direct.id,securityDomainId:f.direct.securityDomainId};
  expect(f.progress()).toMatchObject({pending:1,status:'waiting'});
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT count(*) AS n FROM bot_maintenance_settings').get())).toEqual({n:0});
  maintenance.updateSettings(scope,{enabled:false});
  expect(f.progress()).toMatchObject({pending:1,paused:1,status:'paused',reason:'disabled'});
  maintenance.updateSettings(scope,{enabled:true});
  expect(f.progress()).toMatchObject({pending:1,status:'waiting'});
});

it.each(['absent','conflict','unproven'] as const)('only recovers a lost v1 failure after exact batch and receipt checks (%s)',async mode=>{
  const f=fixture();
  f.send('一场小雨过后，湖边来了两只新的候鸟。');
  vi.setSystemTime(base+experienceQuiet);
  f.store.experiences.seed(Date.now());
  const legacy=f.store.experiences.take(Date.now())!;
  f.store.taskTransaction(sql=>{
    sql.prepare('DELETE FROM bot_experience_work WHERE journal_id=?').run(legacy.id);
    sql.prepare("UPDATE bot_experience_journals SET payload=NULL,status='failed',attempts=3 WHERE id=?").run(legacy.id);
    if(mode==='unproven') sql.prepare("UPDATE bot_experience_journals SET id='experience-unmatched' WHERE id=?").run(legacy.id);
  });
  expect(f.progress()).toMatchObject({failed:1,status:'failed',reason:'legacy',pending:0});
  expect(hasCompanionBackgroundWork(f.file)).toBe(true);
  f.restart();
  if(mode==='conflict') f.receipt.mockRejectedValueOnce(Object.assign(Error('content differs'),{code:'MEMORY_CONFLICT'}));
  await f.advance(24*60*minute);
  if(mode==='absent') {
    expect(f.progress()).toMatchObject({indexed:1,failed:0,pending:0});
    expect(f.write.mock.calls[0]![1]).toMatchObject({sourceEventId:legacy.id,diaryDate:'2026-12-10'});
  } else {
    expect(f.progress()).toMatchObject({failed:1,status:'failed',reason:'legacy',pending:0});
    f.restart();
    await f.advance();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  }
  expect(f.receipt).toHaveBeenCalledTimes(mode==='unproven'?0:1);
  expect(hasCompanionBackgroundWork(f.file)).toBe(false);
});

it('keeps the staged body when memory changes during handoff and never writes a withdrawn draft',async()=>{
  const f=fixture();
  f.send('把水彩画册带回给湖边的朋友看。');
  f.prepare.mockResolvedValueOnce('0').mockResolvedValue('1');
  await f.advance();
  expect(f.progress()).toMatchObject({pending:1,retries:1,status:'retrying',reason:'memory'});
  expect(f.write).not.toHaveBeenCalled();
  f.restart();
  f.receipt.mockResolvedValueOnce('absent');
  f.write.mockRejectedValueOnce(Object.assign(Error('unknown'),{code:'MEMORY_OPERATION_UNKNOWN'}));
  await f.advance(5*minute);
  expect(f.write.mock.calls[0]![1]).toMatchObject({...f.receipt.mock.calls[0]![1],expectedSourceRevision:'1'});
  f.receipt.mockResolvedValueOnce('withdrawn');
  await f.advance(10*minute);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.progress()).toMatchObject({pending:0,indexed:0,status:'idle'});
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT status,payload FROM bot_experience_journals').get()))
    .toEqual({status:'withdrawn',payload:null});
});

it('defers a changing recall and retries model failure instead of silently skipping',async()=>{
  const f=fixture();
  f.send('想试着以湖边的长廊为画册封面。');
  f.read.mockImplementationOnce(async()=>({available:false,reason:'memory-source-revision-changed'}));
  await f.advance();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.progress()).toMatchObject({pending:1,status:'retrying',reason:'memory'});
  f.run.mockRejectedValueOnce(Error('model unavailable'));
  vi.setSystemTime(Date.now()+5*minute);
  f.journal.poll();
  await f.journal['active']?.finished;
  expect(f.errors.splice(0)).toHaveLength(1);
  expect(f.progress()).toMatchObject({pending:1,status:'retrying',reason:'error'});
  f.restart();
  await f.advance(10*minute);
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.progress()).toMatchObject({pending:0,status:'indexed'});
});

it.each([
  {hour:10,minute:5,waitingFor:'spacing',due:new Date(2026,11,10,15,31).getTime(),start:9},
  {hour:20,minute:5,waitingFor:'midnight',due:new Date(2026,11,11,0,0).getTime(),start:19},
  {hour:23,minute:53,waitingFor:'silence',due:new Date(2026,11,11,0,23).getTime(),start:19},
])('forecasts the same $waitingFor deadline the queue actually uses',async({hour,minute:at,waitingFor,due,start})=>{
  const f=fixture();
  vi.setSystemTime(new Date(2026,11,10,start,0));
  f.send('我想多留下一些湿地的速写当纪念。');
  await f.advance();
  expect(f.write).toHaveBeenCalledOnce();
  vi.setSystemTime(new Date(2026,11,10,hour,at));
  f.send('我们还可以画一幅河边的老木桥。');
  expect(f.progress()).toMatchObject({waitingFor,nextDay:'2026-12-10',nextAt:due});
  vi.setSystemTime(due-1000);
  await f.advance(0);
  expect(f.write).toHaveBeenCalledOnce();
  vi.setSystemTime(due);
  expect(f.progress()).toMatchObject({waitingFor:'backlog',nextDay:'2026-12-10',nextAt:due});
  await f.advance(0);
  expect(f.write).toHaveBeenCalledTimes(2);
  expect(f.write.mock.calls[1]![1].diaryDate).toBe('2026-12-10');
});

it('does not count daily reviews as passive chat batches or try to rebuild them as legacy turns',()=>{
  const f=fixture();
  f.store.taskTransaction(sql=>{
    for(const status of ['indexed','failed','running','skipped']) sql.prepare(`INSERT INTO bot_experience_journals
      (id,companion_id,conversation_id,domain,day,status,updated_at,path,revision,retry_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run('daily-review-'+status,'ink',f.direct.id,f.direct.securityDomainId,
        '2026-12-09',status,base,'path',1,base);
  });
  expect(f.progress()).toEqual({pending:0,batches:0,indexed:0,skipped:0,failed:0,paused:0,retries:0,status:'idle'});
  expect(f.store.experiences.take(base)?.id).toBe('daily-review-running');
  expect(f.store.taskTransaction(sql=>sql.prepare("SELECT 1 FROM bot_experience_work WHERE journal_id='daily-review-failed'").get())).toBeUndefined();
});

it('respects a fresh foreground pause without adding five extra minutes to the forecast',async()=>{
  const f=fixture();
  f.send('明天去湖区写生，记得带上蓝色的墨水。');
  vi.setSystemTime(base+experienceQuiet);
  f.store.setMetadata(companionForegroundPrefix+'ink',String(Date.now()));
  const due=companionQuietUntil(f.store,'ink');
  expect(f.progress()).toMatchObject({waitingFor:'silence',nextAt:due});
  await f.advance(0);
  expect(f.progress()).toMatchObject({waitingFor:'silence',nextAt:due});
  expect(f.run).not.toHaveBeenCalled();
  await f.advance(due-Date.now());
  expect(f.write).toHaveBeenCalledOnce();
});

it.each(['not-sent','missing','discard'] as const)('does not lose an exchange to a %s active diary request',async mode=>{
  const f=fixture();
  const event=f.send('画册里最好留一页给会飞的鸬鹚。');
  const id=event.id+':live';
  f.store.setMetadata('native-memory-write-input:'+id,'{}');
  if (mode==='discard') f.indexed.mockResolvedValueOnce([{id,state:'discard'}]);
  if (mode==='missing') f.indexed.mockResolvedValueOnce([{id,state:'pending',missing:true}]);
  await f.advance();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write.mock.calls[0]![1].derivedEventIds).toContain(event.id);
});

it('waits for the active index without spending tokens, even through restart, then records only uncovered messages',async()=>{
  const f=fixture();
  const active=f.send('这一轮我只想谈翠鸟。');
  const other=f.send('我们来观察一只刚到的黑天鹅。');
  const id=active.id+':live';
  f.store.setMetadata('native-memory-write-input:'+id,'{}');
  f.indexed.mockResolvedValueOnce([{id,state:'pending'}]).mockResolvedValueOnce([{id,state:'indexed'}]);
  await f.advance();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.progress()).toMatchObject({pending:2,batches:1,reason:'memory',nextDay:'2026-12-10'});
  f.restart();
  await f.advance(5*minute);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[0]![0].prompt).not.toContain('翠鸟');
  expect(f.write.mock.calls[0]![1].derivedEventIds).toEqual([other.id]);
});

it('does not treat a queued live write as missing, then resumes after definitive failure',async()=>{
  const f=fixture();
  const event=f.send('为了拍水鸟，我今天出门特别早。');
  const id=event.id+':live';
  f.store.setMetadata('native-memory-write-input:'+id,'{}');
  const scope={companionId:'ink',conversationId:f.direct.id,securityDomainId:f.direct.securityDomainId};
  f.store.enqueueMemoryJob({kind:'mutation',key:'live-diary:'+id,payload:{scope,operation:'remember',liveDiary:true,
    input:{sourceEventId:id,sourceRootEventId:event.id}}});
  f.indexed.mockResolvedValue([{id,state:'pending',missing:true}]);
  await f.advance();
  expect(f.run).not.toHaveBeenCalled();
  const claim=f.store.claimMemoryJob({workerId:'test'})!;
  f.store.settleMemoryJob({id:claim.job.id,leaseToken:claim.leaseToken,status:'failed'});
  await f.advance(5*minute);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write.mock.calls[0]![1].derivedEventIds).toEqual([event.id]);
});

it('removes only the active writer from a peer exchange despite two owners sharing a turn id',async()=>{
  const f=fixture(),room=f.store.openPeer('ink','cloud');
  const event=f.send('你觉得画册封面用深绿怎么样？',room,'ink','cloud','companion');
  const id=event.id+':live';
  f.store.setMetadata('native-memory-write-input:'+id,'{}');
  f.indexed.mockResolvedValue([{id,state:'indexed'}]);
  await f.advance();
  await f.advance(1000);
  expect(f.indexed).toHaveBeenCalledExactlyOnceWith({companionId:'cloud',conversationId:room.id,
    securityDomainId:room.securityDomainId},[{id,operation:'remember'}]);
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.write.mock.calls[0]![0].companionId).toBe('ink');
});

it('uses the durable active entry after restart, and does not convert a memory edit into a new diary',async()=>{
  const f=fixture();
  const maintenance=new BotMaintenanceStore(f.store);
  const scope={companionId:'ink',conversationId:f.direct.id,securityDomainId:f.direct.securityDomainId};
  const active=f.send('只在主动写的那篇里记下白鹭。');
  const other=f.send('我们给小画室重新起了个好名字。');
  const note=active.id+':call';
  f.store.setMetadata('native-memory-write-input:'+note,JSON.stringify({rootEventId:active.id}));
  maintenance.activity(scope,note);
  maintenance.activity(scope,other.id+':edit');
  expect(f.store.taskTransaction(sql=>sql.prepare('SELECT event_id FROM bot_diary_entries').all()))
    .toEqual([{event_id:active.id}]);
  f.restart();
  await f.advance();
  expect(f.indexed).not.toHaveBeenCalled();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.write.mock.calls[0]![1].derivedEventIds).toEqual([other.id]);
});

it('does not revive a withdrawn diary from an old request marker even if native lookup says discard',async()=>{
  const f=fixture();
  const event=f.send('这幅画的地点我不希望再被记录。');
  const id=event.id+':live';
  f.store.setMetadata('native-memory-write-input:'+id,'{}');
  f.store.withdrawSources('ink',f.direct.securityDomainId,[id]);
  f.indexed.mockResolvedValue([{id,state:'discard'}]);
  await f.advance();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.write).not.toHaveBeenCalled();
});

it('stages the completed draft if the companion becomes busy before handoff, and resumes without a second generation',async()=>{
  const f=fixture();
  f.send('今年想画下荷叶上的小雨滴。');
  f.run.mockImplementationOnce(async call=>{
    f.busy.mockReturnValue(true);
    return {status:'succeeded',sessionId:call.laneId,eventId:call.eventId,text:'画薄荷色的水珠时，我想试试用纸的留白来表示高光。'};
  });
  await f.advance();
  expect(f.write).not.toHaveBeenCalled();
  expect(f.progress()).toMatchObject({paused:1,pending:1,reason:'busy'});
  f.busy.mockReturnValue(false);
  f.restart();
  await f.advance(5*minute);
  expect(f.write).toHaveBeenCalledOnce();
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.progress()).toMatchObject({pending:0,status:'indexed'});
});
