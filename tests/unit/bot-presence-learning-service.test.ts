import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash as hashSource } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { expect, it, vi } from 'vitest';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { PresenceLearningStore } from '../../src/main/companion-bot/presence-learning-store';
import { PresenceLearning } from '../../src/main/companion-bot/presence-learning';
import { PresenceDiaryMemory } from '../../src/main/companion-bot/presence-learning-memory';
import { PresenceDiaryText } from '../../src/main/companion-bot/presence-diary-text';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotMemoryService, type BotMemoryPrepared, type BotMemoryScope, type BotMemoryWrite } from '../../src/main/companion-bot/memory-service';
import { BotService } from '../../src/main/companion-bot/service';
import { hasCompanionBackgroundWork } from '../../src/main/companion-bot/schedules';
import { companionQuietUntil } from '../../src/main/companion-bot/memory-maintenance-store';
import { COMPANION_IDLE_MAINTENANCE } from '../../src/shared/companion-bot-maintenance';
import { selectBotWorkerInstance } from '../../src/main/companion-bot/worker-host-selection';
import type { DshInstance } from '../../src/shared/dsh-launcher';
import type { NativeHostClient } from '../../src/main/dsh/native-host-client';

it('accepts a written reflection and rejects a transcript or serialized observation returned as a diary', () => {
  const draft = new PresenceDiaryText();
  const speech = '今天把花盆移到南边窗台。下次观察叶片什么时候舒展开。';
  draft.observe(speech);
  expect(draft.accepts(speech)).toBe(false);
  expect(draft.accepts('00:01.200 – 00:03.200 ' + speech)).toBe(false);
  expect(draft.accepts(JSON.stringify({ recordingAudio: [{ text: speech }] }))).toBe(false);
  expect(draft.accepts('她在试着给幼苗找一个更亮的位置。明天看看这扇窗有没有带来变化。')).toBe(true);
});

function memoryFixture(root: string, turns = new Map<string, BotMemoryPrepared>()) {
  const memory = new BotMemoryService({ root, runtime: async () => { throw Error('unused'); }, embedding: async () => { throw Error('unused'); } });
  vi.spyOn(memory, 'resumePrepared').mockImplementation(async ({ requestId }) => {
    const prepared = turns.get(requestId);
    if (!prepared) throw Object.assign(Error('missing'), { code: 'MEMORY_PREPARED_MISSING' });
    return prepared;
  });
  vi.spyOn(memory, 'prepareTurn').mockImplementation(async ({ scope, requestId, messages, observationSourceIds }) => {
    const prepared: BotMemoryPrepared = { scope, requestId, nativeContext: 'VCP 私聊上下文', events: [], messages: [], metadata: {},
      sourceMessageIds: [...messages.map(m => m.id), ...(observationSourceIds ?? [])], status: 'ready', inputHash: 'test' };
    turns.set(requestId, prepared); return prepared;
  });
  vi.spyOn(memory, 'finishTurn').mockResolvedValue({ recorded: true });
  return memory;
}

it.each([false, true])('avoids an idle turn, duplicate notes and a redundant daily turn, with optional growth (review offline %s)', async offline => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-presence-meaning-'));
  const store = new BotStore(':memory:'), journal = new PresenceLearningStore(store, root);
  const brain = new BotDshBrain({ getHost: async () => { throw Error('unused'); } });
  const memory = memoryFixture(root), stop = new AbortController();
  const prepareScope = vi.fn(async () => '0'), changed = vi.fn(), report = vi.fn();
  const write = vi.fn<(scope: BotMemoryScope, input: BotMemoryWrite) => Promise<boolean>>().mockResolvedValue(true);
  const reader = new PresenceLearning({ store, journal, brain, root, signal: stop.signal, busy: () => false,
    model: () => ({ model: 'fixture', apiKey: 'fixture', baseUrl: '', apiFormat: 'openai_chat' }),
    memory: new PresenceDiaryMemory(store, memory), release: () => undefined, callback: async () => ({ token: '', url: '' }),
    prepareScope, write, changed, report });
  try {
    const persona = '喜欢观察纸纹的装帧师', companion = store.createCompanion({ id: 'author', name: '纸鸢', persona });
    const room = store.openDirect(companion.id);
    const scope = { companionId: companion.id, conversationId: room.id, securityDomainId: room.securityDomainId };
    const start = new Date(); start.setDate(start.getDate() - 1); start.setHours(5, 0, 0, 0);
    const at = start.getTime(), hour = 3600_000;
    const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#787' } }).jpeg().toBuffer();
    await journal.add(scope, 'screen', jpeg, at, at, 'baseline');
    for (const t of [at + 2 * hour, at + 4 * hour]) await journal.add(scope, 'screen', jpeg, t, t);
    const body = '看了蓝雀在侧光下的样子，我发现第一眼的判断可能太仓促。';
    const reflection = { act: 'form', direction: 'methodology', baseline: '我过去习惯第一眼就下结论。',
      thought: '评价作品时多看一面再下判断。', next: '从另一个角度复核初步判断。', quote: '第一眼的判断可能太仓促', reason: '换了角度才看见纸纹。' };
    const run = vi.spyOn(brain, 'run').mockImplementation(async input => {
      const reply = { status: 'succeeded' as const, sessionId: input.laneId, eventId: input.eventId };
      if (input.laneId.startsWith('persona-review-')) {
        expect(store.nativeLaneCompanion(input.laneId)).toBe(companion.id);
        expect(JSON.parse(input.prompt)).toMatchObject({ persona, context: expect.stringContaining(body) });
        if (offline) throw Error('review unavailable');
        return { ...reply, text: 'trait' };
      }
      expect(input.system).toContain(persona);
      expect(input.memoryContext).toBe('VCP 私聊上下文');
      return { ...reply, text: body + '\n[[成长]]\n```json\n' + JSON.stringify(reflection) + '\n```' };
    });
    vi.spyOn(brain, 'archive').mockResolvedValue();
    vi.spyOn(memory, 'readNote').mockImplementation(async (_scope, { id }) => {
      const source = write.mock.calls[0]![1];
      return { id, sourceEventId: source.sourceEventId, content: source.content, indexState: 'indexed', checksum: 'a'.repeat(32) };
    });
    const now = Date.now();
    for (let i = 0; i < 4; i++) {
      reader.poll(now + i * hour);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(i + 1));
      await reader.drain();
      if (i === 0) {
        expect(prepareScope).not.toHaveBeenCalled();
        expect(run).not.toHaveBeenCalled();
      }
    }
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]![1].content).not.toContain('[[成长]]');
    expect(memory.prepareTurn).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledTimes(3);
    expect(report).toHaveBeenCalledTimes(offline ? 1 : 0);
    if (offline) expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: 'review unavailable' }));
    expect(store.growth.page(companion.id).records).toHaveLength(offline ? 0 : 1);
    expect(journal.history(scope)[0]).toMatchObject({ pending: 0, indexing: 0, organized: 1, reviewedWithoutDiary: 2, dayOrganized: false });
    expect(journal.claim(now + 48 * hour)).toBeUndefined();
  } finally { stop.abort(); await reader.drain(); await memory.close(); store.close(); await rm(root, { recursive: true, force: true }); }
});

