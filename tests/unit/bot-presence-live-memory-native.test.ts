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
  'recalls indexed private diaries on the model wire and via native tools in a live call and pet on the original chat topic', async () => {
    const host = await createBotNativeHost(program!);
    type Turn = 'chat' | 'call' | 'pet';
    type Wire = { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
    const requests: Record<Turn, Wire[]> = { chat: [], call: [], pet: [] };
    let turn: Turn = 'chat';
    const provider = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Wire;
      const firstLook = !requests[turn].length && turn !== 'chat';
      requests[turn].push(payload);
      const delta = firstLook ? { tool_calls: [{ index: 0, id: 'read-' + turn, type: 'function',
        function: { name: 'memory_search', arguments: JSON.stringify({ query: '我们做的手工纸试样有哪些名称？' }) } }] }
        : { content: turn === 'chat' ? '我陪你继续看这份手工纸试样。' : '[[保持安静]]' };
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n'
        + 'data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: firstLook ? 'tool_calls' : 'stop' }] }) + '\n\ndata: [DONE]\n\n');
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
      expect((await app.handle({ type: 'call.open', conversationId: room.id })).conversationId).toBe(room.id);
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
        expect(wire).toContain(userMessage);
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
      expect(resumed).toContain(userMessage); expect(resumed).toContain('我陪你继续看这份手工纸试样。');
      for (const previous of [...previousFrames, ...previousSubtitles]) expect(resumed).not.toContain(previous);
      const chatRuns = runs.mock.calls.map(([run]) => run).filter(run => run.audience?.conversationId === room.id);
      expect(chatRuns).toHaveLength(4);
      expect(new Set(chatRuns.map(run => run.laneId)).size).toBe(1);
    } finally {
      archive.close();
      try { await service?.shutdown(); await gateway.close(); await encoder.close(); }
      finally { provider.closeAllConnections(); await new Promise<void>(done => provider.close(() => done())); await host.close(); }
    }
  }, 180000);
