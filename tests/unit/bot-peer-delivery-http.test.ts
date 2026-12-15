import { afterEach, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { nativeServiceFixture, nativeCallback, waitNative } from '../fixtures/bot-native-service';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
const closes: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of closes.splice(0)) await close(); });
it('returns the committed peer report when a requested private file delivery fails and reads it from a later conversation turn', async () => {
  const report = '已核验十九期。第十三期开始换篇。';
  const f = await nativeServiceFixture(async input => {
    const body = JSON.parse(input.prompt);
    if (body.identity.id === 'worker') return { text: report, artifacts: [{path: path.join(f.root, 'missing-private-file.csv')}] };
    if (body.delivery.kind === 'peer-results') {
      expect(body.delivery.peerReturn.results[0]).toMatchObject({ status: 'done', content: report, userDelivery: { state: 'failed' } });
      return '收到伙伴回信，用户文件投递失败。';
    }
    if (body.message.content === '上次交给谁了') {
      const progress=await nativeCallback(input,'agent_conversations',{operation:'progress'},'current-task-progress');
      expect(progress.result?.items).toEqual([]);
      const lookup = await nativeCallback(input, 'agent_conversations', { operation:'contacts', companionId:'worker' });
      const [item] = lookup.result!.items as Array<{peerReply: {readTool:string;readArgs:Record<string,unknown>}}>;
      expect(item).toMatchObject({ peerReply:{state:'published'}, userDirectDelivery:{state:'failed'} });
      const read = await nativeCallback(input, item!.peerReply.readTool, item!.peerReply.readArgs);
      expect(read.result?.text).toContain(report);
      return '已找到原报告。';
    }
    const sent = await nativeCallback(input, 'companion_contact', { companionId:'worker', destination:'user', message:'核实十九期并单独发给用户' });
    expect(sent.result).toMatchObject({ receipt:'accepted', messageId:expect.any(String) });
    return '委托已发出。';
  });
  closes.push(f.close);
  for (const id of ['owner','worker']) f.service.store.createCompanion({id,name:id,persona:id});
  const room = f.service.store.openDirect('owner');
  await f.service.handle({type:'app.connect',appId:'box',conversationId:room.id});
  const send = (content:string) => f.service.handle({type:'message.send',conversationId:room.id,content,requestId:content});
  const received = (text:string) => f.service.store.messagesPage(room.id).items.some(m=>m.content===text && m.status==='sent');
  await send('请核实'); await waitNative(()=>received('收到伙伴回信，用户文件投递失败。'));
  await f.service.handle({type:'topic.new',conversationId:room.id,requestId:'later-topic'});
  await send('上次交给谁了'); await waitNative(()=>received('已找到原报告。'));
  expect(f.service.store.messagesPage(f.service.store.openDirect('worker').id).items).toHaveLength(0);
});
it('creates one group and collects nine independent introductions back in the initiating topic', async () => {
  const peers = Array.from({length:9},(_,i) => 'member-' + i);
  let groupId = '', replies: string[] = [];
  const f = await nativeServiceFixture(async input => {
    const body = JSON.parse(input.prompt);
    if (peers.includes(body.identity.id)) return '介绍 ' + body.identity.id;
    if (body.delivery.kind === 'peer-results') {
      let before:unknown, cursor:unknown;
      const found = new Set<string>();
      do {
        const lookup = await nativeCallback(input,'agent_conversations',{operation:'progress',limit:4,before,cursor},'page-'+found.size);
        if (!lookup.ok) throw Error(lookup.error);
        const items = lookup.result?.items as {recipientId:string;available:boolean}[];
        expect(items.every(item=>item.available)).toBe(true);
        for (const item of items) found.add(item.recipientId);
        before=lookup.result?.nextBefore; cursor=lookup.result?.nextCursor;
      } while(before);
      expect([...found].sort()).toEqual([...peers].sort());
      replies = body.delivery.peerReturn.results.map((result:{content:string}) => result.content);
      return '介绍已齐。';
    }
    const args = {nativeSessionId:BotDshBrain.sessionId(input.laneId),operation:'create',title:'初次见面',memberIds:peers,message:'各位自我介绍。',topicTitle:'自我介绍'};
    const receipt = await nativeCallback(input,'companion_group',args,'invite-nine');
    if (!receipt.ok) throw Error(receipt.error);
    expect(receipt.result?.recipientIds).toEqual(peers);
    expect(await nativeCallback(input,'companion_group',args,'invite-nine')).toEqual(receipt);
    groupId = String(receipt.result?.conversationId);
    return '已邀请。';
  });
  closes.push(f.close);
  for (const id of ['host',...peers]) f.service.store.createCompanion({id,name:id,persona:id});
  const direct = f.service.store.openDirect('host');
  await f.service.handle({type:'app.connect',appId:'box',conversationId:direct.id});
  await f.service.handle({type:'message.send',conversationId:direct.id,content:'请拉群并做自我介绍',requestId:'test-group'});
  await waitNative(() => f.service.store.messagesPage(direct.id).items.some(m => m.status==='sent' && m.content==='介绍已齐。'));
  expect(replies.sort()).toEqual(peers.map(id => '介绍 ' + id).sort());
  const group = f.service.store.getConversation(groupId)!;
  expect(group.memberIds.sort()).toEqual(['user','host',...peers].sort());
  expect(f.service.store.messagesPage(group.id).items.filter(m=>m.status==='sent')).toHaveLength(10);
  expect(f.service.store.conversations().filter(r=>r.title==='初次见面')).toHaveLength(1);
});

