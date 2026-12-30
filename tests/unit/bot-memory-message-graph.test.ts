import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotMaintenanceStore, maintenanceOwner, maintenanceDomain } from '../../src/main/companion-bot/memory-maintenance-store';
import { messageMemoryGraph, recordMemoryStep, startMemoryLog, type TurnMemoryEvidence } from '../../src/main/companion-bot/message-memory-graph';
import type { BotMemoryService } from '../../src/main/companion-bot/memory-service';

const stores: BotStore[] = [];
afterEach(() => { for (const db of stores.splice(0)) db.close(); });
const primary = 'a'.repeat(64), child = 'b'.repeat(64), checksum = 'd'.repeat(32);
function setup(group = false, prior: Array<[string, string]> = [], payload?: Record<string,unknown>) {
  const store = new BotStore(':memory:'); stores.push(store);
  for (const id of ['a','b']) store.createCompanion({ id, name: id, persona: id });
  const direct = store.openDirect('a'), team = store.createGroup({ title: 'demo', memberIds: ['a','b'] });
  const room = group ? team : direct;
  const priorEvents = prior.map(([content, reply]) => {
    store.enqueue({ conversationId: room.id, senderId: 'user', recipientIds:['a'], content });
    const { event, leaseToken } = store.claim({workerId:'worker'})!;
    store.settle({ eventId:event.id, leaseToken, status:'done', content:reply });
    return event;
  });
  store.enqueue({ conversationId: room.id, senderId: 'user', recipientIds: group ? ['a','b'] : ['a'],
    content: '项目后来怎么改了？【实际附件元数据：隐藏附件】', payload });
  const event = store.claim({ workerId: 'worker' })!.event;
  const { companionId, conversationId, securityDomainId } = event;
  const target = { companionId, conversationId, messageId: event.sourceMessageRecordId };
  const evidence: TurnMemoryEvidence = {
    requestId: event.id, status: 'ready', truncated: false, context: { history: 3, system: 1 },
    notes: [primary, child].map((id,i) => ({ id, checksum, diaryDate: '2026-12-0' + (i + 1), tags: ['项目', '日记'],
      sourceEventIds: ['source-' + i], sourceMessageIds: [event.sourceMessageRecordId], excerpt: '已核验' + i })),
    citations: ['vcp-rag-result','vcp-memory-thread','vcp-diary-window'].map((origin,i) => ({ id: 'hit-' + i, origin, noteId: primary })),
    dependencies: [{ parentId: primary, childId: child, kind: 'organize' }],
    writes: [{ id: child, kind: 'organize', checksum }],
  };
  const messageMemory = vi.fn<BotMemoryService['messageMemory']>(async () => evidence);
  const recall = vi.fn<BotMemoryService['recall']>(async (_scope, input) => {
    input.checkSources?.(['one','two','three','four','fifth-source']);
    return { requestId: 'check', query: input.query, mode: 'thread', totalMs: 1, createdAt: '', stages: [],
      thread: { status: 'partial', degraded: true, truncated: false, probes: 2 },
      hits: [{ rank: 1, source: child, text: '今天的检索', threadSource: { eventId: 'source-1', messageIds: [], messageCount: 5 } }] };
  });
  const read = (overrides: Partial<typeof target> & { traceQuery?: string } = {}) =>
    messageMemoryGraph(store, { messageMemory, recall }, { ...target, ...overrides }, async () => {});
  const log = (name: string, args: Record<string, unknown>, result: unknown, failed = false) =>
    recordMemoryStep(store, event, { eventId: event.id, laneId: event.laneId, callId: 'call', name, args }, result, failed);
  const withdraw = (id: string) => store.withdrawSources(companionId, securityDomainId, [id]);
  return { store, event, target, evidence, messageMemory, recall, read, log, withdraw, team, direct, priorEvents };
}