it('gives a text-only companion the annotation, bounds invalid rewrites across restarts and allows an explicit fresh attempt', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-presence-rewrite-'));
  const store = new BotStore(':memory:'), journal = new PresenceLearningStore(store, root);
  const brain = new BotDshBrain({ getHost: async () => { throw Error('unused'); } });
  const memory = memoryFixture(root), stop = new AbortController(), changed = vi.fn();
  const write = vi.fn<(scope: BotMemoryScope, input: BotMemoryWrite) => Promise<boolean>>().mockResolvedValue(true);
  const open = () => new PresenceLearning({ store, journal, brain, root, signal: stop.signal, busy: () => false,
    model: () => ({ model: 'fixture', apiKey: 'fixture', baseUrl: '', apiFormat: 'openai_chat', imageSupport: 'unsupported' }),
    memory: new PresenceDiaryMemory(store, memory), release: () => undefined, callback: async () => ({ token: '', url: '' }),
    prepareScope: async () => '0', write, changed });
  let reader = open(), now = new Date(2026, 11, 7, 9).getTime();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    const companion = store.createCompanion({ id: 'author', name: '纸鸢', persona: '观察纸纹' });
    const room = store.openDirect(companion.id);
    const scope = { companionId: companion.id, conversationId: room.id, securityDomainId: room.securityDomainId };
    const day = '2026-12-07', note = '小蓝雀终于装订成功。';
    await journal.add(scope, 'screen', Buffer.from('local-only'), now, now, 'baseline');
    const page = () => journal.observations(scope, day);
    const item = page().items[0]!;
    await journal.editObservation(scope, day, { id: item.id, kind: 'screen', batchId: item.batchId, revision: 0, action: 'annotate', text: note });
    const run = vi.spyOn(brain, 'run').mockImplementation(async input => {
      expect(input.observationImages).toHaveLength(0);
      expect(JSON.parse(input.prompt).userAnnotations).toMatchObject([{ id: item.id, text: note }]);
      input.beforeSendTurn?.();
      return { status: 'succeeded', sessionId: input.laneId, eventId: input.eventId,
        text: changed.mock.calls.length < 2 ? note : '总算盼到了那册小书成形。' };
    });
    vi.spyOn(brain, 'archive').mockResolvedValue();
    now += 91 * 60_000;
    for (let i = 0; i < 2; i++) {
      reader.poll(now);
      await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(i + 1));
      await reader.drain();
      reader = open();
      now += 6 * 60_000;
    }
    expect(page().batches[0]).toMatchObject({ stage: 'invalid', canReview: true });
    expect(journal.claim(now + 60 * 60_000)).toBeUndefined();
    expect(run).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalled();
    expect(journal.requestReview(scope, day, item.batchId, now)).toBe(true);
    expect(journal.requestReview(scope, day, item.batchId, now)).toBe(false);
    reader.poll(now);
    await vi.waitFor(() => expect(page().batches[0]?.stage).toBe('learned'));
    expect(new Set(run.mock.calls.map(([input]) => input.eventId)).size).toBe(3);
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]![1].derivedEventIds).toContain(item.id);
    expect(JSON.stringify(vi.mocked(memory.prepareTurn).mock.calls)).not.toContain(note);
  } finally { clock.mockRestore(); stop.abort(); await reader.drain(); await memory.close(); store.close(); await rm(root, { recursive: true, force: true }); }
});

it('finishes an uneventful interval without publishing a memory and keeps reviewed material available until normal cleanup', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-presence-no-diary-'));
  const memory = memoryFixture(root);
  vi.spyOn(memory, 'withdrawnSources').mockResolvedValue({ revision: '0', sourceEventIds: [], sourceMessageIds: [] });
  const write = vi.spyOn(memory, 'remember');
  const brain = new BotDshBrain({ getHost: async () => { throw Error('unused'); } });
  const turn = vi.spyOn(brain, 'run').mockImplementation(async input => {
    expect(input.system).toContain('用户明确说过的目标');
    expect(input.system).toContain('[[本时段无需写手记]]');
    return { sessionId: input.laneId, eventId: input.eventId, status: 'succeeded', text: '[[本时段无需写手记]]' };
  });
  vi.spyOn(brain, 'archive').mockResolvedValue();
  const service = new BotService({ root, memory, brain, onEvent: () => undefined,
    model: () => ({ apiFormat: 'openai_chat', baseUrl: '', apiKey: 'fixture', model: 'vision' }) });
  try {
    await service.handle({ type: 'state' });
    const companion = service.store.createCompanion({ id: 'reader', name: '纸鸢', persona: '喜欢观察生活' });
    const scope = service.presenceLearningScope(service.store.openDirect(companion.id).id);
    const observed = Date.now() - 3 * 3600_000;
    const still = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#aaa' } }).jpeg().toBuffer();
    const journal = service.presenceLearningStore;
    await journal.add(scope, 'screen', still, observed, observed);
    const day = journal.history(scope)[0]!.day;
    await vi.waitFor(() => expect(journal.history(scope)[0]).toMatchObject({
      reviewedWithoutDiary: 1, organized: 0, skipped: 0, pending: 0,
    }), { timeout: 6000 });
    await vi.waitFor(() => expect(memory.finishTurn).toHaveBeenCalledWith(expect.anything(), '', false), { timeout: 6000 });
    expect(turn).toHaveBeenCalledOnce();
    expect(write).not.toHaveBeenCalled();
    const record = journal.observations(scope, day).items[0]!;
    await journal.clean();
    expect(await journal.observationMedia(scope, day, record.id)).toBeDefined();
    expect(journal.claim(Date.now() + 2 * 86400_000)).toBeUndefined();
    await journal.clean(Date.now() + 3601_000);
    expect(await journal.observationMedia(scope, day, record.id)).toBeUndefined();
  } finally {
    await service.shutdown();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

it('interrupts an admitted diary on user input and measures quiet time from the end of a long foreground reply', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),'wlb-idle-presence-'));
  let now = new Date(2026,11,7,15).getTime();
  const clock = vi.spyOn(Date,'now').mockImplementation(()=>now);
  const quiet = COMPANION_IDLE_MAINTENANCE.quietMs;
  const memory = memoryFixture(root);
  vi.spyOn(memory,'withdrawnSources').mockResolvedValue({revision:'0',sourceEventIds:[],sourceMessageIds:[]});
  const brain = new BotDshBrain({getHost:async()=>{ throw Error('unused'); }});
  vi.spyOn(brain,'archive').mockResolvedValue();
  let interrupted: AbortSignal | undefined, finishChat: (()=>void) | undefined;
  const diaryRequests: string[] = [];
  vi.spyOn(brain,'run').mockImplementation(async input=>{
    if (input.laneId.startsWith('presence-diary-')) {
      diaryRequests.push(input.eventId); input.beforeSendTurn?.();
      if (diaryRequests.length === 1) {
        interrupted = input.signal;
        await new Promise<void>((_resolve,reject)=>input.signal!.addEventListener('abort',()=>reject(input.signal!.reason),{once:true}));
      }
      return {sessionId:input.laneId,eventId:input.eventId,status:'succeeded',text:'[[本时段无需写手记]]'};
    }
    await new Promise<void>(resolve=>{ finishChat=resolve; });
    return {sessionId:input.laneId,eventId:input.eventId,status:'succeeded',text:'我听到了。'};
  });
  const service = new BotService({root,memory,brain,onEvent:()=>undefined,
    model:()=>({apiFormat:'openai_chat',apiKey:'fixture',baseUrl:'',model:'vision'})});
  try {
    await service.handle({type:'state'});
    const companion = service.store.createCompanion({id:'quiet-writer',name:'纸鸢',persona:'喜欢观察'});
    const scope = service.presenceLearningScope(service.store.openDirect(companion.id).id);
    const journal = service.presenceLearningStore;
    const observed = now - 3*3600_000;
    const still = await sharp({create:{width:16,height:16,channels:3,background:'#456'}}).jpeg().toBuffer();
    await journal.add(scope,'screen',still,observed,observed);
    await vi.waitFor(()=>expect(interrupted?.aborted).toBe(false),{timeout:6000});
    await service.handle({type:'message.send',conversationId:scope.conversationId,requestId:'quiet-window',content:'和我说句话。'});
    expect(interrupted!.aborted).toBe(true);
    await vi.waitFor(()=>expect(finishChat).toBeTypeOf('function'),{timeout:6000});
    now += quiet*2;
    const chatFinishedAt = now;
    finishChat!();
    await vi.waitFor(()=>expect(companionQuietUntil(service.store,companion.id)).toBe(chatFinishedAt+quiet));
    expect(service.store.hasForegroundWork(companion.id)).toBe(false);
    const claim = vi.spyOn(journal,'claim');
    now = chatFinishedAt+quiet-1000;
    await vi.waitFor(()=>expect(claim.mock.calls.some(([at])=>at===now)).toBe(true),{timeout:5000});
    expect(diaryRequests).toHaveLength(1);
    now += 31_000;
    await vi.waitFor(()=>expect(journal.history(scope)[0]).toMatchObject({reviewedWithoutDiary:1}),{timeout:6000});
    expect(diaryRequests).toEqual([diaryRequests[0],diaryRequests[0]]);
  } finally {
    finishChat?.(); await service.shutdown(); clock.mockRestore();
    await rm(root,{recursive:true,force:true,maxRetries:3});
  }
},20_000);

