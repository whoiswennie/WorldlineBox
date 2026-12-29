import { createServer } from 'node:http';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { BotService } from '../../src/main/companion-bot/service';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { manageDsh, type CompanionLauncherPort } from '../../src/main/dsh/companion-management';
import { DEFAULT_BOT_COMPANION_ID } from '../../src/shared/builtin-bot-companions';
import { createBotNativeHost, nativeWireText } from '../fixtures/bot-native-host';
import { NativeServiceMemory } from '../fixtures/bot-native-service';

// Registry downloads and execution of third-party code are opt-in. No Bilibili login or interaction.
const cases = [{ packageName: '@worldlinebox-demo/palette', version: '1.0.0',
  spec: 'file:' + path.resolve('resources/dsh-demo-plugins/palette').replaceAll('\\','/') }];
if (process.env.WORLDLINEBOX_DSH_TEST_BILI_SCROLL === '1')
  cases.push({ packageName: 'dsh-bili-scroll', version: '2.5.3', spec: 'dsh-bili-scroll@2.5.3' });

function managementPort({ root, instances, runtime, operations }: Awaited<ReturnType<typeof createBotNativeHost>>,
  confirm: CompanionLauncherPort['confirm'] = async () => true): CompanionLauncherPort {
  return {
    state: () => ({ supported: true, rootPath: root, instances: instances.list(), runtimes: [runtime],
      snapshots: instances.snapshots(), packs: [], operations: operations.list() }),
    handle: request => instances.handle(request), waitFor: id => operations.waitFor(id),
    confirm, host: (id, signal) => instances.ensureHost(id, signal),
    usage: async (id, signal) => ({ ...await instances.inspectUsage(id, signal), workbench: false }),
    recordPluginChange: (id, result) => instances.recordPluginChange(id, result),
    lease: id => instances.acquireCompanionLease(id, 'task'),
  };
}

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)(
  'recovers a 522 after creation, refuses unrelated installs and starts sign-in on the new instance only', async () => {
    const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
    const { root, instances, instance, runtime } = native;
    const calls: string[] = [], prompts: string[] = [], windows: string[] = [], results: string[] = [];
    const port = managementPort(native, async request => { prompts.push(request.action); return false; });
    // Never initiate a real authorization during a test.
    port.accountWindow = async (id, start) => { if (start) windows.push(id); return true; };
    let target = '', failures = 0, index = 0, retryDenied = false;
    const server = createServer(async (req, res) => {
      let body = ''; for await (const chunk of req) body += chunk;
      const input = JSON.parse(body);
      const last = input.messages.findLast((message: { role: string }) => message.role === 'tool');
      const previous = last ? nativeWireText(last) : '';
      if (!retryDenied && index === 3 && failures++ === 0) {
        res.writeHead(522, { 'x-should-retry': 'false' }); res.end(); return;
      }
      if (last) results.push(previous);
      const steps: [string,object][] = retryDenied ? [
        ['companion_guide',{topic:'plugins'}],
        ['dsh_plugins_edit',{action:'install',target:'dsh-bili-scroll',version:'2.5.4',instanceId:target}],
        ['dsh_plugins_edit',{action:'install',target:'dsh-bili-scroll',version:'2.5.3',instanceId:target}],
      ] : [
        ['companion_apps',{action:'enable',apps:['box']}],
        ['companion_guide',{topic:'plugins'}],
        ['dsh_launcher',{type:'instance.create',name:'New DSH',runtimeId:runtime.id}],
        ['dsh_plugins_edit',{action:'install',target:'dsh-bili-scroll',version:'2.5.4',instanceId:target}],
        ['dsh_launcher',{type:'instance.login',instanceId:target}],
        ['dsh_launcher',{type:'instance.login-status',instanceId:target}],
      ];
      const step = steps[index++];
      const delta = step ? { tool_calls: [{ index:0, id:(retryDenied?'plugin-':'login-')+index, type:'function',
        function:{name:step[0],arguments:JSON.stringify(step[1])} }] } : { content:'请在登录窗口完成授权。' };
      const frame = (part:object, finish_reason:string|null) => 'data: '+JSON.stringify({choices:[{index:0,delta:part,finish_reason}]})+'\n\n';
      res.writeHead(200,{'content-type':'text/event-stream'});
      res.end(frame(delta,null)+frame({},step?'tool_calls':'stop')+'data: [DONE]\n\n');
    });
    let service: BotService | undefined;
    try {
      await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
      const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing fixture URL');
      const original = await instances.ensureHost(instance.id);
      const brain = new BotDshBrain({ getHost: async (_id, _signal, lane) => {
        if (lane) service?.store.bindNativeHost(lane, instance.id);
        return { client: original, instance };
      } });
      const chat = path.join(root,'chat'); await mkdir(chat);
      service = new BotService({ root:chat, brain, memory:new NativeServiceMemory(path.join(chat,'memory')),
        confirmApps:async (_actor,names)=>names==='盒子',
        media:new BotMediaService({ root:path.join(chat,'media'), builtinRoot:path.resolve('resources/bot-stickers') }),
        manageDsh:async (name,args,callerId,signal) => {
          calls.push(String(args.type ?? args.action));
          const result = await manageDsh(port,name,args,callerId,signal);
          if (args.type === 'instance.create') target = (result as {createdInstanceId:string}).createdInstanceId;
          return result;
        }, onEvent:()=>undefined, model:()=>({apiFormat:'openai_chat',model:'fixture',apiKey:'test-only',baseUrl:'http://127.0.0.1:'+address.port}) });
      const room = (await service.handle({type:'state'})).snapshot!.conversations.find(row=>row.memberIds.includes(DEFAULT_BOT_COMPANION_ID))!;
      const sent = await service.handle({type:'message.send',conversationId:room.id,content:'新创建一个新的实例，用一个随便可用的版本，然后帮我登陆',requestId:'login'});
      const message = () => service!.store.getMessage(sent.replyMessageIds![0]!)!;
      await expect.poll(()=>message().status,{timeout:100000,interval:200}).toMatch(/^(sent|failed|cancelled)$/);
      expect(message().status, message().error).toBe('sent');
      expect(failures).toBe(2);
      expect(calls).toEqual(['instance.create','instance.login','instance.login-status']);
      expect(target).toBeTruthy();
      expect(target).not.toBe(instance.id);
      expect(instances.list()).toHaveLength(2);
      expect(windows).toEqual([target]);
      expect(prompts).toEqual([]);
      expect(results[0]).toContain('box');
      expect(results[3]).toContain('cancelled');
      expect(results[4]).toContain('awaiting-user');
      expect(results[5]).toContain('signed-out');
      retryDenied = true; index = 0;
      const pluginTask = await service.handle({type:'message.send',conversationId:room.id,content:'在新 DSH 安装 dsh-bili-scroll 插件',requestId:'plugins'});
      const reply = () => service!.store.getMessage(pluginTask.replyMessageIds![0]!)!;
      await expect.poll(()=>reply().status,{timeout:30000,interval:200}).toMatch(/^(sent|failed|cancelled)$/);
      expect(reply().status, reply().error).toBe('sent');
      expect(calls.filter(action=>action==='install')).toHaveLength(1);
      expect(prompts).toEqual(['plugin.install']);
      expect(results.slice(-2).every(text=>text.includes('cancelled'))).toBe(true);
      expect(await instances.ensureHost(instance.id)).toBe(original);
    } finally {
      await service?.shutdown(); server.closeAllConnections(); await new Promise<void>(resolve=>server.close(()=>resolve()));
      await native.close(instances.list());
    }
  }, 160000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM).each(cases)(
  'loads management on demand and installs $packageName on a second real instance without rebinding the chat', async ({ packageName, spec, version }) => {
    const proxy = process.env.WORLDLINEBOX_DSH_TEST_PROXY;
    const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!, {
      networkEnvironment: async base => ({ ...base, ...(proxy && { HTTP_PROXY: proxy, HTTPS_PROXY: proxy,
        npm_config_proxy: proxy, npm_config_https_proxy: proxy, NO_PROXY: 'localhost,127.0.0.1,::1' }) }),
    });
    const { root, instances, instance, runtime } = native;
    const port = managementPort(native);
    const signal = AbortSignal.timeout(300000);
    const launch = (args: Record<string, unknown>) => manageDsh(port, 'dsh_launcher', args, instance.id, signal);
    const read = (instanceId: string, target: string) => manageDsh(port, 'dsh_plugins_read', { action: 'detail', instanceId, target }, instance.id, signal);
    const steps: [string, object][] = [], names: string[][] = [], results: string[] = [];
    let first = '';
    const server = createServer(async (req, res) => {
      let body = ''; for await (const chunk of req) body += chunk;
      if (!names.length) first = body;
      const input = JSON.parse(body);
      names.push(input.tools.map((tool: { function: { name: string } }) => tool.function.name));
      const last = input.messages.findLast((message: { role: string }) => message.role === 'tool');
      if (last) results.push(nativeWireText(last));
      const step = steps.shift();
      const delta = step ? { tool_calls: [{ index: 0, id: 'management-' + names.length, type: 'function',
        function: { name: step[0], arguments: JSON.stringify(step[1]) } }] } : { content: '完成' };
      const frame = (part: object, finish_reason: string | null) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: part, finish_reason }] }) + '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(frame(delta, null) + frame({}, step ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    });
    let service: BotService | undefined;
    try {
      const original = await instances.ensureHost(instance.id);
      const originalCua = await read(instance.id, 'ui-cua') as { data: { enabled: boolean } };
      const created = await launch({ type: 'instance.create', name: 'User test', runtimeId: runtime.id }) as { createdInstanceId: string };
      const instanceId = created.createdInstanceId;
      expect(instanceId).toBeTruthy();
      expect(instanceId).not.toBe(instance.id);
      await launch({ type: 'instance.rename', instanceId, name: 'User profile' });
      steps.push(['companion_guide', { topic: 'plugins' }], ['dsh_launcher', { type: 'list' }],
        ['dsh_launcher', { type: 'instance.start', instanceId }],
        ['dsh_plugins_read', { action: 'list', instanceId, query: '自动电脑操作' }],
        ['dsh_plugins_edit', { action: 'toggle', instanceId, target: 'ui-cua', enabled: !originalCua.data.enabled }],
        ['dsh_plugins_read', { action: 'inspect', instanceId, spec }],
        ['dsh_plugins_edit', { action: 'install', instanceId, spec, target: packageName, version }]);
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const address = server.address(); if (!address || typeof address === 'string') throw Error('Missing fixture URL');
      const brain = new BotDshBrain({ getHost: async (_id, _signal, lane) => {
        if (lane) service?.store.bindNativeHost(lane, instance.id);
        return { client: original, instance };
      } });
      const chat = path.join(root, 'chat'); await mkdir(chat);
      service = new BotService({ root: chat, brain, memory: new NativeServiceMemory(path.join(chat, 'memory')),
        media: new BotMediaService({ root: path.join(chat, 'media'), builtinRoot: path.resolve('resources/bot-stickers') }),
        manageDsh: (tool, args, callerId, signal) => manageDsh(port, tool, args, callerId, signal), onEvent: () => undefined,
        model: () => ({ apiFormat: 'openai_chat', model: 'fixture', apiKey: 'local-only', baseUrl: 'http://127.0.0.1:' + address.port }) });
      const initial = (await service.handle({ type: 'state' })).snapshot!;
      const room = initial.conversations.find(row => row.memberIds.includes(DEFAULT_BOT_COMPANION_ID))!;
      await service.handle({type:'app.connect',conversationId:room.id,appId:'box'});
      const sent = await service.handle({ type: 'message.send', conversationId: room.id, content: '请帮我给独立实例配置插件', requestId: 'manage' });
      const message = () => service!.store.getMessage(sent.replyMessageIds![0]!)!;
      await expect.poll(() => message().status, { timeout: 220000, interval: 250 }).toMatch(/^(sent|failed|cancelled)$/);
      expect(message().status, message().error).toBe('sent');
      expect(names[0]).toContain('companion_guide');
      expect(names[0]).not.toContain('dsh_plugins_edit');
      expect(first).not.toContain(packageName);
      expect(names[1]).toEqual(expect.arrayContaining(['dsh_launcher','dsh_plugins_read','dsh_plugins_edit']));
      expect(results[1]).toContain('User profile');
      expect(results[3]).toContain('ui-cua');
      expect(results[5]).toContain(packageName);
      expect(results[6], results[5]).toContain('applied');
      expect(results[6]).toMatch(/"verified"\s*:\s*true/);
      expect(await read(instanceId, 'ui-cua')).toMatchObject({ data: { enabled: !originalCua.data.enabled } });
      expect(await read(instance.id, 'ui-cua')).toMatchObject({ data: { enabled: originalCua.data.enabled } });
      expect(await read(instanceId, packageName)).toMatchObject({ data: { installed: true, enabled: true } });
      await expect(read(instance.id, packageName)).rejects.toThrow(/未找到插件/);
      const edit = (args: object) => manageDsh(port, 'dsh_plugins_edit', { instanceId, ...args }, instance.id, signal);
      const auxiliary = await read(instanceId, 'auxiliary-model') as { data: { sections: Array<{ ns: string; revision: number }> } };
      expect(auxiliary.data.sections.map(section => section.ns)).toEqual(expect.arrayContaining(['auxiliary-model',
        'auxiliary-model-session-title', 'auxiliary-model-translation', 'auxiliary-model-timeline-report', 'auxiliary-model-auto-review']));
      const slot = auxiliary.data.sections.find(section => section.ns === 'auxiliary-model-translation')!;
      const route = { provider: 'deepseek-official', model: 'deepseek-flash' };
      const configure = { action: 'configure', target: 'auxiliary-model', ns: slot.ns, revision: slot.revision };
      await expect(edit({ ...configure, changes: { model: 'automatic' } })).rejects.toThrow();
      const fixed = await edit({ ...configure, changes: { model: route } }) as { data: { revision: number } };
      expect(fixed).toMatchObject({ data: { application: 'applied', fields: { model: { value: route } } } });
      expect(await edit({ ...configure, revision: fixed.data.revision, changes: { model: 'primary' } }))
        .toMatchObject({ data: { application: 'applied', fields: { model: { value: 'primary' } } } });
      const connectors = '@deepseek-ai/dsh-client-ui-connectors';
      expect(await edit({ action: 'toggle', target: connectors, enabled: true })).toMatchObject({ data: { verified: true } });
      expect(await manageDsh(port, 'dsh_plugins_read', { instanceId, action: 'list', kind: 'connector' }, instance.id, signal))
        .toMatchObject({ data: { revision: expect.any(String), items: [] } });
      expect(await edit({ action: 'toggle', target: connectors, enabled: false })).toMatchObject({ data: { verified: true } });
      await expect(edit({ action: 'toggle', target: '@worldlinebox/dsh-bridge', enabled: false })).rejects.toThrow(/桥接器/);
      if (packageName === 'dsh-bili-scroll') {
        const versions = await manageDsh(port, 'dsh_plugins_read', { action: 'versions', instanceId, target: packageName }, instance.id, signal);
        expect(versions).toMatchObject({ data: { items: expect.arrayContaining([expect.objectContaining({ version: '2.5.4', incompatible: false })]) } });
        const update = await edit({ action: 'update', target: packageName, version: '2.5.4' });
        expect(update).toMatchObject({ data: { application: 'applied', verified: true, current: { version: '2.5.4' } } });
        const card = await read(instanceId, packageName) as { data: { sections: { ns: string; revision: number }[] } };
        expect(card.data.sections, JSON.stringify(card.data)).toContainEqual(expect.objectContaining({ ns: 'bili-scroll' }));
        const { ns, revision } = card.data.sections.find(section => section.ns === 'bili-scroll')!;
        expect(await edit({ action: 'configure', target: packageName, ns, revision, changes: { perDay: 2, keywords: ['测试'] } }))
          .toMatchObject({ data: { application: 'applied' } });
        expect(await read(instanceId, packageName)).toMatchObject({ data: { sections: [{ fields: { perDay: { value: 2 }, keywords: { value: ['测试'] } } }] } });
      }
      const loop = await read(instanceId, 'agent-loop') as { data: { sections: [{ revision: number }] } };
      const patch = { action: 'configure', target: 'agent-loop', ns: 'agent-loop', revision: loop.data.sections[0].revision, changes: { maxParallelToolCalls: 3 } };
      expect(await edit(patch)).toMatchObject({ data: { application: 'applied' } });
      await expect(edit({ ...patch, changes: { maxParallelToolCalls: 4 } })).rejects.toThrow();
      expect(await edit({ action: 'toggle', target: packageName, enabled: false })).toMatchObject({ data: { current: { enabled: false } } });
      expect(await edit({ action: 'toggle', target: packageName, enabled: true })).toMatchObject({ data: { verified: true } });
      expect(await edit({ action: 'remove', target: packageName })).toMatchObject({ data: { current: null } });
      await expect(edit({ action: 'install', spec, target: 'wrong-package', version })).rejects.toThrow(/预检不符/);
      if (packageName === '@worldlinebox-demo/palette') {
        const complete = async (type: string) => {
          const result = await launch({ type, instanceId }) as { operationId?: string };
          expect(result, JSON.stringify(result)).toHaveProperty('operationId');
          await native.operations.waitFor(result.operationId!);
          expect(await launch({ type: 'operation.status', operationId: result.operationId })).toMatchObject({ status: 'succeeded' });
        };
        await complete('instance.stop');
        const profile = instances.get(instanceId);
        await writeFile(path.join(profile.homePath, 'profiles/web/package.json'), 'corrupt fixture');
        await expect(read(instanceId, 'ui-cua')).rejects.toThrow();
        expect(await launch({ type: 'instance.diagnose', instanceId })).toMatchObject({ protected: false, state: 'failed', native: 'offline' });
        await complete('instance.repair-plugins');
        expect(await launch({ type: 'instance.diagnose', instanceId })).toMatchObject({ state: 'stopped', blocked: false });
        expect(await read(instanceId, 'ui-cua')).toMatchObject({ data: { target: 'ui-cua' } });
      }
      expect(instances.executionInstance()?.id).toBe(instance.id);
      expect((await instances.ensureHost(instance.id)).pid).toBe(original.pid);
    } finally {
      await service?.shutdown(); server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
      await native.close(instances.list());
    }
  }, 360000);

