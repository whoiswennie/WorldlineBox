import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { BotService } from '../../src/main/companion-bot/service';
import { BotDshBrain, type BotDshRun, type BotDshResult } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService, type BotMemoryPrepared } from '../../src/main/companion-bot/memory-service';
import { BotMediaService } from '../../src/main/companion-bot/media-service';
import { PresenceArchive } from '../../src/main/companion-bot/presence-archive';
import type { BotEvent } from '../../src/shared/companion-bot';
import { nativeCallback as callTool } from '../fixtures/bot-native-service';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
function gate() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function until<T>(read: () => T | undefined | Promise<T | undefined>) {
  const end = Date.now() + 5000;
  for (;;) { const found = await read(); if (found !== undefined) return found; if (Date.now() >= end) throw new Error('Controlled service fixture timed out'); await new Promise(resolve => setTimeout(resolve, 5)); }
}
async function fixture(memoryError?: Error, replyText = '你好，我在。', assertMessageReady?: () => void) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-real-progress-')), preparation = gate(), completion = gate(), reported: unknown[] = [];
  let run: BotDshRun | undefined, prepares = 0;
  const runs: BotDshRun[] = [];
  const recalled = vi.fn<BotMemoryService['tool']>(async (scope, name) => ({ marker: 'memory-result', scope, name }));
  const wrote = vi.fn<BotMemoryService['remember']>(async () => ({ state: 'indexed', indexed: true, durable: true }));
  const inputs: Parameters<BotMemoryService['prepareTurn']>[0][] = [];
  const memory = new class extends BotMemoryService {
    override async prepareTurn(input: Parameters<BotMemoryService['prepareTurn']>[0]): Promise<BotMemoryPrepared> {
      prepares++; inputs.push(input); input.onPhase?.('recalling-memory'); await preparation.promise; if (memoryError) throw memoryError;
      return { requestId: input.requestId, inputHash: 'controlled', scope: input.scope, messages: input.messages, metadata: {}, nativeContext: '今日的 VCP 手记', events: [], status: 'ready' };
    }
    override tool(...args: Parameters<BotMemoryService['tool']>) { return recalled(...args); }
    override async finishTurn() { return { recorded: true }; }
    override async appendHistory() { return { archived: true }; }
    override async withdrawnSources() { return { revision: '0', sourceEventIds: [], sourceMessageIds: [] }; }
    override remember(...args: Parameters<BotMemoryService['remember']>) { return wrote(...args); }
    override async rememberReceipt() { return { found: false }; }
    override async catalog() { return { items: [], tags: [], total: 0 }; }
    override async close() {}
  }({ root, runtime: async () => { throw new Error('No native runtime for controlled fixture'); }, embedding: async () => { throw new Error('No paid embedding'); } });
  const host = vi.fn(async () => { throw new Error('Native adapter progress must not start DSH'); });
  const steer = vi.fn<BotDshBrain['send']>(async () => undefined);
  const brain = new class extends BotDshBrain {
    override async run(input: BotDshRun): Promise<BotDshResult> {
      if (input.laneId.startsWith('memory-encoder-')) return { text: '{"notes":[]}', sessionId: BotDshBrain.sessionId(input.laneId), eventId: input.eventId, status: 'succeeded', inputContextCommitted: true };
      runs.push(input); run = input; await completion.promise;
      return { text: replyText, sessionId: BotDshBrain.sessionId(input.laneId), eventId: input.eventId, status: 'succeeded', inputContextCommitted: true };
    }
    override send(...args: Parameters<BotDshBrain['send']>) { return steer(...args); }
    override async archive() {}
  }({ getHost: host });
  const events: BotEvent[] = [];
  const media = new BotMediaService({ root: path.join(root, 'media'), builtinRoot: path.resolve('resources/bot-stickers') });
  const service = new BotService({ root, brain, memory, media, model: () => ({ model: 'controlled-local', apiKey: 'never-used-fixture', baseUrl: 'http://127.0.0.1:9', apiFormat: 'openai_chat' }),
    assertMessageReady, onEvent: event => { events.push(event); }, report: error => { reported.push(error); } });
  const initial = (await service.handle({ type: 'state' })).snapshot!, conversationId = initial.conversations[0]!.id;
  cleanups.push(async () => { preparation.resolve(); completion.resolve(); await service.shutdown(); await media.close(); await rm(root, { recursive: true, force: true }); });
  const send = (content = '你好', room = conversationId) => service.handle({ type: 'message.send', conversationId: room, content, requestId: 'controlled' });
  const reply = async (room = conversationId, surface?: 'call') => (await service.handle({ type: 'state', conversationId: room, surface })).snapshot!.messages.find(message => message.senderId !== 'user');
  let sequence = 0;
  const emit = (type: string, text?: string, toolName?: string) => run!.onEvent?.({ type, text, toolName, nativeStep: 4, sequence: ++sequence, receivedAt: new Date().toISOString() });
  return { service, memory, brain, media, root, preparation, completion, reported, host, send, reply, emit, conversationId, steer, events, inputs, recalled, wrote, runs, get run() { return run; }, get prepares() { return prepares; } };
}