it('resolves both sides of the turn and distinguishes injected evidence, tool receipt, provenance and shared tags', async () => {
  const f = setup();
  startMemoryLog(f.store, f.event.id, true);
  f.log('memory_search', { mode: 'thread', query: 'secret-query' }, { records: [{ id: primary, checksum, text: 'secret-output' }] });
  f.log('memory_write', { content: 'secret-input' }, { id: child, state: 'queued' });
  f.log('memory_explore', { operation: 'propose_link' }, { id: primary, pending: true });
  f.log('memory_note', {}, { id: primary }, true);
  f.log('other', {}, { secret: 'secret' });
  const a = await f.read(), b = await f.read({ messageId: f.event.replyMessageId });
  expect(a).toEqual(b);
  expect(a.replyMessageId).toBe(f.event.replyMessageId);
  expect(a).toMatchObject({ recorded: true, toolsRecorded: true, partial: false, query: '项目后来怎么改了？' });
  expect(a.nodes.filter(n => n.kind === 'note')).toHaveLength(2);
  expect(a.nodes.find(n => n.noteId === primary)?.citations?.map(c => c.kind)).toEqual(['passive','thread','window']);
  expect(a.nodes.filter(n => n.kind === 'tag').map(n => n.title)).toEqual(['项目']);
  expect(a.nodes.find(n => n.kind === 'write')?.status).toBe('ok');
  expect(a.nodes.find(n => n.kind === 'suggestion')?.status).toBe('pending');
  expect(a.nodes.find(n => n.title === '阅读日记')?.status).toBe('failed');
  expect(a.edges.filter(e => e.to === 'n-' + primary && e.kind === 'retrieved')).toHaveLength(3);
  expect(a.edges.some(e => e.from === 'n-' + primary && e.to === 'n-' + child && e.kind === 'derived')).toBe(true);
  expect(a.edges.filter(e => e.from === 'step-2')).toEqual([{from:'step-2',to:'step-3',kind:'followed'}]);
  expect(f.store.getMetadata('vcp-turn:' + f.event.id)).not.toContain('secret');
  expect(JSON.stringify(a)).not.toMatch(/secret|隐藏附件|source-0/u);
  expect(f.recall).not.toHaveBeenCalled();
});

it('keeps on-demand activity receipts in tool order without retaining queries, result bodies or private chat', async () => {
  const f = setup();
  const from = '2026-12-01T01:00:00.000Z', to = '2026-12-01T01:05:00.000Z';
  const key = 'vcp-turn:' + f.event.id, name = 'memory_experience';
  startMemoryLog(f.store, f.event.id, false);
  const result = { operation:'read', from, to, count:3, status:'ok', audioPending:true, partial:true, summary:'secret summary',
    recent:[{kind:'chat', date:to, role:'user', excerpt:'secret chat'}, {kind:'audio', date:from, text:'secret audio', role:'user'},
      {kind:'screen', date:from, image:'secret image'}, {kind:'secret', date:from}, {kind:'event', date:'secret date'}],
    records:[{ id:primary, checksum, text:'secret event' }] };
  const args = { operation:'read', query:'secret query' };
  // Do not reconstruct a call from a legacy preparation or a DSH entry.
  f.store.setMetadata(key, JSON.stringify({ version:1, prepared:false, recent:[{kind:'screen',date:from}], steps:[] }));
  f.store.setMetadata('execution:' + f.event.replyMessageId, JSON.stringify({steps:[{
    type:'tool_call',toolName:name,at:from,text:JSON.stringify(args),callId:'read', output:'secret output',
  }]}));
  f.store.setMetadata('effect:' + f.event.id + ':read', JSON.stringify({
    fingerprint:createHash('sha256').update(JSON.stringify([name,args])).digest('hex'), proofs:[],
  }));
  expect((await f.read()).nodes.some(n => n.kind === 'recent')).toBe(false);
  const call = { eventId:f.event.id, laneId:f.event.laneId, name };
  recordMemoryStep(f.store, f.event, { ...call, callId:'read', args }, result, false, Date.parse(to));
  recordMemoryStep(f.store, f.event, { ...call, callId:'overview', args:{operation:'overview'} },
    { operation:'overview', from, to, count:2, status:'ok', hasMore:true,
      periods:[{id:'secret id', from, to, kind:'presence', status:'queued', text:'secret text'},
        { from:to, to:from, kind:'conversation', status:'open' }] }, false, Date.parse(to) - 1000);
  recordMemoryStep(f.store, f.event, { ...call, callId:'request', args:{operation:'organize'} },
    {operation:'organize', from, to, status:'requested', count:1}, false, Date.parse(to) + 1000);
  recordMemoryStep(f.store, f.event, { ...call, callId:'wait', args:{operation:'organize'} },
    {operation:'organize', from, to, status:'pending', count:0}, false, Date.parse(to) + 2000);
  const graph = await f.read(), steps = graph.nodes.filter(n => n.kind === 'recent');
  expect(steps).toMatchObject([
    { tool:name, seq:1, title:'浏览时段', operation:'overview', count:2, status:'ok', feedback:'partial' },
    { tool:name, seq:2, title:'查阅经历', operation:'read', count:3, status:'ok', from, to, date:to, feedback:'partial', audioPending:true },
    { tool:name, seq:3, title:'申请整理', operation:'organize', count:1, status:'ok', feedback:'requested' },
    { tool:name, seq:4, title:'申请整理', operation:'organize', count:0, status:'pending' },
  ]);
  expect(steps[0]!.periods).toEqual([{kind:'presence',from,to,status:'queued'}]);
  expect(steps[1]!.recent).toEqual([{kind:'chat',date:to,role:'user'}, {kind:'audio',date:from}, {kind:'screen',date:from}]);
  expect(graph.edges.filter(e => e.kind === 'followed')).toHaveLength(3);
  expect(graph.edges.filter(e => e.from === graph.root && e.kind === 'queried')).toHaveLength(4);
  expect(f.messageMemory.mock.calls.at(-1)?.[2]).toEqual([]);
  expect(f.store.getMetadata(key)).not.toContain('secret');
  expect(JSON.stringify(graph)).not.toContain('secret');
  expect(f.recall).not.toHaveBeenCalled();
});

