import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotService } from '../../src/main/companion-bot/service';
import { createBotNativeHost } from '../fixtures/bot-native-host';
import { NativeServiceMemory, waitNative } from '../fixtures/bot-native-service';

// Run the installed DSH question service, without opening, capturing or
// controlling a real application. Only the caller of userQuestions is a fixture.
const program = process.env.WORLDLINEBOX_BOT_DSH_PROGRAM;
it.runIf(!!program)('answers DSH application, system input and tool approvals before either UI starts waiting', async () => {
  const bridge = await mkdtemp(path.join(tmpdir(), 'wlb-native-approval-'));
  if (path.dirname(bridge) !== path.resolve(tmpdir()) || !path.basename(bridge).startsWith('wlb-native-approval-')) throw Error('Unexpected fixture path');
  try {
    await cp(path.resolve('resources/dsh-bridge'), bridge, { recursive:true });
    const file = path.join(bridge, 'index.js');
    const source = await readFile(file, 'utf8');
    const hook = "ctx.on('tools/execute', async (execution, next) => {";
    expect(source).toContain(hook);
    await writeFile(file, source.replace(hook, hook + `
      if (execution.name === 'companion_guide') {
        const approve = 'Allow for this session', reject = 'Deny';
        for (const id of ['cua-app-access','cua-system-input']) {
          const app = id === 'cua-app-access';
          const result = await ctx.get('userQuestions').ask({agent:execution.agent,signal:execution.signal,timeoutMs:4000,
            questions:[{id,question:'Allow?',detail:'Test only',options:[approve,reject].map(label=>({label})),
              intent:{kind:'approval',approve,reject,...(app ? {subject:{name:'Test App'}} : {})}}]});
          if (result.answers[0]?.selected[0] !== approve) throw Error('Approval was not granted');
        }
        const approval = ctx.get('approval');
        approval.setPolicy(execution.agent, 'ask');
        const outcome = await approval.request({agent:execution.agent,toolName:'test-only',callId:execution.callId,
          signal:AbortSignal.any([execution.signal,AbortSignal.timeout(4000)])});
        if (outcome !== 'allowed-once') throw Error('Native tool was not granted');
      }
    `));
    const host = await createBotNativeHost(program!, { bridgePackagePath:bridge });
    const brain = new BotDshBrain({getHost:async()=>({client:await host.instances.ensureHost(host.instance.id)})});
    const server = createServer(async (request,response)=>{
      let raw='';
      for await (const chunk of request) raw+=chunk;
      const {messages} = JSON.parse(raw) as {messages:{role:string;content:unknown}[]};
      const result = messages.find(m=>m.role==='tool');
      const delta = result ? {content:'Fixture finished'} : {tool_calls:[{index:0,id:'guide',type:'function',
        function:{name:'companion_guide',arguments:'{"topic":"video"}'}}]};
      response.writeHead(200,{'content-type':'text/event-stream'});
      response.write('data: '+JSON.stringify({choices:[{index:0,delta,finish_reason:null}]})+'\n\n');
      response.end('data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:result?'stop':'tool_calls'}]})+'\n\ndata: [DONE]\n\n');
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const address=server.address();
    if(!address||typeof address==='string') throw Error('No fixture address');
    const service=new BotService({root:path.join(host.root,'service'),brain,
      memory:new NativeServiceMemory(path.join(host.root,'service','memory')),
      model:()=>({apiFormat:'openai_chat',model:'approval-fixture',baseUrl:'http://127.0.0.1:'+address.port,apiKey:'local-fixture'}),
      onEvent:()=>undefined});
    try {
      await host.instances.installDependencies(host.instance.id);
      await service.handle({type:'state'});
      await host.instances.ensureHost(host.instance.id);
      const companionId='test-approval';
      service.store.createCompanion({id:companionId,name:'Approval',persona:'Test'});
      const conversationId=service.store.openDirect(companionId).id;
      await service.handle({type:'companion.approval',companionId,mode:'full'});
      const sent=await service.handle({type:'message.send',conversationId,content:'Use the test guide',requestId:'approval'});
      const id=sent.replyMessageIds![0]!;
      await waitNative(()=>['sent','failed'].includes(service.store.getMessage(id)!.status));
      const reply=service.store.getMessage(id)!;
      expect(reply.content,reply.error).toContain('Fixture finished');
      const trace=JSON.parse(service.store.getMetadata('execution:'+id)!).steps as {type:string}[];
      expect(trace.filter(step=>step.type==='approval_required')).toEqual([]);
      expect(service.store.turnEvents(id).filter(item=>item.kind==='decision')).toMatchObject([
        {outcome:'allowed',via:'full'},{outcome:'allowed',via:'full'},{outcome:'allowed',via:'full'},
      ]);
    } finally {
      await service.shutdown();
      await host.close();
      server.closeAllConnections();
      await new Promise<void>(resolve=>server.close(()=>resolve()));
    }
  } finally {
    await rm(bridge,{recursive:true,force:true});
  }
},120000);