it('allows a short warmup before tracing and steers a follow-up without a duplicate OneRing preparation', async () => {
  const f = await fixture();
  const start = Date.now();
  vi.spyOn(f.memory, 'isBusy').mockImplementation(() => Date.now() - start < 450);
  f.preparation.resolve();
  const question = await f.send('青鹭湾观鸟的安排后来怎么改的？');
  const run = await until(() => f.run);
  expect(f.inputs[0]?.sourceMessageId).toBe(question.messageId);
  expect(run.memoryContext).toBe('今日的 VCP 手记');
  expect(run.system).toContain('thread');
  run.beforeSendTurn?.();
  f.emit('status');
  await f.service.handle({ type: 'message.send', conversationId: f.conversationId, content: '那后来呢？', delivery: 'steer', requestId: 'thread-supplement' });
  const command = await until(() => f.steer.mock.calls[0]);
  const envelope = JSON.parse(command[1].text);
  expect(envelope.message.content).toBe('那后来呢？');
  expect(envelope.memoryInstruction).toContain('thread');
  expect(f.prepares).toBe(1);
  f.completion.resolve();
});

it('keeps other attached apps when reading a conversation from before game removal', async () => {
  const { service, conversationId } = await fixture();
  const room = service.store.getConversation(conversationId)!;
  const apps = ['music', 'cabin-world', 'video'];
  service.store.setMetadata('chat-apps:' + room.id + ':' + room.revision, JSON.stringify({ apps }));
  const request = { type: 'message.send' as const, conversationId, content: '你好', requestId: 'legacy-apps' };
  const sent = await service.handle(request);
  service.store.setMetadata('message-apps:' + sent.messageId, JSON.stringify(apps));
  service.store.setMetadata('app-ingress:' + room.id + ':' + request.requestId, JSON.stringify(apps));
  const state = (await service.handle({ type: 'state', conversationId })).snapshot!;
  expect(state.chatRuntime?.apps).toEqual(['music', 'video']);
  expect(state.messages.find(item => item.id === sent.messageId)?.apps).toEqual(['music', 'video']);
  expect((await service.handle(request)).messageId).toBe(sent.messageId);
});

it('rejects new desktop, call, mobile and world messages before queueing and allows an explicit resend after startup', async () => {
  let ready = false;
  const f = await fixture(undefined, undefined, () => { if (!ready) throw Error('DSH 正在启动，本次消息未发送'); });
  const base = { type: 'message.send' as const, conversationId: f.conversationId, content: 'hello', requestId: 'mobile-attempt' };
  const phone = { id: 'mobile:phone', kind: 'mobile' as const, label: 'Android' };
  for (const attempt of [
    () => f.service.handle({ ...base, requestId: 'desktop' }),
    () => f.service.handle({ ...base, surface: 'call', requestId: 'call' }),
    () => f.service.handle(base, phone),
    () => f.service.handle({ ...base, type: 'world.event' }),
  ]) await expect(attempt()).rejects.toThrow('本次消息未发送');
  expect((await f.service.handle({ type: 'state', conversationId: f.conversationId })).snapshot!.messages).toHaveLength(0);
  ready = true;
  expect(f.service.store.ingressExists(f.conversationId, base.requestId)).toBe(false);
  const receipt = await f.service.handle(base, phone);
  ready = false;
  expect((await f.service.handle(base, phone)).messageId).toBe(receipt.messageId);
});

