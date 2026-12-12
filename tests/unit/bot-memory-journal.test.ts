import { afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { BotMemoryService, type BotMemoryScope } from '../../src/main/companion-bot/memory-service';
import { MemoryJournal, type JournalFilter, type JournalReadMetrics } from '../../src/main/companion-bot/memory-journal';
import type { BotMemoryCatalog } from '../../src/shared/companion-bot-memory';

const native = createRequire(path.resolve('resources/vcp-memory/package.json'));
const { BotHost } = native('./lib/bot-host.cjs');
const { upgradeKey } = native('./lib/observation-upgrade.cjs');
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const finish of cleanup.splice(0)) await finish(); });
const scope: BotMemoryScope = { companionId: 'alice', conversationId: 'alice-dm', securityDomainId: 'private' };
const id = 'a'.repeat(64), date = '2026-12-03T12:00:00.000Z';
const md5 = (text: string) => createHash('md5').update(text).digest('hex');

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-journal-reader-'));
  const metrics: JournalReadMetrics[] = [];
  const unavailable = vi.fn(async () => { throw Error('Runtime unavailable'); });
  const service = new BotMemoryService({ root, runtime: unavailable, embedding: unavailable, onJournalRead: metric => metrics.push(metric) });
  const hosts: Array<{ close(): void }> = [];
  cleanup.push(async () => {
    await service.close();
    for (const host of hosts) host.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  async function open(target = scope) {
    const key = createHash('sha256').update(JSON.stringify([target.companionId, target.securityDomainId])).digest('hex');
    const home = path.join(root, key);
    const file = path.join(home, 'dailynote', 'Companion', 'note.txt');
    await mkdir(path.dirname(file), { recursive: true });
    const host = new BotHost(home);
    hosts.push(host);
    host.db.prepare('INSERT INTO metadata VALUES(?,1)').run(upgradeKey);
    async function seed(content: string) {
      const text = content + '\nTag: 标签';
      await writeFile(file, text);
      host.db.prepare(`INSERT INTO mutations(id,hash,state,created_at,note_path,checksum,content,source_event,source_messages)
        VALUES(?,?,'indexed',?,'Companion/note.txt',?,?,?,?)`).run(id, 'hash', date, md5(text), content, 'event', '["message"]');
      host.db.prepare("INSERT INTO mutation_sources VALUES(?,'event','event')").run(id);
    }
    return { host, file, seed };
  }
  return { service, unavailable, metrics, open, ...await open() };
}

it('uses the same managed file verification on every preview and isolates identical IDs in two audiences', async () => {
  const f = await fixture();
  const other = { ...scope, securityDomainId: 'another' };
  const second = await f.open(other);
  await f.seed('原文'.repeat(300));
  await second.seed('另一位受众');
  const expected = await f.service.workspaceNote(scope, { id });
  expect(expected).toMatchObject({ id, content: '原文'.repeat(300), tags: ['标签'], sourceMessageIds: ['message'] });
  expect(f.host.db.prepare('SELECT tags_json FROM mutations').get().tags_json).toBeNull();
  expect(expected).toEqual(await f.host.readNote({ id }));
  const results = await Promise.all([f.service.workspaceNote(other, { id }), f.service.workspaceNote(scope, { id })]);
  expect(results[0]).toMatchObject({ content: '另一位受众' });
  expect(results[1]).toEqual(expected);
  await expect(f.service.workspaceNote({ ...scope, companionId: 'bob' }, { id })).rejects.toMatchObject({ code: 'MEMORY_NOTE_UNAVAILABLE' });
  await expect(f.service.workspaceNote(scope, { id: '../note.txt' })).rejects.toThrow('Owned note ID');
  await link(f.file, f.file + '.alias');
  await expect(f.service.workspaceNote(scope, { id })).rejects.toMatchObject({ code: 'MEMORY_OUTCOME_UNKNOWN' });
  await rm(f.file + '.alias');
  await writeFile(f.file, 'unconfirmed version');
  await expect(f.service.workspaceNote(scope, { id })).rejects.toMatchObject({ code: 'MEMORY_OUTCOME_UNKNOWN' });
  f.host.db.prepare("UPDATE mutations SET note_path='../outside.txt'").run();
  await expect(f.service.workspaceNote(scope, { id })).rejects.toThrow('escapes this domain');
  expect(f.unavailable).not.toHaveBeenCalled();
});

it('distinguishes an absent live diary from a pending native index without reading content or launching a runtime', async () => {
  const f = await fixture();
  const probes = ['missing', 'writing', 'pending', 'failed'].map(id => ({id, operation: 'remember' as const}));
  for (const state of ['writing', 'pending', 'failed']) {
    f.host.db.prepare('INSERT INTO mutations(id,hash,state,created_at,source_event) VALUES(?,?,?,?,?)')
      .run(createHash('sha256').update(state).digest('hex'), 'hash', state, date, state);
  }
  expect(await f.service.indexedReceipts(scope,probes)).toEqual([
    {id:'missing', state:'pending', missing:true}, {id:'writing', state:'pending'},
    {id:'pending', state:'pending'}, {id:'failed', state:'discard'},
  ]);
  expect(f.unavailable).not.toHaveBeenCalled();
});

it('refuses a linked journal sidecar without attempting the managed runtime', async () => {
  const f = await fixture();
  await f.seed('受保护的日记');
  const alias = path.resolve(f.file, '../../..', 'bot-adapter.sqlite-journal');
  await link(f.file, alias);
  await expect(f.service.workspaceCatalog(scope, {})).rejects.toThrow('辅助文件路径无效');
  await rm(alias);
  expect(await f.service.workspaceCatalog(scope, {})).toMatchObject({ total:1 });
  expect(f.unavailable).not.toHaveBeenCalled();
});

it('refreshes WAL statistics and suppresses unresolved, then withdrawn, entries without retrying through a model', async () => {
  const f = await fixture();
  await f.seed('不可泄露的内容');
  const page = () => f.service.workspaceCatalog(scope, { limit: 24 });
  expect(await page()).toMatchObject({ total: 1, liveEligibleCount: 1 });
  expect(await page()).toEqual(f.host.catalog({ limit: 24 }));
  expect(f.metrics.at(-1)?.reusedStats).toBe(true);
  f.host.db.prepare("INSERT INTO managed_operations VALUES('op','update','digest','unknown','{}',NULL,NULL,?,?)").run(date, date);
  f.host.db.prepare("INSERT INTO managed_operation_sources VALUES('op',?)").run(id);
  expect(await page()).toMatchObject({ liveEligibleCount: 0, items: [{ indexState: 'unknown', content: '' }] });
  expect(f.metrics.at(-1)?.reusedStats).toBe(false);
  await expect(f.service.workspaceNote(scope, { id })).rejects.toMatchObject({ code: 'MEMORY_OUTCOME_UNKNOWN' });
  f.host.db.exec("UPDATE managed_operations SET state='indexed'");
  f.host.stageWithdrawal({ noteIds: [id] });
  expect(await page()).toMatchObject({ total: 0, liveEligibleCount: 0, items: [], tags: [] });
  await expect(f.service.workspaceNote(scope, { id })).rejects.toMatchObject({ code: 'MEMORY_NOTE_UNAVAILABLE' });
  expect(f.unavailable).not.toHaveBeenCalled();
});

it('falls back only for transport failure and waits for the reader to close on shutdown', async () => {
  const f = await fixture();
  await f.seed('正文');
  const fallback = vi.spyOn(f.service, 'catalog').mockResolvedValue({ recovered: true });
  const reader = vi.spyOn(MemoryJournal.prototype, 'read');
  try {
    reader.mockRejectedValueOnce(Object.assign(Error('reader exited'), { code: 'MEMORY_READER_UNAVAILABLE' }));
    expect(await f.service.workspaceCatalog(scope, {})).toEqual({ recovered: true });
    expect(await f.service.workspaceCatalog(scope, {})).toMatchObject({ total: 1 });
    expect(fallback).toHaveBeenCalledOnce();
    const current = reader.mock.contexts.at(-1) as MemoryJournal;
    await Promise.all([current.close(), f.service.close()]);
    await expect(f.service.workspaceCatalog(scope, {})).rejects.toThrow('shutting down');
    expect(f.unavailable).not.toHaveBeenCalled();
  } finally { reader.mockRestore(); }
});

it('delegates an unmigrated journal and resumes direct reads after migration', async () => {
  const f = await fixture();
  await f.seed('旧库');
  f.host.db.prepare('DELETE FROM metadata WHERE key=?').run(upgradeKey);
  const fallback = vi.spyOn(f.service, 'readNote').mockResolvedValue({ legacy: true });
  expect(await f.service.workspaceNote(scope, { id })).toEqual({ legacy: true });
  f.host.db.prepare('INSERT INTO metadata VALUES(?,1)').run(upgradeKey);
  expect(await f.service.workspaceNote(scope, { id })).toMatchObject({ content: '旧库' });
  expect(fallback).toHaveBeenCalledOnce();
});

it('measures 12,000 diaries, paginates and searches literal wildcard characters without a runtime', async () => {
  const f = await fixture();
  await f.seed('日记原文');
  const insert = f.host.db.prepare('INSERT INTO mutations(id,hash,state,created_at,content,tags_json) VALUES(?,?,?,?,?,?)');
  const body = '今天整理了项目笔记，记录了细节。'.repeat(24);
  f.host.db.transaction(() => {
    for (let i = 1; i < 12_000; i++) {
      const content = (i % 5 ? '50x情况' : '50%_情况') + body + i;
      insert.run(i.toString(16).padStart(64, '0'), 'hash', 'indexed', new Date(Date.parse(date) - 1000 * Math.ceil(i / 3)).toISOString(),
        content, JSON.stringify(['日常', '分类' + i % 12]));
    }
  })();
  const catalog = (input: JournalFilter) => f.service.workspaceCatalog(scope, input) as Promise<BotMemoryCatalog>;
  const start = performance.now();
  const first = await catalog({ limit: 24 });
  const coldMs = performance.now() - start;
  expect(first.total).toBe(12_000);
  expect(first.items[0]?.id).toBe(id);
  expect(first.items[1]?.content).toHaveLength(240);
  const uncached: number[] = [], repeated: number[] = [];
  let page = first;
  for (let i = 0; i < 8; i++) {
    const input = { cursor: page.nextCursor, limit: 24 };
    const before = performance.now();
    const expected = f.host.catalog(input);
    uncached.push(performance.now() - before);
    const reading = performance.now();
    page = await catalog(input);
    repeated.push(performance.now() - reading);
    expect(page).toEqual(expected);
  }
  expect(f.metrics.filter(metric => metric.cold)).toHaveLength(1);
  expect(f.metrics.filter(metric => metric.reusedStats)).toHaveLength(8);
  const filter = { query: '50%_', tag: '分类0', limit: 24 };
  const filtered = await catalog(filter);
  expect(filtered).toEqual(f.host.catalog(filter));
  expect(filtered.total).toBe(199);
  const next = { ...filter, cursor: filtered.nextCursor };
  expect(await catalog(next)).toEqual(f.host.catalog(next));
  expect(f.metrics.at(-1)?.reusedStats).toBe(true);
  await expect(catalog({ cursor: 'bogus' })).rejects.toThrow('Invalid memory catalog cursor');
  const reading = performance.now();
  expect(await f.service.workspaceNote(scope, { id })).toMatchObject({ content: '日记原文' });
  const mean = (samples: number[]) => Math.round(samples.reduce((sum, n) => sum + n, 0) / samples.length * 100) / 100;
  console.info('Journal benchmark (ms)', { rows: 12000, pages: 8, coldMs: Math.round(coldMs), uncachedMean: mean(uncached),
    workerMean: mean(repeated), filteredMs: f.metrics[9]?.durationMs, verifiedNoteMs: Math.round(performance.now() - reading) });
  expect(f.unavailable).not.toHaveBeenCalled();
  expect(JSON.stringify(f.metrics)).not.toContain('分类0');
}, 30_000);
