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
async function fixture(options?: Pick<BotServiceOptions, 'prewarmMemory' | 'ensureCompanionBindings' | 'readLocalCallModel' | 'setLocalCallModel' |
  'confirmApps'|'confirmCompanionAccess'|'captureTools'|'browserTool'> & {onEvent?:BotServiceOptions['onEvent']}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-native-service-')), brain = new Brain();
  const media = new BotMediaService({ root: path.join(root, 'media'), builtinRoot: path.join(root, 'builtins') });
  const memory = new Memory(path.join(root, 'memory'));
  const service = new BotService({ root, brain, media, memory, ...options,
    model: () => ({ apiFormat: 'openai_chat', baseUrl: 'http://127.0.0.1:9', model: 'fixture', apiKey: 'test-only' }), onEvent: options?.onEvent ?? (() => undefined) });
  const snapshot = (await service.handle({ type: 'state' })).snapshot!, room = snapshot.conversations[0]!;
  cleanups.push(async () => { await service.shutdown(); await rm(root, { recursive: true, force: true }); });
  let sequence = 0;
  const send = (content: string) => service.handle({ type: 'message.send', conversationId: room.id, content, requestId: 'native-' + ++sequence });
  return { root, brain, service, room, send, memory, media };
}
it('enforces live Box grants before replay, batches apps once, and limits appearance and capture',async()=>{
  const approvals:string[]=[],captures:string[]=[],appearance:object[]=[];
  const f=await fixture({
    confirmApps:async(_actor,names)=>{approvals.push(names);return true;},
    browserTool:async()=>({value:'ok'}),
    captureTools:async(action,owner)=>{captures.push(action);return {owner};},
    onEvent:event=>{
      if(event.type==='box-appearance') {
        appearance.push(event.patch);
        void f.service.handle({type:'box.appearance.result',requestId:event.requestId,settings:event.patch});
      }
    }
  });
  const refreshes:string[][]=[];
  f.brain.revokeApplications=async(_id,_names,_system,tools)=>{refreshes.push(tools!.map(t=>t.name));};
  f.brain.execute=async input=>{
    const run=(name:string,args:object,id:string)=>callback(input,name,{...args,nativeSessionId:BotDshBrain.sessionId(input.laneId)},id);
    expect(input.workerTools?.map(t=>t.name)).not.toContain('box_capture');
    await expect(run('box_capture',{action:'screenshot'},'shot')).rejects.toThrow('已关闭');
    await expect(run('companion_guide',{topic:'network'},'guide')).rejects.toThrow('未开放');
    await expect(run('companion_apps',{action:'enable',apps:['browser','box','browser']},'on')).resolves.toMatchObject({changed:['browser','box']});
    await expect(run('box_appearance',{theme:'dark',model:'other'},'bad')).rejects.toThrow();
    await expect(run('box_appearance',{theme:'dark'},'theme')).resolves.toEqual({theme:'dark'});
    await expect(run('box_capture',{action:'screenshot'},'shot')).resolves.toEqual({owner:f.room.id});
    await run('companion_apps',{action:'disable',apps:['box','browser']},'off');
    await expect(run('box_capture',{action:'screenshot'},'shot')).rejects.toThrow('已关闭');
    await expect(run('companion_directory',{},'directory')).rejects.toThrow('已关闭');
    await expect(run('global_network',{type:'state'},'network')).rejects.toThrow('已关闭');
    return {text:'ok'};
  };
  const sent=await f.send('开启浏览器和盒子，切换深色并截图，然后关闭这两个应用');
  const reply=()=>f.service.store.getMessage(sent.replyMessageIds![0]!)!;
  await until(()=>['sent','failed'].includes(reply().status));
  expect(reply().status,reply().error).toBe('sent');
  expect(approvals).toEqual(['浏览器、盒子']);
  expect(appearance).toEqual([{theme:'dark'}]);
  expect(captures).toEqual(['screenshot','release']);
  expect(refreshes.some(names=>names.includes('box_capture'))).toBe(true);
  expect(refreshes.at(-1)).not.toContain('box_capture');
});

it('cancels a live Box operation on detach and rejects later calls from the same native task',async()=>{
  let inFlight=false,aborted=false;
  const f=await fixture({captureTools:async(action,_owner,signal)=>{
    if(action==='release')return;
    inFlight=true;
    return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>{
      aborted=true; reject(signal.reason);
    },{once:true}));
  }});
  f.brain.revokeApplications=async()=>{};
  await f.service.handle({type:'app.connect',appId:'box',conversationId:f.room.id});
  f.brain.execute=async input=>{
    const capture=(callId:string)=>callback(input,'box_capture',{action:'screenshot',nativeSessionId:BotDshBrain.sessionId(input.laneId)},callId);
    await expect(capture('active')).rejects.toThrow('已关闭');
    await expect(capture('after')).rejects.toThrow('已关闭');
    return {text:'closed'};
  };
  const sent=await f.send('请截图');
  await until(()=>inFlight);
  await f.service.handle({type:'app.detach',appId:'box',conversationId:f.room.id});
  const reply=()=>f.service.store.getMessage(sent.replyMessageIds![0]!)!;
  await until(()=>['sent','failed'].includes(reply().status));
  expect(reply().status,reply().error).toBe('sent');
  expect(aborted).toBe(true);
});