it('rechecks DSH before enqueue when the host was stopped during asynchronous message preparation', async () => {
  const check = vi.fn().mockImplementationOnce(() => {}).mockImplementation(() => { throw Error('DSH 已关闭'); });
  const f = await fixture(undefined, undefined, check);
  await expect(f.send()).rejects.toThrow('DSH 已关闭');
  expect(f.service.store.ingressExists(f.conversationId, 'controlled')).toBe(false);
});

it('can immediately stop a prepared reply before its native turn was sent', async () => {
  const f = await fixture();
  f.preparation.resolve();
  const receipt = await f.send();
  const run = await until(() => f.run);
  expect(f.service.store.getMetadata('native-input:' + run.eventId)).toBeTruthy();
  await f.service.handle({ type: 'reply.cancel', messageId: receipt.replyMessageIds![0]! });
  expect(run.signal?.aborted).toBe(true);
  expect(f.service.store.getEvent(run.eventId)?.status).toBe('cancelled');
  expect(f.service.store.getMetadata('native-stop:' + run.eventId)).toBeFalsy();
  expect((await f.reply())?.execution?.interruption?.state).toBe('ready');
  expect(f.host).not.toHaveBeenCalled();
});

it('returns a tracked call reply after it falls off the recent page and is cancelled without publication', async () => {
  const { service, conversationId } = await fixture();
  const store = service.store;
  const add = (room: string) => store.enqueue({ conversationId: room, senderId: 'user', content: '一条消息' }).events[0]!;
  const first = add(conversationId);
  for (let i = 0; i < 41; i++) store.cancelEvent(add(conversationId).id);
  const otherRoom = store.openDirect(store.createCompanion({ name: '另一位伙伴', persona: '日常陪伴' }).id);
  const other = add(otherRoom.id);
  const state = { type: 'state' as const, conversationId, surface: 'call' as const };
  expect((await service.handle(state)).snapshot!.messages.some(message => message.id === first.replyMessageId)).toBe(false);
  const tracked = { ...state, callReplyIds: [first.replyMessageId, other.replyMessageId] };
  const replies = async () => (await service.handle(tracked)).snapshot!.messages;
  expect(await replies()).toContainEqual(expect.objectContaining({ id: first.replyMessageId, status: 'queued' }));
  store.cancelEvent(first.id);
  const after = await replies();
  expect(after).toContainEqual(expect.objectContaining({ id: first.replyMessageId, status: 'cancelled' }));
  expect(after.some(message => message.id === other.replyMessageId)).toBe(false);
});

it.each([undefined, 'call' as const])('interrupts the current reply after speech is accepted and prioritizes the new question (%s)', async surface => {
  const f = await fixture();
  const stop = vi.spyOn(f.brain, 'cancelDurable').mockImplementation(async input => ({
    accepted: true, eventId: input.eventId, sessionId: BotDshBrain.sessionId(input.laneId),
  }));
  f.preparation.resolve();
  const send = (content: string, requestId: string, options: { topicId?: string; delivery?: 'interrupt' | 'queue'; attachmentIds?: string[] } = {}) =>
    f.service.handle({ type: 'message.send', conversationId: f.conversationId, content, requestId, surface, ...options });
  const first = await send('旧问题', 'first');
  const active = await until(() => f.run);
  active.beforeSendTurn?.();
  f.emit('status');
  const state = () => f.service.handle({ type: 'state', conversationId: f.conversationId });
  const topicId = (await state()).snapshot!.chatRuntime!.topic!.id;
  const attachment = path.join(f.root, '稍后处理.txt');
  await writeFile(attachment, '这属于普通排队消息。');
  const [file] = await f.media.importFiles({ conversationId: f.conversationId, paths: [attachment] });
  const queued = await send('已经排队的消息', 'older-queued', { topicId, delivery: 'queue', attachmentIds: [file!.id] });
  await expect(send('无法投递的问题', 'rejected', { delivery: 'interrupt', topicId: 'unknown-topic' })).rejects.toThrow();
  expect(active.signal?.aborted).toBe(false);

  const receipt = await send('先回答这个问题', 'priority', { delivery: 'interrupt', topicId });
  expect(receipt.interruptedReplyIds).toEqual(first.replyMessageIds);
  expect(active.signal?.aborted).toBe(true);
  await until(() => stop.mock.calls[0]);
  expect(stop).toHaveBeenCalledWith(expect.objectContaining({ eventId: active.eventId, laneId: active.laneId }), false);
  expect(f.service.store.getMessage(first.replyMessageIds![0]!)?.status).toBe('cancelled');
  expect(f.service.store.getMessage(queued.replyMessageIds![0]!)?.status).toBe('queued');
  const next = await until(() => f.run?.eventId !== active.eventId ? f.run : undefined);
  expect(next.laneId).toBe(active.laneId);
  expect(JSON.parse(next.prompt).message.content).toBe('先回答这个问题');
  expect(JSON.parse(next.prompt).files ?? []).toHaveLength(0);
  expect(await send('先回答这个问题', 'priority', { delivery: 'interrupt', topicId })).toEqual(receipt);
  expect(next.signal?.aborted).toBe(false);
  expect(f.steer).not.toHaveBeenCalled();

  f.completion.resolve();
  const last = await until(() => f.run?.eventId !== next.eventId ? f.run : undefined);
  expect(JSON.parse(last.prompt).message.content).toMatch(/^已经排队的消息/u);
  expect(JSON.parse(last.prompt).files).toMatchObject([{ id: file!.id }]);
});

