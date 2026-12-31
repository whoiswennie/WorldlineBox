import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotScheduler } from '../../src/main/companion-bot/scheduler';
import { BotTopics } from '../../src/main/companion-bot/topics';
import type { BotClaim } from '../../src/main/companion-bot/types';

let store: BotStore, scheduler: BotScheduler | undefined;
const tick = () => new Promise<void>(resolve => setImmediate(resolve));
beforeEach(() => { store = new BotStore(':memory:'); store.createCompanion({ id: 'alice', name: 'Alice', persona: '认真' }); store.createCompanion({ id: 'bob', name: 'Bob', persona: '直接' }); });
afterEach(async () => { await scheduler?.close(100); scheduler = undefined; store.close(); });
it('runs lanes in parallel while preserving order within one lane', async () => {
  const a = store.openDirect('alice'), b = store.openDirect('bob');
  const a1 = store.enqueue({ conversationId: a.id, senderId: 'user', content: 'a1' }).events[0]!;
  const a2 = store.enqueue({ conversationId: a.id, senderId: 'user', content: 'a2' }).events[0]!;
  const b1 = store.enqueue({ conversationId: b.id, senderId: 'user', content: 'b1' }).events[0]!;
  const started: BotClaim[] = [], finish = new Map<string, () => void>();
  scheduler = new BotScheduler(store, { concurrency: 2, handle: async claim => {
    started.push(claim); await new Promise<void>(resolve => finish.set(claim.event.id, resolve));
    store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: claim.event.content });
  } });
  scheduler.start(); await tick();
  expect(started.map(claim => claim.event.id)).toEqual([a1.id, b1.id]);
  finish.get(a1.id)!(); await tick(); expect(started.map(claim => claim.event.id)).toEqual([a1.id, b1.id, a2.id]);
  finish.get(b1.id)!(); finish.get(a2.id)!(); await tick();
  expect(store.getEvent(a2.id)?.status).toBe('done'); expect(scheduler.runningCount).toBe(0);
});
it('runs distinct topics of one companion in parallel while keeping one turn per topic', async () => {
  const room = store.openDirect('alice'), topics = new BotTopics(store);
  const firstTopic = topics.create(room.id, 'topic-a', '话题 A'), secondTopic = topics.create(room.id, 'topic-b', '话题 B');
  const first = store.enqueue({ conversationId: room.id, senderId: 'user', content: 'a1' }).events[0]!;
  const second = store.enqueue({ conversationId: room.id, senderId: 'user', content: 'b1' }).events[0]!;
  const later = store.enqueue({ conversationId: room.id, senderId: 'user', content: 'a2' }).events[0]!;
  topics.bind([first], firstTopic); topics.bind([second], secondTopic); topics.bind([later], firstTopic);
  const started: BotClaim[] = [], finish = new Map<string, () => void>();
  scheduler = new BotScheduler(store, { concurrency: 3, parallelTopics: true, serialCompanions: false, handle: async claim => {
    started.push(claim); await new Promise<void>(resolve => finish.set(claim.event.id, resolve));
    store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: claim.event.content });
  } });
  scheduler.start(); await tick();
  expect(started.map(claim => claim.event.id)).toEqual([first.id, second.id]);
  expect(store.getEvent(later.id)?.status).toBe('queued');
  finish.get(first.id)!(); await tick(); expect(started.map(claim => claim.event.id)).toEqual([first.id, second.id, later.id]);
  finish.get(second.id)!(); finish.get(later.id)!(); await tick();
});
it('runs bound call and chat topics even with both shared limits full, without admitting a second turn on one topic', async () => {
  store.updateCompanion('alice', { name: 'Alice', workerConcurrency: 1 });
  const topics = new BotTopics(store), room = store.openDirect('alice'), shared = store.openDirect('bob');
  const enqueue = (content: string, call: boolean, topic = topics.create(room.id, content)) => {
    const event = store.enqueue({ conversationId: room.id, senderId: 'user', content,
      payload: call ? { surface: 'call', delivery: 'steer' } : {} }).events[0]!;
    topics.bind([event], topic);
    return event;
  };
  const busy = store.enqueue({ conversationId: shared.id, senderId: 'user', content: '共享工作' }).events[0]!;
  const finish = new Map<string, () => void>();
  scheduler = new BotScheduler(store, { concurrency: 1, parallelTopics: true, serialCompanions: false, handle: async claim => {
    await new Promise<void>(resolve => finish.set(claim.event.id, resolve));
    store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: '完成' });
  } });
  scheduler.start(); await tick();
  const firstTopic = topics.create(room.id, 'A');
  const first = enqueue('call A', true, firstTopic), later = enqueue('same A', false, firstTopic);
  const other = [enqueue('call B', true), enqueue('chat C', false), enqueue('chat D', false), enqueue('call E', true)];
  store.createCompanion({ id: 'charlie', name: 'Charlie', persona: '友好' });
  const blocked = store.enqueue({ conversationId: store.openDirect('charlie').id, senderId: 'user', content: '另一项共享工作' }).events[0]!;
  scheduler.wake(); await tick();
  expect(scheduler.runningCount).toBe(6);
  expect(topics.runtime(room.id).running).toHaveLength(5);
  expect(store.getEvent(later.id)?.status).toBe('queued');
  expect(store.getEvent(blocked.id)?.status).toBe('queued');
  finish.get(first.id)!(); await tick();
  expect(store.getEvent(later.id)?.status).toBe('running');
  expect(other.every(event => store.getEvent(event.id)?.status === 'running')).toBe(true);
  for (const event of [later, ...other, busy]) finish.get(event.id)!();
  await tick(); finish.get(blocked.id)!(); await tick();
  expect(scheduler.runningCount).toBe(0);
});
it('turns a thrown handler into a terminal failure so later input can run', async () => {
  const conversation = store.openDirect('alice');
  const first = store.enqueue({ conversationId: conversation.id, senderId: 'user', content: 'bad' }).events[0]!;
  const next = store.enqueue({ conversationId: conversation.id, senderId: 'user', content: 'good' }).events[0]!;
  const onError = vi.fn();
  scheduler = new BotScheduler(store, { onError, handle: async claim => {
    if (claim.event.id === first.id) throw new Error('provider unavailable');
    store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: '恢复可用' });
  } });
  scheduler.start(); await tick(); await tick();
  expect(store.getEvent(first.id)?.status).toBe('failed'); expect(store.getEvent(next.id)?.status).toBe('done'); expect(onError).toHaveBeenCalledOnce();
});
it('releases its slot after cancellation even when a broken handler ignores AbortSignal forever', async () => {
  const room = store.openDirect('alice');
  const first = store.enqueue({ conversationId: room.id, senderId: 'user', content: 'first' }).events[0]!;
  const next = store.enqueue({ conversationId: room.id, senderId: 'user', content: 'next' }).events[0]!;
  scheduler = new BotScheduler(store, { concurrency: 1, handle: async claim => {
    if (claim.event.id === first.id) return new Promise<void>(() => undefined);
    store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: '可继续' });
  } });
  scheduler.start(); await tick(); scheduler.cancel(first.id); await tick(); await tick();
  expect(store.getEvent(next.id)?.status).toBe('done'); expect(scheduler.runningCount).toBe(0);
});
it('cancels a running event without allowing its late handler to publish', async () => {
  const conversation = store.openDirect('alice');
  const event = store.enqueue({ conversationId: conversation.id, senderId: 'user', content: 'cancel' }).events[0]!;
  let finish: (() => void) | undefined, signal: AbortSignal | undefined, accepted: boolean | undefined;
  scheduler = new BotScheduler(store, { handle: async (claim, incomingSignal) => {
    signal = incomingSignal; await new Promise<void>(resolve => { finish = resolve; });
    accepted = store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: '迟到答案' });
  } });
  scheduler.start(); await tick(); expect(scheduler.cancel(event.id)).toBe(true); expect(signal?.aborted).toBe(true);
  finish!(); await tick(); expect(accepted).toBe(false); expect(store.getMessage(event.replyMessageId)?.status).toBe('cancelled');
});
it('shutdown fences active work and preserves it for the next runtime', async () => {
  const conversation = store.openDirect('alice');
  const event = store.enqueue({ conversationId: conversation.id, senderId: 'user', content: 'resume' }).events[0]!;
  scheduler = new BotScheduler(store, { handle: async (_claim, signal) => {
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  } });
  scheduler.start(); await tick(); await scheduler.close();
  expect(store.getEvent(event.id)?.status).toBe('queued');
  const resumed = store.claim({ workerId: 'next-runtime' }); expect(resumed?.event.id).toBe(event.id);
});
it('drains the actual cancelled handler after its scheduling wrapper has already released the slot', async () => {
  const room = store.openDirect('alice'), event = store.enqueue({ conversationId: room.id, senderId: 'user', content: 'prepare files' }).events[0]!;
  let release: (() => void) | undefined, cleanupFinished = false;
  scheduler = new BotScheduler(store, { handle: async () => { await new Promise<void>(resolve => { release = resolve; }); cleanupFinished = true; } });
  scheduler.start(); await tick(); scheduler.cancel(event.id); await tick(); expect(scheduler.runningCount).toBe(0);
  let closed = false; const closing = scheduler.close(500).then(() => { closed = true; });
  await tick(); expect(closed).toBe(false); expect(cleanupFinished).toBe(false);
  release!(); await closing; expect(cleanupFinished).toBe(true);
});
it('bounds shutdown when the underlying provider ignores cancellation forever', async () => {
  const room = store.openDirect('alice'), event = store.enqueue({ conversationId: room.id, senderId: 'user', content: 'blocked provider' }).events[0]!;
  scheduler = new BotScheduler(store, { handle: async () => new Promise<void>(() => undefined) }); scheduler.start(); await tick();
  const started = performance.now(); await scheduler.close(30);
  expect(performance.now() - started).toBeGreaterThanOrEqual(20); expect(performance.now() - started).toBeLessThan(1000);
  expect(store.getEvent(event.id)?.status).toBe('queued');
});
it('detects a handler that silently returns without a durable outcome', async () => {
  const conversation = store.openDirect('alice');
  const event = store.enqueue({ conversationId: conversation.id, senderId: 'user', content: 'no-result' }).events[0]!;
  scheduler = new BotScheduler(store, { handle: async () => {} }); scheduler.start(); await tick();
  expect(store.getEvent(event.id)?.status).toBe('failed'); expect(store.getMessage(event.replyMessageId)?.error).toContain('未提交');
});
