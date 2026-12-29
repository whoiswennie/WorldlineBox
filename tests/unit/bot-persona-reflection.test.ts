import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { BotStore } from '../../src/main/companion-bot/store';
import { pendingReflectionSql } from '../../src/main/companion-bot/persona-reflection-queue';
import { BotSchedules, hasCompanionBackgroundWork } from '../../src/main/companion-bot/schedules';
import { BotTopics } from '../../src/main/companion-bot/topics';
import { PersonaReflection } from '../../src/main/companion-bot/persona-reflection';
import type { BotBrain } from '../../src/main/companion-bot/brain-router';
import type { BotDshRun } from '../../src/main/companion-bot/dsh-brain';
import { selectBotWorkerInstance } from '../../src/main/companion-bot/worker-host-selection';

const id = 'reflection-fish', seed = '我有自己的审美，也愿意听人说完。';
const first = '谈选题的时候你可以说说自己的看法。', second = '不用附和我的意见，你会选哪个？';
const change = { act:'form', direction:'attitude', baseline:'我往往先附和。', thought:'我愿意明确表达分歧。',
  reason:'两次讨论里附和都让对方不知道我的选择。', next:'先说出自己的判断依据，再听不同意见。', quote:'说说自己的看法' };
const output = { first:0, second:1, secondQuote:'不用附和我的意见', change };
const hour = 3600_000;
const clean: (()=>void)[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const close of clean.splice(0)) close(); });

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(),'persona-review-'));
  const file = path.join(root,'bot.sqlite');
  let store = new BotStore(file);
  clean.push(() => { store.close(); rmSync(root, {recursive:true, force:true}); });
  store.createCompanion({id, name:'鱼', persona:seed});
  const room = store.openDirect(id);
  const now = Date.now();
  const enable = (enabled = true) => new BotSchedules(store,new BotTopics(store)).manage(id, { operation:'reflection', enabled, hours:6 });
  const send = (content: string, status: 'failed' | 'done' = 'done') => {
    const event = store.enqueue({conversationId:room.id, senderId:'user', content}).events[0]!;
    const claim = store.claim({workerId:'test'})!;
    expect(store.settle({eventId:event.id, leaseToken:claim.leaseToken, status, content:'我选蓝色。'})).toBe(true);
    return event;
  };
  function run(answer: string, hook?: (call:BotDshRun)=>void, diary?:string, pollAt = now + hour) {
    const calls: BotDshRun[] = [];
    const resolveBotInstance = vi.fn(async () => ({id:'dsh-test'}));
    const errors: unknown[] = [], changed = vi.fn();
    const review = new PersonaReflection({
      store, brain:{
        async run(call:BotDshRun) {
          calls.push(call);
          const executor = await selectBotWorkerInstance({resolveBotInstance} as unknown as Parameters<typeof selectBotWorkerInstance>[0], store, call.laneId);
          expect(executor.id).toBe('dsh-test');
          store.bindNativeHost(call.laneId, executor.id);
          hook?.(call);
          return {status:'succeeded', text:call.laneId.startsWith('persona-review-') ? 'trait' : answer};
        },
        async archive(lane:string) { expect(store.nativeLaneCompanion(lane)).toBe(id); },
      } as unknown as BotBrain,
      model:()=>({apiFormat:'openai_chat',model:'test',apiKey:'test',baseUrl:'local'}),
      memory:{isBusy:()=>false, readScoped:async(scope,name,args) => {
        expect(scope.securityDomainId).toBe(room.securityDomainId);
        return {available:true, records:name === 'memory_note' ?
          [{id:args.id, content:diary, indexState:'indexed', sourceEventId:'batch'}] :
          [{id:'note',text:'此前讨论过选题',sourceEventIds:['history'],sourceMessageIds:[]}],
          provenance:{revision:'0',sourceMessageIds:[],sourceEventIds:[]} };
      }},
      workspace:()=>root, signal:new AbortController().signal, callback:async()=>({token:'test',url:'test'}),
      prepare:async()=>'0', busy:()=>false, release:()=>{}, report:error=>errors.push(error), changed,
    });
    review.poll(pollAt);
    return {calls, review, errors, changed};
  }
  return {file, room, now, enable, send, run, get store(){return store;}, restart(){store.close(); store = new BotStore(file);} };
}

it('does not bill idle time, greetings, failed replies, repeated text, or past events before opt-in', async () => {
  const t = setup();
  t.send(first); t.send(second);
  expect(t.enable()).toMatchObject({enabled:false,reflection:{enabled:true,pending:0}});
  t.send('谢谢！'); t.send(first,'failed');
  expect(t.store.taskTransaction(sql => sql.prepare(pendingReflectionSql).get())).toBeUndefined();
  const idle = t.run('KEEP');
  expect(idle.calls).toHaveLength(0);
  t.send(first); t.send(first);
  const duplicate = t.run('KEEP');
  await vi.waitFor(()=>expect(duplicate.changed).toHaveBeenCalledOnce());
  expect(duplicate.calls).toHaveLength(0);
  expect(t.store.reflections.settings(id)).toMatchObject({pending:0,last:{outcome:'insufficient'}});
  expect(t.store.taskTransaction(sql => sql.prepare(pendingReflectionSql).get())).toBeUndefined();
});