it('automatically delivers speech captured during preparation to the same native turn in order', async () => {
  const f = await fixture();
  const first = await f.send();
  const state = () => f.service.handle({ type: 'state', conversationId: f.conversationId });
  const running = await until(async () => (await state()).snapshot?.chatRuntime?.running[0]);
  const input = { type: 'message.send' as const, conversationId: f.conversationId, delivery: 'steer' as const, surface: 'call' as const };
  const firstAddition = { ...input, content: '补充第一点', requestId: 'speech-1' };
  const supplement = await f.service.handle(firstAddition);
  expect(supplement).toMatchObject({ ok: true, guiding: true });
  expect(await f.service.handle(firstAddition)).toMatchObject({ messageId: supplement.messageId, guiding: true });
  await f.service.handle({ ...input, content: '补充第二点', requestId: 'speech-2' });
  const another = await f.service.handle({ type: 'topic.new', conversationId: f.conversationId, requestId: 'a-distinct-topic' });
  expect(another.topic?.id).not.toBe(running.topicId);
  const separate = await f.service.handle({ ...input, topicId: another.topic!.id, content: '另一个话题', requestId: 'speech-other-topic' });
  expect(separate.guiding).toBeUndefined();
  const during = (await state()).snapshot!;
  expect(during.chatRuntime?.running).toHaveLength(2);
  expect(during.chatRuntime?.queued).toEqual([]);
  expect(during.chatRuntime?.hiddenMessageIds).not.toContain(supplement.messageId);
  expect(during.messages.find(message => message.id === supplement.messageId)?.guidancePending).toBe(true);
  expect(supplement.replyMessageIds).toEqual(first.replyMessageIds);
  expect(f.steer).not.toHaveBeenCalled();

  f.preparation.resolve();
  const run = await until(() => f.runs.find(item => item.eventId === f.service.store.eventForReply(running.messageId)?.id));
  run.onAdmitted?.();
  await until(() => f.steer.mock.calls[1]);
  expect(f.steer.mock.calls.map(([lane, item]) => [lane, item.eventId, JSON.parse(item.text).message.content]))
    .toEqual([[run.laneId, run.eventId, '补充第一点'], [run.laneId, run.eventId, '补充第二点']]);
  expect((await state()).snapshot?.chatRuntime?.hiddenMessageIds).not.toContain(running.messageId);
  expect((await state()).snapshot?.messages.find(message => message.id === first.replyMessageIds![0])?.status).toBe('running');
});