it('does not turn missing, failed, foreign or mismatched activity into real reads', async () => {
  const f = setup(), name = 'memory_experience', args = { operation:'read' };
  const result = { operation:'read', status:'ok', count:1, recent:[{kind:'chat',date:'2026-12-01T00:00:00Z'}] };
  startMemoryLog(f.store, f.event.id, true);
  f.log(name, args, { ...result, status:'empty', count:0 });
  f.log(name, args, { ...result, status:'unavailable', count:0 });
  f.log(name, args, result, true);
  f.log(name, { ...args, conversationId:f.team.id }, result);
  f.log(name, { operation:'organize' }, result);
  const steps = (await f.read()).nodes.filter(n => n.kind === 'recent');
  expect(steps).toMatchObject([{feedback:'empty',count:0}, {status:'unavailable'}, {status:'failed'},
    {feedback:'foreign'}, {feedback:'unverified'}]);
  expect(steps.every(step => !step.recent && !step.count)).toBe(true);
});

it('only projects the actual same-room history matches and separates system references from verified replies', async () => {
  const f = setup(false, [['怎么过石桥？', '修正碰撞后就可通行。'], ['重复', '重复回复'], ['重复', 'token: private-key']]);
  const proof = (role:string, body:unknown) => createHash('sha256').update(JSON.stringify([role,body])).digest('hex');
  const historyProofs = [
    proof('user','怎么过石桥？'), proof('assistant','修正碰撞后就可通行。'), proof('assistant','未存档的正文'),
    proof('assistant','token: private-key'), proof('user','重复'), proof('assistant','怎么过石桥？'),
  ];
  f.evidence.context = { history:historyProofs.length, historyProofs, system:1, systemKind:'snapshot', passiveCount:0,
    thread:{status:'partial', degraded:false, count:2}, windowsCount:0 };
  f.evidence.citations = [];
  const args = { keyword:'石桥' }, name = 'memory_history';
  f.store.setMetadata('execution:' + f.event.replyMessageId, JSON.stringify({steps:[{
    type:'tool_call',toolName:name,at:new Date().toISOString(),text:JSON.stringify(args),callId:'deep',
  }]}));
  f.store.setMetadata('effect:' + f.event.id + ':deep', JSON.stringify({
    fingerprint:proof(name,args), result:{ status:'success',
      result:'[回忆片段1]:\n主题: 私密标题\n我: [原始发言者 {"id":"user","name":"我"}]\n怎么过石桥？\na: 修正碰撞后就可通行。\na: 原始未核实回执' },
  }));
  const g = await f.read();
  const previews = [{role:'user',excerpt:'怎么过石桥？'}, {role:'assistant',excerpt:'修正碰撞后就可通行。'}];
  expect(g.nodes.find(node => node.kind === 'history')).toMatchObject({ previews, feedback:'partial' });
  expect(g.nodes.find(node => node.kind === 'tool')).toMatchObject({ tool:name, previews, query:'石桥' });
  expect(g.nodes.find(node => node.kind === 'context')).toMatchObject({ count:1, feedback:'snapshot' });
  expect(g.nodes.find(node => node.kind === 'passive')).toMatchObject({ count:0 });
  expect(g.nodes.find(node => node.kind === 'thread')).toMatchObject({ count:2, feedback:'unverified' });
  expect(JSON.stringify(g)).not.toMatch(/重复|原始未核实回执|私密标题|原始发言者|未存档|private-key|historyProofs/u);
  f.withdraw(f.priorEvents[0]!.sourceMessageRecordId);
  const changed = await f.read();
  expect(JSON.stringify(changed)).not.toMatch(/怎么过石桥|修正碰撞|石桥/u);
  expect(f.recall).not.toHaveBeenCalled();
});