it('uses separate peer sessions for new assignments and reuses the selected session for a follow-up', async () => {
  const topics: string[] = [], sessions: string[] = [];
  let groupId = '';
  const f = await nativeServiceFixture(async input => {
    const body = JSON.parse(input.prompt);
    if (body.identity.id==='worker') { sessions.push(input.laneId); return '完成 ' + body.message.content; }
    if (body.delivery.kind==='peer-results') return '已收到 ' + body.delivery.peerReturn.results[0].content;
    const message = body.message.content;
    const args = {companionId:'worker',message,...(message==='追问第一项' ? {topicId:topics[0]}
      : message==='核实颁奖' ? {newTopic:true,topicTitle:'颁奖核实'} : {topicTitle:message})};
    const sent = await nativeCallback(input,'companion_contact',args);
    if (!sent.ok) throw Error(sent.error);
    topics.push((sent.result?.topic as {id:string}).id);
    groupId = String(sent.result?.conversationId);
    return '已派发';
  });
  closes.push(f.close);
  for (const id of ['host','worker']) f.service.store.createCompanion({id,name:id,persona:id});
  const direct = f.service.store.openDirect('host');
  await f.service.handle({type:'app.connect',appId:'box',conversationId:direct.id});
  for (const content of ['整理剧集','核实颁奖','追问第一项','继续整理']) {
    await f.service.handle({type:'message.send',conversationId:direct.id,content,requestId:content});
    await waitNative(() => f.service.store.messagesPage(direct.id).items.some(m => m.status==='sent' && m.content==='已收到 完成 '+content));
  }
  expect(new Set(sessions).size).toBe(2);
  expect(sessions[2]).toBe(sessions[0]);
  expect(topics.slice(2)).toEqual([topics[0],topics[0]]);
  expect(sessions[3]).toBe(sessions[0]);
  const page = await f.service.handle({type:'state',surface:'chat',conversationId:groupId,viewTopicId:topics[0]});
  expect(page.snapshot?.messages.map(m=>m.content)).toEqual(['整理剧集','完成 整理剧集','追问第一项','完成 追问第一项','继续整理','完成 继续整理']);
  expect(page.snapshot?.messages.every(m=>m.topic?.id===topics[0])).toBe(true);
  await expect(f.service.handle({type:'topic.select',conversationId:groupId,topicId:topics[0]!})).rejects.toThrow('仅供旁观');
  const otherTopic = (await f.service.handle({type:'topic.new',conversationId:direct.id,requestId:'other-room'})).topic;
  expect(otherTopic).toBeDefined();
  await expect(f.service.handle({type:'state',surface:'chat',conversationId:groupId,viewTopicId:otherTopic!.id})).rejects.toThrow('话题不存在');
});