it('keeps a long call alive across another call and a chat, steering only the addressed topic', async () => {
  const f = await fixture();
  const { service, conversationId } = f;
  const send = (content: string, topicId: string, call = true) => service.handle({
    type: 'message.send', conversationId, content, requestId: content, topicId,
    ...(call && { surface: 'call' as const, delivery: 'steer' as const }),
  });
  const create = async (requestId: string) => (await service.handle({ type: 'topic.new', conversationId, requestId })).topic!.id;
  f.preparation.resolve();
  const a = await create('a');
  const [original, extra] = await Promise.all([send('任务 A', a), send('追加 A', a)]);
  expect(extra).toMatchObject({ guiding: true, replyMessageIds: original.replyMessageIds });
  const first = await until(() => f.runs[0]); first.onAdmitted?.();
  const b = await create('b'); await send('任务 B', b);
  const second = await until(() => f.runs[1]); second.onAdmitted?.();
  const c = await create('c'); await send('任务 C', c, false);
  const third = await until(() => f.runs[2]); third.onAdmitted?.();
  expect(new Set(f.runs.map(run => run.laneId)).size).toBe(3);
  expect((await send('追加 B', b, false)).guiding).toBe(true);
  expect((await send('再补充 A', a)).guiding).toBe(true);
  await until(() => f.steer.mock.calls[2]);
  expect(f.steer.mock.calls.map(([lane, command]) => [lane, command.eventId, JSON.parse(command.text).message.content]))
    .toEqual([[first.laneId,first.eventId,'追加 A'], [second.laneId,second.eventId,'追加 B'], [first.laneId,first.eventId,'再补充 A']]);
  const snapshot = (await service.handle({ type: 'state', conversationId })).snapshot!;
  expect(snapshot.chatRuntime).toMatchObject({ topic: { id: c }, queued: [] });
  expect(snapshot.chatTurns?.map(turn => [turn.topicId, turn.state])).toEqual([[a,'running'],[b,'running'],[c,'running']]);
  expect(f.runs).toHaveLength(3);
  expect(f.runs.every(item => !item.signal?.aborted)).toBe(true);
  vi.spyOn(f.brain, 'cancelDurable').mockImplementation(async input => ({
    accepted: true, eventId: input.eventId, sessionId: BotDshBrain.sessionId(input.laneId),
  }));
  const stopped = await service.handle({ type:'call.interrupt', conversationId, topicId:b, requestId:'stop-b',
    replies:snapshot.chatRuntime!.running.map(({messageId}) => ({messageId})) });
  expect(stopped.interruptedReplyIds).toEqual([service.store.getEvent(second.eventId)?.replyMessageId]);
  expect(f.runs.map(item => item.signal?.aborted)).toEqual([false,true,false]);
});

it('delivers a typed supplement with its attachment once during an active chat turn', async () => {
  const f = await fixture();
  f.preparation.resolve();
  await f.send();
  const run = await until(() => f.run);
  run.beforeSendTurn?.();
  f.emit('status');
  const state = () => f.service.handle({ type: 'state', conversationId: f.conversationId });
  const topicId = (await state()).snapshot!.chatRuntime!.topic!.id;
  const attachment = path.join(f.root, '补充说明.txt');
  await writeFile(attachment, '只登录 DSH。');
  const [file] = await f.media.importFiles({ conversationId:f.conversationId, paths:[attachment] });
  const input = { type:'message.send' as const, conversationId:f.conversationId, delivery:'steer' as const,
    requestId:'typed-supplement', topicId, content:'不需要安装插件', attachmentIds:[file!.id] };
  const sent = await f.service.handle(input);
  expect(sent.guiding).toBe(true);
  await until(() => f.steer.mock.calls[0]);
  expect((await f.service.handle(input)).messageId).toBe(sent.messageId);
  expect(f.steer).toHaveBeenCalledOnce();
  const [lane, item] = f.steer.mock.calls[0]!;
  expect([lane,item.eventId]).toEqual([run.laneId,run.eventId]);
  expect(JSON.parse(item.text)).toMatchObject({message:{content:expect.stringContaining(input.content)},files:[{id:file!.id}]});
  expect(f.service.store.getMessage(sent.messageId!)?.content).toBe(input.content);
});