it('uses the exact scoped effect signature for forced thread searches and per-call diary views, including child calls', async () => {
  const memoryScope = { mode:'range', fromDate:'2026-12-01', toDate:'2026-12-04' };
  const f = setup(false, [], {memoryScope});
  const hash = (value:string) => createHash('sha256').update(value).digest('hex');
  const steps = [
    {name:'memory_search', args:{query:'教程'}, result:{available:true,thread:{review:'local',status:'partial'},
      records:[{id:primary,checksum,text:'教程的结构'}]}},
    {name:'memory_note',args:{id:primary},result:{available:true,records:[{id:primary,checksum,content:'日记原文'}]}},
    {name:'memory_list',args:{query:'碰撞检测'},result:{available:true,records:[{id:child,checksum,content:'碰撞检测方法'}]}},
    {name:'memory_search',args:{query:'错误签名'},result:{available:true,records:[{id:child,checksum,text:'不在范围'}]}},
  ].map(({name,args,result},i) => {
    const nativeSessionId = 'test-child', callId = 'call-' + i;
    const key = i === 2 ? 'child-' + hash(nativeSessionId + ':' + callId).slice(0,48) : callId;
    f.store.setMetadata('effect:' + f.event.id + ':' + key, JSON.stringify({
      fingerprint:hash(JSON.stringify(i === 3 ? [name,args] : [name,args,memoryScope])),result,
    }));
    return {type:'tool_call',toolName:name,at:new Date(1000+i).toISOString(),text:JSON.stringify(args),callId,nativeSessionId};
  });
  f.store.setMetadata('execution:' + f.event.replyMessageId,JSON.stringify({steps}));
  const g = await f.read();
  expect(g.nodes.filter(node=>node.kind==='tool')).toMatchObject([
    {tool:'memory_search',activity:'thread',query:'教程',feedback:'partial'},
    {tool:'memory_note',activity:'read'}, {tool:'memory_list',activity:'catalog',query:'碰撞检测'},
  ]);
  expect(g.nodes.find(node=>node.noteId===primary)?.citations?.filter(c=>c.kind==='tool')).toMatchObject([
    {seq:1,excerpt:'教程的结构'}, {seq:2,excerpt:'日记原文'},
  ]);
  expect(JSON.stringify(g)).not.toMatch(/错误签名|不在范围/u);
});

it('links an indexed experience back to its actual source and suppresses it after withdrawal', async () => {
  const f = setup();
  const { id, companionId, conversationId, securityDomainId } = f.event;
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const journal = 'experience-' + hash(id), noteId = hash(journal);
  f.store.taskTransaction(db => {
    db.prepare("INSERT INTO bot_experience_journals(id,companion_id,conversation_id,domain,day,status,updated_at,path,revision,retry_at) VALUES(?,?,?,?,'2026-12-02','indexed',1000,'life',1,0)")
      .run(journal, companionId, conversationId, securityDomainId);
    db.prepare('INSERT INTO bot_experience_sources(domain_key,source_id,journal_id) VALUES(?,?,?)')
      .run(hash(JSON.stringify([companionId, securityDomainId])), id, journal);
  });
  f.evidence.notes.push({ id: noteId, checksum, tags: ['自动整理'], diaryDate: '2026-12-02',
    sourceEventIds: [journal], sourceMessageIds: [journal], excerpt: '后续总结' });
  const graph = await f.read();
  expect(graph.nodes.find(n => n.kind === 'growth')?.title).toBe('经历日记');
  expect(graph.edges).toContainEqual({ from: 'journal-0', to: 'n-' + noteId, kind: 'written' });
  f.store.taskTransaction(db => db.prepare("UPDATE bot_experience_journals SET status='withdrawn' WHERE id=?").run(journal));
  expect((await f.read()).nodes.some(n => n.kind === 'growth')).toBe(false);
});