it('automatically transcribes previously admitted media and indexes a private diary after restart without a meeting or new capture', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-headless-diary-'));
  const database = path.join(root, 'bot.sqlite'), media = path.join(root, 'presence-learning-media');
  const observed = new Date(2026, 11, 7, 10).getTime();
  let now = observed + 2 * 3600_000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  let previous: BotStore | undefined, service: BotService | undefined;
  try {
    previous = new BotStore(database);
    previous.createCompanion({ id: 'watcher', name: '木棉', persona: '留意花草的变化。' });
    const room = previous.openDirect('watcher');
    const scope = { companionId: 'watcher', conversationId: room.id, securityDomainId: room.securityDomainId };
    const journal = new PresenceLearningStore(previous, media);
    const original = Buffer.alloc(80, 6);
    await journal.add(scope, 'screen', Buffer.from('previously authorized still'), observed, observed);
    await journal.enqueueClip(scope, original, observed, observed + 4000);
    const sourceIds = (store: BotStore) => store.taskTransaction(sql => sql.prepare(
      'SELECT id FROM bot_presence_evidence UNION ALL SELECT id FROM bot_presence_clips ORDER BY id').all());
    const before = sourceIds(previous);
    const batch = previous.taskTransaction(sql => sql.prepare("SELECT id FROM bot_presence_batches WHERE kind='batch'").get()) as {id:string};
    previous.close(); previous = undefined;
    expect(hasCompanionBackgroundWork(database)).toBe(true);

    const memory = memoryFixture(root);
    const noteIds = new Set<string>();
    vi.spyOn(memory, 'withdrawnSources').mockResolvedValue({revision:'0',sourceEventIds:[],sourceMessageIds:[]});
    vi.spyOn(memory, 'rememberReceipt').mockImplementation(async (_scope, input) =>
      noteIds.has(input.sourceEventId) ? {found:true,receipt:{state:'indexed'}} : {found:false});
    const write = vi.spyOn(memory, 'remember').mockImplementation(async (_scope, input) => {
      noteIds.add(input.sourceEventId);
      return {state:'indexed'};
    });
    const recognize = vi.fn(async (bytes: Uint8Array) => {
      expect(Buffer.from(bytes)).toEqual(original);
      return {status:'ready' as const,durationSeconds:4,segments:[{startSeconds:1,endSeconds:2,text:'看看这盆新芽。'}]};
    });
    let runningHost = false, hostStarts = 0, sessionId = '';
    const request = vi.fn(async (route: string, body: {sessionId:string;eventId:string;prompt:string}) => {
      if (route === '/bot/lanes') { sessionId = body.sessionId; return {sessionId,cursor:0}; }
      if (route.endsWith('/turn')) {
        expect(JSON.parse(body.prompt)).toMatchObject({recordingAudio:[{text:'看看这盆新芽。'}],
          preprocessing:{groups:[expect.objectContaining({screens:1,utterances:1})]}});
        return {accepted:true,result:{sessionId,eventId:body.eventId,status:'succeeded',text:'我记下了窗边的嫩绿，明天再来看看它的变化。'}};
      }
      if (route.endsWith('/archive')) return {};
      throw Error('Unexpected background operation ' + route);
    });
    const brain = new BotDshBrain({getHost:async (_id, _signal, _lane, options) => {
      if (!runningHost) {
        if (options?.runningOnly || options?.explicit) throw Error('The shared executor has not been launched in this session.');
        runningHost = true; hostStarts++;
      }
      return {client:{request} as unknown as NativeHostClient};
    }});
    const report = vi.fn();
    service = new BotService({root,brain,memory,recognizePresenceClip:recognize,report,onEvent:()=>undefined,
      model:()=>({apiFormat:'openai_chat',apiKey:'fixture',baseUrl:'',model:'text',imageSupport:'unsupported'})});
    const capture = vi.spyOn(service,'dailyPresenceTarget');
    const status = () => service!.store.taskTransaction(sql => sql.prepare('SELECT state FROM bot_presence_batches WHERE id=?').get(batch.id));
    // BotService.start installs the same timer as the application startup path. No UI action, wake or manual poll.
    await vi.waitFor(() => expect(service!.presenceLearningStore.transcripts(scope,'2026-12-07').items[0]?.text).toBe('看看这盆新芽。'), {timeout:6000});
    now += 31_000;
    await vi.waitFor(() => expect(status()).toEqual({state:'learned'}), {timeout:6000});
    expect(hostStarts).toBe(1);
    expect(recognize).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledOnce();
    expect(write.mock.calls[0]).toMatchObject([scope,expect.objectContaining({sourceEventId:batch.id,diaryDate:'2026-12-07',
      content:expect.stringContaining('窗边的嫩绿')}),expect.anything()]);
    expect(sourceIds(service.store)).toEqual(before);
    expect(capture).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  } finally {
    await service?.shutdown(); previous?.close(); clock.mockRestore();
    await rm(root,{recursive:true,force:true,maxRetries:3});
  }
},15_000);