it('runs a speech supplement in the same topic if the native turn rejects it as already finished', async () => {
  const f = await fixture();
  f.preparation.resolve();
  await f.send();
  const first = await until(() => f.run);
  f.emit('status');
  f.steer.mockRejectedValueOnce(Object.assign(Error('Turn finished'), { code: 'BOT_GUIDANCE_NOT_ACCEPTED' }));
  const result = await f.service.handle({ type: 'message.send', conversationId: f.conversationId,
    content: '补充一个要求', delivery: 'steer', requestId: 'speech-late' });
  expect(result.guiding).toBe(true);
  const state = () => f.service.handle({ type: 'state', conversationId: f.conversationId });
  await until(async () => (await state()).snapshot?.chatRuntime?.queued.find(item => item.messageId === result.messageId && item.state === 'queued'));
  f.completion.resolve();
  const next = await until(() => f.run?.eventId !== first.eventId ? f.run : undefined);
  expect(next.laneId).toBe(first.laneId);
  expect(JSON.parse(next.prompt).message.content).toBe('补充一个要求');
});
it('projects actual memory/model/compaction/tool phases, retaining text across tools and returning to generation without token-wide snapshots', async () => {
  const f = await fixture(); await f.send();
  await until(async () => (await f.reply())?.progress?.phase === 'recalling-memory' ? true : undefined);
  f.preparation.resolve(); await until(() => f.run);
  expect((await f.reply())?.progress?.phase).toBe('waiting-model');
  f.emit('text_stream', '先答一半'); expect(await f.reply()).toMatchObject({ content: '先答一半', progress: { phase: 'generating' } });
  f.emit('tool_call', undefined, 'memory_history'); expect(await f.reply()).toMatchObject({ content: '先答一半', progress: { phase: 'using-tool', toolName: 'memory_history' } });
  f.emit('tool_reconciling', undefined, 'memory_history'); expect((await f.reply())?.progress).toEqual({ phase: 'using-tool', toolName: 'memory_history' });
  f.emit('tool_result'); expect((await f.reply())?.progress?.phase).toBe('preparing-context');
  f.emit('context_compacting'); expect((await f.reply())?.progress?.phase).toBe('compacting-context');
  f.emit('model_request'); expect((await f.reply())?.progress?.phase).toBe('waiting-model');
  f.emit('text_stream', '继续回答'); expect(await f.reply()).toMatchObject({ content: '继续回答', progress: { phase: 'generating' } });
  f.completion.resolve(); await until(async () => (await f.reply())?.status === 'sent' ? true : undefined);
  expect((await f.reply())?.progress).toBeUndefined(); expect(f.host).not.toHaveBeenCalled();
});
it('projects only the current step and short tool description into meeting progress', async () => {
  const f = await fixture();
  const meeting = (await f.service.handle({ type: 'call.open', conversationId: f.conversationId })).conversationId!;
  expect(meeting).toBe(f.conversationId);
  const sent = await f.service.handle({ type: 'message.send', conversationId: meeting, surface: 'call', content: '看一下文件', requestId: 'controlled' });
  f.preparation.resolve(); await until(() => f.run);
  f.emit('reasoning', '内部推理正文');
  f.emit('tool_call', JSON.stringify({ description: '核对两份文件', command: 'SECRET' }), 'shell');
  const active = await f.reply(meeting, 'call');
  expect(active?.id).toBe(sent.replyMessageIds?.[0]);
  expect((await f.reply())?.id).toBe(active?.id);
  expect(active).toMatchObject({ execution: { steps: [] }, progress: { phase: 'using-tool', toolName: 'shell', activity: { step: 4, summary: '核对两份文件' } } });
  expect(JSON.stringify(active)).not.toMatch(/SECRET|内部推理正文/u);
  f.emit('tool_result', '原始工具输出');
  expect((await f.reply(meeting, 'call'))?.progress).toEqual({ phase: 'preparing-context', toolName: undefined, activity: { step: 4, summary: undefined } });
  f.completion.resolve(); await until(async () => (await f.reply(meeting))?.status === 'sent' ? true : undefined);
  expect((await f.reply(meeting))?.progress).toBeUndefined();
  expect((await f.reply())?.parts?.some(part => part.presentation && part.text === '你好，我在。')).toBe(true);
});
it.each(['call', 'pet'] as const)('keeps a successful quiet %s observation offstage', async surface => {
  const f = await fixture(undefined, surface === 'pet' ? '[[保持安静]]' : '');
  await f.service.handle({ type: 'user.identity', name: '阿蓝', bio: '爱读小说。' });
  f.preparation.resolve();
  const record = new PresenceArchive().add(f.conversationId, 'screen', new Uint8Array([1]));
  const response = f.service.presenceTarget(f.conversationId, surface).observe({
    records: [record], frames: [{ kind: 'keyframe', timestamps: ['00:00:00.000'], jpeg: 'AQ==' }],
    subtitles: [], sources: [{ kind: 'screen', from: 0, to: 0 }],
  }, new AbortController().signal);
  const run = await until(() => f.run);
  expect(run.workerTools).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'call_present' })]));
  if (surface === 'pet') {
    expect(run.system).toContain('桌面悬浮球');
    expect(run.system).not.toContain('视频会面');
    expect(JSON.parse(run.prompt).stage).toMatchObject({ desktopMode: 'compact', expressions: [], motions: [], gestures: [] });
  } else expect(run.system).toContain('视频会面');
  expect(run.memoryContext).toBe('今日的 VCP 手记');
  expect(run.audience?.conversationId).toBe(f.conversationId);
  const scope = f.inputs[0]!.scope;
  expect(scope.conversationId).toBe(f.conversationId);
  expect(JSON.parse(run.prompt).delivery.userProfile).toEqual({ name: '阿蓝', bio: '爱读小说。' });
  const tools = run.workerTools?.map(tool => tool.name);
  expect(tools).toEqual(expect.arrayContaining(['companion_apps', 'agent_memory_scopes', 'memory_list', 'memory_search', 'memory_read', 'memory_history', 'memory_recall_details', 'memory_write']));
  expect(tools).not.toContain('chat_read_message');
  expect(await callTool(run, 'memory_search', { query: '以前约好怎么打招呼' })).toMatchObject({ ok: true, result: { marker: 'memory-result', scope } });
  const other = f.service.store.openDirect(f.service.store.createCompanion({ name: '另一位', persona: '测试' }).id);
  expect(await callTool(run, 'memory_search', { query: '别人的资料', conversationId: other.id })).toMatchObject({ ok: false });
  expect(f.recalled).toHaveBeenCalledTimes(1);
  expect(await callTool(run, 'companion_contact', {})).toMatchObject({ ok: false });
  expect(await callTool(run, 'memory_forget', { id: 'existing' })).toMatchObject({ ok: false });
  expect(f.wrote).not.toHaveBeenCalled();
  if (surface === 'pet') {
    const input = { content: '一起写完了第一篇短篇小说。', tags: ['写作'] };
    expect(await callTool(run, 'memory_write', { ...input, conversationId: other.id })).toMatchObject({ ok: false });
    for (let i = 0; i < 2; i++) expect(await callTool(run, 'memory_write', input, 'diary')).toMatchObject({ ok: true, result: { state: 'indexed' } });
    expect(await callTool(run, 'memory_write', { ...input, tags: ['短篇小说'] }, 'same-diary-new-call'))
      .toMatchObject({ ok: true, result: { written: false } });
    expect(f.wrote).toHaveBeenCalledTimes(1);
    expect(f.wrote.mock.calls[0]?.slice(0, 2)).toEqual([scope, expect.objectContaining({ sourceRootEventId: run.eventId, content: input.content })]);
  }
  expect(JSON.parse(run.prompt).observation.keyframes[0].timestamp).toBe('00:00:00.000');
  f.completion.resolve();
  const result = await response;
  expect(result?.reaction).toBe('');
  const reply = await f.reply(f.conversationId, 'call');
  expect(reply?.parts?.length ?? 0).toBe(0);
});
it('preempts an admitted observation when a user message arrives even without a renderer status poll', async () => {
  const f = await fixture(), target = f.service.presenceTarget(f.conversationId, 'call');
  f.preparation.resolve();
  const record = new PresenceArchive().add(f.conversationId, 'screen', new Uint8Array([1]));
  const observed = target.observe({ records: [record], frames: [{ kind: 'keyframe', timestamps: ['00:00:00.000'], jpeg: 'AQ==' }],
    sources: [{ kind: 'screen', from: 0, to: 0 }], subtitles: [] }, new AbortController().signal);
  const background = await until(() => f.run);
  expect(target.busy()).toBe(false);
  const message = await f.send();
  expect(message.ok).toBe(true);
  expect(await observed).toBeUndefined();
  expect(background.signal?.aborted).toBe(true);
  expect(target.busy()).toBe(true);
});
it('carries a quiet observation into the next heartbeat of the same topic', async () => {
  const note = '文档标题已更新。', f = await fixture(undefined, '[[保持安静]]' + note);
  const target = f.service.presenceTarget(f.conversationId, 'pet');
  f.preparation.resolve();
  const record = new PresenceArchive().add(f.conversationId, 'screen', new Uint8Array([1]));
  const sample = { records: [record], frames: [{ kind: 'keyframe' as const, timestamps: ['00:00:00.000'], jpeg: 'AQ==' }],
    subtitles: [], sources: [{ kind: 'screen' as const, from: 0, to: 0 }] };
  f.completion.resolve();
  const first = await target.observe(sample, new AbortController().signal);
  expect(first).toMatchObject({ reaction: '', note });
  await target.observe(sample, new AbortController().signal);
  expect(JSON.parse(f.run!.prompt).observation.previousObservations).toEqual([note]);
  const { scope } = f.inputs[0]!;
  f.service.store.rotateDomain(scope.companionId, scope.securityDomainId);
  await target.observe(sample, new AbortController().signal);
  expect(JSON.parse(f.run!.prompt).observation.previousObservations).toEqual([]);
});

