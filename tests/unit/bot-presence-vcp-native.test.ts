import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';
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

it.skipIf(!runtime || !existsSync(nodePath) || !existsSync(path.join(packageRoot, 'lib/client.cjs')) || !existsSync(path.join(bundleDirectory, 'manifest.json')))(
  'resumes a partial capture and writes a persona-authored Private VCP DailyNote for its observation day through the installed DSH Host', async () => {
    const host = await createBotNativeHost(runtime!);
    const requests: Array<{ messages: Array<{ role: string; content: unknown }>; tools: Array<{ function: { name: string } }> }> = [];
    const previousEntry = '上次做蓝色手工纸时，我们把那张试样叫作蓝雀。';
    const question = '今天再看看我们那张蓝色手工纸试样，记得名字吗？';
    const rawSpeech = '临时电脑音轨原句 WLB-audio-only-7f982c2263';
    let spokenId: string;
    const paragraph = '昨天我留意到一页蓝色的纸，想起自己收集过的手工纸纹。';
    const thought='判断材质前，我会先比较它在不同光线下的纹理。';
    const reflection={act:'form',direction:'methodology',baseline:'我曾经只欣赏规则的图案。',thought,reason:'画面让我停下来细看。',next:'下次看看光线怎样改变纹理。',quote:'蓝色的纸'};
    let studyNote:string|undefined,studyDispatched=false,guideDispatched=false;
    const chatThought='评价作品时，我先比较侧光和正面光下的细节再下结论。';
    const provider = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(input);
      const chat=!!studyNote && JSON.stringify(input.messages).includes('重看蓝纸的小实验');
      const review = JSON.stringify(input.messages).includes('你是人格变化审核员');
      const tools = requests.at(-1)!.tools?.map(tool => tool.function.name) ?? [];
      const study=chat && !review && !studyDispatched && tools.includes('persona_grow');
      const guide=chat && !review && !study && !studyDispatched && !guideDispatched && tools.includes('companion_guide');
      if(guide) guideDispatched=true;
      if(study) studyDispatched=true;
      const call = guide ? {id:'study-guide',name:'companion_guide',args:{topic:'growth'}}
        : study ? {id:'study-note',name:'persona_grow',args:{act:'form',direction:'aspiration',baseline:'我原本观察一眼就下结论。',thought:chatThought,
        reason:'再次读到自己的观察。',next:'换个角度观察。',quote:'蓝色的纸',noteId:studyNote}}
        : requests.length === 1 ? { id: 'read-observation', name: 'presence_records', args: { operation: 'read', ids: [spokenId] } }
        : requests.length === 2 ? { id: 'lookup-paper', name: 'memory_search', args: { query: '蓝色手工纸试样叫什么？' } } : undefined;
      const delta = call ? { tool_calls: [{ index: 0, id: call.id, type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args) } }] } : { content: review ? 'trait' : chat ? '我想换个角度看看。' : paragraph + '\n[[成长]]' + JSON.stringify(reflection) };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n'
        + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    });
    provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw Error('Missing test provider');
    const encoder = new GlobalEmbeddingService({ userDataPath: host.root, bundleDirectory,
      koffiPath: createRequire(path.resolve('package.json')).resolve('koffi'), devicePreference: () => ({ backend: 'cpu' }) });
    const gateway = new VcpEmbeddingGateway(encoder);
    const memoryRoot = path.join(host.root, 'memory');
    const diagnostics: string[] = [];
    let service: BotService | undefined;
    try {
      const client = await host.instances.ensureHost(host.instance.id);
      const open = () => {
        const memory = new BotMemoryService({ root: memoryRoot, runtime: async () => ({ packageRoot, nodePath }),
          embedding: async () => { const profile = await encoder.resolveProfile(); return gateway.configuration(profile.selectionId, profile); } });
        const brain = new BotDshBrain({ getHost: async () => ({ client }) });
        const app = new BotService({ root: path.join(host.root, 'bot'), brain, memory, prewarmMemory: false,
          onEvent: () => undefined, report: error => diagnostics.push(String(error)),
          model: () => ({ apiFormat: 'openai_chat', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port, model: 'local-protocol', imageSupport: 'supported' }) });
        return { app, memory };
      };
      const initial = open(); service = initial.app;
      await service.handle({ type: 'state' });
      const persona = '我喜欢收集手工纸纹。';
      service.store.createCompanion({ id: 'paper-diarist', name: '纸鸢', persona });
      const privateRoom = service.store.openDirect('paper-diarist');
      const scope = service.presenceLearningScope(privateRoom.id);
      const observed = new Date();
      observed.setDate(observed.getDate() - 1); observed.setHours(23, 55, 0, 0);
      const date = [observed.getFullYear(), String(observed.getMonth() + 1).padStart(2, '0'), String(observed.getDate()).padStart(2, '0')].join('-');
      expect(await initial.memory.remember(scope, { sourceEventId: 'paper-source', content: previousEntry,
        tags: '手工纸,纸纹,蓝雀', waitForIndex: true, indexTimeoutMs: 30000 })).toMatchObject({ indexed: 1 });
      const jpeg = await sharp({ create: { width: 48, height: 24, channels: 3, background: '#5067aa' } }).jpeg().toBuffer();
      const target = service.dailyPresenceTarget(privateRoom.id);
      vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(observed);
      const disconnect = target.observeMessages!();
      try {
        await target.save(jpeg, observed.getTime(), observed.getTime());
        await service.presenceLearningStore.enqueueClip(scope, Buffer.alloc(128, 7), observed.getTime(), observed.getTime() + 1000);
        const clip = service.presenceLearningStore.claimClip()!;
        await service.presenceLearningStore.finishClip(clip, { status: 'ready', segments: [{ startSeconds: 0.1, endSeconds: 0.8, text: rawSpeech }] });
        vi.setSystemTime(observed.getTime() + 30_000);
        spokenId = service.store.enqueue({ conversationId: privateRoom.id, senderId: 'user', content: question }).message.id;
        const received = service.store.claim({ workerId: 'yesterday' })!;
        service.store.settle({ eventId: received.event.id, leaseToken: received.leaseToken, status: 'done', content: '让我找找。' });
      } finally { disconnect(); vi.useRealTimers(); }
      await service.shutdown();
      const reopened = open(); service = reopened.app;
      await vi.waitFor(() => {
        // The CPU encoder may still be warming up at the first VCP index check.
        // Make that persisted receipt check due without waiting five real minutes.
        reopened.app.store.taskTransaction(sql => sql.prepare(
          "UPDATE bot_presence_batches SET next_due=0 WHERE kind='batch' AND state='pending' AND draft IS NOT NULL AND next_due>0").run());
        expect(reopened.app.presenceLearningStore.history(scope)[0]?.learnedAt, diagnostics.join('\n')).toEqual(expect.any(Number));
      }, { timeout: 90000, interval: 250 });
      const audience = { conversationId: privateRoom.id, companionId: scope.companionId };
      const catalog = (await service.handle({ type: 'memory.catalog', ...audience, tag: '时段观察' })).memory as { items: { id: string }[] };
      expect(catalog.items).toHaveLength(1);
      const id = catalog.items[0]!.id;
      expect(await reopened.memory.readNote(scope, { id })).toMatchObject({ content: expect.stringContaining(paragraph), tags: expect.arrayContaining(['时段观察']) });
      const note = (await reopened.memory.list(scope)).find(item => item.id === id)!;
      expect(note).toMatchObject({ indexState: 'indexed', sourceEventId: expect.any(String) });
      const growth = () => service!.store.growth.page(scope.companionId);
      expect(growth().current).toContain(thought);
      expect(growth().records).toMatchObject([{source:id,thought}]);
      expect(await reopened.memory.readNote(scope,{id})).not.toMatchObject({content:expect.stringContaining('[[成长]]')});
      const files = (await readdir(memoryRoot, { recursive: true })).filter(entry =>
        entry.split(path.sep).includes('dailynote') && path.basename(entry).startsWith(date) && entry.endsWith(id + '.txt'));
      expect(files).toHaveLength(1);
      expect(await readFile(path.join(memoryRoot, files[0]!), 'utf8')).toContain(paragraph);
      const wire = JSON.stringify(requests[0]?.messages);
      const system = requests[0]!.messages.filter(message => message.role === 'system');
      expect(JSON.stringify(system)).toContain('你是世界线盒子的伙伴 纸鸢。');
      expect(JSON.stringify(system)).toContain(persona);
      expect(wire).toContain('data:image/jpeg;base64,');
      expect(wire).toContain(rawSpeech);
      expect(wire).toContain(question);
      expect(requests[0]!.tools.map(tool => tool.function.name)).toEqual(expect.arrayContaining(['presence_records', 'memory_search', 'memory_recall_details']));
      const record = requests[1]?.messages.find(message => message.role === 'tool');
      expect(JSON.stringify(record?.content)).toContain(question);
      const recalled = requests[2]?.messages.findLast(message => message.role === 'tool');
      expect(JSON.stringify(recalled?.content)).toContain('蓝雀');
      const visualSteps = requests.filter(call => JSON.stringify(call.messages).includes('data:image/jpeg;base64,'));
      expect(visualSteps).toHaveLength(3); // One diary turn, with two chosen tool calls.
      // Search the isolated VCP workspace itself, including session history, pending
      // preparations, sqlite pages and their WAL. The original lives only in the observation journal.
      const transcript = reopened.app.presenceLearningStore.transcripts(scope, date).items;
      expect(transcript.map(row => row.text)).toContain(rawSpeech);
      const allFiles = await readdir(memoryRoot, { recursive: true, withFileTypes: true });
      const leaks: string[] = [];
      for (const item of allFiles) {
        if (!item.isFile() || !/\.(?:sqlite(?:3)?|db)(?:-wal)?$|\.(?:jsonl?|txt|md)$/iu.test(item.name)) continue;
        const file = path.join(item.parentPath, item.name);
        if ((await readFile(file)).includes(Buffer.from(rawSpeech))) leaks.push(path.relative(memoryRoot, file));
      }
      expect(leaks).toEqual([]);
      const list = () => reopened.app.handle({ type: 'presence.learning.diaries', day: date, ...audience });
      expect((await list()).memory).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id, sourceEventId: note.sourceEventId, content: expect.stringContaining(paragraph) })]) });
      studyNote=id;
      const chatTurn=await reopened.app.handle({type:'message.send',conversationId:privateRoom.id,content:'重看蓝纸的小实验',requestId:'test-growth-note'});
      await vi.waitFor(()=>expect(reopened.app.store.getMessage(chatTurn.replyMessageIds![0]!)?.status).toBe('sent'),{timeout:35000});
      expect(studyDispatched).toBe(true);
      const chatRequests=requests.filter(request=>JSON.stringify(request.messages).includes('重看蓝纸的小实验'));
      expect(chatRequests.some(request=>request.messages.some(message=>message.role==='system' && JSON.stringify(message.content).includes(thought)))).toBe(true);
      expect(growth().records[0],JSON.stringify(requests.at(-1)?.messages).slice(-1500)).toMatchObject({thought:chatThought,source:id});
      const originalSource=await reopened.app.handle({type:'companion.growth.source',companionId:scope.companionId,path:growth().path!.id,record:growth().records[0]!.id});
      expect(originalSource.growthSource).toMatchObject({kind:'diary',text:expect.stringContaining(paragraph)});
      const edited = '我重新核对了纸色，记下的是浅靛色的手工纸。';
      const updated = await reopened.app.handle({ type: 'memory.update', ...audience, id, content: edited, expectedChecksum: note.checksum!, tags: ['陪伴手记','时段观察'] });
      expect(updated.memory).toMatchObject({ id, state: 'indexed' });
      expect((await list()).memory).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id, content: edited })]) });
      const withdrawn = await reopened.app.handle({ type: 'memory.forget', ...audience, id });
      expect(withdrawn.memory).toMatchObject({ id, forgotten: true });
      expect(growth().records[0]).toMatchObject({withdrawn:true,thought:''});
      expect((await list()).memory).not.toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ id })]) });
    } finally {
      try { await service?.shutdown(); await gateway.close(); await encoder.close(); }
      finally { provider.closeAllConnections(); await new Promise<void>(done => provider.close(() => done())); await host.close(); }
    }
  }, 180000);
