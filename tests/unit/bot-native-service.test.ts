import { afterEach, expect, it } from 'vitest';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import { BotService, type BotServiceOptions } from '../../src/main/companion-bot/service';
import { BotTopics } from '../../src/main/companion-bot/topics';
import { BotDshBrain, BotDshOutputLimitError, BotDshTurnFailedError, type BotDshRun, type BotDshResult } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService, type BotMemoryPrepared } from '../../src/main/companion-bot/memory-service';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { botRequestSchema } from '../../src/shared/companion-bot';
import { BOT_TOOLS } from '../../src/main/companion-bot/tools';
import type {BotNativeContext} from '../../src/shared/companion-native-context';

class Memory extends BotMemoryService {
  constructor(root: string) { super({ root, runtime: async () => { throw Error('No VCP process in this protocol test'); }, embedding: async () => { throw Error('No model'); } }); }
  override async withdrawnSources() { return { revision: '0', sourceEventIds: [], sourceMessageIds: [] }; }
  override async appendHistory() { return { appended: [] }; }
  override async prepareTurn(input: Parameters<BotMemoryService['prepareTurn']>[0]): Promise<BotMemoryPrepared> {
    return { requestId: input.requestId, scope: input.scope, messages: input.messages, inputHash: 'native', nativeContext: 'VCP原生上下文', metadata: {}, events: [], status: 'ready' };
  }
  override async finishTurn() { return { recorded: true }; }
  override async resumePrepared(input:Parameters<BotMemoryService['resumePrepared']>[0]):Promise<BotMemoryPrepared>{return {requestId:input.requestId,scope:input.scope,messages:[],inputHash:'native',nativeContext:'VCP原生上下文',metadata:{},events:[],status:'ready'};}
}
class Brain extends BotDshBrain {
  calls: BotDshRun[] = [];
  stops: Array<{ eventId: string; suspend: boolean }> = [];
  stop: () => Promise<void> = async () => undefined;
  override async cancelDurable(input: Parameters<BotDshBrain['cancelDurable']>[0], suspend = false) {
    this.stops.push({ eventId: input.eventId, suspend }); await this.stop();
    return { accepted: true, paused: true, eventId: input.eventId, sessionId: BotDshBrain.sessionId(input.laneId) };
  }
  contextCalls:string[]=[];
  readContext:(laneId:string)=>Promise<BotNativeContext>=async laneId=>({source:'dsh-native-projections',sessionId:BotDshBrain.sessionId(laneId),state:'ready',asOfSeq:10,sampledAt:new Date().toISOString(),pressure:{pressureTokens:10000,projectedTokens:11000,contextWindow:128000}});
  override async topicContext(laneId:string){this.contextCalls.push(laneId);return this.readContext(laneId);}
  guidance:Array<{laneId:string;input:Parameters<BotDshBrain['send']>[1]}>=[];
  execute: (input: BotDshRun) => Promise<Partial<BotDshResult>> = async () => ({ text: '原生最终正文' });
  constructor() { super({ getHost: async () => { throw Error('Only native adapter boundary is mocked'); } }); }
  override async run(input: BotDshRun): Promise<BotDshResult> {
    if (input.laneId.startsWith('persona-review-')) {
      expect(input.tools).toEqual([]);
      return { sessionId: this.session(input), eventId: input.eventId, status: 'succeeded', text: input.prompt.includes('草莓蛋糕') ? 'memory' : 'trait' };
    }
    if (input.laneId.startsWith('memory-')) return { sessionId: this.session(input), eventId: input.eventId, status: 'succeeded', text: '{"notes":[]}' };
    this.calls.push(input);
    return { sessionId: this.session(input), eventId: input.eventId, status: 'succeeded', text: '', ...await this.execute(input) };
  }
  private session(input: BotDshRun) { return BotDshBrain.sessionId(input.laneId); }
  override async archive() {}
  override async send(laneId:string,input:Parameters<BotDshBrain['send']>[1]){this.guidance.push({laneId,input});}
  override async close() {}
}
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture(options?: Pick<BotServiceOptions, 'prewarmMemory' | 'ensureCompanionBindings'>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-native-service-')), brain = new Brain();
  const media = new BotMediaService({ root: path.join(root, 'media'), builtinRoot: path.join(root, 'builtins') });
  const memory = new Memory(path.join(root, 'memory'));
  const service = new BotService({ root, brain, media, memory, ...options,
    model: () => ({ apiFormat: 'openai_chat', baseUrl: 'http://127.0.0.1:9', model: 'fixture', apiKey: 'test-only' }), onEvent: () => undefined });
  const snapshot = (await service.handle({ type: 'state' })).snapshot!, room = snapshot.conversations[0]!;
  cleanups.push(async () => { await service.shutdown(); await rm(root, { recursive: true, force: true }); });
  let sequence = 0;
  const send = (content: string) => service.handle({ type: 'message.send', conversationId: room.id, content, requestId: 'native-' + ++sequence });
  return { root, brain, service, room, send, memory };
}
async function until(check: () => boolean | Promise<boolean>) {
  const end = Date.now() + 5000;
  while (!await check()) { if (Date.now() > end) throw Error('Native service did not settle'); await new Promise(resolve => setTimeout(resolve, 10)); }
}
async function callback(input: BotDshRun, name: string, args: object, callId = 'native-tool') {
  const response = await fetch(input.callback.url, { method: 'POST', headers: { authorization: 'Bearer ' + input.callback.token, 'content-type': 'application/json' },
    body: JSON.stringify({ laneId: input.laneId, eventId: input.eventId, callId, name, args }) });
  const result = await response.json() as { ok: boolean; result?: unknown; error?: string };
  if (!result.ok) throw Error(result.error); return result.result;
}
it('releases a pending first-install binding when shutting down for data cleanup', async () => {
  let started = false, finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const f = await fixture({ prewarmMemory: true, ensureCompanionBindings: async () => { started = true; await pending; } });
  try {
    await f.service.handle({ type: 'state', conversationId: f.room.id });
    await until(() => started);
    let stopped = false;
    void f.service.shutdown().then(() => { stopped = true; });
    await until(() => stopped);
  } finally { finish(); }
});
it('creates and edits a specialist through the partner callback, protects built-ins and rejects a preference disguised as a value',async()=>{
  const f=await fixture();
  let specialistId='';
  f.brain.execute=async input=>{
    const invoke=(name:string,args:object,key:string)=>callback(input,name,{...args,nativeSessionId:BotDshBrain.sessionId(input.laneId)},key);
    const args={operation:'create',name:'校对伙伴',profile:{kind:'original',summary:'负责校对'},prompt:'核对术语，保留原意。'};
    const created=await invoke('companion_manage',args,'create') as {id:string};
    specialistId=created.id;
    expect(await invoke('companion_manage',args,'create')).toEqual(created);
    await invoke('companion_manage',{operation:'update',companionId:specialistId,name:'审校',prompt:'先核原文，再检查单位。'},'edit');
    expect(await invoke('companion_manage',{operation:'read',companionId:specialistId},'read')).toMatchObject({name:'审校',prompt:'先核原文，再检查单位。'});
    for(const op of ['update','delete']) await expect(invoke('companion_manage',{operation:op,companionId:'builtin-dafeiyu',name:'changed'},op)).rejects.toThrow('内置');
    await expect(invoke('persona_grow',{act:'form',direction:'values',baseline:'我以前点柠檬派',thought:'草莓蛋糕排在第一位。',next:'下次选草莓。',reason:'刚刚尝过。',quote:'草莓蛋糕'},'grow')).rejects.toThrow('VCP');
    return {text:'已创建审校伙伴。'};
  };
  const first=await f.send('创建一个校对伙伴。这里还有草莓蛋糕。');
  await until(()=>f.service.store.getMessage(first.replyMessageIds![0]!)?.status==='sent');
  expect(f.service.store.getCompanion(specialistId)?.persona).toBe('先核原文，再检查单位。');
  expect(f.service.store.growth.page('builtin-dafeiyu').directions).toHaveLength(0);
});
it('lets a custom actor edit its own card through the same settings used by the desktop', async () => {
  const f = await fixture();
  const room = await f.service.handle({ type:'companion.create', name:'剪辑师', persona:'复核镜头。' });
  const id = f.service.store.getConversation(room.conversationId!)!.memberIds.find(member => member !== 'user')!;
  f.brain.execute = async input => {
    const invoke = (name:string, args:object, key:string) => callback(input, name, { ...args, nativeSessionId:BotDshBrain.sessionId(input.laneId) }, key);
    const configure = (fields:object, key:string) => invoke('companion_configure', { settings:{companionId:id, ...fields} }, key);
    await mkdir(input.cwd,{recursive:true});
    await copyFile(path.resolve('public/companion-bot/builtins/huan-black/portrait.png'), path.join(input.cwd,'face.png'));
    await invoke('companion_manage',{operation:'update', companionId:id, avatar:{workspacePath:'face.png'}, workerConcurrency:3},'avatar');
    expect(f.service.store.getCompanion(id)).toMatchObject({avatar:expect.stringContaining('data:image/png;base64,'),workerConcurrency:3});
    const start = (await f.service.handle({type:'companion.portrait.get',companionId:id})).portrait!;
    const original = f.service.store.getCompanion(id)!.avatar;
    const view = (companionId:string) => invoke('companion_view',{companionId},'view-'+companionId) as Promise<{avatarPath:string;avatarKind:string;references:{path:string}[]}>;
    const own = await view(id);
    expect(own.avatarKind).toBe('custom');
    expect(await readFile(own.avatarPath)).toEqual(Buffer.from(original!.split(',')[1]!,'base64'));
    expect(own.references).toHaveLength(1);
    expect((await view('builtin-dafeiyu')).references.length).toBeGreaterThan(0);
    const details={name:'作品角色',profile:{kind:'existing',summary:'测试用人物简介',work:'测试作品'},avatar:{workspacePath:'face.png'}};
    const checked = await invoke('companion_manage',{operation:'preview_avatar',...details},'preview-character') as {previewReceipt:string};
    const args = {operation:'create',...details,prompt:'第一人称交流。',previewReceipt:checked.previewReceipt};
    await expect(invoke('companion_manage',{...args,name:'不同角色'},'wrong-character')).rejects.toThrow('previewReceipt');
    const saved = await invoke('companion_manage',args,'new-character') as {id:string};
    expect(f.service.store.getCompanion(saved.id)).toMatchObject({createdBy:id,profile:details.profile});
    const seen = await view(saved.id);
    expect(await readFile(seen.avatarPath)).toEqual(await readFile(own.avatarPath));
    const crop = { x:0.3, y:0.2, zoom:2 };
    const preview = await invoke('companion_manage',{operation:'preview_avatar', companionId:id, crop},'preview') as {previewPath:string};
    expect((await readFile(preview.previewPath)).subarray(1,4).toString()).toBe('PNG');
    expect(f.service.store.getCompanion(id)!.avatar).toBe(original);
    await invoke('companion_manage',{operation:'update', companionId:id, crop},'reframe');
    expect(f.service.store.getCompanion(id)!.avatar).not.toBe(original);
    expect((await f.service.handle({type:'companion.portrait.get',companionId:id})).portrait).toMatchObject({source:start.source,crop});
    await expect(f.service.handle({type:'companion.portrait.save',companionId:id,expectedRevision:start.revision,crop:start.crop})).rejects.toThrow('已被更新');
    await invoke('companion_manage',{operation:'update', companionId:id, crop:start.crop},'recenter');
    expect(f.service.store.getCompanion(id)!.avatar).toBe(original);
    await expect(invoke('companion_manage',{operation:'update', companionId:id, name:'不能部分保存', avatar:{workspacePath:'../face.png'}},'outside')).rejects.toThrow();
    await expect(invoke('companion_manage',{operation:'update', companionId:id, avatar:{attachmentId:'unshared-image'}},'unshared')).rejects.toThrow('获准');
    expect(f.service.store.getCompanion(id)?.name).toBe('剪辑师');
    await invoke('companion_manage',{operation:'update', companionId:id, avatar:null},'reset');
    expect(f.service.store.getCompanion(id)?.avatar).toBeUndefined();
    const template = await configure({type:'companion.personas.save', name:'分镜', prompt:'先核对镜头顺序。', activate:true},'template') as {persona:{id:string}};
    expect(f.service.store.getCompanion(id)?.activePersonaId).toEqual(template.persona.id);
    await configure({type:'companion.appearance', patch:{scene:'plain', gazeEnabled:true}},'appearance');
    expect((await f.service.handle({type:'companion.appearance',companionId:id})).appearance).toEqual({scene:'plain',gazeEnabled:true});
    await configure({type:'companion.schedule',command:{operation:'save',draft:{title:'复盘', prompt:'回顾镜头',enabled:false,recurrence:{kind:'daily',time:'10:00'}}}},'schedule');
    expect((await f.service.handle({type:'companion.schedule',companionId:id,command:{operation:'list'}})).schedule?.items.some(item=>item.title==='复盘')).toBe(true);
    await expect(configure({type:'companion.personas.restore',companionId:'builtin-dafeiyu'},'protected')).rejects.toThrow('内置');
    return {text:'已设置。'};
  };
  const sent = await f.service.handle({type:'message.send', conversationId:room.conversationId!, content:'调整自己的资料。', requestId:'self-edit'});
  await until(() => f.service.store.getMessage(sent.replyMessageIds![0]!)?.status === 'sent');
});
it('records a self-authored judgment through the native callback and applies it on the next turn',async()=>{
  const f=await fixture(), thought='我开始留意线条里的停顿。';
  f.brain.execute=async input=>{
    expect(input.workerTools?.some(t=>t.name==='persona_grow')).toBe(true);
    const result=await callback(input,'persona_grow',{act:'form',direction:'methodology',baseline:'看作品时我常盯着完成度。',thought,reason:'抖动表现出了重量。',next:'评价一幅画时先问哪一笔传出了重量。',quote:'线条很有力',
      nativeSessionId:BotDshBrain.sessionId(input.laneId)});
    expect(result).toMatchObject({id:expect.any(Number)});
    return {text:'我想再看一次。'};
  };
  const first=await f.send('我觉得这幅的线条很有力。');await until(()=>f.service.store.getMessage(first.replyMessageIds![0]!)?.status==='sent');
  f.brain.execute=async input=>{expect(input.system).toContain(thought);return {text:'从线条开始看吧。'};};
  const second=await f.send('再看一幅？');await until(()=>f.service.store.getMessage(second.replyMessageIds![0]!)?.status==='sent');
  const companionId=f.service.store.getEvent(f.brain.calls[0]!.eventId)!.companionId;
  const growth=(await f.service.handle({type:'companion.growth.list',companionId})).growth!;
    expect(growth.records).toMatchObject([{thought,quote:'线条很有力'}]);
    expect((await f.service.handle({type:'companion.growth.source',companionId,path:growth.path!.id,record:growth.records[0]!.id})).growthSource)
      .toMatchObject({kind:'message',text:expect.stringContaining('线条很有力')});
});
it('redirects a standalone request about the companion’s voice from the diary to a traceable change', async () => {
  const f = await fixture();
  const feedback = '我希望你可以使用活泼的、类似于二次元傲娇女孩的口气跟我说话';
  const trait = '我愿意在熟人面前更常用俏皮的语气。';
  let blocked: unknown;
  f.brain.execute = async input => {
    expect(input.system).toContain('这是用户直接对你说话方式的反馈');
    expect(input.workerTools?.some(tool => tool.name === 'call_present')).toBe(false);
    blocked = await callback(input, 'memory_write', {content:feedback,tags:['说话风格']}, 'misrouted-diary');
    await callback(input, 'persona_grow', {
      act:'form', direction:'voice', baseline:'平时我只偶尔嘴硬一句。', thought:trait,
      next:'闲聊时我会多开点小玩笑。', reason:'我试着这样接话，觉得比平铺直叙更自在。',
      quote:'活泼的、类似于二次元傲娇女孩的口气', nativeSessionId:BotDshBrain.sessionId(input.laneId),
    }, 'accept-voice');
    return {text:'哼，那就这样说。'};
  };
  const first = await f.send(feedback);
  await until(() => f.service.store.getMessage(first.replyMessageIds![0]!)?.status==='sent');
  expect(blocked).toMatchObject({written:false,guidance:expect.stringContaining('persona_grow')});
  const event = f.service.store.getEvent(f.brain.calls[0]!.eventId)!;
  expect(f.service.store.getMetadata('native-memory-write-input:'+event.id+':misrouted-diary')).toBeUndefined();
  expect(f.service.store.growth.page(event.companionId).directions).toMatchObject([{direction:'voice',thought:trait}]);
  f.brain.execute = async input => {
    expect(input.system).toContain(trait);
    return {text:'猜猜我先挑哪一首？'};
  };
  const second = await f.send('挑哪首？');
  await until(() => f.service.store.getMessage(second.replyMessageIds![0]!)?.status==='sent');
});
it('reads the selected topic context without inference and retains a labelled saved reading when DSH disconnects',async()=>{
  const f=await fixture(),sent=await f.send('项目上下文');await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='sent');
  const topic=(await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!.chatRuntime!.topic!;
  const command={type:'topic.context' as const,conversationId:f.room.id,topicId:topic.id,companionId:f.service.store.getEvent(f.brain.calls[0]!.eventId)!.companionId};
  const result=await f.service.handle(command);expect(result.topicContext?.sample?.pressure?.projectedTokens).toBe(11000);expect(f.brain.calls).toHaveLength(1);
  f.brain.readContext=async()=>{throw Error('DSH disconnected');};const offline=await f.service.handle(command);
  expect(offline.topicContext).toMatchObject({stale:true,error:'DSH disconnected',sample:{sessionId:result.topicContext!.sample!.sessionId,pressure:{projectedTokens:11000}}});
  const empty=(await f.service.handle({type:'topic.new',conversationId:f.room.id,requestId:'empty-context'})).topic!,calls=f.brain.contextCalls.length;
  expect((await f.service.handle({...command,topicId:empty.id})).topicContext?.sample).toBeUndefined();expect(f.brain.contextCalls).toHaveLength(calls);
});
it('projects native context pushes independently of chat output and never treats a meter frame as dispatch admission',async()=>{
  const f=await fixture();let eventId='';
  f.brain.execute=async input=>{eventId=input.eventId;const context=await f.brain.readContext(input.laneId);
    input.onEvent?.({type:'context',sequence:1,receivedAt:new Date().toISOString(),context});
    expect(f.service.store.getEvent(input.eventId)?.dshEventId).toBeUndefined();
    input.onEvent?.({type:'context',sequence:2,receivedAt:new Date().toISOString(),context:{...context,sessionId:'another-session',asOfSeq:999,pressure:{projectedTokens:999999,contextWindow:128000}}});
    input.onEvent?.({type:'context',sequence:3,receivedAt:new Date().toISOString(),context:{...context,pressure:{contextWindow:-1}}});
    return{text:'正式正文'};
  };
  const sent=await f.send('实时统计');await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='sent');
  const snapshot=(await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!,sample=snapshot.chatRuntime!.contexts![f.service.store.getEvent(eventId)!.companionId]!;
  expect(sample.pressure?.projectedTokens).toBe(11000);expect(snapshot.messages.find(message=>message.id===sent.replyMessageIds![0])?.execution?.steps.some(step=>step.type==='context')).toBe(false);
});
it('reconciles all ordered user-facing parts from a cached native receipt without duplicating delivery',async()=>{
  const f=await fixture(),file=path.join(f.root,'receipt-output.txt');await writeFile(file,'NATIVE_FILE');
  f.brain.execute=async()=>({text:'关键回答\n\n完成',artifacts:[{path:file}],outputs:[{id:'native-text-10',sequence:10,text:'关键回答'},{id:'native-files-20',sequence:20,files:[{path:file}]},{id:'native-text-30',sequence:30,text:'完成'}]});
  const sent=await f.send('缓存回执重连');await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='sent');
  const message=f.service.store.getMessage(sent.replyMessageIds![0]!)!;expect(message.content).toBe('关键回答\n\n完成');expect(message.parts?.map(part=>part.sequence)).toEqual([10,20,30]);expect(message.attachments).toHaveLength(1);
});
it('retains early answers and delivered files when a later native step fails, including a cold receipt',async()=>{
  const f=await fixture(),file=path.join(f.root,'partial-output.txt');await writeFile(file,'PARTIAL_NATIVE_FILE');
  f.brain.execute=async input=>{const result:BotDshResult={eventId:input.eventId,sessionId:BotDshBrain.sessionId(input.laneId),status:'failed',text:'已确认的关键结论',artifacts:[{path:file}],outputs:[{id:'native-text-10',sequence:10,text:'已确认的关键结论'},{id:'native-files-20',sequence:20,files:[{path:file}]}]};throw new BotDshTurnFailedError(input.eventId,'后续模型步骤失败',result.text,true,undefined,result);};
  const sent=await f.send('失败前的结果不能消失');await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='failed');
  const message=f.service.store.getMessage(sent.replyMessageIds![0]!)!;expect(message.content).toBe('已确认的关键结论');expect(message.parts?.map(part=>part.sequence)).toEqual([10,20]);expect(message.attachments).toHaveLength(1);expect(message.error).toContain('后续模型步骤失败');
});
it('routes a follow-up to the selected native DSH session without replaying the application transcript', async () => {
  const f = await fixture();
  const first = await f.send('第一轮的私有上下文');
  await until(() => f.service.store.getMessage(first.replyMessageIds![0]!)?.status === 'sent');
  const second = await f.send('第二轮');
  await until(() => f.service.store.getMessage(second.replyMessageIds![0]!)?.status === 'sent');
  expect(f.brain.calls).toHaveLength(2);
  expect(f.brain.calls[0]!.laneId).toBe(f.brain.calls[1]!.laneId);
  expect(f.brain.calls[0]!.cwd).toBe(f.brain.calls[1]!.cwd);
  expect(f.brain.calls[1]!.prompt).not.toContain('第一轮的私有上下文');
  expect(JSON.parse(f.brain.calls[1]!.prompt)).not.toHaveProperty('memoryEvidence');
  expect(f.brain.calls[1]!.memoryContext).toBe('VCP原生上下文');
  expect(f.brain.calls[1]).toMatchObject({ role: 'worker', workerAccess: 'full', tools: [] });
  expect(f.service.store.getMessage(second.replyMessageIds![0]!)!.content).toBe('原生最终正文');
});
it.each(['unsent', 'attempted'])('handles a legacy frozen user envelope at the %s delivery boundary', async dispatch => {
  const f = await fixture(), prepare = f.memory.prepareTurn.bind(f.memory);
  f.memory.prepareTurn = async input => {
    f.service.store.setMetadata('native-input:' + input.requestId, JSON.stringify({ system: '', prompt: JSON.stringify({ memoryEvidence: 'RETIRED_DIARY', files: [] }) }));
    f.service.store.setMetadata('native-dispatch:' + input.requestId, dispatch);
    return prepare(input);
  };
  const sent = await f.send('只保留真实的新问题'), reply = () => f.service.store.getMessage(sent.replyMessageIds![0]!);
  await until(() => ['sent', 'failed'].includes(reply()?.status ?? ''));
  if (dispatch === 'attempted') {
    expect(reply()?.status).toBe('failed'); expect(reply()?.error).toContain('请发送新问题'); expect(f.brain.calls).toHaveLength(0);
  } else {
    const call = f.brain.calls[0]!;
    expect(reply()?.status).toBe('sent'); expect(call.prompt).toContain('只保留真实的新问题'); expect(call.prompt).not.toContain('RETIRED_DIARY');
    expect(f.service.store.getMetadata('native-input:' + call.eventId)).not.toContain('memoryEvidence');
    expect(call.memoryContext).toBe('VCP原生上下文');
  }
});
it('creates a new topic explicitly and reconnects earlier native history without changing the companion workspace',async()=>{
  const f=await fixture(),first=await f.send('先前项目');await until(()=>f.service.store.getMessage(first.replyMessageIds![0]!)?.status==='sent');
  const prior=(await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!.chatRuntime!.topic!;
  // Existing profiles can still contain the previous release's per-topic transcript setting.
  f.service.store.setMetadata('native-topic-transcript:' + f.room.id, '1');
  const desktop = async (before?: number) => (await f.service.handle({type:'state', conversationId:f.room.id, surface:'chat', before})).snapshot!;
  const focused = async (before?: number) => (await f.service.handle({type:'state', conversationId:f.room.id, surface:'chat', currentTopicOnly:true, before})).snapshot!;
  const openMeeting = () => f.service.handle({type:'call.open', conversationId:f.room.id, sessionId:'empty-meeting'});
  const meeting = (await openMeeting()).snapshot!.chatRuntime!.topic!;
  expect(meeting.title).toContain('视频会面');
  const draft = (await f.service.handle({type:'topic.new',conversationId:f.room.id,requestId:'manual-new'})).topic!;
  expect(draft.id).not.toBe(meeting.id);
  expect(draft.title).toBe('新话题');
  expect((await f.service.handle({type:'topic.new',conversationId:f.room.id,requestId:'click-again'})).topic!.id).toBe(draft.id);
  await openMeeting();
  const firstIds = [first.messageId, ...first.replyMessageIds!];
  const afterSwitch = await desktop();
  expect(afterSwitch.chatRuntime?.topic?.id).toBe(draft.id);
  expect(afterSwitch.messages.map(row => row.id)).toEqual(firstIds);
  expect(await focused()).toMatchObject({transcriptTopicId:draft.id, messages:[], hasMore:false});
  const second=await f.send('独立问题');await until(()=>f.service.store.getMessage(second.replyMessageIds![0]!)?.status==='sent');
  const inDraft = await desktop();
  const bothTopics = [...firstIds, second.messageId, ...second.replyMessageIds!];
  expect(inDraft.messages.map(row => row.id)).toEqual(bothTopics);
  const secondSequence = inDraft.messages.find(row => row.id === second.messageId)!.sequence;
  expect((await desktop(secondSequence)).messages.map(row => row.id)).toEqual(firstIds);
  expect((await focused()).messages.map(row => row.id)).toEqual([second.messageId, ...second.replyMessageIds!]);
  expect((await focused(secondSequence)).messages).toEqual([]);
  await f.service.handle({type:'topic.select',conversationId:f.room.id,topicId:prior.id});
  const third=await f.send('追问先前项目');await until(()=>f.service.store.getMessage(third.replyMessageIds![0]!)?.status==='sent');
  expect(f.brain.calls[0]?.laneId).not.toBe(f.brain.calls[1]?.laneId);expect(f.brain.calls[2]?.laneId).toBe(f.brain.calls[0]?.laneId);
  expect((await desktop()).messages.map(row => row.id)).toEqual([...bothTopics, third.messageId, ...third.replyMessageIds!]);
  expect((await focused()).messages.map(row => row.id)).toEqual([...firstIds, third.messageId, ...third.replyMessageIds!]);
  const history = await f.service.handle({type:'history.search', conversationId:f.room.id, query:'独立问题'});
  expect(history.history!.items.map(row => row.id)).toContain(second.messageId);
});
it('keeps a group message with no recipients visible across topic switches', async () => {
  const {service} = await fixture();
  const group = await service.handle({type:'conversation.create',kind:'group',title:'只在提及时回复',memberIds:['builtin-dafeiyu','claude'],participationMode:'mentions'});
  const conversationId = group.conversationId!;
  const selectNew = async (requestId: string) => (await service.handle({type:'topic.new',conversationId,requestId})).topic!;
  const page = async () => (await service.handle({type:'state',conversationId,surface:'chat'})).snapshot!.messages.map(row => row.id);
  const first = await selectNew('first');
  const sent = await service.handle({type:'message.send',conversationId,content:'今天的笔记',requestId:'no-recipient'});
  expect(sent).toMatchObject({ok:true,replyMessageIds:[]});
  expect(await page()).toEqual([sent.messageId]);
  expect((await selectNew('second')).id).not.toBe(first.id);
  expect(await page()).toEqual([sent.messageId]);
  await service.handle({type:'topic.select',conversationId,topicId:first.id});
  expect(await page()).toEqual([sent.messageId]);
});
it('queues new input above the composer, steers it exactly once into the pinned task and preserves the original supplemental input',async()=>{
  const f=await fixture();let finish!:(text:Partial<BotDshResult>)=>void;f.brain.execute=()=>new Promise(resolve=>{finish=resolve;});
  const first=await f.send('正在执行的项目');await until(()=>!!finish);
  const target = new BotTopics(f.service.store).reference(f.brain.calls[0]!.eventId)!.id;
  const second=await f.send('包含用户新要求的补充');
  const pending=(await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!.chatRuntime!;
  expect(pending.queued[0]?.messageId).toBe(second.messageId);expect(pending.hiddenMessageIds).toContain(second.replyMessageIds![0]);
  const rows = () => f.service.store.historyProjectionPage(f.room.id, { after: 0, through: f.service.store.historyProjectionHead(f.room.id), limit: 32 });
  expect(rows().find(item => item.message.id === second.messageId)?.awaitingTopic).toBe(true);
  await f.service.handle({type:'message.guide',conversationId:f.room.id,messageId:second.messageId!});await f.service.handle({type:'message.guide',conversationId:f.room.id,messageId:second.messageId!});
  expect(f.brain.guidance).toHaveLength(1);expect(f.brain.guidance[0]?.laneId).toBe(f.brain.calls[0]?.laneId);expect(f.brain.guidance[0]?.input.text).toContain('包含用户新要求的补充');
  finish({text:'已按补充完成'});await until(()=>f.service.store.getMessage(first.replyMessageIds![0]!)?.status==='sent');
  expect(f.brain.calls).toHaveLength(1);expect(f.service.store.eventForReply(second.replyMessageIds![0]!)?.status).toBe('cancelled');
  expect(f.service.store.getMessage(second.messageId!)?.content).toBe('包含用户新要求的补充');
  expect(rows().find(item => item.message.id === second.messageId)).toMatchObject({ topicId: target, awaitingTopic: false });
});
it('projects real native deliveries onto the reply and preserves process separately from final text', async () => {
  const f = await fixture();
  f.brain.execute = async input => {
    const file = path.join(input.cwd, 'native-report.txt'); await writeFile(file, 'DSH原生产物');
    input.onEvent?.({ type: 'tool_call', sequence: 1, receivedAt: new Date().toISOString(), toolName: 'present' });
    input.onEvent?.({ type: 'artifacts', sequence: 2, receivedAt: new Date().toISOString(), artifacts: [{ path: file }] });
    return { text: '最终交付正文', artifacts: [{ path: file }] };
  };
  const sent = await f.send('写一份文件');
  await until(() => f.service.store.getMessage(sent.replyMessageIds![0]!)?.status === 'sent');
  const snapshot = (await f.service.handle({ type: 'state', conversationId: f.room.id })).snapshot!;
  const reply = snapshot.messages.find(message => message.id === sent.replyMessageIds![0])!;
  expect(reply.content).toBe('最终交付正文'); expect(reply.attachments).toHaveLength(1);
  expect(reply.attachments![0]!.name).toBe('native-report.txt');
  expect(reply.execution).toMatchObject({ status: 'succeeded', steps: [{ toolName: 'present' }, { type: 'artifacts' }] });
  const followup = await f.send('继续检查结果');
  await until(() => f.service.store.getMessage(followup.replyMessageIds![0]!)?.status === 'sent');
  expect(JSON.parse(f.brain.calls[1]!.prompt).files).toEqual([]);
  expect(f.brain.calls[1]!.prompt).not.toContain('native-report.txt');
});
it('keeps a native question pending and resumes that exact session after the user answers', async () => {
  const f = await fixture();
  f.brain.execute = async input => ({ text: '用户选择：' + (await callback(input, 'chat_ask_user', { question: '选择红色还是蓝色？' }) as { text: string }).text });
  const sent = await f.send('需要一个选择');
  let questionId = '';
  await until(async () => { const reply = (await f.service.handle({ type: 'state', conversationId: f.room.id })).snapshot!.messages.find(message => message.id === sent.replyMessageIds![0]); questionId = reply?.execution?.question?.id ?? ''; return !!questionId; });
  const historical = (await f.service.handle({type:'state', conversationId:f.room.id, before:1})).snapshot!;
  expect(historical.messages).toHaveLength(0);
  expect(historical.pendingQuestions).toEqual([expect.objectContaining({id:questionId, messageId:sent.replyMessageIds![0], text:'选择红色还是蓝色？'})]);
  await f.service.handle({ type: 'execution.answer', messageId: sent.replyMessageIds![0]!, questionId, text: '蓝色' });
  await until(() => f.service.store.getMessage(sent.replyMessageIds![0]!)?.status === 'sent');
  expect((await f.service.handle({type:'state', conversationId:f.room.id})).snapshot!.pendingQuestions).toEqual([]);
  expect(f.brain.calls).toHaveLength(1); expect(f.service.store.getMessage(sent.replyMessageIds![0]!)!.content).toBe('用户选择：蓝色');
});
it('persists native reasoning as complete loop phases rather than one row per streamed delta',async()=>{
  const f=await fixture();
  f.brain.execute=async input=>{
    let sequence=0;
    const emit=(patch:Partial<Parameters<NonNullable<BotDshRun['onEvent']>>[0]>)=>input.onEvent?.({type:'reasoning',sequence:++sequence,receivedAt:new Date().toISOString(),nativeSessionId:'root',nativeTurn:1,nativeStep:1,...patch});
    emit({type:'status',stage:'step_start',summary:'开始第 1 步处理'});
    for(const text of ['用户','让我','自我介绍'])emit({text,streamId:'attempt-a'});
    emit({text:'用户让我自我介绍。',streamId:'attempt-a',textMode:'snapshot',outputState:'committed'});
    emit({type:'status',stage:'step_start',nativeStep:2,summary:'开始第 2 步处理'});
    emit({nativeStep:2,text:'下一步思考',streamId:'attempt-b'});
    return {text:'最终正文'};
  };
  const sent=await f.send('介绍自己');await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='sent');
  const snapshot=(await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!;
  const reply=snapshot.messages.find(message=>message.id===sent.replyMessageIds![0])!;
  expect(reply.execution!.steps.filter(item=>item.type==='reasoning').map(item=>item.text)).toEqual(['用户让我自我介绍。','下一步思考']);
  expect(reply.content).toBe('最终正文');
});
it('removes application task APIs and custom file delivery tools', () => {
  expect(botRequestSchema.safeParse({ type: 'task.list', conversationId: 'room' }).success).toBe(false);
  for (const name of ['dsh_task', 'dsh_plan', 'chat_send_file', 'worker_chat_send_file']) expect(BOT_TOOLS.some(tool => tool.name === name)).toBe(false);
});
it('continues a budget-limited reply in the exact native session and finishes its VCP response only once',async()=>{
  const f=await fixture();
  f.brain.execute=async input=>{
    if(input.continueAfterSeq!==78)throw new BotDshOutputLimitError(input.eventId,BotDshBrain.sessionId(input.laneId),input.continueAfterSeq===77?78:77,'已写入一半',true);
    return {text:'续跑后的最终正文'};
  };
  const sent=await f.send('开发项目');await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='failed');
  const messageId=sent.replyMessageIds![0]!,before=(await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!.messages.find(item=>item.id===messageId)!;
  expect(before.execution?.continuation).toEqual({checkpoint:78});expect(before.content).toBe('已写入一半');
  expect(f.service.store.taskTransaction(sql=>sql.prepare("SELECT COUNT(*) n FROM bot_memory_jobs WHERE kind='response'").get())).toEqual({n:0});
  const request={type:'execution.continue' as const,messageId,requestId:'once-only'};
  await f.service.handle(request);await f.service.handle(request);
  await until(()=>f.service.store.getMessage(messageId)?.status==='sent');
  expect(f.brain.calls.map(call=>call.continueAfterSeq)).toEqual([undefined,77,78]);
  expect(new Set(f.brain.calls.map(call=>call.eventId)).size).toBe(1);expect(new Set(f.brain.calls.map(call=>call.laneId)).size).toBe(1);
  expect(f.service.store.getMessage(messageId)!.content).toBe('续跑后的最终正文');
  expect(f.service.store.taskTransaction(sql=>sql.prepare("SELECT COUNT(*) n FROM bot_memory_jobs WHERE kind='response'").get())).toEqual({n:1});
});
it('interrupts and directly resumes the same reply twice without another user message or premature VCP completion', async () => {
  const f = await fixture(); let aborted = 0;
  f.brain.execute = async input => {
    if (f.brain.calls.length <= 2) {
      input.onEvent?.({ type: 'reasoning', sequence: f.brain.calls.length, receivedAt: new Date().toISOString(), text: '已保留的进展' });
      await new Promise<void>((_, reject) => input.signal!.addEventListener('abort', () => {
        expect(input.signal!.reason.code).toBe('BOT_SUSPEND'); aborted++; reject(input.signal!.reason);
      }, { once: true }));
    }
    return { text: '原任务完成' };
  };
  const sent = await f.send('开始可中断的任务'), messageId = sent.replyMessageIds![0]!;
  for (let attempt = 1; attempt <= 2; attempt++) {
    await until(() => f.brain.calls.length === attempt);
    await f.service.handle({ type: 'reply.cancel', messageId });
    await until(async () => (await f.service.handle({ type: 'state', conversationId: f.room.id })).snapshot!.messages.find(item => item.id === messageId)?.execution?.interruption?.state === 'ready');
    expect(f.service.store.getMessage(messageId)?.status).toBe('cancelled');
    expect(f.service.store.taskTransaction(sql => sql.prepare("SELECT COUNT(*) n FROM bot_memory_jobs WHERE kind='response'").get())).toEqual({ n: 0 });
    const request = { type: 'execution.continue' as const, messageId, requestId: 'resume-' + attempt };
    await f.service.handle(request); await f.service.handle(request);
  }
  await until(() => f.service.store.getMessage(messageId)?.status === 'sent');
  expect(aborted).toBe(2); expect(f.brain.calls).toHaveLength(3);
  expect(new Set(f.brain.calls.map(call => call.eventId)).size).toBe(1);
  expect(new Set(f.brain.calls.map(call => call.laneId)).size).toBe(1);
  expect(new Set(f.brain.calls.map(call => call.prompt)).size).toBe(1);
  expect(f.brain.calls.slice(1).every(call => call.resumeHost)).toBe(true);
  expect(f.brain.stops.every(stop => stop.suspend)).toBe(true);
  const snapshot = (await f.service.handle({ type: 'state', conversationId: f.room.id })).snapshot!;
  expect(snapshot.messages.filter(item => item.senderId === 'user')).toHaveLength(1);
  expect(snapshot.messages.find(item => item.id === messageId)).toMatchObject({ content: '原任务完成', execution: { status: 'succeeded' } });
  expect(snapshot.messages.find(item => item.id === messageId)?.execution?.interruption).toBeUndefined();
  expect(f.service.store.taskTransaction(sql => sql.prepare("SELECT COUNT(*) n FROM bot_memory_jobs WHERE kind='response'").get())).toEqual({ n: 1 });
});
it('does not offer continuation before the native stop is confirmed, or resume a withdrawn task', async () => {
  const f = await fixture(); let confirm!: () => void;
  f.brain.stop = () => new Promise<void>(resolve => { confirm = resolve; });
  f.brain.execute = input => {
    input.beforeSendTurn?.();
    return new Promise((_, reject) => input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true }));
  };
  const sent = await f.send('等待原生停止回执'), messageId = sent.replyMessageIds![0]!;
  await until(() => f.brain.calls.length === 1); await f.service.handle({ type: 'reply.cancel', messageId });
  await until(() => !!confirm);
  const snapshot = (await f.service.handle({ type: 'state', conversationId: f.room.id })).snapshot!;
  expect(snapshot.messages.find(item => item.id === messageId)?.execution?.interruption?.state).toBe('stopping');
  await expect(f.service.handle({ type: 'execution.continue', messageId, requestId: 'too-early' })).rejects.toThrow('没有可继续');
  expect(JSON.parse(f.service.store.getMetadata('native-stop:' + f.brain.calls[0]!.eventId)!)).toMatchObject({ suspend: true });
  confirm(); await until(() => !f.service.store.getMetadata('native-stop:' + f.brain.calls[0]!.eventId));
  const event = f.service.store.eventForReply(messageId)!;
  f.service.store.taskTransaction(sql => sql.prepare('UPDATE bot_lanes SET epoch=epoch+1 WHERE id=?').run(event.laneId));
  await expect(f.service.handle({ type: 'execution.continue', messageId, requestId: 'withdrawn' })).rejects.toThrow('资料或授权');
  expect(f.brain.calls).toHaveLength(1);
});
it('reuses historical effect receipts whose fingerprints included the old embedded native identity',async()=>{
  const f=await fixture();f.brain.execute=async input=>{
    const args={query:'GPT',nativeSessionId:'native-root',nativeCallId:'raw-call'},callId='legacy-call';
    const fingerprint=createHash('sha256').update(JSON.stringify(['companion_directory',args])).digest('hex');
    f.service.store.setMetadata(`effect:${input.eventId}:${callId}`,JSON.stringify({fingerprint,result:{historicalReceipt:true}}));
    expect(await callback(input,'companion_directory',args,callId)).toEqual({historicalReceipt:true});return {text:'done'};
  };
  const sent=await f.send('继续历史调用');await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='sent');
});
it('creates separate explicitly named project groups with the same companions, preserving independent memory audiences',async()=>{
  const f=await fixture();
  const create=(title:string)=>f.service.handle({type:'conversation.create',kind:'group',title,memberIds:['builtin-dafeiyu','claude']});
  const a=await create('项目甲'),b=await create('项目乙');expect(a.conversationId).not.toBe(b.conversationId);
  const first=f.service.store.getConversation(a.conversationId!)!,second=f.service.store.getConversation(b.conversationId!)!;
  expect(first.title).toBe('项目甲');expect(second.title).toBe('项目乙');expect(first.securityDomainId).not.toBe(second.securityDomainId);
});
it('lets a coordinator yield the group floor, then resumes it with the teammate’s actual result',async()=>{
  const f=await fixture();
  const created=await f.service.handle({type:'conversation.create',kind:'group',title:'协作',memberIds:['builtin-dafeiyu','claude','gpt']});
  const order:string[]=[];
  f.brain.execute=async input=>{
    const body=JSON.parse(input.prompt);
    if(body.delivery.kind==='peer-results'){
      order.push('return');
      expect(JSON.stringify(body.delivery.peerReturn)).toContain('实现完成');
      return {text:'协调完成'};
    }
    order.push(body.identity.id);
    if(body.identity.id==='claude') return {text:'实现完成'};
    await callback(input,'message_peer',{companionId:'claude',content:'完成独立实现后回复'},'assign');
    expect(await callback(input,'companion_wait',{timeout_ms:100},'wait')).toMatchObject({status:'deferred'});
    return {text:'已交给队友'};
  };
  await f.service.handle({type:'message.send',conversationId:created.conversationId!,content:'大肥鱼，请协调开发',requestId:'collaborate'});
  await until(()=>f.service.store.messagesPage(created.conversationId!).items.some(m=>m.status==='sent' && m.content==='协调完成'));
  expect(order).toEqual(['builtin-dafeiyu','claude','return']);
});
