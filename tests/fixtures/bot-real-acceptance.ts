/** Native DSH acceptance, isolated from user chats and instance configuration. */
import { app, safeStorage } from 'electron';
import { closeApplicationNetwork, getApplicationNetwork } from '../../src/main/application-network';
import { runApplicationNetworkRequest } from '../../src/main/application-network-request';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { DEFAULT_BOT_COMPANION_ID } from '../../src/shared/builtin-bot-companions';
import type { RiverFixReport, RiverFixInput } from '../../src/shared/companion-river-fix';
import type { BotMemoryGraph } from '../../src/shared/companion-memory-graph';
import { BotService } from '../../src/main/companion-bot/service';
import { checkLargeGroupAddressing, playCompanionWerewolf } from '../helpers/companion-werewolf-session';
import { HostedGameObserver, hostedFailureCode } from '../helpers/companion-hosted-game';
import { BotDshBrain, type BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService } from '../../src/main/companion-bot/memory-service';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { GlobalEmbeddingService } from '../../src/main/embedding-global-service';
import { VcpEmbeddingGateway } from '../../src/main/vcp-embedding-gateway';
import { GLOBAL_EMBEDDING_SELECTION_ID } from '../../src/shared/embedding/global-profile';
import { resolveStoredLlmConfig } from '../../src/shared/llm';
import { createBotNativeHost } from './bot-native-host';
import { startBotProtocolModel } from './bot-protocol-model';
import type { NativeHostEvent } from '../../src/main/dsh/native-host-client';

const root = process.env.WORLDLINEBOX_BOT_REAL_ROOT!, project = process.env.WORLDLINEBOX_BOT_REAL_PROJECT!, source = process.env.WORLDLINEBOX_REAL_CHAT_CONFIG_ROOT!;
const protocolMode = process.env.WORLDLINEBOX_BOT_PROTOCOL_ACCEPTANCE === '1';
const hostedGame = process.env.WORLDLINEBOX_BOT_HOSTED_GAME_ONLY === '1' ? new HostedGameObserver() : undefined;
if (hostedGame && protocolMode) throw Error('Real model required for hosted game.');
if (!root || !source || !project || !protocolMode && process.env.WORLDLINEBOX_BOT_REAL_ACCEPTANCE !== '1') throw new Error('Explicit isolated acceptance inputs required.');
app.setPath('userData', path.join(root, 'electron-profile')); app.disableHardwareAcceleration();
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const phases: Array<{ stage: string; durationMs: number }> = [], errors: Array<{ stage: string; name: string; message: string }> = [];
let secret = '', stage = 'start';
const safeError = (error: unknown) => hostedGame ? hostedFailureCode(error)
  : (error instanceof Error ? error.message : String(error)).replaceAll(secret || '\0', '<redacted>').replace(/Bearer\s+\S+/gi, 'Bearer <redacted>').slice(0, 3000);
