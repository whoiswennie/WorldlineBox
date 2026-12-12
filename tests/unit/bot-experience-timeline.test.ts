import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { readCompanionJournal } from '../../src/main/companion-bot/companion-journal-reader';
import { BotSchedules } from '../../src/main/companion-bot/schedules';
import { BotTopics } from '../../src/main/companion-bot/topics';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import type { ObservationOptions } from '../../src/main/companion-bot/presence-observation-reader';
import { botRequestSchema } from '../../src/shared/companion-bot';

const at = new Date(2026, 11, 7, 21, 45).getTime(), day = '2026-12-07', minute = 60_000;
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'bot-experience-timeline-'));
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(at);
  const store = new BotStore(path.join(root, 'bot.sqlite'));
  const journal = new PresenceLearningStore(store, path.join(root, 'frames'));
  onTestFinished(async () => {
    vi.useRealTimers();
    await journal.drain();
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const id of ['alice','bob','eve']) store.createCompanion({ id, name: id, persona: '记录工作' });
  const direct = store.openDirect('alice');
  const scope = { conversationId: direct.id, securityDomainId: direct.securityDomainId, companionId: 'alice' };
  const page = (options: ObservationOptions = {}) => journal.observations(scope, day, { experiences: true, ...options });
  const send = (room: typeof direct, senderId: string, content: string, recipientIds: string[] = []) =>
    store.enqueue({ conversationId: room.id, senderId, content, recipientIds }).message;
  const settle = (status: 'done' | 'failed' | 'cancelled', content?: string) => {
    const claim = store.claim({ workerId: 'test' })!;
    expect(store.settle({ eventId: claim.event.id, leaseToken: claim.leaseToken, status, content,
      error: status === 'failed' ? 'internal diagnostic' : undefined })).toBe(true);
    return claim.event;
  };
  return { store, journal, direct, scope, page, send, settle };
}

it('projects both sides of contact and participated group turns from history without recording learning material', async () => {
  const { store, journal, direct, scope, page, send, settle } = await fixture();
  const peer = store.openPeer('alice', 'bob');
  const group = store.createGroup({ title: '展览筹备', memberIds: ['alice', 'bob', 'eve'] });
  const privateMessage = send(direct, 'user', '写一张展签', ['alice']);
  settle('done', '选米色纸。');
  send(peer, 'alice', '一起去博物馆？', ['bob']);
  const peerReply = settle('done', '周末可以。');
  send(group, 'user', '请两位说说。', ['alice','bob']);
  settle('done', '先整理展品。'); settle('done', '路线交给我。');
  send(group, 'user', '另一个不相关话题', ['eve']);
  settle('done', '和她无关的公开回复。');
  send(store.openDirect('eve'), 'user', '他人私聊');
  send(store.openPeer('bob','eve'), 'eve', '不在场的伙伴对话');
  const unrelated = store.createGroup({ title: '其他群', memberIds: ['bob','eve'] });
  send(unrelated, 'bob', '其他群消息');
  const published = page({ order: 'asc' });
  expect(published.items.map(row => row.text)).toEqual(['写一张展签','选米色纸。','一起去博物馆？','周末可以。','请两位说说。','先整理展品。','路线交给我。']);
  expect(published.items[0]).toMatchObject({ id: privateMessage.id, batchId: '', senderId: 'user', conversationKind: 'direct' });
  expect(published.items[3]).toMatchObject({ id: peerReply.replyMessageId, sender: 'bob', conversationTitle: peer.title, conversationKind: 'peer' });
  expect(published.items[6]).toMatchObject({ conversationId: group.id, conversationTitle: group.title, conversationKind: 'group' });
  expect(published.totals).toMatchObject({ messages: 7, directMessages: 2, peerMessages: 2, groupMessages: 3, scheduleEvents: 0 });
  expect(journal.experienceDays(scope)).toMatchObject([{ day, pending: 0, organized: 0, messages: 7 }]);
  expect(journal.history(scope)).toEqual([]);
  expect(journal.observations(scope, day).items).toEqual([]);
  expect(page().batches).toEqual([]);
  expect(journal.claim(at + 2 * 60 * minute)).toBeUndefined();
  const first = page({ filter: 'message', conversationKind: 'peer', limit: 1 });
  expect(first.items[0]?.text).toBe('周末可以。');
  expect(first.nextOffset).toBe(1);
  expect(first.totals).toEqual(published.totals);
  expect(page({ filter: 'message', conversationKind: 'peer', limit: 1, offset: 1 }).nextOffset).toBeUndefined();
  store.withdrawSources('alice', peer.securityDomainId, [peerReply.replyMessageId]);
  expect(page().totals).toMatchObject({ messages: 6, peerMessages: 1 });
  expect(page({ filter: 'message', conversationKind: 'peer' }).items.map(m => m.senderId)).toEqual(['alice']);
  store.updateMembers(group.id, ['bob', 'eve']);
  expect(page().totals).toMatchObject({ messages: 3, groupMessages: 0 });
  expect(journal.experienceDays({ ...scope, companionId: 'eve' })).toEqual([]);
  expect(journal.observations({ ...scope, securityDomainId: peer.id }, day, { experiences: true }).items).toEqual([]);
});

