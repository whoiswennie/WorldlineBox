import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { BotMemoryService, type BotMemoryOptions } from '../../src/main/companion-bot/memory-service';
import { removeOwnedDirectorySync } from '../helpers/remove-owned-test-directory';

const packageRoot = path.resolve('.tools/bot-memory-release/vcp-memory');
const nodePath = process.env.WORLDLINEBOX_BOT_NODE ?? path.resolve('resources/portable-tools/win32-x64/node/node.exe');
const scope = { companionId: 'archive-owner', conversationId: 'peer', securityDomainId: 'peer' };

it.skipIf(!existsSync(nodePath) || !existsSync(path.join(packageRoot, 'lib/client.cjs')))(
  'reads verified original floors and CDS windows after a cold restart without activating the embedding runtime', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'wlb-verified-history-'));
    const options: BotMemoryOptions = { root, runtime: async () => ({ nodePath, packageRoot }),
      embedding: async () => ({ baseUrl: 'http://127.0.0.1:9/document', queryBaseUrl: 'http://127.0.0.1:9/query',
        apiKey: 'offline', model: 'fixture64', dimension: 64, modelSignature: 'fixture64-v1' }) };
    let service = new BotMemoryService(options);
    try {
      const original = { id: 'm1', topicId: 't1', topicTitle: 'Library', role: 'user' as const, timestamp: 1793614000000,
        senderId: 'peer-speaker', content: 'FIRSTVERSION' };
      await service.appendHistory(scope, [
        original,
        { ...original, id: 'm2', role: 'assistant', senderId: scope.companionId, content: 'CHANGEDVERSION', timestamp: original.timestamp + 1 },
        { ...original, id: 'm3', topicId: 't2', topicTitle: 'Another topic', content: 'DIFFERENTTOPIC', timestamp: original.timestamp + 2 },
      ]);
      await service.close();
      const home = path.join(root, (await readdir(root))[0]!);
      service = new BotMemoryService(options);
      const search = () => service.readScoped(scope, 'DeepMemo', { keyword: 'CHANGEDVERSION', windowSize: 1, limit: 1, maxChars: 500 });
      const topic = (args: Record<string, unknown>) => service.readScoped(scope, 'TopicMemo', args);
      const windows = await search();
      expect(windows).toMatchObject({ available: true, records: [
        { topicId: 't1', seq: 1, senderId: 'peer-speaker', sourceMessageIds: ['m1'] },
        { topicId: 't1', seq: 2, senderId: scope.companionId, content: 'CHANGEDVERSION', sourceMessageIds: ['m2'] },
      ], provenance: { sourceMessageIds: ['m1', 'm2'] } });
      expect(JSON.stringify(windows)).not.toContain('DIFFERENTTOPIC');
      expect(await topic({ limit: 1 })).toMatchObject({ available: true, nextOffset: 1 });
      expect(await topic({ offset: 1, limit: 1 })).not.toHaveProperty('nextOffset');
      expect(await topic({ query: 'Library' })).toMatchObject({ records: [{ topicId: 't1', sourceMessageIds: ['m1'] }] });
      expect(await topic({ topic_id: 't1', outline: true, limit: 1 })).toMatchObject({ records: [{ seq: 2 }] });
      expect(await topic({ topic_id: 't1', query: 'CHANGEDVERSION' })).toMatchObject({ records: [{ seq: 2, sourceMessageIds: ['m2'] }] });
      expect(await topic({ topic_id: 't1', query: 'changedversion', caseSensitive: true })).toMatchObject({ records: [] });
      expect(await topic({ topic_id: 't1', tail: 1 })).toMatchObject({ records: [{ content: 'CHANGEDVERSION' }] });
      expect(await topic({ topic_id: 't1', startSeq: 1, endSeq: 1 })).toMatchObject({ provenance: { sourceMessageIds: ['m1'] } });
      expect(existsSync(path.join(home, 'runtime/.snapshot-version'))).toBe(false);
      await service.close();

      // Simulate a stale mirror and an uncommitted change to the canonical
      // source. Neither a native candidate nor a parsed floor is proof.
      const history = path.join(home, 'sessions/agent/id-archive-owner/id-t1/history.json');
      const rows = JSON.parse(await readFile(history, 'utf8'));
      rows[1].content = 'UNVERIFIEDREPLACEMENT';
      await writeFile(history, JSON.stringify(rows));
      const db = new DatabaseSync(path.join(home, 'bot-adapter.sqlite'));
      try { db.prepare("INSERT INTO tombstones VALUES ('message','m1',?)").run(new Date().toISOString()); }
      finally { db.close(); }
      service = new BotMemoryService(options);
      for (const args of [{ topic_id: 't1', tail: 1 }, { topic_id: 't1', startSeq: 1, endSeq: 1 }, { topic_id: 'foreign' }]) {
        const result = await topic(args);
        expect(result).toMatchObject({ available: false, reason: 'memory-provenance-unavailable' });
        expect(JSON.stringify(result)).not.toMatch(/FIRSTVERSION|UNVERIFIEDREPLACEMENT/u);
      }
      expect(await service.readScoped(scope, 'DeepMemo', { keyword: 'UNVERIFIEDREPLACEMENT' }))
        .toMatchObject({ available: false, reason: 'memory-provenance-unavailable' });
    } finally {
      await service.close();
      if (path.dirname(root) === path.resolve(tmpdir()) && path.basename(root).startsWith('wlb-verified-history-')) removeOwnedDirectorySync(root);
    }
  }, 90000);
