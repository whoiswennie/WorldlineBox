import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createBotNativeHost } from '../fixtures/bot-native-host';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotService } from '../../src/main/companion-bot/service';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { BotMemoryService, type BotMemoryPrepared } from '../../src/main/companion-bot/memory-service';
import type { ComputerLink } from '../../src/main/companion-bot/computer-link';
import { randomUUID } from 'node:crypto';

class Memory extends BotMemoryService {
  constructor(root: string) { super({ root, runtime: async () => { throw Error('Offline fixture'); }, embedding: async () => { throw Error('Offline fixture'); } }); }
  override async withdrawnSources() { return {revision:'0',sourceEventIds:[],sourceMessageIds:[]}; }
  override async appendHistory() { return {appended:[]}; }
  override async prepareTurn(input: Parameters<BotMemoryService['prepareTurn']>[0]): Promise<BotMemoryPrepared> {
    return {requestId:input.requestId,scope:input.scope,messages:input.messages,inputHash:'test',nativeContext:'',metadata:{},events:[],status:'ready'};
  }
  override async finishTurn() { return {recorded:true}; }
}

it.runIf(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)(
  'runs device conversations through the native DSH worker with local permissions and ordinary attachments',
  async () => {
    const requests: { messages: unknown[]; tools?: {function:{name:string}}[] }[] = [];
    const browserTool = vi.fn(async () => ({value:'fixture-tabs'}));
    const capture = vi.fn(async () => ({ok:true as const,image:Buffer.from('synthetic'),durationSeconds:0}));
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const step = requests.length;
      const action = step === 1 ? ['write',{file_path:'report.txt',content:'校对完成'}] :
        step === 2 ? ['present',{files:[{path:'report.txt',description:'文件交付'}]}] :
        step === 4 ? ['companion_guide',{topic:'capture'}] :
        step === 5 ? ['companion_desktop_capture',{operation:'screen'}] :
        step === 6 ? ['companion_guide',{topic:'social'}] :
        step === 7 ? ['companion_apps',{action:'enable',apps:['browser']}] :
        step === 8 ? ['companion_guide',{topic:'browser'}] :
        step === 9 ? ['browser',{action:'tabs'}] : undefined;
      const delta = action ? {tool_calls:[{index:0, id:randomUUID(),type:'function',
        function:{name:action[0],arguments:JSON.stringify(action[1])}}]} : {content:'收到文件'};
      res.write('data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason:null}]}) + '\n\n');
      res.end('data: ' + JSON.stringify({choices:[{index:0,delta:{},finish_reason:action?'tool_calls':'stop'}]}) + '\n\ndata: [DONE]\n\n');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error();
    const host = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
    const peer = randomUUID();
    const link = {
      directory: () => [{id:peer,name:'请求方',online:true,paused:false,phone:false,agents:[]}],
      inbox: () => [],
    } as unknown as ComputerLink;
    const root = path.join(host.root, 'bot');
    let service: BotService | undefined;
    try {
      const brain = new BotDshBrain({getHost:async(_id,signal,_lane,options)=>({
        client: options?.runningOnly ? host.instances.runningMessageHost(host.instance.id)
          : await host.instances.ensureHost(host.instance.id,signal,{automatic:true}),
      })});
      await mkdir(path.join(root,'builtins'),{recursive:true});
      await writeFile(path.join(root,'builtins','manifest.json'),JSON.stringify({schema:1,media:[],packs:[{id:'builtin',name:'通用',builtin:true,ids:[]}]}));
      const media = new BotMediaService({root:path.join(root,'media'),builtinRoot:path.join(root,'builtins')});
      service = new BotService({
        root, brain, media, computers:()=>link, memory:new Memory(path.join(root,'memory')),
        model:()=>({apiFormat:'openai_chat',model:'fixture',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+address.port}),
        onEvent:()=>undefined, desktopCapture:capture, browserTool,
      });
      await service.handle({type:'state'});
      const agent = service.store.createCompanion({name:'测试校对',id:'proof',persona:'测试的独立人设'});
      const input = {peer,agent:agent.id,content:'核对文件',thread:'same',draft:vi.fn(),signal:AbortSignal.timeout(60000),
        files:[{name:'test.txt',bytes:Buffer.from('附件中的标记')}]};
      const answer = await service.computerTurn({...input,requestId:randomUUID()});
      expect(answer.content).toContain('收到文件');
      expect(answer.files.map(file => [file.name, file.bytes.toString()])).toEqual([['report.txt','校对完成']]);
      const names = (index:number)=>requests[index]!.tools?.map(t=>t.function.name)??[];
      expect(names(0)).toEqual(expect.arrayContaining(['read','write','present']));
      expect(names(0)).toEqual(expect.arrayContaining(['pwsh','companion_guide']));
      expect(JSON.stringify(requests[0]?.messages)).toContain('test.txt');
      expect(JSON.stringify(requests[0]?.messages)).toContain(agent.persona);
      const next=requests.length;
      await service.computerTurn({...input,requestId:randomUUID()});
      expect(names(next)).toEqual(expect.arrayContaining(['read','present','companion_guide']));
      expect(names(next+1)).toContain('companion_desktop_capture');
      expect(capture).toHaveBeenCalledTimes(1);
      expect(names(next+3)).toEqual(expect.arrayContaining(['companion_contact','companion_apps']));
      expect(JSON.stringify(requests[next+4]?.messages)).not.toContain('TOOL_REJECTED');
      expect(names(next+5)).toContain('browser');
      expect(browserTool).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(requests[next+6]?.messages)).toContain('fixture-tabs');
    } finally {
      await service?.shutdown();
      server.closeAllConnections();
      server.close();
      await host.close();
    }
  },
  100000,
);