it('yields to chat without escalating retries, stamps a real native turn at /turn and checks VCP receipts without stamping again', async () => {
  const root=await mkdtemp(path.join(os.tmpdir(),'wlb-presence-dispatch-')), store=new BotStore(':memory:');
  const journal=new PresenceLearningStore(store,root), memory=memoryFixture(root), stop=new AbortController();
  const companion=store.createCompanion({ id:'reader',name:'纸鸢',persona:'留意纸张' });
  const room=store.openDirect(companion.id), scope={ companionId:companion.id,conversationId:room.id,securityDomainId:room.securityDomainId };
  const minute=60_000, start=new Date(2026,11,7,8).getTime();
  let now=start+91*minute, busy=true, interruptAttach=true, allowIndexing=false, session='', sends=0;
  let finishIndex: (()=>void)|undefined;
  const read=()=>store.taskTransaction(sql=>sql.prepare(`SELECT state,attempts,attempted_at,dispatched_at,next_due,draft IS NOT NULL AS staged
    FROM bot_presence_batches WHERE kind='batch'`).get()) as
    { state:string; attempts:number; attempted_at:number; dispatched_at:number|null; next_due:number; staged:number };
  const client={ request:async (url:string, body:{ sessionId:string;eventId:string })=>{
    if (url==='/bot/lanes') {
      expect(read().dispatched_at).toBeNull();
      session=body.sessionId;
      if (interruptAttach) { busy=true; interruptAttach=false; }
      return { sessionId:session,cursor:0 };
    }
    if (url.endsWith('/turn')) {
      sends++;
      expect(read().dispatched_at).toBe(now);
      return { accepted:true,result:{ sessionId:session,eventId:body.eventId,status:'succeeded',text:'我看到了一张纸。' } };
    }
    if (url.endsWith('/archive')) return {};
    throw Error('unexpected fixture request ' + url);
  } } as unknown as NativeHostClient;
  const brain=new BotDshBrain({ getHost:async()=>({client}) });
  const reader=new PresenceLearning({ store,journal,memory:new PresenceDiaryMemory(store,memory),brain,root,signal:stop.signal,busy:()=>busy,
    model:()=>({ apiFormat:'openai_chat',apiKey:'test',baseUrl:'',model:'vision' }),
    callback:async()=>({url:'fixture',token:'fixture'}),release:()=>undefined,prepareScope:async()=>'0',
    write:async()=>{
      if (!allowIndexing) throw Object.assign(Error('等待索引'),{code:'MEMORY_SYNC_TIMEOUT'});
      busy=true;
      return new Promise<boolean>(resolve=>{ finishIndex=()=>resolve(true); });
    },changed:()=>undefined });
  const clock=vi.spyOn(Date,'now').mockImplementation(()=>now);
  const intervals=vi.spyOn(globalThis,'setInterval');
  const poll=async()=>{ await new Promise<void>(resolve=>setImmediate(resolve)); reader.poll(now); };
  try {
    const jpeg=await sharp({create:{width:12,height:12,channels:3,background:'#458'}}).jpeg().toBuffer();
    await journal.add(scope,'screen',jpeg,start,start);
    for (let i=0;i<5;i++) {
      await poll();
      expect(read()).toMatchObject({ state:'open',attempts:0,attempted_at:null,dispatched_at:null });
      now+=minute;
    }
    busy=false;
    await poll();
    await vi.waitFor(()=>expect(read()).toMatchObject({ state:'pending',attempts:0,next_due:now+minute,dispatched_at:null }));
    expect(sends).toBe(0);
    busy=false; now+=minute;
    const dispatched=now;
    await poll();
    await vi.waitFor(()=>expect(read()).toMatchObject({ state:'pending',staged:1,dispatched_at:dispatched,next_due:now+5*minute }));
    now+=5*minute;
    await poll();
    await vi.waitFor(()=>expect(read()).toMatchObject({ state:'pending',staged:1,dispatched_at:dispatched,next_due:now+5*minute }));
    allowIndexing=true; now+=5*minute;
    await poll();
    await vi.waitFor(()=>expect(finishIndex).toBeTypeOf('function'));
    const heartbeat=intervals.mock.calls.filter(([,delay])=>delay===minute).at(-1)![0] as ()=>void;
    now+=minute; heartbeat(); finishIndex!();
    await vi.waitFor(()=>expect(read()).toMatchObject({ state:'learned',dispatched_at:dispatched }));
    expect(sends).toBe(1);
    expect(memory.prepareTurn).toHaveBeenCalledTimes(1);
  } finally { intervals.mockRestore(); clock.mockRestore(); finishIndex?.(); stop.abort(); await reader.drain(); await memory.close(); store.close(); await rm(root,{recursive:true,force:true}); }
});