it('resumes after restart, binds both native lanes, shows the card, never chats, and retracts the second source', async () => {
  const t = setup();
  t.enable(); t.send(first); const corroboration = t.send(second);
  expect(t.store.reflections.take(t.now + 60_000,()=>false)).toBeUndefined();
  expect(t.store.taskTransaction(sql => sql.prepare(pendingReflectionSql).get())).toBeDefined();
  expect(hasCompanionBackgroundWork(t.file)).toBe(true);
  t.restart();
  const r = t.run('```json\n'+JSON.stringify(output)+'\n```');
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(r.errors).toEqual([]);
  expect(r.calls).toHaveLength(2);
  expect(r.calls[0]?.system).toContain(seed);
  expect(r.calls[0]?.memoryContext).toContain('此前讨论过选题');
  expect(r.calls[1]?.prompt).toContain(seed);
  for (const call of r.calls) {
    expect(call.tools).toEqual([]);
    expect(t.store.nativeLaneCompanion(call.laneId)).toBeUndefined();
    expect(t.store.getMetadata('native-host:'+call.laneId)).toBeUndefined();
  }
  expect(t.store.messagesPage(t.room.id).items).toHaveLength(4);
  expect(t.store.growth.page(id)).toMatchObject({total:1, seed, records:[{checks:0, thought:change.thought}]});
  const record = t.store.growth.page(id).records[0]!;
  expect(record.secondQuote).toBe(output.secondQuote);
  const branch = t.store.growth.ensure(id).id;
  expect(t.store.growth.source(id, branch, record.id, true).source).toBe(corroboration.sourceMessageRecordId);
  expect(t.store.reflections.settings(id)).toMatchObject({pending:0,last:{outcome:'changed'}});
  t.store.withdrawSources(id,t.room.securityDomainId,[corroboration.sourceMessageRecordId]);
  expect(t.store.growth.page(id).records[0]?.secondQuote).toBeUndefined();
  expect(()=>t.store.growth.source(id, branch, record.id, true)).toThrow('撤回');
  expect(t.store.growth.page(id).current).toBe(seed);
  t.send('再看一个新方案好不好？'); t.send('说说你安排的次序吧。');
  expect(t.store.reflections.take(t.now + 2 * hour,()=>false)).toBeUndefined();
  expect(t.store.reflections.take(t.now + 7 * hour,()=>false)).toBeDefined();
});

it('keeps a private exchange through its own automatic summary until a separate exchange arrives', async () => {
  const t = setup();
  t.enable();
  const message = t.send(first);
  t.store.reflections.diary(id,t.store.growth.ensure(id).id,t.room.id,'batch',Date.now(),
    [message.sourceMessageRecordId, message.replyMessageId, message.id]);
  expect(t.store.taskTransaction(sql => sql.prepare(pendingReflectionSql).get())).toBeUndefined();
  expect(t.store.reflections.settings(id)).toMatchObject({pending:1});
  expect(t.run(JSON.stringify(output),undefined,second).calls).toHaveLength(0);
  t.restart(); t.send(second);
  const r = t.run(JSON.stringify(output));
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(r.errors).toEqual([]);
  expect(t.store.growth.page(id).current).toContain(change.thought);
});

it('keeps a mixed diary as one source and withdraws its change if the additional evidence is retracted', async () => {
  const t = setup();
  t.enable();
  const message = t.send('我刚才补充了一些讨论选题的想法。');
  t.store.reflections.diary(id,t.store.growth.ensure(id).id,t.room.id,'batch',Date.now(),[message.sourceMessageRecordId,'extra-source']);
  const r = t.run(JSON.stringify(output),undefined,first);
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(r.calls).toHaveLength(0);
  expect(t.store.reflections.settings(id)).toMatchObject({pending:1});
  t.restart(); t.send(second);
  const next = t.run(JSON.stringify(output),undefined,first);
  await vi.waitFor(()=>expect(next.changed).toHaveBeenCalledOnce());
  expect(next.errors).toEqual([]);
  expect(t.store.growth.page(id).current).toContain(change.thought);
  t.store.withdrawSources(id,t.room.securityDomainId,['extra-source']);
  expect(t.store.growth.page(id).current).toBe(seed);
});

