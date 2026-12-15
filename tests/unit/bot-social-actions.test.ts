import { afterEach, expect, it, vi } from 'vitest';
import { BotDshBrain, type BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { nativeCallback, nativeServiceFixture, NativeServiceMemory, waitNative } from '../fixtures/bot-native-service';

const closes: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); vi.restoreAllMocks(); });
async function fixture(run: (input: BotDshRun) => Promise<string>) {
  const f = await nativeServiceFixture(run);
  closes.push(f.close);
  const { store } = f.service;
  for (const [id, name] of [['host', '主持人'], ['old', '老朋友'], ['one', '小一'], ['two', '小二']] as const)
    store.createCompanion({ id, name, persona: name });
  const group = store.createGroup({ title: '现有群', memberIds: ['host', 'old'], participationMode: 'mentions' });
  const direct = store.openDirect('host');
  const send = async (content: string, room = group.id, quoteMessageId?: string) => {
    await f.service.handle({type:'app.connect',appId:'box',conversationId:room});
    const result = await f.service.handle({ type:'message.send', conversationId:room, requestId:crypto.randomUUID(), content, quoteMessageId });
    const replyId = result.replyMessageIds?.[0];
    if (!replyId) throw Error(result.error || 'Missing reply');
    await waitNative(() => ['sent', 'failed', 'cancelled'].includes(store.getMessage(replyId)?.status ?? ''));
    return store.getMessage(replyId)!;
  };
  return { ...f, store, group, direct, send };
}
const groupCall = (input: BotDshRun, key: string, args: object) =>
  nativeCallback(input, 'companion_group', { nativeSessionId: BotDshBrain.sessionId(input.laneId), ...args }, key);

const retract = (input: BotDshRun, conversationId: string, messageId: string, key = 'withdraw') =>
  nativeCallback(input, 'chat_retract_message', { nativeSessionId:BotDshBrain.sessionId(input.laneId), conversationId, messageId }, key);
const mockWithdrawals = () => vi.spyOn(NativeServiceMemory.prototype, 'withdrawSources')
  .mockImplementation(async (_scope, sources) => ({ ...sources, withdrawn: true, revision: '1' }));

it.each(['latest', 'id', 'quote'])('withdraws exactly the requested own text reply by %s and prevents stale DSH reuse', async mode => {
  const sync = mockWithdrawals();
  let target = '', requested = false;
  const f = await fixture(async input => {
    if (!target) return '保密的旧回答';
    if (requested) return '完成后正常继续。';
    const receipt = await retract(input, f.direct.id, target);
    expect(receipt.result, receipt.error).toMatchObject({ status:'scheduled', messageId: target });
    expect(await retract(input, f.direct.id, target)).toEqual(receipt);
    expect(f.store.getMessage(target)?.content).toBe('保密的旧回答');
    requested = true;
    return '此回复发出后撤回。';
  });
  const original = await f.send('保留的用户问题', f.direct.id);
  target = original.id;
  const question = f.store.getEvent(original.eventId)!.sourceMessageRecordId;
  const command = mode === 'latest' ? '撤回你上一条消息' : mode === 'quote' ? '撤回这条消息' : '删除消息 ' + target;
  const response = await f.send(command, f.direct.id, mode === 'quote' ? target : undefined);
  expect(response.status, response.error).toBe('sent');
  await waitNative(() => sync.mock.calls.length > 0);
  expect(sync.mock.calls[0]?.[1]).toMatchObject({ mode: 'isolated-chat-message', sourceMessageIds:[target], sourceEventIds:[original.eventId] });
  expect(f.store.getMessage(target)).toMatchObject({ status:'cancelled', content:'' });
  expect(f.store.replyParts(target)).toEqual([]);
  expect(f.store.messagesPage(f.direct.id).items.map(m => m.content)).toEqual(['保留的用户问题', command, '此回复发出后撤回。']);
  expect([...f.store.withdrawnIn('host', f.direct.securityDomainId, [target, question, response.id])]).toEqual([target]);
  const next = await f.send('继续聊其他话题', f.direct.id);
  expect(next.status, next.error).toBe('sent');
  expect(f.calls.at(-1)?.laneId).not.toBe(f.calls[1]?.laneId);
  expect(f.calls.at(-1)?.prompt).not.toContain('保密的旧回答');
});

it('requires express owner instructions and the exact target, and preserves the reply when delivery fails', async () => {
  let target = '', question = '', checked = 0;
  const f = await fixture(async input => {
    if (!target) return '保留这条消息';
    const command = f.store.getEvent(input.eventId)!.content;
    if (command === '删除消息 ' + target) {
      expect((await retract(input, f.direct.id, target)).ok).toBe(true);
      throw Error('交付失败');
    }
    expect((await retract(input, f.group.id, target, 'foreign')).ok).toBe(false);
    expect((await retract(input, f.direct.id, target, 'denied')).ok).toBe(false);
    expect((await retract(input, f.direct.id, question, 'user')).ok).toBe(false);
    checked++;
    return '没有撤回。';
  });
  const original = await f.send('普通消息', f.direct.id);
  target = original.id;
  question = f.store.getEvent(original.eventId)!.sourceMessageRecordId;
  for (const command of ['不要撤回你上一条消息', '撤回这条消息', '删除消息 ' + question, '撤回你上一条消息']) {
    const result = await f.send(command, f.direct.id);
    expect(result.status, result.error).toBe('sent');
  }
  expect(checked).toBe(4);
  const failed = await f.send('删除消息 ' + target, f.direct.id);
  expect(failed.status).toBe('failed');
  expect(f.store.getMessage(target)?.content).toBe('保留这条消息');
  expect(f.store.withdrawnMessagesPage({ companionId:'host',conversationId:f.direct.id,securityDomainId:f.direct.securityDomainId }).items).toEqual([]);
});

