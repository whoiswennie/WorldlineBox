import { afterEach, expect, it } from 'vitest';
import { nativeCallback, nativeServiceFixture, waitNative } from '../fixtures/bot-native-service';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { parseGroupAttention, routeGroupAttention } from '../../src/main/companion-bot/group-attention';
import { botRequestSchema } from '../../src/shared/companion-bot';
import { selectBotWorkerInstance } from '../../src/main/companion-bot/worker-host-selection';
import type { DshInstance } from '../../src/shared/dsh-launcher';
const closes: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); });
it('reserves the announced seats across private callbacks and feeds each speaker the previous public speech', async () => {
  const order = ['seat-claude','seat-doro','seat-grok','seat-kimi','seat-yachiyo','seat-phoebe'];
  const names = ['Claude','Doro','Grok','Kimi','月见八千代','菲比啾比'];
  const speeches:string[] = [];
  let groupId = '', firstStarted = false, reunited = false, checked = false;
  let release!:()=>void;
  const hold = new Promise<void>(resolve=>{release=resolve;});
  const f = await nativeServiceFixture(async input=>{
    const body = JSON.parse(input.prompt), id = body.identity.id as string;
    if (body.room.kind==='direct' && id==='seat-kimi') {
      const send=(message:string,extra:object={})=>nativeCallback(input,'companion_group',{
        nativeSessionId:BotDshBrain.sessionId(input.laneId),operation:'send',conversationId:groupId,message,...extra},message);
      const early=await send('5号抢先亮牌');
      expect(early.result).toMatchObject({sent:false,code:'group_floor_reserved',currentSpeakerId:'seat-claude'});
      const inserted=await send('设备有问题，申请暂停。',{interruptReason:'设备故障'});
      expect(inserted.result).toMatchObject({receipt:'accepted',interruptReason:'设备故障'});
      checked=true;
      return '已告知主持人。';
    }
    if (id==='host') {
      if (body.delivery.kind==='peer-results') { reunited=true; return '发言已收齐。'; }
      const mismatch=await nativeCallback(input,'companion_group',{nativeSessionId:BotDshBrain.sessionId(input.laneId),
        operation:'send',conversationId:groupId,message:'发言顺序：Claude → Kimi。',recipientIds:['seat-kimi','seat-claude']});
      expect(mismatch.result).toMatchObject({sent:false,code:'group_speaker_order_mismatch',recipientIds:['seat-claude','seat-kimi']});
      return '2号昨夜出局。存活：1号 Claude、3号 Doro、4号 Grok、5号 Kimi、6号 月见八千代、7号 菲比啾比。\n\n发言按座位顺序来，每人三句以内：1号 Claude → 3号 Doro → 4号 Grok → 5号 Kimi → 6号 月见八千代 → 7号 菲比啾比。\n\n发言结束后投票。';
    }
    const previous=speeches.at(-1);
    if (previous) expect(body.groupTurn.messages.map((m:{text:string})=>m.text)).toContain(previous+' 的公开发言');
    speeches.push(id);
    if (id==='seat-claude') { firstStarted=true; await hold; }
    return id+' 的公开发言';
  });
  closes.push(f.close);
  try {
    for (const [index,id] of order.entries()) f.service.store.createCompanion({id,name:names[index]!,persona:'玩家'});
    f.service.store.createCompanion({id:'host',name:'主持人',persona:'主持'});
    groupId=f.service.store.createGroup({title:'牌桌',memberIds:['host',...order],participationMode:'mentions'}).id;
    await f.service.handle({type:'app.connect',appId:'box',conversationId:groupId});
    await f.service.handle({type:'message.send',conversationId:groupId,requestId:'start-day',content:'@主持人 请安排今天发言'});
    await waitNative(()=>firstStarted);
    await f.service.handle({type:'app.connect',appId:'box',conversationId:f.service.store.openDirect('seat-kimi').id});
    const urgent = await f.service.handle({type:'message.send',conversationId:f.service.store.openDirect('seat-kimi').id,requestId:'late-brief',content:'有情况要报'});
    const urgentReply = () => f.service.store.getMessage(urgent.replyMessageIds![0]!);
    await waitNative(()=>checked || urgentReply()?.status==='failed');
    expect(checked,urgentReply()?.error).toBe(true);
    release();
    await waitNative(()=>reunited);
    expect(speeches).toEqual(order);
    const texts=f.service.store.messagesPage(groupId).items.map(m=>m.content);
    expect(texts).not.toContain('5号抢先亮牌');
    expect(texts.filter(t=>t.endsWith(' 的公开发言'))).toEqual(order.map(id=>id+' 的公开发言'));
    expect(texts.filter(t=>t==='设备有问题，申请暂停。')).toHaveLength(1);
  } finally { release(); }
});
it('keeps every named role in a semantic speaking plan beyond the casual discussion limit', async () => {
  const order=['build','review','run','audit'];
  const speeches:string[]=[];
  const f=await nativeServiceFixture(async input=>{
    const body=JSON.parse(input.prompt);
    if (input.laneId.startsWith('group-attention-')) {
      expect(body.allowOrder).toBe(true);
      return JSON.stringify({ordered:true,recipients:order});
    }
    if (body.identity.id==='chair') return body.delivery.kind==='peer-results' ? '报告已收齐。' : '先请负责设计的同事介绍，再由评审、执行和审计依次汇报。';
    speeches.push(body.identity.id); return '已汇报。';
  });
  closes.push(f.close);
  for (const id of [...order,'chair','observer']) f.service.store.createCompanion({id,name:id,persona:id});
  const group=f.service.store.createGroup({title:'项目复核',memberIds:['chair',...order,'observer']});
  await f.service.handle({type:'message.send',requestId:'project',conversationId:group.id,content:'@chair 请安排汇报'});
  await waitNative(()=>f.service.store.messagesPage(group.id).items.some(m=>m.content==='报告已收齐。'));
  expect(speeches).toEqual(order);
});
it('validates explicit natural calls and complete member identities without prefix collisions', () => {
  const actors = [{ id: 'alpha', name: '大肥鱼' }, { id: 'beta', name: '大肥鱼姐姐' }, { id: 'gamma', name: 'GPT' }];
  expect(routeGroupAttention(actors, '大肥鱼在吗', 'automatic')).toEqual({ targets: ['alpha'], candidate: false });
  expect(routeGroupAttention(actors, '大肥鱼姐姐，你怎么看', 'automatic').targets).toEqual(['beta']);
  const linked = [...actors, { id: 'remote', name: '大肥鱼 · 工作站' }];
  expect(routeGroupAttention(linked, '@大肥鱼 · 工作站 请回复', 'mentions').targets).toEqual(['remote']);
  expect(routeGroupAttention(linked, '@大肥鱼 · 工作站 @大肥鱼 请回复', 'mentions').targets).toEqual(['remote', 'alpha']);
  expect(routeGroupAttention(actors, '@大肥鱼 · 工作站 请回复', 'mentions').targets).toEqual([]);
  expect(() => parseGroupAttention('{"recipients":["other"]}', ['alpha'])).toThrow('非成员');
});
it('routes an explicit group message directly to native DSH without an App judge model', async () => {
  const f = await nativeServiceFixture(async () => '原生伙伴回答'); closes.push(f.close);
  for (const [id, name] of [['alpha', 'Alice'], ['beta', 'Bob']]) f.service.store.createCompanion({ id: id!, name: name!, persona: name! });
  const room = f.service.store.createGroup({ title: '群', memberIds: ['alpha', 'beta'], participationMode: 'mentions' });
  await f.service.handle({ type: 'message.send', conversationId: room.id, content: '@Alice 请回应', requestId: 'native-group' });
  await waitNative(() => f.calls.length === 1 && f.service.store.getEvent(f.calls[0]!.eventId)?.status === 'done');
  const topic=(await f.service.handle({type:'state',conversationId:room.id})).snapshot!.chatRuntime!.topic!;
  expect(f.calls[0]!.laneId).toBe('topic-'+topic.id+'-alpha');
  expect(JSON.parse(f.calls[0]!.prompt).identity.id).toBe('alpha'); expect(f.calls[0]!.role).toBe('worker');
});

