import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService } from '../../src/main/companion-bot/memory-service';
import { BotService } from '../../src/main/companion-bot/service';
import type { TurnMemoryScope } from '../../src/main/companion-bot/memory-thread';

it('enforces the host turn scope on callbacks, including busy turns and subsequent replay', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-memory-turn-scope-'));
  const memory = new BotMemoryService({ root, runtime: async () => { throw Error('No native worker for callback test'); },
    embedding: async () => { throw Error('No embedding for callback test'); } });
  vi.spyOn(memory, 'withdrawnSources').mockResolvedValue({ revision: '0', sourceEventIds: [], sourceMessageIds: [] });
  vi.spyOn(memory, 'appendHistory').mockResolvedValue({ archived: true });
  const prepare = vi.spyOn(memory, 'prepareTurn').mockImplementation(async input => ({ requestId: input.requestId,
    scope: input.scope, memoryScope: input.memoryScope, messages: [], metadata: {}, events: [], nativeContext: '', inputHash: 'fixture', status: 'ready' }));
  const finish = vi.spyOn(memory, 'finishTurn').mockResolvedValue({ recorded: false });
  vi.spyOn(memory, 'isBusy').mockReturnValue(true);
  const read = vi.spyOn(memory, 'readScoped').mockImplementation(async (_scope, op) => ({
    available: true, records: op === 'memory_note' ? [{ diaryDate: '2026-01-01', content: 'outside-day' }] : [],
    provenance: { revision: '0', sourceEventIds: [], sourceMessageIds: [] },
  }));
  const brain = new BotDshBrain({ getHost: async () => { throw Error('Local callback test only'); } });
  const outcomes: Array<{ name: string; ok: boolean; result?: unknown }> = [];
  const run = vi.spyOn(brain, 'run').mockImplementation(async input => {
    const call = async (name: string, args: object) => {
      const response = await fetch(input.callback.url, {
        method: 'POST', headers: { authorization: 'Bearer ' + input.callback.token, 'content-type': 'application/json' },
        body: JSON.stringify({ laneId: input.laneId, eventId: input.eventId, callId: 'probe-' + outcomes.length, name, args }),
      });
      outcomes.push({ name, ...await response.json() as { ok: boolean; result?: unknown } });
    };
    await call('memory_history', { keyword: 'outside-day' });
    await call('memory_read', {});
    await call('memory_explore', { operation: 'timeline' });
    await call('memory_search', { query: '集合地点？' });
    await call('memory_search', { query: '范围', mode: 'thread', fromDate: '2026-05-03', toDate: '2026-05-10' });
    await call('memory_search', { query: '越界', mode: 'thread', fromDate: '2026-05-08' });
    await call('memory_list', { keywords: ['地点'] });
    await call('memory_note', { id: 'a'.repeat(64) });
    return { text: '回答', status: 'succeeded', sessionId: input.laneId, eventId: input.eventId };
  });
  const service = new BotService({ root, brain, memory, prewarmMemory: false,
    model: () => ({ apiFormat: 'openai_chat', model: 'local-protocol', baseUrl: 'http://127.0.0.1:9', apiKey: 'local-only' }),
    onEvent: () => undefined });
  try {
    const room = (await service.handle({ type: 'state' })).snapshot!.conversations[0]!;
    const range = { mode: 'range' as const, fromDate: '2026-05-01', toDate: '2026-05-07' };
    const send = async (requestId: string, content: string, memoryScope?: TurnMemoryScope) => {
      const message = { type: 'message.send' as const, requestId, conversationId: room.id, content, memoryScope };
      const sent = await service.handle(message);
      const eventId = service.store.eventForReply(sent.replyMessageIds![0]!)!.id;
      await vi.waitFor(() => {
        expect(service.store.getEvent(eventId)?.status).toBe('done');
        expect(finish.mock.calls.some(([input]) => input.requestId === eventId)).toBe(true);
      }, { timeout: 10000 });
      expect((await service.handle(message)).messageId).toBe(sent.messageId);
      expect(service.store.getMetadata('native-memory-prepared:' + eventId)).toBe('deferred');
      return eventId;
    };
    const first = await send('off', '请不要查阅我的日记，只帮我计算 6+8 的结果。');
    expect(outcomes).toHaveLength(8);
    expect(outcomes.every(item => !item.ok)).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(run.mock.calls[0]![0].workerTools?.filter(tool => tool.name.startsWith('memory_'))).toEqual([]);
    expect(prepare.mock.calls.find(([input]) => input.requestId === first)?.[0].memoryScope).toEqual({ mode: 'off' });
    const next = await send('date', '检查集合地点', range);
    expect(prepare.mock.calls.find(([input]) => input.requestId === next)?.[0].memoryScope).toEqual(range);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls.every(([input]) => input.memoryRestricted && input.memoryContext === '')).toBe(true);
    expect(outcomes.slice(8).map(item => item.ok)).toEqual([false, false, false, true, true, false, true, false]);
    expect(JSON.stringify(outcomes)).not.toContain('outside-day');
    expect(read.mock.calls.map(([, op]) => op)).toEqual(['memory_search', 'memory_search', 'memory_list', 'memory_note']);
    for (const [, op, args] of read.mock.calls) {
      expect(args).toMatchObject({ fromDate: args.query === '范围' ? '2026-05-03' : range.fromDate, toDate: range.toDate });
      if (op === 'memory_search') expect(args.mode).toBe('thread');
    }
    await expect(service.handle({ type: 'message.send', conversationId: room.id, requestId: 'invalid', content: '只看2026-02-30的日记' }))
      .rejects.toThrow('日记日期');
    expect(run).toHaveBeenCalledTimes(2);
  } finally { await service.shutdown(); await rm(root, { recursive: true, force: true }); }
});