it('does not infer old context, calls or dates from the answer, and suppresses changed or foreign references', async () => {
  const f = setup();
  Object.assign(f.evidence, { status: 'unavailable', citations: [], writes: [], dependencies: [], context: undefined });
  const receipt = (index: number, result: unknown) => f.store.setMetadata('effect:' + f.event.id + ':' + index, JSON.stringify({ result }));
  receipt(0, { records: [{ id: primary, checksum }], available: true, thread: { review: 'local' } });
  receipt(1, { id: child, checksum: '0'.repeat(32), indexState: 'indexed' });
  receipt(2, { sourceConversation: { id: f.team.id }, items: [{ id: child, indexState: 'indexed' }] });
  receipt(3, { message: 'memory_search secret' });
  const g = await f.read();
  expect(g).toMatchObject({ recorded: true, toolsRecorded: false, partial: true });
  expect(g.nodes.filter(n => n.kind === 'note').map(n => n.noteId)).toEqual([primary]);
  expect(g.nodes.filter(n => n.kind === 'tool').map(n => [n.title, n.date])).toEqual([['主动追溯',undefined],['记忆回执',undefined]]);
  expect(g.nodes.some(n => ['thread','passive'].includes(n.kind))).toBe(false);
});

it('keeps present-day thread results separate, checks every source, and never expands foreign reads', async () => {
  const f = setup();
  startMemoryLog(f.store, f.event.id, true);
  f.log('memory_note', { conversationId: f.team.id }, { id: primary, checksum });
  const g = await f.read({ traceQuery: '最近的变化' });
  expect(g.nodes.find(node => node.kind === 'tool')?.feedback).toBe('foreign');
  expect(f.messageMemory.mock.calls[0]?.[2]).toEqual([]);
  expect(g.trace).toEqual({ status: 'partial', degraded: true });
  expect(g.edges).toContainEqual({ from: 'trace', to: 'n-' + child, kind: 'retrieved' });
  expect(g.nodes.find(n => n.noteId === child)?.excerpt).toBe('已核验1');
  f.withdraw('fifth-source');
  await expect(f.read({ traceQuery: '最近的变化' })).rejects.toThrow('已变化');
});

it('uses the exact citation page returned to each tool and never restores a changed quote by bare source ID', async () => {
  const f = setup();
  const name = 'memory_recall_details';
  const hash = (text:string) => createHash('sha256').update(text).digest('hex');
  const citationId = 'host-memory-' + hash(f.event.id).slice(0,24) + '-thread-1';
  const origin = 'vcp-memory-thread';
  f.evidence.citations = [{ id:citationId, origin, noteId:primary, excerpt:'第一页' }];
  const args = {citationId, offset: 900};
  f.store.setMetadata('execution:' + f.event.replyMessageId, JSON.stringify({steps:[{
    type:'tool_call',toolName:name,at:new Date().toISOString(),text:JSON.stringify(args),callId:'page',
  }]}));
  f.store.setMetadata('effect:' + f.event.id + ':page', JSON.stringify({
    fingerprint:hash(JSON.stringify([name,args])),result:{ requestId:f.event.id,origin,citationId,offset:900,source:primary,text:'下一页' },
  }));
  const graph = await f.read();
  expect(graph.nodes.find(node=>node.noteId===primary)?.citations?.filter(c=>c.kind==='tool'))
    .toMatchObject([{ seq:1,excerpt:'下一页' }]);
  expect(graph.edges).toContainEqual({from:'step-0',to:'n-' + primary,kind:'queried'});
  f.evidence.citations = [];
  const changed = await f.read();
  expect(changed.nodes.find(node=>node.tool===name)?.feedback).toBe('unverified');
  expect(changed.edges.some(edge=>edge.from==='step-0')).toBe(false);
  expect(JSON.stringify(changed)).not.toMatch(/第一页|下一页/);
  expect(f.messageMemory.mock.calls.at(-1)?.[2]).toEqual([]);
});