it('retains the original exchange when a journal with extra references quotes it verbatim', async () => {
  const t = setup();
  t.enable();
  const message = t.send(first);
  t.store.reflections.diary(id,t.store.growth.ensure(id).id,t.room.id,'batch',Date.now(),[message.id,'extra-source']);
  const r = t.run('KEEP',undefined,first);
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(r.calls).toHaveLength(0);
  expect(t.store.reflections.settings(id)?.pending).toBe(1);
  t.send(second);
  expect(t.store.reflections.take(t.now + hour,()=>false)?.items.map(item => item.kind)).toEqual(['chat','chat']);
});

it('retries a transient failure after the configured interval and revalidates both sources after restart', async () => {
  const t = setup();
  t.enable(); t.send(first); t.send(second);
  const time = vi.spyOn(Date,'now').mockReturnValue(t.now + hour);
  const failed = t.run('', () => { throw Error('model unavailable'); });
  await vi.waitFor(()=>expect(failed.changed).toHaveBeenCalledOnce());
  expect(t.store.reflections.settings(id)).toMatchObject({pending:2,last:{outcome:'failed'}});
  t.restart();
  expect(t.store.reflections.take(t.now + 7*hour - 1,()=>false)).toBeUndefined();
  time.mockReturnValue(t.now + 7*hour);
  const next = t.run(JSON.stringify(output),undefined,undefined,Date.now());
  await vi.waitFor(()=>expect(next.changed).toHaveBeenCalledOnce());
  expect(next.errors).toEqual([]);
  expect(t.store.reflections.settings(id)).toMatchObject({pending:0,last:{outcome:'changed'}});
});

it('bounds failed attempts per source and does not charge a concurrent arrival to the old batch', () => {
  const t = setup();
  t.enable(); t.send(first); t.send(second);
  const queue = t.store.reflections;
  const attempt = (offset: number) => queue.take(t.now + offset*hour,()=>false);
  const firstBatch = attempt(1)!;
  t.send('第三次讨论时，你也可以坚持不同意见。');
  queue.finish(firstBatch,'failed',t.now + hour);
  expect(queue.settings(id)?.pending).toBe(3);
  expect(attempt(6)).toBeUndefined();
  queue.finish(attempt(7)!,'failed',t.now + 7*hour);
  expect(attempt(18)).toBeUndefined();
  queue.finish(attempt(19)!,'failed',t.now + 19*hour);
  expect(queue.settings(id)?.pending).toBe(1);
  expect(attempt(45)).toBeUndefined();
});

it('does not revive a failed batch after the user switches reflection off and on', async () => {
  const t = setup();
  t.enable(); t.send(first); t.send(second);
  const r = t.run('', () => { t.enable(false); throw Error('interrupted'); });
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(t.store.reflections.settings(id)).toMatchObject({enabled:false,pending:0});
  t.enable();
  expect(t.store.reflections.take(t.now + 48*hour,()=>false)).toBeUndefined();
  expect(t.store.growth.page(id).total).toBe(0);
});

it('combines an indexed journal with a private exchange and tracks recalled context for withdrawal', async () => {
  const t = setup();
  t.enable(); t.send(first);
  t.store.reflections.diary(id,t.store.growth.ensure(id).id,t.room.id,'batch');
  const r = t.run(JSON.stringify(output),undefined,second);
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(r.errors).toEqual([]);
  expect(t.store.growth.page(id).current).toContain(change.thought);
  t.store.withdrawSources(id,t.room.securityDomainId,['history']);
  expect(t.store.growth.page(id).current).toBe(seed);
});

it.each(['KEEP','broken',JSON.stringify({...output, secondQuote:'并未说过的引用'}),JSON.stringify({...output, second:0})])('never coerces %s into a trait or replays it without new evidence', async answer => {
  const t = setup();
  t.enable(); t.send(first); t.send(second);
  const r = t.run(answer);
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  r.review.poll(t.now + 24 * hour);
  expect(r.calls).toHaveLength(1);
  expect(t.store.growth.page(id).total).toBe(0);
  expect(t.store.reflections.settings(id)?.pending).toBe(0);
});

it('rejects a stale role and drops pending references when switched off', async () => {
  const t = setup();
  t.enable(); t.send(first); t.send(second);
  const r = t.run(JSON.stringify(output),()=>{ t.store.savePersonaTemplate(id,{name:'其他角色',prompt:'新起点',activate:true}); });
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(r.calls).toHaveLength(1);
  expect(t.store.growth.page(id).total).toBe(0);
  t.enable(false);
  expect(t.store.taskTransaction(sql => sql.prepare(pendingReflectionSql).get())).toBeUndefined();
});

it('yields to foreground input and keeps the pending evidence', async () => {
  const t = setup();
  t.enable(); t.send(first); t.send(second);
  const r = t.run(JSON.stringify(output),()=>r.review.foreground(id));
  await vi.waitFor(()=>expect(r.changed).toHaveBeenCalledOnce());
  expect(r.errors).toEqual([]);
  expect(r.calls).toHaveLength(1);
  expect(t.store.reflections.settings(id)?.pending).toBe(2);
  expect(t.store.growth.page(id).total).toBe(0);
});
