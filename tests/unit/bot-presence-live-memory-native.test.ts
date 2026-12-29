import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService } from '../../src/main/companion-bot/memory-service';
import { PresenceArchive } from '../../src/main/companion-bot/presence-archive';
import { BotService } from '../../src/main/companion-bot/service';
import { GlobalEmbeddingService } from '../../src/main/embedding-global-service';
import { VcpEmbeddingGateway } from '../../src/main/vcp-embedding-gateway';
import { createBotNativeHost } from '../fixtures/bot-native-host';

const program = process.env.WORLDLINEBOX_BOT_DSH_PROGRAM;
const nodePath = process.env.WORLDLINEBOX_BOT_NODE ?? path.resolve('resources/portable-tools/win32-x64/node/node.exe');
const packageRoot = path.resolve('.tools/bot-memory-release/vcp-memory');
const bundleDirectory = path.resolve('resources/embedding-models');

it.skipIf(!program || !existsSync(nodePath) || !existsSync(path.join(packageRoot, 'lib/client.cjs')) || !existsSync(path.join(bundleDirectory, 'manifest.json')))(
  'records a fresh native meeting, presents speech and recalls private diaries from both the video and pet surfaces', async () => {
    const host = await createBotNativeHost(program!);
    type Turn = 'chat' | 'speech' | 'call' | 'pet';
    type Wire = { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
    const requests: Record<Turn, Wire[]> = { chat: [], speech: [], call: [], pet: [] };
    let turn: Turn = 'chat';
    let expression: string | undefined;
    const provider = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Wire;
      const guide = turn === 'speech' && !requests.speech.length;
      const useTool = turn === 'speech' ? requests.speech.length < 2 : turn !== 'chat' && !requests[turn].length;
      requests[turn].push(payload);
      const tool = guide ? { name: 'companion_guide', arguments: JSON.stringify({ topic: 'memory' }) } : turn === 'speech'
        ? { name: 'call_present', arguments: JSON.stringify({ segments: [{ text: '好的，摊开试样吧。', expression }] }) }
        : { name: 'memory_search', arguments: JSON.stringify({ query: '我们做的手工纸试样有哪些名称？' }) };
      const delta = useTool ? { tool_calls: [{ index: 0, id: 'tool-' + turn + requests[turn].length, type: 'function', function: tool }] }
        : { content: turn === 'chat' ? '我陪你继续看这份手工纸试样。' : turn === 'speech' ? '试样准备好了。' : '[[保持安静]]' };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n'
        + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: useTool ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    });
    provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
    const address = provider.address();
    if (!address || typeof address === 'string') throw Error('Missing local model port');
    const encoder = new GlobalEmbeddingService({ userDataPath: host.root, bundleDirectory,
      koffiPath: createRequire(path.resolve('package.json')).resolve('koffi'), devicePreference: () => ({ backend: 'cpu' }) });
    const gateway = new VcpEmbeddingGateway(encoder), archive = new PresenceArchive();
    const diagnostics: string[] = [];
    let service: BotService | undefined;
    try {
      const client = await host.instances.ensureHost(host.instance.id);
      const memory = new BotMemoryService({ root: path.join(host.root, 'memory'), runtime: async () => ({ packageRoot, nodePath }),
        embedding: async () => { const profile = await encoder.resolveProfile(); return gateway.configuration(profile.selectionId, profile); } });
      const brain = new BotDshBrain({ getHost: async () => ({ client }) }), runs = vi.spyOn(brain, 'run');
      const app = new BotService({ root: path.join(host.root, 'bot'), brain, memory, prewarmMemory: false,
        onEvent: () => undefined, report: error => diagnostics.push(String(error)),
        model: () => ({ apiFormat: 'openai_chat', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:' + address.port, model: 'local-protocol', imageSupport: 'supported' }) });
      service = app;
      await app.handle({ type: 'state' });
      const persona = '我是做手工纸的蓝花匠。';
      const actor = app.store.createCompanion({ name: '蓝花匠', persona }), room = app.store.openDirect(actor.id);
      const scope = app.presenceLearningScope(room.id);
      const userMessage = '我们今天来记录手工纸试样的名字。';
      const receipt = await app.handle({ type: 'message.send', conversationId: room.id, requestId: 'paper-chat', content: userMessage });
      await vi.waitFor(() => expect(app.store.getMessage(receipt.replyMessageIds![0]!)?.status, diagnostics.join('\n')).toBe('sent'), { timeout: 60000 });
      const chatTopic = (await app.handle({ type: 'state', conversationId: room.id })).snapshot!.chatRuntime!.topic!;
      const open = { type: 'call.open' as const, conversationId: room.id, sessionId: crypto.randomUUID() };
      const [opened, duplicate] = await Promise.all([app.handle(open), app.handle(open)]);
      const meeting = opened.snapshot!.chatRuntime!.topic!;
      expression = opened.callStage?.expressions[0]?.name;
      expect(meeting.id).not.toBe(chatTopic.id);
      expect(duplicate.snapshot!.chatRuntime!.topic?.id).toBe(meeting.id);
      turn = 'speech';
      const greeting = '我已经摊开了手工纸试样。';
      const speech = await app.handle({ type: 'message.send', conversationId: room.id, surface: 'call', delivery: 'interrupt',
        topicId: meeting.id, requestId: 'paper-call-speech', content: greeting });
      await vi.waitFor(() => expect(app.store.getMessage(speech.replyMessageIds![0]!)?.status, diagnostics.join('\n')).toBe('sent'), { timeout: 60000 });
      expect(app.store.getMessage(speech.replyMessageIds![0]!)?.parts).toEqual(expect.arrayContaining([
        expect.objectContaining({ text: '好的，摊开试样吧。', presentation: expect.any(Object) }),
      ]));
      expect(JSON.stringify(requests.speech[0]!.messages)).toContain(persona);
      expect(requests.speech[0]?.tools?.map(tool => tool.function.name)).not.toContain('memory_write');
      expect(requests.speech[1]?.tools?.map(tool => tool.function.name)).toEqual(expect.arrayContaining(['call_present', 'memory_search', 'memory_write', 'read']));
      const previousFrames: string[] = [], previousSubtitles: string[] = [];
      for (const surface of ['call', 'pet'] as const) {
        turn = surface;
        // This fact did not exist when the preceding native model turn completed.
        const name = surface === 'call' ? '澄羽' : '青灯';
        const receipt = await memory.remember(scope, { sourceEventId: 'paper-' + surface, content: '我们为手工纸试样取名' + name + '。',
          tags: '手工纸,试样,名字', waitForIndex: true, indexTimeoutMs: 30000 }) as { indexed: number };
        expect(receipt.indexed).toBeGreaterThanOrEqual(1);
        const jpeg = await sharp({ create: { width: 32, height: 24, channels: 3, background: surface === 'call' ? '#549abc' : '#63a574' } }).jpeg().toBuffer();
        const raw = 'RAW_SPEAKER_TRANSCRIPT_' + surface;
        const record = archive.add(room.id, 'video', Buffer.from('fixture recording'));
        const response = await app.presenceTarget(room.id, surface).observe({ records: [record], frames: [
          { kind: 'keyframe', timestamps: ['00:00:00.000'], jpeg: jpeg.toString('base64') },
        ], sources: [{ kind: 'video', from: 0, to: 1, audio: 'recognized' }], subtitles: [{ startSeconds: 0, endSeconds: 1, text: raw }] }, AbortSignal.timeout(65000));
        expect(response, diagnostics.join('\n')).toMatchObject({ reaction: '' });
        const [first, next] = requests[surface];
        const wire = JSON.stringify(first?.messages);
        const wireSummary = first?.messages.map(message => ({ role: message.role, diary: JSON.stringify(message.content).includes(name),
          observation: JSON.stringify(message.content).includes('【陪伴观察】') }));
        expect(wire).toContain(persona);
        expect(wire.includes(name), JSON.stringify({ surface, wireSummary, prepared: runs.mock.calls.at(-1)?.[0].memoryContext?.includes(name), diagnostics })).toBe(true);
        expect(wire.includes('【陪伴观察】'), JSON.stringify(wireSummary)).toBe(true);
        expect(wire).toContain(greeting);
        expect(wire).toContain(raw);
        expect(wire).toContain(jpeg.toString('base64'));
        for (const previous of [...previousFrames, ...previousSubtitles]) expect(wire).not.toContain(previous);
        previousFrames.push(jpeg.toString('base64')); previousSubtitles.push(raw);
        expect(first?.tools?.map(tool => tool.function.name)).toContain('memory_search');
        expect(JSON.stringify(next?.messages.filter(message => message.role === 'tool'))).toContain(name);
      }
      turn = 'chat';
      const continued = await app.handle({ type: 'message.send', conversationId: room.id, requestId: 'paper-continued', content: '接着看手工纸。' });
      await vi.waitFor(() => expect(app.store.getMessage(continued.replyMessageIds![0]!)?.status, diagnostics.join('\n')).toBe('sent'), { timeout: 60000 });
      const resumed = JSON.stringify(requests.chat.at(-1)?.messages);
      expect(resumed).toContain(greeting);
      for (const previous of [...previousFrames, ...previousSubtitles]) expect(resumed).not.toContain(previous);
      const chatRuns = runs.mock.calls.map(([run]) => run).filter(run => run.audience?.conversationId === room.id);
      expect(chatRuns).toHaveLength(5);
      const [ordinary, ...meetingTurns] = chatRuns;
      expect(new Set(meetingTurns.map(run => run.laneId)).size).toBe(1);
      expect(meetingTurns[0]!.laneId).not.toBe(ordinary!.laneId);
      const { laneId, cwd } = meetingTurns[0]!;
      const [native] = await brain.nativeTopics([{ laneId, cwd }], AbortSignal.timeout(10000));
      expect(native).toMatchObject({ exists: true, title: meeting.title, sessionId: BotDshBrain.sessionId(laneId) });
      const reconnected = await app.handle({ ...open, sessionId: crypto.randomUUID() });
      expect(reconnected.snapshot!.chatRuntime!.topic?.id).not.toBe(meeting.id);
      await app.handle({ type: 'topic.select', conversationId: room.id, topicId: chatTopic.id });
      expect((await app.handle(open)).snapshot!.chatRuntime!.topic?.id).toBe(chatTopic.id);
      await app.shutdown();
      service = undefined;
      await host.instances.stop(host.instance.id);
      const restarted = await host.instances.ensureHost(host.instance.id);
      const reader = new BotDshBrain({ getHost: async () => ({ client: restarted }) });
      const [restored] = await reader.nativeTopics([{ laneId, cwd }], AbortSignal.timeout(10000));
      expect(restored).toMatchObject({ exists: true, title: meeting.title, sessionId: native!.sessionId });
    } finally {
      archive.close();
      try { await service?.shutdown(); await gateway.close(); await encoder.close(); }
      finally { provider.closeAllConnections(); await new Promise<void>(done => provider.close(() => done())); await host.close(); }
    }
  }, 180000);