it('recovers the order of signed local calls including host rejections without treating proximity as a retrieval route', async () => {
  const f = setup();
  const name = 'memory_search', args = { mode: 'thread', query: '项目迭代' };
  const at = (i:number) => new Date(1000 * i).toISOString();
  const calls = ['early','later','invalid'].map((callId, index) => ({
    type:'tool_call', toolName:name, text:JSON.stringify(args), at:at(index + 1), callId,
    output: index === 0 ? 'Error: Worker host rejected memory_search (400, INVALID_ARGS) secret' : 'not returned',
  }));
  f.store.setMetadata('execution:' + f.event.replyMessageId, JSON.stringify({steps:calls.reverse()}));
  f.store.setMetadata('effect:' + f.event.id + ':later', JSON.stringify({
    fingerprint:createHash('sha256').update(JSON.stringify([name,args])).digest('hex'),
    result:{ available:true, records:[{id:child, parentNoteId:primary, checksum, text:'晚期真实命中', probeOrder:2},{id:primary,checksum}] },
  }));
  f.store.setMetadata('effect:' + f.event.id + ':invalid', JSON.stringify({fingerprint:'fake',result:{input:'secret'}}));
  const g = await f.read();
  expect(g.nodes.filter(n => n.seq).map(n => [n.seq,n.status,n.query])).toEqual([[1,'failed',undefined],[2,'ok','项目迭代']]);
  expect(g.edges.filter(e => e.kind === 'followed')).toEqual([{ from:'step-0', to:'step-1', kind:'followed' }]);
  expect(g.edges.filter(e => e.kind === 'expanded')).toEqual([{from:'n-' + primary,to:'n-' + child,kind:'expanded',via:'step-1'}]);
  expect(g.nodes.find(node => node.noteId === child)?.citations).toContainEqual(expect.objectContaining({
    kind: 'tool', seq: 2, excerpt: '晚期真实命中', probeOrder: 2,
  }));
  expect(JSON.stringify(g)).not.toContain('secret');
});

it('binds old numeric search chunks to each signed query and rank only after scoped verification', async () => {
  const f = setup();
  const hash = (value: string) => createHash('sha256').update(value).digest('hex');
  const name = 'memory_search', sourceFile = 'Companion/old.txt';
  const first = { fileId: 23, id: 42, chunkId: 42, diaryName: 'Companion', sourceFile, fullPath: sourceFile,
    text: '石桥初稿的结构', score: 0.85 };
  const second = { ...first, id: 43, chunkId: 43, text: '试跑关卡的动画', score: 0.93 };
  const steps = ['关卡试跑','桥面结构','外部查询','伪造查询'].map((query,i) => {
    const callId = 'legacy-' + i, args = { query };
    const results = i === 0 ? [second, first] : i === 2 ? [{ ...first, diaryName: 'Foreign', text: '外部结果' }] : [first];
    f.store.setMetadata('effect:' + f.event.id + ':' + callId, JSON.stringify({
      fingerprint: i === 3 ? 'invalid' : hash(JSON.stringify([name,args])), result: { results },
    }));
    return { type:'tool_call', toolName:name, text:JSON.stringify(args), at:new Date(1000 + i).toISOString(), callId };
  });
  f.store.setMetadata('execution:' + f.event.replyMessageId, JSON.stringify({ steps }));
  f.evidence.verifiedChunks = [0,1,2].map(index => ({ index, id: child, checksum }));
  const g = await f.read();
  expect(f.messageMemory.mock.calls[0]?.[4]).toEqual([second,first,first].map((hit,i) => ({
    chunkId: hit.id, at: i === 2 ? 1001 : 1000, digest: hash(JSON.stringify([23,sourceFile,hit.text])),
  })));
  expect(g.nodes.filter(n => n.seq).map(n => n.query)).toEqual(['关卡试跑','桥面结构',undefined]);
  expect(g.nodes.find(n => n.noteId === child)?.citations).toMatchObject([
    { kind:'tool', seq:1, rank:1, excerpt:second.text, score:second.score },
    { kind:'tool', seq:1, rank:2, excerpt:first.text, score:first.score },
    { kind:'tool', seq:2, rank:1, excerptRef:1, score:first.score },
  ]);
  expect(JSON.stringify(g)).not.toMatch(/外部|伪造|old\.txt/u);
  f.evidence.verifiedChunks = [{ index:0, id:child, checksum:'0'.repeat(32) }];
  const changed = await f.read();
  expect(changed.partial).toBe(true);
  expect(JSON.stringify(changed)).not.toMatch(/关卡试跑|桥面结构|石桥初稿|试跑关卡/u);
  expect(changed.edges.some(e => e.kind === 'queried' && e.to === 'n-' + child)).toBe(false);
  expect(f.recall).not.toHaveBeenCalled();
});

