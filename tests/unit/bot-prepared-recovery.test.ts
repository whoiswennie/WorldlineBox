import { DEFAULT_BOT_COMPANION_ID } from '../../src/shared/builtin-bot-companions';
import { expect, it } from 'vitest';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BotService } from '../../src/main/companion-bot/service';
import { BotMemoryService, type BotMemoryPrepared } from '../../src/main/companion-bot/memory-service';
import { BotDshBrain, BotDshDeliveryUnknownError, type BotDshResult, type BotDshRun } from '../../src/main/companion-bot/dsh-brain';

const packageRoot = path.resolve('.tools/bot-memory-release/vcp-memory');
const nodePath = process.env.WORLDLINEBOX_BOT_NODE || path.resolve('resources/portable-tools/win32-x64/node/node.exe');
class ObservedMemory extends BotMemoryService {
  inputs: Array<Parameters<BotMemoryService['prepareTurn']>[0]> = [];
  resumed: string[] = [];
  override async prepareTurn(input: Parameters<BotMemoryService['prepareTurn']>[0]): Promise<BotMemoryPrepared> { this.inputs.push(input); return super.prepareTurn(input); }
  override async resumePrepared(input: Parameters<BotMemoryService['resumePrepared']>[0]) { this.resumed.push(input.requestId); return super.resumePrepared(input); }
}
class BrainBoundary extends BotDshBrain {
  calls: BotDshRun[] = [];
  constructor(private readonly handler: (input: BotDshRun) => Promise<string>) { super({ getHost: async () => { throw new Error('No real DSH Host or LLM in this test'); } }); }
  override async run(input: BotDshRun): Promise<BotDshResult> {
    this.calls.push(input);
    const text = await this.handler(input);
    return { text, eventId: input.eventId, sessionId: BotDshBrain.sessionId(input.laneId), status: 'succeeded', inputContextCommitted: true };
  }
  override async close() {}
  override async archive() {}
}
function gate() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function waitFor(check: () => boolean, timeout = 15000) {
  const started = Date.now(); while (!check()) { if (Date.now() - started > timeout) throw new Error('Condition timed out'); await new Promise(resolve => setTimeout(resolve, 10)); }
}