it.each(['chat', 'call-text', 'call-voice'] as const)('runs %s input through the same private VCP context and scoped active search', async channel => {
  const f = await fixture(), room = f.conversationId;
  const content = channel === 'call-voice' ? '这句已经通过本地语音转写' : '我们上次约定了什么？';
  if (channel !== 'chat') expect((await f.service.handle({ type: 'call.open', conversationId: room })).conversationId).toBe(room);
  await f.service.handle({ type: 'message.send', conversationId: room, requestId: crypto.randomUUID(), content,
    ...(channel !== 'chat' && { surface: 'call' }), ...(channel === 'call-voice' && { delivery: 'interrupt' }) });
  f.preparation.resolve();
  const run = await until(() => f.run);
  expect(f.inputs[0]?.messages.at(-1)).toMatchObject({ role: 'user', content });
  expect(run.memoryContext).toBe('今日的 VCP 手记');
  expect(run.workerTools?.some(tool => tool.name === 'call_present')).toBe(channel !== 'chat');
  expect(await callTool(run, 'memory_search', { query: content })).toMatchObject({ ok: true, result: { scope: f.inputs[0]!.scope, name: 'memory_search' } });
  f.completion.resolve();
});
it.each(['MEMORY_SESSION_CLOSED', 'MEMORY_PROVIDER_UNAVAILABLE'])('continues a fresh native chat with deferred memory when optional recall fails (%s)', async code => {
  const original = Object.assign(new Error('Optional native recall is temporarily unavailable'), { code }), f = await fixture(original);
  await f.send(); await until(() => f.prepares ? true : undefined); f.preparation.resolve();
  const run = await until(() => f.run);
  expect(run.memoryContext).toBe(''); expect(f.service.store.getMetadata('native-memory-prepared:' + run.eventId)).toBe('deferred');
  expect(f.reported).toContain(original); f.completion.resolve();
  await until(async () => (await f.reply())?.status === 'sent' ? true : undefined);
});
it('stops a new turn if recall reports a source withdrawal', async () => {
  const f = await fixture(Object.assign(new Error('Source was withdrawn'), { code: 'MEMORY_SOURCE_WITHDRAWN' }));
  await f.send(); f.preparation.resolve(); await until(async () => (await f.reply())?.status === 'failed' ? true : undefined);
  expect(f.run).toBeUndefined();
});
it('keeps ordinary chat in topic history when the companion decides against writing a diary', async () => {
  const f = await fixture(); await f.send('刚刚我们一起讨论了桌面整理，尚未动手。'); f.preparation.resolve(); await until(() => f.run); f.completion.resolve();
  await until(async () => (await f.reply())?.status === 'sent' ? true : undefined);
  const companionId = f.service.store.getConversation(f.conversationId)!.memberIds.find(id => id !== 'user')!;
  const scope = { companionId, conversationId: f.conversationId, securityDomainId: f.service.store.getConversation(f.conversationId)!.securityDomainId };
  const response = await f.service.handle({ type: 'memory.catalog', companionId, conversationId: f.conversationId, limit: 24 });
  expect(response.memory).toMatchObject({ total: 0, activity: { originals: expect.any(Object) } });
  expect(f.service.store.memoryActivity(scope)).toHaveProperty('originals');
  expect(f.host).not.toHaveBeenCalled();
});