it('resumes a short observation, stages the persona-authored diary, then completes from its VCP receipt and rolls up the day', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-presence-diary-'));
  const indexed = new Set<string>();
  const writes: Array<{ scope: BotMemoryScope; input: BotMemoryWrite }> = [];
  const prompts: string[] = [];
  const firstPersona = '我喜欢收集纸张纹理。';
  const secondPersona = '我是装帧师，翻笔记时先看装订线。';
  const turns = new Map<string, BotMemoryPrepared>();
  const finished: string[] = [];
  let requestedSheet: { id: string; recordingId: string };
  let allowIndexing = false;
  const open = () => {
    const memory = memoryFixture(root, turns);
    vi.spyOn(memory, 'readNote').mockImplementation(async (_scope, { id }) => {
      const source = writes.find(w => hashSource('sha256').update(w.input.sourceEventId).digest('hex') === id)?.input;
      if (!source) throw Error('Unknown fixture journal');
      return { id, sourceEventId: source.sourceEventId, indexState: 'indexed', checksum: 'a'.repeat(32), content: source.content + ' 我后来校正了纸张的颜色。' };
    });
    vi.mocked(memory.finishTurn).mockImplementation(async (prepared, text, completed) => {
      expect(completed).toBe(true); expect(text).toContain('静止的画面'); finished.push(prepared.requestId); return { recorded: true };
    });
    const read = vi.spyOn(memory, 'readScoped').mockResolvedValue({ available: true, records: [{id: 'a'.repeat(64)}],
      provenance: { revision: '0', sourceEventIds: ['related-note-source'], sourceMessageIds: ['remember-this-message'] } });
    vi.spyOn(memory, 'withdrawnSources').mockResolvedValue({ revision: '0', sourceEventIds: [], sourceMessageIds: [] });
    vi.spyOn(memory, 'rememberReceipt').mockImplementation(async (_scope, input) => indexed.has(input.sourceEventId)
      ? { found: true, receipt: { state: 'indexed' } } : { found: false });
    vi.spyOn(memory, 'remember').mockImplementation(async (scope, input) => {
      writes.push({ scope, input });
      if (allowIndexing) indexed.add(input.sourceEventId);
      return { state: allowIndexing ? 'indexed' : 'pending' };
    });
    const brain = new BotDshBrain({ getHost: async () => { throw Error('unused'); } });
    vi.spyOn(brain, 'run').mockImplementation(async input => {
      prompts.push(input.prompt);
      const ownerId = service.store.nativeLaneCompanion(input.laneId);
      expect(ownerId).toBe('diarist');
      const instance = { id: 'shared' } as DshInstance;
      await expect(selectBotWorkerInstance({ resolveBotInstance: async () => instance }, service.store, input.laneId)).resolves.toBe(instance);
      expect(input.audience?.allowedConversationIds).toEqual([service.store.openDirect(ownerId!).id]);
      expect(input.system).toContain('你是世界线盒子的伙伴 纸鸢。');
      expect(input.system).toContain(prompts.length === 1 ? firstPersona : secondPersona);
      expect(input.system).not.toContain(prompts.length === 1 ? secondPersona : firstPersona);
      expect(input.prompt).not.toContain('personaAndWorldview');
      expect(input.memoryContext).toBe('VCP 私聊上下文');
      expect(input.tools.map(t => t.name).sort()).toEqual(['memory_list','memory_note','memory_recall_details','memory_search',
        ...(prompts.length === 1 ? ['presence_records'] : [])]);
      const tool = (name: string, args: object) => fetch(input.callback.url, { method: 'POST',
        headers: { authorization: 'Bearer ' + input.callback.token, 'content-type': 'application/json' },
        body: JSON.stringify({ eventId: input.eventId, laneId: input.laneId, callId: name, name, args }) });
      expect((await tool('memory_search', { query: '共同的兴趣' })).ok).toBe(true);
      expect(read.mock.lastCall?.[0]).toEqual(service.presenceLearningScope(service.store.openDirect('diarist').id));
      expect((await tool('memory_search', { conversationId: 'other-room', query: '越权' })).ok).toBe(false);
      expect((await tool('chat_send_sticker', {})).ok).toBe(false);
      if (prompts.length === 1) {
        expect(input.ephemeralObservation).toBe(true);
        expect(input.observationImages).toHaveLength(1);
        const initial=JSON.parse(input.prompt) as { frames:{id:string}[];recordingAudio:{recordingId:string}[] };
        expect(initial.frames.map(row=>row.id)).not.toContain(requestedSheet.id);
        expect(initial.recordingAudio.map(row=>row.recordingId)).not.toContain(requestedSheet.recordingId);
        const reply = await tool('presence_records', {operation:'read',ids:[requestedSheet.id]});
        expect(reply.ok).toBe(true);
        expect(await reply.json()).toMatchObject({ok:true,result:{
          frames:[{id:requestedSheet.id,recordingId:requestedSheet.recordingId,role:'motion'}],
          sourceEventIds:expect.arrayContaining([requestedSheet.id,requestedSheet.recordingId]),
        }});
      } else {
        expect(input.observationImages).toHaveLength(0);
        expect(input.prompt).toContain('只看到了一个静止的画面');
      }
      return { text: '我只看到了一个静止的画面。', status: 'succeeded', sessionId: input.laneId, eventId: input.eventId };
    });
    vi.spyOn(brain, 'archive').mockResolvedValue();
    const service = new BotService({ root, memory, brain, onEvent: () => undefined,
      model: () => ({ apiFormat: 'openai_chat', baseUrl: '', apiKey: 'fixture', model: 'vision' }) });
    return service;
  };
  let service = open();
  try {
    await service.handle({ type: 'state' });
    service.store.createCompanion({ id: 'diarist', name: '纸鸢', persona: firstPersona });
    const room = service.store.openDirect('diarist');
    const observed = new Date(); observed.setDate(observed.getDate() - 1); observed.setHours(23, 58, 0, 0);
    const jpeg = await sharp({ create: { width: 12, height: 12, channels: 3, background: '#567' } }).jpeg().toBuffer();
    await service.dailyPresenceTarget(room.id).save(jpeg, observed.getTime(), observed.getTime());
    const scope = service.presenceLearningScope(room.id);
    await service.shutdown();

    // Put a later motion sheet outside both the initial visual preview and the two audio status samples.
    // Opening the live service afterwards exercises the same private tool callback and durable VCP write.
    const seed = new BotStore(path.join(root,'bot.sqlite'));
    const journal = new PresenceLearningStore(seed,path.join(root,'presence-learning-media'));
    try {
      let lastRecording='';
      for (let i=0;i<3;i++) {
        const from=observed.getTime()+1000+i*5000;
        await journal.enqueueClip(scope,Buffer.alloc(80,4),from,from+3000);
        const clip=journal.claimClip()!;
        await journal.finishClip(clip,{status:'silent'},jpeg);
        lastRecording=clip.id;
      }
      const day=journal.history(scope)[0]!.day;
      const motion=journal.observations(scope,day,{filter:'visual'}).items.find(row=>row.recordingId===lastRecording)!;
      requestedSheet={id:motion.id,recordingId:lastRecording};
    } finally { await journal.drain(); seed.close(); }

    service = open();
    await vi.waitFor(() => expect(writes).toHaveLength(1), { timeout: 6000 });
    expect(writes[0]!.scope).toEqual(service.presenceLearningScope(room.id));
    const diaryDate = [observed.getFullYear(), String(observed.getMonth() + 1).padStart(2, '0'), String(observed.getDate()).padStart(2, '0')].join('-');
    expect(writes[0]!.input).toMatchObject({ diaryDate, expectedSourceRevision: '0', derivedNoteIds: ['a'.repeat(64)],
      derivedMessageIds: expect.arrayContaining(['remember-this-message']), derivedEventIds: expect.arrayContaining([
        'related-note-source',JSON.parse(prompts[0]!).frames[0].id,requestedSheet.id,requestedSheet.recordingId]) });
    const batchId = writes[0]!.input.sourceEventId;
    await vi.waitFor(() => expect(service.store.taskTransaction(sql => sql.prepare('SELECT state FROM bot_presence_batches WHERE id=?').get(batchId)))
      .toEqual({ state: 'pending' }));
    expect(service.presenceLearningStore.history(writes[0]!.scope)[0]).toMatchObject({ organized: 1, pending: 0, learnedAt: undefined });
    service.store.savePersonaTemplate('diarist', { name: '装帧师', prompt: secondPersona, activate: true });
    await service.shutdown();

    allowIndexing = true; indexed.add(batchId);
    service = open();
    service.store.taskTransaction(sql => sql.prepare('UPDATE bot_presence_batches SET next_due=0 WHERE id=?').run(batchId));
    await vi.waitFor(() => expect(service.presenceLearningStore.history(writes[0]!.scope)[0]?.learnedAt).toEqual(expect.any(Number)), { timeout: 6000 });
    expect(prompts).toHaveLength(1);
    expect(writes).toHaveLength(1);
    await service.shutdown();

    service = open();
    await vi.waitFor(() => expect(service.presenceLearningStore.history(writes[0]!.scope)[0]?.dayOrganized).toBe(true), { timeout: 6000 });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('我后来校正了纸张的颜色');
    expect(writes.at(-1)!.input.derivedEventIds).toContain(batchId);
    expect(writes.at(-1)!.input.sourceMessageIds).toEqual([writes.at(-1)!.input.sourceEventId]);
    await vi.waitFor(() => expect(new Set(finished).size).toBe(2), { timeout: 6000 });
  } finally { await service.shutdown(); await rm(root, { recursive: true, force: true }); }
}, 30000);

