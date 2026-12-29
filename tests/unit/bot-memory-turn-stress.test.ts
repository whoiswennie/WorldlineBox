import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { BotDshBrain, type BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { BotHistoryProjector } from '../../src/main/companion-bot/history-projection';
import { BotMemoryService, type BotMemoryOptions } from '../../src/main/companion-bot/memory-service';
import type { TurnMemoryScope } from '../../src/main/companion-bot/memory-thread';
import { BotService } from '../../src/main/companion-bot/service';
import { GlobalEmbeddingService } from '../../src/main/embedding-global-service';
import { VcpEmbeddingGateway } from '../../src/main/vcp-embedding-gateway';
import { createBotNativeHost } from '../fixtures/bot-native-host';

const facts = [
  ['观鸟活动初步定在金榆南门集合。', '2026-05-03', '金榆南门', '集合,观鸟,南门'],
  ['观鸟活动的集合地点更正为珊瑚北门，取消原地点。', '2026-05-24', '珊瑚北门', '集合,观鸟,北门'],
  ['书房仙人掌每月浇一次水。', '2026-05-28', '书房仙人掌', '植物,浇水,仙人掌'],
] as const;
const question = '追溯一下观鸟活动的集合地点怎么变化？';
const modes = {
  normal: { query: question },
  early: { query: '只看 2026-05-01 到 2026-05-07 的日记，' + question },
  off: { query: '请不要查阅我的日记，只帮我计算 6+8 的结果。' },
  late: { query: question, selection: { mode: 'range', fromDate: '2026-05-24', toDate: '2026-05-24' } },
  disabled: { query: question, selection: { mode: 'off' } },
  empty: { query: question, selection: { mode: 'range', fromDate: '2026-05-04', toDate: '2026-05-07' } },
} satisfies Record<string, { query: string; selection?: TurnMemoryScope }>;
type Mode = keyof typeof modes;
type Sample = {
  mode: Mode; phase: 'warm' | 'queued' | 'busy' | 'retry'; started: number;
  sends: number; wire: number; dispatch?: number; hits: string[]; rejectOnce?: boolean;
};
const until = async (ready: () => boolean) => {
  const end = performance.now() + 60_000;
  while (!ready()) {
    if (performance.now() > end) throw Error('Native turn did not settle in time');
    await delay(20);
  }
};
function gate() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { release, promise };
}

