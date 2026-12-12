import { afterEach, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { BotStore } from '../../src/main/companion-bot/store';
import { BotService } from '../../src/main/companion-bot/service';
import { BotDshBrain } from '../../src/main/companion-bot/dsh-brain';
import { BotMemoryService, type BotMemoryScope } from '../../src/main/companion-bot/memory-service';
import { maintenanceDigest, type BotMemoryMaintenancePlan } from '../../src/main/companion-bot/memory-maintenance';
import { maintenanceDomain, maintenanceOwner } from '../../src/main/companion-bot/memory-maintenance-store';
import { BotMaintenanceRuntime, type BotMaintenanceRuntimeOptions } from '../../src/main/companion-bot/memory-maintenance-runtime';
import { verifyMaintenance } from '../../src/main/companion-bot/memory-maintenance-verification';
import { DIARY_SETTLING_DAYS } from '../../src/shared/companion-bot-maintenance';

const hour = 3600000,
  day = hour * 24,
  settling = day * DIARY_SETTLING_DAYS;
const native = createRequire(path.resolve('resources/vcp-memory/package.json'));
const { BotHost } = native('./lib/bot-host.cjs');
const { upgradeKey } = native('./lib/observation-upgrade.cjs');
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.restoreAllMocks();
});

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'maintenance-verification-')),
    file = path.join(root, 'bot.sqlite');
  let store = new BotStore(file);
  for (const id of ['ash', 'birch']) store.createCompanion({ id, name: id, persona: '记录经历。' });
  const scope = (room: ReturnType<BotStore['openDirect']>, companionId = 'ash') => ({
    companionId,
    conversationId: room.id,
    securityDomainId: room.securityDomainId,
  });
  const direct = scope(store.openDirect('ash')),
    other = scope(store.openDirect('birch'), 'birch'),
    peer = scope(store.openPeer('ash', 'birch'));
  const unavailable = vi.fn(async () => {
    throw Error('Unexpected model or maintenance write');
  });
  const memory = new BotMemoryService({ root, runtime: unavailable, embedding: unavailable });
  const changed = vi.fn();
  const launch = () =>
    new BotMaintenanceRuntime({
      store,
      root,
      memory,
      changed,
      brain: { run: unavailable, archive: unavailable },
      model: unavailable,
    } as unknown as BotMaintenanceRuntimeOptions);
  let runtime = launch();
  const home = path.join(root, maintenanceDomain(direct));
  mkdirSync(home, { recursive: true });
  const host = new BotHost(home);
  host.db.prepare('INSERT INTO metadata VALUES(?,1)').run(upgradeKey);
  const now = Math.floor(Date.now() / hour) * hour;
  cleanup.push(async () => {
    await runtime.close();
    await memory.close();
    host.close();
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  function note(key: string, createdAt = now + 1) {
    const id = key.repeat(64);
    host.db
      .prepare(
        `INSERT INTO mutations(id,hash,state,created_at,note_path,checksum,content,source_event,source_messages)
      VALUES(?,?,'indexed',?,?,?,?,?,'[]')`
      )
      .run(
        id,
        id,
        new Date(createdAt).toISOString(),
        'Companion/' + key + '.txt',
        key.repeat(32),
        'PRIVATE-' + key,
        'event-' + key
      );
    host.db.prepare("INSERT INTO mutation_sources VALUES(?,'event',?)").run(id, 'event-' + key);
    return id;
  }
  let sequence = 0;
  function plan(target: BotMemoryScope, kind: 'dream' | 'organize', keys: string[], automatic = false, checksum?: string) {
    const job = runtime.journal.enqueue(target, kind, 'test-' + ++sequence, automatic);
    const body: Omit<BotMemoryMaintenancePlan, 'id'> = {
      format: 'worldlinebox-memory-maintenance-v2',
      operationId: job.id,
      scope: target,
      kind,
      contextEpoch: 1,
      sourceRevision: '0',
      responseFormat: kind === 'dream' && !keys.length ? 'narrative' : 'plan',
      createdAt: new Date(now).toISOString(),
      scan: { examined: keys.length, selected: keys.length, deferred: [] },
      sources: keys.map((key) => ({
        id: key.repeat(64),
        checksum: checksum ?? key.repeat(32),
        createdAt: new Date(now).toISOString(),
        content: 'PRIVATE-' + key,
        tags: [],
        sourceMessageIds: [],
      })),
      retrieval: { engine: kind === 'dream' ? 'DreamWaveEngine' : 'DailyNoteManager.Associate', result: {} },
      narrative: 'PRIVATE narration',
      candidates: keys.map((key) => ({
        id: 'candidate-' + key,
        type: 'archive',
        sourceIds: [key.repeat(64)],
        content: '',
        tags: [],
        reason: 'PRIVATE-' + key,
        uncertainties: [],
        quotes: [{ sourceId: key.repeat(64), text: 'PRIVATE-' + key }],
      })),
    };
    runtime.journal.savePlan(target, job.id, { ...body, id: maintenanceDigest(body) });
    return job.id;
  }
  const check = (at = now) => verifyMaintenance(store, memory, runtime.journal, at, () => false, changed);
  const dates = () =>
    store.taskTransaction((sql) =>
      sql.prepare('SELECT due_at FROM bot_maintenance_maturity WHERE owner_key=? ORDER BY due_at').all(maintenanceOwner(direct))
    );
  return {
    now,
    direct,
    other,
    peer,
    unavailable,
    memory,
    host,
    changed,
    check,
    note,
    plan,
    dates,
    get journal() {
      return runtime.journal;
    },
    get store() {
      return store;
    },
    get runtime() {
      return runtime;
    },
    async reopen() {
      await runtime.close();
      store.close();
      store = new BotStore(file);
      runtime = launch();
    },
  };
}

it('only advertises actionable reviews across current user audiences, including deep links after page 1', () => {
  const t = fixture(),
    j = t.journal;
  const probe = vi.spyOn(t.memory, 'maintenanceEvidence');
  const manual = t.plan(t.direct, 'dream', '0123456789abcd'.split(''));
  const auto = t.plan(t.other, 'organize', ['a', 'b']);
  t.plan(t.peer, 'dream', ['d']);
  t.plan(t.direct, 'dream', []);
  j.queueAutomaticReview(t.other);
  expect(j.pendingApprovals()).toEqual([expect.objectContaining({ jobId: manual, count: 14, candidatePosition: 0 })]);
  for (const key of '0123456789ab') {
    const c = j.candidate(t.direct, manual, 'candidate-' + key);
    j.review(t.direct, manual, c.id, c.revision, 'reject', 'reject-' + key);
  }
  const candidate = j.candidate(t.other, auto, 'candidate-b');
  j.recordReview(t.other, auto, candidate.id, 'review-retry', {
    actor: 'model',
    decision: 'retry',
    reason: 'provider',
    candidateRevision: candidate.revision,
  });
  expect(j.pendingApprovals()).toHaveLength(1);
  j.recordReview(t.other, auto, candidate.id, 'review-manual', {
    actor: 'model',
    decision: 'manual',
    reason: 'needs confirmation',
    candidateRevision: candidate.revision,
  });
  const approvals = j.pendingApprovals();
  expect(approvals).toEqual([
    expect.objectContaining({ jobId: manual, count: 2, candidatePosition: 12, candidateId: 'candidate-c' }),
    expect.objectContaining({ jobId: auto, count: 1, candidatePosition: 1, candidateId: 'candidate-b' }),
  ]);
  expect(JSON.stringify(approvals)).not.toContain('PRIVATE');
  j.control(t.direct, manual, 'cancel', 'cancel');
  expect(j.pendingApprovals(t.store.conversations().filter((room) => room.id !== t.other.conversationId))).toEqual([]);
  j.updateSettings(t.other, { autoReview: false });
  expect(j.pendingApprovals()).toEqual([expect.objectContaining({ jobId: auto, count: 2 })]);
  expect(j.candidate(t.other, auto, 'candidate-a').autoReview).toBeUndefined();
  expect(() => j.review(t.other, auto, candidate.id, candidate.revision, 'approve', 'bypass', 'model')).toThrow('已关闭');
  j.invalidate(t.other);
  expect(j.pendingApprovals()).toEqual([]);
  expect(probe).not.toHaveBeenCalled();
  expect(t.unavailable).not.toHaveBeenCalled();
});

it('coalesces only repeated automatic actions with unchanged versions and scope and never authorizes a dream mutation', async () => {
  const t = fixture(),
    first = t.plan(t.direct, 'dream', ['a'], true);
  const c = t.journal.candidate(t.direct, first, 'candidate-a');
  expect(() => t.journal.review(t.direct, first, c.id, c.revision, 'approve', 'unsafe', 'model')).toThrow('用户');
  await t.reopen();
  const copy = t.plan(t.direct, 'dream', ['a'], true);
  expect(t.journal.get(t.direct, copy).job).toMatchObject({ status: 'completed', metrics: { candidates: 0 } });
  const partial = t.plan(t.direct, 'dream', ['a', 'b'], true);
  const { id, ...plan } = t.journal.get(t.direct, partial).plan!;
  expect(id).toBe(maintenanceDigest(plan));
  expect(plan.candidates.map((c) => c.id)).toEqual(['candidate-b']);
  t.plan(t.direct, 'dream', ['a'], true, 'f'.repeat(32));
  t.plan(t.other, 'dream', ['a'], true);
  t.plan(t.direct, 'dream', ['a']);
  expect(t.journal.pendingApprovals()).toHaveLength(5);
  expect(t.unavailable).not.toHaveBeenCalled();
});

it('skips a verbatim automatic dream insight but preserves an explicitly requested review', () => {
  const t = fixture(),
    journal = t.journal;
  const seed = t.plan(t.direct, 'dream', ['a']);
  const { id, ...body } = journal.get(t.direct, seed).plan!;
  expect(id).toBeTruthy();
  const candidate = { ...body.candidates[0]!, type: 'insight' as const, content: body.sources[0]!.content };
  for (const automatic of [true, false]) {
    const job = journal.enqueue(t.direct, 'dream', 'echo-' + automatic, automatic);
    const frozen = { ...body, operationId: job.id, candidates: [candidate] };
    journal.savePlan(t.direct, job.id, { ...frozen, id: maintenanceDigest(frozen) });
    expect(journal.get(t.direct, job.id).plan!.candidates).toHaveLength(automatic ? 0 : 1);
  }
  expect(t.unavailable).not.toHaveBeenCalled();
});

it('publishes only the compact desktop chat projection without opening VCP or requesting a model', async () => {
  const t = fixture(),
    seed = t.plan(t.direct, 'dream', ['a']);
  const root = mkdtempSync(path.join(os.tmpdir(), 'maintenance-projection-'));
  const service = new BotService({
    root,
    brain: new BotDshBrain({ getHost: t.unavailable }),
    memory: t.memory,
    model: () => ({ apiFormat: 'openai_chat', model: 'fixture', apiKey: '', baseUrl: 'http://127.0.0.1:9' }),
    onEvent: () => undefined,
  });
  cleanup.push(async () => {
    await service.shutdown();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  vi.spyOn(service as unknown as { maintainSafely(): void }, 'maintainSafely').mockImplementation(() => undefined);
  const { journal } = (service as unknown as { memoryMaintenance: BotMaintenanceRuntime }).memoryMaintenance;
  service.store.createCompanion({ id: 'paper', name: 'Paper', persona: '梦境收件箱测试' });
  const room = service.store.openDirect('paper');
  const scope = {
    conversationId: room.id,
    companionId: room.memberIds.find((x) => x !== 'user')!,
    securityDomainId: room.securityDomainId,
  };
  const job = journal.enqueue(scope, 'dream', 'snapshot');
  const { id, ...body } = t.journal.get(t.direct, seed).plan!;
  expect(id).toBeTruthy();
  const frozen = { ...body, scope, operationId: job.id };
  journal.savePlan(scope, job.id, { ...frozen, id: maintenanceDigest(frozen) });
  const probe = vi.spyOn(t.memory, 'maintenanceEvidence');
  const result = await service.handle({ type: 'state', surface: 'chat' });
  expect(result.snapshot?.memoryApprovals).toEqual([
    expect.objectContaining({ jobId: job.id, count: 1, candidateId: 'candidate-a' }),
  ]);
  expect(JSON.stringify(result.snapshot?.memoryApprovals)).not.toContain('PRIVATE');
  for (const query of [{ surface: 'call' as const }, { surface: 'chat' as const, before: 33 }, {}]) {
    const snapshot = await service.handle({ type: 'state', ...query });
    expect(snapshot.snapshot).not.toHaveProperty('memoryApprovals');
  }
  expect(probe).not.toHaveBeenCalled();
  expect(t.unavailable).not.toHaveBeenCalled();
});

it('rebuilds old checks after restart and removes archived proposals without deleting another diary in that hour', async () => {
  const t = fixture(),
    a = t.note('a'),
    b = t.note('b', t.now + hour - 1);
  const job = t.plan(t.direct, 'dream', ['a', 'b']);
  t.journal.activity(t.direct, 'one', { indexedAt: t.now + 1 });
  t.journal.activity(t.direct, 'two', { indexedAt: t.now + hour - 1 });
  t.host.db.prepare("UPDATE mutations SET state='archived' WHERE id=?").run(a);
  t.store.taskTransaction((sql) => {
    sql.prepare('DELETE FROM bot_maintenance_proofs').run();
    sql.prepare('DELETE FROM bot_maintenance_checks').run();
  });
  await t.reopen();
  await t.check();
  expect(t.dates()).toEqual([{ due_at: t.now + hour + settling }]);
  expect(t.runtime.forecastForCompanion('ash', t.now).organize).toMatchObject({ settlingDays: DIARY_SETTLING_DAYS });
  expect(t.journal.pendingApprovals()).toEqual([expect.objectContaining({ jobId: job, count: 1, candidateId: 'candidate-b' })]);
  expect(t.journal.candidate(t.direct, job, 'candidate-a').status).toBe('superseded');
  t.host.db.prepare("UPDATE mutations SET state='archived' WHERE id=?").run(b);
  await t.reopen();
  await t.check();
  expect(t.dates()).toEqual([]);
  expect(t.journal.pendingApprovals()).toEqual([]);
  expect(t.runtime.forecastForCompanion('ash', t.now).organize.state).toBe('empty');
  expect(t.changed).toHaveBeenCalledWith(t.direct.conversationId);
  expect(t.unavailable).not.toHaveBeenCalled();
});

it('keeps the native delayed version, skips a busy or unmigrated worker and fences a concurrent same-hour receipt', async () => {
  const t = fixture(),
    a = t.note('a');
  t.journal.activity(t.direct, 'old', { indexedAt: t.now + 1 });
  t.journal.activity(t.direct, 'recent', { indexedAt: t.now + day + 1 });
  t.host.db
    .prepare("UPDATE maintenance_work SET available_at=? WHERE note_id=? AND kind='organize'")
    .run(t.now + settling + day + 4, a);
  const busy = vi.spyOn(t.memory, 'isBusy').mockReturnValueOnce(true);
  await t.check();
  expect(t.dates()).toHaveLength(2);
  busy.mockRestore();
  t.host.db.prepare("DELETE FROM metadata WHERE key='maintenance-work-v1'").run();
  await t.check(t.now + hour);
  expect(t.dates()).toHaveLength(2);
  t.host.db.prepare("INSERT INTO metadata VALUES('maintenance-work-v1',1)").run();
  await t.check(t.now + 2 * hour);
  expect(t.dates()).toEqual([{ due_at: t.now + settling + day + hour }]);
  t.host.db.prepare("UPDATE mutations SET state='archived' WHERE id=?").run(a);
  const original = t.memory.maintenanceEvidence.bind(t.memory);
  vi.spyOn(t.memory, 'maintenanceEvidence').mockImplementationOnce(async (scope, request) => {
    const result = await original(scope, request);
    t.note('b', t.now + day + 2);
    t.journal.activity(scope, 'concurrent', { indexedAt: t.now + day + 2 });
    return result;
  });
  await t.check(t.now + 3 * hour);
  await t.check(t.now + 4 * hour);
  expect(t.dates()).toEqual([{ due_at: t.now + settling + day + hour }]);
  expect(t.unavailable).not.toHaveBeenCalled();
});

it('blocks a stale human approval before write dispatch even between verification turns', async () => {
  const t = fixture(),
    a = t.note('a'),
    jobId = t.plan(t.direct, 'dream', ['a']);
  const c = t.journal.candidate(t.direct, jobId, 'candidate-a');
  t.host.db.prepare('UPDATE mutations SET checksum=? WHERE id=?').run('b'.repeat(32), a);
  await expect(
    t.runtime.handle(
      {
        type: 'memory.maintenance.review',
        conversationId: t.direct.conversationId,
        companionId: 'ash',
        jobId,
        candidateId: c.id,
        revision: c.revision,
        decision: 'approve',
        requestId: 'stale',
      },
      t.direct
    )
  ).rejects.toThrow('未执行');
  expect(t.journal.pendingApprovals()).toEqual([]);
  expect(t.journal.candidate(t.direct, jobId, c.id).approval).toBeUndefined();
  expect(t.unavailable).not.toHaveBeenCalled();
});