it('runs peer contact and recipient-authored user delivery through the native callback gateway', async () => {
  let peerId = '';
  const f = await nativeServiceFixture(async input => {
    const body = JSON.parse(input.prompt);
    if (body.identity.id === 'alice') {
      if (body.delivery.kind === 'peer-results') return 'Bob 已私发。';
      const result = await nativeCallback(input, 'companion_contact', { companionId: 'bob', destination: 'user', message: '请你亲自跟用户说下午好' });
      expect(result.status, result.error).toBe(200); peerId = String(result.result!.conversationId); return '已联系Bob';
    }
    expect(body.room.kind).toBe('peer'); expect(input.prompt).not.toContain('PRIVATE_SENTINEL');
    expect((await nativeCallback(input, 'companion_reply_user', { message: '下午好，我是Bob。' })).status).toBe(200);
    return '';
  }); closes.push(f.close);
  for (const id of ['alice', 'bob']) f.service.store.createCompanion({ id, name: id, persona: id });
  const direct = f.service.store.openDirect('alice'), target = f.service.store.openDirect('bob');
  f.service.store.enqueue({ conversationId: direct.id, senderId: 'user', content: 'PRIVATE_SENTINEL', recipientIds: [] });
  await f.service.handle({type:'app.connect',appId:'box',conversationId:direct.id});
  await f.service.handle({ type: 'message.send', conversationId: direct.id, content: '联系Bob问好', requestId: 'native-contact' });
  await waitNative(() => !!peerId && f.service.store.messagesPage(target.id).items.some(message => message.content === '下午好，我是Bob。'));
  expect(f.service.store.getConversation(peerId)).toMatchObject({ kind: 'peer', memberIds: ['alice', 'bob'] });
  expect(f.service.store.messagesPage(target.id).items.filter(message => message.senderId === 'bob')).toHaveLength(1);
});

it.each(['peer', 'user'] as const)('delivers a %s assignment after the coordinator’s call has been interrupted', async destination => {
  let originalEventId = '', returned = false, report = '';
  const f = await nativeServiceFixture(async input => {
    const { delivery, peerContact } = JSON.parse(input.prompt);
    if (delivery.kind === 'peer-results') {
      expect(delivery.peerReturn.results[0].userDirectDelivery).toBe(destination === 'user');
      returned = true;
      return destination === 'peer' ? '橘幼鲸的钓鱼结果：两条鱼。' : '橘幼鲸已在私聊中发来钓鱼报告。';
    }
    if (delivery.self.id === 'coordinator') {
      originalEventId = input.eventId;
      const relay = await nativeCallback(input, 'companion_contact', { companionId: 'fisher', message: '去钓鱼',
        ...(destination === 'user' && { destination }) });
      expect(relay.result).toMatchObject({ sent: true, destination });
      await waitNative(() => f.service.store.getEvent(originalEventId)?.status === 'cancelled');
      return '我已交给橘幼鲸。';
    }
    f.service.store.interruptMeetingReply(f.service.store.getEvent(originalEventId)!);
    expect(peerContact.responseDestination).toBe(destination === 'user' ? 'user-direct' : 'peer');
    if (destination === 'user') {
      const args = { message: '钓到了两条鱼。' };
      const receipt = await nativeCallback(input, 'companion_reply_user', args);
      expect(receipt.result).toMatchObject({ sent: true, senderId: 'fisher', recipientId: 'user' });
      expect(await nativeCallback(input, 'companion_reply_user', args)).toEqual(receipt);
      return { text: '我已私发钓鱼结果。', artifacts: [{ path: report }] };
    }
    for (const [name,args] of [
      ['companion_reply_user',{message:'这条只给委托伙伴'}],
      ['chat_send_sticker',{destination:'user',stickerId:'unresolved'}],
      ['companion_contact',{destination:'user',companionId:'coordinator',message:'转发给用户'}],
    ] as const) {
      const response = await nativeCallback(input,name,args);
      expect(response.result).toMatchObject({sent:false,code:'reply_in_current_conversation',recipientId:'coordinator'});
    }
    return '钓到了两条鱼。';
  });
  closes.push(f.close);
  for (const id of ['coordinator', 'fisher']) f.service.store.createCompanion({ id, name: id, persona: id });
  const direct = f.service.store.openDirect('coordinator'), target = f.service.store.openDirect('fisher');
  report = path.join(f.root, 'report.txt');
  await writeFile(report, '2 fish');
  await f.service.handle({type:'app.connect',appId:'box',conversationId:direct.id});
  await f.service.handle({ type: 'message.send', conversationId: direct.id, content: '请让橘幼鲸钓鱼。', requestId: 'interrupted-task' });
  await waitNative(() => returned && f.service.store.messagesPage(direct.id).items.some(item => item.status === 'sent' && item.senderId === 'coordinator'));
  const messages = f.service.store.messagesPage(target.id).items;
  if (destination === 'peer') {
    expect(messages).toEqual([]);
    expect(f.service.store.messagesPage(direct.id).items.some(item => item.content === '橘幼鲸的钓鱼结果：两条鱼。')).toBe(true);
  } else {
    expect(messages.filter(item => item.content === '钓到了两条鱼。')).toHaveLength(1);
    const file = messages.flatMap(item => item.attachments ?? []).find(ref => ref.name === 'report.txt')!;
    expect(await readFile((await f.media.getForAgent(target.id, file.id)).path, 'utf8')).toBe('2 fish');
  }
});