// Uses the actual VCP Node/native SQLite worker and its strict prepared-input hash.
// Embeddings are a local protocol fixture; the brain is a controlled transport boundary.
it.skipIf(!existsSync(nodePath) || !existsSync(path.join(packageRoot, 'node_modules', 'better-sqlite3')))('resumes the exact VCP preparation when a priority group reply is published during unknown delivery', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-prepared-recovery-')), unexpected: string[] = [];
  if (path.dirname(path.resolve(root)) !== path.resolve(tmpdir()) || !path.basename(root).startsWith('wlb-prepared-recovery-')) throw new Error('Invalid fixture cleanup target');
  const server = createServer(async (request, response) => {
    let body = ''; for await (const chunk of request) body += chunk;
    if (request.url === '/v1/chat/completions') {
      // OneRing can generate a short-term summary while other lanes publish.
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '先前回合已经归档。' }, finish_reason: 'stop' }],
      }));
      return;
    }
    if (!request.url?.endsWith('/v1/embeddings')) { unexpected.push(request.url ?? ''); response.writeHead(404).end(); return; }
    const payload = JSON.parse(body), inputs = Array.isArray(payload.input) ? payload.input : [payload.input];
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', model: 'fixture64',
      data: inputs.map((_: string, index: number) => ({ object: 'embedding', index, embedding: Array.from({ length: 64 }, (_, i) => i ? .01 : 1) })), usage: { prompt_tokens: 1, total_tokens: 1 } }));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture endpoint');
  const base = `http://127.0.0.1:${address.port}`, logs: string[] = [], transport = gate(), retry = gate(); let secondAttempts = 0;
  const second = `@${DEFAULT_BOT_COMPANION_ID} second`, priority = '@Bob please answer first';
  const memory = new ObservedMemory({ root: path.join(root, 'memory'), runtime: async () => ({ packageRoot, nodePath }),
    embedding: async () => ({ baseUrl: base + '/document', queryBaseUrl: base + '/query', apiKey: 'fixture', model: 'fixture64', dimension: 64, modelSignature: 'fixture64-v1' }),
    chat: async () => ({ baseUrl: base, apiKey: 'fixture', model: 'no-chat' }), onLog: line => logs.push(line) });
  const brain = new BrainBoundary(async input => {
    const prompt = JSON.parse(input.prompt), isAlice = prompt.identity.id === DEFAULT_BOT_COMPANION_ID;
    if (!isAlice && prompt.message.content === priority) return 'Bob较早的回复刚完成';
    if (isAlice && prompt.message.content === second) {
      if (++secondAttempts === 1) { await transport.promise; throw new BotDshDeliveryUnknownError('lost native event stream'); }
      await retry.promise; return 'Alice第二轮已从原始输入恢复';
    }
    return '普通回复';
  });
  const service = new BotService({ root, brain, memory, model: () => ({ apiFormat: 'openai_chat', model: 'fixture', baseUrl: base, apiKey: 'fixture' }), onEvent: () => undefined });
  try {
    await service.handle({ type: 'state' });
    const bobId = 'zz-late-bob'; service.store.createCompanion({ id: bobId, name: 'Bob', persona: '另一位伙伴' });
    const group = await service.handle({ type: 'conversation.create', title: '恢复测试群', kind: 'group', memberIds: [DEFAULT_BOT_COMPANION_ID, bobId], participationMode: 'all' });
    const conversationId = group.conversationId!;
    const securityDomainId = service.store.getConversation(conversationId)!.securityDomainId;
    const scopes = [DEFAULT_BOT_COMPANION_ID, bobId].map(companionId => ({ companionId, conversationId, securityDomainId }));
    const waitForIdleMemory = async () => {
      // A completed reply can still have OneRing and projection work queued.
      // This fixture exercises recovery of a prepared turn; deferred admission
      // under contention is covered by the foreground-memory tests.
      await Promise.all(scopes.map(scope => memory.warm(scope)));
      await waitFor(() => !service.store.listPendingMemory().length
        && scopes.every(scope => memory.isWarm(scope) && !memory.isBusy(scope)));
    };
    await service.handle({ type: 'message.send', conversationId, content: 'first', requestId: 'first' });
    await waitFor(() => brain.calls.length === 2 && brain.calls.every(call => service.store.getEvent(call.eventId)?.status === 'done'));
    const topicId=(await service.handle({type:'state',conversationId})).snapshot!.chatRuntime!.topic!.id;
    await waitForIdleMemory();
    const sent = await service.handle({ type: 'message.send', conversationId, content: second, requestId: 'second', topicId });
    expect(sent.replyMessageIds).toHaveLength(1);
    await waitFor(() => secondAttempts === 1);
    // Queue an interrupt for Bob before losing Alice's transport. The group
    // still runs only one speaker at a time, even under slow test execution.
    const urgent = await service.handle({ type: 'message.send', conversationId, content: priority, requestId: 'priority', delivery: 'interrupt', topicId });
    expect(urgent.interruptedReplyIds).toEqual([]);
    expect(urgent.replyMessageIds).toHaveLength(1);
    const earlierBob = service.store.eventForReply(urgent.replyMessageIds![0]!)!;
    expect(earlierBob).toMatchObject({ companionId: bobId, status: 'queued' });
    transport.resolve();
    await waitFor(() => service.store.getEvent(earlierBob.id)?.status === 'done');
    await waitFor(() => secondAttempts === 2);
    const event = service.store.eventForReply(sent.replyMessageIds![0]!)!;
    const attempts = brain.calls.filter(call => call.eventId === event.id);
    expect(attempts).toHaveLength(2);
    expect(service.store.getMetadata('native-memory-prepared:' + attempts[0]!.eventId)).toBe('1');
    const original = memory.inputs.find(input => input.requestId === attempts[0]!.eventId)!;
    expect(memory.inputs.filter(input => input.requestId === original.requestId)).toHaveLength(1);
    expect(memory.resumed).toContain(original.requestId);
    expect(attempts[1]!.laneId).toBe(attempts[0]!.laneId); expect(attempts[1]!.eventId).toBe(attempts[0]!.eventId);
    expect(attempts[1]!.prompt).toBe(attempts[0]!.prompt); expect(attempts[1]!.system).toBe(attempts[0]!.system);
    expect(attempts[1]!.memoryContext).toBe(attempts[0]!.memoryContext);
    const late = service.store.getMessage(earlierBob.replyMessageId)!;
    expect(late.content).toBe('Bob较早的回复刚完成');
    expect(original.messages.some(message => message.id === late.id)).toBe(false);
    await expect(memory.prepareTurn({ ...original, messages: [...original.messages, { id: late.id, role: 'user', content: late.content,
      timestamp: Date.parse(late.createdAt), senderId: late.senderId, senderName: late.senderName }] })).rejects.toMatchObject({ code: 'MEMORY_CONFLICT' });
    retry.resolve(); await waitFor(() => service.store.getEvent(original.requestId)?.status === 'done');
    expect(service.store.getMessage(service.store.getEvent(original.requestId)!.replyMessageId)?.content).toBe('Alice第二轮已从原始输入恢复');
    await waitForIdleMemory();
    await service.handle({ type: 'message.send', conversationId, content: 'third', requestId: 'third',topicId });
    await waitFor(() => brain.calls.some(call => JSON.parse(call.prompt).message.content === 'third' && JSON.parse(call.prompt).identity.id === DEFAULT_BOT_COMPANION_ID));
    const third = brain.calls.find(call => JSON.parse(call.prompt).message.content === 'third' && JSON.parse(call.prompt).identity.id === DEFAULT_BOT_COMPANION_ID)!;
    expect(JSON.parse(third.prompt)).not.toHaveProperty('history');
    expect(third.laneId).toBe(attempts[0]!.laneId);
    expect(memory.inputs.find(input => input.requestId === third.eventId)!.messages.filter(message => message.id === late.id)).toEqual([expect.objectContaining({ content: late.content })]);
    await waitFor(() => service.store.getEvent(third.eventId)?.status === 'done');
    await service.handle({ type: 'message.send', conversationId, content: 'fourth', requestId: 'fourth',topicId });
    await waitFor(() => brain.calls.some(call => JSON.parse(call.prompt).message.content === 'fourth' && JSON.parse(call.prompt).identity.id === DEFAULT_BOT_COMPANION_ID));
    const fourth = brain.calls.find(call => JSON.parse(call.prompt).message.content === 'fourth' && JSON.parse(call.prompt).identity.id === DEFAULT_BOT_COMPANION_ID)!;
    expect(JSON.parse(fourth.prompt)).not.toHaveProperty('history');
    expect(fourth.laneId).toBe(third.laneId);
    expect(unexpected).toEqual([]);
  } catch (error) { throw new Error(`${String(error)}\n${logs.join('').slice(-8000)}`, { cause: error }); }
  finally {
    transport.resolve(); retry.resolve(); await service.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
}, 60000);
