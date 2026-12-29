import { DEFAULT_BOT_COMPANION_ID } from '../../src/shared/builtin-bot-companions';
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BotService, type BotServiceOptions } from '../../src/main/companion-bot/service';
import { BotDshBrain, BotDshAbortAcknowledgedError, BotDshDeliveryUnknownError, type BotDshRun, type BotDshResult, type BotDshCancelAck } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService, type BotMemoryForget, type BotMemoryPrepared, type BotMemoryScope, type BotMemoryWrite } from '../../src/main/companion-bot/memory-service';
import type { BotActivityBudgetPolicy } from '../../src/main/companion-bot/activity-budget';

type Withdrawal = Pick<BotMemoryForget, 'revision' | 'sourceEventIds' | 'sourceMessageIds'>;
/** A narrow VCP boundary fixture. Its committed tombstone state survives host restarts. */
class MemoryBoundary extends BotMemoryService {
  prepared: Array<Parameters<BotMemoryService['prepareTurn']>[0]> = [];
  writes: BotMemoryWrite[] = [];
  attempts: BotMemoryWrite[] = [];
  beforeWrite?: (input: BotMemoryWrite) => Promise<void>;
  withdrawals = new Map<string, Withdrawal>();
  deletions = new Map<string, Withdrawal>();
  commits = 0;
  plan = 'fixture-plan';
  override async previewForget(_scope: BotMemoryScope, id: string) {
    return {id, plan:this.plan, checksum:'f'.repeat(32), revision:'0', count:2, excerpt:'挂牌资料'};
  }
  constructor(root: string) { super({ root, runtime: async () => { throw new Error('VCP boundary fixture'); }, embedding: async () => { throw new Error('VCP boundary fixture'); } }); }
  domain(scope: BotMemoryScope) { return JSON.stringify([scope.companionId, scope.securityDomainId]); }
  override async withdrawnSources(scope: BotMemoryScope): Promise<Withdrawal> {
    return this.withdrawals.get(this.domain(scope)) ?? { revision: '0', sourceEventIds: [], sourceMessageIds: [] };
  }
  override async withdrawSources(scope: BotMemoryScope, input: Parameters<BotMemoryService['withdrawSources']>[1]) {
    const previous = await this.withdrawnSources(scope), next = { revision: previous.revision,
      sourceEventIds: [...new Set([...previous.sourceEventIds, ...input.sourceEventIds])], sourceMessageIds: [...new Set([...previous.sourceMessageIds, ...input.sourceMessageIds])] };
    this.withdrawals.set(this.domain(scope), next); return { withdrawn: true as const, ...next };
  }
  override async forget(scope: BotMemoryScope, { id, approval, checkCurrent }: Parameters<BotMemoryService['forget']>[1]): Promise<BotMemoryForget> {
    checkCurrent?.();
    if (approval && approval.plan !== this.plan) throw Error('stale');
    const receipt = this.deletions.get(id); if (!receipt) throw new Error('Fixture note not found');
    this.commits++;
    this.withdrawals.set(this.domain(scope), receipt);
    return { ...receipt, id, forgotten: true, relatedIds: [id], physicalSourceErasure: false };
  }
  override async prepareTurn(input: Parameters<BotMemoryService['prepareTurn']>[0]): Promise<BotMemoryPrepared> {
    this.prepared.push(input);
    const withdrawal = await this.withdrawnSources(input.scope);
    if (withdrawal.sourceEventIds.includes(input.requestId)) throw Object.assign(new Error('Withdrawn VCP source'), { code: 'MEMORY_SOURCE_WITHDRAWN' });
    return { requestId: input.requestId, inputHash: 'fixture', scope: input.scope, messages: input.messages, metadata: {}, events: [], nativeContext: '', status: 'ready',
      sourceMessageIds: input.messages.map(message => message.id) };
  }
  override async finishTurn() { return { recorded: true }; }
  override async appendHistory() { return { ok: true }; }
  override async remember(scope: BotMemoryScope, input: BotMemoryWrite) {
    this.attempts.push(input);
    await this.beforeWrite?.(input);
    const withdrawn = await this.withdrawnSources(scope);
    if (withdrawn.sourceEventIds.includes(input.sourceRootEventId ?? input.sourceEventId)
      || input.sourceMessageIds?.some(id => withdrawn.sourceMessageIds.includes(id))) return { withdrawn: true };
    this.writes.push(input); return { id: `note-${this.writes.length}`, state: 'indexed', indexed: true };
  }
  override async rememberReceipt() { return { found: false }; }
  override async close() {}
}
class BrainBoundary extends BotDshBrain {
  calls: BotDshRun[] = [];
  stops: Array<Omit<BotDshRun, 'prompt' | 'onEvent'>> = [];
  stopping: (input: Omit<BotDshRun, 'prompt' | 'onEvent'>) => Promise<BotDshCancelAck> = async input => ({ accepted: true,
    result: { text: '', sessionId: BotDshBrain.sessionId(input.laneId), eventId: input.eventId, status: 'cancelled' } });
  constructor(readonly handler: (input: BotDshRun) => Promise<string> = async () => '收到') { super({ getHost: async () => { throw new Error('DSH boundary fixture'); } }); }
  override async run(input: BotDshRun): Promise<BotDshResult> {
    this.calls.push(input);
    const text = await this.handler(input);
    if (input.signal?.aborted) throw new BotDshAbortAcknowledgedError({ text: '', sessionId: BotDshBrain.sessionId(input.laneId), eventId: input.eventId, status: 'cancelled' });
    input.onEvent?.({ type: 'text', text, sequence: 1, receivedAt: new Date().toISOString() });
    return { text, sessionId: BotDshBrain.sessionId(input.laneId), eventId: input.eventId, status: 'succeeded' };
  }
  override async cancelDurable(input: Omit<BotDshRun, 'prompt' | 'onEvent'>) { this.stops.push(input); return this.stopping(input); }
  override async archive() {}
  override async close() {}
}
const owned: Array<{ root: string; services: BotService[] }> = [];
afterEach(async () => {
  for (const item of owned.splice(0)) {
    for (const service of item.services) await service.shutdown();
    if (path.dirname(path.resolve(item.root)) !== path.resolve(tmpdir()) || !path.basename(item.root).startsWith('wlb-bot-withdrawal-')) throw new Error('Invalid fixture cleanup target');
    await rm(item.root, { recursive: true, force: true });
  }
});
async function fixture(brain = new BrainBoundary(), activityBudget?: Partial<BotActivityBudgetPolicy>, confirmMemoryForget?: BotServiceOptions['confirmMemoryForget']) {
  const root = await mkdtemp(path.join(tmpdir(), 'wlb-bot-withdrawal-')), memory = new MemoryBoundary(root);
  const emitted: Array<{ type: string; text?: string }> = [];
  const owner = { root, services: [] as BotService[] }; owned.push(owner);
  const open = (nextBrain: BrainBoundary) => {
    const service = new BotService({ root, brain: nextBrain, memory, activityBudget, confirmMemoryForget, model: () => ({ apiFormat: 'openai_chat', model: 'fixture', baseUrl: 'http://127.0.0.1', apiKey: 'fixture' }), onEvent: event => emitted.push(event) });
    owner.services.push(service); return service;
  };
  const service = open(brain), state = (await service.handle({ type: 'state' })).snapshot!;
  const conversationId = state.conversations[0]!.id, companionId = DEFAULT_BOT_COMPANION_ID;
  const scope = { conversationId, companionId, securityDomainId: service.store.getConversation(conversationId)!.securityDomainId };
  return { service, brain, memory, scope, emitted, reopen: open };
}
async function waitFor(check: () => boolean | Promise<boolean>, timeout = 3500) {
  const started = Date.now(); while (!await check()) { if (Date.now() - started > timeout) throw new Error('Condition timed out'); await new Promise(resolve => setTimeout(resolve, 10)); }
}
async function send(service: BotService, conversationId: string, content: string, requestId: string) {
  const result = await service.handle({ type: 'message.send', conversationId, content, requestId });
  const state = (await service.handle({ type: 'state', conversationId })).snapshot!;
  const message = state.messages.find(item => item.id === result.messageId)!;
  const event = state.messages.map(item => service.store.eventForReply(item.id)).find(item => item?.sourceMessageRecordId === message.id)!;
  expect(event).toBeDefined(); return { message, event };
}
async function tool(input: BotDshRun, name: string, args: Record<string, unknown>, callId: string) {
  const response = await fetch(input.callback.url, { method: 'POST', headers: { authorization: `Bearer ${input.callback.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ laneId: input.laneId, eventId: input.eventId, callId, name, args }) });
  return { status: response.status, body: await response.json() as { ok: boolean; result?: { taskId: string }; error?: string } };
}

it('rejects a stale workbench version before forgetting and accepts a fresh review', async () => {
  const { service, memory, scope } = await fixture();
  const request = { type:'memory.forget' as const, ...scope, id:'checked-note' };
  memory.deletions.set(request.id, {revision:'1',sourceEventIds:[],sourceMessageIds:[]});
  await expect(service.handle({...request,expectedChecksum:'a'.repeat(32)})).rejects.toThrow('日记已更新');
  expect(memory.commits).toBe(0);
  await expect(service.handle({...request,expectedChecksum:'f'.repeat(32)})).resolves.toMatchObject({ok:true});
  expect(memory.commits).toBe(1);
});

it('UI forget fences an in-flight reply, rotates its native lane and leaves another domain running', async () => {
  const blockers = new Map<string, () => void>();
  const brain = new BrainBoundary(async input => {
    const content = JSON.parse(input.prompt).message.content;
    if (content !== 'fresh') await new Promise<void>(resolve => { blockers.set(content, resolve); });
    return content === 'fresh' ? '全新回复' : '迟到的秘密';
  });
  const { service, memory, scope } = await fixture(brain);
  const other = await service.handle({ type: 'companion.create', name: '另一位', persona: '独立' });
  const source = await send(service, scope.conversationId, 'old-secret', 'first');
  await send(service, other.conversationId!, 'other-domain', 'second');
  try {
    await waitFor(() => blockers.size === 2);
    const first = brain.calls.find(input => JSON.parse(input.prompt).message.content === 'old-secret')!;
    const second = brain.calls.find(input => JSON.parse(input.prompt).message.content === 'other-domain')!;
    memory.deletions.set('note', { revision: '1', sourceEventIds: [source.event!.id], sourceMessageIds: [source.message.id, source.event!.replyMessageId] });
    await service.handle({ type: 'memory.forget', ...scope, id: 'note' });
    expect(first.signal?.aborted).toBe(true); expect(second.signal?.aborted).toBe(false);
    blockers.get('old-secret')!();
    await waitFor(() => service.store.getEvent(source.event!.id)?.status === 'cancelled');
    await send(service, scope.conversationId, 'fresh', 'third');
    await waitFor(() => brain.calls.some(input => JSON.parse(input.prompt).message.content === 'fresh'));
    const next = brain.calls.find(input => JSON.parse(input.prompt).message.content === 'fresh')!;
    expect(next.laneId).not.toBe(first.laneId);
    expect(next.prompt).not.toContain('old-secret'); expect(next.prompt).not.toContain('迟到的秘密');
    expect(memory.prepared.at(-1)!.messages.map(message => message.content)).not.toContain('old-secret');
    expect(service.store.getMessage(source.event!.replyMessageId)).toMatchObject({ status: 'cancelled', content: '' });
  } finally { for (const release of blockers.values()) release(); }
});

it('withdraws raw source messages and published answers before a fresh native context', async () => {
  const { service, brain, memory, scope } = await fixture(new BrainBoundary(async input => JSON.parse(input.prompt).message.content === 'secret preference' ? 'secret answer' : 'clean'));
  const source = await send(service, scope.conversationId, 'secret preference', 'secret');
  await waitFor(() => service.store.getEvent(source.event!.id)?.status === 'done');
  memory.deletions.set('note', { revision: '1', sourceEventIds: [source.event!.id], sourceMessageIds: [source.message.id, source.event!.replyMessageId] });
  await service.handle({ type: 'memory.forget', ...scope, id: 'note' });
  await send(service, scope.conversationId, 'next', 'next');
  await waitFor(() => brain.calls.some(input => JSON.parse(input.prompt).message.content === 'next'));
  const next = brain.calls.find(input => JSON.parse(input.prompt).message.content === 'next')!;
  expect(next.laneId).not.toBe(brain.calls[0]!.laneId);
  expect(next.prompt).not.toMatch(/secret preference|secret answer|secret task goal|secret task summary/);
  expect(service.store.getLane(source.event!.laneId)?.sessionId).not.toBe(BotDshBrain.sessionId(source.event!.laneId));
});

it('rejects a late native diary tool call after its event was withdrawn', async () => {
  let release!: () => void, late: Awaited<ReturnType<typeof tool>> | undefined;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const brain = new BrainBoundary(async input => {
    await gate; late = await tool(input, 'memory_write', { content: 'late secret', tags: ['私密'] }, 'late-diary'); return '结束';
  });
  const { service, memory, scope } = await fixture(brain);
  try {
    const source = await send(service, scope.conversationId, 'old secret', 'old-source');
    await waitFor(() => brain.calls.some(call => call.eventId === source.event.id));
    memory.deletions.set('note', { revision: '1', sourceEventIds: [source.event.id], sourceMessageIds: [source.message.id] });
    await service.handle({ type: 'memory.forget', ...scope, id: 'note' });
    release(); await waitFor(() => late !== undefined);
    expect(late!.body.ok).toBe(false); expect(memory.attempts).toEqual([]);
  } finally { release(); }
});

it('fences an in-flight live diary write by its source event and exact chat messages', async () => {
  let release!: () => void, writing!: () => void, settled = false;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { writing = resolve; });
  const brain = new BrainBoundary(async input => {
    await tool(input, 'memory_write', { content: '需要撤回的偏好', tags: ['偏好'] }, 'in-flight'); settled = true; return '结束';
  });
  const { service, memory, scope } = await fixture(brain);
  memory.beforeWrite = async () => { writing(); await gate; };
  try {
    const source = await send(service, scope.conversationId, '请记住这个偏好', 'diary-source');
    await started;
    expect(memory.attempts).toHaveLength(1);
    expect(memory.attempts[0]).toMatchObject({ sourceEventId: source.event.id + ':in-flight', sourceRootEventId: source.event.id, sourceMessageIds: [source.message.id, source.event.replyMessageId] });
    memory.deletions.set('note', { revision: '1', sourceEventIds: [source.event.id], sourceMessageIds: [source.message.id] });
    const withdrawal = service.handle({ type: 'memory.forget', ...scope, id: 'note' });
    await waitFor(async () => (await memory.withdrawnSources(scope)).sourceMessageIds.includes(source.message.id));
    release(); await withdrawal; await waitFor(() => settled);
    expect(memory.writes).toEqual([]);
  } finally { release(); }
});

it('tracks an explicitly read journal as the parent of a retelling, including its reply across restart', async () => {
  const id = 'c'.repeat(64), reads: boolean[] = [];
  const brain = new BrainBoundary(async input => {
    if (JSON.parse(input.prompt).message.content === '今天天气如何？') return '天气晴朗。';
    for (const call of ['inspect','verify'])
      reads.push((await tool(input,'memory_note',{id},call)).body.ok);
    await tool(input,'memory_write',{content:'我们说好在石桥入口试玩。',tags:['游戏']},'retell');
    return '约好在石桥入口。';
  });
  const { service, memory, scope, reopen } = await fixture(brain);
  memory.readNote = async () => ({ id, checksum:'a'.repeat(32), content:'试玩从石桥入口开始。',
    sourceEventId:'earlier-meetup',sourceMessageIds:['meeting-source'] });
  const separate = await send(service,scope.conversationId,'今天天气如何？','unrelated-turn');
  await waitFor(() => service.store.getEvent(separate.event.id)?.status === 'done');
  const source = await send(service,scope.conversationId,'复述上次的约定并记下。','retell-turn');
  await waitFor(() => service.store.getEvent(source.event.id)?.status === 'done');
  expect(reads).toEqual([true,true]);
  expect(memory.writes[0]?.derivedNoteIds).toEqual([id]);
  await service.shutdown();
  memory.deletions.set(id,{revision:'1',sourceEventIds:['earlier-meetup'],sourceMessageIds:['meeting-source']});
  const next = reopen(new BrainBoundary());
  await next.handle({type:'memory.forget', ...scope, id});
  const reply = source.event.replyMessageId;
  // Ordinary forgetting retires the source turn as a pair. A different
  // question and its answer in the same conversation must survive.
  expect(next.store.withdrawnIn(scope.companionId,scope.securityDomainId,
    [reply,source.message.id,separate.message.id,separate.event.replyMessageId])).toEqual(new Set([reply,source.message.id]));
  expect(next.store.getMetadata('diary-reads:'+source.event.id)).toBeFalsy();
});

it('restores a committed VCP revision after a crash before host rotation, including notes without chat origins', async () => {
  const { service, brain, memory, scope, reopen } = await fixture();
  const source = await send(service, scope.conversationId, '你好', 'first');
  await waitFor(() => service.store.getEvent(source.event!.id)?.status === 'done');
  expect(brain.calls[0]!.laneId).toMatch(/^topic-/);
  await service.shutdown();
  // The VCP commit is authoritative even if the host never received its receipt.
  memory.withdrawals.set(memory.domain(scope), { revision: '7', sourceEventIds: [], sourceMessageIds: [] });
  const nextBrain = new BrainBoundary(), restarted = reopen(nextBrain);
  const restartedRuns=()=>nextBrain.calls.filter(call=>!call.laneId.startsWith('memory-'));
  await send(restarted, scope.conversationId, '你好', 'after-crash');
  await waitFor(() => restartedRuns().length === 1);
  expect(restartedRuns()[0]!.laneId).toMatch(/^topic-/);
  expect(restartedRuns()[0]!.laneId).not.toBe(brain.calls[0]!.laneId);
  expect(restarted.store.getLane(source.event!.laneId)!.epoch).toBe(2);
  await waitFor(() => restarted.store.getEvent(restartedRuns()[0]!.eventId)?.status === 'done');
  await send(restarted, scope.conversationId, '你好', 'same-revision');
  await waitFor(() => restartedRuns().length === 2);
  expect(restartedRuns()[1]!.laneId).toBe(restartedRuns()[0]!.laneId);
});

it('checks duplicate tool fingerprints while the original effect is still pending', async () => {
  let release!: () => void, writing!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { writing = resolve; });
  const results: Awaited<ReturnType<typeof tool>>[] = [];
  const brain = new BrainBoundary(async input => {
    const first = tool(input, 'memory_write', { content: 'original fact', tags: ['事实'] }, 'same-effect');
    await started;
    const duplicate = tool(input, 'memory_write', { content: 'original fact', tags: ['事实'] }, 'same-effect');
    try {
      const changed = await Promise.race([
        tool(input, 'memory_write', { content: 'different fact', tags: ['事实'] }, 'same-effect'),
        new Promise<never>((_resolve, reject) => { const timer = setTimeout(() => reject(new Error('A conflicting tool call waited for the original effect')), 1000); timer.unref(); }),
      ]);
      results.push(changed);
    } finally { release(); }
    results.push(await first, await duplicate); return '收到';
  });
  const { service, memory, scope } = await fixture(brain);
  memory.beforeWrite = async () => { writing(); await gate; };
  try {
    const source = await send(service, scope.conversationId, '你好', 'tools');
    await waitFor(() => service.store.getEvent(source.event.id)?.status === 'done');
    expect(results.map(result => result.status)).toEqual([400, 200, 200]);
    expect(memory.attempts).toHaveLength(1); expect(memory.writes).toHaveLength(1);
  } finally { release(); }
});

it('cancels an unknown native turn after source withdrawal and never replays it after restart', async () => {
  const brain = new BrainBoundary(async () => { throw new BotDshDeliveryUnknownError('native stream detached'); });
  const f = await fixture(brain), source = await send(f.service, f.scope.conversationId, 'secret pending source', 'unknown-source');
  await waitFor(() => f.service.store.getEvent(source.event.id)?.status === 'queued' && brain.calls.length === 1);
  f.memory.deletions.set('unknown-note', { revision: '1', sourceEventIds: [source.event.id], sourceMessageIds: [source.message.id] });
  await f.service.handle({ type: 'memory.forget', ...f.scope, id: 'unknown-note' });
  await waitFor(() => brain.stops.some(input => input.eventId === source.event.id));
  expect(brain.stops.find(input => input.eventId === source.event.id)!.laneId).toBe(brain.calls[0]!.laneId);
  expect(f.service.store.getEvent(source.event.id)?.status).toBe('cancelled');
  await f.service.shutdown();
  const next = new BrainBoundary(), restarted = f.reopen(next);
  await restarted.handle({ type: 'state', conversationId: f.scope.conversationId });
  await new Promise(resolve => setTimeout(resolve, 30));
  expect(next.calls).toEqual([]); expect(restarted.store.getLane(source.event.laneId)?.epoch).toBe(2);
});
it.each(['unavailable','deny','revision','foreign'] as const)('does not withdraw on a mistaken model call in full mode (%s)', async mode => {
  let result: Awaited<ReturnType<typeof tool>> | undefined;
  let prompts = 0;
  const brain = new BrainBoundary(async input => {
    result = await tool(input, 'memory_forget', { id:'owned-note', ...(mode==='foreign' && {conversationId:'other'}) }, 'mistake');
    return '收到';
  });
  const f = await fixture(brain, undefined, mode==='unavailable' ? undefined : async () => {
    prompts++;
    if (mode==='revision') f.memory.plan = 'changed';
    return mode!=='deny';
  });
  f.service.store.setMetadata('approval-mode:'+f.scope.companionId, 'full');
  f.memory.deletions.set('owned-note', {revision:'1',sourceEventIds:[],sourceMessageIds:[]});
  const source = await send(f.service, f.scope.conversationId, '我之前给你的牌子上写的是什么？', 'model-read');
  await waitFor(() => f.service.store.getEvent(source.event.id)?.status === 'done');
  expect(prompts).toBe(mode==='deny' || mode==='revision' ? 1 : 0);
  expect(result?.body.ok).toBe(false);
  expect(f.memory.commits).toBe(0);
  expect(f.service.store.getMetadata('memory-forget-receipt:'+source.event.id+':mistake')).toBeFalsy();
});
it('commits a safe host confirmation for model memory_forget and fences old-context stream text through restart', async () => {
  let forgotten = false;
  const brain = new BrainBoundary(async input => {
    const result = await tool(input, 'memory_forget', { id: 'owned-note' }, 'forget-once'); forgotten = result.body.ok;
    input.onEvent?.({ type: 'text', text: 'OLD_SECRET_AFTER_FORGET', sequence: 9, receivedAt: new Date().toISOString() });
    return 'OLD_SECRET_AFTER_FORGET';
  });
  const f = await fixture(brain, undefined, async (_actor, _room, review) => {
    expect(review).toEqual({count:2,excerpt:'挂牌资料',group:false});
    expect(f.memory.commits).toBe(0);
    return true;
  }); f.memory.deletions.set('owned-note', { revision: '1', sourceEventIds: [], sourceMessageIds: [] });
  const source = await send(f.service, f.scope.conversationId, 'please-forget', 'model-forget');
  await waitFor(() => forgotten && f.service.store.getEvent(source.event.id)?.status === 'cancelled');
  expect(f.memory.commits).toBe(1);
  const state = (await f.service.handle({ type: 'state', conversationId: f.scope.conversationId })).snapshot!;
  expect(state.messages.filter(message => message.content === '已撤回这条记忆的使用。')).toHaveLength(1);
  expect(state.messages.find(message => message.id === source.event.replyMessageId)).toMatchObject({ status: 'cancelled', content: '' });
  expect(f.emitted.some(event => event.text?.includes('OLD_SECRET'))).toBe(false);
  expect(JSON.parse(f.service.store.getMetadata(`memory-forget-receipt:${source.event.id}:forget-once`)!)).toMatchObject({ id: 'owned-note', forgotten: true });
  await f.service.shutdown(); const next = new BrainBoundary(), restarted = f.reopen(next);
  const after = (await restarted.handle({ type: 'state', conversationId: f.scope.conversationId })).snapshot!;
  expect(after.messages.filter(message => message.content === '已撤回这条记忆的使用。')).toHaveLength(1); expect(next.calls).toEqual([]);
});
it('synchronizes committed tombstones after an uncertain forget failure without manufacturing a success receipt', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(new BrainBoundary(async () => { await gate; return 'OLD_UNCERTAIN_SECRET'; }));
  const source = await send(f.service, f.scope.conversationId, '待撤回来源', 'uncertain-forget'); await waitFor(() => f.brain.calls.length === 1);
  f.memory.forget = async scope => {
    f.memory.withdrawals.set(f.memory.domain(scope), { revision: '1', sourceEventIds: [source.event.id], sourceMessageIds: [source.message.id] });
    throw Object.assign(new Error('cleanup outcome unknown'), { code: 'MEMORY_OUTCOME_UNKNOWN' });
  };
  try {
    await expect(f.service.handle({ type: 'memory.forget', ...f.scope, id: 'unknown' })).rejects.toThrow('cleanup outcome unknown');
    expect(f.service.store.getLane(source.event.laneId)?.epoch).toBe(2); expect(f.service.store.getEvent(source.event.id)?.status).toBe('cancelled');
    release(); await new Promise(resolve => setTimeout(resolve, 20));
    expect(f.emitted.every(event => !event.text?.includes('OLD_UNCERTAIN_SECRET'))).toBe(true);
    const state = (await f.service.handle({ type: 'state', conversationId: f.scope.conversationId })).snapshot!;
    expect(state.messages.some(message => message.content === '已撤回这条记忆的使用。')).toBe(false);
  } finally { release(); }
});