it('commits text, a real sticker, and a native file to the delegated user audience only', async () => {
  let stickerId = '', output = '', peerId = '', targetId = '', summary: unknown;
  const f = await nativeServiceFixture(async input => {
    const body = JSON.parse(input.prompt);
    if (body.delivery.kind === 'peer-results') {
      summary = body.delivery.peerReturn.results[0].userDelivery;
      return 'Delivery verified.';
    }
    if (body.identity.id === 'alice') {
      const contact = await nativeCallback(input, 'companion_contact', { companionId: 'bob', destination: 'user', message: 'Prepare a reply with an illustration and the report.' });
      expect(contact.ok).toBe(true);
      peerId = String(contact.result?.conversationId);
      return 'Assigned.';
    }
    expect(body.delivery.output).toMatchObject({ conversationRecipientIds: ['alice'],
      mediaDestination: 'user-direct', userDirect: { senderId: 'bob', recipientId: 'user' } });
    const text = await nativeCallback(input, 'companion_reply_user', { message: 'Here are the materials.', delivery: 'with-result' });
    expect(text.result).toMatchObject({ status: 'staged', conversationId: targetId, recipientId: 'user' });
    expect(f.service.store.messagesPage(targetId).items).toEqual([]);
    const sticker = await nativeCallback(input, 'chat_send_sticker', { stickerId });
    expect(sticker.result).toMatchObject({ status: 'staged', conversationId: targetId, attachmentIds: [stickerId] });
    expect(await nativeCallback(input, 'chat_send_sticker', { stickerId })).toEqual(sticker);
    return { text: 'Coordinator update.', artifacts: [{ path: output }] };
  });
  closes.push(f.close);
  for (const id of ['alice', 'bob']) f.service.store.createCompanion({ id, name: id, persona: id });
  const direct = f.service.store.openDirect('alice');
  targetId = f.service.store.openDirect('bob').id;
  const pack = (await f.media.listPacks({ conversationId: targetId })).find(item => item.builtin)!;
  stickerId = (await f.media.listStickers({ conversationId: targetId, packId: pack.id }))[0]!.id;
  output = path.join(f.root, 'report.csv');
  await writeFile(output, 'total\n42\n');
  await f.service.handle({type:'app.connect',appId:'box',conversationId:direct.id});
  await f.service.handle({ type: 'message.send', conversationId: direct.id, content: 'Please ask Bob for the materials.', requestId: 'deliver-assets' });
  await waitNative(() => summary !== undefined);
  const [message, ...duplicates] = f.service.store.messagesPage(targetId).items;
  expect(duplicates).toEqual([]);
  expect(message).toMatchObject({ conversationId: targetId, senderId: 'bob', content: 'Here are the materials.',
    attachments: [expect.objectContaining({ id: stickerId, kind: 'sticker' }), expect.objectContaining({ name: 'report.csv', kind: 'file' })] });
  expect(await readFile((await f.media.getForAgent(targetId, message!.attachments![1]!.id)).path, 'utf8')).toBe('total\n42\n');
  expect(f.service.store.messagesPage(peerId).items.every(item => !item.attachments?.length)).toBe(true);
  expect(summary).toMatchObject({ conversationId: targetId, messageId: message!.id, hasText: true, attachmentCount: 2 });
  expect(summary).not.toHaveProperty('content');
});