it('propagates a named group withdrawal to every participating memory without touching other members’ replies', async () => {
  const sync = mockWithdrawals();
  let target = '';
  const f = await fixture(async input => {
    if (!target) return '群内旧回答';
    const receipt = await retract(input, f.group.id, target);
    expect(receipt.result, receipt.error).toMatchObject({ status: 'scheduled' });
    return '本轮交付后撤回。';
  });
  const original = await f.send('@主持人 说一句话');
  target = original.id;
  const response = await f.send('@主持人 撤回你上一条消息');
  expect(response.status, response.error).toBe('sent');
  await waitNative(() => sync.mock.calls.length >= 2);
  const ids = sync.mock.calls.map(([scope, input]) => [scope.companionId, input.sourceMessageIds, input.sourceEventIds]);
  expect(ids).toEqual(expect.arrayContaining([['host', [target], [original.eventId]], ['old', [target], []]]));
  expect(f.store.messagesPage(f.group.id).items.map(item => item.id)).not.toContain(target);
});

it('atomically invites two members in the current group after replying, retaining the old ACL until delivery', async () => {
  const f = await fixture(async input => {
    const invite = (id: string) => groupCall(input, id, { operation: 'invite', conversationId: f.group.id, memberIds: [id] });
    const first = await invite('one');
    expect(first.result).toMatchObject({ status: 'scheduled', memberIds: expect.arrayContaining(['one', 'host', 'old', 'user']) });
    expect(await invite('one')).toEqual(first);
    expect((await invite('two')).result).toMatchObject({ status: 'scheduled', memberIds: expect.arrayContaining(['one', 'two']) });
    expect(f.store.getConversation(f.group.id)?.memberIds).toEqual(f.group.memberIds);
    return '本轮结束后邀请两位新朋友。';
  });
  const message = await f.send('@主持人 邀请小一和小二');
  expect(message.status, message.error).toBe('sent');
  expect(f.store.getConversation(f.group.id)).toMatchObject({ revision: f.group.revision + 1, memberIds: ['host', 'old', 'one', 'two', 'user'] });
  expect(JSON.parse(f.store.getMetadata('effect:' + message.eventId + ':one')!).result.status).toBe('applied');
});

it('discards a current-group invitation on failed delivery and does not add an outsider to a different group', async () => {
  let rejected = false;
  const f = await fixture(async input => {
    const foreign = await groupCall(input, 'elsewhere', { operation: 'invite', conversationId: other.id, memberIds: ['two'] });
    rejected = foreign.result?.code === 'conversation_out_of_scope';
    await groupCall(input, 'here', { operation: 'invite', conversationId: f.group.id, memberIds: ['one'] });
    throw Error('发送中断');
  });
  const other = f.store.createGroup({ title: '其他群', memberIds: ['host', 'old'], reuseMembers: false });
  const message = await f.send('@主持人 邀请小一');
  expect(rejected).toBe(true);
  expect(message.status).toBe('failed');
  expect(f.store.getConversation(f.group.id)?.memberIds).toEqual(f.group.memberIds);
  expect(f.store.getConversation(other.id)?.memberIds).toEqual(other.memberIds);
});

it('applies a private-chat invitation once and rejects disabled targets, removed members and non-member senders', async () => {
  const f = await fixture(async input => {
    const invite = () => groupCall(input, 'invite', { operation: 'invite', conversationId: f.group.id, memberIds: ['one'] });
    const accepted = await invite();
    expect(accepted.result).toMatchObject({ status: 'applied' });
    expect(await invite()).toEqual(accepted);
    expect(f.store.getConversation(f.group.id)?.memberIds).toContain('one');
    const rejected = await nativeCallback(input, 'companion_contact', { companionId:'two', message:'问候' });
    expect(rejected.ok).toBe(false);
    expect((await groupCall(input, 'disabled', { operation:'send', conversationId:f.group.id, message:'提醒', recipientIds:['two'] })).ok).toBe(false);
    f.store.updateMembers(f.group.id, ['one']);
    expect((await groupCall(input, 'removed', { operation:'send', conversationId:f.group.id, message:'问候' })).ok).toBe(false);
    return '已核实成员。';
  });
  f.store.setCompanionEnabled('two', false);
  const message = await f.send('请邀请小一加入现有群', f.direct.id);
  expect(message.status, message.error).toBe('sent');
  expect(f.store.messagesPage(f.group.id).items).toHaveLength(0);
  expect(f.store.conversations().some(room => room.kind === 'peer')).toBe(false);
});
