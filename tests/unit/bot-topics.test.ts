import {afterEach,expect,it} from 'vitest';
import {BotStore} from '../../src/main/companion-bot/store';
import {BotTopics} from '../../src/main/companion-bot/topics';
import {BotDshBrain} from '../../src/main/companion-bot/dsh-brain';
import type {BotNativeContext} from '../../src/shared/companion-native-context';
let store:BotStore;
afterEach(()=>store?.close());
function fixture(){store=new BotStore(':memory:');const companion=store.createCompanion({name:'伙伴',persona:'伙伴'}),room=store.openDirect(companion.id),topics=new BotTopics(store);let sequence=0;
  const send=(content:string,requestId=String(++sequence))=>store.enqueue({conversationId:room.id,senderId:'user',sourceMessageId:requestId,content,payload:{userQueued:true}});
  return{companion,room,topics,send};}
it('keeps a new meeting selected when older queued work starts and when its open request is replayed', () => {
  const f = fixture();
  const prior = f.topics.create(f.room.id, 'older');
  const pending = f.send('排队中的问题');
  f.topics.bind(pending.events, prior);
  const dial = () => f.topics.create(f.room.id, 'meeting:one', '视频会面', 'on-create');
  const meeting = dial();
  f.topics.started(pending.events[0]!);
  expect(f.topics.current(f.room.id)?.id).toBe(meeting.id);
  expect(f.topics.reference(pending.events[0]!.id)?.id).toBe(prior.id);
  f.topics.select(f.room.id, prior.id);
  expect(dial().id).toBe(meeting.id);
  expect(f.topics.current(f.room.id)?.id).toBe(prior.id);
});
it('reuses a selected topic, isolates new topics and restores an earlier topic after browsing',()=>{
  const f=fixture(),first=f.topics.create(f.room.id,'first','项目一'),one=f.send('设计项目一');f.topics.bind(one.events,first);
  const two=f.send('补充导出功能');f.topics.bind(two.events,f.topics.current(f.room.id)!);
  const lane=f.topics.lane(one.events[0]!);f.topics.rememberNative([{laneId:lane,sessionId:BotDshBrain.sessionId(lane),exists:true}]);
  expect(f.topics.lane(one.events[0]!)).toBe(f.topics.lane(two.events[0]!));
  const second=f.topics.create(f.room.id,'second','项目二'),three=f.send('新任务');f.topics.bind(three.events,second);
  expect(f.topics.lane(three.events[0]!)).not.toBe(f.topics.lane(one.events[0]!));
  f.topics.select(f.room.id,first.id);expect(f.topics.current(f.room.id)?.id).toBe(first.id);
  expect(f.topics.list(f.room.id,'项目一').items).toHaveLength(1);
});
it('bootstraps a topic once per companion lane and treats a running first turn as started',()=>{
  const f=fixture(),selected=f.topics.create(f.room.id,'bootstrap'),first=f.send('第一次任务');
  f.topics.bind(first.events,selected);
  const event=first.events[0]!;
  expect(f.topics.needsTopicBootstrap(event)).toBe(true);
  const queuedNext=f.send('紧接着排队的任务');f.topics.bind(queuedNext.events,selected);
  expect(f.topics.needsTopicBootstrap(queuedNext.events[0]!)).toBe(false);
  const claim=store.claim({workerId:'bootstrap'})!;
  expect(f.topics.needsTopicBootstrap(claim.event)).toBe(true);
  store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);
  expect(f.topics.needsTopicBootstrap(claim.event)).toBe(false);
  const next=f.send('同话题续问');f.topics.bind(next.events,selected);
  expect(f.topics.needsTopicBootstrap(next.events[0]!)).toBe(false);
  const retryTopic=f.topics.create(f.room.id,'transport-retry'),retry=f.send('传输重试');f.topics.bind(retry.events,retryTopic);
  store.setMetadata('native-input:'+retry.events[0]!.id,JSON.stringify({prompt:'{}'}));
  store.setMetadata('native-dispatch:'+retry.events[0]!.id,'attempted');
  expect(store.nativeTurnMayHaveBeenSent(retry.events[0]!.id)).toBe(true);
  expect(f.topics.needsTopicBootstrap(retry.events[0]!)).toBe(false);
});
it('advances attachment receipts only for committed native input, retaining undelivered topic files for the next turn',()=>{
  const f=fixture(),selected=f.topics.create(f.room.id,'files'),file={id:'file-topic',name:'资料.txt',mimeType:'text/plain',size:1,url:'worldlinebox-companion://file-topic',kind:'file' as const};
  const first=store.enqueue({conversationId:f.room.id,senderId:'user',sourceMessageId:'upload',content:'处理资料',attachments:[file]});f.topics.bind(first.events,selected);
  const claim=store.claim({workerId:'one'})!,event=claim.event,prompt=JSON.stringify({files:[{id:file.id}]});
  expect(f.topics.inputAttachmentIds(event)).toEqual([file.id]);f.topics.recordInputFiles(event,prompt,false);
  store.markDispatched(event.id,claim.leaseToken,event.id);store.settle({eventId:event.id,leaseToken:claim.leaseToken,status:'failed',content:'输入未提交'});
  const second=f.send('继续'),next=second.events[0]!;f.topics.bind(second.events,selected);
  expect(f.topics.inputAttachmentIds(next)).toEqual([file.id]);f.topics.recordInputFiles(next,prompt,true);
  const third=f.send('再追问');f.topics.bind(third.events,selected);expect(f.topics.inputAttachmentIds(third.events[0]!)).toEqual([]);
});
it('bootstraps delivery receipts from acknowledged legacy envelopes without rewriting or replaying them',()=>{
  const f=fixture(),selected=f.topics.create(f.room.id,'legacy-files'),file={id:'file-legacy',name:'旧资料.txt',mimeType:'text/plain',size:1,url:'worldlinebox-companion://file-legacy',kind:'file' as const};
  const first=store.enqueue({conversationId:f.room.id,senderId:'user',sourceMessageId:'upload',content:'处理资料',attachments:[file]});f.topics.bind(first.events,selected);
  const claim=store.claim({workerId:'old'})!,saved=JSON.stringify({system:'original',prompt:JSON.stringify({files:[{id:file.id}]})});
  store.setMetadata('native-input:'+claim.event.id,saved);store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);store.settle({eventId:claim.event.id,leaseToken:claim.leaseToken,status:'done',content:'已处理'});
  const next=f.send('升级后追问');f.topics.bind(next.events,selected);expect(f.topics.inputAttachmentIds(next.events[0]!)).toEqual([]);
  expect(store.getMetadata('native-input:'+claim.event.id)).toBe(saved);
});
it('keeps context measurements independent across topics and rejects out-of-order observations within one session',()=>{
  const f=fixture(),a=f.topics.create(f.room.id,'a'),first=f.send('项目A');f.topics.bind(first.events,a);const laneA=f.topics.lane(first.events[0]!);
  const b=f.topics.create(f.room.id,'b'),second=f.send('项目B');f.topics.bind(second.events,b);const laneB=f.topics.lane(second.events[0]!);
  const sample=(lane:string,seq:number,value:number):BotNativeContext=>({source:'dsh-native-projections',sessionId:BotDshBrain.sessionId(lane),state:'ready',asOfSeq:seq,sampledAt:new Date().toISOString(),pressure:{projectedTokens:value,contextWindow:128000}});
  f.topics.rememberContext(f.room.id,laneA,sample(laneA,100,6000));f.topics.rememberContext(f.room.id,laneB,sample(laneB,1,64000));f.topics.rememberContext(f.room.id,laneA,sample(laneA,99,1234));
  f.topics.select(f.room.id,a.id);expect(f.topics.runtime(f.room.id).contexts?.[f.companion.id]?.pressure?.projectedTokens).toBe(6000);
  f.topics.select(f.room.id,b.id);expect(f.topics.runtime(f.room.id).contexts?.[f.companion.id]?.pressure?.projectedTokens).toBe(64000);
  expect(()=>f.topics.contextBinding(a.id,f.room.id,'outsider')).toThrow();
});
it('rejects cross-room topics and contexts invalidated by memory withdrawal or ACL changes',()=>{
  const f=fixture(),selected=f.topics.create(f.room.id,'first'),one=f.send('第一条');f.topics.bind(one.events,selected);
  const other=store.createCompanion({name:'其他',persona:'其他'}),room=store.openDirect(other.id);
  expect(()=>f.topics.select(room.id,selected.id)).toThrow();
  store.rotateDomain(f.companion.id,f.room.securityDomainId);expect(()=>f.topics.select(f.room.id,selected.id)).toThrow('上下文');expect(f.topics.current(f.room.id)).toBeUndefined();
});
it('moves only an undispatched event into a clean topic after a recovered VCP withdrawal',()=>{
  const f=fixture(),selected=f.topics.create(f.room.id,'old'),first=f.send('旧任务');f.topics.bind(first.events,selected);
  const old=store.claim({workerId:'old'})!;store.bindEventNativeEpoch(old.event.id,1);store.markDispatched(old.event.id,old.leaseToken,old.event.id);store.settle({eventId:old.event.id,leaseToken:old.leaseToken,status:'done',content:'旧答复'});
  const second=f.send('重启后的新消息');f.topics.bind(second.events,selected);const next=store.claim({workerId:'next'})!,oldLane=f.topics.lane(old.event);
  store.rotateDomain(f.companion.id,f.room.securityDomainId);f.topics.refreshBeforeDispatch(next.event);
  expect(f.topics.lane(next.event)).not.toBe(oldLane);expect(f.topics.lane(old.event)).toBe(oldLane);expect(f.topics.reference(old.event.id)?.id).toBe(selected.id);
  expect(()=>f.topics.assertCurrent(next.event)).not.toThrow();expect(()=>f.topics.get(selected.id,f.room.id)).toThrow('上下文');
  expect(store.bindEventNativeEpoch(next.event.id,2)).toBe(2);
});
it('never redirects an already dispatched event after its native epoch is withdrawn',()=>{
  const f=fixture(),selected=f.topics.create(f.room.id,'old'),sent=f.send('已投递');f.topics.bind(sent.events,selected);const claim=store.claim({workerId:'one'})!;
  store.bindEventNativeEpoch(claim.event.id,1);store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);const lane=f.topics.lane(claim.event);
  store.rotateDomain(f.companion.id,f.room.securityDomainId);f.topics.refreshBeforeDispatch(claim.event);
  expect(f.topics.lane(claim.event)).toBe(lane);expect(()=>f.topics.assertCurrent(claim.event)).toThrow('上下文');
});
it('keeps fresh group events from one user message in the same replacement topic',()=>{
  const f=fixture(),second=store.createCompanion({name:'第二位',persona:'第二位'}),room=store.createGroup({title:'协同',memberIds:[f.companion.id,second.id],participationMode:'all'}),selected=f.topics.create(room.id,'old');
  const source=store.enqueue({conversationId:room.id,senderId:'user',content:'同一条新请求',sourceMessageId:'shared'});f.topics.bind(source.events,selected);
  const a=store.claim({workerId:'a'})!;store.rotateDomain(a.event.companionId,room.securityDomainId);
  f.topics.refreshBeforeDispatch(a.event);
  store.settle({eventId:a.event.id,leaseToken:a.leaseToken,status:'done',content:'第一位已回复'});
  const b=store.claim({workerId:'b'})!;f.topics.refreshBeforeDispatch(b.event);
  expect(f.topics.reference(a.event.id)?.id).toBe(f.topics.reference(b.event.id)?.id);expect(f.topics.reference(a.event.id)?.id).not.toBe(selected.id);
  expect(()=>f.topics.assertCurrent(a.event)).not.toThrow();expect(()=>f.topics.assertCurrent(b.event)).not.toThrow();
});
it('reserves a queued message atomically for native steering and restores it only after confirmed non-admission',()=>{
  const f=fixture();f.send('执行中的任务');const claim=store.claim({workerId:'one'})!;const queued=f.send('用户补充');
  expect(f.topics.runtime(f.room.id).queued).toHaveLength(1);
  const commands=f.topics.reserveGuidance(f.room.id,queued.message.id,new Map([[queued.events[0]!.id,'实际补充文本和附件绝对路径']]));
  expect(store.getEvent(queued.events[0]!.id)?.status).toBe('cancelled');expect(commands[0]?.event_id).toBe(claim.event.id);
  expect(store.claim({workerId:'two'})).toBeUndefined();
  f.topics.guidanceResult(commands[0]!,'网络结果未知');expect(f.topics.runtime(f.room.id).queued[0]?.state).toBe('attention');
  expect(()=>f.topics.cancelQueued(f.room.id,queued.message.id)).toThrow('投递正在确认');
  f.topics.guidanceNotAccepted(commands[0]!);expect(store.getEvent(queued.events[0]!.id)?.status).toBe('queued');expect(f.topics.pendingGuidance()).toHaveLength(0);
});
it('never steers a queued message to a running turn on another topic, even after changing the active topic', () => {
  const f = fixture(), a = f.topics.create(f.room.id, 'a'), first = f.send('画图');
  f.topics.bind(first.events, a);
  const live = store.claim({ workerId: 'one' })!;
  store.markDispatched(live.event.id, live.leaseToken, live.event.id);
  const b = f.topics.create(f.room.id, 'b'), next = f.send('继续');
  f.topics.bind(next.events, b);
  f.topics.select(f.room.id, a.id);
  const texts = new Map([[next.events[0]!.id, '继续']]);
  expect(f.topics.runtime(f.room.id).queued[0]?.canGuide).toBe(false);
  expect(f.topics.reserveGuidance(f.room.id, next.message.id, texts, a.id)).toEqual([]);
  expect(() => f.topics.reserveGuidance(f.room.id, next.message.id, texts)).toThrow('没有可引导');
  store.settle({eventId:live.event.id, leaseToken:live.leaseToken, status:'done'});
  expect(store.claim({workerId:'one'})!.event.id).toBe(next.events[0]!.id);
});
it('keeps a supplement on the original topic while its DSH worker is reconnecting', () => {
  const f = fixture(), topic = f.topics.create(f.room.id,'recovering');
  const first = f.send('原任务');
  f.topics.bind(first.events,topic);
  const live = store.claim({workerId:'before'})!;
  store.markDispatched(live.event.id,live.leaseToken,live.event.id);
  expect(store.requeue(live.event.id,live.leaseToken,5000)).toBe(true);
  const next = f.send('重连时的补充');
  f.topics.bind(next.events,topic);
  const targets = f.topics.activeTurnIds(f.room.id,topic.id);
  expect([...targets]).toEqual([live.event.id]);
  const [command] = f.topics.reserveGuidance(f.room.id,next.message.id,
    new Map([[next.events[0]!.id,'重连时的补充']]),topic.id,targets);
  expect(command).toMatchObject({event_id:live.event.id,status:'waiting'});
  expect(f.topics.pendingGuidance()).toEqual([]);
  expect(f.topics.runtime(f.room.id).queued).toEqual([]);
  const other = f.topics.create(f.room.id,'independent'), fresh = f.send('新话题');
  f.topics.bind(fresh.events,other);
  expect(store.claim({workerId:'other',parallelTopics:true})?.event.id).toBe(fresh.events[0]!.id);
  const resumed = store.claim({workerId:'after',parallelTopics:true,now:Date.now()+6000})!;
  expect(resumed.event.id).toBe(live.event.id);
  expect(f.topics.pendingGuidance(resumed.event.id)).toEqual([command]);
  expect(f.topics.activateWaitingGuidance(command!)).toBe(true);
  f.topics.guidanceResult(command!);
  expect(f.topics.guidanceMessages(live.event.id)).toEqual([next.message.id]);
  expect(f.topics.pendingGuidance()).toEqual([]);
});
it('does not transfer an in-flight supplement to a newer turn on the very same topic', () => {
  const f = fixture(), topic = f.topics.create(f.room.id,'same');
  const first = f.send('第一轮'), second = f.send('第二轮'), extra = f.send('第一轮的补充');
  f.topics.bind([...first.events,...second.events,...extra.events],topic);
  const live = store.claim({workerId:'first'})!;
  const targets = new Set([live.event.id]);
  store.settle({eventId:live.event.id,leaseToken:live.leaseToken,status:'done'});
  expect(store.claim({workerId:'second'})!.event.id).toBe(second.events[0]!.id);
  expect(f.topics.reserveGuidance(f.room.id,extra.message.id,new Map([[extra.events[0]!.id,'补充']]),topic.id,targets)).toEqual([]);
  expect(store.getEvent(extra.events[0]!.id)?.status).toBe('queued');
});
it('ignores a late non-admission or transport failure once native guidance was accepted', () => {
  const f = fixture(), topic = f.topics.create(f.room.id, 'current'), initial = f.send('开始');
  f.topics.bind(initial.events,topic);
  const live = store.claim({ workerId:'one' })!;
  store.markDispatched(live.event.id,live.leaseToken,live.event.id);
  const next = f.send('补充');
  f.topics.bind(next.events,topic);
  const [item] = f.topics.reserveGuidance(f.room.id,next.message.id,new Map([[next.events[0]!.id,'补充']]),topic.id);
  f.topics.guidanceResult(item!);
  f.topics.guidanceResult(item!,'timeout');
  f.topics.guidanceNotAccepted(item!);
  expect(f.topics.guidanceMessages(live.event.id)).toEqual([next.message.id]);
  expect(f.topics.runtime(f.room.id).queued).toEqual([]);
  expect(store.getEvent(next.events[0]!.id)?.status).toBe('cancelled');
});
it('projects only accepted guidance onto its live and saved reply without rewriting paging sequences', () => {
  const f = fixture(), initial = f.send('第一次请求'), claim = store.claim({ workerId: 'one' })!;
  const replyId = claim.event.replyMessageId, page = () => store.messagesPage(f.room.id).items;
  const original = page().find(row => row.id === replyId)!;
  const steer = (content: string) => {
    const next = f.send(content);
    const [command] = f.topics.reserveGuidance(f.room.id, next.message.id, new Map([[next.events[0]!.id, content]]));
    return { next, command: command! };
  };
  const part = { id: 'native-text-1', sequence: 1, kind: 'text' as const, text: '开始检查' };
  expect(store.appendReplyPart(claim.event.id, part)).toBe(true);
  const first = steer('先看版本');
  expect(page().find(row => row.id === replyId)?.guidedAfter).toBeUndefined();
  expect(page().find(row => row.id === first.next.message.id)?.guidance).toBeUndefined();
  expect(page().find(row => row.id === first.next.message.id)?.guidancePending).toBe(true);
  f.topics.guidanceResult(first.command);
  expect(page().find(row => row.id === first.next.message.id)?.guidance).toBe(true);
  expect(page().find(row => row.id === first.next.message.id)?.guidancePending).toBeUndefined();
  expect(store.appendReplyPart(claim.event.id, part)).toBe(false);
  store.appendReplyPart(claim.event.id, { ...part, id: 'native-text-2', sequence: 2, text: '已检查' });
  expect(store.turnEvents(replyId)).toMatchObject([
    { kind: 'part', id: part.id, afterSequence: original.sequence },
    { kind: 'part', id: 'native-text-2', afterSequence: store.getMessage(first.next.events[0]!.replyMessageId)!.sequence },
  ]);
  expect(page().find(row => row.id === replyId)?.guidedAfter?.sequence).toBe(first.next.message.sequence);
  const last = steer('好了');
  f.topics.guidanceResult(last.command);
  const projected = { sequence: original.sequence, guidedAfter: { sequence: last.next.message.sequence } };
  expect(page().find(row => row.id === replyId)).toMatchObject({ ...projected, status: 'running' });
  store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: '结束' });
  const saved = page();
  expect(saved.map(row => row.id)).toEqual([initial.message.id, replyId, first.next.message.id, last.next.message.id]);
  expect(saved.find(row => row.id === replyId)).toMatchObject({ ...projected, status: 'sent' });
  expect(store.messagesPage(f.room.id, { limit: 2 }).nextBefore).toBe(first.next.message.sequence);
});