it('keeps the observation date through a VCP create whose file receipt was interrupted', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'wlb-observation-date-'));
  const { BotHost } = createRequire(path.resolve('resources/vcp-memory/package.json'))('./lib/bot-host.cjs');
  const host = new BotHost(home);
  const write = { diaryDate: '2024-02-29', content: '回想我当时看到的画面。', sourceEventId: 'observed-leap-day' };
  try {
    const callTool = vi.fn(async (_: string, args: { Date: string; Content: string; fileName: string }) => {
      const fileName = args.Date + '-12_00_00-' + args.fileName + '.txt';
      await writeFile(path.join(home, 'dailynote', 'Companion', fileName), '[' + args.Date + '] - Companion\n[12:00]\n' + args.Content);
      throw Error('interrupted after writing');
    });
    await expect(host.remember({ config: {}, callTool }, write)).rejects.toThrow('interrupted');
    expect(callTool.mock.calls[0]![1].Date).toBe(write.diaryDate);
    await expect(host.rememberReceipt(write)).resolves.toMatchObject({ found: true, receipt: { state: 'pending' } });
    await expect(host.remember({ config: {}, callTool }, { ...write, diaryDate: '2023-02-29' })).rejects.toThrow('observation date');
    expect(callTool).toHaveBeenCalledTimes(1);
  } finally { host.close(); await rm(home, { recursive: true, force: true }); }
});

it.each(['unsupported', 'supported'] as const)('resumes the same private VCP turn and keeps later messages outside a chat-only observation (vision %s)', async imageSupport => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-presence-excerpts-'));
  const store = new BotStore(':memory:'), journal = new PresenceLearningStore(store, root);
  const brain = new BotDshBrain({ getHost: async () => { throw Error('unused'); } });
  const memory = memoryFixture(root), stop = new AbortController();
  const write = vi.fn().mockResolvedValue(true);
  const reader = new PresenceLearning({ store, journal, brain, root, signal: stop.signal, busy: () => false,
    model: () => ({ model: 'fixture', apiKey: 'fixture', baseUrl: '', apiFormat: 'openai_chat', imageSupport }),
    memory: new PresenceDiaryMemory(store, memory), release: () => undefined, callback: async () => ({ token: '', url: '' }),
    prepareScope: async () => '0', write, changed: () => undefined });
  try {
    const companion = store.createCompanion({ id: 'author', name: '纸鸢', persona: '观察纸纹' });
    const room = store.openDirect(companion.id);
    const scope = { companionId: companion.id, conversationId: room.id, securityDomainId: room.securityDomainId };
    const at = Date.now() - 28 * 3600_000, now = Date.now();
    const publish = (content: string) => store.enqueue({ conversationId: room.id, senderId: 'user', content }).message.id;
    const unsubscribe = journal.observeMessages(scope);
    const stamp = vi.spyOn(Date, 'now').mockReturnValue(at);
    let inRange: string;
    try { inRange = publish('蓝雀是这张纸试样的名字。'); }
    finally { stamp.mockRestore(); unsubscribe(); }
    const future = publish('这是明天才发生的事。');
    const receiptDirectory=path.join(BotDshBrain.diaryDirectory(root,companion.id),'.worldlinebox-brain');
    await mkdir(receiptDirectory,{recursive:true});
    const receipt=(id:string)=>path.join(receiptDirectory,BotDshBrain.sessionId(id)+'-pending.json');
    const run = vi.spyOn(brain, 'run')
      .mockImplementationOnce(async input => new Promise((_, reject) => input.signal!.addEventListener('abort', () => reject(input.signal!.reason), { once: true })))
      .mockImplementationOnce(async input => ({ status: 'failed', sessionId: input.laneId, eventId: input.eventId, text: '', error: 'terminal' }))
      .mockImplementationOnce(async input => {
        await writeFile(receipt(input.eventId),'recoverable final');
        return { status:'succeeded', sessionId:input.laneId, eventId:input.eventId, text:'我记下了蓝雀。' };
      });
    vi.spyOn(brain, 'archive').mockResolvedValue();
    reader.poll(now);
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    const preparation = vi.mocked(memory.prepareTurn).mock.calls[0]![0];
    expect(preparation.observationSourceIds).toEqual([inRange]);
    expect(preparation.messages).toHaveLength(1);
    expect(preparation.messages[0]).toMatchObject({ senderId: 'presence-journal', timestamp: at });
    expect(JSON.stringify(preparation)).not.toContain('蓝雀是这张纸试样的名字。');
    expect(JSON.stringify(preparation)).not.toContain(future);
    expect(run.mock.calls[0]![0].prompt).toContain('蓝雀是这张纸试样的名字。');
    expect(run.mock.calls[0]![0].observationImages).toEqual([]);
    expect(run.mock.calls[0]![0].ephemeralObservation).toBe(true);
    const suspended=receipt(run.mock.calls[0]![0].eventId);
    await writeFile(suspended,'keep for same turn');
    reader.foreground(companion.id);
    await reader.drain();
    await expect(readFile(suspended,'utf8')).resolves.toBe('keep for same turn');
    expect(store.listPendingMemory().filter(j => j.kind === 'response')).toEqual([]);
    reader.poll(now + 6 * 60000);
    await vi.waitFor(() => expect(store.listPendingMemory().some(j => j.payload.completed === false)).toBe(true));
    expect(run.mock.calls[1]![0].eventId).toBe(run.mock.calls[0]![0].eventId);
    await vi.waitFor(async()=>{await expect(readFile(suspended)).rejects.toMatchObject({code:'ENOENT'});});
    expect(memory.prepareTurn).toHaveBeenCalledTimes(1);
    reader.poll(now + 20 * 60000);
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(run.mock.calls[2]![0].eventId).not.toBe(run.mock.calls[0]![0].eventId);
    await expect(readFile(receipt(run.mock.calls[2]![0].eventId))).rejects.toMatchObject({code:'ENOENT'});
    expect(memory.prepareTurn).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0]?.[1].derivedMessageIds).toContain(inRange);
    expect(write.mock.calls[0]?.[1].derivedMessageIds).not.toContain(future);
  } finally { stop.abort(); await reader.drain(); await memory.close(); store.close(); await rm(root, { recursive: true, force: true }); }
});

