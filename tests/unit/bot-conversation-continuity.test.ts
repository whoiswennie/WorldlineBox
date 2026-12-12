import { afterEach, expect, it } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotConversationContinuity, botConversationReadSchema } from '../../src/main/companion-bot/conversation-continuity';

const stores: BotStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });
function fixture() {
  const store = new BotStore(':memory:'); stores.push(store);
  for (const id of ['claude', 'fish', 'other']) store.createCompanion({ id, name: id, persona: id });
  const direct = store.openDirect('claude'), fishDirect = store.openDirect('fish'), peer = store.openPeer('claude', 'fish');
  const say = (sender: string, content: string) => store.enqueue({ conversationId: peer.id, senderId: sender,
    source: 'companion', recipientIds: [sender === 'claude' ? 'fish' : 'claude'], content });
  const question = () => store.enqueue({ conversationId: direct.id, senderId: 'user', content: '大肥鱼刚才跟你聊什么？' }).events[0]!;
  return { store, direct, fishDirect, peer, say, question, reader: new BotConversationContinuity(store) };
}
it('reads an actual peer response immediately even while the recipient event is still queued and no VCP exists', () => {
  const f = fixture(); f.say('claude', '最近忙什么？'); const fish = f.say('fish', '在烤海盐曲奇，等会儿分你一份。'), event = f.question();
  expect(f.store.getEvent(fish.events[0]!.id)?.status).toBe('queued');
  const result = f.reader.read(event, { operation: 'read', conversationId: f.peer.id });
  expect(result).toMatchObject({ sourceConversation: { id: f.peer.id, kind: 'peer' }, source: 'published-chat-journal' });
  expect(JSON.stringify(result)).toContain('海盐曲奇');
  const hint = f.reader.activity(event)!;
  expect(hint.conversations).toContainEqual(expect.objectContaining({ conversationId: f.peer.id, lastMessageId: fish.message.id, senderId: 'fish' }));
  expect(JSON.stringify(hint)).not.toContain('海盐曲奇');
});
it('reads both incoming and outgoing peer speech and explicitly opens another companion’s user chat while keeping internal Worker receipts out', () => {
  const f = fixture(), request = f.say('claude', '请先把天气查好。'); f.say('fish', '已经收到你的话，正在查。');
  // A historical internal receipt remains in the journal but is not public peer speech.
  f.store.taskTransaction(sql => sql.prepare('INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
    'legacy-private-receipt', 'legacy-task-event', f.peer.id, 'task-service', 'task-service', 'service', 'PRIVATE_WEATHER_16.6', 'sent', 'task_done', request.message.correlationId, request.message.createdAt));
  f.store.enqueue({ conversationId: f.fishDirect.id, senderId: 'user', recipientIds: [], content: 'FISH_USER_PRIVATE_SECRET' });
  const event = f.question(), value = JSON.stringify(f.reader.read(event, { operation: 'read', conversationId: f.peer.id }));
  expect(value).toContain('请先把天气查好'); expect(value).toContain('已经收到你的话');
  expect(value).not.toMatch(/PRIVATE_WORKER|PRIVATE_WEATHER|FISH_USER_PRIVATE/u);
  expect(JSON.stringify(f.reader.read(event, { operation:'read', conversationId:f.fishDirect.id }))).toContain('FISH_USER_PRIVATE_SECRET');
  const notice = f.store.messagesPage(f.peer.id).items.find(message => message.kind === 'task_done')!;
  expect(() => f.reader.read(event, { operation: 'message', conversationId: f.peer.id, messageId: notice.id })).toThrow('可回查');
  expect(f.store.messagesPage(f.peer.id).items.some(message => message.content === 'PRIVATE_WEATHER_16.6')).toBe(true);
});
it('paginates real publication order and reads long Unicode messages in full without replaying tasks', () => {
  const f = fixture(), text = '海盐🍪曲奇，今天已经回复。'.repeat(130), first = f.say('fish', text);
  f.say('claude', '听起来很好吃。'); const event = f.question();
  const latest = f.reader.read(event, { operation: 'read', conversationId: f.peer.id, limit: 1 });
  expect(latest).toMatchObject({ hasMore: true, messages: [expect.objectContaining({ senderId: 'claude' })] });
  const older = f.reader.read(event, { operation: 'read', conversationId: f.peer.id, before: 'nextBefore' in latest ? Number(latest.nextBefore) : 0, limit: 1 });
  expect(older).toMatchObject({ hasMore: false, messages: [expect.objectContaining({ id: first.message.id, contentIsPreview: true })] });
  let offset = 0, complete = '';
  while (true) {
    const part = f.reader.read(event, { operation: 'message', conversationId: f.peer.id, messageId: first.message.id, offset, limit: 300 });
    if (!('text' in part)) throw new Error('Expected a full-message page');
    complete += part.text;
    if (part.nextOffset === undefined) break;
    offset = part.nextOffset;
  }
  expect(complete).toBe(text);
});
it('retains cross-conversation source dependencies and refuses withdrawn public data while preserving the UI journal', () => {
  const f = fixture(), sent = f.say('fish', '要撤回的公开原话。'), event = f.question();
  f.reader.read(event, { operation: 'read', conversationId: f.peer.id });
  expect(f.reader.read(event, { operation: 'list' })).toMatchObject({ source: 'published-chat-journal' });
  f.store.withdrawSources('claude', f.peer.securityDomainId, [sent.message.id]);
  expect(f.store.peerWithdrawalTargets('claude', f.peer.securityDomainId)).toContainEqual({ conversationId: f.direct.id, messageId: event.replyMessageId });
  expect(f.reader.activity(event)?.conversations.some(room => room.lastMessageId === sent.message.id)).toBe(false);
  expect(JSON.stringify(f.reader.read(event, { operation: 'read', conversationId: f.peer.id }))).not.toContain('要撤回的公开原话');
  expect(() => f.reader.read(event, { operation: 'message', conversationId: f.peer.id, messageId: sent.message.id })).toThrow('可回查');
  expect(f.store.getMessage(sent.message.id)?.content).toBe('要撤回的公开原话。');
});
it('keeps peer assignments out of user chats while user-directed lookup can inspect newly published messages', () => {
  const f = fixture(), peerEvent = f.say('fish', '你好Claude').events[0]!;
  expect(f.reader.activity(peerEvent)).toBeUndefined();
  expect(() => f.reader.read(peerEvent, {operation:'read',conversationId:f.direct.id})).toThrow('可见范围');
  const event = f.question(), future = f.store.enqueue({ conversationId: f.direct.id, senderId: 'user', content: 'FUTURE_NEW_REQUEST' }).message;
  expect(JSON.stringify(f.reader.read(event, { operation: 'read', conversationId: f.direct.id }))).toContain('FUTURE_NEW_REQUEST');
  expect(f.reader.read(event, {operation:'message',conversationId:f.direct.id,messageId:future.id})).toMatchObject({text:expect.stringContaining('FUTURE_NEW_REQUEST')});
  expect(botConversationReadSchema.safeParse({ operation: 'read', conversationId: f.peer.id, owner: 'fish' }).success).toBe(false);
});