it('does not steal an already running queued message when the user requests steering',()=>{
  const f=fixture(),sent=f.send('任务'),claim=store.claim({workerId:'one'})!;
  expect(claim.event.id).toBe(sent.events[0]!.id);
  expect(()=>f.topics.reserveGuidance(f.room.id,sent.message.id,new Map([[claim.event.id,'补充']]))).toThrow('已经开始');
  expect(store.getEvent(claim.event.id)?.status).toBe('running');
});
it('imports old WorldlineBox sessions without reading unrelated native DSH history',()=>{
  const f=fixture(),sent=f.send('旧版任务'),claim=store.claim({workerId:'one'})!;
  store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);store.settle({eventId:claim.event.id,leaseToken:claim.leaseToken,status:'done',content:'完成'});
  const selected=f.topics.list(f.room.id).items[0]!;expect(selected.title).toBe('旧版任务');f.topics.select(f.room.id,selected.id);
  const followup=f.send('接续旧版');f.topics.bind(followup.events,selected);
  expect(f.topics.lane(followup.events[0]!)).toBe('turn-'+sent.events[0]!.id);
});
it('keeps private companion collaboration in its own native topic while reconnecting the same project on later contact',()=>{
  const f=fixture(),other=store.createCompanion({name:'协作者',persona:'协作者'}),peer=store.openPeer(f.companion.id,other.id),selected=f.topics.create(f.room.id,'project');
  const original=f.send('项目');f.topics.bind(original.events,selected);
  const contact=(cause:string,request:string)=>store.enqueue({conversationId:peer.id,senderId:f.companion.id,source:'companion',sourceMessageId:request,content:'实际分工',recipientIds:[other.id],causationId:cause});
  const first=contact(original.events[0]!.id,'contact-one').events[0]!;f.topics.started(first);
  const followup=f.send('追问同一项目');f.topics.bind(followup.events,selected);
  const second=contact(followup.events[0]!.id,'contact-two').events[0]!;f.topics.started(second);
  expect(f.topics.lane(first)).toBe(f.topics.lane(second));expect(f.topics.reference(first.id)?.id).not.toBe(selected.id);
  expect(()=>f.topics.select(peer.id,f.topics.reference(first.id)!.id)).toThrow('不能管理');
});
it('bounds the recent view, paginates the full list, pins first and searches only favorites when requested',()=>{
  const f=fixture(),items=[];
  for(let index=0;index<32;index++){
    const value=f.topics.create(f.room.id,'item-'+index,index===0?'上海出行的天气资料':index===1?'上海另一份天气资料':'资料 '+index);items.push(value);
    const sent=f.send(value.title);f.topics.bind(sent.events,value);const lane=f.topics.lane(sent.events[0]!);
    f.topics.rememberNative([{laneId:lane,sessionId:BotDshBrain.sessionId(lane),exists:true}]);
    store.taskTransaction(sql=>sql.prepare('UPDATE bot_native_topics SET activity_at=? WHERE id=?').run(new Date(1000000+index*1000).toISOString(),value.id));
  }
  f.topics.flags(f.room.id,items[0]!.id,{pinned:true,favorite:true});
  expect(f.topics.list(f.room.id).items).toHaveLength(6);expect(f.topics.list(f.room.id).items[0]?.id).toBe(items[0]!.id);
  const first=f.topics.list(f.room.id,'',undefined,'all'),second=f.topics.list(f.room.id,'',first.next,'all');
  expect(first.items).toHaveLength(12);expect(second.items).toHaveLength(12);expect(second.items.some(topic=>first.items.some(prior=>prior.id===topic.id))).toBe(false);
  expect(f.topics.list(f.room.id,'上海天气',undefined,'all').items).toHaveLength(2);
  expect(f.topics.list(f.room.id,'上海天气',undefined,'favorites').items.map(topic=>topic.id)).toEqual([items[0]!.id]);
});
it('keeps repeated new-topic clicks in one draft, hiding unstarted and failed local work until DSH confirms a session',()=>{
  const f=fixture(),first=f.topics.newDraft(f.room.id,'click-one');
  expect(f.topics.newDraft(f.room.id,'click-two').id).toBe(first.id);expect(f.topics.list(f.room.id).items).toEqual([]);
  const sent=f.send('未开始的消息');f.topics.bind(sent.events,first);const lane=f.topics.lane(sent.events[0]!);
  const claim=store.claim({workerId:'failed'})!;store.settle({eventId:claim.event.id,leaseToken:claim.leaseToken,status:'failed',content:'尚未连接 DSH'});
  expect(f.topics.list(f.room.id).items).toEqual([]);
  f.topics.rememberNative([{laneId:lane,sessionId:BotDshBrain.sessionId(lane),exists:true,title:'DSH 实际标题',updatedAt:'2026-11-11T08:00:00.000Z'}]);
  expect(f.topics.list(f.room.id).items).toMatchObject([{id:first.id,title:'DSH 实际标题'}]);
  f.topics.rememberNative([{laneId:lane,sessionId:BotDshBrain.sessionId(lane),exists:false}]);expect(f.topics.list(f.room.id).items).toEqual([]);
  expect(store.getEvent(sent.events[0]!.id)?.status).toBe('failed');expect(f.topics.get(first.id,f.room.id).id).toBe(first.id);
});
it('uses native identity rather than matching titles, following native activity, deletion and rename in old and current sessions',()=>{
  const f=fixture(),old=f.send('旧本地标题'),claim=store.claim({workerId:'legacy'})!;
  store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);store.settle({eventId:claim.event.id,leaseToken:claim.leaseToken,status:'done',content:'完成'});
  const fresh=f.topics.create(f.room.id,'actual'),sent=f.send('本地标题');f.topics.bind(sent.events,fresh);
  const legacyLane='turn-'+old.events[0]!.id,lane=f.topics.lane(sent.events[0]!);
  const freshClaim=store.claim({workerId:'fresh'})!;store.markDispatched(freshClaim.event.id,freshClaim.leaseToken,freshClaim.event.id);
  expect(f.topics.nativeBindings(f.room.id).map(row=>row.laneId).sort()).toEqual([legacyLane,lane].sort());
  const state=(laneId:string,updatedAt:string)=>({laneId,sessionId:BotDshBrain.sessionId(laneId),exists:true,title:'同名会话',updatedAt});
  f.topics.rememberNative([state(legacyLane,'2026-11-11T08:00:00.000Z'),state(lane,'2026-11-11T07:00:00.000Z')]);
  expect(f.topics.list(f.room.id).items.map(row=>row.id)).toEqual(['legacy-'+claim.event.id,fresh.id]);
  f.topics.rememberNative([{...state(lane,'2026-11-11T09:00:00.000Z'),title:'在 DSH 中改名'}]);
  expect(f.topics.list(f.room.id).items[0]).toMatchObject({id:fresh.id,title:'在 DSH 中改名'});
  f.topics.rememberNative([{laneId:legacyLane,sessionId:BotDshBrain.sessionId(legacyLane),exists:false}]);
  expect(f.topics.list(f.room.id).items.map(row=>row.id)).toEqual([fresh.id]);
});
it('chooses group native activity independently of response order while retaining pending explicit renames',()=>{
  const f=fixture(),other=store.createCompanion({name:'另一个',persona:'另一个'}),room=store.createGroup({title:'群',memberIds:[f.companion.id,other.id],participationMode:'all'}),selected=f.topics.create(room.id,'group');
  const sent=store.enqueue({conversationId:room.id,senderId:'user',content:'群话题',sourceMessageId:'shared'});f.topics.bind(sent.events,selected);
  const states=sent.events.map((event,index)=>{const laneId=f.topics.lane(event);return{laneId,sessionId:BotDshBrain.sessionId(laneId),exists:true,title:index?'旧原生标题':'最新原生标题',updatedAt:index?'2026-11-11T07:00:00.000Z':'2026-11-11T08:00:00.000Z'};});
  f.topics.rememberNative(states);expect(f.topics.get(selected.id,room.id)).toMatchObject({title:'最新原生标题',updatedAt:'2026-11-11T08:00:00.000Z'});
  const claim=store.claim({workerId:'one'})!;store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);
  f.topics.rename(room.id,selected.id,'人工改名','rename');f.topics.rememberNative(states.toReversed());
  expect(f.topics.get(selected.id,room.id)).toMatchObject({title:'人工改名',renamePending:true,updatedAt:'2026-11-11T08:00:00.000Z'});
});
it('retains explicit renames and newest native title jobs across replay and out-of-order acknowledgements',()=>{
  const f=fixture(),selected=f.topics.create(f.room.id,'project'),sent=f.send('原始标题');f.topics.bind(sent.events,selected);
  const claim=store.claim({workerId:'one'})!;store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);
  f.topics.rename(f.room.id,selected.id,'手动标题','rename-one');const old=f.topics.titleJobs()[0]!;
  f.topics.rename(f.room.id,selected.id,'手动标题','rename-one');expect(f.topics.titleJobs()[0]?.revision).toBe(1);
  f.topics.rename(f.room.id,selected.id,'最终标题','rename-two');f.topics.titleResult(old);
  const latest=f.topics.titleJobs()[0]!;expect(latest).toMatchObject({title:'最终标题',revision:2});expect(f.topics.get(selected.id,f.room.id).renamePending).toBe(true);
  f.topics.titleResult(latest);expect(f.topics.get(selected.id,f.room.id)).toMatchObject({title:'最终标题',renamePending:false});
  f.topics.bind(sent.events,f.topics.get(selected.id,f.room.id));expect(f.topics.get(selected.id,f.room.id).title).toBe('最终标题');
  expect(()=>f.topics.rename(f.room.id,selected.id,'不同标题','rename-one')).toThrow('不同内容');
});
it('fuzzy-searches an old session beyond the recent page without importing the lifetime history',()=>{
  const f=fixture();let original='';
  for(let index=0;index<70;index++){
    const sent=f.send(index===0?'归档已久的重要关键词':'普通话题 '+index),claim=store.claim({workerId:'worker'})!;if(!index)original=sent.events[0]!.id;
    store.markDispatched(claim.event.id,claim.leaseToken,claim.event.id);store.settle({eventId:claim.event.id,leaseToken:claim.leaseToken,status:'done',content:'回答'});
  }
  const result=f.topics.list(f.room.id,'归档关键词');expect(result.items.map(topic=>topic.id)).toEqual(['legacy-'+original]);
  const hit=store.searchMessages(f.room.id,{query:'重要关键词'}).items[0]!;
  const reply=store.getMessage(store.getEvent(original)!.replyMessageId)!;
  for(const item of [hit,reply])expect(f.topics.historyTopicId(f.room.id,item.id,item.eventId)).toBe('legacy-'+original);
  expect(store.taskTransaction(sql=>sql.prepare('SELECT count(*) AS count FROM bot_native_topics').get())).toMatchObject({count:0});
  f.topics.select(f.room.id,result.items[0]!.id);expect(f.topics.lane(store.getEvent(original)!)).toBe('turn-'+original);
});