it('routes by public role and recent speech in a forty-member room, with no calls to spectators', async () => {
  const speakers:string[] = [], admissions: unknown[] = [];
  const f=await nativeServiceFixture(async input=>{
    const body=JSON.parse(input.prompt);
    if(input.laneId.startsWith('group-attention-')){
      admissions.push(body);
      const instance=await selectBotWorkerInstance({resolveBotInstance:async()=>({id:'shared'} as DshInstance)},f.service.store,input.laneId);
      expect(instance.id).toBe('shared');
      expect(input.tools).toEqual([]);
      expect(input.prompt).not.toContain('PRIVATE_CARD');
      if(body.message.includes('那位')) {
        expect(body.history.some((m:{text:string})=>m.text==='核对结果为 37。')).toBe(true);
        return JSON.stringify({recipients:['seat37']});
      }
      return JSON.stringify({recipients:body.members.filter((p:{role?:string})=>p.role==='核对库存').map((p:{id:string})=>p.id)});
    }
    speakers.push(body.identity.id);
    return body.identity.id==='seat37'?'核对结果为 37。':'已经收到。';
  });
  closes.push(f.close);
  const memberIds=Array.from({length:40},(_,i)=>'seat'+i);
  for(const id of memberIds){
    f.service.store.createCompanion({id,name:'成员'+id.slice(4),persona:'PRIVATE_CARD'});
    if(id==='seat37') f.service.store.updateCompanion(id,{name:'小程',profile:{kind:'original',summary:'核对库存'}});
  }
  const create={type:'conversation.create' as const,kind:'group' as const,title:'仓库',memberIds};
  expect(botRequestSchema.safeParse(create).success).toBe(true);
  const room=(await f.service.handle(create)).conversationId!;
  const send=(requestId:string,content:string)=>f.service.handle({type:'message.send',conversationId:room,content,requestId});
  expect((await send('notice','记录已经归档。')).replyMessageIds).toEqual([]);
  expect((await send('reported','昨天大家各自做了盘点。')).replyMessageIds).toEqual([]);
  expect(f.calls).toHaveLength(0);
  const question=await send('question','请负责库存的同事报一下数字。');
  await waitNative(()=>f.service.store.getMessage(question.replyMessageIds![0]!)?.status==='sent');
  expect(await send('question','请负责库存的同事报一下数字。')).toMatchObject({messageId:question.messageId,replyMessageIds:question.replyMessageIds});
  const followup=await send('followup','刚才报数的那位，能再确认一次吗？');
  await waitNative(()=>f.service.store.getMessage(followup.replyMessageIds![0]!)?.status==='sent');
  expect(admissions).toHaveLength(2);
  expect(speakers).toEqual(['seat37','seat37']);
});