it('merges same-time journals without collisions, limits foreign reads and rechecks membership after I/O',async()=>{
  const {store,scope}=await fixture();
  const peer=store.openPeer('alice','bob');
  const outsider=store.openPeer('eve','bob');
  const group=store.createGroup({title:'河边',memberIds:['alice','bob']});
  const fixed=new Date(at).toISOString(), id='c'.repeat(64);
  const input={type:'memory.catalog' as const,conversationId:scope.conversationId,companionId:scope.companionId,allConversations:true,limit:1};
  const row={id,createdAt:fixed,content:'小城',tags:[],checksum:'a'.repeat(32),indexState:'indexed'};
  const prepare=vi.fn(async()=>{});
  const memory={
    async workspaceCatalog(room:typeof scope,{cursor}:{cursor?:string}) {
      const marker=cursor && JSON.parse(Buffer.from(cursor,'base64url').toString()) as [string,string];
      const include=!marker || marker[0]>fixed || (marker[0]===fixed && marker[1]>id);
      return {total:1,items:include?[{...row,content:room.conversationId}]:[],tags:[{name:'城市',count:1}]};
    },
    workspaceNote:vi.fn(async()=>row),
  };
  const results:string[]=[];
  let cursor:string|undefined;
  do {
    const page=await readCompanionJournal(store,memory,scope,{...input,cursor},prepare);
    if (!page.items) throw Error('missing catalog');
    expect(page).toMatchObject({total:3,tags:[{name:'城市',count:3}]});
    results.push(page.items[0]!.conversationId);
    cursor=page.nextCursor;
  } while(cursor && results.length<4);
  expect(results).toEqual([scope.conversationId,group.id,peer.id].sort().reverse());
  const request={type:'memory.note' as const,conversationId:scope.conversationId,companionId:scope.companionId,id};
  await expect(readCompanionJournal(store,memory,scope,{...request,sourceConversationId:outsider.id},prepare)).rejects.toThrow();
  expect(memory.workspaceNote).not.toHaveBeenCalled();
  memory.workspaceNote.mockImplementationOnce(async()=>{
    store.updateMembers(group.id,['bob','eve']);
    return row;
  });
  await expect(readCompanionJournal(store,memory,scope,{...request,sourceConversationId:group.id},prepare)).rejects.toThrow();
  expect(memory.workspaceNote).toHaveBeenCalledOnce();
  expect(botRequestSchema.safeParse({...input,sourceConversationId:peer.id}).success).toBe(true);
  expect(botRequestSchema.safeParse({...request,sourceConversationId:peer.id}).success).toBe(true);
  expect(botRequestSchema.safeParse({...request,type:'memory.forget',sourceConversationId:peer.id}).success).toBe(false);
});