it('restores personal instructions for a public roll call without exposing a sibling assignment or another task', () => {
  const f=fixture();
  const alice=store.createCompanion({name:'甲',persona:'甲'}), bob=store.createCompanion({name:'乙',persona:'乙'});
  const group=store.createGroup({title:'项目组',memberIds:[f.companion.id,alice.id,bob.id]});
  const master=f.send('主任务').events[0]!;
  f.topics.bind([master],f.topics.create(f.room.id,'root'));
  const secretA=store.contactPeer(master,alice.id,'private-a','仅甲可见 '+ 'A'.repeat(1200));
  const secretB=store.contactPeer(master,bob.id,'private-b','仅乙可见');
  if (!secretA.accepted || !secretB.accepted) throw Error('Expected both private briefs to be delivered');
  const announce=store.enqueue({conversationId:group.id,senderId:f.companion.id,source:'companion',content:'已开场',
    recipientIds:[],correlationId:master.correlationId,causationId:master.id,peerReturnSourceEventId:master.id});
  const selected=f.topics.assignment(master,announce.message.id,group.id,[],{topicTitle:'联合验收'})!;
  const call=store.enqueue({conversationId:group.id,senderId:'user',recipientIds:[alice.id],content:'请甲发言'}).events[0]!;
  f.topics.bind([call],f.topics.get(selected.id,group.id));
  expect(store.peerReturns.privateBriefs(call,selected.id)).toMatchObject([{messageId:secretA.message.id,clipped:true}]);
  expect(store.peerReturns.privateBriefs(call,selected.id,secretB.message.id)).toEqual([]);
  const other=f.topics.create(group.id,'other');
  expect(store.peerReturns.privateBriefs(call,other.id,secretA.message.id)).toEqual([]);
  store.withdrawSources(alice.id,secretA.events[0]!.securityDomainId,[secretA.message.id]);
  expect(store.peerReturns.privateBriefs(call,selected.id,secretA.message.id)).toEqual([]);
});

it('reports the historical branch when a durable contact is retried after a different branch was selected',()=>{
  const f=fixture(), worker=store.createCompanion({name:'校对',persona:'校对'}), master=f.send('整理').events[0]!;
  f.topics.bind([master],f.topics.create(f.room.id,'master'));
  function deliver(callId:string, fork=false){
    const sent=store.contactPeer(master,worker.id,callId,callId);
    if(!sent.accepted) throw Error(sent.reason);
    return f.topics.assignment(master,sent.message.id,sent.conversationId,sent.events,{newTopic:fork});
  }
  const first=deliver('资料'),second=deliver('独立复核',true);
  expect(second?.id).not.toBe(first?.id);
  expect(deliver('资料')?.id).toBe(first?.id);
  expect(deliver('继续复核')?.id).toBe(second?.id);
});
