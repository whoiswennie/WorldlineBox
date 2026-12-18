import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService } from '../../src/main/companion-bot/memory-service';
import { BotService } from '../../src/main/companion-bot/service';
import { GlobalEmbeddingService } from '../../src/main/embedding-global-service';
import { VcpEmbeddingGateway } from '../../src/main/vcp-embedding-gateway';
import { createBotNativeHost } from '../fixtures/bot-native-host';

const runtime = process.env.WORLDLINEBOX_BOT_DSH_PROGRAM;
const nodePath = process.env.WORLDLINEBOX_BOT_NODE ?? path.resolve('resources/portable-tools/win32-x64/node/node.exe');
const packageRoot = path.resolve('.tools/bot-memory-release/vcp-memory');
const bundleDirectory = path.resolve('resources/embedding-models');
const ready = runtime && existsSync(nodePath) && existsSync(path.join(packageRoot, 'lib/client.cjs'))
  && existsSync(path.join(bundleDirectory, 'runtime-cpu/llama-server.exe'));

it.skipIf(!ready)('indexes real chat and schedule results without a desktop session, then dreams from that VCP note', async () => {
  const host = await createBotNativeHost(runtime!);
  const companionId = 'diarist', persona = '我在湿地边守着一间小画室。';
  const chat = '我给昨晚的观鸟图册取名叫《月白》，你觉得怎么样？';
  const responseText = '我喜欢这个名字，它让我想起苇叶背后的月亮。';
  const task = '把白鹭起飞的速写整理成一组。', result = '整理好了，三幅白鹭速写排在一起。';
  const diary = '我很喜欢对方给图册起的名字《月白》。排好三张速写的时候，我想让白鹭从纸上飞起来。';
  const secret = '另一个会话的白鹭图册里有一张铜色灯塔的照片。';
  const dream = '梦里，我在湿地上摊开图册，月色里飞出了三只白鹭。';
  const diaryWires: Array<{ prompt: string; tools: number }> = [], dreams: string[] = [];
  let retract: {conversationId:string; messageId:string} | undefined;
  let guideSent = false, retractionSent = false;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const wire = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const prompt = JSON.stringify(wire.messages);
    let content = responseText;
    let call: {name:string; args:object} | undefined;
    if (retract && prompt.includes('删除消息 ' + retract.messageId)) {
      if (!guideSent) {
        call = { name: 'companion_guide', args: {topic:'social'} }; guideSent = true;
      } else if (!retractionSent) {
        call = { name: 'chat_retract_message', args: retract }; retractionSent = true;
      } else content = '此回复发出后撤回。';
    } else if (prompt.includes('来自VCP-Agent灵魂系统的回响')) {
      dreams.push(prompt); content = dream;
    } else if (prompt.includes('为自己写一篇简短的第一人称手记')) {
      diaryWires.push({ prompt, tools: wire.tools?.length ?? 0 }); content = diary;
    } else if (prompt.includes(task)) content = result;
    else if (prompt.includes('你独自在回顾最近几次相处')) content = 'KEEP';
    const delta = call ? { tool_calls: [{ index: 0, id: 'test-' + call.name, type: 'function',
      function: { name:call.name, arguments:JSON.stringify(call.args) } }] } : {content};
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n'
      + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
  });
  const encoder = new GlobalEmbeddingService({ userDataPath: host.root, bundleDirectory,
    koffiPath: createRequire(path.resolve('package.json')).resolve('koffi'), devicePreference: () => ({ backend: 'cpu' }) });
  const gateway = new VcpEmbeddingGateway(encoder);
  let service: BotService | undefined;
  const diagnostics: string[] = [];
  const realNow = Date.now.bind(Date), clock = vi.spyOn(Date, 'now');
  try {
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing local provider');
    const client = await host.instances.ensureHost(host.instance.id);
    const memory = new BotMemoryService({ root: path.join(host.root, 'vcp'), runtime: async () => ({ nodePath, packageRoot }),
      embedding: async () => { const profile = await encoder.resolveProfile(); return gateway.configuration(profile.selectionId, profile); } });
    const brain = new BotDshBrain({ getHost: async () => ({ client }) });
    const app = service = new BotService({ root: path.join(host.root, 'companion'), memory, brain, prewarmMemory: false,
      onEvent: () => undefined, report: error => diagnostics.push(String(error)),
      model: () => ({ apiFormat: 'openai_chat', model: 'local-protocol', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port }) });
    await app.handle({ type: 'state' });
    app.store.createCompanion({ id: companionId, name: '岸', persona });
    const room = app.store.openDirect(companionId);
    const scope = { companionId, conversationId: room.id, securityDomainId: room.securityDomainId };
    app.store.createCompanion({ id: 'friend', name: '群友', persona: '我喜欢看海。' });
    const group = app.store.createGroup({ title: '画室', memberIds: [companionId, 'friend'] });
    await app.handle({ type:'memory.maintenance.settings.update', companionId, conversationId:group.id, settings:{ enabled:false } });
    await memory.remember({ companionId, conversationId: group.id, securityDomainId: group.securityDomainId },
      { sourceEventId: 'elsewhere', content: secret, tags: '白鹭', waitForIndex: true, indexTimeoutMs: 30000 });

    const turn = await app.handle({ type: 'message.send', conversationId: room.id, content: chat, requestId: 'name-album' });
    const reply = turn.replyMessageIds![0]!;
    await vi.waitFor(() => {
      const answer = app.store.eventForReply(reply);
      expect(answer?.status, answer?.error ?? diagnostics.join('\n')).toBe('done');
      expect(app.store.getMessage(reply)?.content).toContain(responseText);
    }, { timeout: 60000, interval: 200 });
    await app.handle({ type: 'companion.schedule', companionId, command: { operation: 'settings', enabled: true } });
    await app.handle({ type: 'companion.schedule', companionId, command: { operation: 'save',
      draft: { enabled: true, title: '整理速写', prompt: task, recurrence: { kind: 'once', minutes: 1 } } } });
    expect(app['schedules'].tick(Date.now() + 61000)).toMatchObject({kind: 'queued', room: room.id});
    app['scheduler'].wake();
    await vi.waitFor(() => {
      const last = app['schedules'].manage(companionId, {operation: 'list'}).items[0]!.lastRun;
      expect(last?.status, diagnostics.join('\n')).toBe('done');
    }, { timeout: 60000, interval: 200 });
    expect(diaryWires).toHaveLength(0);
    const rows = () => app.store.taskTransaction(sql => sql.prepare(
      'SELECT id,status,day FROM bot_experience_journals WHERE conversation_id=?').all(room.id)) as Array<{id:string;status:string;day:string}>;
    const journal = app['experienceJournal'];
    let now = Date.now() + 31 * 60000;
    await vi.waitFor(async () => {
      if (!journal.busy(companionId) && !memory.isBusy(scope)) {
        journal.poll(now); now += 61 * 60000;
        await journal['active']?.finished;
      }
      expect(rows(), diagnostics.join('\n')).toMatchObject([{ status: 'indexed' }]);
    }, { timeout: 60000, interval: 500 });
    expect(diaryWires).toHaveLength(1);
    expect(diaryWires[0]!.tools).toBe(0);
    for (const text of [persona, chat, responseText, result, '日程 · 整理速写']) expect(diaryWires[0]!.prompt).toContain(text);
    for (const role of ['self', 'user', 'schedule']) {
      expect(diaryWires[0]!.prompt).toContain(JSON.stringify('"speakerRole":"' + role + '"').slice(1,-1));
    }
    expect(diaryWires[0]!.prompt).not.toContain(secret);
    const notes = await memory.list(scope);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ content: diary, indexState: 'indexed', sourceEventId: rows()[0]!.id });
    const saved = rows()[0]!;
    expect(await memory.rememberReceipt(scope, { content: diary, sourceEventId: saved.id, diaryDate: saved.day }))
      .toMatchObject({ found:true, receipt: { indexed:true } });
    const calendar = () => app.presenceLearningStore.experienceDays(scope);
    expect(calendar()).toMatchObject([{day:saved.day, messages:3, scheduleEvents:1, journals:1}]);
    const timeline = await app.handle({type:'presence.learning.observations',conversationId:room.id,companionId:scope.companionId,
      day:saved.day,experiences:true,filter:'journal'});
    const link = timeline.presenceObservations?.items[0];
    expect(link).toMatchObject({kind:'journal',noteId:notes[0]!.id,conversationId:room.id});
    expect(JSON.stringify(timeline.presenceObservations)).not.toContain(diary);
    const opened = await app.handle({type:'memory.note',conversationId:room.id,companionId:scope.companionId,id:link!.noteId!});
    expect(opened.memory).toMatchObject({content:diary,checksum:expect.stringMatching(/^[a-f0-9]{32}$/u)});
    const changed = app.store.taskTransaction(sql => sql.prepare('SELECT dirty FROM bot_maintenance_settings WHERE json_extract(scope_json,\'$.conversationId\')=?').get(room.id));
    expect(changed).toMatchObject({dirty: 1});

    // Advance only the idle clock. The real maintenance scheduler, selector,
    // VCP source check and DSH dream generation must all run.
    const morning = new Date(); morning.setDate(morning.getDate() + 1); morning.setHours(9,0,0,0);
    const offset = morning.getTime() - realNow();
    clock.mockImplementation(() => realNow() + offset);
    const maintenance = app['memoryMaintenance'].journal;
    await vi.waitFor(() => {
      const job = maintenance.list(scope).items[0];
      expect(job, diagnostics.join('\n')).toMatchObject({kind:'dream', trigger:'idle', status:'completed', narrative:dream});
    }, {timeout:60000, interval:250});
    expect(dreams).toHaveLength(1);
    for (const text of [diary, notes[0]!.id, persona]) expect(dreams[0]).toContain(text);
    expect(dreams[0]).not.toContain(secret);
    expect(diaryWires).toHaveLength(1);
    expect(await memory.list(scope)).toHaveLength(1);

    // A withdrawn answer must take the derived diary with it. The original
    // question and other audiences continue to be available.
    await app.handle({type:'app.connect',conversationId:room.id,appId:'box'});
    retract = {conversationId:room.id, messageId:reply};
    const command = await app.handle({ type:'message.send', conversationId:room.id,
      requestId:'retract-answer', content:'删除消息 ' + reply });
    await vi.waitFor(async () => {
      const settled = app.store.eventForReply(command.replyMessageIds![0]!);
      expect(settled?.status, settled?.error ?? diagnostics.join('\n')).toBe('done');
      expect(app.store.getMessage(reply)).toMatchObject({status:'cancelled',content:''});
      expect(rows()).toMatchObject([{status:'withdrawn'}]);
      expect(await memory.list(scope)).toHaveLength(0);
    }, {timeout:30000, interval:250});
    expect(app.store.getMessage(turn.messageId!)?.content).toBe(chat);
    expect(calendar().every(entry => entry.journals === 0)).toBe(true);
    expect(await memory.list({ companionId, conversationId: group.id, securityDomainId: group.securityDomainId }))
      .toMatchObject([{content: secret}]);
    // The local owner's private workspace can read the other journals. The
    // direct chat's actual recall domain must still be empty.
    const peer=app.store.openPeer(companionId,'friend');
    const privateEntry='回到画室，群友给了我一张写着潮汐时间的纸。';
    await memory.remember({companionId,conversationId:peer.id,securityDomainId:peer.securityDomainId},
      {sourceEventId:'peer-confirmed',content:privateEntry,tags:'水彩',waitForIndex:true,indexTimeoutMs:30000});
    const catalogRequest={type:'memory.catalog' as const,companionId,conversationId:room.id,allConversations:true};
    const combined=await app.handle(catalogRequest);
    expect(combined.memory).toMatchObject({total:2,unavailableCount:0});
    const peerCatalog=await app.handle({...catalogRequest,sourceConversationId:peer.id});
    const peerNote=(peerCatalog.memory as {items:{id:string}[]}).items[0]!;
    expect(peerCatalog.memory).toMatchObject({total:1,items:[{conversationId:peer.id,content:privateEntry}]});
    const read=await app.handle({type:'memory.note',companionId,conversationId:room.id,sourceConversationId:peer.id,id:peerNote.id});
    expect(read.memory).toMatchObject({content:privateEntry,conversationId:peer.id});
    expect(await memory.list(scope)).toHaveLength(0);
  } finally {
    try {
      try { await service?.shutdown(); }
      finally { try { await gateway.close(); } finally { await encoder.close(); } }
    }
    finally {
      clock.mockRestore(); server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
      await host.close();
      expect(existsSync(host.root)).toBe(false);
    }
  }
}, 240000);