it('finds archived rooms by name only and keeps parallel groups with the same roster independent', () => {
  const f = fixture(), event = f.question();
  const rooms = ['验收·甲','验收·乙','其他'].map(title=>f.store.createGroup({title,memberIds:['fish','other'],reuseMembers:false}));
  rooms.forEach((room,i)=>f.store.enqueue({conversationId:room.id,senderId:'user',recipientIds:[],content:'验收报告 '+i}));
  f.store.setConversationArchived(rooms[0]!.id,true);
  const readList = (cursor?:string) => f.reader.read(event,{operation:'list',name:'验收',limit:1,cursor});
  const first = readList();
  if (!('scopes' in first) || !first.scopes || !first.nextCursor) throw Error('Expected directory cursor');
  const next = readList(first.nextCursor);
  if (!('scopes' in next) || !next.scopes) throw Error('Expected second directory page');
  expect([...first.scopes,...next.scopes].map(room=>[room.title,room.archived]).sort()).toEqual([['验收·乙',false],['验收·甲',true]].sort());
  expect(f.reader.read(event,{operation:'read',conversationId:rooms[0]!.id})).toMatchObject({messages:[{content:'验收报告 0'}]});
  f.store.enqueue({conversationId:rooms[0]!.id,senderId:'user',recipientIds:[],content:'新消息'});
  expect(f.store.getConversation(rooms[0]!.id)?.archived).toBeFalsy();
  f.store.setConversationArchived(rooms[1]!.id,true);
  f.store.setConversationArchived(rooms[1]!.id,false);
  expect(f.store.messagesPage(rooms[1]!.id).items.map(item=>item.content)).toEqual(['验收报告 1']);
});