it('keeps a single editable captured message and pages by the same timestamp and sequence across sources', async () => {
  const { store, journal, direct, scope, page, send } = await fixture();
  await journal.add(scope, 'screen', Buffer.from('shot'), at, at);
  const stop = journal.observeMessages(scope);
  const captured = send(direct, 'user', '既有的记录');
  stop();
  const peer = store.openPeer('alice', 'bob');
  send(peer, 'bob', '同一毫秒');
  send(direct, 'alice', '主动发出的消息');
  vi.setSystemTime(at + 1000);
  send(direct, 'user', '稍后');
  const all = page();
  expect(all.items.map(r => r.text ?? r.kind)).toEqual(['稍后','主动发出的消息','同一毫秒','既有的记录','screen']);
  expect(all.items[3]).toMatchObject({ id: captured.id, batchId: all.batches[0]!.id });
  expect(page({ batchId: all.batches[0]!.id }).items.map(r => r.id)).toEqual(all.items.slice(3).map(r => r.id));
  for (const order of ['asc','desc'] as const) {
    const rows = page({ order }).items;
    for (const [offset, row] of rows.entries()) {
      const part = page({ order, limit: 1, offset });
      expect(part.items).toEqual([row]);
      expect(part.nextOffset).toBe(offset + 1 === rows.length ? undefined : offset + 1);
    }
  }
  expect(page({ from: at, to: at + 1000 }).totals).toMatchObject({ screens: 1, messages: 3 });
  expect(page({ from: at + 1000 }).items.map(row => row.text)).toEqual(['稍后']);
  expect(() => page({ from: at + 1000, to: at })).toThrow();
  expect(botRequestSchema.safeParse({ type: 'presence.learning.observations', conversationId: direct.id, companionId: 'alice',
    day, experiences: true, filter: 'message', conversationKind: 'peer', order: 'asc', from: at }).success).toBe(true);
});

it('keeps a page boundary stable when new messages arrive and earlier messages are withdrawn at the same millisecond', async () => {
  const { store, direct, page, send } = await fixture();
  for (let n=0; n<5; n++) send(direct,'user','记录'+n);
  const first=page({limit:2});
  expect(first.items.map(row=>row.text)).toEqual(['记录4','记录3']);
  expect(first.nextPosition).toBeDefined();
  expect(botRequestSchema.safeParse({type:'presence.learning.observations',conversationId:direct.id,companionId:'alice',
    day,experiences:true,after:first.nextPosition}).success).toBe(true);
  send(direct,'user','插入最新记录');
  const second=page({limit:2,offset:first.nextOffset,after:first.nextPosition});
  expect(second.items.map(row=>row.text)).toEqual(['记录2','记录1']);
  store.withdrawSources('alice',direct.securityDomainId,[first.items[0]!.id,second.items[1]!.id]);
  const third=page({limit:2,offset:second.nextOffset,after:second.nextPosition});
  expect(third.items.map(row=>row.text)).toEqual(['记录0']);
  expect(third.nextOffset).toBeUndefined();
  const early=page({limit:1,order:'asc'});
  expect(page({limit:1,order:'asc',after:early.nextPosition}).items.map(row=>row.text)).toEqual(['记录2']);
});

it('indexes schedule executions once per occurrence and hides prompts, failed output, queued work and diagnostics', async () => {
  const { store, journal, direct, scope, page, settle } = await fixture();
  const schedule = new BotSchedules(store, new BotTopics(store));
  schedule.manage('alice', { operation: 'save', draft: { title: '看鱼缸', prompt: '不展示内部指令', enabled: true,
    recurrence: { kind: 'interval', minutes: 1 } } });
  schedule.manage('alice', { operation: 'settings', enabled: true });
  const tick = (n: number) => {
    vi.setSystemTime(at + n * minute);
    expect(schedule.tick()).toEqual({ kind: 'queued', room: direct.id });
  };
  tick(1);
  expect(page().items).toEqual([]);
  const first = settle('done', '鱼缸状态良好。');
  tick(2); settle('done');
  tick(3); settle('failed', 'never published');
  tick(4); settle('cancelled', 'abandoned');
  tick(5);
  const result = page({ order: 'asc', filter: 'message', conversationKind: 'schedule' });
  expect(result.items.map(r => r.scheduleStatus)).toEqual(['done','done','failed','cancelled']);
  expect(result.items.map(r => r.text)).toEqual(['鱼缸状态良好。',null,null,null]);
  expect(result.items[0]).toMatchObject({ id: first.replyMessageId, conversationTitle: '看鱼缸', senderId: 'alice' });
  expect(page().totals).toMatchObject({ messages: 4, directMessages: 0, scheduleEvents: 4 });
  expect(page({ filter: 'message', conversationKind: 'direct' }).items).toEqual([]);
  expect(journal.experienceDays(scope)).toMatchObject([{ day, messages: 4, scheduleEvents: 4 }]);
  expect(JSON.stringify(result)).not.toMatch(/内部指令|never published|internal diagnostic|abandoned/);
  store.withdrawSources('alice', direct.securityDomainId, [first.replyMessageId]);
  expect(page().totals?.scheduleEvents).toBe(3);
});