it.each(['ask','agent','full'] as const)('uses trusted %s approval mode and keeps a denial in force',async mode=>{
  let asks=0,reviews=0;
  const f=await fixture({confirmApps:async()=>{asks++;return false;}});
  const companionId=f.room.memberIds.find(id=>id!=='user')!;
  expect((await f.service.handle({type:'companion.approval',companionId})).approvalMode).toBe('ask');
  await f.service.handle({type:'companion.approval',companionId,mode});
  f.brain.execute=async input=>{
    if(input.laneId.startsWith('approval-review-')) {
      reviews++; expect(input.tools).toEqual([]);expect(input.prompt).toContain('盒子');
      return {text:'allow'};
    }
    const request=(callId:string)=>callback(input,'companion_apps',{action:'enable',apps:['box'],nativeSessionId:BotDshBrain.sessionId(input.laneId)},callId);
    if(mode==='ask'){
      await expect(request('try')).resolves.toMatchObject({status:'cancelled'});
      await expect(request('retry')).resolves.toMatchObject({status:'cancelled'});
    }else await expect(request('try')).resolves.toMatchObject({changed:['box']});
    return {text:'ok'};
  };
  const sent=await f.send('启用盒子');
  const reply=()=>f.service.store.getMessage(sent.replyMessageIds![0]!)!;
  await until(()=>['sent','failed'].includes(reply().status));
  expect(reply().status,reply().error).toBe('sent');
  expect(asks).toBe(mode==='ask'?1:0);
  expect(reviews).toBe(mode==='agent'?1:0);
  const message=(await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!.messages.find(m=>m.id===reply().id);
  expect(message?.turnEvents).toEqual(expect.arrayContaining([expect.objectContaining({kind:'decision',via:mode})]));
});

it('creates a companion in a project and permits approved cross-profile changes without self escalation',async()=>{
  const f=await fixture({confirmCompanionAccess:async()=>true});
  const actor=f.room.memberIds.find(id=>id!=='user')!;
  const project=path.join(f.root,'project');
  const response=await f.service.handle(botRequestSchema.parse({type:'companion.create',name:'研究员',persona:'研究',approvalMode:'agent',workspacePath:project}));
  const id=f.service.store.getConversation(response.conversationId!)!.memberIds.find(member=>member!=='user')!;
  expect(await f.service.handle({type:'companion.workspace',companionId:id})).toMatchObject({workspace:{path:project,exact:true}});
  expect(await f.service.handle({type:'companion.approval',companionId:id})).toMatchObject({approvalMode:'agent'});
  await writeFile(path.join(project,'keep'),'kept');
  await f.service.handle({type:'app.connect',appId:'box',conversationId:f.room.id});
  f.brain.execute=async input=>{
    const configure=(settings:object,key:string)=>callback(input,'companion_configure',{settings,nativeSessionId:BotDshBrain.sessionId(input.laneId)},key);
    await expect(configure({type:'companion.approval',companionId:actor,mode:'full'},'self')).rejects.toThrow('自身');
    await configure({type:'companion.approval',companionId:id,mode:'full'},'other');
    await configure({type:'companion.workspace',companionId:id,parent:f.root},'move');
    return {text:'ok'};
  };
  const sent=await f.send('更改研究员的工作区和审批');
  const reply=()=>f.service.store.getMessage(sent.replyMessageIds![0]!)!;
  await until(()=>['sent','failed'].includes(reply().status));
  expect(reply().status,reply().error).toBe('sent');
  expect(await f.service.handle({type:'companion.approval',companionId:id})).toMatchObject({approvalMode:'full'});
  expect((await f.service.handle({type:'companion.workspace',companionId:id})).workspace?.parent).toBe(f.root);
  expect(await readFile(path.join(project,'keep'),'utf8')).toBe('kept');
});

async function until(check: () => boolean | Promise<boolean>, timeout=5000) {
  const end = Date.now() + timeout;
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
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  let specialistId='';
  f.brain.execute=async input=>{
    const invoke=(name:string,args:object,key:string)=>callback(input,name,{...args,nativeSessionId:BotDshBrain.sessionId(input.laneId)},key);
    const chapter=await invoke('companion_guide',{topic:'create'},'guide-create');
    expect(chapter).toMatchObject({tools:expect.arrayContaining(['companion_manage']), scope:{kind:'direct', role:'companion',userParticipates:true}});
    await expect(invoke('companion_guide',{topic:'browser'},'no-browser')).rejects.toThrow('当前话题未开放');
    await expect(callback(input,'companion_guide',{topic:'create',nativeSessionId:'other-worker'},'no-management')).rejects.toThrow('伙伴本人');
    const child = await callback(input,'companion_guide',{topic:'social',nativeSessionId:'other-worker'},'limited-social') as {tools:string[]};
    expect(child.tools).not.toContain('chat_retract_message');
    expect(child.tools).not.toContain('companion_group');
    const args={operation:'create',name:'校对伙伴',prompt:'核对术语，保留原意。'};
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
it('creates a specialist with a workspace, Live2D and validated performance preferences in one callback',async()=>{
  const model={model:'test.model3.json',assets:{credits:'',license:'',expressions:[{name:'笑',file:'smile.exp3.json',params:[]}],
    motions:[{name:'招手',group:'Hello',index:0,duration:1,file:'hello.motion3.json',params:[]}]}};
  const applied=new Map<string,typeof model>();
  const f=await fixture({readLocalCallModel:async id=>applied.get(id),setLocalCallModel:async(id,dir,validate)=>{
    expect(path.basename(dir!)).toBe('model'); validate?.(model);applied.set(id,model);
  }});
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  f.brain.execute=async input=>{
    await mkdir(path.join(input.cwd,'model'),{recursive:true});
    const parent=path.join(f.root,'other-drive');
    const create={operation:'create',name:'小雨',profile:{kind:'original',summary:'向导'},prompt:'陪伴出行',workspaceParent:parent,
      live2dFolder:'model',appearance:{expression:'笑',motion:'Hello:0'},nativeSessionId:BotDshBrain.sessionId(input.laneId)};
    await expect(callback(input,'companion_manage',{...create,appearance:{motion:'missing'}},'invalid-motion')).rejects.toThrow('当前 Live2D');
    expect(applied.size).toBe(0);
    const {id}=await callback(input,'companion_manage',create,'valid-model') as {id:string};
    expect((await f.service.handle({type:'companion.workspace',companionId:id})).workspace?.parent).toBe(parent);
    expect((await f.service.handle({type:'companion.appearance',companionId:id})).appearance).toEqual(create.appearance);
    expect((await f.service.handle({type:'companion.call-performance',companionId:id})).callStage?.motions[0]?.id).toBe('Hello:0');
    await callback(input,'companion_manage',{operation:'update',companionId:id,workspaceParent:null,appearance:{gazeEnabled:true},nativeSessionId:create.nativeSessionId},'edit-settings');
    expect((await f.service.handle({type:'companion.workspace',companionId:id})).workspace?.parent).toBeUndefined();
    expect((await f.service.handle({type:'companion.appearance',companionId:id})).appearance).toEqual({...create.appearance,gazeEnabled:true});
    return {text:'已配置'};
  };
  const sent=await f.send('创建向导'); const id=sent.replyMessageIds![0]!;
  await until(()=>['sent','failed'].includes(f.service.store.getMessage(id)!.status));
  expect(f.service.store.getMessage(id)).toMatchObject({status:'sent',content:'已配置'});
});
it('manages personal stickers in direct chat and sends the original from a group while retaining published history',async()=>{
  const f=await fixture(), actor=f.room.memberIds.find(id=>id!=='user')!;
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  await mkdir(path.join(f.root,'builtins'));await writeFile(path.join(f.root,'builtins','manifest.json'),JSON.stringify({schema:1,media:[],packs:[{id:'builtin',name:'通用',builtin:true,ids:[]}]}));
  const group=f.service.store.createGroup({title:'表情群',memberIds:[actor],participationMode:'all'});
  let packId='',stickerId='',published='';
  f.brain.execute=async input=>{
    const manage=(fields:object,key:string)=>callback(input,'chat_manage_stickers',fields,key) as Promise<{packId:string;stickerId:string}>;
    if(!stickerId) {
      expect(await manage({operation:'rules'},'rules')).toMatchObject({maxPerPack:2000});
      await expect(manage({operation:'delete_pack',packId:'builtin'},'immutable')).rejects.toThrow('个性');
      ({packId}=await manage({operation:'create_pack',name:'问候'},'create-pack'));
      await manage({operation:'rename_pack',packId,name:'日常'},'rename-pack');
      await copyFile(path.resolve('public/companion-bot/builtins/huan-black/portrait.png'),path.join(input.cwd,'face.png'));
      const preview=await callback(input,'chat_manage_stickers',{operation:'inspect',image:{workspacePath:'face.png'}},'preview') as {previewPath:string};
      expect((await readFile(preview.previewPath)).subarray(1,4).toString()).toBe('PNG');
      ({stickerId}=await manage({operation:'add',packId,name:'早安',description:'清晨打招呼',tags:['问候'],image:{workspacePath:'face.png'}},'add'));
    } else {
      const list=await callback(input,'chat_list_stickers',{packId,query:'打招呼'},'list');
      expect(list).toMatchObject({stickers:[{id:stickerId,name:'早安'}]});
      const sent=await callback(input,'chat_send_sticker',{stickerId},'send') as {messageId:string};
      published=sent.messageId;
      const update={operation:'update',packId,stickerId,name:'晚安',tags:['休息']};
      const renamed=await manage(update,'rename');
      expect(await manage(update,'rename')).toEqual(renamed);
      await expect(callback(input,'chat_send_sticker',{stickerId},'old')).rejects.toThrow('已移出');
      await manage({operation:'delete',packId,stickerId:renamed.stickerId},'remove');
      await manage({operation:'delete_pack',packId},'remove-pack');
    }
    return {text:'表情处理完毕'};
  };
  const first=await f.send('保存个性表情');
  const settled=async(id:string)=>{await until(()=>['sent','failed'].includes(f.service.store.getMessage(id)!.status));expect(f.service.store.getMessage(id)).toMatchObject({status:'sent',content:'表情处理完毕'});};
  await settled(first.replyMessageIds![0]!);
  const other=f.service.store.openDirect('gpt');
  await expect(f.media.editStickerLibrary(other.id,{operation:'rename_pack',packId,name:'越界'},'another-actor')).rejects.toThrow('本伙伴');
  await f.service.handle({type:'app.connect',conversationId:group.id,appId:'box'});
  const next=await f.service.handle({type:'message.send',conversationId:group.id,content:'发个早安',requestId:'group-sticker'});
  await settled(next.replyMessageIds![0]!);
  const original=f.service.store.getMessage(published)!.attachments![0]!;
  expect(original).toMatchObject({name:'早安',kind:'sticker',id:expect.stringMatching(/^t_/)});
  expect((await f.media.getForAgent(group.id,original.id)).ref.sha256).toBe(original.sha256);
  expect(await f.media.librarySticker(f.room.id,stickerId)).toBe(false);
});
it('lets a custom actor edit its own card through the same settings used by the desktop', async () => {
  const f = await fixture();
  const room = await f.service.handle({ type:'companion.create', name:'剪辑师', persona:'复核镜头。' });
  const id = f.service.store.getConversation(room.conversationId!)!.memberIds.find(member => member !== 'user')!;
  await f.service.handle({type:'app.connect',conversationId:room.conversationId!,appId:'box'});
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
    const newActor = await invoke('companion_manage', {operation:'create', name:'小墨', prompt:'独立判断的私人起点',
      profile:{kind:'original',summary:'给植物画速写。'}, visual:'墨色长发，浅色外套。',
      figures:[{label:'全身立绘',image:{workspacePath:'face.png'}}]}, 'figures') as {id:string};
    const sheet = (await f.service.handle({type:'companion.figures.get',companionId:newActor.id})).figures!;
    expect(sheet).toMatchObject({summary:'给植物画速写。',visual:'墨色长发，浅色外套。',figures:[{label:'全身立绘'}]});
    const exported = await view(newActor.id);
    expect(exported).toMatchObject({avatarKind:'custom',visual:sheet.visual,references:[{label:'全身立绘'}]});
    expect(JSON.stringify(exported)).not.toContain('私人起点');
    expect(await readFile(exported.references[0]!.path)).toEqual(Buffer.from(sheet.figures[0]!.image.split(',')[1]!, 'base64'));
    const edit = { type:'companion.figures.save' as const, companionId:newActor.id, ...sheet, summary:'习惯在山里写生。' };
    expect((await f.service.handle(edit)).figures?.summary).toBe(edit.summary);
    await expect(f.service.handle(edit)).rejects.toThrow('档案已更新');
    expect(f.service.store.getCompanion(newActor.id)?.persona).toBe('独立判断的私人起点');
    await f.service.handle({type:'user.identity', name:'小树', bio:'喜欢露营', avatar:sheet.figures[0]!.image});
    const user = await view('user');
    expect(user).toMatchObject({name:'小树',summary:'喜欢露营',avatarKind:'custom'});
    expect((await readFile(user.avatarPath)).length).toBeGreaterThan(0);
    await f.service.handle({type:'user.identity', avatar:null});
    expect(await invoke('companion_view',{companionId:'user'},'user-cleared')).toMatchObject({avatarKind:'none'});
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
    expect(seen.references).toEqual([]);
    expect(saved).toMatchObject({missing:['visual','figures']});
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
  const reply = () => f.service.store.getMessage(sent.replyMessageIds![0]!)!;
  await until(() => ['sent','failed','cancelled'].includes(reply().status), 20000);
  expect(reply().status, reply().error).toBe('sent');
});
it('routes card-only requests to the actor and refreshes the group without waiting for a new topic',async()=>{
  const f=await fixture(), companionId='builtin-dafeiyu';
  const groups=(await f.service.handle({type:'state'})).snapshot!.contactGroups!;
  const group=groups.find(g=>g.name==='特别关心')!;
  expect((await f.service.handle({type:'contacts.move',companionId,groupId:group.id})).ok).toBe(true);
  const quote='把我当成家人';
  f.brain.execute=async input=>{
    const nativeSessionId=BotDshBrain.sessionId(input.laneId);
    expect(input.system).toContain('特别关心');
    expect(input.system).toContain('persona_relationships');
    const guide=await callback(input,'companion_guide',{topic:'relationships',nativeSessionId},'directory-guide');
    expect(guide).toMatchObject({tools:expect.arrayContaining(['persona_relationships','persona_inspect'])});
    await expect(callback(input,'persona_relationships',{operation:'list',nativeSessionId:'subtask'},'child')).rejects.toThrow();
    const read=()=>callback(input,'persona_relationships',{operation:'list',targetId:'user',nativeSessionId},'list-user');
    expect(await read()).toMatchObject({version:0,userGroup:'特别关心',items:[]});
    expect(await callback(input,'memory_write',{content:quote,tags:['关系']},'misdirected')).toMatchObject({
      written:false,guidance:expect.stringContaining('persona_relationships'),
    });
    await expect(callback(input,'persona_grow',{nativeSessionId},'misdirected-trait')).rejects.toThrow('persona_relationships');
    const args={operation:'set',expected:0,targetId:'user',kind:'family',stance:'support',quote,nativeSessionId};
    const saved=await callback(input,'persona_relationships',args,'family');
    expect(await callback(input,'persona_relationships',args,'family')).toEqual(saved);
    expect(await read()).toMatchObject({items:[{kind:'family'}]});
    await f.service.handle({type:'contacts.rename',id:group.id,name:'亲友'});
    expect(await read()).toMatchObject({userGroup:'亲友'});
    expect(await callback(input,'persona_inspect',{nativeSessionId},'identity')).toMatchObject({persona:expect.stringContaining('亲友')});
    return {text:'我愿意。'};
  };
  const sent=await f.send('以后'+quote+'。');
  await until(()=>f.service.store.getMessage(sent.replyMessageIds![0]!)?.status==='sent');
  const card=(await f.service.handle({type:'companion.relationships.list',companionId})).relationships!;
  expect(card.history).toHaveLength(1);
  expect(card.current.find(row=>row.targetId==='user')?.stance).toBe('support');
  expect(f.service.store.growth.page(companionId).directions).toHaveLength(0);
  f.brain.execute=async input=>{
    expect(input.system).toContain('家人 · 主动关心');
    expect(input.system).toContain('亲友');
    expect(input.system).not.toContain('特别关心');
    return {text:'你还是用原来的称呼就好。'};
  };
  const next=await f.send('你怎么理解我们的关系？');
  await until(()=>f.service.store.getMessage(next.replyMessageIds![0]!)?.status==='sent');
  expect((await f.service.handle({type:'companion.relationships.undo',companionId,path:card.path,record:card.history[0]!.id}))
    .relationships?.current.some(row=>row.targetId==='user')).toBe(false);
});

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('loads relationship tools progressively on a real DSH host and updates the same session',async()=>{
  const f=await fixture();
  const {createBotNativeHost}=await import('../fixtures/bot-native-host');
  const {createServer}=await import('node:http');
  const host=await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  const brain=new BotDshBrain({getHost:async()=>({client:await host.instances.ensureHost(host.instance.id)})});
  const steps:[string,object][]=[
    ['companion_guide',{topic:'relationships'}],
    ['persona_relationships',{operation:'list',targetId:'user'}],
    ['persona_relationships',{operation:'set',targetId:'user',kind:'friend',stance:'candid',quote:'把我当成朋友',expected:0}],
  ];
  const requests:{tools:string[];system:string}[]=[];
  const server=createServer(async (req,res)=>{
    const chunks:Buffer[]=[];for await(const chunk of req)chunks.push(chunk);
    const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push({tools:input.tools.map((tool:{function:{name:string}})=>tool.function.name),
      system:JSON.stringify(input.messages.filter((m:{role:string})=>m.role==='system'))});
    const step=steps.shift();
    const delta=step?{tool_calls:[{index:0,id:'rel-'+requests.length,type:'function',function:{
      name:step[0],arguments:JSON.stringify(step[1])}}]}:{content:'好。'};
    res.writeHead(200,{'content-type':'text/event-stream'});
    const frame=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({id:'test-'+requests.length,
      choices:[{index:0,delta,finish_reason}]})+'\n\n';
    res.end(frame(delta,null)+frame({},step?'tool_calls':'stop')+'data: [DONE]\n\n');
  });
  try{
    await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
    const address=server.address();
    if(!address||typeof address==='string')throw Error('No test provider');
    const companionId='builtin-dafeiyu';
    await f.service.handle({type:'contacts.create',name:'夜读小组',companionId});
    await host.instances.installDependencies(host.instance.id);
    await host.instances.ensureHost(host.instance.id);
    let failure:unknown;
    f.brain.execute=async input=>{
      try{return await brain.run({...input,model:{...input.model,baseUrl:'http://127.0.0.1:'+address.port}});}
      catch(error){ failure=error; throw error; }
    };
    for(const text of ['请把我当成朋友','你好']) {
      const result=await f.send(text);
      const get=()=>f.service.store.getMessage(result.replyMessageIds![0]!)!;
      await until(()=>!!failure||['sent','failed','cancelled'].includes(get().status),75000);
      if(failure)throw failure;
      expect(get().status,get().error).toBe('sent');
      if(text==='请把我当成朋友') {
        expect(f.service.store.relationships.page(companionId).history).toMatchObject([{targetId:'user',kind:'friend'}]);
        await f.service.handle({type:'contacts.move',companionId,groupId:null});
      }
    }
    expect(requests[0]!.tools).not.toContain('persona_relationships');
    expect(requests[1]!.tools).toContain('persona_relationships');
    expect(requests[0]!.system).toContain('夜读小组');
    expect(requests.at(-1)!.system).toContain('朋友 · 坦诚相待');
    expect(requests.at(-1)!.system).not.toContain('夜读小组');
  }finally{
    await brain.close();
    try{await host.close();}finally{server.closeAllConnections();server.close();}
  }
},180000);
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
  for (const sessionId of ['new-pet', 'resumed-pet']) {
    const pet = await f.service.handle({type:'desktop.open', conversationId:f.room.id, sessionId, mode:'compact'});
    expect(pet.callModel).toBeUndefined();
    expect(pet.snapshot?.chatRuntime?.topic?.id).toBe(prior.id);
  }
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
it('shows only live structured DSH approvals in desktop chat and retires them by native session or cancellation', async () => {
  const f = await fixture();
  let publish!: (session:string, type:string, toolName?:string, text?:string) => void;
  f.brain.execute = async input => {
    let sequence = 0;
    publish = (nativeSessionId,type,toolName,text) => input.onEvent?.({type, nativeSessionId, toolName,
      sequence:++sequence, receivedAt:new Date().toISOString(), text:text ?? JSON.stringify({requestId:'shared',reason:'private details'})});
    publish('root','text_stream',undefined,'要授权这个操作吗？');
    publish('root','approval_required','bad-json','not a JSON request');
    publish('root','approval_required','missing-key','{}');
    return new Promise((_,reject) => input.signal!.addEventListener('abort', () => reject(input.signal!.reason), {once:true}));
  };
  const sent = await f.send('处理权限请求'), messageId = sent.replyMessageIds![0]!;
  await until(() => !!publish);
  const state = async (surface:'chat'|'call'='chat') => (await f.service.handle({type:'state',conversationId:f.room.id,surface})).snapshot!;
  expect((await state()).pendingActions).toEqual([]);
  publish('root','approval_required','open');
  publish('child','approval_required','write');
  publish('child','approval_required','write');
  const active = await state();
  expect(active.pendingActions).toMatchObject([
    {kind:'approval',conversationId:f.room.id,messageId,text:'open',sequence:f.service.store.getMessage(messageId)!.sequence},
    {kind:'approval',conversationId:f.room.id,messageId,text:'write'},
  ]);
  expect(JSON.stringify(active.pendingActions)).not.toContain('private details');
  const events = active.messages.find(row => row.id === messageId)?.turnEvents;
  expect(events).toMatchObject([{ kind: 'approval', tool: 'open' }, { kind: 'approval', tool: 'write' }]);
  expect(JSON.stringify(events)).not.toContain('private details');
  expect(JSON.stringify(active.messages.find(row => row.id === messageId)?.execution)).not.toContain('private details');
  expect((await state('call')).messages.find(row => row.id === messageId)?.turnEvents).toBeUndefined();
  expect((await state('call')).pendingActions).toBeUndefined();
  publish('child','approval_decided');
  publish('child','approval_required','write');
  expect((await state()).pendingActions).toEqual([active.pendingActions![0]]);
  expect(f.service.store.turnEvents(messageId).slice(2)).toMatchObject([
    { kind: 'decision', outcome: 'resolved', id: active.pendingActions![1]!.id },
  ]);
  await f.service.handle({type:'reply.cancel', messageId});
  await until(async () => (await state()).pendingActions?.length === 0);
  publish('root','approval_required','stale');
  expect((await state()).pendingActions).toEqual([]);
});
it('keeps a native question pending and resumes that exact session after the user answers', async () => {
  const f = await fixture();
  f.brain.execute = async input => ({ text: '用户选择：' + (await callback(input, 'chat_ask_user', { question: '选择红色还是蓝色？' }) as { text: string }).text });
  const sent = await f.send('需要一个选择');
  let questionId = '';
  await until(async () => { const reply = (await f.service.handle({ type: 'state', conversationId: f.room.id })).snapshot!.messages.find(message => message.id === sent.replyMessageIds![0]); questionId = reply?.execution?.question?.id ?? ''; return !!questionId; });
  const historical = (await f.service.handle({type:'state', conversationId:f.room.id, before:1})).snapshot!;
  expect(historical.messages).toHaveLength(0);
  const chat = async () => (await f.service.handle({type:'state', surface:'chat', conversationId:f.room.id})).snapshot!;
  expect((await chat()).pendingActions).toMatchObject([{kind:'question',id:questionId,messageId:sent.replyMessageIds![0],text:'选择红色还是蓝色？'}]);
  expect(historical.pendingQuestions).toEqual([expect.objectContaining({id:questionId, messageId:sent.replyMessageIds![0], text:'选择红色还是蓝色？'})]);
  await f.service.handle({ type: 'execution.answer', messageId: sent.replyMessageIds![0]!, questionId, text: '蓝色' });
  await until(() => f.service.store.getMessage(sent.replyMessageIds![0]!)?.status === 'sent');
  expect((await f.service.handle({type:'state', conversationId:f.room.id})).snapshot!.pendingQuestions).toEqual([]);
  expect((await chat()).pendingActions).toEqual([]);
  expect(f.brain.calls).toHaveLength(1); expect(f.service.store.getMessage(sent.replyMessageIds![0]!)!.content).toBe('用户选择：蓝色');
  expect((await chat()).messages.find(row => row.id === sent.replyMessageIds![0])?.turnEvents).toMatchObject([
    { kind: 'question', id: questionId, text: '选择红色还是蓝色？' },
    { kind: 'answer', id: questionId, text: '蓝色' },
    { kind: 'part', id: 'legacy-final-text' },
  ]);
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
it('interrupts and directly resumes the same reply twice with each user addition recorded once and no premature VCP completion', async () => {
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
    const request = { type: 'execution.continue' as const, messageId, requestId: 'resume-' + attempt, text: attempt === 2 ? '按新要求核对' : '' };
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
  expect(snapshot.messages.filter(item => item.senderId === 'user').map(item => item.content)).toEqual(['开始可中断的任务','继续','按新要求核对']);
  expect(f.brain.calls.slice(1).map(call => call.userContinuation)).toEqual(['继续','按新要求核对']);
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
  f.brain.execute = async () => ({text:'在新话题完成'});
  await f.service.handle({ type: 'execution.continue', messageId, requestId: 'changed-context' });
  await until(() => f.brain.calls.length === 2);
  expect(f.brain.calls[1]!.laneId).not.toBe(f.brain.calls[0]!.laneId);
  expect(f.service.store.getEvent(event.id)?.status).toBe('cancelled');
});
it('offers a follow-up for a completed native request with no delivery and sends the default text into its topic once', async () => {
  const f = await fixture();
  f.brain.execute = async () => ({text:''});
  const sent = await f.send('给出最终答复'), id = sent.replyMessageIds![0]!;
  await until(() => f.service.store.getMessage(id)?.status === 'sent');
  const snapshot = (await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!;
  expect(snapshot.messages.find(item=>item.id===id)?.execution?.followup).toBe('available');
  f.brain.execute = async () => ({text:'最终答复'});
  await f.service.handle({type:'execution.continue',messageId:id,requestId:'empty-default',text:'  '});
  await until(() => f.brain.calls.length === 2);
  expect(f.brain.calls[1]!.laneId).toBe(f.brain.calls[0]!.laneId);
  expect(JSON.parse(f.brain.calls[1]!.prompt)).toMatchObject({message:{content:'继续'},unfinishedTask:{originalRequest:'给出最终答复'}});
});
it('continues an empty terminal reply with completed receipts and keeps its uncommitted dissolution separate', async () => {
  const f = await fixture(), store = f.service.store;
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  f.memory.withdrawSources = async (_scope, input) => ({ withdrawn: true, revision:'1', ...input });
  const actor = f.room.memberIds.find(id => id !== 'user')!;
  store.createCompanion({id:'second-actor', name:'第二位', persona:'伙伴'});
  const peer = store.openPeer(actor, 'second-actor');
  const group = store.createGroup({title:'测试群', memberIds:[actor, 'second-actor']});
  const previous = await f.send('上一个话题');
  await until(() => store.getMessage(previous.replyMessageIds![0]!)?.status === 'sent');
  store.taskTransaction(sql => sql.prepare('INSERT INTO bot_peer_bridges VALUES(?,?,?,?,?)')
    .run(actor, group.securityDomainId, 'past-source', f.room.id, previous.replyMessageIds![0]));
  f.brain.execute = async input => {
    input.beforeSendTurn?.();
    const invoke = (operation: string, conversationId: string) => callback(input, 'companion_group',
      { operation, conversationId, nativeSessionId: BotDshBrain.sessionId(input.laneId) }, operation);
    await invoke('archive', peer.id);
    await invoke('dissolve', group.id);
    return {text:''};
  };
  const sent = await f.service.handle({type:'message.send', conversationId:f.room.id, newTopic:true, requestId:'cleanup', content:'整理这些会话'});
  const messageId = sent.replyMessageIds![0]!;
  const reply = async () => (await f.service.handle({ type:'state', conversationId:f.room.id })).snapshot!.messages.find(item=>item.id===messageId)!;
  await until(async () => (await reply()).execution?.followup === 'available');
  expect(store.getConversation(peer.id)?.archived).toBe(true);
  expect(store.getConversation(group.id)?.dissolvedAt).toBeUndefined();
  const old = f.brain.calls.at(-1)!;
  await until(() => !store.getMetadata('native-stop:' + old.eventId));
  f.brain.execute = async () => ({ text:'已核对剩余会话' });
  const request = {type:'execution.continue' as const, messageId, requestId:'follow-up', text:'请只核对剩余会话'};
  await Promise.all([f.service.handle(request), f.service.handle(request)]);
  await until(() => {
    const id = store.getMetadata('reply-followup:' + old.eventId), next = id && store.getEvent(id);
    if (next && ['failed','cancelled'].includes(next.status)) throw Error(next.error ?? next.status);
    return f.brain.calls.length === 3;
  });
  const next = f.brain.calls.at(-1)!;
  expect(next.laneId).toBe(old.laneId);
  expect(JSON.parse(next.prompt)).toMatchObject({message:{content:request.text}, unfinishedTask:{
    originalRequest:'整理这些会话', conversationChanges:[{operation:'archive', conversationId:peer.id}],
    uncommittedGroupChanges:[{operation:'dissolve', conversationId:group.id}]}});
  expect(store.getConversation(group.id)?.dissolvedAt).toBeUndefined();
  expect((await reply()).execution?.followup).toBe('continued');
  expect(store.messagesPage(f.room.id).items.filter(item=>item.content===request.text)).toHaveLength(1);
});
it('delivers the final reply and finishes later tools after reading and dissolving the same group', async () => {
  const f = await fixture(), store = f.service.store;
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  f.memory.withdrawSources = async (_scope, input) => ({ withdrawn: true, revision:'1', ...input });
  const actor = f.room.memberIds.find(id => id !== 'user')!;
  store.createCompanion({id:'teammate', name:'伙伴', persona:'伙伴'});
  const group = store.createGroup({title:'群聊', memberIds:[actor,'teammate']});
  const peer = store.openPeer(actor,'teammate');
  store.enqueue({conversationId:group.id,senderId:'user',recipientIds:[],content:'群资料'});
  f.brain.execute = async input => {
    input.beforeSendTurn?.();
    expect(await callback(input,'agent_conversations',{operation:'read',conversationId:group.id})).toMatchObject({messages:[{content:'群资料'}]});
    const args = {operation:'dissolve',conversationId:group.id,nativeSessionId:BotDshBrain.sessionId(input.laneId)};
    const staged = await callback(input,'companion_group',args,'dissolve');
    expect(staged).toMatchObject({status:'scheduled'});
    expect(await callback(input,'companion_group',args,'dissolve')).toEqual(staged);
    expect(store.getConversation(group.id)?.dissolvedAt).toBeUndefined();
    await callback(input,'companion_group',{...args,operation:'archive',conversationId:peer.id},'archive');
    input.signal!.throwIfAborted();
    return {text:'私聊已归档，群聊将在本轮结束时解散。'};
  };
  const sent = await f.send('处理群聊和私聊'), id = sent.replyMessageIds![0]!;
  await until(() => store.getMessage(id)?.status === 'sent');
  expect(store.getMessage(id)?.content).toContain('私聊已归档');
  expect(store.getConversation(peer.id)?.archived).toBe(true);
  expect(store.getConversation(group.id)?.dissolvedAt).toBeTruthy();
  expect(f.brain.stops).toHaveLength(0);
  const event = store.eventForReply(id)!;
  expect(store.withdrawnIn(actor,event.securityDomainId,[id]).has(id)).toBe(true);
  expect(JSON.parse(store.getMetadata('effect:' + event.id + ':dissolve')!).result).toEqual({conversationId:group.id,operation:'dissolve'});
});
it('leaves a staged dissolution unapplied on tool failure and retries it only in the authorized follow-up', async () => {
  const f = await fixture(), store = f.service.store, actor = f.room.memberIds.find(id => id !== 'user')!;
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  f.memory.withdrawSources = async (_scope, input) => ({ withdrawn: true, revision:'1', ...input });
  const group = store.createGroup({title:'临时群',memberIds:[actor]});
  store.enqueue({conversationId:group.id,senderId:'user',recipientIds:[],content:'状态'});
  f.brain.execute = async input => {
    input.beforeSendTurn?.();
    await callback(input,'agent_conversations',{operation:'read',conversationId:group.id});
    const staged = await callback(input,'companion_group',{operation:'dissolve',conversationId:group.id,nativeSessionId:BotDshBrain.sessionId(input.laneId)},'dissolve');
    expect(staged).toMatchObject({status:'scheduled'});
    if (f.brain.calls.length === 1) return {status:'failed',error:'下一步工具连接中断',text:''};
    return {text:'已核对，可按要求结束群聊。'};
  };
  const id = (await f.send('处理临时群')).replyMessageIds![0]!;
  await until(() => store.getMessage(id)?.status === 'failed');
  expect(store.getConversation(group.id)?.dissolvedAt).toBeUndefined();
  const snapshot = (await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!;
  expect(snapshot.messages.find(item => item.id === id)).toMatchObject({error:'下一步工具连接中断',execution:{followup:'available'}});
  await f.service.handle({type:'execution.continue',messageId:id,requestId:'retry'});
  await until(() => !!store.getConversation(group.id)?.dissolvedAt);
  expect(JSON.parse(f.brain.calls[1]!.prompt).unfinishedTask).toMatchObject({conversationChanges:[],
    uncommittedGroupChanges:[{operation:'dissolve',conversationId:group.id}]});
});
it('recovers an older interrupted Continue whose group read and default user message were withdrawn', async () => {
  const f = await fixture(), store = f.service.store;
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  f.memory.withdrawSources = async (_scope, input) => ({ withdrawn: true, revision:'1', ...input });
  const actor = f.room.memberIds.find(id => id !== 'user')!;
  const group = store.createGroup({title:'旧群',memberIds:[actor]});
  store.enqueue({conversationId:group.id,senderId:'user',recipientIds:[],content:'WITHDRAWN_GROUP_TEXT'});
  f.brain.execute = async () => ({text:''});
  const first = (await f.send('核对会话并汇总')).replyMessageIds![0]!;
  await until(() => store.getMessage(first)?.status === 'sent');
  f.brain.execute = async input => {
    input.beforeSendTurn?.();
    await callback(input,'agent_conversations',{operation:'read',conversationId:group.id});
    // Recreate the historical immediate dissolution and its authoritative receipt.
    const args = {operation:'dissolve',conversationId:group.id};
    const fingerprint = createHash('sha256').update(JSON.stringify(['companion_group',args])).digest('hex');
    store.setMetadata('effect:' + input.eventId + ':dissolve', JSON.stringify({fingerprint,result:args}));
    await f.service.handle({type:'conversation.dissolve',conversationId:group.id});
    input.signal!.throwIfAborted();
    throw Error('expected withdrawal');
  };
  await f.service.handle({type:'execution.continue',messageId:first,requestId:'old-continue'});
  await until(() => f.brain.calls.length === 2 && store.getEvent(f.brain.calls[1]!.eventId)?.status === 'cancelled');
  const old = store.getEvent(f.brain.calls[1]!.eventId)!;
  expect(store.withdrawnIn(actor,old.securityDomainId,[old.sourceMessageRecordId]).size).toBe(1);
  await until(() => !store.getMetadata('native-stop:' + old.id));
  const state = (await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!;
  expect(state.messages.find(item => item.id === old.replyMessageId)?.execution?.followup).toBe('context-changed');
  f.brain.execute = async () => ({text:'剩余会话已核对'});
  await f.service.handle({type:'execution.continue',messageId:old.replyMessageId,requestId:'recover-again'});
  await until(() => f.brain.calls.length === 3);
  const fresh = f.brain.calls[2]!;
  expect(fresh.laneId).not.toBe(f.brain.calls[1]!.laneId);
  expect(fresh.prompt).not.toContain('WITHDRAWN_GROUP_TEXT');
  expect(JSON.parse(fresh.prompt)).toMatchObject({message:{content:'继续'},unfinishedTask:{originalRequest:'核对会话并汇总',
    conversationChanges:[{operation:'dissolve',conversationId:group.id}]}});
  expect(store.eventSourceIds(fresh.eventId)).not.toContain(old.sourceMessageRecordId);
});
it('keeps the unfinished state across missing execution metadata and starts clean if the original instruction was withdrawn', async () => {
  const f = await fixture(), store = f.service.store;
  f.brain.execute = async () => { throw Error('执行工具时连接中断'); };
  const id = (await f.send('WITHDRAWN_USER_INSTRUCTION')).replyMessageIds![0]!;
  await until(() => store.getMessage(id)?.status === 'failed');
  const old = store.eventForReply(id)!;
  store.setMetadata('execution:' + id, '');
  const read = async () => (await f.service.handle({type:'state',conversationId:f.room.id})).snapshot!.messages.find(item => item.id === id)!;
  expect(await read()).toMatchObject({error:'执行工具时连接中断',execution:{followup:'available'}});
  store.withdrawSources(old.companionId,old.securityDomainId,[old.sourceMessageRecordId]);
  expect((await read()).execution?.followup).toBe('new-instruction');
  await expect(f.service.handle({type:'execution.continue',messageId:id,requestId:'empty'})).rejects.toThrow('请输入');
  f.brain.execute = async () => ({text:'本次要求已完成'});
  await f.service.handle({type:'execution.continue',messageId:id,requestId:'new-request',text:'只查看当前会话的状态'});
  await until(() => f.brain.calls.length === 2);
  const fresh = f.brain.calls[1]!;
  expect(fresh.prompt).not.toContain('WITHDRAWN_USER_INSTRUCTION');
  expect(fresh.prompt).not.toContain('unfinishedTask');
  expect(fresh.laneId).not.toBe(f.brain.calls[0]!.laneId);
});
it('reuses historical effect receipts whose fingerprints included the old embedded native identity',async()=>{
  const f=await fixture();
  await f.service.handle({type:'app.connect',conversationId:f.room.id,appId:'box'});
  f.brain.execute=async input=>{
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
  await f.service.handle({type:'app.connect',conversationId:created.conversationId!,appId:'box'});
  await f.service.handle({type:'message.send',conversationId:created.conversationId!,content:'大肥鱼，请协调开发',requestId:'collaborate'});
  await until(()=>f.service.store.messagesPage(created.conversationId!).items.some(m=>m.status==='sent' && m.content==='协调完成'));
  expect(order).toEqual(['builtin-dafeiyu','claude','return']);
});
