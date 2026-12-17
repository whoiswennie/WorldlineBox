import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createBotNativeHost } from '../fixtures/bot-native-host';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService, type BotMemoryPrepared } from '../../src/main/companion-bot/memory-service';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { BotService } from '../../src/main/companion-bot/service';
import { listenGateway } from '../../src/main/companion-gateway/server';
import { DshApprovalQueue } from '../../src/main/dsh/approval';

class Memory extends BotMemoryService {
  constructor(root: string) { super({root, runtime:async()=>{throw Error('No external memory');},embedding:async()=>{throw Error('No embedding');}}); }
  override async withdrawnSources() { return {revision:'0',sourceEventIds:[],sourceMessageIds:[]}; }
  override async appendHistory() { return {appended:[]}; }
  override async prepareTurn(input: Parameters<BotMemoryService['prepareTurn']>[0]): Promise<BotMemoryPrepared> {
    return { requestId:input.requestId,scope:input.scope,messages:input.messages,inputHash:'test',nativeContext:'',metadata:{},events:[],status:'ready' };
  }
  override async finishTurn() { return {recorded:true}; }
}

it.runIf(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('delegates through real DSH, retrieves a file, resumes, approves and answers over MCP',async()=>{
  const host=await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  const root=path.join(host.root,'bot');
  const requests: {messages:unknown[];tools?:{function:{name:string}}[]}[]=[];
  const model=createServer(async(req,res)=>{
    const chunks:Buffer[]=[];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks).toString()));
    const tool=requests.length===1 ? {name:'write',arguments:JSON.stringify({file_path:'report.txt',content:'verified'})}
      : requests.length===2 ? {name:'present',arguments:JSON.stringify({files:[{path:'report.txt',description:'report'}]})}
      : requests.length===4 ? {name:'companion_apps',arguments:JSON.stringify({action:'enable',apps:['box']})}
      : requests.length===5 ? {name:'chat_ask_user',arguments:JSON.stringify({question:'Which color?'})} : undefined;
    const delta=tool ? {tool_calls:[{index:0,id:randomUUID(),type:'function',function:tool}]} : {content:'Delivery complete'};
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
    res.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:tool?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  const client=new Client({name:'consumer',version:'1'});
  let bot:BotService|undefined, listener:Awaited<ReturnType<typeof listenGateway>>|undefined;
  try {
    model.listen(0,'127.0.0.1');
    await once(model,'listening');
    const port=(model.address() as {port:number}).port;
    await host.instances.ensureHost(host.instance.id,undefined,{automatic:true});
    const brain=new BotDshBrain({getHost:async()=>({client:host.instances.runningMessageHost(host.instance.id)})});
    await mkdir(path.join(root,'builtins'),{recursive:true});
    await writeFile(path.join(root,'builtins','manifest.json'),JSON.stringify({schema:1,media:[],packs:[{id:'builtin',name:'通用',builtin:true,ids:[]}]}));
    const media=new BotMediaService({root:path.join(root,'media'),builtinRoot:path.join(root,'builtins')});
    const queue = new DshApprovalQueue();
    const window = {isDestroyed:()=>false, isMinimized:()=>false, isVisible:()=>true,
      webContents:Object.assign(new EventEmitter(),{isDestroyed:()=>false,send:()=>undefined})} as unknown as Electron.BrowserWindow;
    bot=new BotService({root,brain,media,memory:new Memory(path.join(root,'memory')),onEvent:()=>undefined,
      confirmApps:(actor,names,signal,visible)=>queue.ask(window,{action:'apps.enable',subject:names,details:names},actor,signal,visible),
      model:()=>({apiFormat:'openai_chat',model:'fixture',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+port})});
    await bot.handle({type:'state'});
    const person=bot.store.createCompanion({id:'editor',name:'Editor',persona:'测试用校对员'});
    const token=randomUUID(), signal=AbortSignal.timeout(80000);
    listener=await listenGateway({bot:async()=>bot!,media:async()=>media},header=>header==='Bearer '+token
      ? {id:'test',name:'Client',signal}:undefined,0);
    await client.connect(new StreamableHTTPClientTransport(new URL(listener.endpoints[0]+'/mcp'),{requestInit:{headers:{Authorization:'Bearer '+token}}}));
    const call=async (name:string,args:object)=>{
      const result=await client.callTool({name:'companion_'+name,arguments:{...args}});
      expect(result.isError).not.toBe(true);
      return JSON.parse((result.content as {text:string}[])[0]!.text);
    };
    const {taskId}=await call('send',{companionId:person.id,content:'Prepare the report'});
    const result=await call('task',{taskId,waitSeconds:20});
    expect(result).toMatchObject({status:'sent',content:'Delivery complete',files:[{name:'report.txt'}]});
    expect(await call('file',{taskId,fileId:result.files[0].id})).toMatchObject({base64:Buffer.from('verified').toString('base64')});
    expect(requests[0]!.tools?.map(t=>t.function.name)).toEqual(expect.arrayContaining(['pwsh','write','present','companion_guide']));
    expect(JSON.stringify(requests[0]!.messages)).toContain(person.persona);
    const companionId = person.id;
    const topics = await call('topics', {companionId});
    expect(topics.topics).toContainEqual(expect.objectContaining({topicId: result.topicId}));
    const history = await call('history', {companionId, topicId: result.topicId, query:'Prepare'});
    expect(history.messages).toMatchObject([{content:'Prepare the report', topicId:result.topicId}]);
    const follow = await call('send', {companionId, topicId:result.topicId, content:'Continue the report'});
    const waiting = await call('task',{taskId:follow.taskId,waitSeconds:20});
    expect(waiting).toMatchObject({phase:'waiting-approval',approvals:[{action:'apps.enable',canRespond:true}]});
    expect(await call('pending',{companionId})).toMatchObject({tasks:[{taskId:follow.taskId}]});
    await call('approval',{taskId:follow.taskId,approvalId:waiting.approvals[0].id,approved:true});
    const question = await call('task',{taskId:follow.taskId,waitSeconds:20});
    expect(question).toMatchObject({phase:'waiting-answer',question:{text:'Which color?'}});
    await call('answer',{taskId:follow.taskId,questionId:question.question.id,text:'cobalt'});
    expect(await call('task',{taskId:follow.taskId,waitSeconds:20})).toMatchObject({status:'sent',topicId:result.topicId});
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain('Prepare the report');
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain('cobalt');
    expect((await call('apps',{companionId})).apps).toContainEqual(expect.objectContaining({id:'box',enabled:true}));
    expect((await call('apps',{companionId,action:'disable',appId:'box'})).apps).toContainEqual(expect.objectContaining({id:'box',enabled:false}));
    expect(await call('pending',{})).toEqual({tasks:[]});
  } finally {
    await client.close();
    listener?.close();
    await bot?.shutdown();
    model.close();
    model.closeAllConnections();
    await host.close();
  }
},100000);
