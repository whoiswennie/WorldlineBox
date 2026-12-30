import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotService } from '../../src/main/companion-bot/service';
import { createBotNativeHost, nativeWireText } from '../fixtures/bot-native-host';
import { NativeServiceMemory } from '../fixtures/bot-native-service';

// Real DSH, isolated profile, local model protocol and a real one-minute wait.
// Only take the next step if the live request actually offers that tool.
it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)('saves a guided one-minute reminder to the role card and delivers it once to companion chat', async () => {
  const host = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
  const draft = { title:'提醒喝水', prompt:'到点了，提醒用户喝水。', enabled:true, recurrence:{kind:'once',minutes:1} };
  const steps = [
    {name:'companion_guide',args:{topic:'schedule'}},
    {name:'companion_schedule',args:{operation:'list'}},
    {name:'companion_schedule',args:{operation:'save',draft}},
  ];
  const catalogs:string[][] = [];
  let sent = 0, deliveries = 0, receipt = '';
  const server = createServer(async (request,response) => {
    const chunks:Buffer[]=[];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const names:string[] = (body.tools ?? []).map((tool:{function:{name:string}})=>tool.function.name);
    const user = body.messages.filter((message:{role:string})=>message.role==='user').map(nativeWireText).join('\n');
    const due = user.includes('scheduled-task') && user.includes(draft.prompt);
    const setup = user.includes('一分钟后提醒我喝水');
    if (setup || due) catalogs.push(names);
    if (due) deliveries++;
    const step = setup && !due && steps[sent];
    if (setup && !step && !due && !receipt) receipt = nativeWireText(body.messages.at(-1));
    const delta = step && names.includes(step.name)
      ? { tool_calls:[{ index:0, id:'schedule-call-'+(++sent), type:'function', function:{
        name:step.name, arguments:JSON.stringify(step.args),
      } }] }
      : { content:due ? '到时间喝水啦！' : '收到。' };
    response.writeHead(200,{'content-type':'text/event-stream'});
    response.end('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n'
      +'data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  let service:BotService|undefined;
  try {
    server.listen(0,'127.0.0.1'); await once(server,'listening');
    const address=server.address();
    if (!address || typeof address==='string') throw Error('Missing model port');
    const client=await host.instances.ensureHost(host.instance.id);
    const root=path.join(host.root,'profile');
    const bot = service = new BotService({root,brain:new BotDshBrain({getHost:async()=>({client})}),
      memory:new NativeServiceMemory(path.join(root,'memory')),prewarmMemory:false,onEvent:()=>{},
      model:()=>({apiFormat:'openai_chat',model:'fixture',baseUrl:'http://127.0.0.1:'+address.port,apiKey:'fixture'})});
    const room = (await bot.handle({type:'state'})).snapshot!.conversations[0]!;
    const companionId = room.memberIds.find(id=>id!=='user')!;
    const list = async () => (await bot.handle({type:'companion.schedule',companionId,command:{operation:'list'}})).schedule!;
    await bot.handle({type:'app.connect',conversationId:room.id,appId:'box'});
    await bot.handle({type:'companion.schedule',companionId,command:{operation:'settings',enabled:true}});
    const start=Date.now();
    const response=await bot.handle({type:'message.send',requestId:'one-minute',newTopic:true,
      conversationId:room.id,content:'你新增一个日程一分钟后提醒我喝水'});
    const reply=()=>bot.store.getMessage(response.replyMessageIds![0]!)!;
    await vi.waitFor(()=>expect(reply().status,reply().error).toBe('sent'),{timeout:30000,interval:100});
    expect(sent).toBe(3);
    expect(catalogs[0]).toContain('companion_guide');
    expect(catalogs[0]).not.toContain('companion_schedule');
    expect(catalogs[1]).toContain('companion_schedule');
    expect(catalogs.flat().filter(name=>name.startsWith('schedule_'))).toEqual([]);
    const saved = await list();
    expect(saved).toMatchObject({enabled:true,items:[draft]});
    const item = saved.items[0]!;
    expect(receipt).toContain(item.id);
    expect(receipt).toContain('"scheduled":true');
    expect(receipt).toContain('nextAtInChat');
    expect(item.nextAt).toBeGreaterThanOrEqual(start+60000);
    expect(item.nextAt).toBeLessThanOrEqual(Date.now()+60000);
    expect(item.lastRun).toBeUndefined();
    await vi.waitFor(async()=>expect((await list()).items[0]?.lastRun?.status).toBe('done'),{timeout:90000,interval:500});
    const finished=await list();
    expect(finished.items).toMatchObject([{id:item.id,enabled:false,nextAt:0}]);
    expect(finished.items[0]!.lastRun!.at).toBeGreaterThanOrEqual(item.nextAt);
    expect(deliveries).toBe(1);
    const messages = bot.store.messagesPage(room.id).items;
    expect(messages.filter(message=>message.senderId==='schedule')).toHaveLength(1);
    expect(messages.filter(message=>message.senderId===companionId && message.content==='到时间喝水啦！')).toHaveLength(1);
  } finally {
    try { await service?.shutdown(); } finally {
      server.closeAllConnections(); server.close(); await host.close();
    }
  }
},150000);
