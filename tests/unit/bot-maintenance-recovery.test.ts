import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotMemoryService, type BotMemoryScope } from '../../src/main/companion-bot/memory-service';
import { BotMaintenanceRuntime, type BotMaintenanceRuntimeOptions } from '../../src/main/companion-bot/memory-maintenance-runtime';
import { maintenanceOwner, maintenanceDomain } from '../../src/main/companion-bot/memory-maintenance-store';
import { hasCompanionBackgroundWork } from '../../src/main/companion-bot/schedules';

const minute = 60000,
  day = 1440 * minute;
const native = createRequire(path.resolve('resources/vcp-memory/package.json'));
const { BotHost } = native('./lib/bot-host.cjs');
const { upgradeKey } = native('./lib/observation-upgrade.cjs');
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function fixture() {
  vi.useFakeTimers({ toFake: ['Date'] });
  const now = new Date(2026, 10, 2, 11).getTime();
  vi.setSystemTime(now);
  const root = mkdtempSync(path.join(os.tmpdir(), 'maintenance-proof-')),
    file = path.join(root, 'bot.sqlite');
  let store = new BotStore(file);
  for (const id of ['ash', 'birch']) store.createCompanion({ id, name: id, persona: id + '记得雨天的气味。' });
  const scope = (room: ReturnType<BotStore['openDirect']>) => ({
    companionId: 'ash',
    conversationId: room.id,
    securityDomainId: room.securityDomainId,
  });
  const direct = scope(store.openDirect('ash')),
    peer = scope(store.openPeer('ash', 'birch'));
  const seed = { id: 'c'.repeat(64), checksum: 'e'.repeat(32), role: 'seed' };
  const dreamRecall = vi.fn(async () => ({
    engine: 'DreamWaveEngine',
    sourceRevision: '0',
    sources: [seed],
    dreamPrompt: '请从雨声中入梦。',
  }));
  const readNote = vi.fn(async () => ({
    ...seed,
    indexState: 'indexed',
    createdAt: new Date().toISOString(),
    content: '我和白桦聊起了潮湿的午后。',
  }));
  const memory = { dreamRecall, readNote, withdrawnSources: async () => ({ revision: '0' }) } as unknown as BotMemoryService;
  const model = vi.fn(() => ({
    apiFormat: 'openai_chat' as const,
    baseUrl: 'http://127.0.0.1:1',
    model: 'fixture',
    apiKey: 'local',
  }));
  const run = vi.fn<BotMaintenanceRuntimeOptions['brain']['run']>(async (t) => ({
    sessionId: t.laneId,
    eventId: t.eventId,
    status: 'succeeded',
    text: '雨声变成了一片森林。',
  }));
  const archive = vi.fn(async () => {});
  const open = (service = memory) =>
    new BotMaintenanceRuntime({
      store,
      root,
      model,
      memory: service,
      brain: { run, archive } as unknown as BotMaintenanceRuntimeOptions['brain'],
      callback: async () => ({ url: 'http://127.0.0.1:1/bot/tool', token: 'none' }),
      changed: vi.fn(),
    });
  let runtime = open();
  cleanup.push(async () => {
    await runtime.close();
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const restart = async (service?: BotMemoryService) => {
    await runtime.close();
    store.close();
    store = new BotStore(file);
    runtime = open(service);
  };
  async function execute() {
    const claim = store.claimMemoryJob({ workerId: 'test' })!;
    expect(claim).toBeDefined();
    const result = await runtime.run(claim, new AbortController().signal);
    expect(store.settleMemoryJob({ id: claim.job.id, leaseToken: claim.leaseToken, ...result })).toBe(true);
    return result;
  }
  async function idle() {
    const selected: BotMemoryScope[] = [];
    await runtime.journal.scheduleIdleDream({ isIdle: () => true, onScheduled: (scope) => selected.push(scope) });
    return selected;
  }
  return {
    root,
    file,
    direct,
    peer,
    now,
    model,
    memory,
    dreamRecall,
    readNote,
    run,
    archive,
    restart,
    execute,
    idle,
    get store() {
      return store;
    },
    get runtime() {
      return runtime;
    },
    get journal() {
      return runtime.journal;
    },
  };
}

it('keeps the next dream separate from the January check for December diaries after restart', async () => {
  const t = fixture();
  const indexed = Date.parse('2026-12-11T11:55:18.535+08:00');
  vi.setSystemTime(indexed);
  t.journal.activity(t.direct, 'before-noon', { indexedAt: indexed });
  t.journal.activity(t.direct, 'after-noon', { indexedAt: indexed + 9 * minute });
  vi.setSystemTime(new Date('2026-12-12T20:25:00+08:00'));
  await t.restart();
  const plan = t.runtime.forecastForCompanion('ash');
  expect(plan.organize).toEqual({
    state: 'scheduled', settlingDays: 30, at: new Date('2027-01-10T12:00:00+08:00').toISOString(),
  });
  expect(plan.dream.state).toBe('scheduled');
  expect(Date.parse(plan.dream.at!)).toBeLessThan(Date.now() + day);
  vi.setSystemTime(new Date('2027-01-10T12:01:00+08:00'));
  const retry = Date.now() + 5 * minute;
  t.store.taskTransaction(sql => sql.prepare('UPDATE bot_maintenance_maturity SET ready_at=? WHERE due_at<?').run(retry, Date.now()));
  expect(t.runtime.forecastForCompanion('ash').organize).toEqual({ state: 'scheduled', at: new Date(retry).toISOString() });
});

it('forecasts only active audiences without mutating empty settings or resolving a model', async () => {
  const t = fixture();
  const forecast = () => t.runtime.forecastForCompanion('ash');
  expect(forecast()).toEqual({ dream: { state: 'empty' }, organize: { state: 'empty' } });
  expect(t.journal.hasSettings(t.direct)).toBe(false);
  expect(t.store.getMetadata('vcp-dream-next-check')).toBeUndefined();
  t.journal.activity(t.peer, 'one');
  t.journal.recordForeground('ash');
  expect(forecast()).toEqual({
    dream: { state: 'scheduled', at: new Date(t.now + 2 * minute).toISOString() },
    organize: { state: 'scheduled', at: new Date(t.now + 30 * day).toISOString(), settlingDays: 30 },
  });
  t.journal.updateSettings(t.peer, { enabled: false });
  expect(forecast().dream.state).toBe('disabled');
  t.journal.updateSettings(t.peer, { enabled: true });
  await t.restart();
  vi.setSystemTime(t.now + 5 * day);
  expect(await t.idle()).toEqual([t.peer]);
  expect(forecast().dream.state).toBe('queued');
  expect(t.model).not.toHaveBeenCalled();
  expect((await t.execute()).status).toBe('done');
  expect(forecast().dream.state).toBe('empty');
  expect(t.run).toHaveBeenCalledOnce();
  const call = t.run.mock.calls[0]![0];
  expect(call.audience).toEqual({
    kind: 'peer',
    purpose: 'memory-work',
    conversationId: t.peer.conversationId,
    allowedConversationIds: [t.peer.conversationId],
  });
  expect(call.system).toContain('ash记得雨天的气味');
  expect(call.prompt).toContain('我和白桦聊起了潮湿的午后。');
  expect(call.tools.map((tool) => tool.name)).toEqual(['memory_list', 'memory_note']);
  expect(t.readNote).toHaveBeenCalledWith(t.peer, { id: 'c'.repeat(64) }, expect.any(AbortSignal));
  vi.setSystemTime(t.now + 14 * day);
  expect(await t.idle()).toEqual([]);
});

it('recovers a terminal reply after shutdown during archive without generating or reading the sources again', async () => {
  const t = fixture();
  t.journal.activity(t.peer, 'source');
  const job = t.journal.enqueue(t.peer, 'dream', 'crash', true, undefined, 'idle');
  vi.setSystemTime(t.now + minute);
  const claim = t.store.claimMemoryJob({ workerId: 'interrupted' })!;
  const controller = new AbortController();
  t.archive.mockImplementationOnce(async () => {
    controller.abort();
  });
  expect(await t.runtime.run(claim, controller.signal)).toMatchObject({ status: 'retry' });
  // Simulate power loss before the outer queue can settle its running lease.
  await t.restart();
  vi.setSystemTime(t.now + 6 * day);
  expect((await t.execute()).status).toBe('done');
  expect(t.journal.get(t.peer, job.id).job).toMatchObject({ status: 'completed', narrative: '雨声变成了一片森林。' });
  expect(t.run).toHaveBeenCalledOnce();
  expect(t.dreamRecall).toHaveBeenCalledOnce();
  expect(await t.idle()).toEqual([]);
});

it('repairs one malformed answer across restart and then waits for a new source', async () => {
  const t = fixture();
  t.run.mockImplementation(async (input) => ({
    status: 'succeeded',
    text: '{"narrative":',
    eventId: input.eventId,
    sessionId: input.laneId,
  }));
  t.journal.activity(t.peer, 'first');
  await t.idle();
  vi.setSystemTime(t.now + minute);
  expect(await t.execute()).toMatchObject({ status: 'retry', retryDelayMs: 5 * minute });
  await t.restart();
  expect(t.runtime.forecastForCompanion('ash').dream).toEqual({ state: 'retry', at: new Date(t.now + 6 * minute).toISOString() });
  vi.setSystemTime(t.now + 7 * minute);
  expect((await t.execute()).status).toBe('failed');
  expect(t.runtime.forecastForCompanion('ash').dream.state).toBe('blocked');
  expect(t.run.mock.calls[1]![0].eventId).not.toBe(t.run.mock.calls[0]![0].eventId);
  expect(t.dreamRecall).toHaveBeenCalledOnce();
  vi.setSystemTime(t.now + day);
  expect(await t.idle()).toEqual([]);
  t.journal.activity(t.peer, 'second');
  expect(await t.idle()).toEqual([t.peer]);
});

it('does not let repeated direct-chat arrivals displace a waiting peer night after night', async () => {
  const t = fixture();
  t.journal.activity(t.peer, 'first');
  vi.setSystemTime(t.now + minute);
  t.journal.activity(t.direct, 'second');
  const night = async () => {
    const scheduled: BotMemoryScope[] = [];
    await t.journal.scheduleDreams({ random: () => 0, onScheduled: (s) => scheduled.push(s) });
    return scheduled;
  };
  vi.setSystemTime(t.now + 15 * 60 * minute);
  expect(await night()).toEqual([t.direct]);
  expect((await t.execute()).status).toBe('done');
  vi.setSystemTime(t.now + 23 * 60 * minute);
  t.journal.activity(t.direct, 'third');
  await t.restart();
  vi.setSystemTime(t.now + 39 * 60 * minute);
  expect(await night()).toEqual([t.peer]);
});

it('rejects a changed persona at the last handoff and never saves a dream as that stale identity', async () => {
  const t = fixture();
  t.run.mockImplementationOnce(async (input) => {
    t.store.updateCompanion('ash', { name: 'renamed' });
    input.beforeSendTurn!();
    throw Error('Should have stopped');
  });
  t.journal.activity(t.peer, 'first');
  await t.idle();
  vi.setSystemTime(t.now + minute);
  expect((await t.execute()).status).toBe('failed');
  expect(t.journal.list(t.peer).items[0]!.narrative).toBeUndefined();
});

it('does not resume stale diary text after an in-place edit with the same withdrawal revision', async () => {
  const t = fixture();
  t.journal.activity(t.peer, 'note');
  const job = t.journal.enqueue(t.peer, 'dream', 'edit-during-restart', true, undefined, 'idle');
  vi.setSystemTime(t.now + minute);
  t.run.mockRejectedValueOnce(Object.assign(Error('app closed'), { code: 'BOT_SUSPEND' }));
  expect((await t.execute()).status).toBe('retry');
  t.memory.workspaceNote = vi.fn(async () => ({ indexState: 'indexed', checksum: '4'.repeat(32) }));
  await t.restart();
  vi.setSystemTime(t.now + day);
  expect((await t.execute()).status).toBe('failed');
  expect(t.memory.workspaceNote).toHaveBeenCalledWith(t.peer, { id: 'c'.repeat(64) });
  expect(t.journal.get(t.peer, job.id).job.error).toContain('日记版本');
  expect(t.run).toHaveBeenCalledOnce();
});

it('holds an unrepairable organization version without preventing new diaries or other audiences', async () => {
  const t = fixture();
  t.journal.activity(t.direct, 'first');
  const batch = t.journal.enqueue(t.direct, 'organize', 'mature', true, undefined, 'idle');
  t.journal.holdOrganization(t.direct, batch.id);
  t.journal.progress(t.direct, batch.id, 'invalid_plan', 'blocked');
  t.store.taskTransaction((sql) => sql.prepare('UPDATE bot_maintenance_settings SET dream_planned=dirty').run());
  await t.restart();
  vi.setSystemTime(t.now + 40 * day);
  expect(t.runtime.forecastForCompanion('ash').organize.state).toBe('blocked');
  expect(await t.idle()).toEqual([]);
  t.journal.activity(t.peer, 'peer');
  expect(await t.idle()).toEqual([t.peer]);
  t.journal.activity(t.direct, 'second');
  expect(t.runtime.forecastForCompanion('ash').organize.state).toBe('scheduled');
});

it('reconciles exact indexed receipts after restart, excluding withdrawn and maintenance-generated notes', async () => {
  const t = fixture(),
    unavailable = vi.fn(async () => {
      throw Error('No model or native worker expected');
    });
  const memory = new BotMemoryService({ root: t.root, runtime: unavailable, embedding: unavailable });
  const home = path.join(t.root, maintenanceDomain(t.peer));
  mkdirSync(home);
  const host = new BotHost(home);
  cleanup.push(async () => {
    await memory.close();
    host.close();
  });
  host.db.prepare('INSERT INTO metadata VALUES(?,1)').run(upgradeKey);
  const hashed = (s: string) => createHash('sha256').update(s).digest('hex');
  await t.restart(memory);
  for (const id of ['event-a', 'event-b', 'maintenance-' + 'd'.repeat(64)]) {
    host.db
      .prepare(
        "INSERT INTO mutations(id,hash,state,created_at,note_path,checksum,source_event) VALUES(?,?,'indexed',?,'Companion/x.txt',?,?)"
      )
      .run(hashed(id), 'hash', new Date().toISOString(), '1'.repeat(32), id);
    host.db.prepare("INSERT INTO mutation_sources VALUES(?,'event',?)").run(hashed(id), id);
    memory['indexIntent']!(t.peer, { id, operation: 'remember' });
  }
  host.db
    .prepare("INSERT INTO managed_operations VALUES('edit-a','update','f','indexed','{}',?,NULL,?,?)")
    .run(JSON.stringify({ id: hashed('event-a') }), new Date().toISOString(), new Date().toISOString());
  memory['indexIntent']!(t.peer, { id: 'edit-a', operation: 'update' });
  host.db.prepare("INSERT INTO tombstones VALUES('event','event-b',?)").run(new Date().toISOString());
  expect(hasCompanionBackgroundWork(t.file)).toBe(true);
  await t.restart(memory);
  t.runtime.poll();
  await t.runtime['polling'];
  expect(
    t.store.taskTransaction((sql) =>
      sql
        .prepare('SELECT change_id FROM bot_maintenance_changes WHERE owner_key=? ORDER BY change_id')
        .all(maintenanceOwner(t.peer))
    )
  ).toEqual([{ change_id: 'edit-a' }, { change_id: 'event-a' }]);
  t.journal.activity(t.peer, 'event-a');
  expect(t.store.taskTransaction((sql) => sql.prepare('SELECT dirty FROM bot_maintenance_settings').get())).toEqual({ dirty: 2 });
  expect(t.store.taskTransaction((sql) => sql.prepare('SELECT count(*) AS n FROM bot_maintenance_index_intents').get())).toEqual({
    n: 0,
  });
  expect(t.model).not.toHaveBeenCalled();
  expect(unavailable).not.toHaveBeenCalled();
});