it('withdraws a derived diary when its read source is forgotten without withdrawing the source when the diary alone is removed', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'wlb-diary-read-sources-'));
  const { BotHost } = createRequire(path.resolve('resources/vcp-memory/package.json'))('./lib/bot-host.cjs');
  const host = new BotHost(home);
  try {
    const runtime = { config: {}, callTool: async (_: string, args: { Date: string; Content: string; fileName: string }) => {
      const fileName = args.Date + '-12_00_00-' + args.fileName + '.txt';
      await writeFile(path.join(home, 'dailynote', 'Companion', fileName), args.Content);
      return { status: 'success', result: { fileName, folder: 'Companion' } };
    } };
    const parent = await host.remember(runtime, { content: '共同记忆', sourceEventId: 'private-alone' });
    const derive = (id: string) => host.remember(runtime, { content: '日记正文', sourceEventId: id, derivedNoteIds: [parent.id], derivedMessageIds: ['private-message'] });
    const first = await derive('first'), second = await derive('second');
    const independent = await host.remember(runtime, { content: '其他时段的独立手记', sourceEventId: 'unrelated-batch' });
    const day = await host.remember(runtime, { content: '一天的手记', sourceEventId: 'day', derivedEventIds: ['first', 'unrelated-batch'] });
    host.stageWithdrawal({ noteIds: [first.id] });
    expect(host.blocked('message', 'private-message')).toBe(false);
    expect(host.blocked('note', parent.id)).toBe(false);
    expect(host.blocked('note', second.id)).toBe(false);
    expect(host.blocked('note', day.id)).toBe(true);
    expect(host.blocked('note', independent.id)).toBe(false);
    host.stageWithdrawal({ noteIds: [parent.id] });
    expect(host.blocked('note', second.id)).toBe(true);
    expect((await derive('third')).withdrawn).toBe(true);
  } finally { host.close(); await rm(home, { recursive: true, force: true }); }
});

it('feeds timestamped computer playback to a text-only diary, pages other utterances by ID, and scopes the transcript reader', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-audio-diary-'));
  const at = new Date(); at.setDate(at.getDate() - 1); at.setHours(15, 0, 0, 0);
  const start = at.getTime();
  const seed = new BotStore(path.join(root, 'bot.sqlite'));
  seed.createCompanion({ id: 'listener', name: '听雨', persona: '留意对白。' });
  seed.createCompanion({ id: 'another', name: '纸鸢', persona: '喜欢手工。' });
  const room = seed.openDirect('listener'), scope = { companionId: 'listener', conversationId: room.id, securityDomainId: room.securityDomainId };
  const journal = new PresenceLearningStore(seed, path.join(root, 'presence-learning-media'));
  await journal.enqueueClip(scope, Buffer.alloc(128, 3), start, start + 9000);
  const photo = await sharp({ create: { width: 32, height: 18, channels: 3, background: '#30618e' } }).jpeg().toBuffer();
  await journal.add(scope, 'screen', photo, start, start);
  const clip = journal.claimClip()!;
  await journal.finishClip(clip, { status: 'ready', segments: ['今日的电台', '故事开始了', '结尾的对白'].map((text, i) =>
    ({ text, startSeconds: i * 3 + 0.25, endSeconds: i * 3 + 2 })) });
  const lastId = journal.transcripts(scope, clip.day).items[2]!.id;
  await journal.drain(); seed.close();
  const memory = memoryFixture(root);
  vi.spyOn(memory, 'withdrawnSources').mockResolvedValue({ revision: '0', sourceEventIds: [], sourceMessageIds: [] });
  const written = new Set<string>();
  vi.spyOn(memory, 'rememberReceipt').mockImplementation(async (_, input) => written.has(input.sourceEventId)
    ? { found: true, receipt: { state: 'indexed' } } : { found: false });
  vi.spyOn(memory, 'remember').mockImplementation(async (_, input) => { written.add(input.sourceEventId); return { state: 'indexed' }; });
  const brain = new BotDshBrain({ getHost: async () => { throw Error('unused'); } });
  vi.spyOn(brain, 'archive').mockResolvedValue();
  vi.spyOn(brain, 'run').mockImplementation(async input => {
    const prompt = JSON.parse(input.prompt);
    expect(prompt.messages).toEqual([]);
    expect(prompt.preprocessing.groups).toContainEqual(expect.objectContaining({ clips: 1, utterances: 3, screens: 1 }));
    expect(prompt.recordingAudio[0]).toMatchObject({ source: 'computer-playback', speaker: 'unidentified',
      text: '今日的电台', startSeconds: 0.25, endSeconds: 2, from: start + 250, to: start + 2000 });
    const tool = (args: object) => fetch(input.callback.url, { method: 'POST',
      headers: { authorization: 'Bearer ' + input.callback.token, 'content-type': 'application/json' },
      body: JSON.stringify({ laneId: input.laneId, eventId: input.eventId, callId: 'audio-read', name: 'presence_records', args }) });
    const directory = await tool({ operation: 'groups' });
    expect(await directory.text()).toContain(prompt.preprocessing.groups[0].id);
    const grouped = await tool({ operation: 'read', groupId: prompt.preprocessing.groups[0].id });
    expect(await grouped.text()).toContain('结尾的对白');
    const page = await tool({ operation: 'list', role: 'audio', offset: 2, limit: 1 });
    expect(await page.text()).toContain(lastId);
    const detail = await tool({ operation: 'read', ids: [lastId] });
    const body = await detail.text();
    expect(body).toContain('结尾的对白'); expect(body).toContain('6.25'); expect(body).not.toContain('.webm');
    return { sessionId: input.laneId, eventId: input.eventId, status: 'succeeded', text: '电脑里传来一段电台录音。' };
  });
  const service = new BotService({ root, memory, brain, onEvent: () => undefined,
    model: () => ({ apiFormat: 'openai_chat', model: 'text', imageSupport: 'unsupported', apiKey: 'fixture', baseUrl: '' }) });
  try {
    await vi.waitFor(() => expect(written.size).toBe(1), { timeout: 6000 });
    const query = { type: 'presence.learning.transcripts' as const, companionId: scope.companionId, conversationId: room.id, day: clip.day, limit: 1 };
    expect((await service.handle(query)).presenceTranscripts).toMatchObject({ items: [{ recordingId: clip.id, text: '今日的电台', from: start + 250 }], nextOffset: 1 });
    await expect(service.handle({ ...query, companionId: 'another' })).rejects.toThrow('私聊');
    const records = { ...query, type: 'presence.learning.observations' as const, limit: 24 };
    const page = (await service.handle(records)).presenceObservations!;
    const screen = page.items.find(item => item.kind === 'screen')!;
    expect(screen.fileState).toBe('available');
    expect(page.groups?.[0]).toMatchObject({ utterances: 3, clips: 1 });
    const preview = { type: 'presence.learning.media' as const, conversationId: room.id, companionId: scope.companionId, day: clip.day, id: screen.id };
    const photo=(await service.handle(preview)).presenceMedia!;
    expect(photo.mimeType).toBe('image/jpeg');
    const oldEdit={type:'presence.learning.edit' as const,conversationId:room.id,companionId:scope.companionId,day:clip.day,
      edit:{batchId:screen.batchId,id:screen.id,kind:'screen' as const,revision:0,action:'annotate' as const,text:'新批注'}};
    await expect(service.handle(oldEdit)).rejects.toThrow('日记管理');
    const review = { type: 'presence.learning.review' as const, conversationId: room.id, companionId: scope.companionId, day: clip.day, batchId: screen.batchId };
    await expect(service.handle(review)).rejects.toThrow('处理流程');
    const other = service.store.openDirect('another');
    const group = service.store.createGroup({ title: '多人', memberIds: [scope.companionId, 'another'] });
    for (const request of [records, preview, oldEdit, review]) {
      await expect(service.handle({ ...request, companionId: 'another' })).rejects.toThrow('私聊');
      await expect(service.handle({ ...request, conversationId: group.id })).rejects.toThrow('私聊');
    }
    expect((await service.handle({ ...preview, conversationId: other.id, companionId: 'another' })).presenceMedia).toBeUndefined();
    expect((await service.handle({ ...records, batchId: screen.batchId, conversationId: other.id, companionId: 'another' })).presenceObservations?.items).toEqual([]);
    const now=Date.now();
    await service.presenceLearningStore.add(scope,'screen',photo.bytes,now,now);
    const today=service.presenceLearningStore.history(scope)[0]!.day;
    const fresh=(await service.handle({...records,day:today})).presenceObservations!.items[0]!;
    const update={...oldEdit,day:today,edit:{...oldEdit.edit,batchId:fresh.batchId,id:fresh.id}};
    expect((await service.handle(update)).ok).toBe(true);
    expect((await service.handle({...records,day:today})).presenceObservations?.items[0]).toMatchObject({annotation:'新批注',editRevision:1});
    await expect(service.handle(update)).rejects.toThrow('刷新');
    const request = { ...review, day: today, batchId: fresh.batchId };
    expect((await service.handle({ ...records, day: today })).presenceObservations?.batches).toMatchObject([{ canReview: true }]);
    await expect(Promise.all([service.handle(request), service.handle(request)])).resolves.toEqual([{ ok: true }, { ok: true }]);
    expect((await service.handle({ ...records, day: today })).presenceObservations?.batches).toMatchObject([{ canReview: false, stage: 'queued' }]);
    expect(vi.mocked(brain.run)).toHaveBeenCalledTimes(1); // The first diary's 45-minute interval still applies.
    await service.presenceLearningStore.clean(Date.now() + 2 * 3600_000);
    expect((await service.handle(preview)).presenceMedia).toBeUndefined();
    const preparation = vi.mocked(memory.prepareTurn).mock.calls[0]![0];
    expect(preparation.messages).toHaveLength(1);
    expect(preparation.observationSourceIds?.length).toBeGreaterThan(0);
    expect(JSON.stringify(preparation)).not.toMatch(/今日的电台|故事开始了|结尾的对白|00:00\.250/u);
    expect(vi.mocked(memory.remember).mock.calls[0]?.[1].content).toContain('电脑里传来一段电台录音');
    expect(vi.mocked(memory.remember).mock.calls[0]?.[1].derivedEventIds).toEqual(expect.arrayContaining([clip.id, lastId]));
  } finally { await service.shutdown(); await rm(root, { recursive: true, force: true }); }
}, 15000);