it('allows retrying the same request after an invalid addressee decision without dispatching a duplicate turn', async () => {
  let decisions = 0;
  const f = await nativeServiceFixture(async input => {
    if (input.role === 'brain') return ++decisions === 1 ? 'invalid' : '{"recipients":["a"]}';
    return '已收到。';
  });
  closes.push(f.close);
  for (const id of ['a', 'b']) f.service.store.createCompanion({id, name:id, persona:id});
  const room = f.service.store.createGroup({title:'仓库',memberIds:['a','b']});
  const request = {type:'message.send' as const,conversationId:room.id,requestId:'inventory',content:'请负责库存的同事报数。'};
  await expect(f.service.handle(request)).rejects.toThrow('暂时无法确认');
  const result = await f.service.handle(request);
  expect(result.replyMessageIds).toHaveLength(1);
  await waitNative(() => f.service.store.getMessage(result.replyMessageIds![0]!)?.status === 'sent');
  expect(f.calls.filter(call => call.role === 'worker')).toHaveLength(1);
});

it('passes the floor to a naturally addressed peer in the same topic and keeps a new topic clean',async()=>{
  const inputs: Array<{speaker:string; messages:string[]}>=[];
  const f=await nativeServiceFixture(async input=>{
    const body=JSON.parse(input.prompt);
    inputs.push({speaker:body.identity.id,messages:body.groupTurn.messages.map((m:{text:string})=>m.text)});
    return body.message.content.includes('核对一下')?'小周，请确认单价。':'确认完毕。';
  });
  closes.push(f.close);
  for(const [id,name] of [['a','小林'],['b','小周'],['c','小刘']] as const) f.service.store.createCompanion({id,name,persona:name});
  const room=f.service.store.createGroup({title:'群',memberIds:['a','b','c']});
  await f.service.handle({type:'message.send',conversationId:room.id,requestId:'ask',content:'小林，核对一下。'});
  await waitNative(()=>f.service.store.messagesPage(room.id).items.some(m=>m.content==='确认完毕。' && m.status==='sent'));
  expect(inputs.map(i=>i.speaker)).toEqual(['a','b']);
  expect(inputs[1]!.messages).toContain('小林，核对一下。');
  await f.service.handle({type:'message.send',conversationId:room.id,requestId:'another',newTopic:true,content:'小周，在吗'});
  await waitNative(()=>inputs.length===3);
  expect(inputs[2]!.messages).toEqual([]);
});

