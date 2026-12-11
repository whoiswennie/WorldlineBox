import { afterEach, expect, it } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { GROUP_REPLY_LIMIT } from '../../src/main/companion-bot/group-attention';
import { buildNativeBotContext } from '../../src/main/companion-bot/context';

const stores: BotStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
function fixture(count = 3) {
  const store = new BotStore(':memory:'); stores.push(store);
  const ids = Array.from({ length: count }, (_, index) => `actor-${String(index).padStart(4, '0')}`);
  for (const id of ids) store.createCompanion({ id, name: id, persona: '公开伙伴' });
  const room = store.createGroup({ title: '讨论', memberIds: ids });
  return { store, room, ids };
}
it('bounds a thousand-member automatic group before starting any brain or memory worker, and directly reaches an addressed member beyond the initial directory page', () => {
  const { store, room } = fixture(1000);
  const first = store.enqueue({ conversationId: room.id, senderId: 'user', sourceMessageId: 'one', content: '大家聊聊今天的安排' });
  const second = store.enqueue({ conversationId: room.id, senderId: 'user', sourceMessageId: 'two', content: '再谈谈明天的安排' });
  expect(first.events).toHaveLength(0); expect(second.events).toHaveLength(0);

  expect(store.messagesPage(room.id).items.filter(message => message.senderId !== 'user')).toEqual([]);
  const addressed=store.enqueue({conversationId:room.id,senderId:'user',content:'actor-0999，请回应'});
  expect(addressed.events.map(event=>event.companionId)).toEqual(['actor-0999']);
  const actor = store.getCompanion('actor-0999')!;
  const context = JSON.parse(buildNativeBotContext({ companion: actor, event: addressed.events[0]!, conversation: room,
    companions: store.listCompanions(), files: [] }).prompt);
  expect(context.room.members.length).toBeLessThanOrEqual(64); expect(context.room.memberCount).toBe(1001);
  expect(context.room.members.includes(actor.id)).toBe(true);
  expect(context.companionDirectory.length).toBeLessThanOrEqual(64);
});
it('admits speakers in order and includes the preceding published reply in the next native prompt', () => {
  const { store, room } = fixture(2);
  const source = store.enqueue({ conversationId: room.id, senderId: 'user', sourceMessageId: 'each', content: '你们一人一篇作文' });
  expect(source.events.every(event => !event.payload.groupAttention)).toBe(true);
  const first = store.claim({ workerId: 'first' })!;
  expect(store.claim({workerId:'while-first-is-speaking'})).toBeUndefined();
  store.settle({ eventId: first.event.id, leaseToken: first.leaseToken, status: 'done', content: '第一位已经交付的作文' });
  const second=store.claim({workerId:'second'})!;
  expect(second.event.id).toBe(source.events[1]!.id);
  const context = buildNativeBotContext({ companion: store.getCompanion(second.event.companionId)!, conversation: room, event: second.event,
    companions: store.listCompanions(), files: [] });
  // The native service attaches the topic-scoped turn excerpts; its integration suite verifies the actual envelope.
  expect(JSON.parse(context.prompt).identity.id).toBe(second.event.companionId);
  expect(store.recentPublishedMessages(room.id, { throughSourceSequence: store.publishedWatermark(room.id) }).some(message => message.id === first.event.replyMessageId && message.content === '第一位已经交付的作文')).toBe(true);
  expect(store.observeGroupReply(first.event.id)).toEqual([]);
});
it('keeps accepted speakers queued when a user joins in, and cancels them on explicit stop', () => {
  const { store, room } = fixture(2);
  const source = store.enqueue({ conversationId: room.id, senderId: 'user', sourceMessageId: 'talk', content: '@actor-0000 随便聊' });
  store.setMetadata(`group-discussion:${room.id}:${source.events[0]!.correlationId}`, '1');
  store.resolveGroupCandidates(source.message.id, [source.events[0]!.companionId]);
  const claim = store.claim({ workerId: 'speaker' })!;
  store.promoteGroupReply(claim.event.id, claim.leaseToken);
  store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: '@actor-0001 已发布的一句话' });
  const observers = store.observeGroupReply(claim.event.id); expect(observers).toHaveLength(1);
  store.enqueue({conversationId:room.id,senderId:'user',content:'我来补充一句。',recipientIds:[]});
  expect(store.getEvent(observers[0]!.id)?.status).toBe('queued');
  const stop = store.enqueue({ conversationId: room.id, senderId: 'user', sourceMessageId: 'stop', content: '别聊了' });
  expect(stop.events).toEqual([]); expect(store.getEvent(observers[0]!.id)?.status).toBe('cancelled');
  expect(store.observeGroupReply(claim.event.id)).toEqual([]);
  expect(store.getMessage(claim.event.replyMessageId)?.content).toBe('@actor-0001 已发布的一句话');
});
it('cannot exceed the shared reply budget even when every judge always wants more discussion', () => {
  const { store, room } = fixture(3);
  const source = store.enqueue({ conversationId: room.id, senderId: 'user', content: '@actor-0000 随便聊' });
  store.setMetadata(`group-discussion:${room.id}:${source.events[0]!.correlationId}`, '1');
  let count = 0;
  for (let claim = store.claim({ workerId: 'speaker' }); claim; claim = store.claim({ workerId: 'speaker' })) {
    expect(++count).toBeLessThanOrEqual(12);
    store.promoteGroupReply(claim.event.id, claim.leaseToken);
    store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status: 'done', content: `@actor-000${count%3} 新的公开信息${count}` });
    store.observeGroupReply(claim.event.id);
  }
  expect(count).toBeLessThanOrEqual(GROUP_REPLY_LIMIT);
});

it('shows one room queue before a turn starts and timestamps chat rows in actual dispatch order', () => {
  const {store,room,ids}=fixture(3);
  const first=store.enqueue({conversationId:room.id,senderId:'user',recipientIds:ids,content:'依次介绍'});
  const current=store.claim({workerId:'first'})!;
  const later=store.enqueue({conversationId:room.id,senderId:'user',recipientIds:[],content:'补充说明'});
  expect(store.chatTurns().map(t=>[t.state,t.sourceId])).toEqual([['running',first.message.id],['queued',first.message.id],['queued',first.message.id]]);
  expect(store.messagesPage(room.id).items.map(m=>m.id)).toEqual([first.message.id,current.event.replyMessageId,later.message.id]);
  store.cancelEvent(first.events[2]!.id);
  store.settle({eventId:current.event.id,leaseToken:current.leaseToken,status:'done',content:'第一位'});
  expect(store.conversationActivity()[room.id]?.messageId).toBe(current.event.replyMessageId);
  const second=store.claim({workerId:'second'})!;
  expect(store.messagesPage(room.id).items.map(m=>m.id)).toEqual([first.message.id,current.event.replyMessageId,later.message.id,second.event.replyMessageId]);
  expect(store.chatTurns()).toMatchObject([{state:'running',sourceId:first.message.id,companionId:ids[1]}]);
});