it('prevents looking up private briefings by title, room or message while preserving shared task discussion', () => {
  const f = fixture(), peer = f.say('fish','确认一下公开发言').events[0]!;
  const secret = f.store.openPeer('fish','other');
  const card = f.store.enqueue({conversationId:secret.id, senderId:'fish', source:'companion', content:'私下给另一人的牌', recipientIds:['other']}).message;
  const group = f.store.createGroup({title:'公开讨论',memberIds:['claude','fish','other']});
  const unrelated = f.store.createGroup({title:'另一个群',memberIds:['claude','fish'],reuseMembers:false});
  const groupEvent = f.store.enqueue({conversationId:group.id, senderId:'fish', source:'companion', content:'请按顺序发言',
    correlationId:peer.correlationId,recipientIds:['claude']}).events[0]!;
  expect(f.reader.sharedGroups(peer)).toEqual([{id:group.id,title:group.title,readOnly:true,turnScheduled:true}]);
  expect(f.reader.sharedGroups(groupEvent)).toEqual([]);
  for (const event of [groupEvent,peer]) {
    const list = JSON.stringify(f.reader.read(event,{operation:'list'}));
    expect(list).not.toContain(secret.id);
    expect(list).not.toContain(unrelated.id);
    expect(list).toContain(group.id);
    expect(() => f.reader.read(event,{operation:'message',conversationId:secret.id,messageId:card.id})).toThrow('可见范围');
    expect(() => f.reader.read(event,{operation:'read',conversationId:unrelated.id})).toThrow('可见范围');
    expect(JSON.stringify(f.reader.read(event,{operation:'read',conversationId:group.id}))).toContain('请按顺序发言');
  }
  expect(() => f.reader.read(groupEvent,{operation:'read',conversationId:f.peer.id})).toThrow('可见范围');
  // A moderator can announce rules without waking anyone. In that case
  // there is no inbox event for the room yet, only a task-bound topic.
  f.store.taskTransaction(sql => {
    sql.prepare('INSERT INTO bot_native_topics(id,conversation_id,acl_revision,title,created_at,updated_at,activity_at) VALUES(?,?,?,?,?,?,?)')
      .run('initial-rules',unrelated.id,unrelated.revision,'约定',peer.receivedAt,peer.receivedAt,peer.receivedAt);
    sql.prepare('INSERT INTO bot_group_task_topics(topic_id,source_event_id) VALUES(?,?)').run('initial-rules',peer.id);
  });
  expect(f.reader.read(peer,{operation:'read',conversationId:unrelated.id})).toMatchObject({messages:[]});
  expect(f.reader.sharedGroups(peer)).toContainEqual({id:unrelated.id,title:unrelated.title,readOnly:true,turnScheduled:false});
});