it('keeps recent excerpts bounded and lets a later speaker read the omitted middle of an earlier group answer',async()=>{
  const long='开头'+ '甲'.repeat(820)+'中段原文'+'乙'.repeat(600)+'结论';
  const argument = '发言' + '🌱'.repeat(749) + '限定条件';
  const f=await nativeServiceFixture(async input=>{
    const body=JSON.parse(input.prompt);
    if(body.identity.id==='a') return long;
    const messages=body.groupTurn.messages as Array<{id:string;text:string;clipped:boolean}>;
    expect(messages).toHaveLength(8);
    expect(body.groupTurn.hasEarlier).toBe(true);
    const prior=messages.at(-1)!;
    expect(messages.map(row=>Array.from(row.text).length).reduce((a,b)=>a+b,0)).toBeLessThanOrEqual(8*720);
    expect(messages.at(-2)).toMatchObject({text:argument,clipped:false});
    expect(prior.clipped).toBe(true); expect(prior.text.length).toBe(1200);
    expect(prior.text.startsWith('开头')).toBe(true); expect(prior.text.endsWith('结论')).toBe(true);
    expect(prior.text).not.toContain('中段原文');
    const page=await nativeCallback(input,'chat_read_message',{messageId:prior.id,offset:822,limit:4},'verify-excerpt');
    expect(page.result?.text).toBe('中段原文');
    return '核对完成。';
  });
  closes.push(f.close);
  for (const id of ['a','b']) f.service.store.createCompanion({id,name:id,persona:id});
  const room=f.service.store.createGroup({title:'近期发言',memberIds:['a','b'],participationMode:'mentions'});
  await f.service.handle({type:'app.connect',appId:'box',conversationId:room.id});
  for(let i=0;i<12;i++) await f.service.handle({type:'message.send',conversationId:room.id,requestId:'note-'+i,content:'已公布编号 '+i});
  await f.service.handle({type:'message.send',conversationId:room.id,requestId:'medium',content:argument});
  const sent=await f.service.handle({type:'message.send',conversationId:room.id,requestId:'ordered',content:'@a @b 请依次核对。'});
  await waitNative(()=>f.service.store.getMessage(sent.replyMessageIds![1]!)?.status==='sent');
  expect(f.service.store.getMessage(sent.replyMessageIds![1]!)?.content).toBe('核对完成。');
});

it('publishes the settled speaker to the desktop before waiting for the next addressee decision', async () => {
  let notify = () => {}, reachedDecision = false;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release=resolve; });
  const firstReply = '请负责库存的同事报一下数字。';
  const f = await nativeServiceFixture(async input=>{
    if (input.laneId.startsWith('group-attention-')) { reachedDecision=true; await hold; return '{"recipients":[]}'; }
    return firstReply;
  }, {onEvent:event=>{if(event.type==='changed') notify();}});
  closes.push(f.close);
  try {
    for (const id of ['Alice','Bob']) f.service.store.createCompanion({id,name:id,persona:id});
    const group=f.service.store.createGroup({title:'排队测试',memberIds:['Alice','Bob']});
    let seen=false;
    notify=()=>{if(f.service.store.messagesPage(group.id).items.some(row=>row.status==='sent' && row.content===firstReply)) seen=true;};
    await f.service.handle({type:'message.send',conversationId:group.id,content:'@Alice 请开场',requestId:'opener'});
    await waitNative(()=>reachedDecision);
    expect(seen).toBe(true);
  } finally { release(); }
});
