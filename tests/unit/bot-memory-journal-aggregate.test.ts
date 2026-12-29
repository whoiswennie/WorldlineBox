import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { readCompanionJournal } from '../../src/main/companion-bot/companion-journal-reader';
import { BotMemoryService, type BotMemoryScope } from '../../src/main/companion-bot/memory-service';
import { BotStore } from '../../src/main/companion-bot/store';
import type { BotMemoryCatalog } from '../../src/shared/companion-bot-memory';

const native = createRequire(path.resolve('resources/vcp-memory/package.json'));
const { BotHost } = native('./lib/bot-host.cjs');
const { upgradeKey } = native('./lib/observation-upgrade.cjs');

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wlb-journal-aggregate-'));
  const store = new BotStore(path.join(root, 'bot.sqlite'));
  const unavailable = vi.fn(async () => { throw Error('Unexpected model or runtime access'); });
  const memory = new BotMemoryService({ root, runtime: unavailable, embedding: unavailable });
  const hosts: Array<{ close(): void }> = [];
  onTestFinished(async () => {
    await memory.close();
    for (const host of hosts) host.close();
    store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const id of ['alice','bob']) store.createCompanion({ id, name: id, persona: 'test' });
  const direct = store.openDirect('alice');
  const peer = store.openPeer('alice','bob');
  const group = store.createGroup({ title: '项目讨论', memberIds: ['alice','bob'] });
  const scope = { conversationId: direct.id, securityDomainId: direct.securityDomainId, companionId: 'alice' };
  const prepare = async (target: BotMemoryScope) => { await memory.withdrawnSources(target); };
  const read = (options: { cursor?: string; sourceConversationId?: string; query?: string } = {}, sync = prepare) =>
    readCompanionJournal(store, memory, scope, {
      type: 'memory.catalog', conversationId: scope.conversationId, companionId: scope.companionId,
      allConversations: true, limit: 24, ...options,
    }, sync) as Promise<BotMemoryCatalog>;
  const key = createHash('sha256').update(JSON.stringify([scope.companionId, scope.securityDomainId])).digest('hex');
  const home = path.join(root, key);
  await mkdir(home);
  const host = new BotHost(home);
  hosts.push(host);
  host.db.prepare('INSERT INTO metadata VALUES(?,1)').run(upgradeKey);
  const insert = host.db.prepare("INSERT INTO mutations(id,hash,state,created_at,content,tags_json) VALUES(?,'hash','indexed',?,?,?)");
  const add = (count: number) => host.db.transaction(() => {
    for (let i = 1; i <= count; i++) insert.run(i.toString(16).padStart(64, '0'),
      new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), '项目日记' + i, JSON.stringify(['项目']));
  })();
  return { read, scope, peer, group, add, unavailable, prepare };
}

it('refreshes a previously empty direct journal and pages it across empty peer and group spaces', async () => {
  const { read, scope, peer, group, add, unavailable } = await fixture();
  expect(await read()).toMatchObject({ total: 0, unavailableCount: 0 });
  add(98);
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let i = 0; i < 5; i++) {
    const page = await read({ cursor });
    expect(page).toMatchObject({ total: 98, liveEligibleCount: 98, unavailableCount: 0, tags: [{ name: '项目', count: 98 }] });
    expect(page.items).toHaveLength(i === 4 ? 2 : 24);
    for (const row of page.items) {
      expect(row.conversationId).toBe(scope.conversationId);
      seen.add(row.id);
    }
    cursor = page.nextCursor;
  }
  expect(cursor).toBeUndefined();
  expect(seen.size).toBe(98);
  for (const sourceConversationId of [peer.id, group.id]) {
    expect(await read({ sourceConversationId })).toMatchObject({ total: 0, liveEligibleCount: 0, unavailableCount: 0 });
  }
  expect(await read({ query: '无结果' })).toMatchObject({ total: 0, liveEligibleCount: 98, unavailableCount: 0 });
  expect(await read()).toMatchObject({ total: 98, unavailableCount: 0 });
  expect(unavailable).not.toHaveBeenCalled();
});

it('distinguishes an unavailable room from a complete empty result and recovers on retry', async () => {
  const { read, scope, peer, add, prepare, unavailable } = await fixture();
  add(98);
  const fail = (id: string) => async (target: BotMemoryScope) => {
    if (target.conversationId === id) throw Error('Synthetic withdrawal sync failure');
    await prepare(target);
  };
  expect(await read({}, fail(peer.id))).toMatchObject({ total: 98, unavailableCount: 1 });
  expect(await read({}, fail(scope.conversationId))).toMatchObject({ items: [], unavailableCount: 1 });
  await expect(read({ sourceConversationId: scope.conversationId }, fail(scope.conversationId))).rejects.toThrow('Synthetic withdrawal sync failure');
  expect(await read()).toMatchObject({ total: 98, unavailableCount: 0 });
  expect(unavailable).not.toHaveBeenCalled();
});