it.runIf(!!process.env.WORLDLINEBOX_BOT_DSH_PROGRAM)(
  'repairs an unbootable bundled web profile without changing the user-selected Host or losing its original data', async () => {
    const native = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
    const { instances, instance, operations, runtime } = native;
    try {
      await instances.selectExecutionInstance(instance.id);
      const shared = await instances.ensureHost(instance.id);
      await instances.ensureBundledInstance(runtime.id, { id: 'provision', signal: AbortSignal.timeout(60000),
        update: async () => undefined, log: async () => undefined });
      const fallback = instances.list().find(row => row.isBundled)!;
      const id = fallback.id;
      const before = await instances.ensureHost(id);
      let approval = '';
      const port = managementPort(native, async request => { approval = request.instance?.id ?? ''; return true; });
      const added = await manageDsh(port, 'dsh_plugins_edit', { instanceId: id, action: 'install',
        target: cases[0]!.packageName, spec: cases[0]!.spec, version: cases[0]!.version }, instance.id, AbortSignal.timeout(120000));
      expect(approval).toContain(id);
      expect(added).toMatchObject({ data: { application: 'applied', verified: true } });
      expect((await instances.ensureHost(id)).pid).toBe(before.pid);
      const repair = async () => {
        const result = await instances.handle({ type: 'instance.repair-plugins', instanceId: id });
        if (!result.ok || !result.operationId) throw Error('Missing repair operation');
        await operations.waitFor(result.operationId);
        return operations.list().find(op => op.id === result.operationId);
      };
      expect(await repair()).toMatchObject({ status: 'failed' });
      await instances.stop(id);
      const marker = path.join(fallback.workspacePath, 'untouched.txt');
      await writeFile(marker, 'original');
      const manifest = path.join(fallback.homePath, 'profiles/web/package.json');
      await writeFile(manifest, 'broken manifest');
      await expect(instances.ensureHost(id)).rejects.toThrow();
      expect(await repair()).toMatchObject({ status: 'succeeded' });
      const root = instances.getRoot(id);
      const saved = (await readdir(root)).find(name => name.startsWith('web-recovery-'))!;
      expect(await readFile(path.join(root, saved, 'package.json'), 'utf8')).toBe('broken manifest');
      expect(await readFile(marker, 'utf8')).toBe('original');
      const repaired = await instances.ensureHost(id);
      expect(await repaired.request('/plugins/page', { action: 'detail', target: 'ui-cua' })).toMatchObject({ target: 'ui-cua' });
      await expect(repaired.request('/plugins/page', { action: 'detail', target: cases[0]!.packageName })).rejects.toThrow(/未找到插件/);
      expect(instances.executionInstance()?.id).toBe(instance.id);
      expect((await instances.ensureHost(instance.id)).pid).toBe(shared.pid);
      expect(instances.get(id)).toMatchObject({ isBundled: true, runtimeId: fallback.runtimeId, browserPartition: fallback.browserPartition });
    } finally { await native.close(instances.list()); }
  }, 180000);