it('uses only published chat projections and hides task receipts, attention, withdrawn messages and duplicate parts', async () => {
  const { store, direct, page, send, settle, scope, journal } = await fixture();
  const keep = send(direct, 'user', '可读');
  const internal = send(direct, 'user', '内部回执', ['alice']);
  settle('failed', '未发布的半截答案');
  const missing = send(direct, 'alice', '只创建了占位');
  const duplicate = send(direct, 'alice', '单独发布的附件片段');
  const removed = send(direct, 'alice', '撤回的内容');
  store.enqueue({ conversationId: direct.id, senderId: 'alice', recipientIds: [], content: '内部调用', kind: 'attention' });
  store.taskTransaction(sql => {
    sql.prepare("UPDATE bot_inbox SET source='task' WHERE source_record_id=?").run(internal.id);
    sql.prepare('DELETE FROM bot_history_projection WHERE message_id=?').run(missing.id);
    sql.prepare("INSERT INTO bot_reply_parts(message_id,event_id,conversation_id,id,sequence,payload_json,publication_id) VALUES(?,?,?,?,1,'{}',?)")
      .run(keep.id, keep.eventId, direct.id, 'piece', duplicate.id);
  });
  store.withdrawSources(scope.companionId, direct.securityDomainId, [removed.id]);
  expect(page().items.map(row => row.id)).toEqual([keep.id]);
  expect(journal.experienceDays(scope)[0]?.messages).toBe(1);
  store.withdrawSources(scope.companionId, direct.securityDomainId, [keep.id]);
  expect(page().items).toEqual([]);
  expect(journal.experienceDays(scope)).toEqual([]);
});

it('keeps indexed journals as links on their original local day and never returns their private draft', async () => {
  const { store, journal, page, scope } = await fixture();
  await journal.add(scope, 'screen', Buffer.from('image'), at, at);
  const nextDay = new Date(2026, 11, 8, 1).getTime();
  const claim = journal.claim(nextDay)!;
  journal.stage(claim, '不应显示的原始手记', nextDay);
  expect(page({ filter: 'journal' }).items).toEqual([]);
  journal.complete(claim, nextDay);
  const review = journal.claim(nextDay)!;
  journal.stage(review, '不应显示的原始回顾', nextDay);
  journal.complete(review, nextDay);
  const peer = store.openPeer('alice','bob'), other = store.openPeer('eve','bob');
  store.taskTransaction(sql => {
    const add = sql.prepare(`INSERT INTO bot_experience_journals(id,companion_id,conversation_id,domain,day,status,updated_at,path,revision,retry_at,payload)
      VALUES(?,'alice',?,?,?,?,?,'stub',1,0,'private draft')`);
    add.run('conversation', peer.id, peer.securityDomainId, day, 'indexed', nextDay);
    add.run('unrelated', other.id, other.securityDomainId, day, 'indexed', nextDay);
    add.run('withdrawn', peer.id, peer.securityDomainId, day, 'withdrawn', nextDay);
    add.run('wrong-domain', peer.id, other.securityDomainId, day, 'indexed', nextDay);
    add.run('pending', peer.id, peer.securityDomainId, day, 'writing', nextDay);
  });
  const links = page({ filter: 'journal' });
  expect(links.totals?.journals).toBe(3);
  expect(links.items.map(row => row.journalKind).sort()).toEqual(['batch','conversation','day']);
  const link = links.items.find(row => row.journalKind === 'conversation');
  expect(link?.noteId).toMatch(/^[a-f0-9]{64}$/u);
  expect(links.items.some(row=>row.id==='pending')).toBe(false);
  expect(link).toMatchObject({ id: 'conversation', sourceEventId: 'conversation', conversationId: peer.id, conversationKind: 'peer',
    from: new Date(2026,11,8).getTime() - 1 });
  expect(JSON.stringify(links)).not.toMatch(/原始|draft/);
  expect(journal.experienceDays(scope)).toMatchObject([{ day, journals: 3 }]);
  store.withdrawSources('alice', peer.securityDomainId, ['conversation']);
  expect(page().totals?.journals).toBe(2);
  store.withdrawSources('alice', scope.securityDomainId, [claim.id]);
  expect(page().totals?.journals).toBe(0);
});