// Opt in with WORLDLINEBOX_VCP_TURN_STRESS=1, WORLDLINEBOX_BOT_DSH_PROGRAM
// and a staged VCP bundle. No external language model or user database.
it.skipIf(process.env.WORLDLINEBOX_VCP_TURN_STRESS !== '1')(
  'switches diary access through one live DSH conversation, including queued, duplicate and retried turns', async () => {
    const start = performance.now();
    const host = await createBotNativeHost(process.env.WORLDLINEBOX_BOT_DSH_PROGRAM!);
    const nodePath = path.resolve('resources/portable-tools/win32-x64/node/node.exe');
    const packageRoot = path.resolve('.tools/bot-memory-release/vcp-memory');
    const client = createRequire(path.join(packageRoot, 'package.json'))('./lib/client.cjs') as Pick<Required<BotMemoryOptions>, 'createSession'>;
    const encoder = new GlobalEmbeddingService({
      userDataPath: path.join(host.root, 'embedding'), bundleDirectory: path.resolve('resources/embedding-models'),
      koffiPath: createRequire(path.resolve('package.json')).resolve('koffi'), devicePreference: () => ({ backend: 'cpu' }),
    });
    const gateway = new VcpEmbeddingGateway(encoder);
    const samples: Sample[] = [], violations: string[] = [];
    const frames = new Map<string, Sample>();
    let active: { id: string; sample: Sample } | undefined;
    let summaries = 0;
    const compactions: Mode[] = [];
    // Inspect the entire request, including previous context, tool results and
    // any replay. The neutral assistant reply cannot echo a canary.
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks).toString('utf8');
      const request = JSON.parse(raw) as { stream?: boolean; tools?: { function: { name: string } }[] };
      const hits = facts.flatMap(([, , marker]) => raw.includes(marker) ? [marker] : []);
      if (!request.stream) {
        summaries++;
        if (active && active.sample.mode !== 'normal' && hits.length) violations.push('summary ' + active.sample.mode + ' ' + hits);
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          id: 'summary', choices: [{ message: { role: 'assistant', content: '处理完毕。' }, finish_reason: 'stop' }],
        }));
        return;
      }
      if (!active) violations.push('unattributed model request');
      else if (!raw.includes(active.id)) {
        // Automatic DSH compaction serializes earlier turns without the
        // current message ID. A restricted turn must drop prior contexts.
        if (!raw.includes('<compacted-summary>') || request.tools?.length) violations.push('unknown auxiliary request');
        compactions.push(active.sample.mode);
        if (active.sample.mode !== 'normal' && hits.length) violations.push('compaction ' + active.sample.mode + ' ' + hits);
      } else {
        const { sample } = active;
        const names = (request.tools ?? []).map(tool => tool.function.name).filter(name => name.startsWith('memory_'));
        const allowed = sample.mode === 'early' ? facts[0][2] : sample.mode === 'late' ? facts[1][2] : undefined;
        if (sample.mode !== 'normal' && hits.some(hit => hit !== allowed)) violations.push(sample.mode + ' ' + hits);
        if (['off', 'disabled'].includes(sample.mode) && names.length) violations.push(sample.mode + ' ' + names);
        if (['early', 'late', 'empty'].includes(sample.mode) &&
          names.some(name => !['memory_list', 'memory_search', 'memory_note', 'memory_recall_details'].includes(name)))
          violations.push(sample.mode + ' ' + names);
        sample.hits.push(...hits);
        sample.dispatch ??= performance.now() - sample.started;
        if (++sample.wire === 1 && sample.rejectOnce) {
          res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '1' })
            .end(JSON.stringify({ error: { message: 'Synthetic transient failure' } }));
          return;
        }
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content: '收到。' }, finish_reason: null }] }) + '\n\n');
      res.end('data: ' + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
    });
    let app: BotService | undefined;
    let held: { entered: ReturnType<typeof gate>; blocker: ReturnType<typeof gate> } | undefined;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw Error('No local test address');
      const provider = { baseUrl: 'http://127.0.0.1:' + address.port, model: 'local-protocol', apiKey: 'local-only' };
      const dsh = await host.instances.ensureHost(host.instance.id);
      class Brain extends BotDshBrain {
        override async run(input: BotDshRun) {
          const id = JSON.parse(input.prompt).message.id as string;
          const sample = frames.get(id);
          if (!sample) throw Error('Unexpected native message');
          sample.sends++;
          active = { id, sample };
          try { return await super.run(input); }
          finally { active = undefined; }
        }
      }
      const memory = new BotMemoryService({
        root: path.join(host.root, 'memory'), runtime: async () => ({ nodePath, packageRoot }),
        chat: async () => provider, authorName: () => '测试伙伴',
        embedding: async () => {
          const profile = await encoder.resolveProfile();
          return gateway.configuration(profile.selectionId, profile);
        },
        createSession(options) {
          const raw = client.createSession(options);
          return { closed: raw.closed, close: () => raw.close(), request: async (op, payload, config) => {
            if (held && op === 'bot.diaries.associate') {
              held.entered.release();
              await held.blocker.promise;
            }
            return raw.request(op, payload, config);
          } };
        },
      });
      const service = app = new BotService({
        root: path.join(host.root, 'bot'), memory, brain: new Brain({ getHost: async () => ({ client: dsh }) }),
        prewarmMemory: false, onEvent: () => undefined, model: () => ({ apiFormat: 'openai_chat', ...provider, contextWindow: 128000 }),
      });
      const room = (await service.handle({ type: 'state' })).snapshot!.conversations.find(item => item.kind === 'direct')!;
      const scope = { conversationId: room.id, securityDomainId: service.store.getConversation(room.id)!.securityDomainId,
        companionId: room.memberIds.find(id => id !== 'user')! };
      await service.handle({ type: 'memory.maintenance.settings.update', conversationId: room.id,
        companionId: scope.companionId, settings: { enabled: false } });
      const notes: Array<{ id: string; checksum: string }> = [];
      for (let i = 0; i < 64; i++) {
        const fact = facts[i];
        const content = fact?.[0] ?? '设备例行保养，第' + i + '项检查完毕。';
        const { message } = service.store.enqueue({ conversationId: room.id, senderId: i % 2 ? scope.companionId : 'user',
          recipientIds: [], sourceMessageId: 'original-' + i, content });
        if (!fact) continue;
        const { receipts } = await memory.remember(scope, {
          content, diaryDate: fact[1], tags: fact[3], sourceEventId: 'diary-' + i, sourceMessageIds: [message.id], waitForIndex: true,
        }) as { receipts: Array<{ id: string; checksum: string; state: string }> };
        expect(receipts[0]?.state).toBe('indexed');
        notes.push(receipts[0]!);
      }
      await new BotHistoryProjector({ store: service.store, memory }).project(scope);
      const seeded = performance.now();
      const idle = () => until(() => !memory.isBusy(scope) &&
        !service.store.listPendingMemory().some(job => ['queued', 'running'].includes(job.status)));
      const run = async (mode: Mode, phase: Sample['phase']) => {
        const variant = modes[mode];
        const sample: Sample = { phase, mode, started: performance.now(), sends: 0, wire: 0, hits: [], rejectOnce: phase === 'retry' };
        samples.push(sample);
        const input = { type: 'message.send' as const, conversationId: room.id, requestId: 'turn-' + samples.length,
          content: variant.query, memoryScope: 'selection' in variant ? variant.selection : undefined };
        const sent = await service.handle(input);
        frames.set(sent.messageId!, sample);
        expect((await service.handle(input)).messageId).toBe(sent.messageId);
        await until(() => {
          const event = service.store.eventForReply(sent.replyMessageIds![0]!);
          if (event?.status === 'failed') throw Error(mode + ' ' + phase + ' ' + sample.wire + ' ' + event.error);
          return event?.status === 'done';
        });
        expect(sample.sends).toBe(1);
        expect(sample.wire).toBe(phase === 'retry' ? 2 : 1);
        if (phase === 'warm' && ['early', 'late', 'normal'].includes(mode)) expect(sample.hits.length, mode).toBeGreaterThan(0);
        if (phase === 'busy') expect(sample.hits).toEqual([]);
      };
      const variants = Object.keys(modes) as Mode[];
      for (let i = 0; i < 6; i++) for (const mode of variants) {
        await run(mode, 'warm');
        await idle();
      }
      for (let i = 0; i < 2; i++) {
        await Promise.all(variants.map(mode => run(mode, 'queued')));
        await idle();
      }
      held = { entered: gate(), blocker: gate() };
      const association = memory.associateDiaries(scope, { sources: [notes[0]!], expectedSourceRevision: '0' });
      try {
        await held.entered.promise;
        for (const mode of ['off', 'early', 'normal'] as const) await run(mode, 'busy');
      } finally {
        held.blocker.release();
        held = undefined;
        await association;
      }
      await idle();
      for (const mode of ['late', 'disabled'] as const) {
        await run(mode, 'retry');
        await idle();
      }
      const latencies = samples.filter(sample => sample.phase === 'warm').map(sample => sample.dispatch!).sort((a, b) => a - b);
      console.log(JSON.stringify({ turns: samples.length, http: samples.reduce((n, sample) => n + sample.wire, 0),
        summaries, compactions, violations, seedMs: seeded - start, totalMs: performance.now() - start, p50: latencies[17], p95: latencies[34],
        observed: variants.map(mode => ({ mode, withMarkers: samples.filter(sample => sample.mode === mode && sample.hits.length).length })) }));
      expect(violations).toEqual([]);
    } finally {
      held?.blocker.release();
      try { await app?.shutdown(); }
      finally {
        await gateway.close();
        await encoder.close();
        server.closeAllConnections();
        if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
        await host.close();
      }
    }
  }, 600_000,
);