it.each([false, true])('replans withdrawals before and during daily synthesis (all withdrawn=%s)', async allWithdrawn => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-presence-forget-'));
  const store = new BotStore(':memory:');
  const journal = new PresenceLearningStore(store, root);
  const stop = new AbortController();
  const brain = new BotDshBrain({ getHost: async () => { throw Error('unused'); } });
  const memory = memoryFixture(root);
  const write = vi.fn<(scope: BotMemoryScope, input: BotMemoryWrite) => Promise<boolean>>().mockResolvedValue(true);
  const reader = new PresenceLearning({ store, journal, brain, root, signal: stop.signal, busy: () => false,
    model: () => ({ model: 'fixture', apiKey: 'fixture', baseUrl: '', apiFormat: 'openai_chat' }), memory: new PresenceDiaryMemory(store, memory), release: () => undefined,
    callback: async () => ({ token: '', url: '' }), prepareScope: async () => '1', write, changed: () => undefined });
  try {
    store.createCompanion({ id: 'alice', name: 'Alice', persona: '留心细节' });
    const room = store.openDirect('alice');
    const scope = { companionId: 'alice', conversationId: room.id, securityDomainId: room.securityDomainId };
    const first = new Date(); first.setDate(first.getDate() - 1); first.setHours(2, 0, 0, 0);
    const ids: string[] = [];
    const notes = new Map<string, { id: string; content: string; sourceEventId: string; indexState: string; checksum: string }>();
    vi.spyOn(memory, 'readNote').mockImplementation(async (_scope, {id}) => notes.get(id));
    for (const [i, text] of ['早晨的记录', '午间的记录', '傍晚的记录', '入夜的记录'].entries()) {
      const at = first.getTime() + i * 3 * 3600_000;
      await journal.add(scope, 'screen', Buffer.from('seed'), at, at);
      const batch = journal.claim(at + 90 * 60000)!;
      journal.stage(batch, text, at); journal.complete(batch, at); ids.push(batch.id);
      const id = hashSource('sha256').update(batch.id).digest('hex');
      notes.set(id, { id, content: text, sourceEventId: batch.id, indexState: 'indexed', checksum: 'a'.repeat(32) });
    }
    store.withdrawSources('alice', scope.securityDomainId, [ids[0]!]);
    store.withdrawSources('alice', 'unrelated-domain', [ids[2]!]);
    const run = vi.spyOn(brain, 'run').mockImplementation(async input => {
      const entries = JSON.parse(input.prompt).entries;
      if (entries.length === 3) {
        expect(entries).toEqual(['午间的记录', '傍晚的记录', '入夜的记录']);
        store.withdrawSources('alice', scope.securityDomainId, allWithdrawn ? ids.slice(1) : [ids[1]!]);
      } else expect(entries).toEqual(['傍晚的记录', '入夜的记录']);
      return { text: '我从傍晚和入夜的两次尝试看出了联系。', status: 'succeeded', sessionId: input.laneId, eventId: input.eventId };
    });
    vi.spyOn(brain, 'archive').mockResolvedValue();
    const now = Date.now();
    reader.poll(now);
    const skipped = () => journal.history(scope)[0]?.skipped;
    await vi.waitFor(() => expect(skipped()).toBe(1));
    reader.poll(now + 60_000);
    await vi.waitFor(() => expect(skipped()).toBe(allWithdrawn ? 4 : 2));
    reader.poll(now + 120_000);
    if (allWithdrawn) {
      expect(write).not.toHaveBeenCalled();
      expect(journal.claim(now + 180_000)).toBeUndefined();
      expect(run).toHaveBeenCalledTimes(1);
    } else {
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
      const calls = run.mock.calls.map(([input]) => input.eventId);
      expect(calls).toHaveLength(2); expect(calls[0]).not.toBe(calls[1]);
      expect(write.mock.calls[0]![1].derivedEventIds).toEqual([ids[2], ids[3]]);
      expect(write.mock.calls[0]![1].sourceMessageIds).toEqual([write.mock.calls[0]![1].sourceEventId]);
      expect(calls[1]).toBe('presence-diary-' + write.mock.calls[0]![1].sourceEventId + '-0');
      expect(journal.history(scope)[0]?.dayOrganized).toBe(true);
    }
  } finally { stop.abort(); await reader.drain(); await memory.close(); store.close(); await rm(root, { recursive: true, force: true }); }
});