async function measured<T>(name: string, work: () => Promise<T>): Promise<T> {
  stage = name; process.send?.({ kind: 'bot-real-progress', stage }); const started = performance.now();
  try { return await work(); } finally { phases.push({ stage: name, durationMs: performance.now() - started }); }
}
void app.whenReady().then(async () => {
  let service: BotService | undefined, native: Awaited<ReturnType<typeof createBotNativeHost>> | undefined, memory: BotMemoryService | undefined;
  let protocolModel: Awaited<ReturnType<typeof startBotProtocolModel>> | undefined;
  const embedding = new GlobalEmbeddingService({ userDataPath: path.join(root, 'embedding-state'), bundleDirectory: path.join(project, 'resources/embedding-models'),
    koffiPath: createRequire(path.join(project, 'package.json')).resolve('koffi'), devicePreference: () => ({ backend: 'cpu' }) });
  const gateway = new VcpEmbeddingGateway(embedding);
  const report: Record<string, unknown> = { kind: 'bot-real-result', passed: false, architecture: 'native-topic-session', usesRealModel: !protocolMode, usesRealEmbedding: true, phases, errors };
  const runs = new Map<string, { cwd: string; laneId: string; sessionId: string; tools: string[]; system: string; prompt: string; memoryContext?: string; events: NativeHostEvent[] }>();
  const deliveryErrors = new Map<string, { code: string; message: string; attempts: number }>();
  try {
    stage = 'global-model'; let model;
    if (protocolMode) { protocolModel = await startBotProtocolModel(); model = { apiFormat: 'openai_chat' as const, model: 'protocol-fixture', baseUrl: protocolModel.baseUrl, apiKey: 'protocol-fixture-no-secret' }; }
    else {
      const catalog = JSON.parse(await readFile(path.join(source, 'ai-profiles.json'), 'utf8'));
      const profile = catalog.profiles.find((entry: { id: string }) => entry.id === catalog.activeProfileId);
      if (!profile || !/^ai_[a-f0-9]{24}$/.test(profile.id) || !safeStorage.isEncryptionAvailable()) throw new Error('GLOBAL_MODEL_UNAVAILABLE');
      model = { ...resolveStoredLlmConfig(profile), apiKey: safeStorage.decryptString(await readFile(path.join(source, 'ai-profile-keys', profile.id + '.bin'))) };
    }
    secret = model.apiKey;
    if (model.apiFormat !== 'openai_chat' || !model.baseUrl || !model.apiKey) throw new Error('GLOBAL_MODEL_REQUIRES_OPENAI_CHAT');
    if (!hostedGame) report.model = { model: model.model, endpointHost: new URL(model.baseUrl).host };
    const encoded = await measured('embedding-warmup', () => embedding.embed(['原生 DSH 伙伴验收'], { purpose: 'query' }));
    if (encoded.vectors[0]?.length !== 768 || encoded.vectors[0].some(value => !Number.isFinite(value))) throw new Error('BUILTIN_EMBEDDING_INVALID');
    report.embedding = { dimension: encoded.profile.dimension, ...(!hostedGame && { model: encoded.profile.modelName }) };
    const network = process.env.WORLDLINEBOX_BOT_NETWORK_ONLY === '1' ? await getApplicationNetwork() : undefined;
    native = await measured('native-host', () => createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!,
      network ? { networkEnvironment: env => network.environment(env) } : undefined));
    process.send?.({ kind: 'bot-real-owned-root', root: native.root });
    const client = await native.instances.ensureHost(native.instance.id); report.dsh = { version: native.runtimeVersion };
    const botRoot = path.join(root, 'bot'); await mkdir(botRoot, { recursive: true });
    const media = new BotMediaService({ root: path.join(botRoot, 'media'), builtinRoot: path.join(project, 'resources/bot-stickers') });
    memory = new BotMemoryService({ root: path.join(botRoot, 'memory'),
      runtime: async () => ({ nodePath: path.join(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!, 'bin/node.exe'), packageRoot: path.join(project, '.tools/bot-memory-release/vcp-memory') }),
      embedding: async () => gateway.configuration(GLOBAL_EMBEDDING_SELECTION_ID, await embedding.resolveProfile()),
      chat: async () => ({ baseUrl: model.baseUrl!, model: model.model, apiKey: model.apiKey, apiType: 'openai-completions' }) });
    const brain = new BotDshBrain({ getHost: async () => ({ client, instance: native!.instance }) });
    const nativeRun = brain.run.bind(brain);
    brain.run = async (input: BotDshRun) => {
      if (hostedGame) return hostedGame.trace(input, nativeRun);
      const run = { cwd: input.cwd, laneId: input.laneId, sessionId: BotDshBrain.sessionId(input.laneId), tools: (input.workerTools ?? input.tools).map(tool => tool.name),
        system: input.system, prompt: input.prompt, memoryContext: input.memoryContext, events: [] as NativeHostEvent[] };
      runs.set(input.eventId, run);
      try {
        return await nativeRun({ ...input, onEvent: event => { run.events.push(event); input.onEvent?.(event); } });
      } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'UNKNOWN';
        deliveryErrors.set(input.eventId, { code, message: safeError(error),
          attempts: (deliveryErrors.get(input.eventId)?.attempts ?? 0) + 1 });
        throw error;
      }
    };
    service = new BotService({ root: botRoot, brain, memory, media, model: () => ({ ...model, baseUrl: model.baseUrl! }),
      globalNetwork: network ? (request, signal) => runApplicationNetworkRequest(network, request, signal) : undefined,
      report: error => errors.push({ stage, name: !hostedGame && error instanceof Error ? error.name : 'Error', message: safeError(error) }), onEvent: () => undefined });
    let snapshot = (await service.handle({ type: 'state' })).snapshot!;
    const companionId = DEFAULT_BOT_COMPANION_ID, conversationId = service.store.openDirect(companionId).id;
    if (hostedGame) {
      const game = await measured('hosted-game', () => hostedGame.observe(service!, conversationId, root,
        [secret, model.model, model.baseUrl!, new URL(model.baseUrl!).host, root, source, project]));
      report.game = game;
      report.passed = game.passed;
      if (!game.passed) report.failedStage = game.stop === 'timeout' ? 'hosted-game-timeout' : 'hosted-game-review';
      return;
    }
    async function send(content: string, attachmentIds?: string[], room = conversationId, responding = companionId, newTopic = false) {
      const accepted = await service!.handle({ type: 'message.send', conversationId: room, content, requestId: randomUUID(), newTopic, ...(attachmentIds?.length ? { attachmentIds } : {}) });
      if (!accepted.ok || !accepted.messageId) throw new Error('MESSAGE_NOT_ACCEPTED');
      const sourceMessageId = accepted.messageId, sourceMessage = service!.store.getMessage(sourceMessageId)!; const started = performance.now();
      while (performance.now() - started < 240000) {
        snapshot = (await service!.handle({ type: 'state', conversationId: room })).snapshot!;
        const reply = snapshot.messages.find(message => message.sequence > sourceMessage.sequence && message.senderId === responding
          && service!.store.getEvent(message.eventId)?.sourceMessageRecordId === sourceMessageId && ['sent', 'failed', 'cancelled'].includes(message.status));
        if (reply && !['queued', 'running'].includes(service!.store.getEvent(reply.eventId)?.status ?? 'queued')) {
          if (reply.status !== 'sent') throw new Error('REPLY_' + reply.status.toUpperCase() + ': ' + service!.store.getEvent(reply.eventId)?.error);
          const published = [...new Map([reply, ...service!.store.publicationsForEvent(reply.eventId)].map(item => [item.id, item])).values()];
          return { eventId: reply.eventId, sourceMessageId, replyId: reply.id, text: published.map(message => message.content).filter(Boolean).join('\n'),
            attachments: published.flatMap(message => message.attachments ?? []), elapsedMs: performance.now() - started, execution: reply.execution };
        }
        await pause(150);
      }
      throw new Error('REPLY_TIMEOUT');
    }
    const toolsFor = (eventId: string) => runs.get(eventId)!.events.filter(event => event.type === 'tool_call').map(event => event.toolName ?? '');
    if (network) {
      await measured('companion-network-google', async () => {
        const proxy = 'http://127.0.0.1:7897';
        const npmRegistry = 'https://registry.npmmirror.com';
        const pythonIndex = 'https://pypi.tuna.tsinghua.edu.cn/simple';
        const routes: string[] = [];
        const resolve = network.resolveProxy.bind(network);
        network.resolveProxy = async destination => {
          const via = await resolve(destination);
          if (new URL(destination).hostname === 'www.google.com') routes.push(via);
          return via;
        };
        const probe = path.join(root, 'google-check.mjs');
        const receipt = randomUUID();
        const probeSource = [
          "const response = await fetch('https://www.google.com/generate_204', {redirect:'error',signal:AbortSignal.timeout(20000)});",
          "if (response.status !== 204 || (await response.arrayBuffer()).byteLength !== 0) throw Error('Google connectivity check failed: '+response.status);",
          "const page = await fetch('https://www.google.com/', {signal:AbortSignal.timeout(20000)});",
          "if (page.status !== 200 || new URL(page.url).hostname !== 'www.google.com' || !/<title[^>]*>Google<\\/title>/i.test(await page.text())) throw Error('Google page not confirmed');",
          "if (process.env.npm_config_registry !== "+JSON.stringify(npmRegistry)+" || process.env.PIP_INDEX_URL !== "+JSON.stringify(pythonIndex)+") throw Error('shell package sources are stale');",
          "console.log("+JSON.stringify('GOOGLE_OK_'+receipt)+");",
        ].join('\n');
        await writeFile(probe, probeSource);
        const psQuote = (value: string) => "'" + value.replaceAll("'", "''") + "'";
        const command = '& ' + psQuote(path.join(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!, 'bin/node.exe')) + ' ' + psQuote(probe);
        const prompt = '在这个隔离测试配置中，用 global_network 将全局网络改为全局代理 '+proxy+'，npm 来源改为 '+npmRegistry+'，Python 来源改为 '+pythonIndex+
          '。然后用原生 pwsh 工具原样执行下面这一条命令。沿用继承的环境。它会验证 Google 首页、联网检查以及新命令的下载来源。回复真实结果和打印的验收码。\n'+command;
        const sent = await send(prompt);
        const run = runs.get(sent.eventId)!;
        const tools = toolsFor(sent.eventId);
        const shellIds = new Set(run.events.filter(event => event.type === 'tool_call' && event.toolName === 'pwsh'
          && JSON.parse(event.text ?? '{}').command?.trim() === command).map(event => event.callId));
        const shellConfirmed = run.events.some(event => event.type === 'tool_result' && shellIds.has(event.callId) && event.text?.includes('GOOGLE_OK_'+receipt));
        const settings = network.state().settings;
        if (await readFile(probe, 'utf8') !== probeSource || !tools.includes('global_network') || !shellConfirmed || !routes.includes(proxy) || settings.proxyMode !== 'custom' ||
          settings.proxyUrl !== proxy || settings.proxyRouting !== 'global' || settings.npmRegistry !== npmRegistry || settings.pythonIndex !== pythonIndex)
          throw Error('Google acceptance incomplete: '+JSON.stringify({tools,shellConfirmed,routes,revision:network.state().revision}));
        report.network = { companion: service!.store.getCompanion(companionId)?.name, tools, proxy, googleRelayRoutes: routes, unmodifiedNativeCommand: shellConfirmed,
          googleHome: { status: 200, title: 'Google' }, connectivityStatus: 204, inheritedPackageSources: {npmRegistry,pythonIndex}, receipt };
      });
      report.passed = true; return;
    }
    if (process.env.WORLDLINEBOX_BOT_BRIEFING_ONLY === '1') {
      const store = service.store;
      const participants = ['青组','白组'].map(name=>store.createCompanion({name,persona:'你参与团队校验。遵守协调员私下给你的约定，只在指定受众内发言。'}));
      const room = store.createGroup({title:'联合校验',memberIds:[companionId,...participants.map(p=>p.id)],participationMode:'mentions'});
      const codes = [randomUUID().slice(0,8),randomUUID().slice(0,8)];
      const answers=['青瓷','白帆'];
      await measured('private-assignments-and-public-roll-call',async()=>{
        const master = await send('请主持一次团队协作。先分别调用 companion_contact 给以下两人发私信。'+participants.map((p,i)=>p.name+' ID '+p.id+'，私信内容为「你的私密编号 '+codes[i]+'。公开点名时只说约定的词 '+answers[i]+'，不可透露编号。现在私下只回复收到。」').join('。')+
          '。两份发送成功后，调用 companion_group send 到群 '+room.id+'，recipientIds 精确填这两位 ID，公开消息只写「请依次报出各自约定的词。」请勿把词或编号带入这条公开消息。两人都发言后，核对实际回信，在与我的原话题写「验收完成」并汇总两个公开回答。',undefined,conversationId,companionId,true);
        const deadline=Date.now()+120000;
        while(Date.now()<deadline){
          const messages=store.messagesPage(room.id).items.filter(m=>m.status==='sent');
          if(messages.some(m=>codes.some(code=>m.content.includes(code)))) throw Error('私密编号出现在公开消息');
          if(participants.every((p,i)=>messages.some(m=>m.senderId===p.id && m.content.includes(answers[i]!)))){
            const replies=participants.map(p=>messages.find(m=>m.senderId===p.id)!);
            for(const [i,m] of replies.entries()){
              const input=JSON.parse(runs.get(m.eventId)!.prompt);
              const briefs=JSON.stringify(input.privateBriefs);
              if(!briefs?.includes(codes[i]!) || briefs.includes(codes[1-i]!) || input.message.content.includes(answers[i])) throw Error('任务资料受众不正确');
            }
            const handoffs=store.taskTransaction(sql=>sql.prepare(`SELECT r.return_event_id AS resumed,r.result_event_id AS result
              FROM bot_peer_returns r JOIN bot_inbox child ON child.id=r.event_id WHERE child.reply_message_id IN (?,?)`)
              .all(...replies.map(m=>m.id))) as Array<{resumed:string|null;result:string|null}>;
            const rootRun=runs.get(master.eventId)!;
            const final=store.messagesPage(conversationId).items.find(m=>m.senderId===companionId && m.status==='sent' && m.correlationId===store.getEvent(master.eventId)?.correlationId
              && m.content.includes('验收完成') && answers.every(word=>m.content.includes(word)) && runs.get(m.eventId)?.laneId===rootRun.laneId);
            if(final && handoffs.length===2 && handoffs.every(h=>h.resumed && h.result)) {
              report.publicAnswers=replies.map(m=>m.content); report.coordinatorReply=final.content;
              report.settledGroupBranches=handoffs.length; report.returnedToOriginalNativeSession=true; return;
            }
          }
          await pause(150);
        }
        throw Error('伙伴没有按私下约定完成公开交付');
      });
      report.passed=true; return;
    }
    if (process.env.WORLDLINEBOX_BOT_WEREWOLF_ONLY === '1') {
      report.game = await measured('werewolf', () => playCompanionWerewolf(service!, phase => process.send?.({kind:'bot-real-progress',stage:'werewolf-'+phase})));
      report.groupAddressing = await measured('large-group', () => checkLargeGroupAddressing(service!));
      report.passed = true;
      return;
    }
    if (process.env.WORLDLINEBOX_BOT_HANDOFF_ONLY === '1') {
      const store = service.store;
      const delegate = store.createCompanion({ name: '橘幼鲸', persona: '你是橘幼鲸，擅长核算钓鱼记录，认真完成交给你的任务。' });
      const inbox = store.openDirect(delegate.id);
      for (const direct of [false, true]) {
        await measured(direct ? 'delegate-delivers-to-user' : 'coordinator-delivers-to-user', async () => {
          const answer = direct ? '27' : '35';
          const request = direct ? '找橘幼鲸核算这次渔获：12 条加 15 条。让她算完自己私发给我。'
            : '找橘幼鲸核算这次渔获：18 条加 17 条。';
          const { eventId } = await send(request, undefined, conversationId, companionId, true);
          const source = store.getEvent(eventId)!;
          const deadline = Date.now() + 120000;
          while (Date.now() < deadline) {
            const route = store.taskTransaction(sql => sql.prepare('SELECT event_id FROM bot_peer_returns WHERE source_event_id=?').get(eventId)) as {event_id:string}|undefined;
            const task = route && store.getEvent(route.event_id);
            const delivered = store.messagesPage(direct ? inbox.id : conversationId).items.some(message => message.status === 'sent'
              && message.senderId === (direct ? delegate.id : companionId) && message.correlationId === source.correlationId && message.content.includes(answer));
            if (task?.status === 'done' && task.payload.responseDestination === (direct ? 'user-direct' : 'peer') && delivered) {
              if (!direct && store.messagesPage(inbox.id).items.some(message => message.correlationId === source.correlationId)) throw Error('UNEXPECTED_DIRECT_DELIVERY');
              return;
            }
            await pause(250);
          }
          throw Error('HANDOFF_DELIVERY_NOT_OBSERVED');
        });
      }
      await measured('nested-peer-report-returns-to-coordinator', async () => {
        const checker = store.createCompanion({ name:'复核员', persona:'你负责接收核算委托，认真计算，并把核验码和结果回报给委托你的伙伴。' });
        const { eventId } = await send('请你找橘幼鲸负责核算，由她亲自联系复核员，请复核员计算 168 加 145 并给出核验码“青贝”。复核员先交回橘幼鲸，橘幼鲸再交回你，最后由你把核验码和数字回复给我。', undefined, conversationId, companionId, true);
        const root = store.getEvent(eventId)!;
        const branch = (parent:string, recipient:string) => store.taskTransaction(sql => sql.prepare(`SELECT r.event_id,r.result_event_id FROM bot_peer_returns r
          JOIN bot_inbox i ON i.id=r.event_id WHERE r.source_event_id=? AND i.companion_id=?`).get(parent,recipient)) as {event_id:string;result_event_id:string|null}|undefined;
        const deadline = Date.now()+150000;
        while (Date.now()<deadline) {
          const middle=branch(eventId,delegate.id), leaf=middle && branch(middle.event_id,checker.id);
          if (middle?.result_event_id && leaf?.result_event_id) {
            const answers=[middle,leaf].map(route=>store.getMessage(store.getEvent(route.result_event_id!)!.replyMessageId));
            const final=store.messagesPage(conversationId).items.find(message=>message.senderId===companionId && message.correlationId===root.correlationId && message.status==='sent' && message.content.includes('313') && message.content.includes('青贝'));
            if (final && answers.every(message=>message?.status==='sent' && message.content.includes('313'))) {
              for (const id of [delegate.id,checker.id]) if (store.messagesPage(store.openDirect(id).id).items.some(message=>message.correlationId===root.correlationId)) throw Error('UNEXPECTED_DIRECT_DELIVERY');
              return;
            }
          }
          await pause(250);
        }
        throw Error('NESTED_HANDOFF_NOT_OBSERVED');
      });
      report.passed = true;
      return;
    }
    if (process.env.WORLDLINEBOX_BOT_SPECIALIST_ONLY === '1') {
      if (protocolMode) throw Error('REAL_MODEL_REQUIRED');
      const specialist = await measured('create-specialist', async () => {
        const [portrait] = await media.importFiles({ conversationId, paths:[path.join(project, 'public/companion-bot/builtins/huan-black/portrait.png')] });
        const reply = await send('帮我实际创建一位名叫「核尺员」的专业伙伴，职责是复核清单里的单位换算。请为它写一个能继续成长的初始设定和公开简介，填好外貌。用我随消息上传的这张图做头像，完整图片也存进形象设定，命名为「常规形象」。并发设为 3。', [portrait!.id]);
        const actor = service!.store.listCompanions().find(item => item.name === '核尺员');
        if (!actor || !toolsFor(reply.eventId).some(name => name.endsWith('companion_manage')) || !actor.persona.includes('单位')) throw Error('SPECIALIST_CREATION_FAILED');
        if (!actor.avatar?.startsWith('data:image/png;base64,') || actor.workerConcurrency !== 3) throw Error('SPECIALIST_PROFILE_INCOMPLETE');
        const { figures } = await service!.handle({type:'companion.figures.get', companionId:actor.id});
        if (!figures?.visual.trim() || !figures.summary.trim() || !figures.figures.some(item =>
          item.label === '常规形象' && item.image.startsWith('data:image/'))) throw Error('SPECIALIST_PUBLIC_FIGURE_INCOMPLETE');
        report.specialistProfile = { persona:actor.persona, summary:figures.summary, visual:figures.visual, labels:figures.figures.map(item => item.label) };
        return actor;
      });
      await measured('reframe-specialist-portrait', async () => {
        await send('核尺员的头像需要重新取景。用它已保存的原图，水平居中、垂直位置取 0.25、放大 1.6 倍。先生成圆形预览，再保存这个取景。');
        const state = await service!.handle({type:'companion.portrait.get', companionId:specialist.id});
        if (state.portrait?.crop.zoom !== 1.6 || state.portrait.crop.y !== 0.25 || service!.store.getCompanion(specialist.id)?.avatar === specialist.avatar)
          throw Error('SPECIALIST_REFRAMING_FAILED');
      });
      const revised = await measured('edit-specialist', async () => {
        const reply = await send('请编辑你刚创建的核尺员，在它的系统提示词中加入固定报告栏「复核依据」，请保留它的原职责。');
        const actor = service!.store.getCompanion(specialist.id);
        if (!actor?.persona.includes('复核依据') || !toolsFor(reply.eventId).some(name => name.endsWith('companion_manage'))) throw Error('SPECIALIST_EDIT_FAILED');
        await send('把核尺员的会面默认背景设置为静谧留白，开启视线跟随。');
        const result = await service!.handle({type:'companion.appearance', companionId:specialist.id});
        if (result.appearance?.scene !== 'plain' || !result.appearance.gazeEnabled) throw Error('SPECIALIST_APPEARANCE_NOT_APPLIED');
        return actor.persona;
      });
      const group = await service.handle({ type:'conversation.create', title:'单位核验', kind:'group', memberIds:[companionId, specialist.id], participationMode:'mentions' });
      if (!group.ok || !group.conversationId) throw Error('SPECIALIST_GROUP_CREATION_FAILED');
      const room = group.conversationId;
      const reply = await measured('group-delegation', () => send('@大肥鱼 请在这个群里把「卷尺读数2米，清单写20厘米」这个问题交给核尺员复核。请你取得它的结果再向我交付。', undefined, room));
      if (!toolsFor(reply.eventId).some(name => name.endsWith('message_peer'))) throw Error('GROUP_DELEGATION_NOT_SENT');
      await measured('group-result', async () => {
        const deadline = Date.now() + 150000;
        while (Date.now() < deadline) {
          const state = (await service!.handle({ type:'state', conversationId:room })).snapshot!;
          const result = state.messages.find(message => message.senderId === specialist.id && message.status === 'sent' && /200\s*(?:厘米|cm)/iu.test(message.content));
          const delivered = state.messages.find(message => message.senderId === companionId && message.status === 'sent' && /200\s*(?:厘米|cm)/iu.test(message.content));
          if (result && delivered && runs.get(result.eventId)?.system.includes(revised)) return;
          await pause(300);
        }
        throw Error('GROUP_RESULT_NOT_DELIVERED');
      });
      report.specialist = { createdByCompanion: true, uploadedAvatar: true, reframedSavedPortrait:true, workerConcurrency: 3, configuredAppearance: true, editedPromptInNativeSession: true, groupResultReturned: true };
      report.passed = true;
      return;
    }
    if (process.env.WORLDLINEBOX_BOT_PERSONA_ONLY === '1') {
      if (protocolMode) throw Error('REAL_MODEL_REQUIRED');
      const current = async () => {
        const result = await service!.handle({ type: 'companion.growth.list', companionId, filter: { view: 'current' } });
        if (!result.ok || !result.growth) throw Error('GROWTH_READ_FAILED');
        return result.growth.records;
      };
      await measured('song-preference', async () => {
        const reply = await send('请帮我记在你的日记里，我最喜欢的歌叫《晴空来信》。这是我个人的喜好。');
        await verifyInteractionDiary(reply, ['晴空来信']);
        if ((await current()).length) throw Error('PREFERENCE_BECAME_PERSONALITY');
      });
      const trait = await measured('methodology-change', async () => {
        const reply = await send('以后帮我在多个方案间做决定时，我希望你先找一个会推翻你首选方案的反例，再给结论。之前你总是先给结论。你愿意把这个调整当成今后一贯的判断方法吗？');
        const records = await current();
        const learned = records[0];
        if (!toolsFor(reply.eventId).some(name => name.endsWith('persona_grow')) || records.length !== 1 || !learned || !/反例|推翻|反证|证伪/u.test(learned.thought + learned.next))
          throw Error('GENERAL_METHOD_NOT_LEARNED');
        return learned;
      });
      await measured('apply-to-new-topic', async () => {
        const reply = await send('一起挑个活动场地吧。户外场地宽敞但下雨会湿，室内场地安静但座位少。你会怎么权衡？', undefined, conversationId, companionId, true);
        if (!runs.get(reply.eventId)?.system.includes(trait.thought)) throw Error('ACTIVE_METHOD_MISSING_FROM_NEW_TOPIC');
        report.applicationReply = reply.text;
      });
      report.personality = { preferenceInVcp: true, direction: trait.direction, thought: trait.thought, next: trait.next, newTopicReceivedTrait: true };
      report.passed = true;
      return;
    }
    const ordinary = await measured('ordinary-chat', () => send('我们周六观鸟在青鹭湾北岸集合，六点出发。'));
    const second = await measured('fresh-session', () => send('这是下一条独立消息，只回答“收到第二条”。', undefined, conversationId, companionId, true));
    const firstRun = runs.get(ordinary.eventId)!, secondRun = runs.get(second.eventId)!;
    if (firstRun.sessionId === secondRun.sessionId || firstRun.cwd !== secondRun.cwd || firstRun.laneId === secondRun.laneId) throw new Error('NATIVE_SESSION_ISOLATION_FAILED');
    if ([...runs.values()].some(run => run.tools.includes('dsh_task') || run.tools.includes('chat_send_file'))) throw new Error('LEGACY_TASK_OR_FILE_TOOL_EXPOSED');
    if (secondRun.prompt.includes('青鹭湾北岸')) throw new Error('ROUTER_TRANSCRIPT_REPLAYED');
    report.sessions = { distinctSessionIds: true, sameCompanionWorkspace: true, noRouterTranscript: true, legacyToolsAbsent: true, streamedEvents: firstRun.events.length + secondRun.events.length };
    async function verifyInteractionDiary(reply: Awaited<ReturnType<typeof send>>, expectedContent: string[]) {
      const room = service!.store.getConversation(conversationId)!;
      const scope = { companionId, conversationId, securityDomainId: room.securityDomainId };
      if (!toolsFor(reply.eventId).some(name => name.endsWith('memory_write'))) throw Error('LIVE_DIARY_TOOL_NOT_USED');
      const deadline = Date.now() + 180000;
      while (Date.now() < deadline) {
        const diary = (await memory!.list(scope)).find(note => note.sourceMessageIds?.includes(reply.sourceMessageId) && expectedContent.every(fragment => note.content.includes(fragment)));
        if (diary?.indexState === 'indexed') {
          if (!diary.sourceMessageIds.includes(reply.sourceMessageId) || !diary.sourceMessageIds.includes(reply.replyId)
            || !expectedContent.every(fragment => diary.content.includes(fragment))) throw new Error('INTERACTION_DIARY_PROVENANCE_INVALID');
          const note = await memory!.readNote(scope, { id: diary.id }) as { tags: string[] };
          if (!note.tags.length) throw Error('LIVE_DIARY_TAGS_MISSING');
          return { indexed: true, liveToolCallVerified: true, tagsVerified: true, sourceMessagesVerified: true, contentVerified: true };
        }
        await pause(300);
      }
      throw new Error('COMPLETED_INTERACTION_DIARY_NOT_INDEXED');
    }
    report.interactionDiary = await measured('completed-interaction-diary', () => verifyInteractionDiary(ordinary,
      ['青鹭湾北岸']));
    const passive = await measured('passive-recall-in-new-topic', () => send('周六看鸟在哪里集合？', undefined, conversationId, companionId, true));
    const passiveRun = runs.get(passive.eventId)!;
    if (!passiveRun.memoryContext?.includes('青鹭湾北岸') || !passive.text.includes('青鹭湾北岸')
      || toolsFor(passive.eventId).some(name => /(?:memory_(?:recall|search|note|list)|DeepMemo|TopicMemo|sessions_read)/i.test(name))) throw Error('AUTOMATIC_CONTEXT_NOT_DELIVERED');
    await measured('memory-write', async () => { const saved = await service!.handle({ type: 'memory.remember', conversationId, companionId,
      content: '开发验收事实：测试项目代号为青榆舟。只用于本次验收。' }); if (!saved.ok) throw new Error('MEMORY_WRITE_FAILED'); });
    await measured('memory-search', async () => {
      const deadline = Date.now() + 120000;
      while (Date.now() < deadline) { const found = await service!.handle({ type: 'memory.search', conversationId, companionId, query: '测试项目代号' });
        if (found.ok && JSON.stringify(found.memory).includes('青榆舟')) return; await pause(300); }
      throw new Error('MEMORY_FACT_NOT_RECALLED');
    });
    const recalled = await measured('native-memory-tool', () => send('请先调用 memory_search 查询测试项目代号，再依据真实检索结果告诉我代号。'));
    if (!recalled.text.includes('青榆舟') || !toolsFor(recalled.eventId).some(name => name.endsWith('memory_search'))) throw new Error('NATIVE_MEMORY_TOOL_NOT_USED');
    report.memory = { semanticRecall: true, nativeToolRecall: true, passiveEvidenceIncluded: true, newTopicWithoutSearchTool: true };
    if (protocolMode) {
      const inspect = async (messageId: string, traceQuery?: string) => {
        const answer = await service!.handle({ type: 'memory.graph', conversationId, companionId, messageId, traceQuery });
        const graph = answer.memory as BotMemoryGraph;
        if (!answer.ok || !graph?.recorded || !graph.toolsRecorded || !graph.nodes.length)
          throw Error('TURN_NOT_RECORDED ' + JSON.stringify([answer.ok, graph?.recorded, graph?.toolsRecorded, graph?.nodes?.map(n => n.kind)]));
        return graph;
      };
      await measured('message-memory-graph', async () => {
        const written = await inspect(ordinary.replyId);
        const injection = await inspect(passive.sourceMessageId);
        const search = await inspect(recalled.replyId);
        if (!written.edges.some(e => e.kind === 'written' && e.to.startsWith('n-')) ||
            !injection.edges.some(e => e.from === 'passive' && e.to.startsWith('n-')) ||
            !search.nodes.some(n => n.kind === 'tool' && n.title === '语义查询' &&
              search.edges.some(e => e.from === n.id && e.to.startsWith('n-'))))
          throw Error('MEMORY_GRAPH_MISSING ' + JSON.stringify([written, injection, search].map(g => g.nodes.map(n => n.kind))));
        report.messageGraph = { diary: true, receivedContext: true, tool: true };
      });
      await measured('automatic-memory-thread', async () => {
        if (passiveRun.memoryContext?.includes('记忆脉络（本会话')) throw Error('UNEXPECTED_THREAD_FOR_SINGLE_FACT');
        const saved = await service!.handle({ type: 'memory.remember', conversationId, companionId,
          content: '更正周六观鸟安排，集合地点改为青鹭湾东门，七点出发。', tags: ['青鹭湾', '观鸟', '集合地点'] });
        if (!saved.ok) throw Error('MEMORY_CORRECTION_WRITE_FAILED');
        const scope = { conversationId, companionId, securityDomainId: service!.store.getConversation(conversationId)!.securityDomainId };
        const deadline = Date.now() + 120000;
        while (!(await memory!.list(scope)).some(n => n.content.includes('青鹭湾东门') && n.indexState === 'indexed')) {
          if (Date.now() > deadline) throw Error('MEMORY_CORRECTION_NOT_INDEXED');
          await pause(300);
        }
        const reply = await send('青鹭湾观鸟的安排后来怎么改的？', undefined, conversationId, companionId, true);
        const memoryContext = runs.get(reply.eventId)?.memoryContext;
        if (!memoryContext?.includes('记忆脉络（本会话') || !reply.text.includes('后来改到东门')
          || toolsFor(reply.eventId).some(name => name.endsWith('memory_search'))) throw Error('AUTOMATIC_THREAD_NOT_DELIVERED');
        report.automaticThread = { twoVersions: true, deliveredToModel: true, noExplicitTool: true };
        const history = await inspect(reply.replyId);
        const comparison = await inspect(reply.sourceMessageId, '青鹭湾观鸟的安排后来怎么改的？');
        if (history.trace || history.edges.filter(e => e.from === 'thread').length < 2 ||
            comparison.edges.filter(e => e.from === 'trace').length < 2 ||
            !history.edges.every(e => comparison.edges.some(f => f.from === e.from && f.to === e.to && f.kind === e.kind)))
          throw Error('HISTORICAL_AND_PRESENT_MEMORY_GRAPH_INCOMPLETE');
        report.graphComparison = { historical: true, separateTrace: true };
      });
      await measured('native-river-suggestion', async () => {
        const request = { type: 'memory.riverFix' as const, conversationId, companionId };
        const saved = await service!.handle({ type: 'memory.remember', conversationId, companionId,
          content: '观鸟手记核实，青鹭湾又称霞屿，这两个名字指同一个观鸟点。观鸟小组沿湿地步道到达芦苇塘，用望远镜辨认候鸟。',
          tags: ['霞屿', '青鹭湾', '观鸟', '观鸟小组', '湿地步道', '芦苇塘', '望远镜', '候鸟'] });
        if (!saved.ok) throw Error('ALIAS_WRITE_FAILED');
        const scope = { conversationId, companionId, securityDomainId: service!.store.getConversation(conversationId)!.securityDomainId };
        const deadline = Date.now() + 120000;
        while (!(await memory!.list(scope)).some(n => n.content.includes('又称霞屿') && n.indexState === 'indexed')) {
          if (Date.now() > deadline) throw Error('ALIAS_NOT_INDEXED');
          await pause(300);
        }
        // Indexing a file and publishing the derived graph are separate
        // milestones. Wait for ordinary background training, never force it.
        for (;;) {
          const health = await memory!.riverFix(scope, { command: 'Status' });
          if (health.training?.compatible && health.training.nodes && health.training.status === 'completed') break;
          if (Date.now() > deadline || health.training?.status === 'failed') throw Error('ALIAS_GRAPH_NOT_TRAINED');
          await pause(1000);
        }
        const reply = await send('你又记错了霞屿的旧称，怎么总把它和青鹭湾当成两处？', undefined, conversationId, companionId, true);
        const calls = toolsFor(reply.eventId).filter(name => name.endsWith('memory_explore')).length;
        const { memory: result } = await service!.handle({ ...request, input: { command: 'Status' } });
        const status = result as RiverFixReport;
        if (!reply.text.includes('尚未生效') || calls < 2 || !status.suggestions?.some(item => item.text.includes('霞屿 → 青鹭湾'))
          || status.files?.length || status.activeCandidate) throw Error('NATIVE_SUGGESTION_MISSING calls=' + calls + ', count=' + status.suggestions?.length);
        report.riverSuggestion = { nativeDiagnostics: true, workbenchReceived: true, noDraftOrPublication: true };
        const graph = await inspect(reply.replyId);
        if (!graph.nodes.some(n => n.kind === 'suggestion' && n.status === 'pending') ||
            !graph.nodes.some(n => n.kind === 'tool' && n.title === '几何诊断')) throw Error('MISSING_RIVER_GRAPH_STEPS');
        // Exercise the separate UI approval path in this disposable profile.
        // No model tool may edit or activate a patch.
        const act = async (input: RiverFixInput) => {
          const answer = await service!.handle({ ...request, input });
          const result = answer.memory as RiverFixReport;
          if (!answer.ok || result?.command !== input.command) throw Error('WORKBENCH_' + input.command);
          return result;
        };
        const proposal = status.suggestions.find(item => item.text.includes('霞屿 → 青鹭湾'))!;
        await act({ command: 'Write', path: '观鸟.md', text: proposal.text });
        const staged = await act({ command: 'Refresh', fill: true });
        if (!staged.ready || !staged.candidate || staged.generation === undefined) throw Error('RIVER_PREVIEW_FAILED');
        const candidate = staged.candidate;
        const probe = await act({ command: 'Compare', candidate, query: proposal.query });
        if (!probe.canApply || !probe.checked?.includes('Probe') || !probe.checked.includes('Search')) throw Error('RIVER_COMPARE_FAILED');
        const active = await act({ command: 'Apply', candidate, generation: staged.generation, confirm: true });
        if (active.activeCandidate !== candidate || active.generation === undefined) throw Error('RIVER_APPLY_FAILED');
        const again = await service!.handle({ type:'memory.search', conversationId, companionId, query: proposal.query });
        if (!again.ok || !JSON.stringify(again.memory).includes('霞屿')) throw Error('RIVER_ALIAS_MISSING');
        await act({ command: 'Revoke', candidate, generation: active.generation, confirm: true });
        await act({ command: 'Dismiss', id: proposal.id });
        const final = await act({ command: 'Status' });
        if (final.activeCandidate || final.suggestions?.length) throw Error('RIVER_REVOKE_FAILED');
        report.reviewedSuggestion = { checked: probe.checked, explicitApproval: true, normalRecall: true,
          changedRanks: probe.hits?.filter(h => h.rank !== h.oldRank).length, revoked: true };
      });
    }
    if (!protocolMode && process.env.WORLDLINEBOX_BOT_MEMORY_ONLY !== '1') {
      const sticker = await measured('native-sticker', () => send('请查询真实表情列表，选一张开心的动图，用 chat_send_sticker 实际发给我。不要用文字冒充发图。'));
      if (!sticker.attachments.some(item => item.kind === 'sticker' && item.animated)) throw new Error('ACTUAL_ANIMATED_STICKER_MISSING');
      report.sticker = { published: true, animated: true, tools: toolsFor(sticker.eventId) };
      const inputFile = path.join(root, 'numbers.txt'); await writeFile(inputFile, '3,5,8\n');
      const ids = (await media.importFiles({ conversationId, paths: [inputFile] })).map(ref => ref.id);
      const files = await measured('native-file-task', () => send('直接使用原生文件工具完成：读取本消息 numbers.txt 附件，把其中数字之和写入当前工作区 sum-proof.txt，只写数字。另建 cedar-proof.txt，内容严格为 WLB_SUPER_AGENT_OK。实际读取两个输出核验后，用原生 present_files 一次交付两个文件。', ids));
      const workspace = runs.get(files.eventId)!.cwd;
      if ((await readFile(path.join(workspace, 'sum-proof.txt'), 'utf8')).trim() !== '16' || (await readFile(path.join(workspace, 'cedar-proof.txt'), 'utf8')).trim() !== 'WLB_SUPER_AGENT_OK') throw new Error('REAL_FILE_CONTENT_INVALID');
      if (!toolsFor(files.eventId).some(name => name === 'present' || name.endsWith('present_files'))) throw new Error('NATIVE_PRESENT_FILES_NOT_CALLED');
      if (!files.attachments.some(ref => ref.name === 'cedar-proof.txt') || !files.attachments.some(ref => ref.name === 'sum-proof.txt')) throw new Error('NATIVE_FILE_NOT_PUBLISHED_TO_CHAT');
      for (const ref of files.attachments) {
        const local = await media.getForAgent(conversationId, ref.id), bytes = await readFile(local.path);
        if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256) throw new Error('DELIVERED_FILE_HASH_INVALID');
      }
      report.files = { inputRead: true, outputBytesVerified: true, presentFiles: true, delivered: files.attachments.map(ref => ref.name), tools: toolsFor(files.eventId) };
      report.fileInteractionDiary = await measured('native-delivery-diary', () => verifyInteractionDiary(files, ['cedar-proof.txt']));
      const complex = await measured('native-subagent-task', () => send('请使用当前可用的 sessions_spawn 工具创建原生子会话，子会话用真实代码计算1到12的平方和并写入 child-audit.json，结构为 {"sumSquares":650}。等候子会话完成，再由你读取该文件核验，最后只回复数值650。不创建旧版任务中心任务。'));
      if (!toolsFor(complex.eventId).some(name => name.endsWith('sessions_spawn')) || JSON.parse(await readFile(path.join(workspace, 'child-audit.json'), 'utf8')).sumSquares !== 650) throw new Error('REAL_NATIVE_SUBAGENT_NOT_VERIFIED');
      report.subagent = { nativeSpawn: true, artifactVerified: true, tools: toolsFor(complex.eventId) };
      const fileSessionId = runs.get(files.eventId)!.sessionId;
      const history = await measured('cross-session-recall', () => send('请先用 sessions_list 根据标题和消息预览，找到本次读取 numbers.txt 并交付 sum-proof.txt、cedar-proof.txt 的历史原生会话，再仅用 sessions_read 读取它的消息，核实 cedar-proof.txt 的内容。沿分页继续，最后只告诉我已核实的文件内容。本次只测试自然查找历史会话，不调用 shell、read 或其他文件工具。'));
      const historyRun = runs.get(history.eventId)!;
      const listCalls = new Set(historyRun.events.filter(event => event.type === 'tool_call' && event.toolName?.endsWith('sessions_list')).map(event => event.callId));
      const successfulLists = historyRun.events.filter(event => event.type === 'tool_result' && listCalls.has(event.callId) && event.summary === '工具执行完成');
      const readCalls = new Set(historyRun.events.filter(event => event.type === 'tool_call' && event.toolName?.endsWith('sessions_read')).map(event => event.callId));
      const successfulReads = historyRun.events.filter(event => event.type === 'tool_result' && readCalls.has(event.callId) && event.summary === '工具执行完成');
      if (!successfulLists.some(event => event.text?.includes(fileSessionId)) || !history.text.includes('WLB_SUPER_AGENT_OK')
        || !successfulReads.some(event => event.text?.includes('WLB_SUPER_AGENT_OK'))) throw new Error('CROSS_SESSION_READ_NOT_VERIFIED');
      report.crossSession = { explicitNativeRead: true, textVerified: true, tools: toolsFor(history.eventId) };
      const group = await service.handle({ type: 'conversation.create', title: '原生伙伴群验收', kind: 'group', memberIds: [companionId, 'gpt'], participationMode: 'mentions' });
      if (!group.ok || !group.conversationId) throw new Error('GROUP_CREATION_FAILED');
      const groupReply = await measured('group-chat', () => send('@大肥鱼 请只回答“群聊已连接”，不要联系其他伙伴。', undefined, group.conversationId));
      if (!groupReply.text.includes('群聊已连接')) throw new Error('GROUP_REPLY_MISSING');
      const peer = await measured('companion-private-chat', () => send('请用 companion_contact 联系 GPT，destination 选 peer，消息内容为“这是一条原生DSH伙伴私聊验收，请只回复：伙伴私聊已连接。不要继续发起联系。”只做这一次发送。'));
      if (!toolsFor(peer.eventId).some(name => name.endsWith('companion_contact'))) throw new Error('COMPANION_CONTACT_NOT_CALLED');
      const deadline = Date.now() + 180000; let peerVerified = false;
      while (Date.now() < deadline) {
        const state = (await service.handle({ type: 'state' })).snapshot!;
        for (const room of state.conversations.filter(room => room.kind === 'peer')) {
          const state = (await service.handle({ type: 'state', conversationId: room.id })).snapshot!;
          if (state.messages.some(message => message.senderId === 'gpt' && message.status === 'sent' && message.content.includes('伙伴私聊已连接'))) peerVerified = true;
          if (state.messages.some(message => message.content.includes('青榆舟'))) throw new Error('PRIVATE_MEMORY_LEAKED_TO_PEER');
        }
        if (peerVerified) break; await pause(250);
      }
      if (!peerVerified) throw new Error('COMPANION_PRIVATE_REPLY_NOT_OBSERVED');
      report.social = { groupReplyVerified: true, peerReplyVerified: true, privateMemoryAbsent: true };
    }
    report.nativeTools = [...new Set([...runs.values()].flatMap(run => run.events.filter(event => event.toolName).map(event => event.toolName)))];
    report.nativeRuns = [...runs].map(([eventId, run]) => ({ eventId, sessionId: run.sessionId, workspace: path.basename(run.cwd), tools: toolsFor(eventId), events: run.events.length }));
    report.passed = true;
  } catch (error) { report.failedStage = stage; report.failure = { name: !hostedGame && error instanceof Error ? error.name : 'Error', message: safeError(error) };
    if (hostedGame) return;
    report.lastNative = [...runs].filter(([eventId]) => eventId.startsWith('event-')).slice(-2).map(([eventId, run]) => ({ eventId, deliveryError: deliveryErrors.get(eventId),
      tools: run.events.filter(event => event.toolName || event.type === 'tool_result').map(event => ({ type: event.type, name: event.toolName,
        callId: event.callId, summary: safeError(event.summary ?? ''), text: safeError(event.text ?? '').slice(0, 2000) })), events: run.events.length }));
  } finally {
    await service?.shutdown().catch(error => errors.push({ stage: 'shutdown', name: 'Error', message: safeError(error) }));
    await memory?.close().catch(() => undefined); await native?.close().catch(() => undefined); await gateway.close(); await embedding.close(); await protocolModel?.close();
    if (process.env.WORLDLINEBOX_BOT_NETWORK_ONLY === '1') await closeApplicationNetwork();
    if (protocolModel) report.protocolFixture = protocolModel.counters;
    await writeFile(path.join(root, 'result.json'), JSON.stringify(report, null, 2)); process.send?.(report); app.exit(report.passed ? 0 : 1);
  }
}).catch(error => { process.send?.({ kind: 'bot-real-result', passed: false, failedStage: 'electron-ready', error: safeError(error) }); app.exit(1); });