it('retains the original requester across same-name peers and delivers an attachment-only response after a nested return', async () => {
  let sourceFile = '', targetRoom = '', thirdPeer = '', continued = false;
  const f = await nativeServiceFixture(async input => {
    const body = JSON.parse(input.prompt);
    const self = body.delivery.self.id;
    if (self === 'alice') {
      if (body.delivery.kind === 'peer-results') return 'The task returned.';
      const relay = await nativeCallback(input, 'companion_contact',
        { companionId: 'bob', destination: 'user', message: 'Check the shared document and deliver it.', attachmentIds: [sourceFile] });
      expect(relay.ok, relay.error).toBe(true);
      return 'Delegated.';
    }
    if (self === 'bob' && body.delivery.kind === 'peer-request') {
      expect(body.delivery.assignment).toMatchObject({ requester: { id: 'alice' }, delegate: { id: 'bob' }, originalSender: { id: 'user' } });
      const file = body.files[0];
      expect(file.name).toBe('notes.txt');
      const prepared = await nativeCallback(input, 'companion_reply_user', { attachmentIds: [file.id], delivery: 'with-result' });
      expect(prepared.result).toMatchObject({ status: 'staged', recipientId: 'user' });
      const relay = await nativeCallback(input, 'companion_contact', { companionId: 'carol', destination: 'peer', message: 'Check the format.' });
      expect(relay.ok, relay.error).toBe(true);
      thirdPeer = String(relay.result?.conversationId);
      return 'Awaiting format check.';
    }
    if (self === 'carol') {
      expect(body.delivery).toMatchObject({ speaker: { id: 'bob' }, originalRequester: { id: 'user' },
        assignment: { requester: { id: 'bob' }, delegate: { id: 'carol' }, originalSender: { id: 'user' } },
        output: { mediaDestination: 'current-conversation', conversationRecipientIds: ['bob'] } });
      const dm = await nativeCallback(input, 'companion_reply_user', { message: 'Independent private message.' });
      expect(dm.result).toMatchObject({ sent:false, conversationId:thirdPeer, recipientId:'bob' });
      expect(f.service.store.messagesPage(f.service.store.openDirect('carol').id).items).toEqual([]);
      expect(f.service.store.messagesPage(targetRoom).items).toEqual([]);
      return 'Format confirmed.';
    }
    expect(body.delivery).toMatchObject({ kind: 'peer-results', self: { id: 'bob' }, speaker: { id: 'carol' },
      originalRequester: { id: 'user' }, output: { conversationRecipientIds: ['alice'], userDirect: { senderId: 'bob', recipientId: 'user' } } });
    continued = true;
    return 'Check complete.';
  });
  closes.push(f.close);
  for (const id of ['alice', 'bob', 'carol']) f.service.store.createCompanion({ id, name: '同名伙伴', persona: id });
  const direct = f.service.store.openDirect('alice');
  targetRoom = f.service.store.openDirect('bob').id;
  const file = path.join(f.root, 'notes.txt');
  await writeFile(file, 'Verified original content');
  sourceFile = (await f.media.importFiles({ conversationId: direct.id, paths: [file] }))[0]!.id;
  await f.service.handle({type:'app.connect',appId:'box',conversationId:direct.id});
  await f.service.handle({ type: 'message.send', conversationId: direct.id, content: 'Please ask the next partner to check and return the file.', attachmentIds: [sourceFile], requestId: 'nested-delivery' });
  await waitNative(() => continued && f.service.store.messagesPage(targetRoom).items.length === 1);
  expect(f.service.store.getConversation(thirdPeer)?.memberIds).toEqual(['bob', 'carol']);
  const [message] = f.service.store.messagesPage(targetRoom).items;
  expect(message).toMatchObject({ senderId: 'bob', content: '', attachments: [expect.objectContaining({ name: 'notes.txt' })] });
  expect(await readFile((await f.media.getForAgent(targetRoom, message!.attachments![0]!.id)).path, 'utf8')).toBe('Verified original content');
});

it('lets a companion create separate task groups with one roster, archive, restore and dissolve one of them', async () => {
  let rooms: string[] = [];
  const f = await nativeServiceFixture(async input => {
    const operation = async (action:string, fields:object, key:string) => {
      const response = await nativeCallback(input,'companion_group',{nativeSessionId:BotDshBrain.sessionId(input.laneId),operation:action,...fields},key);
      if (!response.ok) throw Error(response.error);
      return response.result!;
    };
    rooms = [];
    for (const name of ['并行甲','并行乙']) {
      const created = await operation('create',{title:name,memberIds:['peer']},name);
      rooms.push(String(created.conversationId));
    }
    for (const action of ['archive','restore','dissolve']) {
      await operation(action,{conversationId:rooms[0]},action);
      const room = f.service.store.getConversation(rooms[0]!)!;
      if (action === 'dissolve') expect(room.dissolvedAt).toBeTruthy();
      else expect(!!room.archived).toBe(action==='archive');
    }
    return '群已整理';
  });
  closes.push(f.close);
  for (const id of ['host','peer']) f.service.store.createCompanion({id,name:id,persona:id});
  const direct=f.service.store.openDirect('host');
  await f.service.handle({type:'app.connect',appId:'box',conversationId:direct.id});
  await f.service.handle({type:'message.send',conversationId:direct.id,content:'整理任务群',requestId:'organize'});
  await waitNative(()=>f.service.store.messagesPage(direct.id).items.some(m=>m.content==='群已整理'));
  expect(new Set(rooms).size).toBe(2);
  expect(f.service.store.conversations().filter(room=>rooms.includes(room.id)).map(r=>r.title)).toEqual(['并行乙']);
});