it('lists older days in a single calendar and reads deep pages without replaying the history as observations', async () => {
  const { store, journal, page, scope, direct, send } = await fixture();
  for (let d = 0; d < 15; d++) {
    vi.setSystemTime(new Date(2026, 11, 6 - d, 23, 59, 59, 999));
    send(direct, 'user', '日历 ' + d);
  }
  vi.setSystemTime(new Date(2026, 11, 7));
  send(direct, 'alice', '零点');
  store.taskTransaction(sql => {
    const insert = sql.prepare(`INSERT INTO bot_messages(id,event_id,conversation_id,sender_id,sender_name,sender_type,content,status,kind,correlation_id,created_at)
      VALUES(?,? ,?,'user','我','user',?,'sent','message','test',?)`);
    const publish = sql.prepare('INSERT INTO bot_history_projection(message_id,conversation_id,timestamp) VALUES(?,?,?)');
    for (let i = 0; i < 2048; i++) {
      const key = 'item-' + i;
      insert.run(key, key, direct.id, '第' + i + '条', new Date(at).toISOString());
      publish.run(key, direct.id, at);
    }
  });
  const history = journal.experienceDays(scope);
  expect(history).toHaveLength(16);
  expect(history[0]).toMatchObject({ day, messages: 2049 });
  expect(history[1]).toMatchObject({ day: '2026-12-06', messages: 1 });
  expect(journal.experienceDays(scope, { fromDay: day, toDay: day })).toEqual(history.slice(0, 1));
  expect(journal.experienceDays(scope, { toDay: '2026-12-06' })).toEqual(history.slice(1));
  expect(journal.experienceDays(scope, { fromDay: '2026-12-06' })).toEqual(history.slice(0, 2));
  expect(() => journal.experienceDays(scope, { fromDay: day, toDay: '2026-12-06' })).toThrow();
  expect(botRequestSchema.safeParse({ type: 'presence.learning.days', companionId: 'alice', conversationId: direct.id, experiences: true,
    fromDay: '2026-12-01', toDay: '2026-12-31' }).success).toBe(true);
  const latest = page({ limit: 2 });
  expect(latest.items.map(i => i.id)).toEqual(['item-2047','item-2046']);
  expect(latest.nextOffset).toBe(2);
  const tail = page({ limit: 3, offset: 2046 });
  expect(tail.items.map(i => i.text)).toEqual(['第1条','第0条','零点']);
  expect(tail.nextOffset).toBeUndefined();
  expect(tail.totals).toEqual(latest.totals);
  expect(journal.history(scope)).toHaveLength(0);
});

it('does not reuse calendar counts across permissions, writes or rolled-back transactions', async () => {
  const { store, journal, scope, direct, send } = await fixture();
  send(direct, 'user', '保留');
  const first = journal.experienceDays(scope);
  first[0]!.messages = 100;
  expect(journal.experienceDays(scope)[0]?.messages).toBe(1);
  expect(() => store.taskTransaction(() => {
    send(direct, 'alice', '未提交');
    expect(journal.experienceDays(scope)[0]?.messages).toBe(2);
    throw Error('rollback');
  })).toThrow('rollback');
  expect(journal.experienceDays(scope)[0]?.messages).toBe(1);
  send(direct, 'alice', '已提交');
  expect(journal.experienceDays(scope)[0]?.messages).toBe(2);
  expect(journal.experienceDays({ ...scope, companionId: 'eve' })).toEqual([]);
});

it('finds the most recent visible day across years without treating newer hidden conversations as activity', async () => {
  const { store, journal, scope, direct, send } = await fixture();
  for (const id of ['2017-11-04','2021-03-08','2021-03-09']) {
    vi.setSystemTime(new Date(id + 'T15:00:00'));
    send(direct, 'user', '旧日的聊天');
  }
  vi.setSystemTime(new Date('2025-06-07T12:00:00'));
  const removed = send(direct, 'user', '已撤回');
  store.withdrawSources('alice', direct.securityDomainId, [removed.id]);
  vi.setSystemTime(at);
  send(store.openDirect('bob'), 'user', '与她无关');
  const calendar = { recent: true, fromDay: '2026-11-30', toDay: '2027-01-03' };
  const nearby = journal.experienceDays(scope, calendar);
  expect(nearby.map(d => d.day)).toEqual(['2021-03-09','2021-03-08']);
  expect(journal.experienceDays(scope, { ...calendar, fromDay: '2017-11-01', toDay: '2017-11-30' }).map(d => d.day))
    .toEqual(['2021-03-09','2021-03-08','2017-11-04']);
  send(direct, 'alice', '今天的问候');
  expect(journal.experienceDays(scope, calendar).map(d => d.day)).toEqual([day, '2021-03-09','2021-03-08']);
});