it('separates dream activity and candidate review, matching the exact saved note version only', async () => {
  const f = setup(), scope = f.event;
  const maintenance = new BotMaintenanceStore(f.store);
  expect(maintenance.store).toBe(f.store);
  f.store.taskTransaction(sql => {
    sql.prepare(`INSERT INTO bot_maintenance_jobs(id,owner_key,domain_key,scope_json,kind,status,phase,automatic,
      source_version,created_at,updated_at,plan_json,metrics_json,narrative)
      VALUES('test',?,?,'{}','dream','review','pending_review',1,1,'2026-12-24','2026-12-25',?,'{}','secret')`)
      .run(maintenanceOwner(scope),maintenanceDomain(scope),JSON.stringify({sources:[
        {id:primary,checksum,role:'seed'},{id:child,checksum:'0'.repeat(32),role:'context'}]}));
    sql.prepare(`INSERT INTO bot_maintenance_candidates(job_id,id,position,status,revision,candidate_json,updated_at)
      VALUES('test','item',0,'pending','rev',?,'2026-12-25')`).run(JSON.stringify({sourceIds:[primary],content:'secret'}));
  });
  const g = await f.read();
  expect(g.nodes.filter(n=>n.kind==='dream').map(n=>n.title)).toEqual(['梦境','梦境候选']);
  expect(g.edges.filter(e=>e.to.startsWith('activity-') && e.from.startsWith('n-')).map(e=>e.from)).toEqual(['n-'+primary]);
  expect(JSON.stringify(g)).not.toContain('secret');
  f.store.taskTransaction(sql=>sql.prepare("UPDATE bot_maintenance_jobs SET phase='source_withdrawn' WHERE id='test'").run());
  expect((await f.read()).nodes.some(n=>n.kind==='dream')).toBe(false);
});

it('binds group results to each replying companion and denies other rooms, other senders and disabled owners', async () => {
  const f = setup(true);
  const g = await f.read();
  expect(g.replyCompanionIds?.sort()).toEqual(['a','b']);
  await expect(f.read({ conversationId: f.direct.id })).rejects.toThrow();
  await expect(f.read({ companionId: f.event.companionId === 'a' ? 'b' : 'a', messageId: f.event.replyMessageId })).rejects.toThrow();
  f.store.setCompanionEnabled(f.event.companionId, false);
  await expect(f.read()).rejects.toThrow();
  expect(f.messageMemory).toHaveBeenCalledTimes(1);
});

it('refuses withdrawn messages, erased turn logs, blocked source dependencies and concurrent changes', async () => {
  const f = setup();
  startMemoryLog(f.store, f.event.id, true);
  f.withdraw('source-0');
  await expect(f.read()).rejects.toThrow('已变化');
  expect(f.messageMemory.mock.calls[0]?.[3]).toContain('source-0');
  f.withdraw(f.event.replyMessageId);
  await expect(f.read()).rejects.toThrow('已变化');
  expect(f.store.getMetadata('vcp-turn:' + f.event.id)).toBeUndefined();
  const v = setup();
  v.messageMemory.mockImplementationOnce(async () => { v.withdraw('another-ancestor'); return v.evidence; });
  await expect(v.read()).rejects.toThrow('已变化');
  v.messageMemory.mockImplementationOnce(async () => {
    v.store.clearMemoryInspections(v.event.companionId, v.event.securityDomainId);
    return v.evidence;
  });
  await expect(v.read()).rejects.toThrow('已变化');
});
